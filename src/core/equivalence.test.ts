// The committed fixture must be exactly what the TypeScript engine produces today, so the
// Rust replay (contract/src/equivalence.rs) always checks current engine semantics.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateFixture, summarize } from "../../tools/equivalence-fixture";

test("EQUIV: fixtures/equivalence.json is current with the TypeScript engine", () => {
  const committed = readFileSync(new URL("../../fixtures/equivalence.json", import.meta.url), "utf8");
  const fresh = generateFixture();
  assert.equal(committed, JSON.stringify(fresh) + "\n", "run: node --import tsx tools/equivalence-fixture.ts");
  const s = summarize(fresh);
  const regs = Object.values(s.registrations).reduce((a, b) => a + b, 0);
  const sets = Object.values(s.settlements).reduce((a, b) => a + b, 0);
  console.log(`EQUIV cases=${s.cases} registrations=${regs} settlements=${sets} successfulSettlements=${s.settlements.Ok} distinctOutcomes=${Object.keys(s.registrations).length + Object.keys(s.settlements).length}`);
  assert.ok(s.settlements.Ok > 100);
});
