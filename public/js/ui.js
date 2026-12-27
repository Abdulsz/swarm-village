// DOM HUD: roster, detail panel, chronicle feed, toasts, tooltip, stats.
import { HEROES, CAT, niceType, heroTitle } from './config.js';
import { menuSessions } from './sessions.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// avatar ids come from the server; only known hero ids may reach a URL or a style attribute
const heroId = (id) => (Object.prototype.hasOwnProperty.call(HEROES, id) ? id : Object.keys(HEROES)[0]);
const heroImg = (id) => `/assets/heroes/${encodeURIComponent(heroId(id))}.webp`;
const iconImg = (k) => `/assets/icons/${encodeURIComponent(String(k || 'scroll'))}.webp`;
const fmtMs = (ms) => (ms == null ? '' : ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's');
const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`; };
const heroColor = (id) => { const c = HEROES[heroId(id)]?.color; return /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#5b8cff'; };
const STATUS_CLASS = { spawning: 'spawning', working: 'working', done: 'done' };
const avatar = (id, status = '') => `<div class="avatar ${STATUS_CLASS[status] || ''}" style="--c:${heroColor(id)}"><img src="${esc(heroImg(id))}" alt=""></div>`;
const setHtml = (el, html) => { if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } };
const STATUS_LABEL = { spawning: 'Arriving', working: 'At work', done: 'Quest complete' };

function nowText(a) {
  if (a.status === 'done') return { icon: 'trophy', t: 'Quest complete', s: '' };
  if (a.currentTool) { const c = CAT[a.currentTool.cat] || CAT.tinker; return { icon: c.icon, t: `${c.label} · ${a.currentTool.tool}`, s: a.currentTool.summary || '' }; }
  if (a.status === 'spawning') return { icon: 'scroll', t: 'Marching to the guild hall', s: '' };
  return { icon: 'scroll', t: 'Thinking…', s: '' };
}

export class UI {
  constructor(ctx) {
    this.ctx = ctx;
    this.selected = null;
    this.lastStats = {};
    this.lineQueue = []; this.lastLineAt = 0;
    $('panel-close').onclick = () => ctx.select(null);
    $('roster-toggle').onclick = () => { const r = $('roster'); r.classList.toggle('collapsed'); $('roster-toggle').setAttribute('aria-expanded', !r.classList.contains('collapsed')); };
    if (window.matchMedia('(max-width: 820px)').matches) { $('roster').classList.add('collapsed'); $('roster-toggle').setAttribute('aria-expanded', 'false'); }
    // The public site has no local server: never call /api there.
    const local = !ctx.web;
    $('btn-clear').onclick = () => local && fetch('/api/clear', { method: 'POST' });
    $('roster-list').addEventListener('click', (e) => { const li = e.target.closest('[data-id]'); if (li) { ctx.select(li.dataset.id); ctx.focusAgent(li.dataset.id); } });
    $('roster-list').addEventListener('pointerover', (e) => { const li = e.target.closest('[data-id]'); if (li) ctx.hover(li.dataset.id, true, true); });
    $('roster-list').addEventListener('pointerout', (e) => { const li = e.target.closest('[data-id]'); if (li) ctx.hover(li.dataset.id, false, true); });
    $('p-heroes').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-hero]'); if (!local || !b || !this.selected || this.selected === 'orchestrator') return;
      fetch('/api/avatar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agentId: this.selected, avatar: b.dataset.hero, applyToType: $('p-hero-type').checked }) });
    });
    $('p-whisper-send').onclick = () => this.sendWhisper();
    $('p-whisper').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.sendWhisper(); } });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.target.closest('textarea')) ctx.select(null); });
    $('p-heroes').innerHTML = Object.entries(HEROES).map(([id, h]) => `<button data-hero="${id}" style="--c:${h.color}" title="${h.name}" aria-label="${h.name}"><img src="${heroImg(id)}" alt=""></button>`).join('');
    // tooltip follows the mouse
    this.mouse = { x: 0, y: 0 };
    window.addEventListener('pointermove', (e) => { this.mouse = { x: e.clientX, y: e.clientY }; if (!$('tooltip').classList.contains('hidden')) this.placeTip(); });
    setInterval(() => { if (this.selected) this.renderPanel(); this.renderRoster(); }, 1000);
  }

  // ----------------------------------------------------------- stats + roster
  visible() { const { agents, currentSession } = this.ctx; return Object.values(agents).filter((a) => !currentSession || a.sessionId === currentSession); }

  renderStats(rate) {
    const vis = this.visible();
    const vals = { 'stat-active': vis.filter((a) => a.status !== 'done').length, 'stat-done': vis.filter((a) => a.status === 'done').length, 'stat-rate': rate };
    for (const [id, v] of Object.entries(vals)) {
      if (v === undefined) continue;
      if (this.lastStats[id] !== v) { $(id).textContent = v; if (this.lastStats[id] !== undefined) { const p = $(id).closest('.stat'); p.classList.remove('bump'); void p.offsetWidth; p.classList.add('bump'); } this.lastStats[id] = v; }
    }
  }

  renderSession() {
    const { sessions, currentSession } = this.ctx;
    const s = sessions[currentSession];
    $('session-name').textContent = s ? (s.cwd ? s.cwd.split(/[\\/]/).filter(Boolean).pop() : s.id.slice(0, 8)) : 'Awaiting the orchestrator';
    const list = menuSessions(sessions, currentSession);
    const sel = $('session-select');
    sel.classList.toggle('hidden', list.length < 2);
    const html = list.map((x) => `<option value="${esc(x.id)}" ${x.id === currentSession ? 'selected' : ''}>${esc((x.cwd || x.id).split(/[\\/]/).filter(Boolean).pop())}</option>`).join('');
    if (sel.innerHTML !== html) sel.innerHTML = html;
  }

  renderRoster() {
    const vis = this.visible().sort((p, q) => (p.status === 'done') - (q.status === 'done') || q.startedAt - p.startedAt);
    $('roster-count').textContent = vis.length;
    $('roster-empty').classList.toggle('hidden', vis.length > 0);
    $('btn-clear').closest('footer').classList.toggle('hidden', !vis.some((a) => a.status === 'done'));
    const list = $('roster-list');
    const existing = new Map([...list.querySelectorAll('[data-id]')].map((li) => [li.dataset.id, li]));
    const ordered = [];
    const hasActive = vis.some((a) => a.status !== 'done');
    const hasDone = vis.some((a) => a.status === 'done');
    if (hasActive && hasDone && !this.doneHeader) {
      this.doneHeader = document.createElement('li');
      this.doneHeader.className = 'roster-group';
      this.doneHeader.textContent = 'Completed';
      this.doneHeader.setAttribute('aria-hidden', 'true');
    }
    vis.forEach((a) => {
      if (a.status === 'done' && hasActive && hasDone && !ordered.includes(this.doneHeader)) ordered.push(this.doneHeader);
      const n = nowText(a);
      const elapsed = a.startedAt ? dur(Math.max(0, (a.endedAt || Date.now()) - a.startedAt)) : '';
      const html = `${avatar(a.avatar, a.status)}<div class="who"><div class="name"><span>${esc(a.name)}</span><small>${esc(niceType(a.type))}</small></div>` +
        `<div class="doing"><img src="${iconImg(n.icon)}" alt=""><span>${esc(a.status === 'done' ? (a.description || 'Quest complete') : n.s || n.t)}</span></div></div>${a.status === 'done' ? '' : '<span class="elapsed" title="Time at work"></span>'}`;
      let li = existing.get(a.id);
      const isNew = !li;
      if (!li) { li = document.createElement('li'); li.dataset.id = a.id; li.tabIndex = 0; li.setAttribute('role', 'button'); li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); li.click(); } }); }
      if (li.dataset.html !== html) { li.innerHTML = html; li.dataset.html = html; }
      if (a.status !== 'done') li.querySelector('.elapsed').textContent = elapsed;
      li.className = `row ${a.status}${this.selected === a.id ? ' sel' : ''}${this.ctx.hoverId === a.id ? ' hl' : ''}${isNew ? ' enter' : ''}`;
      li.setAttribute('aria-label', `${heroTitle(a)}, ${a.description || niceType(a.type)}, ${STATUS_LABEL[a.status]}`);
      ordered.push(li);
      existing.delete(a.id);
    });
    ordered.forEach((li, i) => { if (list.children[i] !== li) list.insertBefore(li, list.children[i] || null); });
    for (const li of existing.values()) li.remove();
    if (!hasActive || !hasDone) this.doneHeader?.remove();
  }

  // ----------------------------------------------------------- panel
  open(id) { this.selected = id; $('panel').classList.remove('hidden'); if (window.matchMedia('(max-width: 820px)').matches) { $('roster').classList.add('collapsed'); $('roster-toggle').setAttribute('aria-expanded', 'false'); } this.renderPanel(true); this.renderRoster(); }
  close() {
    this.selected = null;
    if (this.ctx.selectedId) this.ctx.selectedId = null; // e.g. the selected agent was cleared or pruned
    $('panel').classList.add('hidden'); this.renderRoster();
  }

  renderPanel(first = false) {
    const id = this.selected; if (!id) return;
    if (id === 'orchestrator') return this.renderOrchestrator(first);
    const a = this.ctx.agents[id]; if (!a) return this.close();
    const h = HEROES[a.avatar] || {};
    $('p-banner').style.setProperty('--c', heroColor(a.avatar));
    const img = $('p-hero'); if (img.dataset.src !== heroImg(a.avatar)) { img.src = heroImg(a.avatar); img.dataset.src = heroImg(a.avatar); img.style.animation = 'none'; void img.offsetWidth; img.style.animation = ''; }
    const typeName = niceType(a.type);
    $('p-eyebrow').textContent = `${h.name || 'Hero'} · ${/\bagent$/i.test(typeName) ? typeName : typeName + ' agent'}`;
    $('p-name').textContent = a.name || 'Unnamed';
    const st = $('p-status'); st.className = `pill ${a.status}`; st.textContent = STATUS_LABEL[a.status];
    $('p-time').textContent = dur((a.endedAt || Date.now()) - a.startedAt);
    $('p-time').hidden = false;
    $('p-actions').textContent = `${a.toolCount} actions${a.model ? ' · ' + a.model : ''}`;
    $('p-branch').hidden = !a.branch;
    $('p-branch').textContent = a.branch ? `Branch ${a.branch}` : '';
    $('p-branch').title = a.branch ? a.cwd : '';
    $('p-desc').textContent = a.description || 'No quest description was given.';
    $('p-prompt-wrap').classList.toggle('hidden', !a.prompt);
    $('p-prompt').textContent = a.prompt || '';
    const n = nowText(a);
    $('p-now-wrap').classList.toggle('hidden', a.status === 'done');
    const nowHtml = `<img src="${iconImg(n.icon)}" alt=""><div><div class="t">${esc(n.t)}</div>${n.s ? `<div class="s">${esc(n.s)}</div>` : ''}</div>`;
    if ($('p-now').dataset.html !== nowHtml) { $('p-now').innerHTML = nowHtml; $('p-now').dataset.html = nowHtml; }
    $('p-whisper-wrap').classList.toggle('hidden', a.status === 'done' && !a.whispers.length);
    $('p-whisper').disabled = $('p-whisper-send').disabled = a.status === 'done';
    setHtml($('p-whispers'), a.whispers.slice().reverse().map((w) => {
      const cls = w.deliveredAt ? 'delivered' : a.status === 'done' ? 'undelivered' : '';
      const st = w.deliveredAt ? `Delivered ${ago(w.deliveredAt)}` : a.status === 'done' ? 'Not delivered — agent finished' : 'Waiting for its next action…';
      return `<li class="${cls}">${esc(w.text)}<span class="st">${st}</span></li>`;
    }).join(''));
    $('p-result-wrap').classList.toggle('hidden', !a.result);
    $('p-result').textContent = a.result || '';
    $('p-log-wrap').classList.remove('hidden');
    setHtml($('p-log'), a.log.slice(-80).reverse().map((e) => `<li class="${esc(e.status)}"><img src="${iconImg(CAT[e.cat]?.icon || 'tinker')}" alt=""><span class="entry" title="${esc(e.summary)}"><span class="tn">${esc(e.tool)}</span><span class="ts">${esc(e.summary)}</span></span><span class="ms">${e.status === 'running' ? 'running' : e.status === 'error' ? 'failed' : esc(fmtMs(e.ms))}</span></li>`).join('') || `<li class="log-empty"><img src="${iconImg('scroll')}" alt=""><span>No actions yet</span></li>`);
    $('p-heroes-wrap').classList.remove('hidden');
    for (const b of $('p-heroes').children) { const selected = b.dataset.hero === a.avatar; b.classList.toggle('sel', selected); b.setAttribute('aria-pressed', String(selected)); }
    if (first) { this.whisperError(''); $('p-hero-typename').textContent = niceType(a.type); $('p-hero-type').checked = false; $('panel').querySelector('.panel-body').scrollTop = 0; }
  }

  renderOrchestrator(first) {
    const { sessions, currentSession } = this.ctx; const s = sessions[currentSession] || {};
    const vis = this.visible();
    $('p-banner').style.setProperty('--c', '#f0c869');
    const img = $('p-hero'); if (img.dataset.src !== 'citadel') { img.src = '/assets/buildings/citadel.webp'; img.dataset.src = 'citadel'; }
    $('p-eyebrow').textContent = 'Main session';
    $('p-name').textContent = 'The Orchestrator';
    const busy = s.busy !== false; // sessions from older servers have no busy flag
    const st = $('p-status'); st.className = busy ? 'pill working' : 'pill ghost'; st.textContent = s.currentTool ? 'Acting' : busy ? 'Thinking' : 'Idle';
    $('p-time').textContent = busy && s.busySince ? dur(Date.now() - s.busySince) : '';
    $('p-time').hidden = !$('p-time').textContent;
    $('p-actions').textContent = `${s.toolCount || 0} actions`;
    $('p-branch').hidden = true;
    $('p-desc').textContent = s.cwd || 'Claude Code main session';
    $('p-prompt-wrap').classList.add('hidden');
    $('p-now-wrap').classList.remove('hidden');
    const c = s.currentTool ? CAT[s.currentTool.cat] || CAT.tinker : null;
    setHtml($('p-now'), c ? `<img src="${iconImg(c.icon)}" alt=""><div><div class="t">${esc(c.label)} · ${esc(s.currentTool.tool)}</div><div class="s">${esc(s.currentTool.summary)}</div></div>` : busy ? `<img src="${iconImg('scroll')}" alt=""><div><div class="t">Thinking</div><div class="s">planning the next move</div></div>`
      : `<img src="${iconImg('scroll')}" alt=""><div><div class="t">Idle</div><div class="s">waiting for your next message</div></div>`);
    $('p-whisper-wrap').classList.add('hidden'); $('p-heroes-wrap').classList.add('hidden'); $('p-result-wrap').classList.add('hidden');
    setHtml($('p-log'), vis.map((a) => `<li class="${a.status === 'done' ? 'ok' : 'running'}"><img src="${esc(heroImg(a.avatar))}" alt=""><span class="entry" title="${esc(a.description)}"><span class="tn">${esc(a.name)}</span><span class="ts">${esc(a.description)}</span></span><span class="ms">${STATUS_LABEL[a.status] || ''}</span></li>`).join('') || `<li class="log-empty"><img src="${iconImg('scroll')}" alt=""><span>No agents dispatched yet</span></li>`);
  }

  whisperError(msg) {
    const el = $('p-whisper-error');
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
  }

  async sendWhisper() {
    const ta = $('p-whisper'), text = ta.value.trim();
    if (this.ctx.web || !text || !this.selected) return;
    const id = this.selected;
    const btn = $('p-whisper-send'); btn.disabled = true;
    this.whisperError('');
    try {
      const r = await fetch('/api/whisper', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agentId: id, text }) });
      if (r.ok) { ta.value = ''; this.ctx.whisperFx(id); }
      else {
        let detail = '';
        try { detail = (await r.json())?.error || ''; } catch { /* non-JSON body */ }
        const why = { 400: 'That note could not be sent', 404: 'This agent is no longer in the village', 409: 'This agent has already finished its quest', 413: 'That note is too long', 429: 'Too many whispers at once, wait a moment' }[r.status] || `The village could not deliver that (error ${r.status})`;
        this.whisperError(detail && typeof detail === 'string' ? `${why}: ${detail}` : `${why}.`);
      }
    } catch {
      this.whisperError('Could not reach the village server. Check that it is still running.');
    } finally {
      // the agent may have finished while we waited; renderPanel decides the final state
      btn.disabled = false;
      if (this.selected === id) this.renderPanel();
    }
  }

  // ----------------------------------------------------------- chronicle + toasts
  // `html` may only contain text and <b> markup (main.js escapes the dynamic parts); anything else
  // is reduced to plain text, so a stray tag can never become live markup.
  chronicle(icon, html) {
    const now = performance.now();
    if (now - this.lastLineAt < 280) return; // keep the feed readable when the swarm is hectic
    this.lastLineAt = now;
    const box = $('chronicle');
    const el = document.createElement('div'); el.className = 'line';
    const img = document.createElement('img'); img.src = iconImg(icon); img.alt = ''; el.appendChild(img);
    const tpl = document.createElement('template'); tpl.innerHTML = String(html ?? '');
    for (const n of tpl.content.childNodes) {
      if (n.nodeType === Node.ELEMENT_NODE && n.tagName === 'B') { const b = document.createElement('b'); b.textContent = n.textContent; el.appendChild(b); }
      else el.appendChild(document.createTextNode(n.textContent));
    }
    box.appendChild(el);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => el.classList.add('old'), 4200);
    setTimeout(() => el.remove(), 5000);
  }
  toast(kind, a) {
    const el = document.createElement('div'); el.className = 'toast';
    const k = kind === 'arrive' ? 'A hero answers the call' : 'Quest complete';
    el.innerHTML = `${avatar(a.avatar)}<div><div class="k">${k}</div><div class="v">${esc(heroTitle(a))}</div><div class="d">${esc(a.description || niceType(a.type))}</div></div>`;
    $('toasts').appendChild(el);
    while ($('toasts').children.length > 3) $('toasts').firstChild.remove();
    setTimeout(() => el.classList.add('out'), 3600);
    setTimeout(() => el.remove(), 4200);
  }

  // ----------------------------------------------------------- tooltip
  tip(id) {
    const t = $('tooltip');
    if (id == null) { t.classList.add('hidden'); return; }
    if (id === 'orchestrator') {
      const s = this.ctx.sessions[this.ctx.currentSession] || {};
      const c = s.currentTool ? CAT[s.currentTool.cat] || CAT.tinker : null;
      t.innerHTML = `<div class="tt">The Orchestrator</div><div class="ts">Main session</div><div class="td">${esc(s.cwd || 'Claude Code')}</div><div class="tn"><img src="${iconImg(c?.icon || 'scroll')}" alt="">${c ? esc(`${s.currentTool.tool} · ${s.currentTool.summary}`) : s.busy === false ? 'Idle' : 'Thinking'}</div>`;
    } else {
      const a = this.ctx.agents[id]; if (!a) return;
      const n = nowText(a);
      t.innerHTML = `<div class="tt">${esc(heroTitle(a))}</div><div class="ts">${esc(niceType(a.type))} · ${STATUS_LABEL[a.status]}</div><div class="td">${esc(a.description || 'No description')}</div>${a.branch ? `<div class="tb">Branch ${esc(a.branch)}</div>` : ''}<div class="tn"><img src="${iconImg(n.icon)}" alt="">${esc(n.s ? `${n.t.split(' · ')[0]} ${n.s}` : n.t)}</div>`;
    }
    t.classList.remove('hidden'); this.placeTip();
  }
  placeTip() { const t = $('tooltip'); t.style.left = Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, this.mouse.x + 18)) + 'px'; t.style.top = Math.max(8, Math.min(innerHeight - t.offsetHeight - 8, this.mouse.y + 18)) + 'px'; }
}
