// Painel web e API. Login com senha; links curtos /r/ e página de oferta são públicos.
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig, saveConfig, getHistory, getOffer } from './store.js';
import { buildOffer, DEFAULT_MIRROR } from './mirror.js';
import { convertLink, awinDomains, configuredStores, STORES, detectStore, expandUrl } from './links.js';
import { db, IMAGES_DIR } from './db.js';
import { listFeed, resolveOffer, addOffer, priceHistory, productKeyFor } from './feed.js';
import { publishOffer, renderTemplate, getTemplate, enqueueText, queueSummary, storeLabel } from './publish.js';
import { listAutomations, saveAutomation, previewAutomation, DEFAULT_AUTOMATION } from './automations.js';
import { fetchProductInfo, searchShopee } from './search.js';
import { CATEGORY_NAMES } from './parse.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, '..', 'public');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const brl = (n) => (n == null ? '' : 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export function createServer({ wa }) {
  const PASSWORD = process.env.ADMIN_PASSWORD;
  if (!PASSWORD || PASSWORD.length < 8) throw new Error('Defina ADMIN_PASSWORD (mínimo 8 caracteres)');
  const SECRET = crypto.createHash('sha256').update('robo-ofertas:' + PASSWORD).digest();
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
  app.get('/r/:code', (req, res) => {
    const l = db.prepare('SELECT * FROM short_links WHERE code = ?').get(req.params.code);
    if (!l) return res.status(404).send('Link não encontrado ou expirado.');
    db.prepare('UPDATE short_links SET clicks = clicks + 1 WHERE code = ?').run(l.code);
    db.prepare('INSERT INTO clicks (code, at) VALUES (?, ?)').run(l.code, Date.now());
    res.set('cache-control', 'no-store');
    // Amazon não aceita redirecionamento automático: mostra página com botão
    if (l.store === 'amazon') {
      const o = l.offer_id ? db.prepare('SELECT * FROM offers WHERE id = ?').get(l.offer_id) : null;
      return res.type('html').send(offerPage({ title: l.title, url: l.url, store: l.store, offer: o, base: BASE }));
    }
    res.redirect(302, l.url);
  });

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
    const ok = typeof req.body.password === 'string' && req.body.password.length === PASSWORD.length &&
      crypto.timingSafeEqual(Buffer.from(req.body.password), Buffer.from(PASSWORD));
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
  r.get('/api/config', h(() => getConfig()));
  r.post('/api/config', h((req) => {
    const next = req.body;
    next.mirrors = (next.mirrors || []).map((m) => ({ ...DEFAULT_MIRROR, ...m, id: m.id || crypto.randomUUID() }));
    next.lists = (next.lists || []).map((l) => ({ ...l, id: l.id || crypto.randomUUID() }));
    return saveConfig(next);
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

  // Feed
  r.get('/api/feed', h((req) => listFeed(req.query)));
  r.get('/api/offer/:id', h((req) => {
    const o = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
    if (!o) throw new Error('oferta não encontrada');
    return { ...o, history: priceHistory(o.product_key, 365) };
  }));
  r.post('/api/offer/:id', h((req) => {
    const allowed = ['title', 'price', 'old_price', 'coupon', 'installments', 'free_shipping', 'image_url', 'discount'];
    const sets = Object.keys(req.body).filter((k) => allowed.includes(k));
    if (sets.length) db.prepare(`UPDATE offers SET ${sets.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...sets.map((k) => req.body[k]), Date.now(), req.params.id);
    return db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  }));
  // Colar o link do produto numa oferta "sem link"
  r.post('/api/offer/:id/link', h(async (req) => {
    let url = String(req.body.url || '').trim();
    if (!/^https?:\/\//.test(url)) throw new Error('cole um link começando com http');
    const cfg = getConfig();
    const awinMap = await awinDomains(cfg.credentials.awin);
    let store = detectStore(url, new Set(awinMap.keys()));
    if (!store) {
      url = await expandUrl(url);
      store = detectStore(url, new Set(awinMap.keys()));
    }
    if (!store) throw new Error('esse link não é de uma loja suportada');
    const status = configuredStores(cfg.credentials).includes(store) ? 'ok' : 'sem_afiliacao';
    db.prepare('UPDATE offers SET product_url=?, store=?, product_key=?, status=?, affiliate_url=NULL, resolve_note=?, updated_at=? WHERE id=?')
      .run(url, store, productKeyFor(store, url), status, 'link colado à mão', Date.now(), req.params.id);
    return db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  }));
  r.post('/api/offer/:id/resolve', h(async (req) => resolveOffer(Number(req.params.id))));
  r.post('/api/offer/:id/ignore', h((req) => {
    db.prepare("UPDATE offers SET status='ignorada' WHERE id=?").run(req.params.id);
    return { ok: true };
  }));

  // Publicar
  r.post('/api/publish', h(async (req) => {
    const { offerIds = [], targets = [], templateId, at, site } = req.body;
    const results = [];
    for (const id of offerIds) {
      try {
        results.push({ id, ...(await publishOffer(Number(id), { targets, templateId, at, site, origin: 'manual', textOverride: offerIds.length === 1 ? req.body.text : undefined })) });
      } catch (e) {
        results.push({ id, error: e.message });
      }
    }
    return results;
  }));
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
  r.get('/api/templates', h(() => db.prepare('SELECT * FROM templates ORDER BY is_default DESC, id').all()));
  r.post('/api/templates', h((req) => {
    const { id, name, body, store, is_default } = req.body;
    if (is_default) db.prepare('UPDATE templates SET is_default = 0').run();
    if (id) db.prepare('UPDATE templates SET name=?, body=?, store=?, is_default=? WHERE id=?').run(name, body, store || null, is_default ? 1 : 0, id);
    else db.prepare('INSERT INTO templates (name, body, store, is_default) VALUES (?, ?, ?, ?)').run(name, body, store || null, is_default ? 1 : 0);
    return db.prepare('SELECT * FROM templates ORDER BY is_default DESC, id').all();
  }));
  r.delete('/api/templates/:id', h((req) => {
    const n = db.prepare('SELECT COUNT(*) n FROM templates').get().n;
    if (n <= 1) throw new Error('precisa sobrar pelo menos um template');
    db.prepare('DELETE FROM templates WHERE id = ?').run(req.params.id);
    return { ok: true };
  }));

  // Cupons
  r.get('/api/coupons', h(() => db.prepare('SELECT * FROM coupons ORDER BY active DESC, created_at DESC LIMIT 200').all()));
  r.post('/api/coupons', h((req) => {
    const { id, store, code, description, link, active } = req.body;
    if (id) db.prepare('UPDATE coupons SET store=?, code=?, description=?, link=?, active=? WHERE id=?').run(store, code, description, link, active ? 1 : 0, id);
    else db.prepare('INSERT INTO coupons (created_at, store, code, description, link, source) VALUES (?, ?, ?, ?, ?, ?)').run(Date.now(), store, String(code).toUpperCase(), description, link, 'manual');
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
  r.get('/api/queue', h((req) => db.prepare(`SELECT q.*, o.title FROM queue q LEFT JOIN offers o ON o.id = q.offer_id
      ${req.query.status ? 'WHERE q.status = ?' : ''} ORDER BY q.id DESC LIMIT 200`).all(...(req.query.status ? [req.query.status] : []))));
  r.post('/api/queue/cancel', h((req) => {
    if (req.body.all) return { n: db.prepare("UPDATE queue SET status='cancelada' WHERE status='pendente'").run().changes };
    const ids = req.body.ids || [];
    for (const id of ids) db.prepare("UPDATE queue SET status='cancelada' WHERE id=? AND status='pendente'").run(id);
    return { n: ids.length };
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
