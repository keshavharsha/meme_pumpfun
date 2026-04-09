const { Connection, PublicKey } = require("@solana/web3.js");

const WSOL_MINT = "So11111111111111111111111111111111111111112";

function pickCandidateMint(accounts = []) {
  if (!Array.isArray(accounts) || accounts.length < 2) return "";
  for (const key of accounts) {
    if (typeof key !== "string") continue;
    if (key === WSOL_MINT) continue;
    if (key.endsWith("pump")) return key;
  }
  for (const key of accounts) {
    if (typeof key !== "string") continue;
    if (key === WSOL_MINT) continue;
    return key;
  }
  return "";
}

class RaydiumGraduationFeed {
  constructor(rpcUrl, programId, sourceLabel = "program") {
    this.connection = new Connection(rpcUrl, "confirmed");
    this.programId = new PublicKey(programId);
    this.sourceLabel = sourceLabel;
    this.handlers = { graduated: [], error: [] };
    this.subId = null;
  }

  on(event, cb) {
    this.handlers[event].push(cb);
  }

  emit(event, payload) {
    for (const handler of this.handlers[event]) handler(payload);
  }

  start() {
    this.subId = this.connection.onLogs(this.programId, async (logInfo) => {
      try {
        const logs = logInfo.logs || [];
        const hasInit2 = logs.some((l) => String(l).toLowerCase().includes("initialize2"));
        if (!hasInit2 || !logInfo.signature) return;
        const tx = await this.connection.getParsedTransaction(logInfo.signature, {
          maxSupportedTransactionVersion: 0,
          commitment: "confirmed",
        });
        if (!tx?.transaction?.message?.instructions?.length) return;
        const ix = tx.transaction.message.instructions.find((ins) => {
          const pid = ins?.programId?.toBase58?.();
          return pid === this.programId.toBase58();
        });
        if (!ix) return;
        const accounts = (ix.accounts || []).map((a) => (a?.toBase58 ? a.toBase58() : String(a)));
        const mint = pickCandidateMint(accounts);
        if (!mint) return;
        this.emit("graduated", {
          mint,
          signature: logInfo.signature,
          slot: logInfo.slot || 0,
          source: this.sourceLabel,
        });
      } catch (err) {
        this.emit("error", err);
      }
    }, "confirmed");
  }
}

module.exports = { RaydiumGraduationFeed };
