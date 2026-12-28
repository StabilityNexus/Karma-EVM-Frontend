import type { PortfolioPosition } from "@/lib/indexeddb/config";

export interface PositionIdentity {
  userAddress: string;
  tokenAddress: string;
  chainId: number;
}

const sameAddress = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

// The storage hook keys positions as user-pool-tokenType, so match the recorded fields
// instead of relying on the token/chain id the page originally wrote.
export const hasTruncatedHistory = (
  positions: readonly PortfolioPosition[],
  { userAddress, tokenAddress, chainId }: PositionIdentity
): boolean =>
  positions.some(
    (position) =>
      position.chainId === chainId &&
      position.historyTruncated === true &&
      sameAddress(position.userAddress, userAddress) &&
      sameAddress(position.tokenAddress, tokenAddress)
  );
