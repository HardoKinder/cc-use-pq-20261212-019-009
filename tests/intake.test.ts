import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ArrayStream, hash, type Packet } from "../src/intake/array-stream.js";
import { load, readManifest, readSources } from "../src/intake/sources.js";
import { classify, type Record } from "../src/cases/records.js";
import { duplicates, index, inspect, search } from "../src/intake/evidence.js";
import { application, attachment, complete, material, readFrom, review } from "../examples/cases.js";

function decode(raw: Buffer, chunks: number[]) {
  const result: Packet<Record>[] = [];
  const parser = new ArrayStream(classify, item => result.push(item));
  let next = 0;
  for (let at = 0; at < raw.length;) {
    const size = chunks[next++ % chunks.length];
    parser.push(raw.subarray(at, at + size));
    at += size;
  }
  parser.end();
  return result;
}

test("byte splits preserve UTF-8, ranges and digest", () => {
  const source = material(complete("A"));
  const whole = decode(source, [source.length]);
  const tiny = decode(source, [1]);
  assert.deepEqual(tiny, whole);
  assert.equal(tiny.length, 4);
  for (const item of tiny) {
    assert.equal(item.status, "decoded");
    if (item.status !== "decoded") throw Error("expected decoded case record");
    assert.equal(item.span.hash, hash(source.subarray(item.span.from, item.span.to)));
  }
  assert.deepEqual(decode(source, [3, 1, 31, 2, 64]), whole);
});

test("an escaped closing brace inside text does not end the object", () => {
  const item = {...application("A"), name: '引号 " 与 [ ] 和反斜线 \\'};
  const raw = material([item, attachment("A")]);
  const records = decode(raw, [1]);
  assert.equal(records[0].status, "decoded");
  assert.deepEqual(records, decode(raw, [8192]));
  assert.equal(records.filter(record => record.status === "decoded").length, 2);
});

test("an incomplete final character does not take earlier objects with it", () => {
  const source = Buffer.concat([Buffer.from("[" + JSON.stringify(application("A")) + ","),
    material([{...application("B"), name: "半"}]).subarray(1,-4)]);
  const output = decode(source, [1]);
  assert.equal(output[0].status, "decoded");
  assert.equal(output[1].status, "issue");
  if (output[1].status !== "issue") throw Error("expected source notice");
  assert.equal(output[1].to, source.length);
  assert.deepEqual(output, decode(source, [29]));
});

test("a closed but invalid record can be isolated from the following record", () => {
  const data = [application("A"), {...review("A", "ONE", 73), marks: [20]}, attachment("A")];
  const records = decode(material(data), [2]);
  assert.deepEqual(records.map(record => record.status), ["decoded", "issue", "decoded"]);
  assert.deepEqual(decode(material(data), [1]), records);
});

test("extra material after the closing bracket is reported", () => {
  const valid = material([application("A")]);
  const raw = Buffer.concat([valid, Buffer.from(" true")]);
  const result = decode(raw, [4]);
  assert.equal(result[0].status, "decoded");
  assert.deepEqual(result[1], {
    status: "issue",
    from: valid.length + 1,
    to: valid.length + 2,
    message: "unexpected text after case packet",
  });
});

test("non-object element, dangling comma, and excessive nesting stop the source", () => {
  const fixtures = ["[null]", "[{},]", "[{\"a\":" + "[".repeat(38) + "0" + "]".repeat(38) + "}]"];
  for (const text of fixtures) {
    const raw = Buffer.from(text);
    assert.ok(decode(raw, [1]).some(item => item.status === "issue"));
    assert.deepEqual(decode(raw, [1]), decode(raw, [19]));
  }
});

test("retained record size is bounded before semantic validation", () => {
  const raw = material([{...application("A"), name: "a".repeat(48 * 1024)}]);
  const outcome = decode(raw, [17]);
  assert.equal(outcome.length, 1);
  assert.equal(outcome[0].status, "issue");
  if (outcome[0].status === "issue") assert.match(outcome[0].message, /retained byte/);
});

test("load sorts independent sources and checks count and block bounds", () => {
  const input = [{source: "B", bytes: material([application("B")])},
    {source: "A", bytes: material([application("A")])}];
  assert.deepEqual(load(input, 1), load([...input].reverse(), 17));
  assert.throws(() => load(input, 0), /block size/);
  assert.throws(() => load([input[0], input[0]], 5), /duplicated/);
  assert.throws(() => load([], 5), /source count/);
});

test("filesystem source retains exact material and detects changed evidence", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "case-source-"));
  try {
    const file = join(tmp, "material.json");
    const manifest = join(tmp, "manifest.json");
    const bytes = material(complete("A"));
    await writeFile(file, bytes);
    await writeFile(manifest, JSON.stringify([{source: "A", path: file}]));
    const files = await readManifest(manifest);
    const physical = await readSources(files, 3);
    assert.deepEqual(physical.state, load([{source: "A", bytes}], 1));
    const position = physical.state.data[0].position;
    assert.deepEqual(await physical.verified(position), bytes.subarray(position.from, position.to));
    await writeFile(file, material(complete("B")));
    assert.equal(await physical.verified(position), null);
    await writeFile(manifest, JSON.stringify([{source: "A", path: file}, {source: "A", path: file}]));
    await assert.rejects(readManifest(manifest), /duplicated/);
  } finally {
    await rm(tmp, {recursive: true, force: true});
  }
});

test("ranges and duplicate evidence remain source-specific", async () => {
  const raw = material(complete("A"));
  const sources = [{source: "A", bytes: raw}, {source: "B", bytes: Buffer.from(raw)}];
  const state = load(sources, 9);
  assert.equal(state.data.length, 8);
  const position = state.data[0].position;
  const visible = search(state, "A", position.from, position.to, 16);
  assert.match(JSON.stringify(visible), /"source":"A"/);
  assert.doesNotMatch(JSON.stringify(visible), /"source":"B"/);
  assert.match(JSON.stringify(index(state, 16)), /"source":"B"/);
  assert.match(JSON.stringify(duplicates(state, 2, 16)), /"source":"B"/);
  const checked = await inspect(state, position.source, position.from, position.to, 2048, readFrom(sources));
  assert.match(JSON.stringify(checked), new RegExp(position.hash));
});
