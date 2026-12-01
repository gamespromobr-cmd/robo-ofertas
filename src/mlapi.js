// API oficial do Mercado Livre (aplicativo seu no developers.mercadolivre.com.br).
// Serve para pegar a FOTO e o título do produto sem depender da sessão do navegador nem do grupo de origem.
// Você autoriza uma vez; o robô guarda o refresh_token e renova o acesso sozinho (o acesso vale 6 h,
// a autorização dura até 6 meses sem uso). Nenhum segredo vai para o registro.
import crypto from 'node:crypto';
import { getConfig, saveConfig } from './store.js';
import { logEvent } from './db.js';

const API = 'https://api.mercadolibre.com';
let pendingState = null;

const cred = () => getConfig().credentials?.mlApi || {};
function saveCred(patch) {
  const cfg = getConfig();
  saveConfig({ ...cfg, credentials: { ...cfg.credentials, mlApi: { ...(cfg.credentials.mlApi || {}), ...patch } } });
}

export function mlApiStatus() {
  const c = cred();
  return {
    configured: !!(c.clientId && c.clientSecret),
    connected: !!c.refreshToken,
    redirectUri: c.redirectUri || '',
    lastError: c.lastError || '',
    lastOk: c.lastOk || 0,
  };
}

export function saveApp({ clientId, clientSecret, redirectUri }) {
  const patch = {};
  if (clientId) patch.clientId = String(clientId).trim();
  if (clientSecret) patch.clientSecret = String(clientSecret).trim();
  if (redirectUri && /^https:\/\//.test(redirectUri)) patch.redirectUri = String(redirectUri).trim();
  saveCred(patch);
  return mlApiStatus();
}

export function authUrl() {
  const c = cred();
  if (!c.clientId || !c.redirectUri) throw new Error('cadastre o App ID e salve antes de conectar');
  pendingState = crypto.randomBytes(16).toString('hex');
  const qs = new URLSearchParams({ response_type: 'code', client_id: c.clientId, redirect_uri: c.redirectUri, state: pendingState });
  return `https://auth.mercadolivre.com.br/authorization?${qs}`;
}

async function tokenRequest(params) {
  const c = cred();
  const body = new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, ...params });
  const r = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.message || j.error || `o ML recusou (${r.status})`);
  // O ML troca o refresh_token a cada renovação: guarda sempre o novo
  saveCred({ accessToken: j.access_token, refreshToken: j.refresh_token || c.refreshToken, expiresAt: Date.now() + (Number(j.expires_in) || 21600) * 1000 - 120000, userId: j.user_id, lastError: '' });
  return j.access_token;
}

export async function handleCallback({ code, state }) {
  if (!code) throw new Error('o ML não mandou a autorização');
  if (!pendingState || state !== pendingState) throw new Error('autorização expirada: clique em Conectar de novo');
  pendingState = null;
  await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: cred().redirectUri });
  logEvent('mlapi', 'API do Mercado Livre conectada');
}

let refreshing = null;
async function accessToken() {
  const c = cred();
  if (!c.refreshToken) return null;
  if (c.accessToken && c.expiresAt > Date.now()) return c.accessToken;
  refreshing ||= tokenRequest({ grant_type: 'refresh_token', refresh_token: c.refreshToken })
    .catch((e) => { saveCred({ lastError: e.message }); throw e; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

export const mlApiReady = () => !!(cred().refreshToken && cred().clientId);

// Códigos do produto no link: /p/MLB123 (catálogo), MLB-123 / MLB123 (anúncio), item_id:MLB123 (anúncio dentro do catálogo)
export function mlIds(url) {
  const s = decodeURIComponent(String(url || ''));
  const item = s.match(/item_id[:=](MLB\d{6,})/i) || s.match(/wid=(MLB\d{6,})/i);
  const prod = s.match(/\/p\/(MLB\d{5,})/i);
  const anuncio = !prod && s.match(/\b(MLB)-?(\d{6,})/i);
  return {
    item: item ? item[1].toUpperCase() : anuncio ? `MLB${anuncio[2]}` : null,
    product: prod ? prod[1].toUpperCase() : null,
  };
}

async function get(path, token) {
  const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  if (r.status === 401) { saveCred({ expiresAt: 0 }); throw Object.assign(new Error('acesso da API do ML vencido'), { retry: true }); }
  if (!r.ok) throw new Error(`API do ML respondeu ${r.status}`);
  return r.json();
}

const big = (u) => String(u || '').replace(/^http:/, 'https:').replace(/-[A-Z]\.(webp|jpg)$/i, '-O.$1');

// Foto (e título) do produto pela API oficial. Devolve { image, title } ou lança erro.
export async function mlApiPhoto(url, _again = false) {
  const token = await accessToken();
  if (!token) throw Object.assign(new Error('API do ML não conectada'), { noApi: true });
  const { item, product } = mlIds(url);
  if (!item && !product) throw new Error('link do ML sem código de produto');
  try {
    let data = null;
    if (item) data = await get(`/items/${item}?attributes=title,pictures,thumbnail`, token).catch(() => null);
    if (!data?.pictures?.length && product) data = await get(`/products/${product}`, token);
    const pic = data?.pictures?.[0];
    const image = big(pic?.secure_url || pic?.url || data?.thumbnail);
    if (!image) throw new Error('o ML não mandou foto desse produto');
    if (Date.now() - (cred().lastOk || 0) > 300000) saveCred({ lastOk: Date.now() });
    return { image, title: data.title || data.name || '' };
  } catch (e) {
    if (e.retry && !_again) return mlApiPhoto(url, true);
    throw e;
  }
}

// Busca pelo nome com a API oficial (para ofertas com link travado: acha o produto, a foto e o link)
export async function mlApiSearch(query, limit = 8) {
  const token = await accessToken();
  if (!token) return [];
  const q = encodeURIComponent(query);
  try {
    const j = await get(`/sites/MLB/search?q=${q}&limit=${limit}`, token);
    if (j.results?.length) {
      return j.results.map((it) => ({ title: it.title, price: it.price, oldPrice: it.original_price || null, url: it.permalink, image: big(it.thumbnail), store: 'mercadolivre' }));
    }
  } catch { /* busca de anúncios fechada para o app: tenta o catálogo */ }
  const j = await get(`/products/search?status=active&site_id=MLB&q=${q}&limit=${limit}`, token);
  return (j.results || []).map((p) => ({
    title: p.name, price: p.buy_box_winner?.price || null, url: `https://www.mercadolivre.com.br/p/${p.id}`,
    image: big(p.pictures?.[0]?.url), store: 'mercadolivre',
  }));
}
