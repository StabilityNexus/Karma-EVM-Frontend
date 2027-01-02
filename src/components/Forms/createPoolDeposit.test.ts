import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Source checks for the Create Pool form. The repo has no DOM test setup.
const source = readFileSync(fileURLToPath(new URL("./CreateKarmaPool.tsx", import.meta.url)), "utf8");

describe("Create Pool deposit", () => {
  it("rejects a deposit of 0 on the first step", () => {
    expect(source).toMatch(/initialDeposit <= 0\) \{\s*newErrors\.initialDeposit = /);
  });

  it("checks the deposit before the first transaction", () => {
    const check = source.indexOf("parseInitialDeposit(formData.initialDeposit, baseDecimals)");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(source.indexOf("sendSetupTx("));
  });

  it("writes createPool with the ABI that decodes the pool's revert", () => {
    expect(source).toMatch(/abi: CreatePoolABI,\s*functionName: "createPool"/);
  });
});
