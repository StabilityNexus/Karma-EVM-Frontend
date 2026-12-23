import type { Address } from "viem";
import { FactoryDeploymentBlocks } from "@/utils/addresses";

export const DEFAULT_ORACLE_SCAN_WINDOW = BigInt(50_000);
export const MAX_ORACLE_EVENTS = 10;

export interface OraclePriceEvent {
  submitter: Address;
  price: bigint;
  weight: bigint;
  timestamp: bigint;
  txHash?: `0x${string}`;
}

export interface PriceSubmittedLogLike {
  args:
    | Record<string, unknown>
    | readonly unknown[]
    | {
        submitter?: Address;
        price?: bigint;
        weight?: bigint;
        timestamp?: bigint;
      };
  transactionHash?: `0x${string}` | null;
}

/**
 * Computes the inclusive [fromBlock, toBlock] span for scanning Karma oracle events.
 * Uses the chain's factory deployment block when available, otherwise falls back to a
 * bounded recent-block window so public RPCs never receive an unbounded "earliest" scan.
 */
export function getOracleEventScanRange(
  chainId: number,
  latestBlock: bigint,
  deploymentBlocks: Record<number, bigint> = FactoryDeploymentBlocks,
  fallbackWindow: bigint = DEFAULT_ORACLE_SCAN_WINDOW
): { fromBlock: bigint; toBlock: bigint } {
  const deploymentBlock = deploymentBlocks[chainId];
  let fromBlock: bigint;
  if (deploymentBlock !== undefined) {
    fromBlock = deploymentBlock > latestBlock ? latestBlock : deploymentBlock;
  } else {
    fromBlock = latestBlock > fallbackWindow ? latestBlock - fallbackWindow : BigInt(0);
  }
  return { fromBlock, toBlock: latestBlock };
}

/**
 * Formats chronologically ordered PriceSubmitted logs into newest-first UI events.
 */
export function formatRecentPriceEvents(
  logs: readonly PriceSubmittedLogLike[],
  limit: number = MAX_ORACLE_EVENTS
): OraclePriceEvent[] {
  const events: OraclePriceEvent[] = [];

  for (const log of logs) {
    if (!log.args || Array.isArray(log.args)) continue;
    const args = log.args as Record<string, unknown>;
    const { submitter, price, weight, timestamp } = args;
    if (
      typeof submitter !== "string" ||
      typeof price !== "bigint" ||
      typeof weight !== "bigint" ||
      typeof timestamp !== "bigint"
    ) {
      continue;
    }
    events.push({
      submitter: submitter as Address,
      price,
      weight,
      timestamp,
      txHash: log.transactionHash ?? undefined,
    });
  }

  return events.reverse().slice(0, limit);
}
