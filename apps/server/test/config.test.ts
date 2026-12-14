import { describe, expect, it } from 'vitest';
import { config, costUsd, priceFor } from '../src/config.ts';

describe('priceFor', () => {
  const cfg = {
    ...config,
    model: 'gw/cheap',
    fallbackModels: ['gw/strong', 'gw/other'],
    price: { input: 0.1, cachedInput: 0.01, output: 0.5 },
    fallbackPrices: [{ input: 2, cachedInput: 0.2, output: 10 }],
  };

  it('prices the primary and each fallback at its own rates', () => {
    expect(priceFor('gw/cheap', cfg)).toEqual(cfg.price);
    expect(priceFor('gw/strong', cfg)).toEqual({ input: 2, cachedInput: 0.2, output: 10 });
  });

  it('returns zero for a model without a price', () => {
    expect(priceFor('gw/other', cfg)).toEqual({ input: 0, cachedInput: 0, output: 0 });
  });

  it('charges cached input at the cached rate', () => {
    expect(costUsd({ input: 1_000_000, cached: 400_000, output: 100_000 }, priceFor('gw/strong', cfg))).toBeCloseTo(0.6 * 2 + 0.4 * 0.2 + 0.1 * 10);
  });
});
