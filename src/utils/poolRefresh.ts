export interface BigIntReadEntry {
  status?: string;
  result?: unknown;
}

export type RefetchFn = () => Promise<unknown>;

/**
 * Extracts a bigint contract read result without treating 0n as absent.
 */
export const resolveBigIntRead = (
  entry: BigIntReadEntry | undefined,
  fallback: bigint = BigInt(0),
): bigint => {
  if (entry?.status === "success" && typeof entry.result === "bigint") {
    return entry.result;
  }
  if (entry?.status === undefined && typeof entry?.result === "bigint") {
    return entry.result;
  }
  return fallback;
};

/**
 * Runs every provided refetch callback concurrently so one failure does not skip the rest.
 */
export const refreshPoolQueries = async (
  refetches: ReadonlyArray<RefetchFn | undefined>,
): Promise<void> => {
  const active = refetches.filter((fn): fn is RefetchFn => typeof fn === "function");
  const results = await Promise.allSettled(active.map((fn) => fn()));
  const firstRejected = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (firstRejected) {
    throw firstRejected.reason;
  }
};

