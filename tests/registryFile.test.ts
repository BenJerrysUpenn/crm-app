// Reading a National Do Not Call Registry download. The files are made up, in
// the formats the registry documents; every number is a 555-01xx one.

import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BITMAP_BYTES, readRegistryFile, RegistryFileError, toBase64 } from "@/lib/callDesk/registryFile";

const FLAT = "215,5550100\n215,5550101\n215,0000000\n215,9999999\n";
const XML =
  "<list type='full' level='ac' val='215' /><ac val='215'><ph val='5550100' /><ph val='5550101' /></ac></list>";

/** A zip as PKZIP writes one: local headers, central directory, end record. */
function zip(files: Record<string, string>, { method = 8, size }: { method?: number; size?: number } = {}): Blob {
  const parts: Buffer[] = [];
  const dir: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const packed = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size ?? raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), packed);
    dir.push(central, Buffer.from(name));
    at += 30 + name.length + packed.length;
  }
  const central = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(at, 16);
  return new Blob([Buffer.concat([...parts, central, end])]);
}

/** The zip with bytes `from` to `to` missing, as an interrupted, resumed download leaves it. */
const without = (file: Blob, from: number, to: number) =>
  new Blob([file.slice(0, from), file.slice(to)]);

const listed = (bits: Uint8Array | undefined, n: number) => ((bits?.[n >> 3] ?? 0) >> (n & 7)) & 1;
const count = (bits: Uint8Array) => bits.reduce((s, b) => s + b.toString(2).replace(/0/g, "").length, 0);

describe("readRegistryFile", () => {
  it("reads a flat full list, first and last possible numbers included", async () => {
    const out = await readRegistryFile(new Blob([FLAT]));
    expect([...out.keys()]).toEqual(["215"]);
    const bits = out.get("215")!;
    expect(bits.length).toBe(BITMAP_BYTES);
    expect([0, 5550100, 5550101, 9999999].map((n) => listed(bits, n))).toEqual([1, 1, 1, 1]);
    expect(count(bits)).toBe(4);
  });

  it("reads an XML full list, and a list holding several area codes", async () => {
    expect(count((await readRegistryFile(new Blob([XML]))).get("215")!)).toBe(2);
    const state = XML.replace("</list>", "<ac val='267'><ph val='5550199' /></ac></list>");
    const out = await readRegistryFile(new Blob([state]));
    expect([...out.keys()]).toEqual(["215", "267"]);
    expect(listed(out.get("267"), 5550199)).toBe(1);
  });

  it("reads zips, compressed or stored, with one file or several, and Windows line ends", async () => {
    for (const method of [8, 0]) {
      const out = await readRegistryFile(
        zip({ "215.txt": FLAT.replace(/\n/g, "\r\n"), "609.txt": "609,5550100" }, { method }),
      );
      expect([count(out.get("215")!), count(out.get("609")!)]).toEqual([4, 1]);
    }
  });

  it("reads a list longer than one chunk without losing a line", async () => {
    const many = Array.from({ length: 200_000 }, (_, i) => `215,${String(i * 7).padStart(7, "0")}`);
    expect(count((await readRegistryFile(zip({ "215.txt": many.join("\n") }))).get("215")!)).toBe(200_000);
  });

  it("reads an XML list longer than one chunk without losing a number", async () => {
    const many = Array.from({ length: 50_000 }, (_, i) => `<ph val='${String(i * 7).padStart(7, "0")}' />`);
    const file = zip({ "215.xml": XML.replace("<ph val='5550100' />", many.join("")) });
    expect(count((await readRegistryFile(file)).get("215")!)).toBe(50_001);
  });

  it.each([
    ["a flat change list", new Blob(["2155550100,2026-12-01T00:00:00,A\n"]), /change list/],
    ["a zipped change list", zip({ "215.txt": "2155550100,2026-12-01T00:00:00,A\n" }), /change list/],
    ["an XML change list", new Blob([XML.replace("full", "change")]), /change list/],
    ["a number cut short at the end", new Blob([FLAT + "215,55501"]), /Line 5 is not/],
    ["XML that stops early", new Blob([XML.replace("</list>", "")]), /cut off/],
    ["XML with a short number", new Blob([XML.replace("5550101", "55501")]), /not a number/],
    ["XML with no such area code", new Blob([XML.replace("<ac val='215'", "<ac val='015'")]), /area code/],
    ["a page saved instead of the file", new Blob(["please log in"]), /Line 1 is not/],
    ["an empty file", new Blob(["\n"]), /No phone numbers/],
    ["a zip cut short", zip({ "215.txt": FLAT }).slice(0, 60), /cut off/],
    ["a zip with a piece missing from its middle", without(zip({ "215.txt": FLAT }), 10, 40), /cut off/],
    ["a zip whose index is damaged", without(zip({ "215.txt": FLAT }), 60, 90), /cut off/],
    ["a zip whose file is shorter than it says", zip({ "215.txt": FLAT }, { size: 999 }), /cut off/],
    ["a zip packed another way", zip({ "215.txt": FLAT }, { method: 12 }), /Unzip/],
  ])("refuses %s, with a sentence for the person loading it", async (_what, file, message) => {
    const refusal = await readRegistryFile(file).catch((err) => err);
    // The load page shows only a RegistryFileError's message.
    expect(refusal).toBeInstanceOf(RegistryFileError);
    expect(refusal.message).toMatch(message);
  });
});

describe("toBase64", () => {
  it("gives the database the same bytes", async () => {
    const bits = (await readRegistryFile(new Blob([FLAT]))).get("215")!;
    expect(Buffer.from(toBase64(bits), "base64").equals(Buffer.from(bits))).toBe(true);
  });
});
