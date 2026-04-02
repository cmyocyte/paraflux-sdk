// ─── Main client ────────────────────────────────────────────────────
export { ParaFluxClient } from './client';

// ─── Types ──────────────────────────────────────────────────────────
export type {
  ParaFluxConfig,
  Position,
  PositionDetails,
  MarketData,
  VaultState,
  FeeQuote,
  OpenParams,
  InsuranceState,
  ProtocolStats,
  ContractAddresses,
  TxResult,
  VolAsset,
  VolOracleAddresses,
  VolTermStructure,
  VolSurface,
  Greeks,
  VolObservation,
  FundingObservation,
  CorrelationMatrix,
  VarSwapPosition,
  VarSwapPnL,
  VarSwapMarketData,
} from './types';

// ─── Math utilities ─────────────────────────────────────────────────
export * as math from './math';

// ─── Error handling ─────────────────────────────────────────────────
export { ParaFluxError, parseContractError } from './errors';

// ─── Constants ──────────────────────────────────────────────────────
export {
  WAD,
  NORM,
  POWER,
  USDC_SCALE,
  BPS,
  MAX_LEVERAGE,
  MAINTENANCE_MARGIN_BPS,
  INITIAL_MARGIN_BPS,
  LIQUIDATION_BONUS_BPS,
  WITHDRAWAL_COOLDOWN,
  DEFAULT_TRADING_FEE,
  DEFAULT_IMPACT_COEFF,
  DEFAULT_PROTOCOL_FEE_BPS,
  DEFAULT_INSURANCE_FEE_BPS,
  hyperliquidTestnet,
  hyperliquidMainnet,
  USDC_TESTNET,
  USDC_MAINNET,
  TESTNET_ADDRESSES,
  MAINNET_ADDRESSES,
  MAINNET_VOL_ORACLES,
  TESTNET_VOL_ORACLES,
} from './constants';
