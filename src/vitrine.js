// Vitrine pública de ofertas (como o "Meu Site" do Afilimais), servida em gamespromo.com.br/vitrine.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { db, IMAGES_DIR } from './db.js';
import { getConfig } from './store.js';
import { storeLabel } from './publish.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const brl = (n) => (n == null ? '' : 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function offerLink(o, base) {
  const l = db.prepare('SELECT code FROM short_links WHERE offer_id = ? ORDER BY created_at DESC LIMIT 1').get(o.id);
  const short = (getConfig().profile.shortBase || '').replace(/\/$/, '');
  if (l && short) return `${short}/${l.code}`;
  return o.affiliate_url || null;
}

function page({ v, title, body, base }) {
  const p = v.colors?.primary || '#22D3EE';
  const s = v.colors?.secondary || '#0B1220';
  const dark = v.theme !== 'claro';
  const social = Object.entries(v.social || {}).filter(([, u]) => u);
  const tracking = v.metaPixel || v.gtag;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex, follow"><meta name="description" content="${esc(v.description)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(v.description)}">
<link rel="icon" href="https://www.gamespromo.com.br/favicon.ico">
<style>
:root{--p:${p};--s:${s};--bg:${dark ? '#0B1220' : '#F4F7FB'};--card:${dark ? '#111a2e' : '#fff'};--line:${dark ? '#1e2a44' : '#e2e8f0'};--text:${dark ? '#e6edf7' : '#0B1220'};--muted:${dark ? '#8a97b0' : '#64748b'}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:Poppins,system-ui,sans-serif}
a{color:inherit;text-decoration:none}header{background:var(--card);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:5}
.wrap{max-width:1200px;margin:0 auto;padding:0 16px}.top{display:flex;gap:16px;align-items:center;padding:14px 0}
.brand{font-weight:800;font-size:19px;display:flex;align-items:center;gap:8px}.brand span{color:var(--p)}
form.s{flex:1;max-width:520px;margin-left:auto}form.s input{width:100%;padding:11px 14px;border-radius:12px;border:1px solid var(--line);background:var(--bg);color:var(--text);font:inherit}
nav.tabs{display:flex;gap:18px;font-size:14px;padding-bottom:10px;overflow:auto}nav.tabs a{color:var(--muted);white-space:nowrap}nav.tabs a.on{color:var(--p);font-weight:700}
.cats{display:flex;gap:8px;overflow:auto;padding:14px 0}.cats a{border:1px solid var(--line);border-radius:99px;padding:6px 12px;font-size:13px;white-space:nowrap;color:var(--muted)}.cats a.on{border-color:var(--p);color:var(--p)}
h1{font-size:22px;margin:18px 0}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px;padding-bottom:40px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden;display:flex;flex-direction:column}
.img{background:#fff;height:190px;display:flex;align-items:center;justify-content:center;position:relative}.img img{max-width:100%;max-height:100%;object-fit:contain}
.off{position:absolute;top:10px;right:10px;background:var(--s);color:#fff;font-weight:800;border-radius:8px;padding:2px 8px;font-size:13px}
.b{padding:12px;display:flex;flex-direction:column;gap:4px;flex:1}.st{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.t{font-size:14px;font-weight:600;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.old{font-size:12px;color:var(--muted);text-decoration:line-through}.pr{font-size:21px;font-weight:800;color:var(--p)}
.cp{font-size:12px;border:1px dashed var(--line);border-radius:6px;padding:2px 7px;align-self:flex-start}
.go{margin:0 12px 12px;background:var(--p);color:var(--s);text-align:center;font-weight:800;padding:11px;border-radius:12px}
.empty{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:40px;text-align:center;color:var(--muted)}
footer{border-top:1px solid var(--line);padding:24px 0;color:var(--muted);font-size:13px}footer .soc{display:flex;gap:14px;flex-wrap:wrap;margin-bottom:8px}footer .soc a{color:var(--p)}
.cookie{position:fixed;bottom:12px;left:12px;right:12px;max-width:560px;margin:auto;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;font-size:13px;display:none;z-index:9}
.cookie button{background:var(--p);color:var(--s);border:0;border-radius:8px;padding:7px 12px;font-weight:700;margin-left:6px;cursor:pointer}.cookie button.n{background:transparent;color:var(--muted);border:1px solid var(--line)}
</style></head><body>
<header><div class="wrap"><div class="top"><a class="brand" href="${base}/">🎮 <div>Games <span>Promo</span></div></a>
<form class="s" action="${base}/" method="get"><input name="q" placeholder="O que você quer encontrar?" value=""></form></div>
<nav class="tabs"><a href="${base}/" class="${/ofertas|Busca|Categoria/.test(title) ? 'on' : ''}">Ofertas</a><a href="${base}/cupons" class="${/Cupons/.test(title) ? 'on' : ''}">Cupons</a><a href="${base}/lojas" class="${/Lojas/.test(title) ? 'on' : ''}">Lojas</a><a href="https://www.gamespromo.com.br/">Notícias</a><a href="https://www.gamespromo.com.br/grupos/">Grupos</a></nav></div></header>
<main class="wrap">${body}</main>
<footer><div class="wrap"><div class="soc">${social.map(([k, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc({ instagram: 'Instagram', facebook: 'Facebook', whatsapp: 'WhatsApp', telegram: 'Telegram', youtube: 'YouTube', x: 'X', twitch: 'Twitch' }[k] || k)}</a>`).join('')}</div>
Os links desta página são de afiliado: podemos receber comissão, sem custo extra para você. Preços e estoque podem mudar a qualquer momento.</div></footer>
${tracking ? `<div class="cookie" id="ck">Usamos cookies para medir as visitas e melhorar as ofertas. <button onclick="ok(1)">Aceitar</button><button class="n" onclick="ok(0)">Recusar</button></div>
<script>
function load(){${v.gtag ? `var s=document.createElement('script');s.async=1;s.src='https://www.googletagmanager.com/gtag/js?id=${esc(v.gtag)}';document.head.appendChild(s);window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','${esc(v.gtag)}');` : ''}${v.metaPixel ? `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${esc(v.metaPixel)}');fbq('track','PageView');` : ''}}
function ok(a){try{localStorage.setItem('ck',a)}catch(e){}document.getElementById('ck').style.display='none';if(a)load()}
var c=null;try{c=localStorage.getItem('ck')}catch(e){}if(c==='1')load();else if(c===null)document.getElementById('ck').style.display='block';
</script>` : ''}
</body></html>`;
}

function card(o, base) {
  const link = offerLink(o, base);
  const disc = o.discount || (o.old_price && o.price ? Math.round((1 - o.price / o.old_price) * 100) : null);
  const img = o.image_path ? `${base}/img/${encodeURIComponent(o.image_path)}` : o.image_url;
  return `<div class="card"><div class="img">${img ? `<img src="${esc(img)}" loading="lazy" alt="">` : ''}${disc ? `<span class="off">-${disc}%</span>` : ''}</div>
  <div class="b"><span class="st">${esc(storeLabel(o.store))} · ${esc(o.category || '')}</span><span class="t">${esc(o.title)}</span>
  ${o.old_price && o.old_price > o.price ? `<span class="old">${brl(o.old_price)}</span>` : ''}<span class="pr">${brl(o.price)}</span>
  ${o.coupon ? `<span class="cp">🎟️ ${esc(o.coupon)}</span>` : ''}</div>
  ${link ? `<a class="go" href="${esc(link)}" rel="nofollow sponsored noopener" target="_blank">Ver oferta</a>` : ''}</div>`;
}

export function vitrineRouter(base) {
  const r = express.Router();
  const published = "published_count > 0 AND status = 'ok' AND last_published_at > ?";

  // A página oficial de ofertas é a do site (WordPress /ofertas). A vitrine fica fora do Google e,
  // com o WordPress ligado, manda o visitante para lá.
  r.use((req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, follow');
    // /vitrine foi desativada: tudo vai para a página oficial /ofertas do site (só as fotos continuam servidas)
    const w = getConfig().wordpress || {};
    if (!req.path.startsWith('/img/')) {
      return res.redirect(301, (w.url || 'https://www.gamespromo.com.br').replace(/\/$/, '') + (w.offersPath || '/ofertas/'));
    }
    next();
  });

  r.get('/img/:file', (req, res) => {
    const f = path.basename(req.params.file);
    const ok = db.prepare(`SELECT 1 FROM offers WHERE image_path = ? AND ${published}`).get(f, Date.now() - 60 * 86400000);
    const file = path.join(IMAGES_DIR, f);
    if (!ok || !fs.existsSync(file)) return res.status(404).end();
    res.set('cache-control', 'public, max-age=604800').sendFile(file);
  });

  r.get('/', (req, res) => {
    const v = getConfig().vitrine || {};
    if (v.enabled === false) return res.status(404).send('Vitrine desligada.');
    const q = String(req.query.q || '').trim();
    const cat = String(req.query.categoria || '');
    const loja = String(req.query.loja || '');
    const where = [published];
    const args = [Date.now() - 30 * 86400000];
    if (q) { where.push('title LIKE ?'); args.push(`%${q}%`); }
    if (cat) { where.push('category = ?'); args.push(cat); }
    if (loja) { where.push('store = ?'); args.push(loja); }
    const rows = db.prepare(`SELECT * FROM offers WHERE ${where.join(' AND ')} ORDER BY last_published_at DESC LIMIT 120`).all(...args);
    const cats = v.showCategories !== false ? db.prepare(`SELECT category, COUNT(*) n FROM offers WHERE ${published} GROUP BY category ORDER BY n DESC`).all(Date.now() - 30 * 86400000) : [];
    const heading = q ? `Busca: ${q}` : cat ? cat : loja ? storeLabel(loja) : 'Últimas ofertas';
    const body = `${cats.length ? `<div class="cats"><a href="${base}/" class="${!cat ? 'on' : ''}">Todas</a>${cats.map((c) => `<a href="${base}/?categoria=${encodeURIComponent(c.category)}" class="${cat === c.category ? 'on' : ''}">${esc(c.category)}</a>`).join('')}</div>` : ''}
      <h1>${esc(heading)}</h1>${rows.length ? `<div class="grid">${rows.map((o) => card(o, base)).join('')}</div>` : `<div class="empty"><b>As próximas ofertas chegam em breve</b><p>Enquanto isso, confira os <a href="${base}/cupons" style="color:var(--p)">cupons disponíveis</a>.</p></div>`}`;
    res.type('html').send(page({ v, title: `${heading === 'Últimas ofertas' ? '' : heading + ' | '}${v.title || 'Ofertas'}`, body, base }));
  });

  r.get('/cupons', (req, res) => {
    const v = getConfig().vitrine || {};
    const rows = db.prepare('SELECT * FROM coupons WHERE active = 1 ORDER BY created_at DESC LIMIT 100').all();
    const body = `<h1>Cupons</h1>${rows.length ? `<div class="grid">${rows.map((c) => `<div class="card"><div class="b"><span class="st">${esc(storeLabel(c.store))}</span>
      <span class="t" style="font-size:20px;letter-spacing:.04em">${esc(c.code)}</span><span>${esc(c.discount || c.description || '')}</span>${c.min_value ? `<span class="st">a partir de ${esc(c.min_value)}</span>` : ''}</div>
      ${c.link ? `<a class="go" href="${esc(c.link)}" rel="nofollow sponsored noopener" target="_blank">Usar cupom</a>` : ''}</div>`).join('')}</div>` : '<div class="empty">Nenhum cupom ativo agora.</div>'}`;
    res.type('html').send(page({ v, title: `Cupons | ${v.title}`, body, base }));
  });

  r.get('/lojas', (req, res) => {
    const v = getConfig().vitrine || {};
    const rows = db.prepare(`SELECT store, COUNT(*) n FROM offers WHERE ${published} GROUP BY store ORDER BY n DESC`).all(Date.now() - 30 * 86400000);
    const body = `<h1>Lojas</h1><div class="cats" style="flex-wrap:wrap">${rows.map((s) => `<a href="${base}/?loja=${encodeURIComponent(s.store)}">${esc(storeLabel(s.store))} (${s.n})</a>`).join('') || '<div class="empty">Nenhuma oferta ainda.</div>'}</div>`;
    res.type('html').send(page({ v, title: `Lojas | ${v.title}`, body, base }));
  });
  return r;
}

export { slug };
