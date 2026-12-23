import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORACLE_SCAN_WINDOW,
  formatRecentPriceEvents,
  getOracleEventScanRange,
  type PriceSubmittedLogLike,
} from "./karmaOracleEvents";

describe("getOracleEventScanRange", () => {
  it("uses the factory deployment block when configured for the chain", () => {
    const range = getOracleEventScanRange(11155111, BigInt(12_000_000));
    expect(range).toEqual({
      fromBlock: BigInt(11_715_454),
      toBlock: BigInt(12_000_000),
    });
  });

  it("clamps fromBlock to latestBlock if latestBlock is below deployment block", () => {
    const range = getOracleEventScanRange(11155111, BigInt(100));
    expect(range).toEqual({
      fromBlock: BigInt(100),
      toBlock: BigInt(100),
    });
  });

  it("falls back to a bounded recent-block window when no deployment block exists", () => {
    const latest = BigInt(200_000);
    const range = getOracleEventScanRange(1, latest, {});
    expect(range).toEqual({
      fromBlock: latest - DEFAULT_ORACLE_SCAN_WINDOW,
      toBlock: latest,
    });
  });

  it("clamps fallback fromBlock to 0 on short chains", () => {
    const range = getOracleEventScanRange(1, BigInt(100), {});
    expect(range).toEqual({
      fromBlock: BigInt(0),
      toBlock: BigInt(100),
    });
  });
});

describe("formatRecentPriceEvents", () => {
  const makeLog = (n: number): PriceSubmittedLogLike => ({
    args: {
      submitter: `0x000000000000000000000000000000000000000${n}` as `0x${string}`,
      price: BigInt(n) * BigInt(1e18),
      weight: BigInt(n * 10),
      timestamp: BigInt(1_700_000_000 + n),
    },
    transactionHash: `0x${String(n).repeat(64)}` as `0x${string}`,
  });

  it("returns newest-first events capped at the limit and skips malformed logs", () => {
    const logs: PriceSubmittedLogLike[] = [
      ...Array.from({ length: 12 }, (_, i) => makeLog(i + 1)),
      { args: { submitter: undefined, price: BigInt(1), weight: BigInt(1), timestamp: BigInt(1) } },
    ];

    const events = formatRecentPriceEvents(logs, 10);
    expect(events).toHaveLength(10);
    expect(events[0].price).toBe(BigInt(12) * BigInt(1e18));
    expect(events[9].price).toBe(BigInt(3) * BigInt(1e18));
  });
});
