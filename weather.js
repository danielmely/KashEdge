// NWS forecast highs for Kalshi daily-high temperature series. Free, no key; needs a User-Agent.
const CITIES = {
  KXHIGHNY: [40.78, -73.97], KXHIGHLAX: [33.94, -118.41], KXHIGHTATL: [33.64, -84.43],
  KXHIGHMIA: [25.79, -80.29], KXHIGHDEN: [39.85, -104.66], KXHIGHCHI: [41.99, -87.93],
  KXHIGHAUS: [30.19, -97.67], KXHIGHPHIL: [39.87, -75.23], KXHIGHTBOS: [42.36, -71.01],
  KXHIGHTDAL: [32.85, -96.85], KXHIGHTHOU: [29.98, -95.34], KXHIGHTSEA: [47.45, -122.31],
  KXHIGHTLV: [36.08, -115.15], KXHIGHTPHX: [33.43, -112.01], KXHIGHTDC: [38.85, -77.04],
  KXHIGHTSFO: [37.62, -122.38], KXHIGHTMIN: [44.88, -93.22], KXHIGHTNOLA: [29.99, -90.26]
};
const HEADERS = { 'User-Agent': 'KashEdge (tarpon apps llc)', accept: 'application/geo+json' };
const gridCache = {}, fcCache = {};

async function getJson(url) {
  const r = await fetch(url, { headers: HEADERS });
  if (!r.ok) throw new Error('NWS ' + r.status);
  return r.json();
}

// Forecast highs keyed by YYYY-MM-DD for a series; cached 30 min.
async function forecastFor(series) {
  const ll = CITIES[series];
  if (!ll) return null;
  const c = fcCache[series];
  if (c && Date.now() - c.at < 30 * 60 * 1000) return c.days;
  if (!gridCache[series]) gridCache[series] = (await getJson(`https://api.weather.gov/points/${ll[0]},${ll[1]}`)).properties.forecast;
  const periods = (await getJson(gridCache[series])).properties.periods || [];
  const days = {};
  for (const p of periods) if (p.isDaytime) days[p.startTime.slice(0, 10)] = p.temperatureUnit === 'C' ? p.temperature * 9 / 5 + 32 : p.temperature;
  fcCache[series] = { at: Date.now(), days };
  return days;
}

// Event ticker like KXHIGHNY-26DEC07 -> 2026-12-07
function dateFromEvent(et) {
  const m = String(et).match(/-(\d{2})([A-Z]{3})(\d{2})/);
  if (!m) return null;
  const mon = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'].indexOf(m[2]);
  return mon < 0 ? null : `20${m[1]}-${String(mon + 1).padStart(2, '0')}-${m[3]}`;
}

async function attachForecasts(markets) {
  const series = [...new Set(markets.filter(m => CITIES[m.series]).map(m => m.series))];
  const byS = {};
  for (const s of series) { try { byS[s] = await forecastFor(s); } catch {} }
  for (const m of markets) {
    const d = byS[m.series]?.[dateFromEvent(m.event_ticker)];
    if (d !== undefined) m.forecastHigh = d;
  }
}

module.exports = { attachForecasts, dateFromEvent, CITIES };
