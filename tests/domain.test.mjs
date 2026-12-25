import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateAmounts, currentMonth, defaultProfile, normalizeClient, normalizeProfile, normalizeQuote, normalizeService, today, ValidationError } from '../lib/domain.ts';

const profile = () => ({ businessName: 'Frío Norte', contactName: 'Ana', email: 'ana@example.com', phone: '', address: '', currency: 'PYG', logoDataUrl: '', defaultTerms: '' });
const quote = () => ({ title: 'Instalación', clientId: 'client-1', items: [{ description: 'Mano de obra', quantity: 1, unitPrice: 350_000 }], discountPercent: 0, validUntil: '2028-02-29', notes: '', terms: '' });

test('PYG rounds each fractional-quantity line to a whole guaraní before summing', () => {
  assert.deepEqual(calculateAmounts([
    { description: 'A', quantity: 0.5, unitPrice: 3 },
    { description: 'B', quantity: 0.5, unitPrice: 3 },
  ], 12.5, 'PYG'), { subtotal: 4, discount: 1, total: 3 });
});

test('USD calculations use exact minor-unit arithmetic and round discounts once', () => {
  assert.deepEqual(calculateAmounts([
    { description: 'A', quantity: 3, unitPrice: 0.1 },
    { description: 'B', quantity: 1, unitPrice: 0.2 },
  ], 10, 'USD'), { subtotal: 0.5, discount: 0.05, total: 0.45 });
  assert.deepEqual(calculateAmounts([{ description: 'A', quantity: 0.5, unitPrice: 0.03 }], 0, 'USD'), { subtotal: 0.02, discount: 0, total: 0.02 });
});

test('accepts representable thousandths and rejects excessive precision, negatives and non-finite prices', () => {
  assert.equal(calculateAmounts([{ description: 'A', quantity: 1.001, unitPrice: 10 }], 0, 'USD').total, 10.01);
  for (const quantity of [0, -1, 0.0001, Infinity, NaN, '1']) assert.throws(() => calculateAmounts([{ description: 'A', quantity, unitPrice: 10 }], 0, 'USD'), ValidationError);
  for (const unitPrice of [-1, 1.001, Infinity, NaN, '10']) assert.throws(() => calculateAmounts([{ description: 'A', quantity: 1, unitPrice }], 0, 'USD'), ValidationError);
  assert.throws(() => calculateAmounts([{ description: 'A', quantity: 1, unitPrice: 10.5 }], 0, 'PYG'), ValidationError);
});

test('rejects excessive subtotal even when discount would hide it and supports exact maximum', () => {
  assert.throws(() => calculateAmounts([{ description: 'A', quantity: 100_000, unitPrice: 1_000_000_000 }], 100, 'USD'), /máximo/);
  assert.equal(calculateAmounts([{ description: 'A', quantity: 1_000, unitPrice: 1_000_000_000 }], 0, 'USD').total, 1_000_000_000_000);
});

test('discount boundaries are enforced without coercion', () => {
  for (const discount of [-0.01, 100.01, 1.001, '10', null, NaN]) assert.throws(() => calculateAmounts(quote().items, discount, 'PYG'), ValidationError);
  assert.equal(calculateAmounts(quote().items, 100, 'PYG').total, 0);
});

test('quote validation enforces bounded line items and a real calendar date', () => {
  assert.equal(normalizeQuote(quote(), 'PYG').validUntil, '2028-02-29');
  for (const value of ['2027-02-29', '2026-02-30', '2026-13-01', '2026-1-01', '', '1999-12-31']) assert.throws(() => normalizeQuote({ ...quote(), validUntil: value }, 'PYG'), ValidationError);
  for (const items of [[], new Array(51).fill(quote().items[0]), null, [{ ...quote().items[0], description: ' ' }]]) assert.throws(() => normalizeQuote({ ...quote(), items }, 'PYG'), ValidationError);
  // Past dates can be parsed; the API decides which actions require current validity.
  assert.equal(normalizeQuote({ ...quote(), validUntil: '2020-01-01' }, 'PYG').validUntil, '2020-01-01');
});

test('profile and customer validation reject invalid emails and trim text safely', () => {
  assert.equal(normalizeClient({ name: '  María  ', email: ' ', phone: '', address: '' }).name, 'María');
  assert.throws(() => normalizeClient({ name: 'María', email: 'invalid' }), /correo/i);
  assert.throws(() => normalizeClient({ name: 'x'.repeat(121) }), /120/);
  assert.throws(() => normalizeProfile({ ...profile(), currency: 'EUR' }), /moneda/);
  assert.equal(defaultProfile('a@example.com', 'Ana').currency, 'PYG');
});

test('logos accept raster signatures and reject SVG, deceptive data and oversized payloads', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNxsAAAAASUVORK5CYII=';
  assert.equal(normalizeProfile({ ...profile(), logoDataUrl: png }).logoDataUrl, png);
  for (const logoDataUrl of ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/png;base64,PHN2Zz48L3N2Zz4=', 'https://example.com/image.png', 'data:image/png;base64,' + 'A'.repeat(300_000)]) assert.throws(() => normalizeProfile({ ...profile(), logoDataUrl }), ValidationError);
});

test('service prices follow currency and unknown properties are not persisted', () => {
  const input = { name: 'Revisión', description: '', unit: 'servicio', price: 15.5, ownerId: 'another-user' };
  assert.throws(() => normalizeService(input, 'PYG'), ValidationError);
  assert.deepEqual(normalizeService(input, 'USD'), { name: 'Revisión', description: '', unit: 'servicio', price: 15.5 });
  assert.equal('ownerId' in normalizeClient({ name: 'Ana', ownerId: 'another-user' }), false);
});

test('date keys use the business timezone and month is derived from its current day', () => {
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(currentMonth(), today().slice(0, 7));
});
