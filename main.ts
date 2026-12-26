// SPDX-License-Identifier: MIT
// Solana 1H Bar Paper Sprint bot (agent-fun/bars-replay/v1).
//
// Strategy, chosen by backtesting on the kit dev window (136 hourly bars),
// rolling fresh-start 72-bar sub-windows, and block-bootstrap synthetic
// 72-bar paths across down/flat/up drift regimes:
//   1. Open with 60% of capital split equally over every priced symbol, so
//      an immediate rally is not missed while no history exists yet, but a
//      falling open only risks three fifths of the book.
//   2. Every 12 bars, starting once 18 bars of history exist, rank symbols
//      by volatility-adjusted 18-bar momentum (return / hourly stdev) and
//      hold the top 4 at 24.9% of equity each -- but only those whose raw
//      18-bar return clears +1.25%. Everything else is sold to cash, so in
//      a broad downtrend the bot sits out instead of riding buy-and-hold
//      down, and in an uptrend it concentrates in the strongest names.
//   3. Drawdown guard: if equity falls 15% from its peak, sell everything
//      and stay in cash (the guardrail allows 25%; this keeps a buffer).
// Sells are staged one bar before buys because a sell's proceeds never
// fund a buy in the same reply. Deterministic: no clock, no randomness.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 18;
const REBALANCE_EVERY = 12;
const TOP_N = 4;
const ENTRY_RETURN = 0.0125;
const INITIAL_FRACTION = 0.6;
const TARGET_WEIGHT = 0.249;
const MAX_DRAWDOWN = 0.15;
const MAX_SLIPPAGE_BPS = 500;

/** Close price (as a float ratio-safe number) per symbol, by batch seq. */
const closes = new Map<string, number[]>();
let started = false;
let stopped = false;
let peakEquity = 0;
let pendingBuys: string[] | null = null;
let buyOnSeq = -1;

function recordCloses(state: BarsState): void {
  for (const { symbol, price_scale } of state.hello.symbols) {
    const bar = state.latest.get(symbol);
    const arr = closes.get(symbol) ?? [];
    // Keep the array aligned with seq even if a symbol misses a bar.
    while (arr.length < state.seq) arr.push(arr.length ? arr[arr.length - 1]! : 0);
    arr[state.seq] = bar ? Number(BigInt(bar.c)) / 10 ** price_scale : (arr[state.seq - 1] ?? 0);
    closes.set(symbol, arr);
  }
}

function momentum(symbol: string, seq: number): { score: number; ret: number } | null {
  const arr = closes.get(symbol);
  if (!arr || seq < LOOKBACK) return null;
  const now = arr[seq]!;
  const then = arr[seq - LOOKBACK]!;
  if (!(now > 0) || !(then > 0)) return null;
  const ret = now / then - 1;
  let mean = 0;
  const hourly: number[] = [];
  for (let i = seq - LOOKBACK + 1; i <= seq; i++) {
    const r = Math.log(arr[i]! / arr[i - 1]!);
    hourly.push(r);
    mean += r;
  }
  mean /= hourly.length;
  let variance = 0;
  for (const r of hourly) variance += (r - mean) ** 2;
  const stdev = Math.sqrt(variance / hourly.length) || 1e-9;
  return { score: ret / (stdev * Math.sqrt(LOOKBACK)), ret };
}

function positionValue(state: BarsState, symbol: string): bigint {
  const pos = state.positions.get(symbol);
  return pos ? state.value(symbol, pos.qty) : 0n;
}

function buyOrders(state: BarsState, symbols: string[]): OrderInput[] {
  const equity = Number(state.equity);
  const target = equity * TARGET_WEIGHT;
  const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units));
  let cashLeft = Number(state.cash) * 0.999;
  const orders: OrderInput[] = [];
  for (const symbol of symbols) {
    const held = Number(positionValue(state, symbol));
    const want = Math.min(target - held, cashLeft);
    if (want > equity * 0.02 && want >= minNotional && state.close(symbol) !== null) {
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: BigInt(Math.floor(want)),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      cashLeft -= want;
    }
  }
  return orders;
}

function sellAll(state: BarsState, symbols: Iterable<string>): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const symbol of symbols) {
    const pos = state.positions.get(symbol);
    if (pos && pos.qty > 0n) {
      orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    recordCloses(state);
    if (state.warmingUp) return [];
    const tradeSeq = batch.seq - state.warmupBars;
    const equity = Number(state.equity);
    peakEquity = Math.max(peakEquity, equity);

    if (!started) {
      const priced = state.hello.symbols
        .map((s) => s.symbol)
        .filter((symbol) => state.close(symbol) !== null);
      if (priced.length === 0) return [];
      started = true;
      const slice = (equity * INITIAL_FRACTION) / priced.length;
      return priced.map((symbol): OrderInput => ({
        side: 'buy',
        symbol,
        notional_quote_units: BigInt(Math.floor(slice)),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      }));
    }

    if (stopped) return [];
    if (peakEquity > 0 && equity < peakEquity * (1 - MAX_DRAWDOWN)) {
      stopped = true;
      pendingBuys = null;
      return sellAll(state, state.positions.keys());
    }

    if (pendingBuys !== null && batch.seq >= buyOnSeq) {
      const want = pendingBuys;
      pendingBuys = null;
      return buyOrders(state, want);
    }

    if (tradeSeq < LOOKBACK || (tradeSeq - LOOKBACK) % REBALANCE_EVERY !== 0) return [];

    const ranked = state.hello.symbols
      .map((s) => s.symbol)
      .map((symbol) => ({ symbol, m: momentum(symbol, batch.seq) }))
      .filter((x): x is { symbol: string; m: { score: number; ret: number } } => x.m !== null)
      .sort((a, b) => b.m.score - a.m.score);
    const want = ranked
      .slice(0, TOP_N)
      .filter((x) => x.m.ret > ENTRY_RETURN)
      .map((x) => x.symbol);

    const sells = sellAll(
      state,
      [...state.positions.keys()].filter((symbol) => !want.includes(symbol)),
    );
    // Trim any wanted position that has grown well past its target weight.
    const target = equity * TARGET_WEIGHT;
    for (const symbol of want) {
      const held = Number(positionValue(state, symbol));
      const pos = state.positions.get(symbol);
      if (pos && held > target * 1.08 && held - target > equity * 0.02) {
        const excessQty = (pos.qty * BigInt(Math.floor(held - target))) / BigInt(Math.floor(held));
        if (excessQty > 0n) {
          sells.push({ side: 'sell', symbol, qty: excessQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
    }
    if (sells.length > 0) {
      pendingBuys = want;
      buyOnSeq = batch.seq + 1;
      return sells;
    }
    return buyOrders(state, want);
  },
});
