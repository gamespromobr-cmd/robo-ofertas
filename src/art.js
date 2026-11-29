// Artes das ofertas (templates de imagem): versão WhatsApp/Telegram (quadrada) e Instagram (vertical).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { IMAGES_DIR } from './db.js';
import { getConfig } from './store.js';

const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
for (const [file, w] of [['400Regular', 'Regular'], ['600SemiBold', 'SemiBold'], ['700Bold', 'Bold'], ['800ExtraBold', 'ExtraBold']]) {
  GlobalFonts.registerFromPath(path.join(ASSETS, 'fonts', `Poppins_${file}.ttf`), `Poppins ${w}`);
}
let LOGO = null;
let SYMBOL = null;
async function logos() {
  if (!LOGO) LOGO = await loadImage(fs.readFileSync(path.join(ASSETS, 'logo-horizontal-branco.png')));
  if (!SYMBOL) SYMBOL = await loadImage(fs.readFileSync(path.join(ASSETS, 'simbolo-branco.png')));
  return { LOGO, SYMBOL };
}

export const ART_TEMPLATES = {
  noite: { name: 'Noite Ciano', bg: '#0B1220', band: '#22D3EE', bandText: '#0B1220', card: '#FFFFFF', title: '#0B1220', price: '#0B1220', pricePill: '#22D3EE', accent: '#22D3EE', foot: '#FFFFFF' },
  ciano: { name: 'Ciano', bg: '#22D3EE', band: '#0B1220', bandText: '#22D3EE', card: '#FFFFFF', title: '#0B1220', price: '#FFFFFF', pricePill: '#0B1220', accent: '#0B1220', foot: '#0B1220' },
  claro: { name: 'Claro', bg: '#EEF6FA', band: '#0B1220', bandText: '#FFFFFF', card: '#FFFFFF', title: '#0B1220', price: '#FFFFFF', pricePill: '#0E7490', accent: '#0E7490', foot: '#0B1220' },
  cabecalho: { name: 'Foto + Cabeçalho', bg: '#FFFFFF', band: null, card: '#FFFFFF', title: '#0B1220', price: '#0E7490', pricePill: null, accent: '#0E7490', foot: '#0B1220' },
  produto: { name: 'Produto + Texto', bg: '#FFFFFF', band: null, card: '#FFFFFF', title: '#0B1220', price: '#0E7490', pricePill: null, accent: '#0E7490', foot: '#0B1220' },
};

const brl = (n) => 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrap(ctx, text, maxW, maxLines) {
  const words = String(text || '').split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && line) {
      lines.push(line);
      line = w;
      if (lines.length === maxLines) break;
    } else line = test;
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    let last = lines[maxLines - 1];
    while (ctx.measureText(last + '…').width > maxW && last.length > 3) last = last.slice(0, -1);
    lines[maxLines - 1] = last.replace(/\s+\S*$/, '') + '…';
  }
  return lines;
}

function drawContain(ctx, img, x, y, w, h) {
  const r = Math.min(w / img.width, h / img.height);
  const dw = img.width * r;
  const dh = img.height * r;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

async function productImage(offer) {
  try {
    if (offer.image_path) return await loadImage(fs.readFileSync(path.join(IMAGES_DIR, offer.image_path)));
    if (offer.image_url) {
      const r = await fetch(offer.image_url, { signal: AbortSignal.timeout(15000) });
      if (r.ok) return await loadImage(Buffer.from(await r.arrayBuffer()));
    }
  } catch { /* sem foto */ }
  return null;
}

const BADGE_TXT = { imperdivel: 'MENOR PREÇO JÁ VISTO', excelente: 'BAIXOU MUITO', bom: 'BAIXOU' };

/**
 * Gera a arte. format: 'whatsapp' (1080x1080) | 'instagram' (1080x1920).
 * Retorna o Buffer PNG.
 */
export async function renderArt(offer, { template = 'noite', format = 'whatsapp', watermark = false, headline } = {}) {
  if (template === 'cabecalho') return renderHeaderPhoto(offer, { format });
  const t = ART_TEMPLATES[template] || ART_TEMPLATES.noite;
  const W = 1080;
  const H = format === 'instagram' ? 1920 : 1080;
  const ig = format === 'instagram';
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  const { LOGO, SYMBOL } = await logos();
  const img = await productImage(offer);

  ctx.fillStyle = t.bg;
  ctx.fillRect(0, 0, W, H);

  let y = 0;
  // Faixa do topo com o logo e a chamada
  if (t.band) {
    const bandH = ig ? 230 : 150;
    ctx.fillStyle = t.bg;
    ctx.fillRect(0, 0, W, bandH);
    const lw = ig ? 340 : 250;
    const lh = (LOGO.height / LOGO.width) * lw;
    if (template === 'claro') {
      ctx.fillStyle = '#0B1220';
      ctx.fillRect(0, 0, W, bandH);
    }
    ctx.drawImage(LOGO, 50, (bandH - lh) / 2, lw, lh);
    const head = (headline || BADGE_TXT[offer.badge] || 'BAIXOU!').toUpperCase();
    ctx.font = `${ig ? 46 : 36}px "Poppins ExtraBold"`;
    const hw = ctx.measureText(head).width + 56;
    const hh = ig ? 84 : 66;
    roundRect(ctx, W - 50 - hw, (bandH - hh) / 2, hw, hh, hh / 2);
    ctx.fillStyle = t.band;
    ctx.fill();
    ctx.fillStyle = t.bandText;
    ctx.textBaseline = 'middle';
    ctx.fillText(head, W - 50 - hw + 28, bandH / 2 + 2);
    y = bandH;
  }

  // Cartão branco com a foto
  const pad = 50;
  const cardY = y + (t.band ? 10 : 50);
  const cardH = ig ? 860 : (offer.installments ? 450 : 480);
  roundRect(ctx, pad, cardY, W - pad * 2, cardH, 36);
  ctx.fillStyle = t.card;
  ctx.fill();
  if (img) drawContain(ctx, img, pad + 40, cardY + 40, W - pad * 2 - 80, cardH - 80);
  else {
    ctx.fillStyle = '#94A3B8';
    ctx.font = '40px "Poppins SemiBold"';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText('sem foto', W / 2, cardY + cardH / 2);
    ctx.textAlign = 'left';
  }
  const disc = offer.discount || (offer.old_price && offer.price ? Math.round((1 - offer.price / offer.old_price) * 100) : null);
  if (disc && disc > 0) {
    ctx.font = `${ig ? 52 : 44}px "Poppins ExtraBold"`;
    const txt = `-${disc}%`;
    const dw = ctx.measureText(txt).width + 44;
    roundRect(ctx, W - pad - 30 - dw, cardY + 30, dw, ig ? 86 : 72, 18);
    ctx.fillStyle = '#0B1220';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, W - pad - 30 - dw + 22, cardY + 30 + (ig ? 45 : 38));
  }
  if (watermark) {
    const sw = ig ? 110 : 80;
    ctx.globalAlpha = 0.85;
    roundRect(ctx, pad + 26, cardY + cardH - sw - 46, sw + 20, sw + 20, 18);
    ctx.fillStyle = '#0B1220';
    ctx.fill();
    ctx.drawImage(SYMBOL, pad + 36, cardY + cardH - sw - 36, sw, (SYMBOL.height / SYMBOL.width) * sw);
    ctx.globalAlpha = 1;
  }

  // Título, preços, cupom
  y = cardY + cardH + (ig ? 60 : 36);
  const textColor = template === 'noite' ? '#FFFFFF' : t.title;
  ctx.fillStyle = textColor;
  ctx.textBaseline = 'top';
  ctx.font = `${ig ? 58 : 44}px "Poppins Bold"`;
  const lines = wrap(ctx, offer.title, W - pad * 2, ig ? 3 : 2);
  for (const l of lines) {
    ctx.fillText(l, pad, y);
    y += ig ? 76 : 58;
  }
  y += ig ? 20 : 10;

  if (offer.old_price && offer.old_price > (offer.price || 0)) {
    ctx.font = `${ig ? 42 : 34}px "Poppins Regular"`;
    ctx.fillStyle = template === 'noite' ? '#8A97B0' : '#64748B';
    const old = `De ${brl(offer.old_price)}`;
    ctx.fillText(old, pad, y);
    const ow = ctx.measureText(old).width;
    ctx.fillRect(pad, y + (ig ? 26 : 21), ow, 3);
    y += ig ? 60 : 46;
  }
  if (offer.price) {
    ctx.font = `${ig ? 96 : 76}px "Poppins ExtraBold"`;
    const p = brl(offer.price);
    const pw = ctx.measureText(p).width;
    if (t.pricePill) {
      roundRect(ctx, pad - 6, y - 6, pw + 52, ig ? 130 : 104, 22);
      ctx.fillStyle = t.pricePill;
      ctx.fill();
      ctx.fillStyle = template === 'noite' ? '#0B1220' : t.price;
      ctx.fillText(p, pad + 20, y + 10);
    } else {
      ctx.fillStyle = t.price;
      ctx.fillText(p, pad, y);
    }
    // Cupom à direita do preço
    if (offer.coupon) {
      ctx.font = `${ig ? 34 : 28}px "Poppins SemiBold"`;
      const label = 'CUPOM';
      const code = offer.coupon;
      ctx.font = `${ig ? 44 : 36}px "Poppins ExtraBold"`;
      const cw = Math.max(ctx.measureText(code).width, 120) + 48;
      const cx = W - pad - cw;
      const ch = ig ? 120 : 100;
      ctx.setLineDash([12, 8]);
      ctx.lineWidth = 4;
      ctx.strokeStyle = template === 'noite' ? '#22D3EE' : t.accent;
      roundRect(ctx, cx, y - 2, cw, ch, 16);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = template === 'noite' ? '#8A97B0' : '#475569';
      ctx.font = `${ig ? 28 : 22}px "Poppins SemiBold"`;
      ctx.fillText(label, cx + 24, y + 10);
      ctx.fillStyle = textColor;
      ctx.font = `${ig ? 44 : 36}px "Poppins ExtraBold"`;
      ctx.fillText(code, cx + 24, y + (ig ? 46 : 38));
    }
    y += ig ? 150 : 120;
  }
  if (offer.installments && y < H - (ig ? 320 : 60)) {
    ctx.font = `${ig ? 34 : 28}px "Poppins Regular"`;
    ctx.fillStyle = template === 'noite' ? '#C5D0E3' : '#475569';
    ctx.fillText(offer.installments, pad, y);
    y += ig ? 56 : 44;
  }

  // Botão (só no vertical) e rodapé
  if (ig) {
    const by = H - 260;
    roundRect(ctx, pad, by, W - pad * 2, 130, 65);
    ctx.fillStyle = template === 'noite' ? '#22D3EE' : '#0B1220';
    ctx.fill();
    ctx.fillStyle = template === 'noite' ? '#0B1220' : '#FFFFFF';
    ctx.font = '54px "Poppins ExtraBold"';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PEGAR OFERTA', W / 2, by + 68);
    ctx.font = '30px "Poppins Regular"';
    ctx.fillStyle = template === 'noite' ? '#8A97B0' : '#475569';
    ctx.fillText('Link na bio · gamespromo.com.br', W / 2, H - 80);
    ctx.textAlign = 'left';
  } else if (template === 'produto') {
    ctx.font = '26px "Poppins Regular"';
    ctx.fillStyle = '#94A3B8';
    ctx.textBaseline = 'bottom';
    ctx.fillText('gamespromo.com.br', pad, H - 24);
  }
  return c.toBuffer('image/png');
}

// Salva a arte em data/images e devolve o nome do arquivo
export async function artFileFor(offer, opts = {}) {
  const fmt = opts.format || 'whatsapp';
  const name = `art-${offer.id}-${opts.template || 'noite'}-${fmt}.png`;
  const buf = await renderArt(offer, opts);
  fs.writeFileSync(path.join(IMAGES_DIR, name), buf);
  return name;
}

// ---------------- Cabeçalho (faixa do topo) ----------------
// Tamanho recomendado da faixa: 1080 x 270 px (4:1), PNG. Sem faixa enviada, usa a faixa padrão da marca.
export const HEADER_SIZE = { w: 1080, h: 270 };

export async function defaultHeader() {
  const cfg = getConfig();
  const { LOGO } = await logos();
  const W = HEADER_SIZE.w;
  const H = HEADER_SIZE.h;
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0B1220';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#22D3EE';
  ctx.fillRect(0, H - 14, W, 14);
  const lw = 330;
  const lh = (LOGO.height / LOGO.width) * lw;
  ctx.drawImage(LOGO, 50, (H - 14 - lh) / 2, lw, lh);
  // Selo "OFERTAS" e o endereço dos grupos/site à direita
  ctx.font = '52px "Poppins ExtraBold"';
  const head = 'OFERTAS';
  const hw = ctx.measureText(head).width + 64;
  const hx = W - 50 - hw;
  roundRect(ctx, hx, 52, hw, 88, 44);
  ctx.fillStyle = '#22D3EE';
  ctx.fill();
  ctx.fillStyle = '#0B1220';
  ctx.textBaseline = 'middle';
  ctx.fillText(head, hx + 32, 98);
  const site = String(cfg.profile?.site || 'gamespromo.com.br').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  const ig = cfg.profile?.instagram ? '@' + String(cfg.profile.instagram).replace(/^@/, '') : '';
  ctx.font = '30px "Poppins SemiBold"';
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'right';
  ctx.fillText([site, ig].filter(Boolean).join('  ·  '), W - 50, 192);
  ctx.textAlign = 'left';
  return c;
}

let headerCache = { key: null, img: null };
export async function headerImage() {
  const file = getConfig().images?.header;
  const key = file || '__padrao__';
  if (headerCache.key === key && headerCache.img) return headerCache.img;
  let img = null;
  if (file) {
    try {
      img = await loadImage(fs.readFileSync(path.join(IMAGES_DIR, path.basename(file))));
    } catch { img = null; }
  }
  if (!img) img = await defaultHeader();
  headerCache = { key, img };
  return img;
}
export function clearHeaderCache() { headerCache = { key: null, img: null }; }

// Faixa no topo, fundo branco e a foto do produto embaixo (WhatsApp 1080x1080; Instagram 1080x1920 com nome e preço)
async function renderHeaderPhoto(offer, { format = 'whatsapp' } = {}) {
  const ig = format === 'instagram';
  const W = 1080;
  const H = ig ? 1920 : 1080;
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  const header = await headerImage();
  const hh = Math.min(H * 0.32, (header.height / header.width) * W);
  ctx.drawImage(header, 0, 0, W, hh);
  const img = await productImage(offer);
  const photoBottom = ig ? 1340 : H - 50;
  if (img) drawContain(ctx, img, 90, hh + 50, W - 180, photoBottom - hh - 50);
  if (ig) {
    let y = 1390;
    ctx.fillStyle = '#0B1220';
    ctx.textBaseline = 'top';
    ctx.font = '54px "Poppins Bold"';
    for (const l of wrap(ctx, offer.title, W - 100, 2)) { ctx.fillText(l, 50, y); y += 70; }
    if (offer.price) {
      ctx.font = '92px "Poppins ExtraBold"';
      ctx.fillStyle = '#0E7490';
      ctx.fillText(brl(offer.price), 50, y + 20);
    }
    ctx.fillStyle = '#0B1220';
    ctx.fillRect(0, H - 110, W, 110);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '34px "Poppins SemiBold"';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Link na bio', W / 2, H - 55);
    ctx.textAlign = 'left';
  }
  return c.toBuffer('image/png');
}

// ---------------- Colagem para listas (várias ofertas numa mensagem) ----------------
export async function renderCollage(offers, { format = 'whatsapp' } = {}) {
  const W = 1080;
  const H = format === 'instagram' ? 1920 : 1080;
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  const header = await headerImage();
  const hh = Math.min(H * 0.32, (header.height / header.width) * W);
  ctx.drawImage(header, 0, 0, W, hh);
  // Fotos diferentes (a mesma foto repetida não entra duas vezes)
  const imgs = [];
  const seen = new Set();
  for (const o of offers) {
    const k = o.image_path || o.image_url;
    if (!k || seen.has(k)) continue;
    seen.add(k);
    const im = await productImage(o);
    if (im) imgs.push(im);
    if (imgs.length === 6) break;
  }
  const top = hh + 30;
  const areaH = H - top - 30;
  const n = imgs.length;
  if (!n) return c.toBuffer('image/png');
  const cols = n === 1 ? 1 : n <= 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const cw = (W - 60) / cols;
  const ch = areaH / rows;
  imgs.forEach((im, i) => {
    const r = Math.floor(i / cols);
    let col = i % cols;
    // Última linha incompleta fica centralizada
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const offset = ((cols - inRow) * cw) / 2;
    drawContain(ctx, im, 30 + offset + col * cw + 20, top + r * ch + 15, cw - 40, ch - 30);
  });
  return c.toBuffer('image/png');
}

export async function collageFile(offers, opts = {}) {
  const name = `lista-${Date.now()}-${offers.map((o) => o.id).slice(0, 4).join('-')}.png`;
  fs.writeFileSync(path.join(IMAGES_DIR, name), await renderCollage(offers, opts));
  return name;
}
