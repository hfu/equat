import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const packages = path.resolve(import.meta.dirname, "../packages");

describe("package sources", () => {
  // `import "./x.js"` takes an x.js next to x.ts if there is one, so stale output would be tested and bundled instead of x.ts
  it("have no compiled JavaScript next to them", () => {
    const stale = fs.readdirSync(packages).flatMap((p) =>
      (fs.readdirSync(path.join(packages, p, "src"), { recursive: true }) as string[]).filter((f) => /\.js(\.map)?$/.test(f)).map((f) => `${p}/src/${f}`));
    expect(stale).toEqual([]);
  });
});
