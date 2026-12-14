import { HEROES, R } from './config.js';

// Destination sentinels understood by the database. Supabase Auth never
// assigns either as a user ID.
export const COMMONS = '00000000-0000-0000-0000-000000000000';
export const PAIR_ROOM = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const GUILDS = new Set(Object.values(HEROES).map(hero => hero.guild));
const SPAWN = { x: 0, y: 6 };
// Polling adapts to what is happening: fast while chatting with company, slow
// when alone or idle, and paused in a hidden tab.
const POLL_MS = 2000;
const QUIET_MS = 5000;
const IDLE_POLL_MS = 10000;
const HIDDEN_KEEPALIVE_MS = 20000;
const IDLE_MS = 60000;
const MAX_BACKOFF_MS = 10000;
const CHAT_WINDOW_MS = 30000;
const CHAT_WINDOW_MAX = 10;
// The database accepts one town share per three seconds per account, and
// considers a town stale two minutes after the last share.
const TOWN_SHARE_MS = 3000;
const MAX_BUILDINGS = 16;
const MATCH_STATES = new Set(['waiting', 'matched', 'partner_left']);
const REFUSALS = new Set(['unavailable', 'banned', 'full']);
const UNSAFE_TEXT = /[<>\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u;
const coordinate = n => Math.max(-R, Math.min(R, Math.round(n)));
const errors = {
  invalid_credentials: 'Check your email and password.',
  email_not_confirmed: 'Confirm your email before signing in.',
  weak_password: 'Choose a stronger password.',
  email_address_invalid: 'Enter a valid email address.',
  email_exists: 'Try signing in with this email instead.',
  over_email_send_rate_limit: 'Please wait before requesting another email.',
  over_request_rate_limit: 'Too many attempts. Please try again later.',
  user_already_exists: 'Try signing in with this email instead.',
  signup_disabled: 'New accounts are currently disabled.',
  email_provider_disabled: 'Email sign-in is currently disabled.',
  anonymous_provider_disabled: 'Guest chat is currently disabled. Sign in with email instead.',
  captcha_failed: 'Complete the human check and try again.',
  user_banned: 'This account cannot sign in right now.',
  session_expired: 'Your session expired. Sign in again.',
  session_not_found: 'Your session expired. Sign in again.',
  refresh_token_not_found: 'Your session expired. Sign in again.',
  validation_failed: 'Check your email and password.',
  request_timeout: 'The request timed out. Please try again.',
  P0002: 'Save your player profile before setting sail.',
  PGRST202: 'Multiplayer is not set up on this server yet.',
  '22023': 'Check your village details and remove any angle brackets or line breaks.',
  PT403: 'Create an account with email to open your island.',
  PT404: 'That player is no longer on your island.',
  PT429: 'Slow down: wait a few seconds before speaking again.',
  PT409: 'Join an open village to chat.',
};
// The same database code means different things for different calls.
const contextual = {
  'village_save:PT429': 'You are saving too often. Wait a minute and try again.',
  'village_match:PT429': 'You are skipping too quickly. Wait a moment and try again.',
  'village_skip:PT429': 'You are skipping too quickly. Wait a moment and try again.',
  'village_sync:PT429': 'Slow down: the harbor is catching up.',
  'village_list:PT429': 'Refreshing too quickly. Wait a few seconds.',
  'village_commons:PT429': 'Refreshing too quickly. Wait a few seconds.',
  'village_town:PT404': "That builder isn't sharing their town right now.",
  'village_town:PT429': 'Looking too quickly. Wait a moment and try again.',
  'village_town_share:PT429': 'Sharing too often. Wait a few seconds.',
  'village_block:PT429': 'You are blocking too quickly. Wait a moment and try again.',
  'village_say:PT403': 'You are muted for a while after reports from other players.',
  'village_say:pair:PT403': 'You are muted for a while after reports from other players.',
  'village_say:pair:PT409': 'Your chat partner has left.',
};

function failure(code, context) {
  const key = context && `${context}:${code}`;
  const message = key && Object.hasOwn(contextual, key) ? contextual[key]
    : Object.hasOwn(errors, code) ? errors[code] : 'Could not reach the village. Please try again.';
  const error = new Error(message);
  if (code === 'PT429') error.rateLimited = true;
  return error;
}

function line(value, label, max, min = 0) {
  const text = typeof value === 'string' ? value.trim() : '';
  const length = [...text].length;
  if (length < min || length > max || UNSAFE_TEXT.test(text)) {
    throw new Error(`${label} must be ${min}–${max} characters on one line, without < or >.`);
  }
  return text;
}

function projectURL(value) {
  if (typeof value !== 'string' || !/^https:\/\/[a-z0-9]/i.test(value) ||
      /[\\\s]/.test(value) || UNSAFE_TEXT.test(value)) return '';
  try {
    const parsed = new URL(value);
    return parsed.username || parsed.password ? '' : value;
  } catch {
    return '';
  }
}

// The only agent-derived values on the wire are guild types and whole percentages.
// In particular, never spread a local agent, task, or session into a request.
function publicBuildings(buildings) {
  if (!Array.isArray(buildings)) throw new Error('Check the list of buildings.');
  return buildings.slice(0, 16).map(building => {
    const { guild, progress } = building ?? {};
    if (!GUILDS.has(guild) || !Number.isInteger(progress) || progress < 0 || progress > 100) {
      throw new Error('Check your building types and progress.');
    }
    return { guild, progress };
  });
}

// Incoming towns are filtered, not trusted: unknown guilds and bad progress drop out.
function townBuildings(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(b => b && GUILDS.has(b.guild) && Number.isInteger(b.progress) &&
      b.progress >= 0 && b.progress <= 100)
    .slice(0, MAX_BUILDINGS).map(({ guild, progress }) => ({ guild, progress }));
}

function buildingCount(value) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_BUILDINGS, n)) : 0;
}

// How busy a builder's shared town is: { working, total } or null.
function busy(value) {
  if (!value || typeof value !== 'object') return null;
  const total = buildingCount(value.total);
  return { working: Math.min(total, buildingCount(value.working)), total };
}

function saveParams(profile) {
  const open = profile.is_open === true;
  const url = line(profile.url, 'Project link', 512);
  if (url && !projectURL(url)) throw new Error('Use an HTTPS project link without credentials.');
  if (typeof profile.avatar !== 'string' || !Object.hasOwn(HEROES, profile.avatar)) {
    throw new Error('Choose a player avatar.');
  }
  return {
    p_name: line(profile.name, 'Name', 24, 2),
    p_avatar: profile.avatar,
    p_open: open,
    p_title: line(profile.title, 'Project title', 64),
    p_description: line(profile.description, 'Project description', 300),
    p_url: url,
    p_buildings: open ? publicBuildings(profile.buildings ?? []) : [],
  };
}

function randomInt(limit) {
  return crypto.getRandomValues(new Uint32Array(1))[0] % limit;
}

function person(value) {
  if (!value || typeof value !== 'object') return null;
  const { id, name, avatar } = value;
  return { id, name, avatar };
}

function partner(value) {
  const who = person(value);
  return who && { ...who, busy: busy(value.busy) };
}

function player(value) {
  return { ...value, busy: busy(value.busy) };
}

// Keep only fields the UI needs, in a fixed shape.
function matchState(value) {
  if (!value || !MATCH_STATES.has(value.state)) return null;
  return {
    state: value.state,
    partner_left: value.state === 'partner_left',
    room: value.room ?? null,
    partner: partner(value.partner),
    messages: Array.isArray(value.messages) ? value.messages : [],
  };
}

function matchResult(value) {
  if (value?.status === 'matched') {
    return { status: 'matched', room: value.room ?? null, partner: partner(value.partner) };
  }
  return { status: 'waiting' };
}

function captchaOptions(captchaToken) {
  if (captchaToken == null || captchaToken === '') return {};
  if (typeof captchaToken !== 'string') throw new Error('Complete the human check and try again.');
  return { options: { captchaToken } };
}

const storagePrefix = url => 'swarm-village-' + new URL(url).host;
const guestKey = url => storagePrefix(url) + '-guest';

// Email sessions live in sessionStorage under a key unique to the tab, which
// also gives the SDK a separate BroadcastChannel per tab, so two tabs can sign
// in to different accounts. A guest session is instead shared by every tab in
// localStorage under one key (and one BroadcastChannel, so token refreshes stay
// in step): opening a tab must not mint another anonymous user. The tradeoff:
// guest tabs share one player, and signing out a guest signs out all its tabs.
function tabAuth(url, guest = false) {
  const auth = { persistSession: false, detectSessionInUrl: false, flowType: 'pkce' };
  try {
    if (guest) {
      const storage = globalThis.localStorage;
      storage.getItem(guestKey(url));
      return { ...auth, storage, storageKey: guestKey(url), persistSession: true };
    }
    const storage = globalThis.sessionStorage;
    const prefix = storagePrefix(url);
    const tab = storage.getItem(prefix) || crypto.randomUUID();
    storage.setItem(prefix, tab);
    return { ...auth, storage, storageKey: prefix + '-' + tab, persistSession: true };
  } catch {
    // Storage blocked by the browser. Keep the session in memory.
    return auth;
  }
}

export class Multiplayer {
  static COMMONS = COMMONS;

  #client;
  #clientIsGuest = false;
  #listening = false;
  #lastTownShare = -Infinity;
  #config;
  #id;
  #guest = false;
  #open = false;
  #island;
  #position = SPAWN;
  #timer;
  #generation = 0;
  #pending = Promise.resolve();
  #lastMessage = -Infinity;
  #sent = [];
  #match = null;
  #players = [];
  #lastMessageId = null;
  #activeAt = 0;
  #chatOpen = false;
  #paused = false;
  #lastList;
  #lastCommons;

  constructor({ url, key }, { onSnapshot, onError, onDisconnect } = {}) {
    this.#config = { url, key };
    this.onSnapshot = onSnapshot;
    this.onError = onError;
    this.onDisconnect = onDisconnect;
  }

  get isGuest() { return this.#guest; }

  // Don't restore credentials or start any network activity until explicit login.
  // Email and guest sessions use different storage, so each has its own client.
  #connect(guest = false) {
    if (this.#client && this.#clientIsGuest === guest) return;
    const { url, key } = this.#config;
    try {
      const client = globalThis.supabase.createClient(url, key, {
        auth: tabAuth(url, guest),
        global: {
          fetch: (input, options) => fetch(input, {
            ...options, signal: options?.signal || AbortSignal.timeout(12000),
          }),
        },
      });
      client.auth.onAuthStateChange(event => {
        if (event === 'SIGNED_OUT' && this.#id && client === this.#client) this.#lostSession();
      });
      this.#client = client;
      this.#clientIsGuest = guest;
    } catch {
      throw new Error('Multiplayer is not configured. Check the Supabase connection.');
    }
    if (!this.#listening) {
      this.#listening = true;
      globalThis.document?.addEventListener?.('visibilitychange', () => this.#visibilityChanged());
    }
  }

  #hasGuestSession() {
    try {
      return Boolean(globalThis.localStorage.getItem(guestKey(this.#config.url)));
    } catch {
      return false;
    }
  }

  // This tab's email session first, then the guest session shared by all tabs.
  async resume() {
    const login = await this.#login('getSession');
    if (login || !this.#hasGuestSession()) return login;
    return this.#login('getSession', undefined, true);
  }

  signIn(email, password, captchaToken) {
    return this.#login('signInWithPassword', { email, password, ...captchaOptions(captchaToken) });
  }

  signUp(email, password, captchaToken) {
    return this.#login('signUp', { email, password, ...captchaOptions(captchaToken) });
  }

  // Chat without an email account. Guests get a name and avatar but cannot open
  // an island. The session stays scoped to this tab like any other.
  async guest(name, captchaToken) {
    const chosen = name == null || name === '' ? null : line(name, 'Name', 24, 2);
    const options = captchaOptions(captchaToken);
    // Reuse the guest that another tab (or an earlier visit) already created.
    const existing = this.#hasGuestSession() ? await this.#login('getSession', undefined, true) : null;
    const login = existing?.isGuest ? existing : await this.#login('signInAnonymously', options, true);
    if (!login) throw failure();
    if (login.profile && !chosen) return login;
    const avatars = Object.keys(HEROES);
    const profile = await this.save({
      name: chosen ?? `Guest-${String(1000 + randomInt(9000))}`,
      avatar: login.profile?.avatar ?? avatars[randomInt(avatars.length)],
      is_open: false,
    });
    return { ...login, profile };
  }

  async #login(method, credentials, guest = false) {
    this.#connect(guest);
    let result;
    try {
      result = await this.#client.auth[method](credentials);
    } catch {
      throw failure();
    }
    if (result.error) throw failure(result.error.code);
    const user = result.data.session?.user;
    const id = user?.id;
    if (!id) return method === 'signUp' ? { confirmation: true } : null;
    this.#id = id;
    this.#guest = user.is_anonymous === true;
    const profile = await this.#rpc('village_me');
    if (profile && profile.id !== id) throw failure();
    this.#open = profile?.is_open === true;
    return { id, profile, isGuest: this.#guest };
  }

  #lostSession() {
    this.#stop();
    this.#id = null;
    this.#guest = false;
    this.#open = false;
    this.#lastMessage = -Infinity;
    this.#sent = [];
    this.#match = null;
    this.#lastTownShare = -Infinity;
    this.onDisconnect?.();
  }

  async #rpc(method, params, context = method) {
    const id = this.#id;
    if (!id) throw new Error('Sign in first.');
    let result;
    try {
      result = await this.#client.rpc(method, params);
    } catch {
      throw failure();
    }
    if (id !== this.#id) throw new Error('Session ended.');
    if (result.status === 401 || ['42501', 'PGRST301', 'PGRST303'].includes(result.error?.code)) {
      this.#lostSession();
      await this.#client.auth.signOut({ scope: 'local' }).catch(() => {});
      throw new Error('Your session expired. Sign in again.');
    }
    if (method === 'village_build' && ['PT409', 'PT403'].includes(result.error?.code)) {
      this.#open = false;
      throw new Error('Open your village to share building progress.');
    }
    if (result.error) throw failure(result.error.code, context);
    return result.data;
  }

  // A late heartbeat must never undo a subsequent visit or a leave.
  #enqueue(action) {
    const next = this.#pending.then(action);
    this.#pending = next.catch(() => {});
    return next;
  }

  async save(profile) {
    if (this.#guest && profile?.is_open === true) throw failure('PT403');
    const params = saveParams(profile);
    return this.#enqueue(async () => {
      const saved = await this.#rpc('village_save', params);
      this.#open = saved.is_open === true;
      if (this.#island?.id === this.#id) this.#island.is_open = this.#open;
      return saved;
    });
  }

  async build(buildings) {
    if (!this.#open) return;
    const params = { p_buildings: publicBuildings(buildings) };
    return this.#enqueue(async () => {
      if (this.#open) await this.#rpc('village_build', params);
    });
  }

  // Share how busy your town is with the builders you are chatting with (the
  // same room, or your one-to-one partner). null or undefined stops sharing at
  // once. An array is sanitized like build(); [] shares an empty town. Shares
  // closer than three seconds apart are dropped, so pass the latest state each
  // time and re-share at least every two minutes to stay visible.
  async shareTown(buildings) {
    if (!this.#id) return;
    const stop = buildings == null;
    const params = { p_buildings: stop ? null : publicBuildings(buildings) };
    const now = Date.now();
    if (!stop && now - this.#lastTownShare < TOWN_SHARE_MS) return;
    this.#lastTownShare = now;
    try {
      await this.#enqueue(() => this.#rpc('village_town_share', params));
    } catch (error) {
      if (!error.rateLimited) throw error;
    }
  }

  // Another builder's shared town: { id, name, avatar, buildings, working, total }.
  async town(playerId) {
    if (typeof playerId !== 'string' || !playerId) throw failure('PT404', 'village_town');
    const town = await this.#rpc('village_town', { p_player: playerId });
    if (!town || typeof town !== 'object' || town.id !== playerId) throw failure('PT404', 'village_town');
    const { id, name, avatar } = town;
    const { working, total } = busy(town);
    return { id, name, avatar, buildings: townBuildings(town.buildings), working, total };
  }

  // The database allows one refresh per five seconds; reuse the last answer
  // rather than surfacing the limit.
  async list() {
    let villages;
    try {
      villages = await this.#rpc('village_list');
    } catch (error) {
      if (error.rateLimited && this.#lastList) return this.#lastList;
      throw error;
    }
    this.#lastList = villages.filter(v => v.is_open === true && v.id !== this.#id && v.id !== COMMONS)
      .map(v => ({ ...v, url: projectURL(v.url) }));
    return this.#lastList;
  }

  // Headcount of the Harbor Commons: { id, name, players }.
  async commonsStatus() {
    let status;
    try {
      status = await this.#rpc('village_commons');
    } catch (error) {
      if (error.rateLimited && this.#lastCommons) return this.#lastCommons;
      throw error;
    }
    this.#lastCommons = {
      id: COMMONS, name: 'Harbor Commons',
      players: Number.isInteger(status?.players) ? status.players : 0,
    };
    return this.#lastCommons;
  }

  #stop() {
    clearTimeout(this.#timer);
    this.#generation++;
    this.#island = null;
    this.#position = SPAWN;
    this.#players = [];
    this.#lastMessageId = null;
    this.#paused = false;
  }

  // The always-open lobby. Needs no host; anyone signed in may chat there.
  commons() { return this.visit(COMMONS); }

  async visit(id) {
    const previous = this.#island;
    const position = this.#position;
    const players = this.#players;
    this.#stop();
    if (previous?.id === id) this.#position = position;
    this.#activeAt = Date.now();
    const generation = this.#generation;
    try {
      return await this.#sync(id, generation);
    } catch (error) {
      // A failed crossing shouldn't strand the current room without a heartbeat.
      if (previous && generation === this.#generation) {
        this.#island = previous;
        this.#position = position;
        this.#players = players;
        this.#schedule();
      }
      throw error;
    }
  }

  move(x, y) {
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const next = { x: coordinate(x), y: coordinate(y) };
      if (next.x !== this.#position.x || next.y !== this.#position.y) this.#activeAt = Date.now();
      this.#position = next;
    }
  }

  // Tell the client whether the chat panel is visible, so it polls faster.
  setChatOpen(open) {
    const opened = open === true && !this.#chatOpen;
    this.#chatOpen = open === true;
    if (opened) {
      this.#activeAt = Date.now();
      if (this.#island && !this.#paused) this.#schedule();
    }
  }

  #sync(id, generation) {
    return this.#enqueue(async () => {
      if (generation !== this.#generation) return;
      clearTimeout(this.#timer);
      const { x, y } = this.#position;
      const snapshot = await this.#rpc('village_sync', { p_island: id, p_x: x, p_y: y });
      if (generation !== this.#generation) return;
      // If a host closed their village or banned us, the database has already sent us home.
      if (snapshot.island.id !== id) this.#position = SPAWN;
      const island = {
        ...snapshot.island, url: projectURL(snapshot.island.url), commons: snapshot.island.id === COMMONS,
      };
      this.#island = { id: island.id, is_open: island.is_open === true };
      if (typeof snapshot.hosting === 'boolean') this.#open = snapshot.hosting;
      else if (island.id === this.#id) this.#open = this.#island.is_open;
      const players = Array.isArray(snapshot.players)
        ? snapshot.players.filter(p => p && typeof p === 'object').map(player) : [];
      const messages = Array.isArray(snapshot.messages) ? snapshot.messages : [];
      const match = matchState(snapshot.match);
      this.#noteActivity(players, messages, match);
      this.#players = players.map(p => p.id);
      this.#match = match;
      this.#schedule();
      const result = {
        ...snapshot, island, players, messages, match,
        refused: REFUSALS.has(snapshot.refused) ? snapshot.refused : null,
      };
      this.onSnapshot?.(result);
      return result;
    });
  }

  // New messages count as activity and keep polling fast.
  #noteActivity(players, messages, match) {
    const latest = Math.max(-1, ...messages.map(m => Number(m.id) || 0),
      ...(match?.messages ?? []).map(m => Number(m.id) || 0));
    if (this.#lastMessageId !== null && latest > this.#lastMessageId) this.#activeAt = Date.now();
    this.#lastMessageId = Math.max(this.#lastMessageId ?? -1, latest);
    if (match?.state !== this.#match?.state) this.#activeAt = Date.now();
  }

  #delay() {
    const others = this.#players.some(id => id !== this.#id);
    const idle = Date.now() - this.#activeAt > IDLE_MS;
    if (this.#match && this.#match.state !== 'partner_left') return POLL_MS;
    if (others && (this.#chatOpen || !idle)) return POLL_MS;
    if (others || !idle) return QUIET_MS;
    return IDLE_POLL_MS;
  }

  // A hidden tab stops polling. Hosts and players in a one-to-one chat keep a
  // slow heartbeat so their island or pair survives the 30-second expiry.
  #schedule(delay = this.#delay()) {
    clearTimeout(this.#timer);
    if (globalThis.document?.hidden) {
      if (!this.#open && this.#match?.state !== 'matched') {
        this.#paused = true;
        return;
      }
      delay = Math.max(delay, HIDDEN_KEEPALIVE_MS);
    }
    this.#paused = false;
    const generation = this.#generation;
    const id = this.#island.id;
    this.#timer = setTimeout(() => {
      this.#sync(id, generation).catch(error => {
        if (generation !== this.#generation) return;
        this.#schedule(Math.min(MAX_BACKOFF_MS, Math.max(POLL_MS, delay * 2)));
        // The database throttles heartbeats; that is not worth telling the player.
        if (!error.rateLimited) this.onError?.(error);
      });
    }, delay);
  }

  #visibilityChanged() {
    if (globalThis.document?.hidden || !this.#island) return;
    this.#activeAt = Date.now();
    // Catch up at once after a pause; otherwise drop the slow hidden cadence.
    this.#schedule(this.#paused ? 0 : undefined);
  }

  #checkChatBudget() {
    const now = Date.now();
    this.#sent = this.#sent.filter(t => now - t < CHAT_WINDOW_MS);
    if (now - this.#lastMessage < 1000 || this.#sent.length >= CHAT_WINDOW_MAX) throw failure('PT429');
  }

  #spoke() {
    this.#lastMessage = Date.now();
    this.#sent.push(this.#lastMessage);
    this.#activeAt = this.#lastMessage;
  }

  async say(body) {
    const message = line(body, 'Chat message', 240, 1);
    const island = this.#island?.id;
    if (!island || !this.#island.is_open) throw failure('PT409');
    return this.#enqueue(async () => {
      if (island !== this.#island?.id || !this.#island.is_open) throw failure('PT409');
      this.#checkChatBudget();
      await this.#rpc('village_say', { p_island: island, p_body: message });
      this.#spoke();
      if (island === this.#island?.id) this.#schedule(0);
    });
  }

  // Send a line to the current one-to-one partner.
  async sayToPartner(body) {
    const message = line(body, 'Chat message', 240, 1);
    if (this.#match?.state !== 'matched') throw failure('PT409', 'village_say:pair');
    const room = this.#match.room;
    return this.#enqueue(async () => {
      if (this.#match?.state !== 'matched' || this.#match.room !== room) {
        throw failure('PT409', 'village_say:pair');
      }
      this.#checkChatBudget();
      await this.#rpc('village_say', { p_island: PAIR_ROOM, p_body: message }, 'village_say:pair');
      this.#spoke();
      if (this.#island) this.#schedule(0);
    });
  }

  // One-to-one matching. Matching continues during heartbeats, so make sure
  // one is running: a player who is nowhere yet starts at home.
  async #pairing(method) {
    const result = matchResult(await this.#enqueue(() => this.#rpc(method)));
    this.#match = result.status === 'matched'
      ? { state: 'matched', partner_left: false, room: result.room, partner: result.partner, messages: [] }
      : { state: 'waiting', partner_left: false, room: null, partner: null, messages: [] };
    this.#activeAt = Date.now();
    if (this.#island) this.#schedule(0);
    else await this.visit(this.#id);
    return result;
  }

  match() { return this.#pairing('village_match'); }
  skip() { return this.#pairing('village_skip'); }

  async unmatch() {
    await this.#enqueue(() => this.#rpc('village_unmatch'));
    this.#match = null;
    if (this.#island) this.#schedule(0);
  }

  // Remove a visitor from your island for 30 minutes. A one-to-one partner who
  // is not standing on your island is skipped instead, since pairs have no host.
  async kick(playerId) {
    if (typeof playerId !== 'string' || !playerId || playerId === this.#id) {
      throw new Error('Choose another player.');
    }
    const onMyIsland = this.#island?.id === this.#id && this.#players.includes(playerId);
    if (!onMyIsland && this.#match?.partner?.id === playerId) return this.skip();
    await this.#enqueue(() => this.#rpc('village_kick', { p_player: playerId }));
    if (this.#island?.id === this.#id) this.#schedule(0);
  }

  // Block a player for 24 hours: never matched with you again in that time.
  // Blocking your current partner also ends the pair and looks for someone new,
  // returning the same result as skip().
  async block(playerId) {
    if (typeof playerId !== 'string' || !playerId || playerId === this.#id) {
      throw new Error('Choose another player.');
    }
    const wasPartner = this.#match?.state === 'matched' && this.#match.partner?.id === playerId;
    await this.#enqueue(() => this.#rpc('village_block', { p_player: playerId }));
    if (wasPartner) return this.skip();
  }

  async disconnect() {
    this.#stop();
    this.#open = false;
    this.#match = null;
    if (this.#id) {
      // Unreachable clients also expire automatically after 30 seconds.
      await this.#enqueue(() => this.#rpc('village_leave')).catch(() => {});
      this.#open = false;
    }
  }

  async signOut() {
    await this.disconnect();
    this.#id = null;
    this.#guest = false;
    this.#lastTownShare = -Infinity;
    this.#lastMessage = -Infinity;
    this.#sent = [];
    try {
      const result = await this.#client?.auth.signOut({ scope: 'local' });
      if (result?.error) throw failure();
    } catch {
      throw new Error('Could not finish signing out. Close this tab to clear the session.');
    }
  }
}
