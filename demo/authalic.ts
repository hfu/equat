/**
 * Grid latitude for the pinned maplibre-gl-equaltiles (MIT, yuiseki).
 *
 * The plugin treats z of the HEALPix grid as sin(geodetic latitude). ET SPEC 2 says z is
 * sin(authalic latitude) by default, so authalic data lands up to about 14 km off.
 * `scripts/build-docs.mjs` patches a copy of the plugin source at build time so that its
 * latitude <-> z steps call the functions below. Nothing in `.cache/` is changed.
 *
 * The mode is one global value: a page shows authalic OR geodetic bundles, not both.
 */
import { Healpix, type LatitudeType } from "../packages/bake/src/healpix.ts";

let hp = new Healpix("geodetic");
let geodetic = true;

export function setGridLatitude(lat: LatitudeType | undefined, ellipsoid: "WGS84" | "GRS80" = "WGS84"): void {
  // A missing `lat` means geodetic (older bundles).
  geodetic = lat !== "authalic";
  hp = new Healpix(geodetic ? "geodetic" : "authalic", ellipsoid);
}
export const gridLatitude = (): LatitudeType => (geodetic ? "geodetic" : "authalic");

/** Geodetic latitude (degrees) -> z of the grid. */
export const gridLatToZ = (lat: number): number => hp.zOf(Math.max(-90, Math.min(90, lat)));
/** z of the grid -> geodetic latitude (degrees). */
export const gridZToLat = (z: number): number => hp.latOf(z);
/** z of the grid -> sin(geodetic latitude), which Web Mercator needs. */
export const gridZToGeodeticZ = (z: number): number => (geodetic ? z : Math.sin(hp.latOf(z) * Math.PI / 180));
