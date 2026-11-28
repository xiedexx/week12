use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    burn, transfer_checked, Burn, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::{error::VaultError, state::*};

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        mut,
        seeds = [VAULT_SEED, token_mint.key().as_ref()],
        bump = vault_state.bump,
        has_one = token_mint,
        has_one = vault_token_account,
        has_one = share_mint,
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    #[account(
        mut,
        seeds = [USER_CARD_SEED, vault_state.key().as_ref(), user.key().as_ref()],
        bump = user_card.bump,
    )]
    pub user_card: Box<Account<'info, UserCard>>,

    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub share_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut, token::mint = token_mint)]
    pub user_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = share_mint, token::authority = user)]
    pub user_share_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
}

/// Сколько токенов положено за `shares`: доля shares × всё, что лежит в vault.
pub fn tokens_for_shares(shares: u64, total_tokens: u64, total_shares: u64) -> Result<u64> {
    require!(total_shares > 0, VaultError::VaultEmpty);
    let t = (shares as u128)
        .checked_mul(total_tokens as u128)
        .ok_or(VaultError::MathOverflow)?
        / total_shares as u128;
    u64::try_from(t).map_err(|_| VaultError::MathOverflow.into())
}

pub fn handler(ctx: Context<Withdraw>, shares: u64) -> Result<()> {
    require!(shares > 0, VaultError::ZeroAmount);
    let v = &ctx.accounts.vault_state;
    require!(!v.in_market, VaultError::InMarket);
    let amount = tokens_for_shares(shares, v.total_tokens, v.total_shares)?;
    require!(amount > 0, VaultError::WithdrawTooSmall);

    // 1. CPI в Token program: burn — сжигаем shares пользователя (подписывает пользователь)
    burn(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            Burn {
                mint: ctx.accounts.share_mint.to_account_info(),
                from: ctx.accounts.user_share_account.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        ),
        shares,
    )?;

    // 2. CPI в Token program: transfer из хранилища — подписывает PDA vault (invoke_signed)
    let mint_key = ctx.accounts.token_mint.key();
    let seeds: &[&[u8]] = &[VAULT_SEED, mint_key.as_ref(), &[v.bump]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.vault_token_account.to_account_info(),
                mint: ctx.accounts.token_mint.to_account_info(),
                to: ctx.accounts.user_token_account.to_account_info(),
                authority: ctx.accounts.vault_state.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        ctx.accounts.token_mint.decimals,
    )?;

    // 3. Учёт
    let v = &mut ctx.accounts.vault_state;
    v.total_tokens = v.total_tokens.checked_sub(amount).ok_or(VaultError::MathOverflow)?;
    v.total_shares = v.total_shares.checked_sub(shares).ok_or(VaultError::MathOverflow)?;
    let c = &mut ctx.accounts.user_card;
    c.shares = c.shares.saturating_sub(shares);
    c.deposited = c.deposited.saturating_sub(amount);

    msg!("withdraw: {} shares → {} токенов", shares, amount);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::tokens_for_shares;
    #[test]
    fn proportional_withdraw() {
        assert_eq!(tokens_for_shares(50, 150, 150).unwrap(), 50);
        // vault заработал: 1100 токенов на 1000 shares → 100 shares стоят 110
        assert_eq!(tokens_for_shares(100, 1100, 1000).unwrap(), 110);
    }
}
