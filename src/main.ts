import { open, readFile } from "node:fs/promises";
import { readManifest, readSources } from "./intake/sources.js";
import { category, exportAwards, inspectAwards, integer } from "./report/awards.js";
import { intakeSummary } from "./report/intake-summary.js";
import { docket } from "./cases/inventory.js";
import { reviewCalendar } from "./cases/intake-review.js";
import { reconsider } from "./report/change-notice.js";
import { auditCase } from "./report/case-audit.js";
import { issueReviewPacket } from "./report/review-packet.js";
import { saveReviewPacket, verifySavedReviewPacket } from "./report/save-packet.js";

function digits(text: string | undefined, label: string, max: number) {
  return integer(text && /^\d+$/.test(text) ? Number(text) : null, 0, max, label);
}
async function archive(path: string) {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 6 * 1024 * 1024) throw new RangeError("archive exceeds the read allowance");
    const content = await readFile(file);
    if (content.length !== stat.size) throw new Error("archive changed during reading");
    return JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(content)) as unknown;
  } finally {
    await file.close();
  }
}

async function main(arguments_: string[]) {
  const [command, manifest, block, ...args] = arguments_;
  if (command === "verify-packet" && manifest && !block) return verifySavedReviewPacket(manifest);
  if (!manifest || !block) throw new RangeError("expected a command, manifest path and source block size");
  const size = digits(block, "source block size", 65536);
  const {state, verified} = await readSources(await readManifest(manifest), size);
  switch (command) {
    case "summary":
      if (args.length !== 2) break;
      return intakeSummary(state, digits(args[0], "cutoff", 4_000_000_000), digits(args[1], "display maximum", 300));
    case "docket":
      if (args.length !== 3) break;
      return docket(state, category(args[0]), digits(args[1], "cutoff", 4_000_000_000), digits(args[2], "display maximum", 250));
    case "history":
      if (args.length !== 3) break;
      return reviewCalendar(state, args[0], digits(args[1], "from", 4_000_000_000), digits(args[2], "to", 4_000_000_000));
    case "issue":
      if (args.length !== 4) break;
      return exportAwards(state, {
        category: category(args[0]), cutoff: digits(args[1], "cutoff", 4_000_000_000),
        maximum: digits(args[2], "rank limit", 180),
      }, digits(args[3], "proof bytes", 2 * 1024 * 1024), verified);
    case "audit":
      if (args.length !== 3) break;
      return auditCase(state, args[0], digits(args[1], "cutoff", 4_000_000_000),
        digits(args[2], "proof bytes", 2 * 1024 * 1024), verified);
    case "review-packet": {
      if (args.length !== 3 && args.length !== 4) break;
      const result = await issueReviewPacket(state, args[0], digits(args[1], "cutoff", 4_000_000_000),
        digits(args[2], "proof bytes", 1024 * 1024), verified);
      if (args[3] && result.ready) return saveReviewPacket(args[3], result.packet);
      return result;
    }
    case "verify":
      if (args.length !== 1) break;
      return inspectAwards(await archive(args[0]), verified);
    case "reconsider":
      if (args.length !== 3) break;
      return reconsider(state, await archive(args[0]), digits(args[1], "cutoff", 4_000_000_000),
        digits(args[2], "proof bytes", 2 * 1024 * 1024), verified);
  }
  throw new RangeError("command arguments are invalid");
}

try {
  const result = await main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result) + "\n");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : "case processing failed") + "\n");
  process.exitCode = 1;
}
