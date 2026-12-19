// Painel web e API. Login com senha; links curtos /r/ e página de oferta são públicos.
import { mlApiStatus, saveApp, authUrl, handleCallback, mlApiPhoto } from './mlapi.js';
import { parseInstallments } from './parse.js';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandTargets, getConfig, saveConfig, getHistory, getOffer } from './store.js';
import { couponPostKind } from './parse.js';
import { renderCampaign } from './art.js';
import { mcpHandler, mcpToken } from './mcp.js';
import { buildOffer, DEFAULT_MIRROR, listPosts, autoMedia, trackPost } from './mirror.js';
import { convertLink, awinDomains, configuredStores, STORES, detectStore, expandUrl, isShortener, blockedHosts } from './links.js';
import { db, IMAGES_DIR, logEvent } from './db.js';
import { leadStats } from './leads.js';
import { recordClick, performance as anPerformance, published as anPublished, mirroring as anMirroring } from './analytics.js';
import { listFeed, resolveOffer, addOffer, priceHistory, productKeyFor, fillStorePhoto, crossMatch, rememberLink } from './feed.js';
import { ensureAffiliate, publishOffer, renderTemplate, getTemplate, enqueueText, queueSummary, storeLabel, buildList, publishList, photoPolicy, publicLink } from './publish.js';
import { publishToWordpress, trashWordpressPost, wpState } from './wp.js';
import { listAutomations, saveAutomation, previewAutomation, DEFAULT_AUTOMATION } from './automations.js';
import { fetchProductInfo, searchShopee } from './search.js';
import { CATEGORY_NAMES } from './parse.js';
import { DATA_DIR } from './store.js';
import { renderArt, ART_TEMPLATES, renderCollage, headerImage, clearHeaderCache, HEADER_SIZE, HEADER_PRESETS, headerChoice } from './art.js';
import { decideCuration } from './automations.js';
import { renderCoupon } from './publish.js';
import { vitrineRouter } from './vitrine.js';
import { makeZip } from './zip.js';
import { syncMlHub } from './mlhub.js';
import { mlPhotoState } from './photos.js';
import { pickGroup, countSmartClick, smartStats } from './smartlink.js';
import { siteDailyStatus, runSiteDaily } from './siteauto.js';
import { conn, checkAll } from './health.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, '..', 'public');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const brl = (n) => (n == null ? '' : 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

let extSeen = 0;
let extVersion = '';

// Grava o link da loja numa oferta (colado à mão, pelo favorito ou pela extensão) e já deixa pronta
// Foto em tamanho grande (Magalu manda 470x352 no og:image; o mesmo arquivo existe em 1500 px)
const bigImage = (u) => String(u || '').replace(/(a-static\.mlcdn\.com\.br\/)\d+p?x+\d+p?x?\//, '$11500x1500/');

async function setOfferLink(id, rawUrl, rawImage, note) {
  let url = String(rawUrl || '').trim();
  if (!/^https?:\/\//.test(url)) throw new Error('cole um link começando com http');
  const img = bigImage(String(rawImage || '').trim());
  if (/^https:\/\/[^\s"'<>]+$/.test(img)) db.prepare('UPDATE offers SET image_url = ?, photo_ok = 1 WHERE id = ?').run(img.slice(0, 600), id);
  const cfg = getConfig();
  const awinMap = await awinDomains(cfg.credentials.awin);
  let store = detectStore(url, new Set(awinMap.keys()));
  if (!store || isShortener(url)) {
    url = await expandUrl(url);
    store = detectStore(url, new Set(awinMap.keys()));
  }
  if (!store) throw new Error('esse link não é de uma loja suportada');
  const status = configuredStores(cfg.credentials).includes(store) ? 'ok' : 'sem_afiliacao';
  db.prepare('UPDATE offers SET product_url=?, store=?, product_key=?, status=?, affiliate_url=NULL, resolve_note=?, updated_at=? WHERE id=?')
    .run(url, store, productKeyFor(store, url), status, note, Date.now(), id);
  // Guarda: o link travado original agora aponta para este produto (vale para quem repostar o mesmo link)
  const orig = db.prepare('SELECT original_url, image_url FROM offers WHERE id = ?').get(id);
  for (const raw of JSON.parse(orig?.original_url || '[]')) {
    if (!detectStore(raw) || isShortener(raw)) rememberLink(raw, url, store, orig.image_url, note);
  }
  await fillStorePhoto(id);
  crossMatch(id); // vale também para a mesma oferta vinda de outros grupos
  return db.prepare('SELECT * FROM offers WHERE id = ?').get(id);
}

// Foto que a extensão baixou no seu navegador (Magalu e outras lojas que bloqueiam o servidor): vira arquivo local
function saveExtImage(data) {
  const m = String(data || '').match(/^data:image\/(jpe?g|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 4000 || buf.length > 4 * 1024 * 1024) return null;
  const name = `ext-${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20)}.${m[1] === 'png' ? 'png' : m[1] === 'webp' ? 'webp' : 'jpg'}`;
  const file = path.join(IMAGES_DIR, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
  return name;
}

// Link travado resolvido fora de uma oferta (aba Postagens): guarda na memória (a mensagem do espelho sai sozinha)
// e acerta as ofertas do Feed que têm esse mesmo link travado
async function resolveOrig(rawOrig, rawUrl, localImage = null) {
  const orig = String(rawOrig || '').trim();
  let url = String(rawUrl || '').trim();
  if (!/^https?:\/\//.test(orig) || !/^https?:\/\//.test(url)) throw new Error('link inválido');
  const cfg = getConfig();
  const awinMap = await awinDomains(cfg.credentials.awin);
  let store = detectStore(url, new Set(awinMap.keys()));
  if (!store || isShortener(url)) { url = await expandUrl(url); store = detectStore(url, new Set(awinMap.keys())); }
  if (!store) throw new Error('o link não abriu uma loja suportada');
  const offers = db.prepare('SELECT id FROM offers WHERE original_url LIKE ? AND created_at > ?').all(`%${orig.replace(/^https?:\/\//, '')}%`, Date.now() - 3 * 86400000);
  for (const o of offers) {
    try {
      await setOfferLink(o.id, url, null, 'link resolvido na aba Postagens');
      if (localImage) db.prepare('UPDATE offers SET image_path = COALESCE(image_path, ?), photo_ok = 1 WHERE id = ?').run(localImage, o.id);
    } catch { /* segue */ }
  }
  rememberLink(orig, url, store, localImage ? `local:${localImage}` : null, 'link resolvido na aba Postagens');
  return { ok: true, status: 'ok', store, offers: offers.length };
}

export function createServer({ wa }) {
  const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
  const readAuth = () => { try { return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch { return null; } };
  const PASSWORD = process.env.ADMIN_PASSWORD;
  if (!readAuth() && (!PASSWORD || PASSWORD.length < 8)) throw new Error('Defina ADMIN_PASSWORD (mínimo 8 caracteres)');
  let SECRET;
  const refreshSecret = () => {
    const a = readAuth();
    SECRET = crypto.createHash('sha256').update('robo-ofertas:' + (a ? a.hash : PASSWORD)).digest();
  };
  refreshSecret();
  const checkPassword = (pw) => {
    if (typeof pw !== 'string') return false;
    const a = readAuth();
    if (a) {
      const h = crypto.scryptSync(pw, Buffer.from(a.salt, 'hex'), 32);
      return crypto.timingSafeEqual(h, Buffer.from(a.hash, 'hex'));
    }
    return pw.length === PASSWORD.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(PASSWORD));
  };
  const BASE = (process.env.BASE_PATH || '').replace(/\/$/, '');

  const sign = (v) => v + '.' + crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
  const verify = (token) => {
    if (!token) return false;
    const v = token.slice(0, token.lastIndexOf('.'));
    const expected = sign(v);
    if (expected.length !== token.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(token))) return false;
    return Number(v) > Date.now();
  };
  const cookieOf = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')));

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // ---- Links curtos públicos: gamespromo.com.br/r/<código> ----
  // Link inteligente (público): gamespromo.com.br/r/grupos → grupo com vaga
  app.get('/r/grupos', async (req, res) => {
    res.set('cache-control', 'no-store');
    try {
      const r = await pickGroup(wa);
      countSmartClick(r.group?.jid);
      if (r.url) return res.redirect(302, r.url);
    } catch (e) { console.error('[link inteligente]', e.message); }
    res.status(503).type('html').send('<meta name="viewport" content="width=device-width"><p style="font-family:sans-serif;padding:24px">Os grupos estão cheios no momento. Volte daqui a pouco! 🎮</p>');
  });
  app.get('/r/:code', (req, res) => {
    const l = db.prepare('SELECT * FROM short_links WHERE code = ?').get(req.params.code);
    if (!l) return res.status(404).send('Link não encontrado ou expirado.');
    try { recordClick(req, l.code); } catch (e) { console.error('[clique]', e.message); }
    res.set('cache-control', 'no-store');
    // Links antigos da Amazon que passavam pela página com botão: agora vão direto
    res.redirect(302, l.url);
  });

  const VITRINE = (process.env.VITRINE_PATH || '/vitrine').replace(/\/$/, '');
  app.use((req, res, next) => (req.path === VITRINE ? res.redirect(VITRINE + '/') : next()));
  app.use(VITRINE, vitrineRouter(VITRINE));

  const r = express.Router();
  r.use(express.json({ limit: '8mb' }));
  r.use(express.urlencoded({ extended: false }));

  r.get('/o/:id', (req, res) => {
    const o = getOffer(req.params.id);
    if (!o) return res.status(404).send('Oferta não encontrada ou expirada.');
    res.type('html').send(offerPage({ title: o.text, url: o.url, store: o.store, base: BASE }));
  });

  // ---- Login ----
  const attempts = new Map();
  r.post('/login', (req, res) => {
    const a = attempts.get(req.ip) || { n: 0, at: Date.now() };
    if (Date.now() - a.at > 15 * 60000) Object.assign(a, { n: 0, at: Date.now() });
    if (a.n >= 10) return res.status(429).send('Muitas tentativas. Espere 15 minutos.');
    const ok = checkPassword(req.body.password);
    if (!ok) {
      a.n++;
      attempts.set(req.ip, a);
      return res.redirect(BASE + '/?erro=1');
    }
    const token = sign(String(Date.now() + 30 * 24 * 3600 * 1000));
    res.setHeader('Set-Cookie', `ro_sess=${token}; Path=${BASE || '/'}; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${req.secure ? '; Secure' : ''}`);
    res.redirect(BASE + '/');
  });
  r.post('/logout', (req, res) => {
    res.setHeader('Set-Cookie', `ro_sess=; Path=${BASE || '/'}; Max-Age=0`);
    res.redirect(BASE + '/');
  });
  r.get('/', (req, res) => res.sendFile(path.join(PUBLIC, verify(cookieOf(req).ro_sess) ? 'index.html' : 'login.html')));
  r.use('/static', express.static(PUBLIC, { index: false }));

  // ---- Conector de IA (Claude / Muse): autenticado pela chave no endereço ----
  r.all('/mcp/:token', mcpHandler(wa));

  // ---- Extensão do Chrome (autenticada pelo token dela, não pelo login do painel) ----
  const extAuth = (req, res, next) => {
    const t = getConfig().extensionToken;
    if (t && req.get('x-robo-token') === t) { extSeen = Date.now(); return next(); }
    return res.status(401).json({ error: 'token da extensão inválido: baixe a extensão de novo no painel' });
  };
  r.use('/ext', express.json(), extAuth);
  // Correção automática ligada/desligada pelo painel (vale mais que a opção da extensão; vazio = usa a da extensão)
  r.get('/ext/remote', (req, res) => {
    const v = getConfig().extAutoRemote;
    extVersion = String(req.query.v || extVersion || '');
    res.json({ auto: v === true ? true : v === false ? false : null });
  });
  const GROUP_LINK = /chat\.whatsapp|wa\.me|whatsapp\.com\/channel|t\.me\/|instagram|tiktok\.com\/@|youtu|godg\.me|linktr\.ee/i;
  // Lista para resolver com um clique (todas as travadas recentes, mesmo as que a automática já tentou)
  r.get('/ext/list', (req, res) => {
    const rows = db.prepare(`SELECT id, title, price, store, original_url FROM offers WHERE status = 'sem_link' AND created_at > ?
        ORDER BY created_at DESC LIMIT 60`).all(Date.now() - Number(getConfig().extQueueHours || 12) * 3600000);
    const items = [];
    for (const o of rows) {
      const url = JSON.parse(o.original_url || '[]').find((u) => !GROUP_LINK.test(u));
      if (url) items.push({ id: o.id, url, title: o.title, price: o.price, store: o.store });
    }
    res.json({ items });
  });
  // Sessão do ML/Amazon enviada pela extensão (opção que você liga na extensão). Não vai para o log.
  r.post('/ext/session', (req, res) => {
    const store = String(req.body.store || '');
    const cookie = String(req.body.cookie || '');
    if (!['mercadolivre', 'amazon'].includes(store) || cookie.length < 20 || cookie.length > 20000) return res.status(400).json({ error: 'dados inválidos' });
    const cfg = getConfig();
    // Guarda também o "navegador" de onde veio a sessão: o robô usa o mesmo nas chamadas e a sessão cai menos
    const ua = String(req.body.userAgent || '').slice(0, 300);
    const csrf = String(req.body.csrf || '').slice(0, 200);
    saveConfig({ ...cfg, credentials: { ...cfg.credentials, [store]: { ...cfg.credentials[store], cookie, ...(/^Mozilla\//.test(ua) ? { userAgent: ua } : {}), ...(/^[\w.:+/=-]{16,200}$/.test(csrf) ? { csrf } : {}) } } });
    logEvent('extensao', `sessão de ${store} atualizada pela extensão`);
    setTimeout(() => checkAll(wa).catch(() => {}), 2000);
    res.json({ ok: true });
  });
  // Oferta capturada pela extensão (página aberta ou link colado) → Feed, com o seu link de afiliado
  // Garimpo: a extensão lê todos os produtos da página aberta; aqui o robô troca os links pelos seus
  // (para mostrar na lista) e depois manda para o Feed (aba da loja) ou direto para a fila de publicação.
  r.get('/ext/targets', (req, res) => {
    const groups = wa.snapshot().groups.filter((g) => g.isAdmin).map((g) => ({ id: g.jid || g.id, name: g.subject }));
    const lists = (getConfig().lists || []).map((l) => ({ id: `list:${l.id}`, name: `📋 ${l.name}` }));
    const mirror = (getConfig().mirrors || []).find((m) => m.enabled && m.targets?.length);
    res.json({ targets: [...lists, ...groups], default: getConfig().harvestTarget || mirror?.targets?.[0] || '' });
  });
  r.post('/ext/harvest-convert', async (req, res) => {
    const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 150) : [];
    const cfg = getConfig();
    const awinMap = awinDomains(cfg);
    const out = new Array(items.length);
    let i = 0;
    const worker = async () => {
      while (i < items.length) {
        const k = i++;
        const url = String(items[k]?.url || '');
        try {
          const r = await convertLink(url, cfg.credentials, { awinMap });
          out[k] = r.url ? { url: r.url } : { error: r.store ? 'loja sem afiliação' : 'link não é de loja' };
        } catch (e) { out[k] = { error: e.message }; }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    res.json({ items: out });
  });
  r.post('/ext/harvest', async (req, res) => {
    const list = Array.isArray(req.body.items) ? req.body.items.slice(0, 150) : [];
    const page = String(req.body.page || '').slice(0, 300);
    const mode = req.body.mode === 'fila' ? 'fila' : 'feed';
    const target = String(req.body.target || '');
    const cfg = getConfig();
    const configured = new Set(configuredStores(cfg.credentials));
    let added = 0, updated = 0, skipped = 0, queued = 0;
    const ids = [];
    const host = (() => { try { return new URL(page).hostname.replace(/^www\./, ''); } catch { return ''; } })();
    for (const it of list) {
      const url = String(it.url || '').trim();
      const store = detectStore(url);
      const title = String(it.title || '').replace(/\s+/g, ' ').trim().slice(0, 250);
      const price = Number(it.price) || null;
      if (!store || !/^https:\/\//.test(url) || title.length < 4 || !price) { skipped++; continue; }
      const clean = store === 'amazon' ? url : url.split('#')[0];
      const img = String(it.image || '');
      const image = /^https:\/\/[^\s"'<>]+$/.test(img) ? bigImage(img).slice(0, 600) : null;
      const aff = /^https:\/\/[^\s"'<>]+$/.test(String(it.affiliateUrl || '')) ? String(it.affiliateUrl).slice(0, 600) : null;
      const prev = db.prepare("SELECT id, price FROM offers WHERE source = 'garimpo' AND product_url = ? AND created_at > ?").get(clean, Date.now() - 12 * 3600000);
      if (prev) {
        if (Math.abs((prev.price || 0) - price) >= 0.01) { db.prepare('UPDATE offers SET price = ?, old_price = COALESCE(?, old_price), updated_at = ? WHERE id = ?').run(price, Number(it.oldPrice) || null, Date.now(), prev.id); updated++; } else skipped++;
        ids.push(prev.id);
        continue;
      }
      const id = addOffer({
        source: 'garimpo', sourceName: `Garimpo · ${host || store}`, store, title, price, oldPrice: Number(it.oldPrice) || null,
        image, productUrl: clean, affiliateUrl: aff, installments: parseInstallments(String(it.installments || '').slice(0, 120)), pix: !!it.pix,
        freeShipping: !!it.freeShipping, status: configured.has(store) ? 'ok' : 'sem_afiliacao',
      });
      if (image) db.prepare('UPDATE offers SET photo_ok = 1 WHERE id = ?').run(id);
      ids.push(id);
      added++;
    }
    // Direto para a fila de publicação: uma oferta por mensagem, no grupo escolhido (a fila espaça os envios)
    if (mode === 'fila' && target) {
      if (target !== cfg.harvestTarget) saveConfig({ ...getConfig(), harvestTarget: target });
      for (const id of ids) {
        const o = db.prepare('SELECT status FROM offers WHERE id = ?').get(id);
        if (o?.status !== 'ok') continue;
        try { await publishOffer(id, { targets: [target], origin: 'garimpo' }); queued++; } catch (e) { logEvent('garimpo', 'não foi para a fila', { id, error: e.message }); }
      }
    }
    logEvent('garimpo', `garimpo de ${host}: ${added} novas, ${updated} com preço novo${queued ? `, ${queued} na fila` : ''}`, { page });
    res.json({ ok: true, added, updated, skipped, queued });
  });
  r.post('/ext/capture', async (req, res) => {
    try {
      const b = req.body || {};
      let url = String(b.url || '').trim();
      if (!/^https?:\/\//.test(url)) throw new Error('endereço inválido');
      const cfg = getConfig();
      const awinMap = await awinDomains(cfg.credentials.awin);
      let store = detectStore(url, new Set(awinMap.keys()));
      if (!store || isShortener(url)) { url = await expandUrl(url); store = detectStore(url, new Set(awinMap.keys())); }
      if (!store) throw new Error('essa página não é de uma loja suportada');
      const title = String(b.title || '').trim().slice(0, 300);
      if (!title) throw new Error('sem título');
      const price = Number(b.price) || null;
      const img = String(b.image || '').trim();
      const configured = configuredStores(cfg.credentials).includes(store);
      // Essa oferta já veio de um grupo? Completa a do grupo (foto, parcelas) e mantém o preço com cupom de lá
      const clean = url.split('#')[0].split('?')[0];
      const twin = db.prepare(`SELECT * FROM offers WHERE source = 'grupo' AND created_at > ? AND product_url IS NOT NULL
          AND (product_url = ? OR product_url LIKE ?) ORDER BY created_at DESC LIMIT 1`).get(Date.now() - 48 * 3600000, clean, clean + '%');
      if (twin) {
        const okImg = /^https:\/\/[^\s"'<>]+$/.test(img) ? img.slice(0, 600) : null;
        // A foto da página (a que você está vendo) vale mais que o atalho pelo código; e a oferta sobe para o topo do Feed
        db.prepare(`UPDATE offers SET image_url = CASE WHEN ? IS NOT NULL AND (image_url IS NULL OR image_url LIKE '%images/P/%') THEN ? ELSE image_url END,
            photo_ok = CASE WHEN ? IS NOT NULL THEN 1 ELSE photo_ok END,
            installments = COALESCE(installments, ?), pix = MAX(COALESCE(pix,0), ?),
            old_price = COALESCE(old_price, ?), updated_at = ?, created_at = ? WHERE id = ?`)
          .run(okImg, okImg, okImg, parseInstallments(String(b.installments || '')), b.pix ? 1 : 0, Number(b.oldPrice) || null, Date.now(), Date.now(), twin.id);
        try { (await import('./photos.js')).sharePhotos(); } catch { /* segue */ }
        logEvent('extensao', `oferta capturada completou a do grupo: ${twin.title}`, { store });
        return res.json({ id: twin.id, status: 'ok', store, note: `essa oferta já estava no Feed (de ${twin.source_name || 'um grupo'}): completei a foto e mantive o preço com cupom de lá` });
      }
      const id = addOffer({
        source: 'extensao', sourceName: 'Extensão (capturada)', title, store, price, oldPrice: Number(b.oldPrice) || null,
        coupon: String(b.coupon || '').trim() || null, image: /^https:\/\/[^\s"'<>]+$/.test(img) ? img.slice(0, 600) : null,
        installments: parseInstallments(String(b.installments || '').slice(0, 120)), pix: !!b.pix,
        productUrl: url, status: configured ? 'ok' : 'sem_afiliacao',
      });
      if (!img) await fillStorePhoto(Number(id));
      let note = configured ? '' : 'você ainda não cadastrou essa loja em Programas de Afiliado';
      if (configured) {
        // Já gera o link de afiliado para conferir agora (e deixa pronto para publicar)
        try { await ensureAffiliate(db.prepare('SELECT * FROM offers WHERE id = ?').get(id)); } catch (e) { note = `o link de afiliado falhou: ${e.message}`; }
      }
      logEvent('extensao', `oferta capturada: ${title}`, { store });
      res.json({ id: Number(id), status: note ? 'aviso' : 'ok', store, note });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  r.get('/ext/pending', (req, res) => {
    // ?store=magalu: só as da Magalu (a extensão resolve essas sozinha, mesmo com a correção automática desligada)
    const onlyStore = /^[a-z]+$/.test(String(req.query.store || '')) ? String(req.query.store) : null;
    const rows = db.prepare(`SELECT id, original_url FROM offers WHERE status = 'sem_link' AND created_at > ? AND COALESCE(ext_tries, 0) < 2
        ${onlyStore ? "AND (store = ? OR title LIKE '%(Magazine Luiza)%' OR title LIKE '%(Magalu)%')" : ''}
        ORDER BY created_at DESC LIMIT 30`).all(Date.now() - Number(getConfig().extQueueHours || 12) * 3600000, ...(onlyStore ? [onlyStore] : []));
    const items = [];
    for (const o of rows) {
      const url = JSON.parse(o.original_url || '[]').find((u) => !/chat\.whatsapp|wa\.me|whatsapp\.com\/channel|t\.me\/|instagram|tiktok\.com\/@|youtu|godg\.me|linktr\.ee/i.test(u));
      if (url) items.push({ id: o.id, url });
      if (items.length >= 10) break;
    }
    res.json({ items });
  });
  // Fotos: ofertas com link da loja mas sem foto (o servidor é bloqueado pelo ML; o seu Chrome não)
  r.get('/ext/photos', (req, res) => {
    // Mercado Livre entra também: a página do produto só mostra a foto para um navegador de verdade,
    // então a extensão abre o produto numa aba em segundo plano (fecha assim que lê a foto)
    const items = db.prepare(`SELECT id, product_url url, store FROM offers WHERE product_url IS NOT NULL AND image_path IS NULL AND store != 'amazon' AND status IN ('ok','sem_afiliacao')
        AND (image_url IS NULL OR store = 'magalu')
        AND created_at > ? AND COALESCE(photo_tries, 0) < 2 ORDER BY created_at DESC LIMIT 15`).all(Date.now() - 72 * 3600000);
    res.json({ items });
  });
  r.post('/ext/photo', (req, res) => {
    const id = Number(req.body.id);
    db.prepare('UPDATE offers SET photo_tries = COALESCE(photo_tries, 0) + 1 WHERE id = ?').run(id);
    const img = bigImage(String(req.body.image || '').trim());
    if (/^https:\/\/[^\s"'<>]+$/.test(img)) db.prepare('UPDATE offers SET image_url = ? WHERE id = ? AND image_url IS NULL').run(img.slice(0, 600), id);
    const local = saveExtImage(req.body.imageData);
    if (local) db.prepare('UPDATE offers SET image_path = ?, photo_ok = 1 WHERE id = ?').run(local, id);
    res.json({ ok: true });
  });
  r.post('/ext/resolved', async (req, res) => {
    const id = Number(req.body.id);
    // Sem oferta (aba Postagens): só o link travado → guarda na memória e acerta o Feed
    if (!id) {
      if (!req.body.url || !req.body.orig) return res.json({ ok: false, error: 'faltou o link' });
      try { return res.json(await resolveOrig(req.body.orig, req.body.url, saveExtImage(req.body.imageData))); } catch (e) { return res.json({ ok: false, error: e.message }); }
    }
    db.prepare('UPDATE offers SET ext_tries = COALESCE(ext_tries, 0) + 1 WHERE id = ?').run(id);
    if (!req.body.url) return res.json({ ok: false });
    // Campanha: cada link travado dela é guardado na memória (na hora de publicar, vira o seu link)
    const k = db.prepare('SELECT kind FROM offers WHERE id = ?').get(id);
    if (k?.kind === 'campanha') {
      const final = String(req.body.url);
      const store = detectStore(final);
      if (!store || !req.body.orig) return res.json({ ok: false, error: 'o link não abriu uma loja' });
      rememberLink(String(req.body.orig), final, store, null, 'link aberto pela extensão do Chrome');
      return res.json({ ok: true, status: 'ok' });
    }
    try {
      const o = await setOfferLink(id, req.body.url, req.body.image, 'link aberto pela extensão do Chrome');
      const local = saveExtImage(req.body.imageData);
      if (local) {
        db.prepare('UPDATE offers SET image_path = ?, photo_ok = 1 WHERE id = ?').run(local, id);
        if (req.body.orig) rememberLink(String(req.body.orig), String(req.body.url), o.store || detectStore(String(req.body.url)), `local:${local}`, 'link aberto pela extensão do Chrome');
      }
      const inst = parseInstallments(String(req.body.installments || '').slice(0, 120));
      if (inst || req.body.pix) db.prepare('UPDATE offers SET installments = COALESCE(installments, ?), pix = MAX(COALESCE(pix,0), ?) WHERE id = ?').run(inst, req.body.pix ? 1 : 0, id);
      // Já converte para o seu link de afiliado: a oferta fica pronta para publicar
      if (o.status === 'ok') { try { await ensureAffiliate(o); } catch (e) { return res.json({ ok: true, status: o.status, warning: e.message }); } }
      res.json({ ok: true, status: o.status });
    } catch (e) {
      res.json({ ok: false, error: e.message });
    }
  });

  // ---- Daqui para baixo precisa estar logado ----
  const authed = (req, res, next) => (verify(cookieOf(req).ro_sess) ? next() : res.status(401).json({ error: 'login' }));
  r.use('/img', authed, express.static(IMAGES_DIR, { index: false, maxAge: '7d' }));
  r.use('/api', authed);
  const h = (fn) => async (req, res) => {
    try {
      res.json(await fn(req, res));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  };

  // Estado geral
  r.get('/api/state', h(() => {
    const cfg = getConfig();
    return {
      wa: wa.snapshot(), stores: STORES, configured: configuredStores(cfg.credentials), defaultMirror: DEFAULT_MIRROR,
      defaultAutomation: DEFAULT_AUTOMATION, categories: CATEGORY_NAMES, queue: queueSummary(),
    };
  }));
  // Sessões (cookies) e a API do ML não voltam inteiras para o navegador: a extensão atualiza o cookie no servidor
  // e, sem isso, salvar qualquer tela do painel aberta antes regravaria o cookie velho (e a sessão "caía").
  const KEEP = '__mantido__';
  const masked = () => {
    const cfg = structuredClone(getConfig());
    for (const c of Object.values(cfg.credentials || {})) {
      if (c && typeof c === 'object' && c.cookie) c.cookie = KEEP;
      if (c && typeof c === 'object') delete c.csrf;
    }
    if (cfg.credentials?.mlApi) cfg.credentials.mlApi = { clientId: cfg.credentials.mlApi.clientId || '' };
    if (cfg.ai?.apiKey) cfg.ai.apiKey = KEEP;
    return cfg;
  };
  r.get('/api/config', h(() => masked()));
  r.post('/api/config', h((req) => {
    const next = req.body;
    const cur = getConfig();
    next.credentials = next.credentials || {};
    for (const [k, c] of Object.entries(next.credentials)) {
      if (c && typeof c === 'object' && c.cookie === KEEP) c.cookie = cur.credentials?.[k]?.cookie || '';
      // O que a extensão e o robô mantêm sozinhos não volta do painel
      if (c && typeof c === 'object') for (const f of ['csrf', 'userAgent', 'listUrl']) { if (cur.credentials?.[k]?.[f]) c[f] = cur.credentials[k][f]; }
    }
    next.credentials.mlApi = cur.credentials?.mlApi || {};
    if (next.ai && next.ai.apiKey === KEEP) next.ai.apiKey = cur.ai?.apiKey || '';
    next.mirrors = (next.mirrors || []).map((m) => ({ ...DEFAULT_MIRROR, ...m, id: m.id || crypto.randomUUID() }));
    next.lists = (next.lists || []).map((l) => ({ ...l, id: l.id || crypto.randomUUID() }));
    saveConfig(next);
    return masked();
  }));

  // WhatsApp
  r.post('/api/groups/refresh', h(async () => { await wa.refreshGroups(); return wa.listGroups(); }));
  r.post('/api/pairing', h(async (req) => ({ code: await wa.requestPairing(String(req.body.phone || '')) })));
  r.post('/api/wa/logout', h(async () => { await wa.logout(); return { ok: true }; }));

  // Painel inicial
  r.get('/api/stats', h(() => {
    const day = 86400000;
    const SP = 3 * 3600000; // Brasília = UTC-3
    const start = Math.floor((Date.now() - SP) / day) * day + SP;
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const a = start - i * day;
      days.push({
        dia: new Date(a + 12 * 3600000).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' }),
        ofertas: db.prepare('SELECT COUNT(*) n FROM offers WHERE created_at BETWEEN ? AND ?').get(a, a + day).n,
        enviadas: db.prepare("SELECT COUNT(*) n FROM queue WHERE status='enviada' AND sent_at BETWEEN ? AND ?").get(a, a + day).n,
        cliques: db.prepare('SELECT COUNT(*) n FROM clicks WHERE at BETWEEN ? AND ?').get(a, a + day).n,
      });
    }
    return {
      hoje: days[days.length - 1], dias: days,
      prontas: db.prepare("SELECT COUNT(*) n FROM offers WHERE status='ok' AND created_at > ?").get(start).n,
      semLink: db.prepare("SELECT COUNT(*) n FROM offers WHERE status='sem_link' AND created_at > ?").get(start).n,
      lojas: db.prepare("SELECT store, COUNT(*) n FROM offers WHERE created_at > ? GROUP BY store ORDER BY n DESC LIMIT 8").all(Date.now() - 7 * day),
      topLinks: db.prepare('SELECT code, title, store, clicks FROM short_links ORDER BY clicks DESC LIMIT 8').all(),
      fila: queueSummary(),
    };
  }));

  // Leads e gerenciamento dos grupos
  r.get('/api/leads', h((req) => {
    const d = leadStats(req.query, wa.listGroups());
    const names = {};
    for (const g of wa.listGroups()) names[g.jid] = g.subject;
    return { ...d, names };
  }));
  r.get('/api/wa/manage', h(async () => {
    const out = [];
    for (const g of wa.listGroups().filter((x) => x.isAdmin)) {
      try { out.push(await wa.groupInfo(g.jid)); } catch (e) { out.push({ jid: g.jid, subject: g.subject, size: g.size, error: e.message }); }
    }
    return out;
  }));
  const eachGroup = async (jids, fn) => {
    const res = [];
    for (const jid of [].concat(jids || [])) {
      try { res.push({ jid, ok: true, value: await fn(jid) }); } catch (e) { res.push({ jid, ok: false, error: e.message }); }
      await new Promise((r) => setTimeout(r, 1500)); // calma entre um grupo e outro
    }
    return res;
  };
  r.post('/api/wa/manage/invite', h((req) => eachGroup(req.body.jids, (jid) => wa.inviteLink(jid, !!req.body.revoke))));
  r.post('/api/wa/manage/description', h((req) => {
    const text = String(req.body.text || '').slice(0, 2048);
    return eachGroup(req.body.jids, (jid) => wa.setDescription(jid, text.replace(/\{grupo\}/g, wa.groups.get(jid)?.subject || '')));
  }));
  r.post('/api/wa/manage/setting', h((req) => eachGroup(req.body.jids, (jid) => wa.setSetting(jid, String(req.body.setting)))));
  r.post('/api/wa/manage/approval', h((req) => eachGroup(req.body.jids, (jid) => wa.setApproval(jid, !!req.body.on))));

  r.get('/api/wa/protection-log', h(() => db.prepare('SELECT * FROM protection_log ORDER BY at DESC LIMIT 100').all()));

  // Publicação manual: cola o texto de outro grupo, o robô troca os links pelos seus e envia
  const manualBuild = async (text) => {
    const cfg = getConfig();
    const m = { ...DEFAULT_MIRROR, stores: configuredStores(cfg.credentials), onlyStoreLinks: false, dropFailed: false, keepListAsIs: false };
    return buildOffer(String(text || ''), m, cfg);
  };
  const lockedIn = (text) => [...new Set((String(text).match(/https?:\/\/\S+/g) || []).filter((u) => /desconto\.games|descpromo\.com|godg\.me\/r/i.test(u)))];
  r.post('/api/manual-post/preview', h(async (req) => {
    const text = String(req.body.text || '').trim();
    if (!text) throw new Error('cole a mensagem');
    const b = await manualBuild(text);
    return { ok: b.ok, text: b.text || '', reason: b.reason || '', waiting: !!b.waiting, locked: lockedIn(text), links: (b.links || []).map((l) => ({ store: l.store, from: l.from, to: l.to })) };
  }));
  r.post('/api/manual-post/send', h(async (req) => {
    const text = String(req.body.text || '').trim();
    const targets = [].concat(req.body.targets || []);
    if (!text) throw new Error('cole a mensagem');
    if (!targets.length) throw new Error('escolha pelo menos um grupo');
    const b = await manualBuild(text);
    if (!b.ok) throw new Error(b.waiting ? 'ainda tem link travado: resolva antes de enviar' : b.reason || 'não deu para converter');
    const finalText = String(req.body.finalText || '').trim() || b.text;
    let image = null;
    if (req.body.mode === 'upload') {
      const mm = String(req.body.imageData || '').match(/^data:image\/[a-z]+;base64,(.+)$/);
      if (!mm) throw new Error('envie a imagem');
      image = Buffer.from(mm[1], 'base64');
    } else if (req.body.mode === 'auto') {
      image = (await autoMedia(b, text))?.buffer || null;
      if (!image && couponPostKind(text)) {
        // Post de cupom (sem produto): arte com os códigos
        const codes = [...new Set([...text.matchAll(/cupom\s*:?\s*\*?`*([A-Z0-9][A-Z0-9_-]{3,24})/gi)].map((x) => x[1]).filter((c) => /[A-Z]/.test(c)))];
        const first = text.split('\n').map((l) => l.replace(/[*_~`]/g, '').trim()).find((l) => l.length > 3) || 'Cupons';
        const st = /shopee/i.test(text) ? 'shopee' : /amazon/i.test(text) ? 'amazon' : /magazine|magalu/i.test(text) ? 'magalu' : 'mercadolivre';
        try { image = await renderCampaign({ title: first.replace(/[^\p{L}\p{N}\s$%,.!-]/gu, '').trim().slice(0, 100), store: st, coupons: codes.slice(0, 6), highlights: (text.match(/\d+%\s*OFF[^\n]*/i) || []).slice(0, 1) }); } catch { image = null; }
      }
      if (!image && !req.body.allowNoPhoto) throw new Error('não achei a foto do produto: envie uma imagem ou marque "enviar sem foto"');
    }
    const jids = expandTargets(targets);
    const sent = [];
    for (const jid of jids) {
      await wa.sendToGroup(jid, { text: finalText, image, linkPreview: !image });
      sent.push(jid);
      await new Promise((r2) => setTimeout(r2, 2500));
    }
    trackPost({ source: 'manual', text, mirror: 'Publicação manual', status: 'enviada', out: finalText, targets: sent, links: b.links });
    return { ok: true, sent: sent.length, photo: !!image };
  }));

  // Analytics
  const withNames = (d, jids) => {
    const names = {};
    for (const j of jids) { const g = j && wa.groups?.get?.(j); if (g?.subject) names[j] = g.subject; }
    return { ...d, names };
  };
  r.get('/api/analytics/performance', h((req) => { const d = anPerformance(req.query); return withNames(d, d.groups.map((x) => x.target)); }));
  r.get('/api/analytics/published', h((req) => { const d = anPublished(req.query); return withNames(d, d.sources.map((x) => x.key)); }));
  r.get('/api/analytics/mirroring', h((req) => {
    const d = anMirroring(req.query);
    const names = {};
    for (const j of [...d.sources.map((x) => x.key), ...d.targets.map((x) => x.key)]) { const g = wa.groups?.get?.(j); if (g?.subject) names[j] = g.subject; }
    return { ...d, names };
  }));

  // Feed
  r.get('/api/feed', h((req) => listFeed(req.query)));
  r.get('/api/offer/:id', h((req) => {
    const o = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
    if (!o) throw new Error('oferta não encontrada');
    return { ...o, history: priceHistory(o.product_key, 365) };
  }));
  r.post('/api/offer/:id', h((req) => {
    const allowed = ['title', 'price', 'old_price', 'coupon', 'installments', 'pix', 'free_shipping', 'image_url', 'discount'];
    const sets = Object.keys(req.body).filter((k) => allowed.includes(k));
    if (sets.length) db.prepare(`UPDATE offers SET ${sets.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...sets.map((k) => req.body[k]), Date.now(), req.params.id);
    return db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  }));
  // Colar o link do produto numa oferta "sem link"
  r.post('/api/offer/:id/link', h(async (req) => setOfferLink(Number(req.params.id), req.body.url, req.body.image, 'link colado à mão')));
  r.post('/api/offer/:id/resolve', h(async (req) => resolveOffer(Number(req.params.id))));
  r.post('/api/offer/:id/coupon', h((req) => {
    const code = String(req.body.code || '').trim().slice(0, 80) || null;
    db.prepare('UPDATE offers SET coupon = ?, updated_at = ? WHERE id = ?').run(code, Date.now(), req.params.id);
    return { ok: true };
  }));
  r.post('/api/offer/:id/ignore', h((req) => {
    db.prepare("UPDATE offers SET status='ignorada' WHERE id=?").run(req.params.id);
    return { ok: true };
  }));

  // Extensão do Chrome: baixar já configurada e ver se está ligada
  r.get('/api/ext-status', h(async () => ({
    lastSeen: extSeen, version: extVersion, autoRemote: getConfig().extAutoRemote ?? null, hours: Number(getConfig().extQueueHours || 12),
    waiting: db.prepare("SELECT COUNT(*) n FROM mirror_waiting WHERE COALESCE(kind,'link') = 'link'").get().n,
    pending: db.prepare("SELECT COUNT(*) n FROM offers WHERE status = 'sem_link' AND created_at > ? AND COALESCE(ext_tries,0) < 2").get(Date.now() - Number(getConfig().extQueueHours || 12) * 3600000).n,
    memory: db.prepare('SELECT COUNT(*) n FROM resolved_links').get().n,
    blocked: blockedHosts(),
    mlPhoto: mlPhotoState,
    mlList: (await import('./mllist.js')).mlListState,
    mlSession: !!getConfig().credentials.mercadolivre?.cookie,
    alertPhone: !!getConfig().alerts?.phone,
  })));
  r.get('/api/ext-download', (req, res) => {
    const cfg = getConfig();
    if (!cfg.extensionToken) saveConfig({ ...cfg, extensionToken: crypto.randomBytes(24).toString('base64url') });
    const token = getConfig().extensionToken;
    const proto = req.get('x-forwarded-proto') || req.protocol;
    const origin = `${proto}://${req.get('host')}`;
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
    const files = {
      'robo-ofertas-extensao/manifest.json': fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replaceAll('__ROBO_ORIGIN__', origin),
      'robo-ofertas-extensao/background.js': fs.readFileSync(path.join(dir, 'background.js')),
      'robo-ofertas-extensao/popup.html': fs.readFileSync(path.join(dir, 'popup.html')),
      'robo-ofertas-extensao/popup.js': fs.readFileSync(path.join(dir, 'popup.js')),
      'robo-ofertas-extensao/capture.js': fs.readFileSync(path.join(dir, 'capture.js')),
      'robo-ofertas-extensao/bridge.js': fs.readFileSync(path.join(dir, 'bridge.js')),
      'robo-ofertas-extensao/harvest.js': fs.readFileSync(path.join(dir, 'harvest.js')),
      'robo-ofertas-extensao/config.js': `// Endereço do seu robô e a chave da extensão (trate como senha)\nexport const BASE = ${JSON.stringify(origin + BASE)};\nexport const TOKEN = ${JSON.stringify(token)};\n`,
    };
    res.set('content-disposition', 'attachment; filename="robo-ofertas-extensao.zip"').type('application/zip').send(makeZip(files));
  });

  r.get('/api/connections', h(() => conn));
  // Feed Espelhamento + IA que você ensina
  r.get('/api/ai/rules', h(async () => { const a = await import('./ai.js'); const c = a.aiConfig(); return { rules: a.listRules(), configured: !!c.key, provider: c.provider, model: c.model, providers: a.PROVIDERS }; }));
  r.post('/api/ai/rules', h(async (req) => (await import('./ai.js')).addRule(req.body)));
  r.delete('/api/ai/rules/:id', h(async (req) => (await import('./ai.js')).delRule(req.params.id)));
  r.post('/api/ai/chat', h(async (req) => {
    const { db: d } = await import('./db.js');
    const post = d.prepare('SELECT * FROM mirror_posts WHERE id = ?').get(Number(req.body.postId));
    if (!post) throw new Error('postagem não encontrada');
    const { origImageName } = await import('./mirror.js');
    const f = path.join(IMAGES_DIR, origImageName(post.key));
    const image = fs.existsSync(f) ? fs.readFileSync(f) : null;
    return (await import('./ai.js')).chatAboutPost({ post: { ...post, text: post.orig_text || post.text }, history: req.body.history || [], message: req.body.message, image });
  }));
  r.get('/api/ai/orig-image/:id', (req, res) => {
    import('./mirror.js').then(({ origImageName }) => {
      const post = db.prepare('SELECT key FROM mirror_posts WHERE id = ?').get(Number(req.params.id));
      const f = post && path.join(IMAGES_DIR, origImageName(post.key));
      if (!f || !fs.existsSync(f)) return res.status(404).end();
      res.set('cache-control', 'private, max-age=86400').type('jpg').send(fs.readFileSync(f));
    });
  });
  r.get('/api/mcp', h((req) => ({ url: `${req.protocol}://${req.get('host')}${BASE}/mcp/${mcpToken()}` })));
  r.post('/api/mcp/rotate', h((req) => ({ url: `${req.protocol}://${req.get('host')}${BASE}/mcp/${mcpToken({ rotate: true })}` })));
  r.get('/api/promo-lines', h(async () => ({ items: (await import('./promo.js')).promoStats(), phrases: getConfig().stripPhrases || [] })));
  // API oficial do Mercado Livre (fotos sem depender da sessão do navegador)
  r.get('/api/mlapi', h(() => mlApiStatus()));
  r.post('/api/mlapi', h((req) => saveApp(req.body || {})));
  r.get('/api/mlapi/connect', (req, res) => { try { res.redirect(authUrl()); } catch (e) { res.status(400).send(e.message); } });
  r.get('/api/mlapi/callback', async (req, res) => {
    try {
      await handleCallback({ code: String(req.query.code || ''), state: String(req.query.state || '') });
      setTimeout(() => import('./photos.js').then((m) => m.fillMlPhotos(30)).catch(() => {}), 1000);
      res.redirect((BASE || '') + '/#lojas');
    } catch (e) {
      res.status(400).type('text').send('Não deu para conectar a API do Mercado Livre: ' + e.message);
    }
  });
  r.post('/api/mlapi/test', h(async (req) => mlApiPhoto(String(req.body.url || ''))));
  r.post('/api/connections/check', h(async () => checkAll(wa)));
  r.get('/api/site-daily', h(() => siteDailyStatus()));
  r.post('/api/site-daily/run', h(async () => ({ posted: await runSiteDaily() })));
  // Ofertas que estão no site sem nunca terem ido para o grupo (entraram antes do filtro)
  const strays = () => db.prepare('SELECT id, title, wp_post_id FROM offers WHERE wp_post_id > 0 AND COALESCE(published_count, 0) = 0').all();
  r.get('/api/site/strays', h(() => ({ items: strays(), metaOk: wpState.metaOk })));
  r.post('/api/site/strays/trash', h(async () => {
    let n = 0;
    for (const o of strays()) {
      try { await trashWordpressPost(o.wp_post_id); db.prepare('UPDATE offers SET wp_post_id = -2, wp_link = NULL WHERE id = ?').run(o.id); n++; } catch (e) { logEvent('site', 'falha ao tirar do site', { id: o.id, error: e.message }); }
    }
    return { trashed: n };
  }));
  // Atualiza no site as ofertas que já estão lá (preço, parcelas, link, foto em alta)
  r.post('/api/site/resync', h(async () => {
    const rows = db.prepare('SELECT * FROM offers WHERE wp_post_id > 0 AND published_count > 0 ORDER BY wp_posted_at DESC LIMIT 60').all();
    let n = 0;
    for (const o of rows) {
      try { const aff = await ensureAffiliate(o); const f = photoPolicy(db.prepare('SELECT * FROM offers WHERE id = ?').get(o.id)); await publishToWordpress(f, aff, publicLink(aff, f)); n++; } catch (e) { logEvent('site', 'falha ao atualizar no site', { id: o.id, error: e.message }); }
    }
    return { updated: n, metaOk: wpState.metaOk };
  }));
  r.get('/api/smartlink', h(() => ({ stats: smartStats(wa) })));
  r.post('/api/mlhub/sync', h(async () => ({ added: await syncMlHub({ pages: Number(getConfig().mlHub?.pages || 3) }) })));

  // Publicar
  r.post('/api/publish', h(async (req) => {
    const { offerIds = [], targets = [], templateId, at, site } = req.body;
    const art = req.body.art === 'arte' ? (req.body.artTemplate || true) : req.body.art === 'foto' ? false : undefined;
    const results = [];
    for (const id of offerIds) {
      try {
        results.push({ id, ...(await publishOffer(Number(id), { targets, templateId, at, site, art, origin: 'manual', textOverride: offerIds.length === 1 ? req.body.text : undefined })) });
      } catch (e) {
        results.push({ id, error: e.message });
      }
    }
    return results;
  }));
  // Lista: várias ofertas numa mensagem só
  r.post('/api/list/preview', h(async (req) => {
    const r2 = await buildList((req.body.offerIds || []).map(Number), { title: req.body.title });
    return { title: r2.title, text: r2.text, items: r2.offers.length, skipped: r2.skipped };
  }));
  r.post('/api/list/publish', h(async (req) => {
    const { offerIds = [], targets = [], title, text, at, image, site } = req.body;
    return publishList(offerIds.map(Number), { targets, title, text, at, image: image || 'colagem', site: !!site });
  }));
  r.get('/api/list/collage', async (req, res) => {
    try {
      const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 20);
      const offers = ids.map((id) => db.prepare('SELECT * FROM offers WHERE id = ?').get(id)).filter(Boolean).map((o) => photoPolicy(o));
      res.type('png').set('cache-control', 'no-store').send(await renderCollage(offers, { format: req.query.format || 'whatsapp' }));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  r.post('/api/preview', h((req) => {
    const o = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.body.offerId);
    if (!o) throw new Error('oferta não encontrada');
    const t = req.body.body ? { body: req.body.body } : getTemplate(req.body.templateId, o.store);
    return { text: renderTemplate(t.body, o, '🔗 (link gerado na hora de enviar)') };
  }));

  // Publicar colando a URL
  r.post('/api/manual/fetch', h(async (req) => {
    let url = String(req.body.url || '').trim();
    const cfg = getConfig();
    const awinMap = await awinDomains(cfg.credentials.awin);
    let store = detectStore(url, new Set(awinMap.keys()));
    try {
      if (!store || /meli\.la|amzn\.to|a\.co|s\.shopee|shope\.ee/.test(url)) {
        url = await expandUrl(url);
        store = detectStore(url, new Set(awinMap.keys()));
      }
    } catch { /* segue com o original */ }
    let info = {};
    let error = null;
    try {
      info = await fetchProductInfo(url);
    } catch (e) {
      error = e.message;
    }
    return { url, store, ...info, error };
  }));
  r.post('/api/manual/create', h((req) => {
    const b = req.body;
    let imagePath = null;
    if (b.imageBase64) {
      const id = crypto.randomBytes(6).toString('hex');
      imagePath = `m-${id}.jpg`;
      fs.writeFileSync(path.join(IMAGES_DIR, imagePath), Buffer.from(b.imageBase64.replace(/^data:[^,]+,/, ''), 'base64'));
    }
    const cfg = getConfig();
    const id = addOffer({
      source: 'manual', sourceName: 'Manual', title: b.title, store: b.store, price: b.price ? Number(b.price) : null,
      oldPrice: b.oldPrice ? Number(b.oldPrice) : null, coupon: b.coupon, installments: b.installments, freeShipping: !!b.freeShipping,
      image: imagePath ? null : b.image, imagePath, productUrl: b.url,
      status: b.store && configuredStores(cfg.credentials).includes(b.store) ? 'ok' : 'sem_afiliacao',
    });
    return { id };
  }));

  // Garimpo Shopee
  r.post('/api/shopee/search', h(async (req) => searchShopee(getConfig().credentials.shopee, String(req.body.keyword || ''), {
    limit: 20, sortType: Number(req.body.sortType || 2), page: Number(req.body.page || 1),
  })));
  r.post('/api/shopee/add', h((req) => (req.body.items || []).map((it) => addOffer({
    source: 'shopee', sourceName: 'Garimpo Shopee', title: it.title, store: 'shopee', price: it.price, oldPrice: it.oldPrice,
    discount: it.discount, image: it.image, productUrl: it.url, productKey: it.productKey, affiliateUrl: it.affiliateUrl,
  }))));

  // Templates
  r.get('/api/templates', h((req) => db.prepare('SELECT * FROM templates WHERE kind = ? ORDER BY is_default DESC, id').all(req.query.kind || 'texto')));
  r.post('/api/templates', h((req) => {
    const { id, name, body, store, is_default } = req.body;
    const kind = req.body.kind || 'texto';
    if (is_default) db.prepare('UPDATE templates SET is_default = 0 WHERE kind = ?').run(kind);
    if (id) db.prepare('UPDATE templates SET name=?, body=?, store=?, is_default=? WHERE id=?').run(name, body, store || null, is_default ? 1 : 0, id);
    else db.prepare('INSERT INTO templates (name, body, store, is_default, kind) VALUES (?, ?, ?, ?, ?)').run(name, body, store || null, is_default ? 1 : 0, kind);
    return db.prepare('SELECT * FROM templates WHERE kind = ? ORDER BY is_default DESC, id').all(kind);
  }));
  r.delete('/api/templates/:id', h((req) => {
    const t = db.prepare('SELECT kind FROM templates WHERE id = ?').get(req.params.id);
    const n = db.prepare('SELECT COUNT(*) n FROM templates WHERE kind = ?').get(t?.kind || 'texto').n;
    if (n <= 1) throw new Error('precisa sobrar pelo menos um template');
    db.prepare('DELETE FROM templates WHERE id = ?').run(req.params.id);
    return { ok: true };
  }));

  // Cupons
  r.get('/api/coupons', h(() => db.prepare('SELECT * FROM coupons ORDER BY active DESC, created_at DESC LIMIT 200').all()));
  r.post('/api/coupons', h((req) => {
    const { id, store, code, description, link, active, discount, max_discount, min_value } = req.body;
    if (id) db.prepare('UPDATE coupons SET store=?, code=?, description=?, link=?, active=?, discount=?, max_discount=?, min_value=? WHERE id=?').run(store, code, description, link, active ? 1 : 0, discount || null, max_discount || null, min_value || null, id);
    else db.prepare('INSERT INTO coupons (created_at, store, code, description, link, source, discount, max_discount, min_value) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(Date.now(), store, String(code).toUpperCase(), description, link, 'manual', discount || null, max_discount || null, min_value || null);
    return { ok: true };
  }));
  r.delete('/api/coupons/:id', h((req) => { db.prepare('DELETE FROM coupons WHERE id = ?').run(req.params.id); return { ok: true }; }));

  // Mensagem avulsa
  r.post('/api/message', h((req) => {
    const { targets = [], text, at, imageBase64 } = req.body;
    if (!targets.length || !text) throw new Error('escolha os grupos e escreva a mensagem');
    let imagePath = null;
    if (imageBase64) {
      imagePath = `msg-${crypto.randomBytes(6).toString('hex')}.jpg`;
      fs.writeFileSync(path.join(IMAGES_DIR, imagePath), Buffer.from(imageBase64.replace(/^data:[^,]+,/, ''), 'base64'));
    }
    return { queued: enqueueText({ targets, text, imagePath, at: at ? Number(at) : undefined }) };
  }));

  // Fila
  r.get('/api/queue', h((req) => db.prepare(`SELECT q.*, o.title, o.store, o.price, o.source_name, o.source_jid, o.image_url AS offer_image, o.image_path AS offer_image_path, o.bundle_key
      FROM queue q LEFT JOIN offers o ON o.id = q.offer_id
      ${req.query.status ? 'WHERE q.status = ?' : ''} ORDER BY q.id DESC LIMIT 200`).all(...(req.query.status ? [req.query.status] : []))));
  r.post('/api/queue/cancel', h((req) => {
    if (req.body.all) return { n: db.prepare("UPDATE queue SET status='cancelada' WHERE status='pendente'").run().changes };
    const ids = req.body.ids || [];
    for (const id of ids) db.prepare("UPDATE queue SET status='cancelada' WHERE id=? AND status='pendente'").run(id);
    return { n: ids.length };
  }));
  // Editar a mensagem de um envio pendente e/ou trocar um link dela (o link novo é convertido para o seu)
  r.post('/api/queue/:id/edit', h(async (req) => {
    const q = db.prepare('SELECT * FROM queue WHERE id = ?').get(req.params.id);
    if (!q) throw new Error('envio não encontrado');
    if (!['pendente', 'falha'].includes(q.status)) throw new Error('esse envio já saiu');
    let text = String(req.body.text ?? q.text);
    if (text.trim().length < 3) throw new Error('mensagem vazia');
    const cfg = getConfig();
    const offer = q.offer_id ? db.prepare('SELECT * FROM offers WHERE id = ?').get(q.offer_id) : null;
    for (const rep of req.body.replace || []) {
      const from = String(rep.from || '');
      const url = String(rep.url || '').trim();
      if (!from || !url) continue;
      if (!/^https?:\/\//.test(url)) throw new Error('cole um link começando com http');
      const r = await convertLink(url, cfg.credentials, { enabledStores: configuredStores(cfg.credentials) });
      if (!r?.url) throw new Error(`não consegui converter ${url}`);
      const link = publicLink(r.url, { store: r.store, id: offer?.id, title: offer?.title });
      text = text.split(from).join(link);
      if (offer && from && (text.includes(link))) {
        db.prepare('UPDATE offers SET product_url = ?, store = ?, product_key = ?, affiliate_url = ?, status = ? , resolve_note = ?, updated_at = ? WHERE id = ?')
          .run(r.finalUrl || url, r.store, r.productKey || productKeyFor(r.store, r.finalUrl || url), r.url, 'ok', 'link corrigido na Fila de Envios', Date.now(), offer.id);
      }
    }
    db.prepare('UPDATE queue SET text = ?, status = ?, attempts = 0, last_error = NULL WHERE id = ?').run(text, 'pendente', q.id);
    return db.prepare('SELECT * FROM queue WHERE id = ?').get(q.id);
  }));
  r.post('/api/queue/retry/:id', h((req) => {
    db.prepare("UPDATE queue SET status='pendente', attempts=0, scheduled_at=? WHERE id=?").run(Date.now(), req.params.id);
    return { ok: true };
  }));

  // Divulgador automático
  r.get('/api/automations', h(() => listAutomations()));
  r.post('/api/automations', h((req) => ({ id: saveAutomation(req.body) })));
  r.delete('/api/automations/:id', h((req) => { db.prepare('DELETE FROM automations WHERE id = ?').run(req.params.id); return { ok: true }; }));
  r.post('/api/automations/preview', h((req) => previewAutomation(req.body.config || {}, 15)));

  // Segurança: trocar a senha do painel
  r.post('/api/security/password', h((req) => {
    const { current, next } = req.body;
    if (!checkPassword(current)) throw new Error('senha atual errada');
    if (!next || String(next).length < 10) throw new Error('a senha nova precisa de pelo menos 10 caracteres');
    const salt = crypto.randomBytes(16);
    fs.writeFileSync(AUTH_FILE, JSON.stringify({ salt: salt.toString('hex'), hash: crypto.scryptSync(String(next), salt, 32).toString('hex'), at: Date.now() }), { mode: 0o600 });
    refreshSecret();
    return { ok: true };
  }));

  // CTAs manuais
  r.get('/api/ctas', h(() => ({
    lists: db.prepare('SELECT * FROM cta_lists ORDER BY id').all(),
    ctas: db.prepare('SELECT c.*, l.name list FROM ctas c LEFT JOIN cta_lists l ON l.id = c.list_id ORDER BY c.id DESC').all(),
  })));
  r.post('/api/cta-lists', h((req) => ({ id: db.prepare('INSERT INTO cta_lists (name) VALUES (?)').run(String(req.body.name || 'Lista')).lastInsertRowid })));
  r.delete('/api/cta-lists/:id', h((req) => {
    db.prepare('DELETE FROM ctas WHERE list_id = ?').run(req.params.id);
    db.prepare('DELETE FROM cta_lists WHERE id = ?').run(req.params.id);
    return { ok: true };
  }));
  r.post('/api/ctas', h((req) => {
    const lines = String(req.body.text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    for (const l of lines) db.prepare('INSERT INTO ctas (list_id, text, store) VALUES (?, ?, ?)').run(req.body.listId || null, l, req.body.store || null);
    return { added: lines.length };
  }));
  r.delete('/api/ctas/:id', h((req) => { db.prepare('DELETE FROM ctas WHERE id = ?').run(req.params.id); return { ok: true }; }));

  // Prévia das artes (templates de imagem)
  r.get('/api/art/templates', h(() => Object.entries(ART_TEMPLATES).map(([k, t]) => ({ key: k, name: t.name }))));
  r.get('/api/art/preview', async (req, res) => {
    try {
      let o = req.query.offerId ? db.prepare('SELECT * FROM offers WHERE id = ?').get(req.query.offerId) : null;
      if (!o) o = db.prepare("SELECT * FROM offers WHERE image_url IS NOT NULL AND title IS NOT NULL ORDER BY created_at DESC LIMIT 1").get();
      if (!o) o = { id: 0, title: 'Controle Sem Fio DualSense Branco para PlayStation 5', price: 379.9, old_price: 499.9, coupon: 'GAMER10', installments: 'Em até 10x sem juros', badge: 'imperdivel' };
      const cfg = getConfig();
      if (o.source) o = photoPolicy(o);
      const buf = await renderArt(o, { template: req.query.template || 'noite', format: req.query.format || 'whatsapp', watermark: req.query.watermark ? req.query.watermark === '1' : !!cfg.images?.watermark, productSize: req.query.size || cfg.images?.productSize || 'grande' });
      res.type('png').set('cache-control', 'no-store').send(buf);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Cabeçalho das imagens (faixa do topo)
  r.get('/api/art/header', async (req, res) => {
    try {
      const img = await headerImage(req.query.preset || headerChoice());
      const { createCanvas } = await import('@napi-rs/canvas');
      const c = createCanvas(img.width, img.height);
      c.getContext('2d').drawImage(img, 0, 0);
      res.type('png').set('cache-control', 'no-store').send(c.toBuffer('image/png'));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  r.get('/api/art/header-presets', h(() => ({ presets: HEADER_PRESETS, current: headerChoice(), hasCustom: !!getConfig().images?.header })));
  r.post('/api/art/header-preset', h((req) => {
    const p = String(req.body.preset || '');
    if (!HEADER_PRESETS[p] && p !== 'custom') throw new Error('cabeçalho desconhecido');
    const cfg = getConfig();
    saveConfig({ ...cfg, images: { ...cfg.images, headerPreset: p } });
    clearHeaderCache();
    return { ok: true };
  }));
  r.post('/api/art/header', h((req) => {
    const b64 = String(req.body.imageBase64 || '').replace(/^data:[^,]+,/, '');
    if (!b64) throw new Error('escolha uma imagem');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length > 4 * 1024 * 1024) throw new Error('imagem muito grande (máx. 4 MB)');
    const ext = /^\x89PNG/.test(buf.subarray(0, 4).toString('latin1')) ? 'png' : 'jpg';
    const file = `header-${Date.now()}.${ext}`;
    fs.writeFileSync(path.join(IMAGES_DIR, file), buf);
    const cfg = getConfig();
    const old = cfg.images?.header;
    saveConfig({ ...cfg, images: { ...cfg.images, header: file, headerPreset: 'custom' } });
    if (old && old !== file) fs.rm(path.join(IMAGES_DIR, path.basename(old)), { force: true }, () => {});
    clearHeaderCache();
    return { ok: true, file, recommended: HEADER_SIZE };
  }));
  r.delete('/api/art/header', h(() => {
    const cfg = getConfig();
    if (cfg.images?.header) fs.rm(path.join(IMAGES_DIR, path.basename(cfg.images.header)), { force: true }, () => {});
    saveConfig({ ...cfg, images: { ...cfg.images, header: '', headerPreset: 'padrao' } });
    clearHeaderCache();
    return { ok: true };
  }));

  // Curadoria
  r.get('/api/curation', h(() => db.prepare("SELECT * FROM offers WHERE curation = 'pendente' ORDER BY created_at DESC LIMIT 200").all()));
  r.post('/api/curation', h(async (req) => decideCuration((req.body.ids || []).map(Number), !!req.body.approve)));

  // Texto pronto de um cupom (template de cupom)
  r.get('/api/coupons/:id/text', h((req) => {
    const c = db.prepare('SELECT * FROM coupons WHERE id = ?').get(req.params.id);
    if (!c) throw new Error('cupom não encontrado');
    return { text: renderCoupon(c, req.query.templateId) };
  }));

  // Links curtos
  r.get('/api/links', h(() => db.prepare('SELECT * FROM short_links ORDER BY created_at DESC LIMIT 200').all()));

  // Ferramentas antigas
  r.post('/api/test', h(async (req) => buildOffer(String(req.body.text || ''), req.body.mirror || {})));
  r.post('/api/convert', h(async (req) => {
    const cfg = getConfig();
    const urls = String(req.body.urls || '').split(/\s+/).filter((u) => /^https?:\/\//i.test(u));
    const awinMap = await awinDomains(cfg.credentials.awin);
    const out = [];
    for (const u of urls.slice(0, 30)) {
      try {
        out.push(await convertLink(u, cfg.credentials, { awinMap }));
      } catch (e) {
        out.push({ original: u, error: e.message });
      }
    }
    return out;
  }));
  r.get('/api/history', h(() => getHistory().slice(0, 200)));
  // Resolver um link travado direto da aba Postagens: guarda na memória (a mensagem do espelho sai sozinha)
  // e acerta as ofertas do Feed que têm esse mesmo link travado
  r.post('/api/posts/resolve', h(async (req) => resolveOrig(req.body.orig, req.body.url)));

  // Postagens: o que chegou dos grupos de origem e o que aconteceu com cada mensagem
  r.get('/api/posts', h((req) => {
    const d = listPosts({ status: req.query.status, source: req.query.source, q: req.query.q, hours: req.query.hours, limit: req.query.limit });
    const names = {};
    for (const jid of new Set([...d.rows.map((x) => x.source), ...d.rows.flatMap((x) => x.targets || []), ...d.bySource.map((x) => x.source)])) {
      const g = wa.groups?.get?.(jid);
      if (g?.subject) names[jid] = g.subject;
    }
    return { ...d, names };
  }));
  r.get('/api/log', h(() => db.prepare('SELECT * FROM log ORDER BY id DESC LIMIT 100').all()));

  if (BASE) {
    app.use((req, res, next) => (req.path === BASE ? res.redirect(BASE + '/') : next()));
    app.use(BASE, r);
  } else app.use(r);
  return app;
}

function offerPage({ title, url, store, offer, base }) {
  const name = offer?.title || title || 'Oferta';
  const price = offer?.price ? brl(offer.price) : '';
  const old = offer?.old_price && offer.old_price > (offer.price || 0) ? brl(offer.old_price) : '';
  const img = offer?.image_url || null;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(name)} | Games Promo</title>
<style>body{margin:0;font-family:Poppins,system-ui,sans-serif;background:#0B1220;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;box-sizing:border-box}
.c{max-width:440px;width:100%;background:#111a2e;border:1px solid #1e2a44;border-radius:18px;padding:24px;text-align:center}
img{max-width:100%;max-height:260px;border-radius:12px;background:#fff;margin-bottom:14px}
h1{font-size:18px;line-height:1.35;margin:0 0 12px}.old{color:#8a97b0;text-decoration:line-through}.p{font-size:26px;font-weight:700;color:#22D3EE;margin:4px 0 0}
.b{display:block;margin-top:20px;background:#22D3EE;color:#0B1220;font-weight:700;padding:15px;border-radius:12px;text-decoration:none;font-size:17px}
.n{font-size:12px;color:#8a97b0;margin-top:14px}</style></head>
<body><div class="c">${img ? `<img src="${esc(img)}" alt="">` : ''}<h1>${esc(name)}</h1>
${old ? `<div class="old">${old}</div>` : ''}${price ? `<div class="p">${price}</div>` : ''}
<a class="b" href="${esc(url)}" rel="nofollow sponsored noopener">Ver oferta na ${esc(storeLabel(store))}</a>
<p class="n">Link de afiliado: podemos receber comissão, sem custo extra para você. Preço e estoque podem mudar a qualquer momento.</p></div></body></html>`;
}
