// Fotos das ofertas pelo servidor (sem o seu PC).
// Amazon: pelo código do produto (não precisa de nada).
// Mercado Livre: abre a página do produto com a sessão da SUA conta (cookie colado em Programas de Afiliado
// ou mandado pela extensão). Se o ML parar de aceitar, avisa no seu WhatsApp para você renovar a sessão.
import { db, logEvent } from './db.js';
import { getConfig } from './store.js';
import { normalizeCookie, UA } from './links.js';
import { guardUrl, readLimited } from './netguard.js';
import { alert } from './alerts.js';
import { mlApiReady, mlApiPhoto } from './mlapi.js';

const ML_HOST = /(^|\.)mercadoliv?re\.com\.br$|(^|\.)mercadolibre\.com$/i;
let fails = 0;
export const mlPhotoState = { lastOk: 0, lastFail: 0, lastError: '' };

function ogImage(html) {
  const m = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  return m ? m[1].replace(/&amp;/g, '&') : null;
}

// Só manda o cookie para o próprio Mercado Livre; redirecionamento para fora do ML para na hora
// 1º API oficial do ML (não depende do navegador); 2º sessão da sua conta
export async function mlPhoto(productUrl) {
  if (mlApiReady()) {
    try { return (await mlApiPhoto(productUrl)).image; } catch (e) {
      mlPhotoState.lastApiError = e.message;
      if (!normalizeCookie(getConfig().credentials.mercadolivre?.cookie)) throw e;
    }
  }
  return mlPhotoCookie(productUrl);
}

async function mlPhotoCookie(productUrl) {
  const cookie = normalizeCookie(getConfig().credentials.mercadolivre?.cookie);
  if (!cookie) throw Object.assign(new Error('sem sessão do Mercado Livre'), { noSession: true });
  let current = productUrl;
  for (let i = 0; i < 5; i++) {
    const u = await guardUrl(current);
    if (!ML_HOST.test(u.hostname)) throw new Error('o link saiu do Mercado Livre');
    if (/\/gz\/account-verification|\/jms\/.*\/lgz\/login|registration/.test(u.pathname)) throw Object.assign(new Error('o ML pediu verificação/login'), { session: true });
    const res = await fetch(current, {
      redirect: 'manual',
      headers: { cookie, 'user-agent': getConfig().credentials.mercadolivre?.userAgent || UA, 'accept-language': 'pt-BR,pt;q=0.9', accept: 'text/html' },
      signal: AbortSignal.timeout(15000),
    });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) { current = new URL(loc, current).toString(); continue; }
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error(`o ML recusou (${res.status})`), { session: true });
    const img = ogImage(await readLimited(res, 1_500_000));
    if (!img) throw new Error('página sem foto');
    // Versão grande da foto (o ML serve várias resoluções do mesmo arquivo)
    return img.replace(/-[A-Z]\.(webp|jpg)$/i, '-O.$1');
  }
  throw new Error('redirecionamentos demais');
}

export async function fillMlPhotos(limit = 10) {
  const rows = db.prepare(`SELECT id, product_url FROM offers WHERE store = 'mercadolivre' AND image_url IS NULL AND product_url IS NOT NULL
      AND COALESCE(srv_photo_tries, 0) < 3 AND created_at > ? ORDER BY created_at DESC LIMIT ?`).all(Date.now() - 72 * 3600000, limit);
  let ok = 0;
  for (const r of rows) {
    db.prepare('UPDATE offers SET srv_photo_tries = COALESCE(srv_photo_tries, 0) + 1 WHERE id = ?').run(r.id);
    try {
      const img = await mlPhoto(r.product_url);
      db.prepare('UPDATE offers SET image_url = ? WHERE id = ? AND image_url IS NULL').run(img, r.id);
      ok++;
      fails = 0;
      mlPhotoState.lastOk = Date.now();
    } catch (e) {
      if (e.noSession) break;
      mlPhotoState.lastFail = Date.now();
      mlPhotoState.lastError = e.message;
      if (e.session) {
        fails++;
        // Volta a contagem: a oferta não teve culpa
        db.prepare('UPDATE offers SET srv_photo_tries = srv_photo_tries - 1 WHERE id = ?').run(r.id);
        if (fails >= 3) {
          alert('ml', `Parei de conseguir pegar as fotos do Mercado Livre (${e.message}). Entre no Mercado Livre no Chrome e cole o cookie novo em Programas de Afiliado (ou ligue "manter a sessão" na extensão).`);
          logEvent('fotos', 'fotos do ML pararam: sessão recusada', { error: e.message });
        }
        break;
      }
    }
    await new Promise((res) => setTimeout(res, 1500 + Math.random() * 2000)); // ritmo calmo
  }
  return ok;
}

// A mesma loja/produto já tem foto em outra oferta (de outro grupo, capturada pela extensão...): usa ela
export function sharePhotos() {
  return db.prepare(`UPDATE offers SET image_url = (
      SELECT x.image_url FROM offers x WHERE x.image_url IS NOT NULL AND x.id != offers.id AND (x.photo_ok = 1 OR x.image_url NOT LIKE '%images/P/%')
        AND (x.product_url = offers.product_url OR (offers.product_key IS NOT NULL AND x.product_key = offers.product_key))
      ORDER BY x.created_at DESC LIMIT 1)
    WHERE image_url IS NULL AND image_path IS NULL AND product_url IS NOT NULL AND created_at > ?
      AND EXISTS (SELECT 1 FROM offers x WHERE x.image_url IS NOT NULL AND x.id != offers.id AND (x.photo_ok = 1 OR x.image_url NOT LIKE '%images/P/%')
        AND (x.product_url = offers.product_url OR (offers.product_key IS NOT NULL AND x.product_key = offers.product_key)))`)
    .run(Date.now() - 72 * 3600000).changes;
}

// Amazon: confere as fotos (o atalho pelo código às vezes vem vazio) e completa as que faltam
export async function checkAmazonPhotos(limit = 15) {
  const { amazonPhoto, isQuickAmazon } = await import('./amzphoto.js');
  const { amazonAsin } = await import('./links.js');
  const rows = db.prepare(`SELECT id, product_url, image_url FROM offers WHERE store = 'amazon' AND product_url IS NOT NULL AND image_path IS NULL
      AND COALESCE(photo_ok, 0) = 0 AND (image_url IS NULL OR image_url LIKE '%m.media-amazon.com/images/P/%') AND created_at > ?
      ORDER BY created_at DESC LIMIT ?`).all(Date.now() - 72 * 3600000, limit);
  let n = 0;
  for (const r of rows) {
    let asin = amazonAsin(r.product_url);
    // Link curto (link.amazon, amzn.to): abre para achar o código do produto e guarda o endereço completo
    if (!asin) {
      try {
        const { expandUrl } = await import('./links.js');
        const full = await expandUrl(r.product_url);
        asin = amazonAsin(full);
        if (asin) db.prepare('UPDATE offers SET product_url = ? WHERE id = ?').run(`https://www.amazon.com.br/dp/${asin}`, r.id);
      } catch { /* segue */ }
    }
    if (!asin) { db.prepare('UPDATE offers SET photo_ok = 1 WHERE id = ?').run(r.id); continue; }
    const img = await amazonPhoto(asin);
    if (img) { db.prepare('UPDATE offers SET image_url = ?, photo_ok = 1 WHERE id = ?').run(img, r.id); n++; }
    else if (isQuickAmazon(r.image_url)) db.prepare('UPDATE offers SET image_url = NULL WHERE id = ?').run(r.id); // a vazia sai
  }
  return n;
}

// Ofertas da Shopee sem foto: a foto vem da API de afiliados da Shopee (pelo código do produto)
export async function checkShopeePhotos(limit = 15) {
  const cred = getConfig().credentials?.shopee;
  if (!cred?.appId || !cred?.secret) return 0;
  const { shopeeItem } = await import('./search.js');
  const rows = db.prepare(`SELECT id, product_url FROM offers WHERE store = 'shopee' AND product_url IS NOT NULL AND image_url IS NULL
      AND image_path IS NULL AND COALESCE(srv_photo_tries, 0) < 3 AND created_at > ? ORDER BY created_at DESC LIMIT ?`).all(Date.now() - 72 * 3600000, limit);
  let n = 0;
  for (const r of rows) {
    db.prepare('UPDATE offers SET srv_photo_tries = COALESCE(srv_photo_tries, 0) + 1 WHERE id = ?').run(r.id);
    try {
      const it = await shopeeItem(cred, r.product_url);
      if (it?.image) { db.prepare('UPDATE offers SET image_url = ?, photo_ok = 1 WHERE id = ?').run(it.image, r.id); n++; }
    } catch (e) { console.error('[fotos shopee]', e.message); }
  }
  return n;
}

// Ofertas do ML que ficaram sem foto (ex.: a sessão estava caída quando chegaram) ganham novas tentativas
export function retryMlPhotos() {
  return db.prepare(`UPDATE offers SET srv_photo_tries = 0 WHERE store = 'mercadolivre' AND image_url IS NULL AND product_url IS NOT NULL
      AND COALESCE(srv_photo_tries, 0) >= 3 AND created_at > ?`).run(Date.now() - 72 * 3600000).changes;
}

export class PhotoRunner {
  start() {
    const run = async () => {
      try { await checkAmazonPhotos(15); } catch (e) { console.error('[fotos amazon]', e.message); }
      try { await (await import('./feed.js')).shopeeAutoMatch(8); } catch (e) { console.error('[shopee auto]', e.message); }
      try { await checkShopeePhotos(15); } catch (e) { console.error('[fotos shopee]', e.message); }
      try { sharePhotos(); } catch { /* segue */ }
      try { await (await import('./feed.js')).publishReadyBundles(); } catch (e) { console.error('[listas]', e.message); }
      // 1º pela lista "Minhas recomendações" (a página do produto do ML bloqueia o servidor)
      try { await (await import('./mllist.js')).fillMlPhotosFromList(10); } catch (e) { console.error('[fotos lista]', e.message); }
      return fillMlPhotos().catch((e) => console.error('[fotos]', e.message));
    };
    setTimeout(() => {
      retryMlPhotos();
      // Shopee: novas tentativas de foto para as que ficaram sem (agora a foto vem da API)
      try { db.prepare("UPDATE offers SET srv_photo_tries = 0 WHERE store = 'shopee' AND image_url IS NULL").run(); } catch { /* segue */ }
      run();
    }, 30000);
    setInterval(run, 2 * 60000).unref();
    setInterval(retryMlPhotos, 3 * 3600000).unref();
  }
}
