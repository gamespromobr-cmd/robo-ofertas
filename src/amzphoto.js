// Foto da Amazon que funciona sempre.
// O atalho pelo código do produto (m.media-amazon.com/images/P/ASIN...) devolve um quadradinho vazio de 1x1
// para muitos produtos (lançamentos, vendedores parceiros). Por isso o robô CONFERE a foto: se vier vazia ou
// pequena, lê a foto principal da página do produto (a Amazon deixa o servidor abrir a página do produto).
import { UA } from './links.js';
import { safeFetch, readLimited } from './netguard.js';

const cache = new Map(); // asin -> url boa (ou null)

export const amazonQuick = (asin) => `https://m.media-amazon.com/images/P/${asin}.01._SCRMZZZZZZ_.jpg`;

// Baixa só o começo da imagem para ver se é de verdade (a vazia tem ~40 bytes)
export async function imageOk(url, minBytes = 6000) {
  try {
    const r = await safeFetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000) });
    if (!r.ok || !/image\//.test(r.headers.get('content-type') || 'image/')) return false;
    const len = Number(r.headers.get('content-length') || 0);
    if (len) { r.body?.cancel?.().catch(() => {}); return len >= minBytes; }
    const buf = await r.arrayBuffer();
    return buf.byteLength >= minBytes;
  } catch { return false; }
}

// Foto principal da página do produto (a mesma que aparece grande na Amazon)
export async function amazonPagePhoto(asin) {
  const r = await safeFetch(`https://www.amazon.com.br/dp/${asin}`, {
    headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9', accept: 'text/html' }, signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`a Amazon respondeu ${r.status}`);
  const html = await readLimited(r, 1500000);
  const pick = html.match(/id="landingImage"[^>]*data-old-hires="(https:[^"]+)"/) || html.match(/data-old-hires="(https:[^"]+)"/)
    || html.match(/"hiRes":"(https:[^"]+)"/) || html.match(/"large":"(https:[^"]+)"/)
    || html.match(/<meta[^>]+property="og:image"[^>]+content="(https:[^"]+)"/);
  if (!pick) throw new Error('a página da Amazon não trouxe foto');
  return pick[1].replace(/\\u002F/g, '/');
}

export async function amazonPhoto(asin) {
  if (!asin) return null;
  if (cache.has(asin)) return cache.get(asin);
  let url = null;
  const quick = amazonQuick(asin);
  if (await imageOk(quick)) url = quick;
  else {
    try { url = await amazonPagePhoto(asin); } catch { url = null; }
  }
  cache.set(asin, url);
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return url;
}

// Atalho que sabidamente pode vir vazio (para conferir as ofertas antigas)
export const isQuickAmazon = (u) => /m\.media-amazon\.com\/images\/P\//.test(String(u || ''));
