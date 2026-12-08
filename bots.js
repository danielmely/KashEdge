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
  weatherEdge: {
    name: 'Forecast Edge (Weather)',
    desc: 'Weather only: buy the side where the NWS forecast beats the market price by 8¢+',
    needsForecast: true,
    pick: m => {
      if (m.forecastHigh === undefined || m.forecastHigh === null) return null;
      const br = parseBracket(m.label);
      if (!br || m.yes_ask === null || m.yes_bid === null) return null;
      const p = bracketProb(m.forecastHigh, br[0], br[1]) * 100;
      if (p - m.yes_ask >= MIN_EDGE && m.yes_ask <= 90) return { side: 'yes', price: m.yes_ask };
      const noAsk = 100 - m.yes_bid;
      if ((100 - p) - noAsk >= MIN_EDGE && noAsk <= 90) return { side: 'no', price: noAsk };
      return null;
    }
  },
  midValue: {
    name: 'Coin-Flip Leaner',
    desc: 'Buy YES between 40-60¢ when the spread is tight (<=3¢)',
    pick: m => (m.yes_ask >= 40 && m.yes_ask <= 60 && m.yes_bid !== null && m.yes_ask - m.yes_bid <= 3 ? { side: 'yes', price: m.yes_ask } : null)
  }
};

// ---- Weather: compare NWS forecast high against Kalshi temperature brackets ----
const SIGMA_F = 2.8; // typical 1-day forecast error for daily highs
function normCdf(x) { // Abramowitz-Stegun approximation
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
// Parse "69° to 70°", "64° or below", "86° or above" into [lo, hi] (inclusive whole degrees)
function parseBracket(label) {
  const t = String(label || '');
  let m = t.match(/(-?\d+)\D+to\D+(-?\d+)/i);
  if (m) return [Number(m[1]), Number(m[2])];
  m = t.match(/(-?\d+)\D*or\s*(below|lower|less)/i);
  if (m) return [-Infinity, Number(m[1])];
  m = t.match(/(-?\d+)\D*or\s*(above|higher|more)/i);
  if (m) return [Number(m[1]), Infinity];
  return null;
}
function bracketProb(forecast, lo, hi) {
  const a = lo === -Infinity ? -Infinity : lo - 0.5;
  const b = hi === Infinity ? Infinity : hi + 0.5;
  const pa = a === -Infinity ? 0 : normCdf((a - forecast) / SIGMA_F);
  const pb = b === Infinity ? 1 : normCdf((b - forecast) / SIGMA_F);
  return pb - pa;
}
const MIN_EDGE = 8; // cents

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
  if (s.needsForecast) throw new Error('This strategy needs live forecasts, so it can only be paper-traded, not replayed on past markets.');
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

module.exports = { STRATEGIES, backtest, settle, parseBracket, bracketProb };
