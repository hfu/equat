import { afterAll, describe, expect, it } from "vitest";
import path from "node:path";
import { PMTiles } from "pmtiles";
import { open } from "@equat/reader";
import { addEquatBundle, equatArchiveOptions } from "@equat/maplibre";
import { nodeFileSource } from "../packages/reader/src/node.js";

const fx = path.resolve(__dirname, "../fixtures/osm-mlt-tahiti");
const toClose: { close(): Promise<void> }[] = [];
afterAll(async () => { await Promise.all(toClose.map((c) => c.close())); });

describe("@equat/maplibre", () => {
  it("makes `index` and `readTile` for the plugin's EqualTilesArchive", async () => {
    const ar = await open(path.join(fx, "osm-mlt-tahiti.equat"));
    toClose.push(ar);
    const o = equatArchiveOptions(ar);
    expect(o.index).toMatchObject({ format: "mlt", minOrder: 4, maxOrder: 12, extent: 4096 });
    const src = await nodeFileSource(path.join(fx, "bundle/face10.pmtiles"));
    toClose.push(src);
    const pm = new PMTiles(src);
    // the plugin wants tiles with the tile compression removed, as pmtiles.js returns them
    for (const [z, x, y] of [[4, 0, 0], [12, 2514, 3813], [8, 100, 100]] as const) {
      const mine = await o.readTile(10, z, x, y);
      const theirs = await pm.getZxy(z, x, y);
      expect(Boolean(mine)).toBe(Boolean(theirs));
      if (mine) expect(Buffer.compare(Buffer.from(mine), Buffer.from(theirs!.data))).toBe(0);
    }
    expect(await o.readTile(3, 4, 0, 0)).toBeUndefined();
  });

  it("addEquatBundle gives the archive to the protocol under a name", async () => {
    const ar = await open(path.join(fx, "osm-mlt-tahiti.equat"));
    toClose.push(ar);
    const added: any[] = [];
    class Fake { constructor(public name: string, public opts: any) {} }
    const warnings = addEquatBundle({ add: (a) => added.push(a) }, Fake, "demo", ar);
    expect(warnings).toEqual([]);
    expect(added[0].name).toBe("demo");
    expect(typeof added[0].opts.readTile).toBe("function");
  });
});
