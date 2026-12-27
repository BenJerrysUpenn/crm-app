// Read a National Do Not Call Registry download.
//
// The registry hands over one zipped file per area code, in either of two
// formats, documented at telemarketing.donotcall.gov/faq/faqbusinessforsplashpage.aspx:
//
//   flat, full list      215,5550100
//   XML, full list       <list type='full' level='ac' val='215'/><ac val='215'><ph val='5550100'/>…</ac></list>
//
// It also offers change lists (additions and deletions since the last download).
// Those are refused: they are only right if every earlier one was loaded, and a
// missed one would read as "not listed" without anyone knowing. A full list
// replaces the copy, so a month missed is repaired by the next one.
//
// Everything runs in the browser. A large area code is tens of megabytes of text,
// more than the server accepts in one request, but at one bit per possible number
// it is 1.25 MB. That bitmap is what is sent and stored (supabase/crm/022).
//
// Strict on purpose: any line that is not a number stops the read. A damaged file
// loaded quietly would clear people who are on the registry.

/** Bytes in one area code's bitmap: ten million numbers, one bit each. */
export const BITMAP_BYTES = 1_250_000;

/** Area code to its bitmap. Bit N, lowest bit of a byte first (Postgres
 *  get_bit's numbering), is the seven digits N. */
export type RegistryNumbers = Map<string, Uint8Array>;

export class RegistryFileError extends Error {}

const CHANGE_LIST =
  "That is a change list. Download the full list for each area code instead.";
const CUT_OFF = "The file is cut off. Download it again.";

/** Mark one number, given its area code and its seven digits. */
function mark(out: RegistryNumbers, areaCode: string, number: string) {
  let bits = out.get(areaCode);
  if (!bits) out.set(areaCode, (bits = new Uint8Array(BITMAP_BYTES)));
  const n = Number(number);
  bits[n >> 3] |= 1 << (n & 7);
}

type Reader = { push: (text: string) => void; end: () => void };

function flatReader(out: RegistryNumbers): Reader {
  let rest = "";
  let lineNo = 0;
  const line = (raw: string) => {
    lineNo += 1;
    const text = raw.trim();
    if (!text) return;
    const m = /^([2-9]\d{2}),(\d{7})$/.exec(text);
    if (m) return mark(out, m[1], m[2]);
    if (/^\d{10},[^,]*,[AD]$/.test(text)) throw new RegistryFileError(CHANGE_LIST);
    throw new RegistryFileError(
      `Line ${lineNo} is not an area code and a number. Download the file again.`,
    );
  };
  return {
    push(text) {
      const lines = (rest + text).split("\n");
      rest = lines.pop() ?? "";
      lines.forEach(line);
    },
    end: () => line(rest),
  };
}

function xmlReader(out: RegistryNumbers): Reader {
  let rest = "";
  let areaCode: string | null = null;
  let closed = false;
  const attr = (tag: string, name: string) =>
    new RegExp(`\\s${name}=['"]([^'"]*)['"]`).exec(tag)?.[1] ?? "";
  const tag = (t: string) => {
    if (t.startsWith("<ph")) {
      const number = attr(t, "val");
      if (!areaCode || !/^\d{7}$/.test(number))
        throw new RegistryFileError("The file holds something that is not a number. Download it again.");
      mark(out, areaCode, number);
    } else if (t.startsWith("<ac")) {
      areaCode = attr(t, "val");
      if (!/^[2-9]\d{2}$/.test(areaCode))
        throw new RegistryFileError("The file names an area code that does not exist. Download it again.");
    } else if (t.startsWith("</list")) {
      closed = true;
    } else if (t.startsWith("<list") && attr(t, "type") !== "full") {
      throw new RegistryFileError(CHANGE_LIST);
    }
  };
  return {
    push(text) {
      const parts = (rest + text).split(">");
      rest = parts.pop() ?? "";
      for (const p of parts) tag(p.trim());
    },
    end() {
      if (!closed || rest.trim()) throw new RegistryFileError(CUT_OFF);
    },
  };
}

/** Feed one uncompressed list into `out`. Returns how many bytes it was. */
async function readList(list: Blob | ReadableStream<Uint8Array>, out: RegistryNumbers) {
  const stream = list instanceof Blob ? list.stream() : list;
  const chunks = stream.getReader();
  const decoder = new TextDecoder();
  let reader: Reader | null = null;
  let bytes = 0;
  for (;;) {
    const { done, value } = await chunks.read();
    if (done) break;
    bytes += value.length;
    const text = decoder.decode(value, { stream: true });
    if (!reader && !text.trim()) continue;
    reader ??= text.trimStart().startsWith("<") ? xmlReader(out) : flatReader(out);
    reader.push(text);
  }
  reader?.end();
  return bytes;
}

/** The files inside a zip, from its central directory. */
async function zipEntries(file: Blob) {
  const tailStart = Math.max(0, file.size - 65_557);
  const tail = new DataView(await file.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new RegistryFileError(CUT_OFF);
  const count = tail.getUint16(end + 10, true);
  const at = tail.getUint32(end + 16, true);
  const dir = new DataView(
    await file.slice(at, at + tail.getUint32(end + 12, true)).arrayBuffer(),
  );
  const entries: { method: number; packed: number; size: number; at: number }[] = [];
  for (let p = 0, i = 0; i < count; i += 1) {
    const size = dir.getUint32(p + 24, true);
    if (size > 0)
      entries.push({
        method: dir.getUint16(p + 10, true),
        packed: dir.getUint32(p + 20, true),
        size,
        at: dir.getUint32(p + 42, true),
      });
    p += 46 + dir.getUint16(p + 28, true) + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
  }
  return entries;
}

/** Feed every list inside a zip into `out`. */
async function readZip(file: Blob, out: RegistryNumbers) {
  for (const e of await zipEntries(file)) {
    const local = new DataView(await file.slice(e.at, e.at + 30).arrayBuffer());
    const start = e.at + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    const packed = file.slice(start, start + e.packed);
    if (e.method !== 0 && e.method !== 8)
      throw new RegistryFileError("Unzip the file first, then choose the file inside it.");
    const bytes = await readList(
      e.method === 8 ? packed.stream().pipeThrough(new DecompressionStream("deflate-raw")) : packed,
      out,
    );
    if (bytes !== e.size) throw new RegistryFileError(CUT_OFF);
  }
}

/**
 * Every number in a registry download, zipped or not. Throws RegistryFileError,
 * with a sentence for the person loading it, on anything but a whole full list.
 */
export async function readRegistryFile(file: Blob): Promise<RegistryNumbers> {
  const out: RegistryNumbers = new Map();
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const zipped = head[0] === 0x50 && head[1] === 0x4b;
  if (!zipped) {
    await readList(file, out);
  } else {
    try {
      await readZip(file, out);
    } catch (err) {
      // A piece missing from a zip shows up as whichever read runs off its end.
      throw err instanceof RegistryFileError ? err : new RegistryFileError(CUT_OFF);
    }
  }
  if (out.size === 0) throw new RegistryFileError("No phone numbers found in that file.");
  return out;
}

/** Base64 of a bitmap, as dnc_registry_import takes it. */
export function toBase64(bits: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bits.length; i += 0x8000)
    s += String.fromCharCode(...bits.subarray(i, i + 0x8000));
  return btoa(s);
}
