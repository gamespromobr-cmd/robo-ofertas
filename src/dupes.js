// Ofertas duplicadas: registro do que já foi para cada grupo e a "disputa" quando o mesmo produto chega de novo.
// Regra: a primeira que chega sai. A que chega depois (mesmo da fonte prioritária) NÃO sai sozinha:
// fica em Ofertas Duplicadas para você mandar pra fila ou descartar. Sem decisão, expira sozinha.
import { db } from './db.js';
import { getConfig } from './store.js';

db.exec(`
CREATE TABLE IF NOT EXISTS sent_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, target_jid TEXT NOT NULL,
  product_key TEXT, title_key TEXT, via TEXT, source TEXT, source_name TEXT, preview TEXT, price REAL
);
CREATE INDEX IF NOT EXISTS sp_key ON sent_products(target_jid, product_key, at);
CREATE INDEX IF NOT EXISTS sp_title ON sent_products(target_jid, title_key, at);
CREATE TABLE IF NOT EXISTS disputes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pendente',
  kind TEXT DEFAULT 'espelhamento', mirror_id TEXT, source TEXT, source_name TEXT, text TEXT, preview TEXT,
  title TEXT, price REAL, product_keys TEXT, matches TEXT, targets TEXT, decided_at INTEGER, note TEXT
);
CREATE INDEX IF NOT EXISTS disputes_status ON disputes(status, created_at);
`);
// Duplicada que você liberou e ficou esperando a foto: continua liberada quando a foto chega
try { db.exec('ALTER TABLE mirror_waiting ADD COLUMN force INTEGER DEFAULT 0'); } catch { /* já existe */ }

export const DUPES_DEFAULT = { enabled: true, hours: 12, prioritySources: [] };
export function dupesConfig(cfg = getConfig()) {
  return { ...DUPES_DEFAULT, ...(cfg.duplicates || {}) };
}
const windowMs = (cfg) => Math.max(1, Number(dupesConfig(cfg).hours) || 12) * 3600000;

// "Controle DualSense - Remix Green (Shopee)" → "controledualsenseremixgreen"
export function titleKey(title) {
  return String(title || '').replace(/[*_~`]/g, '').toLowerCase().replace(/\([^)]*\)\s*$/, '')
    .normalize('NFD').replace(/[^a-z0-9]/g, '').slice(0, 80);
}

// Só chave de produto de verdade: página de cupom, link genérico ou sem código do produto não conta
export function realKey(k) {
  if (!k || /https?:|\/m\/|cupom|coupon|voucher/i.test(k)) return false;
  if (/^(shopee|ml|amazon|aliexpress):/.test(k) && k.includes('/')) return false;
  return true;
}

// Mesmo produto escrito de dois jeitos: Shopee "loja.item" (espelhamento) x "item" (Feed)
export function normKey(k) {
  const m = /^shopee:\d+\.(\d+)$/.exec(k || '');
  return m ? `shopee:${m[1]}` : k;
}
// Preço pode vir como número ou como { price, oldPrice } (parsePrice)
export const priceNum = (p) => { const n = Number(p && typeof p === 'object' ? p.price : p); return Number.isFinite(n) && n > 0 ? n : null; };
const cleanKeys = (keys) => [...new Set((keys || []).filter(realKey).map(normKey))];

export function isPriority(source, cfg = getConfig()) {
  return !!source && (dupesConfig(cfg).prioritySources || []).includes(source);
}

// Anota o que foi para o grupo (espelhamento, fila, publicação manual)
export function recordSent({ target, productKeys = [], title, via, source, sourceName, preview, price }) {
  const tk = titleKey(title);
  const keys = cleanKeys(productKeys);
  const ins = db.prepare(`INSERT INTO sent_products (at, target_jid, product_key, title_key, via, source, source_name, preview, price)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const now = Date.now();
  if (!keys.length && tk.length >= 12) ins.run(now, target, null, tk, via || null, source || null, sourceName || null, (preview || '').slice(0, 600), priceNum(price));
  for (const k of keys) ins.run(now, target, k, tk.length >= 12 ? tk : null, via || null, source || null, sourceName || null, (preview || '').slice(0, 600), priceNum(price));
}

// O que já foi para esse grupo, dentro da janela, com o mesmo produto (ou o mesmo título)
export function findSent(target, productKeys = [], title, cfg = getConfig()) {
  const since = Date.now() - windowMs(cfg);
  const out = new Map();
  const keys = cleanKeys(productKeys);
  for (const k of keys) {
    const r = db.prepare('SELECT * FROM sent_products WHERE target_jid = ? AND product_key = ? AND at > ? ORDER BY at LIMIT 1').get(target, k, since);
    if (r) out.set(r.id, { ...r, matchedBy: 'produto' });
  }
  const tk = titleKey(title);
  // Pelo título só quando não deu para saber o produto (senão variações com o mesmo título viram "duplicada")
  if (!keys.length && tk.length >= 12) {
    const r = db.prepare('SELECT * FROM sent_products WHERE target_jid = ? AND title_key = ? AND at > ? ORDER BY at LIMIT 1').get(target, tk, since);
    if (r) out.set(r.id, { ...r, matchedBy: 'título' });
  }
  return [...out.values()];
}

export function createDispute(d) {
  // A mesma mensagem já está esperando decisão? Não abre outra
  const same = db.prepare("SELECT id FROM disputes WHERE status = 'pendente' AND text = ? AND COALESCE(source,'') = ?").get(d.text, d.source || '');
  if (same) return same.id;
  return db.prepare(`INSERT INTO disputes (created_at, kind, mirror_id, source, source_name, text, preview, title, price, product_keys, matches, targets)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(Date.now(), d.kind || 'espelhamento', d.mirrorId != null ? String(d.mirrorId) : null,
    d.source || null, d.sourceName || null, d.text, (d.preview || '').slice(0, 1500), d.title || null, priceNum(d.price),
    JSON.stringify(d.productKeys || []), JSON.stringify(d.matches || []), JSON.stringify(d.targets || [])).lastInsertRowid;
}

export function expireDisputes(cfg = getConfig()) {
  const now = Date.now();
  const r = db.prepare("UPDATE disputes SET status = 'expirada', decided_at = ? WHERE status = 'pendente' AND created_at < ?").run(now, now - windowMs(cfg));
  db.prepare("DELETE FROM disputes WHERE status != 'pendente' AND created_at < ?").run(now - 7 * 86400000);
  db.prepare('DELETE FROM sent_products WHERE at < ?').run(now - 3 * 86400000);
  return r.changes;
}

export function pendingDisputes() {
  return db.prepare("SELECT COUNT(*) n FROM disputes WHERE status = 'pendente'").get().n;
}

const photoFor = (keys) => {
  for (const k of keys) {
    const r = db.prepare("SELECT image_url FROM offers WHERE product_key = ? AND image_url IS NOT NULL AND image_url != '' ORDER BY created_at DESC LIMIT 1").get(k);
    if (r) return r.image_url;
  }
  return null;
};

export function listDisputes(status = 'pendente', cfg = getConfig()) {
  const rows = status
    ? db.prepare('SELECT * FROM disputes WHERE status = ? ORDER BY created_at DESC LIMIT 200').all(status)
    : db.prepare('SELECT * FROM disputes ORDER BY created_at DESC LIMIT 200').all();
  const exp = windowMs(cfg);
  return rows.map((d) => {
    const keys = JSON.parse(d.product_keys || '[]');
    return {
      ...d, product_keys: keys, matches: JSON.parse(d.matches || '[]'), targets: JSON.parse(d.targets || '[]'),
      priority: isPriority(d.source, cfg), expires_at: d.created_at + exp, image_url: photoFor(cleanKeys(keys)),
    };
  });
}

export function markDecided(id, status, note) {
  return db.prepare("UPDATE disputes SET status = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pendente'").run(status, Date.now(), note || null, id).changes;
}

export function getDispute(id) {
  return db.prepare('SELECT * FROM disputes WHERE id = ?').get(id);
}

setInterval(() => { try { expireDisputes(); } catch (e) { console.error('[duplicadas]', e.message); } }, 10 * 60000).unref();
