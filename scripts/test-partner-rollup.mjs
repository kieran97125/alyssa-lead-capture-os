import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
const require = createRequire(import.meta.url);
function load(path, mocks = {}) {
  const module = { exports: {} };
  const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", js)(name => mocks[name] ?? require(name), module, module.exports);
  return module.exports;
}
const { groupPartnerPromotions } = load("src/lib/acquisition/partnerRollup.ts");
const record = (promotionId, partnerId, name = "Chloe", brandId = "gos", kind = "kol") => ({
  formId: `form-${promotionId}`, brandId, identity: { promotionId, partnerId, displayName: name, kind },
});
const count = (leads, bookings, shows, awaitingSheet = 0, unverified = 0) => ({ leads, bookings, shows, awaitingSheet, unverified });
const a = record("a", "p1"), b = record("b", "p1"), c = record("c", "p2"), d = record("d", "p1", "Chloe", "other");
const counts = new Map([["a", count(12, 5, 3, 1)], ["b", count(8, 4, 2, 0, 1)], ["c", count(0, 0, 0)], ["d", count(99, 90, 80)]]);
const grouped = groupPartnerPromotions([a, b, a, c, d], counts);
const p1 = grouped.find(group => group.key === JSON.stringify(["gos", "p1"]));
assert.equal(grouped.length, 3, "same name / same partner ID in another brand do not merge");
assert.deepEqual(p1.totals, count(20, 9, 5, 1, 1));
assert.equal(p1.records.length, 2, "duplicate promotion receipt is counted once");
assert.deepEqual(grouped.find(group => group.partnerId === "p2").totals, count(0, 0, 0));
assert.equal(groupPartnerPromotions([a, b], new Map([["a", counts.get("a")]]))[0].totals, null, "partial data must not be reported as a complete total");
assert.equal(groupPartnerPromotions([a])[0].totals, null, "unavailable snapshot remains unknown");
assert.throws(() => groupPartnerPromotions([a, {...a, formId: "different"}], counts), /identity_conflict/);
assert.throws(() => groupPartnerPromotions([a, record("b", "p1", "Chloe", "gos", "guest")], counts), /kind_conflict/);
assert.deepEqual(groupPartnerPromotions([], counts), []);
// The grouping consumes first-touch-reconciled promotion counts; it does not count raw registrations again.
console.log("Partner rollup: 9 checks passed (scope, totals, duplicate receipts, zero, partial, unavailable, identity conflict, kind conflict, empty).");
