from dataclasses import dataclass, field
from typing import Optional, Dict, Literal
from enum import Enum

# Supported asset identifiers for vol oracle queries
VolAsset = Literal['BTC', 'ETH', 'SOL', 'HYPE', 'XYZ100', 'TSLA', 'GOLD', 'SILVER', 'EURUSD']


class Side(Enum):
    """Position side: LONG (0) or SHORT (1)."""
    LONG = 0
    SHORT = 1


@dataclass
class ContractAddresses:
    """Deployed contract addresses for a ParaFlux deployment."""
    router: str
    oracle: str
    funding_engine: str
    position_engine: str
    lp_vault: str
    liquidation_engine: str
    insurance_fund: str
    usdc: str
    vol_oracles: Optional[Dict[str, str]] = field(default_factory=dict)


@dataclass
class ParaFluxConfig:
    """Configuration for initialising a ParaFluxClient.

    Args:
        chain_id: HyperEVM chain ID (998 for testnet, 999 for mainnet).
        rpc_url: JSON-RPC endpoint URL.
        private_key: Optional hex-encoded private key for write operations.
        contracts: Optional explicit contract addresses; auto-resolved from
            chain_id when omitted.
    """
    chain_id: int  # 998 or 999
    rpc_url: str
    private_key: Optional[str] = None
    contracts: Optional[ContractAddresses] = None


@dataclass
class Position:
    """Raw on-chain position data."""
    size: int              # WAD
    entry_index: int       # WAD
    collateral: int        # WAD
    entry_funding_accum: int  # WAD, signed
    side: Side
    last_interaction: int  # unix timestamp


@dataclass
class PositionDetails:
    """Enriched position with computed P&L and health metrics."""
    position: Position
    unrealized_pnl: int    # WAD, signed
    funding_owed: int      # WAD, signed
    current_index: int     # WAD
    health: float          # margin ratio (0-1+)
    liquidation_price: int # WAD  (HYPE spot price at liquidation)
    is_healthy: bool


@dataclass
class MarketData:
    """Current market state snapshot."""
    current_index: int     # WAD  (HYPE_spot^2 / NORM)
    hype_spot: int         # WAD
    ema_index: int         # WAD
    funding_rate: int      # WAD per second, signed
    long_oi: int           # WAD
    short_oi: int          # WAD
    skew: float            # normalised skew, -1 to 1


@dataclass
class VaultState:
    """LP vault state snapshot."""
    total_assets: int      # USDC 6-dec
    total_supply: int      # WAD (shares)
    utilization: float     # 0 to 1
    share_price: float     # USD per share
    available_liquidity: int  # WAD


@dataclass
class FeeQuote:
    """Breakdown of fees for a prospective trade."""
    notional: int          # WAD
    base_fee: int          # WAD
    impact_fee: int        # WAD
    total_fee: int         # WAD
    effective_bps: float   # total fee as basis points of notional


@dataclass
class OpenParams:
    """Parameters for opening or sizing a new position.

    Provide *either* ``usd_amount`` + ``leverage`` *or* ``size`` directly.
    """
    is_long: bool
    usd_amount: Optional[float] = None
    leverage: Optional[float] = None
    size: Optional[float] = None
    slippage_bps: int = 50
    deadline: Optional[int] = None


@dataclass
class InsuranceState:
    """Insurance fund state snapshot."""
    balance: int           # USDC 6-dec
    target_size: int       # USDC 6-dec
    is_full: bool
    funding_ratio: float   # 0 to 1


@dataclass
class ProtocolStats:
    """Aggregate protocol statistics."""
    total_collateral_locked: int   # USDC 6-dec
    total_trader_pnl: int          # WAD, signed
    accumulated_fees: int          # USDC 6-dec
    total_bad_debt: int            # USDC 6-dec
    total_positions: int
    cumulative_funding: int        # WAD


# ─── Volatility Oracle Types ────────────────────────────────────────

@dataclass
class VolTermStructure:
    """Multi-window vol term structure from on-chain oracle."""
    var_1d: int    # 1-day windowed average annualized variance, WAD
    var_7d: int    # 7-day windowed average, WAD
    var_30d: int   # 30-day windowed average, WAD
    vol_of_vol: int  # std dev of variance over 1d window, WAD


@dataclass
class VolSurface:
    """Complete volatility surface snapshot for a single asset."""
    asset: str
    term_structure: VolTermStructure
    forward_variance: int     # WAD, 0 in backwardation
    implied_vol: float        # from funding rate (0.65 = 65%)
    effective_implied_vol: float
    vol_risk_premium: float   # implied - realized, positive = overpriced
    realized_vol_1d: float    # sqrt(var_1d)
    observation_count: int
    last_observed_spot: int   # WAD
    is_initialized: bool
