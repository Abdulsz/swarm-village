import { HEROES } from './config.js';
import { Multiplayer, COMMONS, hasSavedGuest } from './multiplayer.js';
import { construction } from './sharing.js';

const $ = id => document.getElementById(id);
const node = (tag, text) => {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  return element;
};
const button = (label, action) => {
  const item = node('button', label);
  item.type = 'button';
  item.onclick = action;
  return item;
};
function portrait(avatar) {
  const image = node('img');
  image.src = '/assets/heroes/' + (Object.hasOwn(HEROES, avatar) ? avatar : 'captain') + '.webp';
  image.alt = '';
  return image;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function messageRow(message, mine, avatar, host) {
  const row = node('li');
  row.dataset.message = String(message.id);
  if (mine) row.className = 'mine';
  else row.append(portrait(avatar));
  const content = node('div');
  const meta = node('div');
  meta.className = 'h-meta';
  meta.append(node('bdi', mine ? 'You' : message.name));
  if (mine) meta.classList.add('sr-only');
  if (host) meta.append(node('small', 'Host'));
  const date = new Date(message.created_at);
  if (message.created_at && Number.isFinite(date.getTime())) {
    const time = node('time', clock.format(date));
    time.dateTime = date.toISOString();
    meta.append(time);
    row.title = time.textContent;
  }
  const body = node('span', message.body);
  body.dir = 'auto';
  content.append(meta, body);
  row.append(content);
  return row;
}

function latest(list) {
  list.scrollTop = list.scrollHeight;
  list.nextElementSibling.hidden = true;
}

// Keep existing rows on sync so reading, selection and screen-reader announcements survive polling.
function renderThread(list, messages, me, players, host, reset) {
  const follow = reset || list.scrollHeight - list.scrollTop - list.clientHeight < 44;
  const previous = new Map([...list.children].map(row => [row.dataset.message, row]));
  const edge = list.getBoundingClientRect().top;
  const anchor = [...list.children].find(row => row.getBoundingClientRect().bottom > edge);
  const top = anchor?.getBoundingClientRect().top;
  const keep = new Set(messages.map(message => String(message.id)));
  for (const [key, row] of previous) if (!keep.has(key)) row.remove();
  if (!messages.length) {
    const empty = node('li');
    empty.className = 'h-empty';
    const icon = node('img');
    icon.src = '/assets/icons/messenger.webp';
    icon.alt = '';
    empty.append(icon, node('strong', 'Say hello'));
    list.append(empty);
    latest(list);
    return;
  }
  let added = false;
  for (const [index, message] of messages.entries()) {
    let row = previous.get(String(message.id));
    if (!row) {
      const avatar = players.find(player => player?.id === message.player_id)?.avatar;
      row = messageRow(message, message.player_id === me, avatar, message.player_id === host);
      list.insertBefore(row, list.children[index] ?? null);
      added = true;
    }
    const prior = messages[index - 1];
    const grouped = prior && prior.player_id === message.player_id &&
      Math.abs(Date.parse(message.created_at) - Date.parse(prior.created_at)) < 120000;
    row.classList.toggle('followup', grouped);
  }
  if (follow || (added && messages.at(-1).player_id === me)) latest(list);
  else {
    if (anchor?.isConnected) list.scrollTop += anchor.getBoundingClientRect().top - top;
    if (added) list.nextElementSibling.hidden = false;
  }
}

function updateComposer(input) {
  const remaining = input.maxLength - input.value.length;
  const counter = input.form.querySelector('.h-counter');
  counter.hidden = remaining > 30;
  counter.textContent = String(remaining);
  input.form.querySelector('[type="submit"]').disabled = !input.value.trim();
  input.style.height = 'auto';
  if (input.value) input.style.height = input.scrollHeight + 'px';
}

// Island hosting and the island list are hidden for now: the harbor is chat and skip only.
// Flip this (and unhide #h-islands / #h-docks in index.html) to bring them back.
const ISLANDS = false;
// Where the harbor opens: the island list with islands on, else straight into the Commons chat.
const HOME = ISLANDS ? 'explore' : 'chat';
// After this long in the 1:1 queue with nobody found, say so instead of spinning forever.
const LONELY_MS = 15_000;

const OFFLINE_KEY = 'swarm-village-offline';
const remembered = () => { try { return localStorage.getItem(OFFLINE_KEY) === '1'; } catch { return false; } };
const remember = on => { try { on ? localStorage.setItem(OFFLINE_KEY, '1') : localStorage.removeItem(OFFLINE_KEY); } catch {} };

// Town sharing defaults on; the choice is kept per browser.
const TOWN_KEY = 'swarm-village-share-town';
const townPref = () => { try { return localStorage.getItem(TOWN_KEY) !== 'off'; } catch { return true; } };
const busyText = busy => !busy ? '' : busy.working
  ? '⚒ ' + busy.working + (busy.working === 1 ? ' agent working' : ' agents working')
  : busy.total ? 'All quests done' : 'Quiet town';

const REFUSED = {
  banned: 'The host removed you from that island. Try again later.',
  full: 'That place is full right now. Try again in a moment.',
  unavailable: 'That island is no longer open.',
};

export class Harbor {
  constructor(ctx, islands, clearTip, runtime) {
    this.ctx = ctx;
    this.runtime = runtime;
    $('harbor-web').hidden = !runtime.web;
    this.islands = islands;
    this.clearTip = clearTip;
    this.panel = $('harbor');
    this.tabs = [...$('harbor-tabs').querySelectorAll('button')];
    this.muted = new Set();
    this.seen = new Set();
    this.destinations = [];
    for (const [key, hero] of Object.entries(HEROES)) {
      const label = node('label');
      const input = node('input');
      input.type = 'radio';
      input.name = 'traveler';
      input.value = key;
      input.setAttribute('aria-label', hero.name);
      label.title = hero.name;
      label.style.setProperty('--hero', hero.color);
      label.append(input, portrait(key));
      $('h-heroes').append(label);
    }
    const disclosures = [$('h-options'), $('h-react')];
    const viewport = window.visualViewport;
    if (viewport) {
      const fit = () => {
        const keyboard = viewport.scale === 1 && window.innerHeight - viewport.height > 100;
        this.panel.toggleAttribute('data-keyboard', keyboard);
        if (keyboard) {
          this.panel.style.setProperty('--available', viewport.height + 'px');
          this.panel.style.setProperty('--inset', (window.innerHeight - viewport.height - viewport.offsetTop) + 'px');
        }
      };
      viewport.addEventListener('resize', fit);
      viewport.addEventListener('scroll', fit);
      fit();
    }
    this.dismiss = (except, restore = false) => {
      for (const control of disclosures) {
        const pop = $(control.getAttribute('aria-controls'));
        if (pop.hidden || control.contains(except) || pop.contains(except)) continue;
        control.setAttribute('aria-expanded', 'false');
        pop.hidden = true;
        if (restore) control.focus();
      }
      const members = $('h-members');
      if (members.open && !members.contains(except)) {
        members.open = false;
        if (restore) members.querySelector('summary').focus();
      }
    };
    for (const control of disclosures) {
      const pop = $(control.getAttribute('aria-controls'));
      control.onclick = () => {
        pop.hidden = !pop.hidden;
        control.setAttribute('aria-expanded', String(!pop.hidden));
      };
      pop.addEventListener('click', event => {
        if (event.target.closest('button')) this.dismiss(null, !this.panel.hidden);
      });
    }
    for (const event of ['pointerdown', 'focusin']) {
      document.addEventListener(event, e => { if (!this.panel.hidden) this.dismiss(e.target); });
    }
    for (const list of [$('h-messages'), $('h-pair-messages')]) {
      const jump = list.nextElementSibling;
      jump.onclick = () => { latest(list); list.focus({ preventScroll: true }); };
      let following = true;
      list.onscroll = () => {
        if (!list.clientHeight) return;
        following = list.scrollHeight - list.scrollTop - list.clientHeight < 44;
        if (following) jump.hidden = true;
      };
      new ResizeObserver(() => {
        if (following && list.clientHeight) latest(list);
      }).observe(list);
    }
    for (const input of [$('h-message'), $('h-pair-message')]) {
      input.oninput = () => {
        // The relay accepts one line. Wrap visually and normalize pasted line breaks.
        if (input.value.includes('\n')) input.value = input.value.replace(/\n+/g, ' ');
        updateComposer(input);
      };
      input.onkeydown = event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        if (input.value.trim()) input.form.requestSubmit();
      };
      input.form.addEventListener('submit', () => input.focus({ preventScroll: true }));
    }
    this.tabs.forEach(tab => tab.onclick = () => this.page(tab.dataset.view));
    $('z-harbor').onclick = () => this.panel.hidden ? this.open() : this.close();
    for (const type of ['pointerenter', 'focus']) $('z-harbor').addEventListener(type, () => this.warmCaptcha());
    $('harbor-close').onclick = () => this.close();
    $('harbor-project').onclick = () => this.open(this.peek ? undefined : 'chat');
    $('harbor-home').onclick = () => this.peek ? this.endPeek() : this.travel(this.profile.id);
    // The public site has no agents, so there is no town to share from it.
    this.shareTown = !runtime.web && townPref();
    $('h-town-wrap').hidden = $('h-town-note').hidden = !!runtime.web;
    $('h-town').checked = this.shareTown;
    $('h-town').onchange = () => {
      this.shareTown = $('h-town').checked;
      try { localStorage.setItem(TOWN_KEY, this.shareTown ? 'on' : 'off'); } catch {}
      this.townSent = undefined;
      // Stopping is never throttled; a new share goes out with the next 4-second tick.
      if (!this.shareTown) this.publishTown();
    };
    $('h-partner-town').onclick = () => this.match?.partner && this.viewTown(this.match.partner.id);
    setInterval(() => { this.publishTown(); this.refreshTown(); }, 4000);
    $('h-new').onclick = () => this.signup(!this.registering);
    $('h-login').onsubmit = event => {
      event.preventDefault();
      this.run(async () => {
        const method = this.registering ? 'signUp' : 'signIn';
        const token = await this.captchaToken();
        let result;
        try { result = await this.client[method]($('h-email').value.trim(), $('h-password').value, token); }
        finally { $('h-password').value = ''; this.resetCaptcha(); }
        if (result.confirmation) {
          this.signup(false);
          this.info('Confirm your email, then return here to sign in.');
        } else await this.join(result);
      });
    };
    $('h-guest').onclick = () => this.run(async () => {
      if (typeof this.client?.guest !== 'function') throw new Error('Guest chat is not available in this version yet.');
      const token = await this.captchaToken();
      let result;
      try { result = await this.client.guest($('h-guest-name').value.trim() || undefined, token); }
      finally { this.resetCaptcha(); }
      await this.join(result);
    });
    // Enter in the name field means "chat as guest", not the account form's submit.
    $('h-guest-name').onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); $('h-guest').click(); }
    };
    $('h-open').onchange = () => this.sharingOptions();
    // The public site has no agents: live construction is a local-only feature.
    $('h-live').onchange = () => { this.draftSession = !runtime.web && $('h-live').checked ? this.ctx.currentSession : null; };
    $('h-profile').onsubmit = event => {
      event.preventDefault();
      this.run(() => this.save());
    };
    $('h-lock').onclick = () => this.run(async () => {
      this.profile = await this.client.save({ ...this.profile, is_open: false });
      this.sharing = null;
      this.edit();
      this.status();
      if (!this.away) await this.client.visit(this.id);
      this.info('Island closed. Visitors have returned home.');
    });
    $('h-out').onclick = () => this.run(async () => {
      this.sharing = null;
      try { await this.client.signOut(); } finally { this.offline(); }
    });
    $('h-refresh').onclick = () => { this.info(''); this.discover(); };
    $('h-random').onclick = () => {
      const options = this.destinations.filter(v => v.id !== this.room?.island.id);
      if (options.length) this.travel(options[Math.floor(Math.random() * options.length)].id);
    };
    $('h-find').onclick = () => { this.close(); this.islands.focusSelf(); };
    $('h-docks').onclick = () => { this.close(); this.islands.focusHarbor(); };
    $('h-edit').onclick = () => this.page('profile');
    $('h-compose').onsubmit = event => {
      event.preventDefault();
      this.send($('h-message').value);
    };
    for (const item of $('h-emotes').children) item.onclick = () => this.send(item.dataset.emote, true);
    $('h-commons-join').onclick = () => this.room?.island.id === COMMONS ? this.page('chat') : this.travel(COMMONS);
    // Opting out leaves every room and the match queue and stops polling entirely.
    $('h-presence').onclick = () => this.run(async () => {
      if (this.unavailable) return this.online();
      this.unavailable = true;
      remember(true);
      this.endPeek();
      await this.client.disconnect();
      this.room = null;
      this.syncMatch(null);
      this.islands.sync({ self: null });
      $('voyage').hidden = true;
      document.body.classList.remove('visiting');
      this.page('offline-chat');
    });
    $('h-online').onclick = () => this.run(() => this.online());
    $('h-pair-go').onclick = () => { this.page('match'); this.pair('match'); };
    $('h-pair-find').onclick = () => this.pair('match');
    $('h-pair-skip').onclick = () => this.pair('skip');
    $('h-pair-leave').onclick = () => this.pair('unmatch');
    $('h-pair-block').onclick = () => this.match?.partner && this.block(this.match.partner);
    $('h-pair-compose').onsubmit = event => {
      event.preventDefault();
      const text = $('h-pair-message').value;
      if (!text.trim()) return;
      this.run(async () => {
        await this.client.sayToPartner(text);
        if ($('h-pair-message').value === text) $('h-pair-message').value = '';
        updateComposer($('h-pair-message'));
      });
    };
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || this.panel.hidden) return;
      if ($('h-members').open || disclosures.some(item => item.getAttribute('aria-expanded') === 'true')) {
        this.dismiss(null, true);
      } else this.close();
    });
    window.addEventListener('pagehide', () => { this.client?.disconnect(); this.offline(); this.close(); });
    setInterval(() => {
      if (!this.panel.hidden && this.current === 'explore' && !document.hidden) this.discover();
    }, 10000);
    setInterval(() => this.publish(), 4000);
  }

  // Away means the scene shows someone else's island. The Commons is chat-only, so
  // a builder there keeps watching their own village and agents.
  get away() { return !!this.room && this.room.island.id !== this.id && !this.lobby; }
  get lobby() { return this.room?.island.id === COMMONS; }

  async run(action) {
    if (this.busy) return;
    this.busy = true;
    this.panel.setAttribute('aria-busy', 'true');
    this.info('');
    try { await action(); }
    catch (error) { this.error(error); }
    finally { this.busy = false; this.panel.removeAttribute('aria-busy'); }
  }

  info(text) {
    $('harbor-error').textContent = '';
    $('harbor-info').textContent = text;
  }

  error(error) {
    this.info('');
    $('harbor-error').textContent = error.message;
    if (this.panel.hidden) this.notice(error.message);
  }

  notice(text) {
    clearTimeout(this.fade);
    $('harbor-notice').textContent = text;
    this.fade = setTimeout(() => { $('harbor-notice').textContent = ''; }, 5500);
  }

  open(view) {
    this.ctx.select(null);
    this.clearTip();
    $('weather').open = false;
    this.panel.hidden = false;
    $('z-harbor').setAttribute('aria-expanded', 'true');
    $('harbor-close').focus({ preventScroll: true });
    if (this.profile && this.unavailable) return this.page('offline-chat');
    if (this.profile) return this.page(view || (this.away || this.lobby || this.unread ? 'chat' : HOME));
    if (this.id || this.busy) return;
    this.run(async () => {
      this.status();
      if (!this.client) {
        const config = this.runtime.multiplayer;
        if (!config) return this.page('offline');
        this.client = new Multiplayer(config, {
          onSnapshot: room => this.sync(room),
          onError: () => {
            if (!this.stale) this.notice('Connection lost. Reconnecting to the island…');
            this.stale = true;
            this.status();
          },
          onDisconnect: () => { this.offline(); this.notice('Session expired. Sign in again.'); },
        });
      }
      this.page('login');
      const result = await this.client.resume();
      if (result) await this.join(result);
    });
  }

  close() {
    if (this.panel.hidden) return;
    this.dismiss();
    this.panel.hidden = true;
    $('z-harbor').setAttribute('aria-expanded', 'false');
    $('h-password').value = '';
    this.chatting();
    $('z-harbor').focus({ preventScroll: true });
  }

  page(view) {
    this.info('');
    this.dismiss();
    this.current = view;
    this.panel.dataset.page = view;
    for (const section of $('harbor-pages').children) section.hidden = section.id !== 'h-' + view;
    $('harbor-pages').scrollTop = 0;
    for (const tab of this.tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === view));
    if (view === 'explore') this.discover();
    if (view === 'chat' || view === 'match') updateComposer($(view === 'chat' ? 'h-message' : 'h-pair-message'));
    if (view === 'chat') {
      this.unread = false;
      latest($('h-messages'));
    }
    if (view === 'profile') this.edit();
    if (view === 'login') this.loadCaptcha();
    if (view === 'match') { this.pairUnread = false; this.renderMatch(); latest($('h-pair-messages')); }
    this.chatting();
    this.status();
  }

  // Poll quickly only while a conversation is on screen: every call reaches the relay and the database.
  chatting() {
    this.client?.setChatOpen?.(!this.panel.hidden && ['chat', 'match'].includes(this.current));
  }

  status() {
    const open = this.profile?.is_open && !this.guest;
    $('harbor-web').hidden = !this.runtime.web || !!this.profile;
    $('harbor-tabs').hidden = !this.profile || !!this.unavailable;
    $('h-presence').hidden = !this.profile;
    $('h-edit').hidden = !this.profile;
    $('h-presence').textContent = this.unavailable ? 'Go online' : 'Appear offline';
    $('h-out').hidden = !this.id;
    $('h-lock').hidden = !open;
    const headerArt = this.panel.querySelector('header img');
    const hero = this.profile?.avatar;
    const src = '/assets/heroes/' + (Object.hasOwn(HEROES, hero) ? hero : 'captain') + '.webp';
    if (headerArt.getAttribute('src') !== src) headerArt.src = src;
    $('harbor-status').textContent = this.stale ? 'Reconnecting…' : '';
    const online = this.profile && !this.unavailable && !this.stale ? this.room?.online : null;
    $('harbor-online').textContent = !online ? '' : online === 1 ? 'Just you online' : online + ' online';
    $('h-identity').textContent = this.profile
      ? this.profile.name + (this.guest ? ' · Guest' : open ? ' · Open to visitors' : ' · Private island') : '';
    $('z-harbor').classList.toggle('hosting', !!open);
    $('z-harbor').classList.toggle('unread', !!this.unread);
    $('h-chat-unread').hidden = !this.unread;
    $('harbor-tabs').querySelector('[data-view="match"]').textContent = this.pairUnread ? '1:1 •' : '1:1';
    $('z-harbor').classList.toggle('unread', !!(this.unread || this.pairUnread));
  }

  signup(on) {
    this.registering = on;
    $('h-auth').textContent = on ? 'Create account' : 'Sign in';
    $('h-new').textContent = on ? 'Back to sign in' : 'Create an account';
    $('h-password').autocomplete = on ? 'new-password' : 'current-password';
    $('h-password').minLength = on ? 10 : 1;
    $('h-password').placeholder = on ? 'At least 10 characters' : '';
    this.info('');
  }

  async join({ id, profile, isGuest }) {
    // A returning browser must never re-open a previously shared island by itself.
    if (profile?.is_open) profile = await this.client.save({ ...profile, is_open: false });
    this.id = id;
    this.guest = !!isGuest;
    this.profile = profile;
    $('h-login').reset();
    if (!profile) return this.page('profile');
    this.page(HOME);
    // A builder who chose to appear offline stays offline after a reload.
    if (remembered()) {
      this.unavailable = true;
      return this.page('offline-chat');
    }
    if (this.guest || this.runtime.web) {
      // Visitors came to talk: drop them straight into the always-open lobby.
      await this.client.commons();
      this.page('chat');
    } else await this.client.visit(id);
  }

  // Reaching for the Chat button starts the check early, so it is often done by the click.
  // Members and returning guests don't need it.
  warmCaptcha() {
    const config = this.runtime.multiplayer;
    if (config && !this.id && !this.busy && !hasSavedGuest(config)) this.loadCaptcha();
  }

  // Cloudflare Turnstile, only when the project requires CAPTCHA. One token per attempt.
  loadCaptcha() {
    const sitekey = this.runtime.captchaSiteKey;
    if (!sitekey || this.widget !== undefined) return;
    this.widget = null;
    $('h-captcha').hidden = false;
    const script = node('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload = () => {
      this.widget = window.turnstile.render($('h-captcha'), {
        sitekey, theme: 'dark',
        callback: token => { this.token = token; this.captchaWait?.resolve(token); },
        'before-interactive-callback': () => { this.captchaTick = true; this.captchaWait?.tick(); },
        'after-interactive-callback': () => { this.captchaTick = false; },
        'expired-callback': () => { this.token = null; },
        'error-callback': () => { this.token = null; },
      });
    };
    script.onerror = () => {
      script.remove();
      this.widget = undefined; // the next attempt loads it again
      const error = new Error('The captcha check could not load. Allow challenges.cloudflare.com and try again.');
      if (this.captchaWait) this.captchaWait.reject(error);
      else if (!this.panel.hidden) this.error(error);
    };
    document.head.append(script);
  }

  // Resolves once the check passes, so pressing Join early waits instead of failing.
  async captchaToken() {
    if (!this.runtime.captchaSiteKey) return undefined;
    if (this.token) return this.token;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        const tick = () => { clearTimeout(timer); this.info('Tick the box below to continue.'); };
        this.captchaWait = { resolve, reject, tick };
        this.info('Checking your browser…');
        timer = setTimeout(() => {
          this.resetCaptcha();
          reject(new Error('The check is taking too long. Try again.'));
        }, 30000);
        if (this.captchaTick) tick();
        this.loadCaptcha();
      });
    } finally {
      clearTimeout(timer);
      this.captchaWait = null;
    }
  }

  resetCaptcha() {
    this.token = null;
    this.captchaTick = false;
    if (this.widget != null) window.turnstile?.reset(this.widget);
  }

  offline() {
    this.endPeek();
    this.townSent = undefined;
    const visiting = this.away;
    this.id = this.profile = this.room = this.sharing = null;
    this.guest = false;
    this.destinations = [];
    this.muted.clear();
    this.seen.clear();
    this.unread = this.stale = this.pairUnread = this.unavailable = false;
    this.match = null;
    this.pairKey = null;
    $('h-pair-message').value = '';
    updateComposer($('h-pair-message'));
    $('h-pair-messages').replaceChildren();
    this.memberKey = this.messageKey = this.listKey = null;
    $('h-list').replaceChildren();
    $('h-ports').replaceChildren();
    $('h-link').removeAttribute('href');
    for (const key of ['h-link','h-room','h-intro','harbor-host']) $(key).textContent = '';
    $('h-players').replaceChildren();
    $('h-messages').replaceChildren();
    $('h-message').value = '';
    updateComposer($('h-message'));
    $('h-profile').reset();
    $('h-login').reset();
    $('voyage').hidden = true;
    document.body.classList.remove('visiting');
    this.islands.sync({ self: null });
    if (visiting) window.dispatchEvent(new Event('swarm:center-town'));
    this.signup(false);
    this.page('login');
  }

  edit() {
    const p = this.profile;
    for (const key of ['name', 'title', 'description', 'url']) $('h-' + key).value = p?.[key] || '';
    for (const input of $('h-heroes').querySelectorAll('input')) input.checked = input.value === (p?.avatar || 'captain');
    // Guests can chat and visit but cannot host an island.
    $('h-open-wrap').hidden = !!this.guest;
    $('h-open').checked = !this.guest && !!p?.is_open;
    this.draftSession = this.sharing?.session;
    $('h-live').checked = !!this.draftSession;
    this.sharingOptions();
  }

  sharingOptions() {
    const open = $('h-open').checked;
    $('h-share').hidden = $('h-share').disabled = !open;
    $('h-save').textContent = open ? 'Save & open island' : !this.profile ? 'Save traveler' : ISLANDS ? 'Save private island' : 'Save profile';
    $('h-live').disabled = !this.ctx.currentSession;
    $('h-sharing').textContent = this.ctx.currentSession
      ? 'Only guild types and construction stages from the selected session. No task text, paths or logs.'
      : 'Start an agent session to share construction.';
  }

  async save() {
    const open = !this.guest && $('h-open').checked;
    const session = !this.runtime.web && open && $('h-live').checked ? this.draftSession : null;
    if (session && session !== this.ctx.currentSession) throw new Error('Session changed. Reselect live construction to share the current session.');
    const buildings = construction(this.ctx, session);
    const profile = await this.client.save({
      name: $('h-name').value, avatar: $('h-profile').elements.traveler.value, is_open: open,
      title: open ? $('h-title').value : this.profile?.title,
      description: open ? $('h-description').value : this.profile?.description,
      url: open ? $('h-url').value : this.profile?.url, buildings,
    });
    this.profile = profile;
    this.sharing = session ? { session, sent: JSON.stringify(buildings) } : null;
    this.status();
    if (this.unavailable) return this.page('offline-chat');
    if (!ISLANDS) {
      // Chat only: a saved profile goes (back) to the Commons.
      if (!this.lobby) await this.client.commons();
      this.page('chat');
      this.info('Profile saved.');
      return;
    }
    if (!this.away) await this.client.visit(this.id);
    this.page('explore');
    this.info(open ? 'Your island is open to visitors.' : this.guest ? 'Traveler saved.' : 'Your island is private.');
  }

  async publish() {
    const live = this.sharing;
    if (!live || this.busy || this.publishing || this.stale) return;
    const buildings = construction(this.ctx, live.session);
    const sent = JSON.stringify(buildings);
    if (live.sent === sent) return;
    this.publishing = true;
    try {
      await this.client.build(buildings);
      live.sent = sent;
    } catch {
      if (this.sharing === live) {
        this.sharing = null;
        this.notice('Guild updates paused. Save your sharing settings to retry.');
      }
    } finally { this.publishing = false; }
  }

  chart(villages) {
    const ports = [this.profile, ...villages.slice(0, 2)];
    $('h-ports').replaceChildren(...ports.map((village, i) => {
      const here = village.id === this.room?.island.id;
      const marker = button(null, () => {
        if (!here) this.travel(village.id);
        else if (i) this.page('chat');
        else { this.close(); this.islands.focusSelf(); }
      });
      const art = node('img');
      art.alt = '';
      const icon = ['citadel', 'windmill', 'tavern'][i];
      art.src = '/assets/buildings/' + icon + '.webp';
      const label = i ? village.name : 'Home';
      marker.title = here ? 'You are here' : 'Sail to ' + label;
      if (here) marker.setAttribute('aria-current', 'location');
      marker.append(art, node('span', label));
      return marker;
    }));
  }

  async discover() {
    const id = this.id;
    if (!id || this.listing) return;
    if (!this.listKey) this.chart([]);
    this.listing = true;
    try {
      const [villages, commons] = await Promise.all([ISLANDS ? this.client.list() : [], this.client.commonsStatus().catch(() => null)]);
      if (id !== this.id) return;
      if (commons) $('h-commons-count').textContent = commons.players
        ? commons.players + (commons.players === 1 ? ' builder chatting' : ' builders chatting') : 'Be the first to say hello';
      $('h-commons-join').textContent = this.room?.island.id === COMMONS ? 'Chat' : 'Join';
      // Heartbeat order changes every poll. Keep the chart stable while browsing.
      villages.sort((a, b) => a.id.localeCompare(b.id));
      this.destinations = villages;
      $('h-empty').textContent = 'No other islands are open right now. Join the Commons or find someone to chat with one-to-one.';
      $('h-empty').hidden = villages.length > 0;
      $('h-random').hidden = villages.length < 2;
      const key = JSON.stringify([this.room?.island.id, villages]);
      if (key === this.listKey) return;
      this.listKey = key;
      this.chart(villages);
      $('h-list').replaceChildren(...villages.map(village => {
        const here = village.id === this.room?.island.id;
        const item = node('li');
        const details = node('div');
        details.append(node('strong', village.name), node('span', village.title || 'Untitled island'),
          node('small', village.visitors + (village.visitors === 1 ? ' visitor' : ' visitors') +
            ' · ' + village.buildings.length + (village.buildings.length === 1 ? ' guild' : ' guilds')));
        const sail = button(here ? 'Chat' : 'Visit', () => here ? this.page('chat') : this.travel(village.id));
        sail.setAttribute('aria-label', (here ? 'Chat on ' : 'Visit ') + village.name + '’s island');
        item.append(portrait(village.avatar), details, sail);
        return item;
      }));
    } catch (error) {
      if (id === this.id && this.current === 'explore') this.error(error);
    } finally { this.listing = false; }
  }

  travel(id) {
    this.run(async () => {
      const room = await this.client.visit(id);
      if (!room) return;
      if (room.island.id !== id) {
        this.info(REFUSED[room.refused] || 'That island is no longer open.');
        return;
      }
      if (id === COMMONS) return this.page('chat');
      this.close();
      if (this.away) this.notice('Visiting ' + room.island.name + ' · Click a path to walk or a guild hall to see the project.');
    });
  }

  sync(room) {
    const { island, players, messages, hosting, refused, match } = room;
    if (refused && !this.busy) this.notice(REFUSED[refused] || REFUSED.unavailable);
    this.syncMatch(match ?? null);
    const changed = this.room?.island.id !== island.id;
    const wasAway = this.away;
    this.stale = false;
    this.room = room;
    if (island.id === this.id) this.profile = island;
    if (hosting === false) {
      this.profile.is_open = false;
      this.sharing = null;
    }
    if (changed) {
      this.ctx.select(null);
      this.clearTip();
      this.seen.clear();
      this.unread = false;
      $('h-message').value = '';
      updateComposer($('h-message'));
      $('h-members').open = false;
      this.voyage();
      if (wasAway && !this.away && !this.lobby && !this.busy && !refused) this.notice('That island closed. You’re back home.');
      if (this.current === 'chat') this.info('');
      if (this.current === 'explore') {
        this.chart(this.destinations);
        if (!this.panel.hidden && wasAway) this.discover();
      }
    }
    this.voyage();
    if (changed) this.endPeek(true);
    this.scene();
    if (changed && !this.lobby) this.islands.focusSelf();
    for (const message of messages) {
      if (this.seen.has(message.id) || this.muted.has(message.player_id)) continue;
      this.islands.say(message.player_id, message.body);
      if (message.player_id !== this.id && (this.panel.hidden || this.current !== 'chat')) this.unread = true;
    }
    this.seen = new Set(messages.map(m => m.id));
    this.status();
    this.chat(changed);
  }

  chat(changed = false) {
    const { island, players, messages } = this.room;
    const commons = island.id === COMMONS;
    const hosting = island.id === this.id;
    $('h-room').textContent = commons ? 'Public chat' : island.title || island.name + '’s island';
    $('h-intro').textContent = commons ? ''
      : island.description || '';
    const link = $('h-link');
    link.hidden = !island.url;
    if (island.url) {
      link.href = island.url;
      link.textContent = 'Open showcase ↗ ' + new URL(island.url).host;
    } else link.removeAttribute('href');
    const open = island.is_open;
    for (const id of ['h-members', 'h-compose', 'h-messages']) $(id).hidden = !open;
    $('h-privacy').textContent = open ? '' : 'Open your island or visit another to chat.';
    const members = [...players].sort((a, b) => a.id.localeCompare(b.id));
    const key = JSON.stringify([hosting, members.map(p => [p.id, p.name, this.muted.has(p.id), p.busy?.working, p.busy?.total])]);
    if (this.memberKey !== key) {
      this.memberKey = key;
      $('h-players').replaceChildren(...members.map(player => {
        const item = node('li');
        const role = player.id === this.id ? ' (you)' : player.id === island.id && !commons ? ' (host)' : '';
        const who = node('div');
        who.append(node('strong', player.name + role));
        if (player.busy) {
          const busy = node('small', busyText(player.busy));
          busy.className = 'busy';
          who.append(busy);
        }
        item.append(portrait(player.avatar), who);
        if (player.id !== this.id && player.busy) {
          const view = button('View town', () => this.viewTown(player.id));
          view.setAttribute('aria-label', 'View ' + player.name + '’s town');
          item.append(view);
        }
        if (player.id !== this.id) {
          const muted = this.muted.has(player.id);
          item.append(button(muted ? 'Unmute' : 'Mute', () => {
            if (muted) this.muted.delete(player.id);
            else this.muted.add(player.id);
            this.chat();
            this.renderMatch();
          }));
          // Blocking is server-side: never matched again for 24 hours, and repeated blocks mute a player.
          const block = button('Block', () => this.block(player));
          block.className = 'kick';
          block.setAttribute('aria-label', 'Block ' + player.name);
          item.append(block);
          // Hosts can remove a visitor; the database bans them from this island for 30 minutes.
          if (hosting && !commons) {
            const kick = button('Remove', () => this.run(async () => {
              await this.client.kick(player.id);
              this.info(player.name + ' was removed from your island for 30 minutes.');
            }));
            kick.className = 'kick';
            kick.setAttribute('aria-label', 'Remove ' + player.name + ' from your island');
            item.append(kick);
          }
        }
        return item;
      }));
    }
    const visible = messages.filter(m => !this.muted.has(m.player_id));
    const messageKey = JSON.stringify([island.id, visible.map(m => m.id)]);
    if (messageKey === this.messageKey && !changed) return;
    this.messageKey = messageKey;
    if (changed) $('h-messages').replaceChildren();
    renderThread($('h-messages'), visible, this.id, players, commons ? null : island.id, changed);
  }

  // Draw the room (or a town being viewed) without disturbing local agents.
  scene(players = this.room?.players ?? []) {
    const peek = this.peek;
    const visiting = peek ? { id: 'town:' + peek.id, name: peek.name, buildings: peek.buildings }
      : this.away ? this.room.island : null;
    // Commons members are not drawn on your home island; they appear in the chat list.
    this.islands.sync({ self: this.profile, players: peek || this.lobby ? [] : players, visiting });
  }

  voyage() {
    const peek = this.peek;
    $('voyage').hidden = !peek && !this.away;
    document.body.classList.toggle('visiting', !!peek || this.away);
    $('harbor-mode').textContent = peek ? 'Viewing' : 'Visiting';
    $('harbor-host').textContent = peek ? peek.name + '’s town · ' + (busyText(peek) || 'Quiet town') : this.room?.island.name ?? '';
    $('harbor-home').textContent = peek ? 'Back to my village' : 'Return home';
  }

  // Shares only guild types and construction stages, and only with people in the same room or pair.
  async publishTown() {
    if (this.runtime.web || !this.client?.shareTown || !this.profile || this.unavailable || this.publishingTown) return;
    const want = this.shareTown ? construction(this.ctx, this.ctx.currentSession) : null;
    const key = JSON.stringify(want);
    // Re-send unchanged towns every minute so they stay fresh (towns expire after two).
    if (key === this.townSent && (want === null || Date.now() - this.townAt < 60000)) return;
    this.publishingTown = true;
    try {
      await this.client.shareTown(want);
      this.townSent = key;
      this.townAt = Date.now();
    } catch {} finally { this.publishingTown = false; }
  }

  viewTown(id) {
    this.run(async () => {
      const town = await this.client.town(id);
      this.peek = town;
      this.close();
      this.voyage();
      this.scene();
      window.dispatchEvent(new Event('swarm:center-town'));
    });
  }

  async refreshTown() {
    const peek = this.peek;
    if (!peek || document.hidden || this.refreshing) return;
    this.refreshing = true;
    try {
      const town = await this.client.town(peek.id);
      if (this.peek?.id !== peek.id) return;
      this.peek = town;
      this.voyage();
      this.scene();
    } catch {
      if (this.peek?.id === peek.id) {
        this.endPeek();
        this.notice(peek.name + ' stopped sharing their town.');
      }
    } finally { this.refreshing = false; }
  }

  endPeek(quiet) {
    if (!this.peek) return;
    this.peek = null;
    this.voyage();
    if (quiet) return;
    this.scene();
    window.dispatchEvent(new Event('swarm:center-town'));
  }

  async online() {
    this.unavailable = false;
    remember(false);
    await this.client.commons();
    this.page('chat');
  }

  block(player) {
    this.run(async () => {
      if (typeof this.client.block !== 'function') throw new Error('Blocking is not available yet.');
      this.muted.add(player.id);
      const result = await this.client.block(player.id);
      if (result?.status) this.syncMatch(result.status === 'matched'
        ? { state: 'matched', partner: result.partner, room: result.room, messages: [] }
        : { state: 'waiting', partner: null, messages: [] });
      this.memberKey = null;
      if (this.room) this.chat();
      this.info(player.name + ' is blocked. You won’t be matched with them.');
    });
  }

  pair(method) {
    this.run(async () => {
      if (method === 'unmatch') {
        await this.client.unmatch();
        this.syncMatch(null);
        return;
      }
      const result = await this.client[method]();
      this.syncMatch(result.status === 'matched'
        ? { state: 'matched', partner: result.partner, room: result.room, messages: [] }
        : { state: 'waiting', partner: null, messages: [] });
    });
  }

  syncMatch(match) {
    const before = this.match;
    this.match = match;
    const fresh = match?.state === 'matched' && (before?.state !== 'matched' || before.room !== match.room);
    if (fresh) {
      $('h-pair-message').value = '';
      updateComposer($('h-pair-message'));
      if (this.panel.hidden || this.current !== 'match') {
        this.pairUnread = true;
        this.notice('You’re matched with ' + match.partner?.name + '. Open the harbor’s 1:1 tab to chat.');
      }
    }
    if (match?.state === 'partner_left' && before?.state === 'matched' && this.current !== 'match') {
      this.notice((before.partner?.name || 'Your partner') + ' left the one-to-one chat.');
    }
    const last = match?.messages?.at(-1);
    if (last && last.player_id !== this.id && !this.muted.has(last.player_id)
        && last.id !== before?.messages?.at(-1)?.id && (this.panel.hidden || this.current !== 'match')) this.pairUnread = true;
    this.renderMatch();
    this.status();
  }

  renderMatch() {
    const match = this.match;
    const state = match?.state ?? 'idle';
    const partner = match?.partner;
    const src = '/assets/heroes/' + (Object.hasOwn(HEROES, partner?.avatar) ? partner.avatar : 'captain') + '.webp';
    if ($('h-partner-art').getAttribute('src') !== src) $('h-partner-art').src = src;
    $('h-partner-name').textContent = state === 'matched' && partner ? partner.name : 'One-to-one chat';
    if (state !== 'waiting') this.waitingSince = 0;
    else if (!this.waitingSince) this.waitingSince = Date.now();
    const lonely = state === 'waiting' && Date.now() - this.waitingSince > LONELY_MS;
    $('h-pair-state').textContent = {
      idle: '',
      waiting: lonely
        ? 'No one else is looking right now. You’ll be paired as soon as someone joins. The Commons is open meanwhile.'
        : 'Looking for someone to chat with…',
      matched: '',
      partner_left: (partner?.name || 'Your partner') + ' left. Find someone new?',
    }[state];
    const live = state === 'matched';
    $('h-match').dataset.state = state;
    $('h-partner-busy').textContent = live ? busyText(partner?.busy) : '';
    $('h-partner-town').hidden = !live || !partner?.busy;
    $('h-pair-compose').hidden = !live;
    $('h-pair-messages').hidden = !live && !match?.messages?.length;
    $('h-pair-find').hidden = state === 'matched' || state === 'waiting';
    $('h-pair-skip').hidden = $('h-pair-block').hidden = !live;
    $('h-pair-leave').hidden = state === 'idle';
    $('h-pair-leave').textContent = state === 'waiting' ? 'Stop looking' : 'Leave';
    $('h-pair-go').textContent = state === 'matched' ? 'Open chat' : state === 'waiting' ? 'Searching…' : 'Find someone';
    const visible = (match?.messages ?? []).filter(m => !this.muted.has(m.player_id));
    const key = JSON.stringify([match?.room, visible.map(m => m.id)]);
    if (key === this.pairKey) return;
    this.pairKey = key;
    const list = $('h-pair-messages');
    const reset = this.threadRoom !== match?.room;
    if (reset) list.replaceChildren();
    this.threadRoom = match?.room;
    renderThread(list, visible, this.id, [partner], null, reset);
  }

  send(text, emote = false) {
    if (!text.trim()) return;
    const room = this.room?.island.id;
    this.run(async () => {
      await this.client.say(text);
      if (room === this.room?.island.id && !emote && $('h-message').value === text) $('h-message').value = '';
      updateComposer($('h-message'));
    });
  }
}
