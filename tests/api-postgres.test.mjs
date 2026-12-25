import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createDatabase } from '../lib/database.ts';
import { handleApi } from '../lib/server.ts';

const migration = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const origin = 'https://cotiza.test';
const ana = { userId: 'owner-ana', displayName: 'Ana', email: 'ana@example.com' };
const bruno = { userId: 'owner-bruno', displayName: 'Bruno', email: 'bruno@example.com' };
let pg;

before(async () => {
  pg = await PGlite.create();
  // Exercise the same optional-role branch that runs on Supabase.
  await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated; GRANT USAGE ON SCHEMA public TO anon, authenticated;');
  await pg.exec(migration);
});
beforeEach(async () => { await pg.exec('TRUNCATE business_profiles CASCADE;'); });
after(async () => { if (pg) await pg.close(); });

function database(transaction) {
  return createDatabase(async (query, values) => {
    const result = await transaction.query(query, [...values]);
    return Object.assign([...result.rows], { count: result.affectedRows ?? 0 });
  });
}

// This runs the actual PostgreSQL migration, adapter and API inside a transaction.
// PGlite serializes transactions. These tests do not verify network poolers,
// Supabase authentication, or PostgreSQL advisory locking across connections.
async function api(path, { method = 'GET', actor = ana, body, requestOrigin = origin, contentType = 'application/json' } = {}) {
  const headers = {};
  if (requestOrigin !== null) headers.Origin = requestOrigin;
  if (body !== undefined) headers['Content-Type'] = contentType;
  const request = new Request(`${origin}/api/${path}`, {
    method, headers,
    ...(body !== undefined ? { body: contentType === 'application/json' ? JSON.stringify(body) : body } : {}),
  });
  return pg.transaction(async transaction => {
    const response = await handleApi(request, path.split('/'), actor, database(transaction));
    return { status: response.status, data: await response.json(), headers: response.headers };
  });
}

async function client(actor = ana) {
  const result = await api('clients', { method: 'POST', actor, body: { name: 'María', email: 'maria@example.com', phone: '0981000000', address: 'Casa de María' } });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}
const quoteBody = (clientId, extra = {}) => ({
  title: 'Instalación', clientId,
  items: [{ description: 'Mano de obra', quantity: 1, unitPrice: 350_000 }, { description: 'Materiales', quantity: 1, unitPrice: 150_000 }],
  discountPercent: 10, validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
  notes: '', terms: 'Coordinar fecha por teléfono.', ...extra,
});
async function createQuote(clientId, extra = {}, actor = ana) {
  const result = await api('quotes', { method: 'POST', actor, body: quoteBody(clientId, extra) });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}
async function sendQuote(id) {
  const result = await api(`quotes/${id}/send`, { method: 'POST', body: {} });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data;
}

test('PostgreSQL records are server-only; API requires identity and same-origin JSON writes', async () => {
  const security = await pg.query(`SELECT relname, relrowsecurity,
    has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE') AS anon_access,
    has_table_privilege('authenticated', oid, 'SELECT,INSERT,UPDATE,DELETE') AS member_access
    FROM pg_class WHERE relname IN ('business_profiles', 'clients', 'services', 'quotes') ORDER BY relname`);
  assert.equal(security.rows.length, 4);
  for (const row of security.rows) {
    assert.equal(row.relrowsecurity, true, row.relname);
    assert.equal(row.anon_access, false, row.relname);
    assert.equal(row.member_access, false, row.relname);
  }
  assert.equal((await api('workspace', { actor: null })).status, 401);
  for (const requestOrigin of [null, 'https://attacker.test']) {
    assert.equal((await api('clients', { method: 'POST', body: { name: 'Ana' }, requestOrigin })).status, 403);
  }
  assert.equal((await api('clients', { method: 'POST', contentType: 'text/plain', body: 'name=Ana' })).status, 415);
  assert.equal((await api('clients', { method: 'POST', body: { name: 'Ana', email: 'invalid' } })).status, 400);
  const workspace = await api('workspace');
  assert.equal(workspace.status, 200);
  assert.equal(workspace.headers.get('Cache-Control'), 'no-store');
  assert.equal(workspace.data.billing.enabled, false);
  assert.equal(workspace.data.clients.length, 0);
});

test('PostgreSQL owner predicates isolate clients, services and quote snapshots', async () => {
  const ownClient = await client();
  const quote = await createQuote(ownClient.id);
  const service = await api('services', { method: 'POST', body: { name: 'Revisión', description: '', unit: 'servicio', price: 10 } });
  assert.equal(service.status, 201);
  for (const resource of [`clients/${ownClient.id}`, `services/${service.data.id}`, `quotes/${quote.id}`]) {
    assert.equal((await api(resource, { method: 'DELETE', actor: bruno })).status, 404);
  }
  assert.equal((await api(`quotes/${quote.id}`, { actor: bruno })).status, 404);
  assert.equal((await api(`clients/${ownClient.id}`, { method: 'PATCH', actor: bruno, body: { name: 'Robado' } })).status, 404);
  assert.equal((await api('quotes', { method: 'POST', actor: bruno, body: quoteBody(ownClient.id) })).status, 400);
  const other = (await api('workspace', { actor: bruno })).data;
  assert.equal(other.clients.length, 0);
  assert.equal(other.services.length, 0);
  assert.equal(other.quotes.length, 0);
  assert.equal((await api(`quotes/${quote.id}`)).data.total, 450_000);
});

test('server ignores forged totals, ownership and statuses and preserves client snapshots', async () => {
  const ownClient = await client();
  const quote = await createQuote(ownClient.id, {
    subtotal: 1, discount: 0, total: 1, owner_id: bruno.userId, status: 'accepted',
    business: { businessName: 'Forgery' }, client: { name: 'Forgery' },
  });
  assert.equal(quote.subtotal, 500_000);
  assert.equal(quote.discount, 50_000);
  assert.equal(quote.total, 450_000);
  assert.equal(quote.status, 'draft');
  assert.equal(quote.business.businessName, 'Mi negocio');
  assert.equal(quote.client.name, 'María');
  assert.equal(quote.token, null);
  assert.equal((await api(`clients/${ownClient.id}`, { method: 'PATCH', body: { name: 'María actualizada' } })).status, 200);
  assert.equal((await api(`quotes/${quote.id}`)).data.client.name, 'María');
});

test('monthly quota rejects the fourth quote and archived quotes still consume usage', async () => {
  const ownClient = await client();
  const first = await createQuote(ownClient.id);
  await createQuote(ownClient.id);
  await createQuote(ownClient.id);
  assert.equal((await api('quotes', { method: 'POST', body: quoteBody(ownClient.id) })).status, 409);
  assert.equal((await api(`quotes/${first.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await api('quotes', { method: 'POST', body: quoteBody(ownClient.id) })).status, 409);
  const workspace = (await api('workspace')).data;
  assert.equal(workspace.usage.used, 3);
  assert.equal(workspace.quotes.length, 2);
  // Quota is scoped by owner, rather than to all records in the database.
  assert.equal((await createQuote((await client(bruno)).id, {}, bruno)).total, 450_000);
});

test('public replies verify revision and action; acceptance freezes quote contents', async () => {
  const ownClient = await client();
  const sent = await sendQuote((await createQuote(ownClient.id)).id);
  assert.match(sent.token, /^[a-f0-9]{64}$/);
  const shared = await api(`public/${sent.token}`, { actor: null });
  assert.equal(shared.status, 200);
  assert.equal(shared.data.quote.client.email, '');
  assert.equal(shared.data.quote.client.phone, '');
  assert.equal(shared.data.quote.client.address, '');
  assert.equal('owner_id' in shared.data.quote, false);
  assert.equal((await api(`public/${sent.token}`, { method: 'POST', actor: null, body: { action: 'accept', version: 'stale' } })).status, 409);
  for (const action of ['constructor', 'toString', '__proto__']) {
    assert.equal((await api(`public/${sent.token}`, { method: 'POST', actor: null, body: { action, version: sent.updatedAt } })).status, 400);
  }
  assert.equal((await api(`public/${sent.token}`, { method: 'POST', actor: null, body: { action: 'accept', version: sent.updatedAt } })).status, 200);
  assert.equal((await api(`public/${sent.token}`, { method: 'POST', actor: null, body: { action: 'reject', version: sent.updatedAt } })).status, 409);
  assert.equal((await api(`quotes/${sent.id}`, { method: 'PATCH', body: quoteBody(ownClient.id, { title: 'Changed' }) })).status, 409);
  assert.equal((await api(`quotes/${sent.id}`, { method: 'PATCH', body: { action: 'reopen' } })).status, 409);
  const accepted = (await api(`quotes/${sent.id}`)).data;
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.title, sent.title);
  assert.equal(accepted.total, sent.total);
});

test('reopen, requested-change edits and archive revoke public links', async () => {
  const ownClient = await client();
  const sent = await sendQuote((await createQuote(ownClient.id)).id);
  const reopened = await api(`quotes/${sent.id}`, { method: 'PATCH', body: { action: 'reopen' } });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.data.token, null);
  assert.equal((await api(`public/${sent.token}`, { actor: null })).status, 404);
  const resent = await sendQuote(sent.id);
  assert.notEqual(resent.token, sent.token);
  assert.equal((await api(`public/${resent.token}`, { method: 'POST', actor: null, body: { action: 'changes', note: 'Agregar materiales', version: resent.updatedAt } })).status, 200);
  const revised = await api(`quotes/${sent.id}`, { method: 'PATCH', body: quoteBody(ownClient.id, { title: 'Revisado' }) });
  assert.equal(revised.status, 200);
  assert.equal(revised.data.status, 'draft');
  assert.equal(revised.data.token, null);
  assert.equal((await api(`public/${resent.token}`, { actor: null })).status, 404);
  const final = await sendQuote(sent.id);
  assert.equal((await api(`quotes/${sent.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await api(`public/${final.token}`, { actor: null })).status, 404);
});

test('expired proposals remain readable but cannot be sent or answered', async () => {
  const ownClient = await client();
  const expired = await createQuote(ownClient.id, { validUntil: '2020-01-01' });
  assert.equal((await api(`quotes/${expired.id}/send`, { method: 'POST', body: {} })).status, 400);
  const sent = await sendQuote((await createQuote(ownClient.id)).id);
  await pg.query('UPDATE quotes SET data = $1 WHERE id = $2', [JSON.stringify({ ...sent, validUntil: '2020-01-01' }), sent.id]);
  const shared = await api(`public/${sent.token}`, { actor: null });
  assert.equal(shared.status, 200);
  assert.equal(shared.data.expired, true);
  assert.equal((await api(`public/${sent.token}`, { method: 'POST', actor: null, body: { action: 'accept', version: sent.updatedAt } })).status, 409);
});

test('currency changes use PostgreSQL JSON guards and lock after services or archived quotes', async () => {
  let profile = (await api('workspace')).data.profile;
  assert.equal((await api('profile', { method: 'PUT', body: { ...profile, currency: 'USD' } })).status, 200);
  const service = await api('services', { method: 'POST', body: { name: 'Revisión', description: '', unit: 'servicio', price: 15.5 } });
  assert.equal(service.status, 201);
  profile = (await api('workspace')).data.profile;
  assert.equal((await api('profile', { method: 'PUT', body: { ...profile, currency: 'PYG' } })).status, 409);
  assert.equal((await api(`services/${service.data.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await api('profile', { method: 'PUT', body: { ...profile, currency: 'PYG' } })).status, 200);
  const quote = await createQuote((await client()).id);
  assert.equal((await api(`quotes/${quote.id}`, { method: 'DELETE' })).status, 200);
  profile = (await api('workspace')).data.profile;
  assert.equal((await api('profile', { method: 'PUT', body: { ...profile, currency: 'USD' } })).status, 409);
});

test('workspace reports the currency lock even when the only quote is archived', async () => {
  assert.equal((await api('workspace')).data.currencyLocked, false);
  const service = await api('services', { method: 'POST', body: { name: 'Visita', unit: 'hora', price: 100 } });
  assert.equal((await api('workspace')).data.currencyLocked, true);
  assert.equal((await api('services/' + service.data.id, { method: 'DELETE' })).status, 200);
  assert.equal((await api('workspace')).data.currencyLocked, false);
  const quote = await createQuote((await client()).id);
  assert.equal((await api('quotes/' + quote.id, { method: 'DELETE' })).status, 200);
  const workspace = (await api('workspace')).data;
  assert.deepEqual(workspace.quotes, []);
  assert.equal(workspace.currencyLocked, true);
});

test('demo SQL batch seeds one empty account once and consumes one quote unit', async () => {
  const demo = await api('demo', { method: 'POST', body: {} });
  assert.equal(demo.status, 201, JSON.stringify(demo.data));
  assert.equal(demo.data.clients.length, 2);
  assert.equal(demo.data.services.length, 3);
  assert.equal(demo.data.quotes.length, 1);
  assert.equal(demo.data.usage.used, 1);
  assert.equal(demo.data.quotes[0].total, 500_000);
  assert.equal((await api('demo', { method: 'POST', body: {} })).status, 409);
  await client(bruno);
  assert.equal((await api('demo', { method: 'POST', actor: bruno, body: {} })).status, 409);
  assert.equal((await api('workspace', { actor: bruno })).data.quotes.length, 0);
  assert.equal((await api('workspace')).data.clients.length, 2);
});

test('a failing PostgreSQL statement rolls back earlier writes from the same batch', async () => {
  await api('workspace');
  await assert.rejects(pg.transaction(async transaction => {
    const db = database(transaction);
    await db.batch([
      db.prepare('INSERT INTO clients (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)').bind('rollback-client', ana.userId, 'Will roll back', new Date().toISOString()),
      // A negative price violates the real production migration's CHECK.
      db.prepare('INSERT INTO services (id, owner_id, name, unit, price, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind('bad-service', ana.userId, 'Invalid', 'servicio', -1, new Date().toISOString()),
    ]);
  }), /check constraint/i);
  const workspace = (await api('workspace')).data;
  assert.equal(workspace.clients.length, 0);
  assert.equal(workspace.services.length, 0);
});
