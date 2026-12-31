import { describe, expect, it } from "vitest";
import {
  hasPriorTruncation,
  resolvePortfolioPositionId,
} from "./portfolioHistory";
import type { PortfolioPosition } from "@/lib/indexeddb/config";

const basePosition = {
  userAddress: "0xUSER",
  poolAddress: "0xPOOL",
  tokenAddress: "0xTOKEN",
  chainId: 8453,
  tokenType: "bull" as const,
  historyTruncated: true,
} as unknown as PortfolioPosition;

describe("portfolio history truncation", () => {
  it("preserves an explicit position id", () => {
    expect(resolvePortfolioPositionId({ ...basePosition, id: "0xUSER-0xTOKEN-8453" })).toBe(
      "0xUSER-0xTOKEN-8453",
    );
  });

  it("falls back to the legacy pool-based id when absent", () => {
    expect(resolvePortfolioPositionId(basePosition)).toBe("0xUSER-0xPOOL-bull");
  });

  it("matches a stored position by fields regardless of id format", () => {
    expect(
      hasPriorTruncation(
        [
          {
            ...basePosition,
            id: "0xUSER-0xPOOL-bull",
            tokenAddress: "0xToken",
            poolAddress: "0xPool",
          },
        ],
        basePosition,
      ),
    ).toBe(true);
  });

  it("does not match a different token, pool, chain, or non-truncated position", () => {
    expect(hasPriorTruncation([basePosition], { ...basePosition, tokenAddress: "0xOTHER" })).toBe(false);
    expect(hasPriorTruncation([basePosition], { ...basePosition, chainId: 1 })).toBe(false);
    expect(hasPriorTruncation([{ ...basePosition, historyTruncated: false }], basePosition)).toBe(false);
  });
});
