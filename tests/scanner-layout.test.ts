import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyScannerLayout,
  parseAppDescriptor,
  parsePartitionTable,
  productionLayoutMatches,
} from "../lib/scanner-layout";

const encoder = new TextEncoder();

function write32(data: Uint8Array, offset: number, value: number) {
  new DataView(data.buffer).setUint32(offset, value, true);
}

function entry(
  type: number,
  subtype: number,
  offset: number,
  size: number,
  label: string,
): Uint8Array {
  const data = new Uint8Array(32).fill(0);
  data[0] = 0xaa;
  data[1] = 0x50;
  data[2] = type;
  data[3] = subtype;
  write32(data, 4, offset);
  write32(data, 8, size);
  data.set(encoder.encode(label).slice(0, 15), 12);
  return data;
}

function table(entries: Uint8Array[]): Uint8Array {
  const data = new Uint8Array(0x1000).fill(0xff);
  entries.forEach((item, index) => data.set(item, index * 32));
  return data;
}

function descriptor(projectName = "readv2"): Uint8Array {
  const data = new Uint8Array(0x100).fill(0);
  data[0] = 0xe9;
  write32(data, 0x20, 0xabcd5432);
  data.set(encoder.encode("test-build"), 0x30);
  data.set(encoder.encode(projectName), 0x50);
  return data;
}

const productionEntries = [
  entry(1, 2, 0x9000, 0x6000, "nvs"),
  entry(0, 0, 0x10000, 0x200000, "factory"),
  entry(0, 0x10, 0x210000, 0x200000, "ota_0"),
  entry(0, 0x11, 0x410000, 0x200000, "ota_1"),
  entry(1, 0, 0x610000, 0x2000, "ota_data"),
  entry(1, 0x82, 0x612000, 0x600000, "storage"),
];

test("recognizes the production scanner layout", () => {
  const partitions = parsePartitionTable(table(productionEntries));
  assert.equal(productionLayoutMatches(partitions), true);
  assert.equal(classifyScannerLayout(partitions, [parseAppDescriptor(descriptor())]), "production");
});

test("routes a proven scanner with an older layout to migration", () => {
  const partitions = parsePartitionTable(
    table([
      entry(1, 2, 0x9000, 0x6000, "nvs"),
      entry(0, 0, 0x10000, 0x180000, "factory"),
      entry(1, 0x82, 0x190000, 0x200000, "storage"),
    ]),
  );
  assert.equal(classifyScannerLayout(partitions, [parseAppDescriptor(descriptor())]), "legacy");
});

test("refuses a non-scanner ESP32 without writing", () => {
  const partitions = parsePartitionTable(table(productionEntries));
  assert.equal(classifyScannerLayout(partitions, [parseAppDescriptor(descriptor("other-app"))]), "unknown");
});

test("rejects malformed and out-of-range partition tables", () => {
  assert.throws(() => parsePartitionTable(new Uint8Array(32)), /magic/i);
  assert.throws(
    () => parsePartitionTable(table([entry(0, 0, 0xf00000, 0x200000, "factory")])),
    /flash size/i,
  );
});
