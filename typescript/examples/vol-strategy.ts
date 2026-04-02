/**
 * Vol Regime Trading Bot
 *
 * Trades based on on-chain volatility signals from the ImpliedVolOracle:
 *
 *   1. Vol-of-vol regime detection: high VoV → reduce exposure (regime transition)
 *   2. Vol risk premium: positive VRP → short vol (earn premium); negative → long vol
 *   3. Forward variance: contango → expect vol increase; backwardation → expect decrease
 *
 * This is the first trading bot in DeFi that uses on-chain realized variance
 * as its primary signal — not price, not funding, but volatility itself.
 *
 * Config (environment variables):
 *   RPC_URL           — HyperEVM JSON-RPC endpoint
 *   PRIVATE_KEY       — Hex-encoded private key (0x…)
 *   CHAIN_ID          — 998 (testnet) or 999 (mainnet)
 *   VOL_ASSET         — Asset to monitor vol for (default: HYPE)
 *   POSITION_USD      — Collateral per trade in USD (default: 1000)
 *   LEVERAGE          — Leverage multiplier (default: 2)
 *   VOV_THRESHOLD     — Vol-of-vol regime threshold (default: 0.5 = 50%)
 *   VRP_THRESHOLD     — Min VRP to trade on (default: 0.05 = 5%)
 *   POLL_INTERVAL     — Polling interval in seconds (default: 60)
 *   DRY_RUN           — Log signals without executing (default: true)
 */

import { ParaFluxClient, math, type VolAsset, type VolSurface } from '../src/index';

// ─── Config ────────────────────────────────────────────────────────

const RPC_URL = process.env.RPC_URL || 'https://rpc.hyperliquid.xyz/evm';
const PRIVATE_KEY = process.env.PRIVATE_KEY as `0x${string}` | undefined;
const CHAIN_ID = Number(process.env.CHAIN_ID || '999') as 998 | 999;
const VOL_ASSET = (process.env.VOL_ASSET || 'HYPE') as VolAsset;
const POSITION_USD = Number(process.env.POSITION_USD || '1000');
const LEVERAGE = Number(process.env.LEVERAGE || '2');
const VOV_THRESHOLD = Number(process.env.VOV_THRESHOLD || '0.5');
const VRP_THRESHOLD = Number(process.env.VRP_THRESHOLD || '0.05');
const POLL_INTERVAL = Number(process.env.POLL_INTERVAL || '60') * 1000;
const DRY_RUN = process.env.DRY_RUN !== 'false';

// ─── State ─────────────────────────────────────────────────────────

type Signal = 'SHORT_VOL' | 'LONG_VOL' | 'NEUTRAL' | 'REGIME_CAUTION';
let currentPosition: 'LONG' | 'SHORT' | null = null;
let tickCount = 0;

// ─── Signal generation ─────────────────────────────────────────────

function computeSignal(surface: VolSurface): { signal: Signal; reason: string } {
  const vov = math.varianceToVol(surface.termStructure.volOfVol);
  const vrp = surface.volRiskPremium;
  const realVol = surface.realizedVol1d;
  const fwdVar = surface.forwardVariance;
  const var1d = surface.termStructure.var1d;

  // 1. Regime caution: high vol-of-vol means variance is unstable
  if (vov > VOV_THRESHOLD) {
    return {
      signal: 'REGIME_CAUTION',
      reason: `Vol-of-vol ${(vov * 100).toFixed(1)}% > ${(VOV_THRESHOLD * 100).toFixed(0)}% threshold — regime transition`,
    };
  }

  // 2. Positive VRP: implied > realized → short vol (earn the premium)
  if (vrp > VRP_THRESHOLD) {
    return {
      signal: 'SHORT_VOL',
      reason: `VRP +${(vrp * 100).toFixed(1)}% (implied ${(surface.impliedVol * 100).toFixed(1)}% > realized ${(realVol * 100).toFixed(1)}%)`,
    };
  }

  // 3. Negative VRP: realized > implied → long vol (vol is cheap)
  if (vrp < -VRP_THRESHOLD) {
    return {
      signal: 'LONG_VOL',
      reason: `VRP ${(vrp * 100).toFixed(1)}% (realized ${(realVol * 100).toFixed(1)}% > implied ${(surface.impliedVol * 100).toFixed(1)}%)`,
    };
  }

  // 4. Forward variance signal (secondary)
  if (fwdVar > 0n && fwdVar > var1d * 12n / 10n) {
    return {
      signal: 'LONG_VOL',
      reason: `Forward variance contango — market expects vol increase`,
    };
  }

  return { signal: 'NEUTRAL', reason: 'No actionable signal' };
}

// ─── Main loop ─────────────────────────────────────────────────────

async function tick(client: ParaFluxClient) {
  tickCount++;
  const ts = new Date().toISOString();

  try {
    const surface = await client.getVolSurface(VOL_ASSET);
    const { signal, reason } = computeSignal(surface);

    const realVol = (surface.realizedVol1d * 100).toFixed(1);
    const implVol = (surface.impliedVol * 100).toFixed(1);
    const vov = (math.varianceToVol(surface.termStructure.volOfVol) * 100).toFixed(1);
    const vrp = (surface.volRiskPremium * 100).toFixed(1);

    console.log(`[${ts}] ${VOL_ASSET} | realVol=${realVol}% implVol=${implVol}% VoV=${vov}% VRP=${vrp}% | ${signal}: ${reason}`);

    // Execute based on signal
    if (signal === 'REGIME_CAUTION' && currentPosition) {
      console.log(`  → Closing ${currentPosition} position (regime caution)`);
      if (!DRY_RUN) {
        await client.closePosition(currentPosition === 'LONG');
      }
      currentPosition = null;
    } else if (signal === 'SHORT_VOL' && currentPosition !== 'SHORT') {
      if (currentPosition === 'LONG') {
        console.log('  → Closing LONG before opening SHORT');
        if (!DRY_RUN) await client.closePosition(true);
      }
      console.log(`  → Opening SHORT (selling vol) — $${POSITION_USD} at ${LEVERAGE}x`);
      if (!DRY_RUN) {
        await client.openPosition({ isLong: false, usdAmount: POSITION_USD, leverage: LEVERAGE });
      }
      currentPosition = 'SHORT';
    } else if (signal === 'LONG_VOL' && currentPosition !== 'LONG') {
      if (currentPosition === 'SHORT') {
        console.log('  → Closing SHORT before opening LONG');
        if (!DRY_RUN) await client.closePosition(false);
      }
      console.log(`  → Opening LONG (buying vol) — $${POSITION_USD} at ${LEVERAGE}x`);
      if (!DRY_RUN) {
        await client.openPosition({ isLong: true, usdAmount: POSITION_USD, leverage: LEVERAGE });
      }
      currentPosition = 'LONG';
    }
  } catch (e: any) {
    console.error(`[${ts}] Error: ${e.message}`);
  }
}

async function main() {
  console.log('═══════════════════════════════════════════════════════');
  console.log('  Paraflux Vol Regime Trading Bot');
  console.log('  The first DeFi bot trading on-chain realized variance');
  console.log('═══════════════════════════════════════════════════════');
  console.log(`  Asset:     ${VOL_ASSET}`);
  console.log(`  Position:  $${POSITION_USD} at ${LEVERAGE}x`);
  console.log(`  VoV threshold: ${(VOV_THRESHOLD * 100).toFixed(0)}%`);
  console.log(`  VRP threshold: ${(VRP_THRESHOLD * 100).toFixed(0)}%`);
  console.log(`  Poll:      ${POLL_INTERVAL / 1000}s`);
  console.log(`  Dry run:   ${DRY_RUN}`);
  console.log('');

  const client = new ParaFluxClient({
    chainId: CHAIN_ID,
    rpcUrl: RPC_URL,
    privateKey: PRIVATE_KEY,
  });

  // Initial vol surface dump
  try {
    const surface = await client.getVolSurface(VOL_ASSET);
    console.log(`Initial ${VOL_ASSET} vol surface:`);
    console.log(`  Realized vol (1d): ${(surface.realizedVol1d * 100).toFixed(1)}%`);
    console.log(`  Implied vol:       ${(surface.impliedVol * 100).toFixed(1)}%`);
    console.log(`  Vol-of-vol:        ${(math.varianceToVol(surface.termStructure.volOfVol) * 100).toFixed(1)}%`);
    console.log(`  Vol risk premium:  ${(surface.volRiskPremium * 100).toFixed(1)}%`);
    console.log(`  Observations:      ${surface.observationCount}`);
    console.log(`  Initialized:       ${surface.isInitialized}`);
    console.log('');
  } catch (e: any) {
    console.log(`  Warning: Could not read vol surface — ${e.message}`);
    console.log('');
  }

  // Polling loop
  console.log('Starting polling loop...\n');
  await tick(client);
  setInterval(() => tick(client), POLL_INTERVAL);
}

main().catch(console.error);
