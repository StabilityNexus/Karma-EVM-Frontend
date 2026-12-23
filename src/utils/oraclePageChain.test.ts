import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Source checks for the oracle / submitPrice page. Every read, write, and client
// must target currentChainId rather than falling back to mainnet when disconnected.
const source = readFileSync(
  fileURLToPath(new URL('../app/submitPrice/SubmitPriceClient.tsx', import.meta.url)),
  'utf8'
);
const lines = source.split('\n').map((line, i) => ({
  line: /^\s*\/\//.test(line) ? '' : line,
  at: `SubmitPriceClient.tsx:${i + 1}`,
}));

const ORACLE_CHAIN = /chainId:\s*currentChainId\b/;

const callBodies = (opener: string): { body: string; at: string }[] =>
  lines.flatMap(({ line, at }, i) => {
    if (!line.includes(opener)) return [];
    let depth = 0;
    const body: string[] = [];
    for (const { line: next } of lines.slice(i)) {
      body.push(next);
      depth += (next.match(/[{(]/g) ?? []).length - (next.match(/[})]/g) ?? []).length;
      if (depth <= 0) break;
    }
    return [{ body: body.join('\n'), at }];
  });

const missingOracleChain = (calls: { body: string; at: string }[]) =>
  calls.filter(({ body }) => !ORACLE_CHAIN.test(body)).map(({ at }) => at);

describe('oracle page chain and log scanning', () => {
  it('reads every contract on currentChainId', () => {
    const reads = lines.filter(({ line }) => /\{ address: .*functionName: '/.test(line));
    expect(reads.length).toBeGreaterThan(0);
    expect(missingOracleChain(reads.map(({ line, at }) => ({ body: line, at })))).toEqual([]);
  });

  it('writes, waits, and creates publicClient on currentChainId', () => {
    const calls = [
      ...callBodies('writeContract({'),
      ...callBodies('writeDeployKarma({'),
      ...callBodies('useWaitForTransactionReceipt('),
      ...callBodies('usePublicClient('),
    ];
    expect(calls.length).toBeGreaterThan(0);
    expect(missingOracleChain(calls)).toEqual([]);
  });

  it('does not scan logs from earliest or use raw console calls', () => {
    expect(source).not.toMatch(/fromBlock:\s*['"]earliest['"]/);
    expect(source).not.toMatch(/\bconsole\.(log|warn|error)\b/);
  });
});
