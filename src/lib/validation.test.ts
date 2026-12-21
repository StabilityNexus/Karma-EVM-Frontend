import { afterAll, describe, expect, it } from 'vitest';
import { parseUnits } from 'viem';
import {
  stopRateLimitCleanup,
  validateAmount,
  validateTransactionInput,
  ValidationError,
} from '@/lib/validation';

afterAll(() => {
  stopRateLimitCleanup();
});

const input = {
  poolId: `0x${'1'.repeat(40)}`,
  chainId: 11155111,
  userAddress: `0x${'2'.repeat(40)}`,
};

describe('validateTransactionInput', () => {
  it('limits the amount to the base token decimals', () => {
    expect(() => validateTransactionInput({ ...input, amount: '0.0000001', decimals: 6 }))
      .toThrow('Amount cannot have more than 6 decimal places');
    expect(validateTransactionInput({ ...input, amount: '0.000001', decimals: 6 }).amount).toBe(
      '0.000001'
    );
  });
});

describe('validateAmount', () => {
  it('rejects scientific notation inputs before parseUnits', () => {
    for (const value of ['1e-5', '1e5', '2.5E-3']) {
      expect(() => validateAmount(value, 18)).toThrowError(ValidationError);
      expect(() => validateAmount(value, 18)).toThrow('Amount must be a valid number');
      expect(() => parseUnits(value, 18)).toThrow();
    }
  });

  it('rejects hexadecimal inputs before parseUnits', () => {
    for (const value of ['0x10', '0X10', '0xff']) {
      expect(() => validateAmount(value, 18)).toThrowError(ValidationError);
      expect(() => validateAmount(value, 18)).toThrow('Amount must be a valid number');
      expect(() => parseUnits(value, 18)).toThrow();
    }
  });

  it('rejects inputs exceeding 18 decimal places', () => {
    const overPrecision = '1.1234567890123456789'; // 19 decimals
    expect(() => validateAmount(overPrecision, 18)).toThrowError(ValidationError);
    expect(() => validateAmount(overPrecision, 18)).toThrow(
      'Amount cannot have more than 18 decimal places'
    );
  });

  it('rejects empty, non-positive, and malformed numeric strings', () => {
    for (const value of ['', '   ', '.', '1.', '.5', '-1', 'Infinity', 'NaN']) {
      expect(() => validateAmount(value, 18)).toThrowError(ValidationError);
    }
    for (const zero of ['0', '0.0', '00.000']) {
      expect(() => validateAmount(zero, 18)).toThrowError(ValidationError);
      expect(() => validateAmount(zero, 18)).toThrow('Amount must be positive');
    }
  });

  it('accepts and trims valid amounts up to 18 decimals for parseUnits', () => {
    expect(validateAmount('  1.5  ', 18)).toBe('1.5');
    expect(parseUnits(validateAmount('  1.5  ', 18), 18)).toBe(BigInt('1500000000000000000'));

    const maxPrecision = '1.123456789012345678'; // 18 decimals
    const validated = validateAmount(maxPrecision, 18);
    expect(validated).toBe(maxPrecision);
    expect(parseUnits(validated, 18)).toBe(BigInt('1123456789012345678'));
  });
});
