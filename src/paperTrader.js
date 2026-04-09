function pctChange(current, entry) {
  if (!entry) return 0;
  return ((current - entry) / entry) * 100;
}

class PaperTrader {
  constructor(config, db, hooks = {}) {
    this.config = config;
    this.db = db;
    this.hooks = hooks;
    this.balanceSol = config.paperStartBalanceSol;
    this.positions = new Map();
    this.tradeLog = [];
  }

  getOpenPositionsCount() {
    return this.positions.size;
  }

  hasPosition(mint) {
    return this.positions.has(mint);
  }

  async openPosition(mint, tokenMeta, entryMcUsd, score, reasons) {
    if (this.balanceSol < this.config.tradeSizeSol) {
      console.log(`[SKIP-BALANCE] ${mint} not enough SOL for paper position`);
      return false;
    }
    if (this.positions.has(mint)) return false;

    this.balanceSol -= this.config.tradeSizeSol;
    this.positions.set(mint, {
      mint,
      symbol: tokenMeta?.symbol || "UNK",
      name: tokenMeta?.name || "Unknown",
      entryMcUsd,
      peakMcUsd: entryMcUsd,
      sizeSol: this.config.tradeSizeSol,
      openedAt: Date.now(),
      lastUpdateAt: Date.now(),
      tp1Done: false,
      profitLockArmed: false,
      score,
      reasons,
    });
    this.db?.insert({
      type: "paper-buy",
      mint,
      symbol: tokenMeta?.symbol || "UNK",
      name: tokenMeta?.name || "Unknown",
      entryMcUsd,
      sizeSol: this.config.tradeSizeSol,
      score,
      reasons,
      balanceAfter: this.balanceSol,
    });
    console.log(
      `[ENTER] ${mint} ${tokenMeta?.symbol || ""} score=${score} entryMC=$${entryMcUsd.toFixed(
        2
      )} balance=${this.balanceSol.toFixed(4)} SOL`
    );
    return true;
  }

  async onMarketUpdate(mint, currentMcUsd) {
    const position = this.positions.get(mint);
    if (!position) return;

    position.lastUpdateAt = Date.now();
    position.peakMcUsd = Math.max(position.peakMcUsd || position.entryMcUsd, currentMcUsd);
    const pnlPct = pctChange(currentMcUsd, position.entryMcUsd);
    const peakDropPct =
      position.peakMcUsd > 0 ? ((position.peakMcUsd - currentMcUsd) / position.peakMcUsd) * 100 : 0;
    const ageSec = (Date.now() - position.openedAt) / 1000;

    if (!position.profitLockArmed && pnlPct >= this.config.lockProfitTriggerPct) {
      position.profitLockArmed = true;
    }

    if (!position.tp1Done && pnlPct >= this.config.takeProfit1Pct) {
      position.tp1Done = true;
      console.log(
        `[TP1] ${mint} ${position.symbol} pnl=${pnlPct.toFixed(1)}% age=${ageSec.toFixed(1)}s`
      );
    }
    if (
      this.config.targetExitMc > 0 &&
      position.entryMcUsd < this.config.targetExitMc &&
      currentMcUsd >= this.config.targetExitMc
    ) {
      await this.closePosition(mint, currentMcUsd, "target-mc-hit");
      return;
    }

    if (pnlPct >= this.config.takeProfit2Pct) {
      await this.closePosition(mint, currentMcUsd, "tp2");
      return;
    }

    if (pnlPct <= this.config.stopLossPct) {
      await this.closePosition(mint, currentMcUsd, "stop-loss");
      return;
    }

    if (peakDropPct >= this.config.emergencyPeakDropPct) {
      await this.closePosition(mint, currentMcUsd, "peak-drop-stop");
      return;
    }

    if (position.profitLockArmed && pnlPct <= this.config.lockProfitFloorPct) {
      await this.closePosition(mint, currentMcUsd, "profit-lock-stop");
      return;
    }

    if (ageSec >= this.config.timeStopSeconds && pnlPct < 20) {
      await this.closePosition(mint, currentMcUsd, "time-stop");
    }
  }

  async closeStalePositions() {
    const now = Date.now();
    for (const [mint, pos] of this.positions.entries()) {
      const inactiveSec = (now - pos.lastUpdateAt) / 1000;
      if (inactiveSec >= this.config.inactiveSecondsForTimeStop) {
        await this.closePosition(mint, pos.entryMcUsd, "inactive-feed");
      }
    }
  }

  async closePosition(mint, exitMcUsd, reason) {
    const position = this.positions.get(mint);
    if (!position) return;

    const pnlPct = pctChange(exitMcUsd, position.entryMcUsd);
    const realized = position.sizeSol * (pnlPct / 100);
    this.balanceSol += position.sizeSol + realized;
    this.positions.delete(mint);
    this.hooks?.onClose?.(mint, {
      reason,
      exitMcUsd,
      pnlPct,
      symbol: position.symbol,
    });

    this.tradeLog.push({
      mint,
      symbol: position.symbol,
      entryMcUsd: position.entryMcUsd,
      exitMcUsd,
      pnlPct,
      realizedSol: realized,
      reason,
      openedAt: position.openedAt,
      closedAt: Date.now(),
    });
    this.db?.insert({
      type: "paper-sell",
      mint,
      symbol: position.symbol,
      entryMcUsd: position.entryMcUsd,
      exitMcUsd,
      pnlPct,
      realizedSol: realized,
      reason,
      openedAt: position.openedAt,
      closedAt: Date.now(),
      balanceAfter: this.balanceSol,
    });

    console.log(
      `[EXIT] ${mint} ${position.symbol} reason=${reason} pnl=${pnlPct.toFixed(
        1
      )}% realized=${realized.toFixed(4)} SOL balance=${this.balanceSol.toFixed(4)} SOL`
    );
  }
}

module.exports = { PaperTrader };
