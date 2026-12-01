// Garimpo: lê TODAS as ofertas da página aberta (lista, busca, página de ofertas, vitrine) de uma vez.
// Roda dentro da página (chrome.scripting.executeScript), por isso é uma função só, sem dependências.
// Lojas: Mercado Livre, Amazon, Magalu, Shopee e KaBuM (e um leitor genérico para o resto).
export async function harvestPage() {
  const host = location.hostname;
  const store = /mercadoli[bv]re/.test(host) ? 'mercadolivre' : /amazon\./.test(host) ? 'amazon' : /magazineluiza|magazinevoce/.test(host) ? 'magalu'
    : /shopee/.test(host) ? 'shopee' : /kabum/.test(host) ? 'kabum' : null;

  // Rola a página rapidinho para carregar as fotos e os cards que só aparecem ao rolar (até ~3 s)
  const startY = window.scrollY;
  const step = Math.max(600, window.innerHeight);
  for (let i = 0, last = -1; i < 14 && document.documentElement.scrollHeight !== last; i++) {
    last = document.documentElement.scrollHeight;
    window.scrollBy(0, step * 1.5);
    await new Promise((r) => setTimeout(r, 180));
  }
  window.scrollTo(0, startY);
  await new Promise((r) => setTimeout(r, 250));

  const money = (t) => {
    const m = String(t || '').replace(/\s/g, ' ').match(/R\$\s?([\d.]+(?:,\d{1,2})?)/);
    if (!m) return null;
    const n = Number(m[1].replace(/\./g, '').replace(',', '.'));
    return n > 0 ? n : null;
  };
  const txt = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  const img = (el) => {
    const i = el?.querySelector('img');
    if (!i) return '';
    return i.currentSrc || i.src || i.dataset.src || (i.getAttribute('srcset') || '').split(' ')[0] || '';
  };
  const items = [];
  const seen = new Set();
  const push = (it) => {
    if (!it.url || !it.title || seen.has(it.url)) return;
    seen.add(it.url);
    if (it.oldPrice && it.price && it.oldPrice <= it.price) it.oldPrice = null;
    items.push(it);
  };

  if (store === 'mercadolivre') {
    for (const c of document.querySelectorAll('.poly-card, .ui-search-result__wrapper, .andes-card.promotion-item')) {
      const a = c.querySelector('a.poly-component__title, a.ui-search-link, a.promotion-item__link-container, a[href*="mercadolivre.com.br"]');
      if (!a || /click1\.mercadolivre|mclics/.test(a.href)) continue; // patrocinado (passaria pelo contador de anúncios)
      const cur = c.querySelector('.poly-price__current .andes-money-amount, .andes-money-amount:not(.andes-money-amount--previous)');
      const frac = (el) => {
        if (!el) return null;
        const f = txt(el.querySelector('.andes-money-amount__fraction')).replace(/\./g, '');
        const ct = txt(el.querySelector('.andes-money-amount__cents')) || '00';
        return f ? Number(`${f}.${ct}`) : null;
      };
      const inst = txt(c.querySelector('.poly-price__installments, .ui-search-installments'));
      push({
        store, url: a.href.split('#')[0].replace(/[?&](tracking_id|sid|wid|position|search_layout|type|c_id|c_uid|c_tracking_id|is_advertising|ad_domain|ad_position|ad_click_id)=[^&]*/g, ''),
        title: txt(c.querySelector('.poly-component__title, .ui-search-item__title, .promotion-item__title')) || txt(a),
        price: frac(cur), oldPrice: frac(c.querySelector('s.andes-money-amount, .andes-money-amount--previous')),
        image: img(c), installments: /sem juros/i.test(inst) ? inst.replace(/cart[aã]o.*$/i, '').trim() : '',
        freeShipping: /frete gr[aá]tis|chegar[aá] gr[aá]tis/i.test(txt(c)),
      });
    }
  } else if (store === 'amazon') {
    const asinRe = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})/;
    const boxes = new Map();
    // Busca e listas: cards com data-asin. Ofertas do dia e vitrines: qualquer link /dp/ASIN e o card em volta
    for (const c of document.querySelectorAll('[data-asin]')) if (/^[A-Z0-9]{10}$/.test(c.dataset.asin)) boxes.set(c.dataset.asin, c);
    for (const a of document.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"]')) {
      const m = a.href.match(asinRe);
      if (!m || boxes.has(m[1])) continue;
      let el = a;
      for (let i = 0; i < 6 && el.parentElement; i++) { el = el.parentElement; if (/R\$\s?\d/.test(el.textContent) && el.querySelector('img')) break; }
      boxes.set(m[1], el);
    }
    for (const [asin, c] of boxes) {
      if (c.querySelector('.puis-sponsored-label-text') && !/R\$/.test(c.textContent)) continue;
      const price = money(txt(c.querySelector('.a-price:not(.a-text-price) .a-offscreen'))) || money(txt(c.querySelector('[class*="price" i]'))) || money(c.textContent);
      const old = money(txt(c.querySelector('.a-price.a-text-price .a-offscreen, .a-text-price .a-offscreen'))) || money((c.textContent.match(/(De|Preço anterior|Era)\s*:?\s*R\$\s?[\d.,]+/i) || [])[0]);
      const title = txt(c.querySelector('h2, [class*="title" i], .a-truncate-full')) || c.querySelector('img')?.alt || '';
      // Foto grande: tira o sufixo de tamanho do endereço da Amazon (…/images/I/81abc._AC_SF320_.jpg → ._AC_SL1000_.jpg)
      let image = img(c);
      if (/media-amazon\.com\/images\/I\//.test(image)) image = image.replace(/\._[^/]+$/, '') .replace(/(\.[a-z]+)?$/i, '') + '._AC_SL1000_.jpg';
      if (!price) continue;
      push({ store, url: `https://www.amazon.com.br/dp/${asin}`, title: title.slice(0, 250), price, oldPrice: old, image, freeShipping: /frete gr[aá]tis/i.test(txt(c)) });
    }
  } else if (store === 'magalu') {
    for (const a of document.querySelectorAll('a[data-testid="product-card-container"], a[href*="/p/"]')) {
      if (!a.querySelector('[data-testid="product-card-title"], h2, h3')) continue;
      const t = a.innerText || '';
      const final = money(txt(a.querySelector('[data-testid="price-value"], [data-testid="product-card-price-final"]'))) || money(t);
      const old = money(txt(a.querySelector('[data-testid="price-original"], [data-testid="product-card-price-original"]')));
      const inst = (t.match(/(?:ou\s+)?R\$\s?[\d.,]+\s+em\s+(\d{1,2})x\s+de\s+R\$\s?[\d.,]+(\s+sem juros)?/i) || [])[0] || '';
      let image = img(a);
      image = image.replace(/(a-static\.mlcdn\.com\.br\/)\d+x\d+\//, '$11500x1500/');
      push({
        store, url: a.href.split('?')[0], title: txt(a.querySelector('[data-testid="product-card-title"], h2, h3')),
        price: final, oldPrice: old, image, pix: /no pix/i.test(t), installments: inst.replace(/^ou\s+/i, ''),
      });
    }
  } else if (store === 'shopee') {
    for (const a of document.querySelectorAll('a[href*="-i."], a[data-sqe="link"]')) {
      const t = a.innerText || '';
      const price = money(t.replace(/R\$\s*\n?\s*/g, 'R$ '));
      if (!price) continue;
      push({ store, url: a.href.split('?')[0], title: txt(a.querySelector('[data-sqe="name"], div[class*="line-clamp"]')) || (a.querySelector('img')?.alt || ''), price, image: img(a) });
    }
  } else if (store === 'kabum') {
    for (const a of document.querySelectorAll('a[href*="/produto/"]')) {
      const card = a.closest('article, div[class*="productCard"]') || a;
      const t = card.innerText || '';
      const price = money(txt(card.querySelector('[class*="priceCard" i], [class*="finalPrice" i]'))) || money(t);
      if (!price) continue;
      push({ store, url: a.href.split('?')[0], title: txt(card.querySelector('[class*="nameCard" i], h3, h2, span[class*="name" i]')) || (card.querySelector('img')?.alt || ''), price,
        oldPrice: money(txt(card.querySelector('[class*="oldPrice" i]'))), image: img(card), pix: /[àa] vista|no pix/i.test(t) });
    }
  }

  // Leitor genérico: dados estruturados da página (ItemList / Product)
  if (!items.length) {
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(s.textContent);
        const list = [].concat(data).flatMap((d) => (d['@type'] === 'ItemList' ? (d.itemListElement || []).map((x) => x.item || x) : [d]));
        for (const p of list) {
          if (!p || !/Product/i.test(p['@type'] || '')) continue;
          const off = [].concat(p.offers || [])[0] || {};
          push({ store, url: p.url || off.url || location.href, title: p.name, price: Number(off.price || off.lowPrice) || null, image: [].concat(p.image || [])[0] || '' });
        }
      } catch { /* ignora */ }
    }
  }

  return { store, page: location.href, title: document.title, items: items.filter((i) => i.title && i.url).slice(0, 120) };
}
