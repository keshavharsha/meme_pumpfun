const scamNameRegex =
  /(elon|musk|official|ai ?agent|free money|100x|guaranteed|airdrop|double)/i;

function safeNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function evaluateToken({
  tokenMeta,
  stats,
  latestMcUsd,
  tokenAgeSec,
  blacklist,
  config,
  activePositionsCount,
  tableOpenCount = 0,
}) {
  const reasons = [];
  let score = 0;

  const creator = tokenMeta?.creator || tokenMeta?.dev || "";
  const name = tokenMeta?.name || "";
  const symbol = tokenMeta?.symbol || "";
  const initialBuySol = safeNum(tokenMeta?.initialBuySol, 0);
  const uniqueBuyers = safeNum(stats?.uniqueBuyers, 0);
  const bundledSnipers = safeNum(stats?.bundledSnipers, 0);
  const tradesInWindow = safeNum(stats?.tradesInWindow, 0);
  const momentumPct = safeNum(stats?.momentumPct, 0);
  const candleDirection = stats?.candleDirection || "flat";
  const lastTradeAgeSec = safeNum(stats?.lastTradeAgeSec, 999);
  const buyCount = safeNum(stats?.buyCount, 0);
  const buyRatioPct = safeNum(stats?.buyRatioPct, 0);
  const drawdownPct = safeNum(stats?.drawdownPct, 0);
  const volatilityPct = safeNum(stats?.volatilityPct, 0);
  const trendDurationSec = safeNum(stats?.trendDurationSec, 0);
  const recentVolumeSol = safeNum(stats?.recentVolumeSol, 0);
  const volumeGrowthPct = safeNum(stats?.volumeGrowthPct, 0);
  const singleTradeSharePct = safeNum(stats?.singleTradeSharePct, 0);
  const redTradesPct = safeNum(stats?.redTradesPct, 0);
  const greenCandlePct = safeNum(stats?.greenCandlePct, 0);
  const oneSecCandleCount = safeNum(stats?.oneSecCandleCount, 0);

  if (activePositionsCount >= config.maxConcurrentPositions) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: ["max concurrent paper positions reached"],
    };
  }

  if (tableOpenCount >= config.maxOpenPerTable) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: ["table position limit reached"],
    };
  }

  if (tokenAgeSec < config.minTokenAgeSeconds) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: ["token too fresh, waiting for candle confirmation"],
    };
  }

  if (tokenAgeSec > config.maxTokenAgeSeconds) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: ["token too old for early-entry strategy"],
    };
  }

  if (latestMcUsd < config.minEntryMc || latestMcUsd > config.maxEntryMc) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`mc outside entry band ${config.minEntryMc}-${config.maxEntryMc}`],
    };
  }

  if (lastTradeAgeSec > config.maxEntryTradeGapSec) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`inactive feed gap ${lastTradeAgeSec.toFixed(1)}s`],
    };
  }

  if (trendDurationSec < config.minTrendDurationSec) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`trend too short (${trendDurationSec.toFixed(1)}s)`],
    };
  }

  if (drawdownPct > config.maxDrawdownPct) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`rug-like pullback ${drawdownPct.toFixed(1)}%`],
    };
  }

  if (volatilityPct > config.maxVolatilityPct) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`volatility too high ${volatilityPct.toFixed(1)}%`],
    };
  }

  if (recentVolumeSol < config.minRecentVolumeSol) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`recent volume too low ${recentVolumeSol.toFixed(2)} SOL`],
    };
  }

  if (volumeGrowthPct < config.minVolumeGrowthPct) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`volume not increasing ${volumeGrowthPct.toFixed(1)}%`],
    };
  }

  if (oneSecCandleCount < config.minOneSecCandles) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`not enough 1s candles (${oneSecCandleCount})`],
    };
  }

  if (greenCandlePct < config.minGreenCandlePct) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`1s green candles too weak ${greenCandlePct.toFixed(1)}%`],
    };
  }

  if (candleDirection !== "up" || momentumPct < config.minHardMomentumPct) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`hard momentum gate failed ${momentumPct.toFixed(2)}%`],
    };
  }

  if (uniqueBuyers < config.minHardUniqueBuyers) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`hard unique buyer gate failed (${uniqueBuyers})`],
    };
  }

  if (singleTradeSharePct > config.maxSingleTradeSharePct) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`single whale trade domination ${singleTradeSharePct.toFixed(1)}%`],
    };
  }

  if (redTradesPct > config.maxRedTradesPct) {
    return {
      shouldEnter: false,
      score: -999,
      reasons: [`too many red trades ${redTradesPct.toFixed(1)}%`],
    };
  }

  if (!creator) {
    reasons.push("missing creator wallet");
  } else if (blacklist.has(creator)) {
    reasons.push("creator in blacklist");
    score -= 4;
  } else {
    score += 2;
  }

  if (scamNameRegex.test(`${name} ${symbol}`)) {
    reasons.push("name/symbol matched scam regex");
    score -= 2;
  } else {
    score += 1;
  }

  if (initialBuySol > 0 && initialBuySol <= 1.5) {
    score += 2;
    reasons.push("healthy initial dev buy size");
  } else if (initialBuySol > 3) {
    score -= 1;
    reasons.push("dev initial buy is high");
  }

  if (tradesInWindow >= config.minTradesInWindow) {
    score += 1;
    reasons.push("early flow confirmed");
  } else {
    reasons.push("thin early flow");
  }

  if (buyCount < config.minRecentBuys) {
    reasons.push(`recent buys too low (${buyCount})`);
    score -= 2;
  } else {
    score += 1;
  }

  if (buyRatioPct < config.minBuyRatioPct) {
    reasons.push(`buy ratio weak (${buyRatioPct.toFixed(1)}%)`);
    score -= 1;
  } else {
    score += 1;
  }

  if (uniqueBuyers >= config.minUniqueBuyers) {
    score += 1;
    reasons.push("multiple unique buyers");
  } else {
    reasons.push(`unique buyers low (${uniqueBuyers})`);
    score -= 2;
  }

  if (bundledSnipers > config.maxBundledSnipers) {
    score -= 2;
    reasons.push("too many bundled snipers");
  } else {
    score += 1;
  }

  if (stats.candleSamples < config.minCandleSamples) {
    reasons.push("not enough candle samples yet");
    score -= 1;
  } else if (momentumPct >= config.minMomentumPct) {
    reasons.push(`micro trend up ${momentumPct.toFixed(2)}%`);
    score += 2;
  } else {
    reasons.push(`weak micro trend ${momentumPct.toFixed(2)}%`);
    score -= 2;
  }

  return {
    shouldEnter: score >= config.minScoreToEnter,
    score,
    reasons,
  };
}

module.exports = { evaluateToken };
