// Publicação: link de afiliado → link curto do seu domínio → template → fila → WhatsApp (e site, se ligado).
import { safeFetch } from './netguard.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, IMAGES_DIR, logEvent } from './db.js';
import { getConfig, expandTargets } from './store.js';
import { convertLink, awinDomains } from './links.js';
import { publishToWordpress } from './wp.js';
import { artFileFor, collageFile } from './art.js';
import { alert } from './alerts.js';
import { recordSent, findSent } from './dupes.js';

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
  // Sem endereço configurado, usa o /r do próprio site (já ligado no nginx)
  const base = (cfg.profile.shortBase || (cfg.wordpress?.url ? cfg.wordpress.url.replace(/\/$/, '') + '/r' : '')).replace(/\/$/, '');
  if (offer.store === 'amazon') return affiliateUrl; // Amazon: sempre direto para a Amazon, sem passar por nada
  // Mercado Livre: padrão é o link curto do próprio ML (meli.la). A página oficial do programa pede para não usar
  // encurtador externo; passar pelo seu site é opção sua em Programas de Afiliado.
  const mode = (cfg.linkModes || {})[offer.store] || (offer.store === 'mercadolivre' ? 'direto' : 'curto');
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
    preco: offer.price ? brl(offer.price) + (offer.pix ? ' no PIX' : '') : '',
    preco_original: offer.old_price && offer.old_price > (offer.price || 0) ? brl(offer.old_price) : '',
    desconto: disc ? `${disc}%` : '',
    desconto_txt: disc ? `(-${disc}%)` : '',
    cupom: offer.coupon || '',
    parcelamento: offer.installments ? (offer.pix ? 'ou ' : '') + offer.installments.replace(/^Em /, 'em ') : '',
    frete: offer.free_shipping ? 'Frete grátis' : '',
    link: link || '',
    cta,
    categoria: offer.category || '',
  };
  // Avisos que vieram com a oferta (prazo de entrega, envio imediato...): vão no fim, se o template não tiver {observacao}
  vars.observacao = offer.note_text || '';
  if (vars.observacao && !/\{observacao\}/.test(body)) body = `${body.trimEnd()}\n\n{observacao}`;
  // Template sem {parcelamento}: coloca a linha das parcelas logo depois do preço (a oferta original tinha)
  if (vars.parcelamento && !/\{parcelamento\}/.test(body)) {
    const lines = body.split('\n');
    const i = lines.findIndex((l) => l.includes('{preco}'));
    if (i >= 0) { lines.splice(i + 1, 0, '💳 {parcelamento}'); body = lines.join('\n'); }
  }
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
  if (offer.kind === 'campanha') return publishCampaign(offer, { targets, at, origin, textOverride });
  targets = expandTargets(targets);
  const wpCfg = getConfig().wordpress || {};
  if (wpCfg.enabled && wpCfg.auto) site = true; // site oficial (/ofertas) recebe tudo o que é publicado
  if (!targets.length && !site) throw new Error('escolha pelo menos um grupo (ou o site)');
  const aff = await ensureAffiliate(offer);
  // Amazon: antes de publicar, garante a foto de verdade (o atalho pelo código às vezes vem vazio)
  {
    const o = db.prepare('SELECT store, product_url, image_url, image_path, photo_ok FROM offers WHERE id = ?').get(offerId);
    if (o?.store === 'amazon' && !o.image_path && (!o.image_url || (!o.photo_ok && /images\/P\//.test(o.image_url)))) {
      try {
        const { amazonPhoto } = await import('./amzphoto.js');
        const { amazonAsin } = await import('./links.js');
        const img = await amazonPhoto(amazonAsin(o.product_url || aff.productUrl || ''));
        if (img) db.prepare('UPDATE offers SET image_url = ?, photo_ok = 1 WHERE id = ?').run(img, offerId);
      } catch { /* segue com o que tem */ }
    }
  }
  const fresh0 = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
  const link = publicLink(aff, fresh0);
  const text = textOverride ? textOverride.replace(/\{link\}/g, link) : renderTemplate(getTemplate(templateId, fresh0.store).body, fresh0, link);
  const imgCfg = getConfig().images || {};
  const fresh = photoPolicy(fresh0, imgCfg);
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
    // Automático (Divulgador): produto que já foi para o grupo por outro caminho (espelhamento, à mão) também não repete
    if (!dup && origin !== 'manual' && fresh.product_key && findSent(jid, [fresh.product_key], fresh.title).length) {
      skipped++;
      continue;
    }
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
      siteResult = fresh.wp_post_id > 0 ? { id: fresh.wp_post_id, link: fresh.wp_link, existing: true } : await publishToWordpress(fresh, aff, link);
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

// Campanha / notícia: o texto original com TODOS os links trocados pelos seus (link travado já resolvido entra;
// o que não deu para abrir sai da mensagem) + a arte da campanha
export async function publishCampaign(offer, { targets = [], at, origin = 'manual', textOverride } = {}) {
  targets = expandTargets(targets);
  if (!targets.length) throw new Error('escolha pelo menos um grupo');
  let text = textOverride;
  if (!text) {
    const { buildOffer } = await import('./mirror.js');
    const built = await buildOffer(offer.raw_text || '', { stores: ['mercadolivre', 'amazon', 'shopee', 'aliexpress', 'magalu', 'awin'], sites: 'remove', dropFailed: true });
    if (!built.ok) throw new Error(built.reason);
    if (!built.links.length) throw new Error('nenhum link dessa campanha virou seu link ainda (resolva os links travados ou cole à mão)');
    text = built.text.replace(/^[ \t]*👉[ \t]*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  const when = at ? Number(at) : Date.now();
  for (const jid of targets) {
    db.prepare(`INSERT INTO queue (created_at, scheduled_at, offer_id, target_jid, text, image_path, image_url, link_preview, origin)
        VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?)`).run(Date.now(), when, offer.id, jid, text, offer.image_path, origin);
  }
  db.prepare('UPDATE offers SET published_count = published_count + 1, last_published_at = ? WHERE id = ?').run(Date.now(), offer.id);
  return { queued: targets.length, skipped: 0, text, link: '' };
}

// Foto que veio do grupo de origem: por padrão não usamos (costuma ter a marca/QR code de outro grupo).
// Fica a foto da loja (image_url); sem ela, a arte com cabeçalho ou a prévia do link.
export function photoPolicy(offer, imgCfg = getConfig().images || {}) {
  if (offer.source === 'grupo' && imgCfg.groupPhoto !== 'usar' && offer.image_path && !offer.photo_ok) return { ...offer, image_path: null };
  return offer;
}

// ---------------- Lista: várias ofertas numa mensagem só ----------------
const LIST_STORE_MARK = '🔹';
function priceLine(o) {
  if (!o.price) return '';
  let inst = (o.installments || '').trim();
  inst = inst ? ' ' + inst.charAt(0).toLowerCase() + inst.slice(1) : '';
  return brl(o.price) + inst;
}

/** Gera links e o texto da lista (agrupado por loja). Ofertas sem link ficam de fora e voltam em `skipped`. */
export async function buildList(offerIds, { title } = {}) {
  const offers = [];
  const skipped = [];
  for (const id of offerIds) {
    const o = db.prepare('SELECT * FROM offers WHERE id = ?').get(id);
    if (!o) continue;
    try {
      const aff = await ensureAffiliate(o);
      const fresh = db.prepare('SELECT * FROM offers WHERE id = ?').get(id);
      offers.push({ ...fresh, _aff: aff, _link: publicLink(aff, fresh) });
    } catch (e) {
      skipped.push({ id, title: o.title, error: e.message });
    }
  }
  const byStore = new Map();
  for (const o of offers) {
    if (!byStore.has(o.store)) byStore.set(o.store, []);
    byStore.get(o.store).push(o);
  }
  // Rótulo de cada item: o nome curto da lista original, ou o título sem a parte que todos repetem
  const sameBundle = offers.length > 1 && offers.every((o) => o.bundle_key && o.bundle_key === offers[0].bundle_key);
  const label = (o) => (o.list_label && (sameBundle || o.list_label.length > 3) ? o.list_label : o.title);
  if (!title) {
    title = sameBundle && offers[0].title.includes(' — ') ? 'Lista de ' + offers[0].title.split(' — ')[0] : 'Ofertas selecionadas';
  }
  const multiStore = byStore.size > 1;
  const blocks = [`*${title}*`];
  for (const [store, list] of byStore) {
    const items = list.map((o) => [
      label(o),
      `👉 ${o._link}`,
      priceLine(o),
      o.coupon ? `🏷️ Cupom: ${o.coupon}` : '',
    ].filter(Boolean).join('\n'));
    if (multiStore) items[0] = `${LIST_STORE_MARK} *${storeLabel(store)}*\n` + items[0];
    else if (list.length) blocks[0] += ` - (${storeLabel(store)})`;
    blocks.push(...items);
  }
  // Avisos que vieram com a lista original (prazo de entrega, envio imediato...)
  const notes = [...new Set(offers.map((o) => o.note_text).filter(Boolean))];
  if (notes.length) blocks.push(notes.join('\n'));
  return { title, text: blocks.join('\n\n'), offers, skipped };
}

/** Publica a lista: uma mensagem por grupo, com colagem das fotos (ou sem imagem / foto da primeira). */
export async function publishList(offerIds, { targets = [], title, text, at, image = 'colagem', site = false, format = 'whatsapp' } = {}) {
  targets = expandTargets(targets);
  if (!targets.length) throw new Error('escolha pelo menos um grupo');
  const built = await buildList(offerIds, { title });
  if (!built.offers.length) throw new Error('nenhuma das ofertas tem link para publicar: ' + (built.skipped[0]?.error || ''));
  const finalText = (text && text.trim()) || built.text;
  const imgCfg = getConfig().images || {};
  const withPhotos = built.offers.map((o) => photoPolicy(o, imgCfg));
  let imagePath = null;
  let imageUrl = null;
  if (image === 'colagem') {
    try {
      imagePath = await collageFile(withPhotos, { format });
    } catch (e) {
      logEvent('arte', 'falha ao gerar colagem', { error: e.message });
    }
  } else if (image === 'primeira') {
    const first = withPhotos.find((o) => o.image_path || o.image_url);
    imagePath = first?.image_path || null;
    imageUrl = first && !first.image_path ? first.image_url : null;
  }
  const when = at ? Number(at) : Date.now();
  for (const jid of targets) {
    db.prepare(`INSERT INTO queue (created_at, scheduled_at, offer_id, target_jid, text, image_path, image_url, link_preview, origin)
        VALUES (?, ?, NULL, ?, ?, ?, ?, 0, 'lista')`).run(Date.now(), when, jid, finalText, imagePath, imageUrl);
  }
  const wp = getConfig().wordpress || {};
  for (const o of built.offers) {
    db.prepare('UPDATE offers SET published_count = published_count + 1, last_published_at = ? WHERE id = ?').run(Date.now(), o.id);
    if ((site || (wp.enabled && wp.auto)) && !(o.wp_post_id > 0)) {
      try { await publishToWordpress(o, o._aff, o._link); } catch (e) { logEvent('site', 'falha ao publicar no site', { offerId: o.id, error: e.message }); }
    }
  }
  return { queued: targets.length, items: built.offers.length, skipped: built.skipped, text: finalText };
}

// Mensagem avulsa (sem oferta): texto e, opcionalmente, imagem
export function enqueueText({ targets, text, imagePath, at, origin = 'manual' }) {
  targets = expandTargets(targets);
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
      try {
        if (item.image_path) image = fs.readFileSync(path.join(IMAGES_DIR, item.image_path));
        else if (item.image_url) {
          const r = await safeFetch(item.image_url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
          if (r.ok && /image/.test(r.headers.get('content-type') || 'image')) image = Buffer.from(await r.arrayBuffer());
        }
      } catch (e) {
        logEvent('fila', 'foto não carregou', { id: item.id, error: e.message });
      }
      if (image && image.length < 1500) image = null; // imagem vazia (ex.: 1x1 da Amazon)
      // Sem foto não vai para o grupo: espera a foto chegar (o robô busca a cada 2 min) e tenta de novo; desiste em 30 min
      // (vale também para o espelho: se o post ia com foto e a foto não carregou, não sai só com a prévia do link)
      if (!image && getConfig().requirePhoto !== false && (item.offer_id || item.image_url || item.image_path)) {
        const o = item.offer_id ? db.prepare('SELECT image_url, image_path FROM offers WHERE id = ?').get(item.offer_id) : null;
        if (o && (o.image_url || o.image_path) && o.image_url !== item.image_url) {
          db.prepare("UPDATE queue SET status='pendente', image_url = ?, image_path = COALESCE(image_path, ?) WHERE id=?").run(o.image_url, o.image_path, item.id);
          return;
        }
        if (Date.now() - item.created_at < 30 * 60000) {
          db.prepare("UPDATE queue SET status='pendente', scheduled_at=?, last_error='esperando a foto' WHERE id=?").run(Date.now() + 2 * 60000, item.id);
          return;
        }
        db.prepare("UPDATE queue SET status='falha', last_error='sem foto: não foi para o grupo' WHERE id=?").run(item.id);
        logEvent('fila', 'oferta sem foto não foi enviada', { id: item.id, offerId: item.offer_id });
        return;
      }
      // Foto não carregou: manda com a prévia do link em vez de texto puro
      await this.wa.sendToGroup(item.target_jid, { text: item.text, image, linkPreview: !image && (!!item.link_preview || !!item.image_url || !!item.image_path) });
      db.prepare("UPDATE queue SET status='enviada', sent_at=?, attempts=attempts+1 WHERE id=?").run(Date.now(), item.id);
      // Anota o produto como já publicado nesse grupo (a próxima vinda dele vira "duplicada")
      if (item.offer_id) {
        try {
          const o = db.prepare('SELECT product_key, title, price, source_jid, source_name FROM offers WHERE id = ?').get(item.offer_id);
          if (o) recordSent({ target: item.target_jid, productKeys: [o.product_key], title: o.title, via: item.origin || 'fila', source: o.source_jid, sourceName: o.source_name, preview: item.text, price: o.price });
        } catch (e) { logEvent('fila', 'não anotou o produto publicado', { id: item.id, error: e.message }); }
      }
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
