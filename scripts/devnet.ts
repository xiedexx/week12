// Прогон на devnet: создаёт аккаунты и печатает ссылки на Explorer для README.
// Запуск: ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=<keypair> npx tsx scripts/devnet.ts
import * as anchor from "@anchor-lang/core";
import { BN, Program } from "@anchor-lang/core";
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import fs from "fs";
import type { LiquidityVault } from "../target/types/liquidity_vault";

const STEPS = (process.env.STEPS ?? "init,card,deposit,withdraw").split(",");
const provider = anchor.AnchorProvider.env();
anchor.setProvider(provider);
const program = anchor.workspace.liquidityVault as Program<LiquidityVault>;
const conn = provider.connection;
const me = provider.wallet as anchor.Wallet;
const ex = (k: string, v: string) => `https://explorer.solana.com/${k}/${v}?cluster=devnet`;
const pda = (s: Buffer[]) => PublicKey.findProgramAddressSync(s, program.programId)[0];
const U = (n: number) => new BN(n * 1_000_000);

(async () => {
  const out: Record<string, string> = { program: ex("address", program.programId.toBase58()) };
  const tokenMint = await createMint(conn, me.payer, me.publicKey, null, 6);
  out.tokenMint = ex("address", tokenMint.toBase58());
  const vaultState = pda([Buffer.from("vault"), tokenMint.toBuffer()]);
  const vaultTokens = pda([Buffer.from("vault_tokens"), tokenMint.toBuffer()]);
  const shareMint = pda([Buffer.from("share_mint"), tokenMint.toBuffer()]);
  const userCard = pda([Buffer.from("user_card"), vaultState.toBuffer(), me.publicKey.toBuffer()]);

  if (STEPS.includes("init")) {
    out.txInitializeVault = ex("tx", await program.methods.initializeVault()
      .accounts({ admin: me.publicKey, tokenMint, tokenProgram: TOKEN_PROGRAM_ID }).rpc());
    Object.assign(out, { vaultState: ex("address", vaultState.toBase58()), vaultTokenAccount: ex("address", vaultTokens.toBase58()), shareMint: ex("address", shareMint.toBase58()) });
  }
  if (STEPS.includes("card")) {
    out.txCreateUserCard = ex("tx", await program.methods.createUserCard().accounts({ user: me.publicKey, vaultState }).rpc());
    out.userCard = ex("address", userCard.toBase58());
  }
  const userTokens = (await getOrCreateAssociatedTokenAccount(conn, me.payer, tokenMint, me.publicKey)).address;
  if (STEPS.includes("deposit")) {
    await mintTo(conn, me.payer, tokenMint, userTokens, me.publicKey, 1000e6);
    const userShares = (await getOrCreateAssociatedTokenAccount(conn, me.payer, shareMint, me.publicKey)).address;
    out.txDeposit100 = ex("tx", await program.methods.deposit(U(100)).accounts({
      user: me.publicKey, tokenMint, userTokenAccount: userTokens, userShareAccount: userShares, tokenProgram: TOKEN_PROGRAM_ID,
    }).rpc());
    if (STEPS.includes("withdraw")) {
      out.txWithdraw40 = ex("tx", await program.methods.withdraw(U(40)).accounts({
        user: me.publicKey, tokenMint, userTokenAccount: userTokens, userShareAccount: userShares, tokenProgram: TOKEN_PROGRAM_ID,
      }).rpc());
    }
    const v = await program.account.vaultState.fetch(vaultState);
    out.totals = `total_tokens=${v.totalTokens.toNumber() / 1e6}, total_shares=${v.totalShares.toNumber() / 1e6}`;
  }
  console.log(JSON.stringify(out, null, 2));
  fs.writeFileSync("devnet-result.json", JSON.stringify(out, null, 2));
})().catch((e) => { console.error(e); process.exit(1); });
