use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    mint_to, transfer_checked, Mint, MintTo, TokenAccount, TokenInterface, TransferChecked,
};

use crate::{error::VaultError, state::*};

#[derive(Accounts)]
pub struct Deposit<'info> {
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

    /// Без карточки депозит невозможен: аккаунт по этим seeds должен существовать.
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

    #[account(mut, token::mint = token_mint, token::authority = user)]
    pub user_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = share_mint)]
    pub user_share_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
}

/// Сколько share-токенов положено за `amount` токенов.
/// Первый вкладчик — 1:1, дальше пропорционально доле в котле.
pub fn shares_for_deposit(amount: u64, total_tokens: u64, total_shares: u64) -> Result<u64> {
    if total_shares == 0 || total_tokens == 0 {
        return Ok(amount);
    }
    let s = (amount as u128)
        .checked_mul(total_shares as u128)
        .ok_or(VaultError::MathOverflow)?
        / total_tokens as u128;
    u64::try_from(s).map_err(|_| VaultError::MathOverflow.into())
}

pub fn handler(ctx: Context<Deposit>, amount: u64) -> Result<()> {
    require!(amount > 0, VaultError::ZeroAmount);
    let v = &ctx.accounts.vault_state;
    require!(!v.in_market, VaultError::InMarket);
    let shares = shares_for_deposit(amount, v.total_tokens, v.total_shares)?;
    require!(shares > 0, VaultError::SharesTooSmall);

    // 1. Токены пользователя → хранилище vault (подписывает пользователь)
    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.user_token_account.to_account_info(),
                mint: ctx.accounts.token_mint.to_account_info(),
                to: ctx.accounts.vault_token_account.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        ),
        amount,
        ctx.accounts.token_mint.decimals,
    )?;

    // 2. Vault выпускает share-токены (подписывает PDA vault через seeds)
    let mint_key = ctx.accounts.token_mint.key();
    let seeds: &[&[u8]] = &[VAULT_SEED, mint_key.as_ref(), &[v.bump]];
    mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            MintTo {
                mint: ctx.accounts.share_mint.to_account_info(),
                to: ctx.accounts.user_share_account.to_account_info(),
                authority: ctx.accounts.vault_state.to_account_info(),
            },
            &[seeds],
        ),
        shares,
    )?;

    // 3. Учёт
    let v = &mut ctx.accounts.vault_state;
    v.total_tokens = v.total_tokens.checked_add(amount).ok_or(VaultError::MathOverflow)?;
    v.total_shares = v.total_shares.checked_add(shares).ok_or(VaultError::MathOverflow)?;
    let c = &mut ctx.accounts.user_card;
    c.deposited = c.deposited.checked_add(amount).ok_or(VaultError::MathOverflow)?;
    c.shares = c.shares.checked_add(shares).ok_or(VaultError::MathOverflow)?;

    msg!("deposit: {} токенов → {} shares", amount, shares);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::shares_for_deposit;
    #[test]
    fn first_deposit_is_one_to_one() {
        assert_eq!(shares_for_deposit(100, 0, 0).unwrap(), 100);
    }
    #[test]
    fn later_deposit_is_proportional() {
        // пример из методички: 1100 токенов, 1000 shares, вносит 110 → 100 shares
        assert_eq!(shares_for_deposit(110, 1100, 1000).unwrap(), 100);
    }
}
