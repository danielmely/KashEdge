// Strategy definitions + backtest + paper-trading math. Prices are cents (1-99).
const STRATEGIES = {
  favorite: {
    name: 'Favorite Grinder',
    desc: 'Buy YES when the market already prices it 85-95¢ (likely outcomes)',
    pick: m => (m.yes_ask >= 85 && m.yes_ask <= 95 ? { side: 'yes', price: m.yes_ask } : null)
  },
  longshotFade: {
    name: 'Longshot Fader',
    desc: 'Buy NO when YES is only 3-12¢ (fade unlikely outcomes)',
    pick: m => (m.yes_bid !== null && m.yes_bid >= 3 && m.yes_bid <= 12 ? { side: 'no', price: 100 - m.yes_bid } : null)
  },
  midValue: {
    name: 'Coin-Flip Leaner',
    desc: 'Buy YES between 40-60¢ when the spread is tight (<=3¢)',
    pick: m => (m.yes_ask >= 40 && m.yes_ask <= 60 && m.yes_bid !== null && m.yes_ask - m.yes_bid <= 3 ? { side: 'yes', price: m.yes_ask } : null)
  }
};

// Profit for one bet of `amount` dollars at `price` cents; Kalshi taker fee approximated.
function fee(price, contracts) {
  const p = price / 100;
  return Math.ceil(0.07 * contracts * p * (1 - p) * 100) / 100;
}
function settle(side, price, amount, result) {
  const contracts = Math.floor((amount * 100) / price);
  if (contracts < 1) return null;
  const cost = (contracts * price) / 100;
  const f = fee(price, contracts);
  const won = result === side;
  return { contracts, cost, fee: f, pnl: (won ? contracts - cost : -cost) - f, won };
}

function backtest(markets, strategyKey, amount, category) {
  const s = STRATEGIES[strategyKey];
  if (!s) throw new Error('Unknown strategy');
  let bets = 0, wins = 0, pnl = 0, staked = 0;
  const curve = [];
  const sorted = markets.slice().sort((a, b) => new Date(a.close_time) - new Date(b.close_time));
  for (const m of sorted) {
    if (category && category !== 'All' && m.category !== category) continue;
    // Historical entry uses price ~24h before close as both bid and ask proxy.
    const h = { ...m, yes_ask: m.prev, yes_bid: m.prev };
    const pick = s.pick(h);
    if (!pick) continue;
    const r = settle(pick.side, pick.price, amount, m.result);
    if (!r) continue;
    bets++; staked += r.cost; pnl += r.pnl; if (r.won) wins++;
    curve.push(Math.round(pnl * 100) / 100);
  }
  return {
    strategy: strategyKey, bets, wins,
    winRate: bets ? wins / bets : 0,
    pnl: Math.round(pnl * 100) / 100,
    staked: Math.round(staked * 100) / 100,
    roi: staked ? pnl / staked : 0,
    curve: curve.length > 120 ? curve.filter((_, i) => i % Math.ceil(curve.length / 120) === 0) : curve
  };
}

module.exports = { STRATEGIES, backtest, settle };
