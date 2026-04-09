# Pump.fun Live Paper Trader

Live-data, paper-only bot scaffold for early pump.fun token filtering and simulated entries/exits.

## What it does

- Streams new token + trade events from a WebSocket feed.
- Scores each new token with practical early filters.
- Logs every `SKIP` vs `ENTER` decision with reasons.
- Paper trades only: no wallet signing, no real money execution.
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

## Key filters included

- Creator wallet blacklist.
- Scam-like name/symbol regex.
- Initial dev buy-size sanity.
- Minimum trade flow in first window.
- Minimum unique buyers.
- Bundled sniper crowding check.
- Max concurrent positions.

## Logs you will see

- `[NEW]` new token detected
- `[SKIP]` filtered out with reasons
- `[ENTER]` paper position opened
- `[TP1]` first target hit
- `[EXIT]` position closed by TP/SL/time stop
- `[STATS]` running paper PnL and win rate

## Important

- This repository is configured for paper trading only.
- Do not connect private keys here.
- WebSocket schemas change over time; if your provider payload differs, update field mapping in `src/liveFeed.js`.
