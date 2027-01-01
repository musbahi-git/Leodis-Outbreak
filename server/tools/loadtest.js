// Load test: generates player traffic against an in-process server or a deployed host.
//
// Usage: npm run loadtest -- [players] [seconds] [base-url]
// Defaults to 250 players for 20 seconds, which is the brief's long-term target.
// Leave base-url out to spin up a local server; pass https://leodis-outbreak.onrender.com
// to measure the deployed instance. Remote runs still create their own throwaway session.

import { createServer } from "node:http";
import { createHandler } from "../src/http.js";
import { SessionStore } from "../src/store.js";
import { distanceMetres } from "../src/geo.js";

const PLAYERS = Number.parseInt(process.argv[2] ?? "250", 10);
const SECONDS = Number.parseInt(process.argv[3] ?? "20", 10);
const TARGET = (process.argv[4] ?? "").replace(/\/+$/, "");
const CENTRE = { lat: 53.81083, lon: -1.56111 };
const RADIUS = 270;

if (TARGET) {
  const parsed = new URL(TARGET);
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new Error("The load-test target must be an http or https URL.");
  }
}

function randomPointInArea(rng) {
  const angle = rng() * Math.PI * 2;
  const distance = Math.sqrt(rng()) * RADIUS;
  return {
    lat: CENTRE.lat + (Math.cos(angle) * distance) / 111320,
    lon: CENTRE.lon + (Math.sin(angle) * distance) / (111320 * Math.cos((CENTRE.lat * Math.PI) / 180)),
  };
}

function mulberry32(seed) {
  let a = seed;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[index];
}

async function main() {
  let store = null;
  let server = null;
  let tickTimer = null;
  let baseUrl = TARGET;
  if (TARGET) {
    console.log(`Targeting ${TARGET}`);
  } else {
    store = new SessionStore();
    server = createServer(createHandler({ store, log: () => {} }));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    tickTimer = setInterval(() => store.tickAll(Date.now()), 250);
  }

  const post = async (path, body, token) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body ?? {}),
    });
    const json = await response.json();
    if (!response.ok) {
      throw new Error(`${path} failed: ${response.status} ${JSON.stringify(json)}`);
    }
    return json;
  };

  console.log(`Creating a session for ${PLAYERS} load-test players...`);
  const created = await post("/v1/sessions", {
    config: { durationSeconds: 3600, revealIntervalSeconds: 60, captureRadiusMetres: 8 },
  });

  const players = [];
  const batchSize = 25;
  for (let start = 0; start < PLAYERS; start += batchSize) {
    const batch = [];
    for (let i = start; i < Math.min(PLAYERS, start + batchSize); i++) {
      batch.push(post(`/v1/sessions/${created.code}/join`, { name: `Bot ${i + 1}` }));
    }
    players.push(...(await Promise.all(batch)));
  }
  console.log(`Joined ${players.length} players. Starting the session...`);
  await post(`/v1/sessions/${created.code}/start`, {}, created.organiserToken);

  const durations = [];
  let requests = 0;
  let errors = 0;
  const stopAt = Date.now() + SECONDS * 1000;

  const bots = players.map(async (player, index) => {
    const rng = mulberry32(index + 1);
    let position = randomPointInArea(rng);
    let lastSeq = 0;
    await new Promise((resolve) => setTimeout(resolve, Math.floor(rng() * 900)));

    while (Date.now() < stopAt) {
      // Wander at roughly walking pace: 0.9 m per one-second tick.
      const bearing = rng() * Math.PI * 2;
      position = {
        lat: position.lat + (Math.cos(bearing) * 0.9) / 111320,
        lon:
          position.lon +
          (Math.sin(bearing) * 0.9) / (111320 * Math.cos((CENTRE.lat * Math.PI) / 180)),
      };
      if (distanceMetres(CENTRE, position) > RADIUS) {
        position = { lat: CENTRE.lat, lon: CENTRE.lon };
      }

      const startedAt = performance.now();
      try {
        const response = await post(
          "/v1/sync",
          {
            code: created.code,
            lastSeq,
            waitMs: 900,
            position: { ...position, accuracy: 6 },
          },
          player.playerToken
        );
        lastSeq = response.snapshot.seq;
        requests += 1;
        durations.push(performance.now() - startedAt);
      } catch (error) {
        errors += 1;
        if (errors <= 3) {
          console.error("Request failed:", error.message);
        }
      }
      // Keep each bot on a 1 Hz cadence, however long the long-poll took.
      const used = performance.now() - startedAt;
      await new Promise((resolve) => setTimeout(resolve, Math.max(40, 1000 - used)));
    }
  });

  const memoryStart = process.memoryUsage().heapUsed;
  await Promise.all(bots);
  const memoryEnd = process.memoryUsage().heapUsed;

  if (tickTimer) clearInterval(tickTimer);
  if (server) await new Promise((resolve) => server.close(resolve));

  durations.sort((a, b) => a - b);
  const elapsedSeconds = SECONDS;
  console.log("");
  console.log("Load test results");
  console.log("-----------------");
  console.log(`Players:            ${PLAYERS}`);
  console.log(`Duration:           ${elapsedSeconds}s`);
  console.log(`Sync requests:      ${requests} (${(requests / elapsedSeconds).toFixed(1)}/s)`);
  console.log(`Errors:             ${errors}`);
  console.log(`Latency p50:        ${percentile(durations, 50).toFixed(1)} ms`);
  console.log(`Latency p95:        ${percentile(durations, 95).toFixed(1)} ms`);
  console.log(`Latency p99:        ${percentile(durations, 99).toFixed(1)} ms`);
  console.log(`Max latency:        ${durations[durations.length - 1]?.toFixed(1) ?? 0} ms`);
  if (store) {
    console.log(`Heap delta:         ${((memoryEnd - memoryStart) / 1024 / 1024).toFixed(1)} MB`);
    console.log(`Sessions in store:  ${store.size}`);
  } else {
    console.log(`Target:             ${TARGET}`);
  }

  if (errors > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
