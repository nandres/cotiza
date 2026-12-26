import test from 'node:test';
import assert from 'node:assert/strict';
import { demoApi, demoKey } from '../lib/demo.ts';

function demo() {
  const db = new Map();
  const storage = {
    getItem: key => db.get(key) ?? null,
    setItem: (key, value) => db.set(key, value),
  };
  return { db, api: (path, method, body) => demoApi(path, method, body, storage) };
}

test('La demo persiste solo en su clave local y se puede reiniciar', async () => {
  const { api, db } = demo();
  db.set('otra-app', 'valor');
  const example = await api('/workspace');
  assert.equal(example.quotes[0].total, 450000);
  assert.equal(example.quotes[0].token, null);
  const { clients } = await api('/clients', 'POST', { name: 'Cliente de prueba' });
  assert.equal(clients.length, 2);
  const { quotes } = await api('/quotes', 'POST', {
    title: 'Mantenimiento', clientId: clients[0].id, validUntil: example.quotes[0].validUntil,
    items: [{ description: 'Prueba', unitPrice: 100000, quantity: 2 }], discountPercent: 10,
  });
  assert.equal(quotes[0].total, 180000);
  const endpoint = '/quotes/' + quotes[0].id;
  await assert.rejects(api(endpoint + '/send', 'POST'));
  await api(endpoint + '/simulate', 'POST');
  const accepted = (await api('/workspace')).quotes[0];
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.token, null);
  assert.equal((await api(endpoint + '/simulate', 'POST')).quotes[0].status, 'draft');
  assert.equal((await api('/reset', 'POST')).quotes.length, 1);
  assert.equal(db.get('otra-app'), 'valor');
  assert.deepEqual([...db.keys()], ['otra-app', demoKey]);
});

test('Errores de almacenamiento no borran la demo ni recurren al servidor', async () => {
  const { api, db } = demo();
  db.set(demoKey, 'datos inválidos');
  await assert.rejects(api('/workspace'), /Reiníciala/);
  assert.equal(db.get(demoKey), 'datos inválidos');
  assert.equal((await api('/reset', 'POST')).clients.length, 1);
  await assert.rejects(demoApi('/workspace', 'GET', undefined, {
    getItem: () => null, setItem: () => { throw new Error(); },
  }), /No se guardaron/);
});
