// In-memory session registry with an optional disk snapshot.
//
// One server process holds every live session. A single event is one process, so there is no
// need for a database yet; the snapshot exists so a process restart mid-event can recover the
// session instead of losing the game on hosts that keep their data directory.
//
// Snapshots are checksummed and keep one previous generation. A truncated, edited or otherwise
// damaged state.json is refused instead of being loaded as a half-game, and the backup is tried
// next. The file is written to a temporary path, flushed with fsync, then renamed into place, so
// a crash can leave the old snapshot or the new one but never a partially written file.

import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { PHASE, Session, SessionError } from "./session.js";
import { createSessionCode, createToken } from "./tokens.js";

const SNAPSHOT_VERSION = 2;
const SNAPSHOT_NAME = "state.json";
const BACKUP_NAME = "state.json.bak";

class SnapshotError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SnapshotError";
    this.code = code;
  }
}

/** The checksum covers the exact payload that is written, including its timestamp. */
function checksumOf(payload) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Accepts either a checksummed envelope or a pre-checksum v1 snapshot.
 * Returns the payload to load and whether it is the legacy unchecked format.
 */
function decodeSnapshot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SnapshotError("invalid_snapshot", "The snapshot is not a JSON object.");
  }

  if (Object.hasOwn(raw, "checksum") || Object.hasOwn(raw, "payload")) {
    if (raw.version !== SNAPSHOT_VERSION) {
      throw new SnapshotError(
        "unsupported_version",
        `The snapshot version ${String(raw.version)} is not supported.`
      );
    }
    if (
      typeof raw.checksum !== "string" ||
      !raw.payload ||
      typeof raw.payload !== "object" ||
      Array.isArray(raw.payload)
    ) {
      throw new SnapshotError("invalid_snapshot", "The checksummed snapshot is incomplete.");
    }
    if (checksumOf(raw.payload) !== raw.checksum) {
      throw new SnapshotError("checksum_mismatch", "The snapshot checksum does not match.");
    }
    if (!Array.isArray(raw.payload.sessions)) {
      throw new SnapshotError("invalid_snapshot", "The snapshot has no session list.");
    }
    return { payload: raw.payload, legacy: false };
  }

  if (Array.isArray(raw.sessions)) {
    if (raw.version !== undefined && raw.version !== 1) {
      throw new SnapshotError(
        "unsupported_version",
        `The snapshot version ${String(raw.version)} is not supported.`
      );
    }
    return { payload: raw, legacy: true };
  }

  throw new SnapshotError("invalid_snapshot", "The snapshot has no session list.");
}

/** Writes a file and waits for the data to reach the disk before returning. */
async function writeDurable(path, text) {
  const handle = await open(path, "w");
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Makes the two renames durable on filesystems that support directory fsync. Windows cannot
 * open a directory for this, so those expected errors are ignored; anything else is reported.
 */
export async function syncDirectory(path) {
  let handle;
  try {
    handle = await open(path, "r");
    await handle.sync();
  } catch (error) {
    if (!["EISDIR", "EPERM", "EACCES", "EINVAL", "ENOTSUP", "EBADF"].includes(error?.code)) {
      throw error;
    }
  } finally {
    if (handle) {
      await handle.close();
    }
  }
}

export class SessionStore {
  constructor({ now = Date.now, log = () => {}, createCode = createSessionCode } = {}) {
    this.sessions = new Map();
    this.now = now;
    this.log = log;
    this.createCode = createCode;
    this.dirty = false;
    // True only when state.json is known to be a snapshot this process wrote or verified.
    // A corrupt primary must never be rotated over a good backup.
    this.primaryValid = false;
  }

  get size() {
    return this.sessions.size;
  }

  create({ config, now = this.now() }) {
    let code = "";
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = this.createCode();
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
      version: SNAPSHOT_VERSION,
      savedAt: new Date(this.now()).toISOString(),
      sessions: [...this.sessions.values()].map((session) => session.toJSON()),
    };
  }

  /** The checksummed envelope written to disk. */
  toSnapshot() {
    const payload = this.toJSON();
    return { version: SNAPSHOT_VERSION, checksum: checksumOf(payload), payload };
  }

  /** Loads a payload or a checksummed envelope. Throws if an envelope fails verification. */
  loadJSON(data) {
    let payload = data;
    if (
      data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      (Object.hasOwn(data, "checksum") || Object.hasOwn(data, "payload"))
    ) {
      payload = decodeSnapshot(data).payload;
    }
    if (!payload || !Array.isArray(payload.sessions)) {
      return 0;
    }
    let loaded = 0;
    for (const raw of payload.sessions) {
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

  /** Reads and verifies one snapshot file without changing the live store. */
  async readSnapshot(path) {
    let text;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") {
        return { status: "missing" };
      }
      return { status: "unreadable", error };
    }

    let raw;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      return { status: "invalid", reason: "invalid_json", error };
    }

    try {
      const decoded = decodeSnapshot(raw);
      return { status: "ok", payload: decoded.payload, legacy: decoded.legacy };
    } catch (error) {
      return { status: "invalid", reason: error?.code ?? "invalid_snapshot", error };
    }
  }

  async loadFromDisk(dataDir) {
    if (!dataDir) {
      return 0;
    }
    const path = join(dataDir, SNAPSHOT_NAME);
    const backupPath = join(dataDir, BACKUP_NAME);

    const primary = await this.readSnapshot(path);
    if (primary.status === "ok") {
      this.primaryValid = true;
      if (primary.legacy) {
        this.log("warn", `Snapshot ${path} has no checksum; it will be upgraded on the next save.`);
        // Without this the periodic writer would see nothing to do and leave the legacy file.
        this.dirty = true;
      }
      const loaded = this.loadJSON(primary.payload);
      if (loaded > 0) {
        this.log("info", `Restored ${loaded} session(s) from ${path}`);
      }
      return loaded;
    }

    if (primary.status !== "missing") {
      this.log("warn", `Snapshot ${path} is unusable; trying the backup.`, {
        reason: primary.reason ?? primary.status,
        error: primary.error ? String(primary.error) : undefined,
      });
    }

    const backup = await this.readSnapshot(backupPath);
    if (backup.status === "ok") {
      this.primaryValid = false;
      // Rewrite the primary from the recovered state on the next save.
      this.dirty = true;
      if (backup.legacy) {
        this.log(
          "warn",
          `Backup ${backupPath} has no checksum; it will be upgraded on the next save.`
        );
      }
      const loaded = this.loadJSON(backup.payload);
      this.log("warn", `Recovered ${loaded} session(s) from ${backupPath}`);
      return loaded;
    }

    if (backup.status !== "missing") {
      this.log("warn", `Backup ${backupPath} is unusable.`, {
        reason: backup.reason ?? backup.status,
        error: backup.error ? String(backup.error) : undefined,
      });
    }

    this.primaryValid = false;
    return 0;
  }

  /**
   * Writes a checksummed snapshot through a flushed temporary file, keeping the previous
   * verified generation as state.json.bak. A failed save leaves the store dirty for a retry.
   */
  async saveToDisk(dataDir) {
    if (!dataDir || !this.dirty) {
      return false;
    }
    const path = join(dataDir, SNAPSHOT_NAME);
    const backupPath = join(dataDir, BACKUP_NAME);
    const temporary = `${path}.tmp`;
    try {
      await mkdir(dataDir, { recursive: true });
      await writeDurable(temporary, JSON.stringify(this.toSnapshot()));

      if (this.primaryValid) {
        try {
          // Renaming replaces an existing backup. If the primary is already gone, there is
          // nothing to rotate and the old backup stays untouched.
          await rename(path, backupPath);
        } catch (error) {
          if (error?.code !== "ENOENT") {
            throw error;
          }
        }
      }

      await rename(temporary, path);
      await syncDirectory(dataDir);
      this.primaryValid = true;
      this.dirty = false;
      return true;
    } catch (error) {
      this.log("warn", "Could not write session snapshot", { error: String(error) });
      try {
        await rm(temporary, { force: true });
      } catch {
        // The temporary file is only a diagnostic leftover; failing to remove it is harmless.
      }
      return false;
    }
  }
}
