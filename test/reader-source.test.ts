import { afterEach, describe, expect, it, vi } from "vitest";
import { httpSource } from "@equat/reader";

afterEach(() => vi.unstubAllGlobals());

describe("httpSource", () => {
  const cacheFor = async (userAgent: string) => {
    vi.stubGlobal("navigator", { userAgent });
    let cache: unknown = "unset";
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      cache = init.cache;
      return new Response(new Uint8Array(4), { status: 206 });
    });
    await httpSource("https://example.invalid/a.equat").getBytes(0, 4);
    return cache;
  };
  it("skips the HTTP cache in Chromium on any OS, and only there", async () => {
    expect(await cacheFor("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140 Safari/537.36")).toBe("no-store");
    expect(await cacheFor("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/19 Safari/605.1.15")).toBeUndefined();
  });
});
