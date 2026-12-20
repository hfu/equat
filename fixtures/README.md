# fixtures

| Path | What |
|---|---|
| `osm-mlt-face10/bundle/` | A 12-file-form bundle that holds only face 10: `index.json` and `face10.pmtiles` |
| `osm-mlt-face10/osm-mlt-face10.equat` | The same bundle, packed with `equat pack` |
| `osm-mlt-face10/tiles.tsv` | `face order ix iy sha256 bytes` of every tile, made from the original face file |

See `ATTRIBUTION.md`. The data is ODbL; it is not covered by the CC0 dedication of the code.

Remake the `.equat` file:

```bash
npm run build && node packages/writer/dist/cli.js pack fixtures/osm-mlt-face10/bundle -o fixtures/osm-mlt-face10/osm-mlt-face10.equat
```
