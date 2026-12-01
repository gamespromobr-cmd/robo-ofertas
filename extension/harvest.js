// Garimpo: lê TODAS as ofertas da página aberta (busca, categoria, página de ofertas, Black Friday, cupons, lojas
// oficiais, carrosséis) de uma vez. Roda dentro da página (chrome.scripting.executeScript): função única, sem dependências.
//
// Como funciona (duas camadas + leitura durante a rolagem):
//  1) Cards conhecidos de cada loja (ML .poly-card, Amazon resultados de busca, Magalu product-card): o mais exato.
//  2) Qualquer link que aponte para um produto (código MLB no ML, ASIN na Amazon, /p/ na Magalu, -i. na Shopee,
//     /produto/ na KaBuM) é seguido até o "card" dele: o maior bloco em volta que só tem aquele produto. Dali saem
//     título, foto e preços, seja qual for o layout da página.
//  3) Páginas que só mostram alguns cards por vez (grade de ofertas da Amazon, carrosséis, listas que carregam ao rolar):
//     a página é rolada passo a passo e lida a cada passo, juntando tudo; no fim volta para onde você estava.
// Patrocinados do ML (link click1) ficam de fora: o link passa pelo contador de anúncios.
export async function harvestPage(opts = {}) {
  const MAX = 150;
  const maxMs = opts.maxMs || 25000;
  const host = location.hostname.toLowerCase();
  const store = /mercadoli[bv]re\.com/.test(host) ? 'mercadolivre' : /amazon\.com\.br$/.test(host) ? 'amazon'
    : /(magazineluiza|magazinevoce)\.com\.br$/.test(host) ? 'magalu' : /shopee\.com\.br$/.test(host) ? 'shopee' : /kabum\.com\.br$/.test(host) ? 'kabum' : null;
  if (!store) return { store: null, page: location.href, items: [] };

  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const brl = (s) => {
    const str = String(s || '').replace(/\s/g, '');
    const m = str.match(/R\$(\d[\d.]*)(?:,(\d{1,2}))?/) || str.match(/^(\d[\d.]*)(?:,(\d{2}))?$/);
    if (!m) return null;
    const v = Number(m[1].replace(/\./g, '')) + Number((m[2] || '0').padEnd(2, '0')) / 100;
    return v > 0 ? v : null;
  };
  // Valor do ML: os dígitos visíveis primeiro (o texto de acessibilidade muda de idioma)
  const mlMoney = (el) => {
    if (!el) return null;
    const f = text(el.querySelector('.andes-money-amount__fraction')).replace(/\D/g, '');
    if (f) return Number(f) + Number(text(el.querySelector('.andes-money-amount__cents')).replace(/\D/g, '') || 0) / 100;
    const label = el.getAttribute('aria-label') || '';
    const nums = label.match(/\d[\d.,]*/g);
    return nums ? Number(nums[0].replace(/\D/g, '')) + (nums[1] && /cent/i.test(label) ? Number(nums[1].replace(/\D/g, '')) / 100 : 0) : null;
  };
  const imgOf = (img) => {
    if (!img) return '';
    const src = img.currentSrc || img.getAttribute('data-src') || img.getAttribute('src') || '';
    if (/^https:\/\//.test(src)) return src;
    const set = (img.getAttribute('data-srcset') || img.getAttribute('srcset') || '').trim().split(/\s+/)[0];
    return /^https:\/\//.test(set) ? set : '';
  };
  const bigImg = (u) => {
    if (!u) return '';
    if (/media-amazon\.com\/images\/I\//.test(u)) return u.replace(/\._[^/]*?\.(jpe?g|png|webp)$/i, '.$1').replace(/\.(jpe?g|png|webp)$/i, '._AC_SL1000_.$1');
    if (/a-static\.mlcdn\.com\.br\//.test(u)) return u.replace(/\/\d+x\d+\//, '/1500x1500/');
    if (/mlstatic\.com\//.test(u)) return u.replace(/\/D_(?:Q_)?N?Q?_?NP_(?:2X_)?/, '/D_NQ_NP_2X_').replace(/-[A-Z]\.(webp|jpg)$/i, '-F.$1'); // 1024 px
    return u;
  };
  const clean = (raw) => { try { const u = new URL(raw, location.href); return `${u.protocol}//${u.hostname}${u.pathname}`; } catch { return null; } };

  // Código do produto de um link (ou null se não for produto desta loja)
  const keyOf = (raw) => {
    if (!raw) return null;
    let u;
    try { u = new URL(raw, location.href); } catch { return null; }
    const h = u.hostname;
    if (store === 'mercadolivre') {
      if (/click1\.mercadolivre/.test(h) || !/mercadoli[bv]re\.com/.test(h) || /\/noindex\//.test(u.pathname)) return null;
      const m = u.pathname.match(/\/(?:p|up)\/(MLBU?\d+)/i) || u.pathname.match(/^\/(MLB)-?(\d{6,})(?=[-_/]|$)/i);
      return m ? (m[2] ? `MLB${m[2]}` : m[1].toUpperCase()) : null;
    }
    if (store === 'amazon') {
      if (!/amazon\.com\.br$/.test(h)) return null;
      const m = u.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?=[/?#]|$)/);
      return m ? m[1] : null;
    }
    if (store === 'magalu') { const m = u.pathname.match(/\/p\/([a-z0-9]{6,})\//i); return m && /(magazineluiza|magazinevoce)/.test(h) ? m[1] : null; }
    if (store === 'shopee') { const m = u.pathname.match(/-i\.(\d+)\.(\d+)/); return m ? `${m[1]}.${m[2]}` : null; }
    if (store === 'kabum') { const m = u.pathname.match(/\/produto\/(\d+)/); return m ? m[1] : null; }
    return null;
  };
  const urlOf = (key, raw) => {
    if (store === 'amazon') return `https://www.amazon.com.br/dp/${key}`;
    if (store === 'magalu') {
      // Magazine Você: tira o pedaço da loja, o robô põe o seu link na hora de converter
      try { const u = new URL(raw, location.href); const parts = u.pathname.split('/').filter(Boolean); if (/magazinevoce/.test(u.hostname)) parts.shift(); return `https://www.magazineluiza.com.br/${parts.join('/')}/`; } catch { return null; }
    }
    return clean(raw);
  };

  const found = new Map();
  const add = (key, it) => {
    if (!key || !it.url || !it.title || it.price == null) return;
    if (it.oldPrice && it.oldPrice <= it.price) it.oldPrice = null;
    const had = found.get(key);
    if (had) { // já visto (às vezes num carrossel com menos dados): completa o que faltava
      if (!had.image && it.image) had.image = bigImg(it.image);
      if (!had.oldPrice && it.oldPrice && it.oldPrice > had.price) had.oldPrice = it.oldPrice;
      if (!had.installments && it.installments) had.installments = it.installments;
      return;
    }
    if (found.size < MAX) found.set(key, { store, ...it, image: bigImg(it.image) });
  };

  const isSide = (el, card) => { // parcela, preço por unidade ou riscado: nunca é o preço atual
    for (let n = el; n && n !== card.parentElement; n = n.parentElement) {
      const cls = typeof n.className === 'string' ? n.className : '';
      if (n.tagName === 'S' || n.tagName === 'DEL' || /installment|parcel|previous|a-text-price|price-per-unit|perUnit|original/i.test(cls)) return true;
    }
    return false;
  };
  const isOld = (el, card) => {
    for (let n = el; n && n !== card.parentElement; n = n.parentElement) {
      const cls = typeof n.className === 'string' ? n.className : '';
      if (n.tagName === 'S' || n.tagName === 'DEL' || /previous|a-text-price|original|oldPrice/i.test(cls)) return true;
    }
    return false;
  };
  const amazonPrice = (p) => {
    const hidden = text(p.querySelector('.a-offscreen'));
    if (/\d/.test(hidden)) return brl(hidden);
    const whole = text(p.querySelector('.a-price-whole')).replace(/\D/g, '');
    return whole ? Number(whole) + Number(text(p.querySelector('.a-price-fraction')).replace(/\D/g, '').slice(0, 2) || 0) / 100 : null;
  };
  const pricesOf = (card) => {
    let price = null;
    let old = null;
    const pool = store === 'mercadolivre' ? [...card.querySelectorAll('.andes-money-amount')].map((e) => [e, mlMoney(e)])
      : store === 'amazon' ? [...card.querySelectorAll('.a-price')].map((e) => [e, amazonPrice(e)]) : [];
    for (const [e, v] of pool) {
      if (v == null) continue;
      if (isOld(e, card)) { if (old == null) old = v; } else if (price == null && !isSide(e, card)) price = v;
    }
    if (price == null) {
      // Qualquer outro layout: o primeiro "R$ 99,90" do card que não seja parcela, por unidade ou riscado
      for (const el of card.querySelectorAll('span, p, div, b, strong, h3, h4')) {
        if (el.children.length > 2) continue;
        const t = text(el);
        if (!/^(?:[^\d]{0,30}:?\s*)?R\$\s?\d[\d.]*(?:,\d{1,2})?$/.test(t)) continue;
        if (isOld(el, card)) { if (old == null) old = brl(t); continue; }
        if (isSide(el, card) || /\d\s*x\s*(de)?\s*$/i.test((text(el.parentElement).split(t)[0] || '').slice(-12))) continue;
        price = brl(t);
        break;
      }
    }
    return { price, old };
  };
  const BADGE = /^(?:\d+\s*%\s*off\s*)?(?:oferta|promo|black|cupom|mais vendido|lançamento|frete|patrocinado|escolha|novo|full|ver mais|\d+\s*%)/i;
  const NOT_NAME = /^(saiba mais|ver mais|ver ofertas?|ver detalhes|comprar|compre agora|adicionar( ao carrinho)?|patrocinado|anúncio)$|R\$\s?\d|avalia[çc]|estrelas|^\d,\d de 5$|^\+?\d+ vendidos?$|^\d[\d.,]*$/i;
  const goodTitle = (t) => t && t.length >= 6 && t.length <= 300 && !NOT_NAME.test(t) && !(BADGE.test(t) && t.length < 40);
  const titleOf = (card, anchors) => [
    ...[...card.querySelectorAll('.poly-component__title, .a-truncate-full, [data-testid="product-title"], [data-testid="product-card-title"], [class*="nameCard" i], h2, h3')].map(text),
    ...[...card.querySelectorAll('img[alt]')].map((i) => i.getAttribute('alt')),
    ...anchors.map((a) => a.getAttribute('title') || a.getAttribute('aria-label') || ''),
    ...[...card.querySelectorAll('[class*="title" i], [class*="name" i]')].map(text),
    ...anchors.map(text),
  ].map((t) => String(t || '').replace(/\s+/g, ' ').trim()).find(goodTitle) || '';
  const extras = (card) => {
    const t = card.innerText || '';
    const inst = (t.match(/(?:em\s+até\s+)?(\d{1,2})\s*x\s*(?:de\s*)?R\$\s?[\d.,]+(?:\s*sem juros)?/i) || [])[0] || '';
    return { installments: /sem juros/i.test(inst) ? inst : '', pix: /no pix/i.test(t), freeShipping: /frete gr[aá]tis|chegar[aá] gr[aá]tis/i.test(t) };
  };

  const OUTSIDE = 'header, nav, #navbar, [id^="nav-flyout"], #ewc-content, #rhf, [id^="rhf-"], .nav-header, footer';

  const read = () => {
    // Camada 1: cards conhecidos
    if (store === 'mercadolivre') {
      for (const c of document.querySelectorAll('.poly-card')) {
        const a = c.querySelector('a.poly-component__title') || c.querySelector('a[href]');
        const raw = a?.getAttribute('href') || '';
        const key = keyOf(raw);
        if (!key) continue;
        add(key, { url: clean(raw), title: text(c.querySelector('.poly-component__title')), image: imgOf(c.querySelector('img')),
          price: mlMoney(c.querySelector('.poly-price__current .andes-money-amount')), oldPrice: mlMoney(c.querySelector('.andes-money-amount--previous')), ...extras(c) });
      }
    } else if (store === 'amazon') {
      for (const c of document.querySelectorAll('[data-component-type="s-search-result"][data-asin]')) {
        const asin = (c.getAttribute('data-asin') || '').toUpperCase();
        if (!/^[A-Z0-9]{10}$/.test(asin)) continue;
        add(asin, { url: `https://www.amazon.com.br/dp/${asin}`, title: text(c.querySelector('a h2') || c.querySelector('h2')), image: imgOf(c.querySelector('img.s-image')),
          price: brl(text(c.querySelector('.a-price:not(.a-text-price) .a-offscreen'))), oldPrice: brl(text(c.querySelector('.a-price.a-text-price .a-offscreen'))), ...extras(c) });
      }
    } else if (store === 'magalu') {
      for (const c of document.querySelectorAll('[data-testid="product-card-container"]')) {
        const a = c.tagName === 'A' ? c : c.querySelector('[data-testid="product-card-link"], a[href*="/p/"]');
        const raw = a?.getAttribute('href') || '';
        const key = keyOf(raw);
        if (!key) continue;
        add(key, { url: urlOf(key, raw), title: text(c.querySelector('[data-testid="product-title"], [data-testid="product-card-title"]')),
          image: imgOf(c.querySelector('img[data-testid="image"]') || c.querySelector('img')),
          price: brl(text(c.querySelector('[data-testid="price-value"], [data-testid="product-card-price-final"]'))),
          oldPrice: brl(text(c.querySelector('[data-testid="price-original"]'))), ...extras(c) });
      }
    }
    // Camada 2: qualquer link de produto, lido no card em volta dele
    const links = [];
    for (const a of document.querySelectorAll('a[href]')) {
      if (a.closest(OUTSIDE)) continue;
      const key = keyOf(a.getAttribute('href'));
      if (key) links.push([a, key]);
    }
    const DEPTH = 14;
    const keysAt = new Map();
    for (const [a, key] of links) {
      for (let el = a, i = 0; i < DEPTH && el && el !== document.body; i++, el = el.parentElement) {
        let s = keysAt.get(el);
        if (!s) keysAt.set(el, (s = new Set()));
        s.add(key);
      }
    }
    const byKey = new Map();
    for (const [a, key] of links) { if (!byKey.has(key)) byKey.set(key, []); byKey.get(key).push(a); }
    for (const [key, anchors] of byKey) {
      if (found.has(key) && found.get(key).image) continue;
      let card = anchors[0];
      for (let el = card.parentElement, i = 1; i < DEPTH && el && el !== document.body; i++, el = el.parentElement) {
        if ((keysAt.get(el)?.size || 0) > 1) break;
        card = el;
      }
      const { price, old } = pricesOf(card);
      if (price == null) continue; // link solto sem preço (menu, visto recentemente) não é oferta
      add(key, { url: urlOf(key, anchors[0].getAttribute('href')), title: titleOf(card, anchors), image: [...card.querySelectorAll('img')].map(imgOf).find(Boolean) || '', price, oldPrice: old, ...extras(card) });
    }
  };

  // Lê, rola um pouco, lê de novo... até o fim da página (ou 15 s), e volta para onde você estava
  const startY = window.scrollY;
  read();
  const t0 = Date.now();
  let y = startY;
  let stuck = 0;
  while (found.size < MAX && Date.now() - t0 < maxMs) {
    y += Math.round(window.innerHeight * 0.85);
    window.scrollTo(0, y);
    await new Promise((r) => setTimeout(r, 350));
    const before = found.size;
    read();
    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4) {
      stuck = found.size === before ? stuck + 1 : 0; // no fim: espera carregar mais; para se nada novo vier
      if (stuck >= 3) break;
      y = window.scrollY;
    }
  }
  window.scrollTo(0, startY);
  const items = [...found.values()].map((i) => ({ ...i, discount: i.oldPrice ? Math.round((1 - i.price / i.oldPrice) * 100) : null }));
  return { store, page: location.href, title: document.title, items };
}
