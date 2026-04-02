from .types import (
    ParaFluxConfig, Position, PositionDetails, MarketData,
    VaultState, FeeQuote, OpenParams, InsuranceState, Side,
    ProtocolStats, VolTermStructure, VolSurface,
)
from . import math
from .errors import ParaFluxError


def __getattr__(name):
    """Lazy import ParaFluxClient to avoid requiring web3 at import time."""
    if name == 'ParaFluxClient':
        from .client import ParaFluxClient
        return ParaFluxClient
    raise AttributeError(f'module {__name__!r} has no attribute {name!r}')


__all__ = [
    'ParaFluxClient', 'ParaFluxConfig', 'Position', 'PositionDetails',
    'MarketData', 'VaultState', 'FeeQuote', 'OpenParams', 'InsuranceState',
    'Side', 'ProtocolStats', 'VolTermStructure', 'VolSurface',
    'math', 'ParaFluxError',
]
