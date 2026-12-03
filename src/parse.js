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

// "ou em até 12x de R$ 333,38 sem juros" → "em até 12x de R$ 333,38 sem juros"
export function parseInstallments(text) {
  // "ou R$ 305,15 em 4x" / "R$ 305,15 parcelado em até 4x" → total parcelado
  const tot = String(text || '').match(/R\$\s?([\d.]+(?:,\d{2})?)\s*(?:parcelado\s*)?(?:em|no cart[aã]o em)\s*(?:até\s*)?(\d{1,2})\s*x(?!\s*(?:de\s*)?R\$)\s*(sem juros|s\/\s?juros)?/i);
  if (tot && Number(tot[2]) >= 2) return `R$ ${tot[1]} em até ${Number(tot[2])}x${tot[3] ? ' sem juros' : ''}`;
  const m = String(text || '').match(/(?:em\s+até|até|em)\s*(\d{1,2})\s*x\s*(?:de\s*)?(R\$\s?[\d.]+(?:,\d{2})?)?\s*(sem juros|s\/\s?juros|com juros)?/i)
    || String(text || '').match(/\b(\d{1,2})\s*x\s*(?:de\s*)?(R\$\s?[\d.]+(?:,\d{2})?)\s*(sem juros|s\/\s?juros)?/i);
  if (!m || Number(m[1]) < 2) return null;
  const val = m[2] ? ` de ${m[2].replace(/R\$\s?/, 'R$ ')}` : '';
  const juros = m[3] ? ` ${/com/i.test(m[3]) ? 'com juros' : 'sem juros'}` : '';
  return `em até ${Number(m[1])}x${val}${juros}`;
}

// Preço anunciado é o do PIX / à vista no PIX
export function isPixPrice(text) {
  return /R\$\s?[\d.,]+\s*(?:à vista\s*)?(?:no|via|pelo|com)\s*pix\b/i.test(text || '') || /\bpix\s*[:\-–]?\s*R\$\s?\d/i.test(text || '');
}

// Link de "Resgate o cupom aqui 👉" não é o produto: sai da lista de links do produto (fica em couponUrls)
export function isCouponLink(text, u) {
  const before = text.slice(Math.max(0, u.index - 120), u.index).split('\n').slice(-2).join(' ');
  return /resgat|pegue o cupom|ative o cupom|outros cupons|mais cupons|cupons\s+(ainda\s+)?dispon|lista de cupons|cupo(m|ns)\s*(aqui|:)?\s*(👉|➡️|:)?\s*$|todos os cupons/i.test(before) && !/compre|produto|oferta aqui|link da oferta/i.test(before.split('\n').pop() || '');
}

export function parseOfferText(text) {
  if (!text) return null;
  const allUrls = extractUrls(text);
  const couponUrls = allUrls.filter((u) => isCouponLink(text, u));
  const urls = allUrls.length > couponUrls.length ? allUrls.filter((u) => !couponUrls.includes(u)) : allUrls;
  const noLinks = urls.reduceRight((t, u) => t.slice(0, u.index) + t.slice(u.index + u.raw.length), text);
  const lines = noLinks.split('\n').map((l) => l.trim()).filter(Boolean);

  // Título: primeira linha em *negrito*, senão a primeira linha "de verdade"
  const hype = (l) => { const n = stripEmoji(l).replace(/[*_~]/g, '').trim(); return HYPE_LINE.test(n) || NOTICE_LINE.test(n); };
  let titleLine = lines.find((l) => /^\*[^*]{6,}\*/.test(stripEmoji(l)) && !hype(l) && !/^\*?\s*(r\$|cupom)/i.test(stripEmoji(l).replace(/^\*/, '')));
  if (!titleLine) titleLine = lines.find((l) => stripEmoji(l).length >= 8 && !hype(l) && !NOISE_LINE.test(stripEmoji(l)) && !/R\$\s?\d/.test(l));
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
  // Vários cupons na mesma linha: "Cupom: RELAMP2 ou BLACKAE9 ou AFFBF08"
  if (coupon) {
    const tail = text.slice(text.indexOf(coupon) + coupon.length).split('\n')[0];
    const more = [...tail.matchAll(/\s+(?:ou|\/|,)\s+\*?([A-Z0-9][A-Z0-9_-]{3,24})\*?/g)].map((m) => m[1]).filter((c) => /[A-Z]/.test(c));
    if (more.length) coupon = [coupon, ...more].slice(0, 4).join(' ou ');
  }
  if (coupon && !/[A-Z]/.test(coupon)) coupon = null; // evita pegar números soltos
  if (coupon && /^(de|do|da|desconto|abaixo|aplicado|no|na)$/i.test(coupon)) coupon = null;

  // "Cupom: 40N0C4RR1NH0 Esgotado ❌": o cupom acabou, não vai para o post
  let couponSoldOut = null;
  if (coupon && soldOutCoupon(text, coupon.split(' ou ')[0])) { couponSoldOut = coupon; coupon = null; }

  const installments = parseInstallments(text);
  const pix = isPixPrice(text);
  const freeShipping = /frete\s*gr[aá]tis/i.test(text);

  return { title, store, price, oldPrice, discount, coupon, couponSoldOut, installments, pix, freeShipping, urls, couponUrls: couponUrls.map((u) => u.url) };
}

const SOLD_OUT = /esgotad|acabou|expirad|encerrad|n[aã]o (est[aá] )?(mais )?(funciona|v[aá]lido)|❌/i;
// O cupom tem "esgotado" na mesma linha ou na linha de baixo
export function soldOutCoupon(text, code) {
  const lines = String(text || '').split('\n');
  const i = lines.findIndex((l) => l.includes(code));
  return i >= 0 && (SOLD_OUT.test(lines[i]) || (lines[i + 1] && SOLD_OUT.test(lines[i + 1]) && lines[i + 1].length < 40));
}

// Mensagem que é só sobre cupom (sem produto): 'novo' (cupom liberado) ou 'esgotado' (aviso de que acabou)
const NEW_COUPON = /novos?\s+cupo(m|ns)|cupo(m|ns)\s+(de desconto|liberad|ativ|nov|digit[aá]ve|resgat[aá]ve|dispon)|resgate\s+(aqui\s+)?(todos\s+)?(o\s+|os\s+|seu\s+)?cupo|cupo(m|ns)\s+aqui|pegue\s+(o\s+|seu\s+)?cupo|ative\s+(o\s+cupom\s+)?aqui/i;
export function couponPostKind(text) {
  const t = String(text || '');
  if (!/cupo/i.test(t)) return null;
  // Oferta de produto com cupom ("Cupom: X" + preço do produto à vista/no pix/por) não é post de cupom
  const productPrice = /R\$\s?[\d.,]+\s*(à vista|a vista|no pix|via pix|cada)|\bpor\s*:?\s*R\$|\d{1,2}\s*x\s*(de\s*)?R\$/i.test(t);
  if (productPrice) return null;
  const lines = t.split('\n');
  if (lines.some((l) => /cupo/i.test(l) && SOLD_OUT.test(l)) || /cupo[\s\S]{0,60}(esgotou|acabou|esgotad)/i.test(t)) return 'esgotado';
  const first = lines.map((l) => l.trim()).find((l) => l.length > 3) || '';
  return NEW_COUPON.test(t) || /cupo(m|ns)/i.test(first) ? 'novo' : null;
}

// Para o espelho: tira o cupom esgotado e o bloco "Outros cupons ainda disponíveis 👉 link" (link de cupons de outro grupo)
export function dropSoldOutCoupon(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/cupo/i.test(l) && SOLD_OUT.test(l)) continue;
    if (/^\W*(esgotad|acabou)\W*$/i.test(l)) continue;
    if (/outros cupons|mais cupons|cupons\s+(ainda\s+)?dispon/i.test(l)) {
      if (!/https?:\/\//.test(l) && lines[i + 1] && /^\W*https?:\/\/\S+\s*$/.test(lines[i + 1].replace(/[👉➡️🔗]/gu, ''))) i++;
      continue;
    }
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

// Mensagem só de cupom (sem produto): "Novo Cupom no Mercado Livre | 10% OFF em R$79 | Cupom: BLACKFRIDAY"
export function parseCouponOnly(text) {
  const p = parseOfferText(text);
  if (!p?.coupon) return null;
  const looksCoupon = /novo cupom|cupons? (do|da|no|na)|cupom liberado|cupom ativo|resgate o cupom/i.test(text);
  if (!looksCoupon) return null;
  const desc = text.match(/(\d{1,2}\s?%\s?OFF[^\n|]*|R\$\s?\d+\s?OFF[^\n|]*)/i);
  const disc = text.match(/(\d{1,2}\s?%|R\$\s?[\d.,]+)\s?(?:de\s)?(?:OFF|desconto)/i);
  const max = text.match(/limitado a\s*(R\$\s?[\d.,]+)/i) || text.match(/m[aá]ximo (?:de )?(R\$\s?[\d.,]+)/i);
  const min = text.match(/(?:acima de|a partir de|compras? (?:acima|a partir) de|m[ií]nim[oa] (?:de )?|em)\s*(R\$\s?[\d.,]+)/i);
  return {
    store: p.store, code: p.coupon.toUpperCase(), description: desc ? stripEmoji(desc[1]) : null,
    discount: disc ? disc[1].replace(/\s/g, '') + ' OFF' : null, maxDiscount: max ? max[1] : null, minValue: min ? min[1] : null,
  };
}

// ---------------- Categorias (foco em games, PC e hardware) ----------------
const CATEGORIES = [
  // [nome, regex, conta como "games, PC e hardware"]
  ['Games', /\b(console|playstation|ps5|ps4|xbox|nintendo|switch 2|switch oled|steam deck|rog ally|legion go|jogo (para|de|ps|xbox|switch)|game pass|ps plus|playstation plus|controle (sem fio|dualsense|dualshock|xbox|pro)|dualsense|dualshock|joy-?con|gamepad|joystick|volante (gamer|logitech|thrustmaster)|headset gamer|cadeira gamer|m[ií]dia f[ií]sica|edi[cç][aã]o (deluxe|standard|gold|completa)|amiibo)\b/i, true],
  ['Informática', /\b(notebook|pc gamer|computador|desktop|monitor|placa de v[ií]deo|rtx\s?\d{4}|gtx\s?\d{3,4}|radeon|rx\s?\d{4}|processador|ryzen|core i[3579]|core ultra|ssd|nvme|hd externo|hd interno|mem[oó]ria ram|ddr[45]|placa[- ]m[aã]e|gabinete|fonte \d{3,4}\s?w|water ?cooler|air ?cooler|mouse|teclado|mousepad|webcam|roteador|impressora|pendrive|cart[aã]o de mem[oó]ria|hub usb|mesa digitalizadora)\b/i, true],
  ['Smartphones', /\b(smartphone|celular|iphone|galaxy [asmz]\d|redmi|poco|xiaomi \d|motorola (moto|edge)|moto g\d)\b/i, false],
  ['TV e Video', /\b(smart ?tv|televis[aã]o|\btv\b \d{2}|qled|oled \d{2}|projetor|chromecast|fire tv|tv box|roku)\b/i, false],
  ['Eletrônicos e Áudio', /\b(fone|headphone|earbuds?|airpods|caixa de som|soundbar|jbl|alexa|echo dot|tablet|ipad|kindle|smartwatch|rel[oó]gio inteligente|power ?bank|carregador|cabo usb|microfone)\b/i, false],
  ['Câmeras e Acessórios', /\b(c[aâ]mera|gopro|lente|trip[eé]|ring light|drone)\b/i, false],
  ['Software e Apps', /\b(software|antiv[ií]rus|office 365|microsoft 365|licen[cç]a|windows 1[01])\b/i, false],
  ['Streaming e Assinaturas', /\b(netflix|spotify|disney\+?|prime video|max\b|hbo|assinatura|gift ?card|cart[aã]o presente|steam wallet)\b/i, false],
  ['Eletrodomésticos', /\b(geladeira|refrigerador|fog[aã]o|micro-?ondas|lava-?lou[cç]as|m[aá]quina de lavar|lavadora|secadora|ar[- ]condicionado|freezer|cooktop|forno el[eé]trico|purificador de [aá]gua)\b/i, false],
  ['Eletroportáteis', /\b(air ?fryer|fritadeira|liquidificador|cafeteira|batedeira|sanduicheira|mixer|ferro de passar|aspirador|ventilador|chaleira|panela el[eé]trica|processador de alimentos|torradeira)\b/i, false],
  ['Utilidades Domésticas', /\b(panela|frigideira|faqueiro|talher|copo|garrafa t[eé]rmica|pote|organizador|toalha|len[cç]ol|travesseiro|edredom|aparelho de jantar|utens[ií]lio)\b/i, false],
  ['Móveis e Decoração', /\b(sof[aá]|cama|colch[aã]o|guarda-?roupa|estante|rack|mesa de|cadeira de escrit[oó]rio|cadeira|poltrona|lumin[aá]ria|tapete|cortina|quadro decorativo)\b/i, false],
  ['Ferramentas', /\b(furadeira|parafusadeira|esmerilhadeira|serra|chave de fenda|jogo de chaves|alicate|compressor|lavadora de alta press[aã]o|trena|nível a laser)\b/i, false],
  ['Construção e Jardim', /\b(cimento|tinta|piso|torneira|chuveiro|mangueira|cortador de grama|jardim|ferramenta de jardim)\b/i, false],
  ['Automotivo', /\b(pneu|automotivo|carro|moto\b|capacete|[oó]leo de motor|som automotivo|aspirador automotivo|calibrador)\b/i, false],
  ['Brinquedos e Hobbies', /\b(brinquedo|lego|boneca|boneco|funko|action figure|quebra-?cabe[cç]a|jogo de tabuleiro|hot wheels|pel[uú]cia|miniatura|colecion[aá]vel)\b/i, true],
  ['Bebê e Criança', /\b(fralda|beb[eê]|carrinho de beb[eê]|mamadeira|chupeta|infantil)\b/i, false],
  ['Esportes e Fitness', /\b(bicicleta|esteira|halter|anilha|whey|creatina|suplemento|bola de futebol|t[eê]nis de corrida|academia|yoga)\b/i, false],
  ['Moda Esportiva', /\b(t[eê]nis (nike|adidas|puma|olympikus|asics|mizuno)|camisa de time|chuteira|legging)\b/i, false],
  ['Moda e Acessório', /\b(camiseta|camisa|cal[cç]a|bermuda|vestido|jaqueta|moletom|bon[eé]|mochila|bolsa|carteira|[oó]culos|t[eê]nis|sapato|sand[aá]lia|chinelo)\b/i, false],
  ['Joias e Relógios', /\b(rel[oó]gio|anel|colar|brinco|pulseira|joia)\b/i, false],
  ['Perfumes', /\b(perfume|eau de (parfum|toilette)|body splash|col[oô]nia)\b/i, false],
  ['Perfumes e Beleza', /\b(maquiagem|batom|base l[ií]quida|r[ií]mel|shampoo|condicionador|hidratante|protetor solar|s[eé]rum|secador de cabelo|chapinha|barbeador)\b/i, false],
  ['Saúde e Bem-estar', /\b(vitamina|term[oô]metro|medidor de press[aã]o|massageador|escova (de dentes )?el[eé]trica)\b/i, false],
  ['Farmácia', /\b(medicamento|rem[eé]dio|dipirona|paracetamol|ibuprofeno|farm[aá]cia)\b/i, false],
  ['Animais e Pet', /\b(ra[cç][aã]o|areia (higi[eê]nica|para gatos)|pet\b|cachorro|gato|coleira|arranhador)\b/i, false],
  ['Alimentos e Bebidas', /\b(caf[eé]|chocolate|biscoito|cerveja|vinho|whisky|refrigerante|azeite|arroz|feij[aã]o|leite|c[aá]psula)\b/i, false],
  ['Livros e Revistas', /\b(livro|box de livros|hq|mang[aá]|revista|ebook)\b/i, false],
  ['Papelaria e Escritório', /\b(caderno|caneta|l[aá]pis|papel a4|agenda|mochila escolar|estojo)\b/i, false],
  ['Instrumentos Musicais', /\b(viol[aã]o|guitarra|teclado musical|bateria eletr[oô]nica|ukulele|baixo el[eé]trico)\b/i, false],
  ['Cursos e Aulas', /\b(curso|aula|mentoria|treinamento online)\b/i, false],
  ['Passagem Aérea', /\b(passagem|voo|a[eé]reo|milhas)\b/i, false],
  ['Viagem e Turismo', /\b(hotel|pousada|pacote de viagem|resort|hospedagem)\b/i, false],
  ['Transporte e Mobilidade', /\b(patinete|bike el[eé]trica|scooter|uber|99pop)\b/i, false],
];

export function categorize(title = '') {
  for (const [name, re, games] of CATEGORIES) if (re.test(title)) return { category: name, isGames: games };
  return { category: 'Outros', isGames: false };
}

export const CATEGORY_NAMES = [...CATEGORIES.map((c) => c[0])].sort((x, y) => x.localeCompare(y, 'pt-BR')).concat('Outros');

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

// ---------------- Posts com vários produtos ("Lista de Consoles PS5": várias lojas e links numa mensagem) ----------------
const IGNORE_URL = /chat\.whatsapp\.com|wa\.me|whatsapp\.com\/channel|t\.me\/|instagram\.com|tiktok\.com\/@|youtube\.com|youtu\.be|godg\.me|linktr\.ee/i;
const cleanLabel = (s) => stripEmoji(String(s || '')).replace(/[*_~]/g, '').replace(/^[\s:•\-–|]+|[\s:•\-–|]+$/g, '').trim();

// Linha que só anuncia a loja: "🔹Amazon", "🔹KaBuM!", "🔹Aliexpress - Estoque oscilando"
function storeHeader(line) {
  if (/R\$\s?\d/.test(line) || extractUrls(line).length) return null;
  const s = cleanLabel(line);
  if (!s || s.length > 40 || s.split(/\s+/).length > 5) return null;
  const store = storeFromText(s);
  if (!store) return null;
  // O nome da loja tem que estar no começo (evita "Controle Xbox (Nuuvem)" etc.)
  const first = s.split(/[\s\-–(]+/)[0];
  return storeFromText(first) ? store : null;
}

/**
 * Divide uma mensagem com vários produtos em itens. Devolve null quando é uma oferta só.
 * { title, items: [{ label, store, text }] }
 */
// "Atenção ao prazo de entrega!" e parecidos: é aviso, não é o nome do produto
const NOTICE_LINE = /^(aten[cç][aã]o|aviso|importante|fique de olho)\b/i;
const HYPE_LINE = /^(ainda (est[aá]|t[aá]) dispon[ií]vel|voltou|corre+|aproveita|baixou|imperd[ií]vel|olha (isso|s[oó])|bora|urgente|rel[aâ]mpago|[uú]ltimas unidades|pre[cç]o caiu|caiu|achado|chegou|novidade|oferta)[!.\s]*$/i;

export function splitMultiOffer(text) {
  if (!text) return null;
  // Link de "Resgate aqui o cupom 👉" não é um produto da lista: fica como detalhe do produto de cima
  const couponSet = new Set(extractUrls(text).filter((u) => isCouponLink(text, u)).map((u) => u.url));
  const urls = extractUrls(text).filter((u) => !IGNORE_URL.test(u.url) && !couponSet.has(u.url));
  if (urls.length < 2) return null;
  if ((text.match(/R\$\s?\d/g) || []).length < 2) return null;

  const header = [];
  const items = [];
  let pending = [];
  let cur = null;
  let store = null;
  const close = () => {
    if (cur?.hasUrl) items.push(cur);
    cur = null;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) {
      if (cur?.hasUrl) close();
      if (!items.length && !cur && store === null) {
        header.push(...pending);
        pending = [];
      }
      continue;
    }
    const lineUrls = extractUrls(line).filter((u) => !IGNORE_URL.test(u.url) && !couponSet.has(u.url));
    const sh = !lineUrls.length && storeHeader(line);
    if (sh) {
      close();
      if (!items.length) header.push(...pending);
      pending = [];
      store = sh;
      continue;
    }
    if (lineUrls.length) {
      if (cur?.hasUrl) close();
      cur = { store, label: pending.map(cleanLabel).filter(Boolean), lines: [], hasUrl: true, hasPrice: false };
      pending = [];
      const before = cleanLabel(line.slice(0, lineUrls[0].index).replace(/👉|➡️|🔗/g, ''));
      if (before && !cur.label.length) cur.label.push(before);
      cur.lines.push(line);
      continue;
    }
    if (cur?.hasUrl) {
      const isPrice = /R\$\s?\d/.test(line);
      const isDetail = isPrice || /cupo|frete|parcel|em at[eé]|pix|estoque|limitad/i.test(line);
      if (isDetail && !(isPrice && cur.hasPrice)) {
        cur.lines.push(line);
        if (isPrice) cur.hasPrice = true;
        continue;
      }
      close();
    }
    pending.push(line);
  }
  close();
  if (items.length < 2) return null;

  // Título: pula frases de chamada ("Ainda está disponível!!", "Voltou!", "Corre!") e prefere a linha em negrito
  const hdr = header.filter((l) => { const n = stripEmoji(l).replace(/[*_~]/g, '').trim(); return !HYPE_LINE.test(n) && !NOTICE_LINE.test(n); });
  let title = (hdr.find((l) => /^\*[^*]{6,}\*/.test(stripEmoji(l))) ? cleanLabel(hdr.find((l) => /^\*[^*]{6,}\*/.test(stripEmoji(l)))) : null)
    || hdr.map(cleanLabel).filter(Boolean)[0] || header.map(cleanLabel).filter(Boolean)[0] || '';
  const headerStore = storeFromText((title.match(/\(([^()]{2,30})\)\s*$/) || [])[1] || '');
  title = title.replace(/[-–|]?\s*\(([^()]{2,30})\)\s*$/, '').trim();
  return {
    title,
    items: items.map((it) => ({ label: it.label.join(' · '), store: it.store || headerStore || null, text: it.lines.join('\n') })),
  };
}

// Título de cada item da lista: "Consoles PlayStation 5 Slim — Digital + 2 Jogos"
export function listItemTitle(listTitle, label) {
  const base = String(listTitle || '').replace(/^lista\s+(de|com)\s+/i, '').trim();
  if (base && label) return `${base} — ${label}`;
  return label || base;
}


// Post de CAMPANHA / notícia: vários links para páginas de ofertas, categorias e cupons, quase sem preço de produto.
// Ex.: "Últimas horas de Black dos Sonhos na Amazon" com "Confira as melhores ofertas", "20% OFF em Acessórios", cupons...
const SOCIAL_LINK = /chat\.whatsapp|wa\.me|whatsapp\.com\/channel|t\.me\/|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|godg\.me|linktr\.ee/i;
export function detectCampaign(text) {
  if (!text) return null;
  const links = extractUrls(text).filter((u) => !SOCIAL_LINK.test(u.url));
  const prices = (text.match(/R\$\s?\d/g) || []).length;
  const words = /(cupo(m|ns)|%\s?off|confira|melhores ofertas|black|campanha|sele[cç][aã]o|categoria|esquenta|semana|liquida|festival|p[aá]gina de ofertas|ofertas do dia|desconto em)/i;
  const isCamp = (links.length >= 2 && prices === 0 && words.test(text))
    || (links.length === 1 && prices === 0 && /(confira (as|todas)|melhores ofertas|p[aá]gina de ofertas|sele[cç][aã]o de ofertas|todas as ofertas)/i.test(text));
  if (!isCamp) return null;
  const noLinks = links.reduceRight((t, u) => t.slice(0, u.index) + t.slice(u.index + u.raw.length), text);
  const lines = noLinks.split('\n').map((l) => stripEmoji(l).replace(/[*_~`]/g, '').trim()).filter((l) => l.length > 3);
  const title = (lines[0] || 'Ofertas').slice(0, 120);
  const coupons = [...new Set([
    ...[...text.matchAll(/```\s*([A-Z0-9][A-Z0-9_-]{3,24})\s*```/g)].map((m) => m[1]),
    ...[...text.matchAll(/cupom\s*:?\s*\*?`*([A-Z0-9][A-Z0-9_-]{3,24})/gi)].map((m) => m[1]).filter((c) => /[A-Z]/.test(c) && /\d|[A-Z]{4,}/.test(c)),
  ])].filter((c) => !/^(CUPOM|LINK|OFERTA)$/i.test(c));
  const highlights = lines.slice(1).filter((l) => /%\s?off|ganhe|gr[aá]tis|at[eé]\s*\d+%/i.test(l) && !/^cupom/i.test(l)).slice(0, 4);
  return { title, store: storeFromText(text), coupons, highlights, links: links.map((u) => u.url) };
}


// Avisos e informações que vêm junto com a oferta e valem a pena repassar:
// "🚨 Atenção ao prazo de entrega!", "Na Amazon, o produto está com previsão de entrega após o Natal..."
// Fica de fora: título, links, preços, cupom, rótulos curtos (PS4, Amazon), chamadas ("Corre!") e convite de grupo.
export function extractNotes(text, title = '') {
  const norm = (s) => stripEmoji(String(s)).replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const t = norm(title).split(' — ')[0];
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const n = norm(line);
    if (n.length < 14) continue;
    if (/https?:\/\/|www\./i.test(line) || /R\$\s?\d/.test(line)) continue;
    if (/cupo(m|ns)|resgat|compre aqui|link (do|da)|clique|grupo|canal|whatsapp|telegram|instagram|siga|compartilh|indique|parcel|sem juros|frete gr[aá]tis/i.test(n)) continue;
    if (HYPE_LINE.test(n)) continue;
    if (t && (n === t || n.startsWith(t) || t.startsWith(n))) continue;
    if (/^\*[^*]+\*$/.test(stripEmoji(line)) && !/aten[cç][aã]o|aviso|importante|prazo|entrega|estoque/i.test(n)) continue; // título em negrito
    if (!/[.!?:]$/.test(n) && !/aten[cç][aã]o|aviso|importante|prazo|entrega|envio|estoque|pr[eé]-venda|lan[cç]amento|previs[aã]o/i.test(n) && n.split(' ').length < 6) continue;
    out.push(line);
  }
  return out.slice(0, 4).join('\n') || null;
}
