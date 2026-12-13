import test from 'node:test';
import assert from 'node:assert/strict';
import { Weather } from '../public/js/weather.js';

test('auto alternates showers and clear spells with fresh random durations', () => {
  const samples = [0, .5, .75, .25];
  const w = new Weather('auto', 10, () => samples.shift());
  assert.equal(w.next, 70);
  w.update(69.99);
  assert.equal(w.raining, false);
  w.update(70);
  assert.equal(w.raining, true);
  assert.equal(w.next, 100);
  w.update(100);
  assert.equal(w.raining, false);
  assert.equal(w.next, 250);
  w.update(250);
  assert.equal(w.raining, true);
  assert.equal(w.next, 275);
});

test('manual modes cancel scheduled changes until auto is reselected', () => {
  const w = new Weather('auto', 0, () => 0);
  w.setMode('rain', 10);
  w.update(500);
  assert.equal(w.raining, true);
  w.setMode('clear', 501);
  w.update(1000);
  assert.equal(w.raining, false);
  w.setMode('auto', 1001);
  assert.equal(w.next, 1061);
  w.update(1061);
  assert.equal(w.raining, true);
});

test('missing or invalid saved preferences safely fall back to auto', () => {
  for (const mode of [null, undefined, '', 'fog']) {
    const w = new Weather(mode, 1, () => .5);
    assert.equal(w.mode, 'auto');
    assert.equal(w.raining, false);
    assert.equal(w.next, 121);
  }
});
