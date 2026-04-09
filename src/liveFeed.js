const WebSocket = require("ws");

function safeNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function deriveMc(data) {
  const direct = safeNum(data.marketCapUsd, 0);
  if (direct > 0) return { value: direct, isProxy: false };

  const usdFromCurve = safeNum(data.vSolInBondingCurve, 0) * safeNum(data.solPriceUsd, 0);
  if (usdFromCurve > 0) return { value: usdFromCurve, isProxy: false };

  const fdv = safeNum(data.fdv, 0);
  if (fdv > 0) return { value: fdv, isProxy: false };

  // Some feeds only expose bonding curve SOL. We use it as a monotonic proxy
  // so paper-trade entry/exit logic can still run on live data.
  const curveSolProxy = safeNum(data.vSolInBondingCurve, 0);
  if (curveSolProxy > 0) return { value: curveSolProxy, isProxy: true };

  return { value: 0, isProxy: true };
}

class LiveFeed {
  constructor(websocketUrl, subscribeAllTrades = true) {
    this.websocketUrl = websocketUrl;
    this.subscribeAllTrades = subscribeAllTrades;
    this.ws = null;
    this.handlers = {
      newToken: [],
      trade: [],
      open: [],
      close: [],
      error: [],
    };
    this.subscribedMints = new Set();
    this.tradeDebugCount = 0;
  }

  on(event, cb) {
    this.handlers[event].push(cb);
  }

  emit(event, payload) {
    for (const handler of this.handlers[event]) handler(payload);
  }

  connect() {
    this.ws = new WebSocket(this.websocketUrl);

    this.ws.on("open", () => {
      this.emit("open");
      this.subscribe();
    });

    this.ws.on("message", (raw) => {
      try {
        const data = JSON.parse(raw.toString());
        const mint = data.mint || data.ca || data.tokenAddress;
        if (!mint) return;

        if (data.txType === "create" || data.type === "newToken") {
          const tokenMeta = {
            mint,
            name: data.name || "",
            symbol: data.symbol || "",
            creator: data.traderPublicKey || data.creator || "",
            initialBuySol: safeNum(data.solAmount, 0),
          };
          this.emit("newToken", tokenMeta);
          this.subscribeMintTrades(mint);
          return;
        }

        if (data.txType === "buy" || data.txType === "sell" || data.type === "trade") {
          const mc = deriveMc(data);
          if (this.tradeDebugCount < 8) {
            this.tradeDebugCount += 1;
            console.log(
              "[TRADE-RAW]",
              JSON.stringify({
                mint,
                txType: data.txType || data.type || "unknown",
                marketCapUsd: data.marketCapUsd,
                vSolInBondingCurve: data.vSolInBondingCurve,
                traderPublicKey: data.traderPublicKey,
                slot: data.slot,
                solAmount: data.solAmount,
              })
            );
          }
          this.emit("trade", {
            mint,
            side: data.txType || data.side || "unknown",
            marketCapUsd: mc.value,
            mcIsProxy: mc.isProxy,
            curveSol: safeNum(data.vSolInBondingCurve, 0),
            trader: data.traderPublicKey || "",
            slot: data.slot || 0,
            solAmount: safeNum(data.solAmount, 0),
          });
        }
      } catch (error) {
        this.emit("error", error);
      }
    });

    this.ws.on("close", () => {
      this.emit("close");
      setTimeout(() => this.connect(), 1500);
    });

    this.ws.on("error", (error) => {
      this.emit("error", error);
    });
  }

  subscribe() {
    const subs = [{ method: "subscribeNewToken" }];
    if (this.subscribeAllTrades) {
      subs.push({ method: "subscribeTokenTrade", keys: [] });
    }
    for (const sub of subs) {
      this.ws.send(JSON.stringify(sub));
    }
  }

  subscribeMintTrades(mint) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (!mint || this.subscribedMints.has(mint)) return;
    this.subscribedMints.add(mint);
    this.ws.send(JSON.stringify({ method: "subscribeTokenTrade", keys: [mint] }));
  }
}

module.exports = { LiveFeed };
