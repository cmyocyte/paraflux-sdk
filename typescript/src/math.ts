import { WAD, NORM, USDC_SCALE, BPS, MAINTENANCE_MARGIN_BPS } from './constants';
import type { FeeQuote } from './types';

// ─── Conversion helpers ─────────────────────────────────────────────

/** Convert a WAD-scaled bigint to a JavaScript number (float). */
export function wadToNumber(wad: bigint): number {
  return Number(wad) / Number(WAD);
}

/** Convert a JavaScript number (float) to WAD-scaled bigint. */
export function numberToWad(n: number): bigint {
  return BigInt(Math.round(n * 1e18));
}

/** Convert a 6-decimal USDC amount to 18-decimal WAD. */
export function usdcToWad(usdc: bigint): bigint {
  return usdc * USDC_SCALE;
}

/** Convert an 18-decimal WAD amount to 6-decimal USDC (truncates). */
export function wadToUsdc(wad: bigint): bigint {
  return wad / USDC_SCALE;
}

/** Convert a float dollar amount to 6-decimal USDC bigint. */
export function numberToUsdc(n: number): bigint {
  return BigInt(Math.round(n * 1e6));
}

/** Convert a 6-decimal USDC bigint to a float dollar amount. */
export function usdcToNumber(usdc: bigint): number {
  return Number(usdc) / 1e6;
}

// ─── WAD arithmetic ─────────────────────────────────────────────────

/** WAD multiplication: (a * b) / WAD. */
export function mulWad(a: bigint, b: bigint): bigint {
  return (a * b) / WAD;
}

/** WAD division: (a * WAD) / b. */
export function divWad(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new Error('divWad: division by zero');
  return (a * WAD) / b;
}

// ─── Index / price math ─────────────────────────────────────────────

/**
 * Compute the power-2 index from HYPE spot price.
 * index = spot^2 / NORM  (all in WAD arithmetic)
 */
export function computeIndex(hypeSpotWad: bigint): bigint {
  return mulWad(hypeSpotWad, hypeSpotWad) / NORM;
}

/**
 * Compute position notional value.
 * notional = size * index  (WAD)
 */
export function computeNotional(size: bigint, index: bigint): bigint {
  return mulWad(size, index);
}

// ─── P&L computation ────────────────────────────────────────────────

/**
 * Compute unrealized P&L for a position.
 *
 * Long:   pnl = size * (currentIndex - entryIndex) / WAD
 * Short:  pnl = size * (entryIndex - currentIndex) / WAD
 *
 * Returns a signed bigint (negative means loss).
 */
export function computePnL(
  size: bigint,
  entryIndex: bigint,
  currentIndex: bigint,
  isLong: boolean,
): bigint {
  const diff = isLong
    ? currentIndex - entryIndex
    : entryIndex - currentIndex;
  return mulWad(size, diff);
}

// ─── Size from leverage ─────────────────────────────────────────────

/**
 * Compute position size given collateral (USD), leverage, and current index.
 *
 * notional = collateral * leverage
 * size     = notional / index
 */
export function computeSizeFromLeverage(
  usdAmount: number,
  leverage: number,
  currentIndex: bigint,
): bigint {
  const notionalWad = numberToWad(usdAmount * leverage);
  return divWad(notionalWad, currentIndex);
}

// ─── Fee estimation ─────────────────────────────────────────────────

/**
 * Estimate trading fees for a given notional.
 *
 * effectiveFee = tradingFee + impactCoeff * notional / totalAssets
 * baseFee      = notional * tradingFee
 * impactFee    = notional * (impactCoeff * notional / totalAssets)
 * totalFee     = baseFee + impactFee
 */
export function estimateFee(
  notional: bigint,
  poolTvlWad: bigint,
  tradingFeeWad: bigint,
  impactCoeff: bigint,
): FeeQuote {
  const baseFee = mulWad(notional, tradingFeeWad);

  let impactFee = 0n;
  if (poolTvlWad > 0n) {
    const impactRate = mulWad(impactCoeff, divWad(notional, poolTvlWad));
    impactFee = mulWad(notional, impactRate);
  }

  const totalFee = baseFee + impactFee;
  const effectiveBps = notional > 0n
    ? Number((totalFee * BPS) / notional)
    : 0;

  return {
    notional,
    baseFee,
    impactFee,
    totalFee,
    effectiveBps,
  };
}

// ─── Health ratio ───────────────────────────────────────────────────

/**
 * Compute the health ratio for a position.
 *
 * equity      = collateral + pnl - fundingOwed
 * maintenance = notional * MAINTENANCE_MARGIN_BPS / BPS
 * health      = equity / maintenance
 *
 * Returns a float. Values > 1 mean healthy; <= 1 mean liquidatable.
 */
export function computeHealth(
  collateral: bigint,
  pnl: bigint,
  fundingOwed: bigint,
  notional: bigint,
): number {
  const equity = collateral + pnl - fundingOwed;
  const maintenance = (notional * MAINTENANCE_MARGIN_BPS) / BPS;
  if (maintenance === 0n) return Infinity;
  return Number(equity) / Number(maintenance);
}

// ─── Funding forecast ──────────────────────────────────────────────

/**
 * Forecast the annualised funding rate for a given trade size.
 *
 * Simulates the impact of adding `additionalSize` to `currentOI` on
 * one side, then computes what the funding rate would be using the
 * protocol's formula.
 *
 * Returns the annualised rate as a float (e.g. 0.10 = 10%).
 */
export function forecastFundingRate(
  currentLongOI: bigint,
  currentShortOI: bigint,
  additionalSize: bigint,
  isLong: boolean,
  baseVolatility: bigint,
  skewSensitivity: bigint,
): number {
  const SECONDS_PER_YEAR = 31_557_600n;

  const newLongOI = isLong ? currentLongOI + additionalSize : currentLongOI;
  const newShortOI = isLong ? currentShortOI : currentShortOI + additionalSize;

  const totalOI = newLongOI + newShortOI;
  if (totalOI === 0n) return 0;

  // skewFraction = (longOI - shortOI) / totalOI in WAD
  const skewWad = ((newLongOI - newShortOI) * WAD) / totalOI;

  // fundingRate_per_sec = baseVol^2 / WAD + skewSens * skew / WAD
  // (simplified — actual on-chain is more nuanced but this gives a reasonable estimate)
  const baseComponent = (baseVolatility * baseVolatility) / WAD;
  const skewComponent = (skewSensitivity * (skewWad > 0n ? skewWad : -skewWad)) / WAD;

  const ratePerSec = baseComponent + skewComponent;
  const annualRate = ratePerSec * SECONDS_PER_YEAR;

  return Number(annualRate) / Number(WAD);
}

// ─── Volatility helpers ──────────────────────────────────────────────

/** Convert WAD-scaled annualized variance to annualized vol as a float.
 *  vol = sqrt(variance). E.g. variance 0.64e18 (64%) → vol 0.8 (80%). */
export function varianceToVol(varianceWad: bigint): number {
  return Math.sqrt(wadToNumber(varianceWad));
}

/** Convert an annualized vol (float) to WAD-scaled variance.
 *  variance = vol^2. E.g. vol 0.8 (80%) → variance 0.64e18. */
export function volToVariance(vol: number): bigint {
  return numberToWad(vol * vol);
}

// ─── Power Perp Greeks (p=2 closed-form) ─────────────────────────────
//
// For p=2 power perps (payoff = S²/NORM), all Greeks have clean solutions.
// These are exact — no approximation, no Black-Scholes, no simulation.
// Gamma is CONSTANT (unique to p=2), making risk management trivial.

const NORM_NUM = Number(NORM); // 100
const SECONDS_PER_DAY = 86400;
const DAYS_PER_YEAR = 365.25;

/**
 * Delta: ∂V/∂S = 2 × size × S / NORM
 * Sensitivity of position value to a $1 change in spot.
 * For p=2, delta is linear in spot (increases as price rises).
 */
export function computeDelta(sizeWad: bigint, spotWad: bigint): number {
  const size = wadToNumber(sizeWad);
  const spot = wadToNumber(spotWad);
  return (2 * size * spot) / NORM_NUM;
}

/**
 * Gamma: ∂²V/∂S² = 2 × size / NORM
 * Second derivative — measures how delta changes per $1 spot move.
 * CONSTANT for p=2 (does not depend on spot price).
 * This is the key advantage of power perps: gamma is predictable.
 */
export function computeGamma(sizeWad: bigint): number {
  return (2 * wadToNumber(sizeWad)) / NORM_NUM;
}

/**
 * Dollar Gamma: gamma × S² / 200
 * Dollar P&L from a 1% spot move (long position).
 * More intuitive than raw gamma for risk sizing.
 */
export function computeDollarGamma(sizeWad: bigint, spotWad: bigint): number {
  const gamma = computeGamma(sizeWad);
  const spot = wadToNumber(spotWad);
  return gamma * spot * spot / 200; // spot² / 200 = (1% move)² / 2 × gamma × notional
}

/**
 * Vega: sensitivity of daily funding cost to a 1% change in implied vol.
 * For power perps, funding = σ² × notional / 365.
 * ∂(funding)/∂σ = 2σ × notional / 365 per day.
 * Returned as daily dollar vega per 1% vol change.
 */
export function computeVega(notionalUsd: number, sigma: number): number {
  // d(daily_funding)/d(sigma) = 2 * sigma * notional / 365
  // Per 1% vol change (0.01 in sigma): vega * 0.01
  return (2 * sigma * notionalUsd / DAYS_PER_YEAR) * 0.01;
}

/**
 * Theta: daily funding cost/income.
 * Longs PAY σ² × notional / 365 per day.
 * Shorts RECEIVE the same amount.
 * Returned as daily USD.
 */
export function computeTheta(notionalUsd: number, sigma: number, isLong: boolean): number {
  const dailyFunding = sigma * sigma * notionalUsd / DAYS_PER_YEAR;
  return isLong ? -dailyFunding : dailyFunding;
}

/**
 * Compute all Greeks for a position in one call.
 * Returns human-readable values (not WAD).
 */
export function computeAllGreeks(
  sizeWad: bigint,
  spotWad: bigint,
  sigma: number,
  isLong: boolean,
): {
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
  dollarGamma: number;
  notional: number;
} {
  const index = computeIndex(spotWad);
  const notional = wadToNumber(computeNotional(sizeWad, index));
  const sign = isLong ? 1 : -1;

  return {
    delta: sign * computeDelta(sizeWad, spotWad),
    gamma: sign * computeGamma(sizeWad),
    vega: sign * computeVega(notional, sigma),
    theta: computeTheta(notional, sigma, isLong),
    dollarGamma: sign * computeDollarGamma(sizeWad, spotWad),
    notional,
  };
}

// ─── Vol Arb Toolkit ──────────────────────────────────────────────────
//
// Tools for volatility risk premium (VRP) harvesting — the core institutional
// use case for power perps and variance swaps.

/**
 * Breakeven realized vol for a short vol position.
 * The vol at which P&L = 0 after funding income and hedge costs.
 *
 * Short vol earns: σ²_implied × notional / 365 per day (funding)
 * Short vol pays: σ²_realized × notional / 365 per day (gamma drag)
 * Hedge cost: hedgeCostBps × notional / 10000 per day
 *
 * Breakeven: σ²_realized = σ²_implied - hedgeCost_daily × 365
 */
export function computeBreakevenVol(
  impliedVol: number,
  hedgeCostBps: number,
): number {
  const impliedVar = impliedVol * impliedVol;
  const dailyHedgeCost = hedgeCostBps / 10000;
  const annualHedgeCost = dailyHedgeCost * DAYS_PER_YEAR;
  const breakevenVar = impliedVar - annualHedgeCost;
  return breakevenVar > 0 ? Math.sqrt(breakevenVar) : 0;
}

/**
 * Kelly criterion fraction for VRP harvesting.
 * Optimal position size as a fraction of capital.
 *
 * Kelly fraction = E[VRP] / Var[VRP]
 * where VRP = implied_var - realized_var
 *
 * Capped at maxLeverage for risk management.
 */
export function computeKellyFraction(
  vrp: number,           // expected vol risk premium (e.g. 0.05 = 5%)
  vrpStdDev: number,     // historical VRP standard deviation
  maxLeverage: number = 3,
): number {
  if (vrpStdDev <= 0) return 0;
  const kelly = vrp / (vrpStdDev * vrpStdDev);
  // Half-Kelly is standard practice for conservative sizing
  const halfKelly = kelly / 2;
  return Math.max(0, Math.min(halfKelly, maxLeverage));
}

/**
 * Expected P&L from a variance swap or vol position over a holding period.
 *
 * @param notional    Position notional in USD
 * @param impliedVar  Implied variance (σ²_implied, float)
 * @param expectedRealizedVar  Expected realized variance (σ²_realized, float)
 * @param holdingDays Number of days to hold
 * @returns Expected P&L and breakeven realized variance
 */
export function computeExpectedVolPnL(
  notional: number,
  impliedVar: number,
  expectedRealizedVar: number,
  holdingDays: number,
): { expectedPnL: number; breakeven: number; dailyPnL: number } {
  // Long variance swap: profits when realized > implied
  // Short: profits when realized < implied
  const varianceDiff = expectedRealizedVar - impliedVar;
  const fractionOfYear = holdingDays / DAYS_PER_YEAR;
  const expectedPnL = notional * varianceDiff * fractionOfYear;
  const dailyPnL = expectedPnL / holdingDays;

  return {
    expectedPnL,
    breakeven: impliedVar,
    dailyPnL,
  };
}

/**
 * Compute Pearson correlation between two number arrays.
 * Used for cross-asset vol correlation.
 */
export function computeCorrelation(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 3) return 0;

  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0;
  for (let i = 0; i < n; i++) {
    sumX += x[i];
    sumY += y[i];
    sumXY += x[i] * y[i];
    sumX2 += x[i] * x[i];
    sumY2 += y[i] * y[i];
  }

  const denom = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
  if (denom === 0) return 0;
  return (n * sumXY - sumX * sumY) / denom;
}
