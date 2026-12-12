import test from "node:test";
import assert from "node:assert/strict";
import { auditCase, ceremonyWindow } from "../src/report/case-audit.js";
import { load } from "../src/intake/sources.js";
import { caseSources, doubleCheck, physicalCoverage } from "../src/cases/custody.js";
import { boundaryCases, thresholds } from "../src/cases/scoring.js";
import { compare, potential, shortlist, withoutSource } from "../src/report/impact.js";
import { application, attachment, complete, material, readFrom, review } from "../examples/cases.js";

const fixtures = (a: unknown[], b: unknown[] = []) => [
  {source: "MAIN", bytes: material(a)},
  {source: "SUPPLEMENT", bytes: material(b)},
];

test("case audit distinguishes an intact finding from a proof inaccessible at intake", async () => {
  const sources = fixtures(complete("CASE-A"));
  const state = load(sources, 1);
  const output = await auditCase(state, "CASE-A", 26, 4096, readFrom(sources));
  assert.equal(output.status, "rated");
  assert.equal(output.rankable, true);
  assert.equal(output.verified, true);
  assert.equal(output.used, output.totalBytes);
  assert.equal(output.checked.length, 4);
  const missing = output.checked[2];
  const read = readFrom(sources);
  const withLoss = await auditCase(state, "CASE-A", 26, 4096,
    position => position.hash === missing.hash ? Promise.resolve(null) : read(position));
  assert.equal(withLoss.rankable, true);
  assert.equal(withLoss.verified, false);
  assert.deepEqual(withLoss.missing, [{position: missing, reason: "source bytes unavailable"}]);
});

test("case audit counts physical evidence once and reports the actual overage", async () => {
  const sources = fixtures([...complete("CASE-A"), application("CASE-B")]);
  const source = load(sources, 17);
  const full = await auditCase(source, "CASE-A", 18, 4096, readFrom(sources));
  const short = await auditCase(source, "CASE-A", 18, full.totalBytes - 1, readFrom(sources));
  assert.equal(short.totalBytes, full.totalBytes);
  assert.equal(short.verified, false);
  assert.equal(short.missing.length, 1);
  assert.equal(short.missing[0].reason, "over budget");
  assert.ok(short.used < full.totalBytes);
  assert.equal(caseSources(source, "CASE-A", 18).bytes, full.totalBytes);
});

test("ceremony comparison warns when a revised case loses independent ratings", () => {
  const sources = fixtures(complete("CASE-A"), [attachment("CASE-A", 2, 22)]);
  const state = load(sources, 9000);
  const stable = ceremonyWindow(state, ["CASE-A"], 18, 21, 20);
  assert.equal(stable.canKeepOrder, true);
  assert.deepEqual(stable.requiresReview, []);
  const later = ceremonyWindow(state, ["CASE-A"], 18, 22, 20);
  assert.equal(later.canKeepOrder, false);
  assert.deepEqual(later.requiresReview, ["CASE-A"]);
  assert.equal(later.matters[0].disappeared, true);
  assert.throws(() => ceremonyWindow(state, ["CASE-A","CASE-A"], 18, 22, 20), /duplicate/);
  assert.throws(() => ceremonyWindow(state, ["CASE-A"], 22, 18, 20), /closes/);
});

test("same-rank proposals remain a single group at the shortlist budget boundary", () => {
  const state = load(fixtures([...complete("CASE-A"), ...complete("CASE-B")]), 63);
  const completeList = shortlist(state, "PILOT", 18, 4096, 1);
  const tightList = shortlist(state, "PILOT", 18, completeList.bytes - 1, 1);
  assert.deepEqual(completeList.usable.map(row => row.case), ["CASE-A", "CASE-B"]);
  assert.deepEqual(tightList.usable, []);
  assert.deepEqual(tightList.held[0].cases, ["CASE-A", "CASE-B"]);
  const border = boundaryCases(state, "PILOT", 18, 1);
  assert.equal(border.available && border.tieAtBoundary, true);
  const floor = thresholds(state, "PILOT", 18, 75, 10);
  assert.equal(floor.met, 0);
  assert.equal(floor.below, 2);
});

test("retiring a source affects only decisions that depended on its case records", () => {
  const sources = fixtures(complete("CASE-A"), complete("CASE-B", 83));
  const state = load(sources, 37);
  const lost = withoutSource(state, "SUPPLEMENT", "PILOT", 18);
  assert.ok(lost.available);
  assert.equal(lost.lostRecords, 4);
  assert.deepEqual(lost.effect.changed.map(row => [row.case,row.formerRank,row.rank]), [
    ["CASE-A",2,1],["CASE-B",1,null],
  ]);
  assert.equal(withoutSource(state,"UNKNOWN","PILOT",18).available,false);
  assert.deepEqual(compare(state, state, "PILOT", 18).changed, []);
});

test("replacement preview declines unread complete ranges without changing initial data", () => {
  const sources = fixtures(complete("CASE-A"), [
    attachment("CASE-A", 2, 22),
    review("CASE-A", "ONE", 86, {seen:24, revision:2}),
  ]);
  const earlier = load(sources, 1);
  const checks = [{category:"PILOT" as const,cutoff:24}];
  const partial = {...sources[1], bytes:sources[1].bytes.subarray(0,-2)};
  const bad = potential(sources, partial, checks, 8192);
  assert.ok(!bad.accepted);
  assert.match(bad.reason,/incomplete/);
  const proposed = {...sources[1],bytes:material([
    attachment("CASE-A",2,22),
    review("CASE-A","ONE",86,{seen:24,revision:2}),
    review("CASE-A","TWO",90,{seen:24,revision:2}),
  ])};
  const good = potential(sources, proposed, checks, 8192);
  assert.ok(good.accepted);
  assert.equal(good.findings[0].changed[0].after, 88);
  assert.deepEqual(load(sources, 1), earlier);
});

test("archive-wide proof distinguishes one missing range from exhausted allowance", async () => {
  const sources = fixtures(complete("CASE-A"), complete("CASE-B"));
  const state = load(sources, 3);
  const coverage = physicalCoverage(state, "PILOT", 20);
  const full = await doubleCheck(state, "PILOT", 20, coverage.bytes, readFrom(sources));
  assert.equal(full.current, true);
  assert.equal(full.used, coverage.bytes);
  const below = await doubleCheck(state, "PILOT", 20, coverage.bytes - 1, readFrom(sources));
  assert.equal(below.current, false);
  assert.equal(below.failed[0].reason, "not enough capacity to recover entire evidence");
  const noFiles = await doubleCheck(state, "PILOT", 20, coverage.bytes, async () => null);
  assert.equal(noFiles.used, 0);
  assert.equal(noFiles.failed.length, full.verified.length);
  assert.ok(noFiles.failed.every(item => item.reason === "archive could not reproduce verified bytes"));
});

test("a missing case is never represented as verified just because its proof is empty", async () => {
  const sources = fixtures(complete("CASE-B"));
  const outcome = await auditCase(load(sources, 19), "MISSING", 19, 8192, readFrom(sources));
  assert.equal(outcome.verified, false);
  assert.equal(outcome.rankable, false);
  assert.deepEqual(outcome.checked, []);
  assert.equal(outcome.totalBytes, 0);
  assert.match(outcome.issues[0].reason, /absent/);
});
