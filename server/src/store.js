// In-memory session registry with an optional disk snapshot.
//
// One server process holds every live session. A single event is one process, so there is no
// need for a database yet; the snapshot exists so a redeploy or restart mid-event can recover
// the session instead of losing the game.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PHASE, Session, SessionError } from "./session.js";
import { createSessionCode, createToken } from "./tokens.js";

export class SessionStore {
  constructor({ now = Date.now, log = () => {} } = {}) {
    this.sessions = new Map();
    this.now = now;
    this.log = log;
    this.dirty = false;
  }

  get size() {
    return this.sessions.size;
  }

  create({ config, now = this.now() }) {
    let code = "";
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = createSessionCode();
      if (!this.sessions.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      throw new SessionError(503, "no_codes", "Could not allocate a session code. Try again.");
    }

    const organiserToken = createToken();
    const session = new Session({ code, now, config, organiserToken });
    this.sessions.set(code, session);
    this.dirty = true;
    return { session, organiserToken };
  }

  get(code) {
    if (typeof code !== "string") {
      return null;
    }
    return this.sessions.get(code.toUpperCase()) ?? null;
  }

  require(code) {
    const session = this.get(code);
    if (!session) {
      throw new SessionError(404, "session_not_found", "No session with that code.");
    }
    return session;
  }

  delete(code) {
    const deleted = this.sessions.delete(code);
    if (deleted) {
      this.dirty = true;
    }
    return deleted;
  }

  /** Advances every running session. Called on a fixed cadence by the server. */
  tickAll(now = this.now()) {
    for (const session of this.sessions.values()) {
      if (session.phase === PHASE.Running) {
        const before = session.seq;
        session.tick(now);
        if (session.seq !== before) {
          this.dirty = true;
        }
      }
    }
  }

  /** Drops finished and abandoned sessions so memory does not grow without bound. */
  sweep({ now = this.now(), retentionMinutes = 120, emptyLobbyMinutes = 180 }) {
    const finishedCutoff = now - retentionMinutes * 60 * 1000;
    const lobbyCutoff = now - emptyLobbyMinutes * 60 * 1000;
    for (const [code, session] of [...this.sessions]) {
      if (session.phase === PHASE.Ended && (session.endedAt || session.updatedAt) < finishedCutoff) {
        session.releaseWaiters();
        this.sessions.delete(code);
        this.dirty = true;
        continue;
      }
      if (session.phase === PHASE.Lobby && session.playerCount === 0 && session.createdAt < lobbyCutoff) {
        this.sessions.delete(code);
        this.dirty = true;
      }
    }
  }

  summary(now = this.now()) {
    const sessions = [];
    for (const session of this.sessions.values()) {
      sessions.push({
        code: session.code,
        phase: session.phase,
        players: session.playerCount,
        // No positions or names: this view can be exposed without leaking the game.
        elapsedSeconds: Math.round(session.elapsedSeconds(now)),
      });
    }
    return sessions;
  }

  // ------------------------------------------------------------------ persistence

  toJSON() {
    return {
      version: 1,
      savedAt: new Date(this.now()).toISOString(),
      sessions: [...this.sessions.values()].map((session) => session.toJSON()),
    };
  }

  loadJSON(data) {
    if (!data || !Array.isArray(data.sessions)) {
      return 0;
    }
    let loaded = 0;
    for (const raw of data.sessions) {
      try {
        const session = Session.fromJSON(raw);
        this.sessions.set(session.code, session);
        loaded += 1;
      } catch (error) {
        this.log("warn", "Skipping unreadable session in snapshot", { error: String(error) });
      }
    }
    return loaded;
  }

  async loadFromDisk(dataDir) {
    const path = join(dataDir, "state.json");
    try {
      const text = await readFile(path, "utf8");
      const loaded = this.loadJSON(JSON.parse(text));
      if (loaded > 0) {
        this.log("info", `Restored ${loaded} session(s) from ${path}`);
      }
      return loaded;
    } catch (error) {
      if (error && error.code !== "ENOENT") {
        this.log("warn", `Could not read ${path}`, { error: String(error) });
      }
      return 0;
    }
  }

  /** Atomic write: a crash mid-save cannot leave a truncated state file. */
  async saveToDisk(dataDir) {
    if (!dataDir || !this.dirty) {
      return false;
    }
    const path = join(dataDir, "state.json");
    const temporary = `${path}.tmp`;
    try {
      await mkdir(dataDir, { recursive: true });
      await writeFile(temporary, JSON.stringify(this.toJSON()), "utf8");
      await rename(temporary, path);
      this.dirty = false;
      return true;
    } catch (error) {
      this.log("warn", "Could not write session snapshot", { error: String(error) });
      return false;
    }
  }
}
