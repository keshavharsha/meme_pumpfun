# Pump.fun Trader (Paper + Live)

Live-data bot scaffold for early pump.fun token filtering with both paper mode and live execution mode.

## What it does

- Streams new token + trade events from a WebSocket feed.
- Scores each new token with practical early filters.
- Logs every `SKIP` vs `ENTER` decision with reasons.
- Supports both `paper` and `live` execution mode via `TRADING_MODE`.
- Optional source gating for about-to-migrate and graduated coins.
- Applies stop-loss, take-profit, and time-stop exits.

## Setup

1. Install dependencies:

```bash
npm install
```

2. Create env file:

```bash
cp .env.example .env
```

3. Edit `data/blacklist.json` with known bad creator wallets.

4. Run:

```bash
npm start
```

## Trading modes

- `TRADING_MODE=paper` (default): simulated entries/exits and simulated balance.
- `TRADING_MODE=live`: real swaps via **Jupiter** Swap API (quote → swap → sign → send). Implemented in `src/jupiterSwap.js` and `src/liveTrader.js`.

### Live mode — required env

- `WALLET_PRIVATE_KEY` — base58 secret or JSON byte array. **Never commit this.**
- `SOLANA_RPC_URL` — mainnet RPC (public URL works for testing; use a paid RPC for production).

Optional:

- `LIVE_WALLET_PUBLIC_KEY` — if set, must match the pubkey derived from `WALLET_PRIVATE_KEY`.

**Reality check:** Jupiter routes across DEX liquidity. Very new or bonding-curve-only pump.fun names may return **no quote** until there is a route Jupiter can use. If quotes fail often, that is a liquidity/routing limitation, not a bug in the bot.

### Live guardrails

- `LIVE_KILL_SWITCH=true` blocks all live entries immediately (recommended default).
- `LIVE_MAX_DAILY_LOSS_SOL` hard-stops new entries once daily realized loss is breached.
- `LIVE_MAX_LOSS_STREAK` halts new entries after consecutive losses.
- `LIVE_MAX_NOTIONAL_PER_TRADE_SOL` caps trade size.
- `LIVE_MAX_SLIPPAGE_BPS` enforces max slippage on Jupiter quotes/swaps.
- `JITO_ENABLED=true` optionally sends signed Jupiter swap transactions to Jito first (falls back to normal RPC send if Jito fails).

### Source gating mode (optional)

- `COIN_SOURCE_MODE`:
  - `about-to-migrate`
  - `graduated`
  - `about-to-migrate-or-graduated` (default)
  - `all`
- `MIGRATION_CURVE_SOL_THRESHOLD` tracks Pump bonding-curve SOL as the pre-migration signal.
- `RAYDIUM_GRADUATED_ENABLED=true` listens for Raydium `initialize2` pool-creation logs.
- `RAYDIUM_PROGRAM_ID` is the legacy single-program setting.
- `GRADUATION_PROGRAM_IDS` lets you monitor multiple graduation programs (comma-separated).
- `GRADUATED_MINT_TTL_SECONDS` controls how long graduated mints remain eligible.
- `TABLE_MC_BANDS` maps market-cap ranges to each table (10 bands -> 10 tables) so you can compare performance per MC regime.

## Key filters included

- Creator wallet blacklist.
- Scam-like name/symbol regex.
- Initial dev buy-size sanity.
- Minimum trade flow in first window.
- Minimum unique buyers.
- Bundled sniper crowding check.
- Max concurrent positions.

## Logs you will see

- `[NEW-LISTEN]` token crossed listen MC threshold
- `[SKIP]` filtered out with reasons
- `[ENTER]` paper position opened
- `[ENTER-LIVE]` live position opened (Jupiter)
- `[MIGRATE-WATCH]` mint crossed migration curve threshold
- `[GRADUATED]` Raydium pool initialize detected for mint
- `[TP1]` first target hit
- `[EXIT]` position closed by TP/SL/time stop
- `[EXIT-LIVE]` live position closed with tx signature
- `[STATS]` running paper PnL and win rate

## Important

- Keep `.env` out of git and never commit private keys.
- Start with `TRADING_MODE=paper`, then `live` at tiny size.
- WebSocket schemas change over time; if your provider payload differs, update field mapping in `src/liveFeed.js`.
