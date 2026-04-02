// Combined ABI for VarianceSwapRouter + VarianceSwapEngine read methods

export const varSwapRouterAbi = [
  // ── Write: Open/Close ──
  {
    type: 'function', name: 'openLongVar',
    inputs: [
      { name: 'notional', type: 'uint256' },
      { name: 'usdcAmount', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
      { name: 'integrator', type: 'address' },
    ],
    outputs: [], stateMutability: 'nonpayable',
  },
  {
    type: 'function', name: 'openShortVar',
    inputs: [
      { name: 'notional', type: 'uint256' },
      { name: 'usdcAmount', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
      { name: 'integrator', type: 'address' },
    ],
    outputs: [], stateMutability: 'nonpayable',
  },
  {
    type: 'function', name: 'closeVarSwap',
    inputs: [
      { name: 'isLong', type: 'bool' },
      { name: 'minPayout', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [], stateMutability: 'nonpayable',
  },
  {
    type: 'function', name: 'addCollateral',
    inputs: [
      { name: 'isLong', type: 'bool' },
      { name: 'usdcAmount', type: 'uint256' },
    ],
    outputs: [], stateMutability: 'nonpayable',
  },
  {
    type: 'function', name: 'removeCollateral',
    inputs: [
      { name: 'isLong', type: 'bool' },
      { name: 'usdcAmount', type: 'uint256' },
    ],
    outputs: [], stateMutability: 'nonpayable',
  },
  // ── Views (on Router) ──
  {
    type: 'function', name: 'getCurrentVariance',
    inputs: [], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view',
  },
  {
    type: 'function', name: 'getCurrentFundingAccum',
    inputs: [], outputs: [{ name: '', type: 'int256' }], stateMutability: 'view',
  },
  {
    type: 'function', name: 'getOpenInterest',
    inputs: [],
    outputs: [{ name: 'longOI', type: 'uint256' }, { name: 'shortOI', type: 'uint256' }],
    stateMutability: 'view',
  },
  // ── Events ──
  {
    type: 'event', name: 'VarSwapOpened',
    inputs: [
      { name: 'trader', type: 'address', indexed: true },
      { name: 'isLong', type: 'bool', indexed: true },
      { name: 'notional', type: 'uint256', indexed: false },
      { name: 'strikeVariance', type: 'uint256', indexed: false },
      { name: 'collateral', type: 'uint256', indexed: false },
    ],
    anonymous: false,
  },
  {
    type: 'event', name: 'VarSwapClosed',
    inputs: [
      { name: 'trader', type: 'address', indexed: true },
      { name: 'isLong', type: 'bool', indexed: true },
      { name: 'netPnL', type: 'int256', indexed: false },
      { name: 'payout', type: 'uint256', indexed: false },
    ],
    anonymous: false,
  },
] as const;

export const varSwapEngineAbi = [
  {
    type: 'function', name: 'getPosition',
    inputs: [
      { name: 'trader', type: 'address' },
      { name: 'isLong', type: 'bool' },
    ],
    outputs: [
      { name: 'notional', type: 'uint256' },
      { name: 'strikeVariance', type: 'uint256' },
      { name: 'collateral', type: 'uint256' },
      { name: 'entryFundingAccum', type: 'int256' },
      { name: 'side', type: 'uint8' },
      { name: 'lastInteraction', type: 'uint48' },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function', name: 'hasPosition',
    inputs: [{ name: 'trader', type: 'address' }, { name: 'isLong', type: 'bool' }],
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'view',
  },
  {
    type: 'function', name: 'getPositionPnL',
    inputs: [
      { name: 'trader', type: 'address' },
      { name: 'isLong', type: 'bool' },
      { name: 'currentVariance', type: 'uint256' },
      { name: 'currentFundingAccum', type: 'int256' },
    ],
    outputs: [
      { name: 'pricePnL', type: 'int256' },
      { name: 'fundingOwed', type: 'int256' },
      { name: 'netPnL', type: 'int256' },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function', name: 'getOpenInterest',
    inputs: [],
    outputs: [{ name: 'longOI', type: 'uint256' }, { name: 'shortOI', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function', name: 'cumulativeVarFunding',
    inputs: [], outputs: [{ name: '', type: 'int256' }], stateMutability: 'view',
  },
  {
    type: 'function', name: 'totalPositions',
    inputs: [], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view',
  },
] as const;
