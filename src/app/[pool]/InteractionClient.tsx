'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { RefreshCw, Wrench, TrendingUp, TrendingDown, ArrowUpRight, Scale, Send } from 'lucide-react';
import {
  useAccount,
  useWalletClient,
  useReadContract,
  useReadContracts,
  useWriteContract,
  useWaitForTransactionReceipt,
  useSwitchChain,
  usePublicClient
} from 'wagmi';
import { formatUnits, parseUnits, type Address, createPublicClient, isAddress, BaseError, ChainMismatchError, ContractFunctionRevertedError, ContractFunctionZeroDataError } from 'viem';
import { PredictionPoolABI } from '@/utils/abi/PredictionPool';
import { PredictionPoolFactoryABI } from '@/utils/abi/PredictionPoolFactory';
import { CoinABI } from '@/utils/abi/Coin';
import { ERC20ABI } from '@/utils/abi/ERC20';
import { IOracleABI } from '@/utils/abi/IOracle';
import { ChainlinkOracleABI } from '@/utils/abi/ChainlinkOracle';
import { toast } from 'sonner';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { getPriceFeedName, CHAIN_PRICE_FEED_OPTIONS } from '@/utils/supportedChainFeed';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loading } from '@/components/ui/loading';
import { formatNumber, formatNumberDown } from '@/utils/format';
import { validateTransactionInput } from '@/lib/validation';
import { withErrorHandling, createTransactionError } from '@/lib/errorHandler';
import { estimateBuy, DENOMINATOR, type BuyQuoteFailure } from '@/lib/estimateBuy';
import { estimateSell, type SellQuoteFailure } from '@/lib/estimateSell';

// Note: ChainlinkAdapterFactories is imported but can be used for future oracle management features
import TradingViewWidget from '@/components/ui/TradingViewWidget';
import Navbar from '@/components/layout/Navbar';
import { useTheme } from "next-themes";
import { Info } from 'lucide-react';
import { logger } from "@/lib/logger";
import { getChainConfig } from "@/utils/chainConfig";
import { KarmaPoolFactories } from "@/utils/addresses";
import { checkPool } from "@/utils/poolRegistry";
import { getScanTransport, getScanChunkSize } from "@/utils/rpcTransport";
import { scanLogsChunked, getAbiEvent } from "@/lib/scanLogs";
import { isWrongNetwork, resolvePoolChainId } from "@/utils/routes";
import { waitForSuccessfulReceipt } from "@/lib/transactionReceipt";

const networkName = (chainId: number): string => getChainConfig(chainId)?.name ?? `chain ${chainId}`;

// Writes use the pool's chain. A wallet on another network makes them fail.
const isChainMismatch = (err: unknown): boolean =>
  err instanceof BaseError && err.walk((e) => e instanceof ChainMismatchError) !== null;

const writeErrorMessage = (err: unknown, fallback: string, chainId: number): string =>
  isChainMismatch(err)
    ? `Your wallet is on another network. Switch to ${networkName(chainId)} and try again.`
    : (err as Error).message || fallback;

// EVM-based pool hook. Each read gets the pool's chain because useReadContracts ignores a
// top level chainId. Without it wagmi reads the wallet's chain or mainnet with no wallet.
// chainId is null when the link has no supported chain.
const usePool = (poolId: Address | undefined, chainId: number | null, isConnected: boolean) => {
  const { address } = useAccount();
  const readChainId = chainId ?? undefined;
  const canRead = !!poolId && chainId !== null;

  const [pool, setPool] = useState<{
    id: { id: string };
    name: string;
    asset_address: string;
    oracle_address: string;
    current_price: number;
    bull_reserve: bigint;
    bear_reserve: bigint;
    bull_token: { id: string; fields: { symbol: string; total_supply: bigint; name: string } };
    bear_token: { id: string; fields: { symbol: string; total_supply: bigint; name: string } };
    vault_creator: string;
    creator_fee: number;
    mint_fee: number;
    burn_fee: number;
    dev_fee: number;
    mint_fee_rate?: bigint;
    burn_fee_rate?: bigint;
    creator_fee_rate?: bigint;
    dev_fee_rate?: bigint;
    previous_price?: bigint;
    oracle_price?: bigint;
    bull_percentage: number;
    bear_percentage: number;
    base_decimals: number;
    base_symbol: string;
    chainId: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const { data: poolData, error: poolQueryError, refetch: refetchPool } = useReadContracts({
    contracts: [
      { address: poolId, abi: PredictionPoolABI, functionName: 'baseToken', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'bullCoin', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'bearCoin', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'previousPrice', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'oracle', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'poolName', chainId: readChainId },
    ],
    query: {
      enabled: canRead,
    }
  });

  const baseToken = poolData?.[0]?.result as Address;
  const bullAddr = poolData?.[1]?.result as Address;
  const bearAddr = poolData?.[2]?.result as Address;
  const oracle = poolData?.[4]?.result as Address;
  const poolName = poolData?.[5]?.result as string;
  // baseToken, bullCoin, bearCoin and oracle are what the rest of the page is built from; if any
  // of them fails, tokenData below never loads. A revert or empty return means the address is not
  // a pool on this network. Anything else (the RPC itself failing, including the whole multicall
  // failing as a query) is reported separately.
  const poolReadError = poolQueryError ?? (poolData === undefined
    ? undefined
    : [0, 1, 2, 4].map((i) => poolData[i]).find((r) => r?.status === 'failure')?.error);
  const poolNotFound = poolReadError instanceof BaseError && poolReadError.walk(
    (e) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError
  ) !== null;

  // The four rebalance-simulation inputs (both reserves, previousPrice, oraclePrice) share one
  // multicall so they resolve at the same block; splitting them risks a stale oldPrice.
  const { data: tokenData, error: tokenQueryError } = useReadContracts({
    contracts: bullAddr && bearAddr && oracle ? [
      { address: bullAddr, abi: CoinABI, functionName: 'name', chainId: readChainId },
      { address: bullAddr, abi: CoinABI, functionName: 'symbol', chainId: readChainId },
      { address: bullAddr, abi: CoinABI, functionName: 'totalSupply', chainId: readChainId },
      { address: bearAddr, abi: CoinABI, functionName: 'name', chainId: readChainId },
      { address: bearAddr, abi: CoinABI, functionName: 'symbol', chainId: readChainId },
      { address: bearAddr, abi: CoinABI, functionName: 'totalSupply', chainId: readChainId },
      { address: baseToken, abi: ERC20ABI, functionName: 'balanceOf', args: [bullAddr], chainId: readChainId },
      { address: baseToken, abi: ERC20ABI, functionName: 'balanceOf', args: [bearAddr], chainId: readChainId },
      { address: baseToken, abi: ERC20ABI, functionName: 'decimals', chainId: readChainId },
      { address: baseToken, abi: ERC20ABI, functionName: 'symbol', chainId: readChainId },
      { address: oracle, abi: IOracleABI, functionName: 'readValue', chainId: readChainId },
      { address: poolId as Address, abi: PredictionPoolABI, functionName: 'previousPrice', chainId: readChainId },
    ] : [],
    query: {
      enabled: canRead && !!(bullAddr && bearAddr && oracle),
    }
  });

  const { data: userBalancesData } = useReadContracts({
    contracts: address && bullAddr && bearAddr ? [
      { address: bullAddr, abi: CoinABI, functionName: 'balanceOf', args: [address], chainId: readChainId },
      { address: bearAddr, abi: CoinABI, functionName: 'balanceOf', args: [address], chainId: readChainId },
    ] : [],
    query: {
      enabled: canRead && !!(address && bullAddr && bearAddr),
    }
  });

  const { data: vaultCreatorData } = useReadContracts({
    contracts: bullAddr ? [
      { address: bullAddr, abi: CoinABI, functionName: 'vaultCreator', chainId: readChainId },
    ] : [],
    query: {
      enabled: canRead && !!bullAddr,
    }
  });

  // Read fee data from prediction pool contract
  const { data: poolFeeData } = useReadContracts({
    contracts: poolId ? [
      { address: poolId, abi: PredictionPoolABI, functionName: 'mintFee', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'burnFee', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'creatorFee', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'devFee', chainId: readChainId },
    ] : [],
    query: {
      enabled: canRead,
    }
  });


  const vaultCreator = vaultCreatorData?.[0]?.result as Address;


  useEffect(() => {
    if (!poolId) {
      setError("This link does not include a valid pool address.");
      setLoading(false);
      return;
    }
    if (chainId === null) {
      setError("This link does not name a network Karma supports.");
      setLoading(false);
      return;
    }
    if (poolReadError) {
      setError(poolNotFound
        ? `No pool was found at this address on ${networkName(chainId)}.`
        : "Could not load this pool. Check your connection and try again.");
      setLoading(false);
      return;
    }
    if (tokenQueryError) {
      setError("Could not load this pool. Check your connection and try again.");
      setLoading(false);
      return;
    }
    if (!tokenData) {
      setLoading(true);
      return;
    }
    // Base-token amounts must use the token's own decimals, so never fall back to 18.
    if (tokenData[8]?.status !== 'success') {
      setError("Could not read this pool's base token decimals. Check your connection and try again.");
      setLoading(false);
      return;
    }
    setError(null);

    try {
      const bullName = tokenData?.[0]?.result as string || 'Bull Token';
      const bullSymbol = tokenData?.[1]?.result as string || 'BULL';
      const bullSupply = tokenData?.[2]?.result as bigint || BigInt(0);
      const bearName = tokenData?.[3]?.result as string || 'Bear Token';
      const bearSymbol = tokenData?.[4]?.result as string || 'BEAR';
      const bearSupply = tokenData?.[5]?.result as bigint || BigInt(0);
      const bullReserve = tokenData?.[6]?.result as bigint || BigInt(0);
      const bearReserve = tokenData?.[7]?.result as bigint || BigInt(0);
      // Reserves are base-token balances, denominated in base-token decimals (not 18).
      const baseDecimals = Number(tokenData[8].result);
      const baseSymbol = tokenData?.[9]?.result as string || 'tokens';
      const oraclePrice = tokenData?.[10]?.result as bigint | undefined;
      const previousPrice = tokenData?.[11]?.result as bigint | undefined;

      const totalReserves = Number(formatUnits(bullReserve, baseDecimals)) + Number(formatUnits(bearReserve, baseDecimals));
      const bullPercentage = totalReserves > 0 ? (Number(formatUnits(bullReserve, baseDecimals)) / totalReserves) * 100 : 50;
      const bearPercentage = 100 - bullPercentage;

      // const userBullBalance = userBalancesData?.[0]?.result as bigint || BigInt(0);
      // const userBearBalance = userBalancesData?.[1]?.result as bigint || BigInt(0);

      const newPool = {
        id: { id: poolId },
        name: poolName || "Prediction Pool",
        asset_address: baseToken,
        oracle_address: oracle, // Add the actual oracle address
        current_price: totalReserves > 0 ? totalReserves * 1e18 : 0,
        bull_reserve: bullReserve,
        bear_reserve: bearReserve,
        bull_token: {
          id: bullAddr,
          fields: {
            symbol: bullSymbol,
            total_supply: bullSupply,
            name: bullName
          }
        },
        bear_token: {
          id: bearAddr,
          fields: {
            symbol: bearSymbol,
            total_supply: bearSupply,
            name: bearName
          }
        },
        vault_creator: vaultCreator,
        creator_fee: poolFeeData?.[2]?.result ? Number(poolFeeData[2].result) / 1000 : 0,
        mint_fee: poolFeeData?.[0]?.result ? Number(poolFeeData[0].result) / 1000 : 0,
        burn_fee: poolFeeData?.[1]?.result ? Number(poolFeeData[1].result) / 1000 : 0,
        dev_fee: poolFeeData?.[3]?.result ? Number(poolFeeData[3].result) / 1000 : 0,
        // The *_fee fields above are lossy display percentages; the estimate needs raw rates.
        mint_fee_rate: poolFeeData?.[0]?.result as bigint | undefined,
        burn_fee_rate: poolFeeData?.[1]?.result as bigint | undefined,
        creator_fee_rate: poolFeeData?.[2]?.result as bigint | undefined,
        dev_fee_rate: poolFeeData?.[3]?.result as bigint | undefined,
        previous_price: previousPrice,
        oracle_price: oraclePrice,
        bull_percentage: bullPercentage,
        bear_percentage: bearPercentage,
        base_decimals: baseDecimals,
        base_symbol: baseSymbol,
        chainId,
      };

      setPool(newPool);
      setLoading(false);
    } catch (e: unknown) {
      setError((e as Error).message || "Failed to load pool data");
      setLoading(false);
    }
  }, [poolId, poolReadError, poolNotFound, tokenQueryError, tokenData, userBalancesData, isConnected, poolName, baseToken, bullAddr, bearAddr, vaultCreator, chainId, poolFeeData, oracle]);

  const userBalances = {
    bull_tokens: userBalancesData?.[0]?.result as bigint || BigInt(0),
    bear_tokens: userBalancesData?.[1]?.result as bigint || BigInt(0),
  };
  const userAvgPrices = { bull_avg_price: 0, bear_avg_price: 0 };

  return { pool, userBalances, userAvgPrices, loading, error, refetch: refetchPool };
};


const formatValue = (value: number, symbol: string) => `${formatNumber(value, 3)} ${symbol}`;

// Timeout duration for stuck transactions (5 minutes)
const TX_TIMEOUT_MS = 5 * 60 * 1000;

// Prices are scaled by DENOMINATOR; derived from it so the two cannot drift.
const PRICE_DECIMALS = DENOMINATOR.toString().length - 1;

const BUY_QUOTE_MESSAGES: Record<BuyQuoteFailure, string> = {
  'amount-below-fees': 'Too small to trade: fees round up to more than this amount.',
  'cannot-quote': 'Cannot quote this amount at the current pool state.',
};

const SELL_QUOTE_MESSAGES: Record<SellQuoteFailure, string> = {
  'amount-below-fees': 'Too small to sell: fees round up to more than it is worth.',
  'rounds-to-zero': 'Too small to sell: it rounds to nothing in the base token.',
  'supply-would-be-zero': 'A pool cannot sell its whole supply. Leave at least a little behind.',
  'cannot-quote': 'Cannot quote this amount at the current pool state.',
};


// Display only; the arithmetic is done in bigint upstream.
const DISPLAY_DECIMALS = 6;

// DENOMINATOR-scaled: a thousandth is a percent, and a quote fails past 100%, so Number is safe.
const formatFeeRate = (rate: bigint): string =>
  `${(Number(rate) / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })}%`;
const MIN_DISPLAY = `<${(10 ** -DISPLAY_DECIMALS).toFixed(DISPLAY_DECIMALS)}`;

// Show a nonzero amount below the display cap as "<0.000001", not a "0" that hides a real charge.
const formatAmount = (v: bigint, decimals: number) => {
  const s = formatNumber(Number(formatUnits(v, decimals)), DISPLAY_DECIMALS);
  return v !== BigInt(0) && s === '0' ? MIN_DISPLAY : s;
};
const formatBase = (v: bigint, decimals: number) => formatAmount(v, decimals);
const formatCoin = (v: bigint) => formatAmount(v, 18);
const formatPrice = (v: bigint) => formatAmount(v, PRICE_DECIMALS);

export function VaultSection({ isBull, poolData, userTokens, price, value, symbol, connected, handlePoll, reserve, supply, tokenAddress, baseDecimals, baseSymbol }: {
  isBull: boolean;
  poolData: {
    id: { id: string };
    name: string;
    asset_address: string;
    oracle_address: string;
    current_price: number;
    bull_reserve: bigint;
    bear_reserve: bigint;
    bull_token: { id: string; fields: { symbol: string; total_supply: bigint; name: string } };
    bear_token: { id: string; fields: { symbol: string; total_supply: bigint; name: string } };
    vault_creator: string;
    creator_fee: number;
    mint_fee: number;
    burn_fee: number;
    dev_fee: number;
    mint_fee_rate?: bigint;
    burn_fee_rate?: bigint;
    creator_fee_rate?: bigint;
    dev_fee_rate?: bigint;
    previous_price?: bigint;
    oracle_price?: bigint;
    bull_percentage: number;
    bear_percentage: number;
    chainId: number;
  };
  userTokens: bigint;
  price: number;
  value: number;
  symbol: string;
  connected: boolean;
  handlePoll: () => void;
  reserve: number;
  supply: number;
  tokenAddress: string;
  baseDecimals: number;
  baseSymbol: string;
}) {
  // Use chainId and not chain. wagmi leaves chain empty for a network it does not know.
  const { address, chainId: walletChainId } = useAccount();
  // Dedicated write & receipt hooks for ERC-20 approve flow
  const {
    writeContractAsync: writeApproveAsync,
    data: approveHash,
    isPending: isApprovePending,
    reset: resetApproveWrite,
  } = useWriteContract();
  const {
    isLoading: isApproveConfirming,
    isSuccess: isApproveConfirmed,
    isError: isApproveReceiptError,
    error: approveReceiptError,
  } = useWaitForTransactionReceipt({ hash: approveHash, chainId: poolData.chainId });

  // Dedicated write & receipt hooks for trade (buy/sell) flow
  const {
    writeContractAsync: writeTradeAsync,
    data: tradeHash,
    isPending: isTradePending,
    reset: resetTradeWrite,
  } = useWriteContract();
  const {
    isLoading: isTradeConfirming,
    isSuccess: isTradeConfirmed,
    isError: isTradeReceiptError,
    error: tradeReceiptError,
  } = useWaitForTransactionReceipt({ hash: tradeHash, chainId: poolData.chainId });

  const isTransacting = isApprovePending || isApproveConfirming || isTradePending || isTradeConfirming;
  // Reads and writes here use the pool's chain. A wallet on another network gets a switch button.
  const { switchChain, isPending: isSwitchingChain } = useSwitchChain();
  const wrongNetwork = connected && isWrongNetwork(walletChainId, poolData.chainId);

  const [buyAmount, setBuyAmount] = useState('');
  const [sellAmount, setSellAmount] = useState('');
  const [baseTokenBalance, setBaseTokenBalance] = useState<bigint>(BigInt(0));
  const [allowance, setAllowance] = useState<bigint>(BigInt(0));
  const [pendingApproval, setPendingApproval] = useState<{ amount: string; type: 'buy' | 'sell' } | null>(null);
  const [pendingTransactionType, setPendingTransactionType] = useState<'buy' | 'sell' | null>(null);
  const pendingTransactionToastIdRef = useRef<string | number | null>(null);
  const txTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const approvalToastIdRef = useRef<string | number | null>(null);

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);
      // A loading toast would spin forever after this view closes.
      const openToastId = pendingTransactionToastIdRef.current;
      pendingTransactionToastIdRef.current = null;
      if (openToastId !== null) {
        if (openToastId === approvalToastIdRef.current) {
          // The allowance may stay live, so this note stays until the user closes it.
          toast.info('This view closed before your buy was sent. The approval may still complete. Open the pool to buy, or revoke the approval with a token approval tool.', { id: openToastId, duration: Infinity, closeButton: true });
        } else {
          toast.info('This view closed before this transaction finished. Check your wallet for the result.', { id: openToastId });
        }
      }
    };
  }, []);

  const isUserRejectedError = (error: unknown): boolean => {
    if (!error || typeof error !== 'object') return false;

    const errorLike = error as { code?: number | string; name?: string; message?: string; cause?: unknown };
    const message = (errorLike.message || '').toLowerCase();
    const name = (errorLike.name || '').toLowerCase();
    const code = errorLike.code;

    if (code === 4001 || code === 'ACTION_REJECTED') return true;
    if (name.includes('userrejectedrequest')) return true;
    if (message.includes('user rejected') || message.includes('rejected the request') || message.includes('cancelled')) {
      return true;
    }

    const cause = errorLike.cause as { message?: string; name?: string; code?: number | string } | undefined;
    if (!cause) return false;

    const causeMessage = (cause.message || '').toLowerCase();
    const causeName = (cause.name || '').toLowerCase();
    const causeCode = cause.code;

    return causeCode === 4001
      || causeCode === 'ACTION_REJECTED'
      || causeName.includes('userrejectedrequest')
      || causeMessage.includes('user rejected')
      || causeMessage.includes('rejected the request')
      || causeMessage.includes('cancelled');
  };

  // Get base token balance for MAX calculation
  const { data: baseTokenBalanceData } = useReadContracts({
    contracts: address && poolData?.asset_address ? [
      { address: poolData.asset_address as `0x${string}`, abi: ERC20ABI, functionName: 'balanceOf', args: [address as `0x${string}`], chainId: poolData.chainId },
    ] : [],
    query: {
      enabled: !!(address && poolData?.asset_address),
    }
  });

  // Get allowance for the token
  const { data: allowanceData } = useReadContracts({
    contracts: address && poolData?.asset_address && tokenAddress ? [
      { address: poolData.asset_address as `0x${string}`, abi: ERC20ABI, functionName: 'allowance', args: [address as `0x${string}`, tokenAddress as `0x${string}`], chainId: poolData.chainId },
    ] : [],
    query: {
      enabled: !!(address && poolData?.asset_address && tokenAddress),
    }
  });

  useEffect(() => {
    if (baseTokenBalanceData?.[0]?.result) {
      setBaseTokenBalance(baseTokenBalanceData[0].result as bigint);
    }
  }, [baseTokenBalanceData]);

  useEffect(() => {
    if (allowanceData?.[0]?.result) {
      setAllowance(allowanceData[0].result as bigint);
    }
  }, [allowanceData]);

  // Post-rebalance price is independent of the amount, so re-quote locally per keystroke, no RPC.
  const buyQuote = useMemo(() => {
    const {
      mint_fee_rate, dev_fee_rate, creator_fee_rate, previous_price, oracle_price,
    } = poolData;
    if (
      mint_fee_rate === undefined || dev_fee_rate === undefined ||
      creator_fee_rate === undefined || previous_price === undefined || oracle_price === undefined
    ) {
      return null;
    }

    let amountIn: bigint;
    try {
      amountIn = parseUnits(buyAmount, baseDecimals);
    } catch {
      return null;
    }
    if (amountIn <= BigInt(0)) return null;

    return estimateBuy({
      amountIn,
      isBull,
      bullReserve: poolData.bull_reserve,
      bearReserve: poolData.bear_reserve,
      totalSupply: isBull
        ? poolData.bull_token.fields.total_supply
        : poolData.bear_token.fields.total_supply,
      previousPrice: previous_price,
      oraclePrice: oracle_price,
      mintFee: mint_fee_rate,
      devFee: dev_fee_rate,
      creatorFee: creator_fee_rate,
      baseDecimals,
    });
  }, [buyAmount, baseDecimals, isBull, poolData]);

  // Same shape as buyQuote, but coins go in and base tokens come out, so fees are taken off the output.
  const sellQuote = useMemo(() => {
    const {
      burn_fee_rate, dev_fee_rate, creator_fee_rate, previous_price, oracle_price,
    } = poolData;
    if (
      burn_fee_rate === undefined || dev_fee_rate === undefined ||
      creator_fee_rate === undefined || previous_price === undefined || oracle_price === undefined
    ) {
      return null;
    }

    let amountIn: bigint;
    try {
      amountIn = parseUnits(sellAmount, 18);
    } catch {
      return null;
    }
    if (amountIn <= BigInt(0)) return null;

    return estimateSell({
      amountIn,
      isBull,
      bullReserve: poolData.bull_reserve,
      bearReserve: poolData.bear_reserve,
      totalSupply: isBull
        ? poolData.bull_token.fields.total_supply
        : poolData.bear_token.fields.total_supply,
      previousPrice: previous_price,
      oraclePrice: oracle_price,
      burnFee: burn_fee_rate,
      devFee: dev_fee_rate,
      creatorFee: creator_fee_rate,
      baseDecimals,
    });
  }, [sellAmount, baseDecimals, isBull, poolData]);

  // The chain would burn the coins and pay nothing, so do not offer the transaction at all.
  const sellPaysNothing = sellQuote !== null && !sellQuote.ok && sellQuote.reason === 'rounds-to-zero';




  const handleBuyTransaction = useCallback(async (amount: string) => {
    let walletToastId: string | number | undefined;
    try {
      const amountWei = parseUnits(amount, baseDecimals);

      setPendingTransactionType('buy');

      // Show pre-wallet toast so the user gets immediate feedback
      walletToastId = toast.loading('Confirm transaction in your wallet...');
      pendingTransactionToastIdRef.current = walletToastId;

      await writeTradeAsync({
        address: tokenAddress! as `0x${string}`,
        abi: CoinABI,
        functionName: 'buy',
        args: [address!, amountWei],
        chainId: poolData.chainId,
      });

      // Stop if the view closed or a newer transaction owns the toast.
      if (pendingTransactionToastIdRef.current !== walletToastId) return;

      // Tx submitted — update the same toast to show on-chain wait
      toast.loading('Waiting for on-chain confirmation...', { id: walletToastId });

      // Start timeout for stuck transactions
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);
      txTimeoutRef.current = setTimeout(() => {
        if (pendingTransactionToastIdRef.current === walletToastId) {
          toast.warning('Transaction is taking longer than expected. It may still complete.', { id: walletToastId });
        }
      }, TX_TIMEOUT_MS);
    } catch (err: unknown) {
      setPendingTransactionType(null);
      resetTradeWrite();
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);
      logger.error("Buy transaction error:", err instanceof Error ? err : undefined);
      const currentToastId = pendingTransactionToastIdRef.current ?? walletToastId ?? null;
      if (isUserRejectedError(err)) {
        if (currentToastId !== null) {
          toast.info('Transaction cancelled in wallet.', { id: currentToastId });
        } else {
          toast.info('Transaction cancelled in wallet.');
        }
      } else {
        if (currentToastId !== null) {
          toast.error(writeErrorMessage(err, "Failed to buy tokens", poolData.chainId), { id: currentToastId });
        } else {
          toast.error(writeErrorMessage(err, "Failed to buy tokens", poolData.chainId));
        }
      }
      pendingTransactionToastIdRef.current = null;
    }
  }, [tokenAddress, address, writeTradeAsync, baseDecimals, poolData.chainId, resetTradeWrite]);

  const handleSellTransaction = useCallback(async (amount: string) => {
    let walletToastId: string | number | undefined;
    try {
      const amountWei = parseUnits(amount, 18);

      // Check user's token balance
      if (userTokens < amountWei) {
        toast.error(`Insufficient ${symbol} balance. You have ${formatUnits(userTokens, 18)} ${symbol} available.`);
        return;
      }

      setPendingTransactionType('sell');

      // Show pre-wallet toast so the user gets immediate feedback
      walletToastId = toast.loading('Confirm transaction in your wallet...');
      pendingTransactionToastIdRef.current = walletToastId;

      await writeTradeAsync({
        address: tokenAddress as `0x${string}`,
        abi: CoinABI,
        functionName: 'sell',
        args: [amountWei],
        chainId: poolData.chainId,
      });

      // Stop if the view closed or a newer transaction owns the toast.
      if (pendingTransactionToastIdRef.current !== walletToastId) return;

      // Tx submitted — update the same toast to show on-chain wait
      toast.loading('Waiting for on-chain confirmation...', { id: walletToastId });

      // Start timeout for stuck transactions
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);
      txTimeoutRef.current = setTimeout(() => {
        if (pendingTransactionToastIdRef.current === walletToastId) {
          toast.warning('Transaction is taking longer than expected. It may still complete.', { id: walletToastId });
        }
      }, TX_TIMEOUT_MS);
    } catch (err: unknown) {
      setPendingTransactionType(null);
      resetTradeWrite();
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);
      logger.error('Sell error:', err instanceof Error ? err : undefined);
      const currentToastId = pendingTransactionToastIdRef.current ?? walletToastId ?? null;
      if (isUserRejectedError(err)) {
        if (currentToastId !== null) {
          toast.info('Transaction cancelled in wallet.', { id: currentToastId });
        } else {
          toast.info('Transaction cancelled in wallet.');
        }
      } else {
        if (currentToastId !== null) {
          toast.error(writeErrorMessage(err, 'Failed to sell tokens', poolData.chainId), { id: currentToastId });
        } else {
          toast.error(writeErrorMessage(err, 'Failed to sell tokens', poolData.chainId));
        }
      }
      pendingTransactionToastIdRef.current = null;
    }
  }, [tokenAddress, writeTradeAsync, userTokens, symbol, poolData.chainId, resetTradeWrite]);

  const handleBuy = withErrorHandling(async () => {
    if (!address || !connected) {
      const errorMessage = "Please connect your wallet";
      toast.error(errorMessage);
      throw createTransactionError(errorMessage);
    }

    if (!tokenAddress || !poolData?.asset_address) {
      const errorMessage = "Token information not available";
      toast.error(errorMessage);
      throw createTransactionError(errorMessage);
    }

    // Validate input with new validation system
    let validatedInput;
    try {
      validatedInput = validateTransactionInput({
        amount: buyAmount,
        decimals: baseDecimals,
        poolId: poolData?.asset_address as Address,
        chainId: poolData.chainId,
        userAddress: address
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Invalid transaction input";
      toast.error(errorMessage);
      throw createTransactionError(errorMessage);
    }

    const amountWei = parseUnits(validatedInput.amount.toString(), baseDecimals);

    // Check user's base token balance
    const userBaseTokenBalance = baseTokenBalance || BigInt(0);
    if (userBaseTokenBalance < amountWei) {
      const errorMessage = `Insufficient balance. You have ${formatUnits(userBaseTokenBalance, baseDecimals)} ${baseSymbol} available.`;
      toast.error(errorMessage);
      throw createTransactionError(errorMessage);
    }

    // Check allowance
    const currentAllowance = allowance || BigInt(0);
    if (currentAllowance < amountWei) {
      const approvalToast = toast.loading("Approving tokens...");
      approvalToastIdRef.current = approvalToast;
      pendingTransactionToastIdRef.current = approvalToast;
      setPendingApproval({ amount: buyAmount, type: 'buy' });
      try {
        await writeApproveAsync({
          address: poolData.asset_address as `0x${string}`,
          abi: ERC20ABI,
          functionName: 'approve',
          args: [tokenAddress, amountWei],
          chainId: poolData.chainId,
        });
      } catch (err: unknown) {
        setPendingApproval(null);
        resetApproveWrite();
        if (isUserRejectedError(err)) {
          toast.info('Approval cancelled in wallet.', { id: approvalToast });
        } else {
          toast.error(writeErrorMessage(err, 'Approval failed', poolData.chainId), { id: approvalToast });
        }
        approvalToastIdRef.current = null;
        pendingTransactionToastIdRef.current = null;
        return;
      }
      if (pendingTransactionToastIdRef.current !== approvalToast) return;
      // Approval submitted — keep toast alive through mining
      toast.loading('Waiting for approval confirmation...', { id: approvalToast });
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);
      txTimeoutRef.current = setTimeout(() => {
        if (pendingTransactionToastIdRef.current === approvalToast) {
          toast.warning('Transaction is taking longer than expected. It may still complete.', { id: approvalToast });
        }
      }, TX_TIMEOUT_MS);
      return;
    }

    await handleBuyTransaction(buyAmount);
  }, { functionName: 'handleBuy' });

  const handleSell = async () => {
    if (!address || !connected) {
      toast.error('Please connect your wallet');
      return;
    }

    if (!sellAmount || isNaN(Number(sellAmount)) || Number(sellAmount) <= 0) {
      toast.error("Please enter a valid amount greater than zero");
      return;
    }

    if (!tokenAddress) {
      toast.error("Token information not available");
      return;
    }

    await handleSellTransaction(sellAmount);
  };

  // Explicitly watch the approval receipt to trigger handleBuyTransaction / handleSellTransaction
  useEffect(() => {
    if (isApproveConfirmed && pendingApproval) {
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);

      const approvalToastId = pendingTransactionToastIdRef.current;
      const approvalData = pendingApproval;
      setPendingApproval(null);
      approvalToastIdRef.current = null;
      pendingTransactionToastIdRef.current = null;
      resetApproveWrite();

      if (approvalData.type === 'buy') {
        if (approvalToastId !== null) {
          toast.success('Approval confirmed. Submitting buy transaction...', { id: approvalToastId });
        } else {
          toast.success('Approval confirmed. Submitting buy transaction...');
        }
        handleBuyTransaction(approvalData.amount);
      } else if (approvalData.type === 'sell') {
        if (approvalToastId !== null) {
          toast.success('Approval confirmed. Submitting sell transaction...', { id: approvalToastId });
        } else {
          toast.success('Approval confirmed. Submitting sell transaction...');
        }
        handleSellTransaction(approvalData.amount);
      }
    }
  }, [isApproveConfirmed, pendingApproval, handleBuyTransaction, handleSellTransaction, resetApproveWrite]);

  // Explicitly watch the trade receipt to trigger the success toast and clear the UI state
  useEffect(() => {
    if (isTradeConfirmed && pendingTransactionType) {
      // Clear stuck-transaction timeout on confirmation
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);

      const currentToastId = pendingTransactionToastIdRef.current;
      if (pendingTransactionType === 'buy') {
        if (currentToastId !== null) {
          toast.success(`${symbol} buy confirmed on-chain.`, { id: currentToastId });
        } else {
          toast.success(`${symbol} buy confirmed on-chain.`);
        }
      } else if (pendingTransactionType === 'sell') {
        if (currentToastId !== null) {
          toast.success(`${symbol} sell confirmed on-chain.`, { id: currentToastId });
        } else {
          toast.success(`${symbol} sell confirmed on-chain.`);
        }
      }

      setPendingTransactionType(null);
      pendingTransactionToastIdRef.current = null;
      resetTradeWrite();

      // Clear input fields on confirmed success
      setBuyAmount('');
      setSellAmount('');
      handlePoll();
    }
  }, [isTradeConfirmed, pendingTransactionType, handlePoll, symbol, resetTradeWrite]);

  // Handle on-chain approval failure (reverted tx)
  useEffect(() => {
    if (isApproveReceiptError && pendingApproval) {
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);

      const currentToastId = pendingTransactionToastIdRef.current;
      const errorMsg = approveReceiptError?.message || 'Token approval failed on-chain.';
      if (currentToastId !== null) {
        toast.error(errorMsg, { id: currentToastId });
      } else {
        toast.error(errorMsg);
      }
      setPendingApproval(null);
      approvalToastIdRef.current = null;
      pendingTransactionToastIdRef.current = null;
      resetApproveWrite();
    }
  }, [isApproveReceiptError, approveReceiptError, pendingApproval, resetApproveWrite]);

  // Handle on-chain trade failure (reverted tx)
  useEffect(() => {
    if (isTradeReceiptError && pendingTransactionType) {
      if (txTimeoutRef.current) clearTimeout(txTimeoutRef.current);

      const currentToastId = pendingTransactionToastIdRef.current;
      const errorMsg = tradeReceiptError?.message || 'Transaction failed on-chain.';
      if (currentToastId !== null) {
        toast.error(errorMsg, { id: currentToastId });
      } else {
        toast.error(errorMsg);
      }
      setPendingTransactionType(null);
      pendingTransactionToastIdRef.current = null;
      resetTradeWrite();
    }
  }, [isTradeReceiptError, tradeReceiptError, pendingTransactionType, resetTradeWrite]);


  const vaultTitle = isBull ? 'Bull Vault' : 'Bear Vault';
  const vaultIcon = isBull ? (
    <TrendingUp className="w-5 h-5 text-white" />
  ) : (
    <TrendingDown className="w-5 h-5 text-white" />
  );
  // const vaultColor = isBull ? 'text-green-600' : 'text-red-600';
  const buttonColor = isBull ? 'bg-green-600 hover:bg-green-700' : 'bg-red-600 hover:bg-red-700';

  return (
    <div className="bg-white dark:bg-neutral-900 border border-gray-200 dark:border-neutral-700 rounded-xl p-6 shadow-sm">
      {/* Header */}
      <div className="flex items-center gap-3 mb-4">
        <div className={`w-8 h-8 rounded flex items-center justify-center ${isBull ? 'bg-black' : 'bg-gray-400'}`}>
          {vaultIcon}
        </div>
        <h3 className="text-sm md:text-lg font-bold text-black dark:text-white">{vaultTitle}</h3>
      </div>

      {/* Divider */}
      <div className="border-b border-gray-200 dark:border-neutral-700 mb-4"></div>

      {/* Vault Stats */}
      <div className="space-y-2 mb-4">
        <div className="flex justify-between text-sm">
          <span className="text-gray-600 dark:text-gray-400">Reserve</span>
          <span className="font-medium text-black dark:text-white">{formatNumber(reserve, 6)} {baseSymbol}</span>
        </div>
        <div className="flex justify-between text-sm">
          <span className="text-gray-600 dark:text-gray-400">Supply</span>
          <span className="font-medium text-black dark:text-white">{formatNumber(supply, 6)} {symbol}</span>
        </div>
        <div className="flex justify-between text-sm">
          <span className="text-gray-600 dark:text-gray-400">Price</span>
          <span className="font-medium text-black dark:text-white">{formatNumber(price, 6)} {baseSymbol}</span>
        </div>
      </div>

      {/* Connect Wallet Section - Show when wallet is not connected */}
      {!connected ? (
        <div className="bg-gray-100 dark:bg-neutral-800 rounded-lg p-4 border-2 border-dashed border-gray-300 dark:border-neutral-600">
          <div className="text-center">
            <p className="text-gray-600 dark:text-gray-400 font-medium">
              Connect your wallet to start trading
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* Your Position */}
          <div className="bg-gray-50 dark:bg-neutral-800 rounded-lg p-4 mb-4">
            <h4 className="font-bold text-sm md:text-base text-black dark:text-white mb-3">YOUR POSITION</h4>
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-gray-600 dark:text-gray-400">Tokens</span>
                <span className="font-medium text-black dark:text-white">{formatNumber(Number(formatUnits(userTokens, 18)), 4)} {symbol}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-600 dark:text-gray-400">Value</span>
                <span className="font-medium text-black dark:text-white">{formatNumber(value, 4)} {baseSymbol}</span>
              </div>
            </div>
          </div>

          {/* Buy Section */}
          <div className="mb-4">
            <h4 className="font-bold text-sm md:text-base text-black dark:text-white mb-3">BUY {symbol}</h4>
            <div className="space-y-2">
              <div>
                <Input
                  type="number"
                  placeholder={`Enter ${baseSymbol} amount`}
                  value={buyAmount}
                  onChange={(e) => setBuyAmount(e.target.value)}
                  className="w-full"
                  disabled={isTransacting}
                />
                <button
                  type="button"
                  className="mt-1 text-xs text-gray-500 dark:text-gray-400 cursor-pointer bg-transparent border-none p-0 text-left"
                  onClick={() => setBuyAmount(formatNumberDown(Number(formatUnits(baseTokenBalance, baseDecimals)), 4))}
                >
                  Max: {formatNumberDown(Number(formatUnits(baseTokenBalance, baseDecimals)), 4)} {baseSymbol}
                </button>
              </div>

              {buyQuote && (
                <div className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800/50 p-3 text-xs">
                  {!buyQuote.ok ? (
                    <p className="text-amber-700 dark:text-amber-500">{BUY_QUOTE_MESSAGES[buyQuote.reason]}</p>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">You pay</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatBase(buyQuote.quote.amountIn, baseDecimals)} {baseSymbol}
                        </span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">Fees</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatBase(buyQuote.quote.totalFees, baseDecimals)} {baseSymbol}
                        </span>
                      </div>
                      <div className="space-y-1 pl-3 text-gray-500 dark:text-gray-500">
                        <div className="flex justify-between">
                          <span>Stays in reserve</span>
                          <span>{formatBase(buyQuote.quote.vaultAmount, baseDecimals)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Dev fee</span>
                          <span>{formatBase(buyQuote.quote.devFeeAmount, baseDecimals)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Creator</span>
                          <span>{formatBase(buyQuote.quote.creatorAmount, baseDecimals)}</span>
                        </div>
                      </div>

                      {buyQuote.quote.feeRoundingInflated && (
                        <p className="text-amber-700 dark:text-amber-500">
                          Due to rounding of small values, this transaction will incur a fee of{" "}
                          {formatFeeRate(buyQuote.quote.effectiveFeeRate)} instead of the typical{" "}
                          {formatFeeRate(buyQuote.quote.nominalFeeRate)}.
                        </p>
                      )}

                      <div className="flex justify-between border-t border-neutral-200 pt-1.5 dark:border-neutral-700">
                        <span className="text-gray-600 dark:text-gray-400">You receive</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatCoin(buyQuote.quote.coinsOut)} {symbol}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">Effective price</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatPrice(buyQuote.quote.effectivePrice)} {baseSymbol}
                        </span>
                      </div>

                      <p className="pt-1 text-gray-500 dark:text-gray-500">
                        Estimate. The oracle can move before your transaction confirms, which changes
                        how many coins you get. Their value is unaffected.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {wrongNetwork ? (
                <Button
                  onClick={() => switchChain({ chainId: poolData.chainId })}
                  className={`w-full ${buttonColor} text-white`}
                  disabled={isSwitchingChain}
                >
                  {`Switch to ${networkName(poolData.chainId)}`}
                </Button>
              ) : (
                <Button
                  onClick={() => handleBuy()}
                  className={`w-full ${buttonColor} text-white`}
                  disabled={!buyAmount || !connected || isTransacting}
                >
                  {isTransacting ? 'Processing...' : `Buy ${symbol} Tokens`}
                </Button>
              )}
            </div>
          </div>

          {/* Sell Section */}
          <div>
            <h4 className="font-bold text-sm md:text-base text-black dark:text-white mb-3">SELL {symbol}</h4>
            <div className="space-y-2">
              <div>
                <Input
                  type="number"
                  placeholder="Enter token amount"
                  value={sellAmount}
                  onChange={(e) => setSellAmount(e.target.value)}
                  className="w-full"
                  disabled={isTransacting}
                />
                <button
                  type="button"
                  className="mt-1 text-xs text-gray-500 dark:text-gray-400 cursor-pointer bg-transparent border-none p-0 text-left"
                  onClick={() => setSellAmount(formatNumberDown(Number(formatUnits(userTokens, 18)), 4))}
                >
                  Max: {formatNumberDown(Number(formatUnits(userTokens, 18)), 4)} {symbol}
                </button>
              </div>
              {sellQuote && (
                <div className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800/50 p-3 text-xs">
                  {!sellQuote.ok ? (
                    <p className="text-amber-700 dark:text-amber-500">{SELL_QUOTE_MESSAGES[sellQuote.reason]}</p>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">You sell</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatCoin(sellQuote.quote.amountIn)} {symbol}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">Worth</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatBase(sellQuote.quote.amountBeforeFees, baseDecimals)} {baseSymbol}
                        </span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">Fees</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatBase(sellQuote.quote.totalFees, baseDecimals)} {baseSymbol}
                        </span>
                      </div>
                      <div className="space-y-1 pl-3 text-gray-500 dark:text-gray-500">
                        <div className="flex justify-between">
                          <span>To the other side&apos;s reserve</span>
                          <span>{formatBase(sellQuote.quote.vaultAmount, baseDecimals)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Dev fee</span>
                          <span>{formatBase(sellQuote.quote.devFeeAmount, baseDecimals)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Creator</span>
                          <span>{formatBase(sellQuote.quote.creatorAmount, baseDecimals)}</span>
                        </div>
                      </div>

                      {sellQuote.quote.feeRoundingInflated && (
                        <p className="text-amber-700 dark:text-amber-500">
                          Due to rounding of small values, this transaction will incur a fee of{" "}
                          {formatFeeRate(sellQuote.quote.effectiveFeeRate)} instead of the typical{" "}
                          {formatFeeRate(sellQuote.quote.nominalFeeRate)}.
                        </p>
                      )}

                      <div className="flex justify-between border-t border-neutral-200 pt-1.5 dark:border-neutral-700">
                        <span className="text-gray-600 dark:text-gray-400">You receive</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatBase(sellQuote.quote.amountOut, baseDecimals)} {baseSymbol}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">Effective price</span>
                        <span className="font-medium text-black dark:text-white">
                          {formatPrice(sellQuote.quote.effectivePrice)} {baseSymbol}
                        </span>
                      </div>

                      <p className="pt-1 text-gray-500 dark:text-gray-500">
                        Estimate. The oracle can move before your transaction confirms, which changes
                        what you receive.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {wrongNetwork ? (
                <Button
                  onClick={() => switchChain({ chainId: poolData.chainId })}
                  className="w-full bg-gray-100 hover:bg-gray-200 text-black border border-gray-300"
                  disabled={isSwitchingChain}
                >
                  {`Switch to ${networkName(poolData.chainId)}`}
                </Button>
              ) : (
                <Button
                  onClick={() => handleSell()}
                  className="w-full bg-gray-100 hover:bg-gray-200 text-black border border-gray-300"
                  disabled={!sellAmount || !connected || isTransacting || sellPaysNothing}
                >
                  {isTransacting ? 'Processing...' : `Sell ${symbol} Tokens`}
                </Button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// const formatAddress = (address: Address | string | undefined): string => {
//   if (!address) return 'N/A';
//   if (typeof address !== 'string' || address.length < 10) {
//     return address;
//   }
//   return `${address.substring(0, 6)}...${address.substring(address.length - 4)}`;
// };

// Opens only pools the Karma factory created, because any contract can answer the pool reads.
export default function InteractionClient() {
  const params = useSearchParams();
  const poolIdParam = params.get("id");
  // Chain from the link, not the wallet; the key reruns the check when the chain or pool changes.
  const poolChainId = resolvePoolChainId(params.get("chainId"));
  if (!poolIdParam || !isAddress(poolIdParam)) return <PoolLoadError message="This link does not include a valid pool address." />;
  if (poolChainId === null) return <PoolLoadError message="This link does not name a network Karma supports." />;
  const factory = KarmaPoolFactories[poolChainId];
  if (!factory) return <PoolLoadError message={`Karma has no pool factory on ${getChainConfig(poolChainId)?.name ?? "this network"}.`} />;
  return <VerifiedPool key={`${poolChainId}:${poolIdParam}`} poolId={poolIdParam} chainId={poolChainId} factory={factory} />;
}

function VerifiedPool({ poolId, chainId, factory }: { poolId: Address; chainId: number; factory: Address }) {
  const { data: factoryPools, isError, fetchStatus, refetch } = useReadContract({
    address: factory,
    abi: PredictionPoolFactoryABI,
    functionName: 'getAllPools',
    chainId,
    query: { staleTime: 0 },
  });
  const status = checkPool(poolId, factoryPools as readonly Address[] | undefined, { isError, isFetching: fetchStatus !== "idle" });
  if (status === "checking") return <PoolLoading />;
  if (status === "error") return <PoolLoadError message="Could not check this pool with the Karma factory. Check your connection and try again." retry={() => void refetch()} />;
  if (status === "unregistered") return <PoolLoadError message={`No Karma pool exists at this address on ${getChainConfig(chainId)?.name ?? "this network"}.`} />;
  return <PoolPageContent poolId={poolId} poolChainId={chainId} />;
}

function PoolLoading() {
  return (
    <div className="flex items-center justify-center h-screen bg-transparent">
      <Loading size="xl" />
    </div>
  );
}

function PoolLoadError({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-transparent">
      <div className="text-center">
        <h2 className="text-lg md:text-xl font-semibold mb-2 text-stone-900 dark:text-stone-100">
          Error Loading Pool
        </h2>
        <p className="text-stone-600 dark:text-stone-400">{message}</p>
        <div className="mt-6 flex justify-center gap-3">
          {retry && <Button onClick={retry}>Try again</Button>}
          <Button asChild variant="outline" className="border-stone-300 dark:border-stone-700 hover:border-amber-500">
            <Link href="/explorePools">Browse pools</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

function PoolPageContent({ poolId, poolChainId }: { poolId: Address; poolChainId: number }) {
  // const stickyRef = useRef<HTMLElement | null>(null);
  const { theme } = useTheme();
  const { address, isConnected, chainId: walletChainId } = useAccount();

  const { pool, userBalances, loading, error, refetch } = usePool(poolId, poolChainId, isConnected);
  const readChainId = poolChainId;
  const wrongNetwork = isConnected && isWrongNetwork(walletChainId, poolChainId);
  const { switchChain, isPending: isSwitchingChain } = useSwitchChain();
  const { data: walletClient } = useWalletClient();

  // Read oracle prices from prediction pool contract
  const { data: oraclePriceData } = useReadContracts({
    contracts: poolId ? [
      { address: poolId, abi: PredictionPoolABI, functionName: 'getCurrentPrice', chainId: readChainId },
      { address: poolId, abi: PredictionPoolABI, functionName: 'previousPrice', chainId: readChainId },
    ] : [],
    query: {
      enabled: !!poolId,
    }
  });

  // Fetch the underlying price feed address from the ChainlinkOracle contract
  const { data: underlyingPriceFeedData } = useReadContracts({
    contracts: pool?.oracle_address && pool.oracle_address !== "0x0000000000000000000000000000000000000000" ? [
      { address: pool.oracle_address as Address, abi: ChainlinkOracleABI, functionName: 'priceFeed', chainId: readChainId },
    ] : [],
    query: {
      enabled: !!(pool?.oracle_address && pool.oracle_address !== "0x0000000000000000000000000000000000000000"),
    }
  });

  const [isDistributeLoading, setIsDistributeLoading] = useState(false);
  const [distributeError, setDistributeError] = useState("");
  // const [lastUpdateTime, setLastUpdateTime] = useState<Date>(new Date());
  const [lastRebalanceTime, setLastRebalanceTime] = useState<Date | null>(null);

  // Initialize from localStorage on mount
  useEffect(() => {
    if (poolId) {
      const stored = localStorage.getItem(`lastRebalance_${poolId}`);
      if (stored) {
        setLastRebalanceTime(new Date(stored));
        logger.debug('Loaded rebalance time from localStorage:', { rebalanceTime: new Date(stored).toLocaleString() });
      }
    }
  }, [poolId]);
  // const [gasEstimate, setGasEstimate] = useState<bigint>(BigInt(150000));
  // const [gasPrice, setGasPrice] = useState<bigint>(BigInt(0));
  const [newOracleAddress, setNewOracleAddress] = useState<string>('');
  const [isFetchingRebalanceEvents, setIsFetchingRebalanceEvents] = useState(false);
  const isFetchingRebalanceRef = useRef(false);
  const [rebalanceOutOfRange, setRebalanceOutOfRange] = useState(false);

  // const POLLING_INTERVAL = 5000;
  const [pollingEnabledState, setPollingEnabledState] = useState(true);

  // Fetch the last rebalance event from blockchain
  const fetchLastRebalanceEvent = useCallback(async () => {
    if (!poolId) {
      logger.debug('fetchLastRebalanceEvent: Missing poolId', { poolId });
      return;
    }

    // Prevent concurrent scans
    if (isFetchingRebalanceRef.current) {
      logger.debug('fetchLastRebalanceEvent: Already in progress, skipping');
      return;
    }

    // Scan on the pool's chain so it also works without a wallet.
    const activeChain = getChainConfig(poolChainId)?.chain;
    if (!activeChain) {
      logger.debug('fetchLastRebalanceEvent: Cannot determine chain yet', { poolId });
      return;
    }

    try {
      logger.debug('fetchLastRebalanceEvent: Starting to fetch events for pool:', { poolId });
      isFetchingRebalanceRef.current = true;
      setIsFetchingRebalanceEvents(true);
      const publicClient = createPublicClient({
        chain: activeChain,
        transport: getScanTransport(activeChain.id)
      });

      logger.debug('fetchLastRebalanceEvent: Created public client for chain:', { chainName: activeChain.name });

      // The old inline copy had 9 params instead of 12, so it never matched a real log.
      const rebalancedEventABI = getAbiEvent(PredictionPoolABI, 'Rebalanced');

      const CHUNK_SIZE = getScanChunkSize(activeChain.id);
      const MAX_PAGES = 10;

      const cachedBlockStr = localStorage.getItem(`lastRebalanceBlock_${poolId}`);
      const cachedTimestampStr = localStorage.getItem(`lastRebalance_${poolId}`);
      const cacheAgeMs = cachedTimestampStr
        ? Date.now() - new Date(cachedTimestampStr).getTime()
        : Infinity;
      const FAST_PATH_MAX_AGE_MS = 30 * 60 * 60 * 1000; // 30h ≈ 9,000 blocks, fits within 10k range limit
      const AVG_BLOCK_TIME_MS = 12_000; // fallback estimate for fast path B block estimation

      // Measures real avg block time from two known boundary blocks and interpolates
      // event timestamps — works for any chain without hardcoded PoS/PoW lists.
      const makeTimestampResolver = (
        lb: { number: bigint; timestamp: bigint },
        boundary: { number: bigint; timestamp: bigint }
      ) => {
        const blockSpan = Number(lb.number - boundary.number);
        const timeSpan  = Number(lb.timestamp - boundary.timestamp);
        const avgBlockTimeS = blockSpan > 0 && timeSpan > 0 ? timeSpan / blockSpan : 12; // fallback: 12s/block
        return (eventBlockNumber: bigint): Date => {
          const blocksDiff = Number(lb.number - eventBlockNumber);
          return new Date((Number(lb.timestamp) - blocksDiff * avgBlockTimeS) * 1000);
        };
      };

      // Reused across paths to avoid redundant getBlock('latest') calls
      let sharedLatestBlock: { number: bigint; timestamp: bigint } | null = null;

      // Fast path A: scan from cached block — getBlock + getLogs in parallel
      if (cachedBlockStr && cacheAgeMs < FAST_PATH_MAX_AGE_MS) {
        try {
          logger.debug('fetchLastRebalanceEvent: Trying fast path A (cached block, parallel fetch)', {
            cachedBlock: cachedBlockStr
          });
          const [lb, logs] = await Promise.all([
            publicClient.getBlock({ blockTag: 'latest' }),
            publicClient.getLogs({
              address: poolId as Address,
              event: rebalancedEventABI,
              fromBlock: BigInt(cachedBlockStr),
              toBlock: 'latest',
            }),
          ]);
          sharedLatestBlock = lb;

          if (logs.length > 0) {
            const latestEvent = logs[logs.length - 1];
            const cachedBoundary = {
              number: BigInt(cachedBlockStr),
              timestamp: BigInt(Math.floor(new Date(cachedTimestampStr!).getTime() / 1000)),
            };
            const resolveTs = makeTimestampResolver(lb, cachedBoundary);
            const rebalanceTime = resolveTs(latestEvent.blockNumber!);
            setLastRebalanceTime(rebalanceTime);
            setRebalanceOutOfRange(false);
            localStorage.setItem(`lastRebalance_${poolId}`, rebalanceTime.toISOString());
            localStorage.setItem(`lastRebalanceBlock_${poolId}`, latestEvent.blockNumber!.toString());
            logger.debug('fetchLastRebalanceEvent: Fast path A found newer event', {
              blockNumber: latestEvent.blockNumber?.toString(),
              rebalanceTime: rebalanceTime.toLocaleString()
            });
          } else {
            logger.debug('fetchLastRebalanceEvent: Fast path A confirmed no newer events');
          }
          return;
        } catch (fastPathError) {
          logger.warn('fetchLastRebalanceEvent: Fast path A failed, falling back', {
            message: (fastPathError as Error)?.message
          });
        }
      }

      if (!sharedLatestBlock) {
        try {
          sharedLatestBlock = await publicClient.getBlock({ blockTag: 'latest' });
        } catch (blockNumError) {
          logger.warn('fetchLastRebalanceEvent: Failed to get latest block', {
            message: (blockNumError as Error)?.message
          });
          return;
        }
      }
      const latestBlock = sharedLatestBlock.number;

      // Fast path B: estimate event block from cached timestamp, scan ±1,500 block window
      if (cachedTimestampStr && cacheAgeMs < FAST_PATH_MAX_AGE_MS) {
        try {
          const estimatedBlocksAgo = BigInt(Math.round(cacheAgeMs / AVG_BLOCK_TIME_MS));
          const BUFFER = BigInt(1500);
          const estimatedBlock = latestBlock > estimatedBlocksAgo
            ? latestBlock - estimatedBlocksAgo
            : BigInt(0);
          const fromBlock = estimatedBlock > BUFFER ? estimatedBlock - BUFFER : BigInt(0);
          const toBlock = estimatedBlock + BUFFER < latestBlock ? estimatedBlock + BUFFER : latestBlock;

          logger.debug('fetchLastRebalanceEvent: Trying fast path B (timestamp estimate, parallel fetch)', {
            estimatedBlock: estimatedBlock.toString(), fromBlock: fromBlock.toString(), toBlock: toBlock.toString()
          });

          const [fromBlockData, logs] = await Promise.all([
            publicClient.getBlock({ blockNumber: fromBlock }),
            publicClient.getLogs({ address: poolId as Address, event: rebalancedEventABI, fromBlock, toBlock }),
          ]);

          if (logs.length > 0) {
            const latestEvent = logs[logs.length - 1];
            const resolveTs = makeTimestampResolver(sharedLatestBlock, fromBlockData);
            const rebalanceTime = resolveTs(latestEvent.blockNumber!);
            setLastRebalanceTime(rebalanceTime);
            setRebalanceOutOfRange(false);
            localStorage.setItem(`lastRebalance_${poolId}`, rebalanceTime.toISOString());
            localStorage.setItem(`lastRebalanceBlock_${poolId}`, latestEvent.blockNumber!.toString());
            logger.debug('fetchLastRebalanceEvent: Fast path B found event', {
              blockNumber: latestEvent.blockNumber?.toString(),
              rebalanceTime: rebalanceTime.toLocaleString()
            });
            return;
          }
          logger.debug('fetchLastRebalanceEvent: Fast path B found no event in window, falling back to full scan');
        } catch (fastPathBError) {
          logger.warn('fetchLastRebalanceEvent: Fast path B failed, falling back', {
            message: (fastPathBError as Error)?.message
          });
        }
      }

      const scanDepth = CHUNK_SIZE * BigInt(MAX_PAGES);
      const scanFrom = latestBlock > scanDepth ? latestBlock - scanDepth + BigInt(1) : BigInt(0);

      logger.debug('fetchLastRebalanceEvent: Starting reverse-paginated scan', {
        latestBlock: latestBlock.toString(),
        chunkSize: CHUNK_SIZE.toString(),
        maxPages: MAX_PAGES
      });

      const scan = await scanLogsChunked({
        client: publicClient,
        chainId: activeChain.id,
        address: poolId as Address,
        event: rebalancedEventABI,
        fromBlock: scanFrom,
        toBlock: latestBlock,
        chunkSize: CHUNK_SIZE,
        direction: 'backward',
        stopOnFirstMatch: true,
        maxChunks: MAX_PAGES,
        label: `rebalance:${poolId.slice(0, 10)}`
      });

      // A partial scan can surface an older event, which would cache a stale rebalance.
      if (scan.scanFailed) {
        logger.warn('fetchLastRebalanceEvent: scan incomplete, keeping cached value', {
          poolId,
          requests: scan.requests
        });
        return;
      }

      let foundEvent = false;
      const reachedEarliestBlock = scanFrom === BigInt(0) && scan.reachedEnd;

      if (scan.logs.length > 0) {
        const latestEvent = scan.logs[scan.logs.length - 1];

        const boundaryNumber = scan.scannedSpan?.from ?? scanFrom;
        let boundary = { number: boundaryNumber, timestamp: sharedLatestBlock.timestamp };
        try {
          const boundaryBlock = await publicClient.getBlock({ blockNumber: boundaryNumber });
          boundary = { number: boundaryBlock.number, timestamp: boundaryBlock.timestamp };
        } catch {
        }

        const rebalanceTime = makeTimestampResolver(sharedLatestBlock, boundary)(latestEvent.blockNumber!);
        setLastRebalanceTime(rebalanceTime);
        setRebalanceOutOfRange(false);
        localStorage.setItem(`lastRebalance_${poolId}`, rebalanceTime.toISOString());
        localStorage.setItem(`lastRebalanceBlock_${poolId}`, latestEvent.blockNumber!.toString());

        logger.debug('fetchLastRebalanceEvent: Found last Rebalanced event', {
          blockNumber: latestEvent.blockNumber?.toString(),
          rebalanceTime: rebalanceTime.toLocaleString(),
          requests: scan.requests
        });
        foundEvent = true;
      }

      if (!foundEvent) {
        logger.debug('fetchLastRebalanceEvent: No Rebalanced events found after scanning', {
          pagesScanned: MAX_PAGES,
          blocksScanned: (CHUNK_SIZE * BigInt(MAX_PAGES)).toString(),
          reachedEarliestBlock
        });
        const storedTime = localStorage.getItem(`lastRebalance_${poolId}`);
        if (storedTime) {
          setLastRebalanceTime(new Date(storedTime));
          setRebalanceOutOfRange(false);
        } else if (reachedEarliestBlock) {
          setLastRebalanceTime(null);
          setRebalanceOutOfRange(false);
        } else {
          setLastRebalanceTime(null);
          setRebalanceOutOfRange(true);
        }
      }

    } catch (error) {
      logger.error('Error fetching rebalance events:', error instanceof Error ? error : undefined);
      // Don't set to null on error, keep existing value
    } finally {
      isFetchingRebalanceRef.current = false;
      setIsFetchingRebalanceEvents(false);
    }
  }, [poolId, poolChainId]);

  // Fetch gas data
  useEffect(() => {
    const fetchGasData = async () => {
      if (!walletClient) return;

      try {
        // const publicClient = createPublicClient({
        //   chain: walletClient.chain,
        //   transport: http()
        // });

        // const gasPrice = await publicClient.getGasPrice();
        // setGasPrice(gasPrice);

        // Estimate gas for a typical buy transaction
        if (poolId) {
          try {
            // const gasEstimate = await publicClient.estimateContractGas({
            //   address: poolId,
            //   abi: PredictionPoolABI,
            //   functionName: 'rebalance',
            //   account: address,
            // });
            // setGasEstimate(gasEstimate);
          } catch {
            // Use default estimate if specific estimation fails
            // setGasEstimate(BigInt(150000));
          }
        }
      } catch (error) {
        logger.error('Error fetching gas data:', error instanceof Error ? error : undefined);
      }
    };

    fetchGasData();
  }, [walletClient, poolId, address]);

  // Initialize from localStorage on mount
  useEffect(() => {
    if (poolId) {
      const storedTime = localStorage.getItem(`lastRebalance_${poolId}`);
      if (storedTime) {
        try {
          const parsedTime = new Date(storedTime);
          if (!isNaN(parsedTime.getTime())) {
            logger.debug('Loaded last rebalance time from localStorage:', { rebalanceTime: parsedTime.toLocaleString() });
            setLastRebalanceTime(parsedTime);
          }
        } catch (error) {
          logger.error('Error parsing stored rebalance time:', error instanceof Error ? error : undefined);
        }
      }
    }
  }, [poolId]);

  // Fetch last rebalance event on mount and when pool/wallet changes.
  // The function itself handles the case where chain is not yet determined.
  useEffect(() => {
    if (poolId) {
      fetchLastRebalanceEvent();
    }
  }, [poolId, fetchLastRebalanceEvent]);

  const handlePoll = useCallback(async () => {
    if (!pool?.id?.id || loading) return;

    try {
      await refetch?.();
      // setLastUpdateTime(new Date());
    } catch (err) {
      logger.error("Polling error:", err instanceof Error ? err : undefined);
    }
  }, [pool?.id?.id, loading, refetch]);

  const { writeContractAsync, isPending, data: rebalanceHash } = useWriteContract();
  // Own hook so an oracle update does not run the rebalance confirm code.
  const { writeContractAsync: writeOracleUpdate } = useWriteContract();
  const poolClient = usePublicClient({ chainId: readChainId });
  const { isLoading: isConfirming, isSuccess: isRebalanceConfirmed, data: rebalanceReceipt } = useWaitForTransactionReceipt({ hash: rebalanceHash, chainId: readChainId });
  const isTransactionPending = isPending || isConfirming;

  const handleDistribute = async () => {
    if (!isConnected || !address || !poolId) {
      toast.error('Please connect your wallet');
      return;
    }

    const loadingToast = toast.loading("Rebalancing pool...");
    try {
      setIsDistributeLoading(true);
      setDistributeError("");

      await writeContractAsync({
        address: poolId,
        abi: PredictionPoolABI,
        functionName: 'rebalance',
        chainId: poolChainId,
      });
      toast.dismiss(loadingToast);
      // Loading state cleared in confirmation useEffect once tx is confirmed
    } catch (err: unknown) {
      toast.dismiss(loadingToast);
      logger.error('Rebalance error:', err instanceof Error ? err : undefined);
      let errorMessage = 'Failed to rebalance pool';
      if (isChainMismatch(err)) {
        errorMessage = writeErrorMessage(err, errorMessage, poolChainId);
      } else if ((err as Error & { code?: number }).code === 4001
          || (err as Error).message?.toLowerCase().includes("user rejected")
          || (err as Error).message?.toLowerCase().includes("rejected transaction")) {
        errorMessage = "Transaction cancelled";
      } else if ((err as Error).message?.includes("insufficient funds")) {
        errorMessage = "Insufficient funds";
      }
      toast.error(errorMessage);
      setIsDistributeLoading(false);
    }
  };

  const handleUpdateOracle = async () => {
    if (!isConnected || !address || !poolId || !newOracleAddress || !poolClient) {
      toast.error('Please provide a valid oracle address');
      return;
    }
    if (wrongNetwork) {
      toast.error(`Switch your wallet to ${networkName(poolChainId)} to update this pool.`);
      return;
    }

    try {
      setIsDistributeLoading(true);
      const oracleHash = await writeOracleUpdate({
        address: poolId,
        abi: PredictionPoolABI,
        functionName: 'updateOracle',
        args: [newOracleAddress as Address],
        chainId: poolChainId,
      });
      await waitForSuccessfulReceipt(poolClient, oracleHash);
      toast.success('Oracle updated successfully!');
      setNewOracleAddress('');
      await handlePoll();
    } catch (err: unknown) {
      logger.error('Update oracle error:', err instanceof Error ? err : undefined);
      let errorMessage = 'Failed to update oracle';
      if (isChainMismatch(err)) {
        errorMessage = writeErrorMessage(err, errorMessage, poolChainId);
      } else if ((err as Error).message === "Transaction was cancelled") {
        errorMessage = "Transaction cancelled";
      } else if ((err as Error).message.toLowerCase().includes("user rejected")) {
        errorMessage = "Transaction rejected";
      } else if ((err as Error).message.includes("insufficient funds")) {
        errorMessage = "Insufficient funds";
      }
      setDistributeError(errorMessage);
    } finally {
      setIsDistributeLoading(false);
    }
  };

  const poolData = useMemo(() => pool
    ? {
      id: { id: pool.id?.id || "" },
      name: pool.name || "Prediction Pool",
      asset_address: pool.asset_address || "0x...",
      oracle_address: pool.oracle_address || "0x...", // Use actual oracle address
      current_price: pool.current_price || 0,
      bull_reserve: pool.bull_reserve || BigInt(0),
      bear_reserve: pool.bear_reserve || BigInt(0),
      bull_token: pool.bull_token || { id: "0x...", fields: { symbol: "BULL", total_supply: BigInt(0), name: "Bull Token" } },
      bear_token: pool.bear_token || { id: "0x...", fields: { symbol: "BEAR", total_supply: BigInt(0), name: "Bear Token" } },
      vault_creator: pool.vault_creator || "",
      creator_fee: pool.creator_fee || 0,
      mint_fee: pool.mint_fee || 0,
      burn_fee: pool.burn_fee || 0,
      dev_fee: pool.dev_fee || 0,
      mint_fee_rate: pool.mint_fee_rate,
      burn_fee_rate: pool.burn_fee_rate,
      creator_fee_rate: pool.creator_fee_rate,
      dev_fee_rate: pool.dev_fee_rate,
      previous_price: pool.previous_price,
      oracle_price: pool.oracle_price,
      bull_percentage: pool.bull_percentage || 50,
      bear_percentage: pool.bear_percentage || 50,
      base_decimals: pool.base_decimals ?? 18,
      base_symbol: pool.base_symbol || 'tokens',
      chainId: pool.chainId,
    }
    : {
      id: { id: "" },
      name: "Loading...",
      asset_address: "0x...",
      oracle_address: "0x...",
      current_price: 0,
      bull_reserve: BigInt(0),
      bear_reserve: BigInt(0),
      bull_token: { id: "0x...", fields: { symbol: "BULL", total_supply: BigInt(0), name: "Bull Token" } },
      bear_token: { id: "0x...", fields: { symbol: "BEAR", total_supply: BigInt(0), name: "Bear Token" } },
      vault_creator: "",
      creator_fee: 0,
      mint_fee: 0,
      burn_fee: 0,
      dev_fee: 0,
      mint_fee_rate: undefined as bigint | undefined,
      burn_fee_rate: undefined as bigint | undefined,
      creator_fee_rate: undefined as bigint | undefined,
      dev_fee_rate: undefined as bigint | undefined,
      previous_price: undefined as bigint | undefined,
      oracle_price: undefined as bigint | undefined,
      bull_percentage: 50,
      bear_percentage: 50,
      base_decimals: 18,
      base_symbol: 'tokens',
      chainId: poolChainId,
    }, [pool, poolChainId]);

  const calculations = useMemo(() => {
    const bullReserveNum = Number(formatUnits(poolData.bull_reserve, poolData.base_decimals));
    const bearReserveNum = Number(formatUnits(poolData.bear_reserve, poolData.base_decimals));
    const bullSupplyNum = Number(formatUnits(poolData.bull_token.fields.total_supply, 18));
    const bearSupplyNum = Number(formatUnits(poolData.bear_token.fields.total_supply, 18));
    const userBullTokens = Number(formatUnits(userBalances.bull_tokens, 18));
    const userBearTokens = Number(formatUnits(userBalances.bear_tokens, 18));

    const totalReserves = bullReserveNum + bearReserveNum;
    const bullPercentage = pool?.bull_percentage || (totalReserves > 0 ? (bullReserveNum / totalReserves) * 100 : 50);
    const bearPercentage = pool?.bear_percentage || (totalReserves > 0 ? (bearReserveNum / totalReserves) * 100 : 50);

    const bullPrice = bullSupplyNum > 0 ? bullReserveNum / bullSupplyNum : 1;
    const bearPrice = bearSupplyNum > 0 ? bearReserveNum / bearSupplyNum : 1;

    const userBullValue = userBullTokens * bullPrice;
    const userBearValue = userBearTokens * bearPrice;

    const userBullReturns = 0;
    const userBearReturns = 0;

    // Karma Protocol economic neutrality calculation:
    // normalizedBull = B * P_B * q_S
    // normalizedBear = S * P_S * q_B
    const qS = totalReserves > 0 ? bearReserveNum / totalReserves : 0.5;
    const qB = totalReserves > 0 ? bullReserveNum / totalReserves : 0.5;
    const normalizedBull = userBullTokens * bullPrice * qS;
    const normalizedBear = userBearTokens * bearPrice * qB;
    const karmaWeight = Math.min(normalizedBull, normalizedBear);
    const maxExposure = Math.max(normalizedBull, normalizedBear);
    const neutralityRatio = maxExposure > 0 ? (karmaWeight / maxExposure) * 100 : 0;

    return {
      totalReserves,
      bullPercentage,
      bearPercentage,
      bullPrice,
      bearPrice,
      userBullTokens,
      userBearTokens,
      userBullValue,
      userBearValue,
      userBullReturns,
      userBearReturns,
      bullReserveNum,
      bearReserveNum,
      bullSupplyNum,
      bearSupplyNum,
      karmaWeight,
      neutralityRatio,
      normalizedBull,
      normalizedBear,
    };
  }, [poolData, userBalances, pool]);

  // Get the current chain ID from the pool data or use default
  const chainId = poolData.chainId;

  // Get the underlying price feed address (the actual Chainlink price feed)
  const underlyingPriceFeedAddress = underlyingPriceFeedData?.[0]?.result as Address;
  const oracleAddress = underlyingPriceFeedAddress || poolData.oracle_address || '';
  const priceFeedName = getPriceFeedName(oracleAddress, chainId);

  // Create asset configuration based on the price feed
  const asset = {
    name: priceFeedName,
    color: '#627EEA', // Default color
    coinId: priceFeedName.toLowerCase().replace(' / ', '').replace(' ', '') // Convert "ETH / USD" to "ethusd"
  };

  // Debug logging for price feed detection
  logger.debug('=== PRICE FEED DEBUG ===');
  logger.debug('Pool Oracle Address (wrapper):', { oracleAddress: pool?.oracle_address });
  logger.debug('Underlying Price Feed Address:', { underlyingPriceFeedAddress });
  logger.debug('Final Oracle Address used:', { oracleAddress });
  logger.debug('Chain ID:', { chainId });
  logger.debug('Available feeds for this chain:', { feeds: CHAIN_PRICE_FEED_OPTIONS[chainId] });
  logger.debug('Price Feed Name:', { priceFeedName });
  logger.debug('Asset CoinId:', { coinId: asset.coinId });
  logger.debug('Is Oracle Address Valid:', { isValid: oracleAddress && oracleAddress.length === 42 && oracleAddress.startsWith('0x') });
  logger.debug('Oracle Address Length:', { length: oracleAddress?.length });
  logger.debug('=== END DEBUG ===');


  // Handle rebalance transaction confirmation
  useEffect(() => {
    logger.debug('Rebalance confirmation effect:', {
      isRebalanceConfirmed,
      isTransactionPending,
      rebalanceHash
    });

    if (isRebalanceConfirmed && !isTransactionPending) {
      logger.debug('Rebalance confirmed! Setting current time as last rebalance time...');
      toast.success('Pool rebalanced successfully!');
      setIsDistributeLoading(false);

      // Immediately set the current time as the last rebalance time
      const currentTime = new Date();
      setLastRebalanceTime(currentTime);
      localStorage.setItem(`lastRebalance_${poolId}`, currentTime.toISOString());
      // Also cache the confirmed block number so the next page load uses the fast path
      if (rebalanceReceipt?.blockNumber) {
        localStorage.setItem(`lastRebalanceBlock_${poolId}`, rebalanceReceipt.blockNumber.toString());
      }
      logger.debug('Updated last rebalance time to current time:', { rebalanceTime: currentTime.toLocaleString() });

      // Refetch pool data directly to ensure UI reflects new state, with a small delay for blockchain propagation
      setTimeout(async () => {
        await refetch?.();
        logger.debug('Pool data refreshed after rebalance confirmation');
      }, 1000);

    }
  }, [isRebalanceConfirmed, isTransactionPending, refetch, rebalanceHash, rebalanceReceipt, poolId]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      setPollingEnabledState(!document.hidden);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  if (loading && !pool) return <PoolLoading />;

  if (error) return <PoolLoadError message={error} />;

  return (
    <div className="min-h-screen bg-transparent text-stone-900 dark:text-stone-100">
      <Navbar />

      <div className="container mx-auto px-5 py-4">
        {distributeError && (
          <div className="mb-6 p-4 bg-red-50 dark:bg-red-900/20 border-2 border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-300 font-medium">
            {distributeError}
          </div>
        )}

        <div className="border rounded-2xl border-stone-200/80 dark:border-amber-900/25 p-4 bg-white/90 dark:bg-[#151823]/90 mb-6 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-6">
            <div className="flex-2 p-1">
              <div className="flex items-center space-x-3">
                <h1 className="text-xl md:text-3xl font-black text-stone-900 dark:text-stone-100 tracking-tight">
                  {poolData.name}
                </h1>
                <div className="flex items-center space-x-2">
                  <div
                    className={`w-2 h-2 rounded-full ${pollingEnabledState ? "bg-green-500" : "bg-red-500"
                      } ${pollingEnabledState ? "animate-pulse" : ""}`}
                  ></div>
                  <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                    {pollingEnabledState ? "Live Updates" : "Updates Paused"}
                  </span>
                </div>
              </div>
              <p className="text-neutral-600 dark:text-neutral-400 text-sm mb-2">
                Prediction Pool
              </p>

              <div className="flex items-center space-x-2">
                <span className="text-sm font-medium text-neutral-600 dark:text-neutral-400">
                  Price: {priceFeedName || "N/A"}
                </span>
                <span className="text-sm font-medium text-neutral-600 dark:text-neutral-400">
                  |
                </span>
                <span className="text-sm font-medium text-neutral-600 dark:text-neutral-400 flex items-center space-x-1">
                  <span>Fees</span>
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info className="w-4 h-4 text-neutral-400 dark:text-neutral-600 hover:text-neutral-600 dark:hover:text-neutral-400 cursor-pointer transition-colors" />
                      </TooltipTrigger>
                      <TooltipContent side="right" align="center">
                        <div className="bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 px-3 py-2 rounded-xl shadow-lg text-sm space-y-1">
                          <div className="flex justify-between">
                            <span className="font-medium">Creator Fee:</span>
                            <span>{poolData.creator_fee}%</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="font-medium">Dev Fee:</span>
                            <span>{poolData.dev_fee}%</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="font-medium">Mint Fee:</span>
                            <span>{poolData.mint_fee}%</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="font-medium">Burn Fee:</span>
                            <span>{poolData.burn_fee}%</span>
                          </div>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </span>
              </div>
              <div className="flex items-center space-x-2 mt-2 text-xs text-neutral-600 dark:text-neutral-400">
                <span>
                  Last rebalanced: {(isFetchingRebalanceEvents && !lastRebalanceTime) ? 'Loading...' : (lastRebalanceTime ? lastRebalanceTime.toLocaleString() : (rebalanceOutOfRange ? 'Older than ~2 weeks' : 'Never'))}
                </span>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <RefreshCw
                        className={`w-3 h-3 cursor-pointer ${isTransactionPending || isFetchingRebalanceEvents ? "animate-spin" : ""
                          }`}
                        onClick={() => {
                          handlePoll();
                          fetchLastRebalanceEvent();
                        }}
                      />
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>Refresh data and rebalance time</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>

              {/* Karma Oracle & Economic Neutrality Card */}
              <div className="mt-4 p-4 rounded-2xl bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-emerald-500/10 border border-amber-500/30 dark:border-amber-500/20 backdrop-blur-md">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-400">
                      <Scale className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                          Karma Consensus Power
                        </span>
                        <span className="text-[10px] font-semibold text-amber-800 dark:text-amber-200">
                          {calculations.neutralityRatio > 75 
                            ? "Optimal Neutrality" 
                            : calculations.karmaWeight > 0 
                              ? "Partial Influence" 
                              : "Hold Both Coins to Participate"}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-2 mt-0.5">
                        <span className="text-lg md:text-xl font-black text-stone-900 dark:text-stone-100">
                          {calculations.karmaWeight.toFixed(4)} Weight
                        </span>
                        <span className="text-xs text-stone-600 dark:text-stone-400">
                          ({calculations.neutralityRatio.toFixed(0)}% balanced)
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Link
                      href={poolData.oracle_address ? `/submitPrice?id=${poolData.oracle_address}` : `/submitPrice?pool=${poolId}`}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs md:text-sm font-bold shadow-md shadow-amber-600/20 transition-all hover:scale-105 active:scale-95"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Submit Price</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:min-w-[320px] mt-1 mr-1">
              <div className="grid grid-cols-1 gap-3">
                <div className="bg-stone-100/80 dark:bg-[#121622]/80 border border-stone-200/80 dark:border-amber-900/25 rounded-2xl p-4 justify-center items-center flex flex-col shadow-sm">
                  <div className="text-xs font-semibold text-stone-500 dark:text-stone-400 mb-1 uppercase tracking-wider">
                    Total Value Locked
                  </div>
                  <div className="text-xl md:text-2xl font-black text-stone-900 dark:text-stone-100 transition-all duration-300">
                    {formatValue(calculations.totalReserves, poolData.base_symbol)}
                  </div>
                  <div className="w-full rounded-full h-2.5 my-3 flex overflow-hidden bg-stone-200 dark:bg-stone-800">
                    <div
                      className="h-2.5 transition-all duration-500 ease-in-out bg-gradient-to-r from-emerald-600 to-emerald-400"
                      style={{
                        width: `${calculations.bullPercentage}%`,
                      }}
                    ></div>
                    <div
                      className="h-2.5 transition-all duration-500 ease-in-out bg-gradient-to-r from-rose-500 to-rose-600"
                      style={{
                        width: `${calculations.bearPercentage}%`,
                      }}
                    ></div>
                  </div>
                  <div className="flex justify-between w-full text-xs font-bold">
                    <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                      <TrendingUp className="w-3.5 h-3.5" />
                      {calculations.bullPercentage.toFixed(1)}% Bull
                    </span>
                    <span className="text-rose-600 dark:text-rose-400 flex items-center gap-1">
                      <TrendingDown className="w-3.5 h-3.5" />
                      {calculations.bearPercentage.toFixed(1)}% Bear
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 mb-16 mt-3">
          <VaultSection
            isBull={true}
            poolData={poolData}
            userTokens={userBalances.bull_tokens}
            price={calculations.bullPrice}
            value={calculations.userBullValue}
            symbol={poolData.bull_token.fields.symbol}
            connected={isConnected}
            handlePoll={handlePoll}
            reserve={calculations.bullReserveNum}
            supply={calculations.bullSupplyNum}
            tokenAddress={poolData.bull_token.id}
            baseDecimals={poolData.base_decimals}
            baseSymbol={poolData.base_symbol}
          />

          <div className="lg:col-span-2">
            <div className="border rounded-xl border-black dark:border-neutral-600 bg-white dark:bg-neutral-900 shadow-sm">
              <div className="p-6">
                <TradingViewWidget
                  assetId={asset.coinId}
                  theme={theme === "dark" ? "dark" : "light"}
                  heightPx={453}
                  showHeader={true}
                />

                <div className="mt-6 p-4 md:p-6 border rounded-xl border-black dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800">
                  <h4 className="font-bold mb-3 text-sm md:text-lg text-neutral-900 dark:text-white">
                    Rebalance Pool
                  </h4>
                  <p className="text-xs md:text-sm text-neutral-600 dark:text-neutral-400 mb-4 md:mb-6 leading-relaxed">
                    Fetch the current oracle price and move funds from the losing vault to the winning vault.
                  </p>

                  {/* Token Information Section */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6 mb-4 md:mb-6">
                    {/* Bull Token */}
                    <div className="space-y-2">
                      <h5 className="font-bold text-sm md:text-base text-green-600 dark:text-green-400">Bull Token (BULL)</h5>
                      <div className="text-xs md:text-sm">
                        <div className="flex justify-between">
                          <span className="text-neutral-600 dark:text-neutral-400">Current price:</span>
                          <span className="font-medium text-right">{calculations.bullPrice.toFixed(4)} {poolData.base_symbol}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-neutral-600 dark:text-neutral-400">Underlying asset:</span>
                          <span className="font-medium">BULL</span>
                        </div>
                      </div>
                    </div>

                    {/* Bear Token */}
                    <div className="space-y-2">
                      <h5 className="font-bold text-sm md:text-base text-red-600 dark:text-red-400">Bear Token (BEAR)</h5>
                      <div className="text-xs md:text-sm">
                        <div className="flex justify-between">
                          <span className="text-neutral-600 dark:text-neutral-400">Current price:</span>
                          <span className="font-medium text-right">{calculations.bearPrice.toFixed(4)} {poolData.base_symbol}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-neutral-600 dark:text-neutral-400">Underlying asset:</span>
                          <span className="font-medium">BEAR</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Oracle Price Information */}
                  <div className="bg-white dark:bg-neutral-900 p-3 md:p-4 rounded-lg border border-black dark:border-neutral-600 mb-4 md:mb-6">
                    <div className="flex justify-between items-center mb-3">
                      <h5 className="font-bold text-xs md:text-sm text-neutral-900 dark:text-white">Oracle Price Information</h5>
                      <RefreshCw
                        className="w-4 h-4 text-neutral-600 dark:text-neutral-400 cursor-pointer hover:text-neutral-900 dark:hover:text-white"
                        onClick={handlePoll}
                      />
                    </div>
                    <div className="space-y-2 text-xs md:text-sm">
                      <div className="flex justify-between items-center">
                        <span className="text-neutral-600 dark:text-neutral-400">Current price:</span>
                        <span className="font-medium text-right">
                          {oraclePriceData?.[0]?.result
                            ? (Number(oraclePriceData[0].result) / 1e18).toFixed(4)
                            : 'Loading...'
                          }
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-neutral-600 dark:text-neutral-400">Previous price:</span>
                        <span className="font-medium text-right">
                          {oraclePriceData?.[1]?.result
                            ? (Number(oraclePriceData[1].result) / 1e18).toFixed(4)
                            : 'Loading...'
                          }
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-neutral-600 dark:text-neutral-400">Price change:</span>
                        <span className={`font-medium text-right flex items-center gap-1 ${oraclePriceData?.[0]?.result && oraclePriceData?.[1]?.result
                          ? (Number(oraclePriceData[0].result) > Number(oraclePriceData[1].result)
                            ? 'text-green-600 dark:text-green-400'
                            : 'text-red-600 dark:text-red-400')
                          : 'text-neutral-600 dark:text-neutral-400'
                          }`}>
                          {oraclePriceData?.[0]?.result && oraclePriceData?.[1]?.result ? (
                            <>
                              <span>{Number(oraclePriceData[0].result) > Number(oraclePriceData[1].result) ? '▲' : '▼'}</span>
                              {(((Number(oraclePriceData[0].result) - Number(oraclePriceData[1].result)) / Number(oraclePriceData[1].result)) * 100).toFixed(2)}%
                            </>
                          ) : (
                            'Loading...'
                          )}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Rebalance Button */}
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <div className="w-full">
                          <Button
                            className="w-full bg-black hover:bg-gray-800 dark:bg-white dark:hover:bg-gray-200 text-white dark:text-black font-semibold py-2 md:py-3 text-sm md:text-base transition-all duration-200 shadow-lg hover:shadow-xl"
                            onClick={wrongNetwork ? () => switchChain({ chainId: poolChainId }) : handleDistribute}
                            disabled={
                              !isConnected ||
                              !address ||
                              isDistributeLoading ||
                              isTransactionPending ||
                              isSwitchingChain
                            }
                          >
                            {(isDistributeLoading || isTransactionPending) && (
                              <RefreshCw className="w-4 h-4 animate-spin mr-2" />
                            )}
                            {wrongNetwork ? `Switch to ${networkName(poolChainId)}` : 'Rebalance Pool'}
                          </Button>
                        </div>
                      </TooltipTrigger>
                      {!isConnected && (
                        <TooltipContent>
                          <p className="bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 p-2 rounded-md text-xs md:text-sm">
                            Connect your wallet to rebalance this pool
                          </p>
                        </TooltipContent>
                      )}
                    </Tooltip>
                  </TooltipProvider>
                </div>

              </div>
            </div>
          </div>

          <VaultSection
            isBull={false}
            poolData={poolData}
            userTokens={userBalances.bear_tokens}
            price={calculations.bearPrice}
            value={calculations.userBearValue}
            symbol={poolData.bear_token.fields.symbol}
            connected={isConnected}
            handlePoll={handlePoll}
            reserve={calculations.bearReserveNum}
            supply={calculations.bearSupplyNum}
            tokenAddress={poolData.bear_token.id}
            baseDecimals={poolData.base_decimals}
            baseSymbol={poolData.base_symbol}
          />
        </div>

        {/* Creator Tools Section - Full Width at Bottom */}
        {address === pool?.vault_creator && (
          <div className="w-full mt-8 p-6 border rounded-2xl border-stone-200/80 dark:border-amber-900/25 bg-white/90 dark:bg-[#151823]/90 shadow-lg">
            <h4 className="font-bold mb-4 text-lg md:text-xl text-stone-900 dark:text-stone-100 flex items-center gap-2">
              <Wrench className="w-6 h-6 text-amber-600 dark:text-amber-400" />
              Creator Tools
            </h4>
            <div className="space-y-6">
              <div>
                <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-2">
                  Update Oracle Address
                </label>
                <div className="flex gap-2 max-w-md">
                  <Input
                    placeholder="New oracle address"
                    className="flex-1 border-stone-300 dark:border-stone-700/60 focus:border-amber-500"
                    value={newOracleAddress}
                    onChange={(e) => setNewOracleAddress(e.target.value)}
                  />
                  <Button
                    onClick={handleUpdateOracle}
                    disabled={!newOracleAddress || isDistributeLoading}
                    className="bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-stone-950 font-bold shadow-md shadow-amber-600/20"
                  >
                    Update
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                <div className="bg-stone-50 dark:bg-[#1a1d28] p-4 rounded-xl border border-stone-200/80 dark:border-amber-900/20">
                  <div className="font-medium text-stone-600 dark:text-stone-400 mb-1">Mint Fee</div>
                  <div className="font-bold text-sm md:text-lg text-stone-900 dark:text-stone-100">{poolData.mint_fee}%</div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">Charged when buying tokens</div>
                </div>
                <div className="bg-stone-50 dark:bg-[#1a1d28] p-4 rounded-xl border border-stone-200/80 dark:border-amber-900/20">
                  <div className="font-medium text-stone-600 dark:text-stone-400 mb-1">Burn Fee</div>
                  <div className="font-bold text-sm md:text-lg text-stone-900 dark:text-stone-100">{poolData.burn_fee}%</div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">Charged when selling tokens</div>
                </div>
                <div className="bg-stone-50 dark:bg-[#1a1d28] p-4 rounded-xl border border-stone-200/80 dark:border-amber-900/20">
                  <div className="font-medium text-stone-600 dark:text-stone-400 mb-1">Creator Fee</div>
                  <div className="font-bold text-sm md:text-lg text-stone-900 dark:text-stone-100">{poolData.creator_fee}%</div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">Paid to pool creator</div>
                </div>
                <div className="bg-stone-50 dark:bg-[#1a1d28] p-4 rounded-xl border border-stone-200/80 dark:border-amber-900/20">
                  <div className="font-medium text-stone-600 dark:text-stone-400 mb-1">Dev Fee</div>
                  <div className="font-bold text-sm md:text-lg text-stone-900 dark:text-stone-100">{poolData.dev_fee}%</div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">Forwarded to dev fee receiver</div>
                </div>
              </div>
              <div className="text-sm text-stone-500 dark:text-stone-400 bg-stone-100/80 dark:bg-[#1a1d28]/60 p-4 rounded-xl border border-stone-200/50 dark:border-amber-900/15">
                <strong>Note:</strong> Fees are set during pool creation and cannot be changed. They are immutable for the lifetime of the pool.
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
