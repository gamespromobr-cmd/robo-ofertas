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
  } catch { /* tenta a página de busca */ }
  // 2) Página de busca
  const slug = query.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const r = await fetch(`https://lista.mercadolivre.com.br/${slug}`, {
    headers: { 'user-agent': UA, 'accept-language': 'pt-BR' }, signal: AbortSignal.timeout(15000),
  });
  const html = await r.text();
  const out = [];
  for (const card of html.split(/<li[^>]+class="[^"]*ui-search-layout__item/).slice(1, limit + 1)) {
    const a = card.match(/poly-component__title[^>]*href="([^"]+)"[^>]*>([^<]+)</) || card.match(/href="([^"]+)"[^>]*class="[^"]*poly-component__title[^"]*"[^>]*>([^<]+)</);
    if (!a) continue;
    const prices = [...card.matchAll(/andes-money-amount__fraction[^>]*>([\d.]+)</g)].map((m) => num(m[1]));
    const img = card.match(/<img[^>]+(?:data-src|src)="(https:\/\/http2\.mlstatic\.com[^"]+)"/);
    out.push({
      title: a[2].trim(), url: a[1].replace(/&amp;/g, '&'), store: 'mercadolivre',
      price: prices.length > 1 ? prices[1] : prices[0] || null, oldPrice: prices.length > 1 ? prices[0] : null,
      image: img ? img[1] : null,
    });
  }
  return out;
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
  const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (res.status === 403 || res.status === 503) throw new Error(`a loja não deixou ler a página (${res.status}); preencha os dados à mão`);
  const html = (await res.text()).slice(0, 1500000);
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
