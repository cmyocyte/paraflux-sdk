/**
 * HYPE^2 Funding Rate Harvester Bot
 *
 * Strategy: Collect funding payments by positioning on the side that
 * *receives* funding (the underpopulated side).
 *
 * When long OI exceeds short OI (positive skew), longs pay shorts.
 * The bot opens a short to collect funding.  When shorts outweigh
 * longs, it opens a long.  Positions are closed when the funding
 * rate drops below the minimum threshold.
 *
 * Config (environment variables):
 *   RPC_URL              — HyperEVM JSON-RPC endpoint
 *   PRIVATE_KEY          — Hex-encoded private key (0x…)
 *   CHAIN_ID             — 998 (testnet) or 999 (mainnet)
 *   MIN_FUNDING_ANNUAL   — Min annualised funding to enter (default 0.10 = 10%)
 *   MIN_SKEW             — Min OI skew to enter             (default 0.15 = 15%)
 *   POSITION_USD         — Collateral per trade in USD      (default 5000)
 *   LEVERAGE             — Leverage multiplier              (default 2)
 *   POLL_INTERVAL_MS     — Polling interval in ms           (default 60000)
 *   DRY_RUN              — Log trades without submitting    (default false)
 */

import { ParaFluxClient, math } from '../src';

// ── Config ────────────────────────────────────────────────────────────

const RPC_URL = process.env.RPC_URL ?? 'https://rpc.hyperliquid-testnet.xyz/evm';
const PRIVATE_KEY = process.env.PRIVATE_KEY as `0x${string}` | undefined;
const CHAIN_ID = Number(process.env.CHAIN_ID ?? '998') as 998 | 999;
const MIN_FUNDING_ANNUAL = Number(process.env.MIN_FUNDING_ANNUAL ?? '0.10');
const MIN_SKEW = Number(process.env.MIN_SKEW ?? '0.15');
const POSITION_USD = Number(process.env.POSITION_USD ?? '5000');
const LEVERAGE = Number(process.env.LEVERAGE ?? '2');
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? '60000');
const DRY_RUN = process.env.DRY_RUN === 'true';

const SECONDS_PER_YEAR = 31_557_600; // 365.25 days

// ── State ─────────────────────────────────────────────────────────────

let hasLong = false;
let hasShort = false;

// ── Helpers ───────────────────────────────────────────────────────────

function log(msg: string): void {
  console.log(`[${new Date().toISOString()}] ${msg}`);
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

  log(`Funding harvester started — min_annual=${(MIN_FUNDING_ANNUAL * 100).toFixed(1)}%, ` +
      `min_skew=${(MIN_SKEW * 100).toFixed(1)}%, position=$${POSITION_USD}, ` +
      `leverage=${LEVERAGE}x, dry_run=${DRY_RUN}`);

  // Detect existing positions
  if (PRIVATE_KEY) {
    const addr = client.getAccount();
    const longPos = await client.getPosition(addr, true);
    const shortPos = await client.getPosition(addr, false);
    hasLong = longPos !== null;
    hasShort = shortPos !== null;
    if (hasLong) log(`Existing long position detected`);
    if (hasShort) log(`Existing short position detected`);
  }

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

  // Annualise the per-second funding rate
  const fundingPerSec = math.wadToNumber(market.fundingRate);
  const annualFunding = fundingPerSec * SECONDS_PER_YEAR;

  const spotUsd = math.wadToNumber(market.hypeSpot);
  const longOI = math.wadToNumber(market.longOI);
  const shortOI = math.wadToNumber(market.shortOI);

  log(
    `HYPE=$${spotUsd.toFixed(2)} | skew=${(market.skew * 100).toFixed(1)}% | ` +
    `annual_funding=${(annualFunding * 100).toFixed(2)}% | ` +
    `longOI=${longOI.toFixed(0)} shortOI=${shortOI.toFixed(0)} | ` +
    `long=${hasLong} short=${hasShort}`,
  );

  // ── Exit: funding dried up or direction flipped ──
  // Positive funding = longs pay shorts -> shorts receive
  // Negative funding = shorts pay longs -> longs receive
  if (hasLong || hasShort) {
    if (Math.abs(annualFunding) < MIN_FUNDING_ANNUAL) {
      const side = hasLong ? 'long' : 'short';
      log(`Closing ${side} — annual funding dropped to ${(annualFunding * 100).toFixed(2)}%`);
      if (!DRY_RUN) {
        await client.closePosition(hasLong);
      }
      hasLong = false;
      hasShort = false;
      return;
    }

    // Exit if we're on the paying side (direction flipped)
    if (hasShort && annualFunding < 0) {
      log(`Closing short — funding flipped to ${(annualFunding * 100).toFixed(2)}% (shorts now pay)`);
      if (!DRY_RUN) {
        await client.closePosition(false);
      }
      hasShort = false;
      return;
    }
    if (hasLong && annualFunding > 0) {
      log(`Closing long — funding is ${(annualFunding * 100).toFixed(2)}% (longs pay)`);
      if (!DRY_RUN) {
        await client.closePosition(true);
      }
      hasLong = false;
      return;
    }
  }

  // ── Entry: skew and funding meet thresholds ──
  if (!hasLong && !hasShort) {
    const absSkew = Math.abs(market.skew);
    const absFunding = Math.abs(annualFunding);

    if (absSkew >= MIN_SKEW && absFunding >= MIN_FUNDING_ANNUAL) {
      if (annualFunding > 0) {
        // Longs pay shorts → open short to receive
        log(`Opening SHORT — collecting ${(annualFunding * 100).toFixed(2)}% annual funding`);
        if (!DRY_RUN) {
          await client.openPosition({
            isLong: false,
            usdAmount: POSITION_USD,
            leverage: LEVERAGE,
            slippageBps: 100,
          });
        }
        hasShort = true;
      } else {
        // Shorts pay longs → open long to receive
        log(`Opening LONG — collecting ${(Math.abs(annualFunding) * 100).toFixed(2)}% annual funding`);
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
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Entry point ───────────────────────────────────────────────────────
main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
