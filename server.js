const express = require('express');
const fs = require('fs');
const path = require('path');
const kalshi = require('./kalshi');
const { STRATEGIES, backtest, settle } = require('./bots');
const weather = require('./weather');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---- state (paper bots + positions), persisted to disk ----
let state = { bots: [], positions: [] };
try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {}
const save = () => fs.writeFile(STATE_FILE, JSON.stringify(state), () => {});

// ---- market cache ----
let cache = { markets: [], at: 0, error: null };
async function refreshMarkets() {
  try {
    const markets = await kalshi.fetchOpenMarkets();
    await weather.attachForecasts(markets).catch(() => {});
    cache = { markets, at: Date.now(), error: null };
  } catch (e) { cache.error = e.message; }
}
let settledCache = { markets: [], at: 0 };
async function getSettled(days) {
  if (Date.now() - settledCache.at > 30 * 60 * 1000 || settledCache.days !== days) {
    settledCache = { markets: await kalshi.fetchSettledMarkets(days), at: Date.now(), days };
  }
  return settledCache.markets;
}

// ---- paper engine ----
async function tickBots() {
  const live = state.bots.filter(b => b.on && (!b.endsAt || Date.now() < b.endsAt));
  for (const bot of live) {
    const s = STRATEGIES[bot.strategy];
    if (!s) continue;
    const todayStart = new Date().setHours(0, 0, 0, 0);
    let spentToday = state.positions.filter(p => p.botId === bot.id && p.openedAt >= todayStart).reduce((a, p) => a + p.cost, 0);
    for (const m of cache.markets) {
      if (bot.category !== 'All' && m.category !== bot.category) continue;
      if (m.yes_ask === null || m.yes_ask === undefined) continue;
      if (state.positions.some(p => p.botId === bot.id && p.ticker === m.ticker)) continue;
      const closeMs = new Date(m.close_time).getTime();
      if (closeMs - Date.now() > bot.maxHoursOut * 3600000) continue;
      const pick = s.pick(m);
      if (!pick) continue;
      const contracts = Math.floor((bot.amount * 100) / pick.price);
      if (contracts < 1) continue;
      const cost = (contracts * pick.price) / 100;
      if (bot.dailyLimit && spentToday + cost > bot.dailyLimit) break;
      spentToday += cost;
      state.positions.push({
        id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), botId: bot.id, ticker: m.ticker,
        title: m.title, label: m.label, side: pick.side, price: pick.price, contracts, cost,
        openedAt: Date.now(), closeTime: m.close_time, status: 'open'
      });
    }
  }
  // settle open positions whose close time has passed
  for (const p of state.positions.filter(x => x.status === 'open' && new Date(x.closeTime).getTime() < Date.now())) {
    try {
      const m = await kalshi.fetchMarket(p.ticker);
      if (m.result === 'yes' || m.result === 'no') {
        const r = settle(p.side, p.price, p.cost, m.result);
        p.status = 'settled'; p.result = m.result; p.won = m.result === p.side;
        p.pnl = Math.round(((p.won ? p.contracts - p.cost : -p.cost) - (r ? r.fee : 0)) * 100) / 100;
      }
    } catch {}
  }
  save();
}

async function loop() {
  await refreshMarkets();
  await tickBots().catch(() => {});
}
loop();
setInterval(loop, 60 * 1000);

// ---- API ----
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/strategies', (_, res) =>
  res.json(Object.entries(STRATEGIES).map(([key, s]) => ({ key, name: s.name, desc: s.desc }))));

app.get('/api/markets', (req, res) => {
  const cat = req.query.category;
  let list = cache.markets;
  if (cat && cat !== 'All') list = list.filter(m => m.category === cat);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter(m => (m.title + ' ' + m.label).toLowerCase().includes(q));
  const counts = {};
  for (const m of cache.markets) counts[m.category] = (counts[m.category] || 0) + 1;
  res.json({ updated: cache.at, error: cache.error, counts, markets: list.slice(0, 300) });
});

app.post('/api/backtest', async (req, res) => {
  try {
    const { strategy, amount = 10, days = 30, category = 'All' } = req.body;
    const d = Math.min(Number(days) || 30, 365);
    let markets, note = '';
    if (STRATEGIES[strategy]?.needsForecast) {
      const r = await kalshi.fetchSettledBySeries(Object.keys(weather.CITIES), d);
      markets = r.markets;
      const info = await weather.attachHistorical(markets);
      const withF = markets.filter(m => m.forecastHigh !== undefined).length;
      const st = r.stats;
      note = `Weather replay: ${withF} of ${markets.length} usable settled temperature markets had a past forecast ` +
        `(Kalshi returned ${st.fetched}; ${st.noResult} unsettled, ${st.noPrev} without an earlier price` +
        (st.errors ? `; ${st.errors} city requests failed: ${st.firstError}` : '') +
        (info.failed ? `; ${info.failed} forecast lookups failed` : '') + ').' +
        (st.sample ? ` Sample: ${st.sample.ticker} prev=${st.sample.prev} result=${st.sample.result}.` : '');
    } else {
      markets = await getSettled(d);
    }
    res.json({ sample: markets.length, note, ...backtest(markets, strategy, Number(amount) || 10, category) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/bots', (_, res) => {
  const bots = state.bots.map(b => {
    const ps = state.positions.filter(p => p.botId === b.id);
    const done = ps.filter(p => p.status === 'settled');
    return { ...b, open: ps.length - done.length, settled: done.length,
      wins: done.filter(p => p.won).length,
      pnl: Math.round(done.reduce((a, p) => a + (p.pnl || 0), 0) * 100) / 100 };
  });
  res.json(bots);
});

app.post('/api/bots', (req, res) => {
  const { strategy, category = 'All', amount = 5, dailyLimit = 20, maxHoursOut = 48, days = 0 } = req.body;
  if (!STRATEGIES[strategy]) return res.status(400).json({ error: 'Unknown strategy' });
  const bot = { id: 'b' + Date.now(), strategy, category, amount: Number(amount), dailyLimit: Number(dailyLimit),
    maxHoursOut: Number(maxHoursOut), on: true, paper: true, createdAt: Date.now(),
    endsAt: days ? Date.now() + Number(days) * 86400000 : null };
  state.bots.push(bot); save(); res.json(bot);
});

app.post('/api/bots/:id/toggle', (req, res) => {
  const b = state.bots.find(x => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  b.on = !b.on; save(); res.json(b);
});

app.delete('/api/bots/:id', (req, res) => {
  state.bots = state.bots.filter(b => b.id !== req.params.id);
  state.positions = state.positions.filter(p => p.botId !== req.params.id);
  save(); res.json({ ok: true });
});

app.get('/api/positions', (req, res) => {
  const list = state.positions.filter(p => !req.query.botId || p.botId === req.query.botId)
    .sort((a, b) => b.openedAt - a.openedAt).slice(0, 100);
  res.json(list);
});

app.listen(PORT, () => console.log('KashEdge on ' + PORT));
