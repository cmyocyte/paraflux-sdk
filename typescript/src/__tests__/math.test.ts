import { describe, it, expect } from 'vitest';
import {
  wadToNumber,
  numberToWad,
  usdcToWad,
  wadToUsdc,
  numberToUsdc,
  usdcToNumber,
  mulWad,
  divWad,
  computeIndex,
  computeNotional,
  computePnL,
  computeSizeFromLeverage,
  estimateFee,
  computeHealth,
} from '../math';

const WAD = 10n ** 18n;

describe('Scale conversions', () => {
  it('wadToNumber converts WAD to float', () => {
    expect(wadToNumber(WAD)).toBe(1.0);
    expect(wadToNumber(20n * WAD)).toBe(20.0);
    expect(wadToNumber(WAD / 2n)).toBeCloseTo(0.5, 10);
  });

  it('numberToWad converts float to WAD', () => {
    expect(numberToWad(1.0)).toBe(WAD);
    expect(numberToWad(20.0)).toBe(20n * WAD);
  });

  it('usdcToWad scales 6-dec to 18-dec', () => {
    expect(usdcToWad(1_000_000n)).toBe(WAD);
    expect(usdcToWad(100_000_000n)).toBe(100n * WAD);
  });

  it('wadToUsdc scales 18-dec to 6-dec', () => {
    expect(wadToUsdc(WAD)).toBe(1_000_000n);
    expect(wadToUsdc(100n * WAD)).toBe(100_000_000n);
  });

  it('numberToUsdc converts float to 6-dec', () => {
    expect(numberToUsdc(100.0)).toBe(100_000_000n);
    expect(numberToUsdc(0.5)).toBe(500_000n);
  });

  it('usdcToNumber converts 6-dec to float', () => {
    expect(usdcToNumber(1_000_000n)).toBe(1.0);
    expect(usdcToNumber(100_000_000n)).toBe(100.0);
  });

  it('round-trips preserve value', () => {
    expect(wadToUsdc(usdcToWad(12_345_678n))).toBe(12_345_678n);
  });
});

describe('WAD arithmetic', () => {
  it('mulWad multiplies two WAD values', () => {
    expect(mulWad(2n * WAD, 3n * WAD)).toBe(6n * WAD);
    expect(mulWad(WAD / 2n, 4n * WAD)).toBe(2n * WAD);
  });

  it('divWad divides two WAD values', () => {
    expect(divWad(6n * WAD, 3n * WAD)).toBe(2n * WAD);
    expect(divWad(WAD, 2n * WAD)).toBe(WAD / 2n);
  });

  it('divWad throws on zero', () => {
    expect(() => divWad(WAD, 0n)).toThrow('division by zero');
  });
});

describe('Index / price math', () => {
  it('computeIndex: HYPE=$20 -> index=4', () => {
    const spot = 20n * WAD;
    const index = computeIndex(spot);
    expect(index).toBe(4n * WAD);
  });

  it('computeIndex: HYPE=$10 -> index=1', () => {
    expect(computeIndex(10n * WAD)).toBe(WAD);
  });

  it('computeIndex: HYPE=$30 -> index=9', () => {
    expect(computeIndex(30n * WAD)).toBe(9n * WAD);
  });

  it('computeNotional = size * index', () => {
    expect(computeNotional(WAD, 4n * WAD)).toBe(4n * WAD);
    expect(computeNotional(2n * WAD, 4n * WAD)).toBe(8n * WAD);
  });
});

describe('P&L computation', () => {
  it('long profits when index rises', () => {
    const pnl = computePnL(WAD, 4n * WAD, 5n * WAD, true);
    expect(pnl).toBe(WAD); // +1
  });

  it('long loses when index drops', () => {
    const pnl = computePnL(WAD, 4n * WAD, 3n * WAD, true);
    expect(pnl).toBe(-WAD); // -1
  });

  it('short profits when index drops', () => {
    const pnl = computePnL(WAD, 4n * WAD, 3n * WAD, false);
    expect(pnl).toBe(WAD); // +1
  });

  it('short loses when index rises', () => {
    const pnl = computePnL(WAD, 4n * WAD, 5n * WAD, false);
    expect(pnl).toBe(-WAD); // -1
  });

  it('zero change means zero PnL', () => {
    expect(computePnL(WAD, 4n * WAD, 4n * WAD, true)).toBe(0n);
    expect(computePnL(WAD, 4n * WAD, 4n * WAD, false)).toBe(0n);
  });
});

describe('Size from leverage', () => {
  it('computes correct size for 2x at $500 collateral', () => {
    const currentIndex = 4n * WAD; // HYPE=$20
    const size = computeSizeFromLeverage(500, 2, currentIndex);
    // notional = 500 * 2 = 1000 USD
    // size = notional / index = 1000 / 4 = 250
    expect(wadToNumber(size)).toBeCloseTo(250, 0);
  });

  it('higher leverage = more size', () => {
    const index = 4n * WAD;
    const size1x = computeSizeFromLeverage(1000, 1, index);
    const size3x = computeSizeFromLeverage(1000, 3, index);
    expect(size3x > size1x).toBe(true);
    expect(wadToNumber(size3x)).toBeCloseTo(wadToNumber(size1x) * 3, 0);
  });
});

describe('Fee estimation', () => {
  const tradingFee = 7n * WAD / 10000n; // 7 bps
  const impactCoeff = 3n * WAD / 10n;   // 0.3

  it('baseFee = notional * tradingFee', () => {
    const notional = 1000n * WAD;
    const poolTvl = 100000n * WAD;
    const fee = estimateFee(notional, poolTvl, tradingFee, impactCoeff);
    expect(fee.baseFee).toBe(mulWad(notional, tradingFee));
  });

  it('impact fee increases with notional/tvl ratio', () => {
    const poolTvl = 100000n * WAD;
    const smallFee = estimateFee(100n * WAD, poolTvl, tradingFee, impactCoeff);
    const bigFee = estimateFee(10000n * WAD, poolTvl, tradingFee, impactCoeff);
    // Impact fee is quadratic in size, so much bigger for large trades
    expect(bigFee.impactFee > smallFee.impactFee * 100n).toBe(true);
  });

  it('totalFee = baseFee + impactFee', () => {
    const fee = estimateFee(1000n * WAD, 100000n * WAD, tradingFee, impactCoeff);
    expect(fee.totalFee).toBe(fee.baseFee + fee.impactFee);
  });

  it('effectiveBps is reasonable', () => {
    const fee = estimateFee(1000n * WAD, 100000n * WAD, tradingFee, impactCoeff);
    expect(fee.effectiveBps).toBeGreaterThan(7); // At least base fee
    expect(fee.effectiveBps).toBeLessThan(100);  // But not crazy
  });

  it('zero pool TVL gives zero impact fee', () => {
    const fee = estimateFee(1000n * WAD, 0n, tradingFee, impactCoeff);
    expect(fee.impactFee).toBe(0n);
  });
});

describe('Health ratio', () => {
  it('fully collateralized position is healthy', () => {
    const health = computeHealth(
      1000n * WAD,  // collateral
      0n,           // pnl
      0n,           // funding
      4000n * WAD,  // notional
    );
    // equity/maintenance = 1000 / (4000 * 0.15) = 1000 / 600 = 1.667
    expect(health).toBeCloseTo(1.667, 1);
  });

  it('large loss reduces health', () => {
    const health = computeHealth(
      1000n * WAD,    // collateral
      -500n * WAD,    // 50% loss
      0n,
      4000n * WAD,
    );
    // equity = 500, maintenance = 600
    expect(health).toBeCloseTo(0.833, 1);
    expect(health).toBeLessThan(1); // unhealthy!
  });

  it('funding reduces health', () => {
    const healthNoFunding = computeHealth(1000n * WAD, 0n, 0n, 4000n * WAD);
    const healthWithFunding = computeHealth(1000n * WAD, 0n, 200n * WAD, 4000n * WAD);
    expect(healthWithFunding).toBeLessThan(healthNoFunding);
  });
});

describe('Error handling', () => {
  it('ParaFluxError has code property', async () => {
    const { ParaFluxError } = await import('../errors');
    const err = new ParaFluxError('test', 'TEST_CODE');
    expect(err.code).toBe('TEST_CODE');
    expect(err.message).toBe('test');
    expect(err.name).toBe('ParaFluxError');
  });

  it('parseContractError maps known errors', async () => {
    const { parseContractError } = await import('../errors');
    const err = parseContractError(new Error('SlippageExceeded'));
    expect(err.code).toBe('SLIPPAGE_EXCEEDED');
  });

  it('parseContractError returns UNKNOWN for unrecognized errors', async () => {
    const { parseContractError } = await import('../errors');
    const err = parseContractError(new Error('SomethingWeird'));
    expect(err.code).toBe('UNKNOWN');
  });
});

describe('varianceToVol / volToVariance', () => {
  it('converts 80% vol variance correctly', async () => {
    const { varianceToVol } = await import('../math');
    // 80% vol → variance = 0.64 → 0.64e18 WAD
    const variance = 640000000000000000n; // 0.64e18
    expect(varianceToVol(variance)).toBeCloseTo(0.8, 4);
  });

  it('converts 100% vol variance correctly', async () => {
    const { varianceToVol } = await import('../math');
    const variance = 1000000000000000000n; // 1.0e18
    expect(varianceToVol(variance)).toBeCloseTo(1.0, 4);
  });

  it('returns 0 for zero variance', async () => {
    const { varianceToVol } = await import('../math');
    expect(varianceToVol(0n)).toBe(0);
  });

  it('converts vol to variance correctly', async () => {
    const { volToVariance } = await import('../math');
    // 80% vol → variance = 0.64e18
    const variance = volToVariance(0.8);
    expect(Number(variance)).toBeCloseTo(640000000000000000, -12);
  });

  it('round-trips variance → vol → variance', async () => {
    const { varianceToVol, volToVariance } = await import('../math');
    const original = 490000000000000000n; // 0.49e18 = 70% vol
    const vol = varianceToVol(original);
    const roundTripped = volToVariance(vol);
    expect(Number(roundTripped)).toBeCloseTo(Number(original), -12);
  });
});

describe('Power Perp Greeks (p=2)', () => {
  it('computes delta correctly', async () => {
    const { computeDelta, numberToWad } = await import('../math');
    // size=1 WAD, spot=$20 → delta = 2 × 1 × 20 / 100 = 0.4
    const delta = computeDelta(numberToWad(1), numberToWad(20));
    expect(delta).toBeCloseTo(0.4, 4);
  });

  it('computes gamma as constant (independent of spot)', async () => {
    const { computeGamma, numberToWad } = await import('../math');
    // size=1 WAD → gamma = 2 × 1 / 100 = 0.02
    const gamma = computeGamma(numberToWad(1));
    expect(gamma).toBeCloseTo(0.02, 6);
  });

  it('computes theta for longs (negative — they pay)', async () => {
    const { computeTheta } = await import('../math');
    // $10,000 notional, 80% vol, long → daily cost = 0.64 × 10000 / 365.25 = $17.52
    const theta = computeTheta(10000, 0.8, true);
    expect(theta).toBeCloseTo(-17.52, 0);
  });

  it('computes theta for shorts (positive — they earn)', async () => {
    const { computeTheta } = await import('../math');
    const theta = computeTheta(10000, 0.8, false);
    expect(theta).toBeCloseTo(17.52, 0);
  });

  it('computes dollar gamma', async () => {
    const { computeDollarGamma, numberToWad } = await import('../math');
    // size=1 WAD, spot=$30 → dollarGamma = (2/100) × 30² / 200 = 0.09
    const dg = computeDollarGamma(numberToWad(1), numberToWad(30));
    expect(dg).toBeCloseTo(0.09, 4);
  });

  it('computeAllGreeks returns complete set', async () => {
    const { computeAllGreeks, numberToWad } = await import('../math');
    const greeks = computeAllGreeks(numberToWad(1), numberToWad(25), 0.8, true);
    expect(greeks.delta).toBeGreaterThan(0);  // long → positive delta
    expect(greeks.gamma).toBeGreaterThan(0);
    expect(greeks.theta).toBeLessThan(0);     // long → pays funding
    expect(greeks.notional).toBeGreaterThan(0);
  });

  it('short Greeks have flipped signs', async () => {
    const { computeAllGreeks, numberToWad } = await import('../math');
    const longGreeks = computeAllGreeks(numberToWad(1), numberToWad(25), 0.8, true);
    const shortGreeks = computeAllGreeks(numberToWad(1), numberToWad(25), 0.8, false);
    expect(shortGreeks.delta).toBeCloseTo(-longGreeks.delta, 4);
    expect(shortGreeks.theta).toBeCloseTo(-longGreeks.theta, 4);
  });
});

describe('Vol Arb Toolkit', () => {
  it('computes breakeven vol', async () => {
    const { computeBreakevenVol } = await import('../math');
    // 80% implied vol, 10bps daily hedge cost
    const be = computeBreakevenVol(0.8, 10);
    expect(be).toBeGreaterThan(0);
    expect(be).toBeLessThan(0.8); // breakeven must be below implied
  });

  it('computes Kelly fraction', async () => {
    const { computeKellyFraction } = await import('../math');
    // 5% VRP, 10% VRP std dev → Kelly = 0.05 / 0.01 = 5, half-Kelly = 2.5
    const kelly = computeKellyFraction(0.05, 0.1, 3);
    expect(kelly).toBeGreaterThan(0);
    expect(kelly).toBeLessThanOrEqual(3); // capped at maxLeverage
  });

  it('Kelly returns 0 for negative VRP', async () => {
    const { computeKellyFraction } = await import('../math');
    const kelly = computeKellyFraction(-0.05, 0.1, 3);
    expect(kelly).toBe(0);
  });

  it('computes expected vol PnL', async () => {
    const { computeExpectedVolPnL } = await import('../math');
    // $100K notional, implied var 0.64, expected realized var 0.49, 30 days
    const result = computeExpectedVolPnL(100000, 0.64, 0.49, 30);
    expect(result.expectedPnL).toBeLessThan(0); // realized < implied → short profits, long loses
    expect(result.breakeven).toBe(0.64);
  });

  it('computes correlation', async () => {
    const { computeCorrelation } = await import('../math');
    const x = [1, 2, 3, 4, 5];
    const y = [2, 4, 6, 8, 10]; // perfectly correlated
    expect(computeCorrelation(x, y)).toBeCloseTo(1.0, 4);

    const z = [10, 8, 6, 4, 2]; // perfectly anti-correlated
    expect(computeCorrelation(x, z)).toBeCloseTo(-1.0, 4);
  });
});
