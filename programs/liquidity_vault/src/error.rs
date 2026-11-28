use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Сумма должна быть больше нуля")]
    ZeroAmount,
    #[msg("Депозит слишком мал: share-токенов вышло бы 0")]
    SharesTooSmall,
    #[msg("В vault нет shares")]
    VaultEmpty,
    #[msg("Вывод слишком мал: токенов вышло бы 0")]
    WithdrawTooSmall,
    #[msg("Переполнение при расчёте")]
    MathOverflow,
    #[msg("Только администратор vault")]
    Unauthorized,
    #[msg("Пара токенов уже задана")]
    PairAlreadySet,
    #[msg("Пара токенов ещё не задана")]
    PairNotSet,
    #[msg("Пул не той пары или не той программы")]
    WrongPool,
    #[msg("Средства vault в рынке: депозит и вывод на паузе")]
    InMarket,
    #[msg("На vault ещё есть TOKEN_B")]
    TokenBNotZero,
}
