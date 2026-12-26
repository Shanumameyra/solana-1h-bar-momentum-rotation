# Solana 1H Bar Momentum Rotation

[![make.fun competition](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9)
[![make.fun rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/Shanumameyra/solana-1h-bar-momentum-rotation/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9)
[![make.fun reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/Shanumameyra/solana-1h-bar-momentum-rotation/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9)

A deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(`agent-fun/bars-replay/v1`): hourly bars for FARTCOIN, JITOSOL, POPCAT, RAY,
SOL, WETH and WIF, long only, ranked by net PnL over a forward 72-hour window.

## Strategy

1. **Partial opening book.** On the first tradable bar the bot buys 60% of
   capital split equally over every priced symbol, so an immediate rally is
   not missed while no history exists, but a falling open risks only three
   fifths of the book.
2. **Momentum rotation with an absolute filter.** Every 12 bars, once 18 bars
   of history exist, symbols are ranked by volatility-adjusted 18-bar
   momentum (return divided by hourly-return stdev). The top 4 are held at
   24.9% of equity each — but only those whose raw 18-bar return clears
   +1.25%. Everything else is sold to cash, so in a broad downtrend the bot
   sits out instead of riding buy-and-hold down, and in an uptrend it
   concentrates in the strongest names.
3. **Drawdown guard.** If equity falls 15% from its peak, everything is sold
   and the bot stays in cash (the competition guardrail allows 25%).

Sells are staged one bar before buys because a sell's proceeds never fund a
buy in the same reply. The bot is fully deterministic: no clock, no
randomness, no network.

Parameters were chosen by backtesting on the kit dev window, rolling
fresh-start 72-bar sub-windows, and block-bootstrap synthetic 72-bar paths
across down, flat and up drift regimes, rather than fitting the dev window
alone.

## Local grade (kit dev window)

`grade-local` (process driver) on the published dev window:

- Net PnL: **+$81.30** on $10,000 paper capital (+0.81%)
- Buy-and-hold baseline on the same window: **−$869.34**
- Max drawdown: **2.30%**, trades: **22**, guardrails compliant
  (min 8 trades, max 25% drawdown)

## Layout

- `main.ts` — the bot (Node 22.18+, TypeScript as-is)
- `vendor/makefun-bars.ts` — the kit's bars-replay protocol shim
- `.makefun/owner.json` — payout wallet claim

## License

MIT — see [LICENSE](LICENSE).
