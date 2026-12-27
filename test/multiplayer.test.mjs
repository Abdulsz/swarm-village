import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { setImmediate as flush } from 'node:timers/promises';

// config.js also exports a reduced-motion preference for the renderer.
globalThis.matchMedia = () => ({ matches: false });
const { Multiplayer, COMMONS, PAIR_ROOM } = await import('../public/js/multiplayer.js');
const { HEROES } = await import('../public/js/config.js');
delete globalThis.matchMedia;

const RELAY = 'https://relay.example.invalid';
const PREFIX = 'swarm-village-relay.example.invalid';
const GUEST_KEY = PREFIX + '-guest';
const realNow = Date.now;
const home = { id: 'home', name: 'Kai', avatar: 'bard', is_open: false };
const host = { id: 'host', name: 'Ari', avatar: 'smith', is_open: true };
// Relay replies: { status, body }.
const ok = data => ({ status: data === undefined ? 204 : 200, body: data });
const fail = (code, status = code === 'PT429' || code === 'rate_limited' ? 429 : 400) =>
  ({ status, body: { code, message: 'sensitive backend detail' } });
const friend = { id: 'friend', name: 'Bo', avatar: 'monk', x: 1, y: 1 };
// Company in the room keeps polling at the fast two-second cadence.
const room = (island, extra = {}) => ok({ island: { ...island }, players: [friend], messages: [], ...extra });
const memoryStorage = (map = new Map()) => ({
  map,
  getItem: k => map.get(k) ?? null,
  setItem: (k, v) => map.set(k, String(v)),
  removeItem: k => map.delete(k),
});

// A fake relay behind a stubbed fetch, plus fake timers, storage and document.
// options.signedIn (default true) stores an email session for this tab, as if
// the player had signed in before, so resume() restores it.
function harness(t, { signedIn = true, relay = RELAY, relayId } = {}) {
  const calls = [], snapshots = [], errors = [], signOuts = [], authCalls = [], refreshes = [], requests = [];
  const listeners = [], storageListeners = [];
  const timers = new Map();
  const tabStorage = memoryStorage();
  const state = { disconnects: 0, snapshots, errors, calls, signOuts, authCalls, refreshes, requests, tabStorage };
  // Issued tokens: access token -> user, refresh token -> user.
  let issued = 0;
  const access = new Map(), refresh = new Map();
  state.issue = (user, expiresIn = 3600) => {
    issued++;
    const session = {
      access_token: 'at-' + issued, refresh_token: 'rt-' + issued,
      expires_at: Math.floor(realNow() / 1000) + expiresIn, token_type: 'bearer', user: { ...user, email: 'x' },
    };
    access.set(session.access_token, user);
    refresh.set(session.refresh_token, user);
    return session;
  };
  state.revokeAccess = () => access.clear();
  state.revokeRefresh = () => refresh.clear();
  const responses = {
    village_me: () => ok(home),
    village_save: args => ok({ ...home, is_open: args.p_open }),
    village_sync: args => room(args.p_island === host.id ? host : home),
  };
  const auth = {
    guest: body => { authCalls.push(['guest', body]); return ok(state.issue({ id: home.id, is_anonymous: true })); },
    password: body => { authCalls.push(['password', body]); return ok(state.issue({ id: home.id, is_anonymous: false })); },
    signup: body => { authCalls.push(['signup', body]); return ok({ confirmation: true }); },
    refresh: body => {
      refreshes.push(body.refresh_token);
      const user = refresh.get(body.refresh_token);
      if (!user) return fail('refresh_token_not_found');
      refresh.delete(body.refresh_token);
      return ok(state.issue(user));
    },
    logout: (body, token) => { signOuts.push(token); return ok(); },
  };
  async function fetch(url, init) {
    requests.push({ url, init });
    assert.equal(init.method, 'POST');
    assert.ok(init.signal instanceof AbortSignal, 'every request has a timeout');
    assert.equal(init.credentials, 'omit');
    const path = url.slice(relay.length);
    const body = JSON.parse(init.body);
    const token = init.headers.authorization?.replace(/^Bearer /, '');
    let reply;
    let m;
    if ((m = /^\/v1\/auth\/(\w+)$/.exec(path))) {
      assert.equal(init.headers.authorization === undefined, m[1] !== 'logout');
      reply = await auth[m[1]](body, token);
    } else if ((m = /^\/v1\/rpc\/(\w+)$/.exec(path))) {
      if (!access.has(token)) reply = fail('PGRST303', 401);
      else {
        calls.push([m[1], body]);
        reply = await (responses[m[1]]?.(body) ?? ok(null));
      }
    } else assert.fail('unexpected request ' + url);
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), {
      status: reply.status, headers: { 'content-type': 'application/json' },
    });
  }
  const document = {
    hidden: false,
    addEventListener: (type, fn) => { if (type === 'visibilitychange') listeners.push(fn); },
  };
  state.setHidden = hidden => { document.hidden = hidden; listeners.forEach(fn => fn()); };
  // Another tab changed localStorage.
  state.storageEvent = (key, storageArea) => storageListeners.forEach(fn => fn({ key, storageArea }));
  const globals = {
    fetch, crypto: webcrypto, document,
    sessionStorage: tabStorage,
    // Without a shared localStorage, guest sessions stay in memory.
    localStorage: t.localStorage,
    addEventListener: (type, fn) => { if (type === 'storage') storageListeners.push(fn); },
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
  if (signedIn) {
    tabStorage.setItem(PREFIX, 'tab-1');
    tabStorage.setItem(PREFIX + '-tab-1', JSON.stringify(state.issue({ id: home.id, is_anonymous: false })));
  }
  state.stored = () => {
    const tab = tabStorage.getItem(PREFIX);
    return tab ? JSON.parse(tabStorage.getItem(PREFIX + '-' + tab) ?? 'null') : null;
  };
  state.make = () => new Multiplayer({ relay, relayId }, {
    onSnapshot: s => snapshots.push(s),
    onError: e => errors.push(e.message),
    onDisconnect: () => state.disconnects++,
  });
  const client = state.make();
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
  const h = harness(t, { signedIn: false });
  assert.equal(h.requests.length, 0);
  assert.equal(await h.client.resume(), null);
  assert.equal(h.requests.length, 0, 'nothing stored, nothing sent');
  assert.deepEqual(await h.client.signUp('a@example.invalid', 'test'), { confirmation: true });
  assert.equal(h.calls.length, 0);
  h.responses.village_me = () => ok(null);
  assert.deepEqual(await h.client.signIn('a@example.invalid', 'test'), { id: home.id, profile: null, isGuest: false });
  assert.deepEqual(h.calls.map(([rpc]) => rpc), ['village_me']);
  assert.equal(h.timers.size, 0);
  // The session is kept for this tab only, without extra fields from the relay.
  const stored = h.stored();
  assert.deepEqual(Object.keys(stored).sort(), ['access_token', 'expires_at', 'refresh_token', 'user']);
  assert.deepEqual(stored.user, { id: home.id, is_anonymous: false });
  // Only content-type and the bearer are sent; the RPC carries the access token.
  const last = h.requests.at(-1);
  assert.equal(last.url, RELAY + '/v1/rpc/village_me');
  assert.deepEqual(last.init.headers, { 'content-type': 'application/json', authorization: 'Bearer ' + stored.access_token });
  assert.equal(h.requests[0].url, RELAY + '/v1/auth/signup');
});

test('unknown authentication failures and RPC errors never expose raw backend errors', async t => {
  const h = harness(t);
  h.auth.password = () => fail('invalid_credentials');
  await assert.rejects(h.client.signIn(), /Check your email/);
  h.auth.signup = () => { throw new Error('sensitive backend detail'); };
  await assert.rejects(h.client.signUp(), /Could not reach/);
  await h.client.resume();
  h.responses.village_list = () => fail('unknown');
  await assert.rejects(h.client.list(), /Could not reach/);
  h.responses.village_list = () => ({ status: 500, body: 'not json' });
  await assert.rejects(h.client.list(), error => !/sensitive/.test(error.message) && /Could not reach/.test(error.message));
});

test('relay errors map to friendly messages', async t => {
  const h = harness(t);
  await h.client.resume();
  const cases = [
    [fail('rate_limited'), /Too many requests/, true],
    [fail('forbidden_origin', 403), /not allowed/],
    [fail('not_configured', 503), /not set up/],
    [fail('upstream_error', 502), /trouble/],
    [fail('payload_too_large', 413), /Could not reach/],
  ];
  for (const [reply, message, rateLimited = false] of cases) {
    h.responses.village_list = () => reply;
    await assert.rejects(h.client.list(), error => message.test(error.message) && (error.rateLimited === true) === rateLimited);
  }
  h.responses.village_list = () => { throw new DOMException('timed out', 'TimeoutError'); };
  await assert.rejects(h.client.list(), /timed out/);
  h.auth.guest = () => fail('captcha_failed', 403);
  await assert.rejects(h.client.guest(undefined, 'token'), /human check/);
  // A misconfigured relay address is refused before any request.
  const bad = new Multiplayer({ relay: 'http://relay.example.invalid' });
  await assert.rejects(bad.signIn('a@example.invalid', 'pw'), /not configured/);
});

test('the local page talks to its own /relay proxy', async t => {
  const h = harness(t, { signedIn: false, relay: '/relay' });
  await h.client.signIn('a@example.invalid', 'pw');
  assert.deepEqual(h.requests.map(r => r.url), ['/relay/v1/auth/password', '/relay/v1/rpc/village_me']);
  assert.ok(h.tabStorage.getItem('swarm-village-local-'));
});

test('local sessions are tied to the relay behind /relay', async t => {
  t.localStorage = memoryStorage();
  const a = harness(t, { signedIn: false, relay: '/relay', relayId: 'aaaaaaaaaaaaaaaa' });
  await a.client.guest(undefined, 'token');
  assert.ok(t.localStorage.getItem('swarm-village-local-aaaaaaaaaaaaaaaa-guest'));
  // The Chat button asks this before a client exists: a returning guest needs no human check.
  const { hasSavedGuest } = await import('../public/js/multiplayer.js');
  assert.equal(hasSavedGuest({ relay: '/relay', relayId: 'aaaaaaaaaaaaaaaa' }), true);
  assert.equal(hasSavedGuest({ relay: '/relay', relayId: 'bbbbbbbbbbbbbbbb' }), false);
  // The server now points at a different relay: the saved guest token is not sent there.
  const b = harness(t, { signedIn: false, relay: '/relay', relayId: 'bbbbbbbbbbbbbbbb' });
  assert.ok(!(await b.client.resume()));
  assert.ok(!b.requests.some(r => JSON.stringify(r.init?.headers ?? {}).includes('at-')));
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
  // The stored session is cleared and revoked at the relay with its own token.
  assert.equal(h.signOuts.length, 1);
  assert.equal(h.stored(), null);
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
  // A dead session is forgotten locally; there is nothing left to revoke.
  assert.deepEqual(h.signOuts, []);
  assert.equal(h.stored(), null);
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
});

test('a CAPTCHA token reaches the relay only when provided', async t => {
  const h = harness(t, { signedIn: false });
  await h.client.signIn('a@example.invalid', 'pw');
  await h.client.signIn('a@example.invalid', 'pw', 'turnstile-token');
  await h.client.signUp('a@example.invalid', 'pw', 'turnstile-token');
  await h.client.signUp('a@example.invalid', 'pw', '');
  assert.deepEqual(h.authCalls, [
    ['password', { email: 'a@example.invalid', password: 'pw' }],
    ['password', { email: 'a@example.invalid', password: 'pw', captchaToken: 'turnstile-token' }],
    ['signup', { email: 'a@example.invalid', password: 'pw', captchaToken: 'turnstile-token' }],
    ['signup', { email: 'a@example.invalid', password: 'pw' }],
  ]);
  h.auth.password = () => fail('captcha_failed', 403);
  await assert.rejects(h.client.signIn('a@example.invalid', 'pw', 'stale'), /human check/);
  assert.throws(() => h.client.signIn('a@example.invalid', 'pw', 42), /human check/);
});

test('guests get a generated profile, are flagged, and cannot open an island', async t => {
  const h = harness(t, { signedIn: false });
  h.responses.village_me = () => ok(null);
  h.responses.village_save = args => ok({ ...home, name: args.p_name, avatar: args.p_avatar, is_open: args.p_open });
  const login = await h.client.guest(undefined, 'turnstile-token');
  assert.deepEqual(h.authCalls, [['guest', { captchaToken: 'turnstile-token' }]]);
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

  const named = harness(t, { signedIn: false });
  named.responses.village_me = () => ok(null);
  await named.client.guest('Wren');
  assert.deepEqual(named.authCalls, [['guest', {}]]);
  assert.equal(named.calls.at(-1)[1].p_name, 'Wren');
  await assert.rejects(named.client.guest('<b>'), /one line/);
  named.auth.guest = () => fail('anonymous_provider_disabled', 422);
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

test('snapshots carry the online count, or null when the backend has none', async t => {
  const h = harness(t);
  await h.client.resume();
  for (const [online, expected] of [[12, 12], [1, 1], [undefined, null], [0, null], [-3, null], [2.5, null], ['7', null]]) {
    h.responses.village_sync = () => room(home, { online });
    assert.equal((await h.client.visit(home.id)).online, expected);
  }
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

  // Hidden visitors keep their place, then catch up on return.
  h.setHidden(true);
  await h.tick(2000);
  assert.deepEqual([...h.timers.values()], [10000]);
  now += 7000;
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
  assert.deepEqual([...h.timers.values()], [10000]);
  h.setHidden(false);
  assert.deepEqual([...h.timers.values()], [2000]);
});

test('Commons stays online in the background until the player disconnects', async t => {
  const h = harness(t);
  await h.client.resume();
  h.responses.village_sync = () => room({ id: COMMONS, is_open: true });
  await h.client.commons();
  h.setHidden(true);
  await h.tick();
  const before = h.calls.length;
  for (let i = 0; i < 6; i++) await h.tick(10000);
  assert.equal(h.calls.length, before + 6);
  for (const [rpc, args] of h.calls.slice(before)) {
    assert.equal(rpc, 'village_sync');
    assert.equal(args.p_island, COMMONS);
  }
  await h.client.disconnect();
  h.setHidden(false);
  assert.equal(h.timers.size, 0);
  assert.equal(h.calls.at(-1)[0], 'village_leave');
});

test('a hidden one-to-one chat keeps syncing after a transient failure', async t => {
  const h = harness(t);
  await h.client.resume();
  const match = { state: 'matched', room: 42, partner: friend, messages: [] };
  h.responses.village_sync = () => room(home, { match });
  await h.client.visit(home.id);
  h.setHidden(true);
  await h.tick();
  h.responses.village_sync = () => fail('PT429');
  await h.tick(10000);
  h.responses.village_sync = () => room(home, { match });
  await h.tick(10000);
  assert.equal(h.snapshots.at(-1).match.state, 'matched');
  assert.deepEqual([...h.timers.values()], [10000]);
  assert.deepEqual(h.errors, []);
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
  t.localStorage = memoryStorage();
  const first = harness(t, { signedIn: false });
  first.responses.village_me = () => ok(null);
  await first.client.guest('Wren');
  assert.deepEqual(first.authCalls.map(([name]) => name), ['guest']);
  const stored = JSON.parse(t.localStorage.getItem(GUEST_KEY));
  assert.deepEqual(stored.user, { id: home.id, is_anonymous: true });
  assert.equal(first.stored(), null, 'guest sessions are not kept per tab');

  // A second tab finds the stored guest. Its fake relay knows the token too.
  const second = harness(t, { signedIn: false });
  const session = second.issue({ id: home.id, is_anonymous: true });
  t.localStorage.setItem(GUEST_KEY, JSON.stringify(session));
  const login = await second.client.guest();
  assert.equal(login.isGuest, true);
  assert.deepEqual(second.authCalls, [], 'no new anonymous user');
  assert.equal(second.calls.filter(([rpc]) => rpc === 'village_save').length, 0);
  assert.equal(second.requests.at(-1).init.headers.authorization, 'Bearer ' + session.access_token);

  // Resume finds the shared guest when this tab has no email session.
  const third = harness(t, { signedIn: false });
  t.localStorage.setItem(GUEST_KEY, JSON.stringify(third.issue({ id: home.id, is_anonymous: true })));
  assert.equal((await third.client.resume()).isGuest, true);

  // Email sessions stay per tab.
  const email = harness(t, { signedIn: false });
  const guestBefore = t.localStorage.getItem(GUEST_KEY);
  await email.client.signIn('a@example.invalid', 'pw');
  assert.equal(email.stored().user.is_anonymous, false);
  assert.equal(t.localStorage.getItem(GUEST_KEY), guestBefore);
});

test('a token close to expiry is refreshed before the call', async t => {
  const h = harness(t, { signedIn: false });
  h.tabStorage.setItem(PREFIX, 'tab-1');
  h.tabStorage.setItem(PREFIX + '-tab-1', JSON.stringify(h.issue({ id: home.id, is_anonymous: false }, 30)));
  await h.client.resume();
  assert.deepEqual(h.refreshes, ['rt-1']);
  assert.deepEqual(h.requests.map(r => r.url.slice(RELAY.length)), ['/v1/auth/refresh', '/v1/rpc/village_me']);
  assert.equal(h.requests[0].init.headers.authorization, undefined);
  assert.equal(h.stored().access_token, 'at-2');
  assert.equal(h.requests[1].init.headers.authorization, 'Bearer at-2');
});

test('a 401 refreshes once and retries; concurrent 401s share one refresh', async t => {
  const h = harness(t);
  await h.client.resume();
  h.revokeAccess();
  h.responses.village_list = () => ok([]);
  h.responses.village_commons = () => ok({ players: 3 });
  const [list, commons] = await Promise.all([h.client.list(), h.client.commonsStatus()]);
  assert.deepEqual(list, []);
  assert.equal(commons.players, 3);
  assert.deepEqual(h.refreshes, ['rt-1'], 'single-flight refresh');
  assert.equal(h.stored().access_token, 'at-2');
  assert.equal(h.disconnects, 0);
});

test('a session that cannot be refreshed ends cleanly', async t => {
  const h = harness(t);
  await h.client.resume();
  await h.client.visit(host.id);
  h.revokeAccess();
  h.revokeRefresh();
  await h.tick();
  assert.equal(h.disconnects, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.stored(), null);
  assert.deepEqual(h.errors, []);
  await assert.rejects(h.client.list(), /Sign in/);
  // A refresh that fails for a transient reason keeps the session.
  const k = harness(t);
  await k.client.resume();
  k.revokeAccess();
  k.auth.refresh = () => fail('upstream_error', 502);
  await assert.rejects(k.client.list(), /trouble/);
  assert.equal(k.disconnects, 0);
  assert.ok(k.stored());
});

test('guest tabs follow each other: shared refreshes and sign-out', async t => {
  t.localStorage = memoryStorage();
  const h = harness(t, { signedIn: false });
  const tabA = h.client, tabB = h.make();
  h.responses.village_me = () => ok({ ...home });
  await tabA.guest();
  await tabB.guest();
  assert.deepEqual(h.authCalls.map(([name]) => name), ['guest'], 'one guest for both tabs');
  // Tab A refreshes after a 401; tab B uses the new token without refreshing again.
  h.revokeAccess();
  h.responses.village_list = () => ok([]);
  await tabA.list();
  await tabB.list();
  assert.equal(h.refreshes.length, 1);
  assert.equal(h.requests.at(-1).init.headers.authorization, 'Bearer ' + JSON.parse(t.localStorage.getItem(GUEST_KEY)).access_token);
  // Tab A signs out: the shared session is gone, and tab B hears about it.
  await tabA.signOut();
  assert.equal(t.localStorage.getItem(GUEST_KEY), null);
  assert.equal(h.signOuts.length, 1);
  h.storageEvent(GUEST_KEY, t.localStorage);
  assert.equal(h.disconnects, 1);
  await assert.rejects(tabB.list(), /Sign in/);
  // Unrelated keys are ignored.
  h.storageEvent('other', t.localStorage);
  assert.equal(h.disconnects, 1);
});
