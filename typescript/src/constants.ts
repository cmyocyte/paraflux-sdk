import { defineChain } from 'viem';
import type { ContractAddresses, VolOracleAddresses } from './types';

// ─── WAD-scale constants ────────────────────────────────────────────
export const WAD = 10n ** 18n;
export const USDC_SCALE = 10n ** 12n;  // multiply 6-dec by this to get 18-dec
export const NORM = 100n;
export const POWER = 2n;
export const BPS = 10000n;

// ─── Margin / leverage constants ────────────────────────────────────
export const MAINTENANCE_MARGIN_BPS = 1500n;  // 15%
export const INITIAL_MARGIN_BPS = 2000n;       // 20%
export const LIQUIDATION_BONUS_BPS = 500n;     // 5%
export const MAX_LEVERAGE = 3n;
export const WITHDRAWAL_COOLDOWN = 3600;       // 1 hour in seconds

// ─── Fee defaults ───────────────────────────────────────────────────
export const DEFAULT_TRADING_FEE = 7n * WAD / 10000n;         // 7 bps (0.07%)
export const DEFAULT_IMPACT_COEFF = 3n * WAD / 10n;           // 0.3e18 (30%)
export const DEFAULT_PROTOCOL_FEE_BPS = 2000n;                // 20%
export const DEFAULT_INSURANCE_FEE_BPS = 500n;                // 5%

// ─── Chain definitions ──────────────────────────────────────────────
export const hyperliquidTestnet = defineChain({
  id: 998,
  name: 'HyperEVM Testnet',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.hyperliquid-testnet.xyz/evm'] } },
  contracts: {
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' as `0x${string}` },
  },
});

export const hyperliquidMainnet = defineChain({
  id: 999,
  name: 'HyperEVM',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.hyperliquid.xyz/evm'] } },
  contracts: {
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' as `0x${string}` },
  },
});

// ─── USDC token addresses ───────────────────────────────────────────
export const USDC_TESTNET = '0x2B3370eE501B4a559b57D449569354196457D8Ab' as const;
export const USDC_MAINNET = '0xb88339CB7199b77E23DB6E890353E22632Ba630f' as const;

// ─── Vol oracle addresses (live on mainnet, accumulating data) ───────
export const MAINNET_VOL_ORACLES: VolOracleAddresses = {
  BTC:    '0x38d64bfaF0140B9678675a6c6922CEDADAFA059E',
  ETH:    '0x9b4cC61A104F7DF3aA0B8F8BF1c21062A7C211F3',
  SOL:    '0x7f25526576c40758Ef70D42e82166d37b4e2E2E1',
  HYPE:   '0xf4d699b21d482732222412297cFc652f70e62BC0',
  XYZ100: '0x592d1Cd3d0c20E8EE41F0Cfe2F081346d0DE0B30',
  TSLA:   '0x97416F15e47A2FA91D7cA858a6Ba707F38657748',
  GOLD:   '0x21e8FE4A97c2DA1DfAc7543B44eCC59EE5433Cff',
  SILVER: '0xd89aF3011eFE37dAc812d9De10b17a6E4725d387',
  EURUSD: '0x206d1366c108C90536d330Befc73B50870698466',
};

export const TESTNET_VOL_ORACLES: VolOracleAddresses = {};

// ─── Placeholder contract addresses (update after deployment) ───────
export const TESTNET_ADDRESSES: ContractAddresses = {
  router: '0x0000000000000000000000000000000000000000',
  oracle: '0x0000000000000000000000000000000000000000',
  fundingEngine: '0x0000000000000000000000000000000000000000',
  positionEngine: '0x0000000000000000000000000000000000000000',
  lpVault: '0x0000000000000000000000000000000000000000',
  liquidationEngine: '0x0000000000000000000000000000000000000000',
  insuranceFund: '0x0000000000000000000000000000000000000000',
  usdc: USDC_TESTNET,
  volOracles: TESTNET_VOL_ORACLES,
};

export const MAINNET_ADDRESSES: ContractAddresses = {
  router: '0x0000000000000000000000000000000000000000',
  oracle: '0x0000000000000000000000000000000000000000',
  fundingEngine: '0x0000000000000000000000000000000000000000',
  positionEngine: '0x0000000000000000000000000000000000000000',
  lpVault: '0x0000000000000000000000000000000000000000',
  liquidationEngine: '0x0000000000000000000000000000000000000000',
  insuranceFund: '0x0000000000000000000000000000000000000000',
  usdc: USDC_MAINNET,
  volOracles: MAINNET_VOL_ORACLES,
};
