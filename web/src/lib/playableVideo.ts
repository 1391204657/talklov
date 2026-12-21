/**
 * iPhone videos often carry Apple spatial audio (apac) as the default track.
 * Safari can play it; Chrome and most Android browsers cannot, so the picture
 * plays and the sound stays silent. Keep the stereo AAC track those phones
 * already recorded, and turn that track on.
 */

const APAC = "apac";
const AAC = "mp4a";

type Box = {
  type: string;
  start: number;
  header: number;
  size: number;
  end: number;
};

export type PlayableVideo = {
  bytes: Uint8Array;
  changed: boolean;
};

function u32(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) |
      (buf[offset + 1] << 16) |
      (buf[offset + 2] << 8) |
      buf[offset + 3]) >>>
    0
  );
}

function fourcc(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(
    buf[offset],
    buf[offset + 1],
    buf[offset + 2],
    buf[offset + 3]
  );
}

function writeU32(buf: Uint8Array, offset: number, value: number) {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function readBoxes(buf: Uint8Array, start: number, end: number): Box[] | null {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = u32(buf, offset);
    const type = fourcc(buf, offset + 4);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > end) return null;
      const high = u32(buf, offset + 8);
      const low = u32(buf, offset + 12);
      if (high !== 0) return null;
      size = low;
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) return null;
    boxes.push({ type, start: offset, header, size, end: offset + size });
    offset += size;
  }
  return offset === end ? boxes : null;
}

function childBoxes(buf: Uint8Array, box: Box): Box[] | null {
  return readBoxes(buf, box.start + box.header, box.end);
}

function findChild(buf: Uint8Array, box: Box, type: string): Box | null {
  const kids = childBoxes(buf, box);
  return kids?.find((kid) => kid.type === type) ?? null;
}

function handlerType(buf: Uint8Array, trak: Box): string | null {
  const mdia = findChild(buf, trak, "mdia");
  if (!mdia) return null;
  const hdlr = findChild(buf, mdia, "hdlr");
  if (!hdlr || hdlr.start + hdlr.header + 12 > hdlr.end) return null;
  return fourcc(buf, hdlr.start + hdlr.header + 8);
}

function sampleCodec(buf: Uint8Array, trak: Box): string | null {
  const mdia = findChild(buf, trak, "mdia");
  const minf = mdia ? findChild(buf, mdia, "minf") : null;
  const stbl = minf ? findChild(buf, minf, "stbl") : null;
  const stsd = stbl ? findChild(buf, stbl, "stsd") : null;
  if (!stsd) return null;
  const entry = stsd.start + stsd.header + 8;
  if (entry + 8 > stsd.end) return null;
  return fourcc(buf, entry + 4);
}

function trackHeader(trakBytes: Uint8Array): Box | null {
  const boxes = readBoxes(trakBytes, 0, trakBytes.length);
  const trak = boxes?.length === 1 && boxes[0].type === "trak" ? boxes[0] : null;
  if (!trak) return null;
  // tkhd sits inside the trak, not beside it.
  const kids = readBoxes(trakBytes, trak.start + trak.header, trak.end);
  return kids?.find((box) => box.type === "tkhd") ?? null;
}

function enableTrack(trakBytes: Uint8Array) {
  const tkhd = trackHeader(trakBytes);
  if (!tkhd || tkhd.start + tkhd.header + 4 > tkhd.end) return;
  // flags occupy the low 24 bits; bit 0 means the track is enabled.
  trakBytes[tkhd.start + tkhd.header + 3] |= 1;
}

function patchChunkOffsets(buf: Uint8Array, start: number, end: number, delta: number) {
  const boxes = readBoxes(buf, start, end);
  if (!boxes) return;
  for (const box of boxes) {
    if (box.type === "stco" || box.type === "co64") {
      const countAt = box.start + box.header + 4;
      if (countAt + 4 > box.end) continue;
      const count = u32(buf, countAt);
      const width = box.type === "stco" ? 4 : 8;
      let cursor = countAt + 4;
      for (let i = 0; i < count && cursor + width <= box.end; i += 1) {
        if (width === 4) {
          writeU32(buf, cursor, u32(buf, cursor) - delta);
        } else {
          const high = u32(buf, cursor);
          const low = u32(buf, cursor + 4);
          const next = low - delta;
          writeU32(buf, cursor, next < 0 ? high - 1 : high);
          writeU32(buf, cursor + 4, next >>> 0);
        }
        cursor += width;
      }
      continue;
    }
    if (
      box.type === "moov" ||
      box.type === "trak" ||
      box.type === "mdia" ||
      box.type === "minf" ||
      box.type === "stbl" ||
      box.type === "edts"
    ) {
      patchChunkOffsets(buf, box.start + box.header, box.end, delta);
    }
  }
}

export function makePlayableMp4(input: Uint8Array): PlayableVideo {
  const top = readBoxes(input, 0, input.length);
  if (!top || top.some((box) => box.type === "moof")) {
    return { bytes: input, changed: false };
  }
  const moov = top.find((box) => box.type === "moov");
  const mdat = top.find((box) => box.type === "mdat");
  if (!moov) return { bytes: input, changed: false };

  const moovKids = childBoxes(input, moov);
  if (!moovKids) return { bytes: input, changed: false };

  const kept: Uint8Array[] = [];
  let sawAac = false;
  let dropped = false;
  let enabled = false;

  for (const kid of moovKids) {
    if (kid.type !== "trak") {
      kept.push(input.subarray(kid.start, kid.end));
      continue;
    }
    const handler = handlerType(input, kid);
    const codec = sampleCodec(input, kid);
    if (handler === "soun" && codec === AAC) sawAac = true;
    kept.push(input.subarray(kid.start, kid.end));
  }

  if (!sawAac) return { bytes: input, changed: false };

  const nextKids: Uint8Array[] = [];
  for (const kid of moovKids) {
    if (kid.type !== "trak") {
      nextKids.push(input.subarray(kid.start, kid.end));
      continue;
    }
    const handler = handlerType(input, kid);
    const codec = sampleCodec(input, kid);
    if (handler === "soun" && codec && codec !== AAC) {
      dropped = true;
      continue;
    }
    const copy = input.slice(kid.start, kid.end);
    if (handler === "soun" && codec === AAC) {
      const before = copy[findTkhdFlagByte(copy)];
      enableTrack(copy);
      if (copy[findTkhdFlagByte(copy)] !== before) enabled = true;
    }
    nextKids.push(copy);
  }

  if (!dropped && !enabled) return { bytes: input, changed: false };

  const moovHeader = moov.header;
  const moovBody = concat(nextKids);
  const newMoovSize = moovHeader + moovBody.length;
  const newMoov = new Uint8Array(newMoovSize);
  newMoov.set(input.subarray(moov.start, moov.start + moovHeader), 0);
  if (moovHeader === 8) writeU32(newMoov, 0, newMoovSize);
  else {
    writeU32(newMoov, 0, 1);
    writeU32(newMoov, 8, 0);
    writeU32(newMoov, 12, newMoovSize);
  }
  newMoov.set(moovBody, moovHeader);

  const parts: Uint8Array[] = [];
  for (const box of top) {
    parts.push(box.type === "moov" ? newMoov : input.subarray(box.start, box.end));
  }
  const output = concat(parts);
  const delta = moov.size - newMoovSize;
  if (delta > 0 && mdat && moov.start < mdat.start) {
    patchChunkOffsets(output, 0, output.length, delta);
  }
  return { bytes: output, changed: true };
}

function findTkhdFlagByte(trakBytes: Uint8Array): number {
  const tkhd = trackHeader(trakBytes);
  if (!tkhd) return 0;
  return tkhd.start + tkhd.header + 3;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export async function playableVideoBlob(blob: Blob): Promise<Blob> {
  const input = new Uint8Array(await blob.arrayBuffer());
  const playable = makePlayableMp4(input);
  if (!playable.changed) return blob;
  const copy = new Uint8Array(playable.bytes.byteLength);
  copy.set(playable.bytes);
  return new Blob([copy], { type: "video/mp4" });
}

export async function resolvePlayableVideoUrl(src: string): Promise<string> {
  if (!/^https?:\/\//i.test(src)) return src;
  const load = async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error("video fetch failed");
    return new Uint8Array(await res.arrayBuffer());
  };
  let bytes: Uint8Array;
  try {
    bytes = await load(src);
  } catch {
    bytes = await load(`/api/media/proxy?u=${encodeURIComponent(src)}`);
  }
  const playable = makePlayableMp4(bytes);
  if (!playable.changed) return src;
  const copy = new Uint8Array(playable.bytes.byteLength);
  copy.set(playable.bytes);
  return URL.createObjectURL(new Blob([copy], { type: "video/mp4" }));
}
