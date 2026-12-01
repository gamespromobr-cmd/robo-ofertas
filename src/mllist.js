// Fotos do Mercado Livre pela lista "Minhas recomendações" do Programa de Afiliados.
// Por que: a página do produto do ML agora devolve uma página de verificação (~500 bytes) para qualquer
// acesso que não seja um navegador abrindo de verdade, então o robô não consegue ler a foto de lá.
// O Gerador de Links do ML (o mesmo da tela "Gerador de produtos recomendados") coloca o produto na sua lista
// "Minhas recomendações", e a página dessa lista traz a foto de cada produto. O robô:
//   1) manda os produtos sem foto para o Gerador de Links (uma chamada para até 10 produtos);
//   2) abre a lista uma vez e pega a foto de cada um.
// Usa a sua sessão do ML (cookie), só nos endereços do Mercado Livre.
import { db, logEvent } from './db.js';
import { getConfig, saveConfig } from './store.js';
import { normalizeCookie, UA, mlCsrf, mlLongParams } from './links.js';

const BUILDER = 'https://www.mercadolivre.com.br/affiliate-program/api/v2/affiliates/linkbuilder/createLink';
const cred = () => getConfig().credentials.mercadolivre || {};
const ua = () => cred().userAgent || UA;

export const mlListState = { lastOk: 0, lastError: '', found: 0 };

// Código do produto no link: /p/MLB123 (catálogo) ou MLB-123 (anúncio)
export function mlCode(url) {
  const s = String(url || '');
  const p = s.match(/\/p\/(MLB\d{5,})/i);
  if (p) return p[1].toUpperCase();
  const a = s.match(/\bMLB-?(\d{6,})/i);
  return a ? `MLB${a[1]}` : null;
}

// Lê a página da lista e devolve { MLB123: 'https://http2.mlstatic.com/...webp' }
export function parseListPhotos(html) {
  const out = {};
  const re = /"(?:product_id|id)":"(MLB\d{5,})"/g;
  let m;
  while ((m = re.exec(html))) {
    if (out[m[1]]) continue;
    const after = html.slice(m.index, m.index + 5000);
    const pic = after.match(/"pictures":\{"pictures":\[\{"id":"(\d{5,7}-ML[AB]\d+_\d{6})"/) || after.match(/"id":"(\d{5,7}-ML[AB]\d+_\d{6})"/);
    if (pic) out[m[1]] = `https://http2.mlstatic.com/D_NQ_NP_2X_${pic[1]}-O.webp`;
  }
  return out;
}

async function addToList(urls, cookie) {
  // Chave de segurança da sua sessão: vem da extensão (o ML não deixa o servidor abrir a página para pegá-la)
  const csrf = cred().csrf || await mlCsrf('https://www.mercadolivre.com.br/afiliados/linkbuilder', cookie, ua());
  if (!csrf) throw new Error('falta a chave da sessão do ML: atualize a extensão (3.5) e abra o Mercado Livre no Chrome');
  const res = await fetch(BUILDER, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/plain, */*', 'content-type': 'application/json', 'x-csrf-token': csrf, cookie,
      origin: 'https://www.mercadolivre.com.br', referer: 'https://www.mercadolivre.com.br/afiliados/linkbuilder', 'user-agent': ua(),
    },
    // Etiqueta de afiliado: a cadastrada ou a do seu link meli.la (matt_word)
    body: JSON.stringify({ urls, tag: cred().tag || (await mlLongParams(cred()).catch(() => ({}))).matt_word || undefined }),
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  if (res.status >= 300) {
    const why = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
    throw Object.assign(new Error(`o ML recusou o Gerador de Links (${res.status}${why ? ': ' + why : ''})`), { session: res.status === 401 || res.status === 403 || res.status < 400 });
  }
  const j = await res.json().catch(() => ({}));
  // Guarda o endereço da lista (vem na resposta)
  const listUrl = (j.urls || []).map((u) => decodeURIComponent(u.deeplink_list_url || '').match(/https:\/\/[^\s&]+\/bookmarks\/wishlist\/hub\/detail\/[0-9a-f-]{36}/)?.[0]).find(Boolean);
  if (listUrl && listUrl !== cred().listUrl) {
    const cfg = getConfig();
    saveConfig({ ...cfg, credentials: { ...cfg.credentials, mercadolivre: { ...cfg.credentials.mercadolivre, listUrl } } });
  }
  return j;
}

async function readList(cookie) {
  const url = cred().listUrl;
  if (!url) throw new Error('lista "Minhas recomendações" ainda não encontrada');
  if (!/^https:\/\/(myaccount|www)\.mercadolivre\.com\.br\//.test(url)) throw new Error('endereço da lista inválido');
  const res = await fetch(url, { headers: { cookie, 'user-agent': ua(), accept: 'text/html', 'accept-language': 'pt-BR,pt;q=0.9' }, redirect: 'manual', signal: AbortSignal.timeout(20000) });
  if (res.status >= 300) throw Object.assign(new Error(`o ML não abriu a lista (${res.status})`), { session: true });
  const html = await res.text();
  if (html.length < 5000) throw new Error('o ML devolveu uma página de verificação no lugar da lista');
  return parseListPhotos(html);
}

// Completa a foto das ofertas do ML que estão sem
export async function fillMlPhotosFromList(limit = 10) {
  if (getConfig().mlListPhotos === false) return 0;
  const cookie = normalizeCookie(cred().cookie);
  if (!cookie) return 0;
  const rows = db.prepare(`SELECT id, product_url FROM offers WHERE store = 'mercadolivre' AND image_url IS NULL AND image_path IS NULL
      AND product_url IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 40`).all(Date.now() - 72 * 3600000);
  const want = rows.map((r) => ({ ...r, code: mlCode(r.product_url) })).filter((r) => r.code);
  if (!want.length) return 0;
  try {
    let photos = cred().listUrl ? await readList(cookie) : {};
    const missing = want.filter((r) => !photos[r.code]).slice(0, limit);
    if (missing.length) {
      await addToList([...new Set(missing.map((r) => r.product_url.split('?')[0].split('#')[0]))], cookie);
      photos = await readList(cookie);
    }
    let n = 0;
    for (const r of want) {
      if (!photos[r.code]) continue;
      n += db.prepare('UPDATE offers SET image_url = ? WHERE id = ? AND image_url IS NULL').run(photos[r.code], r.id).changes;
    }
    mlListState.lastOk = Date.now();
    mlListState.found += n;
    mlListState.lastError = '';
    if (n) logEvent('fotos', `${n} foto(s) do ML pela lista Minhas recomendações`);
    return n;
  } catch (e) {
    mlListState.lastError = e.message;
    logEvent('fotos', 'fotos do ML pela lista falharam', { error: e.message });
    return 0;
  }
}
