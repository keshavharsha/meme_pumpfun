/**
 * Jupiter Swap API v1 (lite-api): GET quote → POST swap → sign VersionedTransaction → send.
 * https://dev.jup.ag/docs/swap-api (Swap API; quote + swap via lite-api)
 */

const { Connection, Keypair, VersionedTransaction, PublicKey } = require("@solana/web3.js");
const {
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
} = require("@solana/spl-token");
// bs58@6: CommonJS gets `{ default: codec }` — root `.decode` is undefined.
const bs58 = require("bs58").default ?? require("bs58");

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const QUOTE_BASE = "https://lite-api.jup.ag/swap/v1";
const SWAP_URL = `${QUOTE_BASE}/swap`;

function loadKeypair(secretRaw) {
  const secret = String(secretRaw || "").trim();
  if (!secret) throw new Error("WALLET_PRIVATE_KEY is empty");
  if (secret.startsWith("[")) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(secret)));
  }
  return Keypair.fromSecretKey(bs58.decode(secret));
}

async function jupiterQuote({ inputMint, outputMint, amount, slippageBps }) {
  const u = new URL(`${QUOTE_BASE}/quote`);
  u.searchParams.set("inputMint", inputMint);
  u.searchParams.set("outputMint", outputMint);
  u.searchParams.set("amount", String(amount));
  u.searchParams.set("slippageBps", String(slippageBps));
  const res = await fetch(u);
  const text = await res.text();
  if (!res.ok) throw new Error(`Jupiter quote ${res.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

async function jupiterSwapAndSend(connection, keypair, quoteResponse) {
  const body = {
    quoteResponse,
    userPublicKey: keypair.publicKey.toBase58(),
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
  };
  const res = await fetch(SWAP_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Jupiter swap ${res.status}: ${text.slice(0, 500)}`);
  const j = JSON.parse(text);
  const swapB64 = j.swapTransaction;
  if (!swapB64) throw new Error("Jupiter swap: missing swapTransaction");
  const vtx = VersionedTransaction.deserialize(Buffer.from(swapB64, "base64"));
  vtx.sign([keypair]);
  const raw = vtx.serialize();
  const sig = await connection.sendRawTransaction(raw, {
    skipPreflight: false,
    maxRetries: 3,
  });
  await connection.confirmTransaction(sig, "confirmed");
  return sig;
}

async function jitoSendRawTransaction(connection, rawTx, config) {
  const endpoint = String(config?.jitoUrl || "").trim();
  if (!endpoint) throw new Error("JITO_URL is empty");
  const headers = { "content-type": "application/json" };
  if (config?.jitoAuth) headers["x-jito-auth"] = String(config.jitoAuth).trim();
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "sendTransaction",
    params: [Buffer.from(rawTx).toString("base64"), { encoding: "base64" }],
  };
  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Jito tx ${res.status}: ${text.slice(0, 500)}`);
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`Jito invalid JSON: ${text.slice(0, 300)}`);
  }
  if (payload?.error) {
    throw new Error(`Jito error: ${JSON.stringify(payload.error).slice(0, 500)}`);
  }
  const sig = payload?.result;
  if (!sig || typeof sig !== "string") {
    throw new Error(`Jito missing signature: ${text.slice(0, 300)}`);
  }
  await connection.confirmTransaction(sig, "confirmed");
  return sig;
}

async function jupiterSwapAndSendFast(connection, keypair, quoteResponse, config) {
  const body = {
    quoteResponse,
    userPublicKey: keypair.publicKey.toBase58(),
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
  };
  const res = await fetch(SWAP_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Jupiter swap ${res.status}: ${text.slice(0, 500)}`);
  const j = JSON.parse(text);
  const swapB64 = j.swapTransaction;
  if (!swapB64) throw new Error("Jupiter swap: missing swapTransaction");
  const vtx = VersionedTransaction.deserialize(Buffer.from(swapB64, "base64"));
  vtx.sign([keypair]);
  const raw = vtx.serialize();

  if (config?.jitoEnabled) {
    try {
      const sig = await jitoSendRawTransaction(connection, raw, config);
      console.log("[JITO] sent via block-engine");
      return sig;
    } catch (err) {
      const msg = err?.message || String(err);
      console.log(`[JITO-FALLBACK] ${msg}`);
    }
  }
  const sig = await connection.sendRawTransaction(raw, {
    skipPreflight: false,
    maxRetries: 3,
  });
  await connection.confirmTransaction(sig, "confirmed");
  return sig;
}

async function tokenProgramForMint(connection, mintStr) {
  const info = await connection.getAccountInfo(new PublicKey(mintStr));
  if (!info) return TOKEN_PROGRAM_ID;
  if (info.owner.equals(TOKEN_2022_PROGRAM_ID)) return TOKEN_2022_PROGRAM_ID;
  return TOKEN_PROGRAM_ID;
}

async function getTokenRawBalance(connection, owner, mintStr) {
  const mint = new PublicKey(mintStr);
  const ownerPk = owner instanceof PublicKey ? owner : new PublicKey(owner);
  const preferred = await tokenProgramForMint(connection, mintStr);
  const order = preferred.equals(TOKEN_2022_PROGRAM_ID)
    ? [TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID]
    : [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
  for (const programId of order) {
    try {
      const ata = await getAssociatedTokenAddress(mint, ownerPk, false, programId);
      const info = await connection.getAccountInfo(ata);
      if (!info) continue;
      const bal = await connection.getTokenAccountBalance(ata);
      return BigInt(bal.value.amount);
    } catch (_e) {
      // try next program
    }
  }
  return 0n;
}

/**
 * Buy token with SOL (exact in: lamports from wallet).
 */
async function buyTokenWithSol(config, { mint, lamportsIn, slippageBps }) {
  const connection = new Connection(config.solanaRpcUrl, "confirmed");
  const keypair = loadKeypair(config.walletPrivateKey);
  const quote = await jupiterQuote({
    inputMint: WSOL_MINT,
    outputMint: mint,
    amount: lamportsIn,
    slippageBps,
  });
  const sig = await jupiterSwapAndSendFast(connection, keypair, quote, config);
  const spentLamports = BigInt(quote.inAmount || lamportsIn);
  const tokenOut = BigInt(quote.outAmount || "0");
  return {
    txSignature: sig,
    keypair,
    connection,
    quote,
    spentLamports,
    tokenOut,
  };
}

/**
 * Sell all (or amount) of token mint for SOL.
 */
async function sellTokenForSol(config, { mint, tokenAmountRaw, slippageBps, keypair, connection }) {
  const kp = keypair || loadKeypair(config.walletPrivateKey);
  const conn = connection || new Connection(config.solanaRpcUrl, "confirmed");
  const onChain = await getTokenRawBalance(conn, kp.publicKey, mint);
  if (onChain <= 0n) {
    throw new Error("no token balance to sell");
  }
  let amount = onChain;
  if (tokenAmountRaw !== undefined && tokenAmountRaw !== null) {
    const cap = BigInt(String(tokenAmountRaw));
    amount = cap < onChain ? cap : onChain;
  }
  if (amount <= 0n) {
    throw new Error("no token balance to sell");
  }
  const quote = await jupiterQuote({
    inputMint: mint,
    outputMint: WSOL_MINT,
    amount: String(amount),
    slippageBps,
  });
  const sig = await jupiterSwapAndSendFast(conn, kp, quote, config);
  const receivedLamports = BigInt(quote.outAmount || "0");
  return { txSignature: sig, quote, receivedLamports };
}

function assertPubkeyMatchesEnv(config, keypair) {
  const want = (config.liveWalletPublicKey || "").trim();
  if (!want) return;
  if (keypair.publicKey.toBase58() !== want) {
    throw new Error("LIVE_WALLET_PUBLIC_KEY does not match WALLET_PRIVATE_KEY");
  }
}

module.exports = {
  WSOL_MINT,
  loadKeypair,
  getTokenRawBalance,
  tokenProgramForMint,
  buyTokenWithSol,
  sellTokenForSol,
  assertPubkeyMatchesEnv,
};
