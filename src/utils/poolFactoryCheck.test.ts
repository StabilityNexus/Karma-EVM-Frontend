import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Source checks: the pool page opens only pools the Karma factory created.
const source = readFileSync(fileURLToPath(new URL('../app/[pool]/InteractionClient.tsx', import.meta.url)), 'utf8');
// Skip commented out code.
const code = source.split('\n').map((line) => (/^\s*\/\//.test(line) ? '' : line)).join('\n');

// The text of a function from its name to the next top level function.
const functionBody = (name: string): string => {
  const start = code.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const next = code.slice(start + 1).search(/\n(export default )?function /);
  return next === -1 ? code.slice(start) : code.slice(start, start + 1 + next);
};

// The full text of each call up to its closing brace.
const callBodies = (opener: string): string[] =>
  code.split(opener).slice(1).map((rest) => {
    let depth = 1;
    let i = 0;
    while (depth > 0 && i < rest.length) {
      if (rest[i] === '{' || rest[i] === '(') depth++;
      if (rest[i] === '}' || rest[i] === ')') depth--;
      i++;
    }
    return rest.slice(0, i);
  });

// Every name a scope gives to a useWriteContract writer, such as writeOracleUpdate.
const writeHookNames = (scope: string): string[] =>
  [...new Set(
    [...scope.matchAll(/const \{\s*writeContractAsync(?::\s*(\w+))?[^}]*\}\s*=\s*useWriteContract\(\)/g)]
      .map((m) => m[1] ?? 'writeContractAsync')
  )];

describe('pool page factory check', () => {
  it('reads the pool list from the Karma factory on the page chain', () => {
    const verified = functionBody('VerifiedPool');
    expect(verified).toContain("functionName: 'getAllPools'");
    expect(verified).toMatch(/address: factory,[\s\S]*chainId,/);
    expect(functionBody('InteractionClient')).toContain('KarmaPoolFactories[poolChainId]');
  });

  it('shows the pool only after the factory lists it', () => {
    expect(code.match(/<PoolPageContent\b/g)).toHaveLength(1);
    const verified = functionBody('VerifiedPool');
    const render = verified.indexOf('<PoolPageContent');
    for (const status of ['"checking"', '"error"', '"unregistered"']) {
      const refused = verified.indexOf(`status === ${status}) return`);
      expect(refused).toBeGreaterThan(-1);
      expect(refused).toBeLessThan(render);
    }
    expect(verified).toMatch(/checkPool\(poolId, factoryPools as readonly Address\[\] \| undefined, \{ isError, isFetching: fetchStatus !== "idle" \}\)/);
    // A new pool must not be refused from a cached list that predates it.
    expect(verified).toContain('staleTime: 0');
  });

  it('opens the same address it checked', () => {
    const verifiedRender = functionBody('InteractionClient').match(/<VerifiedPool\b[^>]*>/)?.[0] ?? '';
    expect(verifiedRender).toMatch(/\spoolId=\{poolIdParam\}/);
    expect(verifiedRender).toMatch(/\schainId=\{poolChainId\}/);
    const contentRender = functionBody('VerifiedPool').match(/<PoolPageContent\b[^>]*>/)?.[0] ?? '';
    expect(contentRender).toMatch(/\spoolId=\{poolId\}/);
    expect(contentRender).toMatch(/\spoolChainId=\{chainId\}/);
  });

  it('refuses a bad address and lets the user retry a failed factory read', () => {
    expect(functionBody('InteractionClient')).toMatch(/if \(!poolIdParam \|\| !isAddress\(poolIdParam\)\) return <PoolLoadError\b/);
    expect(functionBody('VerifiedPool')).toMatch(/status === "error"\) return <PoolLoadError\b[^>]*\sretry=\{\(\) => void refetch\(\)\}/);
    expect(functionBody('PoolLoadError')).toMatch(/\{retry && <Button onClick=\{retry\}>/);
  });

  it('reads the pool address from the link in one place only', () => {
    expect(code.match(/useSearchParams\(/g)).toHaveLength(1);
    expect(functionBody('InteractionClient')).toContain('useSearchParams()');
  });

  it('remounts and checks again when the chain changes', () => {
    expect(functionBody('InteractionClient')).toContain('key={`${poolChainId}:${poolIdParam}`}');
  });

  // A write without a chain goes to the wallet's chain, which may not be the checked one.
  it('sends every write on the checked chain', () => {
    const writers = writeHookNames(code);
    expect(writers).toContain('writeOracleUpdate');
    const writes = writers.flatMap((name) => callBodies(`${name}(`));
    expect(writes.length).toBeGreaterThanOrEqual(writers.length);
    expect(writes.filter((body) => !/chainId: (poolData\.chainId|poolChainId)\b/.test(body))).toEqual([]);
  });

  // A wallet prompt can resolve after the view closed, and must not reopen a toast nobody owns.
  it('stops a write follow-up once the view has closed', () => {
    const vault = functionBody('VaultSection');
    const cleanup = callBodies('return () => {').find((body) => body.includes('openToastId')) ?? '';
    expect(vault).toContain(cleanup);
    expect(cleanup).toContain('pendingTransactionToastIdRef.current = null;');
    expect(cleanup).toMatch(/toast\.info\([^)]*\{ id: openToastId[^}]*\}\)/);
    expect(vault).toMatch(/openToastId[^}]*\}\);\s*\}\s*\}\s*\};\s*\}, \[\]\);/);
    const vaultWriteCalls = writeHookNames(vault).flatMap(
      (name) => vault.match(new RegExp(`await ${name}\\(`, 'g')) ?? []
    );
    expect(vaultWriteCalls).toHaveLength(3);
    // Buy, sell and approve each check ownership right before reopening their loading toast.
    expect(vault.match(/if \(pendingTransactionToastIdRef\.current !== \w+\) return;\s*toast\.loading\(/g)).toHaveLength(3);
  });

  it('says a buy waiting on its approval was not sent when the view closes', () => {
    const vault = functionBody('VaultSection');
    expect(vault).toMatch(/const approvalToast = toast\.loading\([^)]*\);\s*approvalToastIdRef\.current = approvalToast;/);
    const cleanup = callBodies('return () => {').find((body) => body.includes('openToastId')) ?? '';
    expect(cleanup).toMatch(/if \(openToastId === approvalToastIdRef\.current\) \{\s*toast\.info\('[^']*buy was sent[^']*', \{ id: openToastId, duration: Infinity/);
    // After the view closed, a rejected or failed buy or sell updates its own toast instead of opening a second one.
    expect(vault.match(/const currentToastId = pendingTransactionToastIdRef\.current \?\? walletToastId \?\? null;/g)).toHaveLength(2);
  });

  // A failed decimals entry must stop the page, or amounts would be scaled by a guessed 18.
  it('refuses to show the pool when the base token decimals read fails', () => {
    expect(code).toMatch(/if \(tokenData\[8\]\?\.status !== 'success'\) \{\s*setError\([^)]*\);\s*setLoading\(false\);\s*return;\s*\}/);
    expect(code).toContain('const baseDecimals = Number(tokenData[8].result);');
    expect(code).not.toMatch(/tokenData\?\.\[8\][^\n]*: 18;/);
  });

  it('never takes the pool chain from the wallet', () => {
    expect(code).not.toMatch(/chain\?\.id\s*\|\|/);
    expect(functionBody('PoolPageContent')).toContain('usePool(poolId, poolChainId, isConnected)');
  });
});
