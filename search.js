'use strict';
/* Пошук трьома мовами (англійська, українська, російська) і з помилками в написанні. */
const LATIN = { а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', є: 'ye', ё: 'e', ж: 'zh', з: 'z', и: 'i', і: 'i', ї: 'yi', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const SIMPLE = { ...LATIN, є: 'e', ї: 'i', й: 'i', х: 'h', ю: 'u', я: 'a' };
const cyr = (s) => /[а-яёіїєґ]/i.test(s);
const toLatin = (s, map) => s.toLowerCase().replace(/[а-яёіїєґ]/g, (c) => map[c] ?? c);
// Спільний вигляд для порівняння: "Kaurismäki", "Каурисмяки" і "Каурісмякі" мають збігтися.
const sound = (s) => toLatin(s.toLowerCase().normalize('NFC'), SIMPLE).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’`ʼ]/g, '')
  .replace(/sch/g, 'sh').replace(/ph/g, 'f').replace(/kh/g, 'h').replace(/ck/g, 'k').replace(/c(?!h)/g, 'k').replace(/w/g, 'v').replace(/y/g, 'i').replace(/(.)\1+/g, '$1').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// Кількість помилок: зайва, пропущена, інша літера або дві переставлені.
function typos(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
// Схожість від 0 до 1. Останнє слово запиту може бути недописане.
function likeness(query, name) {
  const q = sound(query), n = sound(name);
  if (!q.length || !n.length) return 0;
  const one = (a, b) => 1 - typos(a, b) / Math.max(a.length, b.length);
  const s = q.map((w, i) => Math.max(...n.map((x) => Math.max(one(w, x), i === q.length - 1 && w.length > 1 && x.length > w.length ? one(w, x.slice(0, w.length)) - 0.05 : 0))));
  return s.reduce((a, b) => a + b, 0) / s.length;
}
function spellings(text) {
  const out = new Set();
  if (cyr(text)) { out.add(toLatin(text, SIMPLE)); out.add(toLatin(text, LATIN)); }
  const words = text.split(/\s+/);
  words.forEach((w, k) => { if (w.length > 4) for (let i = 0; i < w.length - 1; i++) if (w[i] !== w[i + 1]) {
    const v = words.map((x, n) => (n === k ? w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2) : x)).join(' ').toLowerCase();
    out.add(v); if (cyr(v)) out.add(toLatin(v, SIMPLE));
  } });
  out.delete(text.toLowerCase());
  return [...out].slice(0, 24);
}
const idOf = (r) => (r.media_type || '') + ':' + r.id;
// Назва в картці завжди оригінальна з англійською, тож знайдене іншою мовою дочитуємо англійською.
const inEnglish = (list) => Promise.all(list.map(async (r) => {
  if (r.media_type === 'person') return r;
  try { return { ...await tmdb(`/${r.media_type}/${r.id}`, { language: 'en-US' }), media_type: r.media_type }; } catch { return r; }
}));
async function searchAll(text) {
  const ask1 = (language) => tmdb('/search/multi', { query: text, language, include_adult: false }).then((r) => r.results || []);
  const [en, ...more] = await Promise.all([ask1('en-US'), ...(cyr(text) ? ['uk-UA', 'ru-RU'].map((l) => ask1(l).catch(() => [])) : [])]);
  const has = new Set(en.map(idOf)), extra = more.flat().filter((r) => !has.has(idOf(r)) && has.add(idOf(r)));
  return [...en, ...await inEnglish(extra.slice(0, 12))];
}
async function searchNear(text) {
  if (text.length < 4) return [];
  const lang = !cyr(text) ? 'en-US' : /[іїєґ]/i.test(text) ? 'uk-UA' : 'ru-RU', get = (path, p) => tmdb(path, { include_adult: false, language: lang, ...p }).then((r) => r.results || []).catch(() => []);
  const words = [...new Set(toLatin(text, SIMPLE).split(/\s+/).filter((w) => w.length > 2))];
  const lists = await Promise.all([...spellings(text).map((query) => get('/search/multi', { query })),
    ...words.slice(0, 3).flatMap((query) => [1, 2, 3].map((page) => get('/search/person', { query, page }).then((a) => a.map((r) => ({ ...r, media_type: 'person' })))))]);
  const best = new Map();
  for (const r of lists.flat()) {
    const score = Math.max(...[r.name, r.title, r.original_name, r.original_title].filter(Boolean).map((x) => likeness(text, x)));
    if (score >= 0.7 && !best.has(idOf(r))) best.set(idOf(r), { r, score });
  }
  return inEnglish([...best.values()].sort((a, b) => b.score - a.score || (b.r.popularity || 0) - (a.r.popularity || 0)).slice(0, 12).map((x) => x.r));
}
if (typeof module === 'object') module.exports = { likeness, spellings, sound };
