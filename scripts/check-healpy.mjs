// Compares the numbers and the grid (on a sphere, as healpy has it) with the healpy values in the tests of EqualTiles (MIT). The file is read over the
// network and is not stored here. Run `npm run build` first, then `node scripts/check-healpy.mjs`.
import { Healpix } from "../packages/bake/dist/index.js";
import { faceIxIyToTileId, tileIdToFaceIxIy } from "../packages/core/dist/index.js";

const REV = "e67760cc306ae1c80fb1521f84cfbff95370380e";
const r = await fetch(`https://raw.githubusercontent.com/kenjiyoshidahome2026-bit/equaltiles/${REV}/tests/fixtures/healpix-healpy.json`);
if (!r.ok) throw new Error(`HTTP ${r.status}`);
const fx = await r.json(), hp = new Healpix("geodetic");
let points = 0, wrong = 0, ids = 0, worst = 0;
for (const [lon, lat, ...pix] of fx.points) fx.orders.forEach((k, i) => {
  points++;
  if (hp.lonLatToNest(lon, lat, k) !== pix[i]) wrong++;
  const c = hp.cellOf(k, pix[i]), id = faceIxIyToTileId(c.face, k, c.ix, c.iy), b = tileIdToFaceIxIy(id);
  if (id !== 4 * 4 ** k + pix[i] - 4 || b.face !== c.face || b.ix !== c.ix || b.iy !== c.iy) ids++; // UNIQ - 4
});
for (const [k, p, lon, lat] of fx.centers) {
  const c = hp.cellOf(k, p), ll = hp.xyfToLonLat(c.face, (c.ix + 0.5) / 2 ** k, (c.iy + 0.5) / 2 ** k);
  const d = Math.abs(((((ll[0] - lon) % 360) + 540) % 360) - 180);
  worst = Math.max(worst, d * Math.cos((lat * Math.PI) / 180), Math.abs(ll[1] - lat));
}
console.log(`healpy ${fx.healpy}: ${points} numbers, ${wrong} differ; ${ids} TileIDs differ; ${fx.centers.length} centres, at most ${worst.toExponential(1)} degrees off`);
process.exit(wrong || ids || worst > 1e-9 ? 1 : 0);
