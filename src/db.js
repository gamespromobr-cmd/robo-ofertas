// Banco de dados SQLite (um arquivo em data/robo.db). Guarda feed, histórico de preço, fila, links, cupons e templates.
import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { DATA_DIR } from './store.js';

fs.mkdirSync(path.join(DATA_DIR, 'images'), { recursive: true });
export const IMAGES_DIR = path.join(DATA_DIR, 'images');

export const db = new Database(process.env.DB_FILE || path.join(DATA_DIR, 'robo.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  source TEXT NOT NULL,            -- grupo | manual | shopee | busca
  source_jid TEXT, source_name TEXT,
  raw_text TEXT,
  title TEXT, store TEXT, category TEXT, is_games INTEGER DEFAULT 0,
  price REAL, old_price REAL, discount INTEGER,
  coupon TEXT, installments TEXT, free_shipping INTEGER DEFAULT 0,
  image_path TEXT, image_url TEXT,
  original_url TEXT, product_url TEXT, product_key TEXT, affiliate_url TEXT,
  status TEXT NOT NULL DEFAULT 'pendente', -- ok | sem_link | pendente | erro | ignorada
  resolve_note TEXT, match_score REAL,
  badge TEXT, badge_drop REAL,
  published_count INTEGER DEFAULT 0, last_published_at INTEGER,
  dedupe_key TEXT
);
CREATE INDEX IF NOT EXISTS offers_created ON offers(created_at DESC);
CREATE INDEX IF NOT EXISTS offers_key ON offers(product_key);
CREATE INDEX IF NOT EXISTS offers_dedupe ON offers(dedupe_key, created_at);

CREATE TABLE IF NOT EXISTS price_history (
  product_key TEXT NOT NULL, price REAL NOT NULL, seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ph_key ON price_history(product_key, seen_at);

CREATE TABLE IF NOT EXISTS short_links (
  code TEXT PRIMARY KEY, url TEXT NOT NULL, store TEXT, offer_id INTEGER,
  title TEXT, created_at INTEGER NOT NULL, clicks INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS clicks (code TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS clicks_at ON clicks(at);

CREATE TABLE IF NOT EXISTS queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL, scheduled_at INTEGER NOT NULL,
  offer_id INTEGER, target_jid TEXT NOT NULL,
  text TEXT NOT NULL, image_path TEXT, image_url TEXT, link_preview INTEGER DEFAULT 0,
  origin TEXT,                      -- manual | auto:<id> | espelhamento
  status TEXT NOT NULL DEFAULT 'pendente', -- pendente | enviando | enviada | falha | cancelada
  attempts INTEGER DEFAULT 0, last_error TEXT, sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS queue_due ON queue(status, scheduled_at);

CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, body TEXT NOT NULL,
  store TEXT, is_default INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL,
  store TEXT, code TEXT NOT NULL, description TEXT, link TEXT,
  source TEXT, source_name TEXT, active INTEGER DEFAULT 1, valid_until INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS coupons_code ON coupons(store, code);

CREATE TABLE IF NOT EXISTS automations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, enabled INTEGER DEFAULT 1,
  config TEXT NOT NULL, last_run_at INTEGER, last_post_at INTEGER
);
CREATE TABLE IF NOT EXISTS automation_posts (automation_id INTEGER, offer_id INTEGER, product_key TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS ap_key ON automation_posts(automation_id, product_key, at);

CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT, message TEXT, data TEXT
);
`);

// ---- Migrações (colunas novas em bancos já existentes) ----
function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('templates', 'kind', "TEXT DEFAULT 'texto'");
addColumn('coupons', 'discount', 'TEXT');
addColumn('coupons', 'max_discount', 'TEXT');
addColumn('coupons', 'min_value', 'TEXT');
addColumn('offers', 'curation', 'TEXT'); // pendente | aprovada | descartada (fila de curadoria)
addColumn('offers', 'curation_automation', 'INTEGER');
addColumn('offers', 'pix', 'INTEGER DEFAULT 0');
addColumn('offers', 'kind', 'TEXT');
addColumn('offers', 'note_text', 'TEXT'); // avisos que vieram com a oferta ("Atenção ao prazo de entrega", "envio imediato"...) // null = produto | campanha (notícia, página de ofertas, cupons) // preço é o do PIX (à vista)
db.exec('CREATE TABLE IF NOT EXISTS mirror_waiting (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER, mirror_id TEXT, source TEXT, text TEXT)');
addColumn('mirror_waiting', 'kind', "TEXT DEFAULT 'link'"); // link travado | foto
addColumn('mirror_waiting', 'tries', 'INTEGER DEFAULT 0');
addColumn('mirror_waiting', 'media_path', 'TEXT');
db.exec('CREATE TABLE IF NOT EXISTS protection_log (id INTEGER PRIMARY KEY, at INTEGER, jid TEXT, sender TEXT, reason TEXT, preview TEXT)'); // imagem original do post (para usar quando ele for liberado)
addColumn('offers', 'bundle_key', 'TEXT'); // ofertas que vieram juntas num post com vários produtos
addColumn('offers', 'list_label', 'TEXT'); // nome curto do item dentro da lista ("Digital + 2 Jogos")
addColumn('offers', 'wp_post_id', 'INTEGER'); // oferta já publicada no site (não duplica)
addColumn('offers', 'wp_link', 'TEXT');
addColumn('offers', 'photo_ok', 'INTEGER DEFAULT 0');
addColumn('offers', 'ext_tries', 'INTEGER DEFAULT 0');
addColumn('offers', 'photo_tries', 'INTEGER DEFAULT 0');
addColumn('offers', 'srv_photo_tries', 'INTEGER DEFAULT 0');
addColumn('offers', 'wp_posted_at', 'INTEGER'); // quando entrou no site (ofertas do dia) // tentativas do servidor de pegar a foto do ML // vezes que a extensão tentou buscar a foto na loja // vezes que a extensão tentou abrir o link travado // foto do post é a foto da loja (prévia de link direto da loja)
db.exec(`
CREATE TABLE IF NOT EXISTS cta_lists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
-- Memória de links já resolvidos: link encurtado/travado -> link da loja (reaproveitado por todos os grupos)
CREATE TABLE IF NOT EXISTS resolved_links (url TEXT PRIMARY KEY, final_url TEXT, store TEXT, image_url TEXT, source TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS mirror_waiting (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER, mirror_id TEXT, source TEXT, text TEXT);
CREATE TABLE IF NOT EXISTS ctas (id INTEGER PRIMARY KEY AUTOINCREMENT, list_id INTEGER, text TEXT NOT NULL, store TEXT);
`);
if (!db.prepare("SELECT 1 FROM templates WHERE kind = 'cupom' LIMIT 1").get()) {
  db.prepare("INSERT INTO templates (name, body, kind, is_default) VALUES (?, ?, 'cupom', 1)").run('Cupom padrão', [
    '*🎟️ Novo cupom {loja}* 🔥',
    '',
    '💸 *{desconto}* [se desconto_maximo](limitado a {desconto_maximo})[fim]',
    '[se valor_minimo]_Válido para compras a partir de *{valor_minimo}*_[fim]',
    '🏷️ Código: ```{codigo}```',
    '👉 Resgate aqui: {link}',
    '{descricao}',
  ].join('\n'));
}

// Template padrão (parecido com o formato do grupo de referência)
if (!db.prepare("SELECT 1 FROM templates WHERE kind = 'texto' LIMIT 1").get()) {
  db.prepare('INSERT INTO templates (name, body, is_default) VALUES (?, ?, 1)').run(
    'Padrão Games Promo',
    [
      '{cta}',
      '*{produto}* ({loja})',
      '',
      '~De {preco_original}~',
      '🔥 *Por {preco}* {desconto_txt}',
      '💳 {parcelamento}',
      '🎟️ Cupom: *{cupom}*',
      '🚚 {frete}',
      '',
      '👉 {link}',
    ].join('\n'),
  );
}

export function logEvent(kind, message, data) {
  db.prepare('INSERT INTO log (at, kind, message, data) VALUES (?, ?, ?, ?)').run(
    Date.now(), kind, message, data ? JSON.stringify(data) : null,
  );
}

// Limpeza diária: feed com mais de 30 dias, cliques com mais de 90, fila velha
export function cleanup() {
  const now = Date.now();
  const day = 86400000;
  const old = db.prepare("SELECT id, image_path FROM offers WHERE created_at < ? AND published_count = 0").all(now - 30 * day);
  for (const o of old) if (o.image_path) fs.rm(path.join(IMAGES_DIR, o.image_path), { force: true }, () => {});
  db.prepare('DELETE FROM offers WHERE created_at < ? AND published_count = 0').run(now - 30 * day);
  db.prepare('DELETE FROM price_history WHERE seen_at < ?').run(now - 365 * day);
  db.prepare('DELETE FROM clicks WHERE at < ?').run(now - 90 * day);
  db.prepare("DELETE FROM queue WHERE status IN ('enviada','cancelada','falha') AND created_at < ?").run(now - 30 * day);
  db.prepare('DELETE FROM log WHERE at < ?').run(now - 30 * day);
  db.prepare('DELETE FROM resolved_links WHERE at < ?').run(now - 30 * day);
  // Astro Bot que saiu como Resonance (vitrine social do ML, 03/12)
  db.prepare("DELETE FROM resolved_links WHERE url LIKE '%descpromo.com/r/TiiKlR%'").run();
  db.prepare("UPDATE offers SET status='sem_link', product_url=NULL, product_key=NULL, image_url=NULL, affiliate_url=NULL, resolve_note='vitrine do ML resolvida no produto errado: resolva de novo' WHERE id = 2897 AND product_key = 'ml:MLB75906427'").run();
  // Memória de links "achados" pela mesma oferta de outra fonte antes da correção de 03/12 (itens de lista casavam errado)
  const FIX = Date.parse('2026-12-03T02:40:00Z');
  db.prepare("DELETE FROM resolved_links WHERE source = 'mesma oferta de outra fonte' AND at < ?").run(FIX);
  db.prepare(`UPDATE offers SET status='sem_link', product_url=NULL, product_key=NULL, image_url=NULL, affiliate_url=NULL,
      resolve_note='casado errado com outro item da lista: resolva de novo'
      WHERE title LIKE '% — %' AND updated_at < ? AND created_at > ? AND (resolve_note LIKE 'link já resolvido antes (mesma oferta%' OR resolve_note LIKE 'link da loja achado na mesma oferta%')`).run(FIX, FIX - 3 * day);
  // Link que foi "achado" errado pela mesma oferta de outra fonte (PS5 Digital → Bundle PS5 + 2 jogos, 02/12)
  db.prepare("DELETE FROM resolved_links WHERE url LIKE '%desconto.games/Ga44n4n%'").run();
  db.prepare("UPDATE offers SET status='sem_link', product_url=NULL, product_key=NULL, image_url=NULL, affiliate_url=NULL, resolve_note='casado errado com o Bundle PS5 + 2 jogos: resolva de novo' WHERE id = 2357 AND product_key = 'amazon:B0FPGF9J2J'").run();
}
