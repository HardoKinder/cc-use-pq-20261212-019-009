import { CATEGORIES } from "../cases/records.js";
import { ReviewLedger, rankings } from "../cases/review.js";
import type { Snapshot } from "../intake/sources.js";
import { integer } from "./awards.js";

export function intakeSummary(snapshot: Snapshot, cutoff: number, limit: number) {
  integer(limit, 1, 300, "maximum displayed results");
  const ledger = new ReviewLedger(snapshot, cutoff);
  const groups = CATEGORIES.map(category => {
    const report = rankings(ledger, category);
    return {
      category,
      rated: report.winners.length,
      pending: report.held.length,
      leaders: report.winners.slice(0, limit).map(({case: id, rank, rating, reviewers}) =>
        ({case: id, rank, rating, reviewers})),
      needsAttention: report.held.slice(0, limit).map(({case: id, issues}) =>
        ({case: id, reasons: issues.map(issue => issue.reason)})),
    };
  });
  const unresolved = ledger.cases().flatMap(id => {
    const judgment = ledger.judge(id);
    return judgment.category === null ? [{case: id, issues: judgment.issues}] : [];
  });
  return {
    cutoff, groups, unresolvedCount: unresolved.length, unresolved: unresolved.slice(0, limit),
    sourceBytes: snapshot.bytes, sourceIssues: snapshot.notices.length,
    notices: snapshot.notices.slice(0, limit),
  };
}
