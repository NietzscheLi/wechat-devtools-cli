import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJsonc } from '../src/json.mjs';

test('parseJsonc 支持注释与尾逗号', () => {
  const value = parseJsonc(`{
    // line
    "url": "https://example.com/a//b",
    "nested": { "ok": true, },
    /* block */
    "list": [1, 2,],
  }`);
  assert.deepEqual(value, {
    url: 'https://example.com/a//b',
    nested: { ok: true },
    list: [1, 2],
  });
});
