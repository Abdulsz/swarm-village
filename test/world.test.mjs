import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Load the same Pixi bundle as the browser, with plain textures in place of
// canvas painting. The navigation grid still uses the real asset manifest.
const url = path => new URL(path, import.meta.url);
const pixi = url('../node_modules/pixi.js/dist/pixi.mjs');
globalThis.navigator ??= { userAgent: '' }; // Node 18
globalThis.matchMedia = () => ({ matches: false });
const { Container, Graphics, Texture } = await import(pixi);
const source = readFileSync(url('../public/js/world.js'), 'utf8')
  .replace('/vendor/pixi.mjs', pixi.href)
  .replace('./config.js', url('../public/js/config.js').href)
  .replace('./textures.js', 'data:text/javascript,');
const { World, idx } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const { R } = await import('../public/js/config.js');
const manifest = JSON.parse(readFileSync(url('../public/assets/manifest.json'), 'utf8'));
const art = {};
for (const [group, items] of Object.entries(manifest)) {
  art[group] = Object.fromEntries(Object.keys(items).map(key => [key, Texture.WHITE]));
}

function village() {
  const world = new World({ world: new Container(), cliffs: new Container(), groundTop: new Container() }, art);
  world.shadows = new Graphics();
  world.buildEdges();
  world.placeCity();
  world.placeMountains();
  world.placeNature();
  world.placeLotMarkers();
  return world;
}

test('the waterfront appends four reusable guild plots after the shared island plots', () => {
  const world = village();
  assert.deepEqual(world.lots.slice(0, 16).map(({ cx, cy }) => [cx, cy]), [
    [13, 5], [5, 13], [13, -5], [-5, 13], [13, 10], [10, 13], [-13, 5], [5, -13],
    [13, -10], [-10, 13], [-13, -5], [-5, -13], [-13, 10], [10, -13], [-13, -10], [-10, -13],
  ]);
  assert.equal(world.lots.length, 20);
  for (let i = 0; i < 16; i++) world.claimLot('inner-' + i);
  for (const lot of world.lots.slice(16)) {
    assert.equal(world.kind[idx(...lot.stand)], 'road');
    assert.equal(world.kind[idx(...lot.spur)], 'path');
    assert.equal(world.claimLot('shore-' + lot.cx + '-' + lot.cy), lot);
    assert.equal(lot.marker.visible, false);
    assert.equal(world.walkable(lot.cx, lot.cy), false);
    assert.equal(world.walkable(...lot.stand), true);
    world.releaseLot(lot);
    assert.equal(lot.marker.visible, true);
    assert.equal(world.walkable(lot.cx, lot.cy), true);
    assert.equal(world.claimLot('replacement-' + lot.cx + '-' + lot.cy), lot);
  }
});

test('a full village leaves every plot, destination and harbor landing reachable', () => {
  const world = village();
  for (let i = 0; i < 34; i++) assert.ok(world.claimLot('agent-' + i));
  assert.equal(world.hasRoom(), false);
  assert.equal(world.claimLot('extra'), null);
  for (const cell of [[16, R], ...world.lots.map(l => l.stand), ...world.pois.map(p => [p.x, p.y])]) {
    assert.ok(world.walkable(...cell), 'blocked destination ' + cell);
    assert.ok(world.findPath(world.gate, cell), 'unreachable destination ' + cell);
  }
  for (let along = 0; along <= 17; along++) {
    assert.ok(world.walkable(R, along));
    assert.ok(world.walkable(along, R));
  }
  for (let y = 21; y <= 23; y++) for (let x = 23; x <= R; x++) {
    assert.equal(world.walkable(x, y), false, 'spillway must stay clear');
  }
});
