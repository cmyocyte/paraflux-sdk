class ParaFluxError(Exception):
    """Base error class for ParaFlux SDK operations."""

    def __init__(self, message: str, code: str, details: dict = None):
        super().__init__(message)
        self.code = code
        self.details = details or {}


ERROR_MAP = {
    'SlippageExceeded': ('Index price moved beyond your slippage limit', 'SLIPPAGE_EXCEEDED'),
    'FeeExceedsCollateral': ('Trading fee exceeds provided collateral', 'FEE_EXCEEDS_COLLATERAL'),
    'DeadlineExpired': ('Transaction deadline has passed', 'DEADLINE_EXPIRED'),
    'ExceedsMaxLeverage': ('Position exceeds maximum 3x leverage', 'MAX_LEVERAGE'),
    'InsufficientMargin': ('Collateral below 20% initial margin requirement', 'INSUFFICIENT_MARGIN'),
    'PositionHealthy': ('Position is healthy and cannot be liquidated', 'POSITION_HEALTHY'),
    'Vault_WithdrawalCooldownActive': ('Must wait 1 hour after deposit before withdrawing', 'COOLDOWN_ACTIVE'),
    'ExceedsMaxPositionSize': ('Position exceeds per-position cap (20% of pool)', 'MAX_POSITION_SIZE'),
    'UtilizationExceeded': ('Pool utilization at capacity (80%)', 'UTILIZATION_EXCEEDED'),
    'ZeroSize': ('Position size must be greater than zero', 'ZERO_SIZE'),
    'ZeroCollateral': ('Collateral must be greater than zero', 'ZERO_COLLATERAL'),
    'SizeBelowMinimum': ('Position size below protocol minimum', 'SIZE_BELOW_MIN'),
    'OracleDeviationBreached': ('Oracle circuit breaker triggered', 'CIRCUIT_BREAKER'),
}


def parse_contract_error(error: Exception) -> ParaFluxError:
    """Parse a web3 contract revert into a human-readable ParaFluxError.

    Matches known custom error names from the contract ABIs against the
    exception message string and returns a friendlier error with an
    identifying code. Falls back to UNKNOWN for unrecognised reverts.
    """
    msg = str(error)
    for name, (message, code) in ERROR_MAP.items():
        if name in msg:
            return ParaFluxError(message, code)
    return ParaFluxError(msg, 'UNKNOWN')
