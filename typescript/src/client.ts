import {
  createPublicClient,
  createWalletClient,
  http,
  type PublicClient,
  type WalletClient,
  type Chain,
  type Account,
  type Address,
  type Hash,
  maxUint256,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import {
  hyperliquidTestnet,
  hyperliquidMainnet,
  TESTNET_ADDRESSES,
  MAINNET_ADDRESSES,
  BPS,
} from './constants';
import type {
  ParaFluxConfig,
  ContractAddresses,
  Position,
  PositionDetails,
  MarketData,
  VaultState,
  FeeQuote,
  OpenParams,
  InsuranceState,
  TxResult,
  VolAsset,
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
import {
  wadToNumber,
  numberToWad,
  usdcToWad,
  wadToUsdc,
  numberToUsdc,
  usdcToNumber,
  divWad,
  computeNotional,
  computePnL,
  computeSizeFromLeverage,
  estimateFee,
  computeHealth,
  varianceToVol,
} from './math';
import { parseContractError, ParaFluxError } from './errors';

import { routerAbi } from './abi/router';
import { oracleAbi } from './abi/oracle';
import { fundingAbi } from './abi/funding';
import { positionsAbi } from './abi/positions';
import { vaultAbi } from './abi/vault';
import { liquidationAbi } from './abi/liquidation';
import { insuranceAbi } from './abi/insurance';
import { erc20Abi } from './abi/erc20';
import { volOracleAbi } from './abi/volOracle';
import { varSwapRouterAbi, varSwapEngineAbi } from './abi/varSwap';

// ─── Side enum (matches Solidity: 0 = NONE, 1 = LONG, 2 = SHORT) ──
const SIDE_LONG = 1;
const SIDE_SHORT = 2;

/**
 * Main SDK client for the HYPE^2 Power Perpetual protocol.
 *
 * Provides read-only market data methods (no private key required) and
 * write methods for opening/closing positions and LP vault operations
 * (private key required).
 */
export class ParaFluxClient {
  public readonly publicClient: PublicClient;
  public readonly walletClient: WalletClient | null;
  public readonly account: Account | null;
  public readonly chain: Chain;
  public readonly addresses: ContractAddresses;

  constructor(config: ParaFluxConfig) {
    // Resolve chain
    this.chain = config.chainId === 998
      ? hyperliquidTestnet
      : hyperliquidMainnet;

    // Resolve contract addresses
    this.addresses = config.contracts
      ?? (config.chainId === 998 ? TESTNET_ADDRESSES : MAINNET_ADDRESSES);

    // Public (read-only) client
    this.publicClient = createPublicClient({
      chain: this.chain,
      transport: http(config.rpcUrl),
    }) as PublicClient;

    // Wallet (write) client — optional
    if (config.privateKey) {
      this.account = privateKeyToAccount(config.privateKey);
      this.walletClient = createWalletClient({
        account: this.account,
        chain: this.chain,
        transport: http(config.rpcUrl),
      });
    } else {
      this.account = null;
      this.walletClient = null;
    }
  }

  // ────────────────────────────────────────────────────────────────────
  //  Read methods
  // ────────────────────────────────────────────────────────────────────

  /**
   * Fetch current market data: index, spot price, EMA, funding rate, OI.
   *
   * Uses `simulateEmaIndex()` (a view function) instead of `getEmaIndex()`
   * which is state-changing and would revert when called via eth_call in
   * some edge-cases.
   */
  async getMarketData(): Promise<MarketData> {
    const results = await this.publicClient.multicall({
      contracts: [
        {
          address: this.addresses.oracle,
          abi: oracleAbi,
          functionName: 'getIndex',
        },
        {
          address: this.addresses.oracle,
          abi: oracleAbi,
          functionName: 'getHypeSpot',
        },
        {
          address: this.addresses.oracle,
          abi: oracleAbi,
          functionName: 'simulateEmaIndex',
        },
        {
          address: this.addresses.positionEngine,
          abi: positionsAbi,
          functionName: 'getOpenInterest',
        },
      ],
    });

    const currentIndex = results[0].result as bigint;
    const hypeSpot = results[1].result as bigint;
    const emaIndex = results[2].result as bigint;
    const [longOI, shortOI] = results[3].result as readonly [bigint, bigint];

    const fundingRate = await this.publicClient.readContract({
      address: this.addresses.fundingEngine,
      abi: fundingAbi,
      functionName: 'getCurrentFundingRate',
      args: [longOI, shortOI],
    }) as bigint;

    const totalOI = longOI + shortOI;
    const skew = totalOI > 0n
      ? Number(longOI - shortOI) / Number(totalOI)
      : 0;

    return {
      currentIndex,
      hypeSpot,
      emaIndex,
      fundingRate,
      longOI,
      shortOI,
      skew,
    };
  }

  /**
   * Fetch current LP vault state: TVL, share supply, utilization, share price.
   */
  async getVaultState(): Promise<VaultState> {
    const [totalAssets, totalSupply, utilizationWad, availableLiquidity] =
      await Promise.all([
        this.publicClient.readContract({
          address: this.addresses.lpVault,
          abi: vaultAbi,
          functionName: 'totalAssets',
        }) as Promise<bigint>,
        this.publicClient.readContract({
          address: this.addresses.lpVault,
          abi: vaultAbi,
          functionName: 'totalSupply',
        }) as Promise<bigint>,
        this.publicClient.readContract({
          address: this.addresses.lpVault,
          abi: vaultAbi,
          functionName: 'utilization',
        }) as Promise<bigint>,
        this.publicClient.readContract({
          address: this.addresses.lpVault,
          abi: vaultAbi,
          functionName: 'availableLiquidity',
        }) as Promise<bigint>,
      ]);

    // sharePrice = totalAssets (6-dec) / totalSupply (WAD)
    const sharePrice = totalSupply > 0n
      ? usdcToNumber(totalAssets) / wadToNumber(totalSupply)
      : 1;

    const utilization = wadToNumber(utilizationWad);

    return {
      totalAssets,
      totalSupply,
      utilization,
      sharePrice,
      availableLiquidity,
    };
  }

  /**
   * Fetch a trader's position with computed P&L, health, and liquidation price.
   * Returns null if the trader has no position on the given side.
   */
  async getPosition(
    trader: Address,
    isLong: boolean,
  ): Promise<PositionDetails | null> {
    // Read raw position
    const raw = await this.publicClient.readContract({
      address: this.addresses.positionEngine,
      abi: positionsAbi,
      functionName: 'getPosition',
      args: [trader, isLong],
    }) as readonly [bigint, bigint, bigint, bigint, number, number];

    const [size, entryIndex, collateral, entryFundingAccum, sideEnum, lastInteraction] = raw;

    // No position
    if (size === 0n) return null;

    const side = sideEnum === SIDE_LONG ? 'LONG' as const : 'SHORT' as const;

    // Read current index
    const currentIndex = await this.publicClient.readContract({
      address: this.addresses.oracle,
      abi: oracleAbi,
      functionName: 'simulateEmaIndex',
    }) as bigint;

    // Compute unrealized P&L
    const unrealizedPnL = computePnL(size, entryIndex, currentIndex, isLong);

    // Compute funding owed
    const fundingOwed = await this.publicClient.readContract({
      address: this.addresses.fundingEngine,
      abi: fundingAbi,
      functionName: 'getFundingOwed',
      args: [size, isLong, entryFundingAccum],
    }) as bigint;

    // Compute notional at current index
    const notional = computeNotional(size, currentIndex);

    // Compute health
    const health = computeHealth(collateral, unrealizedPnL, fundingOwed, notional);
    const isHealthy = health > 1;

    // Get liquidation price (returns HYPE spot price in WAD)
    const liquidationPrice = await this.publicClient.readContract({
      address: this.addresses.liquidationEngine,
      abi: liquidationAbi,
      functionName: 'getLiquidationPrice',
      args: [trader, isLong],
    }) as bigint;

    const position: Position = {
      size,
      entryIndex,
      collateral,
      entryFundingAccum,
      side,
      lastInteraction: Number(lastInteraction),
    };

    return {
      position,
      unrealizedPnL,
      fundingOwed,
      currentIndex,
      health,
      liquidationPrice,
      isHealthy,
    };
  }

  /**
   * Estimate the trading fee for a given trade.
   */
  async estimateFee(params: {
    size?: bigint;
    usdAmount?: number;
    leverage?: number;
  }): Promise<FeeQuote> {
    // Read current market state in parallel
    const [currentIndex, tradingFeeWad, impactCoeff, totalAssetsUsdc] =
      await Promise.all([
        this.publicClient.readContract({
          address: this.addresses.oracle,
          abi: oracleAbi,
          functionName: 'getIndex',
        }) as Promise<bigint>,
        this.publicClient.readContract({
          address: this.addresses.router,
          abi: routerAbi,
          functionName: 'tradingFee',
        }) as Promise<bigint>,
        this.publicClient.readContract({
          address: this.addresses.router,
          abi: routerAbi,
          functionName: 'impactCoefficient',
        }) as Promise<bigint>,
        this.publicClient.readContract({
          address: this.addresses.lpVault,
          abi: vaultAbi,
          functionName: 'totalAssets',
        }) as Promise<bigint>,
      ]);

    // Determine size
    let size: bigint;
    if (params.size !== undefined) {
      size = params.size;
    } else if (params.usdAmount !== undefined && params.leverage !== undefined) {
      size = computeSizeFromLeverage(params.usdAmount, params.leverage, currentIndex);
    } else {
      throw new ParaFluxError(
        'Provide either size or usdAmount + leverage',
        'INVALID_PARAMS',
      );
    }

    const notional = computeNotional(size, currentIndex);
    const poolTvlWad = usdcToWad(totalAssetsUsdc);

    return estimateFee(notional, poolTvlWad, tradingFeeWad, impactCoeff);
  }

  /**
   * Check if a position is liquidatable.
   */
  async isLiquidatable(
    trader: Address,
    isLong: boolean,
  ): Promise<{ liquidatable: boolean; remainingMargin: bigint }> {
    const result = await this.publicClient.readContract({
      address: this.addresses.liquidationEngine,
      abi: liquidationAbi,
      functionName: 'isLiquidatable',
      args: [trader, isLong],
    }) as readonly [boolean, bigint];

    return {
      liquidatable: result[0],
      remainingMargin: result[1],
    };
  }

  /**
   * Get the HYPE spot price at which a position would be liquidated.
   * Returns the price as a float (USD).
   */
  async getLiquidationPrice(
    trader: Address,
    isLong: boolean,
  ): Promise<number> {
    const price = await this.publicClient.readContract({
      address: this.addresses.liquidationEngine,
      abi: liquidationAbi,
      functionName: 'getLiquidationPrice',
      args: [trader, isLong],
    }) as bigint;

    return wadToNumber(price);
  }

  /**
   * Fetch the current insurance fund state.
   */
  async getInsuranceState(): Promise<InsuranceState> {
    const [balance, targetSize, isFull, fundingRatioWad] = await Promise.all([
      this.publicClient.readContract({
        address: this.addresses.insuranceFund,
        abi: insuranceAbi,
        functionName: 'balance',
      }) as Promise<bigint>,
      this.publicClient.readContract({
        address: this.addresses.insuranceFund,
        abi: insuranceAbi,
        functionName: 'targetSize',
      }) as Promise<bigint>,
      this.publicClient.readContract({
        address: this.addresses.insuranceFund,
        abi: insuranceAbi,
        functionName: 'isFull',
      }) as Promise<boolean>,
      this.publicClient.readContract({
        address: this.addresses.insuranceFund,
        abi: insuranceAbi,
        functionName: 'fundingRatio',
      }) as Promise<bigint>,
    ]);

    return {
      balance,
      targetSize,
      isFull,
      fundingRatio: wadToNumber(fundingRatioWad),
    };
  }

  // ────────────────────────────────────────────────────────────────────
  //  Write methods (require privateKey)
  // ────────────────────────────────────────────────────────────────────

  /**
   * Open a long or short position.
   *
   * @param params.isLong      - Direction
   * @param params.usdAmount   - Collateral in USD (float)
   * @param params.leverage    - Leverage (max 3x)
   * @param params.size        - Explicit WAD size (overrides usdAmount + leverage)
   * @param params.slippageBps - Slippage tolerance in bps (default 100 = 1%)
   * @param params.deadline    - Unix timestamp deadline (default: now + 300s)
   */
  async openPosition(params: OpenParams): Promise<TxResult> {
    const account = this._requireAccount();

    try {
      // Read current index
      const currentIndex = await this.publicClient.readContract({
        address: this.addresses.oracle,
        abi: oracleAbi,
        functionName: 'getIndex',
      }) as bigint;

      // Determine size and collateral
      let size: bigint;
      let collateralUsdc: bigint;

      if (params.size !== undefined && params.usdAmount !== undefined) {
        // Explicit size + explicit collateral
        size = params.size;
        collateralUsdc = numberToUsdc(params.usdAmount);
      } else if (params.usdAmount !== undefined && params.leverage !== undefined) {
        // Derive size from collateral and leverage
        size = computeSizeFromLeverage(params.usdAmount, params.leverage, currentIndex);
        collateralUsdc = numberToUsdc(params.usdAmount);
      } else if (params.size !== undefined) {
        // Explicit size, derive collateral from notional / max leverage
        size = params.size;
        const notional = computeNotional(size, currentIndex);
        // Collateral = notional / leverage (default to 2x if not specified)
        const leverage = params.leverage ?? 2;
        collateralUsdc = wadToUsdc(divWad(notional, numberToWad(leverage)));
      } else {
        throw new ParaFluxError(
          'Provide either (usdAmount + leverage) or (size)',
          'INVALID_PARAMS',
        );
      }

      // Estimate fee and add buffer to USDC amount
      const notional = computeNotional(size, currentIndex);
      const vaultAssets = await this.publicClient.readContract({
        address: this.addresses.lpVault,
        abi: vaultAbi,
        functionName: 'totalAssets',
      }) as bigint;
      const tradingFeeWad = await this.publicClient.readContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'tradingFee',
      }) as bigint;
      const impactCoeff = await this.publicClient.readContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'impactCoefficient',
      }) as bigint;

      const feeQuote = estimateFee(
        notional,
        usdcToWad(vaultAssets),
        tradingFeeWad,
        impactCoeff,
      );

      // Total USDC needed: collateral + fee (with 5% safety buffer on fee)
      const feeUsdc = wadToUsdc(feeQuote.totalFee);
      const feeBuffer = feeUsdc + (feeUsdc / 20n); // +5%
      const totalUsdc = collateralUsdc + feeBuffer;

      // Slippage limit
      const slippageBps = BigInt(params.slippageBps ?? 100);
      const slippageLimit = params.isLong
        ? (currentIndex * (BPS + slippageBps)) / BPS   // ceiling for longs
        : (currentIndex * (BPS - slippageBps)) / BPS;  // floor for shorts

      // Deadline
      const deadline = BigInt(
        params.deadline ?? Math.floor(Date.now() / 1000) + 300,
      );

      // Ensure USDC approval for router
      await this._ensureApproval(this.addresses.router, totalUsdc);

      // Send transaction
      const functionName = params.isLong ? 'openLong' : 'openShort';
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName,
        args: [size, totalUsdc, slippageLimit, deadline],
        account,
        chain: this.chain,
      });

      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /**
   * Close an existing position.
   *
   * @param isLong       - Which side to close
   * @param minPayoutUsd - Minimum USDC payout in dollars (float), or 0 for no minimum
   */
  async closePosition(
    isLong: boolean,
    minPayoutUsd?: number,
  ): Promise<TxResult> {
    const account = this._requireAccount();

    try {
      const minPayout = minPayoutUsd !== undefined
        ? numberToUsdc(minPayoutUsd)
        : 0n;

      const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);

      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'closePosition',
        args: [isLong, minPayout, deadline],
        account,
        chain: this.chain,
      });

      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /**
   * Add collateral to an existing position.
   *
   * @param isLong    - Which side
   * @param usdAmount - Collateral to add in USD (float)
   */
  async addCollateral(isLong: boolean, usdAmount: number): Promise<TxResult> {
    const account = this._requireAccount();

    try {
      const usdcAmount = numberToUsdc(usdAmount);

      await this._ensureApproval(this.addresses.router, usdcAmount);

      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'addCollateral',
        args: [isLong, usdcAmount],
        account,
        chain: this.chain,
      });

      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /**
   * Remove collateral from an existing position.
   *
   * @param isLong    - Which side
   * @param usdAmount - Collateral to remove in USD (float)
   */
  async removeCollateral(isLong: boolean, usdAmount: number): Promise<TxResult> {
    const account = this._requireAccount();

    try {
      const usdcAmount = numberToUsdc(usdAmount);

      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'removeCollateral',
        args: [isLong, usdcAmount],
        account,
        chain: this.chain,
      });

      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  // ────────────────────────────────────────────────────────────────────
  //  LP vault methods
  // ────────────────────────────────────────────────────────────────────

  /**
   * Deposit USDC into the LP vault.
   *
   * @param usdAmount - Amount to deposit in USD (float)
   */
  async deposit(usdAmount: number): Promise<TxResult> {
    const account = this._requireAccount();

    try {
      const usdcAmount = numberToUsdc(usdAmount);

      // Approval goes to vault, not router (ERC-4626 pulls directly)
      await this._ensureApproval(this.addresses.lpVault, usdcAmount);

      const hash = await this.walletClient!.writeContract({
        address: this.addresses.lpVault,
        abi: vaultAbi,
        functionName: 'deposit',
        args: [usdcAmount, account.address],
        account,
        chain: this.chain,
      });

      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /**
   * Withdraw USDC from the LP vault (by specifying asset amount).
   * Subject to 1-hour cooldown after deposit.
   *
   * @param usdAmount - Amount to withdraw in USD (float)
   */
  async withdraw(usdAmount: number): Promise<TxResult> {
    const account = this._requireAccount();

    try {
      const usdcAmount = numberToUsdc(usdAmount);

      const hash = await this.walletClient!.writeContract({
        address: this.addresses.lpVault,
        abi: vaultAbi,
        functionName: 'withdraw',
        args: [usdcAmount, account.address, account.address],
        account,
        chain: this.chain,
      });

      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /**
   * Redeem LP vault shares for USDC.
   * Subject to 1-hour cooldown after deposit.
   *
   * @param shares - Number of shares to redeem (WAD bigint)
   */
  async redeem(shares: bigint): Promise<TxResult> {
    const account = this._requireAccount();

    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.lpVault,
        abi: vaultAbi,
        functionName: 'redeem',
        args: [shares, account.address, account.address],
        account,
        chain: this.chain,
      });

      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  // ────────────────────────────────────────────────────────────────────
  //  Liquidation methods
  // ────────────────────────────────────────────────────────────────────

  /**
   * Execute a permissionless liquidation on an undercollateralized position.
   * The caller receives a liquidation bonus (up to 5% of position value).
   */
  async liquidate(
    trader: Address,
    isLong: boolean,
  ): Promise<TxResult & { liquidatorReward: bigint; badDebt: bigint }> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.liquidationEngine,
        abi: liquidationAbi,
        functionName: 'liquidate',
        args: [trader, isLong],
        account,
        chain: this.chain,
      });
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
      // Parse PositionLiquidated event from logs
      let liquidatorReward = 0n;
      let badDebt = 0n;
      // For now just return zeros - event parsing is complex with viem
      return { hash, liquidatorReward, badDebt };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  // ────────────────────────────────────────────────────────────────────
  //  Protocol analytics
  // ────────────────────────────────────────────────────────────────────

  /** Get total collateral locked across all positions (USDC 6-dec). */
  async getTotalCollateralLocked(): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.lpVault,
      abi: vaultAbi,
      functionName: 'totalCollateralLocked',
    }) as bigint;
  }

  /** Get total trader P&L absorbed by the vault (WAD). */
  async getTotalTraderPnL(): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.lpVault,
      abi: vaultAbi,
      functionName: 'totalTraderPnL',
    }) as bigint;
  }

  /** Get total accumulated fees (USDC 6-dec). */
  async getAccumulatedFees(): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.lpVault,
      abi: vaultAbi,
      functionName: 'accumulatedFees',
    }) as bigint;
  }

  /** Get total bad debt absorbed by the vault (USDC 6-dec, analytics-only counter). */
  async getTotalBadDebt(): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.lpVault,
      abi: vaultAbi,
      functionName: 'totalBadDebt',
    }) as bigint;
  }

  /** Get total number of active positions. */
  async getTotalPositions(): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.positionEngine,
      abi: positionsAbi,
      functionName: 'totalPositions',
    }) as bigint;
  }

  /** Get the current funding accumulator value (WAD, signed). */
  async getCumulativeFunding(): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.fundingEngine,
      abi: fundingAbi,
      functionName: 'cumulativeFunding',
    }) as bigint;
  }

  /** Get the cached EMA index value (no storage write). */
  async getCachedEmaIndex(): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.oracle,
      abi: oracleAbi,
      functionName: 'getCachedEmaIndex',
    }) as bigint;
  }

  /** Get the block number of the last EMA oracle update. */
  async getLastOracleUpdateBlock(): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.oracle,
      abi: oracleAbi,
      functionName: 'lastUpdateBlock',
    }) as bigint;
  }

  /** Check the last deposit time for a given depositor (for cooldown tracking). */
  async getLastDepositTime(depositor: Address): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this.addresses.lpVault,
      abi: vaultAbi,
      functionName: 'lastDepositTime',
      args: [depositor],
    }) as bigint;
  }

  // ────────────────────────────────────────────────────────────────────
  //  Volatility methods (read from on-chain ImpliedVolOracle)
  // ────────────────────────────────────────────────────────────────────

  /**
   * Resolve the vol oracle address for a given asset.
   * Throws if no vol oracle is configured for this asset.
   */
  private _volOracleAddress(asset: VolAsset = 'HYPE'): Address {
    const volOracles = this.addresses.volOracles;
    if (!volOracles) {
      throw new ParaFluxError(
        'Vol oracle addresses not configured. Pass volOracles in config or use mainnet defaults.',
        'NO_VOL_ORACLE',
      );
    }
    const addr = volOracles[asset];
    if (!addr || addr === '0x0000000000000000000000000000000000000000') {
      throw new ParaFluxError(
        `No vol oracle address for asset "${asset}". Available: ${Object.keys(volOracles).join(', ')}`,
        'NO_VOL_ORACLE',
      );
    }
    return addr;
  }

  /**
   * Get the complete vol surface for an asset in a single batched RPC call.
   * Returns term structure (1d/7d/30d variance), vol-of-vol, forward variance,
   * implied vol, vol risk premium, and observation metadata.
   *
   * @param asset - Asset to query (default: 'HYPE'). One of: BTC, ETH, SOL, HYPE, XYZ100, TSLA, GOLD, SILVER, EURUSD.
   */
  async getVolSurface(asset: VolAsset = 'HYPE'): Promise<VolSurface> {
    const addr = this._volOracleAddress(asset);

    const results = await this.publicClient.multicall({
      contracts: [
        { address: addr, abi: volOracleAbi, functionName: 'getVolTermStructure' },
        { address: addr, abi: volOracleAbi, functionName: 'getForwardVariance1d7d' },
        { address: addr, abi: volOracleAbi, functionName: 'getImpliedVol' },
        { address: addr, abi: volOracleAbi, functionName: 'getEffectiveImpliedVol' },
        { address: addr, abi: volOracleAbi, functionName: 'getVolRiskPremium' },
        { address: addr, abi: volOracleAbi, functionName: 'observationCount' },
        { address: addr, abi: volOracleAbi, functionName: 'lastObservedSpot' },
        { address: addr, abi: volOracleAbi, functionName: 'isInitialized' },
      ],
    });

    // Destructure with graceful fallbacks for uninitialized oracles
    const termRaw = results[0].status === 'success' ? results[0].result as readonly [bigint, bigint, bigint, bigint] : [0n, 0n, 0n, 0n] as const;
    const fwdVar = results[1].status === 'success' ? results[1].result as bigint : 0n;
    const impliedVolRaw = results[2].status === 'success' ? results[2].result as bigint : 0n;
    const effectiveVolRaw = results[3].status === 'success' ? results[3].result as bigint : 0n;
    const vrpRaw = results[4].status === 'success' ? results[4].result as bigint : 0n;
    const obsCount = results[5].status === 'success' ? results[5].result as bigint : 0n;
    const lastSpot = results[6].status === 'success' ? results[6].result as bigint : 0n;
    const initialized = results[7].status === 'success' ? results[7].result as boolean : false;

    const termStructure: VolTermStructure = {
      var1d: termRaw[0],
      var7d: termRaw[1],
      var30d: termRaw[2],
      volOfVol: termRaw[3],
    };

    return {
      asset,
      termStructure,
      forwardVariance: fwdVar,
      impliedVol: wadToNumber(impliedVolRaw),
      effectiveImpliedVol: wadToNumber(effectiveVolRaw),
      volRiskPremium: Number(vrpRaw) / Number(10n ** 18n),
      realizedVol1d: varianceToVol(termRaw[0]),
      observationCount: obsCount,
      lastObservedSpot: lastSpot,
      isInitialized: initialized,
    };
  }

  /** Get current 1-day windowed variance (annualized, WAD). */
  async getCurrentVariance(asset: VolAsset = 'HYPE'): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this._volOracleAddress(asset),
      abi: volOracleAbi,
      functionName: 'getCurrentVariance',
    }) as bigint;
  }

  /** Get current 1-day realized vol as a float (e.g. 0.8 = 80%). */
  async getRealizedVol(asset: VolAsset = 'HYPE'): Promise<number> {
    const variance = await this.getCurrentVariance(asset);
    return varianceToVol(variance);
  }

  /** Get vol-of-vol (regime detection metric), WAD. High = regime change. */
  async getVolOfVol(asset: VolAsset = 'HYPE'): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this._volOracleAddress(asset),
      abi: volOracleAbi,
      functionName: 'getVolOfVol',
    }) as bigint;
  }

  /** Get the full term structure (1d, 7d, 30d variances + vol-of-vol). */
  async getVolTermStructure(asset: VolAsset = 'HYPE'): Promise<VolTermStructure> {
    const result = await this.publicClient.readContract({
      address: this._volOracleAddress(asset),
      abi: volOracleAbi,
      functionName: 'getVolTermStructure',
    }) as readonly [bigint, bigint, bigint, bigint];
    return { var1d: result[0], var7d: result[1], var30d: result[2], volOfVol: result[3] };
  }

  /** Get forward variance between 1d and 7d windows, WAD. 0 in backwardation. */
  async getForwardVariance(asset: VolAsset = 'HYPE'): Promise<bigint> {
    return await this.publicClient.readContract({
      address: this._volOracleAddress(asset),
      abi: volOracleAbi,
      functionName: 'getForwardVariance1d7d',
    }) as bigint;
  }

  /** Get base implied vol (no skew) from funding rate, as float. */
  async getImpliedVol(asset: VolAsset = 'HYPE'): Promise<number> {
    const vol = await this.publicClient.readContract({
      address: this._volOracleAddress(asset),
      abi: volOracleAbi,
      functionName: 'getImpliedVol',
    }) as bigint;
    return wadToNumber(vol);
  }

  /** Get vol risk premium (implied - realized), as float. Positive = vol overpriced. */
  async getVolRiskPremium(asset: VolAsset = 'HYPE'): Promise<number> {
    const premium = await this.publicClient.readContract({
      address: this._volOracleAddress(asset),
      abi: volOracleAbi,
      functionName: 'getVolRiskPremium',
    }) as bigint;
    return Number(premium) / Number(10n ** 18n);
  }

  /** Get vol surfaces for ALL configured assets in parallel. */
  async getAllVolSurfaces(): Promise<Map<VolAsset, VolSurface>> {
    const volOracles = this.addresses.volOracles;
    if (!volOracles) return new Map();
    const assets = Object.keys(volOracles) as VolAsset[];
    const surfaces = await Promise.all(
      assets.map(asset => this.getVolSurface(asset).catch(() => null)),
    );
    const map = new Map<VolAsset, VolSurface>();
    for (let i = 0; i < assets.length; i++) {
      if (surfaces[i]) map.set(assets[i], surfaces[i]!);
    }
    return map;
  }

  /** Record a new price observation (permissionless). */
  async recordObservation(asset: VolAsset = 'HYPE'): Promise<TxResult> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this._volOracleAddress(asset),
        abi: volOracleAbi,
        functionName: 'recordObservation',
        account,
        chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (e) {
      throw parseContractError(e);
    }
  }

  /** Watch for new vol oracle observations (real-time event stream). */
  watchObservations(
    asset: VolAsset = 'HYPE',
    callback: (event: {
      timestamp: bigint;
      spotPrice: bigint;
      logReturn: bigint;
      currentVariance: bigint;
      instantVariance: bigint;
    }) => void,
  ): () => void {
    const addr = this._volOracleAddress(asset);
    return this.publicClient.watchContractEvent({
      address: addr,
      abi: volOracleAbi,
      eventName: 'ObservationRecorded',
      onLogs: (logs) => {
        for (const log of logs) {
          const args = (log as any).args;
          if (args) {
            callback({
              timestamp: args.timestamp ?? 0n,
              spotPrice: args.spotPrice ?? 0n,
              logReturn: args.logReturn ?? 0n,
              currentVariance: args.currentVariance ?? 0n,
              instantVariance: args.instantVariance ?? 0n,
            });
          }
        }
      },
    });
  }

  // ────────────────────────────────────────────────────────────────────
  //  Greeks (power perp risk analytics)
  // ────────────────────────────────────────────────────────────────────

  /**
   * Compute Greeks for an existing position.
   * Reads position data + spot price + realized vol, returns all Greeks.
   */
  async getPositionGreeks(trader: Address, isLong: boolean): Promise<Greeks> {
    const [position, marketData] = await Promise.all([
      this.getPosition(trader, isLong),
      this.getMarketData(),
    ]);

    if (!position) {
      return { delta: 0, gamma: 0, vega: 0, theta: 0, dollarGamma: 0, notional: 0 };
    }

    // Try to get implied vol from vol oracle, fall back to 0.8 (80%)
    let sigma = 0.8;
    try {
      sigma = await this.getImpliedVol('HYPE');
    } catch {}

    const { computeAllGreeks } = await import('./math');
    return computeAllGreeks(
      position.position.size,
      marketData.hypeSpot,
      sigma,
      isLong,
    );
  }

  // ────────────────────────────────────────────────────────────────────
  //  Historical data (event log queries)
  // ────────────────────────────────────────────────────────────────────

  /**
   * Fetch historical vol observations from on-chain event logs.
   * Each observation is an ObservationRecorded event emitted every 5 minutes.
   *
   * @param asset   Asset to query (default: HYPE)
   * @param fromBlock  Start block (default: deployment block)
   * @param toBlock    End block (default: latest)
   */
  async getVolHistory(
    asset: VolAsset = 'HYPE',
    fromBlock?: bigint,
    toBlock?: bigint,
  ): Promise<VolObservation[]> {
    const addr = this._volOracleAddress(asset);
    const logs = await this.publicClient.getLogs({
      address: addr,
      event: {
        type: 'event',
        name: 'ObservationRecorded',
        inputs: [
          { name: 'timestamp', type: 'uint256', indexed: true },
          { name: 'spotPrice', type: 'uint256', indexed: false },
          { name: 'logReturn', type: 'int256', indexed: false },
          { name: 'currentVariance', type: 'uint256', indexed: false },
          { name: 'instantVariance', type: 'uint256', indexed: false },
        ],
      },
      fromBlock: fromBlock ?? 'earliest',
      toBlock: toBlock ?? 'latest',
    });

    return logs.map(log => {
      const args = log.args as any;
      const cv = Number(args.currentVariance ?? 0n) / 1e18;
      return {
        timestamp: Number(args.timestamp ?? 0n),
        spotPrice: Number(args.spotPrice ?? 0n) / 1e18,
        logReturn: Number(args.logReturn ?? 0n) / 1e18,
        currentVariance: cv,
        instantVariance: Number(args.instantVariance ?? 0n) / 1e18,
        realizedVol: Math.sqrt(Math.max(0, cv)),
        blockNumber: log.blockNumber,
      };
    });
  }

  /**
   * Fetch historical funding rate observations from on-chain event logs.
   */
  async getFundingHistory(
    fromBlock?: bigint,
    toBlock?: bigint,
  ): Promise<FundingObservation[]> {
    const logs = await this.publicClient.getLogs({
      address: this.addresses.fundingEngine,
      event: {
        type: 'event',
        name: 'FundingAccrued',
        inputs: [
          { name: 'timestamp', type: 'uint256', indexed: true },
          { name: 'fundingRate', type: 'int256', indexed: false },
          { name: 'cumulativeFunding', type: 'int256', indexed: false },
          { name: 'longOI', type: 'uint256', indexed: false },
          { name: 'shortOI', type: 'uint256', indexed: false },
        ],
      },
      fromBlock: fromBlock ?? 'earliest',
      toBlock: toBlock ?? 'latest',
    });

    return logs.map(log => {
      const args = log.args as any;
      return {
        timestamp: Number(args.timestamp ?? 0n),
        fundingRate: Number(args.fundingRate ?? 0n) / 1e18,
        cumulativeFunding: args.cumulativeFunding ?? 0n,
        longOI: args.longOI ?? 0n,
        shortOI: args.shortOI ?? 0n,
        blockNumber: log.blockNumber,
      };
    });
  }

  // ────────────────────────────────────────────────────────────────────
  //  Cross-asset vol correlation
  // ────────────────────────────────────────────────────────────────────

  /**
   * Compute the cross-asset vol correlation matrix.
   * Fetches historical instantaneous variance for each asset and computes
   * pairwise Pearson correlation.
   *
   * @param assets  Assets to include (default: all configured)
   * @param fromBlock  Start block for history
   */
  async getVolCorrelationMatrix(
    assets?: VolAsset[],
    fromBlock?: bigint,
  ): Promise<CorrelationMatrix> {
    const volOracles = this.addresses.volOracles ?? {};
    const assetList = assets ?? (Object.keys(volOracles) as VolAsset[]);

    // Fetch histories in parallel
    const histories = await Promise.all(
      assetList.map(asset =>
        this.getVolHistory(asset, fromBlock).catch(() => [] as VolObservation[]),
      ),
    );

    // Extract instant variance time series (align by index — assumes same frequency)
    const series = histories.map(h => h.map(o => o.instantVariance));

    // Compute pairwise correlation
    const n = assetList.length;
    const matrix: number[][] = Array.from({ length: n }, () => Array(n).fill(0));
    const { computeCorrelation } = await import('./math');

    for (let i = 0; i < n; i++) {
      matrix[i][i] = 1.0;
      for (let j = i + 1; j < n; j++) {
        const corr = computeCorrelation(series[i], series[j]);
        matrix[i][j] = corr;
        matrix[j][i] = corr;
      }
    }

    const latestBlock = await this.publicClient.getBlockNumber();

    return {
      assets: assetList,
      matrix,
      window: {
        fromBlock: fromBlock ?? 0n,
        toBlock: latestBlock,
        observations: Math.max(...histories.map(h => h.length)),
      },
    };
  }

  // ────────────────────────────────────────────────────────────────────
  //  Enhanced streaming
  // ────────────────────────────────────────────────────────────────────

  /** Stream vol observations from ALL configured assets into one callback. */
  watchAllVolSurfaces(
    callback: (asset: VolAsset, observation: VolObservation) => void,
    assets?: VolAsset[],
  ): () => void {
    const volOracles = this.addresses.volOracles ?? {};
    const assetList = assets ?? (Object.keys(volOracles) as VolAsset[]);

    const unwatchers = assetList.map(asset => {
      try {
        return this.watchObservations(asset, (event) => {
          callback(asset, {
            timestamp: Number(event.timestamp),
            spotPrice: Number(event.spotPrice) / 1e18,
            logReturn: Number(event.logReturn) / 1e18,
            currentVariance: Number(event.currentVariance) / 1e18,
            instantVariance: Number(event.instantVariance) / 1e18,
            realizedVol: Math.sqrt(Math.max(0, Number(event.currentVariance) / 1e18)),
            blockNumber: 0n, // not available in event
          });
        });
      } catch {
        return () => {};
      }
    });

    // Return combined unwatch
    return () => unwatchers.forEach(fn => fn());
  }

  // ────────────────────────────────────────────────────────────────────
  //  Variance Swaps (trade realized variance directly)
  // ────────────────────────────────────────────────────────────────────

  private _varSwapRouter(): Address {
    const addr = this.addresses.varSwapRouter;
    if (!addr || addr === '0x0000000000000000000000000000000000000000') {
      throw new ParaFluxError('Variance swap router not configured', 'NO_VAR_SWAP');
    }
    return addr;
  }

  private _varSwapEngine(): Address {
    const addr = this.addresses.varSwapEngine;
    if (!addr || addr === '0x0000000000000000000000000000000000000000') {
      throw new ParaFluxError('Variance swap engine not configured', 'NO_VAR_SWAP');
    }
    return addr;
  }

  /** Get a variance swap position. */
  async getVarSwapPosition(trader: Address, isLong: boolean): Promise<VarSwapPosition | null> {
    const engine = this._varSwapEngine();
    const has = await this.publicClient.readContract({
      address: engine, abi: varSwapEngineAbi, functionName: 'hasPosition', args: [trader, isLong],
    }) as boolean;
    if (!has) return null;

    const pos = await this.publicClient.readContract({
      address: engine, abi: varSwapEngineAbi, functionName: 'getPosition', args: [trader, isLong],
    }) as readonly [bigint, bigint, bigint, bigint, number, number];

    return {
      notional: pos[0],
      strikeVariance: pos[1],
      collateral: pos[2],
      entryFundingAccum: pos[3],
      side: isLong ? 'LONG' : 'SHORT',
      entryCumVariance: 0n, // TODO: read from snapshot storage
      entryObsCount: 0n,
      realizedVarianceSoFar: 0, // computed on close
    };
  }

  /** Get P&L for a variance swap position. */
  async getVarSwapPnL(trader: Address, isLong: boolean): Promise<VarSwapPnL> {
    const engine = this._varSwapEngine();
    const router = this._varSwapRouter();

    const [variance, fundingAccum] = await Promise.all([
      this.publicClient.readContract({ address: router, abi: varSwapRouterAbi, functionName: 'getCurrentVariance' }) as Promise<bigint>,
      this.publicClient.readContract({ address: router, abi: varSwapRouterAbi, functionName: 'getCurrentFundingAccum' }) as Promise<bigint>,
    ]);

    const pnl = await this.publicClient.readContract({
      address: engine, abi: varSwapEngineAbi, functionName: 'getPositionPnL',
      args: [trader, isLong, variance, fundingAccum],
    }) as readonly [bigint, bigint, bigint];

    return {
      pricePnL: pnl[0],
      fundingOwed: pnl[1],
      netPnL: pnl[2],
      unrealizedVol: varianceToVol(variance),
    };
  }

  /** Get variance swap market data (OI, current variance, funding). */
  async getVarSwapMarketData(): Promise<VarSwapMarketData> {
    const router = this._varSwapRouter();

    const [variance, fundingAccum, oi] = await Promise.all([
      this.publicClient.readContract({ address: router, abi: varSwapRouterAbi, functionName: 'getCurrentVariance' }) as Promise<bigint>,
      this.publicClient.readContract({ address: router, abi: varSwapRouterAbi, functionName: 'getCurrentFundingAccum' }) as Promise<bigint>,
      this.publicClient.readContract({ address: router, abi: varSwapRouterAbi, functionName: 'getOpenInterest' }) as Promise<readonly [bigint, bigint]>,
    ]);

    // Implied variance from vol oracle
    let impliedVar = 0n;
    try {
      impliedVar = await this.getCurrentVariance('HYPE');
    } catch {}

    return {
      currentVariance: variance,
      impliedVariance: impliedVar,
      varSwapFundingRate: Number(fundingAccum) / 1e18,
      longOI: oi[0],
      shortOI: oi[1],
    };
  }

  /** Open a long variance swap (profit when realized vol > strike). */
  async openVarSwap(params: {
    isLong: boolean;
    notional: bigint;
    usdcAmount: bigint;
    deadline?: number;
  }): Promise<TxResult> {
    const account = this._requireAccount();
    const router = this._varSwapRouter();
    const deadline = BigInt(params.deadline ?? Math.floor(Date.now() / 1000) + 300);
    const funcName = params.isLong ? 'openLongVar' : 'openShortVar';

    try {
      await this._ensureApproval(router, params.usdcAmount);
      const hash = await this.walletClient!.writeContract({
        address: router, abi: varSwapRouterAbi, functionName: funcName,
        args: [params.notional, params.usdcAmount, deadline, '0x0000000000000000000000000000000000000000'],
        account, chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (e) { throw parseContractError(e); }
  }

  /** Close a variance swap position. */
  async closeVarSwap(isLong: boolean, minPayout: bigint = 0n): Promise<TxResult> {
    const account = this._requireAccount();
    const router = this._varSwapRouter();
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);

    try {
      const hash = await this.walletClient!.writeContract({
        address: router, abi: varSwapRouterAbi, functionName: 'closeVarSwap',
        args: [isLong, minPayout, deadline],
        account, chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (e) { throw parseContractError(e); }
  }

  // ────────────────────────────────────────────────────────────────────
  //  Admin methods (require owner)
  // ────────────────────────────────────────────────────────────────────

  /** Pause the protocol (emergency, owner only). */
  async pause(): Promise<TxResult> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'pause',
        account,
        chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /** Unpause the protocol (owner only). */
  async unpause(): Promise<TxResult> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'unpause',
        account,
        chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /** Set the base trading fee (owner only). Fee in WAD (e.g. 7e14 = 7 bps). */
  async setTradingFee(feeWad: bigint): Promise<TxResult> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'setTradingFee',
        args: [feeWad],
        account,
        chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /** Set the impact fee coefficient (owner only). Coefficient in WAD. */
  async setImpactCoefficient(coeffWad: bigint): Promise<TxResult> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'setImpactCoefficient',
        args: [coeffWad],
        account,
        chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /** Set the protocol fee BPS split (owner only). */
  async setProtocolFeeBps(bps: bigint): Promise<TxResult> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'setProtocolFeeBps',
        args: [bps],
        account,
        chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /** Set the minimum position size (owner only). Size in WAD. */
  async setMinPositionSize(sizeWad: bigint): Promise<TxResult> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'setMinPositionSize',
        args: [sizeWad],
        account,
        chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  /** Set the max per-position utilization cap (owner only). BPS. */
  async setMaxPositionUtilizationBps(bps: bigint): Promise<TxResult> {
    const account = this._requireAccount();
    try {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.router,
        abi: routerAbi,
        functionName: 'setMaxPositionUtilizationBps',
        args: [bps],
        account,
        chain: this.chain,
      });
      await this._waitForTx(hash);
      return { hash };
    } catch (error) {
      throw parseContractError(error);
    }
  }

  // ────────────────────────────────────────────────────────────────────
  //  Event watching
  // ────────────────────────────────────────────────────────────────────

  /**
   * Watch for PositionLiquidated events.
   * Returns an unwatch function to stop the subscription.
   */
  watchLiquidations(
    callback: (event: {
      trader: Address;
      liquidator: Address;
      isLong: boolean;
      size: bigint;
      index: bigint;
      reward: bigint;
      badDebt: bigint;
    }) => void,
  ): () => void {
    return this.publicClient.watchContractEvent({
      address: this.addresses.liquidationEngine,
      abi: liquidationAbi,
      eventName: 'PositionLiquidated',
      onLogs: (logs) => {
        for (const log of logs) {
          const args = (log as any).args;
          if (args) {
            callback({
              trader: args.trader,
              liquidator: args.liquidator,
              isLong: args.isLong,
              size: args.size,
              index: args.index,
              reward: args.liquidatorReward,
              badDebt: args.badDebt,
            });
          }
        }
      },
    });
  }

  /**
   * Watch for position opened/closed events on the router.
   * Returns an unwatch function.
   */
  watchPositions(
    callback: (event: {
      type: 'LongOpened' | 'ShortOpened' | 'PositionClosed';
      trader: Address;
      size: bigint;
      index: bigint;
      collateral: bigint;
    }) => void,
  ): () => void {
    const unwatchers: (() => void)[] = [];

    for (const eventName of ['LongOpened', 'ShortOpened', 'PositionClosed'] as const) {
      const unwatch = this.publicClient.watchContractEvent({
        address: this.addresses.router,
        abi: routerAbi,
        eventName,
        onLogs: (logs) => {
          for (const log of logs) {
            const args = (log as any).args;
            if (args) {
              callback({
                type: eventName,
                trader: args.trader,
                size: args.size ?? 0n,
                index: args.index ?? 0n,
                collateral: args.collateral ?? 0n,
              });
            }
          }
        },
      });
      unwatchers.push(unwatch);
    }

    return () => unwatchers.forEach((u) => u());
  }

  /**
   * Watch for vault deposit/withdraw events.
   * Returns an unwatch function.
   */
  watchVault(
    callback: (event: {
      type: 'Deposit' | 'Withdraw';
      sender: Address;
      owner: Address;
      assets: bigint;
      shares: bigint;
    }) => void,
  ): () => void {
    const unwatchers: (() => void)[] = [];

    for (const eventName of ['Deposit', 'Withdraw'] as const) {
      const unwatch = this.publicClient.watchContractEvent({
        address: this.addresses.lpVault,
        abi: vaultAbi,
        eventName,
        onLogs: (logs) => {
          for (const log of logs) {
            const args = (log as any).args;
            if (args) {
              callback({
                type: eventName,
                sender: args.sender ?? args.caller,
                owner: args.owner,
                assets: args.assets,
                shares: args.shares,
              });
            }
          }
        },
      });
      unwatchers.push(unwatch);
    }

    return () => unwatchers.forEach((u) => u());
  }

  /**
   * Watch for FundingAccrued events.
   * Returns an unwatch function.
   */
  watchFunding(
    callback: (event: {
      newCumulativeFunding: bigint;
      fundingRate: bigint;
      longOI: bigint;
      shortOI: bigint;
    }) => void,
  ): () => void {
    return this.publicClient.watchContractEvent({
      address: this.addresses.fundingEngine,
      abi: fundingAbi,
      eventName: 'FundingAccrued',
      onLogs: (logs) => {
        for (const log of logs) {
          const args = (log as any).args;
          if (args) {
            callback({
              newCumulativeFunding: args.newCumulativeFunding ?? args.cumulativeFunding,
              fundingRate: args.fundingRate ?? 0n,
              longOI: args.longOI ?? 0n,
              shortOI: args.shortOI ?? 0n,
            });
          }
        }
      },
    });
  }

  // ────────────────────────────────────────────────────────────────────
  //  Internal helpers
  // ────────────────────────────────────────────────────────────────────

  /**
   * Ensure the spender has sufficient USDC allowance. If not, approve max.
   */
  private async _ensureApproval(
    spender: Address,
    amount: bigint,
  ): Promise<void> {
    const account = this._requireAccount();

    const allowance = await this.publicClient.readContract({
      address: this.addresses.usdc,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account.address, spender],
    }) as bigint;

    if (allowance < amount) {
      const hash = await this.walletClient!.writeContract({
        address: this.addresses.usdc,
        abi: erc20Abi,
        functionName: 'approve',
        args: [spender, maxUint256],
        account,
        chain: this.chain,
      });

      await this._waitForTx(hash);
    }
  }

  /**
   * Wait for a transaction to be included in a block.
   */
  private async _waitForTx(hash: Hash): Promise<void> {
    await this.publicClient.waitForTransactionReceipt({ hash });
  }

  /**
   * Require that a wallet account is configured, or throw.
   */
  private _requireAccount(): Account {
    if (!this.account || !this.walletClient) {
      throw new ParaFluxError(
        'Write operations require a privateKey in config',
        'NO_WALLET',
      );
    }
    return this.account;
  }

  /**
   * Return the connected wallet address.
   */
  getAccount(): Address {
    return this._requireAccount().address;
  }
}
