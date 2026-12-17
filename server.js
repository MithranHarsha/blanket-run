// Blanket Run – backend (Express + SQLite)
// The claim step is one conditional UPDATE, the same idea as a DynamoDB
// conditional write (ConditionExpression: status = AVAILABLE).
const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'blanketrun.db');
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS shelters(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, urgent INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS needs(
  shelter_id INTEGER NOT NULL REFERENCES shelters(id), type TEXT NOT NULL,
  qty INTEGER NOT NULL, original INTEGER NOT NULL, PRIMARY KEY(shelter_id,type));
CREATE TABLE IF NOT EXISTS bundles(
  id INTEGER PRIMARY KEY AUTOINCREMENT, point TEXT NOT NULL, type TEXT NOT NULL,
  qty INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'AVAILABLE',
  claimed_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS runs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, bundle_id INTEGER NOT NULL REFERENCES bundles(id),
  volunteer TEXT NOT NULL, shelter_id INTEGER REFERENCES shelters(id),
  status TEXT NOT NULL DEFAULT 'ACTIVE', alert TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS activity(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL, msg TEXT NOT NULL);
`);

const TYPES = ['blankets', 'jackets'];
const note = (kind, msg) => db.prepare('INSERT INTO activity(kind,msg) VALUES(?,?)').run(kind, msg);

function seed() {
  const s = db.prepare('INSERT INTO shelters(name,urgent) VALUES(?,?)');
  const n = db.prepare('INSERT INTO needs(shelter_id,type,qty,original) VALUES(?,?,?,?)');
  [['Night Shelter', 1, 20, 5], ['Rain Basera', 0, 10, 12], ["Children's Home", 0, 0, 10]].forEach(([name, u, b, j]) => {
    const id = s.run(name, u).lastInsertRowid;
    n.run(id, 'blankets', b, b); n.run(id, 'jackets', j, j);
  });
  const b = db.prepare('INSERT INTO bundles(point,type,qty) VALUES(?,?,?)');
  [['School Gate', 'blankets', 15], ['School Gate', 'jackets', 6], ['Shiv Mandir', 'blankets', 8],
   ['Shiv Mandir', 'jackets', 10], ['Corner Kirana', 'blankets', 12]].forEach(r => b.run(...r));
  note('info', 'Demo data loaded');
}
if (!db.prepare('SELECT COUNT(*) c FROM shelters').get().c) seed();

// ---------- helpers ----------
const activeRuns = () => db.prepare(`SELECT r.*, b.type, b.qty, b.point FROM runs r
  JOIN bundles b ON b.id=r.bundle_id WHERE r.status='ACTIVE' ORDER BY r.id`).all();

function reserved(shelterId, type, exceptRunId = 0) {
  return db.prepare(`SELECT COALESCE(SUM(b.qty),0) q FROM runs r JOIN bundles b ON b.id=r.bundle_id
    WHERE r.status='ACTIVE' AND r.shelter_id=? AND b.type=? AND r.id<>?`).get(shelterId, type, exceptRunId).q;
}
function remaining(shelterId, type, exceptRunId = 0) {
  const n = db.prepare('SELECT qty FROM needs WHERE shelter_id=? AND type=?').get(shelterId, type);
  return (n ? n.qty : 0) - reserved(shelterId, type, exceptRunId);
}
function suggest(type, skipShelterId = 0, exceptRunId = 0) {
  let best = null, bestRem = 0;
  for (const s of db.prepare('SELECT * FROM shelters ORDER BY urgent DESC, id').all()) {
    if (s.id === skipShelterId) continue;
    const r = remaining(s.id, type, exceptRunId);
    if (r > bestRem) { best = s; bestRem = r; }
  }
  return best;
}
const shelterName = id => (db.prepare('SELECT name FROM shelters WHERE id=?').get(id) || {}).name;

// After any change, make sure every active run still goes somewhere useful.
function recheck() {
  const used = {}; // shelter|type -> qty already counted by earlier runs
  for (const r of activeRuns()) {
    if (r.shelter_id == null) {
      const alt = suggest(r.type, 0, r.id);
      if (alt) { db.prepare('UPDATE runs SET shelter_id=?, alert=NULL WHERE id=?').run(alt.id, r.id); r.shelter_id = alt.id; }
      else continue;
    }
    const key = r.shelter_id + '|' + r.type;
    const need = db.prepare('SELECT qty FROM needs WHERE shelter_id=? AND type=?').get(r.shelter_id, r.type).qty;
    const before = used[key] || 0;
    used[key] = before + r.qty;
    if (need - before <= 0) {
      if (!r.alert) {
        const alt = suggest(r.type, r.shelter_id, r.id);
        db.prepare('UPDATE runs SET alert=? WHERE id=?').run(JSON.stringify({ from: shelterName(r.shelter_id), alt: alt ? alt.id : null }), r.id);
        note('alert', `${r.volunteer} alerted: ${shelterName(r.shelter_id)} no longer needs ${r.type}`);
      }
    } else if (r.alert) {
      db.prepare('UPDATE runs SET alert=NULL WHERE id=?').run(r.id);
    }
  }
}

function snapshot() {
  const shelters = db.prepare('SELECT * FROM shelters ORDER BY urgent DESC, id').all().map(s => ({
    id: s.id, name: s.name, urgent: !!s.urgent,
    needs: Object.fromEntries(TYPES.map(t => {
      const n = db.prepare('SELECT qty, original FROM needs WHERE shelter_id=? AND type=?').get(s.id, t) || { qty: 0, original: 0 };
      return [t, { qty: n.qty, original: n.original, onTheWay: reserved(s.id, t) }];
    }))
  }));
  const runs = activeRuns().map(r => ({
    id: r.id, bundleId: r.bundle_id, volunteer: r.volunteer, shelterId: r.shelter_id,
    shelterName: r.shelter_id ? shelterName(r.shelter_id) : null, type: r.type, qty: r.qty, point: r.point,
    alert: r.alert ? { ...JSON.parse(r.alert), altName: JSON.parse(r.alert).alt ? shelterName(JSON.parse(r.alert).alt) : null } : null
  }));
  return {
    bundles: db.prepare("SELECT * FROM bundles WHERE status<>'DELIVERED' ORDER BY id").all(),
    delivered: db.prepare("SELECT COALESCE(SUM(qty),0) q, COUNT(*) n FROM bundles WHERE status='DELIVERED'").get(),
    shelters, runs,
    activity: db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT 25').all()
  };
}

// ---------- live updates (Server-Sent Events) ----------
const clients = new Set();
function broadcast() { for (const res of clients) res.write('event: change\ndata: {}\n\n'); }

// ---------- API ----------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const fail = (res, code, status, error) => { res.status(status).json({ code, error }); }; // returns undefined on purpose
const cleanName = v => String(v || '').trim().slice(0, 24);
const mutate = fn => (req, res) => {
  try {
    const out = db.transaction(() => fn(req, res))();
    if (out !== undefined) { recheckAndSend(res, out); }
  } catch (e) { console.error(e); fail(res, 'SERVER', 500, 'Something went wrong'); }
};
function recheckAndSend(res, out) {
  db.transaction(recheck)();
  broadcast();
  res.json(out === true ? { ok: true } : out);
}

app.get('/api/state', (_req, res) => res.json(snapshot()));
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders(); res.write('retry: 2000\n\n');
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); });
});

// Coordinator: log a donation bundle at a collection point
app.post('/api/bundles', mutate((req, res) => {
  const { point, type } = req.body, qty = parseInt(req.body.qty, 10);
  if (!String(point || '').trim() || !TYPES.includes(type) || !(qty > 0 && qty <= 500)) return fail(res, 'BAD_INPUT', 400, 'Give a place, a type and a quantity from 1 to 500.');
  const info = db.prepare('INSERT INTO bundles(point,type,qty) VALUES(?,?,?)').run(String(point).trim().slice(0, 40), type, qty);
  note('info', `New bundle #${info.lastInsertRowid}: ${qty} ${type} at ${String(point).trim()}`);
  return { id: info.lastInsertRowid };
}));

// Volunteer: claim a bundle. The WHERE clause is the whole trick: only one caller can flip AVAILABLE -> CLAIMED.
app.post('/api/bundles/:id/claim', mutate((req, res) => {
  const v = cleanName(req.body.volunteer), id = +req.params.id;
  if (!v) return fail(res, 'BAD_INPUT', 400, 'Enter your name first.');
  if (db.prepare("SELECT 1 FROM runs WHERE volunteer=? AND status='ACTIVE'").get(v))
    return fail(res, 'HAS_ACTIVE_RUN', 409, 'Finish your current run before taking another.');
  const won = db.prepare("UPDATE bundles SET status='CLAIMED', claimed_by=? WHERE id=? AND status='AVAILABLE'").run(v, id);
  if (won.changes === 0) {
    const b = db.prepare('SELECT claimed_by, status FROM bundles WHERE id=?').get(id);
    if (!b) return fail(res, 'NOT_FOUND', 404, 'That bundle no longer exists.');
    note('reject', `${v} tried to claim #${id} but it was already ${b.status.toLowerCase()}${b.claimed_by ? ' by ' + b.claimed_by : ''}`);
    broadcast();
    return fail(res, 'ALREADY_CLAIMED', 409, `Too late. ${b.claimed_by || 'Someone'} claimed it first.`);
  }
  const b = db.prepare('SELECT * FROM bundles WHERE id=?').get(id);
  const dest = suggest(b.type);
  const run = db.prepare('INSERT INTO runs(bundle_id,volunteer,shelter_id) VALUES(?,?,?)').run(id, v, dest ? dest.id : null);
  note('ok', `${v} claimed #${id} (${b.qty} ${b.type}) → ${dest ? dest.name : 'no shelter needs this yet'}`);
  return { runId: run.lastInsertRowid };
}));

function ownRun(req, res) {
  const run = db.prepare("SELECT * FROM runs WHERE id=? AND status='ACTIVE'").get(+req.params.id);
  if (!run) { fail(res, 'NOT_FOUND', 404, 'That run is not active.'); return null; }
  if (run.volunteer !== cleanName(req.body.volunteer)) { fail(res, 'FORBIDDEN', 403, 'This run belongs to another volunteer.'); return null; }
  return run;
}

app.post('/api/runs/:id/deliver', mutate((req, res) => {
  const run = ownRun(req, res); if (!run) return;
  if (!run.shelter_id) return fail(res, 'NO_DEST', 409, 'No shelter needs this yet. Return it to the pool or wait.');
  const b = db.prepare('SELECT * FROM bundles WHERE id=?').get(run.bundle_id);
  db.prepare('UPDATE needs SET qty=MAX(0,qty-?) WHERE shelter_id=? AND type=?').run(b.qty, run.shelter_id, b.type);
  db.prepare("UPDATE bundles SET status='DELIVERED' WHERE id=?").run(b.id);
  db.prepare("UPDATE runs SET status='DONE', alert=NULL WHERE id=?").run(run.id);
  note('ok', `${run.volunteer} delivered ${b.qty} ${b.type} to ${shelterName(run.shelter_id)}`);
  return true;
}));

app.post('/api/runs/:id/reroute', mutate((req, res) => {
  const run = ownRun(req, res); if (!run) return;
  const b = db.prepare('SELECT * FROM bundles WHERE id=?').get(run.bundle_id);
  const alt = suggest(b.type, run.shelter_id, run.id);
  if (!alt) return fail(res, 'NO_ALT', 409, 'No other shelter needs this right now.');
  db.prepare('UPDATE runs SET shelter_id=?, alert=NULL WHERE id=?').run(alt.id, run.id);
  note('info', `${run.volunteer} re-routed to ${alt.name}`);
  return true;
}));

app.post('/api/runs/:id/release', mutate((req, res) => {
  const run = ownRun(req, res); if (!run) return;
  db.prepare("UPDATE runs SET status='CANCELLED', alert=NULL WHERE id=?").run(run.id);
  db.prepare("UPDATE bundles SET status='AVAILABLE', claimed_by=NULL WHERE id=?").run(run.bundle_id);
  note('info', `${run.volunteer} returned bundle #${run.bundle_id} to the pool`);
  return true;
}));

// Coordinator: change what a shelter needs
app.put('/api/shelters/:id/needs', mutate((req, res) => {
  const { type } = req.body, qty = parseInt(req.body.qty, 10), id = +req.params.id;
  if (!TYPES.includes(type) || !(qty >= 0 && qty <= 1000)) return fail(res, 'BAD_INPUT', 400, 'Pick a type and a quantity of 0 or more.');
  if (!db.prepare('SELECT 1 FROM shelters WHERE id=?').get(id)) return fail(res, 'NOT_FOUND', 404, 'No such shelter.');
  db.prepare('UPDATE needs SET qty=?, original=MAX(original,?) WHERE shelter_id=? AND type=?').run(qty, qty, id, type);
  note('info', `Coordinator set ${shelterName(id)} ${type} need to ${qty}`);
  return true;
}));

app.post('/api/shelters', mutate((req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40);
  const b = parseInt(req.body.blankets, 10) || 0, j = parseInt(req.body.jackets, 10) || 0;
  if (!name) return fail(res, 'BAD_INPUT', 400, 'Give the shelter a name.');
  const id = db.prepare('INSERT INTO shelters(name,urgent) VALUES(?,?)').run(name, req.body.urgent ? 1 : 0).lastInsertRowid;
  db.prepare('INSERT INTO needs VALUES(?,?,?,?)').run(id, 'blankets', b, b);
  db.prepare('INSERT INTO needs VALUES(?,?,?,?)').run(id, 'jackets', j, j);
  note('info', `Shelter added: ${name}`);
  return { id };
}));

app.post('/api/reset', (_req, res) => {
  db.transaction(() => { ['activity', 'runs', 'bundles', 'needs', 'shelters'].forEach(t => db.exec(`DELETE FROM ${t}`)); db.exec("DELETE FROM sqlite_sequence"); seed(); })();
  broadcast(); res.json({ ok: true });
});

if (require.main === module) app.listen(PORT, () => console.log(`Blanket Run on http://localhost:${PORT}`));
module.exports = app;
