/** TileID <-> (face, order, ix, iy). TileID = UNIQ - 4 = 4*(4^k - 1) + npix. See documents/SPEC.md. */
export const MAX_ORDER = 24;
const TWO24 = 16777216;
const TWO12 = 4096;

/** Spread the low 24 bits of v so that bit i moves to bit 2i. Result < 2^48. */
function spread24(v: number): number {
  let r = 0;
  for (let i = 0; i < 24; i++) if ((v >>> i) & 1) r += 2 ** (2 * i);
  return r;
}
/** Inverse of spread24 for a value < 2^24 that holds 12 interleaved bits at even positions. */
function compact24(v: number): number {
  let r = 0;
  for (let i = 0; i < 12; i++) if ((v >>> (2 * i)) & 1) r |= 1 << i;
  return r;
}

export function interleave(ix: number, iy: number): number {
  return spread24(ix) + 2 * spread24(iy);
}

function evenBits(n: number): number {
  return compact24(n % TWO24) + compact24(Math.floor(n / TWO24)) * TWO12;
}

/** Split the interleaved number (< 2^48) into [ix, iy]. */
export function deinterleave(n: number): [number, number] {
  return [evenBits(n), evenBits(Math.floor(n / 2))];
}

/** First TileID of an Norder: 4*(4^k - 1) = number of tiles in all lower orders. */
export function orderBase(order: number): number {
  return 4 * (4 ** order - 1);
}

function checkOrder(order: number): void {
  if (!Number.isInteger(order) || order < 0 || order > MAX_ORDER) throw new RangeError(`Norder out of range 0..${MAX_ORDER}: ${order}`);
}

export function faceIxIyToTileId(face: number, order: number, ix: number, iy: number): number {
  checkOrder(order);
  const n = 2 ** order;
  if (!Number.isInteger(face) || face < 0 || face > 11) throw new RangeError(`face out of range 0..11: ${face}`);
  if (!Number.isInteger(ix) || !Number.isInteger(iy) || ix < 0 || iy < 0 || ix >= n || iy >= n) {
    throw new RangeError(`ix/iy out of range 0..${n - 1}: ${ix},${iy}`);
  }
  return orderBase(order) + face * 4 ** order + interleave(ix, iy);
}

export interface TileCoord {
  face: number;
  order: number;
  ix: number;
  iy: number;
}

export function tileIdToFaceIxIy(id: number): TileCoord {
  if (!Number.isSafeInteger(id) || id < 0) throw new RangeError(`bad TileID: ${id}`);
  let order = 0;
  while (order < MAX_ORDER && id >= orderBase(order + 1)) order++;
  if (id >= orderBase(order + 1)) throw new RangeError(`TileID beyond Norder ${MAX_ORDER}: ${id}`);
  const npix = id - orderBase(order);
  const per = 4 ** order;
  const face = Math.floor(npix / per);
  const [ix, iy] = deinterleave(npix - face * per);
  return { face, order, ix, iy };
}

/** HEALPix UNIQ = 4*4^k + npix = TileID + 4. */
export const tileIdToUniq = (id: number): number => id + 4;
export const uniqToTileId = (uniq: number): number => uniq - 4;
