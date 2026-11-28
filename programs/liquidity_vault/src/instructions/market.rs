//! Неделя 12: vault меняет токены через Raydium CLMM. Все действия — только админ.
use anchor_lang::prelude::*;
use anchor_spl::{
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::{error::VaultError, raydium, state::*};

// ───────────────────────── add_pair_token ─────────────────────────

#[derive(Accounts)]
pub struct AddPairToken<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin @ VaultError::Unauthorized)]
    pub vault_state: Box<Account<'info, VaultState>>,
    pub token_mint_b: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init,
        payer = admin,
        seeds = [VAULT_TOKENS_B_SEED, vault_state.token_mint.as_ref()],
        bump,
        token::mint = token_mint_b,
        token::authority = vault_state,
        token::token_program = token_program,
    )]
    pub vault_token_account_b: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handle_add_pair_token(ctx: Context<AddPairToken>) -> Result<()> {
    let v = &mut ctx.accounts.vault_state;
    require!(v.token_mint_b == Pubkey::default(), VaultError::PairAlreadySet);
    v.token_mint_b = ctx.accounts.token_mint_b.key();
    v.vault_token_account_b = ctx.accounts.vault_token_account_b.key();
    Ok(())
}

// ───────────────────────── swap (неделя 12) ─────────────────────────

/// Общие аккаунты vault для работы с пулом.
#[derive(Accounts)]
pub struct Swap<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        has_one = admin @ VaultError::Unauthorized,
        has_one = token_mint,
        has_one = vault_token_account,
        has_one = vault_token_account_b,
        has_one = token_mint_b,
    )]
    pub vault_state: Box<Account<'info, VaultState>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_mint_b: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub vault_token_account_b: Box<InterfaceAccount<'info, TokenAccount>>,

    /// CHECK: проверяется в read_pool (владелец — Raydium CLMM, пара токенов совпадает)
    #[account(mut)]
    pub pool_state: UncheckedAccount<'info>,
    /// CHECK: должен совпадать с pool_state.amm_config
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: должен совпадать с pool_state.observation_key
    #[account(mut)]
    pub observation_state: UncheckedAccount<'info>,
    /// CHECK: хранилища пула, сверяются с pool_state
    #[account(mut)]
    pub pool_vault_a: UncheckedAccount<'info>,
    /// CHECK: см. выше
    #[account(mut)]
    pub pool_vault_b: UncheckedAccount<'info>,

    /// CHECK: адрес программы Raydium CLMM
    #[account(address = raydium::CLMM_PROGRAM_ID)]
    pub clmm_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub token_program_2022: Program<'info, Token2022>,
    /// CHECK: адрес Memo program
    #[account(address = raydium::MEMO_PROGRAM_ID)]
    pub memo_program: UncheckedAccount<'info>,
    // remaining_accounts: tick_array_bitmap_extension + tick arrays по пути обмена
}

/// Проверить, что пул — это пара A/B vault, и вернуть (vault_a, vault_b) пула в порядке A/B.
fn check_pool(pool: &AccountInfo, mint_a: Pubkey, mint_b: Pubkey, vault_a: Pubkey, vault_b: Pubkey) -> Result<raydium::PoolView> {
    let p = raydium::read_pool(pool)?;
    let ok = (p.mint_0 == mint_a && p.mint_1 == mint_b && p.vault_0 == vault_a && p.vault_1 == vault_b)
        || (p.mint_0 == mint_b && p.mint_1 == mint_a && p.vault_0 == vault_b && p.vault_1 == vault_a);
    require!(ok, VaultError::WrongPool);
    Ok(p)
}

pub fn handle_swap<'info>(ctx: Context<'info, Swap<'info>>, amount_in: u64, min_amount_out: u64, a_to_b: bool) -> Result<()> {
    let a = &ctx.accounts;
    let p = check_pool(&a.pool_state, a.token_mint.key(), a.token_mint_b.key(), a.pool_vault_a.key(), a.pool_vault_b.key())?;
    require_keys_eq!(p.amm_config, a.amm_config.key(), VaultError::WrongPool);
    require_keys_eq!(p.observation, a.observation_state.key(), VaultError::WrongPool);

    let (inp, out, inp_vault, out_vault, inp_mint, out_mint) = if a_to_b {
        (&a.vault_token_account, &a.vault_token_account_b, &a.pool_vault_a, &a.pool_vault_b, &a.token_mint, &a.token_mint_b)
    } else {
        (&a.vault_token_account_b, &a.vault_token_account, &a.pool_vault_b, &a.pool_vault_a, &a.token_mint_b, &a.token_mint)
    };
    // u64::MAX = весь баланс входного токена в момент выполнения
    let amount = if amount_in == u64::MAX { inp.amount } else { amount_in };
    require!(amount > 0, VaultError::ZeroAmount);

    let mint_key = a.token_mint.key();
    let seeds: &[&[u8]] = &[VAULT_SEED, mint_key.as_ref(), &[a.vault_state.bump]];
    raydium::swap_v2(
        &a.vault_state.to_account_info(), &a.amm_config, &a.pool_state,
        &inp.to_account_info(), &out.to_account_info(), inp_vault, out_vault, &a.observation_state,
        &a.token_program.to_account_info(), &a.token_program_2022.to_account_info(), &a.memo_program,
        &inp_mint.to_account_info(), &out_mint.to_account_info(),
        ctx.remaining_accounts, amount, min_amount_out, &[seeds],
    )?;

    ctx.accounts.vault_state.in_market = true;
    msg!("swap: {} {} через Raydium", amount, if a_to_b { "A→B" } else { "B→A" });
    Ok(())
}

// ───────────────────────── sync_vault ─────────────────────────

#[derive(Accounts)]
pub struct SyncVault<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin @ VaultError::Unauthorized, has_one = vault_token_account, has_one = vault_token_account_b)]
    pub vault_state: Box<Account<'info, VaultState>>,
    pub vault_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub vault_token_account_b: Box<InterfaceAccount<'info, TokenAccount>>,
}

/// Вернуть vault в обычный режим: TOKEN_B = 0, total_tokens = реальный баланс A.
/// Прибыль или убыток от рынка делится между всеми держателями shares автоматически.
pub fn handle_sync_vault(ctx: Context<SyncVault>) -> Result<()> {
    let v = &mut ctx.accounts.vault_state;
    require!(ctx.accounts.vault_token_account_b.amount == 0, VaultError::TokenBNotZero);
    msg!("sync: total_tokens {} → {}", v.total_tokens, ctx.accounts.vault_token_account.amount);
    v.total_tokens = ctx.accounts.vault_token_account.amount;
    v.in_market = false;
    Ok(())
}
