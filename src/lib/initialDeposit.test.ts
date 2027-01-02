import { describe, expect, it } from "vitest";
import { decodeErrorResult } from "viem";
import { parseInitialDeposit } from "@/lib/initialDeposit";
import { CreatePoolABI } from "@/utils/abi/createPool";

describe("parseInitialDeposit", () => {
  it("rejects a deposit of 0", () => {
    expect(() => parseInitialDeposit("0", 18)).toThrow("must be positive");
    expect(() => parseInitialDeposit("0.000", 6)).toThrow("must be positive");
  });

  // The bull coin gets half of the deposit rounded down, so 1 base unit leaves it empty.
  it("rejects 1 base unit", () => {
    expect(() => parseInitialDeposit("0.000000000000000001", 18)).toThrow("at least 0.000000000000000002");
    expect(() => parseInitialDeposit("0.000001", 6)).toThrow("at least 0.000002");
  });

  it("accepts 2 base units and more", () => {
    expect(parseInitialDeposit("0.000000000000000002", 18)).toBe(BigInt(2));
    expect(parseInitialDeposit("0.000002", 6)).toBe(BigInt(2));
    expect(parseInitialDeposit("1.5", 6)).toBe(BigInt(1_500_000));
    expect(parseInitialDeposit(".5", 6)).toBe(BigInt(500_000));
  });

  it("rejects more decimal places than the token has", () => {
    expect(() => parseInitialDeposit("0.0000001", 6)).toThrow("more than 6 decimal places");
  });

  it("rejects an amount above uint256", () => {
    expect(() => parseInitialDeposit(`1${"0".repeat(60)}`, 18)).toThrow("too large");
  });

  it("rejects text that is not a number", () => {
    expect(() => parseInitialDeposit("abc", 18)).toThrow("valid number");
    expect(() => parseInitialDeposit("-1", 18)).toThrow("valid number");
  });
});

describe("createPool revert reasons", () => {
  it("decodes the pool's InitialDepositTooSmall", () => {
    expect(decodeErrorResult({ abi: CreatePoolABI, data: "0xc8392b9d" }).errorName).toBe("InitialDepositTooSmall");
  });

  it("decodes FeeOnTransferNotSupported", () => {
    expect(decodeErrorResult({ abi: CreatePoolABI, data: "0x9bfa3c17" }).errorName).toBe("FeeOnTransferNotSupported");
  });
});
