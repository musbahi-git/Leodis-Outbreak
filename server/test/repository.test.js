import assert from "node:assert/strict";
import { test } from "node:test";
import { asRepository } from "../src/repository.js";
import { SessionStore } from "../src/store.js";

const BASE = 1_700_000_000_000;

test("the local repository adapts the file store without changing its behaviour", async () => {
  const store = new SessionStore({ now: () => BASE });
  const repo = asRepository(store);
  assert.equal(repo.shared, false);
  assert.equal(await repo.count(), 0);

  const created = await repo.create({ config: {}, now: BASE });
  assert.equal(await repo.count(), 1);
  const joined = await repo.mutate(created.session.code, (session) =>
    session.join({ name: "Ahmad", now: BASE })
  );
  assert.equal(joined.result.player.name, "Ahmad");
  assert.equal((await repo.read(created.session.code)).playerCount, 1);

  const summary = await repo.summary(BASE);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].code, created.session.code);

  await repo.waitForSeq(created.session.code, 1, 10);
  await repo.tickDue(BASE + 1000);
  await repo.sweep({ now: BASE + 1000 });

  assert.equal(await repo.delete(created.session.code), true);
  assert.equal(await repo.delete(created.session.code), false);
  await assert.rejects(
    repo.read(created.session.code),
    (error) => error.statusCode === 404 && error.code === "session_not_found"
  );
  await repo.close();
});
