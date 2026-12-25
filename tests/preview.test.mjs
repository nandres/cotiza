import assert from 'node:assert/strict';
import test from 'node:test';
import { previewEnabled } from '../lib/preview.ts';

test('La vista previa requiere activación explícita y es reversible', t => {
  const original = process.env.COTIZA_PREVIEW;
  t.after(() => {
    if (original === undefined) delete process.env.COTIZA_PREVIEW;
    else process.env.COTIZA_PREVIEW = original;
  });
  process.env.COTIZA_PREVIEW = '1';
  assert.equal(previewEnabled(), true);
  for (const value of ['0', 'true', '01', '']) {
    process.env.COTIZA_PREVIEW = value;
    assert.equal(previewEnabled(), false);
  }
  delete process.env.COTIZA_PREVIEW;
  assert.equal(previewEnabled(), false);
});
