#!/usr/bin/env node
// Race test against the deployed API: N volunteers claim the same bundle at the same moment.
// DynamoDB's conditional write should let exactly one through; everyone else gets 409 ALREADY_CLAIMED.
// Afterwards the winner releases the run, so the bundle is waiting for pickup again.
//
//   node race.mjs                      # URL from cdk-outputs.json (written by `npm run deploy`)
//   node race.mjs --url https://... --bundle 3 --count 50
//   API_URL=https://... node race.mjs
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({ options: { url: { type: 'string' }, bundle: { type: 'string' }, count: { type: 'string' } } });
const count = Math.min(500, Math.max(2, Number(args.count) || 50));

function apiUrl() {
  const fromOutputs = () => {
    try { return JSON.parse(readFileSync(new URL('./cdk-outputs.json', import.meta.url), 'utf8')).BlanketRun.ApiUrl; } catch { return null; }
  };
  const url = args.url || process.env.API_URL || fromOutputs();
  if (!url) {
    console.error('No API URL. Deploy with `npm run deploy` (writes cdk-outputs.json), or pass --url https://<id>.execute-api.<region>.amazonaws.com/');
    process.exit(2);
  }
  return url.replace(/\/+$/, '');
}
const API = apiUrl();

// Throttled or unavailable requests (429 from the stage limit, 5xx when Lambda is at its account's
// concurrency limit) are sent again until each volunteer gets a real answer. Every retry is counted.
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
async function call(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(API + path, {
        method, signal: AbortSignal.timeout(20000),
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!RETRYABLE.has(res.status) || attempt >= 8) return { status: res.status, data, retries: attempt };
    } catch (e) {
      if (attempt >= 8) return { status: 0, data: { error: e.message }, retries: attempt };
    }
    await new Promise(r => setTimeout(r, Math.min(2000, 100 * 2 ** attempt) * (0.5 + Math.random())));
  }
}
async function getState() {
  const r = await call('GET', '/state');
  if (r.status !== 200) { console.error(`GET /state answered ${r.status}:`, r.data); process.exit(2); }
  return r.data;
}
const isRacer = name => /^Racer \d+$/.test(name || '');
const claimedBy = b => b?.claimedBy ?? b?.claimed_by ?? null;
const release = run => call('POST', `/runs/${run.id}/release`, { volunteer: run.volunteer });

console.log(`Blanket Run race test against ${API}`);
let st = await getState();
// Runs left by an interrupted race would block those racers (one active run per volunteer): return them first.
const leftovers = st.runs.filter(r => isRacer(r.volunteer));
if (leftovers.length) {
  await Promise.all(leftovers.map(release));
  console.log(`Returned ${leftovers.length} bundle(s) left claimed by an earlier race.`);
  st = await getState();
}
const bundle = args.bundle ? st.bundles.find(b => b.id === Number(args.bundle)) : st.bundles.find(b => b.status === 'AVAILABLE');
if (!bundle) {
  console.error(args.bundle ? `No bundle #${args.bundle}.`
    : st.bundles.length ? 'No bundle is AVAILABLE to race for.' : 'The bundles table is empty. The stack loads the demo data when it is first deployed; `npm start` at the repo root does too.');
  process.exit(2);
}
if (bundle.status !== 'AVAILABLE') {
  console.error(`Bundle #${bundle.id} is ${bundle.status}${claimedBy(bundle) ? ' by ' + claimedBy(bundle) : ''}; pick an AVAILABLE one with --bundle.`);
  process.exit(2);
}
console.log(`Bundle #${bundle.id}: ${bundle.qty} ${bundle.type} at ${bundle.point}`);
console.log(`Sending ${count} claims at once...\n`);

const names = Array.from({ length: count }, (_, i) => 'Racer ' + String(i + 1).padStart(2, '0'));
for (let i = names.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [names[i], names[j]] = [names[j], names[i]]; }
const t0 = performance.now();
const results = await Promise.all(names.map(async volunteer => ({ volunteer, ...(await call('POST', `/bundles/${bundle.id}/claim`, { volunteer })) })));
const ms = Math.round(performance.now() - t0);

const winners = results.filter(r => r.status === 200);
const rejected = results.filter(r => r.status === 409 && r.data.code === 'ALREADY_CLAIMED');
const other = results.filter(r => !winners.includes(r) && !rejected.includes(r));
const retried = results.filter(r => r.retries > 0);

console.log(`  Winner:    ${winners.length}${winners.length ? '  (' + winners.map(w => w.volunteer).join(', ') + ')' : ''}`);
console.log(`  Rejected:  ${rejected.length}  (409 ALREADY_CLAIMED${rejected[0] ? ': "' + rejected[0].data.error + '"' : ''})`);
if (other.length) {
  const byStatus = {};
  other.forEach(r => { const k = r.status + ' ' + (r.data.code || r.data.message || r.data.error || ''); byStatus[k] = (byStatus[k] || 0) + 1; });
  console.log(`  Other:     ${other.length}  ${JSON.stringify(byStatus)}`);
}
console.log(`  ${count} claims settled in ${ms} ms.`);
if (retried.length) {
  const total = results.reduce((n, r) => n + r.retries, 0);
  console.log(`  ${retried.length} claims were throttled (429/5xx) and re-sent (${total} retries).`);
  console.log('  New AWS accounts often allow only 10 Lambda functions to run at once; every re-sent claim still had to win the conditional write.');
}

st = await getState();
const after = st.bundles.find(b => b.id === bundle.id);
const runs = st.runs.filter(r => r.bundleId === bundle.id);
console.log(`\nDynamoDB now says bundle #${bundle.id} is ${after?.status}${claimedBy(after) ? ' by ' + claimedBy(after) : ''}, with ${runs.length} active run${runs.length === 1 ? '' : 's'}.`);
const ok = winners.length === 1 && rejected.length === count - 1 && after?.status === 'CLAIMED'
  && claimedBy(after) === winners[0].volunteer && runs.length === 1 && runs[0].volunteer === winners[0].volunteer;
console.log(ok ? `PASS: exactly 1 winner, ${count - 1} rejected. No double claim.` : 'FAIL: the race did not end with exactly one winner, one run and everyone else rejected.');

// Reset: every racer's run is returned, so the bundle is AVAILABLE again.
for (const run of runs.filter(r => isRacer(r.volunteer))) {
  const r = await release(run);
  console.log(r.status === 200
    ? `Reset: ${run.volunteer} released run #${run.id}; bundle #${bundle.id} is AVAILABLE again.`
    : `Reset failed (${r.status} ${r.data.code || ''}). Run \`node race.mjs\` again: it returns leftover racer runs before starting.`);
}
process.exit(ok ? 0 : 1);
