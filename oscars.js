'use strict';
/* Номінанти на Оскар. Дані: oscars.json (github.com/DLu/oscar_data, ліцензія BSD 2-Clause, див. oscars_license.txt). */
const OSCAR = [['pic', 'Найкращий фільм'], ['all', 'Усі фільми'], ['int', 'Міжнародний фільм'], ['dir', 'Режисер'], ['act', 'Актор'], ['acs', 'Акторка'], ['sac', 'Актор другого плану'], ['sas', 'Акторка другого плану'], ['ori', 'Оригінальний сценарій'], ['ada', 'Адаптований сценарій'], ['ani', 'Анімація'], ['doc', 'Документальний'], ['cin', 'Операторська робота'], ['mus', 'Музика']];
const osc = { open: false, year: 0, cat: 'pic', fresh: false };
let oscarData = null;
let byImdb = null; // "tt123" -> запис фільму в базі
async function oscarYears() {
  if (oscarData) return oscarData;
  const r = await fetch('oscars.json'); if (!r.ok) throw new ApiError('Не вдалося завантажити список номінантів.');
  return (oscarData = await r.json());
}
async function filmOf(tt) {
  byImdb ??= read('kino_tt', {});
  if (byImdb[tt]) { const { l, ...m } = byImdb[tt]; if (l) langs.set(keyOf(m), l); return m; }
  const d = await tmdb('/find/' + tt, { external_source: 'imdb_id', language: 'en-US' });
  const x = d.movie_results?.[0], y = d.tv_results?.[0]; if (!x && !y) return null;
  const m = norm(x || y, x ? 'movie' : 'tv'); byImdb[tt] = { ...m, l: (x || y).original_language || '' };
  return m;
}
// Номінації одного року в категорії: фільм -> перемога, імена, кількість номінацій.
function oscarList(y, cat) {
  if (cat === 'all') return Object.entries(y.n).sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]).map(([tt, [n, w]]) => ({ tt, w, note: `${plural(n, 'номінація', 'номінації', 'номінацій')}${w ? ', ' + plural(w, 'перемога', 'перемоги', 'перемог') : ''}` }));
  const by = new Map();
  for (const [tt, w, who] of y.c[cat] || []) { const o = by.get(tt) || { tt, w: 0, who: [] }; if (w) o.w = 1; if (who) o.who.push(who); by.set(tt, o); }
  return [...by.values()].map((o) => ({ ...o, note: o.who.join('; ') }));
}
async function drawOscars(box, alive) {
  let run = 0;
  box.innerHTML = '<p class="mu">Завантажую...</p>';
  let years; try { years = await oscarYears(); } catch (e) { if (alive()) box.innerHTML = fail(e); return; }
  if (!alive()) return;
  if (!osc.year) osc.year = years[0].y;
  const draw = async () => {
    const n = ++run, ok = () => alive() && n === run, y = years.find((x) => x.y === osc.year) || years[0], cats = OSCAR.filter(([k]) => k === 'all' || y.c[k]);
    if (!cats.some(([k]) => k === osc.cat)) osc.cat = cats.some(([k]) => k === 'pic') ? 'pic' : 'all';
    const list = oscarList(y, osc.cat), left = $('.slide', box)?.scrollLeft || 0;
    box.innerHTML = `<div class="row"><label class="reg">Оскар ${y.y} ▾<select id="oy" aria-label="Рік церемонії">${years.map((x) => `<option value="${x.y}"${x === y ? ' selected' : ''}>${x.y}</option>`).join('')}</select></label><button class="chip" data-fresh aria-pressed="${osc.fresh}">Не бачив</button></div>
      <div class="slide">${cats.map(([k, t]) => `<button class="chip" data-cat="${k}" aria-pressed="${k === osc.cat}">${t}</button>`).join('')}</div><div id="ogrid" class="stack" style="gap:14px"><p class="mu">Завантажую фільми...</p></div>`;
    $('.slide', box).scrollLeft = left;
    $('#oy').onchange = (e) => { osc.year = +e.target.value; draw(); };
    $('[data-fresh]', box).onclick = () => { osc.fresh = !osc.fresh; draw(); };
    box.querySelectorAll('[data-cat]').forEach((b) => { b.onclick = () => { osc.cat = b.dataset.cat; draw(); }; });
    let bad = null; const got = new Map();
    await pool(list, 6, async (o) => { try { if (ok()) got.set(o.tt, await filmOf(o.tt)); } catch (e) { bad = e; } });
    if (!ok()) return;
    byImdb = Object.fromEntries(Object.entries(byImdb || {}).slice(-1200)); write('kino_tt', byImdb);
    if (bad && !got.size) { $('#ogrid').innerHTML = fail(bad); return; }
    const seen = (m) => { const i = db.items[keyOf(m)]; return watched(i) || !!i?.drop; };
    const have = list.filter((o) => got.get(o.tt)).map((o) => ({ ...o, m: got.get(o.tt) })), films = have.filter((o) => !osc.fresh || !seen(o.m)), lost = list.filter((o) => !got.get(o.tt)).map((o) => y.t[o.tt]);
    const grid = () => {
      if (!ok()) return;
      const cell = ({ m, w, note }) => { const s = db.items[keyOf(m)]?.score; return card(m, true, false, [osc.cat !== 'all' && w ? 'Переможець' : '', note, m.year, s ? 'моя оцінка ' + s : seen(m) ? 'бачив' : ''].filter(Boolean).join(', '), w > 0); };
      $('#ogrid').innerHTML = `<div class="row sb"><span class="mu">${plural(films.length, 'фільм', 'фільми', 'фільмів')}, бачив ${have.filter((o) => seen(o.m)).length}</span>${sorter('oscar', osc.cat === 'all' ? 'За номінаціями' : 'Переможці', ['imdb', 'mine', 'name'])}</div>
        ${films.length ? `<div class="grid">${inOrder('oscar', films, (o) => o.m).map(cell).join('')}</div>` : '<p class="note">Ви вже бачили всі фільми з цієї категорії.</p>'}${lost.length ? `<p class="mu">Немає в базі: ${lost.map(esc).join(', ')}</p>` : ''}`;
      badges(box); wireSort('oscar', films.map((o) => o.m), grid, ok);
    };
    grid();
  };
  draw();
}
