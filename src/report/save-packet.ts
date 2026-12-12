import { randomUUID } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { verifyReviewPacket } from "./review-packet.js";

export async function saveReviewPacket(path: string, packet: unknown) {
  const verified = verifyReviewPacket(packet);
  const destination = resolve(path);
  const temporary = join(dirname(destination), "." + basename(destination) + "." + randomUUID() + ".part");
  const contents = Buffer.from(JSON.stringify(packet) + "\n");
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, destination);
  } finally {
    await unlink(temporary);
  }
  return {case: verified.id, cutoff: verified.cutoff, bytes: contents.length, path: destination};
}

export async function verifySavedReviewPacket(path: string) {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    const max = 3 * 1024 * 1024;
    if (!info.isFile() || info.size < 2 || info.size > max) throw new RangeError("saved packet exceeds read bounds");
    const raw = Buffer.alloc(info.size + 1);
    let at = 0;
    while (at < raw.length) {
      const result = await file.read(raw, at, raw.length - at, at);
      if (result.bytesRead === 0) break;
      at += result.bytesRead;
    }
    const after = await file.stat();
    if (at !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
      throw new Error("saved packet changed during reading");
    }
    const payload: unknown = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(raw.subarray(0, at)));
    return verifyReviewPacket(payload);
  } finally {
    await file.close();
  }
}
