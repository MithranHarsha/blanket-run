// Tests the Lambda handlers' HTTP mapping with a fake store that follows store.js's contract
// (AppError {code, status, message}; claim -> {runId}). store.js has its own tests at the repo root;
// race.mjs checks the real thing against AWS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHandlers } from '../lambda/api.mjs';

const appError = (code, status, message) => Object.assign(new Error(message), { code, status });
const cleanName = v => String(v || '').trim().slice(0, 24);

function fakeStore() {
  const s = {
    bundles: [{ id: 1, point: 'School Gate', type: 'blankets', qty: 15, status: 'AVAILABLE', claimed_by: null }],
    runs: [], calls: [], seeded: 0,
    async snapshot() { return { bundles: s.bundles, runs: s.runs, shelters: [] }; },
    async recheck() { s.calls.push(['recheck']); },
    async seedIfEmpty() { s.seeded++; },
    async claim(bundleId, volunteer) {
      s.calls.push(['claim', bundleId, volunteer]);
      const v = cleanName(volunteer), id = Number(bundleId);
      if (!v) throw appError('BAD_INPUT', 400, 'Enter your name first.');
      await new Promise(r => setImmediate(r));
      const b = s.bundles.find(x => x.id === id);
      if (!b) throw appError('NOT_FOUND', 404, 'That bundle no longer exists.');
      if (s.runs.some(r => r.volunteer === v)) throw appError('HAS_ACTIVE_RUN', 409, 'Finish your current run before taking another.');
      if (b.status !== 'AVAILABLE') throw appError('ALREADY_CLAIMED', 409, `Too late. ${b.claimed_by} claimed it first.`);
      Object.assign(b, { status: 'CLAIMED', claimed_by: v });
      s.runs.push({ id: 7, bundleId: id, volunteer: v });
      return { runId: 7 };
    },
    async release(runId, volunteer) {
      s.calls.push(['release', runId, volunteer]);
      const r = s.runs.find(x => x.id === Number(runId));
      if (!r) throw appError('NOT_FOUND', 404, 'That run is not active.');
      if (r.volunteer !== cleanName(volunteer)) throw appError('FORBIDDEN', 403, 'This run belongs to another volunteer.');
      s.runs = s.runs.filter(x => x !== r);
      Object.assign(s.bundles[0], { status: 'AVAILABLE', claimed_by: null });
    },
  };
  return s;
}
const setup = () => { const s = fakeStore(); return { s, h: makeHandlers(async () => s) }; };
const post = (id, body, raw) => ({ pathParameters: { id: String(id) }, body: raw ?? JSON.stringify(body) });
const parse = res => ({ status: res.statusCode, body: JSON.parse(res.body) });
const quiet = async fn => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

test('GET /bundles returns the snapshot bundles; GET /state the whole snapshot', async () => {
  const { h } = setup();
  assert.deepEqual(parse(await h.list({})), { status: 200, body: { bundles: [{ id: 1, point: 'School Gate', type: 'blankets', qty: 15, status: 'AVAILABLE', claimed_by: null }] } });
  assert.deepEqual(Object.keys(parse(await h.state({})).body), ['bundles', 'runs', 'shelters']);
});

test('claim hands the raw path id and name to the store, re-checks runs, and returns {runId}', async () => {
  const { h, s } = setup();
  assert.deepEqual(parse(await h.claim(post(1, { volunteer: '  Asha  ' }))), { status: 200, body: { runId: 7 } });
  assert.deepEqual(s.calls, [['claim', '1', '  Asha  '], ['recheck']]);
});

test('a lost race is 409 ALREADY_CLAIMED with the store message, the same shape as the local API', async () => {
  const { h } = setup();
  await h.claim(post(1, { volunteer: 'Asha' }));
  assert.deepEqual(parse(await h.claim(post(1, { volunteer: 'Ravi' }))), { status: 409, body: { code: 'ALREADY_CLAIMED', error: 'Too late. Asha claimed it first.' } });
});

test('50 simultaneous claims: one 200, forty-nine 409', async () => {
  const { h } = setup();
  const res = await Promise.all(Array.from({ length: 50 }, (_, i) => h.claim(post(1, { volunteer: 'Racer ' + (i + 1) }))));
  assert.equal(res.filter(r => r.statusCode === 200).length, 1);
  assert.equal(res.filter(r => r.statusCode === 409 && JSON.parse(r.body).code === 'ALREADY_CLAIMED').length, 49);
});

test('store errors pass through with their status; a bad JSON body is 400 before the store is called', async () => {
  const { h, s } = setup();
  assert.deepEqual(parse(await h.claim(post(1, { volunteer: '   ' }))).body, { code: 'BAD_INPUT', error: 'Enter your name first.' });
  assert.equal(parse(await h.claim(post(99, { volunteer: 'Asha' }))).status, 404);
  const calls = s.calls.length;
  assert.deepEqual(parse(await h.claim(post(1, null, '{not json'))).body.code, 'BAD_INPUT');
  assert.equal(s.calls.length, calls);
  const b64 = { pathParameters: { id: '1' }, isBase64Encoded: true, body: Buffer.from(JSON.stringify({ volunteer: 'Asha' })).toString('base64') };
  assert.equal(parse(await h.claim(b64)).status, 200);
  // BUSY is a 503 the store raises on purpose; it keeps its status so clients retry.
  const busy = makeHandlers(async () => ({ claim: async () => { throw appError('BUSY', 503, 'Many people are claiming at once. Try again.'); } }));
  assert.deepEqual(parse(await busy.claim(post(1, { volunteer: 'Asha' }))), { status: 503, body: { code: 'BUSY', error: 'Many people are claiming at once. Try again.' } });
});

test('release: only the run owner; afterwards the bundle can be claimed again', async () => {
  const { h } = setup();
  await h.claim(post(1, { volunteer: 'Asha' }));
  assert.deepEqual(parse(await h.release(post(7, { volunteer: 'Ravi' }))), { status: 403, body: { code: 'FORBIDDEN', error: 'This run belongs to another volunteer.' } });
  assert.deepEqual(parse(await h.release(post(7, { volunteer: 'Asha' }))), { status: 200, body: { ok: true } });
  assert.equal(parse(await h.release(post(7, { volunteer: 'Asha' }))).status, 404);
  assert.equal(parse(await h.claim(post(1, { volunteer: 'Ravi' }))).status, 200);
});

test('unexpected errors become 500 SERVER without leaking details', async () => {
  const h = makeHandlers(async () => ({ snapshot: async () => { throw Object.assign(new Error('AccessDeniedException: arn:aws:dynamodb:...'), { code: 'AccessDenied' }); } }));
  assert.deepEqual(await quiet(async () => parse(await h.list({}))), { status: 500, body: { code: 'SERVER', error: 'Something went wrong' } });
});

test('the seed custom resource seeds on Create and Update, and does nothing on Delete', async () => {
  const { h, s } = setup();
  assert.deepEqual(await h.seed({ RequestType: 'Create' }), { PhysicalResourceId: 'blanket-run-demo-data' });
  await h.seed({ RequestType: 'Update' });
  await h.seed({ RequestType: 'Delete' });
  assert.equal(s.seeded, 2);
});
