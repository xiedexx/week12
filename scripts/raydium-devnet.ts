// Неделя 12 на devnet: полный сценарий vault + Raydium CLMM, печатает ссылки для README.
// Нужен devnet-pool.json из недели 11 (пул TOKEN_A / TOKEN_B, мой кошелёк — mint authority).
// Запуск: ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=<keypair> npx tsx scripts/raydium-devnet.ts
import * as anchor from "@anchor-lang/core";
import { BN, Program } from "@anchor-lang/core";
import { ComputeBudgetProgram, Keypair, PublicKey, AccountMeta, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, getAccount,
  getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo,
} from "@solana/spl-token";
import {
  Raydium, DEV_API_URLS, TxVersion, PoolUtils, TickUtils, getPdaExBitmapAccount,
  getPdaPersonalPositionAddress, getPdaTickArrayAddress,
} from "@raydium-io/raydium-sdk-v2";
import Decimal from "decimal.js";
import fs from "fs";
import type { LiquidityVault } from "../target/types/liquidity_vault";

const WEEK = Number(process.env.WEEK ?? 12);
const provider = new anchor.AnchorProvider(anchor.AnchorProvider.env().connection, anchor.AnchorProvider.env().wallet, { commitment: "confirmed", preflightCommitment: "confirmed" });
anchor.setProvider(provider);
const program = anchor.workspace.liquidityVault as Program<LiquidityVault>;
const conn = provider.connection;
const me = provider.wallet as anchor.Wallet;
const pool = JSON.parse(fs.readFileSync(process.env.POOL ?? "devnet-pool.json", "utf8"));
const CLMM = new PublicKey(pool.clmmProgram);
const poolId = new PublicKey(pool.poolId);
const mintA = new PublicKey(pool.tokenA), mintB = new PublicKey(pool.tokenB);
const U = (n: number) => new BN(Math.round(n * 1e6));
const fmt = (x: bigint | number | BN) => (Number(x.toString()) / 1e6).toFixed(4);
const MAX = new BN("18446744073709551615");
const cu = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 });
const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const tx = (s: string) => `https://explorer.solana.com/tx/${s}?cluster=devnet`;
const pda = (s: Buffer[]) => PublicKey.findProgramAddressSync(s, program.programId)[0];
const out: Record<string, any> = { pool: pool.poolId };
const log = (k: string, v: any) => { out[k] = v; console.log(k.padEnd(22), v); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const raydium = await Raydium.load({ owner: me.payer, connection: conn, cluster: "devnet", disableFeatureCheck: true, disableLoadToken: true, blockhashCommitment: "confirmed", urlConfigs: DEV_API_URLS });
  const info = () => raydium.clmm.getPoolInfoFromRpc(pool.poolId);
  const price = async () => (await info()).poolInfo.price;
  const quote = async (inMint: PublicKey, amountIn: BN, slippage = 0.01) => {
    const { poolInfo, poolKeys, computePoolInfo, tickData } = await info();
    const tokenOut = poolInfo.mintA.address === inMint.toBase58() ? poolInfo.mintB : poolInfo.mintA;
    const res = PoolUtils.computeAmountOutFormat({ poolInfo: computePoolInfo, tickArrayCache: tickData[pool.poolId], amountIn, tokenOut, slippage, epochInfo: await raydium.fetchEpochInfo() } as any);
    return { poolInfo, poolKeys, res };
  };
  const exBitmap = getPdaExBitmapAccount(CLMM, poolId).publicKey;

  // ── vault на TOKEN_A с парой TOKEN_B ──
  const vaultState = pda([Buffer.from("vault"), mintA.toBuffer()]);
  const vaultA = pda([Buffer.from("vault_tokens"), mintA.toBuffer()]);
  const vaultB = pda([Buffer.from("vault_tokens_b"), mintA.toBuffer()]);
  const shareMint = pda([Buffer.from("share_mint"), mintA.toBuffer()]);
  const myA = (await getOrCreateAssociatedTokenAccount(conn, me.payer, mintA, me.publicKey)).address;
  const myShares = (await getOrCreateAssociatedTokenAccount(conn, me.payer, shareMint, me.publicKey, true).catch(() => null))?.address;

  if (!(await conn.getAccountInfo(vaultState))) {
    await program.methods.initializeVault().accounts({ admin: me.publicKey, tokenMint: mintA, tokenProgram: TOKEN_PROGRAM_ID }).rpc();
    log("txAddPairToken", tx(await program.methods.addPairToken().accounts({ admin: me.publicKey, vaultState, tokenMintB: mintB, tokenProgram: TOKEN_PROGRAM_ID } as any).rpc()));
  }
  const shares = (await getOrCreateAssociatedTokenAccount(conn, me.payer, shareMint, me.publicKey)).address;
  await program.methods.createUserCard().accounts({ user: me.publicKey, vaultState }).rpc().catch(() => {});
  log("txDeposit1000", tx(await program.methods.deposit(U(1000)).accounts({ user: me.publicKey, tokenMint: mintA, userTokenAccount: myA, userShareAccount: shares, tokenProgram: TOKEN_PROGRAM_ID }).rpc()));
  log("vaultState", vaultState.toBase58());

  const pv = async () => {
    const { poolInfo, poolKeys } = await info();
    const aIsA = poolInfo.mintA.address === mintA.toBase58();
    return { poolKeys, pva: new PublicKey(aIsA ? poolKeys.vault.A : poolKeys.vault.B), pvb: new PublicKey(aIsA ? poolKeys.vault.B : poolKeys.vault.A) };
  };
  const swapIx = async (amountIn: BN, minOut: BN, aToB: boolean, quoteAmount?: BN) => {
    const { res, poolKeys } = await quote(aToB ? mintA : mintB, quoteAmount ?? amountIn);
    const { pva, pvb } = await pv();
    return program.methods.swap(amountIn, minOut, aToB).accountsPartial({
      admin: me.publicKey, vaultState, tokenMint: mintA, tokenMintB: mintB, vaultTokenAccount: vaultA, vaultTokenAccountB: vaultB,
      poolState: poolId, ammConfig: new PublicKey(poolKeys.config.id), observationState: new PublicKey((await info()).poolKeys.observationId),
      poolVaultA: pva, poolVaultB: pvb, clmmProgram: CLMM, tokenProgram: TOKEN_PROGRAM_ID, tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
    }).remainingAccounts([w(exBitmap), ...res.remainingAccounts.map(w)]).preInstructions([cu]);
  };

  // ── неделя 12: swap ──
  const p0 = await price();
  const { res: q } = await quote(mintA, U(300));
  const expected = new BN(q.amountOut.amount.raw.toString());
  log("priceBefore", p0);
  log("expectedOut300", fmt(expected));
  // отклонённый: минимум на 5% выше ожидаемого → Raydium откатывает (TooLittleOutputReceived)
  const badTx = await (await swapIx(U(300), expected.muln(105).divn(100), true)).transaction();
  badTx.feePayer = me.publicKey; badTx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  const bad = await conn.sendRawTransaction((await me.signTransaction(badTx)).serialize(), { skipPreflight: true });
  await conn.confirmTransaction(bad, "confirmed").catch(() => {});
  log("txSwapRejected", tx(String(bad)));
  // успешный: минимум на 1% ниже ожидаемого
  log("txSwap300", tx(await (await swapIx(U(300), expected.muln(99).divn(100), true)).rpc()));
  log("priceAfter", await price());
  log("vaultAfterSwap", `A=${fmt((await getAccount(conn, vaultA, "confirmed")).amount)} B=${fmt((await getAccount(conn, vaultB, "confirmed")).amount)}`);

  if (WEEK >= 13) {
    const step = pool.tickSpacing;
    const startIdx = (t: number) => TickUtils.getTickArrayStartIndexByTick(t, step);
    const openPos = async (lo: number, hi: number) => {
      const { poolInfo } = await info();
      const tick = (p: number) => TickUtils.getPriceAndTick({ poolInfo, price: new Decimal(p), baseIn: true }).tick;
      const [tl, tu] = [tick(lo), tick(hi)];
      const nft = Keypair.generate();
      const { pva, pvb } = await pv();
      const a = (await getAccount(conn, vaultA, "confirmed")).amount, b = (await getAccount(conn, vaultB, "confirmed")).amount;
      // база — тот токен, которого «не хватает»: если на весь A нужно больше B, чем есть, считаем от B
      const aIsPoolA = poolInfo.mintA.address === mintA.toBase58();
      const est = await PoolUtils.getLiquidityAmountOutFromAmountIn({ poolInfo, slippage: 0, inputA: aIsPoolA, tickLower: Math.min(tl, tu), tickUpper: Math.max(tl, tu), amount: new BN(a.toString()), add: true, amountHasFee: true, epochInfo: await raydium.fetchEpochInfo() } as any);
      const needB = BigInt((aIsPoolA ? est.amountB : est.amountA).amount.toString());
      const baseA = needB <= b;
      const sig = await program.methods.openPosition(tl, tu, startIdx(tl), startIdx(tu), new BN(a.toString()), new BN(b.toString()), baseA).accountsPartial({
        admin: me.publicKey, vaultState, tokenMint: mintA, tokenMintB: mintB, vaultTokenAccount: vaultA, vaultTokenAccountB: vaultB,
        positionNftMint: nft.publicKey, positionNftAccount: getAssociatedTokenAddressSync(nft.publicKey, vaultState, true, TOKEN_2022_PROGRAM_ID),
        personalPosition: getPdaPersonalPositionAddress(CLMM, nft.publicKey).publicKey, poolState: poolId,
        tickArrayLower: getPdaTickArrayAddress(CLMM, poolId, startIdx(tl)).publicKey, tickArrayUpper: getPdaTickArrayAddress(CLMM, poolId, startIdx(tu)).publicKey,
        poolVaultA: pva, poolVaultB: pvb, clmmProgram: CLMM, rent: SYSVAR_RENT_PUBKEY, tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      }).remainingAccounts([w(exBitmap)]).preInstructions([cu]).signers([nft]).rpc();
      return { nft: nft.publicKey, tl, tu, sig };
    };
    const manage = async (p: { nft: PublicKey; tl: number; tu: number }) => {
      const { pva, pvb } = await pv();
      return {
        admin: me.publicKey, vaultState, tokenMint: mintA, tokenMintB: mintB, vaultTokenAccount: vaultA, vaultTokenAccountB: vaultB,
        positionNftMint: p.nft, positionNftAccount: getAssociatedTokenAddressSync(p.nft, vaultState, true, TOKEN_2022_PROGRAM_ID),
        personalPosition: getPdaPersonalPositionAddress(CLMM, p.nft).publicKey, poolState: poolId,
        tickArrayLower: getPdaTickArrayAddress(CLMM, poolId, startIdx(p.tl)).publicKey, tickArrayUpper: getPdaTickArrayAddress(CLMM, poolId, startIdx(p.tu)).publicKey,
        poolVaultA: pva, poolVaultB: pvb, clmmProgram: CLMM, tokenProgram: TOKEN_PROGRAM_ID, tokenProgram2022: TOKEN_2022_PROGRAM_ID,
        memoProgram: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
      };
    };
    const bal = async () => (await sleep(1500), { a: (await getAccount(conn, vaultA, "confirmed")).amount, b: (await getAccount(conn, vaultB, "confirmed")).amount });
    // кто-то торгует в пуле с моего кошелька
    const trade = async (inMint: PublicKey, amount: number) => {
      const { poolInfo, poolKeys, res } = await quote(inMint, U(amount), 0.05);
      const { execute } = await raydium.clmm.swap({
        poolInfo, poolKeys, inputMint: inMint.toBase58(), amountIn: U(amount), amountOutMin: new BN(res.minAmountOut.amount.raw.toString()),
        observationId: new PublicKey(poolKeys.observationId), ownerInfo: { useSOLBalance: true }, remainingAccounts: res.remainingAccounts, txVersion: TxVersion.V0,
      } as any);
      return (await execute({ sendAndConfirm: true })).txId;
    };

    const cur = Number(await price());
    const pos = await openPos(cur * 0.95, cur * 1.05);
    log("range1", `${(cur * 0.95).toFixed(4)} – ${(cur * 1.05).toFixed(4)} (тики ${pos.tl}..${pos.tu})`);
    log("txOpenPosition", tx(pos.sig));
    log("positionNft", pos.nft.toBase58());
    const inPos = await bal();
    log("vaultLeftAfterOpen", `A=${fmt(inPos.a)} B=${fmt(inPos.b)}`);

    for (let i = 0; i < 4; i++) { await trade(mintA, 5000); await trade(mintB, 5000); }
    log("trades", "8 обменов по 5 000 с другого кошелька");
    const beforeFees = await bal();
    log("txCollectFees", tx(await program.methods.collectFees().accountsPartial(await manage(pos)).remainingAccounts([w(exBitmap)]).preInstructions([cu]).rpc()));
    const afterFees = await bal();
    log("feesEarned", `A=+${fmt(afterFees.a - beforeFees.a)} B=+${fmt(afterFees.b - beforeFees.b)}`);

    // ребалансировка: увожу цену выше диапазона, закрываю, открываю новую вокруг новой цены
    await trade(mintB, 60000);
    const moved = Number(await price());
    log("priceMovedTo", `${moved.toFixed(4)} (вне диапазона)`);
    const b1 = await bal();
    log("txClosePosition1", tx(await program.methods.closePosition(new BN(0), new BN(0)).accountsPartial(await manage(pos)).remainingAccounts([w(exBitmap)]).preInstructions([cu]).rpc()));
    const b2 = await bal();
    log("returnedFromPos1", `A=+${fmt(b2.a - b1.a)} B=+${fmt(b2.b - b1.b)}`);
    // всё ушло в TOKEN_B → меняем половину обратно в A, чтобы было чем наполнить новую позицию
    const half = new BN(((await bal()).b / 2n).toString());
    const { res: qh } = await quote(mintB, half);
    log("txRebalanceSwapBtoA", tx(await (await swapIx(half, new BN(qh.amountOut.amount.raw.toString()).muln(99).divn(100), false)).rpc()));
    const pos2 = await openPos(moved * 0.95, moved * 1.05);
    log("range2", `${(moved * 0.95).toFixed(4)} – ${(moved * 1.05).toFixed(4)}`);
    log("txOpenPosition2", tx(pos2.sig));
    await trade(mintA, 3000); await trade(mintB, 3000);
    const c1 = await bal();
    log("txClosePosition2", tx(await program.methods.closePosition(new BN(0), new BN(0)).accountsPartial(await manage(pos2)).remainingAccounts([w(exBitmap)]).preInstructions([cu]).rpc()));
    const c2 = await bal();
    log("returnedFromPos2", `A=+${fmt(c2.a - c1.a)} B=+${fmt(c2.b - c1.b)}`);
  }

  // ── возврат в TOKEN_A: swap(весь B → A) + sync_vault одной транзакцией ──
  const bNow = (await getAccount(conn, vaultB, "confirmed")).amount;
  const syncIx = await program.methods.syncVault().accounts({ admin: me.publicKey, vaultState, vaultTokenAccount: vaultA, vaultTokenAccountB: vaultB } as any).instruction();
  log("txSwapAllBtoA+sync", tx(await (await swapIx(MAX, new BN(0), false, new BN(bNow.toString()))).postInstructions([syncIx]).rpc()));
  const v = await program.account.vaultState.fetch(vaultState);
  log("totalTokensAfterSync", `${fmt(v.totalTokens)} (было 1000.0000), in_market=${v.inMarket}`);
  const before = (await getAccount(conn, myA)).amount;
  log("txWithdrawAll", tx(await program.methods.withdraw(new BN((await getAccount(conn, shares)).amount.toString())).accounts({ user: me.publicKey, tokenMint: mintA, userTokenAccount: myA, userShareAccount: shares, tokenProgram: TOKEN_PROGRAM_ID }).rpc()));
  log("userGotBack", fmt((await getAccount(conn, myA)).amount - before));
  fs.writeFileSync(`devnet-week${WEEK}.json`, JSON.stringify(out, null, 2));
})().catch((e) => { console.error(e?.logs ?? "", e); process.exit(1); });
