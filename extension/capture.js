// Lê a oferta da página aberta (Amazon, Mercado Livre, Shopee e outras): título, preço, preço antigo, foto e endereço.
// Roda dentro da página (chrome.scripting). Precisa ser uma função "solta", sem depender de nada de fora.
export function readOfferFromPage() {
  const q = (s) => document.querySelector(s);
  const txt = (s) => (q(s)?.textContent || '').replace(/\s+/g, ' ').trim();
  const meta = (p) => q(`meta[property="${p}"]`)?.content || q(`meta[name="${p}"]`)?.content || '';
  const num = (v) => {
    if (v == null) return null;
    if (typeof v === 'number') return v;
    if (/^\s*\d+(\.\d+)?\s*$/.test(String(v))) return Number(v); // "219.97" (formato de máquina)
    const m = String(v).replace(/\s/g, '').match(/(\d{1,3}(\.\d{3})*|\d+)(,\d{1,2})?/);
    if (!m) return null;
    const n = Number(m[0].replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const host = location.hostname;
  let title = '', price = null, oldPrice = null, image = '';
  // Dados estruturados (vale para várias lojas)
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const arr = [].concat(JSON.parse(s.textContent));
      for (const d of arr.flatMap((x) => x['@graph'] || [x])) {
        if (!/Product/i.test(String(d['@type']))) continue;
        title = title || d.name;
        image = image || [].concat(d.image || [])[0] || '';
        const of = [].concat(d.offers || [])[0] || {};
        price = price || num(of.price ?? of.lowPrice);
      }
    } catch { /* json inválido */ }
  }
  if (/amazon\./.test(host)) {
    title = txt('#productTitle') || title;
    price = num(txt('.priceToPay .a-offscreen') || txt('#corePrice_feature_div .a-offscreen') || txt('#corePriceDisplay_desktop_feature_div .a-price .a-offscreen')) || price;
    oldPrice = num(txt('.basisPrice .a-offscreen') || txt('#corePriceDisplay_desktop_feature_div .a-text-price .a-offscreen'));
    const im = q('#landingImage') || q('#imgBlkFront');
    image = im?.getAttribute('data-old-hires') || im?.src || image;
  } else if (/mercadoliv?re|mercadolibre/.test(host)) {
    title = txt('h1.ui-pdp-title') || title;
    price = num(q('meta[itemprop="price"]')?.content) || price;
    const prev = q('s.andes-money-amount--previous');
    if (prev) oldPrice = num((prev.querySelector('.andes-money-amount__fraction')?.textContent || '') + ',' + (prev.querySelector('.andes-money-amount__cents')?.textContent || '00'));
    image = q('figure.ui-pdp-gallery__figure img')?.getAttribute('data-zoom') || meta('og:image') || image;
  } else if (/shopee\./.test(host)) {
    title = meta('og:title').replace(/\s*\|\s*Shopee.*$/i, '') || title;
    const cands = [...document.querySelectorAll('div,span')].filter((e) => e.children.length === 0 && /^R\$\s?\d/.test(e.textContent.trim())).slice(0, 4).map((e) => num(e.textContent));
    price = price || cands[0] || null;
    if (cands[1] && cands[1] > price) oldPrice = cands[1];
  }
  title = title || meta('og:title') || document.title;
  image = image || meta('og:image');
  price = price || num(meta('product:price:amount'));
  // Parcelas e PIX: primeiro na área do preço de cada loja, depois no começo da página
  const area = [
    '#corePrice_feature_div', '#corePriceDisplay_desktop_feature_div', '#installmentCalculator_feature_div', '#best-offer-string-cc', '#apex_desktop',
    '.ui-pdp-price', '.ui-pdp-price__subtitles', '.ui-pdp-payment', '#pricing_price_subtitle',
  ].map((s) => txt(s)).join(' ');
  const body = (document.body?.innerText || '').slice(0, 20000).replace(/\s+/g, ' ');
  const instRe = /(?:em\s+até|até|em)\s*(\d{1,2})\s*x\s*(?:de\s*)?(R\$\s?[\d.]+(?:,\d{2})?)\s*(sem juros|s\/\s?juros|com juros)?/i;
  const im = area.match(instRe) || body.match(instRe);
  let installments = '';
  if (im && Number(im[1]) > 1) installments = `em até ${Number(im[1])}x de ${im[2].replace(/R\$\s?/, 'R$ ')}${im[3] ? (/com/i.test(im[3]) ? ' com juros' : ' sem juros') : ''}`;
  const pixRe = /R\$\s?[\d.,]+\s*(?:à vista\s*)?(?:no|via|pelo|com)\s*pix\b/i;
  const pix = pixRe.test(area) || pixRe.test(body.slice(0, 6000));
  return { url: location.href, title: String(title || '').trim().slice(0, 300), price, oldPrice: oldPrice && price && oldPrice > price ? oldPrice : null, image, installments, pix };
}
