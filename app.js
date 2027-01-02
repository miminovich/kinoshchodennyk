'use strict';
/* Кінощоденник. Оцінки, списки та ключі зберігаються лише у цьому браузері (localStorage). */

const VERSION = '33';
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app'), dlg = $('#dlg');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, few, many) => {
  const a = n % 10, b = n % 100;
  return n + ' ' + (a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many);
};
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const num = (n) => Number(n).toLocaleString('uk-UA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/* ---------- Сховище ---------- */
const read = (k, def) => { try { return JSON.parse(localStorage.getItem(k)) ?? def; } catch { return def; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
let db = read('kino_data', { v: 1, items: {}, lists: [] });
let keys = read('kino_keys', { tmdb: '', omdb: '' });
let ratings = read('kino_ratings', {}); // "movie:1" -> [оцінка, час]
const store = () => { if (!write('kino_data', db)) toast('Не вдалося зберегти: сховище браузера заповнене'); };
const save = () => { store(); soonSync(); };
const keyOf = (m) => m.type + ':' + m.id;
const isEmpty = (i) => !i.want && !i.score && !i.date && !i.old && !i.drop && !i.start && !i.note && !(i.lists || []).length && !Object.values(i.seen || {}).some((a) => a.length);
// Мітка видалення потрібна синхронізації, щоб запис не повернувся з іншого пристрою.
const bury = (k, u = 0) => { db.gone = db.gone || {}; db.gone[k] = Math.max(Date.now(), u + 1); };
function update(m, change, touch = true) {
  const k = keyOf(m), old = db.items[k], had = !!old?.want;
  const it = { lists: [], seen: {}, ...old, ...m };
  change(it);
  if (touch) it.u = Math.max(Date.now(), (db.gone?.[k] || 0) + 1);
  if (it.want && !had) { it.w = it.w || Date.now(); delete it.drop; unNo(it); } else if (!it.want) delete it.w;
  if (watched(it) || it.drop || isNo(it)) delete it.start;
  if (isEmpty(it)) { if (old) { delete db.items[k]; bury(k, old.u); } } else db.items[k] = it;
  save();
  return it;
}
// Список "Не цікавить": такі фільми не показуємо в добірках і не нагадуємо про них.
const NO = 'lno', isNo = (i) => !!i?.lists?.includes(NO);
const unNo = (x) => { if (isNo(x)) x.lists = x.lists.filter((l) => l !== NO); };
function toNo(x) {
  if (!db.lists.some((l) => l.id === NO)) db.lists.push({ id: NO, name: 'Не цікавить', u: Math.max(Date.now(), (db.gone?.['list:' + NO] || 0) + 1) });
  x.lists = [...(x.lists || []).filter((l) => l !== NO), NO]; x.want = false;
}
// Зміна, яку можна скасувати кнопкою в повідомленні.
function undoable(m, change, text, after = () => {}) {
  const k = keyOf(m), old = db.items[k] && structuredClone(db.items[k]);
  update(m, change);
  toast(text, () => { if (old) db.items[k] = { ...old, u: Date.now() + 1 }; else if (db.items[k]) { bury(k, db.items[k].u); delete db.items[k]; } save(); after(); });
}
const watched = (i) => !!(i && (i.date || i.old || i.score));
const wantList = () => items((i) => i.want).map((i, n) => [i, i.w || n]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
const items = (f) => Object.values(db.items).filter(f);

/* ---------- Мережа ---------- */
class ApiError extends Error {}
const memo = new Map();
async function tmdb(path, params = {}) {
  if (!keys.tmdb) throw new ApiError('Додайте ключ TMDB у налаштуваннях.');
  const u = new URL('https://api.themoviedb.org/3' + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const id = u.href;
  if (memo.has(id)) return memo.get(id);
  const opt = {};
  if (keys.tmdb.startsWith('eyJ')) opt.headers = { Authorization: 'Bearer ' + keys.tmdb };
  else u.searchParams.set('api_key', keys.tmdb);
  let r;
  try {
    r = await fetch(u, opt);
    for (let n = 1; r.status === 429 && n < 4; n++) { await new Promise((ok) => setTimeout(ok, n * 1500)); r = await fetch(u, opt); }
  } catch { const e = new ApiError('Немає зв\'язку з базою фільмів. Перевірте інтернет.'); e.net = true; throw e; }
  if (r.status === 401) throw new ApiError('TMDB не прийняв ключ. Перевірте його в налаштуваннях.');
  if (r.status === 404) throw new ApiError('Такого запису в базі немає.');
  if (!r.ok) throw new ApiError('База фільмів не відповіла (код ' + r.status + '). Спробуйте ще раз.');
  const j = await r.json();
  if (memo.size > 200) memo.clear();
  memo.set(id, j);
  return j;
}

/* Оцінка IMDb береться з OMDb за номером IMDb. Кешуємо на 14 днів: безкоштовно 1000 запитів на добу. */
async function omdbProblem(r) {
  let t = ''; try { t = (await r.json()).Error || ''; } catch { /* без пояснення */ }
  if (/limit/i.test(t)) return 'Ключ OMDb: вичерпано денний ліміт, оцінки IMDb повернуться завтра.';
  return 'Ключ OMDb не прийнято. Активуйте його за посиланням у листі від OMDb і перевірте, чи скопійовано повністю.';
}
// Порожній рядок: ключ працює.
async function checkOmdb(key) {
  try {
    const r = await fetch('https://www.omdbapi.com/?' + new URLSearchParams({ i: 'tt0111161', apikey: key }));
    if (r.status === 401) return omdbProblem(r);
    return r.ok ? '' : 'OMDb зараз не відповідає (код ' + r.status + ').';
  } catch { return 'Не вдалося зв\'язатися з OMDb.'; }
}
const busy = new Map();
let omdbStop = false;
function imdb(type, id, imdbId) {
  const k = type + ':' + id, c = ratings[k];
  if (c && Date.now() - c[1] < 14 * 864e5) return Promise.resolve(c[0]);
  if (!keys.omdb || omdbStop) return Promise.resolve(c ? c[0] : '');
  if (!busy.has(k)) busy.set(k, (async () => {
    try {
      const tt = imdbId || (await tmdb(`/${type}/${id}/external_ids`)).imdb_id;
      let val = '';
      if (tt) {
        const r = await fetch('https://www.omdbapi.com/?' + new URLSearchParams({ i: tt, apikey: keys.omdb }));
        if (r.status === 401) { if (!omdbStop) { omdbStop = true; toast(await omdbProblem(r)); } return ''; }
        if (!r.ok) return '';
        const j = await r.json();
        if (/^\d/.test(j.imdbRating || '')) val = j.imdbRating;
      }
      ratings[k] = [val, Date.now()];
      write('kino_ratings', ratings);
      return val;
    } catch { return ''; } finally { busy.delete(k); }
  })());
  return busy.get(k);
}

/* ---------- Дані фільму ---------- */
const langs = new Map(); // мова оригіналу, відома з відповідей TMDB
let ukNames = read('kino_uk', {}); // "movie:1" -> [українська назва або '', мова оригіналу, час]
const langOf = (m) => langs.get(keyOf(m)) || ukNames[keyOf(m)]?.[1] || '';
// Англомовне показуємо англійською, решту перекладом з оригіналом у дужках. Без українського перекладу беремо англійський.
function title(m) {
  if (langOf(m) === 'en') return [m.t, ''];
  const main = ukNames[keyOf(m)]?.[0] || m.en || m.t;
  return [main, main === m.t ? '' : m.t];
}
const nameOf = (m) => title(m)[0];
function ukName(m, r) {
  const x = r.title || r.name || '', l = r.original_language || langOf(m);
  if (l) langs.set(keyOf(m), l);
  ukNames[keyOf(m)] = [l !== 'en' && cyr(x) ? x : '', l, Date.now()];
}
// Українські назви дочитуємо лише для неангломовних фільмів, які вже є на екрані або в щоденнику.
const nameQueue = new Map(); let naming = false;
const noName = (m) => { const c = ukNames[keyOf(m)]; return langOf(m) !== 'en' && (!c || (!c[0] && Date.now() - c[2] > 30 * 864e5)); };
async function readNames() {
  if (naming || !keys.tmdb) return;
  naming = true;
  while (nameQueue.size) {
    const part = [...nameQueue.values()].slice(0, 12);
    await Promise.all(part.map(async (m) => {
      try { ukName(m, await tmdb(`/${m.type}/${m.id}`, { language: 'uk-UA' })); } catch (e) { if (e.net) nameQueue.clear(); }
      nameQueue.delete(keyOf(m));
      document.querySelectorAll(`[data-nm="${keyOf(m)}"]`).forEach((el) => { el.innerHTML = nameHtml(m, el.dataset.big, 'one' in el.dataset); });
    }));
  }
  ukNames = Object.fromEntries(Object.entries(ukNames).sort((a, b) => b[1][2] - a[1][2]).slice(0, 1500)); write('kino_uk', ukNames);
  naming = false;
}
const wantName = (m) => { if (noName(m)) { nameQueue.set(keyOf(m), m); setTimeout(readNames, 0); } };
const nameHtml = (m, big, one) => { const [a, b] = title(m); return (big ? `<h1>${esc(a)}</h1>` : `<b>${esc(a)}</b>`) + (b && !one ? `<span class="${big ? 'mu' : 'soft'}"${big ? ' style="font-size:17px"' : ''}>(${esc(b)})</span>` : ''); };
const names = (m, big = '', one = false) => { wantName(m); return `<span class="nm" data-nm="${keyOf(m)}"${big ? ' data-big="1"' : ''}${one ? ' data-one' : ''}>${nameHtml(m, big, one)}</span>`; };

// Запитуємо англійською: title - англійська назва, original_title - оригінальна.
function norm(r, type = r.media_type || 'movie') {
  const orig = r.original_title || r.original_name || r.title || r.name || '';
  const eng = r.title || r.name || '';
  if (r.original_language) langs.set(type + ':' + r.id, r.original_language);
  return {
    type, id: r.id, t: orig, en: r.original_language !== 'en' && eng && eng !== orig ? eng : '',
    year: (r.release_date || r.first_air_date || '').slice(0, 4), poster: r.poster_path || ''
  };
}
const country = (() => {
  try { const d = new Intl.DisplayNames(['uk'], { type: 'region' }); return (c) => d.of(c); } catch { return (c) => c; }
})();
const pic = (m, size = 342, badge = false) => `<span class="pic">${m.poster
  ? `<img src="https://image.tmdb.org/t/p/w${size}${esc(m.poster)}" alt="" loading="lazy">` : `<i>${esc(nameOf(m))}</i>`}${badge ? `<span class="badge" data-imdb="${m.type}:${Number(m.id)}"></span>` : ''}</span>`;
const href = (m) => `#/${m.type}/${Number(m.id)}`;
const shown = new Map(); // фільми на екрані: потрібні кнопці-закладці
const wantLabel = (on) => (on ? 'Прибрати з "Хочу подивитися"' : 'Хочу подивитися');
const card = (m, badge = true, hide = false, note = '', gold = false) => {
  const k = keyOf(m), on = !!db.items[k]?.want;
  shown.set(k, m);
  return `<div class="card"><a href="${href(m)}">${pic(m, 342, badge)}${names(m)}${note || m.year ? `<span class="${gold ? 'ac' : 'mu'}">${note ? esc(note) : esc(m.year) + (m.type === 'tv' ? ', серіал' : '')}</span>` : ''}</a><button class="quick" data-want="${k}" aria-pressed="${on}" aria-label="${esc(wantLabel(on))}: ${esc(nameOf(m))}"><svg aria-hidden="true" width="12" height="16" viewBox="4.5 2.5 15 20"><path d="M6 4h12v17l-6-4.5L6 21Z"/></svg></button>${hide ? `<button class="quick no" data-no="${k}" aria-label="Не цікавить: ${esc(m.t)}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg></button>` : ''}</div>`;
};

const watcher = new IntersectionObserver((es) => es.forEach((e) => {
  if (!e.isIntersecting) return;
  watcher.unobserve(e.target);
  const [type, id] = e.target.dataset.imdb.split(':');
  imdb(type, id).then((v) => { if (v) { e.target.textContent = num(v); e.target.title = 'Оцінка IMDb'; } });
}), { rootMargin: '100px' });
const badges = (el = app) => el.querySelectorAll('[data-imdb]:empty').forEach((b) => watcher.observe(b));

/* ---------- Інтерфейс ---------- */
const svg = (p, w = 1.8) => `<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
const I = {
  watch: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M16.5 16.5 21 21"/>',
  diary: '<rect x="4" y="5" width="16" height="16" rx="3"/><path d="M4 10h16M8 3v4M16 3v4"/><path d="m9 15.5 2 2 4-4"/>',
  series: '<rect x="3" y="7" width="18" height="13" rx="3"/><path d="m8 3 4 4 4-4"/>',
  lists: '<path d="M6 4h12v17l-6-4.5L6 21Z"/>',
  awards: '<path d="M8 4h8v6a4 4 0 0 1-8 0Z"/><path d="M8 6H4.5c0 3 1.2 4.6 3.7 5M16 6h3.5c0 3-1.2 4.6-3.7 5M12 14v4M8.5 20.5h7M10 18h4"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z"/><path d="M10 21h4"/>',
  back: '<path d="m15 5-7 7 7 7"/>'
};
const TABS = [['watch', '#/', 'Що дивитися'], ['search', '#/search', 'Пошук'], ['diary', '#/diary', 'Щоденник'], ['lists', '#/lists', 'Списки'], ['awards', '#/awards', 'Нагороди']];
const drawNav = (on) => { $('#nav').innerHTML = TABS.map(([k, h, l]) => `<a href="${h}" aria-label="${l}" title="${l}"${k === on ? ' aria-current="page"' : ''}>${svg(I[k], k === on ? 2.4 : 1.8)}</a>`).join(''); };
let toastTimer;
function toast(t, undo, label = 'Скасувати') {
  const box = $('#toast'); clearTimeout(toastTimer); box.textContent = t;
  if (undo) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { box.textContent = ''; undo(); }; box.append(b); }
  toastTimer = setTimeout(() => { box.textContent = ''; }, undo ? 7000 : 4000);
}
const backBtn = `<button class="icon" data-back aria-label="Назад" style="position:relative;z-index:1">${svg(I.back, 2.4)}</button>`;
const fail = (e) => `<p class="note">${esc(e instanceof ApiError ? e.message : 'Щось пішло не так. Спробуйте ще раз.')}</p>`;

function ask(html, onSubmit) {
  dlg.innerHTML = `<form method="dialog">${html}</form>`;
  const f = $('form', dlg);
  f.onsubmit = (e) => { e.preventDefault(); if (onSubmit(new FormData(f), f) !== false) dlg.close(); };
  $('[data-cancel]', dlg)?.addEventListener('click', () => dlg.close());
  dlg.showModal();
}

/* ---------- Сортування ---------- */
const imdbOf = (m) => parseFloat(ratings[keyOf(m)]?.[0]) || 0, mineOf = (m) => db.items[keyOf(m)]?.score || 0, lenOf = (m) => facts[keyOf(m)]?.rt || 9999;
const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), 'uk');
const SORTS = {
  imdb: ['IMDb', (a, b) => imdbOf(b) - imdbOf(a)], mine: ['Моя оцінка', (a, b) => mineOf(b) - mineOf(a)],
  year: ['Новіші', (a, b) => (b.year || '').localeCompare(a.year || '')], old: ['Старіші', (a, b) => (a.year || '9999').localeCompare(b.year || '9999')],
  short: ['Коротші', (a, b) => lenOf(a) - lenOf(b)], name: ['Назва', byName]
};
const sortBy = read('kino_sort', {}); // де саме -> обраний порядок
const inOrder = (place, list, get = (x) => x) => { const f = SORTS[sortBy[place]]?.[1]; return f ? [...list].sort((a, b) => f(get(a), get(b))) : list; };
const sorter = (place, first, kinds) => { const on = kinds.includes(sortBy[place]) ? sortBy[place] : ''; return `<label class="reg">⇅ ${on ? SORTS[on][0] : first}<select data-sort="${place}" aria-label="Порядок"><option value="">${first}</option>${kinds.map((k) => `<option value="${k}"${k === on ? ' selected' : ''}>${SORTS[k][0]}</option>`).join('')}</select></label>`; };
// Для порядку за IMDb спершу дочитуємо оцінки, яких ще немає.
const askedRates = new Set();
async function wireSort(place, list, redraw, alive) {
  const el = app.querySelector(`[data-sort="${place}"]`);
  if (el) el.onchange = () => { sortBy[place] = el.value; const { search, ...keep } = sortBy; write('kino_sort', keep); redraw(); };
  if (sortBy[place] !== 'imdb') return;
  const need = list.filter((m) => !ratings[keyOf(m)] && !askedRates.has(keyOf(m)));
  if (!need.length) return;
  need.forEach((m) => askedRates.add(keyOf(m)));
  await pool(need, 4, (m) => imdb(m.type, m.id));
  if (alive() && sortBy[place] === 'imdb') redraw();
}

const startFilm = (m, after) => undoable(m, (x) => { x.start = true; x.want = false; delete x.drop; unNo(x); }, 'Дивитеся: ' + nameOf(m), after);

/* ---------- Мої сервіси, жанри й тривалість ---------- */
const baseName = (n) => n.replace(/ (Standard |Basic )?with Ads$/i, '');
const myServices = () => db.prefs?.srv?.[region] || [];
let facts = read('kino_facts', {}); // "movie:1" -> { g: жанри, rt: хвилини, r: країна, p: сервіси, at }
async function factsOf(m) {
  const k = keyOf(m), c = facts[k];
  if (c && 'b' in c && c.r === region && Date.now() - c.at < 3 * 864e5) return c;
  try {
    const d = await tmdb(`/${m.type}/${m.id}`, { language: 'en-US', append_to_response: 'watch/providers' }), w = d['watch/providers']?.results?.[region] || {};
    facts[k] = { g: (d.genres || []).map((g) => g.id), rt: d.runtime || d.episode_run_time?.[0] || d.last_episode_to_air?.runtime || 0, b: d.backdrop_path || '', r: region, p: [...new Set([...(w.flatrate || []), ...(w.free || []), ...(w.ads || [])].map((p) => p.provider_id))], at: Date.now() };
    return facts[k];
  } catch { return c || null; }
}
const loadFacts = async (list, step) => { let n = 0; await pool(list, 6, async (m) => { await factsOf(m); step?.(++n); }); const own = Object.entries(facts).sort((a, b) => b[1].at - a[1].at).slice(0, 800); facts = Object.fromEntries(own); write('kino_facts', facts); };
const onMine = (m) => { const c = facts[keyOf(m)], my = myServices(); return !!c && c.r === region && c.p.some((p) => my.includes(p)); };
// Чи пасує збережений фільм до настрою (для списку "Хочу подивитися").
function fits(m, mood) {
  const c = facts[keyOf(m)]; if (!c) return false;
  const has = (...g) => g.some((x) => c.g.includes(x)), tv = m.type === 'tv';
  return { 'Легке': has(35) && !has(18, 27, 53, 80, 10752), 'Ромком': has(35) && has(10749), 'Комедія': has(35), 'Трилер': has(53) || (tv && has(80)), 'Детектив': has(9648, 80), 'Душевне': has(18) && !has(27, 53, 80), 'До 100 хв': !tv && c.rt > 0 && c.rt <= 100 }[mood];
}

async function viewServices(alive) {
  drawNav('search');
  app.innerHTML = backBtn + '<p class="mu">Завантажую...</p>';
  let all;
  try {
    const [a, b] = await Promise.all(['movie', 'tv'].map((t) => tmdb('/watch/providers/' + t, { watch_region: region, language: 'en-US' })));
    const map = new Map();
    for (const p of [...a.results, ...b.results]) {
      const n = baseName(p.provider_name), x = map.get(n) || { name: n, logo: p.logo_path, ids: new Set(), o: 999 };
      x.ids.add(p.provider_id); x.o = Math.min(x.o, p.display_priorities?.[region] ?? p.display_priority ?? 999); map.set(n, x);
    }
    all = [...map.values()].sort((x, y) => x.o - y.o);
  } catch (e) { if (alive()) app.innerHTML = backBtn + fail(e); return; }
  if (!alive()) return;
  let more = false;
  const draw = () => {
    const my = myServices(), on = (p) => [...p.ids].some((x) => my.includes(x)), list = more ? all : all.filter((p, n) => n < 24 || on(p));
    app.innerHTML = `${backBtn}<h1>Мої сервіси</h1><p class="mu">${esc(country(region))}. Позначте те, на що маєте підписку.</p>
      <div class="svc">${list.map((p) => `<button data-p="${all.indexOf(p)}" aria-pressed="${on(p)}">${/^\/[\w.-]+$/.test(p.logo || '') ? `<img src="https://image.tmdb.org/t/p/w92${p.logo}" alt="" loading="lazy">` : ''}<span>${esc(p.name)}</span></button>`).join('')}</div>${more || all.length <= list.length ? '' : '<button class="link" id="all">Показати всі</button>'}`;
    app.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => {
      const p = all[+b.dataset.p], cur = myServices(), next = on(p) ? cur.filter((x) => !p.ids.has(x)) : [...cur, ...p.ids];
      db.prefs = { ...db.prefs, srv: { ...db.prefs?.srv, [region]: next }, u: Date.now() }; save(); b.setAttribute('aria-pressed', on(p));
    }; });
    $('#all')?.addEventListener('click', () => { more = true; draw(); });
  };
  draw();
}

/* ---------- Пошук і настрій ---------- */
const MOODS = [
  ['Легке', { with_genres: '35', without_genres: '18,27,53,80,10752' }],
  ['Ромком', { with_genres: '35,10749', without_genres: '27,53' }],
  ['Комедія', { with_genres: '35' }],
  ['Трилер', { with_genres: '53', without_genres: '27' }],
  ['Детектив', { with_genres: '9648', without_genres: '27' }],
  ['Душевне', { with_genres: '18,10751', without_genres: '27,53' }],
  ['До 100 хв', { 'with_runtime.gte': 60, 'with_runtime.lte': 100, without_genres: '27' }]
];
// У серіалів TMDB інші жанри: трилерів і мелодрам немає, тому беремо найближче.
const MOODS_TV = {
  'Легке': { with_genres: '35', without_genres: '18,80,9648,10759,10765' }, 'Ромком': { with_genres: '35', with_keywords: '9840' }, 'Комедія': { with_genres: '35' },
  'Трилер': { with_genres: '80,18', without_genres: '35' }, 'Детектив': { with_genres: '9648', without_genres: '35' }, 'Душевне': { with_genres: '18,10751' }, 'До 100 хв': { with_genres: '35|18', 'with_runtime.gte': 15, 'with_runtime.lte': 35 }
};
const moodName = (x) => (x === 'До 100 хв' && home.kind === 'tv' ? 'До 35 хв' : x);
const FOR_ME = 'Для мене';
const home = { mood: read('kino_mood', 'Ромком'), only: read('kino_only', false), kind: read('kino_moodkind', 'movie'), page: {}, q: '' };
const hidden = (m) => { const i = db.items[keyOf(m)]; return i && (watched(i) || i.drop || i.start || i.lists?.includes('lno')); };

async function moodFilms(mood) {
  const kind = home.kind, spot = kind + mood, page = home.page[spot] || 1;
  if (mood === FOR_ME) {
    const top = items((i) => i.score >= 8 && i.type === kind).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const pick = Array.from({ length: Math.min(4, top.length) }, (_, n) => top[((page - 1) * 4 + n) % top.length]);
    const res = await Promise.all(pick.map((i) => tmdb(`/${i.type}/${i.id}/recommendations`, { language: 'en-US' }).catch(() => ({ results: [] }))));
    const out = [], seen = new Set();
    for (let n = 0; n < 20; n++) res.forEach((r, k) => {
      const x = r.results[n]; if (!x) return;
      const m = norm(x, pick[k].type); if (!seen.has(keyOf(m))) { seen.add(keyOf(m)); out.push(m); }
    });
    const list = out.filter((m) => !hidden(m));
    if (!home.only) return list.slice(0, 20);
    await loadFacts(list.slice(0, 40));
    return list.filter(onMine).slice(0, 20);
  }
  const p = { ...(kind === 'tv' ? MOODS_TV[mood] : MOODS.find((x) => x[0] === mood)[1]) };
  if (kind === 'tv') p.without_genres = [p.without_genres, '10762,10763,10764,10766,10767'].filter(Boolean).join(','); // без новин, шоу й дитячого
  if (home.only) Object.assign(p, { watch_region: region, with_watch_providers: myServices().join('|'), with_watch_monetization_types: 'flatrate|free|ads' });
  const r = await tmdb('/discover/' + kind, { language: 'en-US', include_adult: false, sort_by: 'popularity.desc', 'vote_count.gte': kind === 'tv' ? 150 : 500, 'vote_average.gte': kind === 'tv' ? 7 : 6.5, page, ...p });
  if (page > r.total_pages && r.total_pages) { home.page[spot] = 1; return moodFilms(mood); }
  return r.results.map((x) => norm(x, kind)).filter((m) => !hidden(m));
}

function viewSearch() {
  drawNav('search');
  if (!keys.tmdb) return viewSettings(true);
  const moods = MOODS.map((m) => m[0]);
  if (!myServices().length) home.only = false;
  if (!moods.includes(home.mood) && home.mood !== FOR_ME) home.mood = 'Ромком';
  if (items((i) => i.score >= 8).length >= 3) moods.unshift(FOR_ME); else if (home.mood === FOR_ME) home.mood = 'Ромком';
  app.innerHTML = `<div class="row"><label class="search grow">${svg(I.search, 2.2)}<input id="q" type="search" placeholder="Назва або актор" aria-label="Фільм, серіал або актор" autocomplete="off" enterkeyhint="search"></label>
    <a class="icon" id="bell" href="#/news" aria-label="Новинки">${svg(I.bell)}</a><a class="icon" href="#/settings" aria-label="Налаштування">${svg(I.gear)}</a></div>
    <div class="slide" id="moods">${moods.map((m) => `<button class="chip" data-mood="${m}">${moodName(m)}</button>`).join('')}</div><section id="res" class="stack" style="gap:16px" aria-live="polite"></section>`;
  drawBell();
  const q = $('#q'), res = $('#res');
  q.value = home.q;
  let run = 0, timer;
  const alive = (n) => n === run && res.isConnected;
  const showMood = async () => {
    const n = ++run, mood = home.mood;
    $('#moods').hidden = false; $('#moods').style.display = '';
    app.querySelectorAll('[data-mood]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mood === mood));
    write('kino_mood', mood);
    const on = $('#moods [aria-pressed=true]'), row = $('#moods'); if (on) { const l = on.offsetLeft - row.offsetLeft; if (l < row.scrollLeft || l + on.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = l - 20; }
    app.querySelectorAll('[data-mood]').forEach((b) => { b.textContent = moodName(b.dataset.mood); });
    const chips = `<button class="chip low" data-mk="movie" aria-pressed="${home.kind === 'movie'}">Фільми</button><button class="chip low" data-mk="tv" aria-pressed="${home.kind === 'tv'}">Серіали</button><button class="chip low" data-only aria-pressed="${home.only}">Мої сервіси</button>`, head = `<div class="row tools">${chips}</div>`, spot = home.kind + mood;
    res.innerHTML = head + `<p class="mu">Шукаю ${home.kind === 'tv' ? 'серіали' : 'фільми'}...</p>`;
    try {
      const f = await moodFilms(mood);
      if (!alive(n)) return;
      const drawMood = () => { res.innerHTML = (f.length ? `<div class="row tools">${chips}${sorter('mood', 'Добірка', ['imdb', 'year', 'old', 'name'])}</div><div class="grid">${inOrder('mood', f).filter((m) => !isNo(db.items[keyOf(m)])).map((m) => card(m, true, true)).join('')}</div>` : head + `<p class="note">${home.only ? 'На ваших сервісах тут нічого нового.' : mood === FOR_ME && !items((i) => i.type === home.kind && i.score >= 8).length ? 'Поставте оцінку 8 або вище хоча б одному ' + (home.kind === 'tv' ? 'серіалу.' : 'фільму.') : 'Тут нічого нового. Спробуйте інший настрій.'}</p>`) + '<button class="btn" id="more">Показати інші</button>';
      $('#more').onclick = () => { home.page[spot] = (home.page[spot] || 1) + 1; scrollTo(0, 0); showMood(); };
      badges(res); wireSort('mood', f, drawMood, () => alive(n)); };
      drawMood();
    } catch (e) { if (alive(n)) res.innerHTML = head + fail(e); }
  };
  const showSearch = async () => {
    const n = ++run, text = home.q;
    $('#moods').style.display = 'none';
    res.innerHTML = '<p class="mu">Шукаю...</p>';
    try {
      let found = await searchAll(text), near = false;
      if (!alive(n)) return;
      if (!found.length) {
        res.innerHTML = '<p class="mu">Шукаю схоже...</p>';
        // Коротка пауза, щоб не шукати схоже на кожну літеру.
        await new Promise((ok) => setTimeout(ok, 400)); if (!alive(n)) return;
        found = await searchNear(text); near = found.length > 0;
        if (!alive(n)) return;
      }
      const people = found.filter((x) => x.media_type === 'person').slice(0, 3);
      const films = found.filter((x) => x.media_type === 'movie' || x.media_type === 'tv').map((x) => norm(x));
      const drawFound = () => { res.innerHTML = (near ? '<p class="mu">Точного збігу немає. Можливо, ви шукали:</p>' : '') + (people.length ? `<div class="list">${people.map((p) => `<a class="line" href="#/person/${Number(p.id)}"><span>${esc(p.name)}</span><small class="mu">фільмографія</small></a>`).join('')}</div>` : '')
        + (films.length ? `${films.length > 1 ? `<div class="row sb"><span class="mu">Знайдено: ${films.length}</span>${sorter('search', 'За збігом', ['imdb', 'year', 'old', 'name'])}</div>` : ''}<div class="grid">${inOrder('search', films).map((m) => card(m)).join('')}</div>` : people.length ? '' : '<p class="note">Нічого не знайдено. Перевірте написання або спробуйте оригінальну назву.</p>');
      badges(res); wireSort('search', films, drawFound, () => alive(n)); };
      drawFound();
    } catch (e) { if (alive(n)) res.innerHTML = fail(e); }
  };
  res.onclick = (e) => {
    const mk = e.target.closest('[data-mk]'); if (mk) { home.kind = mk.dataset.mk; write('kino_moodkind', home.kind); showMood(); return; }
    if (!e.target.closest('[data-only]')) return;
    if (!myServices().length) { location.hash = '#/services'; return; }
    home.only = !home.only; write('kino_only', home.only); showMood();
  };
  const go = () => (home.q ? showSearch() : showMood());
  q.oninput = () => { home.q = q.value.trim(); clearTimeout(timer); timer = setTimeout(() => { if (res.isConnected) go(); }, home.q ? 400 : 0); };
  $('#moods').onclick = (e) => { const b = e.target.closest('[data-mood]'); if (b) { home.mood = b.dataset.mood; showMood(); } };
  go();
}

/* ---------- Картка фільму або серіалу ---------- */
const VIDEO_LANGS = 'en,uk,fr,es,it,de,pt,pl,cs,ro,hu,el,tr,sv,da,no,fi,is,nl,ru,ka,fa,ar,he,hi,ja,ko,zh,cn,th,sr,hr,null';
// Трейлер: спершу мовою оригіналу, потім англійською; повний раніше за тизер, офіційний раніше за інші.
function trailerOf(d) {
  const lang = (v) => (v.iso_639_1 === d.original_language ? 2 : v.iso_639_1 === 'en' ? 1 : 0), rank = (v) => (v.type === 'Trailer' ? 10 : 0) + lang(v) * 2 + (v.official ? 1 : 0);
  return (d.videos?.results || []).filter((v) => v.site === 'YouTube' && /^[\w-]{6,20}$/.test(v.key || '') && /^(Trailer|Teaser)$/.test(v.type) && lang(v)).sort((a, b) => rank(b) - rank(a))[0]?.key || '';
}
async function viewTitle(type, id, alive) {
  drawNav(db.items[type + ':' + id] ? 'watch' : 'search');
  app.innerHTML = backBtn + '<p class="mu">Завантажую...</p>';
  let en, uk;
  try {
    [en, uk] = await Promise.all([
      tmdb(`/${type}/${id}`, { language: 'en-US', append_to_response: 'credits,external_ids,recommendations,videos,watch/providers' + (type === 'movie' ? ',release_dates' : ''), include_video_language: VIDEO_LANGS }),
      tmdb(`/${type}/${id}`, { language: 'uk-UA' })]);
  } catch (e) {
    const own = db.items[type + ':' + id];
    if (!alive()) return;
    if (!e.net || !own) { app.innerHTML = backBtn + fail(e); return; }
    // Без мережі показуємо те, що є в щоденнику.
    en = { offline: true, id: own.id, original_title: own.t, title: own.en || own.t, original_language: langOf(own) || (own.en ? '' : 'en'), release_date: own.year, poster_path: own.poster, seasons: (own.seasons || []).map((x) => ({ season_number: x[0], episode_count: x[1] })) };
    uk = { overview: 'Немає мережі: показано лише дані зі щоденника.' };
  }
  if (!alive()) return;
  const m = norm(en, type);
  if (!en.offline) { ukName(m, { ...uk, original_language: en.original_language }); write('kino_uk', ukNames); }
  if (type === 'tv' && !en.offline) { setAir(id, en); saveNews(); }
  if (type === 'tv') { m.seasons = seasonsOf(en); if (en.status) m.end = isEnded(en); }
  if (db.items[keyOf(m)] && !en.offline) update(m, () => {}, false);
  const cur = () => db.items[keyOf(m)] || { lists: [], seen: {} };
  const lands = (en.production_countries || []).slice(0, 2).map((c) => country(c.iso_3166_1));
  const genres = (uk.genres || []).slice(0, 2).map((g) => g.name.toLowerCase());
  const meta = [m.year, ...lands, ...genres, en.runtime ? en.runtime + ' хв' : ''].filter(Boolean).join(', ');
  const crew = type === 'tv' ? (en.created_by || []) : (en.credits?.crew || []).filter((c) => c.job === 'Director');
  const cast = (en.credits?.cast || []).slice(0, 6);
  const person = (p) => `<a href="#/person/${Number(p.id)}">${esc(p.name)}</a>`;
  const rec = (en.recommendations?.results || []).slice(0, 9).map((x) => norm(x, type));
  const text = uk.overview || en.overview;
  app.innerHTML = `<div class="film">${backBtn}<div class="big">${pic(m, 342)}${trailerOf(en) ? `<a class="play" href="https://www.youtube.com/watch?v=${trailerOf(en)}" target="_blank" rel="noopener" aria-label="Дивитися трейлер на YouTube"><span><svg aria-hidden="true" width="10" height="12" viewBox="0 0 10 12" fill="currentColor"><path d="M0 0v12l10-6Z"/></svg>Трейлер</span></a>` : ''}</div>
    <div class="stack c">${names(m, '1')}<span class="mu">${esc(meta)}</span><b id="im"></b></div>
    <div class="two"><button class="btn" id="want"></button><button class="btn" id="tolist"></button></div>
    <section id="where" class="stack" style="gap:10px"></section>
    <div class="row sb"><h2>Моя оцінка</h2><span class="row"><button class="link" id="unrate">Прибрати</button><span class="mu" id="sc"></span></span></div><div class="marks" id="marks">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button data-n="${n}">${n}</button>`).join('')}</div>
    <div id="when" class="stack" style="gap:0"></div>${type === 'tv' ? '<section id="eps" class="stack" style="gap:12px"></section>' : ''}
    ${text ? `<p class="soft">${esc(text)}</p>` : ''}
    ${crew.length ? `<p class="mu">${type === 'tv' ? 'Автори' : 'Режисура'}: ${crew.slice(0, 3).map(person).join(', ')}</p>` : ''}${cast.length ? `<p class="mu">У ролях: ${cast.map(person).join(', ')}</p>` : ''}
    ${rec.length ? `<h2>Схоже</h2><div class="grid s">${rec.map((x) => card(x, false)).join('')}</div>` : ''}</div>`;
  let redrawEps = () => {}, auto = false; // auto: серії щойно позначила оцінка, а не ви
  const unAuto = (x) => { if (auto) x.seen = {}; auto = false; };
  const last = en.last_episode_to_air;
  const wholeShow = (x) => { if (type === 'tv') x.seen = Object.fromEntries(m.seasons.filter(([n]) => !last || n <= last.season_number).map(([n, c]) => [n, Array.from({ length: last && n === last.season_number ? last.episode_number : c }, (_, k) => k + 1)])); };
  const again = () => { draw(); redrawEps(); };
  const refuse = () => { undoable(m, toNo, 'Додано в "Не цікавить"', again); again(); };
  const dropIt = () => { undoable(m, (x) => { unAuto(x); x.drop = true; x.want = false; unNo(x); }, 'Перенесено в "Кинуті"', again); again(); };
  const resume = () => { update(m, (x) => { delete x.drop; if (type === 'movie') x.want = true; }); again(); toast(type === 'movie' ? 'Знову в "Хочу подивитися"' : 'Знову в "Продовжити"'); if (type === 'tv') refreshNews(true); };
  const draw = () => {
    if (!alive()) return;
    const i = cur();
    // Уже дивиться: "Хочу подивитися" тут зайве.
    $('#want').style.display = !i.want && !i.drop && (i.start || (seenCount(i) > 0 && !allSeen(i))) ? 'none' : '';
    $('#want').textContent = i.want ? 'У планах' : watched(i) || allSeen(i) ? 'Передивитися' : 'Хочу подивитися';
    $('#want').classList.toggle('p', !i.want && !watched(i) && !seenCount(i)); $('#want').setAttribute('aria-pressed', !!i.want);
    $('#tolist').textContent = i.lists?.length ? 'У списках: ' + i.lists.length : 'У список';
    $('#unrate').style.display = i.score ? '' : 'none';
    $('#sc').textContent = i.score ? i.score + ' з 10' : 'ще немає';
    app.querySelectorAll('[data-n]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.n === i.score));
    const times = i.again?.length ? ` <span class="mu">(${i.again.length + 1})</span>` : '', b = (id, t) => `<button class="link" id="${id}">${t}</button>`;
    $('#when').innerHTML = (i.drop ? `<div class="row acts"><span class="mu">Кинув${lastSeen(i) ? ': ' + lastSeen(i) : ''}</span>${b('undrop', 'Продовжити')}`
      : i.start ? `<div class="row acts"><span class="mu">Дивлюся</span>${b('unstart', 'Ще не почав')}`
      : isNo(i) && !watched(i) && !i.drop ? `<div class="row acts"><span class="mu">Не цікавить</span>${b('yes', 'Повернути')}`
      : i.date ? `<div class="row sb"><label class="mu" for="d">Дата перегляду${times}</label><input id="d" type="date" value="${esc(i.date)}" max="${today()}"></div><div class="row acts">${b('more1', 'Ще раз')}${b('nodate', 'Без дати')}${b('nod', 'Прибрати')}`
      : i.old || i.score ? `<div class="row acts"><span class="mu">Переглянуто, без дати</span>${b('seen', 'Вказати дату')}${i.old ? b('nod', 'Прибрати') : ''}`
      : `<div class="row acts">${type === 'movie' ? b('start', 'Дивлюся') : ''}${seenCount(i) ? '' : b('no', 'Не цікавить')}`) + `${i.drop || isNo(i) || (type === 'tv' && allSeen(i) && !auto) ? '' : b('drop', 'Кинув')}${b('note', i.note ? 'Нотатка' : '+ Нотатка')}</div>${i.note ? `<p class="soft" style="white-space:pre-wrap">${esc(i.note)}</p>` : ''}`;
    const on = (id, f) => $(id)?.addEventListener('click', f);
    on('#seen', () => { update(m, (x) => { x.date = today(); x.old = false; }); again(); });
    on('#drop', dropIt); on('#undrop', resume);
    on('#start', () => { startFilm(m, again); again(); }); on('#unstart', () => { update(m, (x) => { delete x.start; x.want = true; }); again(); });
    on('#no', refuse); on('#yes', () => { update(m, unNo); again(); toast('Знову може з\'являтися в добірках'); });
    on('#more1', () => { undoable(m, (x) => { x.again = [...(x.again || []), x.date]; x.date = today(); x.want = false; }, 'Додано ще один перегляд', again); draw(); });
    on('#nodate', () => { undoable(m, (x) => { x.date = ''; x.again = []; x.old = true; }, 'Тепер без дати', again); draw(); });
    on('#nod', () => { undoable(m, (x) => { if (x.again?.length) { x.date = x.again[x.again.length - 1]; x.again = x.again.slice(0, -1); } else { unAuto(x); x.date = ''; x.old = false; x.score = 0; } }, 'Перегляд прибрано', again); again(); });
    on('#note', () => ask(`<h2>Нотатка</h2><textarea name="n" rows="5" maxlength="2000" aria-label="Нотатка">${esc(i.note || '')}</textarea><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Зберегти</button></div>`, (fd) => { update(m, (x) => { x.note = fd.get('n').trim(); }); draw(); }));
    $('#d')?.addEventListener('change', (e) => { if (e.target.value) update(m, (x) => { x.date = e.target.value; }); });
  };
  $('#want').onclick = () => { update(m, (x) => { x.want = !x.want; }); draw(); };
  $('#unrate').onclick = () => { undoable(m, (x) => { unAuto(x); x.score = 0; }, 'Оцінку прибрано', again); again(); };
  $('#marks').onclick = (e) => {
    const n = +e.target.dataset.n; if (!n) return;
    if (cur().score === n) return;
    {
      // Оцінка означає "переглянуто". Якщо в серіалі не позначено жодної серії, позначаємо всі, що вже вийшли.
      const all = type === 'tv' && !cur().drop && !watched(cur()) && !seenCount(cur());
      const rate = (x) => { x.score = n; x.want = false; unNo(x); x.date = x.date || (x.old || !kept(x) ? '' : today()); if (all) wholeShow(x); };
      if (all) { undoable(m, rate, 'Оцінено, усі серії позначено', () => { auto = false; again(); }); auto = seenCount(cur()) > 0; } else update(m, rate);
    }
    again();
  };
  $('#tolist').onclick = () => ask(`<h2>Додати в список</h2>${db.lists.map((l) => `<label class="check"><input type="checkbox" name="l" value="${esc(l.id)}"${cur().lists?.includes(l.id) ? ' checked' : ''}>${esc(l.name)}</label>`).join('')}
    <input type="text" name="new" maxlength="60" placeholder="Новий список" aria-label="Назва нового списку"><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Зберегти</button></div>`, (fd) => {
    const ids = fd.getAll('l'), name = fd.get('new').trim();
    if (name) ids.push(addList(name));
    update(m, (x) => { x.lists = ids; }); draw();
  });
  draw();
  imdb(type, id, en.external_ids?.imdb_id).then((v) => { if (alive() && v && $('#im')) $('#im').textContent = 'IMDb ' + num(v); });
  drawWhere(en['watch/providers']?.results || {}, en.release_dates?.results, en.offline);
  if (type === 'tv') redrawEps = episodes(m, cur, alive, draw) || redrawEps;
}

/* Де подивитися: дані JustWatch через TMDB, окремо для кожної країни. */
let region = read('kino_region', 'ES');
function services(...groups) {
  const all = groups.flat().filter((p) => p && p.provider_name).sort((a, b) => a.display_priority - b.display_priority);
  const has = new Set(all.map((p) => p.provider_name)), seen = new Set();
  return all.filter((p) => {
    const base = p.provider_name.replace(/ (Standard |Basic )?with Ads$/i, '');
    if ((base !== p.provider_name && has.has(base)) || seen.has(p.provider_name)) return false;
    return seen.add(p.provider_name);
  });
}
function drawWhere(res, rel, off) {
  const box = $('#where'); if (!box) return;
  const c = res[region] || {}, codes = [...new Set([region, 'ES', 'UA', ...Object.keys(res)])].filter((x) => /^[A-Z]{2}$/.test(x));
  const free = services(c.flatrate || [], c.free || [], c.ads || []), paid = services(c.rent || [], c.buy || []);
  const digital = rel ? digitalDate(rel, region) : '';
  const link = /^https:\/\/www\.themoviedb\.org\//.test(c.link || '') ? c.link : '';
  const logo = (p) => (/^\/[\w.-]+$/.test(p.logo_path || '') ? `<img src="https://image.tmdb.org/t/p/w92${p.logo_path}" alt="${esc(p.provider_name)}" title="${esc(p.provider_name)}" loading="lazy">` : `<b>${esc(p.provider_name)}</b>`);
  const icons = free.map(logo).join('') + (paid.length ? `<i title="Оренда або купівля" aria-label="Оренда або купівля">€</i>${paid.map(logo).join('')}` : '');
  box.innerHTML = `<div class="row"><h2 class="grow">Де подивитися</h2><small class="mu">JustWatch</small><label class="reg">${esc(region)} ▾<select id="reg" aria-label="Країна">${codes.map((x) => [x, country(x)]).sort((a, b) => a[1].localeCompare(b[1], 'uk')).map(([x, n]) => `<option value="${x}"${x === region ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label></div>
    ${!icons ? `<span class="mu">${off ? 'Немає інтернету: сервіси не завантажено' : digital > today() ? 'Цифровий реліз: ' + day(digital) : 'Онлайн не знайдено'}</span>` : link ? `<a class="srv" href="${esc(link)}" target="_blank" rel="noopener">${icons}</a>` : `<div class="srv">${icons}</div>`}`;
  $('#reg').onchange = (e) => { region = e.target.value; write('kino_region', region); drawWhere(res, rel, off); if (drive.mail) syncMail().catch(() => {}); };
}

// Серіал закінчено чи закрито: продовження не буде.
const isEnded = (d) => /^(Ended|Canceled)$/.test(d.status || '');
const seasonsOf = (d) => (d.seasons || []).filter((s) => s.season_number > 0 && s.episode_count).map((s) => [s.season_number, s.episode_count]);
const day = (d) => d.split('-').reverse().join('.');
const seenCount = (i) => (i.seasons || []).reduce((s, [n]) => s + (i.seen?.[n]?.length || 0), 0);
// Кинутий серіал лишається в щоденнику, якщо додивилися хоча б один сезон.
const kept = (i) => !i.drop || (i.type === 'tv' && (i.seasons || []).some(([n, c]) => c > 0 && (i.seen?.[n]?.length || 0) >= c));
const lastSeen = (i) => { const s = (i.seasons || []).filter(([n]) => i.seen?.[n]?.length).pop(); return s ? `сезон ${s[0]}, серія ${Math.max(...i.seen[s[0]])}` : ''; };
const total = (i) => (i.seasons || []).reduce((s, x) => s + x[1], 0);
function nextEp(i) {
  for (const [n, count] of i.seasons || []) for (let e = 1; e <= count; e++) if (!i.seen?.[n]?.includes(e)) return [n, e];
  return null;
}
// Чекаємо продовження: TMDB вважає серіал живим або ви самі позначили закінчений (hope = скільки сезонів тоді було).
const awaits = (i) => !i.mute && (i.end === false || i.hope >= (i.seasons || []).length);
// Переглянуто все, що вже вийшло.
const allSeen = (i) => seenCount(i) > 0 && (!nextEp(i) || !!waits(i));
// Назви серій: англомовні серіали англійською, решта перекладом з оригіналом у дужках.
const dull = (x) => !x || /^(Серія|Епізод|Эпизод|Episode) \d+$/i.test(x) || /^\p{L}*\.?\s*\d+\s*\.?\s*\p{L}*$/u.test(x);
async function episodeNames(m, season) {
  const get = (language) => tmdb(`/tv/${m.id}/season/${season}`, { language }).then((r) => r.episodes || []).catch(() => []), l = langOf(m);
  if (l === 'en') return get('en-US');
  const [uk, own] = await Promise.all([get('uk-UA'), l && l !== 'uk' ? get(l) : []]);
  const en = uk.length && uk.every((e) => !dull(e.name) && cyr(e.name)) ? [] : await get('en-US');
  const at = (a, n) => a.find((e) => e.episode_number === n)?.name || '';
  return (uk.length ? uk : en).map((e) => {
    const n = e.episode_number, o = at(own, n), e1 = at(en, n), main = !dull(e.name) && cyr(e.name) ? e.name : !dull(e1) ? e1 : dull(o) ? '' : o;
    return { ...e, name: main, own: dull(o) || o === main ? '' : o };
  });
}
function episodes(m, cur, alive, changed) {
  const box = $('#eps');
  if (!m.seasons.length) return;
  let season = (nextEp({ ...cur(), seasons: m.seasons }) || m.seasons[m.seasons.length - 1])[0], run = 0;
  const draw = async () => {
    const n = ++run;
    const info = await episodeNames(m, season);
    if (!alive() || n !== run) return;
    const i = { ...cur(), seasons: m.seasons }, nx = nextEp(i), seen = i.seen?.[season] || [];
    const list = info.length ? info.map((e) => [e.episode_number, e.name, e.air_date, e.own]) : Array.from({ length: m.seasons.find((s) => s[0] === season)[1] }, (_, k) => [k + 1, '', '']);
    const all = seen.length > 0 && list.every(([e, , air]) => seen.includes(e) || (air && air > today()));
    const full = allSeen(i), wait = awaits({ ...i, end: !!m.end }), date = news.air[m.id]?.[2] || '';
    box.innerHTML = `<div class="row sb"><h2>Серії</h2><span class="${i.drop ? 'mu' : 'ac'}">${i.drop ? 'Кинув' : 'Переглянуто'} ${seenCount(i)} з ${plural(total(i), 'серії', 'серій', 'серій')}</span></div>
      <div class="chips">${m.seasons.map(([s]) => `<button class="chip" data-s="${s}" aria-pressed="${s === season}">Сезон ${s}</button>`).join('')}</div>
      <div class="row acts"><button class="link" id="whole">${all ? 'Зняти позначки' : 'Позначити весь сезон'}</button>${db.items[keyOf(m)] && !i.drop && (full || !m.end) ? `<button class="link" id="mute">${full ? (wait ? 'Не чекати' : 'Чекаю продовження') : i.mute ? 'Стежити' : 'Не стежити'}</button>` : ''}</div>
      ${full && wait && !i.drop ? `<p class="mu">Чекаю на продовження: ${date > today() ? day(date) : 'дати ще немає'}</p>` : ''}
      <div class="list">${list.map(([e, name, air, own]) => {
        const done = seen.includes(e), soon = !done && air && air > today();
        const plain = !name || /^(Серія|Епізод|Episode) \d+$/i.test(name);
        return `<button class="line" data-e="${e}" aria-pressed="${done}"><span>${plain ? 'Серія ' + e : e + '. ' + esc(name) + (own ? ` <span class="mu">(${esc(own)})</span>` : '')}</span><small style="color:var(--${done ? 'ok' : nx && nx[0] === season && nx[1] === e ? 'ac' : 'mu'})">${done ? 'Переглянуто' : soon ? 'Вийде ' + esc(air.split('-').reverse().join('.')) : nx && nx[0] === season && nx[1] === e ? 'Наступна' : 'Не бачив'}</small></button>`;
      }).join('')}</div>`;
    $('#mute')?.addEventListener('click', () => {
      const off = full ? wait : !cur().mute;
      update(m, (x) => { delete x.hope; if (!off) { delete x.mute; if (m.end) x.hope = m.seasons.length; } else if (!m.end) x.mute = true; }); draw();
      toast(off ? 'Нагадувань про цей серіал не буде' : full ? 'Чекаємо. Нагадаємо, коли вийде новий сезон' : 'Нагадаємо про нові серії'); if (!off) refreshNews(true);
    });
    box.querySelectorAll('[data-s]').forEach((b) => { b.onclick = () => { season = +b.dataset.s; draw(); }; });
    const set = (f) => { update(m, (x) => { x.seen = { ...x.seen, [season]: f(x.seen?.[season] || []).sort((a, b) => a - b) }; if (seenCount(x) > seenCount(cur())) { x.want = false; delete x.drop; unNo(x); } }); changed(); draw(); };
    box.querySelectorAll('[data-e]').forEach((b) => { b.onclick = () => { 
      const e = +b.dataset.e, on = !(cur().seen?.[season] || []).includes(e);
      set((a) => (on ? [...a, e] : a.filter((y) => y !== e)));
      // Відмітили серію посередині: пропонуємо позначити й ті, що були раніше.
      const past = (x) => Object.fromEntries(m.seasons.filter(([s]) => s <= season).map(([s, n]) => [s, Array.from({ length: s < season ? n : e }, (_, k) => k + 1).filter((k) => !(x.seen?.[s] || []).includes(k))]));
      const n = on ? Object.values(past(cur())).flat().length : 0;
      if (n) toast(`Позначити й попередні серії: ${n}?`, () => { undoable(m, (x) => { const add = past(x); x.seen = { ...x.seen }; for (const s in add) x.seen[s] = [...(x.seen[s] || []), ...add[s]].sort((a, b) => a - b); }, 'Попередні серії позначено', () => { changed(); draw(); }); changed(); draw(); }, 'Позначити');
    }; });
    $('#whole').onclick = () => {
      if (!all) return set(() => list.filter(([, , air]) => !air || air <= today()).map(([e]) => e));
      undoable(m, (x) => { x.seen = { ...x.seen, [season]: [] }; }, 'Позначки сезону знято', () => { changed(); draw(); }); changed(); draw();
    };
  };
  draw();
  return draw;
}

async function viewPerson(id, alive) {
  drawNav('search');
  app.innerHTML = backBtn + '<p class="mu">Завантажую...</p>';
  try {
    const p = await tmdb(`/person/${id}`, { language: 'en-US', append_to_response: 'combined_credits' });
    if (!alive()) return;
    const c = p.combined_credits || {}, seen = new Set();
    const works = (p.known_for_department === 'Acting' ? c.cast || [] : (c.crew || []).filter((x) => ['Director', 'Writer', 'Screenplay', 'Creator'].includes(x.job)))
      .filter((x) => !(x.genre_ids || []).some((g) => g === 10767 || g === 10763))
      .sort((a, b) => b.vote_count - a.vote_count).map((x) => norm(x)).filter((m) => !seen.has(keyOf(m)) && seen.add(keyOf(m))).slice(0, 60);
    app.innerHTML = `${backBtn}<div class="row sb"><h1>${esc(p.name)}</h1><button class="chip" id="fav"></button></div><section id="works" class="stack" style="gap:14px"></section>`;
    const drawWorks = () => { $('#works').innerHTML = `<div class="row sb"><span class="mu">Фільмів і серіалів: ${works.length}</span>${sorter('person', 'Популярні', ['imdb', 'mine', 'year', 'old', 'name'])}</div><div class="grid">${inOrder('person', works).map((m) => card(m)).join('')}</div>`; badges(); wireSort('person', works, drawWorks, alive); };
    const fav = () => { const on = (db.people || []).some((x) => x.id === p.id); $('#fav').textContent = on ? 'У списку' : 'Додати'; $('#fav').setAttribute('aria-pressed', on); };
    $('#fav').onclick = () => { const a = db.people || []; if (a.some((x) => x.id === p.id)) { db.people = a.filter((x) => x.id !== p.id); bury('person:' + p.id); } else db.people = [...a, { id: p.id, name: p.name, u: Date.now() + 1 }]; save(); fav(); };
    fav(); drawWorks();
  } catch (e) { if (alive()) app.innerHTML = backBtn + fail(e); }
}

/* ---------- Щоденник ---------- */
const viewings = () => items((i) => i.date && kept(i)).flatMap((i) => [i.date, ...(i.again || [])].map((d) => ({ i, d }))).sort((a, b) => b.d.localeCompare(a.d) || byName(a.i, b.i));
const monthName = (d) => { const s = new Date(d + '-15T12:00').toLocaleDateString('uk-UA', { month: 'long' }); return s[0].toUpperCase() + s.slice(1); };
const average = (a) => { const x = a.filter((i) => i.score); return x.length ? num(x.reduce((s, i) => s + i.score, 0) / x.length) : '0'; };
const dayRow = (i, d) => `<a class="day" href="${href(i)}">${d ? `<span class="num">${+d.slice(8)}</span>` : ''}${pic(i, 154)}<span class="stack grow" style="gap:1px">${names(i)}<span class="mu">${esc(i.year)}${i.type === 'tv' ? ', серіал' : ''}${i.drop ? ', кинув' : ''}</span></span>${i.score ? `<span class="score">${i.score}</span>` : ''}</a>`;
function viewDiary() {
  const kinds = ['mine', 'imdb', 'year', 'old', 'name'], flat = kinds.includes(sortBy.diary), here = () => /^#\/diary/.test(location.hash) && !!$('.stats');
  drawNav('diary');
  const all = viewings(), now = today(), y = now.slice(0, 4), year = all.filter((v) => v.d.startsWith(y)), quit = items((i) => i.drop && i.type === 'movie'), old = items((i) => !i.date && kept(i) && watched(i)).sort((a, b) => (b.score || 0) - (a.score || 0) || byName(a, b));
  // Багато записів з однією датою - це дата перенесення, а не перегляду.
  const by = {}; all.forEach((v) => { by[v.d] = (by[v.d] || 0) + 1; });
  const bulk = Object.entries(by).sort((a, b) => b[1] - a[1])[0], ask1 = bulk && bulk[1] >= 10 && read('kino_keepdate', '') !== bulk[0];
  let last = '';
  app.innerHTML = '<h1>Щоденник</h1>' + (all.length || old.length || quit.length ? `<div class="stats"><div><b class="ac">${year.length}</b>переглядів за рік</div><div><b>${average([...new Set(year.map((v) => v.i))])}</b>середня оцінка</div><div><b>${year.filter((v) => v.d.startsWith(now.slice(0, 7))).length}</b>цього місяця</div></div>
    ${year.length ? `<a class="link" style="display:flex;align-items:center" href="#/year/${y}">Підсумки ${y}</a>` : ''}
    ${ask1 ? `<div class="note stack" style="gap:10px"><span>${day(bulk[0])}: ${plural(bulk[1], 'запис', 'записи', 'записів')}. Схоже, це дата перенесення, а не перегляду.</span><div class="two"><button class="btn p" id="bulk">Прибрати дату</button><button class="btn" id="keep">Залишити</button></div></div>` : ''}`
    + (all.length || old.length ? `<div class="row sb"><span class="mu">${flat ? 'Усі перегляди' : ''}</span>${sorter('diary', 'За датою', kinds)}</div>` : '')
    + (flat ? inOrder('diary', [...new Set(all.map((v) => v.i))]).map((i) => dayRow(i)).join('') : all.map(({ i, d }) => { const mo = d.slice(0, 7), h = mo !== last ? `<h2>${monthName(mo)} ${mo.slice(0, 4)}</h2>` : ''; last = mo; return h + dayRow(i, d); }).join(''))
    + (old.length ? `<details><summary>Без дати: ${old.length}</summary><div class="stack" style="gap:16px;padding-top:14px">${inOrder('diary', old).map((i) => dayRow(i)).join('')}</div></details>` : '')
    + (quit.length ? `<details><summary>Кинуті: ${quit.length}</summary><div class="stack" style="gap:16px;padding-top:14px">${inOrder('diary', quit).map((i) => dayRow(i)).join('')}</div></details>` : '')
    : '<p class="note">Тут з\'являться переглянуті фільми. Відкрийте картку фільму й поставте оцінку.</p>');
  wireSort('diary', [...all.map((v) => v.i), ...old, ...quit], () => { const y1 = scrollY, open1 = [...app.querySelectorAll('details')].map((x) => x.open); viewDiary(); app.querySelectorAll('details').forEach((x, k) => { x.open = !!open1[k]; }); scrollTo(0, y1); }, here);
  $('#keep')?.addEventListener('click', () => { write('kino_keepdate', bulk[0]); viewDiary(); });
  $('#bulk')?.addEventListener('click', () => {
    const list = items((i) => i.date === bulk[0] && !i.again?.length), old1 = structuredClone(list);
    list.forEach((i) => { i.date = ''; i.old = true; i.u = Date.now(); }); save(); viewDiary(); scrollTo(0, 0);
    toast('Дату прибрано, оцінки залишилися', () => { old1.forEach((i) => { db.items[keyOf(i)] = { ...i, u: Date.now() + 1 }; }); save(); if (location.hash === '#/diary') viewDiary(); });
  });
}
async function viewYear(y, alive) {
  drawNav('diary');
  const v = viewings().filter((x) => x.d.startsWith(y)), list = [...new Set(v.map((x) => x.i))], months = Array.from({ length: 12 }, (_, n) => v.filter((x) => +x.d.slice(5, 7) === n + 1).length), max = Math.max(1, ...months);
  const best = list.filter((i) => i.score >= 9).sort((a, b) => b.score - a.score).slice(0, 9);
  app.innerHTML = `${backBtn}<h1>Підсумки ${esc(y)}</h1><div class="stats"><div><b class="ac">${v.length}</b>переглядів</div><div><b>${average(list)}</b>середня оцінка</div><div><b id="hrs">...</b>годин кіно</div></div>
    <h2>За місяцями</h2><div class="months">${months.map((n, k) => `<div><b>${n || ''}</b><i style="height:${Math.round(n / max * 90)}px"></i><span>${esc(monthName(y + '-' + String(k + 1).padStart(2, '0')).slice(0, 3))}</span></div>`).join('')}</div>
    <div id="gen"></div>${best.length ? `<h2>Найкраще</h2><div class="grid">${best.map((m) => card(m, false)).join('')}</div>` : ''}`;
  await loadFacts(list);
  if (!alive()) return;
  $('#hrs').textContent = Math.round(v.reduce((s, x) => s + (x.i.type === 'movie' ? facts[keyOf(x.i)]?.rt || 0 : 0), 0) / 60);
  try {
    const g = Object.fromEntries((await Promise.all(['movie', 'tv'].map((t) => tmdb(`/genre/${t}/list`, { language: 'uk-UA' })))).flatMap((r) => r.genres).map((x) => [x.id, x.name])), n = {};
    list.forEach((i) => (facts[keyOf(i)]?.g || []).forEach((x) => { n[x] = (n[x] || 0) + 1; }));
    const top = Object.entries(n).filter(([x]) => g[x]).sort((a, b) => b[1] - a[1]).slice(0, 6);
    if (alive() && top.length) $('#gen').innerHTML = `<h2>Жанри</h2><div class="chips" style="padding-top:12px">${top.map(([x, c]) => `<span class="chip" style="display:flex;align-items:center;gap:8px">${esc(g[x])} <b class="ac">${c}</b></span>`).join('')}</div>`;
  } catch { /* без жанрів */ }
}

/* ---------- Новинки ---------- */
// air: остання серія, що вже вийшла, і дата наступної; seen: уже показані новинки.
let news = { at: 0, ev: [], air: {}, seen: [], ...read('kino_news', {}) };
const saveNews = () => write('kino_news', news);
const shift = (n) => { const d = new Date(today() + 'T12:00'); d.setDate(d.getDate() + n); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const fresh = () => news.ev.map((e) => { const own = db.items[e.type + ':' + e.id]; return { ...e, m: e.by ? (own ? null : e.m) : own }; }).filter((e) => e.m && !e.m.mute && !e.m.drop && (e.by || (e.type === 'tv' ? !e.m.seen?.[e.s]?.includes(e.e) : e.m.want))).filter((e, n, a) => a.findIndex((x) => x.key === e.key) === n);
const released = () => fresh().filter((e) => e.date <= today() && e.date >= shift(-30)).sort((a, b) => b.date.localeCompare(a.date));
function drawBell() { const b = $('#bell'); if (b) b.classList.toggle('dot', released().some((e) => !news.seen.includes(e.key))); }
// Наступна непереглянута серія ще не вийшла?
function waits(i) {
  const a = news.air[i.id], n = nextEp(i);
  return a && n && (n[0] > a[0] || (n[0] === a[0] && n[1] > a[1])) ? a : null;
}
// Остання серія, що вийшла, і дата наступної. Без цього не зрозуміти, чи є що додивлятися.
const setAir = (id, d, to = news.air) => { const l = d.last_episode_to_air; to[id] = [l?.season_number || 0, l?.episode_number || 0, d.next_episode_to_air?.air_date || '']; };
// Дочитуємо дати одразу для серіалів, яких загальна перевірка ще не бачила або в яких серія мала вийти після неї.
const airAsked = new Set();
async function loadAir(list) {
  const old = (i) => { const a = news.air[i.id]; return !a || (a[2] && a[2] <= today()); };
  const need = list.filter((i) => i.type === 'tv' && nextEp(i) && old(i) && !airAsked.has(i.id + today()));
  if (!need.length || !keys.tmdb) return false;
  let changed = false;
  await pool(need, 6, async (i) => {
    try { const d = await tmdb('/tv/' + i.id, { language: 'en-US' }); setAir(i.id, d); airAsked.add(i.id + today()); changed = true; } catch { /* спробуємо наступного разу */ }
  });
  if (changed) saveNews();
  return changed;
}
let looking = null;
function refreshNews(force = false) {
  if (looking) return looking;
  const list = trackedItems(db);
  if (!keys.tmdb || !list.length || (!force && news.v === 2 && Date.now() - news.at < 12 * 36e5)) return Promise.resolve(false);
  if (force) memo.clear();
  looking = (async () => {
    const ev = [], air = { ...news.air }; let bad = 0, changed = false;
    await pool(list, 6, async (i) => {
      try {
        const d = await tmdb(newsPath(i), i.type === 'movie' ? {} : { language: 'en-US' });
        ev.push(...newsFor(i, d, region));
        if (i.type !== 'tv') return;
        setAir(i.id, d, air);
        const s = seasonsOf(d), cur = db.items[keyOf(i)];
        if (cur && s.length && JSON.stringify(s) !== JSON.stringify(cur.seasons)) { cur.seasons = s; changed = true; }
        if (cur && d.status && cur.end !== isEnded(d)) { cur.end = isEnded(d); changed = true; }
      } catch { bad++; }
    });
    if (bad > list.length / 2) return false;
    if (changed) save();
    for (const id in air) if (!db.items['tv:' + id]) delete air[id];
    news = { v: 2, at: Date.now(), ev, air, seen: news.seen.filter((k) => ev.some((e) => e.key === k)) }; saveNews(); drawBell();
    return true;
  })().finally(() => { looking = null; });
  return looking;
}
function viewNews(alive) {
  drawNav('watch');
  const draw = (busyNow) => {
    const out = released(), soon = fresh().filter((e) => e.date > today()).sort((a, b) => a.date.localeCompare(b.date));
    const row = (e) => `<a class="day" href="${href(e.m)}">${pic(e.m, 154)}<span class="stack grow" style="gap:2px">${names(e.m)}<span class="mu">${esc(newsText(e))}</span></span><span class="${news.seen.includes(e.key) || e.date > today() ? 'mu' : 'ac'}">${e.date === today() ? 'Сьогодні' : day(e.date)}</span></a>`;
    app.innerHTML = `${backBtn}<h1>Новинки</h1>${busyNow ? '<p class="mu">Оновлюю...</p>' : ''}${out.length ? '<h2>Вийшло</h2>' + out.map(row).join('') : ''}${soon.length ? '<h2>Скоро</h2>' + soon.map(row).join('') : ''}${!out.length && !soon.length && !busyNow ? '<p class="note">Поки нічого нового. Тут з\'являться нові серії ваших серіалів цифрові релізи фільмів із "Хочу подивитися" та нові фільми ваших режисерів.</p>' : ''}
      ${busyNow ? '' : `<button class="btn" id="upd">Оновити</button>${drive.mail ? '' : '<p class="mu">Листи про новинки можна ввімкнути в <a href="#/settings">налаштуваннях</a>.</p>'}`}`;
    $('#upd')?.addEventListener('click', () => load(true));
    if (!busyNow) { news.seen = [...new Set([...news.seen, ...out.map((e) => e.key)])]; saveNews(); }
  };
  const known = new Set(news.ev.map((e) => e.type + ':' + e.id)), extra = news.size !== trackedItems(db).length;
  const load = async (force) => { draw(true); await refreshNews(force); if (alive()) { news.size = trackedItems(db).length; saveNews(); draw(false); } };
  load(extra || !known.size);
}

/* ---------- Що дивитися ---------- */
const TAGS = [['Драма', 18], ['Комедія', 35], ['Кримінал', 80], ['Трилер', 53], ['Детектив', 9648], ['Фантастика', 878, 14, 10765], ['Романтика', 10749], ['Екшн', 28, 12, 10759], ['Жахи', 27], ['Анімація', 16], ['Документальне', 99], ['Історичне', 36, 10752, 10768]];
const SHORT = { tv: ['До 35 хв', 35], movie: ['До 100 хв', 100] };
const ws = { kind: 'tv', tag: '', only: false, ...read('kino_watch', {}) };
const tagFits = (f, tag, kind) => {
  if (!tag) return true;
  if (!f) return false;
  if (tag === SHORT[kind][0]) return f.rt > 0 && f.rt <= SHORT[kind][1];
  const t = TAGS.find((x) => x[0] === tag); return !!t && f.g.some((g) => t.includes(g));
};
const dayHash = (x) => { let h = 7; for (const c of today() + x) h = (h * 31 + c.charCodeAt(0)) % 1000003; return h; };
const long = (i) => facts[keyOf(i)]?.rt ? facts[keyOf(i)].rt + ' хв' : '';
const dative = { tv: 'серіалу', movie: 'фільму' };

function seriesLine(i) {
  const n = nextEp(i), s = seenCount(i), t = total(i), w = waits(i);
  return `<a class="day" href="${href(i)}">${pic(i, 154)}<span class="stack grow" style="gap:2px">${names(i)}<span class="mu">${!s ? 'Серії не позначено' : i.drop ? 'Остання: ' + lastSeen(i) : w ? (w[2] ? 'Наступна серія: ' + day(w[2]) : 'Дати ще немає') : n ? `Далі: сезон ${n[0]}, серія ${n[1]}` : awaits(i) ? 'Дати ще немає' : 'Усе переглянуто'}</span>${t ? `<span class="mu">${s} з ${plural(t, 'серії', 'серій', 'серій')}</span>` : ''}</span>${i.score ? `<span class="score">${i.score}</span>` : ''}</a>`;
}
function groups() {
  const tv = items((i) => i.type === 'tv' && !isNo(i)), next = (i) => news.air[i.id]?.[2] || '9999';
  const live = tv.filter((i) => !i.drop && seenCount(i)), more = (i) => !i.mute && (waits(i) || (!nextEp(i) && awaits(i)));
  return {
    go: live.filter((i) => nextEp(i) && !waits(i)).sort((a, b) => (b.u || 0) - (a.u || 0)),
    wait: live.filter(more).sort((a, b) => next(a).localeCompare(next(b))),
    done: live.filter((i) => !more(i) && (!nextEp(i) || waits(i))),
    rated: tv.filter((i) => !i.drop && !seenCount(i) && watched(i) && !i.want), quit: tv.filter((i) => i.drop),
    started: items((i) => i.type === 'movie' && i.start).sort((a, b) => (b.u || 0) - (a.u || 0)),
    fresh: { tv: wantList().filter((i) => i.type === 'tv' && !seenCount(i)), movie: wantList().filter((i) => i.type === 'movie') }
  };
}

function viewWatch(alive) {
  drawNav('watch');
  if (!keys.tmdb) return viewSettings(true);
  let seedNo = 0, run = 0, ready = false;
  if (!myServices().length) ws.only = false;
  const keep = () => write('kino_watch', { kind: ws.kind, tag: ws.tag, only: ws.only });
  app.innerHTML = `<div class="row"><div class="seg grow" role="group" aria-label="Що показувати"><button data-kind="tv"></button><button data-kind="movie"></button></div><a class="icon" id="bell" href="#/news" aria-label="Новинки">${svg(I.bell)}</a></div>
    <section id="cont" class="part"></section><section id="wait" class="part"></section><section id="new" class="part"></section><section id="rec" class="part"></section><section id="rest" class="part"></section>`;
  drawBell();

  // Продовжити: серіали з наступною серією або фільми, які ви почали.
  const shelf = (i) => {
    const n = i.type === 'tv' && nextEp(i), f = facts[keyOf(i)], img = f?.b ? ['w500', f.b] : i.poster ? ['w342', i.poster] : null, t = total(i);
    return `<div class="cont"><a href="${href(i)}"><span class="shot">${img ? `<img src="https://image.tmdb.org/t/p/${img[0]}${esc(img[1])}" alt="" loading="lazy">` : ''}</span>${names(i, '', true)}<span class="mu">${[n ? `Сезон ${n[0]}, серія ${n[1]}` : '', long(i)].filter(Boolean).join(', ')}</span>${n ? `<span class="bar"><i style="width:${Math.round(seenCount(i) / t * 100)}%"></i></span>` : ''}</a>
      ${n ? '' : `<button class="tick" data-tick="${keyOf(i)}" aria-label="Додивився: ${esc(nameOf(i))}"><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></button>`}</div>`;
  };
  const drawTop = (g) => {
    app.querySelectorAll('[data-kind]').forEach((b) => {
      const k = b.dataset.kind, n = g.fresh[k].length + (k === 'tv' ? g.go : g.started).length;
      b.innerHTML = `${k === 'tv' ? 'Серіали' : 'Фільми'} <small>${n || ''}</small>`; b.setAttribute('aria-pressed', k === ws.kind);
    });
    const list = ws.kind === 'tv' ? g.go : g.started;
    $('#cont').innerHTML = list.length ? `<div class="row sb"><h2>${ws.kind === 'tv' ? 'Продовжити' : 'Додивитися'}</h2><span class="mu">${list.length}</span></div><div class="shelf">${list.map(shelf).join('')}</div>` : '';
  };
  const drawNew = (g) => {
    const k = ws.kind, base = g.fresh[k].filter((i) => !ws.only || onMine(i)), f = (i) => facts[keyOf(i)];
    const tags = [...TAGS.map((x) => x[0]), SHORT[k][0]].map((t) => [t, base.filter((i) => tagFits(f(i), t, k)).length]).filter(([t, n]) => n || t === ws.tag).sort((a, b) => b[1] - a[1]);
    const list = inOrder('new', base.filter((i) => tagFits(f(i), ws.tag, k)));
    if (!g.fresh[k].length) { $('#new').innerHTML = `<h2>${k === 'tv' ? 'Почати нове' : 'Не дивився'}</h2><p class="note">Тут буде те, що ви додали в "Хочу подивитися". Знайдіть щось у <a href="#/search">пошуку</a>.</p>`; return; }
    const chip = (attr, on, t, n = '') => `<button class="chip" ${attr} aria-pressed="${on}">${t}${n ? ` <small>${n}</small>` : ''}</button>`;
    const left = $('#new .slide')?.scrollLeft || 0;
    $('#new').innerHTML = `<div class="row sb"><h2>${k === 'tv' ? 'Почати нове' : 'Не дивився'}</h2><span class="row"><span class="mu">${list.length}${list.length < g.fresh[k].length ? ' з ' + g.fresh[k].length : ''}</span>${sorter('new', 'Додані', ['imdb', 'short', 'year', 'old', 'name'])}</span></div>
      <div class="slide">${chip('data-tag=""', !ws.tag, 'Усі')}${chip('data-only', ws.only, 'Мої сервіси')}${tags.map(([t, n]) => chip(`data-tag="${t}"`, t === ws.tag, t, n)).join('')}${ready ? '' : '<span class="mu" style="line-height:44px">Завантажую жанри...</span>'}</div>
      ${list.length ? `<div class="grid">${(ws.all ? list : list.slice(0, 6)).map((m) => card(m, true, false, [long(m), m.year].filter(Boolean).join(', '))).join('')}</div>${!ws.all && list.length > 6 ? `<button class="btn" data-all>Показати всі ${list.length}</button>` : ''}` : ready ? '<p class="note">За цими фільтрами нічого немає.</p>' : ''}`;
    $('#new .slide').scrollLeft = left; badges($('#new')); wireSort('new', list, () => drawNew(groups()), () => alive() && !!$('#new') && ws.kind === k);
  };
  // Поради: схоже на те, чому ви поставили найвищі оцінки.
  const drawRec = async () => {
    const n = ++run, k = ws.kind, box = $('#rec'), love = items((i) => i.type === k && i.score >= 8).sort((a, b) => b.score - a.score || dayHash(a.id) - dayHash(b.id));
    if (!love.length) { box.innerHTML = ''; return; }
    let best = null;
    for (let s = 0; s < Math.min(5, love.length); s++) {
      const from = love[(seedNo + s) % love.length];
      let list;
      try { list = (await tmdb(`/${k}/${from.id}/recommendations`, { language: 'en-US' })).results || []; } catch { break; }
      if (n !== run || !alive()) return;
      list = list.map((x) => ({ m: norm(x, k), g: x.genre_ids || [] })).filter((x) => !hidden(x.m) && !db.items[keyOf(x.m)]?.want);
      if (ws.only || ws.tag === SHORT[k][0]) { await loadFacts(list.map((x) => x.m)); if (n !== run || !alive()) return; list = list.filter((x) => (!ws.only || onMine(x.m)) && tagFits(facts[keyOf(x.m)], ws.tag, k)); } else list = list.filter((x) => tagFits(x, ws.tag, k));
      if (!best || list.length > best.list.length) best = { from, list, s };
      if (list.length >= 3) break;
    }
    if (!best?.list.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div><h2>Може сподобатися</h2><span class="mu">бо ви поставили ${best.from.score} ${dative[k]} ${esc(nameOf(best.from))}</span></div><div class="grid">${best.list.slice(0, 6).map((x) => card(x.m, true, true)).join('')}</div>${love.length > 1 ? '<button class="btn" data-more>Інші поради</button>' : ''}`;
    box.dataset.step = best.s + 1; badges(box);
  };
  const drawRest = (g) => {
    const open = new Set([...app.querySelectorAll('#wait details[open], #rest details[open]')].map((x) => x.dataset.h)); // після оновлення лишаємо розгорнутим
    const part = (h, a) => (a.length ? `<details data-h="${h}"${open.has(h) ? ' open' : ''}><summary>${h}: ${a.length}</summary><div class="stack" style="gap:16px;padding-top:12px">${a.map(seriesLine).join('')}</div></details>` : '');
    // Угорі лише те, що вийде за найближчий місяць. Пізніші та без дати окремо внизу.
    const soon = (i) => { const d = news.air[i.id]?.[2]; return !!d && d <= shift(30); };
    $('#wait').innerHTML = ws.kind === 'tv' ? part('Чекаю на продовження', g.wait.filter(soon)) : '';
    $('#rest').innerHTML = ws.kind === 'tv' ? part('Вийдуть пізніше', g.wait.filter((i) => !soon(i))) + part('Завершені', g.done) + part('Оцінені без серій', g.rated) + part('Кинуті', g.quit) : '';
  };
  const draw = (rec = true) => { if (!alive()) return; const g = groups(); drawTop(g); drawNew(g); drawRest(g); if (rec) drawRec(); };
  const load = () => { const g = groups(), list = [...g.go, ...g.started, ...g.fresh[ws.kind]]; ready = list.every((i) => facts[keyOf(i)]); loadAir([...g.go, ...g.wait]).then((ok) => { if (ok) draw(false); }); return loadFacts(list).then(() => { ready = true; draw(false); }); };

  app.onclick = (e) => {
    if (!$('#cont')) { app.onclick = null; return; }
    const hit = (q) => e.target.closest(q); let b;
    if ((b = hit('[data-kind]'))) { if (ws.kind !== b.dataset.kind) { ws.kind = b.dataset.kind; ws.tag = ''; ws.all = false; ready = false; keep(); draw(); load(); } }
    else if ((b = hit('[data-tag]'))) { ws.tag = b.dataset.tag; ws.all = false; keep(); draw(); }
    else if (hit('[data-only]')) { if (!myServices().length) { location.hash = '#/services'; return; } ws.only = !ws.only; ws.all = false; keep(); draw(); }
    else if (hit('[data-all]')) { ws.all = true; drawNew(groups()); }
    else if (hit('[data-more]')) { seedNo += +$('#rec').dataset.step || 1; drawRec(); }
    else if ((b = hit('[data-tick]'))) {
      const i = db.items[b.dataset.tick];
      undoable({ type: i.type, id: i.id }, (x) => { x.date = today(); x.want = false; }, 'Переглянуто. Поставте оцінку', () => route()); location.hash = href(i);
    }
  };
  draw(); load();
}

/* ---------- Списки ---------- */
function addList(name) { const id = 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); db.lists.push({ id, name, u: Date.now() }); save(); return id; }
const nameDialog = (h, val, done) => ask(`<h2>${h}</h2><input type="text" name="n" maxlength="60" required value="${esc(val)}" aria-label="Назва списку"><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Зберегти</button></div>`,
  (fd) => { const n = fd.get('n').trim(); if (!n) return false; done(n); });
function viewLists() {
  drawNav('lists');
  app.innerHTML = `<h1>Списки</h1><a class="line" href="#/list/want"><span>Хочу подивитися</span><small class="mu">${wantList().length}</small></a>
    <h2>Мої списки</h2><div class="list">${db.lists.map((l) => `<a class="line" href="#/list/${esc(l.id)}"><span>${esc(l.name)}</span><small class="mu">${items((i) => i.lists?.includes(l.id)).length}</small></a>`).join('')}</div><button class="link" id="add">+ Новий список</button>${db.people?.length ? `<h2>Режисери й актори</h2><div class="list">${db.people.map((p) => `<a class="line" href="#/person/${Number(p.id)}"><span>${esc(p.name)}</span></a>`).join('')}</div>` : ''}`;
  $('#add').onclick = () => nameDialog('Новий список', '', (n) => { addList(n); viewLists(); });
}
const wf = { mood: '', kind: '', only: false, ...read('kino_wf', {}) };
function viewWant(alive) {
  drawNav('lists');
  const all = wantList();
  if (!all.length) { app.innerHTML = `${backBtn}<h1>Хочу подивитися</h1><p class="note">Список порожній. Натисніть "Хочу подивитися" на картці фільму.</p>`; return; }
  let loading = true, note = '';
  const draw = () => {
    const pre = all.filter((i) => db.items[keyOf(i)]?.want && (!wf.kind || i.type === wf.kind) && (!wf.only || onMine(i)));
    const moods = MOODS.map((x) => x[0]).filter((x) => x === wf.mood || pre.some((i) => fits(i, x)));
    const list = inOrder('want', pre.filter((i) => !wf.mood || fits(i, wf.mood)));
    const chip = (k, v, t) => `<button class="chip" data-f="${k}" data-v="${v}" aria-pressed="${wf[k] === (k === 'only' ? true : v)}">${t}</button>`;
    app.innerHTML = `<div class="row sb">${backBtn}${sorter('want', 'Додані', ['imdb', 'short', 'year', 'old', 'name'])}</div>
      <div class="row sb"><h1>Хочу подивитися</h1><span class="mu">${list.length}${list.length < all.length ? ' з ' + all.length : ''}</span></div>
      <div class="chips">${chip('kind', 'movie', 'Фільми')}${chip('kind', 'tv', 'Серіали')}${chip('only', '1', 'Мої сервіси')}</div>${moods.length ? `<div class="chips">${moods.map((x) => chip('mood', x, x)).join('')}</div>` : ''}
      ${loading ? `<p class="mu" id="ld">${note || 'Завантажую жанри...'}</p>` : ''}
      ${list.length ? `<button class="btn p" id="roll">Обери за мене</button><div class="grid">${list.map((m) => card(m)).join('')}</div>` : loading ? '' : '<p class="note">За цими фільтрами нічого немає.</p>'}`;
    app.querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => {
      const k = b.dataset.f;
      if (k === 'only') { if (!myServices().length) { location.hash = '#/services'; return; } wf.only = !wf.only; } else wf[k] = wf[k] === b.dataset.v ? '' : b.dataset.v;
      write('kino_wf', wf); draw();
    }; });
    wireSort('want', all, draw, () => alive() && !!app.querySelector('[data-sort="want"]'));
    $('#roll')?.addEventListener('click', () => { location.hash = href(list[Math.floor(Math.random() * list.length)]); });
    badges();
  };
  if (!myServices().length) wf.only = false;
  draw();
  loadFacts(all, (n) => { note = `Завантажую жанри: ${n} з ${all.length}`; if (alive() && $('#ld')) $('#ld').textContent = note; }).then(() => { loading = false; if (alive()) draw(); });
}
function viewList(id, alive) {
  if (id === 'want') return viewWant(alive);
  drawNav('lists');
  const l = db.lists.find((x) => x.id === id);
  if (!l) { app.innerHTML = backBtn + '<p class="note">Такого списку немає.</p>'; return; }
  const a = items((i) => i.lists?.includes(id)).reverse();
  app.innerHTML = `${backBtn}<h1>${esc(l.name)}</h1>${a.length ? `${a.length > 1 ? `<div class="row sb"><span class="mu">${a.length}</span>${sorter('list', 'Додані', ['imdb', 'mine', 'year', 'old', 'name'])}</div>` : ''}<div class="grid">${inOrder('list', a).map((m) => card(m)).join('')}</div>` : '<p class="note">У списку ще нічого немає.</p>'}<div class="two"><button class="btn" id="ren">Перейменувати</button><button class="btn" id="del">Видалити список</button></div>`;
  badges(); wireSort('list', a, () => viewList(id, alive), alive);
  $('#ren').onclick = () => nameDialog('Перейменувати', l.name, (n) => { l.name = n; l.u = Date.now(); save(); viewList(id, alive); });
  $('#del').onclick = () => ask(`<h2>Видалити "${esc(l.name)}"?</h2><p class="soft">Фільми, оцінки та щоденник залишаться.</p><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Видалити</button></div>`, () => {
    db.lists = db.lists.filter((x) => x.id !== id); bury('list:' + id, l.u);
    for (const [k, i] of Object.entries(db.items)) if (i.lists?.includes(id)) { i.lists = i.lists.filter((x) => x !== id); i.u = Date.now(); if (isEmpty(i)) { delete db.items[k]; bury(k, i.u); } }
    save(); location.replace('#/lists');
  });
}

/* ---------- Налаштування ---------- */
const stampOf = (u) => (Number.isFinite(u) ? u : 0);
function validBackup(d) {
  if (!d || d.v !== 1 || typeof d.items !== 'object' || !d.items || !Array.isArray(d.lists)) return null;
  const out = { v: 1, items: {}, lists: d.lists.filter((l) => l && l.id && l.name).map((l) => ({ id: String(l.id).replace(/[^\w]/g, ''), name: String(l.name).slice(0, 60), u: stampOf(l.u) })),
    people: (Array.isArray(d.people) ? d.people : []).filter((p) => p && Number.isInteger(p.id)).map((p) => ({ id: p.id, name: String(p.name || '').slice(0, 100), u: stampOf(p.u) })),
    gone: Object.fromEntries(Object.entries(d.gone || {}).filter(([k, v]) => /^(movie|tv|person|list):\w+$/.test(k) && Number.isFinite(v))) };
  if (d.prefs && typeof d.prefs === 'object') out.prefs = { u: stampOf(d.prefs.u), srv: Object.fromEntries(Object.entries(d.prefs.srv || {}).filter(([k, v]) => /^[A-Z]{2}$/.test(k) && Array.isArray(v)).map(([k, v]) => [k, v.filter(Number.isInteger)])) };
  for (const i of Object.values(d.items)) {
    if (!i || !['movie', 'tv'].includes(i.type) || !Number.isInteger(i.id)) continue;
    const seen = {};
    for (const [s, e] of Object.entries(i.seen || {})) if (/^\d+$/.test(s) && Array.isArray(e)) seen[s] = e.filter(Number.isInteger);
    const o = {
      type: i.type, id: i.id, t: String(i.t || ''), en: String(i.en || ''), year: String(i.year || ''), poster: String(i.poster || ''), want: !!i.want,
      score: Number.isInteger(i.score) && i.score >= 1 && i.score <= 10 ? i.score : 0, date: /^\d{4}-\d\d-\d\d$/.test(i.date) ? i.date : '', lists: (Array.isArray(i.lists) ? i.lists : []).map((x) => String(x).replace(/[^\w]/g, '')), seen
    };
    o.u = stampOf(i.u); if (o.want && i.w) o.w = stampOf(i.w); if (i.old) o.old = true; if (i.mute) o.mute = true; if (i.hope > 0) o.hope = Math.min(99, Math.floor(i.hope)); if (i.drop) o.drop = true; if (i.start) o.start = true; if (typeof i.end === 'boolean') o.end = i.end; if (i.note) o.note = String(i.note).slice(0, 2000);
    if (Array.isArray(i.again) && i.again.length) o.again = i.again.filter((x) => /^\d{4}-\d\d-\d\d$/.test(x));
    if (Array.isArray(i.seasons)) o.seasons = i.seasons.filter((s) => Array.isArray(s) && s.every(Number.isInteger));
    out.items[keyOf(o)] = o;
  }
  return out;
}
function viewSettings(first = false) {
  drawNav('search');
  app.innerHTML = `${first ? '<h1>Вітаю в Кінощоденнику</h1><p class="soft">Щоб шукати фільми, потрібен безкоштовний ключ TMDB. Для оцінок IMDb потрібен ще ключ OMDb, його можна додати пізніше.</p>' : backBtn + '<h1>Налаштування</h1>'}
    <form id="kf" class="stack" style="gap:12px;max-width:560px"><label class="stack">Ключ TMDB<input type="password" name="tmdb" autocomplete="off" spellcheck="false" value="${esc(keys.tmdb)}"></label><p id="st-tmdb" class="mu" role="status"></p><a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener" class="link" style="display:flex;align-items:center">Отримати ключ TMDB</a>
    <label class="stack">Ключ OMDb<input type="password" name="omdb" autocomplete="off" spellcheck="false" value="${esc(keys.omdb)}"></label><p id="st-omdb" class="mu" role="status"></p><a href="https://www.omdbapi.com/apikey.aspx" target="_blank" rel="noopener" class="link" style="display:flex;align-items:center">Отримати ключ OMDb</a>
    <button class="btn p">Зберегти ключі</button><p class="mu">Ключі зберігаються лише в цьому браузері й надсилаються тільки до TMDB та OMDb.</p></form>
    ${first ? '' : `<section id="drive" class="stack" style="gap:12px;max-width:560px"></section><h2>Сервіси</h2><a class="btn" style="max-width:560px" href="#/services">Мої сервіси: ${myServices().length ? 'змінити' : 'вибрати'}</a><h2>Копія у файл</h2><p class="mu">Оцінки зберігаються в цьому браузері. Якщо очистити його дані, вони зникнуть. Ключі до копії не потрапляють.</p>
    <div class="two" style="max-width:560px"><button class="btn" id="exp">Зберегти копію</button><button class="btn" id="imp">Відновити</button></div><input type="file" id="file" accept="application/json,.json" hidden>`}
    <h2>Про застосунок</h2><p class="mu">Версія ${VERSION}.<br>Дані та постери: TMDB. Оцінки IMDb: через OMDb. Де подивитися: JustWatch.<br><span lang="en">This product uses the TMDB API but is not endorsed or certified by TMDB.</span></p>`;
  const mark = (id, bad, good) => { const p = $(id); if (!p) return; p.textContent = bad || good; p.style.color = bad ? '#FF9B8F' : 'var(--ok)'; };
  const status = async () => {
    const o = keys.omdb;
    if (keys.tmdb) tmdb('/configuration').then(() => mark('#st-tmdb', '', 'Ключ TMDB працює'), (e) => mark('#st-tmdb', e.message));
    if (!o) return '';
    const bad = await checkOmdb(o); mark('#st-omdb', bad, 'Ключ OMDb працює'); return bad;
  };
  if (!first) { memo.clear(); status(); }
  $('#kf').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target), old = keys, b = $('button', e.target);
    keys = { tmdb: fd.get('tmdb').trim(), omdb: fd.get('omdb').trim() };
    b.disabled = true;
    memo.clear(); omdbStop = false;
    try {
      await tmdb('/configuration');
      write('kino_keys', keys); if (drive.mail) syncMail().catch(() => {}); navigator.storage?.persist?.();
      const bad = await status();
      if (first || !bad) toast(bad || 'Ключі збережено'); if (first) route(); else if (!bad) location.hash = '#/';
    } catch (err) { keys = old; mark('#st-tmdb', err.message); }
    b.disabled = false;
  };
  if (first) return;
  drawDrive();
  $('#exp').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(db, null, 1)], { type: 'application/json' }));
    a.download = `kinoshchodennyk_${today().replace(/-/g, '')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('#imp').onclick = () => $('#file').click();
  $('#file').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    let d = null; try { d = validBackup(JSON.parse(await f.text())); } catch { /* нижче */ }
    if (!d) return toast('Це не схоже на копію Кінощоденника');
    confirmRestore(d);
  };
}

/* ---------- Копія на Google Drive ---------- */
// url і secret вашого скрипта Apps Script; day - день останньої вдалої копії на цьому пристрої.
let drive = read('kino_drive', {});
const saveDrive = () => write('kino_drive', drive);
const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => 'abcdefghijklmnopqrstuvwxyz234567'[x % 32]).join('');
const DRIVE_URL = /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/;
async function callDrive(action, more = {}, to = drive, last = false) {
  let j;
  try {
    // Рядок у тілі надсилається як text/plain: так браузер не робить попереднього запиту, якого Apps Script не розуміє.
    const body = JSON.stringify({ secret: to.secret, action, ...more });
    const r = await fetch(to.url, { method: 'POST', body, keepalive: last && body.length < 30000 });
    j = await r.json();
  } catch { throw new ApiError('Google Drive не відповів. Перевірте інтернет і що у скрипті вибрано доступ "Усі" (Anyone).'); }
  if (j.ok) return j;
  throw new ApiError(j.error === 'secret' ? 'Секретний код не збігається. Скопіюйте скрипт ще раз і розгорніть нову версію.' : 'Скрипт на Google Drive повернув помилку: ' + (j.detail || j.error));
}
const syncMail = (on = true) => callDrive('notify', on ? { on, tmdb: keys.tmdb, region, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, app: location.origin + location.pathname } : { on });
// Синхронізація: скрипт об'єднує дані пристроїв за часом змін і повертає спільну версію.
let syncing = null, syncTimer = 0, lastSync = 0;
function soonSync() { if (typeof drive === 'undefined' || !drive.on) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(), 4000); }
function sync(last = false) {
  if (!drive.on) return Promise.resolve(false);
  clearTimeout(syncTimer); syncTimer = 0;
  if (syncing) { soonSync(); return syncing; }
  syncing = (async () => {
    try {
      const got = validBackup(JSON.parse((await callDrive('sync', { data: JSON.stringify(db), day: today().replace(/-/g, '') }, drive, last)).data));
      if (!got) throw new ApiError('Скрипт повернув пошкоджені дані.');
      const before = JSON.stringify([db.items, db.lists, db.people, db.prefs]);
      db = mergeData(db, got); store();
      drive.time = lastSync = Date.now(); drive.error = '';
      setEvening();
      if (before !== JSON.stringify([db.items, db.lists, db.people, db.prefs]) && !dlg.open && (!location.hash || /^#\/(diary|series|lists|year|list|$)/.test(location.hash))) { const y = scrollY; route(); scrollTo(0, y); }
      return true;
    } catch (e) {
      if (!drive.error) toast('Google Drive: зміни поки лише на цьому пристрої. Подробиці в налаштуваннях.');
      drive.error = e instanceof ApiError ? e.message : 'Скрипт повернув пошкоджені дані.'; return false;
    } finally { saveDrive(); syncing = null; }
  })();
  return syncing;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { if (syncTimer) sync(true); } else if (Date.now() - lastSync > 60000) sync();
});

function confirmRestore(d) {
  ask(`<h2>Відновити копію?</h2><p class="soft">У копії: ${plural(Object.keys(d.items).length, 'запис', 'записи', 'записів')}. Зараз у щоденнику: ${Object.keys(db.items).length}. Поточні дані буде замінено.</p><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Замінити</button></div>`, () => {
    // Відновлена копія має перемогти дані з інших пристроїв.
    const old = db, now = Date.now(); db = d; db.gone = { ...old.gone, ...d.gone };
    for (const i of Object.values(db.items)) i.u = now + 1; for (const x of [...db.lists, ...(db.people || [])]) x.u = now + 1;
    for (const k of Object.keys(old.items)) if (!db.items[k]) db.gone[k] = now;
    for (const l of old.lists) if (!db.lists.some((x) => x.id === l.id)) db.gone['list:' + l.id] = now;
    for (const p of old.people || []) if (!(db.people || []).some((x) => x.id === p.id)) db.gone['person:' + p.id] = now;
    save(); toast('Копію відновлено');
  });
}
const copy = async (t, ok) => { try { await navigator.clipboard.writeText(t); toast(ok); } catch { ask(`<h2>Скопіюйте текст</h2><textarea readonly rows="8" style="width:100%">${esc(t)}</textarea><button class="btn p">Готово</button>`, () => {}); } };

// Вечірню копію робить сам скрипт за розкладом. Старіша версія скрипта цього не вміє, тоді просимо його оновити.
let nightTried = false;
async function setEvening() {
  if (nightTried || drive.night === 'on') return;
  nightTried = true;
  try { await callDrive('evening', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }); drive.night = 'on'; } catch (e) { drive.night = /: action$/.test(e.message) ? 'old' : ''; }
  saveDrive(); drawDrive();
}
async function copyScript() {
  if (!drive.secret) { drive.secret = rnd(40); saveDrive(); }
  try { const r = await fetch('drive_backup.gs.txt'); const x = await fetch('news.js'); if (!r.ok || !x.ok) throw 0; const extra = await x.text(); copy((await r.text()).replace('__SECRET__', drive.secret) + '\n' + extra.replace("'use strict';\n", ''), 'Скрипт скопійовано'); } catch { toast('Не вдалося завантажити скрипт. Спробуйте ще раз.'); }
}
function drawDrive(note = '') {
  const box = $('#drive'); if (!box) return;
  if (!drive.on) {
    box.innerHTML = `<h2>Google Drive і нагадування</h2><p class="mu">Синхронізація телефону й комп'ютера, щоденні копії та листи про новинки. Один раз налаштуйте свій скрипт Google. Зручніше робити це на комп'ютері.</p>
      <ol class="soft"><li>Скопіюйте скрипт кнопкою нижче.</li><li>Відкрийте <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">новий проєкт Apps Script</a>, замініть увесь текст на скопійований і збережіть.</li><li>Deploy, New deployment, тип Web app. Execute as: Me. Who has access: Anyone.</li><li>Підтвердьте доступ і скопіюйте адресу Web app, що закінчується на /exec.</li><li>Вставте її тут.</li></ol>
      <button class="btn" id="gs">Скопіювати скрипт</button><form id="df" class="stack" style="gap:12px"><label class="stack">Адреса скрипта або код підключення з іншого пристрою<input type="password" name="url" autocomplete="off" spellcheck="false" required></label><button class="btn p">Підключити</button></form><p id="dn" role="status" style="color:#FF9B8F">${esc(note)}</p>`;
    $('#gs').onclick = copyScript;
    $('#df').onsubmit = async (e) => {
      e.preventDefault();
      const [url, code] = new FormData(e.target).get('url').trim().split('#'), secret = code || drive.secret, b = $('button', e.target);
      if (!DRIVE_URL.test(url)) return drawDrive('Адреса має починатися з https://script.google.com і закінчуватися на /exec.');
      if (!secret) return drawDrive('Спершу скопіюйте скрипт кнопкою вище: у ньому ваш секретний код.');
      b.disabled = true; b.textContent = 'Перевіряю...';
      try {
        const r = await callDrive('ping', {}, { url, secret });
        drive = { ...drive, url, secret, on: true, path: r.path, error: '', night: '' }; nightTried = false; saveDrive();
        await sync(); drawDrive(); toast('Google Drive підключено');
      } catch (err) { drawDrive(err.message); }
    };
    return;
  }
  box.innerHTML = `<h2>Google Drive</h2><p class="mu">${drive.time ? 'Синхронізовано: ' + esc(new Date(drive.time).toLocaleString('uk-UA', { dateStyle: 'long', timeStyle: 'short' })) : 'Ще не синхронізовано.'}<br>Папка: ${esc(drive.path)}<br>Зміни надсилаються одразу.${drive.night === 'on' ? '<br>Щовечора після 21:00 зберігається окрема копія.' : ''}</p>${drive.night === 'old' ? `<div class="note stack" style="gap:10px"><b>Щоб увімкнути копію щовечора, оновіть скрипт</b><ol class="soft" style="margin:0;padding-left:20px"><li>Скопіюйте новий скрипт кнопкою нижче.</li><li>Відкрийте свій проєкт на <a href="https://script.google.com/home" target="_blank" rel="noopener">script.google.com</a>, замініть увесь текст і збережіть.</li><li>Deploy, Manage deployments, олівець, Version: New version, Deploy. Адреса не зміниться.</li><li>Поверніться сюди й натисніть "Перевірити".</li></ol><div class="two"><button class="btn" id="gs2">Скопіювати скрипт</button><button class="btn" id="gcheck">Перевірити</button></div></div>` : ''}${drive.error ? `<p style="color:#FF9B8F">${esc(drive.error)}</p>` : ''}
    <div class="two"><button class="btn" id="dnow">Синхронізувати</button><button class="btn" id="dget">Відновити з Drive</button></div><button class="link" id="dcode">Скопіювати код для іншого пристрою</button><h2>Нагадування на пошту</h2><p class="mu">Щоранку скрипт перевіряє новинки і надсилає лист, якщо вийшла серія, цифровий реліз або фільм вашого режисера. Для цього ключ TMDB зберігається у вашому скрипті.</p><div class="two"><button class="btn${drive.mail ? '' : ' p'}" id="mon">${drive.mail ? 'Вимкнути листи' : 'Увімкнути листи'}</button><button class="btn" id="mtest"${drive.mail ? '' : ' disabled'}>Тестовий лист</button></div><button class="link" id="doff">Від'єднати Google Drive</button>`;
  if ($('#gs2')) {
    $('#gs2').onclick = copyScript;
    $('#gcheck').onclick = async (e) => { e.target.disabled = true; nightTried = false; await setEvening(); drawDrive(); toast(drive.night === 'on' ? 'Вечірню копію ввімкнено' : drive.night === 'old' ? 'Ще працює стара версія. Перевірте крок 3.' : 'Google Drive не відповів. Спробуйте ще раз.'); };
  }
  $('#mon').onclick = async (e) => {
    e.target.disabled = true; const on = !drive.mail;
    try { if (on) await sync(); await syncMail(on); drive.mail = on; saveDrive(); toast(on ? 'Листи ввімкнено' : 'Листи вимкнено'); } catch (x) { toast(x.message); }
    drawDrive();
  };
  $('#mtest').onclick = async (e) => { e.target.disabled = true; try { await callDrive('test'); toast('Лист надіслано на вашу пошту Google'); } catch (x) { toast(x.message); } if (e.target.isConnected) e.target.disabled = false; };
  $('#dnow').onclick = async (e) => {
    e.target.disabled = true; const ok = await sync(); drawDrive(); if (ok) toast('Синхронізовано');
  };
  $('#dget').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const { files } = await callDrive('list');
      if (!files.length) toast('На Drive ще немає копій');
      else ask(`<h2>Яку копію відновити?</h2><div class="list" style="max-height:50vh;overflow:auto">${files.map((f, n) => { const p = f.match(/_(\d{4})(\d\d)(\d\d)\.json$/); return `<label class="check"><input type="radio" name="f" value="${esc(f)}"${n ? '' : ' checked'}>${p[3]}.${p[2]}.${p[1]}</label>`; }).join('')}</div><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Далі</button></div>`, (fd) => {
        callDrive('get', { name: fd.get('f') }).then((r) => { const d = validBackup(JSON.parse(r.data)); if (!d) throw new ApiError('Копію пошкоджено'); confirmRestore(d); }).catch((x) => toast(x instanceof ApiError ? x.message : 'Копію пошкоджено'));
      });
    } catch (x) { toast(x.message); }
    if (e.target.isConnected) e.target.disabled = false;
  };
  $('#dcode').onclick = () => copy(drive.url + '#' + drive.secret, 'Код скопійовано. Не показуйте його нікому.');
  $('#doff').onclick = async () => { if (drive.mail) { try { await syncMail(false); } catch { return toast('Не вдалося вимкнути листи. Спробуйте ще раз.'); } drive.mail = false; } drive.on = false; saveDrive(); drawDrive(); toast('Google Drive від\'єднано. Файли на Drive залишилися.'); };
}

/* ---------- Навігація ---------- */
let visit = 0, depth = 0;
const scrolls = {};
let current = '';
function route() {
  const n = ++visit, alive = () => n === visit;
  scrolls[current] = scrollY;
  const h = location.hash || '#/'; current = h;
  if (dlg.open) dlg.close();
  app.onclick = null;
  const [, a, b] = h.split('/');
  const id = /^\d+$/.test(b || '') ? b : '';
  if ((a === 'movie' || a === 'tv') && id) viewTitle(a, id, alive);
  else if (a === 'person' && id) viewPerson(id, alive);
  else if (a === 'diary') viewDiary();
  else if (a === 'series') { ws.kind = 'tv'; viewWatch(alive); }
  else if (a === 'search') viewSearch();
  else if (a === 'lists') viewLists();
  else if (a === 'awards') viewAwards(alive);
  else if (a === 'list' && b) viewList(b, alive);
  else if (a === 'services') viewServices(alive);
  else if (a === 'year' && /^\d{4}$/.test(b || '')) viewYear(b, alive);
  else if (a === 'settings') viewSettings();
  else if (a === 'news') viewNews(alive);
  else if (a === 'import') viewImport();
  else viewWatch(alive);
  const y = ['movie', 'tv', 'person'].includes(a) ? 0 : scrolls[h] || 0;
  scrollTo(0, y);
  if (y) setTimeout(() => { if (alive()) scrollTo(0, y); }, 60);
}
addEventListener('hashchange', () => { depth++; route(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-want]'), m = b && shown.get(b.dataset.want);
  if (!m) return;
  const { type, id, t, en, year, poster } = m;
  const flip = (x) => { x.want = !x.want; }, m1 = { type, id, t, en, year, poster }, had = !!db.items[b.dataset.want]?.want;
  const paint = () => { const on = !!db.items[b.dataset.want]?.want; app.querySelectorAll(`[data-want="${b.dataset.want}"]`).forEach((x) => { x.setAttribute('aria-pressed', on); x.setAttribute('aria-label', wantLabel(on) + ': ' + t); }); };
  if (had) undoable(m1, flip, 'Прибрано з "Хочу подивитися"', paint); else { update(m1, flip); toast('Додано в "Хочу подивитися"'); }
  paint();
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-no]'), m = b && shown.get(b.dataset.no);
  if (!m) return;
  const { type, id, t, en, year, poster } = m, box = b.closest('.card'), grid = box.parentElement, next = box.nextElementSibling;
  undoable({ type, id, t, en, year, poster }, toNo, 'Не цікавить: ' + nameOf(m), () => { if (grid.isConnected) grid.insertBefore(box, next?.parentElement === grid ? next : null); });
  box.remove();
});
document.addEventListener('click', (e) => { if (e.target.closest('[data-back]')) { if (depth) history.back(); else location.replace('#/'); } });
// Інша вкладка змінила дані: беремо свіжу версію, щоб не затерти.
addEventListener('storage', (e) => { if (e.key === 'kino_data') { db = read('kino_data', db); route(); } });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
route();
sync();
Object.values(db.items).forEach(wantName);
// Дати нових серій змінюють розділи на головному екрані.
refreshNews().then((ok) => { if (ok && !dlg.open && /^(#\/)?$/.test(location.hash)) { const y = scrollY; route(); scrollTo(0, y); } });
