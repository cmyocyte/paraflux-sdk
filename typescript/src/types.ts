// ─── Contract address map ───────────────────────────────────────────
export interface ContractAddresses {
  router: `0x${string}`;
  oracle: `0x${string}`;
  fundingEngine: `0x${string}`;
  positionEngine: `0x${string}`;
  lpVault: `0x${string}`;
  liquidationEngine: `0x${string}`;
  insuranceFund: `0x${string}`;
  usdc: `0x${string}`;
  /** Optional vol oracle addresses by asset. Omit for no vol data. */
  volOracles?: VolOracleAddresses;
  /** Optional variance swap router address. */
  varSwapRouter?: `0x${string}`;
  /** Optional variance swap engine address. */
  varSwapEngine?: `0x${string}`;
}

// ─── SDK configuration ─────────────────────────────────────────────
export interface ParaFluxConfig {
  /** Chain ID — 998 for testnet, 999 for mainnet. */
  chainId: 998 | 999;
  /** JSON-RPC endpoint URL. */
  rpcUrl: string;
  /** Hex-encoded private key for write operations. Omit for read-only. */
  privateKey?: `0x${string}`;
  /** Override default contract addresses. */
  contracts?: ContractAddresses;
}

// ─── Position types ─────────────────────────────────────────────────
export interface Position {
  /** Position size in WAD (1e18). */
  size: bigint;
  /** Index (spot^2/NORM) at which the position was opened, WAD. */
  entryIndex: bigint;
  /** Collateral locked for this position, WAD. */
  collateral: bigint;
  /** Cumulative funding accumulator value at entry, WAD (signed). */
  entryFundingAccum: bigint;
  /** Direction. */
  side: 'LONG' | 'SHORT';
  /** Block timestamp of last interaction (open / add / remove collateral). */
  lastInteraction: number;
}

export interface PositionDetails {
  /** Raw on-chain position data. */
  position: Position;
  /** Unrealized price P&L, WAD (signed). */
  unrealizedPnL: bigint;
  /** Funding payment owed (positive = trader pays), WAD (signed). */
  fundingOwed: bigint;
  /** Current power index (spot^2/NORM), WAD. */
  currentIndex: bigint;
  /** Health ratio: equity / maintenance margin. > 1 means healthy. */
  health: number;
  /** HYPE spot price at which the position would be liquidated, WAD. */
  liquidationPrice: bigint;
  /** Whether position is above maintenance margin. */
  isHealthy: boolean;
}

// ─── Market data ────────────────────────────────────────────────────
export interface MarketData {
  /** Current power index (spot^2/NORM), WAD. */
  currentIndex: bigint;
  /** Current HYPE spot price, WAD. */
  hypeSpot: bigint;
  /** Exponential moving average of the index, WAD (view-only / simulated). */
  emaIndex: bigint;
  /** Current funding rate (signed), WAD. Positive = longs pay shorts. */
  fundingRate: bigint;
  /** Total long open interest in WAD. */
  longOI: bigint;
  /** Total short open interest in WAD. */
  shortOI: bigint;
  /** OI skew as a float: (longOI - shortOI) / (longOI + shortOI). */
  skew: number;
}

// ─── Vault / LP state ───────────────────────────────────────────────
export interface VaultState {
  /** Total assets in the vault, 6-dec USDC. */
  totalAssets: bigint;
  /** Total LP share supply, WAD. */
  totalSupply: bigint;
  /** Pool utilization ratio (0-1 as a float). */
  utilization: number;
  /** Price of one LP share in USDC terms (float). */
  sharePrice: number;
  /** Available (unlocked) liquidity, 6-dec USDC. */
  availableLiquidity: bigint;
}

// ─── Fee estimation ─────────────────────────────────────────────────
export interface FeeQuote {
  /** Notional value of the trade, WAD. */
  notional: bigint;
  /** Base (flat) trading fee, WAD. */
  baseFee: bigint;
  /** Price-impact fee, WAD. */
  impactFee: bigint;
  /** Total fee (base + impact), WAD. */
  totalFee: bigint;
  /** Effective fee in basis points. */
  effectiveBps: number;
}

// ─── Open-position parameters ───────────────────────────────────────
export interface OpenParams {
  /** Direction: true = long, false = short. */
  isLong: boolean;
  /** Collateral in USD (float). Provide this + leverage OR size. */
  usdAmount?: number;
  /** Leverage multiplier (max 3). */
  leverage?: number;
  /** Explicit position size in WAD units (overrides usdAmount + leverage). */
  size?: bigint;
  /** Slippage tolerance in bps (default 100 = 1%). */
  slippageBps?: number;
  /** Unix timestamp deadline (default: now + 300s). */
  deadline?: number;
}

// ─── Insurance fund ─────────────────────────────────────────────────
export interface InsuranceState {
  /** Current USDC balance of the insurance fund, 6-dec. */
  balance: bigint;
  /** Target size the fund aims to hold, 6-dec USDC. */
  targetSize: bigint;
  /** Whether the fund has reached its target. */
  isFull: boolean;
  /** balance / targetSize as a WAD fraction. */
  fundingRatio: number;
}

// ─── Protocol statistics ────────────────────────────────────────────

/** Aggregate protocol statistics. */
export interface ProtocolStats {
  /** Total collateral locked (USDC 6-dec). */
  totalCollateralLocked: bigint;
  /** Total trader P&L (WAD, signed). */
  totalTraderPnL: bigint;
  /** Total accumulated fees (USDC 6-dec). */
  accumulatedFees: bigint;
  /** Total bad debt absorbed (USDC 6-dec). */
  totalBadDebt: bigint;
  /** Total active positions. */
  totalPositions: bigint;
  /** Current funding accumulator (WAD). */
  cumulativeFunding: bigint;
}

// ─── Transaction result ─────────────────────────────────────────────
export interface TxResult {
  /** Transaction hash. */
  hash: `0x${string}`;
}

// ─── Volatility oracle ─────────────────────────────────────────────

/** Supported asset identifiers for vol oracle queries. */
export type VolAsset = 'BTC' | 'ETH' | 'SOL' | 'HYPE' | 'XYZ100' | 'TSLA' | 'GOLD' | 'SILVER' | 'EURUSD';

/** Vol oracle addresses keyed by asset. */
export type VolOracleAddresses = Partial<Record<VolAsset, `0x${string}`>>;

/** Vol term structure from on-chain oracle (1d, 7d, 30d + vol-of-vol). */
export interface VolTermStructure {
  /** 1-day windowed average annualized variance, WAD. */
  var1d: bigint;
  /** 7-day windowed average annualized variance, WAD. */
  var7d: bigint;
  /** 30-day windowed average annualized variance, WAD. */
  var30d: bigint;
  /** Vol-of-vol: std deviation of variance over 1d window, WAD. */
  volOfVol: bigint;
}

/** Complete volatility surface snapshot for a single asset. */
export interface VolSurface {
  /** Asset this surface is for. */
  asset: VolAsset;
  /** Multi-window term structure. */
  termStructure: VolTermStructure;
  /** Forward variance between 1d and 7d windows, WAD. 0 in backwardation. */
  forwardVariance: bigint;
  /** Base implied vol (from funding rate, no skew), as float (0.65 = 65%). */
  impliedVol: number;
  /** Effective implied vol including skew premium, as float. */
  effectiveImpliedVol: number;
  /** Vol risk premium (implied - realized), as float. Positive = vol overpriced. */
  volRiskPremium: number;
  /** Current 1d realized vol = sqrt(var1d), as float. */
  realizedVol1d: number;
  /** Number of observations recorded by the oracle. */
  observationCount: bigint;
  /** Last observed spot price, WAD. */
  lastObservedSpot: bigint;
  /** True once at least one observation has been recorded. */
  isInitialized: boolean;
}

// ─── Greeks ────────────────────────────────────────────────────────

/** Power perp position Greeks (p=2 closed-form). */
export interface Greeks {
  /** ∂V/∂S — dollar change per $1 spot move. */
  delta: number;
  /** ∂²V/∂S² — how delta changes per $1 spot move (CONSTANT for p=2). */
  gamma: number;
  /** Dollar P&L from a 1% spot move. */
  dollarGamma: number;
  /** Daily funding cost sensitivity to 1% vol change. */
  vega: number;
  /** Daily funding cost/income (positive = income for shorts). */
  theta: number;
  /** Position notional in USD. */
  notional: number;
}

// ─── Historical data ───────────────────────────────────────────────

/** A single vol oracle observation from on-chain event logs. */
export interface VolObservation {
  /** Unix timestamp of the observation. */
  timestamp: number;
  /** Spot price at observation, as float. */
  spotPrice: number;
  /** Log return ln(S_new/S_old), as float. */
  logReturn: number;
  /** Windowed average variance at this observation, annualized float. */
  currentVariance: number;
  /** Instantaneous variance of this observation, annualized float. */
  instantVariance: number;
  /** Realized vol = sqrt(currentVariance). */
  realizedVol: number;
  /** Block number. */
  blockNumber: bigint;
}

/** A single funding accrual event from on-chain logs. */
export interface FundingObservation {
  /** Unix timestamp. */
  timestamp: number;
  /** Funding rate (signed), annualized float. */
  fundingRate: number;
  /** Cumulative funding accumulator value, WAD. */
  cumulativeFunding: bigint;
  /** Long open interest at this point, WAD. */
  longOI: bigint;
  /** Short open interest, WAD. */
  shortOI: bigint;
  /** Block number. */
  blockNumber: bigint;
}

// ─── Correlation ───────────────────────────────────────────────────

/** Cross-asset vol correlation matrix. */
export interface CorrelationMatrix {
  /** Assets included in the matrix. */
  assets: VolAsset[];
  /** Pairwise correlation matrix[i][j] between assets[i] and assets[j]. */
  matrix: number[][];
  /** Window over which correlation was computed. */
  window: {
    fromBlock: bigint;
    toBlock: bigint;
    observations: number;
  };
}

// ─── Variance Swaps ────────────────────────────────────────────────

/** Variance swap position details. */
export interface VarSwapPosition {
  /** Position notional, WAD. */
  notional: bigint;
  /** Variance at entry (strike), WAD. */
  strikeVariance: bigint;
  /** Collateral posted, WAD. */
  collateral: bigint;
  /** Funding accumulator at entry. */
  entryFundingAccum: bigint;
  /** Direction. */
  side: 'LONG' | 'SHORT';
  /** Cumulative variance snapshot at entry. */
  entryCumVariance: bigint;
  /** Observation count at entry. */
  entryObsCount: bigint;
  /** Realized variance since entry, as float. */
  realizedVarianceSoFar: number;
}

/** Variance swap P&L breakdown. */
export interface VarSwapPnL {
  /** Price P&L: notional × (currentVar - strikeVar), WAD signed. */
  pricePnL: bigint;
  /** Funding owed (signed), WAD. */
  fundingOwed: bigint;
  /** Net P&L after funding, WAD signed. */
  netPnL: bigint;
  /** Realized vol since entry = sqrt(realizedVariance). */
  unrealizedVol: number;
}

/** Variance swap market data. */
export interface VarSwapMarketData {
  /** Current windowed realized variance, WAD. */
  currentVariance: bigint;
  /** Implied variance from funding rate, WAD. */
  impliedVariance: bigint;
  /** Var swap funding rate, annualized float. */
  varSwapFundingRate: number;
  /** Long OI on var swaps, WAD. */
  longOI: bigint;
  /** Short OI on var swaps, WAD. */
  shortOI: bigint;
}
