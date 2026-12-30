import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Pool, Token } from "@/lib/types";
import { toCachedPoolDetails, toCachedTokenDetails } from "./exploreCache";

const POOL_ADDR = "0x1111111111111111111111111111111111111111" as const;
const BULL_ADDR = "0x2222222222222222222222222222222222222222" as const;
const BEAR_ADDR = "0x3333333333333333333333333333333333333333" as const;
const BASE_ADDR = "0x4444444444444444444444444444444444444444" as const;
const ORACLE_ADDR = "0x5555555555555555555555555555555555555555" as const;
const FEED_ADDR = "0x6666666666666666666666666666666666666666" as const;
const CREATOR_ADDR = "0x7777777777777777777777777777777777777777" as const;

const makeToken = (
  id: `0x${string}`,
  other: `0x${string}`,
  symbol: string,
  name: string,
  assetBalance: bigint,
  supply: bigint,
): Token => ({
  id,
  name,
  symbol,
  asset: BASE_ADDR,
  vault_creator: CREATOR_ADDR,
  dev_fee: BigInt(500),
  asset_balance: assetBalance,
  supply,
  prediction_pool: POOL_ADDR,
  other_token: other,
  priceBuy: 1.25,
});

describe("toCachedTokenDetails", () => {
  it("uses explicit tokenType regardless of symbol casing or wording", () => {
    const bull = makeToken(BULL_ADDR, BEAR_ADDR, "BTCBULL", "Bitcoin Bull", BigInt(5_000_000), BigInt(4) * BigInt(10) ** BigInt(18));
    const bear = makeToken(BEAR_ADDR, BULL_ADDR, "AntiBull", "Bitcoin Bear", BigInt(3_000_000), BigInt(3) * BigInt(10) ** BigInt(18));

    const cachedBull = toCachedTokenDetails(bull, "bull", 11155111);
    const cachedBear = toCachedTokenDetails(bear, "bear", 11155111);

    expect(cachedBull.tokenType).toBe("bull");
    expect(cachedBear.tokenType).toBe("bear");
    expect(cachedBull.reserve).toBe("5000000");
    expect(cachedBull.totalSupply).toBe("4000000000000000000");
  });
});

describe("toCachedPoolDetails", () => {
  it("preserves chainName, formatted reserves, and actual token metadata", () => {
    const bullToken = makeToken(BULL_ADDR, BEAR_ADDR, "BTCBULL", "Bitcoin Bull", BigInt(1_500_000), BigInt(2) * BigInt(10) ** BigInt(18));
    const bearToken = makeToken(BEAR_ADDR, BULL_ADDR, "BTCBEAR", "Bitcoin Bear", BigInt(2_500_000), BigInt(5) * BigInt(10) ** BigInt(17));

    const pool: Pool = {
      id: POOL_ADDR,
      name: "BTC Pool",
      baseToken: BASE_ADDR,
      priceFeedAddress: FEED_ADDR,
      oracleAddress: ORACLE_ADDR,
      creator: CREATOR_ADDR,
      chainId: 11155111,
      chainName: "Sepolia Testnet",
      vaultFee: 3,
      vaultCreatorFee: 2,
      devFee: 0.5,
      mintFee: 3,
      burnFee: 3,
      bullPercentage: 37.5,
      bearPercentage: 62.5,
      bullToken,
      bearToken,
      previous_price: BigInt(0),
      baseDecimals: 6,
      baseSymbol: "USDC",
      tvl: BigInt(4_000_000),
    };

    const cached = toCachedPoolDetails(pool);

    expect(cached.chainName).toBe("Sepolia Testnet");
    expect(cached.bullReserve).toBe("1.5");
    expect(cached.bearReserve).toBe("2.5");
    expect(cached.bullToken).toEqual({
      id: BULL_ADDR,
      symbol: "BTCBULL",
      name: "Bitcoin Bull",
      totalSupply: "2",
    });
    expect(cached.bearToken).toEqual({
      id: BEAR_ADDR,
      symbol: "BTCBEAR",
      name: "Bitcoin Bear",
      totalSupply: "0.5",
    });
  });
});

describe("explorePools cache wiring", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../app/explorePools/page.tsx", import.meta.url)),
    "utf8",
  );

  it("does not classify cached tokens by symbol substring", () => {
    expect(source).not.toContain("includes('Bull')");
    expect(source).not.toContain('includes("Bull")');
    expect(source).toContain("toCachedTokenDetails(token, tokenType, sourceChainId)");
    expect(source).toContain("pools.map(toCachedPoolDetails)");
  });

  it("falls back to chainConfig.name instead of 'Unknown' when cached chainName is absent", () => {
    expect(source).toContain("chainName: poolDetails.chainName || chainConfig.name");
  });
});
