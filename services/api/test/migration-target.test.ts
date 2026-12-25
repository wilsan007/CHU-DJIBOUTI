import assert from "node:assert/strict";
import { test } from "node:test";
import { refuseTarget } from "../src/migration-target.ts";

test("migration : base locale acceptée, base distante refusée sans accord explicite", () => {
  assert.equal(refuseTarget("postgres://u:p@127.0.0.1:55432/chu", {}), null);
  assert.equal(refuseTarget("postgres://u:p@localhost/chu", {}), null);
  const remote = "postgres://u:motdepasse@db.exemple.org:5432/chu";
  assert.match(refuseTarget(remote, {}) ?? "", /db\.exemple\.org/);
  assert.ok(!(refuseTarget(remote, {}) ?? "").includes("motdepasse"));
  assert.equal(refuseTarget(remote, { CHU_ALLOW_REMOTE_DB: "oui" }), null);
  assert.equal(refuseTarget(remote, { NODE_ENV: "production" }), null);
});
