'use strict';
/* Кінощоденник. Оцінки, списки та ключі зберігаються лише у цьому браузері (localStorage). */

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
const save = () => { if (!write('kino_data', db)) toast('Не вдалося зберегти: сховище браузера заповнене'); };
const keyOf = (m) => m.type + ':' + m.id;
const isEmpty = (i) => !i.want && !i.score && !i.date && !(i.lists || []).length && !Object.values(i.seen || {}).some((a) => a.length);
function update(m, change) {
  const k = keyOf(m);
  const it = { lists: [], seen: {}, ...db.items[k], ...m };
  change(it);
  if (isEmpty(it)) delete db.items[k]; else db.items[k] = it;
  save();
  return it;
}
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
  } catch { throw new ApiError('Немає зв\'язку з базою фільмів. Перевірте інтернет.'); }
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
// Запитуємо англійською: title - англійська назва, original_title - оригінальна.
function norm(r, type = r.media_type || 'movie') {
  const orig = r.original_title || r.original_name || r.title || r.name || '';
  const eng = r.title || r.name || '';
  return {
    type, id: r.id, t: orig, en: r.original_language !== 'en' && eng && eng !== orig ? eng : '',
    year: (r.release_date || r.first_air_date || '').slice(0, 4), poster: r.poster_path || ''
  };
}
const country = (() => {
  try { const d = new Intl.DisplayNames(['uk'], { type: 'region' }); return (c) => d.of(c); } catch { return (c) => c; }
})();
const pic = (m, size = 342, badge = false) => `<span class="pic">${m.poster
  ? `<img src="https://image.tmdb.org/t/p/w${size}${esc(m.poster)}" alt="" loading="lazy">` : `<i>${esc(m.t)}</i>`}${badge ? `<span class="badge" data-imdb="${m.type}:${Number(m.id)}"></span>` : ''}</span>`;
const href = (m) => `#/${m.type}/${Number(m.id)}`;
const names = (m) => `<b>${esc(m.t)}</b>${m.en ? `<span class="soft">(${esc(m.en)})</span>` : ''}`;
const shown = new Map(); // фільми на екрані: потрібні кнопці-закладці
const wantLabel = (on) => (on ? 'Прибрати з "Хочу подивитися"' : 'Хочу подивитися');
const card = (m, badge = true) => {
  const k = keyOf(m), on = !!db.items[k]?.want;
  shown.set(k, m);
  return `<div class="card"><a href="${href(m)}">${pic(m, 342, badge)}${names(m)}${m.year ? `<span class="mu">${esc(m.year)}${m.type === 'tv' ? ', серіал' : ''}</span>` : ''}</a><button class="quick" data-want="${k}" aria-pressed="${on}" aria-label="${esc(wantLabel(on))}: ${esc(m.t)}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"><path d="M6 4h12v17l-6-4.5L6 21Z"/></svg></button></div>`;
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
  search: '<circle cx="11" cy="11" r="7"/><path d="M16.5 16.5 21 21"/>',
  diary: '<rect x="4" y="5" width="16" height="16" rx="3"/><path d="M4 10h16M8 3v4M16 3v4"/><path d="m9 15.5 2 2 4-4"/>',
  series: '<rect x="3" y="7" width="18" height="13" rx="3"/><path d="m8 3 4 4 4-4"/>',
  lists: '<path d="M6 4h12v17l-6-4.5L6 21Z"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z"/><path d="M10 21h4"/>',
  back: '<path d="m15 5-7 7 7 7"/>'
};
const TABS = [['search', '#/', 'Пошук'], ['diary', '#/diary', 'Щоденник'], ['series', '#/series', 'Серіали'], ['lists', '#/lists', 'Списки']];
const drawNav = (on) => { $('#nav').innerHTML = TABS.map(([k, h, l]) => `<a href="${h}" aria-label="${l}" title="${l}"${k === on ? ' aria-current="page"' : ''}>${svg(I[k], k === on ? 2.4 : 1.8)}</a>`).join(''); };
let toastTimer;
function toast(t) { $('#toast').textContent = t; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 4000); }
const backBtn = `<button class="icon" data-back aria-label="Назад" style="position:relative;z-index:1">${svg(I.back, 2.4)}</button>`;
const fail = (e) => `<p class="note">${esc(e instanceof ApiError ? e.message : 'Щось пішло не так. Спробуйте ще раз.')}</p>`;

function ask(html, onSubmit) {
  dlg.innerHTML = `<form method="dialog">${html}</form>`;
  const f = $('form', dlg);
  f.onsubmit = (e) => { e.preventDefault(); if (onSubmit(new FormData(f), f) !== false) dlg.close(); };
  $('[data-cancel]', dlg)?.addEventListener('click', () => dlg.close());
  dlg.showModal();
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
const FOR_ME = 'Для мене';
const home = { mood: 'Ромком', page: {}, q: '' };
const hidden = (m) => { const i = db.items[keyOf(m)]; return i && (i.date || i.score || i.lists?.includes('lno')); };

async function moodFilms(mood) {
  const page = home.page[mood] || 1;
  if (mood === FOR_ME) {
    const top = items((i) => i.score >= 8).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const pick = Array.from({ length: Math.min(4, top.length) }, (_, n) => top[((page - 1) * 4 + n) % top.length]);
    const res = await Promise.all(pick.map((i) => tmdb(`/${i.type}/${i.id}/recommendations`, { language: 'en-US' }).catch(() => ({ results: [] }))));
    const out = [], seen = new Set();
    for (let n = 0; n < 20; n++) res.forEach((r, k) => {
      const x = r.results[n]; if (!x) return;
      const m = norm(x, pick[k].type); if (!seen.has(keyOf(m))) { seen.add(keyOf(m)); out.push(m); }
    });
    return out.filter((m) => !hidden(m)).slice(0, 20);
  }
  const p = MOODS.find((x) => x[0] === mood)[1];
  const r = await tmdb('/discover/movie', { language: 'en-US', include_adult: false, sort_by: 'popularity.desc', 'vote_count.gte': 500, 'vote_average.gte': 6.5, page, ...p });
  if (page > r.total_pages && r.total_pages) { home.page[mood] = 1; return moodFilms(mood); }
  return r.results.map((x) => norm(x, 'movie')).filter((m) => !hidden(m));
}

function viewHome() {
  drawNav('search');
  if (!keys.tmdb) return viewSettings(true);
  const moods = MOODS.map((m) => m[0]);
  if (items((i) => i.score >= 8).length >= 3) moods.unshift(FOR_ME); else if (home.mood === FOR_ME) home.mood = 'Ромком';
  app.innerHTML = `<div class="row"><label class="search grow">${svg(I.search, 2.2)}<input id="q" type="search" placeholder="Фільм, серіал або актор" aria-label="Фільм, серіал або актор" autocomplete="off" enterkeyhint="search"></label>
    <a class="icon" id="bell" href="#/news" aria-label="Новинки">${svg(I.bell)}</a><a class="icon" href="#/settings" aria-label="Налаштування">${svg(I.gear)}</a></div>
    <div class="chips" id="moods">${moods.map((m) => `<button class="chip" data-mood="${m}">${m}</button>`).join('')}</div><section id="res" class="stack" style="gap:16px" aria-live="polite"></section>`;
  drawBell();
  const q = $('#q'), res = $('#res');
  q.value = home.q;
  let run = 0, timer;
  const alive = (n) => n === run && res.isConnected;
  const showMood = async () => {
    const n = ++run, mood = home.mood;
    $('#moods').hidden = false; $('#moods').style.display = '';
    app.querySelectorAll('[data-mood]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mood === mood));
    const head = `<h1>${mood === FOR_ME ? 'За вашими оцінками' : mood + ' на вечір'}</h1>`;
    res.innerHTML = head + '<p class="mu">Шукаю фільми...</p>';
    try {
      const f = await moodFilms(mood);
      if (!alive(n)) return;
      res.innerHTML = head + (f.length ? `<div class="grid">${f.map((m) => card(m)).join('')}</div>` : '<p class="note">Усе з цієї добірки ви вже бачили.</p>') + '<button class="btn" id="more">Показати інші</button>';
      $('#more').onclick = () => { home.page[mood] = (home.page[mood] || 1) + 1; scrollTo(0, 0); showMood(); };
      badges(res);
    } catch (e) { if (alive(n)) res.innerHTML = head + fail(e); }
  };
  const showSearch = async () => {
    const n = ++run, text = home.q;
    $('#moods').style.display = 'none';
    res.innerHTML = '<p class="mu">Шукаю...</p>';
    try {
      const r = await tmdb('/search/multi', { query: text, language: 'en-US', include_adult: false });
      if (!alive(n)) return;
      const people = r.results.filter((x) => x.media_type === 'person').slice(0, 3);
      const films = r.results.filter((x) => x.media_type === 'movie' || x.media_type === 'tv').map((x) => norm(x));
      res.innerHTML = (people.length ? `<div class="list">${people.map((p) => `<a class="line" href="#/person/${Number(p.id)}"><span>${esc(p.name)}</span><small class="mu">фільмографія</small></a>`).join('')}</div>` : '')
        + (films.length ? `<div class="grid">${films.map((m) => card(m)).join('')}</div>` : people.length ? '' : '<p class="note">Нічого не знайдено. Спробуйте оригінальну або англійську назву.</p>');
      badges(res);
    } catch (e) { if (alive(n)) res.innerHTML = fail(e); }
  };
  const go = () => (home.q ? showSearch() : showMood());
  q.oninput = () => { home.q = q.value.trim(); clearTimeout(timer); timer = setTimeout(() => { if (res.isConnected) go(); }, home.q ? 400 : 0); };
  $('#moods').onclick = (e) => { const b = e.target.closest('[data-mood]'); if (b) { home.mood = b.dataset.mood; showMood(); } };
  go();
}

/* ---------- Картка фільму або серіалу ---------- */
async function viewTitle(type, id, alive) {
  drawNav(type === 'tv' ? 'series' : 'search');
  app.innerHTML = backBtn + '<p class="mu">Завантажую...</p>';
  let en, uk;
  try {
    [en, uk] = await Promise.all([
      tmdb(`/${type}/${id}`, { language: 'en-US', append_to_response: 'credits,external_ids,recommendations,watch/providers' + (type === 'movie' ? ',release_dates' : '') }),
      tmdb(`/${type}/${id}`, { language: 'uk-UA' })]);
  } catch (e) { if (alive()) app.innerHTML = backBtn + fail(e); return; }
  if (!alive()) return;
  const m = norm(en, type);
  if (type === 'tv') m.seasons = seasonsOf(en);
  if (db.items[keyOf(m)]) update(m, () => {});
  const cur = () => db.items[keyOf(m)] || { lists: [], seen: {} };
  const lands = (en.production_countries || []).slice(0, 2).map((c) => country(c.iso_3166_1));
  const genres = (uk.genres || []).slice(0, 2).map((g) => g.name.toLowerCase());
  const meta = [m.year, ...lands, ...genres, en.runtime ? en.runtime + ' хв' : ''].filter(Boolean).join(', ');
  const crew = type === 'tv' ? (en.created_by || []) : (en.credits?.crew || []).filter((c) => c.job === 'Director');
  const cast = (en.credits?.cast || []).slice(0, 6);
  const person = (p) => `<a href="#/person/${Number(p.id)}">${esc(p.name)}</a>`;
  const rec = (en.recommendations?.results || []).slice(0, 9).map((x) => norm(x, type));
  const text = uk.overview || en.overview;
  app.innerHTML = `<div class="film">${backBtn}<div class="big">${pic(m, 342)}</div>
    <div class="stack c"><h1>${esc(m.t)}</h1>${m.en ? `<span class="mu" style="font-size:17px">(${esc(m.en)})</span>` : ''}<span class="mu">${esc(meta)}</span><b id="im"></b></div>
    <div class="two"><button class="btn" id="want"></button><button class="btn" id="tolist"></button></div>
    <section id="where" class="stack" style="gap:10px"></section>
    <div class="row sb"><h2>Моя оцінка</h2><span class="mu" id="sc"></span></div><div class="marks" id="marks">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button data-n="${n}">${n}</button>`).join('')}</div>
    <div class="row sb" id="when"></div>${type === 'tv' ? '<section id="eps" class="stack" style="gap:12px"></section>' : ''}
    ${text ? `<p class="soft">${esc(text)}</p>` : ''}
    ${crew.length ? `<p class="mu">${type === 'tv' ? 'Автори' : 'Режисура'}: ${crew.slice(0, 3).map(person).join(', ')}</p>` : ''}${cast.length ? `<p class="mu">У ролях: ${cast.map(person).join(', ')}</p>` : ''}
    ${rec.length ? `<h2>Схоже</h2><div class="grid s">${rec.map((x) => card(x, false)).join('')}</div>` : ''}</div>`;
  const draw = () => {
    const i = cur();
    $('#want').textContent = i.want ? 'У планах' : 'Хочу подивитися';
    $('#want').classList.toggle('p', !i.want); $('#want').setAttribute('aria-pressed', !!i.want);
    $('#tolist').textContent = i.lists?.length ? 'У списках: ' + i.lists.length : 'У список';
    $('#sc').textContent = i.score ? i.score + ' з 10' : 'ще немає';
    app.querySelectorAll('[data-n]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.n === i.score));
    $('#when').innerHTML = i.date ? `<label class="mu" for="d">Дата перегляду</label><span class="row"><input id="d" type="date" value="${esc(i.date)}" max="${today()}"><button class="link" id="nod">Прибрати</button></span>`
      : '<button class="link" id="seen">Вже бачив</button>';
    $('#seen')?.addEventListener('click', () => { update(m, (x) => { x.date = today(); x.want = false; }); draw(); });
    $('#nod')?.addEventListener('click', () => { update(m, (x) => { x.date = ''; x.score = 0; }); draw(); });
    $('#d')?.addEventListener('change', (e) => { if (e.target.value) update(m, (x) => { x.date = e.target.value; }); });
  };
  $('#want').onclick = () => { update(m, (x) => { x.want = !x.want; }); draw(); };
  $('#marks').onclick = (e) => {
    const n = +e.target.dataset.n; if (!n) return;
    update(m, (x) => { if (x.score === n) x.score = 0; else { x.score = n; x.want = false; x.date = x.date || today(); } }); draw();
  };
  $('#tolist').onclick = () => ask(`<h2>Додати в список</h2>${db.lists.map((l) => `<label class="check"><input type="checkbox" name="l" value="${esc(l.id)}"${cur().lists?.includes(l.id) ? ' checked' : ''}>${esc(l.name)}</label>`).join('')}
    <input type="text" name="new" maxlength="60" placeholder="Новий список" aria-label="Назва нового списку"><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Зберегти</button></div>`, (fd) => {
    const ids = fd.getAll('l'), name = fd.get('new').trim();
    if (name) ids.push(addList(name));
    update(m, (x) => { x.lists = ids; }); draw();
  });
  draw();
  imdb(type, id, en.external_ids?.imdb_id).then((v) => { if (alive() && v && $('#im')) $('#im').textContent = 'IMDb ' + num(v); });
  drawWhere(en['watch/providers']?.results || {}, en.release_dates?.results);
  if (type === 'tv') episodes(m, cur, alive);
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
function drawWhere(res, rel) {
  const box = $('#where'); if (!box) return;
  const c = res[region] || {}, codes = [...new Set([region, 'ES', 'UA', ...Object.keys(res)])].filter((x) => /^[A-Z]{2}$/.test(x));
  const free = services(c.flatrate || [], c.free || [], c.ads || []), paid = services(c.rent || [], c.buy || []);
  const digital = rel ? digitalDate(rel, region) : '';
  const link = /^https:\/\/www\.themoviedb\.org\//.test(c.link || '') ? c.link : '';
  const logo = (p) => (/^\/[\w.-]+$/.test(p.logo_path || '') ? `<img src="https://image.tmdb.org/t/p/w92${p.logo_path}" alt="${esc(p.provider_name)}" title="${esc(p.provider_name)}" loading="lazy">` : `<b>${esc(p.provider_name)}</b>`);
  const icons = free.map(logo).join('') + (paid.length ? `<i title="Оренда або купівля" aria-label="Оренда або купівля">€</i>${paid.map(logo).join('')}` : '');
  box.innerHTML = `<div class="row"><h2 class="grow">Де подивитися</h2><small class="mu">JustWatch</small><label class="reg">${esc(region)} ▾<select id="reg" aria-label="Країна">${codes.map((x) => [x, country(x)]).sort((a, b) => a[1].localeCompare(b[1], 'uk')).map(([x, n]) => `<option value="${x}"${x === region ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label></div>
    ${!icons ? `<span class="mu">${digital > today() ? 'Цифровий реліз: ' + day(digital) : 'Онлайн не знайдено'}</span>` : link ? `<a class="srv" href="${esc(link)}" target="_blank" rel="noopener">${icons}</a>` : `<div class="srv">${icons}</div>`}`;
  $('#reg').onchange = (e) => { region = e.target.value; write('kino_region', region); drawWhere(res, rel); if (drive.mail) syncMail().catch(() => {}); };
}

const seasonsOf = (d) => (d.seasons || []).filter((s) => s.season_number > 0 && s.episode_count).map((s) => [s.season_number, s.episode_count]);
const day = (d) => d.split('-').reverse().join('.');
const seenCount = (i) => (i.seasons || []).reduce((s, [n]) => s + (i.seen?.[n]?.length || 0), 0);
const total = (i) => (i.seasons || []).reduce((s, x) => s + x[1], 0);
function nextEp(i) {
  for (const [n, count] of i.seasons || []) for (let e = 1; e <= count; e++) if (!i.seen?.[n]?.includes(e)) return [n, e];
  return null;
}
function episodes(m, cur, alive) {
  const box = $('#eps');
  if (!m.seasons.length) return;
  let season = (nextEp({ ...cur(), seasons: m.seasons }) || m.seasons[m.seasons.length - 1])[0], run = 0;
  const draw = async () => {
    const n = ++run;
    let info = [];
    try { info = (await tmdb(`/tv/${m.id}/season/${season}`, { language: 'uk-UA' })).episodes || []; } catch { /* покажемо серії без назв */ }
    if (!alive() || n !== run) return;
    const i = { ...cur(), seasons: m.seasons }, nx = nextEp(i), seen = i.seen?.[season] || [];
    const list = info.length ? info.map((e) => [e.episode_number, e.name, e.air_date]) : Array.from({ length: m.seasons.find((s) => s[0] === season)[1] }, (_, k) => [k + 1, '', '']);
    const all = list.every(([e]) => seen.includes(e));
    box.innerHTML = `<div class="row sb"><h2>Серії</h2><span class="ac">Переглянуто ${seenCount(i)} з ${plural(total(i), 'серії', 'серій', 'серій')}</span></div>
      <div class="chips">${m.seasons.map(([s]) => `<button class="chip" data-s="${s}" aria-pressed="${s === season}">Сезон ${s}</button>`).join('')}</div>
      <div class="list">${list.map(([e, name, air]) => {
        const done = seen.includes(e), soon = !done && air && air > today();
        const plain = !name || /^(Серія|Епізод|Episode) \d+$/i.test(name);
        return `<button class="line" data-e="${e}" aria-pressed="${done}"><span>${plain ? 'Серія ' + e : e + '. ' + esc(name)}</span><small style="color:var(--${done ? 'ok' : nx && nx[0] === season && nx[1] === e ? 'ac' : 'mu'})">${done ? 'Переглянуто' : soon ? 'Вийде ' + esc(air.split('-').reverse().join('.')) : nx && nx[0] === season && nx[1] === e ? 'Наступна' : 'Не бачив'}</small></button>`;
      }).join('')}</div><button class="link" id="whole">${all ? 'Зняти позначки з сезону' : 'Позначити весь сезон'}</button>`;
    box.querySelectorAll('[data-s]').forEach((b) => { b.onclick = () => { season = +b.dataset.s; draw(); }; });
    const set = (f) => { update(m, (x) => { x.seen = { ...x.seen, [season]: f(x.seen?.[season] || []).sort((a, b) => a - b) }; x.want = false; }); draw(); };
    box.querySelectorAll('[data-e]').forEach((b) => { b.onclick = () => { const e = +b.dataset.e; set((a) => (a.includes(e) ? a.filter((y) => y !== e) : [...a, e])); }; });
    $('#whole').onclick = () => set(() => (all ? [] : list.map(([e]) => e)));
  };
  draw();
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
      .sort((a, b) => b.vote_count - a.vote_count).map((x) => norm(x)).filter((m) => !seen.has(keyOf(m)) && seen.add(keyOf(m))).slice(0, 40);
    app.innerHTML = `${backBtn}<div class="row sb"><h1>${esc(p.name)}</h1><button class="chip" id="fav"></button></div><div class="grid">${works.map((m) => card(m)).join('')}</div>`;
    const fav = () => { const on = (db.people || []).some((x) => x.id === p.id); $('#fav').textContent = on ? 'У списку' : 'Додати'; $('#fav').setAttribute('aria-pressed', on); };
    $('#fav').onclick = () => { const a = db.people || []; db.people = a.some((x) => x.id === p.id) ? a.filter((x) => x.id !== p.id) : [...a, { id: p.id, name: p.name }]; save(); fav(); };
    fav(); badges();
  } catch (e) { if (alive()) app.innerHTML = backBtn + fail(e); }
}

/* ---------- Щоденник ---------- */
function viewDiary() {
  drawNav('diary');
  const all = items((i) => i.date).sort((a, b) => b.date.localeCompare(a.date) || a.t.localeCompare(b.t));
  const now = today(), year = all.filter((i) => i.date.startsWith(now.slice(0, 4))), rated = year.filter((i) => i.score);
  const month = year.filter((i) => i.date.startsWith(now.slice(0, 7))).length;
  const title = (d) => { const s = new Date(d + '-15T12:00').toLocaleDateString('uk-UA', { month: 'long' }); return s[0].toUpperCase() + s.slice(1) + ' ' + d.slice(0, 4); };
  let last = '';
  app.innerHTML = '<h1>Щоденник</h1>' + (all.length ? `<div class="stats"><div><b class="ac">${year.length}</b>переглядів за рік</div><div><b>${rated.length ? num(rated.reduce((s, i) => s + i.score, 0) / rated.length) : '0'}</b>середня оцінка</div><div><b>${month}</b>цього місяця</div></div>`
    + all.map((i) => {
      const mo = i.date.slice(0, 7), h = mo !== last ? `<h2>${title(mo)}</h2>` : ''; last = mo;
      return `${h}<a class="day" href="${href(i)}"><span class="num">${+i.date.slice(8)}</span>${pic(i, 154)}<span class="stack grow" style="gap:1px">${names(i)}<span class="mu">${esc(i.year)}${i.type === 'tv' ? ', серіал' : ''}</span></span>${i.score ? `<span class="score">${i.score}</span>` : ''}</a>`;
    }).join('') : '<p class="note">Тут з\'являться переглянуті фільми. Відкрийте картку фільму й поставте оцінку або натисніть "Вже бачив".</p>');
}

/* ---------- Новинки ---------- */
// air: остання серія, що вже вийшла, і дата наступної; seen: уже показані новинки.
let news = { at: 0, ev: [], air: {}, seen: [], ...read('kino_news', {}) };
const saveNews = () => write('kino_news', news);
const shift = (n) => { const d = new Date(today() + 'T12:00'); d.setDate(d.getDate() + n); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const fresh = () => news.ev.map((e) => ({ ...e, m: db.items[e.type + ':' + e.id] })).filter((e) => e.m && (e.type === 'tv' ? !e.m.seen?.[e.s]?.includes(e.e) : e.m.want));
const released = () => fresh().filter((e) => e.date <= today() && e.date >= shift(-30)).sort((a, b) => b.date.localeCompare(a.date));
function drawBell() { const b = $('#bell'); if (b) b.classList.toggle('dot', released().some((e) => !news.seen.includes(e.key))); }
// Наступна непереглянута серія ще не вийшла?
function waits(i) {
  const a = news.air[i.id], n = nextEp(i);
  return a && n && (n[0] > a[0] || (n[0] === a[0] && n[1] > a[1])) ? a : null;
}
let looking = null;
function refreshNews(force = false) {
  if (looking) return looking;
  const list = trackedItems(db);
  if (!keys.tmdb || !list.length || (!force && Date.now() - news.at < 12 * 36e5)) return Promise.resolve(false);
  if (force) memo.clear();
  looking = (async () => {
    const ev = [], air = {}; let bad = 0, changed = false;
    await pool(list, 6, async (i) => {
      try {
        const d = await tmdb(newsPath(i), i.type === 'tv' ? { language: 'en-US' } : {});
        ev.push(...newsFor(i, d, region));
        if (i.type !== 'tv') return;
        const l = d.last_episode_to_air; if (l) air[i.id] = [l.season_number, l.episode_number, d.next_episode_to_air?.air_date || ''];
        const s = seasonsOf(d), cur = db.items[keyOf(i)];
        if (cur && JSON.stringify(s) !== JSON.stringify(cur.seasons)) { cur.seasons = s; changed = true; }
      } catch { bad++; }
    });
    if (bad > list.length / 2) return false;
    if (changed) save();
    news = { at: Date.now(), ev, air, seen: news.seen.filter((k) => ev.some((e) => e.key === k)) }; saveNews(); drawBell();
    return true;
  })().finally(() => { looking = null; });
  return looking;
}
function viewNews(alive) {
  drawNav('search');
  const draw = (busyNow) => {
    const out = released(), soon = fresh().filter((e) => e.date > today()).sort((a, b) => a.date.localeCompare(b.date));
    const row = (e) => `<a class="day" href="${href(e.m)}">${pic(e.m, 154)}<span class="stack grow" style="gap:2px">${names(e.m)}<span class="mu">${newsText(e)}</span></span><span class="${news.seen.includes(e.key) || e.date > today() ? 'mu' : 'ac'}">${e.date === today() ? 'Сьогодні' : day(e.date)}</span></a>`;
    app.innerHTML = `${backBtn}<h1>Новинки</h1>${busyNow ? '<p class="mu">Оновлюю...</p>' : ''}${out.length ? '<h2>Вийшло</h2>' + out.map(row).join('') : ''}${soon.length ? '<h2>Скоро</h2>' + soon.map(row).join('') : ''}${!out.length && !soon.length && !busyNow ? '<p class="note">Поки нічого нового. Тут з\'являться нові серії ваших серіалів і цифрові релізи фільмів із "Хочу подивитися".</p>' : ''}
      ${busyNow ? '' : `<button class="btn" id="upd">Оновити</button>${drive.mail ? '' : '<p class="mu">Листи про новинки можна ввімкнути в <a href="#/settings">налаштуваннях</a>.</p>'}`}`;
    $('#upd')?.addEventListener('click', () => load(true));
    if (!busyNow) { news.seen = [...new Set([...news.seen, ...out.map((e) => e.key)])]; saveNews(); }
  };
  const known = new Set(news.ev.map((e) => e.type + ':' + e.id)), extra = news.size !== trackedItems(db).length;
  const load = async (force) => { draw(true); await refreshNews(force); if (alive()) { news.size = trackedItems(db).length; saveNews(); draw(false); } };
  load(extra || !known.size);
}

/* ---------- Серіали ---------- */
function viewSeries() {
  drawNav('series');
  const mine = items((i) => i.type === 'tv' && (i.want || seenCount(i)));
  const line = (i) => {
    const n = nextEp(i), s = seenCount(i), t = total(i), w = waits(i);
    return `<a class="day" href="${href(i)}">${pic(i, 154)}<span class="stack grow" style="gap:2px">${names(i)}<span class="${n ? 'ac' : 'mu'}">${!s ? 'Ще не починали' : w ? (w[2] ? 'Наступна серія: ' + day(w[2]) : 'Чекаємо на нові серії') : n ? `Далі: сезон ${n[0]}, серія ${n[1]}` : 'Усе переглянуто'}</span>${t ? `<span class="mu">${s} з ${plural(t, 'серії', 'серій', 'серій')}</span>` : ''}<span class="bar"><i style="width:${t ? Math.round(s / t * 100) : 0}%"></i></span></span></a>`;
  };
  const part = (h, a) => (a.length ? `<h2>${h}</h2>${a.map(line).join('')}` : '');
  const go = mine.filter((i) => seenCount(i) && nextEp(i) && !waits(i)), wait = mine.filter((i) => seenCount(i) && waits(i)), plan = mine.filter((i) => !seenCount(i)), done = mine.filter((i) => seenCount(i) && !nextEp(i));
  app.innerHTML = '<h1>Серіали</h1>' + (mine.length ? part('Дивлюся', go) + part('Чекаю на нові серії', wait) + part('У планах', plan) + part('Завершені', done)
    : '<p class="note">Знайдіть серіал у пошуку й позначте першу переглянуту серію. Він з\'явиться тут.</p>');
}

/* ---------- Списки ---------- */
function addList(name) { const id = 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); db.lists.push({ id, name }); save(); return id; }
const nameDialog = (h, val, done) => ask(`<h2>${h}</h2><input type="text" name="n" maxlength="60" required value="${esc(val)}" aria-label="Назва списку"><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Зберегти</button></div>`,
  (fd) => { const n = fd.get('n').trim(); if (!n) return false; done(n); });
function viewLists() {
  drawNav('lists');
  const want = items((i) => i.want).reverse();
  app.innerHTML = `<div class="row sb"><h1>Хочу подивитися</h1><span class="mu">${want.length || ''}</span></div>
    ${want.length ? `<button class="btn p" id="roll">Обери за мене</button><div class="grid s">${want.slice(0, 6).map((m) => card(m, false)).join('')}</div>${want.length > 6 ? '<a class="link" href="#/list/want">Показати всі</a>' : ''}` : '<p class="note">Список порожній. Натисніть "Хочу подивитися" на картці фільму.</p>'}
    <h2>Мої списки</h2><div class="list">${db.lists.map((l) => `<a class="line" href="#/list/${esc(l.id)}"><span>${esc(l.name)}</span><small class="mu">${items((i) => i.lists?.includes(l.id)).length}</small></a>`).join('')}</div><button class="link" id="add">+ Новий список</button>${db.people?.length ? `<h2>Режисери й актори</h2><div class="list">${db.people.map((p) => `<a class="line" href="#/person/${Number(p.id)}"><span>${esc(p.name)}</span></a>`).join('')}</div>` : ''}`;
  $('#roll')?.addEventListener('click', () => { location.hash = href(want[Math.floor(Math.random() * want.length)]); });
  $('#add').onclick = () => nameDialog('Новий список', '', (n) => { addList(n); viewLists(); });
}
function viewList(id) {
  drawNav('lists');
  const l = id === 'want' ? { name: 'Хочу подивитися' } : db.lists.find((x) => x.id === id);
  if (!l) { app.innerHTML = backBtn + '<p class="note">Такого списку немає.</p>'; return; }
  const a = items((i) => (id === 'want' ? i.want : i.lists?.includes(id))).reverse();
  app.innerHTML = `${backBtn}<h1>${esc(l.name)}</h1>${a.length ? `<div class="grid">${a.map((m) => card(m)).join('')}</div>` : '<p class="note">У списку ще нічого немає.</p>'}${id === 'want' ? '' : '<div class="two"><button class="btn" id="ren">Перейменувати</button><button class="btn" id="del">Видалити список</button></div>'}`;
  badges();
  if (id === 'want') return;
  $('#ren').onclick = () => nameDialog('Перейменувати', l.name, (n) => { l.name = n; save(); viewList(id); });
  $('#del').onclick = () => ask(`<h2>Видалити "${esc(l.name)}"?</h2><p class="soft">Фільми, оцінки та щоденник залишаться.</p><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Видалити</button></div>`, () => {
    db.lists = db.lists.filter((x) => x.id !== id);
    for (const [k, i] of Object.entries(db.items)) { i.lists = (i.lists || []).filter((x) => x !== id); if (isEmpty(i)) delete db.items[k]; }
    save(); location.replace('#/lists');
  });
}

/* ---------- Налаштування ---------- */
function validBackup(d) {
  if (!d || d.v !== 1 || typeof d.items !== 'object' || !d.items || !Array.isArray(d.lists)) return null;
  const out = { v: 1, items: {}, lists: d.lists.filter((l) => l && l.id && l.name).map((l) => ({ id: String(l.id).replace(/[^\w]/g, ''), name: String(l.name).slice(0, 60) })),
    people: (Array.isArray(d.people) ? d.people : []).filter((p) => p && Number.isInteger(p.id)).map((p) => ({ id: p.id, name: String(p.name || '').slice(0, 100) })) };
  for (const i of Object.values(d.items)) {
    if (!i || !['movie', 'tv'].includes(i.type) || !Number.isInteger(i.id)) continue;
    const seen = {};
    for (const [s, e] of Object.entries(i.seen || {})) if (/^\d+$/.test(s) && Array.isArray(e)) seen[s] = e.filter(Number.isInteger);
    const o = {
      type: i.type, id: i.id, t: String(i.t || ''), en: String(i.en || ''), year: String(i.year || ''), poster: String(i.poster || ''), want: !!i.want,
      score: Number.isInteger(i.score) && i.score >= 1 && i.score <= 10 ? i.score : 0, date: /^\d{4}-\d\d-\d\d$/.test(i.date) ? i.date : '', lists: (Array.isArray(i.lists) ? i.lists : []).map((x) => String(x).replace(/[^\w]/g, '')), seen
    };
    if (Array.isArray(i.seasons)) o.seasons = i.seasons.filter((s) => Array.isArray(s) && s.every(Number.isInteger));
    out.items[keyOf(o)] = o;
  }
  return out;
}
function viewSettings(first = false) {
  drawNav('search');
  app.innerHTML = `${first ? '<h1>Вітаю в Кінощоденнику</h1><p class="soft">Щоб шукати фільми, потрібен безкоштовний ключ TMDB. Для оцінок IMDb потрібен ще ключ OMDb, його можна додати пізніше.</p>' : backBtn + '<h1>Налаштування</h1>'}
    <form id="kf" class="stack" style="gap:12px;max-width:560px"><label class="stack">Ключ TMDB<input type="password" name="tmdb" autocomplete="off" spellcheck="false" value="${esc(keys.tmdb)}"></label><p id="st-tmdb" class="mu" role="status"></p><a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">Отримати ключ TMDB</a>
    <label class="stack">Ключ OMDb<input type="password" name="omdb" autocomplete="off" spellcheck="false" value="${esc(keys.omdb)}"></label><p id="st-omdb" class="mu" role="status"></p><a href="https://www.omdbapi.com/apikey.aspx" target="_blank" rel="noopener">Отримати ключ OMDb</a>
    <button class="btn p">Зберегти ключі</button><p class="mu">Ключі зберігаються лише в цьому браузері й надсилаються тільки до TMDB та OMDb.</p></form>
    ${first ? '' : `<section id="drive" class="stack" style="gap:12px;max-width:560px"></section><h2>Перенесення</h2><a class="btn" style="max-width:560px" href="#/import">Перенести з Kinorium</a><h2>Копія у файл</h2><p class="mu">Оцінки зберігаються в цьому браузері. Якщо очистити його дані, вони зникнуть. Ключі до копії не потрапляють.</p>
    <div class="two" style="max-width:560px"><button class="btn" id="exp">Зберегти копію</button><button class="btn" id="imp">Відновити</button></div><input type="file" id="file" accept="application/json,.json" hidden>`}
    <h2>Про застосунок</h2><p class="mu">Дані та постери: TMDB. Оцінки IMDb: через OMDb. Де подивитися: JustWatch.<br><span lang="en">This product uses the TMDB API but is not endorsed or certified by TMDB.</span></p>`;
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
const fileName = () => {
  if (!drive.device) { drive.device = (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'phone' : 'computer') + '_' + rnd(4); saveDrive(); }
  return `kinoshchodennyk_${today().replace(/-/g, '')}_${drive.device}.json`;
};
async function callDrive(action, more = {}, to = drive) {
  let j;
  try {
    // Рядок у тілі надсилається як text/plain: так браузер не робить попереднього запиту, якого Apps Script не розуміє.
    const r = await fetch(to.url, { method: 'POST', body: JSON.stringify({ secret: to.secret, action, ...more }) });
    j = await r.json();
  } catch { throw new ApiError('Google Drive не відповів. Перевірте інтернет і що у скрипті вибрано доступ "Усі" (Anyone).'); }
  if (j.ok) return j;
  throw new ApiError(j.error === 'secret' ? 'Секретний код не збігається. Скопіюйте скрипт ще раз і розгорніть нову версію.' : 'Скрипт на Google Drive повернув помилку: ' + (j.detail || j.error));
}
const syncMail = (on = true) => callDrive('notify', on ? { on, tmdb: keys.tmdb, region, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, app: location.origin + location.pathname } : { on });
let backing = false;
async function backup(manual = false) {
  if (!drive.on || backing || !Object.keys(db.items).length || (!manual && drive.day === today())) return false;
  backing = true;
  try {
    const day = today();
    await callDrive('save', { name: fileName(), data: JSON.stringify(db) });
    drive.day = day; drive.time = Date.now(); drive.error = ''; return true;
  } catch (e) { if (!drive.error && !manual) toast('Копію на Google Drive не збережено. Подробиці в налаштуваннях.'); drive.error = e.message; return false; } finally { saveDrive(); backing = false; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') backup(); });

function confirmRestore(d) {
  ask(`<h2>Відновити копію?</h2><p class="soft">У копії: ${plural(Object.keys(d.items).length, 'запис', 'записи', 'записів')}. Зараз у щоденнику: ${Object.keys(db.items).length}. Поточні дані буде замінено.</p><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Замінити</button></div>`, () => { db = d; save(); toast('Копію відновлено'); });
}
const copy = async (t, ok) => { try { await navigator.clipboard.writeText(t); toast(ok); } catch { ask(`<h2>Скопіюйте текст</h2><textarea readonly rows="8" style="width:100%">${esc(t)}</textarea><button class="btn p">Готово</button>`, () => {}); } };

function drawDrive(note = '') {
  const box = $('#drive'); if (!box) return;
  if (!drive.on) {
    box.innerHTML = `<h2>Google Drive і нагадування</h2><p class="mu">Щоденна копія та листи про нові серії й цифрові релізи. Один раз налаштуйте свій скрипт Google. Зручніше робити це на комп'ютері.</p>
      <ol class="soft"><li>Скопіюйте скрипт кнопкою нижче.</li><li>Відкрийте <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">новий проєкт Apps Script</a>, замініть увесь текст на скопійований і збережіть.</li><li>Deploy, New deployment, тип Web app. Execute as: Me. Who has access: Anyone.</li><li>Підтвердьте доступ і скопіюйте адресу Web app, що закінчується на /exec.</li><li>Вставте її тут.</li></ol>
      <button class="btn" id="gs">Скопіювати скрипт</button><form id="df" class="stack" style="gap:12px"><label class="stack">Адреса скрипта або код підключення з іншого пристрою<input type="password" name="url" autocomplete="off" spellcheck="false" required></label><button class="btn p">Підключити</button></form><p id="dn" role="status" style="color:#FF9B8F">${esc(note)}</p>`;
    $('#gs').onclick = async () => {
      if (!drive.secret) { drive.secret = rnd(40); saveDrive(); }
      try { const r = await fetch('drive_backup.gs.txt'); const x = await fetch('news.js'); if (!r.ok || !x.ok) throw 0; const extra = await x.text(); copy((await r.text()).replace('__SECRET__', drive.secret) + '\n' + extra.replace("'use strict';\n", ''), 'Скрипт скопійовано'); } catch { toast('Не вдалося завантажити скрипт. Спробуйте ще раз.'); }
    };
    $('#df').onsubmit = async (e) => {
      e.preventDefault();
      const [url, code] = new FormData(e.target).get('url').trim().split('#'), secret = code || drive.secret, b = $('button', e.target);
      if (!DRIVE_URL.test(url)) return drawDrive('Адреса має починатися з https://script.google.com і закінчуватися на /exec.');
      if (!secret) return drawDrive('Спершу скопіюйте скрипт кнопкою вище: у ньому ваш секретний код.');
      b.disabled = true; b.textContent = 'Перевіряю...';
      try {
        const r = await callDrive('ping', {}, { url, secret });
        drive = { ...drive, url, secret, on: true, path: r.path, day: '', error: '' }; saveDrive();
        await backup(true); drawDrive(); toast('Google Drive підключено');
      } catch (err) { drawDrive(err.message); }
    };
    return;
  }
  box.innerHTML = `<h2>Щоденна копія на Google Drive</h2><p class="mu">${drive.time ? 'Остання копія: ' + esc(new Date(drive.time).toLocaleString('uk-UA', { dateStyle: 'long', timeStyle: 'short' })) : 'Копій ще не було: щоденник порожній.'}<br>Папка: ${esc(drive.path)}<br>Копія зберігається раз на день, коли ви відкриваєте застосунок.</p>${drive.error ? `<p style="color:#FF9B8F">${esc(drive.error)}</p>` : ''}
    <div class="two"><button class="btn" id="dnow">Зберегти зараз</button><button class="btn" id="dget">Відновити з Drive</button></div><button class="link" id="dcode">Скопіювати код для іншого пристрою</button><h2>Нагадування на пошту</h2><p class="mu">Щоранку скрипт перевіряє новинки за останньою копією та надсилає лист, якщо щось вийшло. Для цього ключ TMDB зберігається у вашому скрипті.</p><div class="two"><button class="btn${drive.mail ? '' : ' p'}" id="mon">${drive.mail ? 'Вимкнути листи' : 'Увімкнути листи'}</button><button class="btn" id="mtest"${drive.mail ? '' : ' disabled'}>Тестовий лист</button></div><button class="link" id="doff">Від'єднати Google Drive</button>`;
  $('#mon').onclick = async (e) => {
    e.target.disabled = true; const on = !drive.mail;
    try { if (on) await backup(true); await syncMail(on); drive.mail = on; saveDrive(); toast(on ? 'Листи ввімкнено' : 'Листи вимкнено'); } catch (x) { toast(x.message); }
    drawDrive();
  };
  $('#mtest').onclick = async (e) => { e.target.disabled = true; try { await callDrive('test'); toast('Лист надіслано на вашу пошту Google'); } catch (x) { toast(x.message); } if (e.target.isConnected) e.target.disabled = false; };
  $('#dnow').onclick = async (e) => {
    if (!Object.keys(db.items).length) return toast('Щоденник порожній, копіювати нічого');
    e.target.disabled = true; const ok = await backup(true); drawDrive(); if (ok) toast('Копію збережено');
  };
  $('#dget').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const { files } = await callDrive('list');
      if (!files.length) toast('На Drive ще немає копій');
      else ask(`<h2>Яку копію відновити?</h2><div class="list" style="max-height:50vh;overflow:auto">${files.map((f, n) => { const p = f.match(/_(\d{4})(\d\d)(\d\d)_(\w+?)_(\w{4})\.json$/); return `<label class="check"><input type="radio" name="f" value="${esc(f)}"${n ? '' : ' checked'}>${p[3]}.${p[2]}.${p[1]}, ${p[4] === 'phone' ? 'телефон' : 'комп\'ютер'} ${p[5]}</label>`; }).join('')}</div><div class="two"><button class="btn" type="button" data-cancel>Скасувати</button><button class="btn p">Далі</button></div>`, (fd) => {
        callDrive('get', { name: fd.get('f') }).then((r) => { const d = validBackup(JSON.parse(r.data)); if (!d) throw new ApiError('Копію пошкоджено'); confirmRestore(d); }).catch((x) => toast(x instanceof ApiError ? x.message : 'Копію пошкоджено'));
      });
    } catch (x) { toast(x.message); }
    if (e.target.isConnected) e.target.disabled = false;
  };
  $('#dcode').onclick = () => copy(drive.url + '#' + drive.secret, 'Код скопійовано. Не показуйте його нікому.');
  $('#doff').onclick = async () => { if (drive.mail) { try { await syncMail(false); } catch { return toast('Не вдалося вимкнути листи. Спробуйте ще раз.'); } drive.mail = false; } drive.on = false; saveDrive(); drawDrive(); toast('Щоденну копію вимкнено. Файли на Drive залишилися.'); };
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
  const [, a, b] = h.split('/');
  const id = /^\d+$/.test(b || '') ? b : '';
  if ((a === 'movie' || a === 'tv') && id) viewTitle(a, id, alive);
  else if (a === 'person' && id) viewPerson(id, alive);
  else if (a === 'diary') viewDiary();
  else if (a === 'series') viewSeries();
  else if (a === 'lists') viewLists();
  else if (a === 'list' && b) viewList(b);
  else if (a === 'settings') viewSettings();
  else if (a === 'news') viewNews(alive);
  else if (a === 'import') viewImport();
  else viewHome();
  const y = ['movie', 'tv', 'person'].includes(a) ? 0 : scrolls[h] || 0;
  scrollTo(0, y);
  if (y) setTimeout(() => { if (alive()) scrollTo(0, y); }, 60);
}
addEventListener('hashchange', () => { depth++; route(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-want]'), m = b && shown.get(b.dataset.want);
  if (!m) return;
  const { type, id, t, en, year, poster } = m;
  const on = !!update({ type, id, t, en, year, poster }, (x) => { x.want = !x.want; }).want;
  app.querySelectorAll(`[data-want="${b.dataset.want}"]`).forEach((x) => { x.setAttribute('aria-pressed', on); x.setAttribute('aria-label', wantLabel(on) + ': ' + t); });
  toast(on ? 'Додано в "Хочу подивитися"' : 'Прибрано з "Хочу подивитися"');
});
document.addEventListener('click', (e) => { if (e.target.closest('[data-back]')) { if (depth) history.back(); else location.replace('#/'); } });
// Інша вкладка змінила дані: беремо свіжу версію, щоб не затерти.
addEventListener('storage', (e) => { if (e.key === 'kino_data') { db = read('kino_data', db); route(); } });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
route();
backup();
refreshNews();
