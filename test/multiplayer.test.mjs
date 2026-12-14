import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { setImmediate as flush } from 'node:timers/promises';

// config.js also exports a reduced-motion preference for the renderer.
globalThis.matchMedia = () => ({ matches: false });
const { Multiplayer } = await import('../public/js/multiplayer.js');
delete globalThis.matchMedia;

const home = { id: 'home', name: 'Kai', avatar: 'bard', is_open: false };
const host = { id: 'host', name: 'Ari', avatar: 'smith', is_open: true };
const session = { user: { id: home.id } };
const ok = data => ({ data, error: null });
const fail = code => ({ error: { code, message: 'sensitive backend detail' } });
const room = island => ok({ island: { ...island }, players: [], messages: [] });

function harness(t) {
  const calls = [], snapshots = [], errors = [], signOuts = [];
  const timers = new Map();
  const storage = new Map();
  const state = { disconnects: 0, snapshots, errors, calls, signOuts };
  const responses = {
    village_me: () => ok(home),
    village_save: args => ok({ ...home, is_open: args.p_open }),
    village_sync: args => room(args.p_island === host.id ? host : home),
  };
  const auth = {
    getSession: () => ok({ session }),
    signInWithPassword: () => ok({ session }),
    signUp: () => ok({ session: null }),
    signOut: async options => { signOuts.push(options); state.authChange('SIGNED_OUT'); },
    onAuthStateChange: fn => { state.authChange = fn; },
  };
  const sdk = {
    createClient(url, key, options) {
      state.options = options;
      return {
        auth,
        rpc(name, args) {
          calls.push([name, args]);
          return responses[name]?.(args) ?? ok(null);
        },
      };
    },
  };
  const globals = {
    supabase: sdk, crypto: webcrypto,
    sessionStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    setTimeout: (fn, delay) => { timers.set(fn, delay); return fn; },
    clearTimeout: fn => timers.delete(fn),
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  const client = new Multiplayer({ url: 'https://example.invalid', key: 'test' }, {
    onSnapshot: s => snapshots.push(s),
    onError: e => errors.push(e.message),
    onDisconnect: () => state.disconnects++,
  });
  async function tick(delay = 2000) {
    assert.equal(timers.size, 1, 'exactly one polling loop');
    const [[fn, ms]] = timers;
    assert.equal(ms, delay);
    timers.delete(fn);
    fn();
    await flush();
  }
  return Object.assign(state, { client, responses, auth, timers, tick });
}

test('only explicit login restores tab auth, and a profile does not broadcast presence', async t => {
  const h = harness(t);
  assert.equal(h.options, undefined);
  h.auth.getSession = () => ok({ session: null });
  assert.equal(await h.client.resume(), null);
  assert.equal(h.options.auth.storage, sessionStorage);
  assert.equal(h.options.auth.persistSession, true);
  assert.equal(h.options.auth.detectSessionInUrl, false);
  assert.deepEqual(await h.client.signUp('a@example.invalid', 'test'), { confirmation: true });
  assert.equal(h.calls.length, 0);
  h.responses.village_me = () => ok(null);
  assert.deepEqual(await h.client.signIn('a@example.invalid', 'test'), { id: home.id, profile: null });
  assert.deepEqual(h.calls.map(([rpc]) => rpc), ['village_me']);
  assert.equal(h.timers.size, 0);
});

test('unknown authentication failures and RPC errors never expose raw backend errors', async t => {
  const h = harness(t);
  h.auth.signInWithPassword = () => fail('invalid_credentials');
  await assert.rejects(h.client.signIn(), /Check your email/);
  h.auth.signUp = () => { throw new Error('sensitive backend detail'); };
  await assert.rejects(h.client.signUp(), /Could not reach/);
  await h.client.resume();
  h.responses.village_list = () => fail('unknown');
  await assert.rejects(h.client.list(), /Could not reach/);
});

test('sharing is opt-in, building updates never include local agent fields or change visibility', async t => {
  const h = harness(t);
  await h.client.resume();
  const buildings = [{ guild: 'lodge', progress: 40, prompt: 'private', path: 'private' }];
  const profile = { ...home, is_open: 'true', buildings, owner: 'private' };
  await h.client.save(profile);
  await h.client.build(buildings);
  assert.deepEqual(h.calls.at(-1), ['village_save', {
    p_name: 'Kai', p_avatar: 'bard', p_open: false, p_title: '', p_description: '', p_url: '', p_buildings: [],
  }]);
  await h.client.save({ ...profile, is_open: true });
  const safe = [{ guild: 'lodge', progress: 40 }];
  assert.deepEqual(h.calls.at(-1)[1].p_buildings, safe);
  await h.client.build(buildings);
  assert.deepEqual(h.calls.at(-1), ['village_build', { p_buildings: safe }]);
  const close = h.client.save(home);
  await Promise.all([close, h.client.build(buildings)]);
  assert.equal(h.calls.at(-1)[0], 'village_save');
  for (const url of ['javascript:alert(1)', 'https://user:pass@example.com', 'http://example.com']) {
    await assert.rejects(h.client.save({ ...profile, url }), /HTTPS/);
  }
  await assert.rejects(h.client.save({ ...profile, avatar: '__proto__' }), /avatar/);
  await assert.rejects(h.client.save({ ...host, buildings: [{ guild: 'lodge', progress: 101 }] }), /progress/);
});

test('discovery excludes closed villages and self, movement batches, and closed hosts return us home', async t => {
  const h = harness(t);
  await h.client.resume();
  h.responses.village_list = () => ok([
    { ...home, is_open: true }, { ...host, id: 'closed', is_open: false },
    { ...host, visitors: 2, url: 'javascript:alert(1)' },
  ]);
  assert.deepEqual(await h.client.list(), [{ ...host, visitors: 2, url: '' }]);
  const first = await h.client.visit(host.id);
  assert.deepEqual(h.snapshots, [first]);
  h.client.move(1, 2);
  h.client.move(45, -5.8);
  assert.deepEqual(h.calls.at(-1), ['village_sync', { p_island: host.id, p_x: 0, p_y: 6 }]);
  h.responses.village_sync = () => room(home);
  await h.tick();
  assert.deepEqual(h.calls.at(-1)[1], { p_island: host.id, p_x: 26, p_y: -6 });
  await h.tick();
  assert.deepEqual(h.calls.at(-1)[1], { p_island: home.id, p_x: 0, p_y: 6 });
  assert.equal(h.snapshots.length, 3);
});

test('chat is room-bound, rate limited and refreshed immediately', async t => {
  const h = harness(t);
  await h.client.resume();
  await assert.rejects(h.client.say('Hi'), /open village/);
  await h.client.visit(host.id);
  await assert.rejects(h.client.say('x'.repeat(241)), /240/);
  await assert.rejects(h.client.say('<html>'), /one line/);
  h.responses.village_say = () => fail('PT409');
  await assert.rejects(h.client.say('Hi'), /open village/);
  h.responses.village_say = () => ok(null);
  await h.client.say('  Hi  ');
  assert.deepEqual(h.calls.at(-1), ['village_say', { p_island: host.id, p_body: 'Hi' }]);
  await assert.rejects(h.client.say('Hi'), /second/);
  await h.tick(0);
  assert.equal(h.snapshots.length, 2);
});

test('a delayed heartbeat cannot publish stale data or put a signed out player back online', async t => {
  const h = harness(t);
  await h.client.resume();
  await h.client.visit(host.id);
  let resolve;
  h.responses.village_sync = () => new Promise(done => { resolve = done; });
  await h.tick();
  const signingOut = h.client.signOut();
  assert.equal(h.timers.size, 0);
  resolve(room(host));
  await signingOut;
  assert.equal(h.snapshots.length, 1);
  assert.equal(h.calls.at(-1)[0], 'village_leave');
  assert.deepEqual(h.signOuts, [{ scope: 'local' }]);
  assert.equal(h.disconnects, 0);
  assert.equal(h.timers.size, 0);
  await assert.rejects(h.client.list(), /Sign in/);
});

test('a temporary failure backs off and recovers, an expired session stops all polling', async t => {
  const h = harness(t);
  await h.client.resume();
  await h.client.visit(host.id);
  h.responses.village_sync = () => fail('unknown');
  await h.tick();
  assert.match(h.errors[0], /Could not reach/);
  h.responses.village_sync = () => room(host);
  await h.tick(4000);
  assert.equal(h.snapshots.length, 2);
  h.responses.village_sync = () => fail('42501');
  await h.tick();
  assert.equal(h.disconnects, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.signOuts, [{ scope: 'local' }]);
});

test('a failed visit resumes polling in the previous room at the previous position', async t => {
  const h = harness(t);
  await h.client.resume();
  await h.client.visit(host.id);
  h.client.move(5, 8);
  h.responses.village_sync = ({ p_island }) => {
    if (p_island !== host.id) throw new Error('network failure');
    return room(host);
  };
  await assert.rejects(h.client.visit('distant-island'), /Could not reach/);
  assert.deepEqual(h.calls.at(-1)[1], { p_island: 'distant-island', p_x: 0, p_y: 6 });
  assert.equal(h.snapshots.length, 1);
  await h.tick();
  assert.deepEqual(h.calls.at(-1)[1], { p_island: host.id, p_x: 5, p_y: 8 });
  assert.deepEqual(h.snapshots.map(s => s.island.id), [host.id, host.id]);
});

test('a queued chat cannot follow a player to another room', async t => {
  const h = harness(t);
  await h.client.resume();
  await h.client.visit(host.id);
  const message = h.client.say('Hello, Ari!');
  const goingHome = h.client.visit(home.id);
  await assert.rejects(message, /open village/);
  await goingHome;
  await assert.rejects(h.client.say('Hello?'), /open village/);
  assert.equal(h.calls.some(([name]) => name === 'village_say'), false);
  h.authChange('SIGNED_OUT');
  assert.equal(h.timers.size, 0);
  assert.equal(h.disconnects, 1);
});
