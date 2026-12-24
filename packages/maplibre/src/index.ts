/**
 * A thin bridge between an .equat file and maplibre-gl-equaltiles (MIT, yuiseki).
 *
 * The plugin's `EqualTilesArchive` can take two replacements through its options:
 * `index` (instead of fetching index.json) and `readTile` (instead of reading face{f}.pmtiles).
 * This module makes both from an equat reader. It does not import the plugin, so the plugin
 * can be bundled or versioned however the application likes.
 *
 * Needs `new Protocol({ workers: 0 })`: functions cannot be sent to a Web Worker.
 */
import type { EquatArchive } from "@equat/reader";

/** `(face, order, ix, iy) => bytes`. The plugin expects tiles with the tile compression removed. */
export type RawTileReader = (face: number, order: number, ix: number, iy: number) => Promise<Uint8Array | undefined>;

export interface PluginArchiveOptions {
  index: ReturnType<EquatArchive["getIndex"]> & { faces: { face: number; file: string }[] };
  readTile: RawTileReader;
}

export function equatArchiveOptions(archive: EquatArchive): PluginArchiveOptions {
  const index = archive.getIndex() as PluginArchiveOptions["index"];
  return {
    index,
    readTile: (face, order, ix, iy) => archive.getTile(face, order, ix, iy, { decompress: true })
  };
}

interface ProtocolLike {
  add(archive: unknown): void;
}
const latitudes = new WeakMap<ProtocolLike, string>();
type ArchiveCtor = new (baseUrl: string, options: any) => unknown;

/**
 * Register a bundle named `name` with a plugin Protocol. Afterwards the style source URL is
 * `equaltiles://<name>` (or the protocol's own scheme). `ArchiveClass` is the plugin's `EqualTilesArchive`.
 * Throws when the tiles must not be drawn (ET SPEC 2 and 7): an unknown `kind`, `lat` or `ellipsoid`, a body other than the
 * Earth (the map is the Earth), or another latitude type than the bundles added before.
 */
export function addEquatBundle(protocol: ProtocolLike, ArchiveClass: ArchiveCtor, name: string, archive: EquatArchive, options: Record<string, unknown> = {}): string[] {
  if (!archive.usable) throw new Error(`equat: ${name} cannot be drawn: ${archive.warnings.join("; ")}`);
  if (archive.body !== "earth") throw new Error(`equat: ${name} is a bundle of another body (${archive.body}), not of the Earth`);
  const lat = latitudes.get(protocol);
  if (lat && lat !== archive.latitude) throw new Error(`equat: ${name} has ${archive.latitude} latitude, the bundles added before have ${lat}: they do not fit on one map`);
  latitudes.set(protocol, archive.latitude);
  protocol.add(new ArchiveClass(name, { ...options, ...equatArchiveOptions(archive) }));
  return archive.warnings;
}
