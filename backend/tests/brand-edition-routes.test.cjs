'use strict';
process.env.JWT_SECRET = 'db-routes-test-'.repeat(8);
process.env.SUPABASE_URL = 'http://supabase.invalid';
process.env.SUPABASE_SERVICE_KEY = 'test';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { Keypair } = require('@solana/web3.js');

const UID = '10000000-0000-4000-8000-000000000001';
const EDITOR = '10000000-0000-4000-8000-000000000002';
const BRAND = '30000000-0000-4000-8000-000000000001';
const WALLET = Keypair.generate().publicKey.toBase58();
const NEW_WALLET = Keypair.generate().publicKey.toBase58();
const tables = {};
const rpcCalls = [];
function reset() {
  tables.users = [{ id: UID, wallet_address: WALLET }, { id: EDITOR, wallet_address: 'editor-wallet' }];
  tables.brands = [{ id: BRAND, name: 'Demo', slug: 'demo', payment_wallet_address: WALLET, suspended_at: null, created_at: 'c' }];
  tables.brand_memberships = [
    { brand_id: BRAND, user_id: UID, role: 'owner' },
    { brand_id: BRAND, user_id: EDITOR, role: 'editor' },
  ];
  tables.editions = [];
  rpcCalls.length = 0;
}
function fakeClient() {
  return {
    rpc: async (name, args) => { rpcCalls.push({ name, args }); return { data: { id: args.p_edition_id }, error: null }; },
    from(name) {
      let rows = tables[name] || [], op = null, payload = null;
      const q = {
        select() { return q; }, order() { return q; },
        eq(k, v) { rows = rows.filter(r => r[k] === v); return q; },
        in(k, vs) { rows = rows.filter(r => vs.includes(r[k])); return q; },
        insert(v) { op = 'insert'; payload = v; return q; },
        update(v) { op = 'update'; payload = v; return q; },
        maybeSingle() { return run(true); }, single() { return run(true); },
        then(res, rej) { return run(false).then(res, rej); },
      };
      function run(single) {
        if (op === 'update') rows.forEach(r => Object.assign(r, payload));
        if (op === 'insert') { rows = [{ ...payload }]; (tables[name] = tables[name] || []).push(rows[0]); }
        return Promise.resolve({ data: single ? rows[0] || null : rows, error: null });
      }
      return q;
    },
  };
}
require.cache[require.resolve('@supabase/supabase-js')] = {
  id: 'x', filename: 'x', loaded: true, exports: { createClient: fakeClient },
};
const { issueSession } = require('../src/sessionAuth');
const router = require('../src/dbRoutes');

async function start(t) {
  const app = express(); app.use(express.json()); app.use('/api', router);
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  t.after(() => new Promise(r => server.close(r)));
  const tok = {
    owner: issueSession({ id: UID, wallet_address: WALLET }).token,
    editor: issueSession({ id: EDITOR, wallet_address: 'editor-wallet' }).token,
  };
  return (method, url, body, who = 'owner') => fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
    method, headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${tok[who]}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('PATCH /brands/:id updates name and payment wallet for owners only', async t => {
  reset(); const call = await start(t); const url = `/brands/${BRAND}`;
  assert.equal((await call('PATCH', url, { name: 'X' }, null)).status, 401);
  assert.equal((await call('PATCH', url, { name: 'X' }, 'editor')).status, 403);
  assert.equal((await call('PATCH', 'brands/not-a-uuid'.replace('brands', '/brands'), { name: 'X' })).status, 400);
  for (const bad of [{}, { slug: 'new' }, { name: '' }, { name: 'a\u0007b' }, { name: 'x'.repeat(121) },
    { payment_wallet_address: 'short' }, { payment_wallet_address: 5 }, { payment_wallet_address: ' ' + NEW_WALLET + 'x' }]) {
    assert.equal((await call('PATCH', url, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(tables.brands[0].name, 'Demo');
  const ok = await call('PATCH', url, { name: '  New Name ', payment_wallet_address: NEW_WALLET });
  assert.equal(ok.status, 200);
  const { brand } = await ok.json();
  assert.equal(brand.name, 'New Name'); assert.equal(brand.payment_wallet_address, NEW_WALLET); assert.equal(brand.role, 'owner');
  assert.equal(tables.brands[0].slug, 'demo');
  tables.brands[0].suspended_at = 'now';
  assert.equal((await call('PATCH', url, { name: 'Again' })).status, 403);
});

const edition = (extra = {}) => ({ brand_id: BRAND, id: 'spring-drop', name: 'Spring', price_usd: 10, max_supply: 5, ...extra });

test('POST /editions accepts social_links and delivery fields and stores normalized values', async t => {
  reset(); const call = await start(t);
  const r = await call('POST', '/editions', edition({
    social_links: { instagram: 'https://instagram.com/demo' },
    allows_delivery: true, delivery_fee_usd: 7.5, delivery_notes: ' Ships in 3 days ',
  }));
  assert.equal(r.status, 201);
  const [row] = await r.json();
  assert.equal(row.social_links.instagram, 'https://instagram.com/demo');
  assert.equal(row.social_links.whatsapp, '');
  assert.equal(row.allows_delivery, true); assert.equal(row.delivery_fee_usd, 7.5); assert.equal(row.delivery_notes, 'Ships in 3 days');
});

test('POST /editions defaults delivery off and zeroes a fee when delivery is disabled', async t => {
  reset(); const call = await start(t);
  const a = (await (await call('POST', '/editions', edition())).json())[0];
  assert.equal(a.allows_delivery, false); assert.equal(a.delivery_fee_usd, 0); assert.equal(a.delivery_notes, '');
  const b = (await (await call('POST', '/editions', edition({ id: 'drop-two', delivery_fee_usd: 9 }))).json())[0];
  assert.equal(b.delivery_fee_usd, 0);
});

test('POST /editions rejects invalid social links, delivery values, unknown fields and suspended brands', async t => {
  reset(); const call = await start(t);
  const cases = [
    [{ social_links: { facebook: 'x' } }, 'INVALID_SOCIAL_LINKS'],
    [{ social_links: { instagram: 'http://instagram.com/x' } }, 'INVALID_SOCIAL_LINKS'],
    [{ allows_delivery: 'yes' }, 'INVALID_FIELD'],
    [{ delivery_fee_usd: -2 }, 'INVALID_FIELD'],
    [{ delivery_notes: 'x'.repeat(2001) }, 'INVALID_FIELD'],
    [{ is_active: true }, 'UNSUPPORTED_FIELDS'],
  ];
  for (const [extra, code] of cases) {
    const r = await call('POST', '/editions', edition(extra));
    assert.equal(r.status, 400, JSON.stringify(extra)); assert.equal((await r.json()).error, code);
  }
  assert.equal(tables.editions.length, 0);
  tables.brands[0].suspended_at = 'now';
  const s = await call('POST', '/editions', edition());
  assert.equal(s.status, 403); assert.equal((await s.json()).error, 'BRAND_SUSPENDED');
});

test('PATCH /editions/:id forwards delivery changes to the draft RPC and rejects bad ones', async t => {
  reset(); const call = await start(t);
  const r = await call('PATCH', '/editions/spring-drop', { allows_delivery: true, delivery_fee_usd: 4, delivery_notes: ' n ' });
  assert.equal(r.status, 200);
  assert.deepEqual(rpcCalls[0].args.p_changes, { allows_delivery: true, delivery_fee_usd: 4, delivery_notes: 'n' });
  assert.equal((await call('PATCH', '/editions/spring-drop', { delivery_fee_usd: 1.234 })).status, 400);
  assert.equal(rpcCalls.length, 1);
});

test('PATCH /editions/:id accepts normalized social_links and rejects invalid ones', async t => {
  reset(); const call = await start(t);
  const r = await call('PATCH', '/editions/spring-drop', { social_links: { instagram: 'https://instagram.com/demo' } });
  assert.equal(r.status, 200);
  assert.deepEqual(rpcCalls[0].args.p_changes.social_links,
    { whatsapp: '', instagram: 'https://instagram.com/demo/'.replace(/\/$/, ''), twitter: '', support_email: '' });
  for (const bad of [{ facebook: 'x' }, { instagram: 'http://instagram.com/x' }, 'nope', null]) {
    const b = await call('PATCH', '/editions/spring-drop', { social_links: bad });
    assert.equal(b.status, 400, JSON.stringify(bad)); assert.equal((await b.json()).error, 'INVALID_SOCIAL_LINKS');
  }
  assert.equal(rpcCalls.length, 1);
});
