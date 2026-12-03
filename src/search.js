import { logEvent } from './db.js';
import { safeFetch, readLimited } from './netguard.js';
// Busca de produtos pelo nome (para ofertas sem link aproveitável) e leitura de páginas de produto.
import crypto from 'node:crypto';
import { UA } from './links.js';
import { titleSimilarity } from './parse.js';

const num = (s) => {
  if (s == null) return null;
  const t = String(s).replace(/[^\d,.]/g, '');
  if (!t) return null;
  if (/,\d{1,2}$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.'));
  return Number(t.replace(/,/g, ''));
};

// ---------------- Mercado Livre ----------------
export async function searchMercadoLivre(query, limit = 8) {
  // 0) API oficial com o seu aplicativo (Programas de Afiliado → Fotos do ML pela API)
  try {
    const { mlApiReady, mlApiSearch } = await import('./mlapi.js');
    if (mlApiReady()) { const r = await mlApiSearch(query, limit); if (r.length) return r; }
  } catch { /* segue */ }
  // 1) API pública
  try {
    const r = await fetch(`https://api.mercadolibre.com/sites/MLB/search?q=${encodeURIComponent(query)}&limit=${limit}`, {
      headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000),
    });
    if (r.ok) {
      const j = await r.json();
      if (Array.isArray(j.results) && j.results.length) {
        return j.results.map((it) => ({
          title: it.title, price: it.price, oldPrice: it.original_price || null,
          url: it.permalink, image: (it.thumbnail || '').replace('-I.jpg', '-O.jpg'), store: 'mercadolivre',
        }));
      }
    }
  } catch { /* sem acesso */ }
  // A página de busca do ML exige verificação antirrobô a partir de servidores; não usamos.
  // Caminho oficial (futuro): token de aplicativo do ML Developers na API de busca.
  return [];
}

// ---------------- Shopee (Affiliate Open API) ----------------
export async function shopeeGraphql(cred, query) {
  const payload = JSON.stringify({ query });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHash('sha256').update(`${cred.appId}${ts}${payload}${cred.secret}`).digest('hex');
  const res = await fetch('https://open-api.affiliate.shopee.com.br/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `SHA256 Credential=${cred.appId}, Timestamp=${ts}, Signature=${sig}` },
    body: payload, signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (json.errors) throw new Error(`Shopee: ${JSON.stringify(json.errors).slice(0, 200)}`);
  return json.data;
}

export async function searchShopee(cred, keyword, { limit = 10, sortType = 1, page = 1 } = {}) {
  if (!cred?.appId || !cred?.secret) throw new Error('credenciais da Shopee não cadastradas');
  const q = `{ productOfferV2(keyword: ${JSON.stringify(keyword)}, limit: ${limit}, page: ${page}, sortType: ${sortType}) {
    nodes { itemId productName price priceMin priceMax priceDiscountRate imageUrl offerLink productLink commissionRate shopName sales ratingStar }
  } }`;
  const data = await shopeeGraphql(cred, q);
  return (data?.productOfferV2?.nodes || []).map((n) => {
    const price = Number(n.priceMin || n.price) || null;
    const rate = Number(n.priceDiscountRate) || 0;
    return {
      title: n.productName, price, oldPrice: rate > 0 && price ? Math.round((price / (1 - rate / 100)) * 100) / 100 : null,
      discount: rate || null, url: n.productLink, affiliateUrl: n.offerLink, image: n.imageUrl, store: 'shopee',
      productKey: `shopee:${n.itemId}`, commission: Number(n.commissionRate) || null, shop: n.shopName,
      sales: n.sales, rating: n.ratingStar,
    };
  });
}

// Páginas de campanha/cupom da Shopee (Super Ofertas, Pix Day, Cupom de Desconto...) pela API: o link já vem com a sua ID.
// Usado quando o post de outro grupo tem "Resgate o cupom aqui 👉" com link travado: acha a página pelo nome escrito no post.
const campCache = new Map();
let campList = null;
export async function shopeeCampaignLink(cred, label) {
  if (!cred?.appId || !cred?.secret) return null;
  const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const STOP = /^(shopee|na|no|da|do|de|em|aqui|resgate|resgatar|pegue|cupom|cupons|o|os|a|as|link|clique|confira|ative|outros|mais|e|com|ate|off|r|\d+)$/;
  const words = norm(label).split(' ').filter((w) => w.length > 1 && !STOP.test(w));
  const day = new Date().toISOString().slice(0, 10);
  const key = `${day}|${words.join(' ')}`;
  if (campCache.has(key)) return campCache.get(key);
  let found = null;
  if (words.length) {
    try {
      // Lista das campanhas ativas da Shopee (guardada por 1h) e compara com o nome escrito no post
      if (!campList || Date.now() - campList.at > 3600000) {
        const all = [];
        for (let page = 1; page <= 4; page++) {
          const data = await shopeeGraphql(cred, `{ shopeeOfferV2(sortType: 2, page: ${page}, limit: 50) { nodes { offerName offerLink originalLink periodEndTime } pageInfo { hasNextPage } } }`);
          all.push(...(data?.shopeeOfferV2?.nodes || []));
          if (!data?.shopeeOfferV2?.pageInfo?.hasNextPage) break;
        }
        campList = { at: Date.now(), nodes: all };
        logEvent('shopee', `campanhas da Shopee carregadas: ${all.length}`, { exemplos: all.slice(0, 25).map((n) => `${n.offerName} | ${String(n.originalLink || '').replace(/^https?:\/\/[^/]+/, '').slice(0, 50)}`) });
      }
      let best = 0;
      for (const n of campList.nodes) {
        if (n.periodEndTime && n.periodEndTime * 1000 < Date.now()) continue;
        const name = new Set(norm(`${n.offerName} ${String(n.originalLink || '').replace(/[-/_]/g, ' ')}`).split(' '));
        const hit = words.filter((w) => name.has(w)).length / words.length;
        if (hit > best && hit >= 0.6) { best = hit; found = { url: n.offerLink, name: n.offerName }; }
      }
      logEvent('shopee', found ? `cupom/campanha achado: ${found.name}` : 'campanha não achada: página geral de cupons', { texto: label.slice(0, 80), palavras: words });
    } catch (e) { console.error('[shopee campanha]', e.message); logEvent('shopee', 'erro ao buscar campanhas', { erro: e.message }); }
  }
  campCache.set(key, found);
  return found;
}

// Um produto da Shopee pelo endereço (shopId.itemId): foto, nome e preço vêm da API de afiliados
export async function shopeeItem(cred, url) {
  if (!cred?.appId || !cred?.secret || !url) return null;
  let full = url;
  const IDS = /-i\.(\d+)\.(\d+)|\/product\/(\d+)\/(\d+)|\/(\d{5,})\/(\d{5,})(?:[/?#]|$)/;
  if (!IDS.test(full)) {
    try { full = await (await import('./links.js')).expandUrl(url); } catch { return null; }
  }
  const g = full.match(IDS);
  if (!g) return null;
  const [shopId, itemId] = g.slice(1).filter(Boolean);
  const data = await shopeeGraphql(cred, `{ productOfferV2(shopId: ${shopId}, itemId: ${itemId}, limit: 1) {
    nodes { itemId productName price priceMin imageUrl productLink offerLink } } }`);
  const n = data?.productOfferV2?.nodes?.[0];
  return n ? { title: n.productName, price: Number(n.priceMin || n.price) || null, image: n.imageUrl, url: n.productLink || full, affiliateUrl: n.offerLink } : null;
}

// ---------------- Achar o produto pelo nome ----------------
export async function findByTitle({ title, store, price }, credentials) {
  if (!title || !store) return null;
  let results = [];
  if (store === 'mercadolivre') results = await searchMercadoLivre(title);
  else if (store === 'shopee' && credentials?.shopee?.appId) results = await searchShopee(credentials.shopee, title, { limit: 10 });
  else return null;
  let best = null;
  for (const r of results) {
    const sim = titleSimilarity(title, r.title);
    const priceOk = !price || !r.price || Math.abs(r.price - price) / price <= 0.15;
    const score = sim * (priceOk ? 1 : 0.5);
    if (!best || score > best.score) best = { ...r, score };
  }
  return best && best.score >= 0.6 ? best : null;
}

// ---------------- Ler página de produto (publicar colando a URL) ----------------
export async function fetchProductInfo(url) {
  const res = await safeFetch(url, { headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' }, signal: AbortSignal.timeout(15000) });
  if (res.status === 403 || res.status === 503) throw new Error(`a loja não deixou ler a página (${res.status}); preencha os dados à mão`);
  const html = await readLimited(res, 1500000);
  const meta = (p) => {
    const m = html.match(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${p}["'][^>]+content=["']([^"']+)["']`, 'i')) ||
      html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name|itemprop)=["']${p}["']`, 'i'));
    return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'") : null;
  };
  let title = meta('og:title') || (html.match(/<title>([^<]+)/) || [])[1] || null;
  let image = meta('og:image');
  let price = num(meta('product:price:amount') || meta('price'));
  let oldPrice = null;
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(m[1]);
      for (const d of [].concat(data, data['@graph'] || [])) {
        if (!d || !/Product/i.test(d['@type'])) continue;
        title = d.name || title;
        image = image || [].concat(d.image || [])[0];
        const off = [].concat(d.offers || [])[0];
        if (off) price = num(off.price ?? off.lowPrice) || price;
      }
    } catch { /* ignora */ }
  }
  if (!price) {
    const ml = html.match(/<meta itemprop="price" content="([\d.]+)"/) || html.match(/andes-money-amount__fraction[^>]*>([\d.]+)</);
    if (ml) price = num(ml[1]);
  }
  const prev = html.match(/andes-money-amount--previous[\s\S]{0,400}?andes-money-amount__fraction[^>]*>([\d.]+)</);
  if (prev) oldPrice = num(prev[1]);
  if (title) title = title.replace(/\s*[|\-–]\s*(Mercado Livre|Amazon\.com\.br|Shopee Brasil|Magazine Luiza|KaBuM!?)\s*$/i, '').trim();
  return { title, image, price, oldPrice, finalUrl: res.url };
}
