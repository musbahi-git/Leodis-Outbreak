import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import { MAX_SESSIONS } from "../src/config.js";
import { createHandler } from "../src/http.js";

function captureResponse() {
  return {
    headersSent: false,
    statusCode: 0,
    headers: null,
    body: "",
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(body = "") {
      this.body = body;
    },
  };
}

test("an oversized request body is refused with a specific error", async () => {
  const handler = createHandler({ store: { size: 0 } });
  const request = Readable.from([Buffer.alloc(64 * 1024 + 1)]);
  request.url = "/v1/sync";
  request.method = "POST";
  request.headers = { authorization: "Bearer test-token" };
  const response = captureResponse();

  await handler(request, response);

  assert.equal(response.statusCode, 413);
  assert.equal(JSON.parse(response.body).error.code, "body_too_large");
});

test("creating a session at capacity reports that the server is busy", async () => {
  const handler = createHandler({ store: { size: MAX_SESSIONS } });
  const response = captureResponse();

  await handler({ url: "/v1/sessions", method: "POST", headers: {} }, response);

  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).error.code, "server_busy");
});

test("health stays live when the shared store is unavailable", async () => {
  const store = {
    async count() {
      throw new Error("Redis is down");
    },
    async mutate() {},
    async tickDue() {},
  };
  const handler = createHandler({ store });
  const response = captureResponse();

  await handler({ url: "/healthz", method: "GET", headers: {} }, response);

  const body = JSON.parse(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(body.ok, true);
  assert.equal(body.sessions, null);
  assert.equal(body.readiness, "unavailable");
});

test("a token that stops being valid during a long poll is rejected", async () => {
  let calls = 0;
  const player = { id: "player-1" };
  const current = {
    seq: 0,
    authenticatePlayer: () => player,
    heartbeat: () => {},
  };
  const stale = {
    seq: 0,
    authenticatePlayer: () => null,
  };
  const repo = {
    async mutate(code, fn) {
      const session = calls++ === 0 ? current : stale;
      return { session, result: await fn(session) };
    },
    async waitForSeq() {
      return { reset: false };
    },
    async tickDue() {},
  };
  const server = createServer(createHandler({ store: repo }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/sync`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-token" },
      body: JSON.stringify({ code: "ABC234", lastSeq: 0, waitMs: 10 }),
    });
    const payload = await response.json();
    assert.equal(response.status, 401);
    assert.equal(payload.error.code, "invalid_token");
    assert.equal(calls, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
