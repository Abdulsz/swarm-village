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

test('saved intervals apply to the first clear spell and subsequent ones', () => {
  for (const [interval, min, max] of [['often', 20, 45], ['default', 60, 180], ['rare', 300, 600]]) {
    const samples = [0, .5, .8];
    const w = new Weather('auto', 0, () => samples.shift(), interval);
    assert.equal(w.next, min);
    w.update(min);
    assert.equal(w.next, min + 30);
    w.update(min + 30);
    assert.equal(w.next, min + 30 + min + .8 * (max - min));
  }
});

test('a new fixed wait starts immediately while clear and leaves active rain intact', () => {
  const w = new Weather('auto', 0, () => .5);
  w.setRainInterval('30', 10);
  assert.equal(w.next, 40);
  w.update(40);
  assert.equal(w.raining, true);
  w.setRainInterval('600', 45);
  assert.equal(w.raining, true);
  assert.equal(w.next, 70);
  w.update(70);
  assert.equal(w.raining, false);
  assert.equal(w.next, 670);
});

test('manual weather overrides the saved interval until returning to auto', () => {
  for (const mode of ['clear', 'rain']) {
    const w = new Weather(mode, 0, () => 0, '3600');
    w.update(7200);
    assert.equal(w.raining, mode === 'rain');
    assert.equal(w.next, Infinity);
    w.setMode('auto', 7200);
    assert.equal(w.next, 10800);
  }
});

test('invalid saved intervals restore the default wait', () => {
  for (const interval of [null, '', '0', '-20', 'never', 'Infinity', 'constructor']) {
    const w = new Weather('auto', 10, () => .5, interval);
    assert.equal(w.interval, 'default');
    assert.equal(w.next, 130);
  }
});
