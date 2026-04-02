/**
 * HYPE^2 Index Arbitrage Bot
 *
 * Strategy: Trade deviations between the on-chain power index and
 * theoretical fair value (spot^2 / NORM).
 *
 * When the index is above fair value the bot opens a short (index is
 * expensive).  When the index is below fair value the bot opens a long
 * (index is cheap).  Positions are closed when the deviation narrows.
 *
 * Config (environment variables):
 *   RPC_URL          — HyperEVM JSON-RPC endpoint
 *   PRIVATE_KEY      — Hex-encoded private key (0x…)
 *   CHAIN_ID         — 998 (testnet) or 999 (mainnet)
 *   THRESHOLD_BPS    — Min deviation to open a trade  (default 30)
 *   CLOSE_BPS        — Deviation at which to close    (default 10)
 *   POSITION_USD     — Collateral per trade in USD    (default 1000)
 *   LEVERAGE         — Leverage multiplier            (default 2)
 *   POLL_INTERVAL_MS — Polling interval in ms         (default 15000)
 *   DRY_RUN          — Log trades without submitting  (default false)
 */

import { ParaFluxClient, math } from '../src';

// ── Config ────────────────────────────────────────────────────────────

const RPC_URL = process.env.RPC_URL ?? 'https://rpc.hyperliquid-testnet.xyz/evm';
const PRIVATE_KEY = process.env.PRIVATE_KEY as `0x${string}` | undefined;
const CHAIN_ID = Number(process.env.CHAIN_ID ?? '998') as 998 | 999;
const THRESHOLD_BPS = Number(process.env.THRESHOLD_BPS ?? '30');
const CLOSE_BPS = Number(process.env.CLOSE_BPS ?? '10');
const POSITION_USD = Number(process.env.POSITION_USD ?? '1000');
const LEVERAGE = Number(process.env.LEVERAGE ?? '2');
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? '15000');
const DRY_RUN = process.env.DRY_RUN === 'true';

// ── State ─────────────────────────────────────────────────────────────

let hasLong = false;
let hasShort = false;

// ── Helpers ───────────────────────────────────────────────────────────

function log(msg: string): void {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function deviationBps(index: bigint, fairValue: bigint): number {
  if (fairValue === 0n) return 0;
  // deviation = (index - fairValue) / fairValue * 10_000
  return Number(((index - fairValue) * 10000n) / fairValue);
}

// ── Main loop ─────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!PRIVATE_KEY && !DRY_RUN) {
    console.error('Set PRIVATE_KEY or DRY_RUN=true');
    process.exit(1);
  }

  const client = new ParaFluxClient({
    chainId: CHAIN_ID,
    rpcUrl: RPC_URL,
    privateKey: PRIVATE_KEY,
  });

  log(`Arb bot started — threshold=${THRESHOLD_BPS}bps, close=${CLOSE_BPS}bps, ` +
      `position=$${POSITION_USD}, leverage=${LEVERAGE}x, dry_run=${DRY_RUN}`);

  // Check for existing positions
  if (PRIVATE_KEY) {
    const addr = client.getAccount();
    const longPos = await client.getPosition(addr, true);
    const shortPos = await client.getPosition(addr, false);
    hasLong = longPos !== null;
    hasShort = shortPos !== null;
    if (hasLong) log(`Existing long position detected`);
    if (hasShort) log(`Existing short position detected`);
  }

  // Poll loop
  while (true) {
    try {
      await tick(client);
    } catch (err) {
      log(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

async function tick(client: ParaFluxClient): Promise<void> {
  const market = await client.getMarketData();

  // Fair value = spot^2 / NORM
  const fairValue = math.computeIndex(market.hypeSpot);
  const dev = deviationBps(market.currentIndex, fairValue);

  const spotUsd = math.wadToNumber(market.hypeSpot);
  const indexUsd = math.wadToNumber(market.currentIndex);
  const fairUsd = math.wadToNumber(fairValue);

  log(
    `HYPE=$${spotUsd.toFixed(2)} | index=${indexUsd.toFixed(4)} | ` +
    `fair=${fairUsd.toFixed(4)} | dev=${dev}bps | ` +
    `long=${hasLong} short=${hasShort}`,
  );

  // ── Close logic: deviation narrowed past close threshold ──
  if (hasLong && dev >= -CLOSE_BPS) {
    log(`Closing long — deviation narrowed to ${dev}bps`);
    if (!DRY_RUN) {
      await client.closePosition(true);
    }
    hasLong = false;
    return;
  }

  if (hasShort && dev <= CLOSE_BPS) {
    log(`Closing short — deviation narrowed to ${dev}bps`);
    if (!DRY_RUN) {
      await client.closePosition(false);
    }
    hasShort = false;
    return;
  }

  // ── Open logic: deviation exceeds threshold ──
  if (!hasLong && !hasShort) {
    if (dev > THRESHOLD_BPS) {
      // Index is expensive → open short
      log(`Opening SHORT — index overpriced by ${dev}bps`);
      if (!DRY_RUN) {
        await client.openPosition({
          isLong: false,
          usdAmount: POSITION_USD,
          leverage: LEVERAGE,
          slippageBps: 100,
        });
      }
      hasShort = true;
    } else if (dev < -THRESHOLD_BPS) {
      // Index is cheap → open long
      log(`Opening LONG — index underpriced by ${Math.abs(dev)}bps`);
      if (!DRY_RUN) {
        await client.openPosition({
          isLong: true,
          usdAmount: POSITION_USD,
          leverage: LEVERAGE,
          slippageBps: 100,
        });
      }
      hasLong = true;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Entry point ───────────────────────────────────────────────────────
main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
