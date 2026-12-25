import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createDatabase, transactionScope } from '../lib/database.ts';
import { handleApi } from '../lib/server.ts';

let pg;
const token = character => character.repeat(64);
before(async () => {
  pg = await PGlite.create();
  await pg.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE authenticator;
    CREATE TABLE cotiza_migrations (name text PRIMARY KEY);
    CREATE SCHEMA auth; CREATE TABLE auth.users (id text PRIMARY KEY);`);
  for (const name of ['0001_initial.sql', '0002_runtime_access.sql']) {
    await pg.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  }
  for (const owner of ['owner-a', 'owner-b']) {
    await pg.query('INSERT INTO business_profiles VALUES ($1, $2, $3)', [owner, JSON.stringify({ currency: 'PYG' }), '2026-11-04T00:00:00Z']);
    await pg.query('INSERT INTO clients (id, owner_id, name, created_at) VALUES ($1, $2, $3, $4)', [`client-${owner}`, owner, owner, '2026-11-04T00:00:00Z']);
    await pg.query('INSERT INTO services (id, owner_id, name, unit, price, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [`service-${owner}`, owner, 'Service', 'service', 10, '2026-11-04T00:00:00Z']);
  }
  for (const [id, owner, status, deleted, key] of [
    ['shared-a', 'owner-a', 'sent', 0, 'a'],
    ['shared-b', 'owner-b', 'sent', 0, 'b'],
    ['draft-a', 'owner-a', 'draft', 0, 'c'],
    ['archived-a', 'owner-a', 'sent', 1, 'd'],
  ]) {
    await pg.query(`INSERT INTO quotes (id,owner_id,number,status,currency,data,token,created_at,updated_at,deleted,created_month)
      VALUES ($1,$2,$1,$3,'PYG','{}',$4,'2026-11-04T00:00:00Z','2026-11-04T00:00:00Z',$5,'2026-11')`, [id, owner, status, token(key), deleted]);
  }
});
after(async () => { if (pg) await pg.close(); });

async function scoped(ownerId, publicToken, callback) {
  return pg.transaction(async transaction => {
    await transaction.exec('SET LOCAL ROLE cotiza_runtime');
    await transaction.query("SELECT set_config('cotiza.owner_id', $1, true), set_config('cotiza.public_token', $2, true)", [ownerId, publicToken]);
    return callback(transaction);
  });
}
function adapter(transaction) {
  return createDatabase(async (query, values) => {
    const result = await transaction.query(query, [...values]);
    return Object.assign([...result.rows], { count: result.affectedRows ?? 0 });
  });
}

test('transaction scopes accept only an owner or an exact shared token', () => {
  assert.deepEqual(transactionScope('owner:owner-a'), { ownerId: 'owner-a', publicToken: '' });
  assert.deepEqual(transactionScope(`public:${token('a')}`), { ownerId: '', publicToken: token('a') });
  for (const scope of ['', 'admin:any', 'owner:', 'owner:a:b', 'owner:a b', 'owner:a\nb', `owner:${'a'.repeat(129)}`, 'public:short', `public:${'A'.repeat(64)}`]) {
    assert.throws(() => transactionScope(scope), /scope/);
  }
});

test('runtime role has no login, elevated attributes, browser membership or private table grants', async () => {
  const role = (await pg.query(`SELECT rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls
    FROM pg_roles WHERE rolname='cotiza_runtime'`)).rows[0];
  assert.ok(Object.values(role).every(value => value === false));
  for (const browser of ['anon', 'authenticated', 'authenticator']) {
    assert.equal((await pg.query('SELECT pg_has_role($1,$2,$3) AS member', [browser, 'cotiza_runtime', 'MEMBER'])).rows[0].member, false);
    assert.equal((await pg.query('SELECT pg_has_role($1,$2,$3) AS member', ['cotiza_runtime', browser, 'MEMBER'])).rows[0].member, false);
  }
  for (const table of ['cotiza_migrations', 'auth.users']) {
    assert.equal((await pg.query('SELECT has_table_privilege($1,$2,$3) AS permitted', ['cotiza_runtime', table, 'SELECT,INSERT,UPDATE,DELETE'])).rows[0].permitted, false);
  }
});

test('an unscoped runtime sees no records and cannot insert a chosen owner', async () => {
  await scoped('', '', async transaction => {
    for (const table of ['business_profiles', 'clients', 'services', 'quotes']) {
      assert.deepEqual((await transaction.query(`SELECT * FROM ${table}`)).rows, []);
    }
  });
  await assert.rejects(scoped('', '', transaction => transaction.query(
    "INSERT INTO clients (id,owner_id,name,created_at) VALUES ('unscoped','owner-a','No','2026-11-04')",
  )), error => error.code === '42501');
});

test('owner policies hide other owners and check new ownership on inserts and updates', async () => {
  await scoped('owner-a', '', async transaction => {
    for (const table of ['business_profiles', 'clients', 'services', 'quotes']) {
      const rows = (await transaction.query(`SELECT owner_id FROM ${table}`)).rows;
      assert.ok(rows.length > 0);
      assert.ok(rows.every(row => row.owner_id === 'owner-a'));
    }
    assert.equal((await transaction.query("DELETE FROM clients WHERE owner_id='owner-b'")).affectedRows, 0);
  });
  await assert.rejects(scoped('owner-a', '', transaction => transaction.query(
    "INSERT INTO clients (id,owner_id,name,created_at) VALUES ('forged','owner-b','No','2026-11-04')",
  )), error => error.code === '42501');
  await assert.rejects(scoped('owner-a', '', transaction => transaction.query(
    "UPDATE clients SET owner_id='owner-b' WHERE id='client-owner-a'",
  )), error => error.code === '42501');
});

test('shared token scope sees only its sent quote and never the owner contact book', async () => {
  await scoped('', token('a'), async transaction => {
    assert.deepEqual((await transaction.query('SELECT id FROM quotes')).rows, [{ id: 'shared-a' }]);
    for (const table of ['business_profiles', 'clients', 'services']) {
      assert.deepEqual((await transaction.query(`SELECT * FROM ${table}`)).rows, []);
    }
  });
  for (const key of ['c', 'd', 'f']) {
    assert.deepEqual(await scoped('', token(key), async transaction => (await transaction.query('SELECT id FROM quotes')).rows), []);
  }
});

test('a public response can change status but cannot revoke its own checked token or expose a draft', async () => {
  assert.equal(await scoped('', token('a'), async transaction => (await transaction.query(
    "UPDATE quotes SET status='accepted',response_note='De acuerdo' WHERE id='shared-a'",
  )).affectedRows), 1);
  for (const change of ["token=NULL", "deleted=1", "status='draft'"]) {
    await assert.rejects(scoped('', token('a'), transaction => transaction.query(
      `UPDATE quotes SET ${change} WHERE id='shared-a'`,
    )), error => error.code === '42501');
  }
});

test('transaction-local scope is cleared after commit and rollback', async () => {
  await scoped('owner-a', token('a'), async transaction => {
    assert.equal((await transaction.query("SELECT current_setting('cotiza.owner_id') AS owner")).rows[0].owner, 'owner-a');
  });
  await assert.rejects(scoped('owner-b', token('b'), async () => { throw new Error('rollback'); }), /rollback/);
  const state = (await pg.query("SELECT NULLIF(current_setting('cotiza.owner_id',true),'') AS owner, NULLIF(current_setting('cotiza.public_token',true),'') AS token")).rows[0];
  assert.deepEqual(state, { owner: null, token: null });
});

test('the real API can create its profile and seed a workspace under the restricted role', async () => {
  const actor = { userId: 'new-owner', displayName: 'New', email: 'new@example.com' };
  const response = await scoped(actor.userId, '', transaction => handleApi(new Request('https://cotiza.test/api/demo', {
    method: 'POST', headers: { Origin: 'https://cotiza.test', 'Content-Type': 'application/json' }, body: '{}',
  }), ['demo'], actor, adapter(transaction)));
  assert.equal(response.status, 201);
  const data = await response.json();
  assert.equal(data.clients.length, 2);
  assert.equal(data.services.length, 3);
  assert.equal(data.quotes.length, 1);
  assert.equal(data.usage.used, 1);
});
