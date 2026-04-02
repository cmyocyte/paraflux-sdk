export const volOracleAbi = [
  // ── State-Mutating ──
  {
    type: 'function',
    name: 'recordObservation',
    inputs: [],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  // ── Views: Realized Volatility ──
  {
    type: 'function',
    name: 'getCurrentVariance',
    inputs: [],
    outputs: [{ name: 'variance', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'cumulativeVariance',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'cumulativeVarianceSquared',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getSnapshot',
    inputs: [],
    outputs: [
      { name: 'cumVar', type: 'uint256' },
      { name: 'obsCount', type: 'uint256' },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getExtendedSnapshot',
    inputs: [],
    outputs: [
      { name: 'cumVar', type: 'uint256' },
      { name: 'cumVarSq', type: 'uint256' },
      { name: 'obsCount', type: 'uint256' },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getVarianceBetween',
    inputs: [
      { name: 'startCumVariance', type: 'uint256' },
      { name: 'startObsCount', type: 'uint256' },
    ],
    outputs: [{ name: 'variance', type: 'uint256' }],
    stateMutability: 'view',
  },
  // ── Views: Vol-of-Vol ──
  {
    type: 'function',
    name: 'getVolOfVol',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getVolOfVolBetween',
    inputs: [
      { name: 'startCumVarSq', type: 'uint256' },
      { name: 'startCumVar', type: 'uint256' },
      { name: 'startObsCount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  // ── Views: Term Structure ──
  {
    type: 'function',
    name: 'getVariance7D',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getVariance30D',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getForwardVariance1d7d',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getVolTermStructure',
    inputs: [],
    outputs: [
      { name: 'var1d', type: 'uint256' },
      { name: 'var7d', type: 'uint256' },
      { name: 'var30d', type: 'uint256' },
      { name: 'volOfVol', type: 'uint256' },
    ],
    stateMutability: 'view',
  },
  // ── Views: Implied Volatility ──
  {
    type: 'function',
    name: 'getImpliedVol',
    inputs: [],
    outputs: [{ name: 'vol', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getEffectiveImpliedVol',
    inputs: [],
    outputs: [{ name: 'vol', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getVolRiskPremium',
    inputs: [],
    outputs: [{ name: 'premium', type: 'int256' }],
    stateMutability: 'view',
  },
  // ── Views: Observation State ──
  {
    type: 'function',
    name: 'lastObservationTimestamp',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'lastObservedSpot',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'observationCount',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'isInitialized',
    inputs: [],
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'minObservationInterval',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
  // ── Admin ──
  {
    type: 'function',
    name: 'setMinObservationInterval',
    inputs: [{ name: 'newInterval', type: 'uint256' }],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  // ── Events ──
  {
    type: 'event',
    name: 'ObservationRecorded',
    inputs: [
      { name: 'timestamp', type: 'uint256', indexed: true },
      { name: 'spotPrice', type: 'uint256', indexed: false },
      { name: 'logReturn', type: 'int256', indexed: false },
      { name: 'currentVariance', type: 'uint256', indexed: false },
      { name: 'instantVariance', type: 'uint256', indexed: false },
    ],
    anonymous: false,
  },
  {
    type: 'event',
    name: 'MinIntervalUpdated',
    inputs: [
      { name: 'oldInterval', type: 'uint256', indexed: false },
      { name: 'newInterval', type: 'uint256', indexed: false },
    ],
    anonymous: false,
  },
] as const;
