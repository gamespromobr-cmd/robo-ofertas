// Analytics: cliques nos seus links curtos (/r/...), por oferta, grupo, loja, dia e hora,
// e o que foi publicado (fila + espelhamento) no período.
import crypto from 'node:crypto';
import { db } from './db.js';
import { getConfig } from './store.js';

db.exec(`CREATE TABLE IF NOT EXISTS link_groups (n INTEGER PRIMARY KEY AUTOINCREMENT, jid TEXT UNIQUE)`);
for (const [col, def] of [['target', 'TEXT'], ['ip', 'TEXT']]) {
  const cols = db.prepare('PRAGMA table_info(clicks)').all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE clicks ADD COLUMN ${col} ${def}`);
}
db.exec('CREATE INDEX IF NOT EXISTS clicks_code ON clicks(code)');

const groupNum = (jid) => {
  db.prepare('INSERT OR IGNORE INTO link_groups (jid) VALUES (?)').run(jid);
  return db.prepare('SELECT n FROM link_groups WHERE jid = ?').get(jid).n;
};

// Na hora de enviar, cada link curto seu ganha ?g=<n° do grupo>: assim o clique sabe de qual grupo veio
export function tagLinksForGroup(text, jid) {
  if (!text || !jid || !/@g\.us$/.test(jid)) return text;
  const cfg = getConfig();
  const bases = [cfg.profile?.shortBase, cfg.wordpress?.url && `${cfg.wordpress.url.replace(/\/$/, '')}/r`].filter(Boolean)
    .map((b) => b.replace(/^https?:\/\//, '').replace(/\/$/, ''));
  if (!bases.length) return text;
  let n = null;
  return String(text).replace(/https?:\/\/[^\s*_~)]+/g, (u) => {
    const bare = u.replace(/^https?:\/\//, '');
    if (!bases.some((b) => bare.startsWith(`${b}/`)) || /[?&]g=/.test(u) || /\/r\/grupos\b/.test(u)) return u;
    if (!/\/r\/[A-Za-z0-9_-]{3,16}$/.test(u)) return u;
    n = n ?? groupNum(jid);
    return `${u}?g=${n}`;
  });
}

// Acessos que não são pessoas: prévia de link do WhatsApp/Telegram/Facebook, robôs de busca etc.
const BOT_UA = /whatsapp|facebookexternalhit|facebot|telegrambot|twitterbot|slackbot|discordbot|bot\b|crawler|spider|preview|curl|wget|python|axios|node-fetch|headless/i;

export function recordClick(req, code) {
  const ua = String(req.get('user-agent') || '');
  if (!ua || BOT_UA.test(ua)) return false;
  const ip = crypto.createHash('sha1').update(`${req.ip}|${ua}`).digest('hex').slice(0, 16);
  // O mesmo aparelho clicando de novo no mesmo link em 30 s conta uma vez só
  if (db.prepare('SELECT 1 FROM clicks WHERE code = ? AND ip = ? AND at > ?').get(code, ip, Date.now() - 30000)) return false;
  const g = Number(req.query.g);
  const target = g ? db.prepare('SELECT jid FROM link_groups WHERE n = ?').get(g)?.jid || null : null;
  db.prepare('INSERT INTO clicks (code, at, target, ip) VALUES (?, ?, ?, ?)').run(code, Date.now(), target, ip);
  db.prepare('UPDATE short_links SET clicks = clicks + 1 WHERE code = ?').run(code);
  return true;
}

const DAY = 86400000;
const SP = 3 * 3600000; // Brasília (UTC-3)
const dayKey = (t) => new Date(t - SP).toISOString().slice(0, 10);

function range(q) {
  const from = q.from ? Date.parse(`${q.from}T00:00:00-03:00`) : Date.now() - 7 * DAY;
  const to = q.to ? Date.parse(`${q.to}T23:59:59.999-03:00`) : Date.now();
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error('período inválido');
  if (to - from > 367 * DAY) throw new Error('até 366 dias por consulta');
  return { from, to };
}
function days(from, to) {
  const out = [];
  for (let t = Date.parse(`${dayKey(from)}T12:00:00-03:00`); t <= to + DAY / 2; t += DAY) out.push(dayKey(t));
  return out.filter((d) => d <= dayKey(to));
}
const pct = (n, total) => (total ? Math.round((n / total) * 1000) / 10 : 0);

// Desempenho: cliques
export function performance(q = {}) {
  const { from, to } = range(q);
  const where = ['c.at BETWEEN ? AND ?'];
  const args = [from, to];
  if (q.store) { where.push('l.store = ?'); args.push(q.store); }
  if (q.target) { where.push(q.target === 'sem' ? 'c.target IS NULL' : 'c.target = ?'); if (q.target !== 'sem') args.push(q.target); }
  const W = where.join(' AND ');
  const rows = db.prepare(`SELECT c.at, c.target, c.code, l.store FROM clicks c LEFT JOIN short_links l ON l.code = c.code WHERE ${W}`).all(...args);
  const total = rows.length;
  const withGroup = rows.filter((r) => r.target).length;
  const dayList = days(from, to);
  const byDay = Object.fromEntries(dayList.map((d) => [d, { grupo: 0, sem: 0 }]));
  const byHour = Array.from({ length: 24 }, () => ({ grupo: 0, sem: 0 }));
  for (const r of rows) {
    const k = dayKey(r.at);
    if (byDay[k]) byDay[k][r.target ? 'grupo' : 'sem']++;
    byHour[new Date(r.at - SP).getUTCHours()][r.target ? 'grupo' : 'sem']++;
  }
  const top = db.prepare(`SELECT l.code, l.title, l.store, l.offer_id, l.url, o.image_url, o.image_path, o.price, COUNT(*) n
      FROM clicks c LEFT JOIN short_links l ON l.code = c.code LEFT JOIN offers o ON o.id = l.offer_id
      WHERE ${W} GROUP BY c.code ORDER BY n DESC LIMIT 50`).all(...args).map((r) => ({ ...r, share: pct(r.n, total) }));
  const groups = db.prepare(`SELECT c.target, COUNT(*) n FROM clicks c LEFT JOIN short_links l ON l.code = c.code WHERE ${W} GROUP BY c.target ORDER BY n DESC`)
    .all(...args).map((r) => ({ ...r, share: pct(r.n, total) }));
  const stores = db.prepare(`SELECT l.store, COUNT(*) n FROM clicks c LEFT JOIN short_links l ON l.code = c.code WHERE ${W} GROUP BY l.store ORDER BY n DESC`)
    .all(...args).map((r) => ({ ...r, share: pct(r.n, total) }));
  return {
    total, offers: db.prepare(`SELECT COUNT(DISTINCT c.code) n FROM clicks c LEFT JOIN short_links l ON l.code = c.code WHERE ${W}`).get(...args).n, groupsCount: groups.filter((g) => g.target).length, withGroup, withoutGroup: total - withGroup,
    perDay: dayList.length ? Math.round((total / dayList.length) * 10) / 10 : 0,
    byDay: dayList.map((d) => ({ d, ...byDay[d] })), byHour, top, groups, stores,
  };
}

// Ofertas publicadas (fila + espelhamento) no período
export function published(q = {}) {
  const { from, to } = range(q);
  const items = [];
  for (const r of db.prepare(`SELECT q.sent_at at, q.target_jid target, q.origin, o.store, o.price, o.source_name, o.source_jid
      FROM queue q LEFT JOIN offers o ON o.id = q.offer_id WHERE q.status = 'enviada' AND q.sent_at BETWEEN ? AND ?`).all(from, to)) {
    items.push({ at: r.at, store: r.store || 'outra', price: r.price, source: r.source_jid || '', sourceName: r.source_name || '', origin: r.origin?.startsWith('auto') ? 'Divulgador automático' : r.origin === 'manual' ? 'Publicado por você' : r.origin === 'garimpo' ? 'Garimpo' : 'Fila' });
  }
  let hasPosts = true;
  try { db.prepare('SELECT 1 FROM mirror_posts LIMIT 1').get(); } catch { hasPosts = false; }
  if (hasPosts) {
    for (const r of db.prepare("SELECT updated_at at, source, links, text FROM mirror_posts WHERE status = 'enviada' AND updated_at BETWEEN ? AND ?").all(from, to)) {
      const links = JSON.parse(r.links || '[]');
      const price = (String(r.text).match(/R\$\s?([\d.]+,\d{2})/) || [])[1];
      items.push({ at: r.at, store: links[0]?.store || 'outra', price: price ? Number(price.replace(/\./g, '').replace(',', '.')) : null, source: r.source, origin: 'Espelhamento', mirror: true });
    }
  }
  const f = items.filter((i) => (!q.store || i.store === q.store) && (!q.source || i.source === q.source) && (!q.origin || i.origin === q.origin));
  const dayList = days(from, to);
  const byDay = Object.fromEntries(dayList.map((d) => [d, 0]));
  for (const i of f) { const k = dayKey(i.at); if (k in byDay) byDay[k]++; }
  const group = (key) => {
    const m = new Map();
    for (const i of f) {
      const k = i[key] || '';
      const e = m.get(k) || { key: k, n: 0, sum: 0, priced: 0 };
      e.n++;
      if (i.price > 0) { e.sum += i.price; e.priced++; }
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.n - a.n).map((e) => ({ key: e.key, n: e.n, share: pct(e.n, f.length), avg: e.priced ? Math.round((e.sum / e.priced) * 100) / 100 : null }));
  };
  const prices = f.map((i) => i.price).filter((p) => p > 0).sort((a, b) => a - b);
  return {
    total: f.length, perDay: dayList.length ? Math.round((f.length / dayList.length) * 10) / 10 : 0,
    storesCount: new Set(f.map((i) => i.store)).size,
    avg: prices.length ? Math.round((prices.reduce((a, b) => a + b, 0) / prices.length) * 100) / 100 : null,
    median: prices.length ? prices[Math.floor(prices.length / 2)] : null, min: prices[0] ?? null, max: prices[prices.length - 1] ?? null,
    byDay: dayList.map((d) => ({ d, n: byDay[d] })), stores: group('store'), origins: group('origin'), sources: group('source'),
    mirrored: f.filter((i) => i.mirror).length,
  };
}

// Espelhamentos: o que chegou dos grupos de origem e o que foi para os seus grupos
export function mirroring(q = {}) {
  const { from, to } = range(q);
  let rows = [];
  try { rows = db.prepare('SELECT at, updated_at, source, status, links, targets FROM mirror_posts WHERE at BETWEEN ? AND ?').all(from, to); } catch { rows = []; }
  const f = rows.map((r) => ({ ...r, store: JSON.parse(r.links || '[]')[0]?.store || '', targets: JSON.parse(r.targets || '[]') }))
    .filter((r) => (!q.store || r.store === q.store) && (!q.source || r.source === q.source));
  const sent = f.filter((r) => r.status === 'enviada');
  const dayList = days(from, to);
  const byDay = Object.fromEntries(dayList.map((d) => [d, { chegaram: 0, enviadas: 0 }]));
  for (const r of f) { const k = dayKey(r.at); if (byDay[k]) { byDay[k].chegaram++; if (r.status === 'enviada') byDay[k].enviadas++; } }
  const by = (key) => {
    const m = new Map();
    for (const r of f) {
      const k = r[key] || '';
      const e = m.get(k) || { key: k, n: 0, sent: 0 };
      e.n++;
      if (r.status === 'enviada') e.sent++;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.sent - a.sent || b.n - a.n).map((e) => ({ ...e, rate: pct(e.sent, e.n), share: pct(e.sent, sent.length) }));
  };
  const targets = new Map();
  for (const r of sent) for (const t of r.targets) targets.set(t, (targets.get(t) || 0) + 1);
  return {
    received: f.length, sent: sent.length, rate: pct(sent.length, f.length), perDay: dayList.length ? Math.round((sent.length / dayList.length) * 10) / 10 : 0,
    waiting: f.filter((r) => r.status === 'aguardando').length,
    byDay: dayList.map((d) => ({ d, ...byDay[d] })), stores: by('store').filter((s) => s.key), sources: by('source'),
    targets: [...targets.entries()].sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ key, n, share: pct(n, sent.length) })),
  };
}
