'use strict';
/* Новинки: спільні правила для застосунку та для скрипта Google (кнопка копіювання додає цей файл до скрипта). */

// Що відстежуємо: серіали зі щоденника чи планів і фільми з "Хочу подивитися", крім списку "Не цікавить".
function trackedItems(data) {
  return Object.keys(data.items).map(function (k) { return data.items[k]; }).filter(function (i) {
    return (i.lists || []).indexOf('lno') < 0 && (i.type === 'tv' || i.want);
  });
}
function newsPath(i) { return i.type === 'tv' ? '/tv/' + i.id : '/movie/' + i.id + '/release_dates'; }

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
function newsText(n) { return n.type === 'tv' ? 'Сезон ' + n.s + ', серія ' + n.e : 'Цифровий реліз'; }
