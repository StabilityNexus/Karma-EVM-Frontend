import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hasTruncatedHistory } from "./portfolioHistory";
import type { PortfolioPosition } from "@/lib/indexeddb/config";

const makePosition = (overrides: Partial<PortfolioPosition> = {}): PortfolioPosition => ({
  id: "0xAbC-0xPoOl-bull",
  userAddress: "0xAbC",
  tokenAddress: "0xDeF",
  poolAddress: "0xPoOl",
  chainId: 11155111,
  tokenType: "bull",
  currentBalance: 1,
  currentValue: 1,
  costBasis: 1,
  pnL: 0,
  returns: 0,
  totalFeesPaid: 0,
  netInvestment: 1,
  grossInvestment: 1,
  lastUpdated: 0,
  blockNumber: 0,
  totalBought: 1,
  totalSold: 0,
  totalInvested: 1,
  totalReceived: 0,
  avgBuyPrice: 1,
  realizedPnL: 0,
  unrealizedPnL: 0,
  historyTruncated: true,
  ...overrides,
});

describe("hasTruncatedHistory", () => {
  const identity = {
    userAddress: "0xabc",
    tokenAddress: "0xdef",
    chainId: 11155111,
  };

  it("matches a stored position by its fields when the hook rewrote the id", () => {
    const position = makePosition({ id: "0xAbC-0xPoOl-bull" });

    expect(hasTruncatedHistory([position], identity)).toBe(true);
  });

  it("ignores positions with a false or missing flag", () => {
    expect(hasTruncatedHistory([makePosition({ historyTruncated: false })], identity)).toBe(false);
    expect(
      hasTruncatedHistory([makePosition({ historyTruncated: undefined })], identity)
    ).toBe(false);
  });

  it("does not match another token, chain, or wallet", () => {
    expect(
      hasTruncatedHistory([makePosition({ tokenAddress: "0xOther" })], identity)
    ).toBe(false);
    expect(
      hasTruncatedHistory([makePosition({ chainId: 1 })], identity)
    ).toBe(false);
    expect(
      hasTruncatedHistory([makePosition({ userAddress: "0xOther" })], identity)
    ).toBe(false);
  });

  it("returns false for an empty list", () => {
    expect(hasTruncatedHistory([], identity)).toBe(false);
  });
});

const pageSource = readFileSync(
  fileURLToPath(new URL("../app/portfolio/page.tsx", import.meta.url)),
  "utf8"
);

describe("portfolio truncation wiring", () => {
  it("reads the prior flag through the field-matching helper", () => {
    expect(pageSource).toContain(
      "priorTruncated = hasTruncatedHistory(cachedPositions, { userAddress, tokenAddress, chainId });"
    );
  });

  it("keeps the sticky flag on empty, failed-scan, and thrown paths", () => {
    const start = pageSource.indexOf("const calculateTokenMetricsWithEvents");
    const end = pageSource.indexOf("const COIN_TRADE_EVENTS");
    const metricsSource = pageSource.slice(start, end);

    expect(metricsSource).not.toMatch(/historyTruncated: false/);
    expect(metricsSource.match(/historyTruncated: priorTruncated/g)).toHaveLength(3);
  });

  it("carries the flag through cached positions", () => {
    expect(pageSource.match(/historyTruncated: pool\.historyTruncated === true/g)).toHaveLength(2);
    expect(pageSource).toContain(
      "base.historyTruncated = base.historyTruncated === true || pos.historyTruncated === true;"
    );
  });
});
