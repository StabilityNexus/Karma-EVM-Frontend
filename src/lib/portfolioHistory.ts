import type { PortfolioPosition } from "@/lib/indexeddb/config";

export function resolvePortfolioPositionId(
  position: Pick<PortfolioPosition, "userAddress" | "poolAddress" | "tokenType"> & {
    id?: string;
  },
): string {
  return (
    position.id ||
    `${position.userAddress}-${position.poolAddress}-${position.tokenType}`
  );
}

export function hasPriorTruncation(
  positions: PortfolioPosition[],
  target: Pick<
    PortfolioPosition,
    "chainId" | "tokenType" | "tokenAddress" | "poolAddress"
  >,
): boolean {
  return positions.some(
    (p) =>
      p.historyTruncated === true &&
      p.chainId === target.chainId &&
      p.tokenType === target.tokenType &&
      p.tokenAddress?.toLowerCase() === target.tokenAddress.toLowerCase() &&
      p.poolAddress?.toLowerCase() === target.poolAddress.toLowerCase(),
  );
}
