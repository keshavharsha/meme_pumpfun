const { config: _ignored } = require("dotenv");
const { loadBlacklist } = require("./blacklist");
const { evaluateToken } = require("./filterEngine");
const { LiveFeed } = require("./liveFeed");
const { PaperTrader } = require("./paperTrader");
const { LiveTrader } = require("./liveTrader");
const { RaydiumGraduationFeed } = require("./raydiumGraduationFeed");
const { EventDb } = require("./db");
const config = require("./config");

const blacklist = loadBlacklist(config.blacklistPath);
const db = new EventDb(config.dbPath);
const tableOpenCounts = new Map();
const mintToTable = new Map();
const candidateTables = Array.from({ length: config.tableCount }, () => []);
const isLiveMode = config.tradingMode === "live";
if (!["paper", "live"].includes(config.tradingMode)) {
  throw new Error(`Invalid TRADING_MODE=${config.tradingMode}. Use paper or live.`);
}
if (isLiveMode) {
  if (!config.walletPrivateKey) {
    throw new Error("WALLET_PRIVATE_KEY is required when TRADING_MODE=live (Jupiter swaps)");
  }
  if (!config.solanaRpcUrl) {
    throw new Error("SOLANA_RPC_URL is required when TRADING_MODE=live");
  }
}
const trader = (isLiveMode ? new LiveTrader(config, db, {
  onClose: (mint) => {
    const tableId = mintToTable.get(mint);
    if (tableId === undefined) return;
    tableOpenCounts.set(tableId, Math.max(0, (tableOpenCounts.get(tableId) || 0) - 1));
    mintToTable.delete(mint);
  },
}) : new PaperTrader(config, db, {
  onClose: (mint) => {
    const tableId = mintToTable.get(mint);
    if (tableId === undefined) return;
    tableOpenCounts.set(tableId, Math.max(0, (tableOpenCounts.get(tableId) || 0) - 1));
    mintToTable.delete(mint);
  },
}));
const feed = new LiveFeed(config.websocketUrl, config.subscribeAllTrades);
const graduationFeeds =
  isLiveMode && config.raydiumGraduatedEnabled
    ? config.graduationProgramIds.map(
        (pid, idx) => new RaydiumGraduationFeed(config.solanaRpcUrl, pid, `program-${idx + 1}`)
      )
    : [];
const graduatedMints = new Map();

const tokenState = new Map();

function getTableId(mint) {
  let hash = 0;
  for (let i = 0; i < mint.length; i += 1) {
    hash = (hash * 31 + mint.charCodeAt(i)) >>> 0;
  }
  return hash % config.tableCount;
}

function tableIdForCoin(mint, mcUsd = 0) {
  const bands = Array.isArray(config.tableMcBands) ? config.tableMcBands : [];
  if (bands.length > 0 && Number.isFinite(mcUsd) && mcUsd > 0) {
    const idx = bands.findIndex((b) => mcUsd >= b.min && mcUsd < b.max);
    if (idx >= 0) return idx % config.tableCount;
    if (mcUsd >= bands[bands.length - 1].max) return (bands.length - 1) % config.tableCount;
  }
  return getTableId(mint);
}

function upsertTableCandidate(tableId, candidate) {
  const table = candidateTables[tableId];
  const idx = table.findIndex((c) => c.mint === candidate.mint);
  if (idx >= 0) table[idx] = candidate;
  else table.push(candidate);
  table.sort((a, b) => b.score - a.score || b.mc - a.mc);
  if (table.length > config.candidatesPerTable) table.length = config.candidatesPerTable;
}

function markGraduated(mint) {
  if (!mint) return;
  graduatedMints.set(mint, Date.now() + config.graduatedMintTtlSeconds * 1000);
}

function isSourceAllowed(mint, state) {
  const mode = config.coinSourceMode;
  if (mode === "all") return true;
  const aboutToMigrate = (state?.maxCurveSol || 0) >= config.migrationCurveSolThreshold;
  const graduated = graduatedMints.has(mint);
  if (mode === "about-to-migrate") return aboutToMigrate;
  if (mode === "graduated") return graduated;
  return aboutToMigrate || graduated;
}

function getState(mint) {
  if (!tokenState.has(mint)) {
    tokenState.set(mint, {
      tokenMeta: null,
      trades: [],
      buyers: new Set(),
      seenSlots: new Set(),
      bundledSnipers: 0,
      latestMcUsd: 0,
      maxCurveSol: 0,
      markedMigrateWatch: false,
      skipLogAt: 0,
      surfacedAtListenMc: false,
    });
  }
  return tokenState.get(mint);
}

function getStats(state) {
  const now = Date.now();
  const cut = now - config.tradeWindowSeconds * 1000;
  state.trades = state.trades.filter((t) => t.ts >= cut);
  const prices = state.trades.map((t) => t.mc).filter((v) => v > 0);
  const first = prices[0] || 0;
  const last = prices[prices.length - 1] || 0;
  const maxPrice = prices.length ? Math.max(...prices) : 0;
  const minPrice = prices.length ? Math.min(...prices) : 0;
  const momentumPct = first > 0 ? ((last - first) / first) * 100 : 0;
  const drawdownPct = maxPrice > 0 ? ((maxPrice - last) / maxPrice) * 100 : 0;
  const volatilityPct = minPrice > 0 ? ((maxPrice - minPrice) / minPrice) * 100 : 0;
  const candleDirection = momentumPct > 0.2 ? "up" : momentumPct < -0.2 ? "down" : "flat";
  const buyCount = state.trades.filter((t) => t.side === "buy").length;
  const sellCount = state.trades.filter((t) => t.side === "sell").length;
  const totalFlow = buyCount + sellCount;
  const redTradesPct = totalFlow > 0 ? (sellCount / totalFlow) * 100 : 0;
  const totalVolumeSol = state.trades.reduce((sum, t) => sum + (t.solAmount || 0), 0);
  const maxSingleTradeSol = state.trades.reduce((max, t) => Math.max(max, t.solAmount || 0), 0);
  const singleTradeSharePct = totalVolumeSol > 0 ? (maxSingleTradeSol / totalVolumeSol) * 100 : 0;
  const buyRatioPct = totalFlow > 0 ? (buyCount / totalFlow) * 100 : 0;
  const halfTs = cut + (now - cut) / 2;
  const earlyVolumeSol = state.trades
    .filter((t) => t.ts >= cut && t.ts < halfTs)
    .reduce((sum, t) => sum + (t.solAmount || 0), 0);
  const recentVolumeSol = state.trades
    .filter((t) => t.ts >= halfTs)
    .reduce((sum, t) => sum + (t.solAmount || 0), 0);
  const volumeGrowthPct =
    earlyVolumeSol > 0 ? ((recentVolumeSol - earlyVolumeSol) / earlyVolumeSol) * 100 : 0;
  const lastTradeTs = state.trades.length ? state.trades[state.trades.length - 1].ts : 0;
  const firstTradeTs = state.trades.length ? state.trades[0].ts : 0;
  const lastTradeAgeSec = lastTradeTs ? (now - lastTradeTs) / 1000 : 999;
  const trendDurationSec = firstTradeTs ? (lastTradeTs - firstTradeTs) / 1000 : 0;
  const candlesBySec = new Map();
  for (const t of state.trades) {
    const sec = Math.floor(t.ts / 1000);
    const existing = candlesBySec.get(sec);
    if (!existing) {
      candlesBySec.set(sec, { open: t.mc, close: t.mc });
    } else {
      existing.close = t.mc;
    }
  }
  const oneSecCandles = Array.from(candlesBySec.values()).slice(-10);
  const greenCount = oneSecCandles.filter((c) => c.close > c.open).length;
  const greenCandlePct = oneSecCandles.length ? (greenCount / oneSecCandles.length) * 100 : 0;
  return {
    tradesInWindow: state.trades.length,
    uniqueBuyers: state.buyers.size,
    bundledSnipers: state.bundledSnipers,
    candleSamples: prices.length,
    momentumPct,
    candleDirection,
    buyCount,
    sellCount,
    redTradesPct,
    buyRatioPct,
    totalVolumeSol,
    maxSingleTradeSol,
    singleTradeSharePct,
    lastTradeAgeSec,
    drawdownPct,
    volatilityPct,
    trendDurationSec,
    oneSecCandleCount: oneSecCandles.length,
    greenCandlePct,
    recentVolumeSol,
    earlyVolumeSol,
    volumeGrowthPct,
  };
}

feed.on("open", () => {
  console.log(`[BOOT] ${isLiveMode ? "LIVE" : "PAPER"} trader started on ${config.websocketUrl}`);
  console.log(
    `[BOOT] config mode=${config.tradingMode} tradeSize=${config.tradeSizeSol} SOL minScore=${config.minScoreToEnter} TP1=${config.takeProfit1Pct}% TP2=${config.takeProfit2Pct}% SL=${config.stopLossPct}%`
  );
  console.log(`[BOOT] event db path ${config.dbPath}`);
  if (isLiveMode) {
    console.log(
      `[BOOT] live Jupiter guardrails slippage<=${config.liveMaxSlippageBps}bps dailyLoss<=${config.liveMaxDailyLossSol} streak<=${config.liveMaxLossStreak} killSwitch=${config.liveKillSwitch}`
    );
  }
  console.log(
    `[BOOT] source mode=${config.coinSourceMode} migrateCurve>=${config.migrationCurveSolThreshold} raydiumGraduated=${config.raydiumGraduatedEnabled}`
  );
  if (graduationFeeds.length) {
    for (const gf of graduationFeeds) gf.start();
    console.log(`[BOOT] Graduation logs enabled programs=${config.graduationProgramIds.join(",")}`);
  }
});

feed.on("close", () => {
  console.log("[WS] Disconnected. Reconnecting...");
});

feed.on("error", (err) => {
  console.log("[WS-ERROR]", err.message || err);
});

for (const gf of graduationFeeds) {
  gf.on("graduated", ({ mint, signature, source }) => {
    markGraduated(mint);
    feed.subscribeMintTrades(mint);
    const state = getState(mint);
    if (!state.tokenMeta) {
      state.tokenMeta = {
        mint,
        name: "Graduated",
        symbol: "GRAD",
        creator: source || "graduation",
        initialBuySol: 0,
      };
      state.createdAt = Date.now() - (config.minTokenAgeSeconds + 1) * 1000;
    }
    upsertTableCandidate(tableIdForCoin(mint, state.latestMcUsd || 0), {
      mint,
      symbol: state.tokenMeta?.symbol || "GRAD",
      score: config.minScoreToEnter,
      mc: state.latestMcUsd || config.minListenMc,
      ts: Date.now(),
    });
    console.log(`[GRADUATED] mint=${mint} source=${source || "program"} sig=${signature}`);
  });
  gf.on("error", (err) => {
    console.log("[GRADUATION-ERROR]", err.message || err);
  });
}

feed.on("newToken", (tokenMeta) => {
  const state = getState(tokenMeta.mint);
  state.tokenMeta = tokenMeta;
  state.createdAt = Date.now();
});

feed.on("trade", async (trade) => {
  const effectiveMc = trade.mcIsProxy
    ? trade.marketCapUsd * config.mcProxyMultiplier
    : trade.marketCapUsd;
  const hasOpenPosition = trader.hasPosition(trade.mint);

  const state = getState(trade.mint);
  const candidateMcForGates = Math.max(effectiveMc || 0, state.latestMcUsd || 0);
  state.maxCurveSol = Math.max(state.maxCurveSol || 0, trade.curveSol || 0);
  if ((trade.curveSol || 0) >= config.migrationCurveSolThreshold && !state.markedMigrateWatch) {
    state.markedMigrateWatch = true;
    feed.subscribeMintTrades(trade.mint);
    console.log(`[MIGRATE-WATCH] ${trade.mint} curveSol=${(trade.curveSol || 0).toFixed(2)}`);
  }
  if (!hasOpenPosition && !isSourceAllowed(trade.mint, state)) return;
  if (!hasOpenPosition && candidateMcForGates < config.minListenMc) return;

  if (!state.tokenMeta) {
    state.tokenMeta = {
      mint: trade.mint,
      name: "Unknown",
      symbol: "UNK",
      creator: "",
      initialBuySol: 0,
    };
    // Backdate inferred discovery so non-new tokens can pass age gate.
    state.createdAt = Date.now() - (config.minTokenAgeSeconds + 1) * 1000;
    console.log(`[DISCOVER] ${trade.mint} inferred from live trade flow`);
  }
  state.latestMcUsd = effectiveMc || state.latestMcUsd || 0;
  if (!state.surfacedAtListenMc && state.latestMcUsd >= config.minListenMc) {
    state.surfacedAtListenMc = true;
    console.log(
      `[NEW-LISTEN] ${trade.mint} ${state.tokenMeta?.symbol || ""} ${state.tokenMeta?.name || ""} mc=$${state.latestMcUsd.toFixed(
        2
      )} creator=${state.tokenMeta?.creator || "unknown"}`
    );
  }
  state.trades.push({
    ts: Date.now(),
    side: trade.side,
    slot: trade.slot,
    mc: state.latestMcUsd,
    solAmount: trade.solAmount || 0,
  });
  if (trade.side === "buy" && trade.trader) state.buyers.add(trade.trader);

  if (trade.side === "buy" && trade.slot) {
    if (state.seenSlots.has(trade.slot)) {
      state.bundledSnipers += 1;
    } else {
      state.seenSlots.add(trade.slot);
    }
  }

  if (hasOpenPosition) {
    await trader.onMarketUpdate(trade.mint, state.latestMcUsd);
    return;
  }

  if (!state.tokenMeta || !state.latestMcUsd) {
    return;
  }
  const stats = getStats(state);
  const tableId = tableIdForCoin(trade.mint, state.latestMcUsd);
  const tableOpenCount = tableOpenCounts.get(tableId) || 0;

  const tokenAgeSec = (Date.now() - state.createdAt) / 1000;

  const decision = evaluateToken({
    tokenMeta: state.tokenMeta,
    stats,
    latestMcUsd: state.latestMcUsd,
    tokenAgeSec,
    blacklist,
    config,
    activePositionsCount: trader.getOpenPositionsCount(),
    tableOpenCount,
  });

  if (!decision.shouldEnter) {
    const now = Date.now();
    if (now - state.skipLogAt >= 6000) {
      state.skipLogAt = now;
      console.log(
        `[SKIP] ${trade.mint} score=${decision.score} mc=$${state.latestMcUsd.toFixed(2)} reasons=${decision.reasons.join(
          " | "
        )}`
      );
      db.insert({
        type: "skip",
        mint: trade.mint,
        symbol: state.tokenMeta?.symbol || "UNK",
        mc: state.latestMcUsd,
        score: decision.score,
        reasons: decision.reasons,
      });
    }
    return;
  }

  db.insert({
    type: "selected",
    mint: trade.mint,
    symbol: state.tokenMeta?.symbol || "UNK",
    tableId,
    mc: state.latestMcUsd,
    score: decision.score,
    reasons: decision.reasons,
    stats,
  });
  upsertTableCandidate(tableId, {
    mint: trade.mint,
    symbol: state.tokenMeta?.symbol || "UNK",
    score: decision.score,
    mc: state.latestMcUsd,
    ts: Date.now(),
  });

  const opened = await trader.openPosition(
    trade.mint,
    state.tokenMeta,
    state.latestMcUsd,
    decision.score,
    decision.reasons
  );
  if (opened) {
    tableOpenCounts.set(tableId, tableOpenCount + 1);
    mintToTable.set(trade.mint, tableId);
  }
});

setInterval(() => {
  void (async () => {
    if (isLiveMode && typeof trader.refreshSolBalance === "function") {
      await trader.refreshSolBalance();
    }
    await trader.closeStalePositions().catch((err) => {
      console.log("[CLOSE-STALE-ERROR]", err.message || err);
    });
    const closed = trader.tradeLog.length;
    if (closed > 0) {
      const wins = trader.tradeLog.filter((t) => t.pnlPct > 0).length;
      const net = trader.tradeLog.reduce((sum, t) => sum + t.realizedSol, 0);
      const inactiveExits = trader.tradeLog.filter((t) => t.reason === "inactive-feed").length;
      const balStr = Number.isFinite(trader.balanceSol) ? trader.balanceSol.toFixed(4) : "n/a";
      console.log(
        `[STATS] open=${trader.getOpenPositionsCount()} closed=${closed} wins=${wins} winRate=${(
          (wins / closed) *
          100
        ).toFixed(1)}% inactiveExits=${inactiveExits} net=${net.toFixed(4)} SOL balance=${balStr} SOL`
      );
    }
  })();
}, 15000);

setInterval(() => {
  for (let i = 0; i < candidateTables.length; i += 1) {
    const table = candidateTables[i];
    if (!table.length) continue;
    const top = table
      .slice(0, 3)
      .map((c) => `${c.symbol}@${c.mc.toFixed(0)}(s${c.score})`)
      .join(", ");
    console.log(`[TABLE ${i}] open=${tableOpenCounts.get(i) || 0} top=${top}`);
  }
}, 15000);

setInterval(() => {
  for (let i = 0; i < candidateTables.length; i += 1) {
    candidateTables[i] = [];
  }
  console.log("[TABLES] rotated candidate tables");
}, config.tableResetSeconds * 1000);

setInterval(() => {
  const now = Date.now();
  for (const [mint, expiresAt] of graduatedMints.entries()) {
    if (expiresAt <= now) graduatedMints.delete(mint);
  }
}, 30000);

feed.connect();
