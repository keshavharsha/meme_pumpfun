/**
 * Mainnet smoke test: swap a tiny amount of SOL → USDC → SOL via Jupiter
 * (same stack as live trading: src/jupiterSwap.js).
 *
 *   JUPITER_ROUNDTRIP_TEST=1 TEST_ROUNDTRIP_SOL=0.002 node scripts/jupiter-roundtrip-test.js
 *
 * USDC is used because liquidity/routes are reliable; pump coins often fail quotes.
 */

const config = require("../src/config");
const {
  buyTokenWithSol,
  sellTokenForSol,
  assertPubkeyMatchesEnv,
  loadKeypair,
} = require("../src/jupiterSwap");

/** SPL Token USDC (mainnet) */
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

async function main() {
  if (String(process.env.JUPITER_ROUNDTRIP_TEST || "").trim() !== "1") {
    console.error(
      "Refusing to run: set JUPITER_ROUNDTRIP_TEST=1 to confirm mainnet spend (real SOL)."
    );
    process.exit(1);
  }
  if (!String(config.walletPrivateKey || "").trim()) {
    console.error("Set WALLET_PRIVATE_KEY in .env");
    process.exit(1);
  }
  if (!String(config.solanaRpcUrl || "").trim()) {
    console.error("Set SOLANA_RPC_URL in .env");
    process.exit(1);
  }

  const sol = Number(process.env.TEST_ROUNDTRIP_SOL ?? "0.002");
  if (!Number.isFinite(sol) || sol <= 0) {
    console.error("TEST_ROUNDTRIP_SOL must be a positive number (SOL).");
    process.exit(1);
  }
  const lamports = BigInt(Math.floor(sol * 1e9));
  if (lamports <= 0n) {
    console.error("Amount too small after converting to lamports.");
    process.exit(1);
  }

  const kp = loadKeypair(config.walletPrivateKey);
  assertPubkeyMatchesEnv(config, kp);

  console.log(`Wallet ${kp.publicKey.toBase58()}`);
  console.log(`SOL → USDC: ${sol} SOL (${lamports} lamports), slippage ${config.liveMaxSlippageBps} bps`);

  const buy = await buyTokenWithSol(config, {
    mint: USDC_MINT,
    lamportsIn: lamports,
    slippageBps: config.liveMaxSlippageBps,
  });
  console.log(`Buy tx:  https://solscan.io/tx/${buy.txSignature}`);

  console.log("USDC → SOL: selling full USDC balance from this buy...");
  const sell = await sellTokenForSol(config, {
    mint: USDC_MINT,
    slippageBps: config.liveMaxSlippageBps,
    keypair: buy.keypair,
    connection: buy.connection,
  });
  console.log(`Sell tx: https://solscan.io/tx/${sell.txSignature}`);
  console.log("Round-trip finished.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
