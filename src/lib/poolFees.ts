import { parseUnits } from "viem";

/**
 * Contract fee denominator: 100% = 100_000, so 1% = 1_000 and 0.001% = 1.
 */
export const FEE_DENOMINATOR = BigInt(100_000);
export const MAX_FEE_DECIMALS = 3;

const VALID_FEE_PATTERN = /^\d+(\.\d+)?$/;

/**
 * Converts a fee percentage string (0 to 100, up to 3 decimal places) into
 * contract `FEE_DENOMINATOR` units without floating-point rounding.
 */
export function parseFeePercentToUnits(feePercent: string): bigint {
  const trimmed = feePercent.trim();
  if (!trimmed || !VALID_FEE_PATTERN.test(trimmed)) {
    throw new Error("Invalid fee value");
  }

  const decimalPart = trimmed.split(".")[1];
  if (decimalPart && decimalPart.length > MAX_FEE_DECIMALS) {
    throw new Error(`Fee cannot have more than ${MAX_FEE_DECIMALS} decimal places`);
  }

  const units = parseUnits(trimmed, MAX_FEE_DECIMALS);
  if (units > FEE_DENOMINATOR) {
    throw new Error("Fee cannot exceed 100%");
  }

  return units;
}

