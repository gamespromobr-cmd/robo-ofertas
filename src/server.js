// Painel web: login com senha, configuração, QR code, histórico e testes.
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig, saveConfig, getHistory, getOffer } from './store.js';
import { buildOffer, DEFAULT_MIRROR } from './mirror.js';
import { convertLink, awinDomains, configuredStores, STORES } from './links.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, '..', 'public');

export function createServer({ wa }) {
  const PASSWORD = process.env.ADMIN_PASSWORD;
  if (!PASSWORD || PASSWORD.length < 8) throw new Error('Defina ADMIN_PASSWORD (mínimo 8 caracteres)');
  const SECRET = crypto.createHash('sha256').update('robo-ofertas:' + PASSWORD).digest();
  const BASE = (process.env.BASE_PATH || '').replace(/\/$/, '');

  const sign = (v) => v + '.' + crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
  const verify = (token) => {
    if (!token) return false;
    const i = token.lastIndexOf('.');
    const v = token.slice(0, i);
    const expected = sign(v);
    if (expected.length !== token.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(token))) return false;
    return Number(v) > Date.now();
  };
  const cookieOf = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')));

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  const r = express.Router();
  r.use(express.json({ limit: '1mb' }));
  r.use(express.urlencoded({ extended: false }));

  // ---- Página pública de oferta (modo "passa pelo site", com clique) ----
  r.get('/o/:id', (req, res) => {
    const o = getOffer(req.params.id);
    if (!o) return res.status(404).send('Oferta não encontrada ou expirada.');
    res.set('content-type', 'text/html; charset=utf-8').send(offerPage(o));
  });

  // ---- Login ----
  const attempts = new Map();
  r.post('/login', (req, res) => {
    const ip = req.ip;
    const a = attempts.get(ip) || { n: 0, at: Date.now() };
    if (Date.now() - a.at > 15 * 60000) Object.assign(a, { n: 0, at: Date.now() });
    if (a.n >= 10) return res.status(429).send('Muitas tentativas. Espere 15 minutos.');
    const ok = typeof req.body.password === 'string' && req.body.password.length === PASSWORD.length &&
      crypto.timingSafeEqual(Buffer.from(req.body.password), Buffer.from(PASSWORD));
    if (!ok) {
      a.n++;
      attempts.set(ip, a);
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

  r.get('/', (req, res) => {
    const file = verify(cookieOf(req).ro_sess) ? 'index.html' : 'login.html';
    res.sendFile(path.join(PUBLIC, file));
  });
  r.use('/static', express.static(PUBLIC, { index: false }));

  // ---- API (precisa estar logado) ----
  r.use('/api', (req, res, next) => (verify(cookieOf(req).ro_sess) ? next() : res.status(401).json({ error: 'login' })));

  r.get('/api/state', (req, res) => {
    const cfg = getConfig();
    res.json({ wa: wa.snapshot(), stores: STORES, configured: configuredStores(cfg.credentials), defaultMirror: DEFAULT_MIRROR });
  });
  r.get('/api/config', (req, res) => res.json(getConfig()));
  r.post('/api/config', (req, res) => {
    const next = req.body;
    next.mirrors = (next.mirrors || []).map((m) => ({ ...DEFAULT_MIRROR, ...m, id: m.id || crypto.randomUUID() }));
    res.json(saveConfig(next));
  });
  r.post('/api/groups/refresh', async (req, res) => {
    try {
      await wa.refreshGroups();
      res.json(wa.listGroups());
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  r.post('/api/pairing', async (req, res) => {
    try {
      res.json({ code: await wa.requestPairing(String(req.body.phone || '')) });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  r.post('/api/wa/logout', async (req, res) => {
    await wa.logout();
    res.json({ ok: true });
  });
  r.post('/api/test', async (req, res) => {
    try {
      res.json(await buildOffer(String(req.body.text || ''), req.body.mirror || {}));
    } catch (e) {
      res.json({ ok: false, reason: e.message });
    }
  });
  r.post('/api/convert', async (req, res) => {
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
    res.json(out);
  });
  r.get('/api/history', (req, res) => res.json(getHistory().slice(0, 200)));

  if (BASE) {
    app.use((req, res, next) => (req.path === BASE ? res.redirect(BASE + '/') : next()));
    app.use(BASE, r);
  } else app.use(r);
  return app;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const STORE_LABEL = { amazon: 'Amazon', mercadolivre: 'Mercado Livre', shopee: 'Shopee', aliexpress: 'AliExpress', magalu: 'Magalu', awin: 'a loja' };

function offerPage(o) {
  const lines = esc(o.text).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/~([^~\n]+)~/g, '<s>$1</s>').split('\n').join('<br>');
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Oferta | Games Promo</title>
<style>body{margin:0;font-family:Poppins,system-ui,sans-serif;background:#0B1220;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;box-sizing:border-box}
.c{max-width:460px;width:100%;background:#111a2e;border:1px solid #1e2a44;border-radius:16px;padding:24px}
.t{line-height:1.5;font-size:15px;color:#dbe4f3}.b{display:block;text-align:center;margin-top:20px;background:#22D3EE;color:#0B1220;font-weight:700;padding:14px;border-radius:12px;text-decoration:none;font-size:17px}
.n{font-size:12px;color:#8a97b0;margin-top:14px;text-align:center}</style></head>
<body><div class="c"><div class="t">${lines}</div>
<a class="b" href="${esc(o.url)}" rel="nofollow sponsored noopener">Ver oferta na ${esc(STORE_LABEL[o.store] || 'loja')}</a>
<p class="n">Link de afiliado: podemos receber comissão, sem custo extra para você. Preço e estoque podem mudar a qualquer momento.</p></div></body></html>`;
}
