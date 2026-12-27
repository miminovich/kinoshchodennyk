'use strict';
/* Новинки: спільні правила для застосунку та для скрипта Google (кнопка копіювання додає цей файл до скрипта). */

// Що відстежуємо: вибраних режисерів та акторів, серіали зі щоденника чи планів і фільми з "Хочу подивитися", крім списку "Не цікавить".
function trackedItems(data) {
  return Object.keys(data.items).map(function (k) { return data.items[k]; }).filter(function (i) {
    return (i.lists || []).indexOf('lno') < 0 && !i.mute && !i.drop && (i.type === 'tv' || i.want);
  }).concat((data.people || []).map(function (p) { return { type: 'person', id: p.id, t: p.name }; }));
}
function newsPath(i) { return i.type === 'person' ? '/person/' + i.id + '/movie_credits' : i.type === 'tv' ? '/tv/' + i.id : '/movie/' + i.id + '/release_dates'; }

// Дата цифрового релізу (тип 4): спершу ваша країна, інакше найраніша у світі.
function digitalDate(results, region) {
  let own = '', any = '';
  (results || []).forEach(function (c) {
    (c.release_dates || []).forEach(function (r) {
      const d = String(r.release_date || '').slice(0, 10);
      if (r.type !== 4 || !d) return;
      if (!any || d < any) any = d;
      if (c.iso_3166_1 === region && (!own || d < own)) own = d;
    });
  });
  return own || any;
}

function newsFor(i, d, region) {
  if (i.type === 'person') {
    const from = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10), seen = {};
    const made = (d.crew || []).filter(function (c) { return c.job === 'Director'; });
    return (made.length ? made : (d.cast || []).filter(function (c) { return c.order < 5; })).filter(function (c) {
      if (!c.release_date || c.release_date < from || seen[c.id]) return false;
      return seen[c.id] = true;
    }).map(function (c) {
      const t = c.original_title || c.title;
      return { key: 'new:' + c.id, type: 'movie', id: c.id, date: c.release_date, by: i.t, m: { type: 'movie', id: c.id, t: t, en: c.original_language !== 'en' && c.title !== t ? c.title : '', year: c.release_date.slice(0, 4), poster: c.poster_path || '' } };
    });
  }
  if (i.type === 'movie') {
    const date = digitalDate(d.results, region);
    return date ? [{ key: 'movie:' + i.id + ':digital', type: 'movie', id: i.id, date: date }] : [];
  }
  const out = [];
  [d.last_episode_to_air, d.next_episode_to_air].forEach(function (e) {
    if (!e || !e.air_date || !e.season_number) return;
    if (((i.seen || {})[e.season_number] || []).indexOf(e.episode_number) >= 0) return;
    const key = 'tv:' + i.id + ':' + e.air_date;
    if (!out.some(function (x) { return x.key === key; })) out.push({ key: key, type: 'tv', id: i.id, date: e.air_date, s: e.season_number, e: e.episode_number });
  });
  return out;
}
function newsText(n) { return n.by ? 'Новий фільм: ' + n.by : n.type === 'tv' ? 'Сезон ' + n.s + ', серія ' + n.e : 'Цифровий реліз'; }

// Об'єднує дані двох пристроїв: для кожного запису перемагає новіша зміна, видалене не повертається.
function mergeData(a, b) {
  const gone = {}, old = Date.now() - 400 * 864e5;
  [a.gone, b.gone].forEach(function (g) { Object.keys(g || {}).forEach(function (k) { if (g[k] > old) gone[k] = Math.max(gone[k] || 0, g[k]); }); });
  const alive = function (k, x) { return !(gone[k] > (x.u || 0)); };
  const items = {};
  Object.keys(a.items).concat(Object.keys(b.items)).forEach(function (k) {
    if (items[k]) return;
    const x = a.items[k], y = b.items[k], w = !x ? y : !y ? x : (y.u || 0) > (x.u || 0) ? y : x;
    if (alive(k, w)) items[k] = w;
  });
  const join = function (name, p, q) {
    const by = {}, order = [];
    (p || []).concat(q || []).forEach(function (x) { if (!by[x.id]) { order.push(x.id); by[x.id] = x; } else if ((x.u || 0) > (by[x.id].u || 0)) by[x.id] = x; });
    return order.map(function (id) { return by[id]; }).filter(function (x) { return alive(name + ':' + x.id, x); });
  };
  const lists = join('list', a.lists, b.lists), ids = lists.map(function (l) { return l.id; });
  Object.keys(items).forEach(function (k) { const l = items[k].lists || []; if (l.some(function (x) { return ids.indexOf(x) < 0; })) items[k].lists = l.filter(function (x) { return ids.indexOf(x) >= 0; }); });
  const out = { v: 1, items: items, lists: lists, people: join('person', a.people, b.people), gone: gone };
  const prefs = !a.prefs ? b.prefs : !b.prefs ? a.prefs : (b.prefs.u || 0) > (a.prefs.u || 0) ? b.prefs : a.prefs;
  if (prefs) out.prefs = prefs;
  return out;
}
