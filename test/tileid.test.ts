import { describe, expect, it } from "vitest";
import { MAX_ORDER, faceIxIyToTileId, orderBase, tileIdToFaceIxIy, tileIdToUniq, interleave } from "@equat/core";

/** Independent reference: interleave with BigInt. */
function refNpix(face: number, k: number, ix: number, iy: number): number {
  let n = 0n;
  for (let b = 0n; b < 26n; b++) n |= (((BigInt(ix) >> b) & 1n) << (2n * b)) | (((BigInt(iy) >> b) & 1n) << (2n * b + 1n));
  return Number(BigInt(face) * 4n ** BigInt(k) + n);
}

describe("TileID", () => {
  it("matches the examples in the SPEC", () => {
    expect(faceIxIyToTileId(0, 0, 0, 0)).toBe(0);
    expect(faceIxIyToTileId(11, 0, 0, 0)).toBe(11);
    expect(faceIxIyToTileId(0, 1, 0, 0)).toBe(12);
    expect(faceIxIyToTileId(0, 1, 1, 0)).toBe(13); // ix bit goes to the even position
    expect(faceIxIyToTileId(0, 1, 0, 1)).toBe(14);
    expect(faceIxIyToTileId(11, 1, 1, 1)).toBe(59);
    expect(faceIxIyToTileId(0, 2, 0, 0)).toBe(60);
  });

  it("is UNIQ - 4", () => {
    for (const [f, k, x, y] of [[3, 5, 7, 9], [11, 24, 2 ** 24 - 1, 5]] as const) {
      const npix = refNpix(f, k, x, y);
      expect(tileIdToUniq(faceIxIyToTileId(f, k, x, y))).toBe(4 * 4 ** k + npix);
    }
  });

  it("orders follow each other without gaps, and round-trip at order and face borders (Norder 0..24)", () => {
    for (let k = 0; k <= MAX_ORDER; k++) {
      const m = 2 ** k - 1;
      const first = faceIxIyToTileId(0, k, 0, 0);
      expect(first).toBe(orderBase(k));
      expect(tileIdToFaceIxIy(first)).toEqual({ face: 0, order: k, ix: 0, iy: 0 });
      const last = faceIxIyToTileId(11, k, m, m);
      expect(last + 1).toBe(orderBase(k + 1));
      expect(tileIdToFaceIxIy(last)).toEqual({ face: 11, order: k, ix: m, iy: m });
      for (let f = 0; f < 12; f++) {
        for (const [x, y] of [[0, 0], [m, 0], [0, m], [m, m], [m >> 1, m >> 1], [Math.min((m >> 1) + 1, m), m >> 1]]) {
          const id = faceIxIyToTileId(f, k, x, y);
          expect(id).toBe(orderBase(k) + refNpix(f, k, x, y));
          expect(tileIdToFaceIxIy(id)).toEqual({ face: f, order: k, ix: x, iy: y });
        }
        if (f < 11) {
          // last tile of face f is followed by the first tile of face f+1
          expect(faceIxIyToTileId(f, k, m, m) + 1).toBe(faceIxIyToTileId(f + 1, k, 0, 0));
        }
      }
    }
  });

  it("round-trips random tiles", () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < 20000; i++) {
      const k = Math.floor(rnd() * 25);
      const f = Math.floor(rnd() * 12);
      const x = Math.floor(rnd() * 2 ** k), y = Math.floor(rnd() * 2 ** k);
      expect(tileIdToFaceIxIy(faceIxIyToTileId(f, k, x, y))).toEqual({ face: f, order: k, ix: x, iy: y });
      expect(interleave(x, y)).toBe(refNpix(0, k, x, y));
    }
  });

  it("rejects bad input", () => {
    expect(() => faceIxIyToTileId(12, 0, 0, 0)).toThrow();
    expect(() => faceIxIyToTileId(0, 25, 0, 0)).toThrow();
    expect(() => faceIxIyToTileId(0, 1, 2, 0)).toThrow();
    expect(() => tileIdToFaceIxIy(orderBase(25))).toThrow();
  });
});
