'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { CookidooClient } = require('../lib/CookidooClient');
const { cookingActivityFromPush, cookStatePayload } = require('../lib/RemoteMonitoring');

test('normalizeHref maps discovered HAL hrefs onto our templates', () => {
  assert.strictEqual(
    CookidooClient.normalizeHref('https://cookidoo.ch/planning/{lang}/api/my-week/{dayKey}{?x}', 'planning/{language}/api/my-week/{day}'),
    'planning/{language}/api/my-week/{day}',
  );
  assert.strictEqual(CookidooClient.normalizeHref('/shopping/{lang}/{id}', 'shopping/{language}'), null);
});

test('ingredient text combines quantity and unit', () => {
  const i = CookidooClient.ingredient({ id: 'a', ingredientNotation: 'rice', isOwned: false, quantity: { value: 320 }, unitNotation: 'g' });
  assert.deepStrictEqual(i, { id: 'a', name: 'rice', isOwned: false, description: '320 g', image: null, ref: null });
});

test('push payload is decoded from flat and nested shapes', () => {
  const flat = { deviceId: 'd1', state: 'running', leadingText: 'Risotto', trailingText: 'Step 7', remainingDuration: '760', primaryInfo: '98', secondaryInfo: '---' };
  const a = cookingActivityFromPush(cookStatePayload(flat));
  assert.strictEqual(a.state, 'RUNNING');
  assert.strictEqual(a.recipeName, 'Risotto');
  assert.strictEqual(a.remainingSeconds, 760);
  assert.strictEqual(a.currentTemperature, 98);
  assert.strictEqual(a.targetTemperature, null);
  const nested = cookStatePayload({ cookingActivity: JSON.stringify(flat) });
  assert.strictEqual(nested.deviceId, 'd1');
});
