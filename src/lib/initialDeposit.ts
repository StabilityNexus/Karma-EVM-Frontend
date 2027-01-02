import { formatUnits, maxUint256, parseUnits } from "viem";
import { validateAmount } from "@/lib/validation";

// The pool gives the bull coin half of the deposit and reverts when that half is 0.
const MIN_INITIAL_DEPOSIT_UNITS = BigInt(2);

// Parses the typed deposit into base-token units, or throws a message to show the user.
export function parseInitialDeposit(input: string, decimals: number): bigint {
  const trimmed = input.trim();
  // Number inputs allow ".5", so give it a leading 0.
  const value = validateAmount(trimmed.startsWith(".") ? `0${trimmed}` : trimmed, decimals);
  const amount = parseUnits(value, decimals);
  if (amount < MIN_INITIAL_DEPOSIT_UNITS) {
    throw new Error(`Initial deposit must be at least ${formatUnits(MIN_INITIAL_DEPOSIT_UNITS, decimals)} of this token.`);
  }
  if (amount > maxUint256) {
    throw new Error("Initial deposit is too large.");
  }
  return amount;
}
