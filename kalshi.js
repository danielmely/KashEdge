// Kalshi public market-data client + category filter for KashEdge.
// KashEdge covers everything EXCEPT crypto, commodities and sports.
const BASE = 'https://api.elections.kalshi.com/trade-api/v2';

const EXCLUDED_CATEGORIES = ['crypto', 'sports'];
const EXCLUDE_WORDS = [
  'bitcoin', 'btc', 'ethereum', 'eth ', 'solana', 'doge', 'xrp', 'crypto',
  'crude', 'wti', 'brent', 'oil', 'natural gas', 'gasoline', 'gold', 'silver',
  'copper', 'platinum', 'wheat', 'corn', 'soybean', 'coffee', 'sugar', 'cattle',
  'nfl', 'nba', 'mlb', 'nhl', 'ncaa', 'soccer', 'tennis', 'golf', 'ufc', 'f1 ',
  'premier league', 'super bowl', 'world series', 'stanley cup'
];
const EXCLUDE_TICKER_PREFIX = ['KXBTC', 'KXETH', 'KXSOL', 'KXDOGE', 'KXXRP', 'KXWTI', 'KXOIL', 'KXGOLD', 'KXSILVER', 'KXNG', 'KXNFL', 'KXNBA', 'KXMLB', 'KXNHL', 'KXNCAA', 'KXEPL', 'KXUFC'];

function bucketFor(category) {
  const c = (category || '').toLowerCase();
  if (c.includes('weather') || c.includes('climate')) return 'Weather';
  if (c.includes('financ') || c.includes('compan')) return 'Finance';
  if (c.includes('econ')) return 'Economics';
  return 'Other';
}

// Settled-market responses carry no category, so infer the bucket from the ticker prefix.
function bucketFromTicker(t) {
  const x = String(t || '').toUpperCase();
  if (/^KX(HIGH|LOW|RAIN|SNOW|TEMP|WEATHER|HURR|TORN)/.test(x)) return 'Weather';
  if (/^KX(INX|NASDAQ|NDX|DOW|RUT|FED|USD|EUR|GBP|JPY|CAD|TNOTE|TREAS|10Y|2Y|MORT|VIX|AAPL|TSLA|NVDA|MSFT|AMZN|GOOG|META)/.test(x)) return 'Finance';
  if (/^KX(CPI|GDP|JOBS|PAYROLL|UNRATE|JOBLESS|PCE|PPI|ECON|RECESS|GASPRICE|RETAIL)/.test(x)) return 'Economics';
  return 'Other';
}

function isAllowed(event) {
  const cat = (event.category || '').toLowerCase();
  if (EXCLUDED_CATEGORIES.some(x => cat.includes(x))) return false;
  const tk = (event.event_ticker || '').toUpperCase();
  if (EXCLUDE_TICKER_PREFIX.some(p => tk.startsWith(p))) return false;
  const text = ' ' + ((event.title || '') + ' ' + (event.series_ticker || '')).toLowerCase() + ' ';
  return !EXCLUDE_WORDS.some(w => text.includes(w));
}

async function api(path, params = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`Kalshi ${res.status} on ${path}`);
  return res.json();
}

// Kalshi prices are integer cents (older) or *_dollars strings (newer); normalise to cents.
function cents(m, key) {
  if (m[key] !== undefined && m[key] !== null) return Number(m[key]);
  const d = m[key + '_dollars'];
  return d !== undefined && d !== null ? Math.round(Number(d) * 100) : null;
}

function normMarket(m, event) {
  return {
    ticker: m.ticker,
    event_ticker: m.event_ticker || event?.event_ticker,
    series: event?.series_ticker || m.series_ticker || String(m.event_ticker || '').split('-')[0],
    title: event?.title || m.title,
    label: m.yes_sub_title || m.subtitle || m.title,
    category: event?.category ? bucketFor(event.category) : bucketFromTicker(m.ticker),
    yes_bid: cents(m, 'yes_bid'),
    yes_ask: cents(m, 'yes_ask'),
    last: cents(m, 'last_price'),
    prev: cents(m, 'previous_price'),
    volume: Number(m.volume ?? m.volume_fp ?? 0),
    close_time: m.close_time || m.expiration_time,
    status: m.status,
    result: m.result || ''
  };
}

// Open markets across allowed categories (paged).
async function fetchOpenMarkets(maxPages = 6) {
  const out = [];
  let cursor = '';
  for (let i = 0; i < maxPages; i++) {
    const data = await api('/events', { status: 'open', with_nested_markets: 'true', limit: 200, cursor });
    for (const ev of data.events || []) {
      if (!isAllowed(ev)) continue;
      for (const m of ev.markets || []) {
        if (m.status && !['open', 'active'].includes(m.status)) continue;
        out.push(normMarket(m, ev));
      }
    }
    cursor = data.cursor;
    if (!cursor) break;
  }
  return out;
}

// Recently settled markets for backtests (entry price = previous_price, ~24h before close).
async function fetchSettledMarkets(days = 30, maxPages = 10) {
  const out = [];
  const minClose = Math.floor(Date.now() / 1000) - days * 86400;
  let cursor = '';
  for (let i = 0; i < maxPages; i++) {
    const data = await api('/markets', { status: 'settled', min_close_ts: minClose, limit: 1000, cursor });
    for (const m of data.markets || []) {
      const ev = { event_ticker: m.event_ticker, title: m.title, series_ticker: m.series_ticker, category: '' };
      ev.series_ticker = ev.series_ticker || String(m.event_ticker || '').split('-')[0];
      if (!isAllowed(ev)) continue;
      const n = normMarket(m, ev);
      if (n.prev !== null && (n.result === 'yes' || n.result === 'no')) out.push(n);
    }
    cursor = data.cursor;
    if (!cursor) break;
  }
  return out;
}

// Settled markets for specific series (e.g. weather cities). Keeps diagnostics so empty results are explainable.
async function fetchSettledBySeries(seriesList, days = 30) {
  const minClose = Math.floor(Date.now() / 1000) - days * 86400;
  const out = [];
  const stats = { series: seriesList.length, fetched: 0, noPrev: 0, noResult: 0, errors: 0, firstError: '', sample: null };
  for (const s of seriesList) {
    let cursor = '';
    for (let i = 0; i < 6; i++) {
      let data;
      try { data = await api('/markets', { series_ticker: s, status: 'settled', min_close_ts: minClose, limit: 1000, cursor }); }
      catch (e) { stats.errors++; stats.firstError = stats.firstError || e.message; break; }
      for (const m of data.markets || []) {
        stats.fetched++;
        if (!stats.sample) stats.sample = { ticker: m.ticker, prev: m.previous_price ?? m.previous_price_dollars ?? null, result: m.result ?? null };
        const n = normMarket({ ...m, series_ticker: m.series_ticker || s }, { event_ticker: m.event_ticker, title: m.title, series_ticker: s, category: 'weather' });
        if (n.result !== 'yes' && n.result !== 'no') { stats.noResult++; continue; }
        if (!n.prev || n.prev < 1 || n.prev > 99) { stats.noPrev++; continue; }
        out.push(n);
      }
      cursor = data.cursor;
      if (!cursor) break;
    }
  }
  return { markets: out, stats };
}

async function fetchMarket(ticker) {
  const data = await api('/markets/' + encodeURIComponent(ticker));
  return normMarket(data.market, null);
}

module.exports = { fetchOpenMarkets, fetchSettledMarkets, fetchSettledBySeries, fetchMarket, isAllowed, bucketFor };
