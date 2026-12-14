import { HEROES, R } from './config.js';

const GUILDS = new Set(Object.values(HEROES).map(hero => hero.guild));
const SPAWN = { x: 0, y: 6 };
const POLL_MS = 2000;
const UNSAFE_TEXT = /[<>\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u;
const coordinate = n => Math.max(-R, Math.min(R, Math.round(n)));
const errors = {
  invalid_credentials: 'Check your email and password.',
  email_not_confirmed: 'Confirm your email before signing in.',
  weak_password: 'Choose a stronger password.',
  email_address_invalid: 'Enter a valid email address.',
  over_email_send_rate_limit: 'Please wait before requesting another email.',
  over_request_rate_limit: 'Too many attempts. Please try again later.',
  user_already_exists: 'Try signing in with this email instead.',
  signup_disabled: 'New accounts are currently disabled.',
  P0002: 'Save your player profile before setting sail.',
  PGRST202: 'Multiplayer is not set up on this server yet.',
  '22023': 'Check your village details and remove any angle brackets or line breaks.',
  PT429: 'Wait a second between messages.',
  PT409: 'Join an open village to chat.',
};

function failure(code) {
  return new Error(Object.hasOwn(errors, code) ? errors[code] : 'Could not reach the village. Please try again.');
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

// Give the SDK a separate BroadcastChannel for each tab, even on the same origin.
function tabAuth(url) {
  const auth = { persistSession: false, detectSessionInUrl: false, flowType: 'pkce' };
  try {
    const storage = globalThis.sessionStorage;
    const prefix = 'swarm-village-' + new URL(url).host;
    const tab = storage.getItem(prefix) || crypto.randomUUID();
    storage.setItem(prefix, tab);
    return { ...auth, storage, storageKey: prefix + '-' + tab, persistSession: true };
  } catch {
    // Storage blocked by the browser. Keep the session in memory.
    return auth;
  }
}

export class Multiplayer {
  #client;
  #config;
  #id;
  #open = false;
  #island;
  #position = SPAWN;
  #timer;
  #generation = 0;
  #pending = Promise.resolve();
  #lastMessage = -Infinity;

  constructor({ url, key }, { onSnapshot, onError, onDisconnect } = {}) {
    this.#config = { url, key };
    this.onSnapshot = onSnapshot;
    this.onError = onError;
    this.onDisconnect = onDisconnect;
  }

  // Don't restore credentials or start any network activity until explicit login.
  #connect() {
    if (this.#client) return;
    const { url, key } = this.#config;
    try {
      const client = globalThis.supabase.createClient(url, key, {
        auth: tabAuth(url),
        global: {
          fetch: (input, options) => fetch(input, {
            ...options, signal: options?.signal || AbortSignal.timeout(12000),
          }),
        },
      });
      client.auth.onAuthStateChange(event => {
        if (event === 'SIGNED_OUT' && this.#id) this.#lostSession();
      });
      this.#client = client;
    } catch {
      throw new Error('Multiplayer is not configured. Check the Supabase connection.');
    }
  }

  resume() { return this.#login('getSession'); }
  signIn(email, password) { return this.#login('signInWithPassword', { email, password }); }
  signUp(email, password) { return this.#login('signUp', { email, password }); }

  async #login(method, credentials) {
    this.#connect();
    let result;
    try {
      result = await this.#client.auth[method](credentials);
    } catch {
      throw failure();
    }
    if (result.error) throw failure(result.error.code);
    const id = result.data.session?.user?.id;
    if (!id) return method === 'signUp' ? { confirmation: true } : null;
    this.#id = id;
    const profile = await this.#rpc('village_me');
    if (profile && profile.id !== id) throw failure();
    this.#open = profile?.is_open === true;
    return { id, profile };
  }

  #lostSession() {
    this.#stop();
    this.#id = null;
    this.#open = false;
    this.#lastMessage = -Infinity;
    this.onDisconnect?.();
  }

  async #rpc(method, params) {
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
    if (method === 'village_build' && result.error?.code === 'PT409') {
      this.#open = false;
      throw new Error('Open your village to share building progress.');
    }
    if (result.error) throw failure(result.error.code);
    return result.data;
  }

  // A late heartbeat must never undo a subsequent visit or a leave.
  #enqueue(action) {
    const next = this.#pending.then(action);
    this.#pending = next.catch(() => {});
    return next;
  }

  async save(profile) {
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

  async list() {
    const villages = await this.#rpc('village_list');
    return villages.filter(v => v.is_open === true && v.id !== this.#id)
      .map(v => ({ ...v, url: projectURL(v.url) }));
  }

  #stop() {
    clearTimeout(this.#timer);
    this.#generation++;
    this.#island = null;
    this.#position = SPAWN;
  }

  async visit(id) {
    const previous = this.#island;
    const position = this.#position;
    this.#stop();
    if (previous?.id === id) this.#position = position;
    const generation = this.#generation;
    try {
      return await this.#sync(id, generation);
    } catch (error) {
      // A failed crossing shouldn't strand the current room without a heartbeat.
      if (previous && generation === this.#generation) {
        this.#island = previous;
        this.#position = position;
        this.#schedule();
      }
      throw error;
    }
  }

  move(x, y) {
    if (Number.isFinite(x) && Number.isFinite(y)) {
      this.#position = { x: coordinate(x), y: coordinate(y) };
    }
  }

  #sync(id, generation) {
    return this.#enqueue(async () => {
      if (generation !== this.#generation) return;
      clearTimeout(this.#timer);
      const { x, y } = this.#position;
      const snapshot = await this.#rpc('village_sync', { p_island: id, p_x: x, p_y: y });
      if (generation !== this.#generation) return;
      // If a host closed their village, the database has already sent us home.
      if (snapshot.island.id !== id) this.#position = SPAWN;
      const island = { ...snapshot.island, url: projectURL(snapshot.island.url) };
      this.#island = { id: island.id, is_open: island.is_open === true };
      if (typeof snapshot.hosting === 'boolean') this.#open = snapshot.hosting;
      else if (island.id === this.#id) this.#open = this.#island.is_open;
      this.#schedule();
      const result = { ...snapshot, island };
      this.onSnapshot?.(result);
      return result;
    });
  }

  #schedule(delay = POLL_MS) {
    clearTimeout(this.#timer);
    const generation = this.#generation;
    const id = this.#island.id;
    this.#timer = setTimeout(() => {
      this.#sync(id, generation).catch(error => {
        if (generation !== this.#generation) return;
        this.#schedule(Math.min(10000, Math.max(POLL_MS, delay * 2)));
        this.onError?.(error);
      });
    }, delay);
  }

  async say(body) {
    const message = line(body, 'Chat message', 240, 1);
    const island = this.#island?.id;
    if (!island || !this.#island.is_open) throw failure('PT409');
    return this.#enqueue(async () => {
      if (island !== this.#island?.id || !this.#island.is_open) throw failure('PT409');
      if (Date.now() - this.#lastMessage < 1000) throw failure('PT429');
      await this.#rpc('village_say', { p_island: island, p_body: message });
      this.#lastMessage = Date.now();
      if (island === this.#island?.id) this.#schedule(0);
    });
  }

  async disconnect() {
    this.#stop();
    this.#open = false;
    if (this.#id) {
      // Unreachable clients also expire automatically after 30 seconds.
      await this.#enqueue(() => this.#rpc('village_leave')).catch(() => {});
      this.#open = false;
    }
  }

  async signOut() {
    await this.disconnect();
    this.#id = null;
    this.#lastMessage = -Infinity;
    try {
      const result = await this.#client?.auth.signOut({ scope: 'local' });
      if (result?.error) throw failure();
    } catch {
      throw new Error('Could not finish signing out. Close this tab to clear the session.');
    }
  }
}
