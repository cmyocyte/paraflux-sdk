#!/usr/bin/env python3
"""
HYPE^2 Funding Rate Harvester Bot

Strategy: Collect funding payments by positioning on the side that
*receives* funding (the underpopulated side).

When long OI exceeds short OI (positive skew), longs pay shorts.
The bot opens a short to collect funding.  When shorts outweigh
longs, it opens a long.  Positions are closed when the funding
rate drops below the minimum threshold or the direction flips.

Config (environment variables):
  RPC_URL              — HyperEVM JSON-RPC endpoint
  PRIVATE_KEY          — Hex-encoded private key (0x…)
  CHAIN_ID             — 998 (testnet) or 999 (mainnet)
  MIN_FUNDING_ANNUAL   — Min annualised funding to enter (default 0.10 = 10%)
  MIN_SKEW             — Min OI skew to enter             (default 0.15 = 15%)
  POSITION_USD         — Collateral per trade in USD      (default 5000)
  LEVERAGE             — Leverage multiplier              (default 2)
  POLL_INTERVAL        — Polling interval in seconds      (default 60)
  DRY_RUN              — Log trades without submitting    (default false)
"""

import os
import time
from datetime import datetime, timezone

from paraflux import ParaFluxClient
from paraflux.types import ParaFluxConfig, OpenParams
from paraflux import math

# ── Config ──────────────────────────────────────────────────────────

RPC_URL = os.environ.get('RPC_URL', 'https://rpc.hyperliquid-testnet.xyz/evm')
PRIVATE_KEY = os.environ.get('PRIVATE_KEY')
CHAIN_ID = int(os.environ.get('CHAIN_ID', '998'))
MIN_FUNDING_ANNUAL = float(os.environ.get('MIN_FUNDING_ANNUAL', '0.10'))
MIN_SKEW = float(os.environ.get('MIN_SKEW', '0.15'))
POSITION_USD = float(os.environ.get('POSITION_USD', '5000'))
LEVERAGE = float(os.environ.get('LEVERAGE', '2'))
POLL_INTERVAL = float(os.environ.get('POLL_INTERVAL', '60'))
DRY_RUN = os.environ.get('DRY_RUN', 'false').lower() == 'true'

SECONDS_PER_YEAR = 31_557_600  # 365.25 days

# ── State ───────────────────────────────────────────────────────────

has_long = False
has_short = False


def log(msg: str) -> None:
    ts = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    print(f'[{ts}] {msg}')


def main() -> None:
    global has_long, has_short

    if not PRIVATE_KEY and not DRY_RUN:
        print('Set PRIVATE_KEY or DRY_RUN=true')
        return

    client = ParaFluxClient(ParaFluxConfig(
        chain_id=CHAIN_ID,
        rpc_url=RPC_URL,
        private_key=PRIVATE_KEY,
    ))

    log(
        f'Funding harvester started — '
        f'min_annual={MIN_FUNDING_ANNUAL * 100:.1f}%, '
        f'min_skew={MIN_SKEW * 100:.1f}%, '
        f'position=${POSITION_USD}, leverage={LEVERAGE}x, dry_run={DRY_RUN}'
    )

    # Detect existing positions
    if PRIVATE_KEY:
        addr = client.address
        long_pos = client.get_position(addr, True)
        short_pos = client.get_position(addr, False)
        has_long = long_pos is not None
        has_short = short_pos is not None
        if has_long:
            log('Existing long position detected')
        if has_short:
            log('Existing short position detected')

    # Poll loop
    while True:
        try:
            tick(client)
        except Exception as e:
            log(f'Error: {e}')
        time.sleep(POLL_INTERVAL)


def tick(client: ParaFluxClient) -> None:
    global has_long, has_short

    market = client.get_market_data()

    # Annualise the per-second funding rate
    funding_per_sec = math.wad_to_number(market.funding_rate)
    annual_funding = funding_per_sec * SECONDS_PER_YEAR

    spot_usd = math.wad_to_number(market.hype_spot)
    long_oi = math.wad_to_number(market.long_oi)
    short_oi = math.wad_to_number(market.short_oi)

    log(
        f'HYPE=${spot_usd:.2f} | skew={market.skew * 100:.1f}% | '
        f'annual_funding={annual_funding * 100:.2f}% | '
        f'longOI={long_oi:.0f} shortOI={short_oi:.0f} | '
        f'long={has_long} short={has_short}'
    )

    # ── Exit: funding dried up or direction flipped ──
    if has_long or has_short:
        # Exit if funding is below minimum
        if abs(annual_funding) < MIN_FUNDING_ANNUAL:
            side = 'long' if has_long else 'short'
            log(f'Closing {side} — annual funding dropped to {annual_funding * 100:.2f}%')
            if not DRY_RUN:
                tx = client.close_position(is_long=has_long)
                client.wait_for_tx(tx)
            has_long = False
            has_short = False
            return

        # Exit if we're on the wrong side (funding direction flipped)
        # Positive funding = longs pay shorts -> shorts receive
        # Negative funding = shorts pay longs -> longs receive
        if has_short and annual_funding < 0:
            log(f'Closing short — funding flipped to {annual_funding * 100:.2f}% (shorts now pay)')
            if not DRY_RUN:
                tx = client.close_position(is_long=False)
                client.wait_for_tx(tx)
            has_short = False
            return

        if has_long and annual_funding > 0:
            log(f'Closing long — funding is {annual_funding * 100:.2f}% (longs pay)')
            if not DRY_RUN:
                tx = client.close_position(is_long=True)
                client.wait_for_tx(tx)
            has_long = False
            return

    # ── Entry: skew and funding meet thresholds ──
    if not has_long and not has_short:
        abs_skew = abs(market.skew)
        abs_funding = abs(annual_funding)

        if abs_skew >= MIN_SKEW and abs_funding >= MIN_FUNDING_ANNUAL:
            if annual_funding > 0:
                # Longs pay shorts -> open short to receive
                log(f'Opening SHORT — collecting {annual_funding * 100:.2f}% annual funding')
                if not DRY_RUN:
                    tx = client.open_position(OpenParams(
                        is_long=False,
                        usd_amount=POSITION_USD,
                        leverage=LEVERAGE,
                        slippage_bps=100,
                    ))
                    client.wait_for_tx(tx)
                has_short = True
            else:
                # Shorts pay longs -> open long to receive
                log(f'Opening LONG — collecting {abs(annual_funding) * 100:.2f}% annual funding')
                if not DRY_RUN:
                    tx = client.open_position(OpenParams(
                        is_long=True,
                        usd_amount=POSITION_USD,
                        leverage=LEVERAGE,
                        slippage_bps=100,
                    ))
                    client.wait_for_tx(tx)
                has_long = True


if __name__ == '__main__':
    main()
