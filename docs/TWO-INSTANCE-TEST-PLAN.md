# Two-instance test plan for the Redis adapter

Last updated: 2027-01-02

**Status: server implementation exists; this full gate has not been executed.** The Redis adapter, async session-repository seam and shared admin store are implemented. A committed regression, `server/test/multi-process.test.js`, starts two real `node src/index.js` processes against Redis 7.0.15 and passes create, join, start, sync, a cross-process long poll and shared admin authentication. The live service is still a single process with the file-backed store. The rest of Gate A, all of Gate B and Gate C remain outstanding, so this document must not be used as evidence that the full multi-instance gate passed.

This plan turns Phase 3 of [`MULTI-INSTANCE.md`](MULTI-INSTANCE.md) into a repeatable gate. It deliberately uses real HTTP requests against two real server processes and one real Redis-compatible server. A fake Redis, an in-process handler or a mocked HTTP layer is not acceptable evidence for any case marked required here.

## Gate structure

| Gate | What it proves | When it must pass |
| --- | --- | --- |
| A. Functional two-instance | Sessions, long polls, admin auth and tick leases behave identically through either instance | Before any environment is raised above one instance |
| B. Two-instance failure | One instance can be lost and Redis can become unavailable without stale state or silent data loss | Before a real event or any load test on two instances |
| C. Hosted smoke | The same behaviour survives Render's router and private Redis connection | Before deployment sign-off |

This document specifies Gates A and B in detail. Gate C is a short repeat of the functional smoke cases through the hosted URL. It does not replace Gate A or B because a hosted request cannot be deliberately pinned to an instance without an observability signal.

Gate C needs a request-correlated `INSTANCE_ID` signal. A request-correlated log field is preferable to a public response header that exposes topology. The server records an instance heartbeat and its identity at startup, but request correlation is not yet wired. Do not claim a hosted two-instance test from a single successful game through a load balancer.

## Preconditions and current status

1. **Done.** HTTP handlers use an async session repository rather than mutating a live `Session` object from the in-memory map.
2. **Done.** `SESSION_STORE=redis` uses a real Redis adapter with the envelope, lock, compare-and-set, sequence and pub/sub protocol from the design.
3. **Done.** Admin opaque-token hashes and login throttling are stored in Redis when shared mode is enabled.
4. **Done.** Shared mode refuses to start without stable VAPID keys. It uses `INSTANCE_ID` when supplied and generates an identity when it is absent.
5. **Partly open.** The Redis-unavailable path returns `store_unavailable` 503 and has real-Redis tests. The error and sequence-reset fields still need a published contract; see [Design gaps exposed by this plan](#design-gaps-exposed-by-this-plan).
6. **Available.** A real Redis 7.0.15 server was used for the current regression. Gate B still needs AOF with `appendfsync everysec` so the Redis restart in MP-12 has durable state to recover.
7. **Done for the basic regression.** Two full server processes start on distinct ports in `server/test/multi-process.test.js`. The remaining cases in this plan have not been automated.
8. **Done for the basic regression.** The test driver chooses the instance for every request rather than relying on a proxy.

## Test topology

```text
test driver
  |-- HTTP --> instance A :18101  --\
  |                                 +--> real Redis / Valkey :6379
  |-- HTTP --> instance B :18102  --/

No sticky routing. The driver chooses A or B for every request.
```

The driver must be a separate process from both servers so that killing or restarting an instance does not kill the test itself.

## Test environment

Use one unique prefix per run. The examples below assume the run ID is `20270101-a`; substitute the actual run ID.

| Variable | Instance A | Instance B | Notes |
| --- | --- | --- | --- |
| `SESSION_STORE` | `redis` | `redis` | Must be the shared adapter, not file mode |
| `REDIS_URL` | `redis://127.0.0.1:6379/0` | same | Disposable test Redis only |
| `REDIS_KEY_PREFIX` | `leodis:test:20270101-a:` | same | Trailing colon; isolate every key |
| `INSTANCE_ID` | `test-a` | `test-b` | Must differ; used in logs and leases |
| `PORT` | `18101` | `18102` | Distinct local ports |
| `VAPID_PUBLIC_KEY` | test public key | same | Must match exactly |
| `VAPID_PRIVATE_KEY` | test private key | same | Never commit or log |
| `VAPID_SUBJECT` | `mailto:test@example.invalid` | same | Test-only contact |
| `ADMIN_CODE` | test-only code | same | Do not use the default or a real event code |
| `DATA_DIR` | temporary directory | temporary directory | Redis mode must not fall back to file state |
| `TICK_INTERVAL_MS` | `500` | `500` | Record any change; tests assume the default |
| `LOG_LEVEL` | `info` | `info` | Capture logs for the security checks |

Do not put test VAPID private keys, admin codes or bearer tokens in Git, shell history, test artifacts or chat. Generate them for the run and pass them through the process environment.

### Redis requirements

- Gate A: use the pinned Valkey image below. A different real Redis-compatible server can provide a compatibility run, but it does not replace the pinned gate.
- Gate B: use the same pinned image with AOF enabled and `appendfsync everysec`. The test must be able to stop and restart it without deleting its data.
- Run at least one compatibility pass against the same major family used by Render, currently Valkey 8. A local Redis 7 pass is useful but does not by itself prove production compatibility.
- Never point this plan at a production Redis, a shared development Redis or a database containing other keys. Cleanup must use the run prefix, never `FLUSHALL`.

### Pinned test dependency

The primary shared-store gate uses one exact Redis-compatible image. Do not use `latest`, `8-alpine` or another floating tag.

| Component | Pin | Notes |
| --- | --- | --- |
| Redis-compatible server | `valkey/valkey:8.0.14-alpine3.25` | Valkey 8.0.14 on Alpine 3.25; matches the Render Valkey 8 family |

Rules:

- Record the image tag and the runtime version in every test summary.
- The harness must fail if the runtime version is not `8.0.14`. A `valkey-server --version` check or the `INFO server` version field is acceptable.
- If the pinned tag is unavailable, stop and update the pin deliberately. Do not silently fall back to a floating tag.
- If production moves to a different Valkey patch or minor version, record the difference and rerun the compatibility pass before treating this gate as current.
- A local Redis 7 run is a compatibility check, not the primary CI gate.

### CI service container

The committed `.github/workflows/server-tests.yml` now installs `ioredis` and runs the whole suite, including the real two-process regression, against a `redis:7.0.15` service container. That is compatibility coverage, not the pinned Valkey gate below, and the updated workflow has not run on GitHub yet.

The target full-gate GitHub Actions job runs every case against the pinned Valkey image as a service container. This is the shape to add when the full `server/tools/two-instance-check.js` harness exists; that full-gate workflow is not yet committed.

```yaml
# Target shape for .github/workflows/shared-store-tests.yml.
# Do not add this job until the two-instance harness exists.
name: Shared-store tests

on:
  workflow_dispatch:
  push:
    branches: [main]
    paths:
      - "server/**"
      - ".github/workflows/shared-store-tests.yml"
  pull_request:
    paths:
      - "server/**"
      - ".github/workflows/shared-store-tests.yml"

permissions:
  contents: read

jobs:
  two-instance:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    defaults:
      run:
        working-directory: server
    services:
      redis:
        image: valkey/valkey:8.0.14-alpine3.25
        ports:
          - 6379
        options: >-
          --health-cmd "valkey-cli ping"
          --health-interval 5s
          --health-timeout 3s
          --health-retries 20
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - name: Verify the pinned Redis service
        run: |
          docker exec "${{ job.services.redis.id }}" valkey-cli ping
          docker exec "${{ job.services.redis.id }}" valkey-server --version | grep -F "v=8.0.14"
      - name: Run the two-instance gate
        env:
          SESSION_STORE: redis
          REDIS_URL: "redis://127.0.0.1:${{ job.services.redis.ports[6379] }}/0"
          REDIS_KEY_PREFIX: "leodis:test:${{ github.run_id }}:${{ github.run_attempt }}:"
          VAPID_PUBLIC_KEY: ${{ secrets.LEODIS_TEST_VAPID_PUBLIC_KEY }}
          VAPID_PRIVATE_KEY: ${{ secrets.LEODIS_TEST_VAPID_PRIVATE_KEY }}
          VAPID_SUBJECT: "mailto:test@example.invalid"
          ADMIN_CODE: ${{ secrets.LEODIS_TEST_ADMIN_CODE }}
          TICK_INTERVAL_MS: "500"
        run: node tools/two-instance-check.js
```

Notes:

- The service container publishes port 6379 to a random host port. The workflow reads the mapped port from `job.services.redis.ports[6379]`, so it does not collide with a runner service or a parallel job.
- The health check runs `valkey-cli` inside the service container. The version check uses the container ID exposed by `job.services.redis.id` and fails the job if `valkey-server --version` does not contain `v=8.0.14`; do not assume `valkey-cli` is installed on the runner.
- Test-only VAPID keys and the admin code come from repository secrets. Never commit them or print them in the workflow.
- The job runs from `server`, matching the harness path `server/tools/two-instance-check.js`. Keep that working directory if the harness assumes the server package root.
- This job covers Gate A, which does not need persistence. Gate B must not reuse a default service container for MP-12: the Redis restart case needs AOF with `appendfsync everysec` and a data directory that survives the restart. Use a separately started disposable container with those flags, or a dedicated failure job with the same pinned image.
- A service container that merely starts successfully is not a test pass. The harness must run the required cases and produce the evidence summary.

### Test harness

`server/test/multi-process.test.js` is the committed regression subset: it starts two real server processes, waits for `/healthz`, checks both instance heartbeats, exercises the basic cross-process flow and cleans up its Redis prefix. It does not cover every case below and does not write the full evidence summary.

The full harness should live at `server/tools/two-instance-check.js` or an equivalent test-only path. It must:

- Start or connect to A and B, wait for both `/healthz` responses, and record their instance identities from startup logs.
- Make requests with Node's built-in `fetch`; no browser is needed.
- Choose the instance explicitly for every request. Do not use a single base URL and rely on DNS or a proxy to spread traffic.
- Fail on an unexpected status, a missing field, a duplicate event or a 404 for a session that was just created on the other instance.
- Not retry a mutation automatically. A retry would hide a lost update. Only a case that explicitly tests client retry may retry.
- Use a barrier for concurrency cases so requests start together rather than in a loop.
- Record method, normalised path, instance, status and latency, but never record bearer tokens, player positions, push subscription bodies, VAPID private keys or the Redis URL.
- Write a machine-readable summary with the run ID, commit SHA, Node version, pinned Redis image tag and runtime version, instance IDs, case results and failure details.
- Clean up in a `finally` block: stop both servers, delete only keys under the run prefix using `SCAN` and `UNLINK`, then stop the disposable Redis. Preserve logs and the summary on failure.

### Test data and timing

- Every case creates its own session. Do not reuse a session across cases or make one case depend on another case's session. MP-10 is the exception in that it fills the global cap, so it needs a clean prefix or its own run ID.
- Use two players for normal games. The game needs two players to start; a solo practice session does not exercise hunter assignment.
- Use fixed Leeds coordinates from the default play area. These are test inputs sent through the real API, not synthetic server state.
- Use a normal session config of `durationSeconds: 600`, `revealIntervalSeconds: 60` for cases that must not tick during the test.
- Use `durationSeconds: 60`, `revealIntervalSeconds: 15`, `startingHunterCount: 1` for tick-lease cases. These are the current minimum timing values.
- Use real timers. Do not inject a fake clock into a two-process test. Record actual elapsed times and allow a reasonable local tolerance.
- Long-poll wake must be observed within 2 seconds of the mutation. A heartbeat non-wake must still be pending after 1.2 seconds.
- For the tick cases, wait at least one full interval plus 1 second before reading events. For the session-end case, wait at least the configured duration plus 5 seconds.

## Gate A: functional two-instance cases

| Case | Purpose |
| --- | --- |
| MP-01 | Create on A, join and read on B |
| MP-02 | Complete a game while alternating instances |
| MP-03 | A long poll on A wakes on a change committed by B |
| MP-04 | A heartbeat-only write does not wake a long poll |
| MP-05 | An admin token issued by A is accepted by B |
| MP-06 | Login throttling is shared across both instances |
| MP-07 | VAPID public keys match; real-device push continuity is checked separately |
| MP-08 | Tick leases prevent duplicate reveal, capture and end events |
| MP-09 | Concurrent mutations from both instances lose no updates |
| MP-10 | The 500-session cap is global, not per process |

### MP-01: Shared create, join and read

1. Read `/healthz` from A and from B and record the global session count as the baseline.
2. Create a session on A with the normal config.
3. Join player one on B.
4. Read the session from A and from B.
5. Read `/healthz` from both instances again.

Assertions:

- The create succeeds and returns a session code and organiser token.
- The join succeeds and returns a player ID and player token.
- Both session reads return 200, the same code, phase `lobby` and one player.
- Both health responses report the same global session count, and it is exactly one more than the baseline.
- No request returns 404.

### MP-02: Complete game across instances

1. Create the session on A.
2. Join player one on B and player two on A.
3. Start the session on B with the organiser token.
4. Sync player one on A and player two on B with `waitMs: 0`.
5. Capture player two's current sequence, announce a message on A, then sync player two on B with that previous sequence.
6. End the session on B and sync player one on A.

Assertions:

- Start succeeds and both players see phase `running`.
- Each player sees their own ID in `snapshot.you` and exactly one hunter is assigned.
- The announce appears exactly once in the events returned to player two, with a sequence greater than the captured baseline.
- End succeeds and player one sees phase `ended`.
- Every request succeeds; there are no 404s and no lost organiser or player authentication across instances.

### MP-03: Cross-instance long-poll wake

1. Create and start a session with the non-ticking config.
2. Sync player one on A with `waitMs: 0` and record the current sequence as the baseline.
3. Start a long poll on A with `waitMs: 5000` and the baseline sequence.
4. Wait 500 ms, then confirm through Redis `PUBSUB NUMSUB` that the adapter has at least one subscriber on the session's change channel. Use the exact channel key created by the adapter and record it in the summary.
5. Announce on B while the A request is still pending.
6. Await the long poll.

Assertions:

- The long poll does not return before the announce; a baseline with no observable change must not wake it.
- The long poll returns 200 within 2 seconds of the announce.
- The response has `unchanged: false`, a sequence greater than the baseline, and the announce event exactly once.
- The subscriber count was at least one before the announce. This proves the instance registered a subscription, even though the one-second sequence poll remains a fallback if pub/sub delivery is delayed.

Record the wake latency. A wake that only arrives after the one-second fallback is still a pass for correctness, but it should be noted separately because it means the pub/sub path was not the likely cause.

### MP-04: Heartbeat does not wake a long poll

1. Create and start a session with the non-ticking config.
2. Start a long poll for player one on A with `waitMs: 3000`.
3. After 500 ms, sync player two on B with `waitMs: 0` and no position, action or ranging data. This is a heartbeat-only request.
4. Wait another 1.2 seconds and check whether the long poll has settled.
5. Announce on B to release the long poll.

Assertions:

- The heartbeat-only sync succeeds.
- The long poll is still pending 1.2 seconds after the heartbeat. A heartbeat must update presence or version state if needed, but it must not increment the observable sequence or wake waiters.
- The long poll then returns with the announce event, not a heartbeat event.
- The announce appears exactly once.

### MP-05: Shared admin authentication

1. Create a session on A with the normal config and record its code.
2. Log in to the admin panel on A with the test admin code.
3. Use the returned admin token to list sessions on B.
4. Create a second session through the admin route on B using the same token and a `{ config: { ... } }` body.
5. List sessions on A and confirm the new session is present.

Assertions:

- Login succeeds on A and returns an admin token.
- The B list request returns 200, not 401, and includes the session created in step 1.
- The admin create request on B succeeds.
- The A list request includes the session created on B.
- The token is opaque in logs and artifacts; the raw token never appears in captured output.

### MP-06: Shared login throttling

1. Use a wrong admin code for three failed logins on A and two failed logins on B.
2. Send a sixth failed login to either instance.

Assertions:

- The first five failures return 401.
- The sixth failure returns 429 on whichever instance receives it. A per-process counter that lets the sixth attempt through is a failure.
- The test uses one driver process so the source address is stable. If the server derives the throttle key from a forwarded address, configure the test environment so both instances see the same client identity.
- Cleanup removes only the run prefix's throttle keys. Do not wait for a production-length lockout if the key can be safely removed under the test prefix.

### MP-07: VAPID keys and push continuity

Automated part:

1. Request `/v1/push/key` from A and from B.

Assertions:

- Both responses report push enabled.
- The public keys and subjects are identical.
- The private key is never returned.

Manual real-device part, required before an event but not part of CI:

1. Subscribe a real browser or phone through instance A.
2. Trigger a proximity warning through instance B.
3. Confirm the notification arrives on the device.

This is the only honest way to test real push delivery without substituting a fake push service. The automated key check proves configuration consistency, not delivery. Record the device, browser, run ID and timestamp; do not record the subscription endpoint or keys.

### MP-08: Tick leases

Run each subcase in its own session.

MP-08A, reveal:

1. Create and start a two-player session with `revealIntervalSeconds: 15` and `durationSeconds: 60`.
2. Immediately after start, sync on A with `waitMs: 0` and record the sequence as the baseline.
3. Wait 16 seconds.
4. Sync on A and on B with the baseline sequence.

Assertions:

- The new events contain exactly one `reveal` event.
- Both instances report the same reveal sequence and the same number of new events.
- A duplicate reveal from both tick loops fails the case.

MP-08B, capture:

1. Create and start a two-player session with `captureRadiusMetres: 12` and the same short timing.
2. Read the roles, then send positions for the hunter and runner at the same Leeds coordinate, alternating the two instances.
3. Wait 2 seconds, then sync on both instances.

Assertions:

- Exactly one `capture` event is present.
- The runner is converted exactly once and the phase is consistent on both instances.
- A duplicate capture or a second conversion fails the case.

MP-08C, end:

1. Create and start a two-player session with `durationSeconds: 60`.
2. Wait 65 seconds.
3. Sync on both instances.

Assertions:

- Exactly one `end` event is present.
- Both instances report phase `ended` and the same outcome.
- A duplicate end event or a still-running phase fails the case.

These cases take real time. Do not shorten them with a fake clock; the lease race is part of what is being tested.

### MP-09: Concurrent mutations

1. Create and start a session with the non-ticking config.
2. Send twelve announce requests concurrently, alternating A and B, with a distinct message in each.
3. Read the full event list from A and from B.

Assertions:

- All twelve requests succeed. A lock timeout or 503 under this small local load fails the case; the adapter is expected to serialise and retry.
- The final event list contains each of the twelve messages exactly once.
- The sequence increases by at least twelve and is identical on both instances.
- No mutation is lost or applied twice.

### MP-10: Global session cap

1. Start on a clean prefix, or give this case its own run ID. It cannot share a prefix with cases that leave sessions open.
2. Create 500 empty sessions, alternating A and B.
3. Attempt to create session 501 on A.
4. Attempt to create session 501 on B.
5. Read `/healthz` from both instances.

Assertions:

- The first 500 creates succeed.
- Both 501st attempts return 503 with the documented capacity error; they do not create a session.
- Both health responses report 500 sessions.
- Cleanup removes the run prefix without affecting any other keys.

This is intentionally a real 500-session test. A per-process cap would allow more than 500 across the fleet and must fail the case.

## Gate B: two-instance failure cases

These cases are required before a real event. They use the same topology and the AOF-enabled Redis. They do not replace the full failure matrix in the design; Redis restart and sequence regression remain a separate Phase 4 blocker because the reset contract is not yet specified.

### MP-11: Kill an idle instance

1. Create and start a session; commit one announce and verify it on B. Confirm no mutation is in flight.
2. Start a long poll on A.
3. Kill A with an uncatchable process termination: `SIGKILL` on Linux/macOS/WSL, or `Stop-Process -Force` on Windows. Record the method.
4. Wait for the long-poll connection to fail, then wait the documented lease TTL plus 2 seconds.
5. Retry the client sync on B with the last known sequence.
6. Announce again on B and sync on B.

Assertions:

- The long poll on A fails or is aborted; the client can retry on B.
- B returns the committed state, including the first announce exactly once.
- B can mutate the session after the recovery window; it is not left permanently unavailable.
- No duplicate event is produced by the failover.
- The test records the recovery time and compares it with the documented lease TTL.

This case deliberately kills an idle instance. It does not prove that a lock held by a process killed mid-mutation is recovered safely; that requires a controlled lock-holder pause or kill and is tracked in [Design gaps exposed by this plan](#design-gaps-exposed-by-this-plan). Do not describe MP-11 as a stale-writer test.

### MP-12: Redis unavailable

1. With both instances running and a session in progress, stop Redis.
2. Request `/healthz` from both instances.
3. Request the session and a sync from both instances.
4. Attempt to create a new session.
5. Restart Redis with its AOF data intact and wait for reconnection.
6. Sync the existing session again.

Assertions:

- `/healthz` still returns 200 on both instances; liveness must not depend on Redis.
- Session reads, syncs and creates return 503 while Redis is unavailable. They must not return stale state from a local cache or fall back to the file store.
- The error body uses the documented shared-store error code and does not expose the Redis URL or credentials.
- After Redis returns, a sync succeeds and the session state is present.
- The test records the outage duration and any reconnect delay.

## Evidence and pass/fail rules

A Gate A or B run passes only when:

- Every required case passes. A skipped, blocked or "not run" case is a failure for the gate.
- No case was retried to hide a failure. Explicit client retries in MP-11 are allowed and recorded.
- No unexpected 404, 401, 500 or stale 200 response occurred.
- The event counts and sequence checks are identical across both instances.
- The test summary includes the commit SHA, run ID, Node version, pinned Redis image tag, Redis server and runtime version, persistence mode, instance IDs, case durations and wake/recovery latencies.
- The captured logs contain no bearer tokens, player tokens, VAPID private key, admin code, Redis URL, precise positions or push subscription endpoints.
- The cleanup completed; if it did not, the run is marked failed even if the assertions passed.

A failure must include the case ID, the request that failed, the expected and actual status or field, the instance, the elapsed time and the relevant log excerpt with secrets removed. Do not "fix" a failure by changing the expected result unless the design document is updated first.

## Security checks

- Use a disposable Redis instance with no production data.
- Keep Redis on loopback or a private network; never expose it publicly for a test.
- Store test secrets only in process environment variables. Do not commit a `.env` file.
- Do not log request bodies, authorization headers or coordinates. The harness records only normalised paths and status codes.
- Delete only keys under the run prefix. Never run `FLUSHALL`, `FLUSHDB` or a broad `KEYS *` cleanup.
- Treat a raw admin token, player token or VAPID private key in a log as a failed security check, even if the functional case passed.

## Design gaps exposed by this plan

These are unresolved design or implementation items that must be settled before the relevant case can be automated:

1. **Sequence reset field.** Implemented as `reset: true` in the sync response when the client's cursor is ahead of the current sequence. It still needs a published contract and the Phase 4 restart test.
2. **Hosted instance identity.** The server records an instance identity, startup log line and Redis heartbeat. A request-correlated instance ID log field is still not wired, so Gate C cannot attribute individual requests to A or B yet.
3. **Lock-holder pause.** The stale-writer test needs an OS-level pause or kill of a process holding a lock. MP-11 only kills an idle instance, so it does not cover that race; a precise mid-mutation pause needs a Linux runner or an agreed process-control method. Do not add a production test hook that lets HTTP callers pause a lock.
4. **Pub/sub versus fallback observability.** `PUBSUB NUMSUB` can prove a subscription exists, but not which path woke a long poll. If the team needs to prove the immediate path, add a bounded internal counter or structured log for wake reason; do not infer it from a single latency sample.
5. **Readiness semantics.** Implemented: `/healthz` stays 200 when the store count fails, reports `readiness: "unavailable"`, and game routes still return 503. The deployment health check uses `/healthz`; a hosted outage test is still outstanding.
6. **Capacity test cost.** MP-10 creates 500 real sessions. It needs a disposable Redis with enough memory and a cleanup procedure that cannot touch other prefixes.

## What this plan does not prove

- It does not prove Redis restart recovery, bounded loss or sequence regression. Those remain Phase 4 work and are blocked on the reset contract.
- It does not prove 250-player throughput, sustained load, CPU, memory, Redis latency or egress. Those are Phase 5 load tests.
- It does not prove Render's router preserves the same behaviour. Gate C must repeat the functional smoke after deployment.
- It does not prove real push delivery automatically. MP-07's device check is manual and must be recorded separately.
- It does not make a shared production deployment supported. The live service stays single-process and file-backed until Gates A, B and C and the load gate pass.
