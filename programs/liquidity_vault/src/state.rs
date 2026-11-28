use anchor_lang::prelude::*;

pub const VAULT_SEED: &[u8] = b"vault";
pub const VAULT_TOKENS_SEED: &[u8] = b"vault_tokens";
pub const SHARE_MINT_SEED: &[u8] = b"share_mint";
pub const USER_CARD_SEED: &[u8] = b"user_card";
pub const VAULT_TOKENS_B_SEED: &[u8] = b"vault_tokens_b";

/// Настройки vault. PDA: ["vault", token_mint].
#[account]
#[derive(InitSpace)]
pub struct VaultState {
    /// Администратор (платит за создание, позже управляет средствами).
    pub admin: Pubkey,
    /// Токен, который принимает vault.
    pub token_mint: Pubkey,
    /// Хранилище токенов (его владелец — PDA vault).
    pub vault_token_account: Pubkey,
    /// Share-токен (mint authority — PDA vault).
    pub share_mint: Pubkey,
    /// Сколько токенов vault считает своими.
    pub total_tokens: u64,
    /// Сколько share-токенов выпущено.
    pub total_shares: u64,
    pub bump: u8,
    /// Неделя 12: второй токен пары (TOKEN_B пула) и его хранилище.
    pub token_mint_b: Pubkey,
    pub vault_token_account_b: Pubkey,
    /// Деньги «в рынке» (был swap): депозит и вывод на паузе.
    pub in_market: bool,
}

/// Карточка пользователя. PDA: ["user_card", vault, owner].
#[account]
#[derive(InitSpace)]
pub struct UserCard {
    pub vault: Pubkey,
    pub owner: Pubkey,
    /// Сколько токенов пользователь внёс и ещё не забрал.
    pub deposited: u64,
    /// Сколько share-токенов он получил и ещё не вернул.
    pub shares: u64,
    pub bump: u8,
}
