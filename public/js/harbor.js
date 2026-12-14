import { HEROES } from './config.js';
import { Multiplayer } from './multiplayer.js';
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

export class Harbor {
  constructor(ctx, islands, clearTip) {
    this.ctx = ctx;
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
    this.tabs.forEach(tab => tab.onclick = () => this.page(tab.dataset.view));
    $('z-harbor').onclick = () => this.panel.hidden ? this.open() : this.close();
    $('harbor-close').onclick = () => this.close();
    $('harbor-project').onclick = () => this.open('chat');
    $('harbor-home').onclick = () => this.travel(this.profile.id);
    $('h-new').onclick = () => this.signup(!this.registering);
    $('h-login').onsubmit = event => {
      event.preventDefault();
      this.run(async () => {
        const method = this.registering ? 'signUp' : 'signIn';
        const result = await this.client[method]($('h-email').value.trim(), $('h-password').value);
        $('h-password').value = '';
        if (result.confirmation) {
          this.signup(false);
          this.info('Confirm your email, then return here to sign in.');
        } else await this.join(result);
      });
    };
    $('h-open').onchange = () => this.sharingOptions();
    $('h-live').onchange = () => { this.draftSession = $('h-live').checked ? this.ctx.currentSession : null; };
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
    $('h-compose').onsubmit = event => {
      event.preventDefault();
      this.send($('h-message').value);
    };
    for (const item of $('h-emotes').children) item.onclick = () => this.send(item.dataset.emote, true);
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !this.panel.hidden) this.close();
    });
    window.addEventListener('pagehide', () => { this.client?.disconnect(); this.offline(); this.close(); });
    setInterval(() => {
      if (!this.panel.hidden && this.current === 'explore' && !document.hidden) this.discover();
    }, 10000);
    setInterval(() => this.publish(), 4000);
  }

  get away() { return !!this.room && this.room.island.id !== this.id; }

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
    if (this.profile) return this.page(view || (this.away || this.unread ? 'chat' : 'explore'));
    if (this.id || this.busy) return;
    this.run(async () => {
      this.status();
      if (!this.client) {
        const config = await fetch('/api/multiplayer', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
        if (!config || !window.supabase) return this.page('offline');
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
    this.panel.hidden = true;
    $('z-harbor').setAttribute('aria-expanded', 'false');
    $('h-password').value = '';
    $('z-harbor').focus({ preventScroll: true });
  }

  page(view) {
    this.info('');
    this.current = view;
    for (const section of $('harbor-pages').children) section.hidden = section.id !== 'h-' + view;
    $('harbor-pages').scrollTop = 0;
    for (const tab of this.tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === view));
    if (view === 'explore') this.discover();
    if (view === 'chat') {
      this.unread = false;
      $('h-messages').scrollTop = $('h-messages').scrollHeight;
    }
    if (view === 'profile') this.edit();
    this.status();
  }

  status() {
    const open = this.profile?.is_open;
    $('harbor-tabs').hidden = !this.profile;
    $('h-out').hidden = !this.id;
    $('h-lock').hidden = !open;
    $('harbor-status').textContent = this.stale ? 'Reconnecting…' : this.profile
      ? this.profile.name + (open ? ' · Open to visitors' : ' · Private island') : 'Multiplayer';
    $('z-harbor').classList.toggle('hosting', !!open);
    $('z-harbor').classList.toggle('unread', !!this.unread);
    document.querySelector('[data-view="chat"]').textContent = this.unread ? 'Chat •' : 'Chat';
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

  async join({ id, profile }) {
    // A returning browser must never re-open a previously shared island by itself.
    if (profile?.is_open) profile = await this.client.save({ ...profile, is_open: false });
    this.id = id;
    this.profile = profile;
    $('h-login').reset();
    if (!profile) return this.page('profile');
    this.page('explore');
    await this.client.visit(id);
  }

  offline() {
    const visiting = this.away;
    this.id = this.profile = this.room = this.sharing = null;
    this.destinations = [];
    this.muted.clear();
    this.seen.clear();
    this.unread = this.stale = false;
    this.memberKey = this.messageKey = this.listKey = null;
    $('h-list').replaceChildren();
    $('h-ports').replaceChildren();
    $('h-link').removeAttribute('href');
    for (const key of ['h-link','h-room','h-intro','harbor-host']) $(key).textContent = '';
    $('h-players').replaceChildren();
    $('h-messages').replaceChildren();
    $('h-message').value = '';
    $('h-profile').reset();
    $('h-login').reset();
    $('voyage').hidden = true;
    document.body.classList.remove('visiting');
    this.islands.sync({ self: null });
    if (visiting) $('z-town').click();
    this.signup(false);
    this.page('login');
  }

  edit() {
    const p = this.profile;
    for (const key of ['name', 'title', 'description', 'url']) $('h-' + key).value = p?.[key] || '';
    for (const input of $('h-heroes').querySelectorAll('input')) input.checked = input.value === (p?.avatar || 'captain');
    $('h-open').checked = !!p?.is_open;
    this.draftSession = this.sharing?.session;
    $('h-live').checked = !!this.draftSession;
    this.sharingOptions();
  }

  sharingOptions() {
    const open = $('h-open').checked;
    $('h-share').hidden = $('h-share').disabled = !open;
    $('h-save').textContent = open ? 'Save & open island' : this.profile ? 'Save private island' : 'Save traveler';
    $('h-live').disabled = !this.ctx.currentSession;
    $('h-sharing').textContent = this.ctx.currentSession
      ? 'Only guild types and construction stages from the selected session. No task text, paths or logs.'
      : 'Start an agent session to share construction.';
  }

  async save() {
    const open = $('h-open').checked;
    const session = open && $('h-live').checked ? this.draftSession : null;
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
    if (!this.away) await this.client.visit(this.id);
    this.page('explore');
    this.info(open ? 'Your island is open to visitors.' : 'Your island is private.');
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
      const villages = await this.client.list();
      if (id !== this.id) return;
      // Heartbeat order changes every poll. Keep the chart stable while browsing.
      villages.sort((a, b) => a.id.localeCompare(b.id));
      this.destinations = villages;
      $('h-empty').textContent = 'No other islands are open right now. Invite a friend to sign in and open their island.';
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
        this.info('That island is no longer open.');
        return;
      }
      this.close();
      if (this.away) this.notice('Visiting ' + room.island.name + ' · Click a path to walk or a guild hall to see the project.');
    });
  }

  sync(room) {
    const { island, players, messages, hosting } = room;
    const changed = this.room?.island.id !== island.id;
    const wasAway = this.away;
    this.stale = false;
    this.room = room;
    if (!this.away) this.profile = island;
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
      $('h-members').open = false;
      $('voyage').hidden = !this.away;
      document.body.classList.toggle('visiting', this.away);
      if (wasAway && !this.away && !this.busy) this.notice('That island closed. You’re back home.');
      if (this.current === 'chat') this.info('');
      if (this.current === 'explore') {
        this.chart(this.destinations);
        if (!this.panel.hidden && wasAway) this.discover();
      }
    }
    $('harbor-host').textContent = island.name;
    this.islands.sync({ self: this.profile, players, visiting: this.away ? island : null });
    if (changed) this.islands.focusSelf();
    for (const message of messages) {
      if (this.seen.has(message.id) || this.muted.has(message.player_id)) continue;
      this.islands.say(message.player_id, message.body);
      if (message.player_id !== this.id && (this.panel.hidden || this.current !== 'chat')) this.unread = true;
    }
    this.seen = new Set(messages.map(m => m.id));
    this.status();
    this.chat();
  }

  chat() {
    const { island, players, messages } = this.room;
    $('h-room').textContent = island.title || island.name + '’s island';
    $('h-intro').textContent = island.description || (this.away ? 'The owner hasn’t added a description yet.' : '');
    const link = $('h-link');
    link.hidden = !island.url;
    if (island.url) {
      link.href = island.url;
      link.textContent = 'Open showcase ↗ ' + new URL(island.url).host;
    } else link.removeAttribute('href');
    const open = island.is_open;
    for (const id of ['h-members', 'h-compose', 'h-emotes', 'h-messages']) $(id).hidden = !open;
    $('h-privacy').textContent = open
      ? 'Everyone here can read your messages. You can see the last 10 minutes of this visit.'
      : 'Chat is available on open islands. Explore another island or open yours under My island.';
    const members = [...players].sort((a, b) => a.id.localeCompare(b.id));
    const key = JSON.stringify(members.map(p => [p.id, p.name, this.muted.has(p.id)]));
    if (this.memberKey !== key) {
      this.memberKey = key;
      $('h-count').textContent = players.length + (players.length === 1 ? ' traveler here' : ' travelers here');
      $('h-players').replaceChildren(...members.map(player => {
        const item = node('li');
        const role = player.id === this.id ? ' (you)' : player.id === island.id ? ' (host)' : '';
        item.append(node('strong', player.name + role));
        if (player.id !== this.id) {
          const muted = this.muted.has(player.id);
          item.append(button(muted ? 'Unmute' : 'Mute', () => {
            if (muted) this.muted.delete(player.id);
            else this.muted.add(player.id);
            this.chat();
          }));
        }
        return item;
      }));
    }
    const visible = messages.filter(m => !this.muted.has(m.player_id));
    const messageKey = JSON.stringify(visible.map(m => m.id));
    if (messageKey === this.messageKey) return;
    this.messageKey = messageKey;
    const list = $('h-messages');
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    const rows = visible.map(message => {
      const row = node('li');
      const author = message.player_id === this.id ? 'You' : message.name;
      const name = node('strong', author);
      if (message.player_id === this.id) name.className = 'mine';
      else if (message.player_id === island.id) name.append(node('small', ' Host'));
      row.append(name, ' ', message.body);
      return row;
    });
    list.replaceChildren(...(rows.length ? rows : [node('li', 'No messages yet. Send a wave to say hello.')]));
    if (atEnd) list.scrollTop = list.scrollHeight;
  }

  send(text, emote = false) {
    const room = this.room?.island.id;
    this.run(async () => {
      await this.client.say(text);
      if (room === this.room?.island.id && !emote && $('h-message').value === text) $('h-message').value = '';
    });
  }
}
