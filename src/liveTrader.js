const util = require("util");

function formatLiveError(err) {
  if (err == null) return String(err);
  if (typeof err === "string") return err;
  if (err.message) return err.message;
  return util.inspect(err, { depth: 4, maxStringLength: 6000 });
}

function pctChange(current, entry) {
  if (!entry) return 0;
  return ((current - entry) / entry) * 100;
}

class LiveTrader {
  constructor(config, db, hooks = {}) {
    this.config = config;
    this.db = db;
    this.hooks = hooks;
    this.positions = new Map();
    this.pendingEntries = new Set();
    this.pendingCloses = new Set();
    this.tradeLog = [];
    this.balanceSol = Number.NaN;
    this.lossStreak = 0;
    this.haltedReason = "";
  }

  getOpenPositionsCount() {
    return this.positions.size;
  }

  hasPosition(mint) {
    return this.positions.has(mint);
  }

  getTodayLossSol() {
    const day = new Date().toISOString().slice(0, 10);
    const realizedToday = this.tradeLog
      .filter((t) => t.closedIso?.startsWith(day))
      .reduce((sum, t) => sum + t.realizedSol, 0);
    return Math.max(0, -realizedToday);
  }

  /** Wallet SOL (live only); used for STATS line. */
  async refreshSolBalance() {
    try {
      const { Connection } = require("@solana/web3.js");
      const { loadKeypair } = require("./jupiterSwap");
      const kp = loadKeypair(this.config.walletPrivateKey);
      const c = new Connection(this.config.solanaRpcUrl, "confirmed");
      const lamports = await c.getBalance(kp.publicKey);
      this.balanceSol = lamports / 1e9;
    } catch {
      this.balanceSol = Number.NaN;
    }
  }

  isHalted() {
    if (this.haltedReason) return true;
    if (this.config.liveKillSwitch) {
      this.haltedReason = "live kill switch enabled";
      return true;
    }
    if (this.lossStreak >= this.config.liveMaxLossStreak) {
      this.haltedReason = `loss streak ${this.lossStreak} reached`;
      return true;
    }
    const dailyLoss = this.getTodayLossSol();
    if (dailyLoss >= this.config.liveMaxDailyLossSol) {
      this.haltedReason = `daily loss ${dailyLoss.toFixed(4)} SOL reached`;
      return true;
    }
    return false;
  }

  async openPosition(mint, tokenMeta, entryMcUsd, score, reasons) {
    if (this.positions.has(mint) || this.pendingEntries.has(mint) || this.isHalted()) return false;
    if (this.config.tradeSizeSol > this.config.liveMaxNotionalPerTradeSol) {
      console.log(
        `[SKIP-RISK] ${mint} trade size ${this.config.tradeSizeSol} > live notional cap ${this.config.liveMaxNotionalPerTradeSol}`
      );
      return false;
    }
    const {
      buyTokenWithSol,
      assertPubkeyMatchesEnv,
      loadKeypair,
      getTokenRawBalance,
    } = require("./jupiterSwap");
    this.pendingEntries.add(mint);
    try {
      const kp = loadKeypair(this.config.walletPrivateKey);
      assertPubkeyMatchesEnv(this.config, kp);
      const lamports = BigInt(Math.floor(this.config.tradeSizeSol * 1e9));
      if (lamports <= 0n) return false;
      const r = await buyTokenWithSol(this.config, {
        mint,
        lamportsIn: lamports,
        slippageBps: this.config.liveMaxSlippageBps,
      });
      let tokenBal = await getTokenRawBalance(r.connection, r.keypair.publicKey, mint);
      if (tokenBal === 0n) tokenBal = r.tokenOut;
      const spentSol = Number(r.spentLamports) / 1e9;
      const fillMcUsd = entryMcUsd;
      this.positions.set(mint, {
        mint,
        symbol: tokenMeta?.symbol || "UNK",
        name: tokenMeta?.name || "Unknown",
        entryMcUsd: fillMcUsd,
        peakMcUsd: fillMcUsd,
        sizeSol: spentSol,
        spentLamports: r.spentLamports,
        tokenAmountRaw: tokenBal,
        feeSol: 0,
        openedAt: Date.now(),
        lastUpdateAt: Date.now(),
        tp1Done: false,
        profitLockArmed: false,
        score,
        reasons,
        buyTxSignature: r.txSignature,
      });
      this.db?.insert({
        type: "live-buy",
        mint,
        symbol: tokenMeta?.symbol || "UNK",
        name: tokenMeta?.name || "Unknown",
        entryMcUsd: fillMcUsd,
        expectedEntryMcUsd: entryMcUsd,
        sizeSol: spentSol,
        feeSol: 0,
        score,
        reasons,
        txSignature: r.txSignature,
      });
      console.log(
        `[ENTER-LIVE] ${mint} ${tokenMeta?.symbol || ""} score=${score} entryMC=$${fillMcUsd.toFixed(
          2
        )} size=${spentSol.toFixed(4)} SOL tx=${r.txSignature} (Jupiter)`
      );
      await this.refreshSolBalance();
      return true;
    } catch (err) {
      const msg = formatLiveError(err);
      console.log(`[LIVE-BUY-ERROR] ${mint} ${msg}`);
      this.db?.insert({
        type: "live-error",
        stage: "buy",
        mint,
        symbol: tokenMeta?.symbol || "UNK",
        message: msg.slice(0, 8000),
      });
      return false;
    } finally {
      this.pendingEntries.delete(mint);
    }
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
      console.log(`[TP1] ${mint} ${position.symbol} pnl=${pnlPct.toFixed(1)}% age=${ageSec.toFixed(1)}s`);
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
    if (this.pendingCloses.has(mint)) return;
    const { Connection } = require("@solana/web3.js");
    const { sellTokenForSol, getTokenRawBalance, loadKeypair } = require("./jupiterSwap");
    this.pendingCloses.add(mint);
    try {
      const kp = loadKeypair(this.config.walletPrivateKey);
      const connection = new Connection(this.config.solanaRpcUrl, "confirmed");
      const bal = await getTokenRawBalance(connection, kp.publicKey, mint);
      const sellAmount = bal > 0n ? bal : position.tokenAmountRaw;
      const baseSell = this.config.liveSellMaxSlippageBps;
      const slippageTries = [
        baseSell,
        Math.min(2500, baseSell + 400),
        Math.min(3000, baseSell + 1000),
      ];
      let out;
      let lastErr;
      for (const slippageBps of slippageTries) {
        try {
          out = await sellTokenForSol(this.config, {
            mint,
            tokenAmountRaw: sellAmount,
            slippageBps,
            keypair: kp,
            connection,
          });
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (!out) throw lastErr || new Error("sell retries exhausted");
      const receivedLamports = out.receivedLamports;
      const spentLamports = position.spentLamports;
      const netRealizedSol = (Number(receivedLamports) - Number(spentLamports)) / 1e9;
      const pnlPct =
        Number(spentLamports) > 0
          ? ((Number(receivedLamports) - Number(spentLamports)) / Number(spentLamports)) * 100
          : pctChange(exitMcUsd, position.entryMcUsd);
      const actualExitMcUsd = exitMcUsd;
      const closedAt = Date.now();
      const closedIso = new Date(closedAt).toISOString();
      this.positions.delete(mint);
      this.hooks?.onClose?.(mint, {
        reason,
        exitMcUsd: actualExitMcUsd,
        pnlPct,
        symbol: position.symbol,
      });
      this.tradeLog.push({
        mint,
        symbol: position.symbol,
        entryMcUsd: position.entryMcUsd,
        exitMcUsd: actualExitMcUsd,
        pnlPct,
        realizedSol: netRealizedSol,
        reason,
        openedAt: position.openedAt,
        closedAt,
        closedIso,
        txSignature: out.txSignature,
      });
      if (netRealizedSol < 0) this.lossStreak += 1;
      else this.lossStreak = 0;
      this.db?.insert({
        type: "live-sell",
        mint,
        symbol: position.symbol,
        entryMcUsd: position.entryMcUsd,
        exitMcUsd: actualExitMcUsd,
        pnlPct,
        realizedSol: netRealizedSol,
        reason,
        openedAt: position.openedAt,
        closedAt,
        buyTxSignature: position.buyTxSignature || "",
        sellTxSignature: out.txSignature,
        feeSol: position.feeSol || 0,
      });
      console.log(
        `[EXIT-LIVE] ${mint} ${position.symbol} reason=${reason} pnl=${pnlPct.toFixed(
          1
        )}% net=${netRealizedSol.toFixed(4)} SOL tx=${out.txSignature} (Jupiter)`
      );
      await this.refreshSolBalance();
    } catch (err) {
      const msg = formatLiveError(err);
      if (msg.includes("no token balance to sell")) {
        // Token balance is already zero on-chain; treat as locally closed
        // to stop repeated close attempts/log spam for this mint.
        this.positions.delete(mint);
        this.hooks?.onClose?.(mint, {
          reason: "no-balance-local-close",
          exitMcUsd,
          pnlPct: pctChange(exitMcUsd, position.entryMcUsd),
          symbol: position.symbol,
        });
        this.db?.insert({
          type: "live-info",
          stage: "sell",
          mint,
          symbol: position.symbol,
          reason,
          message: "position closed locally after zero token balance detected",
        });
        console.log(`[LIVE-SELL-INFO] ${mint} position closed locally (token balance already zero)`);
        return;
      }
      console.log(`[LIVE-SELL-ERROR] ${mint} ${msg}`);
      this.db?.insert({
        type: "live-error",
        stage: "sell",
        mint,
        symbol: position.symbol,
        reason,
        message: msg.slice(0, 8000),
      });
    } finally {
      this.pendingCloses.delete(mint);
    }
  }
}

module.exports = { LiveTrader };
