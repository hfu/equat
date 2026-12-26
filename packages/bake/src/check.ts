/**
 * Checks a bundle against the rules of the EqualTiles SPEC (called ET SPEC here): the catalog (section 7), the `healpix` sections
 * (section 6) and the geometry of vector tiles (section 5). Reads the 12-file form and .equat files, and changes nothing.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { PMTiles, type Source } from "pmtiles";
import { open, bodyOf, KNOWN_KIND, LATITUDE } from "@equat/reader";
import { PmtilesFile, checkTile, listBundle } from "@equat/writer";
import { decodeSourceTile } from "./decode.js";

export interface CheckOptions {
  /** Look inside at most about this many tiles, spread evenly. Default 2000 */
  maxTiles?: number;
  /** Layers whose features are not cut. Default: buildings, buildings3d, building, BldA */
  wholeLayers?: string[];
}
export interface CheckResult { ok: boolean; lines: string[] }

interface Cell { face: number; order: number; ix: number; iy: number }
interface Opened {
  index: Record<string, any>;
  tileType: number;
  sections: { name: string; face?: number; section: any }[];
  cells(): AsyncGenerator<Cell>;
  /** tile without its compression */
  get(c: Cell): Promise<Uint8Array | undefined>;
  close(): Promise<void>;
}

const FORMATS: Record<string, number> = { mvt: 1, png: 2, jpeg: 3, jpg: 3, webp: 4, avif: 5, mlt: 6 };
const WHOLE = ["buildings", "buildings3d", "building", "BldA"];

async function openEquat(input: string): Promise<Opened> {
  const ar = await open(input);
  const eq = ar.getMetadata().equaltiles;
  return {
    index: ar.getIndex(), tileType: ar.header.tileType,
    sections: eq?.healpix ? [{ name: "equaltiles.healpix", section: eq.healpix }] : [],
    cells: () => ar.tiles(),
    get: (c) => ar.getTile(c.face, c.order, c.ix, c.iy, { decompress: true }),
    close: () => ar.close()
  };
}

async function openDir(dir: string): Promise<Opened> {
  const bundle = await listBundle(dir, { requireIndex: true });
  if (!bundle.archives.length) throw new Error(`no face{f}.pmtiles in ${dir}`);
  const sections: Opened["sections"] = [];
  let tileType = -1;
  const byKey = new Map<string, { path: string; pm?: Promise<{ pm: PMTiles; fh: fs.FileHandle }> }>();
  for (const a of bundle.archives) {
    const f = await PmtilesFile.open(a.path);
    try {
      if (tileType >= 0 && tileType !== f.header.tileType) throw new Error(`${a.name}: tile type differs from the other archives`);
      tileType = f.header.tileType;
      sections.push({ name: a.name, face: a.face, section: (await f.metadata()).healpix });
    } finally { await f.close(); }
    byKey.set(a.part ? `${a.face}/${a.part.ix}/${a.part.iy}` : `${a.face}`, { path: a.path });
  }
  const at = (key: string) => {
    const e = byKey.get(key);
    if (e) e.pm ??= fs.open(e.path, "r").then((fh) => {
      const source: Source = { getKey: () => e.path, getBytes: async (offset, length) => {
        const b = new Uint8Array(length), { bytesRead } = await fh.read(b, 0, length, offset);
        return { data: b.buffer.slice(0, bytesRead) as ArrayBuffer };
      } };
      return { pm: new PMTiles(source), fh };
    });
    return e?.pm;
  };
  return {
    index: bundle.index, tileType, sections,
    async *cells() {
      for (const a of bundle.archives) {
        const f = await PmtilesFile.open(a.path);
        try { for await (const t of f.tiles()) { checkTile(bundle, a, t); yield { face: a.face, order: t.z, ix: t.x, iy: t.y }; } } finally { await f.close(); }
      }
    },
    async get(c) {
      const p = bundle.parts, up = p ? 2 ** (c.order - p.order) : 1;
      const file = await at(p && c.order >= p.minOrder && bundle.split.has(c.face) ? `${c.face}/${Math.floor(c.ix / up)}/${Math.floor(c.iy / up)}` : `${c.face}`);
      const t = await file?.pm.getZxy(c.order, c.ix, c.iy);
      return t ? new Uint8Array(t.data) : undefined;
    },
    async close() { for (const e of byKey.values()) await (await e.pm)?.fh.close(); }
  };
}

type Side = "E" | "W" | "N" | "S";
/** What one tile says about its edges, by layer and kind: every point on a side, and the points where something was cut. */
interface Edges { on: Map<string, Set<number>>; cuts: [string, Side, number][] }
interface Look { edges: Edges; layers: string[]; notPolygons: number; badTrees: number; polygons: number; clockwise: number; outside: number; badExtent: string[] }

function look(bytes: Uint8Array, format: "mvt" | "mlt", whole: Set<string>): Look {
  const r: Look = { edges: { on: new Map(), cuts: [] }, layers: [], notPolygons: 0, badTrees: 0, polygons: 0, clockwise: 0, outside: 0, badExtent: [] };
  for (const l of decodeSourceTile(bytes, format)) {
    r.layers.push(l.name);
    const E = l.extent, want = l.name === "buildings3d" ? 16384 : 4096;
    if (E !== want) r.badExtent.push(`${l.name} ${E}`);
    for (const f of l.features) {
      const closed = f.kind === "polygon";
      if (!closed) r.notPolygons++;
      // section 5: points, and one ground height for each of them when there is `ground`
      if (l.name === "trees" && (f.kind !== "point" || (f.props.ground !== undefined && String(f.props.ground).split(",").length !== f.parts.flat().length))) r.badTrees++;
      if (closed && l.name !== "buildings3d") {
        r.polygons++;
        const p = f.parts[0]!;
        if (p.reduce((a, q, i) => { const w = p[(i + 1) % p.length]!; return a + q[0] * w[1] - w[0] * q[1]; }, 0) <= 0) r.clockwise++;
      }
      if (whole.has(l.name)) continue;
      for (const part of f.parts) part.forEach((v, i) => {
        if (v[0] < 0 || v[1] < 0 || v[0] > E || v[1] > E) r.outside++;
        if (f.kind === "point") return;
        for (const [side, k, at] of [["W", 0, 0], ["E", 0, E], ["S", 1, 0], ["N", 1, E]] as const) {
          if (v[k] !== at) continue;
          const key = `${f.kind} ${l.name} ${side}`, s = r.edges.on.get(key);
          if (s) s.add(v[1 - k]!); else r.edges.on.set(key, new Set([v[1 - k]!]));
          const a = part[closed ? (i + part.length - 1) % part.length : i - 1], b = part[closed ? (i + 1) % part.length : i + 1];
          if (closed ? (a![k] === at) !== (b![k] === at) : !a || !b) r.edges.cuts.push([`${f.kind} ${l.name}`, side, v[1 - k]!]);
        }
      });
    }
  }
  return r;
}

/** First bytes of an hpxd tile (HPXD.md of ET SPEC, 2 and 3). Undefined when it is not one. */
export function hpxdHeader(stored: Uint8Array): { version: number; width: number; gap: number } | undefined {
  let b = stored;
  if (b[0] !== 72 || b[1] !== 68) { try { b = inflateRawSync(stored); } catch { return undefined; } }
  const version = b[2]!;
  if (b.length < 9 || b[0] !== 72 || b[1] !== 68 || version < 1 || version > 4) return undefined;
  return { version, width: b[5]! | (b[6]! << 8), gap: version < 3 ? 1 : b[8]! };
}

export async function checkBundle(input: string, opt: CheckOptions = {}): Promise<CheckResult> {
  const lines: string[] = [];
  let failures = 0;
  const check = (name: string, pass: boolean, detail: string) => { lines.push(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`); if (!pass) failures++; };
  const note = (name: string, detail: string) => lines.push(`NOTE ${name}: ${detail}`);
  const isDir = !/^https?:/i.test(input) && (await fs.stat(input)).isDirectory();
  const b = isDir ? await openDir(path.resolve(input)) : await openEquat(input);
  try {
    const ix = b.index;
    // section 7
    const kindOk = ix.kind === undefined || KNOWN_KIND.has(ix.kind);
    check("kind", kindOk, `${ix.kind ?? "missing (vector tiles)"}`);
    check("latitude", ix.lat === LATITUDE, `${ix.lat ?? "missing"}${ix.lat === LATITUDE ? "" : ', not "authalic": not an EqualTiles bundle'}`);
    const body = bodyOf(ix.ellipsoid);
    check("ellipsoid", !!body, `${ix.ellipsoid ?? "missing (WGS84)"}${body ? `, body ${body}` : ""}`);
    if (body && ix.ellipsoid !== undefined && ix.ellipsoid !== String(ix.ellipsoid).toUpperCase()) note("ellipsoid", `ET SPEC writes "${String(ix.ellipsoid).toUpperCase()}"`);
    const vector = ix.kind === undefined;
    const geometry = vector && (b.tileType === 1 || b.tileType === 6);
    check("extent", vector ? ix.extent === undefined || ix.extent === 4096 : ix.extent === undefined, `${ix.extent ?? "missing"}${vector ? "" : " (only vector tiles have one)"}`);
    const fmt = ix.format === undefined ? undefined : FORMATS[String(ix.format).toLowerCase()];
    check("format", fmt === undefined || fmt === b.tileType, `${ix.format ?? "missing"}, tile type ${b.tileType}`);
    if (!ix.attribution) note("attribution", "missing");

    // section 6
    const bad: string[] = [];
    for (const { name, face, section: h } of b.sections) {
      if (!h) { bad.push(`${name}: missing`); continue; }
      for (const [k, v] of Object.entries({ scheme: "healpix-face", z: "Norder", x: "ix", y: "iy", ...(face === undefined ? {} : { face }), ...(vector ? { extent: 4096, tileY: "up" } : {}) })) {
        if (h[k] !== v) bad.push(`${name}: ${k} is ${JSON.stringify(h[k])}, not ${JSON.stringify(v)}`);
      }
    }
    if (b.sections.length) check("healpix", !bad.length, bad.length ? bad.slice(0, 5).join("; ") + (bad.length > 5 ? ` and ${bad.length - 5} more` : "") : `${b.sections.length} section(s)`);
    else note("healpix", "the file does not keep the section of its archives (made before 2026-12-25, or by bake)");

    // tiles against the catalog
    let tiles = 0, lo = 99, hi = -1;
    const perFace = new Map<number, number>(), has = new Set<number>();
    for await (const c of b.cells()) { tiles++; has.add(c.order); lo = Math.min(lo, c.order); hi = Math.max(hi, c.order); perFace.set(c.face, (perFace.get(c.face) ?? 0) + 1); }
    check("orders", (ix.minOrder === undefined || ix.minOrder === lo) && (ix.maxOrder === undefined || ix.maxOrder === hi), `tiles ${lo}..${hi}, catalog ${ix.minOrder}..${ix.maxOrder}`);
    check("tiles", ix.tiles === undefined || ix.tiles === tiles, `${tiles}, catalog ${ix.tiles ?? "does not say"}`);
    const listed = (ix.faces ?? []) as any[], faces = [...perFace.keys()].sort((x, y) => x - y);
    check("faces", listed.every((f) => f.file === `face${f.face}.pmtiles`) && (ix.parts ? listed.every((f) => perFace.has(f.face)) : listed.map((f) => f.face).sort((x, y) => x - y).join() === faces.join()), `tiles on ${faces.join(",")}, catalog ${listed.map((f) => f.face).join(",")}`);

    // with `parts`, ET SPEC does not say whether these numbers count them
    const miscounted = ix.parts ? [] : listed.filter((f) => f.tiles !== undefined && f.tiles !== (perFace.get(f.face) ?? 0));
    if (miscounted.length) note("faces", `another number of tiles than the catalog says on ${miscounted.map((f) => `face ${f.face} (${perFace.get(f.face) ?? 0}, not ${f.tiles})`).join(", ")}`);

    // orders that a vector bundle holds. ET SPEC does not describe `levels`; the published catalogs use it, and without it a gap is not explained
    const held = [...has].sort((x, y) => x - y), first = ix.minOrder ?? lo, last = ix.maxOrder ?? hi;
    if (vector && ix.levels?.step !== undefined) {
      const step = ix.levels.step, stepOk = Number.isInteger(step) && step > 0;
      const said: number[] = [];
      if (stepOk) for (let o = first; o <= last; o += step) said.push(o);
      const extra = held.filter((o) => !said.includes(o)), empty = said.filter((o) => !has.has(o));
      check("levels", stepOk && !extra.length && !empty.length, stepOk
        ? `step ${step} from order ${first}, tiles at orders ${held.join(",")}${extra.length ? `; a reader does not look at ${extra.join(",")}` : ""}${empty.length ? `; no tiles at ${empty.join(",")}` : ""}`
        : `step is ${JSON.stringify(step)}, not a whole number above 0`);
    } else if (vector) {
      const gaps: number[] = [];
      for (let o = first; o <= last; o++) if (!has.has(o)) gaps.push(o);
      if (gaps.length) note("levels", `no tiles at orders ${gaps.join(",")}, and the catalog has no levels.step: a viewer may look there and show nothing`);
    }
    // section 7, `overview`
    const ov = vector ? ix.overview ?? undefined : undefined, ovOrders = new Set<number>(Array.isArray(ov?.orders) ? ov.orders : []);
    if (ov !== undefined) {
      const ok = ovOrders.size > 0 && Number.isInteger(ov.from) && has.has(ov.from) && [...ovOrders].every((o) => has.has(o) && o < ov.from);
      check("overview", ok, `orders ${JSON.stringify(ov.orders)} made from ${JSON.stringify(ov.from)}${ok ? "" : ": the orders must have tiles and be coarser than `from`, and `from` must have tiles"}`);
    }

    // HPXD.md
    if (ix.kind === "raster-dem" && ix.format === "hpxd") {
      const root = ix.rootOrder ?? ix.minOrder ?? lo, step = ix.orderStep ?? 1;
      check("hpxd-catalog", /^hpxd-v[1-4]$/.test(ix.encoding) && Number.isInteger(ix.width), `encoding ${ix.encoding ?? "missing"}, width ${ix.width ?? "missing"}`);
      const odd = [...has].filter((o) => o > root && (o - root) % step);
      check("hpxd-orders", !odd.length, `tiles at orders ${[...has].sort((x, y) => x - y).join(",")}, rootOrder ${root}, orderStep ${step}${odd.length ? `: ${odd.join(",")} should not be held` : ""}`);
      const every = Math.max(1, Math.ceil(tiles / (opt.maxTiles ?? 2000)));
      let n = 0, seen = 0, unread = 0, wrong = 0, orphans = 0;
      const versions = new Set<number>();
      for await (const c of b.cells()) {
        if (n++ % every) continue;
        seen++;
        const t = await b.get(c), d = t && hpxdHeader(t);
        if (!d) { unread++; continue; }
        versions.add(d.version);
        if (d.width !== ix.width) wrong++;
        if (c.order <= root) continue;
        if (d.gap !== step) { wrong++; continue; }
        const up = 2 ** d.gap;
        if (!(await b.get({ face: c.face, order: c.order - d.gap, ix: Math.floor(c.ix / up), iy: Math.floor(c.iy / up) }))) orphans++;
      }
      lines.push(`     looked into ${seen} of ${tiles} tiles, hpxd versions ${[...versions].sort().join(",")}; heights are not decoded`);
      check("hpxd-tiles", !unread && !wrong, `${unread} have no hpxd header, ${wrong} have another width or gap than the catalog`);
      check("hpxd-ancestors", !orphans, `${orphans} tiles have no ancestor to be decoded from`);
    }

    // section 5
    if (geometry) {
      const whole = new Set(opt.wholeLayers ?? WHOLE), format = b.tileType === 1 ? "mvt" : "mlt";
      const every = Math.max(1, Math.ceil(tiles / (opt.maxTiles ?? 2000)));
      const cache = new Map<string, Promise<Look | "bad" | undefined>>();
      const at = (c: Cell) => {
        const key = `${c.face}/${c.order}/${c.ix}/${c.iy}`;
        let p = cache.get(key);
        if (!p) {
          p = b.get(c).then((t) => { if (!t) return undefined; try { return look(t, format, whole); } catch { return "bad" as const; } });
          cache.set(key, p);
          if (cache.size > 256) cache.delete(cache.keys().next().value!);
        }
        return p;
      };
      let n = 0, seen = 0, undecodable = 0, polygons = 0, clockwise = 0, outside = 0, badTrees = 0, ovSeen = 0, ovBad = 0, cuts = 0, near = 0, alone = 0;
      const layers = new Set<string>(), extents = new Set<string>();
      for await (const c of b.cells()) {
        if (n++ % every) continue;
        const t = await at(c);
        seen++;
        if (!t || t === "bad") { undecodable++; continue; }
        polygons += t.polygons; clockwise += t.clockwise; outside += t.outside; badTrees += t.badTrees;
        for (const l of t.layers) layers.add(l);
        if (ovOrders.has(c.order)) { ovSeen++; if (t.notPolygons || (Array.isArray(ov.layers) && t.layers.some((l) => !ov.layers.includes(l)))) ovBad++; }
        for (const e of t.badExtent) extents.add(e);
        const size = 2 ** c.order;
        for (const [side, other, dx, dy] of [["E", "W", 1, 0], ["N", "S", 0, 1]] as const) {
          if (c.ix + dx >= size || c.iy + dy >= size) continue; // the next face has other axes
          const u = await at({ ...c, ix: c.ix + dx, iy: c.iy + dy });
          if (!u || u === "bad") continue;
          for (const [from, to, s, o] of [[t, u, side, other], [u, t, other, side]] as const) for (const [what, sd, v] of from.edges.cuts) {
            if (sd !== s) continue;
            cuts++;
            const on = to.edges.on.get(`${what} ${o}`);
            if (on?.has(v)) continue;
            if (on?.has(v - 1) || on?.has(v + 1)) near++; else alone++;
          }
        }
      }
      lines.push(`     looked into ${seen} of ${tiles} tiles, layers ${[...layers].sort().join(",")}`);
      check("decode", !undecodable, `${undecodable} tiles cannot be decoded`);
      check("layer-extent", !extents.size, extents.size ? [...extents].join(", ") : "4096 (buildings3d 16384)");
      if (layers.has("trees")) check("trees", !badTrees, `${badTrees} features are not points, or \`ground\` does not have one value per point`);
      if (ovSeen) check("overview-tiles", !ovBad, `${ovBad} of ${ovSeen} hold more than polygons${Array.isArray(ov.layers) ? ` of ${ov.layers.join(",")}` : ""}`);
      check("winding", !clockwise, `${clockwise} of ${polygons} polygons have a clockwise outer ring`);
      check("range", !outside, `${outside} points outside the tile, without ${[...whole].join(",")}`);
      const off = near + alone;
      // Some have no partner by right: a line that ends there, or a neighbour with only a sliver without area. The published
      // Tahiti tiles have 1.2%. So this only fails when cutting went wrong as a whole; the numbers are there to compare.
      check("cuts", off <= cuts * 0.05, `${cuts - off} of ${cuts} cut points have the same point in the neighbour, ${near} are one unit off, ${alone} have none (up to 5% is allowed)`);
    }
  } finally { await b.close(); }
  lines.push(failures ? `${failures} check(s) FAILED` : "all checks passed");
  return { ok: failures === 0, lines };
}
