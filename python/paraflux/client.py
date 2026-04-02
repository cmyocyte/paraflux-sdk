"""ParaFlux Python SDK client.

Provides a high-level interface to the HYPE^2 power perpetual protocol
deployed on HyperEVM.  Built on web3.py.

Usage::

    from paraflux import ParaFluxClient, ParaFluxConfig, OpenParams

    config = ParaFluxConfig(
        chain_id=998,
        rpc_url='https://rpc.hyperliquid-testnet.xyz/evm',
        private_key='0xYOUR_PRIVATE_KEY',
    )
    client = ParaFluxClient(config)

    # Read market data
    market = client.get_market_data()

    # Open a 2x leveraged long with $500 collateral
    tx = client.open_position(OpenParams(
        is_long=True, usd_amount=500.0, leverage=2.0,
    ))
    receipt = client.wait_for_tx(tx)
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Optional

from web3 import Web3
from web3.contract import Contract
from eth_account import Account

from .types import (
    ContractAddresses, ParaFluxConfig, Position, PositionDetails,
    MarketData, VaultState, FeeQuote, OpenParams, InsuranceState, Side,
)
from .constants import (
    WAD, USDC_SCALE, BPS, NORM,
    MAINTENANCE_MARGIN_BPS, TESTNET_CHAIN_ID, MAINNET_CHAIN_ID,
)
from .contracts import CONTRACTS_TESTNET, CONTRACTS_MAINNET
from .errors import ParaFluxError, parse_contract_error
from . import math

# ────────────────────────────────────────────────────────────────────
# ABI loading
# ────────────────────────────────────────────────────────────────────

ABI_DIR = Path(__file__).parent / 'abi'


def _load_abi(name: str) -> list:
    """Load a JSON ABI file from the package abi/ directory."""
    with open(ABI_DIR / f'{name}.json') as f:
        return json.load(f)


# ────────────────────────────────────────────────────────────────────
# Client
# ────────────────────────────────────────────────────────────────────

class ParaFluxClient:
    """High-level client for the HYPE^2 power perpetual protocol.

    Wraps all on-chain read and write operations behind a Pythonic API.
    Write methods (``open_position``, ``close_position``, ``deposit``,
    ``withdraw``, etc.) require a ``private_key`` in the config.

    Args:
        config: A ``ParaFluxConfig`` instance.
    """

    # ── construction ────────────────────────────────────────────────

    def __init__(self, config: ParaFluxConfig) -> None:
        self.config = config
        self.w3 = Web3(Web3.HTTPProvider(config.rpc_url))

        # Resolve contract addresses
        if config.contracts is not None:
            self.addresses = config.contracts
        elif config.chain_id == TESTNET_CHAIN_ID:
            self.addresses = CONTRACTS_TESTNET
        elif config.chain_id == MAINNET_CHAIN_ID:
            self.addresses = CONTRACTS_MAINNET
        else:
            raise ParaFluxError(
                f'Unknown chain_id {config.chain_id}. '
                'Provide explicit contracts in ParaFluxConfig.',
                'INVALID_CHAIN',
            )

        # Private key / account (optional for read-only usage)
        self.account = None
        self.address: Optional[str] = None
        if config.private_key:
            self.account = Account.from_key(config.private_key)
            self.address = self.account.address

        # Initialise contract objects
        self.router: Contract = self._contract('router', self.addresses.router)
        self.oracle: Contract = self._contract('oracle', self.addresses.oracle)
        self.funding_engine: Contract = self._contract('funding', self.addresses.funding_engine)
        self.position_engine: Contract = self._contract('positions', self.addresses.position_engine)
        self.lp_vault: Contract = self._contract('vault', self.addresses.lp_vault)
        self.liquidation_engine: Contract = self._contract('liquidation', self.addresses.liquidation_engine)
        self.insurance_fund_contract: Contract = self._contract('insurance', self.addresses.insurance_fund)
        self.usdc: Contract = self._contract('erc20', self.addresses.usdc)

    def _contract(self, abi_name: str, address: str) -> Contract:
        """Create a web3 Contract instance from an ABI file and address."""
        abi = _load_abi(abi_name)
        return self.w3.eth.contract(
            address=Web3.to_checksum_address(address),
            abi=abi,
        )

    # ── private helpers ─────────────────────────────────────────────

    def _require_signer(self) -> None:
        """Raise if no private key was provided."""
        if self.account is None:
            raise ParaFluxError(
                'This operation requires a private_key in ParaFluxConfig',
                'NO_SIGNER',
            )

    def _send_tx(self, tx_data: dict) -> str:
        """Sign and broadcast a transaction, returning the hex tx hash."""
        self._require_signer()
        signed = self.w3.eth.account.sign_transaction(tx_data, self.account.key)
        tx_hash = self.w3.eth.send_raw_transaction(signed.raw_transaction)
        return tx_hash.hex()

    def _build_tx(self, fn, gas: int = 500_000) -> dict:
        """Build a transaction dict from a contract function call."""
        self._require_signer()
        return fn.build_transaction({
            'from': self.address,
            'nonce': self.w3.eth.get_transaction_count(self.address),
            'gas': gas,
            'gasPrice': self.w3.eth.gas_price,
        })

    def _ensure_approval(self, spender: str, amount: int) -> None:
        """Approve ``spender`` for ``amount`` USDC if current allowance is
        insufficient.  This is a no-op when the existing allowance already
        covers the requested amount.
        """
        self._require_signer()
        spender_cs = Web3.to_checksum_address(spender)
        current = self.usdc.functions.allowance(self.address, spender_cs).call()
        if current < amount:
            tx = self._build_tx(
                self.usdc.functions.approve(spender_cs, amount),
                gas=100_000,
            )
            tx_hash = self._send_tx(tx)
            self.w3.eth.wait_for_transaction_receipt(tx_hash)

    def wait_for_tx(self, tx_hash: str, timeout: int = 120) -> dict:
        """Wait for a transaction to be mined and return the receipt.

        Args:
            tx_hash: Hex-encoded transaction hash (with or without 0x prefix).
            timeout: Maximum seconds to wait (default 120).

        Returns:
            The transaction receipt as a dict.

        Raises:
            ParaFluxError: If the transaction reverts.
        """
        receipt = self.w3.eth.wait_for_transaction_receipt(tx_hash, timeout=timeout)
        if receipt['status'] == 0:
            raise ParaFluxError(
                f'Transaction {tx_hash} reverted',
                'TX_REVERTED',
                {'receipt': dict(receipt)},
            )
        return dict(receipt)

    # ── read-only methods ───────────────────────────────────────────

    def get_market_data(self) -> MarketData:
        """Fetch a snapshot of current market state.

        Reads the oracle, funding engine, and position engine in a single
        batch of calls and returns a ``MarketData`` dataclass.
        """
        try:
            hype_spot = self.oracle.functions.getHypeSpot().call()
            current_index = self.oracle.functions.getIndex().call()
            ema_index = self.oracle.functions.simulateEmaIndex().call()

            long_oi, short_oi = self.position_engine.functions.getOpenInterest().call()

            funding_rate = self.funding_engine.functions.getCurrentFundingRate(
                long_oi, short_oi
            ).call()

            total_oi = long_oi + short_oi
            if total_oi > 0:
                skew = (long_oi - short_oi) / total_oi
            else:
                skew = 0.0

            return MarketData(
                current_index=current_index,
                hype_spot=hype_spot,
                ema_index=ema_index,
                funding_rate=funding_rate,
                long_oi=long_oi,
                short_oi=short_oi,
                skew=skew,
            )
        except Exception as e:
            raise parse_contract_error(e) from e

    def get_vault_state(self) -> VaultState:
        """Fetch the LP vault state."""
        try:
            total_assets = self.lp_vault.functions.totalAssets().call()
            total_supply = self.lp_vault.functions.totalSupply().call()
            utilization_wad = self.lp_vault.functions.utilization().call()
            available_liquidity = self.lp_vault.functions.availableLiquidity().call()

            utilization = utilization_wad / WAD

            if total_supply > 0:
                # totalAssets is USDC 6-dec, shares are WAD 18-dec
                share_price = math.usdc_to_number(total_assets) / math.wad_to_number(total_supply)
            else:
                share_price = 1.0

            return VaultState(
                total_assets=total_assets,
                total_supply=total_supply,
                utilization=utilization,
                share_price=share_price,
                available_liquidity=available_liquidity,
            )
        except Exception as e:
            raise parse_contract_error(e) from e

    def get_position(self, trader: str, is_long: bool) -> Optional[PositionDetails]:
        """Fetch enriched position details for a trader.

        Returns ``None`` if the trader has no position on the given side.
        """
        try:
            trader_cs = Web3.to_checksum_address(trader)

            has = self.position_engine.functions.hasPosition(trader_cs, is_long).call()
            if not has:
                return None

            # Get raw position
            (size, entry_index, collateral, entry_funding_accum,
             side_val, last_interaction) = (
                self.position_engine.functions.getPosition(trader_cs, is_long).call()
            )

            # Get enriched details from router
            (r_size, r_entry, r_collateral, unrealized_pnl,
             funding_owed, current_index, healthy) = (
                self.router.functions.getPositionDetails(trader_cs, is_long).call()
            )

            position = Position(
                size=size,
                entry_index=entry_index,
                collateral=collateral,
                entry_funding_accum=entry_funding_accum,
                side=Side(side_val),
                last_interaction=last_interaction,
            )

            # Compute health
            notional = math.compute_notional(size, current_index)
            if notional > 0:
                health = math.compute_health(collateral, unrealized_pnl, funding_owed, notional)
            else:
                health = 0.0

            # Get liquidation price
            try:
                liq_price = self.liquidation_engine.functions.getLiquidationPrice(
                    trader_cs, is_long
                ).call()
            except Exception:
                liq_price = 0

            return PositionDetails(
                position=position,
                unrealized_pnl=unrealized_pnl,
                funding_owed=funding_owed,
                current_index=current_index,
                health=health,
                liquidation_price=liq_price,
                is_healthy=healthy,
            )
        except Exception as e:
            raise parse_contract_error(e) from e

    def estimate_fee(self, params: OpenParams) -> FeeQuote:
        """Estimate the trading fee for a prospective position.

        Uses on-chain parameters (tradingFee, impactCoefficient, totalAssets)
        and local math to compute the fee without sending a transaction.
        """
        try:
            current_index = self.oracle.functions.getIndex().call()
            trading_fee_wad = self.router.functions.tradingFee().call()
            impact_coeff = self.router.functions.impactCoefficient().call()
            total_assets_usdc = self.lp_vault.functions.totalAssets().call()
            pool_tvl_wad = math.usdc_to_wad(total_assets_usdc)

            # Determine size
            if params.size is not None:
                size = math.number_to_wad(params.size)
            elif params.usd_amount is not None and params.leverage is not None:
                size = math.compute_size_from_leverage(
                    params.usd_amount, params.leverage, current_index,
                )
            else:
                raise ParaFluxError(
                    'Provide either size or usd_amount+leverage in OpenParams',
                    'INVALID_PARAMS',
                )

            notional = math.compute_notional(size, current_index)

            return math.estimate_fee(notional, pool_tvl_wad, trading_fee_wad, impact_coeff)
        except ParaFluxError:
            raise
        except Exception as e:
            raise parse_contract_error(e) from e

    def is_liquidatable(self, trader: str, is_long: bool) -> tuple:
        """Check whether a position is liquidatable.

        Returns:
            A tuple of ``(liquidatable: bool, remaining_margin: int)``.
        """
        try:
            trader_cs = Web3.to_checksum_address(trader)
            liquidatable, remaining_margin = (
                self.liquidation_engine.functions.isLiquidatable(trader_cs, is_long).call()
            )
            return (liquidatable, remaining_margin)
        except Exception as e:
            raise parse_contract_error(e) from e

    def get_liquidation_price(self, trader: str, is_long: bool) -> float:
        """Get the HYPE spot price at which a position becomes liquidatable.

        Returns the price as a human-readable float.
        """
        try:
            trader_cs = Web3.to_checksum_address(trader)
            liq_price_wad = self.liquidation_engine.functions.getLiquidationPrice(
                trader_cs, is_long
            ).call()
            return math.wad_to_number(liq_price_wad)
        except Exception as e:
            raise parse_contract_error(e) from e

    def get_insurance_state(self) -> InsuranceState:
        """Fetch the insurance fund state."""
        try:
            balance = self.insurance_fund_contract.functions.balance().call()
            target_size = self.insurance_fund_contract.functions.targetSize().call()
            is_full = self.insurance_fund_contract.functions.isFull().call()
            funding_ratio_wad = self.insurance_fund_contract.functions.fundingRatio().call()

            return InsuranceState(
                balance=balance,
                target_size=target_size,
                is_full=is_full,
                funding_ratio=funding_ratio_wad / WAD,
            )
        except Exception as e:
            raise parse_contract_error(e) from e

    # ── write methods ───────────────────────────────────────────────

    def open_position(self, params: OpenParams) -> str:
        """Open a new long or short position.

        Returns the hex transaction hash. Use ``wait_for_tx()`` to wait
        for confirmation.

        Args:
            params: An ``OpenParams`` specifying direction, size/leverage,
                slippage tolerance, and optional deadline.
        """
        self._require_signer()
        try:
            current_index = self.oracle.functions.getIndex().call()

            # Determine size
            if params.size is not None:
                size = math.number_to_wad(params.size)
            elif params.usd_amount is not None and params.leverage is not None:
                size = math.compute_size_from_leverage(
                    params.usd_amount, params.leverage, current_index,
                )
            else:
                raise ParaFluxError(
                    'Provide either size or usd_amount+leverage in OpenParams',
                    'INVALID_PARAMS',
                )

            # Compute collateral in USDC 6-dec
            if params.usd_amount is not None:
                usdc_amount = math.number_to_usdc(params.usd_amount)
            else:
                # If only size was given, compute from notional at 1x leverage
                notional = math.compute_notional(size, current_index)
                usdc_amount = math.wad_to_usdc(notional)

            # Slippage limit: current index +/- slippage_bps
            if params.is_long:
                slippage_limit = current_index * (BPS + params.slippage_bps) // BPS
            else:
                slippage_limit = current_index * (BPS - params.slippage_bps) // BPS

            # Deadline
            if params.deadline is not None:
                deadline = params.deadline
            else:
                deadline = int(time.time()) + 300  # 5 minutes

            # Ensure USDC approval
            self._ensure_approval(self.addresses.router, usdc_amount)

            # Build the appropriate open call
            if params.is_long:
                fn = self.router.functions.openLong(
                    size, usdc_amount, slippage_limit, deadline,
                )
            else:
                fn = self.router.functions.openShort(
                    size, usdc_amount, slippage_limit, deadline,
                )

            tx = self._build_tx(fn, gas=800_000)
            return self._send_tx(tx)
        except ParaFluxError:
            raise
        except Exception as e:
            raise parse_contract_error(e) from e

    def close_position(self, is_long: bool, min_payout_usd: float = 0) -> str:
        """Close an existing position.

        Args:
            is_long: ``True`` to close a long, ``False`` for a short.
            min_payout_usd: Minimum net payout in USD (slippage protection).

        Returns:
            Hex transaction hash.
        """
        self._require_signer()
        try:
            min_payout = math.number_to_usdc(min_payout_usd)
            deadline = int(time.time()) + 300

            fn = self.router.functions.closePosition(is_long, min_payout, deadline)
            tx = self._build_tx(fn, gas=800_000)
            return self._send_tx(tx)
        except ParaFluxError:
            raise
        except Exception as e:
            raise parse_contract_error(e) from e

    def add_collateral(self, is_long: bool, usd_amount: float) -> str:
        """Add collateral to an existing position.

        Args:
            is_long: Side of the position.
            usd_amount: Amount in USD to add.

        Returns:
            Hex transaction hash.
        """
        self._require_signer()
        try:
            usdc_amount = math.number_to_usdc(usd_amount)
            self._ensure_approval(self.addresses.router, usdc_amount)

            fn = self.router.functions.addCollateral(is_long, usdc_amount)
            tx = self._build_tx(fn, gas=500_000)
            return self._send_tx(tx)
        except ParaFluxError:
            raise
        except Exception as e:
            raise parse_contract_error(e) from e

    def remove_collateral(self, is_long: bool, usd_amount: float) -> str:
        """Remove collateral from an existing position.

        The position must remain above the initial margin requirement
        (20%) after removal.

        Args:
            is_long: Side of the position.
            usd_amount: Amount in USD to remove.

        Returns:
            Hex transaction hash.
        """
        self._require_signer()
        try:
            usdc_amount = math.number_to_usdc(usd_amount)

            fn = self.router.functions.removeCollateral(is_long, usdc_amount)
            tx = self._build_tx(fn, gas=500_000)
            return self._send_tx(tx)
        except ParaFluxError:
            raise
        except Exception as e:
            raise parse_contract_error(e) from e

    def deposit(self, usd_amount: float) -> str:
        """Deposit USDC into the LP vault (ERC-4626).

        The caller receives vault shares proportional to the deposit.
        A 1-hour withdrawal cooldown begins upon deposit.

        Args:
            usd_amount: Amount in USD to deposit.

        Returns:
            Hex transaction hash.
        """
        self._require_signer()
        try:
            usdc_amount = math.number_to_usdc(usd_amount)
            self._ensure_approval(self.addresses.lp_vault, usdc_amount)

            fn = self.lp_vault.functions.deposit(usdc_amount, self.address)
            tx = self._build_tx(fn, gas=500_000)
            return self._send_tx(tx)
        except ParaFluxError:
            raise
        except Exception as e:
            raise parse_contract_error(e) from e

    def withdraw(self, usd_amount: float) -> str:
        """Withdraw USDC from the LP vault.

        Must wait at least 1 hour since the last deposit.  The withdrawn
        amount is limited by available liquidity (totalAssets minus locked
        collateral).

        Args:
            usd_amount: Amount in USD to withdraw.

        Returns:
            Hex transaction hash.
        """
        self._require_signer()
        try:
            usdc_amount = math.number_to_usdc(usd_amount)

            fn = self.lp_vault.functions.withdraw(usdc_amount, self.address, self.address)
            tx = self._build_tx(fn, gas=500_000)
            return self._send_tx(tx)
        except ParaFluxError:
            raise
        except Exception as e:
            raise parse_contract_error(e) from e

    # ── liquidation ─────────────────────────────────────────────────

    def liquidate(self, trader: str, is_long: bool) -> str:
        """Execute a permissionless liquidation on an undercollateralized position.

        The caller receives a liquidation bonus (up to 5% of position value).

        Args:
            trader: Address of the position holder.
            is_long: Side of the position to liquidate.

        Returns:
            Hex transaction hash.
        """
        self._require_signer()
        try:
            trader_cs = Web3.to_checksum_address(trader)
            fn = self.liquidation_engine.functions.liquidate(trader_cs, is_long)
            tx = self._build_tx(fn, gas=800_000)
            return self._send_tx(tx)
        except ParaFluxError:
            raise
        except Exception as e:
            raise parse_contract_error(e) from e

    # ── protocol analytics ──────────────────────────────────────────

    def get_protocol_stats(self) -> 'ProtocolStats':
        """Fetch aggregate protocol statistics in a single batch."""
        from .types import ProtocolStats
        try:
            total_collateral = self.lp_vault.functions.totalCollateralLocked().call()
            total_pnl = self.lp_vault.functions.totalTraderPnL().call()
            fees = self.lp_vault.functions.accumulatedFees().call()
            bad_debt = self.lp_vault.functions.totalBadDebt().call()
            positions = self.position_engine.functions.totalPositions().call()
            cum_funding = self.funding_engine.functions.cumulativeFunding().call()

            return ProtocolStats(
                total_collateral_locked=total_collateral,
                total_trader_pnl=total_pnl,
                accumulated_fees=fees,
                total_bad_debt=bad_debt,
                total_positions=positions,
                cumulative_funding=cum_funding,
            )
        except Exception as e:
            raise parse_contract_error(e) from e

    def get_cached_ema_index(self) -> int:
        """Get the cached EMA index (no storage write)."""
        return self.oracle.functions.getCachedEmaIndex().call()

    def get_last_oracle_update_block(self) -> int:
        """Get the block number of the last EMA oracle update."""
        return self.oracle.functions.lastUpdateBlock().call()

    def get_last_deposit_time(self, depositor: str) -> int:
        """Get the last deposit timestamp for cooldown tracking."""
        depositor_cs = Web3.to_checksum_address(depositor)
        return self.lp_vault.functions.lastDepositTime(depositor_cs).call()

    def get_cumulative_funding(self) -> int:
        """Get the current funding accumulator value (WAD)."""
        return self.funding_engine.functions.cumulativeFunding().call()

    def get_total_collateral_locked(self) -> int:
        """Get total collateral locked across all positions (USDC 6-dec)."""
        return self.lp_vault.functions.totalCollateralLocked().call()

    # ── volatility methods (on-chain ImpliedVolOracle) ───────────────

    def _vol_oracle(self, asset: str = 'HYPE'):
        """Get vol oracle contract for a given asset."""
        vol_addrs = getattr(self.addresses, 'vol_oracles', None) or {}
        addr = vol_addrs.get(asset)
        if not addr or addr == '0x' + '0' * 40:
            available = ', '.join(vol_addrs.keys()) if vol_addrs else 'none'
            raise ValueError(f'No vol oracle for "{asset}". Available: {available}')
        return self.w3.eth.contract(address=addr, abi=self._load_abi('vol_oracle'))

    def get_vol_surface(self, asset: str = 'HYPE') -> 'VolSurface':
        """Get the complete vol surface for an asset.

        Returns term structure (1d/7d/30d variance), vol-of-vol, forward variance,
        implied vol, vol risk premium, and observation metadata.
        """
        from .types import VolSurface, VolTermStructure
        from .math import variance_to_vol, wad_to_number

        oracle = self._vol_oracle(asset)
        WAD = 10 ** 18

        ts = oracle.functions.getVolTermStructure().call()
        fwd = oracle.functions.getForwardVariance1d7d().call()
        iv = oracle.functions.getImpliedVol().call()
        eiv = oracle.functions.getEffectiveImpliedVol().call()
        vrp = oracle.functions.getVolRiskPremium().call()
        obs = oracle.functions.observationCount().call()
        spot = oracle.functions.lastObservedSpot().call()
        init = oracle.functions.isInitialized().call()

        term = VolTermStructure(var_1d=ts[0], var_7d=ts[1], var_30d=ts[2], vol_of_vol=ts[3])

        return VolSurface(
            asset=asset,
            term_structure=term,
            forward_variance=fwd,
            implied_vol=iv / WAD,
            effective_implied_vol=eiv / WAD,
            vol_risk_premium=vrp / WAD,
            realized_vol_1d=variance_to_vol(ts[0]),
            observation_count=obs,
            last_observed_spot=spot,
            is_initialized=init,
        )

    def get_current_variance(self, asset: str = 'HYPE') -> int:
        """Get current 1-day windowed variance (annualized, WAD)."""
        return self._vol_oracle(asset).functions.getCurrentVariance().call()

    def get_realized_vol(self, asset: str = 'HYPE') -> float:
        """Get current 1-day realized vol as a float (0.8 = 80%)."""
        from .math import variance_to_vol
        return variance_to_vol(self.get_current_variance(asset))

    def get_vol_of_vol(self, asset: str = 'HYPE') -> int:
        """Get vol-of-vol (regime detection metric), WAD."""
        return self._vol_oracle(asset).functions.getVolOfVol().call()

    def get_vol_term_structure(self, asset: str = 'HYPE') -> 'VolTermStructure':
        """Get the full term structure (1d, 7d, 30d variances + vol-of-vol)."""
        from .types import VolTermStructure
        ts = self._vol_oracle(asset).functions.getVolTermStructure().call()
        return VolTermStructure(var_1d=ts[0], var_7d=ts[1], var_30d=ts[2], vol_of_vol=ts[3])

    def get_forward_variance(self, asset: str = 'HYPE') -> int:
        """Get forward variance between 1d and 7d windows, WAD."""
        return self._vol_oracle(asset).functions.getForwardVariance1d7d().call()

    def get_implied_vol(self, asset: str = 'HYPE') -> float:
        """Get base implied vol from funding rate, as float."""
        WAD = 10 ** 18
        return self._vol_oracle(asset).functions.getImpliedVol().call() / WAD

    def get_vol_risk_premium(self, asset: str = 'HYPE') -> float:
        """Get vol risk premium (implied - realized), as float."""
        WAD = 10 ** 18
        return self._vol_oracle(asset).functions.getVolRiskPremium().call() / WAD

    def get_all_vol_surfaces(self) -> dict:
        """Get vol surfaces for ALL configured assets."""
        vol_addrs = getattr(self.addresses, 'vol_oracles', None) or {}
        results = {}
        for asset in vol_addrs:
            try:
                results[asset] = self.get_vol_surface(asset)
            except Exception:
                pass
        return results

    def record_observation(self, asset: str = 'HYPE') -> str:
        """Record a new price observation (permissionless)."""
        self._require_signer()
        oracle = self._vol_oracle(asset)
        tx = oracle.functions.recordObservation().build_transaction({
            'from': self.account.address,
            'nonce': self.w3.eth.get_transaction_count(self.account.address),
        })
        signed = self.account.sign_transaction(tx)
        tx_hash = self.w3.eth.send_raw_transaction(signed.raw_transaction)
        return tx_hash.hex()

    # ── Greeks (power perp risk analytics) ────────────────────────────

    def get_position_greeks(self, trader: str, is_long: bool) -> dict:
        """Compute Greeks for an existing position."""
        from .math import compute_all_greeks, wad_to_number
        pos = self.get_position(trader, is_long)
        if not pos:
            return {'delta': 0, 'gamma': 0, 'vega': 0, 'theta': 0, 'dollar_gamma': 0, 'notional': 0}
        market = self.get_market_data()
        sigma = 0.8
        try:
            sigma = self.get_implied_vol('HYPE')
        except Exception:
            pass
        return compute_all_greeks(pos.position.size, market.hype_spot, sigma, is_long)

    # ── Historical data (event log queries) ──────────────────────────

    def get_vol_history(self, asset: str = 'HYPE', from_block: int = 0, to_block: str = 'latest') -> list:
        """Fetch historical vol observations from on-chain event logs."""
        import math as _math
        from .math import wad_to_number
        oracle = self._vol_oracle(asset)
        events = oracle.events.ObservationRecorded().get_logs(fromBlock=from_block, toBlock=to_block)
        result = []
        for e in events:
            cv = e.args.currentVariance / 1e18
            result.append({
                'timestamp': e.args.timestamp,
                'spot_price': e.args.spotPrice / 1e18,
                'log_return': e.args.logReturn / 1e18,
                'current_variance': cv,
                'instant_variance': e.args.instantVariance / 1e18,
                'realized_vol': _math.sqrt(max(0, cv)),
                'block_number': e.blockNumber,
            })
        return result

    def get_funding_history(self, from_block: int = 0, to_block: str = 'latest') -> list:
        """Fetch historical funding rate observations from on-chain logs."""
        funding = self.funding_engine
        events = funding.events.FundingAccrued().get_logs(fromBlock=from_block, toBlock=to_block)
        return [{
            'timestamp': e.args.timestamp,
            'funding_rate': e.args.fundingRate / 1e18,
            'cumulative_funding': e.args.cumulativeFunding,
            'long_oi': e.args.longOI,
            'short_oi': e.args.shortOI,
            'block_number': e.blockNumber,
        } for e in events]

    # ── Cross-asset vol correlation ──────────────────────────────────

    def get_vol_correlation_matrix(self, assets: list = None, from_block: int = 0) -> dict:
        """Compute cross-asset vol correlation matrix from historical observations."""
        from .math import compute_correlation
        vol_addrs = getattr(self.addresses, 'vol_oracles', None) or {}
        asset_list = assets or list(vol_addrs.keys())

        histories = []
        for asset in asset_list:
            try:
                h = self.get_vol_history(asset, from_block)
                histories.append([obs['instant_variance'] for obs in h])
            except Exception:
                histories.append([])

        n = len(asset_list)
        matrix = [[0.0] * n for _ in range(n)]
        for i in range(n):
            matrix[i][i] = 1.0
            for j in range(i + 1, n):
                corr = compute_correlation(histories[i], histories[j])
                matrix[i][j] = corr
                matrix[j][i] = corr

        return {'assets': asset_list, 'matrix': matrix}

    # ── Variance Swaps ───────────────────────────────────────────────

    def _var_swap_router(self):
        addr = getattr(self.addresses, 'var_swap_router', None)
        if not addr or addr == '0x' + '0' * 40:
            raise ValueError('Variance swap router not configured')
        return self.w3.eth.contract(address=addr, abi=self._load_abi('var_swap_router'))

    def _var_swap_engine(self):
        addr = getattr(self.addresses, 'var_swap_engine', None)
        if not addr or addr == '0x' + '0' * 40:
            raise ValueError('Variance swap engine not configured')
        return self.w3.eth.contract(address=addr, abi=self._load_abi('var_swap_engine'))

    def get_var_swap_position(self, trader: str, is_long: bool):
        """Get a variance swap position."""
        engine = self._var_swap_engine()
        has = engine.functions.hasPosition(trader, is_long).call()
        if not has:
            return None
        pos = engine.functions.getPosition(trader, is_long).call()
        return {
            'notional': pos[0], 'strike_variance': pos[1], 'collateral': pos[2],
            'entry_funding_accum': pos[3], 'side': 'LONG' if is_long else 'SHORT',
        }

    def get_var_swap_pnl(self, trader: str, is_long: bool) -> dict:
        """Get P&L for a variance swap position."""
        from .math import variance_to_vol
        router = self._var_swap_router()
        engine = self._var_swap_engine()
        variance = router.functions.getCurrentVariance().call()
        funding = router.functions.getCurrentFundingAccum().call()
        pnl = engine.functions.getPositionPnL(trader, is_long, variance, funding).call()
        return {
            'price_pnl': pnl[0], 'funding_owed': pnl[1], 'net_pnl': pnl[2],
            'unrealized_vol': variance_to_vol(variance),
        }

    def get_var_swap_market_data(self) -> dict:
        """Get variance swap market data."""
        router = self._var_swap_router()
        variance = router.functions.getCurrentVariance().call()
        oi = router.functions.getOpenInterest().call()
        return {
            'current_variance': variance,
            'long_oi': oi[0], 'short_oi': oi[1],
        }

    # ── admin methods (require owner) ───────────────────────────────

    def pause(self) -> str:
        """Pause the protocol (emergency, owner only)."""
        self._require_signer()
        try:
            fn = self.router.functions.pause()
            tx = self._build_tx(fn, gas=100_000)
            return self._send_tx(tx)
        except Exception as e:
            raise parse_contract_error(e) from e

    def unpause(self) -> str:
        """Unpause the protocol (owner only)."""
        self._require_signer()
        try:
            fn = self.router.functions.unpause()
            tx = self._build_tx(fn, gas=100_000)
            return self._send_tx(tx)
        except Exception as e:
            raise parse_contract_error(e) from e

    def set_trading_fee(self, fee_wad: int) -> str:
        """Set the base trading fee (owner only). Fee in WAD (e.g. 7e14 = 7 bps)."""
        self._require_signer()
        try:
            fn = self.router.functions.setTradingFee(fee_wad)
            tx = self._build_tx(fn, gas=100_000)
            return self._send_tx(tx)
        except Exception as e:
            raise parse_contract_error(e) from e

    def set_impact_coefficient(self, coeff_wad: int) -> str:
        """Set the impact fee coefficient (owner only). In WAD."""
        self._require_signer()
        try:
            fn = self.router.functions.setImpactCoefficient(coeff_wad)
            tx = self._build_tx(fn, gas=100_000)
            return self._send_tx(tx)
        except Exception as e:
            raise parse_contract_error(e) from e

    def set_protocol_fee_bps(self, bps: int) -> str:
        """Set the protocol fee BPS split (owner only)."""
        self._require_signer()
        try:
            fn = self.router.functions.setProtocolFeeBps(bps)
            tx = self._build_tx(fn, gas=100_000)
            return self._send_tx(tx)
        except Exception as e:
            raise parse_contract_error(e) from e

    def set_min_position_size(self, size_wad: int) -> str:
        """Set the minimum position size (owner only). In WAD."""
        self._require_signer()
        try:
            fn = self.router.functions.setMinPositionSize(size_wad)
            tx = self._build_tx(fn, gas=100_000)
            return self._send_tx(tx)
        except Exception as e:
            raise parse_contract_error(e) from e

    def set_max_position_utilization_bps(self, bps: int) -> str:
        """Set the max per-position utilization cap (owner only). In BPS."""
        self._require_signer()
        try:
            fn = self.router.functions.setMaxPositionUtilizationBps(bps)
            tx = self._build_tx(fn, gas=100_000)
            return self._send_tx(tx)
        except Exception as e:
            raise parse_contract_error(e) from e
