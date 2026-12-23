import { describe, expect, it } from "vitest";
import { FEE_DENOMINATOR, parseFeePercentToUnits } from "./poolFees";

describe("parseFeePercentToUnits", () => {
  it("converts percentages to denominator units without floating-point truncation", () => {
    expect(parseFeePercentToUnits("0.57")).toBe(BigInt(570));
    expect(parseFeePercentToUnits("2.3")).toBe(BigInt(2300));
    expect(parseFeePercentToUnits("1.15")).toBe(BigInt(1150));
    expect(parseFeePercentToUnits("0.29")).toBe(BigInt(290));
  });

  it("handles boundary and precision-edge values", () => {
    expect(parseFeePercentToUnits("0")).toBe(BigInt(0));
    expect(parseFeePercentToUnits("0.001")).toBe(BigInt(1));
    expect(parseFeePercentToUnits("3.0")).toBe(BigInt(3000));
    expect(parseFeePercentToUnits(" 2.5 ")).toBe(BigInt(2500));
    expect(parseFeePercentToUnits("100")).toBe(FEE_DENOMINATOR);
  });

  it("rejects more than 3 decimal places", () => {
    expect(() => parseFeePercentToUnits("0.0001")).toThrow(
      "Fee cannot have more than 3 decimal places"
    );
    expect(() => parseFeePercentToUnits("1.2345")).toThrow(
      "Fee cannot have more than 3 decimal places"
    );
  });

  it("rejects invalid, negative, or out-of-range fee strings", () => {
    expect(() => parseFeePercentToUnits("")).toThrow("Invalid fee value");
    expect(() => parseFeePercentToUnits("-1")).toThrow("Invalid fee value");
    expect(() => parseFeePercentToUnits("1e-2")).toThrow("Invalid fee value");
    expect(() => parseFeePercentToUnits("abc")).toThrow("Invalid fee value");
    expect(() => parseFeePercentToUnits("1.")).toThrow("Invalid fee value");
    expect(() => parseFeePercentToUnits("100.001")).toThrow("Fee cannot exceed 100%");
  });
});

