'use strict';
process.env.JWT_SECRET = 'admin-test-only-'.repeat(8);
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { Keypair } = require('@solana/web3.js');
const { issueSession } = require('../src/sessionAuth');
const createRoutes = require('../src/chain/routes');
const { normalizeDelivery } = require('../src/editionDelivery');

const ADMIN = Keypair.generate().publicKey;
const OTHER = Keypair.generate().publicKey;
const ADMIN_ID = '10000000-0000-4000-8000-000000000001';
const OTHER_ID = '10000000-0000-4000-8000-000000000002';
const BRAND = '30000000-0000-4000-8000-000000000001';
const ORDER = '40000000-0000-4000-8000-000000000001';

// Small in-memory stand-in for the Supabase query builder.
function makeDb(tables) {
  const writes = [];
  const db = {
    from(name) {
      let rows = tables[name] || [];
      let op = null, payload = null;
      const q = {
        select() { return q; },
        order() { return q; },
        limit() { return q; },
        eq(k, v) { rows = rows.filter(r => r[k] === v); return q; },
        update(v) { op = 'update'; payload = v; return q; },
        upsert(v) { op = 'upsert'; payload = v; return q; },
        maybeSingle() { return run(true); },
        single() { return run(true); },
        then(resolve, reject) { return run(false).then(resolve, reject); },
      };
      function run(single) {
        if (op === 'update') {
          rows.forEach(r => Object.assign(r, payload));
          writes.push({ name, op, payload });
        } else if (op === 'upsert') {
          const table = tables[name] || (tables[name] = []);
          const key = Object.keys(payload).find(k => k === 'edition_id' || k === 'order_id');
          let row = table.find(r => r[key] === payload[key]);
          if (row) Object.assign(row, payload); else { row = { ...payload }; table.push(row); }
          rows = [row];
          writes.push({ name, op, payload });
        }
        return Promise.resolve({ data: single ? rows[0] || null : rows });
      }
      return q;
    },
    rpc: async () => ({ data: null }),
  };
  return { db, writes };
}

async function harness(t, tables) {
  const { db, writes } = makeDb(tables);
  const chain = { network: async () => {}, drops: {}, config: {},
    read: async () => ({ data: { adminAuthority: ADMIN } }) };
  const app = express();
  app.use(express.json());
  app.use('/api/chain', createRoutes(db, { enabled: true, chain }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  t.after(() => new Promise(r => server.close(r)));
  const tokens = {
    admin: issueSession({ id: ADMIN_ID, wallet_address: ADMIN.toBase58() }).token,
    other: issueSession({ id: OTHER_ID, wallet_address: OTHER.toBase58() }).token,
  };
  const call = (method, url, body, who = 'admin') => fetch(`http://127.0.0.1:${server.address().port}/api/chain${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { call, writes, tables };
}

const baseTables = () => ({
  users: [{ id: ADMIN_ID, wallet_address: ADMIN.toBase58() }, { id: OTHER_ID, wallet_address: OTHER.toBase58() }],
  brands: [{ id: BRAND, name: 'Demo', slug: 'demo', payment_wallet_address: 'w', suspended_at: null }],
  editions: [{ id: 'spring-drop', brand_id: BRAND, name: 'Spring' }, { id: 'other-drop', brand_id: BRAND, name: 'Other' }],
  batches: [{ id: 'b1', edition_id: 'spring-drop' }],
  chain_orders: [{ id: ORDER, batch_id: 'b1' }],
  chain_reports: [{ order_id: ORDER, user_id: OTHER_ID, message: 'hi', status: 'open' }],
  edition_fulfillment: [{ edition_id: 'spring-drop', status: 'in_production', note: 'sewing', updated_at: 't' }],
});

test('admin endpoints reject anonymous callers and non-admin wallets without writing', async t => {
  const h = await harness(t, baseTables());
  const attempts = [
    ['GET', '/admin/overview'],
    ['PATCH', `/admin/reports/${ORDER}`, { status: 'resolved' }],
    ['PATCH', `/admin/brands/${BRAND}/suspension`, { suspended: true }],
    ['PATCH', '/admin/editions/spring-drop/fulfillment', { status: 'fulfilled' }],
  ];
  for (const [m, u, b] of attempts) {
    assert.equal((await h.call(m, u, b, null)).status, 401, `${u} anonymous`);
    assert.equal((await h.call(m, u, b, 'other')).status, 403, `${u} non-admin`);
  }
  assert.equal(h.writes.length, 0);
});

test('overview returns every list and merges fulfillment status (default pending)', async t => {
  const h = await harness(t, baseTables());
  const r = await h.call('GET', '/admin/overview');
  assert.equal(r.status, 200);
  const body = await r.json();
  for (const k of ['brands', 'editions', 'batches', 'orders', 'reports']) assert.ok(Array.isArray(body[k]), k);
  const byId = Object.fromEntries(body.editions.map(e => [e.id, e]));
  assert.equal(byId['spring-drop'].fulfillment_status, 'in_production');
  assert.equal(byId['other-drop'].fulfillment_status, 'pending');
});

test('dispute status persists, sets resolved_at only when closed, and validates input', async t => {
  const h = await harness(t, baseTables());
  const url = `/admin/reports/${ORDER}`;
  assert.equal((await h.call('PATCH', url, { status: 'bogus' })).status, 400);
  assert.equal((await h.call('PATCH', url, { status: 'resolved', extra: 1 })).status, 400);
  assert.equal((await h.call('PATCH', url, { status: 'resolved', admin_note: 'x'.repeat(2001) })).status, 400);
  assert.equal(h.writes.length, 0);
  const done = await h.call('PATCH', url, { status: 'resolved', admin_note: ' refunded ' });
  assert.equal(done.status, 200);
  const row = h.tables.chain_reports[0];
  assert.equal(row.status, 'resolved'); assert.equal(row.admin_note, 'refunded');
  assert.equal(row.updated_by, ADMIN_ID); assert.ok(row.resolved_at);
  await h.call('PATCH', url, { status: 'under_review' });
  assert.equal(h.tables.chain_reports[0].resolved_at, null);
  assert.equal((await h.call('PATCH', `/admin/reports/${'5'.repeat(8)}-5555-4555-8555-555555555555`, { status: 'resolved' })).status, 404);
});

test('brand suspension and reinstatement persist', async t => {
  const h = await harness(t, baseTables());
  const url = `/admin/brands/${BRAND}/suspension`;
  assert.equal((await h.call('PATCH', url, { suspended: 'yes' })).status, 400);
  assert.equal((await h.call('PATCH', url, { suspended: true, reason: ' fraud ' })).status, 200);
  const brand = h.tables.brands[0];
  assert.ok(brand.suspended_at); assert.equal(brand.suspension_reason, 'fraud'); assert.equal(brand.suspended_by, ADMIN_ID);
  assert.equal((await h.call('PATCH', url, { suspended: false })).status, 200);
  assert.equal(brand.suspended_at, null); assert.equal(brand.suspension_reason, null);
  assert.equal((await h.call('PATCH', `/admin/brands/${'6'.repeat(8)}-6666-4666-8666-666666666666/suspension`, { suspended: true })).status, 404);
});

test('collection fulfillment status persists via upsert and validates input', async t => {
  const h = await harness(t, baseTables());
  const ok = (id, body) => h.call('PATCH', `/admin/editions/${id}/fulfillment`, body);
  assert.equal((await ok('spring-drop', { status: 'shipped' })).status, 400);
  assert.equal((await ok('Bad_ID', { status: 'fulfilled' })).status, 400);
  assert.equal((await ok('missing-drop', { status: 'fulfilled' })).status, 404);
  assert.equal((await ok('spring-drop', { status: 'ready_for_collection', note: ' ready ' })).status, 200);
  const rows = h.tables.edition_fulfillment;
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'ready_for_collection'); assert.equal(rows[0].note, 'ready');
  assert.equal((await ok('other-drop', { status: 'fulfilled' })).status, 200);
  assert.equal(rows.length, 2);
});

test('delivery field validation', () => {
  assert.deepEqual(normalizeDelivery({}), {});
  assert.deepEqual(normalizeDelivery({ allows_delivery: true, delivery_fee_usd: 12.5, delivery_notes: ' Lagos only ' }),
    { allows_delivery: true, delivery_fee_usd: 12.5, delivery_notes: 'Lagos only' });
  assert.equal(normalizeDelivery({ delivery_fee_usd: 0 }).delivery_fee_usd, 0);
  for (const bad of [{ allows_delivery: 'true' }, { delivery_fee_usd: -1 }, { delivery_fee_usd: 1.234 },
    { delivery_fee_usd: '5' }, { delivery_fee_usd: NaN }, { delivery_fee_usd: 1e12 }, { delivery_notes: 5 },
    { delivery_notes: 'x'.repeat(2001) }]) {
    assert.throws(() => normalizeDelivery(bad), e => e.message === 'INVALID_FIELD', JSON.stringify(bad));
  }
});
