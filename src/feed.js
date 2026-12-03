import { EventEmitter } from 'node:events';
// Feed de Ofertas: recebe mensagens dos grupos monitorados, lê a oferta, acha o produto e calcula os selos.
import fs from 'node:fs';
import path from 'node:path';
import { db, IMAGES_DIR, logEvent } from './db.js';
import { getConfig, saveConfig } from './store.js';
import crypto from 'node:crypto';
import { detectCampaign, extractNotes } from './parse.js';
import { parseOfferText, parseCouponOnly, couponPostKind, categorize, titleKey, CATEGORY_NAMES, splitMultiOffer, listItemTitle, titleSimilarity } from './parse.js';
import {
  detectStore, expandUrl, isShortener, amazonAsin, mlItemId, shopeeIds, aliexpressId, awinDomains,
  configuredStores, isMlSocial, resolveMlSocial,
} from './links.js';
import { findByTitle, fetchProductInfo } from './search.js';

const IGNORE_LINK = /chat\.whatsapp\.com|wa\.me|whatsapp\.com\/channel|t\.me\/|instagram\.com|tiktok\.com\/@|youtube\.com|youtu\.be|godg\.me|linktr\.ee/i;
const AFFILIABLE = new Set(['mercadolivre', 'amazon', 'shopee', 'aliexpress', 'magalu', 'awin']);

export function productKeyFor(store, url) {
  if (!url) return null;
  if (store === 'amazon') return amazonAsin(url) ? `amazon:${amazonAsin(url)}` : null;
  if (store === 'mercadolivre') return mlItemId(url) ? `ml:${mlItemId(url)}` : null;
  if (store === 'shopee') return shopeeIds(url) ? `shopee:${shopeeIds(url).split('.')[1]}` : null;
  if (store === 'aliexpress') return aliexpressId(url) ? `aliexpress:${aliexpressId(url)}` : null;
  try {
    const u = new URL(url);
    return `${store}:${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`;
  } catch {
    return null;
  }
}

// ---------------- Selos pelo histórico de preço ----------------
export function computeBadge(key, price, excludeAfter = Date.now()) {
  if (!key || !price) return { badge: null, drop: null };
  const rows = db.prepare('SELECT price, seen_at FROM price_history WHERE product_key = ? AND seen_at < ? AND seen_at > ?')
    .all(key, excludeAfter - 60000, excludeAfter - 90 * 86400000);
  if (rows.length < 2) return { badge: null, drop: null };
  const min = Math.min(...rows.map((r) => r.price));
  const avg = rows.reduce((a, r) => a + r.price, 0) / rows.length;
  const drop = (avg - price) / avg;
  if (price < min - 0.009) return { badge: 'imperdivel', drop };
  if (drop >= 0.1) return { badge: 'excelente', drop };
  if (drop >= 0.03) return { badge: 'bom', drop };
  return { badge: null, drop };
}

function recordPrice(key, price) {
  if (!key || !price) return;
  const last = db.prepare('SELECT price, seen_at FROM price_history WHERE product_key = ? ORDER BY seen_at DESC LIMIT 1').get(key);
  // Mesmo preço visto há menos de 6h não conta de novo
  if (last && Math.abs(last.price - price) < 0.01 && Date.now() - last.seen_at < 6 * 3600000) return;
  db.prepare('INSERT INTO price_history (product_key, price, seen_at) VALUES (?, ?, ?)').run(key, price, Date.now());
}

export function priceHistory(key, days = 90) {
  if (!key) return [];
  return db.prepare('SELECT price, seen_at FROM price_history WHERE product_key = ? AND seen_at > ? ORDER BY seen_at')
    .all(key, Date.now() - days * 86400000);
}

// ---------------- Achar o produto e o status ----------------
export async function resolveOffer(offerId) {
  const o = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
  if (!o) return;
  const cfg = getConfig();
  const configured = new Set(configuredStores(cfg.credentials));
  const awinMap = cfg.credentials.awin?.token ? await awinDomains(cfg.credentials.awin) : new Map();
  const parsedUrls = JSON.parse(o.original_url || '[]').filter((u) => !IGNORE_LINK.test(u));

  let store = null;
  let productUrl = null;
  let note = [];
  let blocked = false;
  let directLink = false; // o post trouxe o link da loja (sem encurtador próprio de outro grupo)
  let fields = {};

  for (const raw of parsedUrls) {
    // Já resolvido antes (por este robô, pela extensão ou colado à mão)? Usa na hora, sem abrir nada
    const memo = db.prepare('SELECT * FROM resolved_links WHERE url = ?').get(normUrl(raw));
    if (memo?.final_url) {
      store = memo.store || detectStore(memo.final_url, new Set(awinMap.keys()));
      productUrl = memo.final_url;
      if (memo.image_url) fields.image_url = memo.image_url;
      note.push(`link já resolvido antes (${memo.source || 'memória'})`);
      break;
    }
    try {
      let final = raw;
      const direct = detectStore(raw, new Set(awinMap.keys()));
      if (!direct || isShortener(raw) || /mercadolivre\.com(\.br)?\/sec\//i.test(raw)) final = await expandUrl(raw);
      let s = detectStore(final, new Set(awinMap.keys()));
      if (s === 'mercadolivre' && isMlSocial(final)) final = await resolveMlSocial(final, o.title);
      if (s) {
        store = s;
        productUrl = final;
        directLink = true;
        if (final !== raw) rememberLink(raw, final, s, null, 'redirecionamento');
        break;
      }
      note.push(`link sem loja conhecida (${new URL(final).hostname})`);
    } catch (e) {
      if (e.blocked) {
        blocked = true;
        note.push(`link protegido: ${new URL(raw).hostname}`);
      } else note.push(e.message);
    }
  }

  if (!productUrl) {
    const hint = o.store;
    if ((blocked || !parsedUrls.length || note.length) && (hint === 'mercadolivre' || hint === 'shopee')) {
      try {
        const found = await findByTitle({ title: o.title, store: hint, price: o.price }, cfg.credentials);
        if (found) {
          store = hint;
          productUrl = found.url;
          fields = {
            match_score: Math.round(found.score * 100) / 100,
            image_url: found.image || null,
            affiliate_url: found.affiliateUrl || null,
          };
          note.push(`achado pela busca (${Math.round(found.score * 100)}% parecido)`);
        } else note.push('busca pelo nome não achou produto parecido');
      } catch (e) {
        note.push(`busca falhou: ${e.message}`);
      }
    }
  }

  store = store || o.store;
  let status;
  if (productUrl && store && configured.has(store)) status = 'ok';
  else if (store && (!AFFILIABLE.has(store) || !configured.has(store))) status = 'sem_afiliacao';
  else status = 'sem_link';
  if (store && !AFFILIABLE.has(store)) note.push('loja sem programa de afiliado configurado');

  const key = productKeyFor(store, productUrl) || titleKey(store, o.title);
  recordPrice(key, o.price);
  const { badge, drop } = computeBadge(key, o.price);

  db.prepare(`UPDATE offers SET store=?, product_url=?, product_key=?, status=?, resolve_note=?, badge=?, badge_drop=?,
      match_score=COALESCE(?, match_score), image_url=COALESCE(image_url, ?), affiliate_url=COALESCE(?, affiliate_url), updated_at=? WHERE id=?`)
    .run(store, productUrl, key, status, note.join(' · ') || null, badge, drop,
      fields.match_score ?? null, fields.image_url ?? null, fields.affiliate_url ?? null, Date.now(), offerId);
  if (productUrl) await fillStorePhoto(offerId);
  if (fields.image_url) dropGroupPhoto(offerId);
  crossMatch(offerId);
  return db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
}

// ---------------- Memória de links resolvidos ----------------
// Link travado que já foi resolvido antes (pela extensão, colado à mão...): devolve o endereço da loja
export function rememberedFinal(u) {
  try { return db.prepare('SELECT final_url FROM resolved_links WHERE url = ?').get(normUrl(u))?.final_url || null; } catch { return null; }
}

export function normUrl(u) {
  try {
    const x = new URL(u);
    x.hash = '';
    return x.toString().replace(/\/$/, '');
  } catch { return String(u || ''); }
}
// Avisa quem espera um link travado ser resolvido (espelhamento que ficou aguardando)
export const linkEvents = new EventEmitter();

export function rememberLink(raw, finalUrl, store, imageUrl, source) {
  if (!raw || !finalUrl) return;
  setImmediate(() => linkEvents.emit('remembered', raw));
  db.prepare(`INSERT INTO resolved_links (url, final_url, store, image_url, source, at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET final_url=excluded.final_url, store=excluded.store, image_url=COALESCE(excluded.image_url, resolved_links.image_url), source=excluded.source, at=excluded.at`)
    .run(normUrl(raw), finalUrl, store || null, imageUrl || null, source || null, Date.now());
}

// ---------------- Mesma oferta em outra fonte ----------------
// A mesma promoção costuma aparecer em vários grupos/canais. Se uma fonte usa link protegido (ex.: desconto.games)
// e outra posta o link direto da loja, o robô junta as duas: a protegida ganha o link da loja.
// Só compara texto e preço no banco: não abre página nenhuma.
const MATCH_WINDOW = 48 * 3600000;
// "Assinatura" do modelo: palavras com número (A56, 128GB, RTX4060, PS5, 1TB...). Capacidades normalizadas.
function modelTokens(title) {
  const t = String(title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/playstation\s*(\d)/g, 'ps$1').replace(/xbox\s+series\s+([xs])/g, 'xboxseries$1')
    .replace(/(\d+)\s*(gb|tb|mb|hz|w|pol|polegadas|"|mah|l)\b/g, '$1$2').replace(/(\d+)\s*"/g, '$1pol');
  const out = new Set();
  for (const w of t.split(/[^a-z0-9]+/)) {
    if (!/\d/.test(w) || w.length > 14) continue;
    if (/^\d{1,2}$/.test(w)) continue; // números soltos ("5", "2") dizem pouco
    if (/^(19|20)\d{2}$/.test(w)) continue; // anos
    if (w === '5g' || w === '4g') continue;
    out.add(w.replace(/^0+/, ''));
  }
  return out;
}
const MARCAS = /\b(samsung|apple|iphone|xiaomi|redmi|poco|motorola|lg|sony|playstation|ps5|ps4|xbox|nintendo|switch|dell|lenovo|acer|asus|hp|logitech|razer|hyperx|redragon|jbl|philips|philco|electrolux|brastemp|consul|mondial|britania|multilaser|positivo|tcl|aoc|samsung|gigabyte|msi|corsair|kingston|sandisk|wd|seagate|intel|amd|nvidia)\b/;
const brandOf = (t) => (String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(MARCAS) || [])[1] || null;

/** Pontuação 0..1 de "é a mesma oferta". 0 = não é. */
export function sameOffer(a, b) {
  if (!a.title || !b.title || a.store !== b.store) return 0;
  // Item de lista ("Games PlayStation Hits — Until Dawn"): o que identifica o produto é o nome DEPOIS do " — ".
  // Comparar o título inteiro fazia "— Until Dawn" casar com "— Medievil" (mesmo cabeçalho da lista).
  const label = (t) => (t.includes(' — ') ? t.split(' — ').slice(1).join(' ').replace(/^[\d.,\s·R$]+/, '').trim() : t);
  if (a.title.includes(' — ') || b.title.includes(' — ')) {
    const la = label(a.title);
    const lb = label(b.title);
    if (!la || !lb || titleSimilarity(la, lb) < 0.8) return 0;
    // o resto da conferência (modelo, marca, preço) roda só com o nome do item
    return sameOffer({ ...a, title: la }, { ...b, title: lb });
  }
  const tokens = Math.min(...[a.title, b.title].map((t) => t.split(/\s+/).filter((w) => w.length > 1).length));
  if (tokens < 3) return 0;
  // Modelo/capacidade diferentes = produtos diferentes (Galaxy A55 x A56, PS5 825GB x 1TB)
  const ma = modelTokens(a.title);
  const mb = modelTokens(b.title);
  if (ma.size && mb.size) {
    for (const x of ma) if (!mb.has(x)) return 0;
    for (const x of mb) if (!ma.has(x)) return 0;
  }
  const ba = brandOf(a.title);
  const bb = brandOf(b.title);
  if (ba && bb && ba !== bb) return 0;
  if (a.category && b.category && a.category !== 'Outros' && b.category !== 'Outros' && a.category !== b.category) return 0;
  // Um é kit/bundle/"+ 2 jogos" e o outro não: produtos diferentes (PS5 Digital x Bundle PS5 + 2 jogos)
  const KIT = /\b(bundle|combo|kit|pacote|\+\s*\d*\s*jogos?|com\s+\d+\s+jogos?|\+\s*jogo)\b|\+/i;
  if (KIT.test(a.title) !== KIT.test(b.title)) return 0;
  const sim = titleSimilarity(a.title, b.title);
  // Os dois títulos têm que ser parecidos nos dois sentidos (título curto não "cabe" dentro de um título longo de outro produto)
  const tok = (t) => new Set(String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1));
  const A = tok(a.title);
  const B = tok(b.title);
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  if (inter / Math.max(A.size, B.size) < 0.5) return 0;
  // Postadas muito longe no tempo: exige mais
  const hours = Math.abs((a.created_at || 0) - (b.created_at || 0)) / 3600000;
  const timeBonus = hours <= 6 ? 0.05 : hours <= 24 ? 0 : -0.05;
  if (a.price && b.price) {
    const diff = Math.abs(a.price - b.price) / Math.max(a.price, b.price);
    if (diff > 0.05) return 0;
    const score = sim + timeBonus + (diff <= 0.01 ? 0.05 : 0);
    return sim >= 0.75 && score >= 0.8 ? Math.min(1, score) : 0;
  }
  return sim + timeBonus >= 0.9 ? sim : 0;
}
// Mesma oferta vinda de duas fontes: uma completa a outra (parcelas, PIX, cupom, preço antigo, frete)
function mergeDetails(a, b) {
  const fill = db.prepare(`UPDATE offers SET installments = COALESCE(installments, ?), pix = MAX(COALESCE(pix, 0), ?), coupon = COALESCE(coupon, ?),
      old_price = COALESCE(old_price, ?), free_shipping = MAX(COALESCE(free_shipping, 0), ?) WHERE id = ?`);
  const samePrice = a.price && b.price && Math.abs(a.price - b.price) < 0.02;
  for (const [t, s] of [[a, b], [b, a]]) {
    fill.run(s.installments || null, samePrice && s.pix ? 1 : 0, s.coupon || null, s.old_price && s.old_price > (t.price || 0) ? s.old_price : null, s.free_shipping ? 1 : 0, t.id);
  }
}

export function crossMatch(offerId) {
  const o = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
  if (!o || !o.store) return 0;
  const since = Date.now() - MATCH_WINDOW;
  const configured = new Set(configuredStores(getConfig().credentials));
  const apply = (target, source) => {
    const status = configured.has(target.store) ? 'ok' : 'sem_afiliacao';
    db.prepare(`UPDATE offers SET product_url=?, product_key=?, status=?, image_url=COALESCE(image_url, ?), affiliate_url=NULL,
        resolve_note=?, updated_at=? WHERE id=? AND status='sem_link'`)
      .run(source.product_url, source.product_key, status, source.image_url, `link da loja achado na mesma oferta de outra fonte (${source.source_name || 'outro grupo'})`, Date.now(), target.id);
    mergeDetails(target, source);
    // Guarda o link travado dessa oferta como resolvido: o espelhamento que estava aguardando libera sozinho
    // Só quando o casamento é forte e não é item de lista: um casamento errado guardado na memória contamina os próximos posts
    try {
      if (!target.title.includes(' — ') && !source.title.includes(' — ') && sameOffer(target, source) >= 0.9) {
        for (const u of JSON.parse(target.original_url || '[]')) {
          if (/desconto\.games|descpromo\.com/i.test(u)) rememberLink(u, source.product_url, target.store, source.image_url, 'mesma oferta de outra fonte');
        }
      }
    } catch { /* segue */ }
  };
  if (o.status === 'sem_link') {
    const cands = db.prepare("SELECT * FROM offers WHERE store = ? AND product_url IS NOT NULL AND created_at > ? AND id != ? ORDER BY created_at DESC LIMIT 300").all(o.store, since, o.id);
    let best = null;
    let score = 0;
    for (const c of cands) { const s = sameOffer(o, c); if (s > score) { score = s; best = c; } }
    if (best) { apply(o, best); return 1; }
    return 0;
  }
  if (!o.product_url) return 0;
  const waiting = db.prepare("SELECT * FROM offers WHERE store = ? AND status = 'sem_link' AND created_at > ? AND id != ? LIMIT 300").all(o.store, since, o.id);
  let n = 0;
  for (const w of waiting) if (sameOffer(w, o)) { apply(w, o); n++; }
  return n;
}

// Achou a foto da loja (endereço da imagem, sem baixar): a cópia da foto do grupo não serve mais
function dropGroupPhoto(offerId) {
  if (getConfig().images?.groupPhoto === 'usar') return;
  const o = db.prepare("SELECT image_path FROM offers WHERE id = ? AND source = 'grupo' AND COALESCE(photo_ok, 0) = 0").get(offerId);
  if (!o?.image_path) return;
  db.prepare('UPDATE offers SET image_path = NULL WHERE id = ?').run(offerId);
  const still = db.prepare('SELECT 1 FROM offers WHERE image_path = ?').get(o.image_path);
  if (!still) fs.rm(path.join(IMAGES_DIR, o.image_path), { force: true }, () => {});
}

// Foto da própria loja (a foto que vem do grupo de origem costuma ter a marca e o QR code de outro grupo)
export async function fillStorePhoto(offerId) {
  const o = db.prepare('SELECT id, image_url, product_url, store FROM offers WHERE id = ?').get(offerId);
  if (!o || o.image_url || !o.product_url) return;
  // Amazon: a foto sai direto pelo código do produto (ASIN), sem abrir a página
  const asin = o.store === 'amazon' && amazonAsin(o.product_url);
  if (asin) {
    // Confere a foto: o atalho pelo código às vezes vem vazio; aí pega a foto da página do produto
    const { amazonPhoto } = await import('./amzphoto.js');
    const img = await amazonPhoto(asin);
    if (img) {
      db.prepare('UPDATE offers SET image_url = ?, photo_ok = 1 WHERE id = ? AND image_url IS NULL').run(img, offerId);
      dropGroupPhoto(offerId);
    }
    return;
  }
  if (o.store === 'mercadolivre') {
    try {
      const { mlPhoto } = await import('./photos.js');
      const img = await mlPhoto(o.product_url);
      db.prepare('UPDATE offers SET image_url = ? WHERE id = ?').run(img, offerId);
      dropGroupPhoto(offerId);
    } catch { /* sem sessão ou o ML recusou: o PhotoRunner tenta de novo e avisa se a sessão caiu */ }
    return;
  }
  try {
    const info = await fetchProductInfo(o.product_url);
    if (info?.image && /^https?:\/\//.test(info.image)) {
      db.prepare('UPDATE offers SET image_url = ? WHERE id = ?').run(info.image, offerId);
      dropGroupPhoto(offerId);
    }
  } catch { /* loja não deixou ler a página: segue sem foto da loja */ }
}

// ---------------- Entrada: mensagem de um grupo ----------------
const resolving = [];
let busy = false;
async function pump() {
  if (busy) return;
  busy = true;
  while (resolving.length) {
    const id = resolving.shift();
    try {
      await resolveOffer(id);
    } catch (e) {
      db.prepare("UPDATE offers SET status='erro', resolve_note=? WHERE id=?").run(e.message, id);
    }
  }
  busy = false;
}

export async function ingestMessage({ source, sourceName, text, getMedia, mediaType, storePreview }) {
  if (!text || text.length < 15) return null;
  // Aprende as assinaturas do grupo e tira a divulgação dele ("Marque #LowGames nas redes", "Siga nosso insta"...)
  try { const pr = await import('./promo.js'); pr.learnPromo(source, text); text = pr.stripPromo(text, source); } catch { /* segue */ }
  if (text.length < 15) return null;
  const coupon = parseCouponOnly(text);
  if (coupon) {
    db.prepare(`INSERT INTO coupons (created_at, store, code, description, source, source_name, discount, max_discount, min_value) VALUES (?, ?, ?, ?, 'grupo', ?, ?, ?, ?)
      ON CONFLICT(store, code) DO UPDATE SET created_at=excluded.created_at, active=1`).run(Date.now(), coupon.store, coupon.code, coupon.description, sourceName,
      coupon.discount, coupon.maxDiscount, coupon.minValue);
  }
  // O cupom que vem dentro da oferta fica só com aquela oferta (pode não valer para outros produtos da loja).
  // Se o grupo avisar que esgotou, ele sai da lista de cupons.
  try {
    const po = parseOfferText(text);
    if (po?.couponSoldOut) for (const code of po.couponSoldOut.split(' ou ')) db.prepare('UPDATE coupons SET active = 0 WHERE code = ?').run(code.toUpperCase());
  } catch { /* segue */ }
  // Post só de cupom (lista de cupons, cupom novo, esgotado) de grupo sem "Copiar textos de cupom": não entra no Feed
  // (senão a lista de cupons vira "ofertas" com foto de produto e pode sair sozinha)
  if (couponPostKind(text) && !(getConfig().couponGroups || []).includes(source)) return null;
  // Campanha / notícia (páginas de ofertas, categorias, cupons): vira UM card no Feed com arte própria
  const camp = detectCampaign(text);
  if (camp) return insertCampaign({ source, sourceName, text, camp });

  // Post com vários produtos (lista): cada item vira uma oferta no Feed
  const multi = splitMultiOffer(text);
  if (multi) {
    const bundle = 'b' + crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
    const ids = [];
    for (const it of multi.items) {
      const p = parseOfferText(it.text);
      const title = listItemTitle(multi.title, it.label);
      if (!title) continue;
      const id = insertGroupOffer({ source, sourceName, text: it.text, p: { ...p, title, store: it.store || p.store }, bundle, label: it.label });
      if (id) ids.push(id.id);
      if (id?.created) db.prepare('UPDATE offers SET note_text = ? WHERE id = ?').run(extractNotes(text, multi.title), id.id);
    }
    // A foto da lista (colagem) fica só para mostrar no Feed; não é usada para publicar (veja photoPolicy)
    const created = ids.filter((x) => !db.prepare('SELECT image_path FROM offers WHERE id = ?').get(x)?.image_path);
    if (created.length && getMedia && mediaType === 'image' && getConfig().images?.groupPhoto === 'usar') {
      try {
        const buf = await getMedia();
        if (buf && buf.length < 5 * 1024 * 1024) {
          const file = `${bundle}.jpg`;
          fs.writeFileSync(path.join(IMAGES_DIR, file), buf);
          for (const x of created) db.prepare('UPDATE offers SET image_path = ? WHERE id = ?').run(file, x);
        }
      } catch (e) {
        logEvent('feed', 'falha ao baixar foto', { bundle, error: e.message });
      }
    }
    return ids[0] || null;
  }

  const p = parseOfferText(text);
  if (!p?.title || (!p.price && !p.urls.length)) return null;
  if (coupon && !p.price) return null;
  const id = insertGroupOffer({ source, sourceName, text, p });
  if (id?.created) db.prepare('UPDATE offers SET note_text = ? WHERE id = ?').run(extractNotes(text, p.title), id.id);
  if (!id.created) return id.id;

  // Foto do post: só a da prévia de link direto da loja (é a foto da própria loja, em boa qualidade).
  // Foto enviada pelo grupo (com logo/faixa deles) não é guardada, a não ser que você escolha usar.
  const useGroup = getConfig().images?.groupPhoto === 'usar';
  if (getMedia && mediaType === 'image' && (storePreview || useGroup)) {
    try {
      const buf = await getMedia();
      if (buf && buf.length > 15000 && buf.length < 5 * 1024 * 1024) { // miniatura pequena (borrada) não serve
        const file = `${id.id}.jpg`;
        fs.writeFileSync(path.join(IMAGES_DIR, file), buf);
        db.prepare('UPDATE offers SET image_path = ?, photo_ok = ? WHERE id = ?').run(file, storePreview ? 1 : 0, id.id);
      }
    } catch (e) {
      logEvent('feed', 'falha ao baixar foto', { id: id.id, error: e.message });
    }
  }
  return id.id;
}

// Uma vez: posts de campanha das últimas 48 h que entraram como oferta comum viram card de campanha
export async function reclassifyCampaigns() {
  const rows = db.prepare("SELECT id, raw_text FROM offers WHERE created_at > ? AND kind IS NULL AND source = 'grupo' AND bundle_key IS NULL").all(Date.now() - 48 * 3600000);
  let n = 0;
  for (const r of rows) {
    const camp = detectCampaign(r.raw_text);
    if (!camp) continue;
    db.prepare("UPDATE offers SET kind = 'campanha', title = ?, coupon = ?, original_url = ?, product_url = NULL, affiliate_url = NULL, category = 'Campanhas' WHERE id = ?")
      .run(camp.title, camp.coupons.join(' ou ') || null, JSON.stringify(camp.links), r.id);
    try {
      const { renderCampaign } = await import('./art.js');
      const file = `camp-${r.id}.png`;
      fs.writeFileSync(path.join(IMAGES_DIR, file), await renderCampaign(camp));
      db.prepare('UPDATE offers SET image_path = ?, image_url = NULL, photo_ok = 1 WHERE id = ?').run(file, r.id);
    } catch { /* sem arte */ }
    n++;
  }
  return n;
}

// Desfaz a campanha de quem é oferta de produto (tinha preço): lê de novo e manda resolver
export function unclassifyWrongCampaigns() {
  const rows = db.prepare("SELECT id, raw_text FROM offers WHERE kind = 'campanha' AND created_at > ?").all(Date.now() - 72 * 3600000);
  let n = 0;
  for (const r of rows) {
    if (detectCampaign(r.raw_text)) continue;
    const p = parseOfferText(r.raw_text);
    if (!p?.title) continue;
    const { category } = categorize(p.title);
    db.prepare(`UPDATE offers SET kind = NULL, title = ?, store = ?, category = ?, price = ?, coupon = ?, installments = ?, pix = ?, original_url = ?,
        image_path = NULL, photo_ok = 0, status = 'pendente', resolve_note = NULL WHERE id = ?`)
      .run(p.title, p.store, category, p.price ?? null, p.coupon, p.installments, p.pix ? 1 : 0, JSON.stringify(p.urls.map((u) => u.url)), r.id);
    resolving.push(r.id);
    n++;
  }
  if (n) pump();
  return n;
}

async function insertCampaign({ source, sourceName, text, camp }) {
  const dedupe = `camp|${titleKey(camp.store, camp.title)}`;
  const dup = db.prepare('SELECT id FROM offers WHERE dedupe_key = ? AND created_at > ?').get(dedupe, Date.now() - 6 * 3600000);
  if (dup) return dup.id;
  const now = Date.now();
  const configured = new Set(configuredStores(getConfig().credentials));
  const info = db.prepare(`INSERT INTO offers (created_at, updated_at, source, source_jid, source_name, raw_text, title, store, category, is_games,
      coupon, original_url, status, dedupe_key, kind, resolve_note) VALUES (?, ?, 'grupo', ?, ?, ?, ?, ?, 'Campanhas', 0, ?, ?, ?, ?, 'campanha', ?)`)
    .run(now, now, source, sourceName, text, camp.title, camp.store, camp.coupons.join(' ou ') || null, JSON.stringify(camp.links),
      camp.store && !configured.has(camp.store) ? 'sem_afiliacao' : 'ok', dedupe, 'campanha/notícia: os links são convertidos na hora de publicar');
  const id = Number(info.lastInsertRowid);
  try {
    const { renderCampaign } = await import('./art.js');
    const buf = await renderCampaign(camp);
    const file = `camp-${id}.png`;
    fs.writeFileSync(path.join(IMAGES_DIR, file), buf);
    db.prepare('UPDATE offers SET image_path = ?, photo_ok = 1 WHERE id = ?').run(file, id);
  } catch (e) { logEvent('feed', 'falha na arte da campanha', { id, error: e.message }); }
  return id;
}

// Grava a oferta lida de um grupo (com proteção contra repetida nas últimas 6h) e manda resolver o link
function insertGroupOffer({ source, sourceName, text, p, bundle = null, label = null }) {
  const { category, isGames } = categorize(p.title);
  const dedupe = `${titleKey(p.store, p.title)}|${p.price ?? ''}`;
  const dup = db.prepare('SELECT id FROM offers WHERE dedupe_key = ? AND created_at > ?').get(dedupe, Date.now() - 6 * 3600000);
  if (dup) return { id: dup.id, created: false };
  const now = Date.now();
  const info = db.prepare(`INSERT INTO offers (created_at, updated_at, source, source_jid, source_name, raw_text, title, store, category, is_games,
      price, old_price, discount, coupon, installments, free_shipping, original_url, status, dedupe_key, bundle_key, list_label, pix)
      VALUES (?, ?, 'grupo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendente', ?, ?, ?, ?)`)
    .run(now, now, source, sourceName, text, p.title, p.store, category, isGames ? 1 : 0, p.price ?? null, p.oldPrice ?? null,
      p.discount ?? null, p.coupon, p.installments, p.freeShipping ? 1 : 0, JSON.stringify((p.urls || []).map((u) => u.url)), dedupe, bundle, label, p.pix ? 1 : 0);
  const id = Number(info.lastInsertRowid);
  resolving.push(id);
  pump();
  return { id, created: true };
}

// Oferta criada à mão ou pelo garimpo da Shopee
export function addOffer(o) {
  const now = Date.now();
  const { category, isGames } = categorize(o.title || '');
  const key = o.productKey || productKeyFor(o.store, o.productUrl) || titleKey(o.store, o.title);
  const info = db.prepare(`INSERT INTO offers (created_at, updated_at, source, source_name, title, store, category, is_games, price, old_price,
      discount, coupon, installments, free_shipping, image_url, image_path, product_url, product_key, affiliate_url, status, dedupe_key, raw_text, pix)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(now, now, o.source || 'manual', o.sourceName || null, o.title, o.store, o.category || category, isGames ? 1 : 0,
      o.price ?? null, o.oldPrice ?? null, o.discount ?? (o.oldPrice && o.price ? Math.round((1 - o.price / o.oldPrice) * 100) : null),
      o.coupon || null, o.installments || null, o.freeShipping ? 1 : 0, o.image || null, o.imagePath || null, o.productUrl || null, key,
      o.affiliateUrl || null, o.status || 'ok', `${key}|${o.price ?? ''}`, o.rawText || null, o.pix ? 1 : 0);
  recordPrice(key, o.price);
  const { badge, drop } = computeBadge(key, o.price);
  db.prepare('UPDATE offers SET badge=?, badge_drop=? WHERE id=?').run(badge, drop, info.lastInsertRowid);
  return info.lastInsertRowid;
}

// ---------------- Consulta do Feed ----------------
export function listFeed(q = {}) {
  const where = [];
  const args = [];
  const hours = Number(q.hours || 24);
  where.push('created_at > ?');
  args.push(Date.now() - hours * 3600000);
  if (q.status === 'prontas') where.push("status = 'ok'");
  else if (q.status === 'sem_link') where.push("status = 'sem_link'");
  else if (q.status === 'todas_afiliaveis') where.push("status != 'sem_afiliacao' AND status != 'ignorada'");
  else if (q.status === 'sem_afiliacao') where.push("status = 'sem_afiliacao'");
  const multi = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (multi(q.store).length) { const v = multi(q.store); where.push(`store IN (${v.map(() => '?').join(',')})`); args.push(...v); }
  if (multi(q.category).length) { const v = multi(q.category); where.push(`category IN (${v.map(() => '?').join(',')})`); args.push(...v); }
  if (q.since) { where.push('created_at > ?'); args.push(Number(q.since)); }
  if (q.games === '1') where.push('is_games = 1');
  if (q.badge) { where.push('badge = ?'); args.push(q.badge); }
  if (q.minDiscount) { where.push('discount >= ?'); args.push(Number(q.minDiscount)); }
  if (q.minPrice) { where.push('price >= ?'); args.push(Number(q.minPrice)); }
  if (q.maxPrice) { where.push('price <= ?'); args.push(Number(q.maxPrice)); }
  if (q.q) { where.push('title LIKE ?'); args.push(`%${q.q}%`); }
  if (q.source) { where.push('source_jid = ?'); args.push(q.source); }
  if (q.published === '1') where.push('published_count > 0');
  // Abas do Feed: Geral = ofertas dos grupos (e capturadas uma a uma); Garimpo = ofertas garimpadas pela extensão, por loja
  if (q.origin === 'geral' || q.origin === '' || q.origin == null) { where.push("source NOT IN ('garimpo', 'ml_hub')"); }
  else if (q.origin === 'garimpo_dia') {
    // Garimpo do Dia: tudo o que foi garimpado hoje (desde a meia-noite de Brasília), de todas as lojas
    const day = 86400000; const br = 3 * 3600000;
    where.push("source = 'garimpo'", 'created_at >= ?'); args.push(Date.now() - ((Date.now() - br) % day));
  }
  else if (String(q.origin).startsWith('garimpo')) { where.push("source = 'garimpo'"); const st = String(q.origin).split(':')[1]; if (st) { where.push('store = ?'); args.push(st); } }
  else if (q.origin !== 'todas') { where.push('source = ?'); args.push(q.origin); }
  const order = q.published === '1' ? 'last_published_at DESC' : q.sort === 'desconto' ? 'discount DESC NULLS LAST, created_at DESC'
    : q.sort === 'menor_preco' ? 'price ASC NULLS LAST' : 'created_at DESC';
  const limit = Math.min(Number(q.limit || 40), 200);
  const offset = Number(q.offset || 0);
  const rows = db.prepare(`SELECT * FROM offers WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) n FROM offers WHERE ${where.join(' AND ')}`).get(...args).n;
  // Cupons da loja que chegaram nos grupos (últimas 48h, ativos) e que podem valer para a oferta
  const cps = db.prepare(`SELECT store, code, discount, min_value, max_discount FROM coupons WHERE active = 1 AND created_at > ?
      AND (valid_until IS NULL OR valid_until > ?) ORDER BY created_at DESC LIMIT 200`).all(Date.now() - 48 * 3600000, Date.now());
  const sugg = (r) => (r.coupon ? [] : cps.filter((c) => c.store && c.store === r.store && (!c.min_value || !r.price || r.price >= Number(String(c.min_value).replace(/[^\d,]/g, '').replace(',', '.')) || 0)).slice(0, 3));
  const knownOf = (r) => (r.kind === 'campanha' ? JSON.parse(r.original_url || '[]').filter((u) => rememberedFinal(u)) : undefined);
  return { total, rows: rows.map((r) => ({ ...r, history: priceHistory(r.product_key, 60).slice(-20), storeCoupons: sugg(r), known: knownOf(r) })) };
}

// Reclassifica ofertas com categorias que não existem mais (ex.: depois de trocar a lista)
export function recategorizeOld() {
  const valid = new Set(CATEGORY_NAMES);
  const rows = db.prepare('SELECT id, title, category FROM offers').all().filter((r) => !valid.has(r.category));
  for (const r of rows) {
    const { category, isGames } = categorize(r.title || '');
    db.prepare('UPDATE offers SET category = ?, is_games = ? WHERE id = ?').run(category, isGames ? 1 : 0, r.id);
  }
  return rows.length;
}

// Ofertas da Amazon antigas sem foto: preenche pela foto do ASIN (não abre página nenhuma)
export function backfillAmazonPhotos() {
  db.prepare("UPDATE offers SET image_url = REPLACE(REPLACE(image_url, '._SL500_.', '._SCRMZZZZZZ_.'), '._SL1000_.', '._SCRMZZZZZZ_.') WHERE image_url LIKE '%m.media-amazon.com/images/P/%._SL%'").run();
  db.prepare("UPDATE resolved_links SET image_url = REPLACE(image_url, '._SL1000_.', '._SCRMZZZZZZ_.') WHERE image_url LIKE '%m.media-amazon.com/images/P/%._SL1000_.%'").run();
  // As fotos da Amazon são conferidas pelo PhotoRunner (checkAmazonPhotos), que troca as vazias
  return 0;
}

// Shopee com link travado (desconto.games): acha o mesmo produto pela API de afiliados da Shopee (nome + preço)
// e resolve sozinho, sem você abrir o link. Só aceita quando o nome bate bem e o preço é o mesmo (até 5%).
const shopeeTried = new Set();
export async function shopeeAutoMatch(limit = 8) {
  const cred = getConfig().credentials?.shopee;
  if (!cred?.appId || !cred?.secret) return 0;
  const { searchShopee } = await import('./search.js');
  const rows = db.prepare("SELECT * FROM offers WHERE store = 'shopee' AND status = 'sem_link' AND title IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 40")
    .all(Date.now() - 12 * 3600000).filter((o) => !shopeeTried.has(o.id)).slice(0, limit);
  let n = 0;
  for (const o of rows) {
    shopeeTried.add(o.id);
    // O preço do post costuma ser o preço COM cupom: o anúncio na Shopee aparece até ~45% mais caro
    const title = o.title.split(' — ')[0].trim();
    if (!o.price || /resgate|cupo/i.test(title)) continue;
    // A busca da Shopee não acha frases longas: tenta o nome todo e depois versões mais curtas (nome + plataforma)
    const words = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !/^(de|da|do|dos|das|com|para|e)$/i.test(w));
    const plat = (title.match(/\b(ps5|ps4|xbox series [xs]|xbox|nintendo switch 2|switch 2|switch|pc)\b/i) || [])[0] || '';
    const keys = [...new Set([title.slice(0, 80), words.slice(0, 5).join(' '), `${words.slice(0, 3).join(' ')} ${plat}`.trim(), `${words.slice(0, 2).join(' ')} ${plat}`.trim(), words[0] && plat ? `${words[0]} ${plat}` : ''])].filter(Boolean);
    let best = null;
    let score = 0;
    let gap = Infinity;
    let nodes = [];
    for (const k of keys) {
      try { nodes = await searchShopee(cred, k, { limit: 20, sortType: 1 }); } catch (e) { console.error('[shopee auto]', e.message); break; }
      for (const nd of nodes) {
        const sim = titleSimilarity(title, nd.title);
        if (sim < 0.85 || !nd.price || nd.price < o.price * 0.95 || nd.price > o.price * 1.45) continue;
        const g = Math.abs(nd.price - o.price);
        if (sim > score + 0.05 || (sim >= score - 0.05 && g < gap)) { best = nd; score = Math.max(score, sim); gap = g; }
      }
      if (best) break;
    }
    if (!best?.url) {
      const top = nodes.map((nd) => [nd.title, nd.price, titleSimilarity(o.title, nd.title)]).sort((x, y) => y[2] - x[2])[0];
      logEvent('shopee', 'não achei o mesmo produto pela API', { offer: o.id, title: o.title, price: o.price, melhor: top ? { title: top[0], price: top[1], sim: Math.round(top[2] * 100) } : null });
      continue;
    }
    logEvent('shopee', 'link travado resolvido pela API (nome + preço)', { offer: o.id, title: o.title, achado: best.title, sim: Math.round(score * 100) });
    db.prepare(`UPDATE offers SET product_url=?, product_key=?, status='ok', image_url=COALESCE(image_url, ?), affiliate_url=NULL, resolve_note=?, updated_at=?
        WHERE id=? AND status='sem_link'`).run(best.url, best.productKey, best.image, `achado na Shopee pelo nome e preço (${Math.round(score * 100)}% parecido)`, Date.now(), o.id);
    try {
      const locked = JSON.parse(o.original_url || '[]').filter((u) => /desconto\.games|descpromo\.com/i.test(u));
      if (locked.length === 1) rememberLink(locked[0], best.url, 'shopee', best.image, 'achado na Shopee pelo nome');
    } catch { /* segue */ }
    n++;
  }
  return n;
}

export function crossMatchAll() {
  const rows = db.prepare("SELECT id FROM offers WHERE status = 'sem_link' AND created_at > ?").all(Date.now() - MATCH_WINDOW);
  return rows.reduce((n, r) => n + crossMatch(r.id), 0);
}

// Uma vez: apaga as fotos de grupo guardadas antes (com logo/faixa de outros grupos). Fica só a foto da loja.
export function resetGroupPhotos() {
  const cfg = getConfig();
  if (cfg.images?.groupPhoto === 'usar') return 0;
  const rows = db.prepare("SELECT id, image_path FROM offers WHERE source = 'grupo' AND image_path IS NOT NULL").all();
  for (const r of rows) {
    db.prepare('UPDATE offers SET image_path = NULL, photo_ok = 0 WHERE id = ?').run(r.id);
    if (!db.prepare('SELECT 1 FROM offers WHERE image_path = ?').get(r.image_path)) fs.rm(path.join(IMAGES_DIR, r.image_path), { force: true }, () => {});
  }
  return rows.length;
}

// Amazon: foto em alta pelo código do produto. (O formato antigo ._SL1000_ devolvia só 160 px, por isso a foto
// saía pequena na arte; ._SCRMZZZZZZ_ devolve a foto original da loja, 1000 a 2500 px.)
export const amazonImage = (asin) => `https://m.media-amazon.com/images/P/${asin}.01._SCRMZZZZZZ_.jpg`;


// Post com vários itens (ex.: 3 jogos) que ficou com TODOS os links resolvidos: publica junto, sozinho,
// como uma mensagem só com a colagem. Só para grupos de origem que NÃO são espelhados
// (os espelhados saem pelo espelhamento, no formato original, para não sair duas vezes).
export async function publishReadyBundles() {
  const cfg = getConfig();
  if (cfg.autoBundle === false) return 0;
  const mirrors = (cfg.mirrors || []).filter((m) => m.enabled && m.targets?.length);
  const targets = cfg.bundleTargets?.length ? cfg.bundleTargets : mirrors[0]?.targets || [];
  if (!targets.length) return 0;
  // Só listas que chegaram depois que a função foi ligada (não publica as antigas de uma vez)
  if (!cfg.autoBundleSince) saveConfig({ ...cfg, autoBundleSince: Date.now() });
  const since = Math.max(Date.now() - 6 * 3600000, cfg.autoBundleSince || Date.now());
  const keys = db.prepare(`SELECT bundle_key, source_jid FROM offers WHERE bundle_key IS NOT NULL AND created_at > ? GROUP BY bundle_key
      HAVING SUM(CASE WHEN status = 'ok' THEN 0 ELSE 1 END) = 0 AND SUM(COALESCE(published_count, 0)) = 0 AND COUNT(*) >= 2`).all(since);
  let n = 0;
  for (const k of keys) {
    if (mirrors.some((m) => m.sources.includes(k.source_jid))) continue; // espelhado: o espelhamento publica
    const ids = db.prepare('SELECT id FROM offers WHERE bundle_key = ? ORDER BY id').all(k.bundle_key).map((r) => r.id);
    try {
      const { publishList } = await import('./publish.js');
      await publishList(ids, { targets, image: 'colagem' });
      logEvent('feed', `lista publicada sozinha (todos os links resolvidos): ${ids.length} itens`);
      n++;
    } catch (e) {
      db.prepare('UPDATE offers SET published_count = -1 WHERE bundle_key = ?').run(k.bundle_key); // não tenta de novo
      logEvent('feed', 'lista pronta não foi publicada', { error: e.message });
    }
  }
  return n;
}

// Uma vez: ofertas que acharam o link pela mesma oferta de outro grupo (antes de existir a memória) liberam o espelho
export function rememberCrossMatched() {
  const rows = db.prepare("SELECT original_url, product_url, store, image_url FROM offers WHERE resolve_note LIKE '%mesma oferta de outra fonte%' AND product_url IS NOT NULL AND created_at > ?").all(Date.now() - 12 * 3600000);
  let n = 0;
  for (const r of rows) {
    try { for (const u of JSON.parse(r.original_url || '[]')) if (/desconto\.games|descpromo\.com/i.test(u)) { rememberLink(u, r.product_url, r.store, r.image_url, 'mesma oferta de outra fonte'); n++; } } catch { /* segue */ }
  }
  return n;
}
