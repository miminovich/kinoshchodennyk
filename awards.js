'use strict';
/* Нагороди. Оскар: oscars.json (github.com/DLu/oscar_data, BSD 2-Clause, див. oscars_license.txt). Фестивалі: festivals.json (списки призів з Вікіпедії). */
const OSCAR = [['pic', 'Найкращий фільм'], ['all', 'Усі фільми'], ['int', 'Міжнародний фільм'], ['dir', 'Режисер'], ['act', 'Актор'], ['acs', 'Акторка'], ['sac', 'Актор другого плану'], ['sas', 'Акторка другого плану'], ['ori', 'Оригінальний сценарій'], ['ada', 'Адаптований сценарій'], ['ani', 'Анімація'], ['doc', 'Документальний'], ['cin', 'Операторська робота'], ['mus', 'Музика']];
const FEST = { cannes: ['Канни', 'Золота пальмова гілка', 'Гран-прі'], venice: ['Венеція', 'Золотий лев', 'Гран-прі журі'], berlin: ['Берлін', 'Золотий ведмідь', 'Гран-прі журі'] };
const aw = { src: 'oscar', year: 0, cat: 'pic', ten: 0, prize: 0, fresh: false, ...read0('kino_awards') };
function read0(k) { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } }
const files = {};
async function dataOf(name) {
  if (files[name]) return files[name];
  let r; try { r = await fetch(name); } catch { /* нижче */ }
  if (!r?.ok) throw new ApiError('Не вдалося завантажити список нагород. Перевірте інтернет.');
  return (files[name] = await r.json());
}
let found = null; // "tt123" або "рік|назва" -> запис фільму в базі
const keepFound = (k, r, type) => { const m = norm(r, type); found[k] = { ...m, l: r.original_language || '' }; return m; };
function known(k) { found ??= read('kino_tt', {}); const c = found[k]; if (!c) return null; const { l, ...m } = c; if (l) langs.set(keyOf(m), l); return m; }
async function byImdb(tt) {
  const c = known(tt); if (c) return c;
  const d = await tmdb('/find/' + tt, { external_source: 'imdb_id', language: 'en-US' }), x = d.movie_results?.[0], y = d.tv_results?.[0];
  return x || y ? keepFound(tt, x || y, x ? 'movie' : 'tv') : null;
}
// У фестивальних списках немає номерів, тому шукаємо за назвою і роком та звіряємо режисера.
async function byName2([year, , en, own, who]) {
  const k = year + '|' + en, c = known(k); if (c) return c;
  const near = (r) => { const y = +(r.release_date || '').slice(0, 4); return y ? year - y : 99; }, tried = new Set();
  const same = (r) => [r.title, r.original_title].some((x) => x && [en, own].some((y) => y && plain(y) === plain(x)));
  for (const query of [en, own].filter(Boolean)) {
    const list = ((await tmdb('/search/movie', { query, language: 'en-US', include_adult: false })).results || []).filter((r) => near(r) >= -2 && near(r) <= 4 && !tried.has(r.id))
      .sort((a, b) => same(b) - same(a) || Math.abs(near(a)) - Math.abs(near(b)) || (b.popularity || 0) - (a.popularity || 0)).slice(0, 3);
    for (const r of list) {
      tried.add(r.id);
      const made = ((await tmdb(`/movie/${r.id}/credits`, { language: 'en-US' })).crew || []).filter((p) => p.job === 'Director').map((p) => p.name);
      if (who.some((w) => made.some((p) => likeness(w, p) >= 0.8 || likeness(p, w) >= 0.8))) return keepFound(k, r, 'movie');
    }
  }
  return null;
}
// Номінації одного року в категорії: фільм -> перемога, імена, кількість номінацій.
function oscarList(y, cat) {
  if (cat === 'all') return Object.entries(y.n).sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]).map(([tt, [n, w]]) => ({ tt, name: y.t[tt], w, note: `${plural(n, 'номінація', 'номінації', 'номінацій')}${w ? ', ' + plural(w, 'перемога', 'перемоги', 'перемог') : ''}` }));
  const by = new Map();
  for (const [tt, w, who] of y.c[cat] || []) { const o = by.get(tt) || { tt, name: y.t[tt], w: 0, who: [] }; if (w) o.w = 1; if (who) o.who.push(who); by.set(tt, o); }
  return [...by.values()].map((o) => ({ ...o, note: [o.w ? 'Переможець' : '', o.who.join('; ')].filter(Boolean).join(', ') }));
}
async function viewAwards(alive) {
  drawNav('awards');
  if (!keys.tmdb) return viewSettings(true);
  let run = 0;
  const chip = (attr, on, t) => `<button class="chip" ${attr} aria-pressed="${on}">${t}</button>`;
  const pickList = (id, label, all, on, text) => `<label class="reg">${text(on)} ▾<select id="${id}" aria-label="${label}">${all.map((x) => `<option value="${x}"${x === on ? ' selected' : ''}>${text(x)}</option>`).join('')}</select></label>`;
  const draw = async () => {
    const n = ++run, ok = () => alive() && n === run;
    let data; try { data = await dataOf(aw.src === 'oscar' ? 'oscars.json' : 'festivals.json'); } catch (e) { if (ok()) app.innerHTML = '<h1>Нагороди</h1>' + fail(e); return; }
    if (!ok()) return;
    let list, sub, when, first;
    if (aw.src === 'oscar') {
      const y = data.find((x) => x.y === aw.year) || data[0], cats = OSCAR.filter(([k]) => k === 'all' || y.c[k]);
      if (!cats.some(([k]) => k === aw.cat)) aw.cat = cats.some(([k]) => k === 'pic') ? 'pic' : 'all';
      list = oscarList(y, aw.cat).map((o) => ({ ...o, get: () => byImdb(o.tt) })); first = aw.cat === 'all' ? 'За номінаціями' : 'Переможці';
      when = pickList('when', 'Рік церемонії', data.map((x) => x.y), y.y, (x) => x); sub = cats.map(([k, t]) => chip(`data-cat="${k}"`, k === aw.cat, t)).join('');
    } else {
      const [, a, b] = FEST[aw.src], rows = data[aw.src], tens = [...new Set(rows.map((r) => Math.floor(r[0] / 10) * 10))];
      if (!tens.includes(aw.ten)) aw.ten = tens[0];
      list = rows.filter((r) => Math.floor(r[0] / 10) * 10 === aw.ten && (!aw.prize || r[1] === aw.prize)).map((r) => ({ name: r[2], w: r[1] === 1, note: (r[1] === 1 ? a : b) + ' ' + r[0], bare: true, k: r[0] + '|' + r[2], get: () => byName2(r) })); first = 'За роком';
      when = pickList('when', 'Десятиліття', tens, aw.ten, (x) => x + '-ті'); sub = [[0, 'Усі призи'], [1, a], [2, b]].map(([k, t]) => chip(`data-prize="${k}"`, k === aw.prize, t)).join('');
    }
    write('kino_awards', aw);
    const left = $('#subs')?.scrollLeft || 0;
    app.innerHTML = `<div class="row sb"><h1>Нагороди</h1>${when}</div>
      <div class="four">${chip('data-src="oscar"', aw.src === 'oscar', 'Оскар')}${Object.entries(FEST).map(([k, [t]]) => chip(`data-src="${k}"`, k === aw.src, t)).join('')}</div>
      <div class="slide" id="subs">${sub}</div><div id="agrid" class="stack" style="gap:14px"></div>`;
    $('#subs').scrollLeft = left;
    $('#when').onchange = (e) => { aw[aw.src === 'oscar' ? 'year' : 'ten'] = +e.target.value; draw(); };
    app.querySelectorAll('[data-src]').forEach((b) => { b.onclick = () => { aw.src = b.dataset.src; $('#subs').scrollLeft = 0; draw(); }; });
    app.querySelectorAll('[data-cat]').forEach((b) => { b.onclick = () => { aw.cat = b.dataset.cat; draw(); }; });
    app.querySelectorAll('[data-prize]').forEach((b) => { b.onclick = () => { aw.prize = +b.dataset.prize; draw(); }; });

    const seen = (m) => { const i = db.items[keyOf(m)]; return watched(i) || !!i?.drop; };
    let bad = null, done = 0;
    const grid = () => {
      if (!ok()) return;
      const all = list.filter((o) => o.m), films = all.filter((o) => !aw.fresh || !seen(o.m)), lost = done === list.length ? list.filter((o) => !o.m) : [];
      const cell = ({ m, w, note, bare }) => { const s = db.items[keyOf(m)]?.score; return card(m, true, false, [note, bare ? '' : m.year, s ? 'моя оцінка ' + s : seen(m) ? 'бачив' : ''].filter(Boolean).join(', '), w > 0); };
      $('#agrid').innerHTML = `<div class="row sb"><span class="mu">${done < list.length ? `Завантажую: ${done} з ${list.length}` : `Бачив ${all.filter((o) => seen(o.m)).length} з ${list.length}`}</span><span class="row"><button class="chip low" data-fresh aria-pressed="${aw.fresh}">Не бачив</button>${sorter('awards', first, ['imdb', 'mine', 'year', 'old', 'name'])}</span></div>
        ${films.length ? `<div class="grid">${inOrder('awards', films, (o) => o.m).map(cell).join('')}</div>` : done === list.length && !lost.length ? '<p class="note">Тут ви вже бачили все.</p>' : ''}${bad && lost.length ? fail(bad) : lost.length ? `<p class="mu">Немає в базі: ${lost.map((o) => esc(o.name)).join(', ')}</p>` : ''}`;
      $('[data-fresh]').onclick = () => { aw.fresh = !aw.fresh; write('kino_awards', aw); grid(); };
      badges(); if (done === list.length) wireSort('awards', films.map((o) => o.m), grid, ok);
    };
    // Те, що вже знаходили, показуємо одразу, решту дочитуємо.
    const load = async (o) => { try { if (ok()) o.m = await o.get(); } catch (e) { bad = e; } done++; };
    for (const o of list) o.m = known(o.tt || o.k);
    const rest = list.filter((o) => !o.m); done = list.length - rest.length; let shownAt = 0;
    grid();
    await pool(rest, 6, async (o) => { await load(o); if (ok() && done < list.length && Date.now() - shownAt > 700) { shownAt = Date.now(); grid(); } });
    if (!rest.length) return;
    found = Object.fromEntries(Object.entries(found || {}).slice(-1500)); write('kino_tt', found);
    grid();
  };
  await draw();
}
