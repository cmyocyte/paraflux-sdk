"""Pure-Python WAD arithmetic and power-perp math utilities.

All on-chain values use Python ``int`` with WAD (1e18) precision.
No floating-point is used for intermediate on-chain calculations.
Float conversion helpers are provided for display/UI purposes only.
"""

from .constants import WAD, USDC_SCALE, NORM, POWER, BPS, MAINTENANCE_MARGIN_BPS
from .types import FeeQuote


# ────────────────────────────────────────────────────────────────────
# Scale conversions
# ────────────────────────────────────────────────────────────────────

def wad_to_number(wad: int) -> float:
    """Convert a WAD-scaled int to a human-readable float."""
    return wad / WAD


def number_to_wad(n: float) -> int:
    """Convert a human-readable float to a WAD-scaled int."""
    return int(n * WAD)


def usdc_to_wad(usdc: int) -> int:
    """Convert a USDC 6-decimal int to WAD (18-decimal)."""
    return usdc * USDC_SCALE


def wad_to_usdc(wad: int) -> int:
    """Convert a WAD int to USDC 6-decimal (truncates)."""
    return wad // USDC_SCALE


def number_to_usdc(n: float) -> int:
    """Convert a human-readable float (e.g. 100.50) to USDC 6-decimal int."""
    return int(n * 10**6)


def usdc_to_number(usdc: int) -> float:
    """Convert a USDC 6-decimal int to a human-readable float."""
    return usdc / 10**6


# ────────────────────────────────────────────────────────────────────
# WAD arithmetic
# ────────────────────────────────────────────────────────────────────

def mul_wad(a: int, b: int) -> int:
    """Multiply two WAD values: (a * b) / WAD, truncating."""
    return (a * b) // WAD


def div_wad(a: int, b: int) -> int:
    """Divide two WAD values: (a * WAD) / b, truncating.

    Raises ``ZeroDivisionError`` if ``b`` is zero.
    """
    return (a * WAD) // b


# ────────────────────────────────────────────────────────────────────
# Power-perp index
# ────────────────────────────────────────────────────────────────────

def compute_index(hype_spot_wad: int) -> int:
    """Compute the power-perp index: spot^POWER / NORM.

    For p=2: index = spot^2 / 100, all in WAD.
    """
    return mul_wad(hype_spot_wad, hype_spot_wad) // NORM


def compute_notional(size: int, index: int) -> int:
    """Compute notional value of a position: size * index, in WAD."""
    return mul_wad(size, index)


# ────────────────────────────────────────────────────────────────────
# P&L
# ────────────────────────────────────────────────────────────────────

def compute_pnl(size: int, entry_index: int, current_index: int, is_long: bool) -> int:
    """Compute unrealised P&L for a position (WAD, signed).

    For longs:  pnl = size * (current - entry) / WAD
    For shorts: pnl = size * (entry - current) / WAD
    """
    if is_long:
        delta = current_index - entry_index
    else:
        delta = entry_index - current_index
    return (size * delta) // WAD


# ────────────────────────────────────────────────────────────────────
# Sizing helpers
# ────────────────────────────────────────────────────────────────────

def compute_size_from_leverage(usd_amount: float, leverage: float, current_index: int) -> int:
    """Compute position size (WAD) given USD collateral and leverage.

    size = (usd_amount * leverage) / index_in_usd

    The ``current_index`` is WAD-scaled on-chain index value.
    Returns the WAD-scaled size integer.
    """
    if current_index == 0:
        return 0
    notional_usd = usd_amount * leverage
    # notional_wad / index_wad  => size_wad
    notional_wad = number_to_wad(notional_usd)
    return div_wad(notional_wad, current_index)


# ────────────────────────────────────────────────────────────────────
# Fee estimation
# ────────────────────────────────────────────────────────────────────

def estimate_fee(
    notional: int,
    pool_tvl_wad: int,
    trading_fee_wad: int,
    impact_coeff: int,
) -> FeeQuote:
    """Estimate the trading fee for a given notional size.

    effectiveFee = tradingFee + impactCoefficient * notional / totalAssets

    The impact component is quadratic in position size and protects LPs
    against informed flow.

    Args:
        notional: Position notional in WAD.
        pool_tvl_wad: Vault totalAssets converted to WAD.
        trading_fee_wad: Base trading fee rate in WAD (e.g. 7e14 = 7 bps).
        impact_coeff: Impact coefficient in WAD (e.g. 0.3e18 = 30%).

    Returns:
        A ``FeeQuote`` with the fee breakdown.
    """
    # base_fee = notional * tradingFee / WAD
    base_fee = mul_wad(notional, trading_fee_wad)

    # impact_fee = notional * (impactCoeff * notional / totalAssets) / WAD
    if pool_tvl_wad > 0:
        impact_rate = mul_wad(impact_coeff, div_wad(notional, pool_tvl_wad))
        impact_fee = mul_wad(notional, impact_rate)
    else:
        impact_fee = 0

    total_fee = base_fee + impact_fee

    # effective bps
    if notional > 0:
        effective_bps = (total_fee * BPS) / notional  # float division for display
    else:
        effective_bps = 0.0

    return FeeQuote(
        notional=notional,
        base_fee=base_fee,
        impact_fee=impact_fee,
        total_fee=total_fee,
        effective_bps=float(effective_bps),
    )


# ────────────────────────────────────────────────────────────────────
# Health / margin
# ────────────────────────────────────────────────────────────────────

def compute_health(collateral: int, pnl: int, funding_owed: int, notional: int) -> float:
    """Compute position health ratio.

    equity      = collateral + pnl - funding_owed
    maintenance = notional * MAINTENANCE_MARGIN_BPS / BPS
    health      = equity / maintenance

    Returns a float. Values > 1 mean healthy; <= 1 mean liquidatable.
    """
    maintenance = notional * MAINTENANCE_MARGIN_BPS // BPS
    if maintenance == 0:
        return 0.0
    equity = collateral + pnl - funding_owed
    return equity / maintenance


# ────────────────────────────────────────────────────────────────────
# Funding rate forecast
# ────────────────────────────────────────────────────────────────────

SECONDS_PER_YEAR = 31_557_600


def forecast_funding_rate(
    current_long_oi: int,
    current_short_oi: int,
    additional_size: int,
    is_long: bool,
    base_volatility: int,
    skew_sensitivity: int,
) -> float:
    """Forecast annualised funding rate after adding a position.

    Simulates the impact of adding ``additional_size`` to one side's OI,
    then estimates the funding rate using the protocol's formula.

    Returns:
        Annualised rate as a float (e.g. 0.10 = 10%).
    """
    new_long = current_long_oi + additional_size if is_long else current_long_oi
    new_short = current_short_oi if is_long else current_short_oi + additional_size

    total_oi = new_long + new_short
    if total_oi == 0:
        return 0.0

    skew_wad = (new_long - new_short) * WAD // total_oi

    base_component = base_volatility * base_volatility // WAD
    skew_component = skew_sensitivity * abs(skew_wad) // WAD

    rate_per_sec = base_component + skew_component
    annual_rate = rate_per_sec * SECONDS_PER_YEAR

    return annual_rate / WAD


# ─── Volatility helpers ────────────────────────────────────────────

def variance_to_vol(variance_wad: int) -> float:
    """Convert WAD-scaled annualized variance to vol as float. vol = sqrt(variance)."""
    import math as _math
    return _math.sqrt(wad_to_number(variance_wad))


def vol_to_variance(vol: float) -> int:
    """Convert annualized vol (float) to WAD-scaled variance. variance = vol^2."""
    return number_to_wad(vol * vol)


# ─── Power Perp Greeks (p=2 closed-form) ────────────────────────────

NORM_NUM = 100
DAYS_PER_YEAR = 365.25


def compute_delta(size_wad: int, spot_wad: int) -> float:
    """Delta: dV/dS = 2 * size * S / NORM."""
    return (2 * wad_to_number(size_wad) * wad_to_number(spot_wad)) / NORM_NUM


def compute_gamma(size_wad: int) -> float:
    """Gamma: d²V/dS² = 2 * size / NORM. Constant for p=2."""
    return (2 * wad_to_number(size_wad)) / NORM_NUM


def compute_dollar_gamma(size_wad: int, spot_wad: int) -> float:
    """Dollar P&L from a 1% spot move."""
    gamma = compute_gamma(size_wad)
    spot = wad_to_number(spot_wad)
    return gamma * spot * spot / 200


def compute_vega(notional_usd: float, sigma: float) -> float:
    """Daily dollar vega per 1% vol change."""
    return (2 * sigma * notional_usd / DAYS_PER_YEAR) * 0.01


def compute_theta(notional_usd: float, sigma: float, is_long: bool) -> float:
    """Daily funding cost/income. Negative for longs, positive for shorts."""
    daily = sigma * sigma * notional_usd / DAYS_PER_YEAR
    return -daily if is_long else daily


def compute_all_greeks(size_wad: int, spot_wad: int, sigma: float, is_long: bool) -> dict:
    """Compute all Greeks for a position."""
    index = compute_index(spot_wad)
    notional = wad_to_number(size_wad * index // WAD)
    sign = 1 if is_long else -1
    return {
        'delta': sign * compute_delta(size_wad, spot_wad),
        'gamma': sign * compute_gamma(size_wad),
        'vega': sign * compute_vega(notional, sigma),
        'theta': compute_theta(notional, sigma, is_long),
        'dollar_gamma': sign * compute_dollar_gamma(size_wad, spot_wad),
        'notional': notional,
    }


# ─── Vol Arb Toolkit ────────────────────────────────────────────────

def compute_breakeven_vol(implied_vol: float, hedge_cost_bps: float) -> float:
    """Breakeven realized vol for a short vol position."""
    import math as _math
    implied_var = implied_vol * implied_vol
    annual_hedge_cost = (hedge_cost_bps / 10000) * DAYS_PER_YEAR
    breakeven_var = implied_var - annual_hedge_cost
    return _math.sqrt(breakeven_var) if breakeven_var > 0 else 0


def compute_kelly_fraction(vrp: float, vrp_std: float, max_leverage: float = 3) -> float:
    """Kelly criterion fraction for VRP harvesting (half-Kelly)."""
    if vrp_std <= 0:
        return 0
    kelly = vrp / (vrp_std * vrp_std)
    return max(0, min(kelly / 2, max_leverage))


def compute_expected_vol_pnl(
    notional: float, implied_var: float, expected_realized_var: float, holding_days: float
) -> dict:
    """Expected P&L from a variance position."""
    fraction = holding_days / DAYS_PER_YEAR
    expected_pnl = notional * (expected_realized_var - implied_var) * fraction
    return {
        'expected_pnl': expected_pnl,
        'breakeven': implied_var,
        'daily_pnl': expected_pnl / holding_days if holding_days > 0 else 0,
    }


def compute_correlation(x: list, y: list) -> float:
    """Pearson correlation between two number lists."""
    n = min(len(x), len(y))
    if n < 3:
        return 0
    sum_x = sum(x[:n])
    sum_y = sum(y[:n])
    sum_xy = sum(a * b for a, b in zip(x[:n], y[:n]))
    sum_x2 = sum(a * a for a in x[:n])
    sum_y2 = sum(b * b for b in y[:n])
    import math as _math
    denom = _math.sqrt((n * sum_x2 - sum_x**2) * (n * sum_y2 - sum_y**2))
    if denom == 0:
        return 0
    return (n * sum_xy - sum_x * sum_y) / denom
