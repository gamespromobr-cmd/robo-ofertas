// Identifica a loja de cada link, abre links encurtados e converte para o seu link de afiliado.
import crypto from 'node:crypto';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const STORES = {
  mercadolivre: { name: 'Mercado Livre' },
  amazon: { name: 'Amazon' },
  shopee: { name: 'Shopee' },
  aliexpress: { name: 'AliExpress' },
  awin: { name: 'Awin (várias lojas)' },
  magalu: { name: 'Magalu' },
};

// Encurtadores e redes que precisam ser abertos para achar a loja de verdade
const SHORTENERS = [
  'meli.la', 'amzn.to', 'a.co', 'amzn.eu', 's.shopee.com.br', 'shope.ee', 'shp.ee', 's.click.aliexpress.com',
  'a.aliexpress.com', 'tidd.ly', 'awin1.com', 'www.awin1.com', 'bit.ly', 'tinyurl.com', 'cutt.ly', 'is.gd',
  'divulgador.magalu.com', 'maga.lu', 'onelink.me', 'linktr.ee', 'click.linksynergy.com',
];

function host(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function hostIs(h, domain) {
  return h === domain || h.endsWith('.' + domain);
}

export function isShortener(url) {
  const h = host(url);
  return SHORTENERS.some((d) => hostIs(h, d.replace(/^www\./, '')));
}

// Loja pelo domínio final (depois de abrir o encurtador)
export function detectStore(url, awinDomains = new Set()) {
  const h = host(url);
  if (!h) return null;
  if (hostIs(h, 'mercadolivre.com.br') || hostIs(h, 'mercadolivre.com') || hostIs(h, 'mercadolibre.com') || h === 'meli.la') return 'mercadolivre';
  if (/^amazon\.com\.br$|\.amazon\.com\.br$/.test(h) || ['amzn.to', 'a.co'].includes(h)) return 'amazon';
  if (hostIs(h, 'shopee.com.br') || ['shope.ee', 'shp.ee'].includes(h)) return 'shopee';
  if (hostIs(h, 'aliexpress.com') || hostIs(h, 'aliexpress.us')) return 'aliexpress';
  if (hostIs(h, 'magazineluiza.com.br') || hostIs(h, 'magazinevoce.com.br') || h === 'maga.lu') return 'magalu';
  if (h === 'tidd.ly' || hostIs(h, 'awin1.com')) return 'awin';
  for (const d of awinDomains) if (hostIs(h, d)) return 'awin';
  return null;
}

// Abre o link seguindo redirecionamentos (até 10) e devolve a URL final.
export async function expandUrl(url, { maxHops = 10, timeoutMs = 12000 } = {}) {
  let current = url;
  for (let i = 0; i < maxHops; i++) {
    // Awin: o destino já vem no parâmetro "ued", não precisa abrir
    const u = new URL(current);
    if (hostIs(u.hostname, 'awin1.com') && u.searchParams.get('ued')) return u.searchParams.get('ued');
    let res;
    try {
      res = await fetch(current, {
        redirect: 'manual',
        headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (i === 0) throw new Error(`não consegui abrir ${current}: ${e.message}`);
      return current;
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString();
      continue;
    }
    if (res.status === 200 && isShortener(current)) {
      // Alguns encurtadores usam meta refresh ou JavaScript
      const html = (await res.text()).slice(0, 200000);
      const m =
        html.match(/http-equiv=["']?refresh["']?[^>]*url=([^"'>]+)/i) ||
        html.match(/(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i) ||
        html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
        html.match(/property=["']og:url["'][^>]+content=["']([^"']+)["']/i);
      if (m) {
        current = new URL(m[1].replace(/&amp;/g, '&'), current).toString();
        continue;
      }
    }
    res.body?.cancel?.().catch(() => {});
    return current;
  }
  return current;
}

// ---------------- Amazon ----------------
export function amazonAsin(url) {
  const m = url.match(/\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/asin|o\/ASIN)\/([A-Z0-9]{10})/i);
  return m ? m[1].toUpperCase() : null;
}

export function convertAmazon(finalUrl, cred) {
  if (!cred.tag) throw new Error('tag da Amazon não cadastrada');
  const asin = amazonAsin(finalUrl);
  if (asin) return { url: `https://www.amazon.com.br/dp/${asin}?tag=${encodeURIComponent(cred.tag)}`, productKey: `amazon:${asin}` };
  // Página que não é de produto (busca, promoção): mantém o caminho e troca a tag
  const u = new URL(finalUrl);
  for (const p of [...u.searchParams.keys()]) if (/^(tag|ref|linkCode|linkId|ascsubtag|psc|smid|th|pd_rd.*|pf_rd.*|content-id|_encoding|camp|creative)$/i.test(p)) u.searchParams.delete(p);
  u.searchParams.set('tag', cred.tag);
  u.hostname = 'www.amazon.com.br';
  return { url: u.toString(), productKey: `amazon:${u.pathname}` };
}

// ---------------- Magalu ----------------
export function convertMagalu(finalUrl, cred) {
  const store = (cred.store || '').trim().replace(/^.*magazinevoce\.com\.br\/(magazine)?/i, '').replace(/\/.*$/, '');
  if (!store) throw new Error('loja do Magazine Você não cadastrada');
  const u = new URL(finalUrl);
  let path = u.pathname;
  if (hostIs(u.hostname, 'magazinevoce.com.br')) path = path.replace(/^\/magazine[^/]+/, '');
  const m = path.match(/\/p\/([a-z0-9]+)/i);
  return { url: `https://www.magazinevoce.com.br/magazine${store}${path}`, productKey: `magalu:${m ? m[1] : path}` };
}

// ---------------- Shopee (Affiliate Open API) ----------------
export function shopeeIds(url) {
  const m = url.match(/-i\.(\d+)\.(\d+)/) || url.match(/\/product\/(\d+)\/(\d+)/) || url.match(/\/(\d+)\/(\d+)(?:\?|$)/);
  return m ? `${m[1]}.${m[2]}` : null;
}

export async function convertShopee(finalUrl, cred) {
  if (!cred.appId || !cred.secret) throw new Error('App ID e Secret da Shopee não cadastrados');
  const ids = shopeeIds(finalUrl);
  const clean = ids ? `https://shopee.com.br/product/${ids.replace('.', '/')}` : finalUrl.split('?')[0];
  const subIds = cred.subId ? `, subIds: [${JSON.stringify(cred.subId)}]` : '';
  const payload = JSON.stringify({
    query: `mutation { generateShortLink(input: { originUrl: ${JSON.stringify(clean)}${subIds} }) { shortLink } }`,
  });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHash('sha256').update(`${cred.appId}${ts}${payload}${cred.secret}`).digest('hex');
  const res = await fetch('https://open-api.affiliate.shopee.com.br/graphql', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `SHA256 Credential=${cred.appId}, Timestamp=${ts}, Signature=${sig}`,
    },
    body: payload,
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  const link = json?.data?.generateShortLink?.shortLink;
  if (!link) throw new Error(`Shopee recusou: ${JSON.stringify(json.errors || json).slice(0, 200)}`);
  return { url: link, productKey: `shopee:${ids || clean}` };
}

// ---------------- AliExpress (Portals API) ----------------
export function aliexpressId(url) {
  const m = url.match(/\/item\/(\d+)\.html/) || url.match(/[?&](?:productIds?|itemId)=(\d+)/);
  return m ? m[1] : null;
}

export async function convertAliexpress(finalUrl, cred) {
  if (!cred.appKey || !cred.appSecret || !cred.trackingId) throw new Error('credenciais do AliExpress incompletas');
  const id = aliexpressId(finalUrl);
  const source = id ? `https://pt.aliexpress.com/item/${id}.html` : finalUrl.split('?')[0];
  const params = {
    app_key: cred.appKey,
    method: 'aliexpress.affiliate.link.generate',
    sign_method: 'sha256',
    timestamp: String(Date.now()),
    promotion_link_type: '0',
    source_values: source,
    tracking_id: cred.trackingId,
  };
  const base = Object.keys(params).sort().map((k) => k + params[k]).join('');
  params.sign = crypto.createHmac('sha256', cred.appSecret).update(base).digest('hex').toUpperCase();
  const res = await fetch('https://api-sg.aliexpress.com/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  const r = json?.aliexpress_affiliate_link_generate_response?.resp_result;
  const link = r?.result?.promotion_links?.promotion_link?.[0]?.promotion_link;
  if (!link) throw new Error(`AliExpress recusou: ${JSON.stringify(json.error_response || r || json).slice(0, 200)}`);
  return { url: link, productKey: `aliexpress:${id || source}` };
}

// ---------------- Awin (Link Builder API) ----------------
let awinCache = { at: 0, key: '', domains: new Map() };

export function parseAwinOverrides(text) {
  // Uma por linha: "kabum.com.br=17729"
  const map = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^([a-z0-9.-]+)\s*[=:;,\s]\s*(\d+)$/i);
    if (m) map.set(m[1].toLowerCase().replace(/^www\./, ''), Number(m[2]));
  }
  return map;
}

export async function awinDomains(cred) {
  const overrides = parseAwinOverrides(cred.overrides);
  if (!cred.publisherId || !cred.token) return overrides;
  const key = cred.publisherId + cred.token;
  if (awinCache.key === key && Date.now() - awinCache.at < 12 * 3600 * 1000) {
    return new Map([...awinCache.domains, ...overrides]);
  }
  const domains = new Map();
  try {
    const res = await fetch(
      `https://api.awin.com/publishers/${cred.publisherId}/programmes?relationship=joined`,
      { headers: { authorization: `Bearer ${cred.token}` }, signal: AbortSignal.timeout(20000) },
    );
    const list = await res.json();
    if (Array.isArray(list)) {
      for (const p of list) {
        const h = host(p.displayUrl?.startsWith('http') ? p.displayUrl : `https://${p.displayUrl || ''}`);
        if (h) domains.set(h, p.id);
      }
    }
    awinCache = { at: Date.now(), key, domains };
  } catch (e) {
    console.error('[awin] falha ao listar programas:', e.message);
  }
  return new Map([...domains, ...overrides]);
}

export async function convertAwin(finalUrl, cred, domainMap) {
  if (!cred.publisherId || !cred.token) throw new Error('ID de publisher e token da Awin não cadastrados');
  const h = host(finalUrl);
  let advertiserId;
  for (const [d, id] of domainMap) if (hostIs(h, d)) advertiserId = id;
  if (!advertiserId) throw new Error(`loja ${h} não aprovada na sua conta Awin`);
  const clean = new URL(finalUrl);
  for (const p of [...clean.searchParams.keys()]) if (/^(utm_|awc|sv1|sv_campaign_id|source|gclid|fbclid)/i.test(p)) clean.searchParams.delete(p);
  const res = await fetch(`https://api.awin.com/publishers/${cred.publisherId}/linkbuilder/generate`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cred.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ advertiserId, destinationUrl: clean.toString(), shorten: true }),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  const link = json.shortUrl || json.url;
  if (!link) throw new Error(`Awin recusou: ${JSON.stringify(json).slice(0, 200)}`);
  return { url: link, productKey: `awin:${h}${clean.pathname}` };
}

// ---------------- Mercado Livre (sessão do painel de afiliados) ----------------
export function mlItemId(url) {
  const m = url.match(/\b(MLB)-?(\d{6,})/i);
  return m ? `MLB${m[2]}` : null;
}

export function cleanMlUrl(finalUrl) {
  const u = new URL(finalUrl);
  // Remove rastreio de quem postou (matt_*, forceInApp, ref etc.)
  const keep = new URL(`${u.origin}${u.pathname}`);
  if (u.hash && /^#.*wid=/.test(u.hash)) keep.hash = u.hash;
  return keep.toString();
}

// O ML não tem API pública de links. Usamos a mesma chamada que o "Gerador de links"
// do painel de afiliados faz, com a sessão (cookies) da sua conta.
const ML_DEFAULT_ENDPOINT = 'https://www.mercadolivre.com.br/affiliate-program/api/v2/affiliates/createLink';

export async function convertMercadoLivre(finalUrl, cred) {
  if (!cred.cookie) throw new Error('sessão do Mercado Livre não cadastrada');
  const url = cleanMlUrl(finalUrl);
  const csrf = (cred.cookie.match(/(?:^|;\s*)_csrf=([^;]+)/) || [])[1];
  const res = await fetch(cred.endpoint || ML_DEFAULT_ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      cookie: cred.cookie,
      origin: 'https://www.mercadolivre.com.br',
      referer: 'https://www.mercadolivre.com.br/afiliados/linkbuilder',
      'user-agent': UA,
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
    },
    body: JSON.stringify({ urls: [url], tag: cred.tag || undefined }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('sessão do Mercado Livre expirada: reconecte no painel');
  const json = await res.json().catch(() => ({}));
  const item = json?.urls?.[0] || json?.links?.[0] || json;
  const link = item?.short_url || item?.shortUrl || item?.url_short || item?.long_url;
  if (!link) throw new Error(`Mercado Livre recusou (${res.status}): ${JSON.stringify(json).slice(0, 200)}`);
  return { url: link, productKey: `ml:${mlItemId(url) || url}` };
}

// ---------------- Conversão de um link ----------------
export async function convertLink(rawUrl, credentials, { enabledStores, awinMap } = {}) {
  let finalUrl = rawUrl;
  if (isShortener(rawUrl) || /mercadolivre\.com(\.br)?\/(sec|social)\//i.test(rawUrl)) {
    finalUrl = await expandUrl(rawUrl);
  }
  const domains = awinMap || new Map();
  const store = detectStore(finalUrl, new Set(domains.keys()));
  if (!store) return { store: null, original: rawUrl, finalUrl };
  if (enabledStores && !enabledStores.includes(store)) return { store, original: rawUrl, finalUrl, skipped: true };
  const c = credentials[store] || {};
  let result;
  if (store === 'amazon') result = convertAmazon(finalUrl, c);
  else if (store === 'magalu') result = convertMagalu(finalUrl, c);
  else if (store === 'shopee') result = await convertShopee(finalUrl, c);
  else if (store === 'aliexpress') result = await convertAliexpress(finalUrl, c);
  else if (store === 'awin') result = await convertAwin(finalUrl, c, domains);
  else if (store === 'mercadolivre') result = await convertMercadoLivre(finalUrl, c);
  return { store, original: rawUrl, finalUrl, ...result };
}

export function configuredStores(credentials) {
  const c = credentials;
  return Object.keys(STORES).filter((s) => {
    if (s === 'amazon') return !!c.amazon?.tag;
    if (s === 'mercadolivre') return !!c.mercadolivre?.cookie;
    if (s === 'shopee') return !!(c.shopee?.appId && c.shopee?.secret);
    if (s === 'aliexpress') return !!(c.aliexpress?.appKey && c.aliexpress?.appSecret && c.aliexpress?.trackingId);
    if (s === 'awin') return !!((c.awin?.publisherId && c.awin?.token));
    if (s === 'magalu') return !!c.magalu?.store;
    return false;
  });
}
