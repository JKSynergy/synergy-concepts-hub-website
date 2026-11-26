// Streaming "stored" (uncompressed) ZIP layout with ZIP64 support.
// Photos and videos are already compressed, so storing is as small as
// deflating and needs almost no CPU. Every size and CRC is known up front
// (the CRC is computed by the uploader's browser), so the Worker can send a
// Content-Length and pipe each file straight from R2 without reading it.

export type ZipEntry = { name: string; size: number; crc32: number };

const MAX32 = 0xffffffff;
const enc = new TextEncoder();

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getUTCFullYear());
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

class Bytes {
  private parts: number[] = [];
  u16(v: number) {
    this.parts.push(v & 0xff, (v >>> 8) & 0xff);
    return this;
  }
  u32(v: number) {
    this.parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
    return this;
  }
  u64(v: number) {
    const lo = v % 0x100000000;
    const hi = Math.floor(v / 0x100000000);
    return this.u32(lo).u32(hi);
  }
  raw(b: Uint8Array) {
    for (const x of b) this.parts.push(x);
    return this;
  }
  done() {
    return new Uint8Array(this.parts);
  }
}

export type ZipPlan = {
  /** For each entry: the local header to write before its data. */
  headers: Uint8Array[];
  /** Central directory and end records, written after the last file. */
  trailer: Uint8Array;
  /** Exact archive size in bytes. */
  length: number;
};

export function planZip(entries: ZipEntry[], modified = new Date()): ZipPlan {
  const { time, date } = dosDateTime(modified);
  const headers: Uint8Array[] = [];
  const central = new Bytes();
  let offset = 0;
  let centralSize = 0;
  let needZip64 = entries.length >= 0xffff;

  for (const e of entries) {
    const name = enc.encode(e.name);
    const big = e.size >= MAX32 || offset >= MAX32;
    if (big) needZip64 = true;

    // Local header. With ZIP64 the sizes live in the extra field.
    const local = new Bytes()
      .u32(0x04034b50)
      .u16(big ? 45 : 20)
      .u16(0x0800) // UTF-8 names
      .u16(0) // stored
      .u16(time)
      .u16(date)
      .u32(e.crc32 >>> 0)
      .u32(big ? MAX32 : e.size)
      .u32(big ? MAX32 : e.size)
      .u16(name.length)
      .u16(big ? 20 : 0)
      .raw(name);
    if (big) local.u16(0x0001).u16(16).u64(e.size).u64(e.size);
    const lh = local.done();
    headers.push(lh);

    const cd = new Bytes()
      .u32(0x02014b50)
      .u16(45) // made by: ZIP 4.5, MS-DOS attributes
      .u16(big ? 45 : 20)
      .u16(0x0800)
      .u16(0)
      .u16(time)
      .u16(date)
      .u32(e.crc32 >>> 0)
      .u32(big ? MAX32 : e.size)
      .u32(big ? MAX32 : e.size)
      .u16(name.length)
      .u16(big ? 28 : 0)
      .u16(0) // comment
      .u16(0) // disk
      .u16(0) // internal attributes
      .u32(0) // external attributes
      .u32(big ? MAX32 : offset)
      .raw(name);
    if (big) cd.u16(0x0001).u16(24).u64(e.size).u64(e.size).u64(offset);
    const cdb = cd.done();
    central.raw(cdb);
    centralSize += cdb.length;

    offset += lh.length + e.size;
  }

  const centralOffset = offset;
  if (centralOffset >= MAX32 || centralSize >= MAX32) needZip64 = true;

  const tail = new Bytes().raw(central.done());
  if (needZip64) {
    const zip64EndOffset = centralOffset + centralSize;
    tail
      .u32(0x06064b50)
      .u64(44)
      .u16(45)
      .u16(45)
      .u32(0)
      .u32(0)
      .u64(entries.length)
      .u64(entries.length)
      .u64(centralSize)
      .u64(centralOffset)
      .u32(0x07064b50)
      .u32(0)
      .u64(zip64EndOffset)
      .u32(1);
  }
  tail
    .u32(0x06054b50)
    .u16(0)
    .u16(0)
    .u16(needZip64 ? 0xffff : entries.length)
    .u16(needZip64 ? 0xffff : entries.length)
    .u32(needZip64 ? MAX32 : centralSize)
    .u32(needZip64 ? MAX32 : centralOffset)
    .u16(0);
  const trailer = tail.done();
  return { headers, trailer, length: centralOffset + trailer.length };
}
