# Неделя 12 — Swap через Raydium

Vault впервые работает с внешней биржей: меняет свои токены через CLMM-пул Raydium (CPI), с защитой от проскальзывания.

## В devnet

| | |
|---|---|
| Программа vault | [`12FLqpW7…`](https://explorer.solana.com/address/BcLsoNotWG4fGDxi9p2tPFYT7evB1FZVKjCWpTfyaBbQ?cluster=devnet) |
| Пул Raydium CLMM | [`55Di1qfn…`](https://explorer.solana.com/address/F8CzJvaUcqSygsJ2Y6oLBT1RPgefNjrqC4tFMV7m59jy?cluster=devnet) (TOKEN_A [`235PZ1pm…`](https://explorer.solana.com/address/8R2pKDrD4c83B3qum9UMPwvAagjW2zTaELVxYcFM76XT?cluster=devnet), TOKEN_B [`9D6H4124…`](https://explorer.solana.com/address/BELHsHmaNe9fqUpiPyHMvZVpfZDK3fFKQZUZSFwJLE4E?cluster=devnet)) |
| VaultState | [`3SjmyRNR…`](https://explorer.solana.com/address/FPdwX8C6KRt4r5tBTUPm1tFSLpbYeeZc7kcuFMhgZne?cluster=devnet) |
| `add_pair_token` | [tx](https://explorer.solana.com/tx/gHWGqKApvJwXaEUM3WFa6cpodtPp6Y1UhyfnjqVcFu6bEsmL8q2NKZQPKK8fXcSYhipCNimq7d4V2cKCC3rKa9v?cluster=devnet) |
| `deposit` 1 000 A | [tx](https://explorer.solana.com/tx/DBR1xoLd3tPD3bdvooLrBnzgNoGJzn8VhvftXhj4CvYVy1wLQdYNaqPidfkC5gdkesc5LqWrx2tyoHwBQNCipeN?cluster=devnet) |

## Swap

| | |
|---|---|
| ✅ Успешный обмен 300 A → B (минимум = ожидаемое − 1%) | [tx](https://explorer.solana.com/tx/5v5BD63KM7ceWNuTygPTWgRgN4dDcVffutA2jepybkWM1zbDxWYk1mB61G5MFSnFmndKrJVgCDN5ymXEeFwx3PsZ?cluster=devnet) |
| ❌ Отклонённый из-за slippage (минимум = ожидаемое + 5%) | [tx](https://explorer.solana.com/tx/3T9qsWzzM1hRN77hWMZSEWHcFeFkQXuJ7tRf4EyhoQutMMKeNGc2mbMEH6qzejfGA1EeKGFz4cfEJEyYZcYXj2dj?cluster=devnet) — Raydium: `TooLittleOutputReceived`, транзакция откатилась целиком |
| Весь B → A + `sync_vault` одной транзакцией | [tx](https://explorer.solana.com/tx/26T8b5CNZsccHuQg4qCaFHJnq44F8bTbczvcV1RhDsHfBpupX5zQLDbvVCXTPkXBerNFVsopQUiMwo7kjaGT58U7?cluster=devnet) |

**Как изменилась цена.** До обмена 1.000000, после обмена 300 A → B — **0.999720** (−0.028%). Мы продали в пул A, его стало больше, поэтому A подешевел. Сдвиг маленький, потому что около цены много ликвидности (позиция 100 000 / 100 000 в диапазоне 0.9–1.1). Ожидалось 299.208 B, получено 299.208 B: 0.25% — комиссия пула, остальное — price impact.

## Как устроено

- `add_pair_token` — админ один раз задаёт второй токен пары; vault создаёт хранилище B (PDA `["vault_tokens_b", token_mint]`, владелец — PDA vault).
- `swap(amount_in, min_amount_out, a_to_b)` — **CPI в Raydium `swap_v2`**. Платит и подписывает **PDA vault** (`invoke_signed`): токены его, а у PDA нет приватного ключа, поэтому обмен может подписать только программа. Админ лишь даёт команду.
- Вызов Raydium собран вручную в `src/raydium.rs`: 8 байт дискриминатора `sha256("global:swap_v2")[..8]` + аргументы в Borsh, аккаунты в порядке Raydium. Отдельный крейт не нужен.
- **Защита от slippage**: перед обменом скрипт считает ожидаемую сумму через Raydium SDK (`PoolUtils.computeAmountOutFormat`) и передаёт `min_amount_out` на 1% меньше. Если пул отдаст меньше, Raydium откатит всю транзакцию.
- **Проверка пула** (`WrongPool`): владелец аккаунта пула — программа Raydium CLMM, а пара токенов и хранилища пула совпадают с A/B vault. Подсунуть чужой пул нельзя.
- `amount_in = u64::MAX` — обменять весь баланс на момент выполнения (нужно для возврата в A без «пыли»).
- Пока деньги «в рынке», `in_market = true` → `deposit` и `withdraw` возвращают `InMarket`. Когда всё снова в A, `sync_vault` берёт `total_tokens` из реального баланса и снимает паузу. Прибыль или убыток делится между держателями shares автоматически.
- Все действия с пулом — только админ (`Unauthorized`).

## Запуск

```bash
npm install
anchor build && anchor deploy --provider.cluster devnet
# devnet-pool.json — пул из недели 11
ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json npx tsx scripts/raydium-devnet.ts
npm test     # тесты недель 8–10 на локальном валидаторе
```

Программа больше 400 КБ, поэтому перед обновлением в devnet может понадобиться `solana program extend <PROGRAM_ID> 200000`.
