const dotenv = require("dotenv");

dotenv.config();

function envNumber(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function envBoolean(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const normalized = String(raw).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function envList(name, fallback = []) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  return String(raw)
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

function envMcBands(name, fallback) {
  const raw = process.env[name];
  const source = raw === undefined || raw === null || raw === "" ? fallback : String(raw);
  return source
    .split(",")
    .map((chunk) => {
      const part = chunk.trim();
      if (!part) return null;
      const [loRaw, hiRaw] = part.split("-");
      const min = Number(loRaw);
      const max = Number(hiRaw);
      if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
      return { min, max };
    })
    .filter(Boolean);
}

function envString(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  return String(raw).trim();
}

module.exports = {
  websocketUrl: process.env.PUMPFUN_WS_URL || "wss://pumpportal.fun/api/data",
  tradingMode: (process.env.TRADING_MODE || "paper").trim().toLowerCase(),
  /** Live mode uses Jupiter Swap API (lite-api) quote + swap in-process (see src/jupiterSwap.js). */
  solanaRpcUrl: process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
  /** Base58 secret key or JSON array [..] — never commit. Required when TRADING_MODE=live */
  walletPrivateKey: process.env.WALLET_PRIVATE_KEY || "",
  liveKillSwitch: envBoolean("LIVE_KILL_SWITCH", true),
  liveWalletPublicKey: process.env.LIVE_WALLET_PUBLIC_KEY || "",
  liveMaxSlippageBps: envNumber("LIVE_MAX_SLIPPAGE_BPS", 250),
  /** Often higher than buy — memecoin sells fail simulation if price moves (maps to Jupiter slippage). */
  liveSellMaxSlippageBps: envNumber("LIVE_SELL_MAX_SLIPPAGE_BPS", 800),
  liveMinSolReserve: envNumber("LIVE_MIN_SOL_RESERVE", 0.2),
  liveMaxDailyLossSol: envNumber("LIVE_MAX_DAILY_LOSS_SOL", 0.25),
  liveMaxLossStreak: envNumber("LIVE_MAX_LOSS_STREAK", 5),
  liveMaxNotionalPerTradeSol: envNumber("LIVE_MAX_NOTIONAL_PER_TRADE_SOL", 0.1),
  liveFeeBufferBps: envNumber("LIVE_FEE_BUFFER_BPS", 50),
  jitoEnabled: envBoolean("JITO_ENABLED", false),
  jitoUrl: envString("JITO_URL", "https://mainnet.block-engine.jito.wtf/api/v1/transactions"),
  jitoAuth: envString("JITO_AUTH", ""),
  subscribeAllTrades: envBoolean("SUBSCRIBE_ALL_TRADES", true),
  coinSourceMode: envString("COIN_SOURCE_MODE", "about-to-migrate-or-graduated"),
  migrationCurveSolThreshold: envNumber("MIGRATION_CURVE_SOL_THRESHOLD", 70),
  raydiumGraduatedEnabled: envBoolean("RAYDIUM_GRADUATED_ENABLED", true),
  raydiumProgramId: envString("RAYDIUM_PROGRAM_ID", "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"),
  graduationProgramIds: envList("GRADUATION_PROGRAM_IDS", [
    envString("RAYDIUM_PROGRAM_ID", "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"),
  ]),
  graduatedMintTtlSeconds: envNumber("GRADUATED_MINT_TTL_SECONDS", 21600),
  tradeSizeSol: envNumber("TRADE_SIZE_SOL", 0.05),
  maxConcurrentPositions: envNumber("MAX_CONCURRENT_POSITIONS", 3),
  minScoreToEnter: envNumber("MIN_SCORE_TO_ENTER", 3),
  takeProfit1Pct: envNumber("TP1_PCT", 80),
  takeProfit2Pct: envNumber("TP2_PCT", 160),
  stopLossPct: envNumber("STOP_LOSS_PCT", -30),
  timeStopSeconds: envNumber("TIME_STOP_SECONDS", 75),
  inactiveSecondsForTimeStop: envNumber("INACTIVE_SECONDS_FOR_TIME_STOP", 20),
  minTradesInWindow: envNumber("MIN_TRADES_IN_WINDOW", 3),
  tableCount: envNumber("TABLE_COUNT", 10),
  tableMcBands: envMcBands(
    "TABLE_MC_BANDS",
    "7000-15000,15000-30000,30000-40000,40000-50000,50000-60000,60000-70000,70000-90000,90000-120000,120000-200000,200000-999999999"
  ),
  candidatesPerTable: envNumber("CANDIDATES_PER_TABLE", 10),
  maxOpenPerTable: envNumber("MAX_OPEN_PER_TABLE", 2),
  tableResetSeconds: envNumber("TABLE_RESET_SECONDS", 90),
  maxBundledSnipers: envNumber("MAX_BUNDLED_SNIPERS", 4),
  tradeWindowSeconds: envNumber("TRADE_WINDOW_SECONDS", 20),
  minTokenAgeSeconds: envNumber("MIN_TOKEN_AGE_SECONDS", 8),
  maxTokenAgeSeconds: envNumber("MAX_TOKEN_AGE_SECONDS", 1800),
  minListenMc: envNumber("MIN_LISTEN_MC", 10000),
  minEntryMc: envNumber("MIN_ENTRY_MC", 3000),
  maxEntryMc: envNumber("MAX_ENTRY_MC", 10000),
  targetExitMc: envNumber("TARGET_EXIT_MC", 0),
  mcProxyMultiplier: envNumber("MC_PROXY_MULTIPLIER", 120),
  minCandleSamples: envNumber("MIN_CANDLE_SAMPLES", 5),
  minMomentumPct: envNumber("MIN_MOMENTUM_PCT", 1.2),
  maxEntryTradeGapSec: envNumber("MAX_ENTRY_TRADE_GAP_SEC", 3),
  minRecentBuys: envNumber("MIN_RECENT_BUYS", 2),
  minBuyRatioPct: envNumber("MIN_BUY_RATIO_PCT", 45),
  minRecentVolumeSol: envNumber("MIN_RECENT_VOLUME_SOL", 1.2),
  minVolumeGrowthPct: envNumber("MIN_VOLUME_GROWTH_PCT", 20),
  minOneSecCandles: envNumber("MIN_ONE_SEC_CANDLES", 8),
  minGreenCandlePct: envNumber("MIN_GREEN_CANDLE_PCT", 55),
  minUniqueBuyers: envNumber("MIN_UNIQUE_BUYERS", 5),
  maxDrawdownPct: envNumber("MAX_DRAWDOWN_PCT", 8),
  maxVolatilityPct: envNumber("MAX_VOLATILITY_PCT", 18),
  minTrendDurationSec: envNumber("MIN_TREND_DURATION_SEC", 12),
  maxSingleTradeSharePct: envNumber("MAX_SINGLE_TRADE_SHARE_PCT", 45),
  maxRedTradesPct: envNumber("MAX_RED_TRADES_PCT", 55),
  emergencyPeakDropPct: envNumber("EMERGENCY_PEAK_DROP_PCT", 22),
  minHardMomentumPct: envNumber("MIN_HARD_MOMENTUM_PCT", 2),
  minHardUniqueBuyers: envNumber("MIN_HARD_UNIQUE_BUYERS", 6),
  lockProfitTriggerPct: envNumber("LOCK_PROFIT_TRIGGER_PCT", 2),
  lockProfitFloorPct: envNumber("LOCK_PROFIT_FLOOR_PCT", 0.3),
  blacklistPath: process.env.BLACKLIST_PATH || "./data/blacklist.json",
  dbPath: process.env.DB_PATH || "./data/trade-events.jsonl",
  paperStartBalanceSol: envNumber("PAPER_START_BALANCE_SOL", 1),
};
