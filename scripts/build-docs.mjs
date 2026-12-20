// Builds docs/ (GitHub Pages): demo bundle, data, maplibre-gl files, third-party notices.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const docs = path.join(root, "docs");
const src = (p) => path.join(root, "packages", p, "src/index.ts");
fs.mkdirSync(path.join(docs, "data/bundle"), { recursive: true });
fs.mkdirSync(path.join(docs, "vendor"), { recursive: true });

const fx = path.join(root, "fixtures/osm-mlt-face10");
fs.copyFileSync(path.join(fx, "osm-mlt-face10.equat"), path.join(docs, "data/osm-mlt-face10.equat"));
for (const f of ["index.json", "face10.pmtiles"]) fs.copyFileSync(path.join(fx, "bundle", f), path.join(docs, "data/bundle", f));
fs.copyFileSync(path.join(root, "fixtures/ATTRIBUTION.md"), path.join(docs, "data/ATTRIBUTION.md"));
fs.copyFileSync(path.join(root, "demo/index.html"), path.join(docs, "index.html"));
fs.copyFileSync(path.join(root, "demo/sapporo.html"), path.join(docs, "sapporo.html"));
fs.copyFileSync(path.join(root, "demo/site.css"), path.join(docs, "site.css"));
fs.copyFileSync(path.join(root, "fixtures/sapporo/sapporo-station.equat"), path.join(docs, "data/sapporo-station.equat"));

// maplibre-gl-equaltiles takes z as sin(geodetic latitude). Patch a copy of its source at build time
// (.cache/ is not touched) so that latitude <-> z goes through demo/authalic.ts. Each patch must match once.
const shim = JSON.stringify(path.join(root, "demo/authalic.ts"));
const patches = {
  "vendor/healpix.ts": [
    [/export const hpxLatToZ = [^\n]*\n/, `import { gridLatToZ, gridZToLat } from ${shim};\nexport const hpxLatToZ = gridLatToZ;\n`],
    [/export const hpxZToLat = [^\n]*\n/, `export const hpxZToLat = gridZToLat;\n`]
  ],
  "projected.ts": [
    [/(import \{ xyfToLoc, type HpxCell \} from "\.\/vendor\/healpix\.js";\n)/, `$1import { gridZToGeodeticZ } from ${shim};\n`],
    [/const z = zphi\[0\] > S_MAX \? S_MAX : zphi\[0\] < -S_MAX \? -S_MAX : zphi\[0\];/, `const zg = gridZToGeodeticZ(zphi[0]);\n  const z = zg > S_MAX ? S_MAX : zg < -S_MAX ? -S_MAX : zg;`],
    [/const zc = z > S_MAX \? S_MAX : z < -S_MAX \? -S_MAX : z;/, `const zg = gridZToGeodeticZ(z);\n      const zc = zg > S_MAX ? S_MAX : zg < -S_MAX ? -S_MAX : zg;`]
  ]
};
const authalicPatch = {
  name: "authalic-patch",
  setup(b) {
    b.onLoad({ filter: /maplibre-gl-equaltiles[\\/]src[\\/](vendor[\\/]healpix|projected)\.ts$/ }, (a) => {
      const key = a.path.endsWith("projected.ts") ? "projected.ts" : "vendor/healpix.ts";
      let text = fs.readFileSync(a.path, "utf8");
      for (const [re, to] of patches[key]) {
        if ((text.match(new RegExp(re.source, "g")) ?? []).length !== 1) throw new Error(`authalic patch does not match once: ${key} ${re}`);
        text = text.replace(re, to);
      }
      return { contents: text, loader: "ts", resolveDir: path.dirname(a.path) };
    });
  }
};

await build({
  entryPoints: { demo: path.join(root, "demo/main.ts"), sapporo: path.join(root, "demo/sapporo.ts") },
  outdir: docs,
  bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true, legalComments: "none",
  alias: { "@equat/reader": src("reader"), "@equat/core": src("core"), "@equat/maplibre": src("maplibre") },
  external: ["node:*", "maplibre-gl"],
  logLevel: "info",
  plugins: [authalicPatch, { name: "maplibre-external", setup(b) { b.onResolve({ filter: /^maplibre-gl$/ }, () => ({ path: "./vendor/maplibre-gl.mjs", external: true })); } }]
});

const ml = path.join(root, "node_modules/maplibre-gl");
// maplibre-gl 6 is ESM and finds its worker file next to itself, so it is copied as it is, not bundled.
for (const f of fs.readdirSync(path.join(ml, "dist"))) {
  if (/^maplibre-gl(-shared|-worker)?\.mjs$/.test(f) || f === "maplibre-gl.css") fs.copyFileSync(path.join(ml, "dist", f), path.join(docs, "vendor", f));
}

// Libraries bundled into demo.js: keep their copyright notices.
const pkgs = ["maplibre-gl", "pmtiles", "pbf", "@mapbox/vector-tile", "@maplibre/mlt"];
let notice = "# Third-party notices\n\nThe built file `demo.js` (and `vendor/`) contain the libraries below. Their licenses are not CC0.\n\n" +
  "- maplibre-gl-equaltiles (MIT) by yuiseki, https://github.com/yuiseki/maplibre-gl-equaltiles, commit 24e2fcc (source bundled into demo.js)\n\n";
for (const p of pkgs) {
  const d = path.join(root, "node_modules", p);
  const pj = JSON.parse(fs.readFileSync(path.join(d, "package.json"), "utf8"));
  const lf = fs.readdirSync(d).find((f) => /^licen[sc]e/i.test(f));
  notice += `## ${p} ${pj.version} (${pj.license})\n\n` + (lf ? "```\n" + fs.readFileSync(path.join(d, lf), "utf8").trim() + "\n```\n\n" : "");
}
const plug = path.join(root, ".cache/maplibre-gl-equaltiles/LICENSE");
if (fs.existsSync(plug)) notice += "## maplibre-gl-equaltiles (MIT)\n\n```\n" + fs.readFileSync(plug, "utf8").trim() + "\n```\n";
fs.writeFileSync(path.join(docs, "THIRD_PARTY_NOTICES.md"), notice);

