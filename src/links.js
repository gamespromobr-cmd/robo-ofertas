// Identifica a loja de cada link, abre links encurtados e converte para o seu link de afiliado.
import crypto from 'node:crypto';
import { guardUrl, safeFetch, readLimited } from './netguard.js';

export const UA =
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
  'meli.la', 'amzn.to', 'link.amazon', 'a.co', 'amzn.eu', 's.shopee.com.br', 'shope.ee', 'shp.ee', 's.click.aliexpress.com',
  'a.aliexpress.com', 'tidd.ly', 'awin1.com', 'www.awin1.com', 'bit.ly', 'tinyurl.com', 'cutt.ly', 'is.gd',
  'divulgador.magalu.com', 'maga.lu', 'onelink.me', 'click.linksynergy.com',
  'amzlink.to', 'amzn.divulgador.link', 'rebrand.ly', 'shorturl.at', 'encurtador.com.br', 'l.ead.me', 'tiny.cc', 's.id',
];

// Links que nunca levam a uma loja: não precisa abrir
const NOT_STORE = /(^|\.)(whatsapp\.com|wa\.me|t\.me|telegram\.me|instagram\.com|facebook\.com|fb\.com|linktr\.ee|beacons\.ai|bio\.link|youtube\.com|youtu\.be|tiktok\.com|twitter\.com|x\.com|threads\.net|google\.com)$/i;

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
  if (/^amazon\.com\.br$|\.amazon\.com\.br$/.test(h) || ['amzn.to', 'a.co', 'link.amazon'].includes(h)) return 'amazon';
  if (hostIs(h, 'shopee.com.br') || ['shope.ee', 'shp.ee'].includes(h)) return 'shopee';
  if (hostIs(h, 'aliexpress.com') || hostIs(h, 'aliexpress.us')) return 'aliexpress';
  if (hostIs(h, 'magazineluiza.com.br') || hostIs(h, 'magazinevoce.com.br') || h === 'maga.lu') return 'magalu';
  if (h === 'tidd.ly' || hostIs(h, 'awin1.com')) return 'awin';
  for (const d of awinDomains) if (hostIs(h, d)) return 'awin';
  return null;
}

// Abre o link seguindo redirecionamentos (até 10) e devolve a URL final.
// Sites que estão bloqueando o robô: espera antes de tentar de novo (não insiste à toa)
const domainBlock = new Map(); // host -> { until, n }
function markBlocked(host) {
  const b = domainBlock.get(host) || { n: 0 };
  b.n = Math.min(b.n + 1, 4);
  b.until = Date.now() + Math.min(60, 5 * 2 ** (b.n - 1)) * 60000; // 5, 10, 20, 40 min (máx. 60)
  domainBlock.set(host, b);
}
export function blockedHosts() {
  return [...domainBlock.entries()].filter(([, b]) => b.until > Date.now()).map(([h, b]) => ({ host: h, ate: b.until }));
}
const CHALLENGE = /browser verification|verificando (seu|o) navegador|checking your browser|just a moment|cf-challenge|captcha|are you a robot|n[aã]o sou um rob[oô]/i;

export async function expandUrl(url, { maxHops = 10, timeoutMs = 12000 } = {}) {
  let current = url;
  for (let i = 0; i < maxHops; i++) {
    // Awin: o destino já vem no parâmetro "ued", não precisa abrir
    const u = new URL(current);
    if (hostIs(u.hostname, 'awin1.com') && u.searchParams.get('ued')) return u.searchParams.get('ued');
    await guardUrl(current); // nunca abre endereço interno (SSRF)
    const host = u.hostname.toLowerCase();
    const blk = domainBlock.get(host);
    if (blk && blk.until > Date.now()) throw Object.assign(new Error(`link protegido contra robôs (${host}, aguardando)`), { blocked: true });
    let res;
    try {
      res = await fetch(current, {
        redirect: 'manual',
        headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (i === 0) throw Object.assign(new Error(`não consegui abrir ${current}: ${e.message}`), { blocked: true });
      return current;
    }
    if (res.status === 403 || res.status === 429 || res.status === 503) {
      markBlocked(host);
      const err = new Error(`link protegido contra robôs (${res.status})`);
      err.blocked = true;
      throw err;
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString();
      continue;
    }
    if (res.status === 200 && !detectStore(current)) {
      // Encurtador com meta refresh/JavaScript, ou página de verificação antirrobô (só identifica, não tenta passar)
      const html = await readLimited(res, 300000);
      if (CHALLENGE.test(html.slice(0, 60000))) {
        markBlocked(host);
        throw Object.assign(new Error('link protegido contra robôs (página de verificação)'), { blocked: true });
      }
      const m =
        html.match(/http-equiv=["']?refresh["']?[^>]*url=([^"'>]+)/i) ||
        html.match(/(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i) ||
        html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
        html.match(/property=["']og:url["'][^>]+content=["']([^"']+)["']/i);
      if (m) {
        current = new URL(m[1].replace(/&amp;/g, '&'), current).toString();
        continue;
      }
      return current;
    }
    domainBlock.delete(host);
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
  // Tira o rastreio de quem postou (ref_, btn_ref, linkId...) e deixa o link curto e limpo
  for (const p of [...u.searchParams.keys()]) {
    if (/^(tag|ref_?|linkCode|linkId|ascsubtag|psc|smid|th|btn_.*|pd_rd.*|pf_rd.*|content-id|_encoding|camp|creative|creativeASIN|sr|qid|sprefix|crid|dib.*|language|social_share|starsLeft|tl|sbo)$/i.test(p)) u.searchParams.delete(p);
  }
  u.pathname = u.pathname.replace(/\/ref=[^/]*$/i, '');
  u.searchParams.set('tag', cred.tag);
  u.hostname = 'www.amazon.com.br';
  return { url: u.toString(), productKey: `amazon:${u.pathname}` };
}

// ---------------- Magalu ----------------
// Parceiro Magalu: o robô monta o link sozinho (sem abrir nada), igual ao link longo do ML.
// Você cola UM link seu gerado no app/site do Parceiro Magalu; o robô abre uma vez, guarda a sua identificação
// (os parâmetros do link: partner_id, promoter_id, tag/utm...) e coloca em qualquer produto da Magalu.
const magaluParamsCache = new Map();
export async function magaluParams(cred) {
  const sample = String(cred.sampleLink || '').trim();
  if (!sample) return null;
  if (magaluParamsCache.has(sample)) return magaluParamsCache.get(sample);
  let final = sample;
  const hasStore = !!String(cred.store || '').trim();
  if (!/[?&](partner_id|promoter_id|utm_source|tag)=/i.test(sample) && !/magazinevoce\.com\.br\/magazine/i.test(sample)) {
    // Com a sua loja (magazinevoce.com.br/magazineSEUNOME) cadastrada, não precisa abrir nada: o link vai pela loja.
    // A Magalu bloqueia robôs, então abrir o link de exemplo falhava e NENHUM link da Magalu era convertido.
    if (hasStore) { magaluParamsCache.set(sample, null); return null; }
    try { final = await expandUrl(sample); } catch (e) {
      throw new Error(`não consegui abrir o seu link do Parceiro Magalu (${e.message}): cadastre a sua loja (magazinevoce.com.br/magazineSEUNOME) em Programas de Afiliado`);
    }
  }
  const u = new URL(final);
  const params = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (!/^(srsltid|gclid|fbclid|_ga|seller_id|sku)$/i.test(k)) params.set(k, v);
  const out = { host: u.hostname, params: params.toString(), store: (u.pathname.match(/^\/(magazine[^/]+)/i) || [])[1] || null };
  if (!out.params && !out.store) {
    if (hasStore) { magaluParamsCache.set(sample, null); return null; }
    throw new Error('o link do Parceiro Magalu não trouxe a sua identificação: cole o link completo que abre no navegador');
  }
  magaluParamsCache.set(sample, out);
  return out;
}

export async function convertMagalu(finalUrl, cred) {
  const learned = await magaluParams(cred);
  if (learned) {
    const u = new URL(finalUrl);
    let path = u.pathname;
    if (hostIs(u.hostname, 'magazinevoce.com.br')) path = path.replace(/^\/magazine[^/]+/, '');
    const m = path.match(/\/p\/([a-z0-9]+)/i);
    const base = learned.store ? `https://www.magazinevoce.com.br/${learned.store}${path}` : `https://www.magazineluiza.com.br${path}`;
    return { url: learned.params ? `${base}?${learned.params}` : base, productKey: `magalu:${m ? m[1] : path}` };
  }
  const store = (cred.store || '').trim().replace(/^.*magazinevoce\.com\.br\/(magazine)?/i, '').replace(/\/.*$/, '');
  if (!store) throw new Error('cole um link seu do Parceiro Magalu em Programas de Afiliado');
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
// Mesmo pedido que a barra de afiliados da página do produto faz (referência: Afilimax/mercado-livre-provider, MIT).
export function mlItemId(url) {
  const m = url.match(/\b(MLB)-?(\d{6,})/i);
  return m ? `MLB${m[2]}` : null;
}

export function cleanMlUrl(finalUrl) {
  const u = new URL(finalUrl);
  return `${u.origin}${u.pathname}`.replace(/\/$/, '');
}

// Endereço mais curto possível do produto no ML (sem o nome do produto no caminho, sem rastreios)
export function mlCompactUrl(url) {
  const u = new URL(url);
  const cat = u.pathname.match(/\/p\/(MLB\d+)/i);
  if (cat) return `https://www.mercadolivre.com.br/p/${cat[1].toUpperCase()}`;
  const item = u.pathname.match(/(MLB)-?(\d{6,})/i);
  if (item) return `https://produto.mercadolivre.com.br/MLB-${item[2]}-_JM`;
  return cleanMlUrl(url);
}

export function isMlSocial(url) {
  return /mercadolivre\.com\.br\/social\//i.test(url);
}

// Aceita o cookie como "a=1; b=2" (Header String) ou como JSON do Cookie-Editor
export function normalizeCookie(raw) {
  const s = String(raw || '').trim();
  if (s.startsWith('[')) {
    try {
      return JSON.parse(s).map((c) => `${c.name}=${c.value}`).join('; ');
    } catch {
      return s;
    }
  }
  return s.replace(/^cookie:\s*/i, '');
}

// Vitrine "social" de outro afiliado (mercadolivre.com.br/social/...): a página tem VÁRIOS produtos.
// Com o nome da oferta (hint), escolhe o card com nome parecido; sem card parecido, não chuta (erro → fica travado).
// Antes pegava o destaque ou o primeiro produto da vitrine, e o post saía com outro produto (Astro Bot → Resonance).
export async function resolveMlSocial(socialUrl, hint = '') {
  const res = await safeFetch(socialUrl, { headers: { 'user-agent': UA, 'accept-language': 'pt-BR' }, signal: AbortSignal.timeout(15000) });
  const html = await res.text();
  const unwrap = (u) => {
    u = u.replace(/&amp;/g, '&');
    if (u.includes('url=')) {
      try { u = decodeURIComponent(new URL(u, socialUrl).searchParams.get('url') || u); } catch { /* mantém */ }
    }
    return u;
  };
  const cards = [];
  for (const m of html.matchAll(/<a\b([^>]*poly-component__title[^>]*)>([\s\S]*?)<\/a>/g)) {
    const href = (m[1].match(/href="([^"]+)"/) || [])[1];
    const name = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (href && name) cards.push({ url: unwrap(href), name });
  }
  if (hint) {
    const norm = (t) => new Set(String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/playstation\s*5/g, 'ps5').replace(/playstation\s*4/g, 'ps4')
      .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !/^(de|da|do|com|para|midia|fisica|jogo|game)$/.test(w)));
    const H = norm(hint);
    let best = null;
    let score = 0;
    for (const c of cards) {
      const C = norm(c.name);
      let inter = 0;
      for (const w of C) if (H.has(w)) inter++;
      const sc = inter / Math.max(1, Math.min(C.size, H.size));
      if (sc > score) { score = sc; best = c; }
    }
    if (best && score >= 0.75) return best.url;
    throw new Error(`vitrine do Mercado Livre com vários produtos: nenhum com o nome da oferta ("${String(hint).slice(0, 50)}")`);
  }
  const featured = html.match(/rl-card-featured[\s\S]{0,4000}?poly-component__title[^>]*href="([^"]+)"/);
  if (featured) return unwrap(featured[1]);
  if (cards.length === 1) return cards[0].url;
  throw new Error('vitrine do Mercado Livre com vários produtos: não dá para saber qual é o da oferta');
}

export async function mlCsrf(productUrl, cookie, ua = UA) {
  let token = (cookie.match(/(?:^|;\s*)_csrf=([^;]+)/) || [])[1] || '';
  try {
    const page = await fetch(productUrl, { headers: { cookie, 'user-agent': ua }, signal: AbortSignal.timeout(15000) });
    if (page.ok) {
      const html = await page.text();
      const m = html.match(/csrfToken["']?\s*[:=]\s*["']([^"']+)["']/) || html.match(/name="csrf-token"\s+content="([^"]+)"/);
      if (m) token = m[1];
    }
  } catch { /* usa o do cookie */ }
  return token;
}

// ---- Link longo do ML (não vence): o link do produto + a sua identificação de afiliado (parâmetros matt_*).
// A identificação sai de UM link seu (meli.la) gerado no Gerador de Links do ML: o robô abre e lê os parâmetros.
const mlParamsCache = new Map();
export async function mlLongParams(cred) {
  const sample = String(cred.sampleLink || '').trim();
  if (!sample) throw new Error('cole um link seu do Gerador de Links do Mercado Livre (meli.la) em Programas de Afiliado');
  if (mlParamsCache.has(sample)) return mlParamsCache.get(sample);
  const grab = (u) => {
    try {
      const p = new URL(u).searchParams;
      const out = {};
      for (const [k, v] of p) if (/^matt_/i.test(k)) out[k] = v;
      return out.matt_word || out.matt_tool ? out : null;
    } catch { return null; }
  };
  let params = grab(sample);
  let current = /^https?:/.test(sample) ? sample : 'https://' + sample;
  for (let i = 0; i < 8 && !params; i++) {
    await guardUrl(current);
    const res = await fetch(current, { redirect: 'manual', headers: { 'user-agent': UA, 'accept-language': 'pt-BR' }, signal: AbortSignal.timeout(12000) });
    const loc = res.headers.get('location');
    if (!(res.status >= 300 && res.status < 400 && loc)) break;
    current = new URL(loc, current).toString();
    params = grab(current);
  }
  if (!params) throw new Error('não achei a sua etiqueta (matt_word) nesse link do Mercado Livre; gere um link novo no Gerador de Links e cole de novo');
  mlParamsCache.set(sample, params);
  return params;
}
export async function mlLongLink(productUrl, cred) {
  const params = await mlLongParams(cred);
  const u = new URL(mlCompactUrl(productUrl));
  for (const k of ['matt_word', 'matt_tool']) if (params[k]) u.searchParams.set(k, params[k]);
  return u.toString();
}

export async function convertMercadoLivre(finalUrl, cred) {
  // Com a sessão do ML: sempre tenta o meli.la oficial (curto). Sem sessão, ou se ela cair: link compacto com a etiqueta.
  const mode = cred.cookie && cred.mode !== 'somente_longo' ? 'oficial' : 'longo';
  if (mode === 'longo') {
    let url = finalUrl;
    if (isMlSocial(url)) url = await resolveMlSocial(url);
    url = cleanMlUrl(url);
    return { url: await mlLongLink(url, cred), productKey: `ml:${mlItemId(url) || url}`, productUrl: url };
  }
  try {
    return await convertMercadoLivreOficial(finalUrl, cred);
  } catch (e) {
    // Sessão expirou: se tiver o link de exemplo, segue com o link longo (não vence) em vez de parar
    if (cred.sampleLink) {
      const url = cleanMlUrl(isMlSocial(finalUrl) ? await resolveMlSocial(finalUrl) : finalUrl);
      const r = { url: await mlLongLink(url, cred), productKey: `ml:${mlItemId(url) || url}`, productUrl: url, warning: e.message };
      return r;
    }
    throw e;
  }
}

async function convertMercadoLivreOficial(finalUrl, cred) {
  const cookie = normalizeCookie(cred.cookie);
  if (!cookie) throw new Error('sessão do Mercado Livre não cadastrada');
  let url = finalUrl;
  if (isMlSocial(url)) url = await resolveMlSocial(url);
  url = cleanMlUrl(url);
  const csrf = await (cred.csrf || await mlCsrf(url, cookie, cred.userAgent || UA));
  const res = await fetch(cred.endpoint || 'https://www.mercadolivre.com.br/affiliate-program/api/v2/stripe/user/links', {
    method: 'POST',
    headers: {
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json',
      'x-csrf-token': csrf,
      cookie,
      referer: url,
      origin: 'https://produto.mercadolivre.com.br',
      // Mesmo navegador de onde veio a sessão: o ML derruba menos a sessão quando o "aparelho" não muda
      'user-agent': cred.userAgent || UA,
    },
    body: JSON.stringify({ url, tag: cred.tag || undefined }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('sessão do Mercado Livre expirada: cole o cookie de novo em Programas de Afiliado');
  const json = await res.json().catch(() => ({}));
  const link = json.short_url || json.long_url;
  if (!link) throw new Error(`Mercado Livre recusou (${res.status}): ${JSON.stringify(json).slice(0, 200)}`);
  return { url: link, productKey: `ml:${mlItemId(url) || url}`, productUrl: url };
}

// Link curto oficial da Amazon (link.amazon / amzn.to), o mesmo do botão "Obter link" da SiteStripe.
// Usa a sessão da sua conta de Associado (cookie colado em Programas de Afiliado). Não passa pelo nosso site,
// então não fere a regra da Amazon contra redirecionamento.
const amazonShortCache = new Map();
export async function amazonShortUrl(longUrl, cred, { noCache = false } = {}) {
  if (!noCache && amazonShortCache.has(longUrl)) return amazonShortCache.get(longUrl);
  const qs = new URLSearchParams({ longUrl, marketplaceId: '526970', storeId: cred.tag });
  const res = await fetch(`https://www.amazon.com.br/associates/sitestripe/getShortUrl?${qs}`, {
    headers: { cookie: normalizeCookie(cred.cookie), 'user-agent': cred.userAgent || UA, accept: 'application/json', referer: longUrl },
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.ok || !json.shortUrl) throw new Error(res.status >= 300 && res.status < 400 ? 'sessão da Amazon expirada' : `Amazon não devolveu o link curto (${res.status})`);
  if (amazonShortCache.size > 2000) amazonShortCache.clear();
  amazonShortCache.set(longUrl, json.shortUrl);
  return json.shortUrl;
}

// ---------------- Conversão de um link ----------------
export async function convertLink(rawUrl, credentials, { enabledStores, awinMap, hint } = {}) {
  let finalUrl = rawUrl;
  if (isShortener(rawUrl) || /mercadolivre\.com(\.br)?\/sec\//i.test(rawUrl)) {
    finalUrl = await expandUrl(rawUrl);
  }
  // Vitrine social de outro afiliado: escolhe o produto pelo nome da oferta
  if (isMlSocial(finalUrl)) finalUrl = await resolveMlSocial(finalUrl, hint);
  const domains = awinMap || new Map();
  let store = detectStore(finalUrl, new Set(domains.keys()));
  // Link de um encurtador que a gente não conhece (amzlink.to, encurtador de outro grupo...): abre para ver
  // se cai numa loja. Assim nunca passa adiante o link de afiliado de outra pessoa.
  if (!store && finalUrl === rawUrl && !NOT_STORE.test(host(rawUrl))) {
    const f = await expandUrl(rawUrl, { timeoutMs: 8000 });
    const s2 = detectStore(f, new Set(domains.keys()));
    if (s2) { store = s2; finalUrl = f; }
  }
  if (!store) return { store: null, original: rawUrl, finalUrl };
  if (enabledStores && !enabledStores.includes(store)) return { store, original: rawUrl, finalUrl, skipped: true };
  const c = credentials[store] || {};
  let result;
  if (store === 'amazon') {
    result = convertAmazon(finalUrl, c);
    if (c.cookie) {
      // Tenta 2 vezes (várias ofertas juntas às vezes esbarram no limite da Amazon)
      for (let t = 0; t < 2; t++) {
        try {
          result.url = await amazonShortUrl(result.url, c);
          break;
        } catch (e) {
          if (t) console.error('[amazon] link curto falhou, vai o link completo:', e.message);
          else await new Promise((r) => setTimeout(r, 1500));
        }
      }
    }
  }
  else if (store === 'magalu') result = await convertMagalu(finalUrl, c);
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
    if (s === 'mercadolivre') return !!(c.mercadolivre?.cookie || c.mercadolivre?.sampleLink);
    if (s === 'shopee') return !!(c.shopee?.appId && c.shopee?.secret);
    if (s === 'aliexpress') return !!(c.aliexpress?.appKey && c.aliexpress?.appSecret && c.aliexpress?.trackingId);
    if (s === 'awin') return !!((c.awin?.publisherId && c.awin?.token));
    if (s === 'magalu') return !!(c.magalu?.store || c.magalu?.sampleLink);
    return false;
  });
}
