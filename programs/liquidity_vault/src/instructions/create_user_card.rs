use anchor_lang::prelude::*;

use crate::state::*;

#[derive(Accounts)]
pub struct CreateUserCard<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    pub vault_state: Account<'info, VaultState>,

    /// Адрес карточки вычисляется из vault и пользователя, поэтому у одного
    /// пользователя в одном vault она может быть только одна.
    #[account(
        init,
        payer = user,
        space = 8 + UserCard::INIT_SPACE,
        seeds = [USER_CARD_SEED, vault_state.key().as_ref(), user.key().as_ref()],
        bump
    )]
    pub user_card: Account<'info, UserCard>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<CreateUserCard>) -> Result<()> {
    let c = &mut ctx.accounts.user_card;
    c.vault = ctx.accounts.vault_state.key();
    c.owner = ctx.accounts.user.key();
    c.deposited = 0;
    c.shares = 0;
    c.bump = ctx.bumps.user_card;
    Ok(())
}
