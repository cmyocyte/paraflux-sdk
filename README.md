# Paraflux SDK

Official SDK for the Paraflux Protocol — power perpetuals, variance swaps, and on-chain volatility data on HyperEVM.

## TypeScript

```bash
cd typescript && npm install && npm run build
```

```typescript
import { ParaFluxClient } from './src/index';

const client = new ParaFluxClient({
  chainId: 999,
  rpcUrl: 'https://rpc.hyperliquid.xyz/evm',
});

// 9-asset volatility surface
const surfaces = await client.getAllVolSurfaces();

// Greeks (closed-form for p=2)
const greeks = math.computeAllGreeks(size, spot, sigma, isLong);

// Trade
await client.openPosition({ isLong: true, usdAmount: 1000, leverage: 2 });
```

## Python

```bash
cd python && pip install -e .
```

```python
from paraflux import ParaFluxClient

client = ParaFluxClient(chain_id=999, rpc_url='https://rpc.hyperliquid.xyz/evm')

# Volatility surface
surface = client.get_vol_surface('HYPE')

# Greeks
from paraflux.math import compute_all_greeks
greeks = compute_all_greeks(size, spot, 0.8, True)
```

## Features

- **Volatility Data**: 9-asset on-chain vol surface (BTC, ETH, SOL, HYPE, Gold, Silver, TSLA, Nasdaq, EUR/USD)
- **Greeks**: Closed-form delta, gamma, vega, theta for p=2 power perps
- **Vol Arb Toolkit**: Breakeven vol, Kelly sizing, expected P&L
- **Variance Swaps**: Open/close/mark-to-market
- **Historical Data**: Vol observations and funding rate time series from on-chain events
- **Cross-Asset Correlation**: Vol correlation matrix across assets
- **Real-Time Streaming**: WebSocket vol feed via event subscriptions
- **Example Bots**: Index arb, funding harvester, vol regime trading

## Documentation

[docs.paraflux.xyz](https://docs.paraflux.xyz) (or see [paraflux-docs](https://github.com/cmyocyte/paraflux-docs))

## License

MIT
