import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionStore, syncDirectory } from "../src/store.js";

const T0 = Date.UTC(2027, 0, 1, 12, 0, 0);

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), "leodis-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function makeStore(log = []) {
  return new SessionStore({
    now: () => T0,
    log: (level, message, meta) => log.push({ level, message, meta }),
  });
}

function addSession(store, name = "Ahmad") {
  return store.create({ config: { durationSeconds: 900 }, now: T0 });
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

test("a snapshot round-trips through a checksummed file", async (t) => {
  const directory = await temporaryDirectory(t);
  const store = makeStore();
  const created = addSession(store);
  assert.equal(await store.saveToDisk(directory), true);

  const path = join(directory, "state.json");
  const saved = await readJson(path);
  assert.equal(saved.version, 2);
  assert.match(saved.checksum, /^[0-9a-f]{64}$/);
  assert.equal(saved.payload.sessions.length, 1);
  assert.equal(saved.payload.sessions[0].code, created.session.code);

  const files = await readdir(directory);
  assert.deepEqual(files.sort(), ["state.json"]);

  const restored = makeStore();
  assert.equal(await restored.loadFromDisk(directory), 1);
  const session = restored.get(created.session.code);
  assert.ok(session);
  assert.equal(session.authenticateOrganiser(created.organiserToken), true);
  assert.equal(restored.dirty, false);
});

test("the previous snapshot is kept as a verified backup", async (t) => {
  const directory = await temporaryDirectory(t);
  const store = makeStore();
  const first = addSession(store, "Ahmad");
  assert.equal(await store.saveToDisk(directory), true);
  const firstSaved = await readJson(join(directory, "state.json"));

  const second = addSession(store, "Sara");
  assert.equal(await store.saveToDisk(directory), true);
  const latest = await readJson(join(directory, "state.json"));
  const backup = await readJson(join(directory, "state.json.bak"));

  assert.equal(latest.payload.sessions.length, 2);
  assert.equal(backup.payload.sessions.length, 1);
  assert.equal(backup.payload.sessions[0].code, first.session.code);
  assert.equal(backup.checksum, firstSaved.checksum, "the backup is the previous primary");
  assert.notEqual(latest.checksum, backup.checksum, "the new snapshot has different content");
  assert.equal(second.session.code.length, 6);

  // Reading the backup through the loader verifies its checksum.
  assert.equal(makeStore().loadJSON(backup), 1);
});

test("a checksum mismatch falls back to the backup and does not overwrite it", async (t) => {
  const directory = await temporaryDirectory(t);
  const log = [];
  const store = makeStore(log);
  const first = addSession(store, "Ahmad");
  assert.equal(await store.saveToDisk(directory), true);
  const second = addSession(store, "Sara");
  assert.equal(await store.saveToDisk(directory), true);

  const path = join(directory, "state.json");
  const tampered = await readJson(path);
  tampered.payload.sessions[0].config.durationSeconds = 60;
  await writeFile(path, JSON.stringify(tampered), "utf8");

  const restored = makeStore(log);
  assert.equal(await restored.loadFromDisk(directory), 1);
  assert.equal(restored.get(first.session.code)?.code, first.session.code);
  assert.equal(restored.get(second.session.code), null);
  assert.equal(restored.dirty, true, "recovery schedules a repair of the primary");
  assert.ok(log.some((entry) => entry.message.includes("backup")));

  assert.equal(await restored.saveToDisk(directory), true);
  const repaired = await readJson(path);
  assert.equal(makeStore().loadJSON(repaired), 1);
  assert.equal(makeStore().loadJSON(await readJson(join(directory, "state.json.bak"))), 1);
});

test("a truncated primary falls back to the backup", async (t) => {
  const directory = await temporaryDirectory(t);
  const store = makeStore();
  const first = addSession(store, "Ahmad");
  assert.equal(await store.saveToDisk(directory), true);
  addSession(store, "Sara");
  assert.equal(await store.saveToDisk(directory), true);

  await writeFile(join(directory, "state.json"), '{"version":2,"checksum":"', "utf8");

  const restored = makeStore();
  assert.equal(await restored.loadFromDisk(directory), 1);
  assert.ok(restored.get(first.session.code));
  assert.equal(restored.dirty, true);
});

test("a missing primary is restored from the backup", async (t) => {
  const directory = await temporaryDirectory(t);
  const store = makeStore();
  const first = addSession(store, "Ahmad");
  assert.equal(await store.saveToDisk(directory), true);
  addSession(store, "Sara");
  assert.equal(await store.saveToDisk(directory), true);

  await rm(join(directory, "state.json"));

  const restored = makeStore();
  assert.equal(await restored.loadFromDisk(directory), 1);
  assert.ok(restored.get(first.session.code));
  assert.equal(restored.dirty, true);
});

test("two unreadable snapshots leave an empty store without throwing", async (t) => {
  const directory = await temporaryDirectory(t);
  const log = [];
  const store = makeStore(log);
  addSession(store);
  assert.equal(await store.saveToDisk(directory), true);
  addSession(store, "Sara");
  assert.equal(await store.saveToDisk(directory), true);

  await writeFile(join(directory, "state.json"), "not json", "utf8");
  await writeFile(join(directory, "state.json.bak"), "{}", "utf8");

  const restored = makeStore(log);
  assert.equal(await restored.loadFromDisk(directory), 0);
  assert.equal(restored.size, 0);
  assert.ok(log.some((entry) => entry.message.includes("unusable")));
});

test("a legacy snapshot without a checksum still loads and is upgraded on save", async (t) => {
  const directory = await temporaryDirectory(t);
  const log = [];
  const store = makeStore(log);
  const created = addSession(store);
  const legacy = store.toJSON();
  legacy.version = 1;
  await writeFile(join(directory, "state.json"), JSON.stringify(legacy), "utf8");

  const restored = makeStore(log);
  assert.equal(await restored.loadFromDisk(directory), 1);
  assert.ok(restored.get(created.session.code));
  assert.ok(log.some((entry) => entry.message.includes("no checksum")));

  assert.equal(await restored.saveToDisk(directory), true);
  const upgraded = await readJson(join(directory, "state.json"));
  assert.equal(upgraded.version, 2);
  assert.match(upgraded.checksum, /^[0-9a-f]{64}$/);
  assert.equal(makeStore().loadJSON(upgraded), 1);

  const backup = await readJson(join(directory, "state.json.bak"));
  assert.equal(backup.version, 1, "the pre-upgrade snapshot becomes the backup");
});

test("saving without a change is a no-op", async (t) => {
  const directory = await temporaryDirectory(t);
  const store = makeStore();
  addSession(store);
  assert.equal(await store.saveToDisk(directory), true);
  const first = await readFile(join(directory, "state.json"), "utf8");

  assert.equal(await store.saveToDisk(directory), false);
  assert.equal(await readFile(join(directory, "state.json"), "utf8"), first);
});

test("a failed save stays dirty so the next attempt can retry", async (t) => {
  const directory = await temporaryDirectory(t);
  const blocked = join(directory, "not-a-directory");
  await writeFile(blocked, "x", "utf8");

  const log = [];
  const store = makeStore(log);
  addSession(store);

  assert.equal(await store.saveToDisk(blocked), false);
  assert.equal(store.dirty, true);
  assert.ok(log.some((entry) => entry.message.includes("Could not write")));

  assert.equal(await store.saveToDisk(directory), true);
  assert.equal(store.dirty, false);
});

test("store lookups and malformed snapshot payloads fail safely", () => {
  const log = [];
  const store = makeStore(log);
  assert.equal(store.get(null), null);
  assert.throws(
    () => store.require("ABC123"),
    (error) => error.statusCode === 404 && error.code === "session_not_found"
  );
  const created = addSession(store);
  assert.equal(store.require(created.session.code), created.session);
  assert.equal(store.loadJSON(null), 0);
  assert.equal(store.loadJSON({ sessions: "not-an-array" }), 0);
  assert.equal(store.loadJSON({ sessions: [null] }), 0);
  assert.ok(log.some((entry) => entry.message.includes("Skipping unreadable")));
});

test("snapshot envelopes reject unsupported or incomplete documents", () => {
  const checksum = (payload) =>
    createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const store = makeStore();
  assert.throws(
    () => store.loadJSON({ version: 99, checksum: "x", payload: { sessions: [] } }),
    (error) => error.code === "unsupported_version"
  );
  assert.throws(
    () => store.loadJSON({ version: 2, checksum: "x" }),
    /incomplete/
  );
  const payload = {};
  assert.throws(
    () => store.loadJSON({ version: 2, checksum: checksum(payload), payload }),
    /no session list/
  );
});

test("readSnapshot maps missing, unreadable and null files to statuses", async (t) => {
  const directory = await temporaryDirectory(t);
  const store = makeStore();
  assert.deepEqual(await store.readSnapshot(join(directory, "absent.json")), {
    status: "missing",
  });
  assert.equal((await store.readSnapshot("\0invalid")).status, "unreadable");

  const nullPath = join(directory, "null.json");
  await writeFile(nullPath, "null", "utf8");
  const nullSnapshot = await store.readSnapshot(nullPath);
  assert.equal(nullSnapshot.status, "invalid");
  assert.equal(nullSnapshot.reason, "invalid_snapshot");

  const legacyVersionPath = join(directory, "legacy-version.json");
  await writeFile(legacyVersionPath, JSON.stringify({ version: 2, sessions: [] }), "utf8");
  const unsupported = await store.readSnapshot(legacyVersionPath);
  assert.equal(unsupported.status, "invalid");
  assert.equal(unsupported.reason, "unsupported_version");
});

test("a legacy backup is recovered and marked for upgrade", async (t) => {
  const directory = await temporaryDirectory(t);
  const log = [];
  const store = makeStore(log);
  addSession(store);
  const legacy = store.toJSON();
  legacy.version = 1;
  await writeFile(join(directory, "state.json.bak"), JSON.stringify(legacy), "utf8");

  const restored = makeStore(log);
  assert.equal(await restored.loadFromDisk(directory), 1);
  assert.ok(log.some((entry) => entry.message.includes("no checksum")));
  assert.equal(restored.dirty, true);
  assert.equal(await restored.loadFromDisk(""), 0);
});

test("saving tolerates a primary that vanished before rotation", async (t) => {
  const directory = await temporaryDirectory(t);
  const store = makeStore();
  const first = addSession(store);
  assert.equal(await store.saveToDisk(directory), true);
  await rm(join(directory, "state.json"));
  addSession(store, "Sara");
  assert.equal(await store.saveToDisk(directory), true);
  const restored = makeStore();
  assert.equal(await restored.loadFromDisk(directory), 2);
  assert.ok(restored.get(first.session.code));
});

test("sweep releases waiters and drops ended and abandoned sessions", async () => {
  const store = makeStore();
  const ended = addSession(store);
  ended.session.end({ now: T0 + 1000 });
  const waiter = ended.session.waitForChange(0, 60_000);
  const abandoned = store.create({ config: {}, now: T0 });

  store.sweep({ now: T0 + 10 * 60 * 1000, retentionMinutes: 1, emptyLobbyMinutes: 5 });
  await waiter;
  assert.equal(store.get(ended.session.code), null);
  assert.equal(store.get(abandoned.session.code), null);
  assert.equal(store.dirty, true);
});

test("a store that cannot find a free code reports that it is busy", () => {
  const store = new SessionStore({ now: () => T0, createCode: () => "ABC123" });
  addSession(store);
  assert.throws(
    () => store.create({ config: {}, now: T0 }),
    (error) => error.statusCode === 503 && error.code === "no_codes"
  );
});

test("directory syncing reports unexpected filesystem errors", async (t) => {
  const directory = await temporaryDirectory(t);
  await assert.rejects(
    syncDirectory(join(directory, "missing")),
    (error) => error.code === "ENOENT"
  );
});

test("an unexpected backup rotation failure leaves the snapshot retryable", async (t) => {
  const directory = await temporaryDirectory(t);
  const log = [];
  const store = makeStore(log);
  addSession(store);
  assert.equal(await store.saveToDisk(directory), true);

  await mkdir(join(directory, "state.json.bak"));
  addSession(store, "Sara");
  assert.equal(await store.saveToDisk(directory), false);
  assert.equal(store.dirty, true);
  assert.ok(log.some((entry) => entry.message.includes("Could not write")));
});

test("a temporary path that cannot be removed does not mask the save failure", async (t) => {
  const directory = await temporaryDirectory(t);
  const log = [];
  const store = makeStore(log);
  addSession(store);
  await mkdir(join(directory, "state.json.tmp"));

  assert.equal(await store.saveToDisk(directory), false);
  assert.equal(store.dirty, true);
  assert.ok(log.some((entry) => entry.message.includes("Could not write")));
});
