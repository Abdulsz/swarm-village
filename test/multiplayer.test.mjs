import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { setImmediate as flush } from 'node:timers/promises';

// config.js also exports a reduced-motion preference for the renderer.
globalThis.matchMedia = () => ({ matches: false });
const { Multiplayer, COMMONS, PAIR_ROOM } = await import('../public/js/multiplayer.js');
const { HEROES } = await import('../public/js/config.js');
delete globalThis.matchMedia;

const home = { id: 'home', name: 'Kai', avatar: 'bard', is_open: false };
const host = { id: 'host', name: 'Ari', avatar: 'smith', is_open: true };
const session = { user: { id: home.id } };
const ok = data => ({ data, error: null });
const fail = code => ({ error: { code, message: 'sensitive backend detail' } });
const friend = { id: 'friend', name: 'Bo', avatar: 'monk', x: 1, y: 1 };
// Company in the room keeps polling at the fast two-second cadence.
const room = (island, extra = {}) => ok({ island: { ...island }, players: [friend], messages: [], ...extra });

function harness(t) {
  const calls = [], snapshots = [], errors = [], signOuts = [], authCalls = [], listeners = [];
  const timers = new Map();
  const storage = new Map();
  const state = { disconnects: 0, snapshots, errors, calls, signOuts, authCalls };
  const responses = {
    village_me: () => ok(home),
    village_save: args => ok({ ...home, is_open: args.p_open }),
    village_sync: args => room(args.p_island === host.id ? host : home),
  };
  const auth = {
    getSession: () => ok({ session }),
    signInWithPassword: args => { authCalls.push(['signInWithPassword', args]); return ok({ session }); },
    signUp: args => { authCalls.push(['signUp', args]); return ok({ session: null }); },
    signInAnonymously: args => {
      authCalls.push(['signInAnonymously', args]);
      return ok({ session: { user: { id: home.id, is_anonymous: true } } });
    },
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
  const document = {
    hidden: false,
    addEventListener: (type, fn) => { if (type === 'visibilitychange') listeners.push(fn); },
  };
  state.setHidden = hidden => { document.hidden = hidden; listeners.forEach(fn => fn()); };
  const globals = {
    supabase: sdk, crypto: webcrypto, document,
    sessionStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    ...(t.localStorage && { localStorage: t.localStorage }),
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
  assert.deepEqual(await h.client.signIn('a@example.invalid', 'test'), { id: home.id, profile: null, isGuest: false });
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

test('a CAPTCHA token reaches Supabase Auth only when provided', async t => {
  const h = harness(t);
  await h.client.signIn('a@example.invalid', 'pw');
  await h.client.signIn('a@example.invalid', 'pw', 'turnstile-token');
  await h.client.signUp('a@example.invalid', 'pw', 'turnstile-token');
  await h.client.signUp('a@example.invalid', 'pw', '');
  assert.deepEqual(h.authCalls, [
    ['signInWithPassword', { email: 'a@example.invalid', password: 'pw' }],
    ['signInWithPassword', { email: 'a@example.invalid', password: 'pw', options: { captchaToken: 'turnstile-token' } }],
    ['signUp', { email: 'a@example.invalid', password: 'pw', options: { captchaToken: 'turnstile-token' } }],
    ['signUp', { email: 'a@example.invalid', password: 'pw' }],
  ]);
  h.auth.signInWithPassword = () => fail('captcha_failed');
  await assert.rejects(h.client.signIn('a@example.invalid', 'pw', 'stale'), /human check/);
});

test('guests get a generated profile, are flagged, and cannot open an island', async t => {
  const h = harness(t);
  h.responses.village_me = () => ok(null);
  h.responses.village_save = args => ok({ ...home, name: args.p_name, avatar: args.p_avatar, is_open: args.p_open });
  const login = await h.client.guest(undefined, 'turnstile-token');
  assert.deepEqual(h.authCalls, [['signInAnonymously', { options: { captchaToken: 'turnstile-token' } }]]);
  assert.equal(login.isGuest, true);
  assert.equal(h.client.isGuest, true);
  const [name, params] = h.calls.at(-1);
  assert.equal(name, 'village_save');
  assert.match(params.p_name, /^Guest-\d{4}$/);
  assert.ok(Object.hasOwn(HEROES, params.p_avatar));
  assert.equal(params.p_open, false);
  assert.equal(login.profile.name, params.p_name);
  await assert.rejects(h.client.save({ ...home, is_open: true }), /account/);
  assert.equal(h.calls.filter(([rpc]) => rpc === 'village_save').length, 1);

  const named = harness(t);
  named.responses.village_me = () => ok(null);
  await named.client.guest('Wren');
  assert.deepEqual(named.authCalls, [['signInAnonymously', {}]]);
  assert.equal(named.calls.at(-1)[1].p_name, 'Wren');
  await assert.rejects(named.client.guest('<b>'), /one line/);
  named.auth.signInAnonymously = () => fail('anonymous_provider_disabled');
  await assert.rejects(named.client.guest(), /Guest chat is currently disabled/);
});

test('the Harbor Commons is a room without a host', async t => {
  const h = harness(t);
  await h.client.resume();
  const commons = { id: COMMONS, name: 'Harbor Commons', avatar: null, is_open: true, commons: true, url: '' };
  h.responses.village_sync = args => room(args.p_island === COMMONS ? commons : home);
  const snapshot = await h.client.commons();
  assert.deepEqual(h.calls.at(-1), ['village_sync', { p_island: COMMONS, p_x: 0, p_y: 6 }]);
  assert.equal(snapshot.island.commons, true);
  assert.equal(snapshot.refused, null);
  assert.equal(snapshot.match, null);
  h.responses.village_say = () => ok(null);
  await h.client.say('Hello, builders');
  assert.deepEqual(h.calls.at(-1), ['village_say', { p_island: COMMONS, p_body: 'Hello, builders' }]);

  h.responses.village_commons = () => ok({ ...commons, players: 7 });
  assert.deepEqual(await h.client.commonsStatus(), { id: COMMONS, name: 'Harbor Commons', players: 7 });
  h.responses.village_commons = () => fail('PT429');
  assert.deepEqual(await h.client.commonsStatus(), { id: COMMONS, name: 'Harbor Commons', players: 7 });
  h.responses.village_list = () => ok([{ ...host, visitors: 1 }]);
  await h.client.list();
  h.responses.village_list = () => fail('PT429');
  assert.deepEqual(await h.client.list(), [{ ...host, visitors: 1, url: '' }]);
});

test('a refused visit reports why, and the host can remove a visitor', async t => {
  const h = harness(t);
  await h.client.resume();
  h.responses.village_sync = () => room(home, { refused: 'banned' });
  const refused = await h.client.visit(host.id);
  assert.equal(refused.island.id, home.id);
  assert.equal(refused.refused, 'banned');
  h.responses.village_sync = () => room(home, { refused: '<script>' });
  await h.tick();
  assert.equal(h.snapshots.at(-1).refused, null);

  await assert.rejects(h.client.kick(home.id), /another player/);
  await h.client.kick(friend.id);
  assert.deepEqual(h.calls.at(-1), ['village_kick', { p_player: friend.id }]);
  await h.tick(0);
  h.responses.village_kick = () => fail('PT404');
  await assert.rejects(h.client.kick(friend.id), /no longer on your island/);
});

test('matching, partner chat, partner leaving and skip', async t => {
  const h = harness(t);
  await h.client.resume();
  const partner = { id: 'p1', name: 'Nia', avatar: 'ranger', secret: 'dropped' };
  h.responses.village_match = () => ok({ status: 'waiting' });
  assert.deepEqual(await h.client.match(), { status: 'waiting' });
  // Matching needs a heartbeat, so a player who is nowhere starts at home.
  assert.deepEqual(h.calls.slice(-2).map(([rpc]) => rpc), ['village_match', 'village_sync']);
  await assert.rejects(h.client.sayToPartner('Hi'), /partner has left/);

  const matched = { state: 'matched', partner_left: false, room: 42, partner, messages: [{ id: 1, body: 'Hey' }] };
  h.responses.village_sync = () => room(home, { match: matched });
  await h.tick();
  const snapshot = h.snapshots.at(-1);
  assert.deepEqual(snapshot.match, { ...matched, partner: { id: 'p1', name: 'Nia', avatar: 'ranger', busy: null } });
  h.responses.village_say = () => ok(null);
  await h.client.sayToPartner(' Hi Nia ');
  assert.deepEqual(h.calls.at(-1), ['village_say', { p_island: PAIR_ROOM, p_body: 'Hi Nia' }]);
  await h.tick(0);

  h.responses.village_sync = () => room(home, { match: { ...matched, state: 'partner_left', partner_left: true } });
  await h.tick();
  assert.equal(h.snapshots.at(-1).match.partner_left, true);
  await assert.rejects(h.client.sayToPartner('Still there?'), /partner has left/);

  h.responses.village_skip = () => ok({ status: 'matched', room: 43, partner: { id: 'p2', name: 'Oz', avatar: 'monk' } });
  assert.deepEqual(await h.client.skip(), {
    status: 'matched', room: 43, partner: { id: 'p2', name: 'Oz', avatar: 'monk', busy: null },
  });
  await h.tick(0);
  // A partner who is not on my island is skipped rather than banned.
  h.responses.village_sync = () => room(home, { match: { ...matched, room: 43, partner: { id: 'p2' } } });
  await h.tick();
  await h.client.kick('p2');
  assert.equal(h.calls.at(-1)[0], 'village_skip');
  await h.tick(0);
  await h.client.unmatch();
  assert.equal(h.calls.at(-1)[0], 'village_unmatch');
  h.responses.village_match = () => fail('PT429');
  await assert.rejects(h.client.match(), /skipping too quickly/);
});

test('polling adapts to company, activity, the chat panel and tab visibility', async t => {
  const h = harness(t);
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  await h.client.resume();
  h.responses.village_sync = args => ok({ island: { ...home }, players: [{ ...friend, id: home.id }], messages: [] });
  await h.client.visit(home.id);
  // Alone but recently active: five seconds. Alone and idle: ten.
  assert.deepEqual([...h.timers.values()], [5000]);
  now += 61_000;
  await h.tick(5000);
  assert.deepEqual([...h.timers.values()], [10000]);
  // Company, idle, chat closed: five seconds. Opening chat: two.
  h.responses.village_sync = () => room(home);
  await h.tick(10000);
  assert.deepEqual([...h.timers.values()], [5000]);
  h.client.setChatOpen(true);
  assert.deepEqual([...h.timers.values()], [2000]);
  h.client.setChatOpen(false);
  // A new message counts as activity.
  h.responses.village_sync = () => room(home, { messages: [{ id: 9, body: 'hi' }] });
  await h.tick(2000);
  assert.deepEqual([...h.timers.values()], [2000]);

  // A hidden tab stops polling and catches up when visible again.
  h.setHidden(true);
  await h.tick(2000);
  assert.equal(h.timers.size, 0);
  const calls = h.calls.length;
  h.setHidden(false);
  assert.deepEqual([...h.timers.values()], [0]);
  await h.tick(0);
  assert.equal(h.calls.length, calls + 1);

  // A host keeps a slow heartbeat while hidden so the island stays open.
  await h.client.save({ ...home, is_open: true });
  h.setHidden(true);
  h.responses.village_sync = () => room({ ...home, is_open: true }, { hosting: true });
  await h.tick(2000);
  assert.deepEqual([...h.timers.values()], [20000]);
  h.setHidden(false);
  assert.deepEqual([...h.timers.values()], [2000]);
});

test('a throttled heartbeat backs off silently', async t => {
  const h = harness(t);
  await h.client.resume();
  await h.client.visit(host.id);
  h.responses.village_sync = () => fail('PT429');
  await h.tick();
  await h.tick(4000);
  await h.tick(8000);
  assert.deepEqual(h.errors, []);
  h.responses.village_sync = () => room(host);
  await h.tick(10000);
  assert.equal(h.snapshots.length, 2);
  assert.deepEqual([...h.timers.values()], [2000]);
});

test('the client keeps to ten messages per thirty seconds', async t => {
  const h = harness(t);
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  await h.client.resume();
  await h.client.visit(host.id);
  h.responses.village_say = () => ok(null);
  for (let i = 0; i < 10; i++) {
    await h.client.say('Line ' + i);
    now += 1100;
  }
  await assert.rejects(h.client.say('Eleven'), /wait a few seconds/);
  assert.equal(h.calls.filter(([rpc]) => rpc === 'village_say').length, 10);
  now += 20_000;
  await h.client.say('Later');
  h.responses.village_save = () => fail('PT429');
  await assert.rejects(h.client.save(home), /saving too often/);
});

test('shared towns: sharing is sanitized and throttled, reading is sanitized and friendly', async t => {
  const h = harness(t);
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  assert.equal(await h.client.shareTown([]), undefined);
  assert.equal(h.calls.length, 0, 'nothing is sent before sign-in');
  await h.client.resume();
  const local = [{ guild: 'lodge', progress: 40, prompt: 'private', path: 'C:/secret' }];
  assert.equal(await h.client.shareTown(local), undefined);
  assert.deepEqual(h.calls.at(-1), ['village_town_share', { p_buildings: [{ guild: 'lodge', progress: 40 }] }]);
  const sent = h.calls.length;
  now += 1000;
  await h.client.shareTown(local);
  assert.equal(h.calls.length, sent, 'a share within three seconds is dropped');
  // Stopping is never throttled.
  await h.client.shareTown(null);
  assert.deepEqual(h.calls.at(-1), ['village_town_share', { p_buildings: null }]);
  await h.client.shareTown(undefined);
  assert.deepEqual(h.calls.at(-1), ['village_town_share', { p_buildings: null }]);
  now += 3000;
  await h.client.shareTown([]);
  assert.deepEqual(h.calls.at(-1), ['village_town_share', { p_buildings: [] }]);
  await assert.rejects(h.client.shareTown([{ guild: 'lodge', progress: 101 }]), /progress/);
  now += 3000;
  h.responses.village_town_share = () => fail('PT429');
  assert.equal(await h.client.shareTown(local), undefined);
  assert.deepEqual(h.errors, []);
  now += 3000;
  h.responses.village_town_share = () => fail('P0002');
  await assert.rejects(h.client.shareTown(local), /profile/);

  h.responses.village_town = ({ p_player }) => ok({
    id: p_player, name: 'Bo', avatar: 'monk', title: 'secret', url: 'https://x.invalid',
    buildings: [{ guild: 'forge', progress: 100, prompt: 'x' }, { guild: 'nope', progress: 5 },
      { guild: 'lodge', progress: 7.5 }, null, { guild: 'stage', progress: 0 }],
    working: 99, total: '2',
  });
  assert.deepEqual(await h.client.town(friend.id), {
    id: friend.id, name: 'Bo', avatar: 'monk',
    buildings: [{ guild: 'forge', progress: 100 }, { guild: 'stage', progress: 0 }], working: 2, total: 2,
  });
  assert.deepEqual(h.calls.at(-1), ['village_town', { p_player: friend.id }]);
  h.responses.village_town = () => ok({ id: friend.id, buildings: 'x', working: -4, total: null });
  const empty = await h.client.town(friend.id);
  assert.deepEqual([empty.buildings, empty.working, empty.total], [[], 0, 0]);
  h.responses.village_town = () => ok({ id: 'someone-else', buildings: [] });
  await assert.rejects(h.client.town(friend.id), /isn't sharing their town/);
  h.responses.village_town = () => fail('PT404');
  await assert.rejects(h.client.town(friend.id), /^Error: That builder isn't sharing their town right now\.$/);
  h.responses.village_town = () => fail('PT429');
  await assert.rejects(h.client.town(friend.id), error => error.rateLimited === true);
});

test('busy summaries in snapshots are reduced to two whole numbers', async t => {
  const h = harness(t);
  await h.client.resume();
  const players = [
    { ...friend, busy: { working: 2, total: 3, buildings: [{ guild: 'forge' }], title: 'secret' } },
    { ...friend, id: 'b', busy: { working: '40', total: 99 } },
    { ...friend, id: 'c', busy: 'busy' },
    { ...friend, id: 'd' },
  ];
  const partner = { id: 'p1', name: 'Nia', avatar: 'ranger', busy: { working: 1.7, total: 4, url: 'x' } };
  h.responses.village_sync = () => room(home, {
    players, match: { state: 'matched', room: 1, partner, messages: [] },
  });
  const snapshot = await h.client.visit(home.id);
  assert.deepEqual(snapshot.players.map(p => p.busy), [{ working: 2, total: 3 }, { working: 16, total: 16 }, null, null]);
  assert.deepEqual(snapshot.match.partner, { id: 'p1', name: 'Nia', avatar: 'ranger', busy: { working: 1, total: 4 } });
  h.responses.village_match = () => ok({ status: 'matched', room: 2, partner: { ...partner, busy: null } });
  assert.deepEqual((await h.client.match()).partner, { id: 'p1', name: 'Nia', avatar: 'ranger', busy: null });
});

test('blocking a partner ends the pair and skips; blocking anyone else just blocks', async t => {
  const h = harness(t);
  await h.client.resume();
  await assert.rejects(h.client.block(home.id), /another player/);
  await h.client.visit(home.id);
  assert.equal(await h.client.block(friend.id), undefined);
  assert.deepEqual(h.calls.at(-1), ['village_block', { p_player: friend.id }]);
  h.responses.village_sync = () => room(home, {
    match: { state: 'matched', room: 5, partner: { id: 'p1', name: 'Nia', avatar: 'ranger' }, messages: [] },
  });
  await h.tick();
  h.responses.village_skip = () => ok({ status: 'waiting' });
  assert.deepEqual(await h.client.block('p1'), { status: 'waiting' });
  assert.deepEqual(h.calls.slice(-2).map(([rpc]) => rpc), ['village_block', 'village_skip']);
  h.responses.village_block = () => fail('PT429');
  await assert.rejects(h.client.block('p9'), /blocking too quickly/);
  h.responses.village_sync = () => room(host);
  await h.client.visit(host.id);
  h.responses.village_say = () => fail('PT403');
  await assert.rejects(h.client.say('Hi'), /muted/);
});

test('a guest session is shared by every tab instead of minting a new guest', async t => {
  const shared = new Map();
  t.localStorage = { getItem: k => shared.get(k) ?? null, setItem: (k, v) => shared.set(k, v) };
  const first = harness(t);
  first.responses.village_me = () => ok(null);
  await first.client.guest('Wren');
  assert.equal(first.options.auth.storage, t.localStorage);
  assert.equal(first.options.auth.storageKey, 'swarm-village-example.invalid-guest');
  assert.deepEqual(first.authCalls.map(([name]) => name), ['signInAnonymously']);

  // The SDK persisted the session under that key; a second tab finds it.
  shared.set('swarm-village-example.invalid-guest', '{"session":"stored"}');
  const second = harness(t);
  second.auth.getSession = () => ok({ session: { user: { id: home.id, is_anonymous: true } } });
  const login = await second.client.guest();
  assert.equal(login.isGuest, true);
  assert.deepEqual(second.authCalls, [], 'no new anonymous user');
  assert.equal(second.calls.filter(([rpc]) => rpc === 'village_save').length, 0);

  // Resume finds the shared guest when this tab has no email session.
  const third = harness(t);
  const sessions = [null, { user: { id: home.id, is_anonymous: true } }];
  third.auth.getSession = () => ok({ session: sessions.shift() });
  assert.equal((await third.client.resume()).isGuest, true);
  assert.equal(third.options.auth.storage, t.localStorage);

  // Email sessions stay per tab.
  const email = harness(t);
  await email.client.signIn('a@example.invalid', 'pw');
  assert.equal(email.options.auth.storage, sessionStorage);
});
