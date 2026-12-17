// Run: npm test   (uses a throwaway database)
process.env.DB_FILE = require('path').join(require('os').tmpdir(), `br-test-${Date.now()}.db`);
const assert = require('assert');
const app = require('./server');

(async () => {
  const srv = app.listen(0);
  const base = `http://localhost:${srv.address().port}/api`;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const state = async () => (await call('GET', '/state')).body;

  // 1. Twenty volunteers hit Claim on bundle 1 at once: exactly one wins.
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => call('POST', '/bundles/1/claim', { volunteer: 'V' + i })));
  const wins = results.filter(r => r.status === 200), losses = results.filter(r => r.status === 409);
  assert.strictEqual(wins.length, 1, 'exactly one claim should win');
  assert.strictEqual(losses.length, 19);
  assert(losses.every(r => r.body.code === 'ALREADY_CLAIMED'));
  console.log('ok  20 simultaneous claims -> 1 winner, 19 rejected');

  // 2. Winner got a destination (Night Shelter needs blankets).
  let s = await state();
  const run = s.runs[0];
  assert.strictEqual(run.shelterName, 'Night Shelter');
  console.log('ok  winner routed to', run.shelterName);

  // 3. Someone else cannot deliver the winner's run.
  const bad = await call('POST', `/runs/${run.id}/deliver`, { volunteer: 'intruder' });
  assert.strictEqual(bad.status, 403);
  console.log('ok  other volunteers cannot touch the run');

  // 4. A volunteer with an active run cannot claim a second bundle.
  const second = await call('POST', '/bundles/2/claim', { volunteer: run.volunteer });
  assert.strictEqual(second.status, 409);
  assert.strictEqual(second.body.code, 'HAS_ACTIVE_RUN');
  console.log('ok  one active run per volunteer');

  // 5. Shelter no longer needs blankets -> volunteer is alerted with an alternative.
  await call('PUT', '/shelters/1/needs', { type: 'blankets', qty: 0 });
  s = await state();
  assert(s.runs[0].alert, 'run should be alerted');
  assert.strictEqual(s.runs[0].alert.altName, 'Rain Basera');
  console.log('ok  need dropped to 0 -> alert, suggests', s.runs[0].alert.altName);

  // 6. Re-route, then deliver; need goes down and alert clears.
  assert.strictEqual((await call('POST', `/runs/${run.id}/reroute`, { volunteer: run.volunteer })).status, 200);
  assert.strictEqual((await call('POST', `/runs/${run.id}/deliver`, { volunteer: run.volunteer })).status, 200);
  s = await state();
  const rain = s.shelters.find(x => x.name === 'Rain Basera');
  assert.strictEqual(rain.needs.blankets.qty, 0); // needed 10, delivered 15
  assert.strictEqual(s.delivered.q, 15);
  console.log('ok  re-route + deliver updates shelter need and totals');

  // 7. Release puts a bundle back in the pool for others.
  await call('POST', '/bundles/3/claim', { volunteer: 'Zed' });
  s = await state();
  await call('POST', `/runs/${s.runs[0].id}/release`, { volunteer: 'Zed' });
  s = await state();
  assert.strictEqual(s.bundles.find(b => b.id === 3).status, 'AVAILABLE');
  console.log('ok  released bundle is claimable again');

  // 8. Input validation.
  assert.strictEqual((await call('POST', '/bundles', { point: '', type: 'blankets', qty: 5 })).status, 400);
  assert.strictEqual((await call('PUT', '/shelters/1/needs', { type: 'socks', qty: 5 })).status, 400);
  console.log('ok  bad input rejected');

  srv.close();
  console.log('\nAll backend tests passed');
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
