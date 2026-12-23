import { describe, expect, it } from 'vitest';
import { validateAmount, validateTransactionInput } from './validation';

const input = {
  poolId: `0x${'1'.repeat(40)}`,
  chainId: 11155111,
  userAddress: `0x${'2'.repeat(40)}`,
};

describe('validateTransactionInput', () => {
  it('limits the amount to the base token decimals', () => {
    expect(() => validateTransactionInput({ ...input, amount: '0.0000001', decimals: 6 }))
      .toThrow('Amount cannot have more than 6 decimal places');
    expect(validateTransactionInput({ ...input, amount: '0.000001', decimals: 6 }).amount).toBe('0.000001');
  });
});

describe('validateAmount', () => {
  it('rejects scientific notation, hex strings, zero, and >18 decimal places', () => {
    expect(() => validateAmount('1e-5', 18)).toThrow('Amount must be a valid number');
    expect(() => validateAmount('0x10', 18)).toThrow('Amount must be a valid number');
    expect(() => validateAmount('0', 18)).toThrow('Amount must be positive');
    expect(() => validateAmount('1.1234567890123456789', 18)).toThrow(
      'Amount cannot have more than 18 decimal places'
    );
  });

  it('trims and accepts valid decimal amounts up to 18 decimals', () => {
    expect(validateAmount(' 1.5 ', 18)).toBe('1.5');
    expect(validateAmount('0.000000000000000001', 18)).toBe('0.000000000000000001');
  });
});
