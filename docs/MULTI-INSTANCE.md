# Multi-instance scaling with a shared session store

**Status: implemented in the server; not deployed in shared mode.** `SESSION_STORE=redis` now uses
a real Redis/Valkey shared store, shared admin authentication and throttling, cross-instance long
polls and tick leases. The live Render service still runs one process with the file-backed store,
so do not raise its instance count: each instance would have a separate set of games. This document
records the design, the implementation and the gates that remain before a shared deployment.

**Verified locally on 2027-01-02:** 226 tests pass against Redis 7.0.15, with 100.00% line coverage,
about 93.3% branch coverage and 97.51% function coverage. One test starts two real `node src/index.js`
processes on separate ports against one Redis server and verifies create, join, start, sync, a
cross-process long poll and an admin token used across processes. Not yet run: Valkey 8, a hosted
two-instance Render deployment, a Redis AOF restart, an instance kill or the 250-player load gate.

Last updated: 2027-01-02.

## Decision in brief

Move authoritative live sessions into a Redis-compatible shared store and make the HTTP tier
stateless. The design uses:

- one checksummed JSON document per session as the authoritative state;
- a per-session distributed lock plus compare-and-set version, so a stale lock holder cannot
  overwrite newer state;
- a separate monotonic change sequence for long polls, so heartbeats do not wake every waiting
  player;
- Redis pub/sub for immediate cross-instance wake-ups, with a cheap sequence poll as a fallback;
- short per-session tick leases, so timers, reveals and proximity captures are not evaluated once
  per instance;
- shared admin authentication and login throttling;
- paid Redis persistence with a recovery point of at most one second.

This would remove the single-instance restriction without sticky sessions. It does not make one
250-player hunt faster on its own: a hunt is still one serialized session document. A larger
instance or a change to the snapshot protocol is the route to a faster single hunt.

## What the default file mode does

The original file-backed mode remains the default and still works as a single process. These are
the process-local pieces that a shared deployment must not rely on:

| Area | File-mode implementation | What breaks with two file-backed instances |
| --- | --- | --- |
| Sessions | A `Map` inside `SessionStore` | Each process has different sessions; a code created on A returns 404 on B |
| Long polls | `Session._waiters` in process memory | A change committed on A never wakes a poll held by B |
| Ticks | Every process runs `store.tickAll` | Two processes evaluate the same timers, reveals and captures |
| Persistence | `DATA_DIR/state.json` on the local filesystem | Each instance writes its own file; there is no shared authority |
| Admin auth | Opaque token hashes in `AdminAuth` memory | A login on A is rejected on B |
| Admin throttle | In-memory counter per process | The attempt limit is multiplied by the instance count |
| Web Push keys | Generated per process when VAPID variables are absent | A subscription created against A's public key fails when B sends the push |
| Session count | Local `store.size` | The 500-session cap applies per process instead of globally |

The file-backed service is correct because all of those pieces live in one process. Scaling it
without changing them would not be a bigger version of the same service; it would be several
unrelated services behind one hostname. The implemented Redis mode replaces every row with a
shared counterpart in `server/src/redis-store.js`, `server/src/redis-admin.js` and the async
repository seam in `server/src/repository.js`.

## What the evidence says

The local load test held 250 sync requests per second with zero errors and p95 38 ms; a 300-player
run held 300 requests per second at p95 26 ms. On Render's free instance, 100 players held
100 syncs per second at p95 505 ms, but 250 players fell to 122 syncs per second at p95 2.8 s
(`docs/SERVER.md`, `docs/ROADMAP.md`). That is a CPU and per-snapshot cost problem before it is a
routing problem.

Two conclusions follow:

1. For one 250-player hunt, a larger single instance is the cheapest experiment. It avoids the
   shared-store round trip and the serialization of the whole session on every sync.
2. Multi-instance scaling is the right answer for concurrent hunts, rolling deploys and instance
   failure. It is not a guarantee that one hunt gets faster.

The design therefore keeps a benchmark gate. If whole-document writes cannot meet the target on
two instances, the fallback is session ownership with a routing layer, not more instances of the
same hot-path design.

## Goals

- Any instance can serve any request for any session, with no sticky sessions.
- At most one committed mutation per session version, even when locks expire or instances pause.
- Long polls wake across instances, without waking every waiter on every heartbeat.
- Timers, reveals, captures and session end run once logically, not once per instance.
- An instance can disappear without losing committed state beyond the Redis recovery point.
- Admin login, throttling and push key use work across instances.
- The existing file-backed mode keeps working for local development and tests.
- Rollout is feature-flagged and reversible until the shared path has passed real load and failure
  tests.

## Non-goals

- Splitting one live session across several instances. One hunt remains one session actor and one
  serialized mutation stream.
- Multi-region active-active operation or cross-region replication.
- Exactly-once Web Push delivery. Push remains best effort.
- Offline play or a local fallback that serves stale state when Redis is unavailable.
- Changing the game rules, the visibility model or the client contract beyond the sequence-reset
  handling described below.
- Redis high availability or automatic Redis failover. One paid Key Value instance remains a shared
  dependency; persistence supports recovery, not zero-downtime Redis failure.

## Hosting constraints

- Render load-balances traffic evenly across instances, so the design cannot rely on a player's
  requests reaching the same instance ([Render scaling](https://render.com/docs/scaling)). Every
  instance must be able to serve every request, or the service needs its own routing layer.
- Manual scaling is available on all workspaces; autoscaling requires Pro or higher
  ([Render scaling](https://render.com/docs/scaling)).
- Render Key Value is Redis-compatible (Valkey 8 for new instances) and exposes an internal URL
  for same-region services over the private network. Internal connections are unauthenticated by
  default and can be configured to require authentication
  ([Render Key Value](https://render.com/docs/key-value)).
- Paid Key Value supports disk-backed persistence; free instances do not. The Journal + Snapshot
  mode uses `appendfsync everysec`, so up to the last second of writes can be lost on restart or
  failure. Paid data is encrypted at rest with AES-256
  ([Render Key Value](https://render.com/docs/key-value)).
- At the time of writing, a 256 MB Key Value instance with 250 connections costs $10/month. Web
  instances cost $7/month for 0.5 CPU and 512 MB, or $25/month for 1 CPU and 2 GB. Hobby includes
  5 GB of bandwidth per month; Pro includes 25 GB ([Render pricing](https://render.com/pricing)).
- The free web plan is limited to 512 MB, a fraction of a CPU and one instance; free Key Value has
  no persistence ([Render free](https://render.com/docs/free),
  [Render scaling](https://render.com/docs/scaling)). Neither is suitable for a durable
  multi-instance event.

### Bandwidth is a separate ceiling

At 250 players syncing at 1 Hz, public egress is:

    250 x snapshotBytes per second

A 10 KB uncompressed snapshot is 2.5 MB/s, or about 9 GB per hour before HTTP compression. That
exceeds Hobby's included 5 GB before a long event is over. Multi-instance does not reduce this:
every player still receives a snapshot. Before a 250-player event, measure the real
`Content-Length` distribution, decide whether compression or delta snapshots are required, and
choose a bandwidth allowance that covers the event. This is a prerequisite for the event, not a
reason to add instances.

## Options considered

| Option | Shape | Strengths | Costs | Verdict |
| --- | --- | --- | --- | --- |
| A. Redis authoritative state | Every instance loads, mutates and saves the session under a lock | No sticky sessions; HTTP instance failover; simplest deployment; one source of truth | Whole-document read/write on every sync; Redis latency and persistence window; async request refactor | **Selected; implemented in the server, not deployed** |
| B. Session ownership plus routing | One instance owns a session; a gateway or direct private routing sends requests to it | Keeps today's in-memory hot path; good for many concurrent hunts | Needs a routing layer, owner registry, leases and failover; Render spreads requests across instances; direct instance addressing is more brittle | Fallback if A fails its write-amplification gate |
| C. PostgreSQL authoritative state | A row per session locked with `SELECT ... FOR UPDATE` | Durable transactions and familiar tooling | Large JSONB updates at 250 Hz create heavy WAL and vacuum load; higher latency; connection pressure | Rejected for the hot path |
| D. Vertical scaling only | One larger instance | Cheapest and simplest for one hunt; no distributed state | No failover, no rolling deploy without losing games, no concurrent-hunt scaling | Keep as the first 250-player test, not the end state |

Option A is selected because it is the only design that both removes the single-instance limit and
works with Render's unmodified load balancer. Its risk is concentrated in one measurable place:
the cost of serializing and writing the whole session on every sync.

## Target architecture

    Player phones
        |  HTTPS, POST /v1/sync, up to 25 s long poll
        v
    Render load balancer (even load balancing, stateless requests)
        |                    |
    Node instance A      Node instance B      ... (stateless HTTP tier)
        \                    /
         Render Key Value (private network, paid persistence)
         authoritative session documents, locks, sequence numbers,
         tick leases and pub/sub channels

The HTTP instances keep no authoritative session state between requests. A request may create a
local object to run the game engine, but it must load the latest committed state and commit before
responding. A process restart therefore loses no committed session state.

### Why whole-document state first

The existing `Session` class already round-trips through `toJSON`/`fromJSON` and owns all of the
visibility rules. Storing the whole document keeps one implementation of those rules and makes the
first migration reviewable. Per-player Redis fields or a custom delta format would be a second
game-state representation to keep in sync, before the team has measured whether it is needed.

The whole-document design has a known ceiling: every sync reads and writes an object proportional
to the number of players. The benchmark gate in the rollout plan decides whether that ceiling is
acceptable. If it is not, the next step is per-player records or Option B, not unmeasured
horizontal scaling.

Heartbeats are the worst case. Every sync currently refreshes `lastSeenAt`, so a literal adapter
would rewrite the whole session for a player who did nothing but stay connected. Phase 0 measures
that write amplification separately from position and action traffic. If it dominates, liveness
moves to a per-player key with a TTL before the two-instance gate; that is a design change, not an
optimisation to assume away.

## Redis data model

All keys use a configurable prefix, shown here as `leodis:`. The prefix lets integration tests
share a real Redis instance without colliding with development data.

| Key | Type | Purpose |
| --- | --- | --- |
| `leodis:session:{code}:state` | String | Checksummed JSON envelope containing the authoritative `Session` |
| `leodis:session:{code}:version` | String integer | Increments on every successful state write; used by compare-and-set |
| `leodis:session:{code}:seq` | String integer | The session's observable change sequence; used by long polls |
| `leodis:session:{code}:lock` | String | Random lock token with a millisecond expiry |
| `leodis:session:{code}:tick` | String | Short tick-lease token naming the instance that may tick |
| `leodis:session:{code}:changed` | Pub/sub channel | Published only when `seq` increases |
| `leodis:sessions:active` | Sorted set | Session codes scored by their next tick time |
| `leodis:admin:token:{hash}` | String | Admin token hash with a two-hour expiry |
| `leodis:admin:login:{client}` | String integer | Login failure counter with a short expiry |
| `leodis:instance:{id}:heartbeat` | String | Instance liveness for diagnostics; short expiry |

The state, version and sequence keys share one expiry, set beyond the session retention window.
The active set is authoritative for discovery; the sweep removes entries whose session has ended
or expired.

### State envelope

    {
      "version": 1,
      "checksum": "<sha-256 hex over JSON.stringify(payload)>",
      "payload": {
        "savedAt": "2027-01-01T12:00:00.000Z",
        "session": { "...": "Session.toJSON()" }
      }
    }

The checksum catches a truncated or corrupted value and any mismatch between the stored payload and
its checksum. A value that fails verification is not loaded as a half-game: the request fails with
a server error, the event is logged without the payload, and the instance does not overwrite the
bad value. The existing whole-store snapshot envelope is not reused because it wraps an array of
sessions; the checksum method is the same.

A session document must contain only authoritative state. Waiter promises, in-flight push
bookkeeping and other transient fields must not be serialized. `Session.toJSON()` currently
excludes `alertQueue`, and the adapter must keep it that way: the `drainAlerts()` mutation after a
response must not be replayed by the next instance. This is a required audit before the Redis
adapter is enabled, not an optional cleanup.

## Mutation protocol

Every mutating request follows the same shape. The exact callback differs by endpoint; the
concurrency rules do not.

    token = 128-bit random lock token
    acquire:
      SET lock token NX PX 5000
      if not acquired, wait with jitter until a 2 s deadline
      if still not acquired, return 503 session_busy

    try:
      repeat at most 3 times:
        state   = GET state
        version = GET version
        session = verifyChecksumAndDecode(state)
        result  = applyMutation(session, now)

        nextState = encodeWithChecksum(session)
        if CAS(version, nextState, version + 1, session.seq):
          if session.seq increased:
            PUBLISH changed session.seq
          return result
        // Another writer committed after this read. This attempt did not commit,
        // so re-read and apply the mutation to the latest state.

      return 503 session_contended
    finally:
      release lock only if its value still equals token

The compare-and-set is atomic in a Lua script: it checks the expected version, writes the new state
and version, writes the new sequence, and returns success. The lock avoids a thundering herd; the
compare-and-set is the correctness guard when a lock expires, a process pauses, or a network delay
outlives the lock TTL.

Lock TTL is five seconds by default. No third-party I/O, push delivery or long wait may happen while
the lock is held. The mutation callback is CPU-only and bounded; all I/O in the mutation path is to
Redis, including lock acquisition and release, state reads, compare-and-set and the change publish.
If a future game rule needs external I/O, it moves outside this critical section.

A compare-and-set failure means the attempt did not commit, so re-applying the callback to the
latest state is safe for the current game methods. Mutation callbacks must be free of external
side effects because a conflict re-applies them; a retried callback may recompute randomness, but
only the committed result is persisted and returned. Push delivery, logging and alert delivery
happen only after a successful commit. Client-level retries of non-idempotent actions
(such as join or rematch) can still duplicate work, exactly as they can today. Per-request
idempotency keys are a later improvement, not a substitute for the lock.

### Reads

Read-only endpoints (lobby summary, status page, admin list) read and verify the state without the
lock. They return one consistent committed version; they do not need to block writers. A read that
races a write may see the previous version, which is acceptable for those views.

`POST /v1/sync` is a mutation because it records a heartbeat and may update a position or apply an
action. It always takes the lock. The response snapshot is built from the local object that was
committed, after the lock is released. Another instance may commit a later version in the meantime,
but this response represents the version this request committed. The design must not hold the lock
while serializing a 250-player response.

## Long polls across instances

The current `Session.waitForChange` waiter set is process-local. In Redis mode:

1. Ensure this instance is subscribed to `leodis:session:{code}:changed`. Subscriptions are
   reference-counted per code and removed when the last local waiter leaves.
2. Apply the sync mutation under the lock. Record whether the session sequence increased and the
   player's action/position results.
3. If `session.seq > sinceSeq`, return the snapshot immediately.
4. Otherwise wait for a pub/sub message with a sequence greater than `sinceSeq`, a one-second poll
   of the small `seq` key, or the requested timeout (maximum 25 seconds). The sequence poll is the
   safety net for a dropped pub/sub message or a reconnect; it never reads the full state while
   the sequence is unchanged.
5. On wake or timeout, read the latest state without the lock, authenticate the bearer token
   again, and build the per-viewer snapshot.

The sequence is separate from the state version on purpose. A heartbeat writes `lastSeenAt` and
therefore changes the state document, but it does not change what other players can observe. If
every state write published a wake-up, 250 heartbeats per second would wake every long poll 250
times per second. Only `Session.seq` changes publish, so the long-poll load follows observable
events rather than raw request volume.

A stale pub/sub message is harmless: it carries a sequence that may already be covered by
`sinceSeq`, and the waiter continues. A missed message costs at most one second of latency.

## Timers, reveals and captures

Each instance runs a lightweight tick loop:

- Read due session codes from `leodis:sessions:active` (scored by next tick time).
- Try to acquire the short `tick` lease for a due code with `SET NX PX 1500`.
- If acquired, run the normal mutation protocol with `session.tick(now)`, write only if the
  session changed, update the next tick score, and let the lease expire or release it.
- If not acquired, another instance owns this tick; do nothing.

This distributes timers across instances and avoids a single global ticker becoming the next
bottleneck. If a tick lease holder dies, its lease expires; another instance takes over after at
most the lease TTL. The game may pause ticks for that short interval, so the TTL is a deliberate
latency/recovery trade-off.

Duplicate ticks are still made safe by the state lock and the game engine's catch-up behaviour:
a reveal advances `nextRevealAt`, a captured runner is no longer an active target, and session end
is idempotent. Tests must prove no duplicate reveal, capture or end event survives a lease race.

The sweep (ended-session retention and empty-lobby cleanup) uses one short global sweep lease. It
is infrequent and does not need per-session distribution.

## Create, capacity and session discovery

Session creation must be atomic across instances. A Lua script:

1. checks that the active set has fewer than the global 500-session cap;
2. creates `state`, `version` and `seq` only if the candidate code does not exist;
3. adds the code to the active sorted set;
4. returns whether the code was claimed.

The caller retries a small number of fresh codes on collision and returns `503 no_codes` if none
succeed, matching today's behaviour. The organiser token is generated by the application and only
its hash is stored inside the session document.

The active set is also the source for `/healthz` session counts and the admin session list. A
summary read may scan up to 500 session documents; if that becomes measurable, a small index hash
can be added later. It is not needed for the first correct implementation.

## Admin authentication and Web Push

The current admin bearer tokens are opaque random values whose hashes live in one process. In
shared mode, the login path writes the token hash to Redis with a two-hour expiry and the
authentication path reads it. This preserves opaque tokens and revocation without introducing a
new signing secret. The admin login failure counter also moves to Redis, keyed by client address,
so five failures per minute remain five across the fleet rather than five per instance.

Web Push must use the same VAPID key pair on every instance. If either VAPID variable is missing
in shared mode, startup must fail rather than generate a new pair. A subscription created against
one instance's public key is tied to that application server key; a push signed with a different
VAPID key is rejected by the push service, so per-process generation is incompatible with
horizontal scaling.

Proximity alerts remain fire-and-forget. The outbound push is sent after the response and never
holds the session lock. The shared-state audit must ensure a drained alert queue cannot be
delivered twice by a later request.

## Failure behaviour

| Failure | Expected behaviour |
| --- | --- |
| An HTTP instance is killed | Its locks and tick leases expire; other instances serve subsequent requests. The in-flight request may fail and the client retries. |
| A lock holder pauses past the TTL | Compare-and-set rejects its stale write; it re-reads or returns a contention error. It cannot overwrite a newer state. |
| Redis is unreachable | Requests fail with 503; the instance does not serve local stale state. The client keeps retrying. |
| Redis restarts with Journal + Snapshot | State may rewind by up to one second of writes. The service reconnects and resumes. Any sequence regression is handled explicitly (below). |
| A pub/sub message is lost | The one-second sequence poll wakes the waiter. |
| A tick lease holder dies | Another instance claims the tick after the lease TTL. Timers pause briefly, then catch up. |
| Redis reaches its memory limit | The instance must use `noeviction`; writes fail rather than silently evicting a live game. Monitoring alerts before this point. |
| Two instances create the same code | The atomic create script allows one; the other retries a fresh code. |

The design removes HTTP instance affinity, not Redis as a dependency. A single Key Value instance is
a shared availability boundary: while it is unavailable every game request returns 503, and recovery
depends on the paid persistence and the managed service recovering. Multi-node Redis or automatic
failover is a separate design and is not assumed by the cost model or the acceptance gate.

### Sequence regression after recovery

Redis persistence can lose the last second of writes. If that second contained a sequence
increase, a client may reconnect with a cursor higher than the restored session's `seq`. The current
comparison `seq > sinceSeq` would then remain false until the game caught up, stalling the client's
long poll.

The shared implementation must detect `sinceSeq > session.seq`, treat the client's cursor as
reset, return a full snapshot with an explicit reset signal, and have both clients clear their
local event log. This is a small API addition and must be covered by a real Redis recovery test.
It is safer than pretending the missing events can be reconstructed.

## Deployment and configuration

In the target design, the file-backed mode stays the default:

    SESSION_STORE=file       # default single-instance mode
    DATA_DIR=./data

Shared mode is explicit:

    SESSION_STORE=redis
    REDIS_URL=redis://...    # Render internal URL; secret
    REDIS_KEY_PREFIX=leodis:
    INSTANCE_ID=...          # Render injects RENDER_INSTANCE_ID; fallback is a random id
    VAPID_PUBLIC_KEY=...
    VAPID_PRIVATE_KEY=...
    VAPID_SUBJECT=mailto:...

`RENDER_INSTANCE_ID` is a default Render environment variable; the random fallback keeps local
development working ([Render environment variables](https://render.com/docs/environment-variables)).

Startup in shared mode must:

- connect and `PING` Redis before listening;
- refuse to start without both VAPID keys, and verify that the public and private halves match;
- log the instance id and key prefix, never the Redis URL or session payloads;
- fail closed if Redis disconnects rather than falling back to a local map;
- use a Redis client with automatic reconnect and a separate subscriber connection.

The selected client is `ioredis`, which Render documents for Key Value connections
([Render Key Value](https://render.com/docs/key-value)). This breaks the server's current zero
runtime-dependency property. The trade-off is accepted for shared mode: a production shared store
needs a maintained client with Lua, pub/sub and reconnect support. The package lock must be
committed, and CI must install dependencies before running the suite.

Render deployment:

- Add a paid Key Value instance in the same region as the web service.
- Use the internal URL and enable internal authentication.
- Set `maxmemory-policy` to `noeviction`; a live session must never be evicted to make room for a
  cache entry.
- Set the service to two instances only after the shared path passes the two-instance tests.
- Do not use the free Key Value plan for real games: it has no persistence
  ([Render Key Value](https://render.com/docs/key-value)).
- Use `/healthz` as the platform health check. It stays live during a Redis outage, reports
  `readiness: "unavailable"` when the store cannot be read, and game routes return 503 rather than
  sending every instance into a restart loop.

A rolling deploy becomes safe because a new instance can load any session from Redis. A rollback
to file mode is not seamless: it loses the shared live sessions. Roll back only in a maintenance
window, or keep the last Redis-backed deployment available until the event ends.

## Cost model

Approximate monthly compute, before bandwidth overage:

| Topology | Web | Key Value | Total |
| --- | --- | --- | --- |
| Two small instances (shared) | 2 x $7 = $14 | $10 (256 MB) | $24 |
| One larger instance (shared) | 1 x $25 (1 CPU, 2 GB) | $10 | $35 |
| Two larger instances (shared) | 2 x $25 = $50 | $10 | $60 |

Prices are from [Render pricing](https://render.com/pricing) at the time of writing. Hobby includes
5 GB of bandwidth per month; Pro includes 25 GB and costs $25/month before compute. A 250-player
event can exceed 5 GB quickly, as the bandwidth calculation above shows. Budget for bandwidth and
measure it; do not assume the $24 topology is an event-ready budget.

The 256 MB Key Value plan is sized for many small sessions, not 500 maximum-size ones. At an
average 100 KB per session, 500 sessions occupy about 50 MB before overhead and journal growth; at
300 KB they occupy about 150 MB and leave little headroom. Measure the real document size and set a
capacity alarm well below the plan limit.

## Rollout

Each phase ends with a working repository state and a test result, not a promise.

### Phase 0: Measure before building

- Produce a 250-player session with the real engine and load-test clients, and record the
  serialized session size, the per-viewer snapshot size, and the bytes per sync.
- Measure heartbeat-only sync write amplification separately from a position-bearing sync, using
  the same serialized document size.
- Run the existing local load test at 250 players and record CPU and memory.
- Calculate public egress per hour from the measured snapshot size.
- Decide whether compression or delta snapshots must precede a real event.

Exit: a documented baseline and an explicit bandwidth decision.

### Phase 1: Introduce the storage seam

- Add an async session-repository interface with `create`, `read`, `mutate`, `delete`, `summary`
  and `waitForSeq`.
- Wrap the existing `SessionStore` in a file adapter. The file adapter keeps the current engine and
  snapshot behaviour.
- Refactor HTTP handlers to call the repository instead of calling `store.require` and mutating a
  live object directly.
- Keep every existing test passing without changing game rules.

Exit met: the existing suite passes against the file adapter, and no response changes.

### Phase 2: Redis adapter, single instance

- Implement the Redis repository with the envelope, lock, compare-and-set, sequence and pub/sub
  protocol.
- Add a contract test suite that runs the same invariants against the file adapter and a real Redis
  instance. Do not use a fake Redis as the only integration proof.
- Test checksum failure, lock expiry, compare-and-set conflicts and sequence regression.
- Run the service with `SESSION_STORE=redis` on one instance and compare responses with file mode.

Exit met: all existing tests plus the Redis contract tests pass against a real Redis 7.0.15; one
instance serves the tested game flows from Redis; the file mode is unchanged.

### Phase 3: Two instances and cross-instance long polls

The detailed case-by-case runbook is [`TWO-INSTANCE-TEST-PLAN.md`](TWO-INSTANCE-TEST-PLAN.md).

- [x] Start two server processes against one Redis instance and alternate requests between them.
- [x] Prove joins from both processes, a sync on B against a session created on A, and a long poll
  on A waking on a change committed by B.
- [x] Move admin token storage and login throttling to Redis; a token from one process works on the
  other.
- [x] Require stable VAPID keys in shared mode.
- [ ] Verify Web Push subscription continuity across instances with a real push service.
- [ ] Drive a complete alternating hosted/joined/started/played/ended game with no 404s or lost
  updates.

Exit not yet met in full: the two-process create/join/start/sync/long-poll/admin regression exists
and passes, but the complete alternating game and push continuity still need a run.

### Phase 4: Leases, failure and recovery

- Enable per-session tick leases and verify no duplicate reveal, capture or end event under a lease
  race.
- Kill an instance mid-game and verify recovery within the lock/lease TTL.
- Restart Redis with Journal + Snapshot and verify reconnection, bounded loss and the sequence
  reset path.
- Verify that Redis being unavailable returns 503 rather than serving stale state.

Implemented: per-session tick leases, the Redis-unavailable 503 path and sequence-regression
handling have automated tests against a real Redis. Not yet run: an instance kill, a Redis restart
with AOF, or a real process recovery.

Exit not yet met: the failure matrix above still needs to be exercised with real processes and a
real Redis, not mocked outcomes.

### Phase 5: Load, soak and deployment

- Run 250 players at 1 Hz for at least 10 minutes against two instances; record p95, errors, CPU,
  memory, Redis latency, Redis memory and public egress.
- Run a longer soak with reconnects and at least one instance restart.
- Set the proposed acceptance gate: p95 under 1 second, error rate under 0.1%, no lost committed
  action during instance failure, Redis memory below 70% and public egress within the chosen plan.
  A Redis restart may lose up to the documented one-second window; that is recorded separately, not
  hidden inside the same gate. Confirm these targets before treating them as release criteria.
- Only then deploy the shared mode and update the status language to say multi-instance is
  supported in production.

## Test plan

| Layer | Cases |
| --- | --- |
| Unit | Envelope checksum round-trip and rejection; lock token release; version monotonicity; sequence only increases on observable change; key-prefix isolation |
| Redis contract | Create collision; concurrent mutations from two clients; lock expiry with a stale writer; compare-and-set retry; pub/sub wake; sequence regression; active-set cleanup |
| Multi-process | Two real server processes, one Redis; alternating sync; cross-instance long poll; admin login on A used on B; push key consistency; instance kill and recovery |
| Game correctness | No duplicate reveal, capture, conversion or end event under tick-lease races; visibility rules unchanged for hunters and runners |
| Failure | Redis restart with Journal + Snapshot; Redis unavailable; pub/sub disconnect; lock holder pause |
| Load | 250 players at 1 Hz for 10 minutes on two instances; p95, error rate, CPU, memory, Redis ops/latency, egress |
| Security | No tokens, positions or Redis URL in logs; internal Redis authentication; admin throttle shared; invalid bearer tokens still rejected |

The multi-process row has a passing regression for create, join, start, sync, cross-process long
polling and shared admin authentication, using two real processes and a real Redis 7.0.15 server.
Its push-continuity and instance-kill cases, and the whole failure row, have not run. The concrete
two-instance cases, topology, evidence requirements and pass/fail gates are in
[`TWO-INSTANCE-TEST-PLAN.md`](TWO-INSTANCE-TEST-PLAN.md).

## Security notes

The session document contains player token hashes, push subscriptions and precise positions. Redis
must be reachable only over the private network, with internal authentication enabled. It must not
be exposed through an external URL. Paid Render Key Value encrypts persisted data at rest with
AES-256 ([Render Key Value](https://render.com/docs/key-value)); that does not replace access
control or secret handling.

Do not log session documents, lock values, bearer tokens or the Redis URL. Lock tokens are
capability values for release only and should be random and short-lived. Admin token hashes and
login counters are stored in Redis with expiry, not in a client-readable location.

## Open questions

1. **Budget:** is $24-$60/month plus bandwidth acceptable for the event, or should the first
   250-player test stay on one larger instance?
2. **Recovery point:** is losing up to one second of committed actions acceptable, particularly a
   capture or session end? If not, a durable event journal must be added before production.
3. **Traffic shape:** is the target one 250-player hunt, many concurrent smaller hunts, or both?
   One hunt favours vertical scaling; many hunts favour this design.
4. **Egress:** what is the measured snapshot size, and does the event fit Hobby's 5 GB or require
   Pro's 25 GB or a delta protocol?
5. **Fallback trigger:** what benchmark result would switch the implementation from Redis
   authoritative state to session ownership plus routing?

## References

- [Render scaling](https://render.com/docs/scaling) — manual scaling, autoscaling plans and even
  load balancing across instances.
- [Render Key Value](https://render.com/docs/key-value) — Redis compatibility, private networking,
  authentication, persistence modes and the one-second journal window.
- [Render pricing](https://render.com/pricing) — web and Key Value plan prices, included bandwidth
  and the Hobby/Pro difference.
- [Render free](https://render.com/docs/free) — free-plan limits.
- [Render environment variables](https://render.com/docs/environment-variables) — default variables
  including `RENDER_INSTANCE_ID`.
- [Render private networking](https://render.com/docs/private-network) — private service-to-service
  connectivity.
- `docs/SERVER.md` and `docs/ROADMAP.md` — current API, deployment and load-test results.
