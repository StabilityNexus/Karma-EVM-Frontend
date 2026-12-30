import { formatUnits } from "viem";
import type { PoolDetails, SupportedChainId, TokenDetails } from "@/lib/indexeddb/config";
import type { Pool, Token } from "@/lib/types";

/**
 * Converts a fetched coin into an IndexedDB TokenDetails record using its explicit
 * pool role rather than guessing from its symbol string.
 */
export const toCachedTokenDetails = (
  token: Token,
  tokenType: "bull" | "bear",
  chainId: SupportedChainId,
): Omit<TokenDetails, "createdAt" | "updatedAt"> => ({
  id: token.id,
  poolAddress: token.prediction_pool,
  tokenType,
  symbol: token.symbol,
  name: token.name,
  totalSupply: token.supply.toString(),
  reserve: token.asset_balance.toString(),
  price: token.priceBuy || 0,
  chainId,
});

/**
 * Converts a fetched pool into an IndexedDB PoolDetails record preserving real
 * reserves, token metadata, supplies, and chainName.
 */
export const toCachedPoolDetails = (
  pool: Pool,
): Omit<PoolDetails, "createdAt" | "updatedAt"> => ({
  id: pool.id,
  name: pool.name,
  description: `Prediction pool for ${pool.name}`,
  assetAddress: pool.baseToken,
  baseTokenSymbol: pool.baseSymbol,
  baseDecimals: pool.baseDecimals,
  oracleAddress: pool.oracleAddress ?? pool.priceFeedAddress,
  priceFeedAddress: pool.priceFeedAddress,
  currentPrice: 0,
  bullReserve: formatUnits(pool.bullToken.asset_balance, pool.baseDecimals),
  bearReserve: formatUnits(pool.bearToken.asset_balance, pool.baseDecimals),
  bullToken: {
    id: pool.bullToken.id,
    symbol: pool.bullToken.symbol,
    name: pool.bullToken.name,
    totalSupply: formatUnits(pool.bullToken.supply, 18),
  },
  bearToken: {
    id: pool.bearToken.id,
    symbol: pool.bearToken.symbol,
    name: pool.bearToken.name,
    totalSupply: formatUnits(pool.bearToken.supply, 18),
  },
  vaultCreator: pool.creator,
  creatorFee: pool.vaultCreatorFee,
  mintFee: pool.mintFee ?? 0,
  burnFee: pool.burnFee ?? 0,
  devFee: pool.devFee,
  bullPercentage: pool.bullPercentage,
  bearPercentage: pool.bearPercentage,
  chainId: pool.chainId as SupportedChainId,
  creator: pool.creator,
  chainName: pool.chainName,
});
