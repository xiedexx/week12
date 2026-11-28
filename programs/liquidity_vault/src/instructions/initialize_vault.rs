use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::state::*;

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    pub token_mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = admin,
        space = 8 + VaultState::INIT_SPACE,
        seeds = [VAULT_SEED, token_mint.key().as_ref()],
        bump
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    /// Хранилище: токен-аккаунт, которым владеет PDA vault.
    #[account(
        init,
        payer = admin,
        seeds = [VAULT_TOKENS_SEED, token_mint.key().as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = vault_state,
        token::token_program = token_program,
    )]
    pub vault_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Share-токен: выпускать его может только PDA vault.
    #[account(
        init,
        payer = admin,
        seeds = [SHARE_MINT_SEED, token_mint.key().as_ref()],
        bump,
        mint::decimals = 6,
        mint::authority = vault_state,
        mint::token_program = token_program,
    )]
    pub share_mint: Box<InterfaceAccount<'info, Mint>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<InitializeVault>) -> Result<()> {
    let v = &mut ctx.accounts.vault_state;
    v.admin = ctx.accounts.admin.key();
    v.token_mint = ctx.accounts.token_mint.key();
    v.vault_token_account = ctx.accounts.vault_token_account.key();
    v.share_mint = ctx.accounts.share_mint.key();
    v.total_tokens = 0;
    v.total_shares = 0;
    v.bump = ctx.bumps.vault_state;
    v.token_mint_b = Pubkey::default();
    v.vault_token_account_b = Pubkey::default();
    v.in_market = false;
    Ok(())
}
