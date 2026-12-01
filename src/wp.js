// Publicar a oferta no site (WordPress, tipo de conteúdo "oferta") usando senha de aplicativo.
import { safeFetch } from './netguard.js';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from './store.js';
import { IMAGES_DIR, db } from './db.js';

function auth(cfg) {
  const w = cfg.wordpress || {};
  if (!w.enabled || !w.url || !w.user || !w.appPassword) throw new Error('publicação no site desligada ou sem senha de aplicativo');
  return { base: w.url.replace(/\/$/, '') + '/wp-json/wp/v2', header: 'Basic ' + Buffer.from(`${w.user}:${w.appPassword.replace(/\s+/g, '')}`).toString('base64'), w };
}

async function wpFetch(a, p, opts = {}) {
  const res = await fetch(a.base + p, { ...opts, headers: { authorization: a.header, ...(opts.headers || {}) }, signal: AbortSignal.timeout(30000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`WordPress ${res.status}: ${json.message || JSON.stringify(json).slice(0, 150)}`);
  return json;
}

async function lojaTerm(a, name) {
  if (!name) return null;
  const found = await wpFetch(a, `/loja?search=${encodeURIComponent(name)}&per_page=5`);
  const exact = found.find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (exact) return exact.id;
  const created = await wpFetch(a, '/loja', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  return created.id;
}

async function uploadImage(a, offer) {
  let buf;
  if (offer.image_path) buf = fs.readFileSync(path.join(IMAGES_DIR, offer.image_path));
  else if (offer.image_url) {
    const r = await safeFetch(offer.image_url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    buf = Buffer.from(await r.arrayBuffer());
  } else return null;
  if (buf.length < 3000) return null; // imagem vazia / 1x1
  // Foto grande da loja (até 2500 px): reduz para 1200 px antes de mandar para o site
  try {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(buf);
    if (img.width < 200) return null;
    const s = Math.min(1, 1200 / Math.max(img.width, img.height));
    const c = createCanvas(Math.round(img.width * s), Math.round(img.height * s));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    buf = await c.encode('jpeg', 85);
  } catch { /* manda como veio */ }
  const media = await wpFetch(a, '/media', {
    method: 'POST',
    headers: { 'content-type': 'image/jpeg', 'content-disposition': `attachment; filename="oferta-${offer.id}.jpg"` },
    body: buf,
  });
  return media.id;
}

const esc = (t) => String(t || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Descrição curta da oferta: "De R$ 499,90 por R$ 379,90 (24% OFF) na Amazon · em até 10x sem juros · Frete grátis · Cupom: GAMER10"
export function describe(offer, storeLabel, brl) {
  const parts = [];
  const old = offer.old_price && offer.old_price > (offer.price || 0) ? offer.old_price : null;
  const disc = offer.discount || (old ? Math.round((1 - offer.price / old) * 100) : null);
  parts.push(`${old ? `De ${brl(old)} por ` : 'Por '}${brl(offer.price)}${disc ? ` (${disc}% OFF)` : ''} ${['mercadolivre', 'aliexpress'].includes(offer.store) ? 'no' : 'na'} ${storeLabel(offer.store)}`.replace(/^Por R\$/, 'Por R$'));
  if (offer.pix) parts[0] = parts[0].replace(brl(offer.price), `${brl(offer.price)} no PIX`);
  if (offer.installments) parts.push((offer.pix ? 'ou ' : '') + String(offer.installments).replace(/^Em /, 'em '));
  if (offer.free_shipping) parts.push('Frete grátis');
  if (offer.coupon) parts.push(`Cupom: ${offer.coupon}`);
  return parts.join(' · ');
}

export const wpState = { metaOk: null };

// Tira do site (vai para a lixeira do WordPress, dá para restaurar por lá)
export async function trashWordpressPost(postId) {
  const a = auth(getConfig());
  await wpFetch(a, `/oferta/${postId}`, { method: 'DELETE' });
}

export async function publishToWordpress(offer, affiliateUrl, publicUrl) {
  const cfg = getConfig();
  const a = auth(cfg);
  const { storeLabel } = await import('./publish.js');
  const vars = {
    preco_num: offer.price ?? '', preco_antigo_num: offer.old_price ?? '', link_afiliado: affiliateUrl, link: publicUrl,
    cupom: offer.coupon || '', loja: storeLabel(offer.store), parcelamento: offer.installments || '', frete_gratis: offer.free_shipping ? '1' : '',
  };
  // Campos do tema gamespromo (functions.php): o preço aparece como texto no card, então vai formatado
  const brl = (n) => (n == null || n === '' ? '' : 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  let meta = {
    gp_link: publicUrl,
    gp_preco: brl(offer.price),
    gp_preco_antigo: offer.old_price && offer.old_price > (offer.price || 0) ? brl(offer.old_price) : '',
    gp_parcela: offer.installments || '',
    gp_cupom: offer.coupon || '',
    gp_menor_preco: offer.badge === 'imperdivel',
  };
  try {
    const map = JSON.parse(a.w.metaMap || '{}');
    for (const [k, v] of Object.entries(map)) meta[k] = String(v).replace(/\{(\w+)\}/g, (m, n) => vars[n] ?? '');
  } catch { /* mapa inválido: segue sem meta */ }
  const [featured, loja] = await Promise.all([uploadImage(a, offer).catch(() => null), lojaTerm(a, storeLabel(offer.store)).catch(() => null)]);
  const body = {
    title: offer.title,
    status: a.w.status || 'publish',
    excerpt: describe(offer, storeLabel, brl),
    content: `<p>${esc(describe(offer, storeLabel, brl))}</p><p><a href="${publicUrl}" rel="nofollow sponsored noopener" target="_blank">Ver oferta na ${storeLabel(offer.store)}</a></p><p><small>Preço e disponibilidade conferidos na hora da publicação e podem mudar a qualquer momento.</small></p>`,
    featured_media: featured || undefined,
    loja: loja ? [loja] : undefined,
    meta,
  };
  // Já está no site: atualiza o mesmo post (preço, link, foto)
  const existing = offer.wp_post_id > 0 ? offer.wp_post_id : null;
  const post = await wpFetch(a, existing ? `/oferta/${existing}` : '/oferta', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  // O tema só mostra preço e botão se os campos foram gravados: confere
  if (post.meta && !post.meta.gp_preco && meta.gp_preco) db.prepare("UPDATE offers SET resolve_note = COALESCE(resolve_note,'') || ' · site: o WordPress não gravou o preço (campos do tema fechados para a API)' WHERE id = ?").run(offer.id);
  wpState.metaOk = !!(post.meta && post.meta.gp_preco);
  db.prepare('UPDATE offers SET wp_post_id = ?, wp_link = ? WHERE id = ?').run(post.id, post.link, offer.id);
  return { id: post.id, link: post.link };
}
