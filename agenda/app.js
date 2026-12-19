// أجندة الخليل — the whole app: local store (IndexedDB) + outbox sync + UI.
// Plain JavaScript, no libraries. Everything is saved on the phone first, then sent to the server.

// ---- Staff: change names here only. `short` is what is saved and shown on lines. ----
const PEOPLE = [
  { name: 'يوسف', short: 'يوسف' },
  { name: 'محمد شعبان', short: 'محمد' },
  { name: 'إبراهيم رشدي', short: 'إبراهيم' },
];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// ---------- digits, money, dates ----------
const AR = '٠١٢٣٤٥٦٧٨٩';
const ar = (s) => String(s).replace(/\d/g, (d) => AR[d]);
const toLatin = (s) => String(s).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 0x6f0);
const nf = new Intl.NumberFormat('ar-EG-u-nu-arab', { maximumFractionDigits: 0 });
const num = (n) => nf.format(n || 0);
const money = (n) => num(n) + ' ج';
function parseAmount(s) {
  const d = toLatin(s).split(/[.٫]/)[0].replace(/\D/g, '');
  return d ? parseInt(d, 10) : NaN;
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateOf = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d || 1, 12); };
const addDays = (k, n) => { const d = dateOf(k); d.setDate(d.getDate() + n); return keyOf(d); };
const todayKey = () => keyOf(new Date());
const daysIn = (y, m) => new Date(y, m, 0).getDate(); // m is 1-12
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1, 12); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };

const fWeekday = new Intl.DateTimeFormat('ar-EG', { weekday: 'long' });
const fWeekdayEn = new Intl.DateTimeFormat('en', { weekday: 'long' });
const fMonth = new Intl.DateTimeFormat('ar-EG', { month: 'long' });
const fHijri = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura-nu-arab', { day: 'numeric', month: 'long', year: 'numeric' });
const SHORT_DAY = ['أحد', 'اتنين', 'تلات', 'أربع', 'خميس', 'جمعة', 'سبت']; // by getDay()
const monthName = (ym) => fMonth.format(dateOf(ym + '-01'));

function weekNo(k) { // weeks start on Saturday
  const d = dateOf(k), jan1 = new Date(d.getFullYear(), 0, 1, 12);
  const doy = Math.round((d - jan1) / 864e5);
  return Math.floor((doy + (jan1.getDay() + 1) % 7) / 7) + 1;
}
function time12(hhmm) {
  let [h, m] = hhmm.split(':').map(Number);
  const s = h < 12 ? 'ص' : 'م';
  h = h % 12 || 12;
  return `${ar(h)}:${ar(pad(m))} ${s}`;
}
function daysWord(n) {
  if (n === 1) return 'يوم واحد';
  if (n === 2) return 'يومين';
  if (n >= 3 && n <= 10) return ar(n) + ' أيام';
  return ar(n) + ' يوم';
}
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// ---------- IndexedDB (tiny wrapper) ----------
let db = null;
function openDB() {
  return new Promise((ok) => {
    try {
      const r = indexedDB.open('khalil', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('entries', { keyPath: 'id' });
        d.createObjectStore('outbox', { keyPath: 'id' });
        d.createObjectStore('meta');
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ok(null);
    } catch { ok(null); }
  });
}
function tx(store, mode, fn) {
  if (!db) return Promise.resolve();
  return new Promise((ok, no) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => ok(req && req.result);
    t.onerror = () => no(t.error);
  });
}
const idbAll = (s) => tx(s, 'readonly', (o) => o.getAll()).then((r) => r || []);
const idbPut = (s, v, k) => tx(s, 'readwrite', (o) => o.put(v, k));
const idbPutMany = (s, list) => tx(s, 'readwrite', (o) => { list.forEach((v) => o.put(v)); });
const idbDel = (s, k) => tx(s, 'readwrite', (o) => o.delete(k));
const metaGet = (k) => tx('meta', 'readonly', (o) => o.get(k));

// ---------- state ----------
const S = {
  entries: new Map(),   // id -> entry (deleted ones too)
  outbox: new Map(),    // id -> latest unsent version
  view: { type: 'day', key: todayKey() }, // or { type: 'report', month: 'YYYY-MM' }
  fresh: new Set(),     // months pulled from the server in this session
  ytd: {},              // year -> { 'YYYY-MM': {mnt, est, exp_mnt, exp_est} } from the server
  pushing: false,
  cal: null,            // 'YYYY-MM' shown in the calendar picker
};
const viewMonth = () => (S.view.type === 'day' ? S.view.key.slice(0, 7) : S.view.month);
const alive = () => [...S.entries.values()].filter((e) => !e.deleted);

function sums(list) {
  const t = { mnt: 0, est: 0, exp: 0, expMnt: 0, expEst: 0 };
  for (const e of list) {
    const a = e.amount || 0;
    if (e.kind === 'mnt') t.mnt += a;
    else if (e.kind === 'est') t.est += a;
    else if (e.kind === 'exp') {
      t.exp += a;
      if (e.deduct_from === 'mnt') t.expMnt += a;
      else if (e.deduct_from === 'est') t.expEst += a;
    }
  }
  t.netMnt = t.mnt - t.expMnt;
  t.netEst = t.est - t.expEst;
  return t;
}

// ---------- saving: phone first, then the outbox ----------
async function save(e) {
  e.updated_at = new Date().toISOString();
  S.entries.set(e.id, e);
  S.outbox.set(e.id, e);
  render();
  await Promise.all([idbPut('entries', e), idbPut('outbox', e)]).catch(() => {});
  sync();
}

// ---------- sync ----------
let again = false;
async function sync() {
  if (S.pushing) { again = true; return; }
  if (!navigator.onLine) { showStatus(); return; }
  S.pushing = S.outbox.size > 0;
  showStatus();
  try {
    while (S.outbox.size) {
      const changes = [...S.outbox.values()].slice(0, 400);
      const r = await fetch('/api/entries', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ changes }),
      });
      if (!r.ok) throw new Error('push ' + r.status);
      for (const c of changes) {
        if (S.outbox.get(c.id)?.updated_at === c.updated_at) { S.outbox.delete(c.id); idbDel('outbox', c.id); }
      }
    }
    S.pushing = false;
    showStatus();
    await pull(viewMonth());
  } catch (err) {
    console.warn('sync', err);
  } finally {
    S.pushing = false;
    showStatus();
    if (again) { again = false; sync(); }
  }
}

async function pull(month) {
  if (!navigator.onLine) return;
  const r = await fetch('/api/entries?month=' + month);
  if (!r.ok) throw new Error('pull ' + r.status);
  const data = await r.json();
  if (data.offline) return;
  const changed = [];
  for (const e of data.entries || []) {
    const cur = S.entries.get(e.id);
    if (cur && cur.updated_at >= e.updated_at) continue; // ours is same or newer
    S.entries.set(e.id, e);
    changed.push(e);
    if (S.outbox.has(e.id)) { S.outbox.delete(e.id); idbDel('outbox', e.id); } // server has a newer version
  }
  S.fresh.add(month);
  if (changed.length) { await idbPutMany('entries', changed).catch(() => {}); render(); }
}
const pullQuiet = (m) => pull(m).catch(() => {});

async function pullYear(y) {
  if (!navigator.onLine) return;
  try {
    const r = await fetch(`/api/entries?summary=year&year=${y}`);
    if (!r.ok) return;
    const { months } = await r.json();
    S.ytd[y] = Object.fromEntries(months.map((m) => [m.month, m]));
    idbPut('meta', S.ytd[y], 'ytd-' + y);
    if (S.view.type === 'report') render();
  } catch {}
}

function showStatus() {
  const el = $('#status');
  if (S.pushing) { el.textContent = 'بيحفظ…'; el.className = 'status wait'; }
  else if (S.outbox.size) { el.textContent = 'مش متصل — محفوظ على الموبايل'; el.className = 'status wait'; }
  else { el.textContent = 'محفوظ ✓'; el.className = 'status'; }
}

// ---------- rendering ----------
function render() {
  if (S.view.type === 'day') renderDay(); else renderReport();
  $('#day').hidden = S.view.type !== 'day';
  $('#report').hidden = S.view.type !== 'report';
  renderTop();
  renderWeek();
  if (!$('#cal').hidden) renderCal();
  showStatus();
}

function renderTop() {
  let t;
  if (S.view.type === 'day') {
    const d = dateOf(S.view.key);
    t = `${fWeekday.format(d)} ${ar(d.getDate())} ${fMonth.format(d)} ${ar(d.getFullYear())}`;
  } else {
    t = `تقرير ${monthName(S.view.month)} ${ar(S.view.month.slice(0, 4))}`;
  }
  $('#dateBtn').textContent = t;
}

function daysWithEntries() {
  const set = new Set();
  for (const e of S.entries.values()) if (!e.deleted) set.add(e.day);
  return set;
}

function renderWeek() {
  const k = S.view.type === 'day' ? S.view.key : S.view.month + '-01';
  const d = dateOf(k);
  const start = addDays(k, -((d.getDay() + 1) % 7)); // Saturday
  const has = daysWithEntries(), today = todayKey();
  let h = '';
  for (let i = 0; i < 6; i++) {
    const dk = addDays(start, i), dd = dateOf(dk);
    const cls = ['wk', S.view.type === 'day' && dk === S.view.key ? 'on' : '', dk === today ? 'now' : '', has.has(dk) ? 'dot' : ''].join(' ');
    h += `<button type="button" class="${cls}" data-day="${dk}">${SHORT_DAY[dd.getDay()]} ${ar(dd.getDate())}</button>`;
  }
  $('#week').innerHTML = h;
}

function renderDay() {
  const k = S.view.key, d = dateOf(k);
  $('#dNum').textContent = ar(d.getDate());
  $('#dName').textContent = fWeekday.format(d);
  $('#dEn').textContent = fWeekdayEn.format(d);
  $('#fri').hidden = d.getDay() !== 5;
  let hijri = '';
  try { hijri = fHijri.format(d); } catch {}
  $('#dMeta').textContent = `${fMonth.format(d)} · الأسبوع ${ar(weekNo(k))}${hijri ? ' · ' + hijri : ''}`;
  $('#wx').hidden = k !== todayKey() || !$('#wx').innerHTML;

  const all = alive();
  const today = all.filter((e) => e.day === k).sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1));

  // attendance
  $('#attRow').innerHTML = PEOPLE.map((p) => {
    const a = S.entries.get(`att:${k}:${p.short}`);
    const on = a && !a.deleted;
    return `<div class="aw"><button type="button" class="att${on ? ' on' : ''}" data-att="${esc(p.short)}" aria-pressed="${!!on}">` +
      `<b>${esc(p.short)}</b>${on ? `<small>حضر ${time12(a.att_time)}</small>` : ''}</button>` +
      (on ? `<button type="button" class="ax" data-unatt="${esc(p.short)}" aria-label="إلغاء حضور ${esc(p.short)}">×</button>` : '') + '</div>';
  }).join('');

  // money lines
  for (const sec of $$('.money')) {
    const kind = sec.dataset.kind;
    const rows = today.filter((e) => e.kind === kind);
    const total = rows.reduce((s, e) => s + (e.amount || 0), 0);
    $('[data-total]', sec).textContent = rows.length ? money(total) : '';
    const ul = $('.lines', sec);
    const html = rows.map((e) =>
      `<li><span class="t">${esc(e.title)}</span><span class="a">${money(e.amount)}</span>` +
      (kind === 'exp' && e.deduct_from ? `<span class="g">${e.deduct_from === 'mnt' ? 'صيانة' : 'مقايسة'}</span>` : '') +
      `<span class="p">${esc(e.person || '')}</span><button type="button" class="x" data-del="${esc(e.id)}" aria-label="مسح">×</button></li>`
    ).join('');
    if (ul.innerHTML !== html) {
      const grew = ul.children.length < rows.length;
      ul.innerHTML = html;
      if (grew) ul.scrollTop = ul.scrollHeight;
    }
  }

  // month so far
  const m = sums(all.filter((e) => e.day.startsWith(k.slice(0, 7))));
  $('#netMnt').textContent = money(m.netMnt);
  $('#subMnt').textContent = `تحصيل ${num(m.mnt)} − مصروف ${num(m.expMnt)}`;
  $('#netEst').textContent = money(m.netEst);
  $('#subEst').textContent = `تحصيل ${num(m.est)} − مصروف ${num(m.expEst)}`;
}

function renderReport() {
  const ym = S.view.month, [y, mo] = ym.split('-').map(Number);
  $('#rTitle').textContent = `${monthName(ym)} ${ar(y)}`;
  let work = 0;
  for (let i = 1; i <= daysIn(y, mo); i++) if (new Date(y, mo - 1, i, 12).getDay() !== 5) work++;
  $('#rWork').textContent = `من ${ar(work)} يوم شغل`;

  const month = alive().filter((e) => e.day.startsWith(ym));
  $('#rAtt').innerHTML = PEOPLE.map((p) => {
    const n = new Set(month.filter((e) => e.kind === 'att' && e.person === p.short).map((e) => e.day)).size;
    return `<span>${esc(p.short)}</span><div class="bar"><i style="width:${Math.min(100, (n / work) * 100).toFixed(1)}%"></i></div><small>${n ? daysWord(n) : 'ولا يوم'}</small>`;
  }).join('');

  let rows = '';
  for (const p of PEOPLE) {
    const t = sums(month.filter((e) => e.person === p.short));
    rows += `<tr><td>${esc(p.short)}</td><td>${num(t.mnt)}</td><td>${num(t.est)}</td><td>${money(t.mnt + t.est)}</td></tr>`;
  }
  const t = sums(month);
  rows += `<tr class="sum"><td>الإجمالي</td><td>${num(t.mnt)}</td><td>${num(t.est)}</td><td>${money(t.mnt + t.est)}</td></tr>`;
  $('#rCol').innerHTML = rows;
  $('#rNetMnt').textContent = money(t.netMnt);
  $('#rSubMnt').textContent = `تحصيل ${num(t.mnt)} − مصروف ${num(t.expMnt)}`;
  $('#rNetEst').textContent = money(t.netEst);
  $('#rSubEst').textContent = `تحصيل ${num(t.est)} − مصروف ${num(t.expEst)}`;

  // year to date: January .. this report's month
  const server = S.ytd[y] || {};
  const pending = new Set([...S.outbox.values()].map((e) => e.day.slice(0, 7)));
  const all = alive();
  const Y = { mnt: 0, est: 0, expMnt: 0, expEst: 0 };
  for (let i = 1; i <= mo; i++) {
    const m = `${y}-${pad(i)}`;
    if (server[m] && !S.fresh.has(m) && !pending.has(m)) {
      Y.mnt += server[m].mnt; Y.est += server[m].est; Y.expMnt += server[m].exp_mnt; Y.expEst += server[m].exp_est;
    } else {
      const s = sums(all.filter((e) => e.day.startsWith(m)));
      Y.mnt += s.mnt; Y.est += s.est; Y.expMnt += s.expMnt; Y.expEst += s.expEst;
    }
  }
  $('#rYear').textContent = ar(y);
  $('#rYtd').innerHTML =
    `<dt>تحصيل صيانات</dt><dd>${money(Y.mnt)}</dd>` +
    `<dt>تحصيل مقايسات</dt><dd>${money(Y.est)}</dd>` +
    `<dt>مصروف على الصيانة</dt><dd>${money(Y.expMnt)}</dd>` +
    `<dt>مصروف على المقايسة</dt><dd>${money(Y.expEst)}</dd>` +
    `<dt class="net">صافي الصيانات</dt><dd class="net">${money(Y.mnt - Y.expMnt)}</dd>` +
    `<dt class="net">صافي المقايسات</dt><dd class="net">${money(Y.est - Y.expEst)}</dd>`;
}

// ---------- calendar picker ----------
function renderCal() {
  const ym = S.cal, [y, m] = ym.split('-').map(Number);
  $('#calTitle').textContent = `${monthName(ym)} ${ar(y)}`;
  const has = daysWithEntries(), today = todayKey();
  let h = ['سبت', 'أحد', 'اتنين', 'تلات', 'أربع', 'خميس', 'جمعة'].map((n) => `<span class="h">${n}</span>`).join('');
  const lead = (new Date(y, m - 1, 1, 12).getDay() + 1) % 7;
  h += '<span></span>'.repeat(lead);
  for (let i = 1; i <= daysIn(y, m); i++) {
    const k = `${ym}-${pad(i)}`, fri = new Date(y, m - 1, i, 12).getDay() === 5;
    const cls = ['cd', fri ? 'cf' : '', k === today ? 'now' : '', S.view.type === 'day' && k === S.view.key ? 'on' : '', has.has(k) ? 'dot' : ''].join(' ');
    h += `<button type="button" class="${cls}" data-day="${k}">${ar(i)}</button>`;
  }
  $('#calGrid').innerHTML = h;
}
function toggleCal(open) {
  const cal = $('#cal');
  if (open === undefined) open = cal.hidden;
  cal.hidden = !open;
  if (open) { S.cal = viewMonth(); renderCal(); if (!S.fresh.has(S.cal)) pullQuiet(S.cal); }
}

// ---------- navigation + page turn ----------
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function viewOrder(v) { return v.type === 'day' ? v.key : v.month + '-00'; } // the report comes before day 1

function go(view, dir) {
  if (dir === undefined) dir = Math.sign(viewOrder(view).localeCompare(viewOrder(S.view)));
  const stack = $('.stack'), page = $('#page');
  stack.querySelectorAll('.leaf,.under').forEach((n) => n.remove());
  stack.classList.remove('turning');
  const animate = dir !== 0 && !reduceMotion.matches && !document.hidden;
  let leaf = null;
  if (animate && dir > 0) leaf = makeLeaf(page); // the old page turns away
  if (animate && dir < 0) { const under = copyPage(page); under.classList.add('under'); stack.append(under); }

  const oldMonth = viewMonth();
  S.view = view;
  render();
  history.replaceState(null, '', view.type === 'day' ? '?day=' + view.key : '?report=' + view.month);
  const m = viewMonth();
  if (m !== oldMonth || !S.fresh.has(m)) pullQuiet(m);
  if (view.type === 'report') pullYear(m.slice(0, 4));

  if (animate && dir < 0) leaf = makeLeaf(page); // the new page turns back over the old one
  if (!leaf) return;
  leaf.classList.add(dir > 0 ? 'turn-next' : 'turn-prev');
  stack.append(leaf);
  stack.classList.add('turning');
  leaf.addEventListener('animationend', (e) => {
    if (e.target !== leaf) return;
    stack.querySelectorAll('.leaf,.under').forEach((n) => n.remove());
    stack.classList.remove('turning');
  });
}
function copyPage(page) {
  const c = page.cloneNode(true);
  c.removeAttribute('id');
  c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  c.querySelectorAll('input').forEach((n) => n.removeAttribute('name'));
  c.inert = true;
  c.setAttribute('aria-hidden', 'true');
  return c;
}
function makeLeaf(page) {
  const leaf = document.createElement('div');
  leaf.className = 'leaf';
  leaf.setAttribute('aria-hidden', 'true');
  leaf.innerHTML = '<div class="front"></div><div class="back"></div>';
  const c = copyPage(page);
  c.insertAdjacentHTML('beforeend', '<i class="shade"></i>');
  leaf.firstChild.append(c);
  return leaf;
}

function next() {
  if (S.view.type === 'report') go({ type: 'day', key: S.view.month + '-01' }, 1);
  else go({ type: 'day', key: addDays(S.view.key, 1) }, 1);
}
function prev() {
  if (S.view.type === 'report') go({ type: 'day', key: addDays(S.view.month + '-01', -1) }, -1);
  else if (S.view.key.endsWith('-01')) go({ type: 'report', month: S.view.key.slice(0, 7) }, -1);
  else go({ type: 'day', key: addDays(S.view.key, -1) }, -1);
}
function openUrl(url) {
  const q = new URL(url, location.href).searchParams;
  if (/^\d{4}-\d{2}$/.test(q.get('report') || '')) go({ type: 'report', month: q.get('report') });
  else if (/^\d{4}-\d{2}-\d{2}$/.test(q.get('day') || '')) go({ type: 'day', key: q.get('day') });
}

// ---------- writing rows ----------
const hintTimers = new WeakMap();
function hint(form, msg, focus) {
  const p = $('.hint', form);
  p.textContent = msg;
  p.hidden = false;
  clearTimeout(hintTimers.get(form));
  hintTimers.set(form, setTimeout(() => { p.hidden = true; }, 3000));
  if (focus) focus.focus();
}
function setChip(form, attr, value) {
  form.dataset[attr] = value || '';
  const sel = attr === 'person' ? '[data-person]' : '[data-ded]';
  $$(sel, form).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === value)));
}
function submit(form) {
  const kind = form.dataset.kind;
  const what = form.elements.what, amt = form.elements.amount;
  const title = what.value.trim();
  const amount = parseAmount(amt.value);
  if (!title) return hint(form, kind === 'exp' ? 'اكتب اتصرف على إيه' : 'اكتب اسم العمارة', what);
  if (!(amount > 0)) return hint(form, 'اكتب المبلغ', amt);
  if (kind === 'exp' && !form.dataset.ded) return hint(form, 'اختار يتخصم من الصيانة ولا المقايسة');
  save({
    id: uuid(), day: S.view.key, kind, title, amount,
    person: form.dataset.person || null,
    deduct_from: kind === 'exp' ? form.dataset.ded : null,
    att_time: null, deleted: false,
  });
  form.reset();
  setChip(form, 'person', '');
  if (kind === 'exp') setChip(form, 'ded', '');
  $('.hint', form).hidden = true;
}

// ---------- weather (Open-Meteo, Cairo, cached 3 hours, optional) ----------
const WX = {
  sun: '<circle cx="12" cy="12" r="4.5" fill="#e2c74a"/><g stroke="#e2c74a" stroke-width="2" stroke-linecap="round"><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></g>',
  cloud: '<path d="M7 18h10a4 4 0 00.4-8A5.5 5.5 0 006.6 11 3.5 3.5 0 007 18z" fill="#c9d6cd"/>',
  rain: '<path d="M7 15h10a4 4 0 00.4-8A5.5 5.5 0 006.6 8 3.5 3.5 0 007 15z" fill="#c9d6cd"/><path d="M9 18l-1 3M13 18l-1 3M17 18l-1 3" stroke="#7fa6c9" stroke-width="2" stroke-linecap="round"/>',
};
function showWx(w) {
  const icon = w.code <= 1 ? 'sun' : w.code >= 51 ? 'rain' : 'cloud';
  const el = $('#wx');
  el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${WX[icon]}</svg><span>${ar(w.temp)}°</span>`;
  el.setAttribute('aria-label', `القاهرة ${ar(w.temp)} درجة`);
  el.hidden = !(S.view.type === 'day' && S.view.key === todayKey());
}
async function weather() {
  const c = await metaGet('wx').catch(() => null);
  if (c && Date.now() - c.t < 3 * 3600e3) return showWx(c);
  if (!navigator.onLine) { if (c) showWx(c); return; }
  try {
    const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=30.0444&longitude=31.2357&current=temperature_2m,weather_code&timezone=Africa%2FCairo');
    const j = await r.json();
    const w = { t: Date.now(), temp: Math.round(j.current.temperature_2m), code: j.current.weather_code };
    idbPut('meta', w, 'wx');
    showWx(w);
  } catch { if (c) showWx(c); }
}

// ---------- notifications ----------
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushOK = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function b64ToU8(s) {
  const b = atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
async function subscribe(ask) {
  if (!pushOK) return false;
  if (ask) {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return false;
  } else if (Notification.permission !== 'granted') return false;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const { key } = await (await fetch('/api/subscribe')).json();
    if (!key) throw new Error('no VAPID key on the server');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(key) });
  }
  const r = await fetch('/api/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub }) });
  return r.ok;
}
async function setupNotifButton() {
  const btn = $('#notifBtn');
  if (isIOS && !standalone) {
    if (!(await metaGet('iosHint').catch(() => null))) $('#iosHint').hidden = false;
    return;
  }
  if (!pushOK || Notification.permission === 'denied') return;
  if (Notification.permission === 'granted') {
    // Already allowed: quietly make sure the server still has this phone.
    if (navigator.onLine) subscribe(false).catch(() => {});
    return;
  }
  btn.hidden = false;
}

// ---------- events ----------
function bind() {
  $('#prev').onclick = prev;
  $('#next').onclick = next;
  $('#todayBtn').onclick = () => go({ type: 'day', key: todayKey() });
  $('#reportBtn').onclick = () => { if (S.view.type !== 'report') go({ type: 'report', month: viewMonth() }, -1); };
  $('#dateBtn').onclick = (e) => { e.stopPropagation(); toggleCal(); };
  $('#week').onclick = (e) => { const b = e.target.closest('[data-day]'); if (b) go({ type: 'day', key: b.dataset.day }); };

  $('#cal').onclick = (e) => {
    e.stopPropagation();
    const n = e.target.closest('[data-cal]');
    if (n) { S.cal = addMonths(S.cal, Number(n.dataset.cal)); renderCal(); if (!S.fresh.has(S.cal)) pullQuiet(S.cal); return; }
    const d = e.target.closest('[data-day]');
    if (d) { toggleCal(false); go({ type: 'day', key: d.dataset.day }); }
  };
  document.addEventListener('click', () => { if (!$('#cal').hidden) toggleCal(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleCal(false); });

  // people chips, generated from PEOPLE
  for (const who of $$('.who')) {
    who.innerHTML = PEOPLE.map((p) => `<button type="button" class="chip" data-person="${esc(p.short)}" aria-pressed="false">${esc(p.short)}</button>`).join('');
  }

  const page = $('#page');
  page.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const form = t.closest('form');
    if (t.dataset.person !== undefined && form) {
      setChip(form, 'person', form.dataset.person === t.dataset.person ? '' : t.dataset.person);
    } else if (t.dataset.ded !== undefined && form) {
      setChip(form, 'ded', form.dataset.ded === t.dataset.ded ? '' : t.dataset.ded);
    } else if (t.dataset.att) {
      const id = `att:${S.view.key}:${t.dataset.att}`, cur = S.entries.get(id);
      if (cur && !cur.deleted) return; // one attendance per person per day
      const now = new Date();
      save({ id, day: S.view.key, kind: 'att', title: null, amount: null, person: t.dataset.att, deduct_from: null,
        att_time: pad(now.getHours()) + ':' + pad(now.getMinutes()), deleted: false });
    } else if (t.dataset.unatt) {
      const cur = S.entries.get(`att:${S.view.key}:${t.dataset.unatt}`);
      if (cur) save({ ...cur, deleted: true });
    } else if (t.dataset.del) {
      // two taps to delete: first tap asks "مسح؟"
      if (!t.classList.contains('sure')) {
        t.classList.add('sure'); t.textContent = 'مسح؟';
        setTimeout(() => { if (t.isConnected) { t.classList.remove('sure'); t.textContent = '×'; } }, 3000);
        return;
      }
      const cur = S.entries.get(t.dataset.del);
      if (cur) save({ ...cur, deleted: true });
    }
  });
  for (const form of $$('form.write')) {
    const activate = () => $$('form.write').forEach((f) => f.classList.toggle('active', f === form));
    form.addEventListener('focusin', activate);
    form.addEventListener('pointerdown', activate);
    form.addEventListener('submit', (e) => { e.preventDefault(); submit(form); });
    form.elements.what.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !form.elements.amount.value) { e.preventDefault(); form.elements.amount.focus(); }
    });
    const amt = form.elements.amount;
    amt.addEventListener('input', () => {
      const v = ar(toLatin(amt.value).replace(/\D/g, ''));
      if (v !== amt.value) amt.value = v;
    });
  }

  // swipe: right = next day, left = previous day (the book is bound on the right)
  let sx = null, sy = 0, st = 0;
  page.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || (window.visualViewport && visualViewport.scale > 1.05)) { sx = null; return; }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now();
  }, { passive: true });
  page.addEventListener('touchend', (e) => {
    if (sx === null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - st < 800) (dx > 0 ? next : prev)();
  }, { passive: true });

  $('#notifBtn').onclick = async () => {
    const btn = $('#notifBtn');
    try {
      if (await subscribe(true)) { btn.hidden = true; }
      else if (Notification.permission === 'denied') { btn.hidden = true; }
    } catch (err) { console.warn(err); btn.textContent = 'الإشعارات مش شغالة دلوقتي'; }
  };
  $('#iosClose').onclick = () => { $('#iosHint').hidden = true; idbPut('meta', 1, 'iosHint'); };

  addEventListener('online', sync);
  addEventListener('offline', showStatus);
  addEventListener('focus', sync);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    // a new day started while the app was in the background? keep the page, just refresh data
    sync();
  });
  setInterval(() => { if (S.outbox.size) sync(); }, 30000);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.open) openUrl(e.data.open); });
  }
}

// ---------- start ----------
async function start() {
  const q = new URLSearchParams(location.search);
  if (/^\d{4}-\d{2}$/.test(q.get('report') || '')) S.view = { type: 'report', month: q.get('report') };
  else if (/^\d{4}-\d{2}-\d{2}$/.test(q.get('day') || '')) S.view = { type: 'day', key: q.get('day') };

  bind();
  render(); // paint the empty page at once

  db = await openDB();
  const [entries, outbox] = await Promise.all([idbAll('entries'), idbAll('outbox')]);
  for (const e of entries) S.entries.set(e.id, e);
  for (const e of outbox) S.outbox.set(e.id, e);
  const y = viewMonth().slice(0, 4);
  S.ytd[y] = (await metaGet('ytd-' + y).catch(() => null)) || {};
  render(); // paint what is saved on the phone

  sync(); // then refresh from the server in the background
  if (S.view.type === 'report') pullYear(y);
  setTimeout(weather, 1500);
  setupNotifButton();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
start();
