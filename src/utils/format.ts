// src/utils/format.ts
import { formatUnits } from 'viem';
import { DENOMINATOR } from '@/lib/estimateBuy';
import { getChainConfig } from './chainConfig';

// Compact, human-readable TVL from a base-unit reserve total.
// Base-token denominated (not USD); cross-token comparison is approximate.
export const formatTVL = (tvl: bigint, decimals: number, symbol: string): string => {
  const value = Number(formatUnits(tvl, decimals));
  if (!isFinite(value)) return `0 ${symbol}`;
  let display: string;
  // Thresholds sit at the rounding boundary (e.g. 999_995, not 1_000_000) so a value
  // that rounds up to 1000.00 promotes to the next unit instead of showing "1000.00K".
  if (value >= 999_995) display = `${(value / 1_000_000).toFixed(2)}M`;
  else if (value >= 999.995) display = `${(value / 1_000).toFixed(2)}K`;
  else if (value >= 0.01) display = value.toFixed(2);
  else if (value > 0) return `< 0.01 ${symbol}`;
  else display = "0";
  return `${display} ${symbol}`;
};

const DENOMINATOR_DECIMALS = DENOMINATOR.toString().length - 1;

// Contract fees use DENOMINATOR units (1% = 1000 units); callers expect percent.
export const feeUnitsToPercent = (units: bigint | null | undefined): number => {
  if (units === undefined || units === null) return 0;
  return Number(formatUnits(units * BigInt(100), DENOMINATOR_DECIMALS));
};

// Number formatting utilities
export const formatNumber = (n: number, decimals = 9): string => {
  if (!isFinite(n) || isNaN(n)) return "0";
  const rounded = Number(n.toFixed(decimals));
  const s = rounded.toString();
  if (s.indexOf('e') !== -1) {
    return rounded.toExponential(decimals);
  }
  return s;
};

export const formatNumberDown = (n: number, decimals = 9): string => {
  if (!isFinite(n) || isNaN(n)) return "0";
  const factor = Math.pow(10, decimals);
  const truncated = Math.trunc(n * factor) / factor;
  const s = truncated.toString();
  if (s.indexOf('e') !== -1) {
    return truncated.toExponential(decimals);
  }
  return s;
};

// Chain name formatting utility
export const formatChainName = (chainId: number): string => {
  return getChainConfig(chainId)?.name || `Chain ${chainId}`;
};
