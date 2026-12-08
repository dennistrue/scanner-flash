export const PARTITION_TABLE_ADDRESS = 0x8000;
export const PARTITION_TABLE_SIZE = 0x1000;
export const FALLBACK_APP_ADDRESS = 0x10000;
export const APP_DESCRIPTOR_SIZE = 0x100;

export type Partition = {
  type: number;
  subtype: number;
  offset: number;
  size: number;
  label: string;
  flags: number;
};

export type AppDescriptor = {
  version: string;
  projectName: string;
};

export type LayoutKind = "production" | "legacy" | "unknown";

const PRODUCTION_PARTITIONS = [
  { label: "factory", type: 0x00, subtype: 0x00, offset: 0x010000, size: 0x200000 },
  { label: "ota_0", type: 0x00, subtype: 0x10, offset: 0x210000, size: 0x200000 },
  { label: "ota_1", type: 0x00, subtype: 0x11, offset: 0x410000, size: 0x200000 },
  { label: "ota_data", type: 0x01, subtype: 0x00, offset: 0x610000, size: 0x002000 },
  { label: "storage", type: 0x01, subtype: 0x82, offset: 0x612000, size: 0x600000 },
] as const;

function readUint32LE(data: Uint8Array, offset: number): number {
  return (
    data[offset] |
    (data[offset + 1] << 8) |
    (data[offset + 2] << 16) |
    (data[offset + 3] << 24)
  ) >>> 0;
}

function readCString(data: Uint8Array, offset: number, length: number): string {
  const bytes = data.slice(offset, offset + length);
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(end >= 0 ? bytes.slice(0, end) : bytes).trim();
}

export function parsePartitionTable(data: Uint8Array): Partition[] {
  if (data.length < 32) {
    throw new Error("Partition table is too short.");
  }

  const partitions: Partition[] = [];
  for (let offset = 0; offset + 32 <= data.length; offset += 32) {
    const first = data[offset];
    const second = data[offset + 1];
    if (first === 0xff && second === 0xff) break;
    if (first === 0xeb && second === 0xeb) break;
    if (first !== 0xaa || second !== 0x50) {
      if (partitions.length === 0) {
        throw new Error("Partition table magic is invalid.");
      }
      break;
    }

    const partition: Partition = {
      type: data[offset + 2],
      subtype: data[offset + 3],
      offset: readUint32LE(data, offset + 4),
      size: readUint32LE(data, offset + 8),
      label: readCString(data, offset + 12, 16),
      flags: readUint32LE(data, offset + 28),
    };

    if (!partition.label || partition.size === 0) {
      throw new Error("Partition table contains an empty entry.");
    }
    if (partition.offset + partition.size > 0x1000000) {
      throw new Error("Partition table exceeds the scanner flash size.");
    }
    partitions.push(partition);
  }

  if (partitions.length === 0) {
    throw new Error("No partition entries were found.");
  }
  return partitions;
}

export function parseAppDescriptor(data: Uint8Array): AppDescriptor | null {
  if (data.length < 0x70 || data[0] !== 0xe9) return null;
  if (readUint32LE(data, 0x20) !== 0xabcd5432) return null;

  const descriptor = {
    version: readCString(data, 0x30, 32),
    projectName: readCString(data, 0x50, 32),
  };
  return descriptor.projectName ? descriptor : null;
}

export function productionLayoutMatches(partitions: Partition[]): boolean {
  return PRODUCTION_PARTITIONS.every((expected) =>
    partitions.some(
      (partition) =>
        partition.label === expected.label &&
        partition.type === expected.type &&
        partition.subtype === expected.subtype &&
        partition.offset === expected.offset &&
        partition.size === expected.size,
    ),
  );
}

export function scannerAppOffsets(partitions: Partition[]): number[] {
  const offsets = partitions
    .filter((partition) => partition.type === 0x00 && partition.size >= 0x100000)
    .map((partition) => partition.offset);
  return [...new Set(offsets.length ? offsets : [FALLBACK_APP_ADDRESS])];
}

export function classifyScannerLayout(
  partitions: Partition[],
  descriptors: Array<AppDescriptor | null>,
): LayoutKind {
  const hasScannerApp = descriptors.some((descriptor) => descriptor?.projectName === "readv2");
  if (!hasScannerApp) return "unknown";
  return productionLayoutMatches(partitions) ? "production" : "legacy";
}
