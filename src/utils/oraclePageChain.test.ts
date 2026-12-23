import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Source checks for the oracle / submitPrice page. Every read, write, receipt wait,
// and client must pin its target chainId rather than falling back to mainnet when disconnected.
const source = readFileSync(
  fileURLToPath(new URL('../app/submitPrice/SubmitPriceClient.tsx', import.meta.url)),
  'utf8'
);
const lines = source.split('\n').map((line, i) => ({
  line: /^\s*\/\//.test(line) ? '' : line,
  at: `SubmitPriceClient.tsx:${i + 1}`,
}));

const ORACLE_CHAIN = /chainId:\s*currentChainId\b/;
const RECEIPT_CHAIN = /chainId:\s*(submittedChainId|deployChainId)\b/;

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

// Extract every contract read object inside useReadContracts({ contracts: [...] })
// regardless of whether each object spans one line or multiple lines.
const extractContractReads = (): { body: string; at: string }[] => {
  const reads: { body: string; at: string }[] = [];
  for (const call of callBodies('useReadContracts({')) {
    const startLine = Number(call.at.split(':')[1]);
    const callLines = call.body.split('\n');
    let inContracts = false;
    let arrayDepth = 0;
    let objDepth = 0;
    let currentObj: string[] = [];
    let objStartLine = startLine;

    for (let idx = 0; idx < callLines.length; idx++) {
      const text = callLines[idx];
      if (!inContracts) {
        if (/\bcontracts\s*:\s*\[/.test(text)) {
          inContracts = true;
          arrayDepth = (text.match(/\[/g) ?? []).length - (text.match(/\]/g) ?? []).length;
        }
        continue;
      }

      if (objDepth === 0) {
        const openBrace = text.indexOf('{');
        if (openBrace !== -1) {
          objStartLine = startLine + idx;
          const slice = text.slice(openBrace);
          objDepth = (slice.match(/\{/g) ?? []).length - (slice.match(/\}/g) ?? []).length;
          currentObj = [slice];
          if (objDepth <= 0) {
            reads.push({ body: currentObj.join('\n'), at: `SubmitPriceClient.tsx:${objStartLine}` });
            currentObj = [];
            objDepth = 0;
          }
        }
      } else {
        currentObj.push(text);
        objDepth += (text.match(/\{/g) ?? []).length - (text.match(/\}/g) ?? []).length;
        if (objDepth <= 0) {
          reads.push({ body: currentObj.join('\n'), at: `SubmitPriceClient.tsx:${objStartLine}` });
          currentObj = [];
          objDepth = 0;
        }
      }

      arrayDepth += (text.match(/\[/g) ?? []).length - (text.match(/\]/g) ?? []).length;
      if (arrayDepth <= 0) break;
    }
  }
  return reads;
};

const missingChain = (calls: { body: string; at: string }[], pattern: RegExp) =>
  calls.filter(({ body }) => !pattern.test(body)).map(({ at }) => at);

describe('oracle page chain and log scanning', () => {
  it('reads every contract on currentChainId (including multiline reads)', () => {
    const reads = extractContractReads();
    // 5 poolData + 1 factoryCachedOracle + 13 karmaData + 3 tokenMetaData + 4 userData
    expect(reads).toHaveLength(26);
    expect(missingChain(reads, ORACLE_CHAIN)).toEqual([]);
  });

  it('writes and creates publicClient on currentChainId', () => {
    const calls = [
      ...callBodies('writeContract({'),
      ...callBodies('writeDeployKarma({'),
      ...callBodies('usePublicClient('),
    ];
    expect(calls).toHaveLength(3);
    expect(missingChain(calls, ORACLE_CHAIN)).toEqual([]);
  });

  it('waits for receipts on the stored submission chain', () => {
    const waits = callBodies('useWaitForTransactionReceipt(');
    expect(waits).toHaveLength(2);
    expect(missingChain(waits, RECEIPT_CHAIN)).toEqual([]);
  });

  it('checks scanFailed before replacing events and avoids earliest-block scans or console calls', () => {
    expect(source).toMatch(/if\s*\(\s*scanFailed\s*\)/);
    expect(source).not.toMatch(/fromBlock:\s*['"]earliest['"]/);
    expect(source).not.toMatch(/\bconsole\.(log|warn|error)\b/);
  });
});
