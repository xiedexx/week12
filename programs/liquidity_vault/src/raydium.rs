//! Вызовы Raydium CLMM напрямую через CPI (без отдельного крейта).
//!
//! Инструкция Anchor = 8 байт дискриминатора sha256("global:<имя>")[..8] + аргументы в Borsh.
//! Порядок аккаунтов — как в программе Raydium CLMM.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::{AccountMeta, Instruction}, program::invoke_signed};

/// Raydium CLMM в devnet.
pub const CLMM_PROGRAM_ID: Pubkey = pubkey!("DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH");
pub const MEMO_PROGRAM_ID: Pubkey = pubkey!("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

const SWAP_V2: [u8; 8] = [43, 4, 237, 11, 26, 201, 30, 98];

/// Поля PoolState, которые нам нужны (zero-copy, смещения после 8 байт дискриминатора).
pub struct PoolView {
    pub amm_config: Pubkey,
    pub mint_0: Pubkey,
    pub mint_1: Pubkey,
    pub vault_0: Pubkey,
    pub vault_1: Pubkey,
    pub observation: Pubkey,
}

fn key_at(d: &[u8], off: usize) -> Pubkey {
    Pubkey::new_from_array(d[off..off + 32].try_into().unwrap())
}

pub fn read_pool(pool: &AccountInfo) -> Result<PoolView> {
    require_keys_eq!(*pool.owner, CLMM_PROGRAM_ID, crate::error::VaultError::WrongPool);
    let d = pool.try_borrow_data()?;
    require!(d.len() > 233, crate::error::VaultError::WrongPool);
    Ok(PoolView {
        amm_config: key_at(&d, 9),
        mint_0: key_at(&d, 73),
        mint_1: key_at(&d, 105),
        vault_0: key_at(&d, 137),
        vault_1: key_at(&d, 169),
        observation: key_at(&d, 201),
    })
}

fn meta(a: &AccountInfo, writable: bool, signer: bool) -> AccountMeta {
    if writable { AccountMeta::new(*a.key, signer) } else { AccountMeta::new_readonly(*a.key, signer) }
}

fn call<'info>(
    data: Vec<u8>,
    metas: Vec<AccountMeta>,
    infos: Vec<AccountInfo<'info>>,
    signer: &[&[&[u8]]],
) -> Result<()> {
    let ix = Instruction { program_id: CLMM_PROGRAM_ID, accounts: metas, data };
    invoke_signed(&ix, &infos, signer).map_err(Into::into)
}

/// swap_v2(amount, other_amount_threshold, sqrt_price_limit_x64 = 0, is_base_input = true)
#[allow(clippy::too_many_arguments)]
pub fn swap_v2<'info>(
    payer: &AccountInfo<'info>,
    amm_config: &AccountInfo<'info>,
    pool: &AccountInfo<'info>,
    input_account: &AccountInfo<'info>,
    output_account: &AccountInfo<'info>,
    input_vault: &AccountInfo<'info>,
    output_vault: &AccountInfo<'info>,
    observation: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    token_program_2022: &AccountInfo<'info>,
    memo: &AccountInfo<'info>,
    input_mint: &AccountInfo<'info>,
    output_mint: &AccountInfo<'info>,
    remaining: &[AccountInfo<'info>],
    amount_in: u64,
    min_out: u64,
    signer: &[&[&[u8]]],
) -> Result<()> {
    let mut data = SWAP_V2.to_vec();
    data.extend_from_slice(&amount_in.to_le_bytes());
    data.extend_from_slice(&min_out.to_le_bytes());
    data.extend_from_slice(&0u128.to_le_bytes());
    data.push(1);
    let mut metas = vec![
        meta(payer, false, true), meta(amm_config, false, false), meta(pool, true, false),
        meta(input_account, true, false), meta(output_account, true, false),
        meta(input_vault, true, false), meta(output_vault, true, false), meta(observation, true, false),
        meta(token_program, false, false), meta(token_program_2022, false, false), meta(memo, false, false),
        meta(input_mint, false, false), meta(output_mint, false, false),
    ];
    let mut infos = vec![
        payer.clone(), amm_config.clone(), pool.clone(), input_account.clone(), output_account.clone(),
        input_vault.clone(), output_vault.clone(), observation.clone(), token_program.clone(),
        token_program_2022.clone(), memo.clone(), input_mint.clone(), output_mint.clone(),
    ];
    for r in remaining {
        metas.push(meta(r, true, false));
        infos.push(r.clone());
    }
    call(data, metas, infos, signer)
}
