import test from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planZip } from "../src/zip.ts";

function build(files: { name: string; data: Buffer }[]) {
  const plan = planZip(files.map((f) => ({ name: f.name, size: f.data.length, crc32: crc32(f.data) })));
  const out = Buffer.concat([...files.flatMap((f, i) => [Buffer.from(plan.headers[i]), f.data]), Buffer.from(plan.trailer)]);
  assert.equal(out.length, plan.length, "predicted length is exact");
  return out;
}

test("small archive with folders and UTF-8 names passes unzip -t", () => {
  const zip = build([
    { name: "Julie Final Edited/_KIM2776.jpg", data: Buffer.alloc(150_000, 7) },
    { name: "Julie Final Edited/Ceremony/Kwanjula – ŋ.jpg", data: Buffer.from("abc") },
  ]);
  const dir = mkdtempSync(join(tmpdir(), "zip-"));
  writeFileSync(join(dir, "t.zip"), zip);
  const out = execFileSync("unzip", ["-t", join(dir, "t.zip")]).toString();
  assert.match(out, /No errors detected/);
  // End of central directory: 2 entries, no ZIP64
  const eocd = zip.subarray(zip.length - 22);
  assert.equal(eocd.readUInt32LE(0), 0x06054b50);
  assert.equal(eocd.readUInt16LE(10), 2);
});

test("ZIP64 records appear when a file is 4 GB or more", () => {
  const plan = planZip([{ name: "film.mov", size: 5 * 1024 ** 3, crc32: 1 }]);
  const t = Buffer.from(plan.trailer);
  assert.ok(t.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])), "zip64 end record");
  assert.ok(t.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07])), "zip64 locator");
  assert.equal(plan.length, plan.headers[0].length + 5 * 1024 ** 3 + plan.trailer.length);
});
