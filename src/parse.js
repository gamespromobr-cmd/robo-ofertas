// Lê uma mensagem de oferta e tira: produto, loja, preço, preço antigo, desconto, cupom, parcelamento, frete.
import { extractUrls, parsePrice } from './text.js';

// Nome da loja escrito na mensagem → chave interna
const STORE_NAMES = [
  [/mercado\s*livre|\bml\b|meli/i, 'mercadolivre'],
  [/amazon/i, 'amazon'],
  [/shopee/i, 'shopee'],
  [/ali\s*express/i, 'aliexpress'],
  [/magalu|magazine\s*luiza/i, 'magalu'],
  [/kabum/i, 'kabum'],
  [/pichau/i, 'pichau'],
  [/terabyte/i, 'terabyte'],
  [/americanas/i, 'americanas'],
  [/casas\s*bahia/i, 'casasbahia'],
  [/ponto\s*frio/i, 'pontofrio'],
  [/carrefour/i, 'carrefour'],
  [/fast\s*shop/i, 'fastshop'],
  [/nuuvem/i, 'nuuvem'],
  [/playstation\s*store|psn\b/i, 'psstore'],
  [/microsoft\s*store|xbox\s*store/i, 'xboxstore'],
  [/nintendo\s*eshop|eshop/i, 'eshop'],
  [/steam/i, 'steam'],
  [/epic\s*games/i, 'epic'],
  [/shein/i, 'shein'],
  [/tiktok\s*shop/i, 'tiktok'],
];

export function storeFromText(s) {
  if (!s) return null;
  for (const [re, key] of STORE_NAMES) if (re.test(s)) return key;
  return null;
}

const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu;
const stripEmoji = (s) => s.replace(EMOJI_RE, '').replace(/\s+/g, ' ').trim();

const NOISE_LINE = /^(\s*(r\$|de:?\s*r\$|por:?\s*r\$|cupom|use o cupom|link|👉|🔗|frete|em até|ou em|à vista|a vista|no pix|\d+x|parcel|economia|desconto|resgate|compre|aproveite|corre|grupo|entre|siga|clique|acesse|instagram|telegram|whatsapp))/i;

export function parseOfferText(text) {
  if (!text) return null;
  const urls = extractUrls(text);
  const noLinks = urls.reduceRight((t, u) => t.slice(0, u.index) + t.slice(u.index + u.raw.length), text);
  const lines = noLinks.split('\n').map((l) => l.trim()).filter(Boolean);

  // Título: primeira linha em *negrito*, senão a primeira linha "de verdade"
  let titleLine = lines.find((l) => /^\*[^*]{6,}\*/.test(stripEmoji(l)) && !/^\*?\s*(r\$|cupom)/i.test(stripEmoji(l).replace(/^\*/, '')));
  if (!titleLine) titleLine = lines.find((l) => stripEmoji(l).length >= 8 && !NOISE_LINE.test(stripEmoji(l)) && !/R\$\s?\d/.test(l));
  let title = titleLine ? stripEmoji(titleLine).replace(/[*_~]/g, '').trim() : null;

  // Loja entre parênteses no fim do título: "Monitor X - (KaBuM!)"
  let store = null;
  if (title) {
    const m = title.match(/[-–|]?\s*\(([^()]{2,30})\)\s*$/);
    if (m && storeFromText(m[1])) {
      store = storeFromText(m[1]);
      title = title.slice(0, m.index).replace(/[-–|\s]+$/, '').trim();
    }
  }
  if (!store) store = storeFromText(lines.slice(0, 4).join(' '));

  const { price, oldPrice, discount } = parsePrice(text);

  const couponMatch =
    text.match(/cupo(?:m|ns)\s*(?:de desconto)?\s*[:\-–]?\s*\*?([A-Z0-9][A-Z0-9_-]{3,24})\*?/i) ||
    text.match(/use\s+(?:o\s+)?(?:c[oó]digo|cupom)\s*:?\s*\*?([A-Z0-9][A-Z0-9_-]{3,24})/i);
  let coupon = couponMatch ? couponMatch[1] : null;
  if (coupon && !/[A-Z]/.test(coupon)) coupon = null; // evita pegar números soltos
  if (coupon && /^(de|do|da|desconto|abaixo|aplicado|no|na)$/i.test(coupon)) coupon = null;

  const inst = text.match(/(?:em até|ou em|em)\s*(\d{1,2})\s*x\s*(?:de\s*)?(?:R\$\s?[\d.,]+)?\s*(sem juros|com juros)?/i);
  const installments = inst ? stripEmoji(inst[0]).replace(/\s+/g, ' ') : null;
  const freeShipping = /frete\s*gr[aá]tis/i.test(text);

  return { title, store, price, oldPrice, discount, coupon, installments, freeShipping, urls };
}

// Mensagem só de cupom (sem produto): "Novo Cupom no Mercado Livre | 10% OFF em R$79 | Cupom: BLACKFRIDAY"
export function parseCouponOnly(text) {
  const p = parseOfferText(text);
  if (!p?.coupon) return null;
  const looksCoupon = /novo cupom|cupons? (do|da|no|na)|cupom liberado|cupom ativo|resgate o cupom/i.test(text);
  if (!looksCoupon) return null;
  const desc = text.match(/(\d{1,2}\s?%\s?OFF[^\n|]*|R\$\s?\d+\s?OFF[^\n|]*)/i);
  return { store: p.store, code: p.coupon.toUpperCase(), description: desc ? stripEmoji(desc[1]) : null };
}

// ---------------- Categorias (foco em games, PC e hardware) ----------------
const CATEGORIES = [
  ['Consoles', /\b(console|playstation 5|ps5 slim|ps5 pro|xbox series|nintendo switch( 2| oled| lite)?|steam deck|rog ally|legion go)\b/i, true],
  ['Jogos', /\b(jogo|game|edi[cç][aã]o (deluxe|standard|gold|completa)|m[ií]dia f[ií]sica|ps5|ps4|xbox one|switch)\b/i, true],
  ['Placas de vídeo', /\b(placa de v[ií]deo|rtx\s?\d{4}|gtx\s?\d{3,4}|radeon|rx\s?\d{4})\b/i, true],
  ['Processadores', /\b(processador|ryzen|core i[3579]|core ultra|intel core)\b/i, true],
  ['Memória e armazenamento', /\b(ssd|nvme|hd externo|mem[oó]ria ram|ddr[45]|pendrive|cart[aã]o de mem[oó]ria)\b/i, true],
  ['Monitores', /\b(monitor)\b/i, true],
  ['Periféricos', /\b(mouse|teclado|headset|fone gamer|mousepad|controle|joystick|gamepad|volante|webcam|microfone)\b/i, true],
  ['PC e Notebook', /\b(notebook|pc gamer|computador|gabinete|fonte \d{3,4}w|placa[- ]m[aã]e|water ?cooler|air ?cooler)\b/i, true],
  ['Cadeiras e mesas', /\b(cadeira gamer|mesa gamer|cadeira de escrit[oó]rio)\b/i, true],
  ['Gift cards e assinaturas', /\b(gift ?card|cart[aã]o presente|game pass|ps plus|playstation plus|nintendo online|steam wallet)\b/i, true],
  ['Celulares e tablets', /\b(smartphone|celular|iphone|galaxy|redmi|xiaomi|tablet|ipad)\b/i, false],
  ['TVs e áudio', /\b(smart ?tv|televis[aã]o|soundbar|caixa de som|fone de ouvido|airpods|earbuds)\b/i, false],
  ['Colecionáveis', /\b(funko|action figure|lego|miniatura|colecion[aá]vel)\b/i, true],
];

export function categorize(title = '') {
  for (const [name, re, games] of CATEGORIES) if (re.test(title)) return { category: name, isGames: games };
  return { category: 'Outros', isGames: false };
}

export const CATEGORY_NAMES = CATEGORIES.map((c) => c[0]).concat('Outros');

// Chave para reconhecer o mesmo produto sem link (loja + título normalizado)
export function titleKey(store, title) {
  if (!title) return null;
  const t = title
    .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1).slice(0, 10).join(' ');
  return t ? `t:${store || 'x'}:${t}` : null;
}

// Semelhança entre dois títulos (0 a 1), para a busca por nome
export function titleSimilarity(a, b) {
  const tok = (s) => new Set(String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1));
  const A = tok(a);
  const B = tok(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / Math.min(A.size, B.size);
}
