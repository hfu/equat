import { describe, expect, it } from "vitest";
import { gridLatToZ, gridZToGeodeticZ, gridZToLat, setGridLatitude } from "../demo/authalic.ts";

describe("demo/authalic: latitude <-> z for the plugin patch", () => {
  it("geodetic (and a missing `lat`) is sin(lat)", () => {
    for (const mode of ["geodetic", undefined] as const) {
      setGridLatitude(mode);
      expect(gridLatToZ(43)).toBeCloseTo(Math.sin(43 * Math.PI / 180), 12);
      expect(gridZToGeodeticZ(0.3)).toBe(0.3);
    }
  });
  it("authalic round-trips and differs from geodetic by km at mid latitudes", () => {
    setGridLatitude("authalic");
    for (const lat of [-89.9, -60, -10, 0, 20, 43.07, 66, 89.9]) expect(gridZToLat(gridLatToZ(lat))).toBeCloseTo(lat, 9);
    const z = gridLatToZ(43.07);
    expect(z).not.toBeCloseTo(Math.sin(43.07 * Math.PI / 180), 4);
    const geoLat = Math.asin(gridZToGeodeticZ(z)) * 180 / Math.PI;
    expect(geoLat).toBeCloseTo(43.07, 9);
    // authalic latitude of 43.07 deg geodetic is about 0.1 deg lower: several km on the ground
    const authalicLat = Math.asin(z) * 180 / Math.PI;
    expect((43.07 - authalicLat) * 111.2).toBeGreaterThan(5);
    expect((43.07 - authalicLat) * 111.2).toBeLessThan(20);
    setGridLatitude("geodetic");
  });
});
