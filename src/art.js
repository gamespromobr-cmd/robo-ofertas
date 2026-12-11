// Artes das ofertas (templates de imagem): versão WhatsApp/Telegram (quadrada) e Instagram (vertical).
import { safeFetch } from './netguard.js';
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

function drawContain(ctx, img, x, y, w, h, maxScale = Infinity) {
  // maxScale: não estica foto pequena demais (fica pixelada); ela fica menor e centralizada
  const r = Math.min(w / img.width, h / img.height, maxScale);
  const dw = img.width * r;
  const dh = img.height * r;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

// Corta a borda branca/transparente em volta do produto (as fotos das lojas vêm com muita sobra branca)
function trimWhite(img) {
  try {
    const w = img.width;
    const h = img.height;
    const c = createCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        const i = (y * w + x) * 4;
        const blank = d[i + 3] < 20 || (d[i] > 238 && d[i + 1] > 238 && d[i + 2] > 238);
        if (!blank) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
    }
    if (x1 < 0) return img;
    const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.03);
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
    const cw = x1 - x0 + 1;
    const ch = y1 - y0 + 1;
    if (cw * ch > w * h * 0.9) return img; // já ocupa quase tudo
    const out = createCanvas(cw, ch);
    out.getContext('2d').drawImage(c, x0, y0, cw, ch, 0, 0, cw, ch);
    return out;
  } catch { return img; }
}

async function productImage(offer) {
  try {
    if (offer.image_path) return trimWhite(await loadImage(fs.readFileSync(path.join(IMAGES_DIR, offer.image_path))));
    if (offer.image_url) {
      const r = await safeFetch(offer.image_url, { signal: AbortSignal.timeout(15000) });
      if (r.ok) return trimWhite(await loadImage(Buffer.from(await r.arrayBuffer())));
    }
  } catch { /* sem foto */ }
  return null;
}

const BADGE_TXT = { imperdivel: 'MENOR PREÇO JÁ VISTO', excelente: 'BAIXOU MUITO', bom: 'BAIXOU' };

/**
 * Gera a arte. format: 'whatsapp' (1080x1080) | 'instagram' (1080x1920).
 * Retorna o Buffer PNG.
 */
export async function renderArt(offer, { template = 'noite', format = 'whatsapp', watermark = false, headline, productSize } = {}) {
  if (template === 'cabecalho') return renderHeaderPhoto(offer, { format, productSize });
  const t = ART_TEMPLATES[template] || ART_TEMPLATES.noite;
  const W = 1080;
  const H = format === 'instagram' ? 1920 : 1080;
  const ig = format === 'instagram';
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  const { LOGO, SYMBOL } = await logos();
  const img = await productImage(offer);
  if (!img && offer.requireImage) return null;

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
  const cardH = ig ? (offer.coupon ? 860 : 1000) : (offer.coupon ? 600 : 700);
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

  // Sem preço na arte (o preço vai no texto da mensagem). Só o cupom, se tiver.
  if (offer.coupon) {
    const code = offer.coupon;
    ctx.font = `${ig ? 44 : 36}px "Poppins ExtraBold"`;
    const cw = Math.max(ctx.measureText(code).width, 120) + 48;
    const cx = pad;
    const ch = ig ? 120 : 100;
    ctx.setLineDash([12, 8]);
    ctx.lineWidth = 4;
    ctx.strokeStyle = template === 'noite' ? '#22D3EE' : t.accent;
    roundRect(ctx, cx, y - 2, cw, ch, 16);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = template === 'noite' ? '#8A97B0' : '#475569';
    ctx.font = `${ig ? 28 : 22}px "Poppins SemiBold"`;
    ctx.fillText('CUPOM', cx + 24, y + 10);
    ctx.fillStyle = textColor;
    ctx.font = `${ig ? 44 : 36}px "Poppins ExtraBold"`;
    ctx.fillText(code, cx + 24, y + (ig ? 46 : 38));
    y += ig ? 150 : 120;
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

export const HEADER_PRESETS = {
  padrao: { name: 'Padrão (Noite Ciano)', title: 'OFERTAS' },
  natal: { name: 'Natal', title: 'OFERTAS DE NATAL' },
  blackfriday: { name: 'Black Friday', title: 'BLACK FRIDAY' },
};

// Endereço que vai no QR code e no texto da faixa: link inteligente dos grupos, se ligado; senão o site
function headerLink(cfg) {
  const site = String(cfg.wordpress?.url || cfg.profile?.site || 'https://www.gamespromo.com.br').replace(/\/$/, '');
  return cfg.smartLink?.enabled ? `${/^https?:/.test(site) ? site : 'https://' + site}/r/grupos` : (/^https?:/.test(site) ? site : 'https://' + site);
}

export async function defaultHeader(preset = 'padrao') {
  const cfg = getConfig();
  const { LOGO } = await logos();
  const W = HEADER_SIZE.w;
  const H = HEADER_SIZE.h;
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  const theme = {
    padrao: { bg: ['#0B1220', '#13203A'], stripe: '#22D3EE', title: '#22D3EE', title2: null },
    natal: { bg: ['#7A0B1E', '#B3122E'], stripe: '#1F8A4C', title: '#FFFFFF', title2: '#FFD166' },
    blackfriday: { bg: ['#050505', '#1A1A1A'], stripe: '#FFB703', title: '#FFB703', title2: '#FFFFFF' },
  }[preset] || {};
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, theme.bg[0]);
  g.addColorStop(1, theme.bg[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  if (preset === 'natal') {
    // Neve e luzinhas
    let seed = 7;
    const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    for (let i = 0; i < 70; i++) {
      const x = rnd() * W;
      const y = rnd() * (H - 20);
      const r = 1.5 + rnd() * 3.5;
      if (x > 360 && x < 730) continue; // não suja o título
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    const colors = ['#FFD166', '#1F8A4C', '#FFFFFF', '#22D3EE'];
    for (let x = 18, i = 0; x < W; x += 36, i++) {
      ctx.fillStyle = colors[i % colors.length];
      ctx.beginPath(); ctx.arc(x, 12 + (i % 2) * 6, 6, 0, Math.PI * 2); ctx.fill();
    }
  }
  if (preset === 'blackfriday') {
    ctx.fillStyle = 'rgba(255,183,3,.08)';
    ctx.font = '160px "Poppins ExtraBold"';
    ctx.fillText('%', W * 0.52, H - 40);
  }
  ctx.fillStyle = theme.stripe;
  ctx.fillRect(0, H - 14, W, 14);
  // Logo (esquerda)
  const lw = 300;
  const lh = (LOGO.height / LOGO.width) * lw;
  ctx.drawImage(LOGO, 44, (H - 14 - lh) / 2, lw, lh);
  // QR code + endereço (direita, cartão branco)
  const link = headerLink(cfg);
  const boxW = 300;
  const boxX = W - 40 - boxW;
  roundRect(ctx, boxX, 34, boxW, H - 82, 22);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  try {
    const QR = (await import('qrcode')).default;
    const qr = await loadImage(await QR.toBuffer(link, { margin: 0, width: 140, errorCorrectionLevel: 'M' }));
    ctx.drawImage(qr, boxX + 16, 56, 140, 140);
  } catch { /* sem QR */ }
  ctx.fillStyle = '#0B1220';
  ctx.font = '22px "Poppins Bold"';
  ctx.textBaseline = 'middle';
  const short = link.replace(/^https?:\/\/(www\.)?/, '');
  const [host, ...rest] = short.split('/');
  ctx.fillText('Entre no', boxX + 170, 82);
  ctx.fillText('grupo', boxX + 170, 110);
  ctx.fillStyle = '#0E7490';
  const room = boxW - 170 - 14;
  let fs2 = 18;
  for (; fs2 > 9; fs2--) {
    ctx.font = `${fs2}px "Poppins SemiBold"`;
    if (ctx.measureText(host).width <= room) break;
  }
  ctx.fillText(host, boxX + 170, 150);
  if (rest.length) ctx.fillText('/' + rest.join('/'), boxX + 170, 174);
  // Título (centro)
  const title = HEADER_PRESETS[preset]?.title || 'OFERTAS';
  const cx = 44 + lw + 26;
  const maxW = boxX - cx - 24;
  let size = 64;
  ctx.font = `${size}px "Poppins ExtraBold"`;
  const words = title.split(' ');
  const lines = words.length > 1 && ctx.measureText(title).width > maxW ? [words.slice(0, -1).join(' '), words.at(-1)] : [title];
  for (;;) {
    ctx.font = `${size}px "Poppins ExtraBold"`;
    if (lines.every((l) => ctx.measureText(l).width <= maxW) || size <= 34) break;
    size -= 2;
  }
  const lineH = size * 1.05;
  let y = (H - 14) / 2 - ((lines.length - 1) * lineH) / 2;
  ctx.textAlign = 'center';
  lines.forEach((l, i) => {
    ctx.fillStyle = i === 1 && theme.title2 ? theme.title2 : theme.title;
    ctx.fillText(l, cx + maxW / 2, y);
    y += lineH;
  });
  ctx.textAlign = 'left';
  return c;
}

let headerCache = { key: null, img: null };
export function headerChoice() {
  const im = getConfig().images || {};
  return im.headerPreset || (im.header ? 'custom' : 'padrao');
}
export async function headerImage(preset = headerChoice()) {
  const file = getConfig().images?.header;
  const key = `${preset}|${file || ''}|${getConfig().smartLink?.enabled ? 1 : 0}`;
  if (headerCache.key === key && headerCache.img) return headerCache.img;
  let img = null;
  if (preset === 'custom' && file) {
    try {
      img = await loadImage(fs.readFileSync(path.join(IMAGES_DIR, path.basename(file))));
    } catch { img = null; }
  }
  if (!img) img = await defaultHeader(HEADER_PRESETS[preset] ? preset : 'padrao');
  headerCache = { key, img };
  return img;
}
export function clearHeaderCache() { headerCache = { key: null, img: null }; }

// Faixa no topo, fundo branco e a foto do produto embaixo (WhatsApp 1080x1080; Instagram 1080x1920 com nome e preço)
// productSize: 'grande' (ocupa a área toda) | 'medio' | 'pequeno' (mais margem branca em volta)
export const PRODUCT_SIZES = { grande: 1, medio: 0.78, pequeno: 0.6 };
async function renderHeaderPhoto(offer, { format = 'whatsapp', productSize = 'grande' } = {}) {
  const ig = format === 'instagram';
  const W = 1080;
  const H = ig ? 1920 : 1080;
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  const img = await productImage(offer);
  // Sem a foto do produto não monta arte (sairia só o cabeçalho, "sem foto")
  if (!img && offer.requireImage) return null;
  const header = await headerImage();
  const hh = Math.min(H * 0.32, (header.height / header.width) * W);
  ctx.drawImage(header, 0, 0, W, hh);
  const photoBottom = ig ? 1340 : H - 50;
  if (img) {
    const k = PRODUCT_SIZES[productSize] || 1;
    const bw = W - 120, bh = photoBottom - hh - 60;
    const w = bw * k, h = bh * k;
    drawContain(ctx, img, 60 + (bw - w) / 2, hh + 40 + (bh - h) / 2, w, h, 3 * k);
  }
  if (ig) {
    let y = 1390;
    ctx.fillStyle = '#0B1220';
    ctx.textBaseline = 'top';
    ctx.font = '54px "Poppins Bold"';
    for (const l of wrap(ctx, offer.title, W - 100, 2)) { ctx.fillText(l, 50, y); y += 70; }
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
export async function renderCollage(offers, opts = {}) {
  const { format = 'whatsapp', minPrice } = opts;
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
  if (!n && opts?.requireImage) return null;
  if (!n) return c.toBuffer('image/png');
  // Até 3 fotos: lado a lado numa linha só (bem grandes). 4: 2x2. 5 e 6: 3 por linha.
  const cols = n <= 3 ? n : n === 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const gap = n <= 3 ? 16 : 20;
  const cw = (W - 40) / cols;
  const ch = areaH / rows;
  imgs.forEach((im, i) => {
    const r = Math.floor(i / cols);
    const col = i % cols;
    // Última linha incompleta fica centralizada
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const offset = ((cols - inRow) * cw) / 2;
    drawContain(ctx, im, 20 + offset + col * cw + gap / 2, top + r * ch + 10, cw - gap, ch - 20, 8);
  });
  // Mais de uma oferta: etiqueta "A partir de R$ X" (o menor preço) no canto inferior direito
  const prices = offers.map((o) => Number(o.price)).filter((p) => p > 0);
  const min = Number(minPrice) > 0 ? Number(minPrice) : prices.length ? Math.min(...prices) : 0;
  if (offers.length > 1 && min > 0) priceTag(ctx, W, H, min);
  return c.toBuffer('image/png');
}

function priceTag(ctx, W, H, value) {
  const txt = value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\s/g, ' ');
  ctx.save();
  ctx.font = '800 54px Poppins';
  const pw = ctx.measureText(txt).width;
  const w = Math.max(pw, 200) + 64;
  const h = 118;
  const x = W - w - 28;
  const y = H - h - 28;
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, '#0B1220');
  g.addColorStop(1, '#16233D');
  ctx.fillStyle = g;
  roundRect(ctx, x, y, w, h, 26);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.save();
  roundRect(ctx, x, y, w, h, 26);
  ctx.clip();
  ctx.fillStyle = '#22D3EE';
  ctx.fillRect(x, y, 12, h);
  ctx.restore();
  ctx.textAlign = 'left';
  ctx.fillStyle = '#22D3EE';
  ctx.font = '600 26px Poppins';
  ctx.fillText('A partir de', x + 36, y + 40);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 54px Poppins';
  ctx.fillText(txt, x + 34, y + 96);
  ctx.restore();
}

export async function collageFile(offers, opts = {}) {
  const name = `lista-${Date.now()}-${offers.map((o) => o.id).slice(0, 4).join('-')}.png`;
  fs.writeFileSync(path.join(IMAGES_DIR, name), await renderCollage(offers, opts));
  return name;
}

// Arte de CAMPANHA / notícia (ex.: "Últimas horas de Black dos Sonhos na Amazon"): seu cabeçalho + título grande,
// a loja e os cupons. Tudo desenhado aqui: nada da arte de outro grupo.
const STORE_COLORS = {
  amazon: ['#232F3E', '#FF9900'], mercadolivre: ['#2D3277', '#FFE600'], shopee: ['#EE4D2D', '#FFFFFF'],
  aliexpress: ['#E62E04', '#FFFFFF'], magalu: ['#0086FF', '#FFFFFF'], kabum: ['#0060B1', '#FF6500'],
};
const STORE_NAMES = { amazon: 'Amazon', mercadolivre: 'Mercado Livre', shopee: 'Shopee', aliexpress: 'AliExpress', magalu: 'Magalu', kabum: 'KaBuM!' };

export async function renderCampaign({ title, store, coupons = [], highlights = [] }, { format = 'whatsapp' } = {}) {
  const W = 1080;
  const H = format === 'instagram' ? 1920 : 1080;
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  const [bg, accent] = STORE_COLORS[store] || ['#0B1220', '#22D3EE'];
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, bg);
  grad.addColorStop(1, '#0B1220');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  const header = await headerImage();
  const hh = Math.min(H * 0.3, (header.height / header.width) * W);
  ctx.drawImage(header, 0, 0, W, hh);

  let y = hh + 70;
  // Loja
  if (STORE_NAMES[store]) {
    ctx.font = '700 40px Poppins';
    const label = STORE_NAMES[store].toUpperCase();
    const lw = ctx.measureText(label).width + 60;
    ctx.fillStyle = accent;
    roundRect(ctx, (W - lw) / 2, y, lw, 70, 35);
    ctx.fill();
    ctx.fillStyle = bg === '#EE4D2D' || bg === '#E62E04' ? '#EE4D2D' : bg;
    ctx.textAlign = 'center';
    ctx.fillText(label, W / 2, y + 50);
    y += 120;
  }
  // Título
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  let size = 76;
  let lines;
  do {
    ctx.font = `800 ${size}px Poppins`;
    lines = wrap(ctx, String(title || 'Ofertas').replace(/[*_~]/g, '').trim(), W - 120, 4);
    size -= 4;
  } while (lines.length * (size + 14) > 360 && size > 44);
  for (const l of lines) { ctx.fillText(l, W / 2, y + size); y += size + 16; }
  y += 30;
  // Destaques (ex.: "20% OFF em Acessórios")
  ctx.font = '600 34px Poppins';
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (const h of highlights.slice(0, 3)) {
    if (y > H - 230) break;
    ctx.fillText('• ' + wrap(ctx, h, W - 160, 1)[0], W / 2, y + 34);
    y += 52;
  }
  // Cupons
  const cps = coupons.slice(0, 4);
  if (cps.length) {
    ctx.font = '600 30px Poppins';
    ctx.fillStyle = accent;
    ctx.fillText(cps.length > 1 ? 'CUPONS' : 'CUPOM', W / 2, H - 160);
    ctx.font = '800 38px Poppins';
    const ws = cps.map((t) => ctx.measureText(t).width + 50);
    const total = ws.reduce((a, b) => a + b, 0) + (cps.length - 1) * 20;
    let x = (W - Math.min(total, W - 60)) / 2;
    cps.forEach((t, i) => {
      ctx.setLineDash([10, 8]);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 3;
      roundRect(ctx, x, H - 135, ws[i], 70, 14);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.fillText(t, x + 25, H - 86);
      x += ws[i] + 20;
    });
  }
  return c.toBuffer('image/png');
}
