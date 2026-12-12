import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readManifest, readSources } from "../src/intake/sources.js";
import { intakeSummary } from "../src/report/intake-summary.js";
import { exportAwards, readAwards } from "../src/report/awards.js";
import { issueReviewPacket, verifyReviewPacket } from "../src/report/review-packet.js";
import { reconsider } from "../src/report/change-notice.js";
import { application, attachment, complete, material, review } from "./cases.js";

const work = await mkdtemp(join(tmpdir(), "review-cases-"));
try {
  const inventory = [...complete("GALLERY"), ...complete("LAB", 78), application("GUIDE", "DEMO")];
  const late = [attachment("GALLERY", 2, 22), review("GALLERY", "ONE", 92, {seen: 23, revision: 2}),
    review("GALLERY", "TWO", 94, {seen: 24, revision: 2})];
  const first = join(work, "registry.json");
  const second = join(work, "revisions.json");
  const manifest = join(work, "manifest.json");
  await writeFile(first, material(inventory));
  await writeFile(second, Buffer.concat([material(late).subarray(0, -1), Buffer.from(',{"name":"补')]));
  await writeFile(manifest, JSON.stringify([{source: "REVISIONS", path: second}, {source: "REGISTRY", path: first}]));

  const selected = await readManifest(manifest);
  const one = await readSources(selected, 1);
  const normal = await readSources(selected, 65536);
  assert.deepEqual(one.state, normal.state);
  assert.equal(one.state.notices.length, 1);
  const summary = intakeSummary(one.state, 19, 10);
  assert.equal(summary.sourceIssues, 1);
  assert.equal(summary.groups.find(group => group.category === "PILOT")?.rated, 2);

  const oldRequest = {category: "PILOT", cutoff: 19, maximum: 2};
  const old = await exportAwards(one.state, oldRequest, 8192, one.verified);
  assert.ok(old.ready);
  assert.ok(readAwards(old.receipt).ok);
  assert.deepEqual(old.receipt.outcome.map(row => row.case), ["LAB","GALLERY"]);

  const pending = await issueReviewPacket(normal.state, "GALLERY", 23, 8192, normal.verified);
  assert.ok(pending.ready);
  assert.equal(verifyReviewPacket(pending.packet).decision.status, "pending");

  const fresh = await reconsider(normal.state, old.receipt, 24, 8192, normal.verified);
  assert.ok(fresh.usable && fresh.ready.ready);
  assert.ok(fresh.originalVerified);
  assert.deepEqual(fresh.ready.receipt.outcome.map(row => row.case), ["GALLERY","LAB"]);
  assert.equal(fresh.changes.find(row => row.case === "GALLERY")?.after, 93);
  const exhausted = await exportAwards(normal.state, {...oldRequest, cutoff: 24},
    fresh.ready.receipt.bytes - 1, normal.verified);
  assert.equal(exhausted.ready, false);
  console.log(JSON.stringify({partitionEquivalent: true, notices: 1,
    previous: old.receipt.outcome.map(row => row.case), current: fresh.ready.receipt.outcome.map(row => row.case),
    reviewPacketBytes: pending.packet.bytes, newReceiptBytes: fresh.ready.receipt.bytes}));
} finally {
  await rm(work, {recursive: true, force: true});
}
