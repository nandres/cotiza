import test from 'node:test';
import assert from 'node:assert/strict';
import { compileQuery, createDatabase } from '../lib/database.ts';

test('bind markers do not rewrite literals, identifiers, nested comments or dollar-quoted strings', () => {
  const query = `SELECT '?' AS "?", 'it''s ?' AS text, $$?$$, $body$?$body$, ?
    -- this ? is a comment
    /* a ? /* nested ? */ still ? */ WHERE name = ?`;
  assert.equal(compileQuery(query, 2), `SELECT '?' AS "?", 'it''s ?' AS text, $$?$$, $body$?$body$, $1
    -- this ? is a comment
    /* a ? /* nested ? */ still ? */ WHERE name = $2`);
  assert.equal(compileQuery(String.raw`SELECT E'escaped\'?' AS text, ?`, 1), String.raw`SELECT E'escaped\'?' AS text, $1`);
});

test('invalid bind counts and ambiguous or incomplete SQL fail before execution', async () => {
  let calls = 0;
  const database = createDatabase(async () => { calls++; return []; });
  await assert.rejects(database.prepare('SELECT ?').run(), /marker count/);
  await assert.rejects(database.prepare('SELECT 1').bind('private value').run(), /marker count/);
  assert.throws(() => compileQuery('SELECT ?, $1', 1), /question-mark/);
  for (const sql of ["SELECT 'oops", 'SELECT "oops', 'SELECT /* oops', 'SELECT $body$oops']) {
    assert.throws(() => compileQuery(sql, 0), /unterminated/);
  }
  assert.equal(calls, 0);
});

test('values stay out of SQL and rebinding keeps independent immutable parameters', async () => {
  const seen = [];
  const database = createDatabase(async (query, values) => {
    seen.push({ query, values: [...values] });
    const rows = [{ id: values[0] }];
    rows.count = 1;
    return rows;
  });
  const attack = "x'); DROP TABLE clients; --";
  const base = database.prepare('SELECT id FROM clients WHERE id = ?');
  const one = base.bind(attack);
  const two = one.bind('another-client');
  assert.equal(await one.first('id'), attack);
  assert.deepEqual(await two.first(), { id: 'another-client' });
  assert.deepEqual(seen, [
    { query: 'SELECT id FROM clients WHERE id = $1', values: [attack] },
    { query: 'SELECT id FROM clients WHERE id = $1', values: ['another-client'] },
  ]);
  assert.ok(Object.isFrozen(one.values));
  assert.deepEqual(base.values, []);
});

test('first distinguishes a missing record from zero and run uses affected row count', async () => {
  const database = createDatabase(async query => {
    if (query === 'SELECT 0 AS count') return [{ count: 0 }];
    const rows = [];
    rows.count = query.startsWith('UPDATE') ? 3 : 0;
    return rows;
  });
  assert.equal(await database.prepare('SELECT 0 AS count').first('count'), 0);
  assert.equal(await database.prepare('SELECT missing').first(), null);
  assert.deepEqual(await database.prepare('UPDATE clients SET name = ?').bind('Ana').run(), { success: true, results: [], meta: { changes: 3 } });
});

test('a failed batch stops before later statements and never pipelines queries', async () => {
  const events = [];
  let running = false;
  const database = createDatabase(async query => {
    assert.equal(running, false);
    running = true;
    events.push(query);
    await Promise.resolve();
    running = false;
    if (query === 'SELECT fail') throw new Error('Expected query failure');
    return [];
  });
  await assert.rejects(database.batch([
    database.prepare('SELECT ?').bind('first'),
    database.prepare('SELECT fail'),
    database.prepare('SELECT ?').bind('never'),
  ]), /Expected query failure/);
  assert.deepEqual(events, ['SELECT $1', 'SELECT fail']);
});
