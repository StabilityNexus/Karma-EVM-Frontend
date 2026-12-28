import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { feeUnitsToPercent } from "./format";

describe("feeUnitsToPercent", () => {
  it("converts DENOMINATOR-scaled fees to percent", () => {
    expect(feeUnitsToPercent(BigInt(3000))).toBe(3);
    expect(feeUnitsToPercent(BigInt(1000))).toBe(1);
    expect(feeUnitsToPercent(BigInt(500))).toBe(0.5);
    expect(feeUnitsToPercent(BigInt(12345))).toBe(12.345);
    expect(feeUnitsToPercent(BigInt(100000))).toBe(100);
  });

  it("returns zero for missing or zero fee values", () => {
    expect(feeUnitsToPercent(BigInt(0))).toBe(0);
    expect(feeUnitsToPercent(undefined)).toBe(0);
    expect(feeUnitsToPercent(null)).toBe(0);
  });
});

const pageSource = readFileSync(
  fileURLToPath(new URL("../app/portfolio/page.tsx", import.meta.url)),
  "utf8"
);

describe("portfolio fee caching", () => {
  it("uses the contract fee scale for all cached pool fees", () => {
    expect(pageSource).not.toMatch(/formatUnits\(poolStaticData\?\.\[(?:7|8|9|10)\]/);
    expect(pageSource.match(/feeUnitsToPercent\(poolStaticData\?\.\[/g)).toHaveLength(4);
  });
});
