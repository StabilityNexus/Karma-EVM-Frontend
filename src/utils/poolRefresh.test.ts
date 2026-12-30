import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { refreshPoolQueries, resolveBigIntRead } from "./poolRefresh";

describe("resolveBigIntRead", () => {
  it("preserves 0n instead of falling back to a stale or default value", () => {
    expect(resolveBigIntRead({ status: "success", result: BigInt(0) }, BigInt(99))).toBe(BigInt(0));
    expect(resolveBigIntRead({ result: BigInt(0) }, BigInt(99))).toBe(BigInt(0));
  });

  it("returns positive bigint results when the read succeeded", () => {
    expect(resolveBigIntRead({ status: "success", result: BigInt(12345) })).toBe(BigInt(12345));
  });

  it("returns fallback when entry is missing, failed, or non-bigint", () => {
    expect(resolveBigIntRead(undefined)).toBe(BigInt(0));
    expect(resolveBigIntRead({ status: "failure", result: BigInt(123) })).toBe(BigInt(0));
    expect(resolveBigIntRead({ status: "success", result: "123" })).toBe(BigInt(0));
    expect(resolveBigIntRead(undefined, BigInt(7))).toBe(BigInt(7));
  });
});

describe("refreshPoolQueries", () => {
  it("runs all defined refetch callbacks and ignores undefined entries", async () => {
    const first = vi.fn().mockResolvedValue("ok");
    const second = vi.fn().mockResolvedValue("ok");

    await refreshPoolQueries([first, undefined, second]);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("still runs remaining refetches when one rejects, then surfaces the error", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("rpc timeout"));
    const succeeding = vi.fn().mockResolvedValue("ok");

    await expect(refreshPoolQueries([failing, succeeding])).rejects.toThrow("rpc timeout");
    expect(failing).toHaveBeenCalledTimes(1);
    expect(succeeding).toHaveBeenCalledTimes(1);
  });
});

describe("pool page refresh wiring", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../app/[pool]/InteractionClient.tsx", import.meta.url)),
    "utf8",
  );

  it("refetches pool, token, and user balance queries together in usePool", () => {
    expect(source).toContain("refetch: refetchPool");
    expect(source).toContain("refetch: refetchTokenData");
    expect(source).toContain("refetch: refetchUserBalances");
    expect(source).toContain("refreshPoolQueries([refetchPool, refetchTokenData, refetchUserBalances])");
  });

  it("refetches oracle prices and bumps refreshNonce in handlePoll and rebalance confirmation", () => {
    expect(source).toContain("refetch: refetchOraclePrices");
    expect(source).toContain("refreshPoolQueries([refetch, refetchOraclePrices])");
    expect(source).toContain("await handlePoll();");
    expect(source.match(/refreshNonce=\{refreshNonce\}/g)).toHaveLength(2);
  });

  it("derives VaultSection balance and allowance via resolveBigIntRead and refetches on refreshNonce and approval", () => {
    expect(source).toContain("refetch: refetchBaseBalance");
    expect(source).toContain("refetch: refetchAllowance");
    expect(source).toContain("resolveBigIntRead(baseTokenBalanceData?.[0])");
    expect(source).toContain("resolveBigIntRead(allowanceData?.[0])");
    expect(source).toContain("refreshPoolQueries([refetchBaseBalance, refetchAllowance])");
    expect(source).toContain("refetchAllowance()");
  });
});
