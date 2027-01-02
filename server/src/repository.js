// The storage seam used by HTTP.
//
// The original server had a synchronous SessionStore. The shared Redis store
// cannot be synchronous, so every request path goes through this small
// repository interface instead. A file-backed deployment gets the adapter
// below, which preserves the exact in-process behaviour of the old store.

import { SessionError } from "./session.js";

function notFound() {
  return new SessionError(404, "session_not_found", "No session with that code.");
}

function normaliseCode(code) {
  return typeof code === "string" ? code.toUpperCase() : "";
}

/**
 * Adapts the synchronous SessionStore to the async repository contract.
 * This is intentionally a thin wrapper: the existing store and its tests stay
 * the source of truth for single-process behaviour.
 */
export class LocalRepository {
  constructor(store) {
    this.store = store;
    this.shared = false;
  }

  async count() {
    return this.store.size;
  }

  async summary(now = this.store.now()) {
    return this.store.summary(now);
  }

  async read(code) {
    const session = this.store.get(normaliseCode(code));
    if (!session) {
      throw notFound();
    }
    return session;
  }

  async create(options) {
    return this.store.create(options);
  }

  /**
   * Applies a mutation and returns it. The callback must not await: keeping
   * local mutations synchronous means a Redis adapter can retry the same
   * function against fresh state under a lock.
   */
  async mutate(code, fn) {
    const session = await this.read(code);
    const result = await fn(session);
    return { session, result };
  }

  async delete(code) {
    return this.store.delete(normaliseCode(code));
  }

  async waitForSeq(code, sinceSeq, timeoutMs) {
    const session = await this.read(code);
    await session.waitForChange(sinceSeq, timeoutMs);
    return { reset: false };
  }

  async tickDue(now = this.store.now()) {
    this.store.tickAll(now);
  }

  async sweep(options = {}) {
    this.store.sweep(options);
  }

  async close() {
    // Nothing to close: the file store owns no external connection.
  }
}

/**
 * Returns an object that implements the repository contract. A Redis store
 * already provides it; a plain SessionStore is wrapped. Keeping this check in
 * one place lets the existing tests keep constructing SessionStore directly.
 */
export function asRepository(store) {
  if (store && typeof store.mutate === "function" && typeof store.tickDue === "function") {
    return store;
  }
  return new LocalRepository(store);
}
