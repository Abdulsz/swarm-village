// Seconds of clear weather between showers, and seconds of rain per shower.
export const CLEAR_TIME = [60, 180];
export const RAIN_TIME = [20, 40];

export class Weather {
  constructor(mode, now, random = Math.random) {
    this.random = random;
    this.setMode(mode, now);
  }

  setMode(mode, now) {
    this.mode = ['clear', 'rain'].includes(mode) ? mode : 'auto';
    this.raining = this.mode === 'rain';
    this.next = this.mode === 'auto' ? now + this.duration(CLEAR_TIME) : Infinity;
  }

  duration([min, max]) {
    return min + this.random() * (max - min);
  }

  update(now) {
    if (now < this.next) return;
    this.raining = !this.raining;
    this.next = now + this.duration(this.raining ? RAIN_TIME : CLEAR_TIME);
  }
}

function read(key) {
  try { return localStorage.getItem('swarm-village.' + key); } catch { return null; }
}

function save(key, value) {
  try { localStorage.setItem('swarm-village.' + key, value); } catch { /* Private browsing */ }
}

const clock = () => performance.now() / 1000;
const approach = (current, target, step) => current + Math.max(-step, Math.min(step, target - current));

export class SkyControls {
  constructor(reducedMotion) {
    this.reducedMotion = reducedMotion;
    this.weather = new Weather(read('weather'), clock());
    this.dark = read('light') === 'night';
    this.night = Number(this.dark);
    this.rain = Number(this.weather.raining);
    const controls = document.getElementById('climate');
    const menu = document.getElementById('weather');
    const summary = menu.querySelector('summary');
    const close = () => { menu.open = false; summary.focus(); };
    this.status = document.getElementById('weather-status');
    this.schedule = document.getElementById('weather-schedule');
    for (const input of controls.querySelectorAll('input')) {
      input.checked = input.name === 'light' ? (input.value === 'night') === this.dark : input.value === this.weather.mode;
      input.addEventListener('change', () => {
        if (input.name === 'light') this.dark = input.value === 'night';
        else this.weather.setMode(input.value, clock());
        save(input.name, input.value);
        this.update(0);
      });
    }
    menu.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    });
    document.addEventListener('pointerdown', e => {
      if (menu.open && !menu.contains(e.target)) menu.open = false;
    });
    menu.addEventListener('focusout', e => {
      if (e.relatedTarget && !menu.contains(e.relatedTarget)) menu.open = false;
    });
    this.update(0);
  }

  update(dt) {
    const now = clock();
    const w = this.weather;
    w.update(now);
    this.night = approach(this.night, Number(this.dark), this.reducedMotion ? 1 : dt/.95);
    this.rain = approach(this.rain, Number(w.raining), this.reducedMotion ? 1 : dt/1.8);
    const condition = w.raining ? 'Rain' : 'Clear';
    const auto = w.mode === 'auto';
    const status = auto ? condition + ' · Auto' : condition;
    if (this.status.textContent !== status) {
      this.status.textContent = status;
      document.body.classList.toggle('raining', w.raining);
    }
    const left = Math.ceil(w.next - now);
    const next = w.raining ? 'Clearing in ' : 'Rain in ';
    const text = auto ? next + Math.floor(left/60) + ':' + String(left%60).padStart(2,'0') : 'Automatic showers are off';
    if (this.schedule.textContent !== text) this.schedule.textContent = text;
  }
}
