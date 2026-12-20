/** TileID <-> (face, order, ix, iy). TileID = UNIQ - 4 = 4*(4^k - 1) + npix. See documents/SPEC.md. */
export declare const MAX_ORDER = 24;
export declare function interleave(ix: number, iy: number): number;
/** Split the interleaved number (< 2^48) into [ix, iy]. */
export declare function deinterleave(n: number): [number, number];
/** First TileID of an Norder: 4*(4^k - 1) = number of tiles in all lower orders. */
export declare function orderBase(order: number): number;
export declare function faceIxIyToTileId(face: number, order: number, ix: number, iy: number): number;
export interface TileCoord {
    face: number;
    order: number;
    ix: number;
    iy: number;
}
export declare function tileIdToFaceIxIy(id: number): TileCoord;
/** HEALPix UNIQ = 4*4^k + npix = TileID + 4. */
export declare const tileIdToUniq: (id: number) => number;
export declare const uniqToTileId: (uniq: number) => number;
