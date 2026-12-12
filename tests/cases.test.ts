import test from "node:test";
import assert from "node:assert/strict";
import { ReviewLedger, rankings } from "../src/cases/review.js";
import { load } from "../src/intake/sources.js";
import { compareCutoffs, docket } from "../src/cases/inventory.js";
import { categoryChanges, orphaned, reviewCalendar } from "../src/cases/intake-review.js";
import { dimensionAudit, regionOverview } from "../src/cases/scoring.js";
import { physicalCoverage } from "../src/cases/custody.js";
import { meeting, withoutReviewer, workload } from "../src/report/committee.js";
import { intakeSummary } from "../src/report/intake-summary.js";
import { application, attachment, complete, material, review } from "../examples/cases.js";

function state(items: unknown[]) {
  return load([{source: "MAIN", bytes: material(items)}], 7);
}

test("cutoff and independent voters jointly determine eligibility", () => {
  const items = state([application("A"), attachment("A"), review("A","ONE", 70, {seen: 15}),
    review("A","TWO", 74, {seen: 20})]);
  const early = new ReviewLedger(items, 19).judge("A");
  const published = new ReviewLedger(items, 20).judge("A");
  assert.equal(early.reviewers, 1);
  assert.equal(early.status, "pending");
  assert.equal(published.status, "rated");
  assert.equal(published.rating, 72);
  assert.equal(published.proof.length, 4);
});

test("same-time duplicate and conflicting copies have different consequences", () => {
  const one = review("A", "ONE", 78);
  const items = [application("A"), attachment("A"), one, review("A", "TWO", 82)];
  const duplicate = new ReviewLedger(state([...items, one]), 25).judge("A");
  const conflict = new ReviewLedger(state([...items, {...one, marks: [20, 20, 20, 20]}]), 25).judge("A");
  assert.equal(duplicate.rating, 80);
  assert.equal(duplicate.reviewers, 2);
  assert.equal(conflict.reviewers, 1);
  assert.match(conflict.issues[0].reason, /inconsistent/);
});

test("a same-revision attachment disagreement prevents a ranking", () => {
  const items = state([...complete("A"), {...attachment("A"), description: "不同的附件"}]);
  const decision = new ReviewLedger(items, 25).judge("A");
  assert.equal(decision.status, "pending");
  assert.match(decision.issues[0].reason, /conflicting/);
  assert.equal(decision.issues[0].proof.length, 2);
});

test("new attachment temporarily makes existing decisions unusable", () => {
  const first = complete("A");
  const next = review("A", "ONE", 86, {seen: 22, revision: 2});
  const last = review("A", "TWO", 90, {seen: 24, revision: 2});
  const items = state([...first, attachment("A",2,20), next, last]);
  assert.equal(new ReviewLedger(items, 19).judge("A").rating, 74);
  assert.equal(new ReviewLedger(items, 20).judge("A").reviewers, 0);
  assert.equal(new ReviewLedger(items, 22).judge("A").reviewers, 1);
  assert.equal(new ReviewLedger(items, 24).judge("A").rating, 88);
  const history = reviewCalendar(items, "A", 18, 26);
  assert.deepEqual(history.periods.map(row => row.status), ["rated", "pending", "pending", "rated"]);
});

test("case scope prevents an out-of-group vote and attachment from deciding the case", () => {
  const unrelated = attachment("B");
  const items = state([application("A"), unrelated, review("A", "ONE", 84, {scope: "DEMO"})]);
  const decision = new ReviewLedger(items, 25).judge("A");
  assert.equal(decision.category, "PILOT");
  assert.equal(decision.status, "pending");
  assert.match(decision.issues[0].reason, /attachment/);
  assert.equal(categoryChanges(items, "A", 25, "PILOT").disagreed.length, 1);
  assert.ok(orphaned(items, 25, 10).total >= 1);
});

test("ties have stable shared ranks and keep distinct physical source spans", () => {
  const items = state([...complete("B"), ...complete("A"), ...complete("C", 61)]);
  const report = rankings(new ReviewLedger(items, 30), "PILOT");
  assert.deepEqual(report.winners.map(row => [row.case, row.rank]), [["A", 1], ["B", 1], ["C", 3]]);
  const total = physicalCoverage(items, "PILOT", 30);
  assert.match(JSON.stringify(total), /"source":"MAIN"/);
  assert.notEqual(report.winners[0].proof[0].from, report.winners[1].proof[0].from);
});

test("conflicting case registrations stay visible even without a category", () => {
  const items = state([...complete("A"), application("A", "DEMO"), ...complete("B")]);
  const result = intakeSummary(items, 25, 10);
  assert.equal(result.unresolvedCount, 1);
  assert.equal(result.unresolved[0].case, "A");
  assert.equal(result.groups.find(group => group.category === "PILOT")?.rated, 1);
});

test("one missing vote appears in a docket and disappears after the case qualifies", () => {
  const items = state([application("A"), attachment("A"), review("A", "ONE", 66),
    review("A", "TWO", 76, {seen: 35})]);
  assert.equal(docket(items, "PILOT", 30, 10).heldCases, 1);
  assert.equal(docket(items, "PILOT", 35, 10).heldCases, 0);
  const changes = compareCutoffs(items, "PILOT", 30, 35);
  assert.deepEqual(changes.changed.map(item => [item.case, item.rank, item.after]), [["A", null, 1]]);
});

test("committee query tracks actual accepted review evidence in a time window", () => {
  const items = state([...complete("A"), review("A", "OUTSIDE", 77, {seen: 18, scope: "DEMO"})]);
  const roster = meeting(items, "PILOT", 20, 13, 19, 10);
  assert.equal(roster.votes, 2);
  assert.deepEqual(roster.roster[0].reviewers, ["ONE", "TWO"]);
  assert.equal(workload(items, 20, 10).reviewers, 3);
  assert.deepEqual(withoutReviewer(items, "ONE", "PILOT", 20).lost, ["A"]);
});

test("dimension and regional queries use available accepted decisions", () => {
  const items = state([...complete("A"), application("B", "DEMO")]);
  assert.match(JSON.stringify(dimensionAudit(items, 25, "A")), /"reviewer":"ONE"/);
  const region = regionOverview(items, 25, 10);
  assert.match(JSON.stringify(region), /"FU"/);
  assert.match(JSON.stringify(region), /"PILOT"/);
});
