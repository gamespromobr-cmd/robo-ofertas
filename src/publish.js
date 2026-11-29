// Publicação: link de afiliado → link curto do seu domínio → template → fila → WhatsApp (e site, se ligado).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, IMAGES_DIR, logEvent } from './db.js';
import { getConfig } from './store.js';
import { convertLink, awinDomains } from './links.js';
import { publishToWordpress } from './wp.js';
import { artFileFor } from './art.js';
import { alert } from './alerts.js';

const STORE_LABEL = {
  mercadolivre: 'Mercado Livre', amazon: 'Amazon', shopee: 'Shopee', aliexpress: 'AliExpress', magalu: 'Magalu',
  awin: 'Loja parceira', kabum: 'KaBuM!', pichau: 'Pichau', terabyte: 'Terabyte',
};
export const storeLabel = (s) => STORE_LABEL[s] || s || 'Loja';
const brl = (n) => (n == null ? '' : 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

// ---------------- Link de afiliado ----------------
export async function ensureAffiliate(offer) {
  if (offer.affiliate_url) return offer.affiliate_url;
  if (!offer.product_url) throw new Error('oferta sem link do produto: cole o link para publicar');
  const cfg = getConfig();
  const awinMap = offer.store === 'awin' ? await awinDomains(cfg.credentials.awin) : undefined;
  let r;
  try {
    r = await convertLink(offer.product_url, cfg.credentials, { awinMap });
  } catch (e) {
    if (/sess[aã]o do Mercado Livre expirada/.test(e.message)) alert('ml', 'A sessão do Mercado Livre expirou. Cole o cookie de novo em Programas de Afiliado.');
    throw e;
  }
  if (!r.url) throw new Error(`não consegui gerar o link de afiliado (${r.store || 'loja desconhecida'})`);
  db.prepare('UPDATE offers SET affiliate_url = ?, product_key = COALESCE(product_key, ?) WHERE id = ?').run(r.url, r.productKey || null, offer.id);
  return r.url;
}

// ---------------- Links curtos (gamespromo.com.br/r/xxxxxx) ----------------
export function makeShortLink(url, { store, offerId, title } = {}) {
  const existing = db.prepare('SELECT code FROM short_links WHERE url = ?').get(url);
  if (existing) return existing.code;
  for (let i = 0; i < 5; i++) {
    const code = crypto.randomBytes(5).toString('base64url').replace(/[-_]/g, '').slice(0, 6);
    if (code.length < 6) continue;
    try {
      db.prepare('INSERT INTO short_links (code, url, store, offer_id, title, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(code, url, store || null, offerId || null, title || null, Date.now());
      return code;
    } catch { /* colisão, tenta de novo */ }
  }
  throw new Error('não consegui criar o link curto');
}

export function publicLink(affiliateUrl, offer) {
  const cfg = getConfig();
  const base = (cfg.profile.shortBase || '').replace(/\/$/, '');
  const mode = (cfg.linkModes || {})[offer.store] || (offer.store === 'amazon' ? 'direto' : 'curto');
  if (!base || mode === 'direto') return affiliateUrl;
  const code = makeShortLink(affiliateUrl, { store: offer.store, offerId: offer.id, title: offer.title });
  return `${base}/${code}`;
}

// ---------------- Template ----------------
export function renderTemplate(body, offer, link) {
  const cfg = getConfig();
  const disc = offer.discount || (offer.old_price && offer.price ? Math.round((1 - offer.price / offer.old_price) * 100) : null);
  const badgeCta = { imperdivel: '🚨 *MENOR PREÇO JÁ VISTO!*', excelente: '🔥 *BAIXOU MUITO!*', bom: '⬇️ *Baixou!*' };
  const c = cfg.cta || {};
  let cta = '';
  if (c.source === 'manual' || c.source === 'manual_selo') cta = pickCta(offer.store);
  if (!cta && c.source !== 'manual') cta = badgeCta[offer.badge] || cfg.profile.defaultCta || '';
  if (cta && c.upper) cta = cta.toUpperCase();
  const vars = {
    produto: offer.title || '',
    loja: storeLabel(offer.store),
    preco: offer.price ? brl(offer.price) : '',
    preco_original: offer.old_price && offer.old_price > (offer.price || 0) ? brl(offer.old_price) : '',
    desconto: disc ? `${disc}%` : '',
    desconto_txt: disc ? `(-${disc}%)` : '',
    cupom: offer.coupon || '',
    parcelamento: offer.installments || '',
    frete: offer.free_shipping ? 'Frete grátis' : '',
    link: link || '',
    cta,
    categoria: offer.category || '',
  };
  return fillTemplate(body, vars);
}

// Preenche {variáveis}, trata [se variavel]...[fim] e some com linhas cujas variáveis ficaram vazias
export function fillTemplate(body, vars) {
  body = body.replace(/\[se (\w+)\]([\s\S]*?)\[fim\]/g, (m, v, inner) => (vars[v] ? inner : ''));
  const lines = body.split('\n').map((line) => {
    const used = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    if (used.length && used.every((v) => !vars[v])) return null; // linha com variável vazia some
    return line.replace(/\{(\w+)\}/g, (m, v) => (v in vars ? vars[v] : m));
  });
  return lines.filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function getTemplate(id, store, kind = 'texto') {
  if (id) {
    const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
    if (t) return t;
  }
  return db.prepare("SELECT * FROM templates WHERE kind = ? AND store = ? ORDER BY is_default DESC LIMIT 1").get(kind, store || '') ||
    db.prepare("SELECT * FROM templates WHERE kind = ? AND is_default = 1 LIMIT 1").get(kind) ||
    db.prepare("SELECT * FROM templates WHERE kind = ? LIMIT 1").get(kind);
}

// CTA manual: sorteia uma frase das listas (da loja da oferta ou de todas as lojas)
export function pickCta(store) {
  const rows = db.prepare('SELECT text FROM ctas WHERE store IS NULL OR store = ? OR store = ?').all(store || '', '');
  if (!rows.length) return '';
  return rows[Math.floor(Math.random() * rows.length)].text;
}

// Template de cupom
export function renderCoupon(coupon, templateId) {
  const t = getTemplate(templateId, coupon.store, 'cupom');
  const vars = {
    loja: storeLabel(coupon.store), codigo: coupon.code || '', desconto: coupon.discount || '', desconto_maximo: coupon.max_discount || '',
    valor_minimo: coupon.min_value || '', link: coupon.link || '', descricao: coupon.description || '',
  };
  return fillTemplate(t?.body || '{codigo}', vars);
}

// ---------------- Publicar uma oferta ----------------
export async function publishOffer(offerId, { targets = [], templateId, at, origin = 'manual', site = false, textOverride, art } = {}) {
  const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
  if (!offer) throw new Error('oferta não encontrada');
  if (!targets.length && !site) throw new Error('escolha pelo menos um grupo (ou o site)');
  const aff = await ensureAffiliate(offer);
  const fresh = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
  const link = publicLink(aff, fresh);
  const text = textOverride || renderTemplate(getTemplate(templateId, fresh.store).body, fresh, link);
  const imgCfg = getConfig().images || {};
  let imagePath = fresh.image_path;
  let imageUrl = fresh.image_url;
  const wantArt = art !== undefined ? art : imgCfg.mode === 'arte';
  if (wantArt) {
    try {
      imagePath = await artFileFor(fresh, { template: (typeof art === 'string' && art) || imgCfg.template || 'noite', format: 'whatsapp', watermark: !!imgCfg.watermark });
      imageUrl = null;
    } catch (e) {
      logEvent('arte', 'falha ao gerar arte', { offerId, error: e.message });
    }
  }
  const preview = imgCfg.linkPreview !== false;
  const when = at ? Number(at) : Date.now();
  let queued = 0;
  let skipped = 0;
  for (const jid of targets) {
    // Mesmo produto no mesmo grupo nas últimas 24h → não repete
    const dup = fresh.product_key && db.prepare(`SELECT 1 FROM queue q JOIN offers o ON o.id = q.offer_id
        WHERE q.target_jid = ? AND o.product_key = ? AND q.status IN ('pendente','enviando','enviada') AND q.created_at > ?`)
      .get(jid, fresh.product_key, Date.now() - 86400000);
    if (dup && origin !== 'manual') {
      skipped++;
      continue;
    }
    db.prepare(`INSERT INTO queue (created_at, scheduled_at, offer_id, target_jid, text, image_path, image_url, link_preview, origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(Date.now(), when, offerId, jid, text, imagePath, imageUrl, !imagePath && !imageUrl && preview ? 1 : 0, origin);
    queued++;
  }
  let siteResult = null;
  if (site) {
    try {
      siteResult = await publishToWordpress(fresh, aff, link);
    } catch (e) {
      siteResult = { error: e.message };
      logEvent('site', 'falha ao publicar no site', { offerId, error: e.message });
    }
  }
  if (queued || siteResult?.id) {
    db.prepare('UPDATE offers SET published_count = published_count + 1, last_published_at = ? WHERE id = ?').run(Date.now(), offerId);
  }
  return { queued, skipped, text, link, site: siteResult };
}

// Mensagem avulsa (sem oferta): texto e, opcionalmente, imagem
export function enqueueText({ targets, text, imagePath, at, origin = 'manual' }) {
  for (const jid of targets) {
    db.prepare(`INSERT INTO queue (created_at, scheduled_at, target_jid, text, image_path, origin) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(Date.now(), at || Date.now(), jid, text, imagePath || null, origin);
  }
  return targets.length;
}

// ---------------- Fila de envios ----------------
export class QueueWorker {
  constructor({ wa }) {
    this.wa = wa;
    this.nextAllowed = 0;
    this.running = false;
  }

  start() {
    // Itens que ficaram "enviando" quando o robô reiniciou voltam para a fila
    db.prepare("UPDATE queue SET status='pendente' WHERE status='enviando'").run();
    setInterval(() => this.tick().catch((e) => console.error('[fila]', e)), 3000).unref();
  }

  async tick() {
    if (this.running || Date.now() < this.nextAllowed || this.wa.status !== 'conectado') return;
    const item = db.prepare("SELECT * FROM queue WHERE status='pendente' AND scheduled_at <= ? ORDER BY scheduled_at, id LIMIT 1").get(Date.now());
    if (!item) return;
    this.running = true;
    db.prepare("UPDATE queue SET status='enviando' WHERE id=?").run(item.id);
    try {
      let image = null;
      if (item.image_path) image = fs.readFileSync(path.join(IMAGES_DIR, item.image_path));
      else if (item.image_url) {
        const r = await fetch(item.image_url, { signal: AbortSignal.timeout(15000) });
        if (r.ok) image = Buffer.from(await r.arrayBuffer());
      }
      await this.wa.sendToGroup(item.target_jid, { text: item.text, image, linkPreview: !image && !!item.link_preview });
      db.prepare("UPDATE queue SET status='enviada', sent_at=?, attempts=attempts+1 WHERE id=?").run(Date.now(), item.id);
    } catch (e) {
      const attempts = item.attempts + 1;
      if (attempts >= 3) {
        db.prepare("UPDATE queue SET status='falha', attempts=?, last_error=? WHERE id=?").run(attempts, e.message, item.id);
        alert('fila', `Um envio falhou 3 vezes: ${e.message}`);
      }
      else db.prepare("UPDATE queue SET status='pendente', attempts=?, last_error=?, scheduled_at=? WHERE id=?").run(attempts, e.message, Date.now() + 2 * 60000, item.id);
    } finally {
      const { minDelaySec = 4, maxDelaySec = 9 } = getConfig().sending || {};
      this.nextAllowed = Date.now() + (Number(minDelaySec) + Math.random() * Math.max(0, Number(maxDelaySec) - Number(minDelaySec))) * 1000;
      this.running = false;
    }
  }
}

export function queueSummary() {
  const rows = db.prepare('SELECT status, COUNT(*) n FROM queue GROUP BY status').all();
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}
