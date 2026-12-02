// Funções de texto: links, preço, desconto, palavras bloqueadas, @ e sites.

const URL_RE = /\bhttps?:\/\/[^\s<>"'()]+[^\s<>"'().,;:!?*_~]/gi;
// Domínios "nus" (sem http), ex: meli.la/abc ou amzn.to/xyz
const BARE_RE = /(?<![\w@./-])((?:[a-z0-9-]+\.)+(?:com\.br|com|net|org|la|to|co|ly|me|io|app|br|shop|store|link|site|gl|cc|in|us)(?:\/[^\s<>"'()]*[^\s<>"'().,;:!?*_~])?)/gi;

export function extractUrls(text) {
  if (!text) return [];
  const found = [];
  for (const m of text.matchAll(URL_RE)) found.push({ raw: m[0], url: m[0], index: m.index });
  for (const m of text.matchAll(BARE_RE)) {
    const overlaps = found.some((f) => m.index >= f.index && m.index < f.index + f.raw.length);
    if (!overlaps && m[1].includes('/')) found.push({ raw: m[1], url: 'https://' + m[1], index: m.index });
  }
  return found.sort((a, b) => a.index - b.index);
}

function normalize(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Palavra/frase inteira, sem diferenciar maiúscula nem acento.
export function hasBlockedWord(text, list) {
  if (!text || !list) return null;
  const items = (Array.isArray(list) ? list : String(list).split('\n')).map((s) => s.trim()).filter(Boolean);
  const t = normalize(text);
  for (const item of items) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(normalize(item))}($|[^\\p{L}\\p{N}])`, 'u');
    if (re.test(t)) return item;
  }
  return null;
}

function parseMoney(s) {
  // "1.299,90" -> 1299.9 ; "1299" -> 1299 ; "49,9" -> 49.9
  const clean = s.replace(/\s/g, '');
  if (/,\d{1,2}$/.test(clean)) return Number(clean.replace(/\./g, '').replace(',', '.'));
  return Number(clean.replace(/[.,](?=\d{3}(\D|$))/g, '').replace(',', '.'));
}

// Lê preço atual, preço antigo e desconto do texto da oferta.
export function parsePrice(text) {
  if (!text) return {};
  const t = text.replace(/\*/g, '').replace(/~/g, '');
  let values = [...t.matchAll(/R\$\s?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:,\d{1,2})?)/gi)].map((m) => ({
    value: parseMoney(m[1]),
    index: m.index,
    before: t.slice(Math.max(0, m.index - 25), m.index).toLowerCase(),
    after: t.slice(m.index + m[0].length, m.index + m[0].length + 15).toLowerCase(),
  }));
  // Valor da parcela ("4x de R$ 76,29") e total parcelado ("R$ 305,15 em 4x") não são o preço nem o "De"
  const isInst = (v) => /\d\s*x\s*(de\s*)?$/.test(v.before.trim()) || /^\s*(em|no|parcelado em|em até|até)\s*(até\s*)?\d{1,2}\s*x/.test(v.after)
    || /(parcelado|no cart[aã]o)\W*$/.test(v.before);
  // Preço com o cupom aplicado ("R$ 215,99 com cupom", "com o cupom: R$ 215,99") é o preço da oferta
  const withCoupon = values.find((v) => /^\s*(com|usando|aplicando)\s*(o\s*)?cupom/.test(v.after) || /(com|usando|aplicando)\s*(o\s*)?cupom\W*$/.test(v.before));
  const all = values;
  values = values.filter((v) => !isInst(v));
  if (!values.length) values = all;
  let oldPrice;
  let price;
  const deMatch = t.match(/\bde\s*:?\s*R\$\s?([\d.,]+)[\s\S]{0,40}?\bpor\s*:?\s*R\$\s?([\d.,]+)/i);
  if (deMatch) {
    oldPrice = parseMoney(deMatch[1]);
    price = parseMoney(deMatch[2]);
    if (withCoupon && withCoupon.value < price) price = withCoupon.value;
  } else if (values.length) {
    // Prefere o valor marcado como pix/por/agora; senão o menor valor encontrado
    const marked =
      values.find((v) => /^\W*(no pix|à vista|a vista|no boleto)/.test(v.after)) ||
      values.find((v) => /(pix|por|agora|apenas|sai|hoje)\W*$/.test(v.before));
    price = withCoupon ? withCoupon.value : marked ? marked.value : Math.min(...values.map((v) => v.value));
    const bigger = values.filter((v) => v.value > price);
    if (bigger.length) oldPrice = Math.max(...bigger.map((v) => v.value));
  }
  let discount;
  const off = t.match(/(\d{1,2})\s?%\s?(?:off|de desconto|desc)/i);
  if (off) discount = Number(off[1]);
  else if (oldPrice && price && oldPrice > price) discount = Math.round((1 - price / oldPrice) * 100);
  return { price, oldPrice, discount };
}

export function passesPriceFilter(text, filter = {}) {
  const { minPrice, maxPrice, minDiscount } = filter;
  if (!minPrice && !maxPrice && !minDiscount) return { ok: true };
  const p = parsePrice(text);
  if ((minPrice || maxPrice) && p.price == null) return { ok: false, reason: 'preço não encontrado' };
  if (minPrice && p.price < Number(minPrice)) return { ok: false, reason: `preço ${p.price} abaixo do mínimo` };
  if (maxPrice && p.price > Number(maxPrice)) return { ok: false, reason: `preço ${p.price} acima do máximo` };
  if (minDiscount && !(p.discount >= Number(minDiscount))) {
    return { ok: false, reason: `desconto ${p.discount ?? '?'}% abaixo do mínimo` };
  }
  return { ok: true };
}

// Troca ou remove @ do Instagram (não mexe em e-mails).
export function handleMentions(text, mode, myHandle) {
  if (!mode || mode === 'keep') return text;
  const mine = (myHandle || '').replace(/^@/, '');
  return text.replace(/(^|[^\p{L}\p{N}_.@])@([\p{L}\p{N}._]{2,30})/giu, (m, pre, user) => {
    if (mine && user.toLowerCase() === mine.toLowerCase()) return m;
    if (mode === 'replace' && mine) return `${pre}@${mine}`;
    return pre;
  });
}

export function applyReplacements(text, replacements = []) {
  let out = text;
  for (const r of replacements) {
    if (!r || !r.from) continue;
    out = out.split(r.from).join(r.to ?? '');
  }
  return out;
}

// Limpa espaços e linhas vazias que sobram depois de remover coisas.
export function tidy(text) {
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, '').replace(/^[ \t]+(?=\S)/, (s) => s))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^(\s*(?:👉|➡️|🔗|link:?)\s*)$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
