/**
 * Structured error type for ParaFlux protocol contract errors.
 * Maps Solidity custom errors to human-readable messages.
 */
export class ParaFluxError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ParaFluxError';
  }
}

// ─── Solidity custom error -> human-readable mapping ────────────────

const ERROR_MAP: Record<string, { message: string; code: string }> = {
  SlippageExceeded: {
    message: 'Index price moved beyond your slippage limit',
    code: 'SLIPPAGE_EXCEEDED',
  },
  FeeExceedsCollateral: {
    message: 'Trading fee exceeds provided collateral — increase collateral or reduce size',
    code: 'FEE_EXCEEDS_COLLATERAL',
  },
  DeadlineExpired: {
    message: 'Transaction deadline has passed',
    code: 'DEADLINE_EXPIRED',
  },
  ExceedsMaxLeverage: {
    message: 'Position exceeds maximum 3x leverage',
    code: 'MAX_LEVERAGE',
  },
  InsufficientMargin: {
    message: 'Collateral below 20% initial margin requirement',
    code: 'INSUFFICIENT_MARGIN',
  },
  PositionHealthy: {
    message: 'Position is healthy and cannot be liquidated',
    code: 'POSITION_HEALTHY',
  },
  Vault_WithdrawalCooldownActive: {
    message: 'Must wait 1 hour after deposit before withdrawing',
    code: 'COOLDOWN_ACTIVE',
  },
  ExceedsMaxPositionSize: {
    message: 'Position exceeds per-position cap (20% of pool)',
    code: 'MAX_POSITION_SIZE',
  },
  UtilizationExceeded: {
    message: 'Pool utilization at capacity (80%)',
    code: 'UTILIZATION_EXCEEDED',
  },
  ZeroSize: {
    message: 'Position size must be greater than zero',
    code: 'ZERO_SIZE',
  },
  ZeroCollateral: {
    message: 'Collateral must be greater than zero',
    code: 'ZERO_COLLATERAL',
  },
  SizeBelowMinimum: {
    message: 'Position size below protocol minimum',
    code: 'SIZE_BELOW_MIN',
  },
  OracleDeviationBreached: {
    message: 'Oracle circuit breaker triggered — price deviation too large',
    code: 'CIRCUIT_BREAKER',
  },
  ImpliedVolOracle_IntervalNotElapsed: {
    message: 'Minimum observation interval has not elapsed (default 5 minutes)',
    code: 'VOL_INTERVAL_NOT_ELAPSED',
  },
  ImpliedVolOracle_ZeroAddress: {
    message: 'Zero address provided for vol oracle dependency',
    code: 'VOL_ZERO_ADDRESS',
  },
  ImpliedVolOracle_CallerNotAdmin: {
    message: 'Caller is not the vol oracle admin',
    code: 'VOL_NOT_ADMIN',
  },
  ImpliedVolOracle_IntervalTooLarge: {
    message: 'Observation interval exceeds maximum (1 hour)',
    code: 'VOL_INTERVAL_TOO_LARGE',
  },
};

/**
 * Parse a contract revert error into a structured ParaFluxError.
 *
 * Scans the stringified error for known Solidity custom error names
 * and returns a human-readable ParaFluxError.  Falls back to UNKNOWN
 * if no match is found.
 */
export function parseContractError(error: unknown): ParaFluxError {
  const msg = String(error);

  for (const [name, info] of Object.entries(ERROR_MAP)) {
    if (msg.includes(name)) {
      return new ParaFluxError(info.message, info.code);
    }
  }

  return new ParaFluxError(msg, 'UNKNOWN');
}
