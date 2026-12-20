import { Compression, TileType } from "pmtiles";
import { open } from "@equat/reader";

export async function show(input: string): Promise<string> {
  const ar = await open(input);
  const h = ar.header;
  const faces: number[] = [];
  for (let f = 0; f < 12; f++) if (h.faceMask & (1 << f)) faces.push(f);
  const lines = [
    `equat version ${h.version}`,
    `tiles: ${h.numAddressedTiles} addressed, ${h.numTileEntries} entries, ${h.numTileContents} contents`,
    `faces: ${faces.join(",")}   orders: ${h.minOrder}..${h.maxOrder}`,
    `tile type: ${TileType[h.tileType]}   tile compression: ${Compression[h.tileCompression]}   internal compression: ${Compression[h.internalCompression]}`,
    `clustered: ${h.clustered}   latitude: ${ar.latitude}`,
    `bbox: ${h.minLon},${h.minLat},${h.maxLon},${h.maxLat}   center: order ${h.centerOrder} at ${h.centerLon},${h.centerLat}`,
    `root: ${h.rootLength} bytes @${h.rootOffset}   metadata: ${h.metadataLength} @${h.metadataOffset}   leaves: ${h.leafLength} @${h.leafOffset}   data: ${h.dataLength} @${h.dataOffset}`,
    ...ar.warnings.map((w) => `WARNING: ${w}`),
    "metadata:",
    JSON.stringify(ar.getMetadata(), null, 2)
  ];
  await ar.close();
  return lines.join("\n");
}
