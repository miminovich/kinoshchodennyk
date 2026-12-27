'use strict';
/* Перенесення з Kinorium: три файли CSV з резервної копії. Файли обробляються лише в браузері. */

function readTable(buf) {
  const b = new Uint8Array(buf);
  const text = new TextDecoder(b[0] === 0xFF && b[1] === 0xFE ? 'utf-16le' : b[0] === 0xFE && b[1] === 0xFF ? 'utf-16be' : 'utf-8').decode(buf);
  const rows = []; let row = [], cell = '', q = false;
  for (let n = 0; n < text.length; n++) {
    const c = text[n];
    if (q) { if (c !== '"') cell += c; else if (text[n + 1] === '"') { cell += '"'; n++; } else q = false; }
    else if (c === '"') q = true;
    else if (c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, k) => [h, r[k] || ''])));
}

const LIST_NAMES = { 'Favorite Movies': 'Улюблені фільми', 'Favorite TV Shows': 'Улюблені серіали' };
function gather(tables) {
  const all = new Map(), people = [], episodes = [];
  const entry = (r) => {
    const k = r.backup_id;
    if (!all.has(k)) {
      const ys = [r.Year, r['World premier date'], r['Digital premier date']].map((y) => parseInt(y, 10)).filter(Boolean);
      all.set(k, { title: r.Title, type: /Movie/.test(r.Type) ? 'movie' : 'tv', year: r.Year.slice(0, 4), years: ys, crew: `${r.Directors}, ${r.Actors}`.split(', ').map(plain).filter(Boolean), score: 0, date: '', want: false, lists: [], seen: {}, at: r.Date });
    }
    const e = all.get(k); if (r.Date > e.at) e.at = r.Date;
    return e;
  };
  for (const rows of tables) for (const r of rows) {
    if (r.Name && r.ListTitle) people.push(r.Name);
    else if (r.Type === 'Episode') episodes.push(r);
    else if (!r.Title) continue;
    else if (r.ListTitle === 'Watchlist') entry(r).want = true;
    else if (r.ListTitle) entry(r).lists.push(r.ListTitle);
    else { const e = entry(r); e.score = parseInt(r['My rating'], 10) || 0; e.date = r.Date.slice(0, 10); }
  }
  for (const r of episodes.sort((a, b) => a.Year.localeCompare(b.Year))) {
    const m = r.Title.match(/^(.*) \(S(\d+)E(\d+)(?: - .*)?\)$/); if (!m) continue;
    let e = [...all.values()].find((x) => x.type === 'tv' && x.title === m[1]);
    if (!e) e = entry({ ...r, backup_id: 'show:' + m[1], Title: m[1], Type: 'TV Show', 'World premier date': '', 'Digital premier date': '' });
    (e.seen[+m[2]] ||= []).push(+m[3]);
  }
  for (const e of all.values()) if (e.score || e.date) e.want = false;
  return { films: [...all.values()].sort((a, b) => a.at.localeCompare(b.at)), people: [...new Set(people)] };
}

const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, '');
async function match(f) {
  const yearKey = f.type === 'tv' ? 'first_air_date_year' : 'year', want = plain(f.title), found = new Map();
  const near = (r) => { const y = parseInt(r.release_date || r.first_air_date, 10); return y && f.years.length ? Math.min(...f.years.map((x) => Math.abs(x - y))) : 9; };
  const same = (r) => [r.title, r.name, r.original_title, r.original_name].some((x) => x && plain(x) === want);
  const find = async (query, extra = {}) => { for (const r of (await tmdb('/search/' + f.type, { query, language: 'en-US', include_adult: false, ...extra })).results || []) found.set(r.id, r); };
  // Скільки режисерів та акторів збігається: однакових назв багато, тому звіряємо завжди.
  const known = new Map();
  const common = async (r) => {
    if (!known.has(r.id)) {
      const c = await tmdb(`/${f.type}/${r.id}/${f.type === 'tv' ? 'aggregate_credits' : 'credits'}`, { language: 'en-US' });
      const who = new Set([...(c.cast || []), ...(c.crew || [])].map((p) => plain(p.name)));
      known.set(r.id, f.crew.filter((p) => who.has(p)).length);
    }
    return known.get(r.id);
  };
  const ranked = () => [...found.values()].sort((a, b) => near(a) - near(b) || same(b) - same(a) || b.popularity - a.popularity).slice(0, 6);
  const pick = async () => {
    let best = null, top = 0;
    for (const r of ranked()) {
      if (near(r) > 2) continue;
      const n = await common(r);
      if (n > top && (n >= 2 || same(r))) { top = n; best = r; }
    }
    return best;
  };
  const short = f.title.split(/:| or \(/)[0], tries = [[f.title, f.year ? { [yearKey]: f.year } : {}], [f.title]];
  if (short !== f.title) tries.push([short]);
  for (const t of tries) { await find(...t); const hit = await pick(); if (hit) return { hit }; }
  return { options: ranked() };
}
async function pool(list, size, job) { let n = 0; await Promise.all(Array.from({ length: size }, async () => { while (n < list.length) await job(list[n++]); })); }

function viewImport() {
  drawNav('search');
  app.innerHTML = `${backBtn}<h1>Перенесення з Kinorium</h1><p class="soft">Виберіть усі файли CSV з резервної копії Kinorium: votes, movie_list і person_list. Те, що вже є в щоденнику, не зміниться.</p>
    <label class="btn p" style="display:grid;place-items:center">Вибрати файли<input type="file" id="kin" multiple accept=".csv,text/csv,text/plain,text/tab-separated-values,application/vnd.ms-excel" style="position:absolute;opacity:0;width:1px;height:1px"></label><section id="rep" class="stack" style="gap:14px" aria-live="polite"></section>`;
  const rep = $('#rep');
  $('#kin').onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = ''; if (!files.length) return;
    let g;
    try { g = gather(await Promise.all(files.map(async (f) => readTable(await f.arrayBuffer())))); } catch { g = { films: [], people: [] }; }
    if (!g.films.length && !g.people.length) { rep.innerHTML = '<p class="note">Це не схоже на файли Kinorium. Потрібні CSV з резервної копії.</p>'; return; }
    let done = 0, broken = null;
    const step = () => { rep.innerHTML = `<p class="mu">Звіряю з TMDB: ${done} з ${g.films.length}</p><span class="bar"><i style="width:${Math.round(done / (g.films.length || 1) * 100)}%"></i></span>`; };
    step();
    await pool(g.films, 5, async (f) => {
      if (broken || !rep.isConnected) return;
      try { Object.assign(f, await match(f)); } catch (err) { broken = err; return; }
      done++; if (rep.isConnected) step();
    });
    if (!rep.isConnected) return;
    if (broken) { rep.innerHTML = fail(broken); return; }
    const ppl = [];
    for (const name of g.people) try {
      const p = (await tmdb('/search/person', { query: name, language: 'en-US' })).results.find((x) => plain(x.name) === plain(name)); if (p) ppl.push({ id: p.id, name: p.name });
    } catch { /* пропускаємо */ }
    report(rep, g.films, ppl);
  };
}

function report(rep, films, ppl) {
  const ok = films.filter((f) => f.hit), doubt = films.filter((f) => !f.hit), n = (a, t) => a.filter(t).length;
  const eps = ok.reduce((s, f) => s + Object.values(f.seen).flat().length, 0);
  rep.innerHTML = `<div class="note">Знайдено ${ok.length} з ${films.length}.<br>Оцінок: ${n(ok, (f) => f.score)}. Хочу подивитися: ${n(ok, (f) => f.want)}. Переглянутих серій: ${eps}. Людей: ${ppl.length}.</div>
    ${doubt.length ? `<h2>Перевірте самі: ${doubt.length}</h2>${doubt.map((f, k) => `<label class="stack"><span>${esc(f.title)} <span class="mu">(${esc(f.year)}${f.type === 'tv' ? ', серіал' : ''})</span></span><select data-k="${k}" style="max-width:100%"><option value="">Пропустити</option>${f.options.map((r) => { const m = norm(r, f.type); return `<option value="${Number(r.id)}">${esc(m.t)}${m.en ? ` (${esc(m.en)})` : ''}, ${esc(m.year || 'рік невідомий')}</option>`; }).join('')}</select></label>`).join('')}` : ''}
    <button class="btn p" id="go">Перенести</button>`;
  $('#go').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = 'Переношу...';
    rep.querySelectorAll('[data-k]').forEach((s) => { const f = doubt[+s.dataset.k]; if (s.value) f.hit = f.options.find((r) => r.id === +s.value); });
    const take = films.filter((f) => f.hit), noSeasons = [];
    await pool(take.filter((f) => f.type === 'tv'), 5, async (f) => {
      try { f.seasons = seasonsOf(await tmdb('/tv/' + f.hit.id, { language: 'en-US' })); } catch { noSeasons.push(f.title); }
    });
    for (const f of take) {
      const lists = f.lists.map((t) => {
        if (t === "Won't Watch") { if (!db.lists.some((l) => l.id === 'lno')) db.lists.push({ id: 'lno', name: 'Не цікавить', u: Date.now() }); return 'lno'; }
        const name = LIST_NAMES[t] || t; return db.lists.find((l) => l.name === name)?.id || addList(name);
      });
      const m = norm(f.hit, f.type); if (f.seasons) m.seasons = f.seasons;
      update(m, (x) => {
        x.score = x.score || f.score; if (!x.old) x.date = x.date || f.date;
        x.lists = [...new Set([...(x.lists || []), ...lists])];
        x.seen = { ...x.seen }; for (const [s, a] of Object.entries(f.seen)) x.seen[s] = [...new Set([...(x.seen[s] || []), ...a])].sort((a1, b1) => a1 - b1);
        x.want = !watched(x) && !Object.keys(f.seen).length && (x.want || f.want); if (x.want && !x.w) x.w = Date.parse(f.at.replace(' ', 'T')) || Date.now();
      });
    }
    db.people = db.people || []; for (const p of ppl) if (!db.people.some((x) => x.id === p.id)) db.people.push({ ...p, u: Date.now() });
    save();
    const skipped = films.filter((f) => !f.hit);
    rep.innerHTML = `<div class="note">Готово. Перенесено: ${take.length}.${skipped.length ? `<br>Пропущено: ${skipped.map((f) => esc(f.title)).join(', ')}.` : ''}${noSeasons.length ? `<br>Не завантажилися сезони: ${noSeasons.map(esc).join(', ')}. Відкрийте їхні картки.` : ''}</div><div class="two"><a class="btn" href="#/diary">Щоденник</a><a class="btn" href="#/lists">Списки</a></div>`;
    sync(); refreshNews(true);
  };
}
