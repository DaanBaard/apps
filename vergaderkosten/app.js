(() => {
  'use strict';

  const CURRENCIES = [
    { code: 'EUR', label: '€' },
    { code: 'USD', label: '$' },
    { code: 'GBP', label: '£' },
    { code: 'CHF', label: 'CHF' }
  ];

  const I18N = {
    nl: {
      locale: 'nl-NL', htmlTitle: 'Vergaderkostenteller',
      newMeeting: 'Nieuwe vergadering', title: 'Wat kost dit overleg?', modeLabel: 'Manier van invullen',
      tabAvg: 'Gemiddeld tarief', tabPp: 'Per deelnemer', currency: 'Valuta',
      avgRate: 'Gemiddeld uurtarief per persoon', attendees: 'Aantal aanwezigen', less: 'Eén minder', more: 'Eén meer',
      nameOpt: 'Naam (optioneel)', perHour: 'per uur', addPerson: 'Deelnemer toevoegen', start: 'Start de teller',
      running: 'Vergadering loopt', costSoFar: 'Kosten tot nu toe', attendeesShort: 'Aanwezigen', avgRateShort: 'Gem. uurtarief',
      done: 'Klaar?', stop: 'Stop', ended: 'Vergadering afgelopen', totalCost: 'Totale kosten', attendeesLower: 'aanwezigen',
      avgPerHour: 'gem. per uur', perPerson: 'Per deelnemer', share: 'Deel afbeelding', again: 'Opnieuw beginnen',
      person: (n) => 'Deelnemer ' + n, nameOf: (n) => 'Naam deelnemer ' + n, rateOf: (n) => 'Uurtarief deelnemer ' + n,
      remove: (n) => 'Deelnemer ' + n + ' verwijderen',
      people: (n) => n + (n === 1 ? ' deelnemer' : ' deelnemers'),
      perMinute: 'per minuut', err: 'Vul een uurtarief en minstens één deelnemer in.',
      donate: 'Steun mij', hours: 'uur', minutes: 'minuten', cost: 'Deze vergadering kostte', moreN: (n) => '+ ' + n + ' meer'
    },
    en: {
      locale: 'en-GB', htmlTitle: 'Meeting Cost Counter',
      newMeeting: 'New meeting', title: 'What does this meeting cost?', modeLabel: 'How to enter rates',
      tabAvg: 'Average rate', tabPp: 'Per attendee', currency: 'Currency',
      avgRate: 'Average hourly rate per person', attendees: 'Number of attendees', less: 'One less', more: 'One more',
      nameOpt: 'Name (optional)', perHour: 'per hour', addPerson: 'Add attendee', start: 'Start the counter',
      running: 'Meeting in progress', costSoFar: 'Cost so far', attendeesShort: 'Attendees', avgRateShort: 'Avg. hourly rate',
      done: 'Done?', stop: 'Stop', ended: 'Meeting ended', totalCost: 'Total cost', attendeesLower: 'attendees',
      avgPerHour: 'avg. per hour', perPerson: 'Per attendee', share: 'Share image', again: 'Start over',
      person: (n) => 'Attendee ' + n, nameOf: (n) => 'Name of attendee ' + n, rateOf: (n) => 'Hourly rate of attendee ' + n,
      remove: (n) => 'Remove attendee ' + n,
      people: (n) => n + (n === 1 ? ' attendee' : ' attendees'),
      perMinute: 'per minute', err: 'Enter an hourly rate and at least one attendee.',
      donate: 'Support me', hours: 'hours', minutes: 'minutes', cost: 'This meeting cost', moreN: (n) => '+ ' + n + ' more'
    }
  };
  const STORE = 'vergaderkosten.v1';
  const RING = 854.5;

  const $ = (id) => document.getElementById(id);

  const defaults = {
    lang: null,
    mode: 'avg',
    currency: 'EUR',
    rate: 65,
    people: 6,
    persons: [{ name: '', rate: 65 }, { name: '', rate: 65 }],
    run: null // { start, end, perHour, count, avgRate, names, persons }
  };

  let state = load();
  const urlLang = new URLSearchParams(location.search).get('lang');
  if (urlLang === 'nl' || urlLang === 'en') state.lang = urlLang;
  if (state.lang !== 'nl' && state.lang !== 'en') {
    state.lang = (navigator.languages || [navigator.language || '']).some((l) => /^nl\b/i.test(l)) ? 'nl' : 'en';
  }
  const T = () => I18N[state.lang];
  const L = () => T().locale;
  const personName = (p, i) => ((p.name || '').trim() || T().person(i + 1));
  let raf = 0;
  let wakeLock = null;

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE));
      if (s && typeof s === 'object') return Object.assign({}, defaults, s);
    } catch (e) { /* ignore */ }
    return JSON.parse(JSON.stringify(defaults));
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  const num = (v) => {
    const n = parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  const sym = () => CURRENCIES.find((c) => c.code === state.currency).label;
  const money = (v, cur) => new Intl.NumberFormat(L(), {
    style: 'currency', currency: cur || state.currency, minimumFractionDigits: 2, maximumFractionDigits: 2
  }).format(v);
  const moneyShort = (v, cur) => new Intl.NumberFormat(L(), {
    style: 'currency', currency: cur || state.currency, minimumFractionDigits: 0, maximumFractionDigits: 2
  }).format(v);
  const pad = (n) => String(n).padStart(2, '0');
  const clock = (sec) => {
    const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = Math.floor(sec % 60);
    return h ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  };
  const hm = (t) => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };

  // ---------- berekening ----------
  function totals() {
    if (state.mode === 'pp') {
      const list = state.persons.map((p) => ({ name: (p.name || '').trim(), rate: num(p.rate) }));
      const perHour = list.reduce((a, p) => a + p.rate, 0);
      return { count: list.length, perHour, avgRate: list.length ? perHour / list.length : 0, persons: list, named: state.persons.some((p) => (p.name || '').trim()) };
    }
    const count = Math.max(0, Math.round(num(state.people)));
    const rate = num(state.rate);
    return { count, perHour: count * rate, avgRate: rate, persons: null, named: false };
  }

  // ---------- invoer ----------
  function renderCurrencies() {
    const box = $('currencies');
    box.textContent = '';
    CURRENCIES.forEach((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(c.code === state.currency));
      b.setAttribute('aria-label', c.code);
      b.textContent = c.label;
      b.addEventListener('click', () => { state.currency = c.code; save(); renderInput(); });
      box.appendChild(b);
    });
    document.querySelectorAll('[data-sym]').forEach((el) => { el.textContent = sym(); });
  }

  function renderPersons() {
    const box = $('pp-rows');
    box.textContent = '';
    state.persons.forEach((p, i) => {
      const row = document.createElement('div');
      row.className = 'pp-row';
      const name = document.createElement('input');
      name.className = 'pp-name';
      name.placeholder = T().person(i + 1);
      name.value = p.name || '';
      name.setAttribute('aria-label', T().nameOf(i + 1));
      name.maxLength = 40;
      name.addEventListener('input', () => { p.name = name.value; save(); });
      const rate = document.createElement('input');
      rate.className = 'pp-rate';
      rate.type = 'number';
      rate.inputMode = 'decimal';
      rate.min = '0';
      rate.value = p.rate;
      rate.setAttribute('aria-label', T().rateOf(i + 1));
      rate.addEventListener('input', () => { p.rate = rate.value; save(); renderSummary(); });
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'pp-x';
      x.setAttribute('aria-label', T().remove(i + 1));
      x.innerHTML = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg>';
      x.disabled = state.persons.length <= 1;
      x.addEventListener('click', () => { state.persons.splice(i, 1); save(); renderPersons(); renderSummary(); });
      row.append(name, rate, x);
      box.appendChild(row);
    });
  }

  function renderSummary() {
    const t = totals();
    $('sum-main').textContent = T().people(t.count) + ' · ' + moneyShort(t.perHour) + ' ' + T().perHour;
    $('sum-sub').textContent = money(t.perHour / 60) + ' ' + T().perMinute;
    $('err').textContent = '';
  }

  function renderInput() {
    renderCurrencies();
    const pp = state.mode === 'pp';
    $('tab-avg').setAttribute('aria-selected', String(!pp));
    $('tab-pp').setAttribute('aria-selected', String(pp));
    $('mode-avg').hidden = pp;
    $('mode-pp').hidden = !pp;
    $('rate').value = state.rate;
    $('people').value = state.people;
    if (pp) renderPersons();
    renderSummary();
  }

  $('tab-avg').addEventListener('click', () => { state.mode = 'avg'; save(); renderInput(); });
  $('tab-pp').addEventListener('click', () => {
    if (state.mode !== 'pp') {
      // neem het aantal en tarief van de gemiddelde invoer over als startpunt
      const n = Math.max(1, Math.round(num(state.people)));
      if (!state.ppInit) {
        state.persons = Array.from({ length: n }, () => ({ name: '', rate: state.rate }));
        state.ppInit = true;
      }
    }
    state.mode = 'pp'; save(); renderInput();
  });
  $('rate').addEventListener('input', (e) => { state.rate = e.target.value; save(); renderSummary(); });
  $('people').addEventListener('input', (e) => { state.people = e.target.value; save(); renderSummary(); });
  $('minus').addEventListener('click', () => { state.people = Math.max(1, Math.round(num(state.people)) - 1); save(); renderInput(); });
  $('plus').addEventListener('click', () => { state.people = Math.round(num(state.people)) + 1; save(); renderInput(); });
  $('add-person').addEventListener('click', () => {
    const last = state.persons[state.persons.length - 1];
    state.persons.push({ name: '', rate: last ? last.rate : state.rate });
    save(); renderPersons(); renderSummary();
    const inputs = document.querySelectorAll('.pp-name');
    inputs[inputs.length - 1].focus();
  });

  // ---------- teller ----------
  function show(id) {
    ['scr-input', 'scr-run', 'scr-end'].forEach((s) => { $(s).hidden = s !== id; });
  }

  $('start').addEventListener('click', () => {
    const t = totals();
    if (!t.count || !t.perHour) {
      $('err').textContent = T().err;
      return;
    }
    state.run = {
      start: Date.now(), end: null, currency: state.currency,
      perHour: t.perHour, count: t.count, avgRate: t.avgRate,
      persons: t.persons, named: t.named
    };
    save();
    startRun();
  });

  function startRun() {
    const r = state.run;
    show('scr-run');
    $('run-people').textContent = r.count;
    $('run-rate').textContent = moneyShort(r.avgRate, r.currency);
    $('run-permin').textContent = '+ ' + money(r.perHour / 60, r.currency) + ' ' + T().perMinute;
    const chips = $('run-names');
    chips.textContent = '';
    if (r.persons && r.named) {
      r.persons.forEach((p, i) => { const s = document.createElement('span'); s.textContent = personName(p, i); chips.appendChild(s); });
    }
    requestWakeLock();
    cancelAnimationFrame(raf);
    const tick = () => {
      const sec = (Date.now() - r.start) / 1000;
      $('run-amount').textContent = money(sec * r.perHour / 3600, r.currency);
      $('run-time').textContent = clock(sec);
      $('ring-prog').style.strokeDashoffset = RING * (1 - (sec % 60) / 60);
      raf = requestAnimationFrame(tick);
    };
    tick();
  }

  $('stop').addEventListener('click', () => {
    cancelAnimationFrame(raf);
    releaseWakeLock();
    state.run.end = Date.now();
    save();
    renderEnd();
  });

  async function requestWakeLock() {
    try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* niet ondersteund */ }
  }
  function releaseWakeLock() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.run && !state.run.end) requestWakeLock();
  });

  // ---------- eindscherm ----------
  function result() {
    const r = state.run;
    const sec = Math.max(0, (r.end - r.start) / 1000);
    const total = sec * r.perHour / 3600;
    const rows = r.persons ? r.persons.map((p, i) => ({ name: personName(p, i), cost: sec * p.rate / 3600 })) : null;
    const d = new Date(r.start);
    const date = d.toLocaleDateString(L(), { day: 'numeric', month: 'long', year: 'numeric' }) + ' · ' + hm(r.start) + '–' + hm(r.end);
    return { r, sec, total, rows, date };
  }

  function renderEnd() {
    const x = result();
    show('scr-end');
    $('end-total').textContent = money(x.total, x.r.currency);
    $('end-people').textContent = x.r.count;
    $('end-dur').textContent = clock(x.sec);
    $('end-dur-lbl').textContent = x.sec >= 3600 ? T().hours : T().minutes;
    $('end-rate').textContent = moneyShort(x.r.avgRate, x.r.currency);
    $('end-date').textContent = x.date;
    const bd = $('end-breakdown');
    const box = $('end-rows');
    box.textContent = '';
    bd.hidden = !(x.rows && x.r.named);
    if (!bd.hidden) {
      x.rows.forEach((row) => {
        const div = document.createElement('div');
        div.className = 'bd-row';
        const a = document.createElement('span'); a.textContent = row.name;
        const b = document.createElement('span'); b.textContent = money(row.cost, x.r.currency);
        div.append(a, b);
        box.appendChild(div);
      });
    }
  }

  $('again').addEventListener('click', () => { state.run = null; save(); show('scr-input'); renderInput(); });

  // ---------- afbeelding delen ----------
  function drawImage() {
    const x = result();
    const showRows = x.rows && x.r.named;
    const rowsShown = showRows ? x.rows.slice(0, 12) : [];
    const W = 1080;
    const H = 1080 + (showRows ? 90 + rowsShown.length * 56 + (x.rows.length > 12 ? 50 : 0) : 0);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const font = (w, s) => w + ' ' + s + 'px "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", sans-serif';
    const rr = (x0, y0, w, h, r, fill) => {
      g.beginPath();
      if (g.roundRect) g.roundRect(x0, y0, w, h, r); else g.rect(x0, y0, w, h);
      g.fillStyle = fill; g.fill();
    };

    g.fillStyle = '#F5F5F5'; g.fillRect(0, 0, W, H);
    g.shadowColor = 'rgba(0,0,0,0.12)'; g.shadowBlur = 24; g.shadowOffsetY = 6;
    rr(60, 60, W - 120, H - 120, 40, '#FFFFFF');
    g.shadowColor = 'transparent';

    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.fillStyle = '#616161'; g.font = font(400, 40);
    g.fillText(T().cost, W / 2, 210);
    g.fillStyle = '#5B5FC7'; g.font = font(700, 150);
    let amount = money(x.total, x.r.currency);
    g.fillText(amount, W / 2, 380, W - 220);

    const stats = [
      [String(x.r.count), T().attendeesLower],
      [clock(x.sec), x.sec >= 3600 ? T().hours : T().minutes],
      [moneyShort(x.r.avgRate, x.r.currency), T().avgPerHour]
    ];
    const sw = (W - 120 - 120 - 2 * 24) / 3;
    stats.forEach((s, i) => {
      const sx = 120 + i * (sw + 24);
      rr(sx, 460, sw, 170, 24, '#F5F5F5');
      g.fillStyle = '#242424'; g.font = font(600, 56);
      g.fillText(s[0], sx + sw / 2, 550, sw - 30);
      g.fillStyle = '#616161'; g.font = font(400, 32);
      g.fillText(s[1], sx + sw / 2, 600);
    });

    let y = 700;
    if (showRows) {
      g.textAlign = 'left'; g.fillStyle = '#616161'; g.font = font(400, 32);
      g.fillText(T().perPerson, 120, y);
      g.fillStyle = '#EDEDED'; g.fillRect(120, y + 20, W - 240, 2);
      y += 76;
      rowsShown.forEach((row) => {
        g.textAlign = 'left'; g.fillStyle = '#242424'; g.font = font(400, 36);
        g.fillText(row.name, 120, y, 560);
        g.textAlign = 'right'; g.font = font(600, 36);
        g.fillText(money(row.cost, x.r.currency), W - 120, y);
        y += 56;
      });
      if (x.rows.length > 12) {
        g.textAlign = 'left'; g.fillStyle = '#616161'; g.font = font(400, 32);
        g.fillText(T().moreN(x.rows.length - 12), 120, y); y += 50;
      }
      y += 30;
    }
    g.textAlign = 'center'; g.fillStyle = '#616161'; g.font = font(400, 32);
    g.fillText(x.date, W / 2, H - 220);
    g.fillStyle = '#5B5FC7'; g.font = font(600, 34);
    g.fillText(T().htmlTitle, W / 2, H - 150);
    return c;
  }

  $('share').addEventListener('click', () => {
    const canvas = drawImage();
    canvas.toBlob(async (blob) => {
      if (!blob) return;
      const file = new File([blob], 'vergaderkosten.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: T().htmlTitle, text: T().cost + ' ' + money(result().total, state.run.currency) });
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return;
        }
      }
      if (navigator.clipboard && window.ClipboardItem) {
        try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); } catch (e) { /* ga door naar download */ }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'vergaderkosten.png';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, 'image/png');
  });

  // ---------- taal ----------
  function applyLang() {
    const tr = T();
    document.documentElement.lang = state.lang;
    document.title = tr.htmlTitle;
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = tr[el.dataset.i18n]; });
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', tr[el.dataset.i18nAria]); });
    document.querySelectorAll('.lang button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.lang === state.lang)));
  }
  function rerender() {
    applyLang();
    if (!$('scr-input').hidden) renderInput();
    else if (!$('scr-run').hidden) startRun();
    else if (!$('scr-end').hidden) renderEnd();
  }
  document.querySelectorAll('.lang button').forEach((b) => b.addEventListener('click', () => {
    state.lang = b.dataset.lang; save(); rerender();
  }));
  applyLang();

  // ---------- start ----------
  if (state.run && !state.run.end) startRun();
  else if (state.run && state.run.end) renderEnd();
  else { show('scr-input'); renderInput(); }
})();
