import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createMint, getAccount, getMint, createAccount, mintTo } from "@solana/spl-token";
import { BN } from "@anchor-lang/core";
import { assert, expect } from "chai";
import type { LiquidityVault } from "../target/types/liquidity_vault";

describe("liquidity_vault — недели 8–10: каркас, депозит, вывод", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.liquidityVault as Program<LiquidityVault>;
  const conn = provider.connection;
  const admin = provider.wallet as anchor.Wallet;
  const alice = Keypair.generate();
  const bob = Keypair.generate();

  let tokenMint: PublicKey;
  const tokenAcc: Record<string, PublicKey> = {};
  const shareAcc: Record<string, PublicKey> = {};
  const carol = Keypair.generate(); // без карточки
  const U = (n: number) => new BN(n * 1_000_000);
  let vaultState: PublicKey, vaultTokens: PublicKey, shareMint: PublicKey;
  const pda = (seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const card = (user: PublicKey) => pda([Buffer.from("user_card"), vaultState.toBuffer(), user.toBuffer()]);

  before(async () => {
    for (const k of [alice, bob, carol]) {
      const sig = await conn.requestAirdrop(k.publicKey, 2 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
    }
    tokenMint = await createMint(conn, admin.payer, admin.publicKey, null, 6);
    vaultState = pda([Buffer.from("vault"), tokenMint.toBuffer()]);
    vaultTokens = pda([Buffer.from("vault_tokens"), tokenMint.toBuffer()]);
    shareMint = pda([Buffer.from("share_mint"), tokenMint.toBuffer()]);
  });

  it("initialize_vault: создаёт настройки, хранилище и share-токен", async () => {
    await program.methods.initializeVault()
      .accounts({ admin: admin.publicKey, tokenMint, tokenProgram: TOKEN_PROGRAM_ID })
      .rpc();

    const v = await program.account.vaultState.fetch(vaultState);
    assert.ok(v.admin.equals(admin.publicKey));
    assert.ok(v.tokenMint.equals(tokenMint));
    assert.ok(v.vaultTokenAccount.equals(vaultTokens));
    assert.ok(v.shareMint.equals(shareMint));
    assert.equal(v.totalTokens.toNumber(), 0);
    assert.equal(v.totalShares.toNumber(), 0);

    // хранилищем и share-токеном распоряжается PDA vault, а не админ
    const vt = await getAccount(conn, vaultTokens);
    assert.ok(vt.owner.equals(vaultState));
    const sm = await getMint(conn, shareMint);
    assert.ok(sm.mintAuthority!.equals(vaultState));
    assert.equal(sm.decimals, 6);
  });

  it("initialize_vault: второй vault для того же токена — ошибка", async () => {
    try {
      await program.methods.initializeVault()
        .accounts({ admin: admin.publicKey, tokenMint, tokenProgram: TOKEN_PROGRAM_ID }).rpc();
      assert.fail("должно было упасть");
    } catch (e: any) {
      expect(String(e)).to.not.include("должно было упасть"); // аккаунт уже существует → транзакция отклонена
    }
  });

  it("create_user_card: у каждого пользователя своя карточка", async () => {
    for (const u of [alice, bob]) {
      await program.methods.createUserCard()
        .accounts({ user: u.publicKey, vaultState }).signers([u]).rpc();
      const c = await program.account.userCard.fetch(card(u.publicKey));
      assert.ok(c.owner.equals(u.publicKey));
      assert.ok(c.vault.equals(vaultState));
      assert.equal(c.deposited.toNumber(), 0);
      assert.equal(c.shares.toNumber(), 0);
    }
    assert.notEqual(card(alice.publicKey).toBase58(), card(bob.publicKey).toBase58());
  });

  it("create_user_card: вторая карточка того же пользователя — ошибка", async () => {
    try {
      await program.methods.createUserCard()
        .accounts({ user: alice.publicKey, vaultState }).signers([alice]).rpc();
      assert.fail("должно было упасть");
    } catch (e: any) {
      expect(String(e)).to.not.include("должно было упасть"); // аккаунт уже существует → транзакция отклонена
    }
  });

  // ─── неделя 9: депозит ───
  async function prepare(u: Keypair, amount: number) {
    tokenAcc[u.publicKey.toBase58()] = await createAccount(conn, admin.payer, tokenMint, u.publicKey, Keypair.generate());
    shareAcc[u.publicKey.toBase58()] = await createAccount(conn, admin.payer, shareMint, u.publicKey, Keypair.generate());
    await mintTo(conn, admin.payer, tokenMint, tokenAcc[u.publicKey.toBase58()], admin.publicKey, amount * 1_000_000);
  }
  const deposit = (u: Keypair, amount: BN) =>
    program.methods.deposit(amount).accounts({
      user: u.publicKey, tokenMint, userTokenAccount: tokenAcc[u.publicKey.toBase58()],
      userShareAccount: shareAcc[u.publicKey.toBase58()], tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([u]).rpc();
  const shares = async (u: Keypair) => Number((await getAccount(conn, shareAcc[u.publicKey.toBase58()])).amount) / 1e6;

  it("deposit: Алиса вносит 100 → получает 100 shares (первый депозит 1:1)", async () => {
    await prepare(alice, 1000); await prepare(bob, 1000); await prepare(carol, 1000);
    await deposit(alice, U(100));
    assert.equal(await shares(alice), 100);
    const v = await program.account.vaultState.fetch(vaultState);
    assert.equal(v.totalTokens.toNumber(), 100e6);
    assert.equal(v.totalShares.toNumber(), 100e6);
    assert.equal(Number((await getAccount(conn, vaultTokens)).amount), 100e6);
  });

  it("deposit: Боб вносит 50 → получает 50 shares (пропорционально)", async () => {
    await deposit(bob, U(50));
    assert.equal(await shares(bob), 50);
    const c = await program.account.userCard.fetch(card(bob.publicKey));
    assert.equal(c.deposited.toNumber(), 50e6);
    assert.equal(c.shares.toNumber(), 50e6);
  });

  it("deposit: без карточки — ошибка", async () => {
    try { await deposit(carol, U(10)); assert.fail("должно было упасть"); }
    catch (e: any) { expect(String(e)).to.match(/AccountNotInitialized|3012/); }
  });

  it("deposit: сумма 0 — ошибка ZeroAmount", async () => {
    try { await deposit(alice, U(0)); assert.fail("должно было упасть"); }
    catch (e: any) { expect(e.error?.errorCode?.code).to.equal("ZeroAmount"); }
  });

  // ─── неделя 10: вывод ───
  const withdraw = (u: Keypair, sh: BN) =>
    program.methods.withdraw(sh).accounts({
      user: u.publicKey, tokenMint, userTokenAccount: tokenAcc[u.publicKey.toBase58()],
      userShareAccount: shareAcc[u.publicKey.toBase58()], tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([u]).rpc();
  const bal = async (u: Keypair) => Number((await getAccount(conn, tokenAcc[u.publicKey.toBase58()])).amount) / 1e6;

  it("withdraw: Алиса возвращает 50 shares → получает 50 токенов", async () => {
    const before = await bal(alice);
    await withdraw(alice, U(50));
    assert.equal(await bal(alice) - before, 50);
    assert.equal(await shares(alice), 50);
    const v = await program.account.vaultState.fetch(vaultState);
    assert.equal(v.totalTokens.toNumber(), 100e6);
    assert.equal(v.totalShares.toNumber(), 100e6);
  });

  it("withdraw: Боб выводит всё → shares сожжены, токены возвращены", async () => {
    const before = await bal(bob);
    await withdraw(bob, U(50));
    assert.equal(await bal(bob) - before, 50);
    assert.equal(await shares(bob), 0);
    const c = await program.account.userCard.fetch(card(bob.publicKey));
    assert.equal(c.shares.toNumber(), 0);
  });

  it("withdraw: больше своих shares — ошибка", async () => {
    try { await withdraw(alice, U(51)); assert.fail("должно было упасть"); }
    catch (e: any) { expect(String(e)).to.not.include("должно было упасть"); }
  });

  it("withdraw: сумма 0 — ошибка ZeroAmount", async () => {
    try { await withdraw(alice, U(0)); assert.fail("должно было упасть"); }
    catch (e: any) { expect(e.error?.errorCode?.code).to.equal("ZeroAmount"); }
  });

  it("withdraw: без карточки — ошибка", async () => {
    try { await withdraw(carol, U(1)); assert.fail("должно было упасть"); }
    catch (e: any) { expect(String(e)).to.match(/AccountNotInitialized|3012/); }
  });
});
