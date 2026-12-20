export const HEADER_LENGTH = 144;
export const ROOT_AREA = 16384; // header + compressed root directory must fit here
export const VERSION = 1;
export const MAGIC = [0x65, 0x71, 0x75, 0x61, 0x74]; // "equat"

export interface EquatHeader {
  version: number;
  rootOffset: number;
  rootLength: number;
  metadataOffset: number;
  metadataLength: number;
  leafOffset: number;
  leafLength: number;
  dataOffset: number;
  dataLength: number;
  numAddressedTiles: number;
  numTileEntries: number;
  numTileContents: number;
  clustered: boolean;
  internalCompression: number;
  tileCompression: number;
  tileType: number;
  minOrder: number;
  maxOrder: number;
  minLon: number; // degrees
  minLat: number;
  maxLon: number;
  maxLat: number;
  centerOrder: number;
  centerLon: number;
  centerLat: number;
  /** bit f set = face f has tiles */
  faceMask: number;
  /** true if any of the 15 reserved bytes is not 0 */
  reservedNonZero: boolean;
}

const E7 = 1e7;
const TWO32 = 4294967296;

function putU64(dv: DataView, o: number, v: number): void {
  if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`bad uint64: ${v}`);
  dv.setUint32(o, v % TWO32, true);
  dv.setUint32(o + 4, Math.floor(v / TWO32), true);
}
function getU64(dv: DataView, o: number): number {
  const v = dv.getUint32(o + 4, true) * TWO32 + dv.getUint32(o, true);
  if (!Number.isSafeInteger(v)) throw new RangeError("uint64 too large");
  return v;
}

export function writeHeader(h: Omit<EquatHeader, "version" | "reservedNonZero">): Uint8Array {
  const out = new Uint8Array(HEADER_LENGTH);
  const dv = new DataView(out.buffer);
  out.set(MAGIC, 0); // bytes 5,6 stay 0
  dv.setUint8(7, VERSION);
  const nums = [h.rootOffset, h.rootLength, h.metadataOffset, h.metadataLength, h.leafOffset, h.leafLength, h.dataOffset, h.dataLength, h.numAddressedTiles, h.numTileEntries, h.numTileContents];
  nums.forEach((v, i) => putU64(dv, 8 + 8 * i, v));
  dv.setUint8(0x60, h.clustered ? 1 : 0);
  dv.setUint8(0x61, h.internalCompression);
  dv.setUint8(0x62, h.tileCompression);
  dv.setUint8(0x63, h.tileType);
  dv.setUint8(0x64, h.minOrder);
  dv.setUint8(0x65, h.maxOrder);
  dv.setInt32(0x66, Math.round(h.minLon * E7), true);
  dv.setInt32(0x6a, Math.round(h.minLat * E7), true);
  dv.setInt32(0x6e, Math.round(h.maxLon * E7), true);
  dv.setInt32(0x72, Math.round(h.maxLat * E7), true);
  dv.setUint8(0x76, h.centerOrder);
  dv.setInt32(0x77, Math.round(h.centerLon * E7), true);
  dv.setInt32(0x7b, Math.round(h.centerLat * E7), true);
  dv.setUint16(0x7f, h.faceMask, true);
  return out;
}

/** Throws on a wrong magic number or an unknown version. */
export function readHeader(bytes: Uint8Array): EquatHeader {
  if (bytes.length < HEADER_LENGTH) throw new Error("equat: header is shorter than 144 bytes");
  for (let i = 0; i < 5; i++) if (bytes[i] !== MAGIC[i]) throw new Error("equat: wrong magic number");
  if (bytes[5] !== 0 || bytes[6] !== 0) throw new Error("equat: wrong magic number (bytes 5-6 must be 0)");
  const version = bytes[7]!;
  if (version !== VERSION) throw new Error(`equat: unknown version ${version}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, HEADER_LENGTH);
  let reservedNonZero = false;
  for (let i = 0x81; i < HEADER_LENGTH; i++) if (bytes[i] !== 0) reservedNonZero = true;
  return {
    version,
    rootOffset: getU64(dv, 8),
    rootLength: getU64(dv, 16),
    metadataOffset: getU64(dv, 24),
    metadataLength: getU64(dv, 32),
    leafOffset: getU64(dv, 40),
    leafLength: getU64(dv, 48),
    dataOffset: getU64(dv, 56),
    dataLength: getU64(dv, 64),
    numAddressedTiles: getU64(dv, 72),
    numTileEntries: getU64(dv, 80),
    numTileContents: getU64(dv, 88),
    clustered: dv.getUint8(0x60) === 1,
    internalCompression: dv.getUint8(0x61),
    tileCompression: dv.getUint8(0x62),
    tileType: dv.getUint8(0x63),
    minOrder: dv.getUint8(0x64),
    maxOrder: dv.getUint8(0x65),
    minLon: dv.getInt32(0x66, true) / E7,
    minLat: dv.getInt32(0x6a, true) / E7,
    maxLon: dv.getInt32(0x6e, true) / E7,
    maxLat: dv.getInt32(0x72, true) / E7,
    centerOrder: dv.getUint8(0x76),
    centerLon: dv.getInt32(0x77, true) / E7,
    centerLat: dv.getInt32(0x7b, true) / E7,
    faceMask: dv.getUint16(0x7f, true),
    reservedNonZero
  };
}
