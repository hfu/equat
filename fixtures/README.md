# fixtures

| Path | What |
|---|---|
| `osm-mlt-tahiti/bundle/` | A 12-file-form bundle that holds only face 10: `index.json` and `face10.pmtiles` |
| `osm-mlt-tahiti/osm-mlt-tahiti.equat` | The same bundle, packed with `equat pack` |
| `osm-mlt-tahiti/tiles.tsv` | `face order ix iy sha256 bytes` of every tile, made from the original face file |

See `ATTRIBUTION.md`. The data is ODbL; it is not covered by the CC0 dedication of the code.

Remake the `.equat` file:

```bash
npm run build && node packages/writer/dist/cli.js pack fixtures/osm-mlt-tahiti/bundle -o fixtures/osm-mlt-tahiti/osm-mlt-tahiti.equat
```
