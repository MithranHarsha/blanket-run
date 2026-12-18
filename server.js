// Blanket Run – backend (Express + DynamoDB)
// Data lives in DynamoDB (store.js, tables in tables.js). A claim is one transaction whose bundle update
// carries ConditionExpression "status = AVAILABLE", so only one volunteer can win a bundle.
const express = require('express');
const path = require('path');
const store = require('./store');
const { tableName } = require('./tables');

const PORT = process.env.PORT || 3000;

// ---------- weather: on a cold night, shelters that still need things are flagged ----------
// Routing is not changed: suggest() ranks by remaining need, and every shelter it could pick
// still needs something, so the flag is for people (tags, list order, alerts), not the ranking.
const WEATHER = {
  place: process.env.WEATHER_PLACE || 'Delhi',
  lat: Number(process.env.WEATHER_LAT || 28.61),
  lon: Number(process.env.WEATHER_LON || 77.21),
  coldC: Number(process.env.COLD_NIGHT_C || 8),       // a low at or below this is a cold night
};
const weather = { lowC: null, checkedAt: null, error: null, simulatedLowC: null };
const lowTonight = () => weather.simulatedLowC ?? weather.lowC;
const isColdNight = () => lowTonight() != null && lowTonight() <= WEATHER.coldC;
const fmtC = c => `${Math.round(c)}°C`;
const stillNeeds = s => store.TYPES.some(t => s.needs[t].qty > 0);

// Lowest temperature over the next 24 hours from Open-Meteo (free, no key, worldwide).
async function checkWeather() {
  const before = isColdNight();
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${WEATHER.lat}&longitude=${WEATHER.lon}` +
      '&hourly=temperature_2m&timeformat=unixtime&forecast_days=2';
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const { hourly } = await r.json();
    const now = Date.now() / 1000;
    const temps = hourly.time.map((t, i) => [t, hourly.temperature_2m[i]])
      .filter(([t, c]) => t >= now - 3600 && t <= now + 24 * 3600 && c != null).map(([, c]) => c);
    if (!temps.length) throw new Error('no hourly temperatures in the forecast');
    weather.lowC = Math.round(Math.min(...temps) * 10) / 10;
    weather.error = null;
  } catch (e) {
    console.error('weather:', e.message);
    weather.error = 'Could not reach the forecast service. Showing the last known forecast.';
  }
  weather.checkedAt = new Date().toISOString();
  await weatherChanged(before);
}

async function weatherChanged(wasCold) {
  const cold = isColdNight();
  if (cold !== wasCold) {
    if (cold) {
      const names = (await store.shelters()).filter(stillNeeds).map(s => s.name);
      await store.note('alert', `Cold night ahead: ${fmtC(lowTonight())} in ${WEATHER.place}. ` +
        (names.length ? `${names.join(', ')} still ${names.length === 1 ? 'needs' : 'need'} blankets or jackets` : 'Every shelter is covered'));
    } else {
      await store.note('info', `Cold-night alert over: the low in ${WEATHER.place} is ${fmtC(lowTonight())}`);
    }
  }
  broadcast();
}

// The store's snapshot plus what only this server knows: the weather and the cold-night flags.
async function state() {
  const snap = await store.snapshot();
  const cold = isColdNight();
  snap.shelters = snap.shelters
    .map(s => ({ ...s, coldUrgent: cold && stillNeeds(s) }))
    .sort((a, b) => b.urgent - a.urgent || b.coldUrgent - a.coldUrgent || a.id - b.id);
  snap.weather = {
    place: WEATHER.place, coldC: WEATHER.coldC, lowC: lowTonight(), forecastLowC: weather.lowC,
    simulated: weather.simulatedLowC != null, cold, checkedAt: weather.checkedAt, error: weather.error,
  };
  return snap;
}

// ---------- live updates (Server-Sent Events) ----------
const clients = new Set();
function broadcast() { for (const res of clients) res.write('event: change\ndata: {}\n\n'); }

// ---------- API ----------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const sendError = (res, e) => {
  if (e instanceof store.AppError) {
    if (e.broadcast) broadcast();
    return res.status(e.status).json({ code: e.code, error: e.message });
  }
  console.error(e);
  res.status(500).json({ code: 'SERVER', error: 'Something went wrong' });
};
// Every change: do it, re-check active runs, tell every screen, answer.
const mutate = fn => async (req, res) => {
  try {
    const out = await fn(req);
    await store.recheck();
    broadcast();
    res.json(out === undefined ? { ok: true } : out);
  } catch (e) { sendError(res, e); }
};

app.get('/api/state', async (_req, res) => {
  try { res.json(await state()); } catch (e) { sendError(res, e); }
});
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write('retry: 2000\n\n');
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); });
});

// Coordinator: log a donation bundle at a collection point
app.post('/api/bundles', mutate(req => store.addBundle(req.body)));
// Volunteer: claim a bundle. Only one caller can flip it from AVAILABLE to CLAIMED.
app.post('/api/bundles/:id/claim', mutate(req => store.claim(req.params.id, req.body.volunteer)));
// Volunteer: finish, change course, or give back their own run
app.post('/api/runs/:id/deliver', mutate(req => store.deliver(req.params.id, req.body.volunteer)));
app.post('/api/runs/:id/reroute', mutate(req => store.reroute(req.params.id, req.body.volunteer)));
app.post('/api/runs/:id/release', mutate(req => store.release(req.params.id, req.body.volunteer)));
// Coordinator: change what a shelter needs, or add a shelter
app.put('/api/shelters/:id/needs', mutate(req => store.setNeed(req.params.id, req.body.type, req.body.qty)));
app.post('/api/shelters', mutate(req => store.addShelter(req.body)));

// Coordinator: refresh the forecast now, or simulate a night's low for a demo (lowC: null stops it)
app.post('/api/weather/check', async (_req, res) => {
  try { await checkWeather(); res.json({ ok: true }); } catch (e) { sendError(res, e); }
});
app.post('/api/weather/simulate', async (req, res) => {
  const v = req.body.lowC, n = Number(v);
  if (v != null && (v === '' || !Number.isFinite(n) || n < -40 || n > 50))
    return res.status(400).json({ code: 'BAD_INPUT', error: 'Give a temperature from -40 to 50 °C, or null to stop simulating.' });
  try {
    const before = isColdNight();
    weather.simulatedLowC = v == null ? null : n;
    await store.note('info', v == null ? 'Stopped simulating the weather' : `Simulating a ${fmtC(n)} night for a demo`);
    await weatherChanged(before);
    res.json({ ok: true });
  } catch (e) { sendError(res, e); }
});

app.post('/api/reset', async (_req, res) => {
  try { await store.reset(); broadcast(); res.json({ ok: true }); } catch (e) { sendError(res, e); }
});

// Plain-language reasons the app cannot reach its tables, for the startup message.
function explain(e) {
  if (e.name === 'ResourceNotFoundException')
    return `DynamoDB table ${tableName('shelters')} was not found in ${store.region()}. Deploy the tables (see infra/) or set TABLE_PREFIX and AWS_REGION.`;
  if (e.name === 'CredentialsProviderError' || /credential/i.test(e.message))
    return 'No AWS credentials found. Sign in (for example `aws sso login --profile <name>`) and set AWS_PROFILE.';
  if (e.name === 'UnrecognizedClientException' || e.name === 'ExpiredTokenException')
    return 'The AWS credentials were rejected or have expired. Sign in again.';
  return e.message;
}

async function start() {
  await store.seedIfEmpty();
  app.listen(PORT, () => console.log(`Blanket Run on http://localhost:${PORT} (DynamoDB ${tableName('*')} in ${store.region()})`));
  if (process.env.WEATHER !== 'off') { checkWeather(); setInterval(checkWeather, 30 * 60 * 1000); }
}
if (require.main === module) start().catch(e => { console.error('Blanket Run could not start:', explain(e)); process.exit(1); });
module.exports = app;
