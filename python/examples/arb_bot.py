#!/usr/bin/env python3
"""
HYPE^2 Index Arbitrage Bot

Strategy: Trade deviations between the on-chain power index and
theoretical fair value (spot^2 / NORM).

When the index is above fair value the bot opens a short (index is
expensive).  When the index is below fair value the bot opens a long
(index is cheap).  Positions are closed when the deviation narrows.

Config (environment variables):
  RPC_URL          — HyperEVM JSON-RPC endpoint
  PRIVATE_KEY      — Hex-encoded private key (0x…)
  CHAIN_ID         — 998 (testnet) or 999 (mainnet)
  THRESHOLD_BPS    — Min deviation to open a trade  (default 30)
  CLOSE_BPS        — Deviation at which to close    (default 10)
  POSITION_USD     — Collateral per trade in USD    (default 1000)
  LEVERAGE         — Leverage multiplier            (default 2)
  POLL_INTERVAL    — Polling interval in seconds    (default 15)
  DRY_RUN          — Log trades without submitting  (default false)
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
THRESHOLD_BPS = int(os.environ.get('THRESHOLD_BPS', '30'))
CLOSE_BPS = int(os.environ.get('CLOSE_BPS', '10'))
POSITION_USD = float(os.environ.get('POSITION_USD', '1000'))
LEVERAGE = float(os.environ.get('LEVERAGE', '2'))
POLL_INTERVAL = float(os.environ.get('POLL_INTERVAL', '15'))
DRY_RUN = os.environ.get('DRY_RUN', 'false').lower() == 'true'

# ── State ───────────────────────────────────────────────────────────

has_long = False
has_short = False


def log(msg: str) -> None:
    ts = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    print(f'[{ts}] {msg}')


def deviation_bps(index: int, fair_value: int) -> int:
    """Signed deviation of index from fair value, in bps."""
    if fair_value == 0:
        return 0
    return (index - fair_value) * 10_000 // fair_value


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
        f'Arb bot started — threshold={THRESHOLD_BPS}bps, close={CLOSE_BPS}bps, '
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

    # Fair value = spot^2 / NORM
    fair_value = math.compute_index(market.hype_spot)
    dev = deviation_bps(market.current_index, fair_value)

    spot_usd = math.wad_to_number(market.hype_spot)
    index_usd = math.wad_to_number(market.current_index)
    fair_usd = math.wad_to_number(fair_value)

    log(
        f'HYPE=${spot_usd:.2f} | index={index_usd:.4f} | '
        f'fair={fair_usd:.4f} | dev={dev}bps | '
        f'long={has_long} short={has_short}'
    )

    # ── Close logic: deviation narrowed past close threshold ──
    if has_long and dev >= -CLOSE_BPS:
        log(f'Closing long — deviation narrowed to {dev}bps')
        if not DRY_RUN:
            tx = client.close_position(is_long=True)
            client.wait_for_tx(tx)
        has_long = False
        return

    if has_short and dev <= CLOSE_BPS:
        log(f'Closing short — deviation narrowed to {dev}bps')
        if not DRY_RUN:
            tx = client.close_position(is_long=False)
            client.wait_for_tx(tx)
        has_short = False
        return

    # ── Open logic: deviation exceeds threshold ──
    if not has_long and not has_short:
        if dev > THRESHOLD_BPS:
            # Index expensive → short
            log(f'Opening SHORT — index overpriced by {dev}bps')
            if not DRY_RUN:
                tx = client.open_position(OpenParams(
                    is_long=False,
                    usd_amount=POSITION_USD,
                    leverage=LEVERAGE,
                    slippage_bps=100,
                ))
                client.wait_for_tx(tx)
            has_short = True

        elif dev < -THRESHOLD_BPS:
            # Index cheap → long
            log(f'Opening LONG — index underpriced by {abs(dev)}bps')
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
