# KashEdge

Paper-trading bot app for Kalshi weather, finance, economics and other markets.
Crypto, commodities and sports are excluded (those live in KashCow).

- `server.js` Express API + paper bot engine (polls every 60s)
- `kalshi.js` public Kalshi market data + category filter
- `bots.js` strategies, fee model, backtester
- `public/index.html` mobile-only UI

Run: `npm install && npm start` (set `DATA_DIR` to a Railway volume to keep bots across deploys).
