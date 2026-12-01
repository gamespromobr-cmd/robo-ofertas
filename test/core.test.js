import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'robo-test-'));

const text = await import('../src/text.js');
const links = await import('../src/links.js');
const { buildOffer } = await import('../src/mirror.js');

test('extrai links com e sem http', () => {
  const t = 'Oferta! 👉 https://meli.la/2xYz9 e também amzn.to/3abc, grupo: chat.whatsapp.com/ABC123';
  const urls = text.extractUrls(t).map((u) => u.url);
  assert.deepEqual(urls, ['https://meli.la/2xYz9', 'https://amzn.to/3abc', 'https://chat.whatsapp.com/ABC123']);
});

test('palavra bloqueada: inteira, sem acento e maiúscula', () => {
  assert.equal(text.hasBlockedWord('Capacete gamer', 'capa'), null);
  assert.equal(text.hasBlockedWord('CAPA de celular', 'capa'), 'capa');
  assert.equal(text.hasBlockedWord('Promoção relâmpago', 'promocao relampago'), 'promocao relampago');
});

test('lê preço e desconto', () => {
  assert.deepEqual(text.parsePrice('De R$ 100 por R$ 70'), { price: 70, oldPrice: 100, discount: 30 });
  const p = text.parsePrice('*Mouse Logitech*\n~R$ 1.499,90~\n💰 R$ 1.199,90 no PIX');
  assert.equal(p.price, 1199.9);
  assert.equal(text.parsePrice('Headset 35% OFF R$ 199').discount, 35);
  assert.equal(text.passesPriceFilter('R$ 50', { minPrice: 100 }).ok, false);
  assert.equal(text.passesPriceFilter('De R$ 100 por R$ 70', { minDiscount: 20 }).ok, true);
});

test('troca/remove @ sem mexer em e-mail', () => {
  const t = 'Siga @ofertasdozé e mande email para a@b.com';
  assert.equal(text.handleMentions(t, 'remove'), 'Siga  e mande email para a@b.com');
  assert.equal(text.handleMentions(t, 'replace', '@gamespromobr'), 'Siga @gamespromobr e mande email para a@b.com');
});

test('detecta lojas', () => {
  assert.equal(links.detectStore('https://www.mercadolivre.com.br/p/MLB123'), 'mercadolivre');
  assert.equal(links.detectStore('https://produto.mercadolivre.com.br/MLB-123-x'), 'mercadolivre');
  assert.equal(links.detectStore('https://www.amazon.com.br/dp/B0ABCDEFGH'), 'amazon');
  assert.equal(links.detectStore('https://shopee.com.br/x-i.1.2'), 'shopee');
  assert.equal(links.detectStore('https://www.kabum.com.br/produto/1', new Set(['kabum.com.br'])), 'awin');
  assert.equal(links.detectStore('https://www.kabum.com.br/produto/1'), null);
  assert.equal(links.detectStore('https://evil-amazon.com.br.fake.com/dp/B0ABCDEFGH'), null);
});

test('Amazon: troca a tag pelo ASIN', () => {
  const r = links.convertAmazon('https://www.amazon.com.br/Console-PS5/dp/B0CL5KNB9M/ref=sr_1_1?tag=outro-20&th=1', { tag: 'gamespromob06-20' });
  assert.equal(r.url, 'https://www.amazon.com.br/dp/B0CL5KNB9M?tag=gamespromob06-20');
});

test('Magalu: vira link da sua loja', async () => {
  const r = await links.convertMagalu('https://www.magazinevoce.com.br/magazineoutro/console/p/237184000/ga/cnps/', { store: 'gamespromo' });
  assert.equal(r.url, 'https://www.magazinevoce.com.br/magazinegamespromo/console/p/237184000/ga/cnps/');
});

test('ID de produto ML / Shopee / AliExpress', () => {
  assert.equal(links.mlItemId('https://produto.mercadolivre.com.br/MLB-3456789012-controle'), 'MLB3456789012');
  assert.equal(links.cleanMlUrl('https://www.mercadolivre.com.br/p/MLB123?matt_tool=999&forceInApp=true'), 'https://www.mercadolivre.com.br/p/MLB123');
  assert.equal(links.shopeeIds('https://shopee.com.br/Fone-i.123456.987654321?sp_atk=x'), '123456.987654321');
  assert.equal(links.aliexpressId('https://pt.aliexpress.com/item/1005006.html?spm=1'), '1005006');
});

test('Awin: destino do awin1 sem abrir a página', async () => {
  const u = await links.expandUrl('https://www.awin1.com/cread.php?awinmid=17729&awinaffid=1&ued=https%3A%2F%2Fwww.kabum.com.br%2Fproduto%2F1');
  assert.equal(u, 'https://www.kabum.com.br/produto/1');
  const map = links.parseAwinOverrides('kabum.com.br=17729\nwww.nike.com.br = 1234\nlixo');
  assert.equal(map.get('kabum.com.br'), 17729);
  assert.equal(map.get('nike.com.br'), 1234);
});

// ---- Pipeline completo com a internet simulada ----
function mockFetch(routes) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    for (const [pattern, handler] of routes) if (String(url).includes(pattern)) return handler(url, opts);
    throw new Error('rede bloqueada no teste: ' + url);
  };
  return () => (globalThis.fetch = original);
}
const redirect = (to) => new Response(null, { status: 301, headers: { location: to } });
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });

const cfg = {
  credentials: {
    amazon: { tag: 'gamespromob06-20' },
    mercadolivre: { cookie: 'ssid=abc; _csrf=TOKEN1', tag: 'gp' },
    shopee: { appId: '1', secret: 's' },
    aliexpress: {},
    awin: { publisherId: '', token: '', overrides: '' },
    magalu: { store: '' },
  },
  profile: { instagram: '@gamespromobr', site: 'https://www.gamespromo.com.br/grupos/', offerPageBase: '' },
  sending: {},
};

test('espelhamento: troca ML e Amazon, remove @, grupo e site, põe rodapé', async () => {
  let mlBody, mlHeaders;
  const restore = mockFetch([
    ['meli.la/abc', () => redirect('https://www.mercadolivre.com.br/sec/xyz')],
    ['mercadolivre.com.br/sec/xyz', () => redirect('https://produto.mercadolivre.com.br/MLB-1111111-headset?matt_tool=1')],
    ['stripe/user/links', (u, o) => { mlBody = JSON.parse(o.body); mlHeaders = o.headers; return json({ short_url: 'https://meli.la/MEU1' }); }],
    ['produto.mercadolivre.com.br/MLB-1111111-headset', () => new Response('<script>{"csrfToken":"TOKEN2"}</script>', { status: 200 })],
    ['amzn.to/xyz', () => redirect('https://www.amazon.com.br/dp/B0CL5KNB9M?tag=outro-20')],
  ]);
  try {
    const msg = '🔥 *Headset HyperX* \nDe R$ 400 por R$ 250\n👉 https://meli.la/abc\nAmazon: https://amzn.to/xyz\nSiga @outroperfil\nEntre: https://chat.whatsapp.com/XYZ\nSite: https://ofertasdooutro.com/';
    const r = await buildOffer(msg, { stores: ['mercadolivre', 'amazon'], mentions: 'remove', sites: 'remove', footer: '🎮 gamespromo.com.br' }, cfg);
    assert.equal(r.ok, true, r.reason);
    assert.match(r.text, /https:\/\/meli\.la\/MEU1/);
    assert.match(r.text, /https:\/\/www\.amazon\.com\.br\/dp\/B0CL5KNB9M\?tag=gamespromob06-20/);
    assert.doesNotMatch(r.text, /outroperfil|chat\.whatsapp|ofertasdooutro|outro-20|meli\.la\/abc/);
    assert.ok(r.text.endsWith('🎮 gamespromo.com.br'));
    assert.deepEqual(mlBody, { url: 'https://produto.mercadolivre.com.br/MLB-1111111-headset', tag: 'gp' });
    assert.equal(mlHeaders['x-csrf-token'], 'TOKEN2');
    assert.deepEqual(r.productKeys.sort(), ['amazon:B0CL5KNB9M', 'ml:MLB1111111']);
  } finally {
    restore();
  }
});

test('espelhamento: se a conversão falhar, não posta (nunca sai link alheio)', async () => {
  const restore = mockFetch([
    ['meli.la/abc', () => redirect('https://produto.mercadolivre.com.br/MLB-1111111-x')],
    ['produto.mercadolivre.com.br/MLB-1111111-x', () => new Response('', { status: 200 })],
    ['stripe/user/links', () => new Response('{}', { status: 403 })],
  ]);
  try {
    const r = await buildOffer('Oferta https://meli.la/abc', { stores: ['mercadolivre'] }, cfg);
    assert.equal(r.ok, false);
    assert.match(r.reason, /expirada/);
  } finally {
    restore();
  }
});

test('espelhamento: loja desligada e filtros', async () => {
  const restore = mockFetch([['amzn.to/q', () => redirect('https://www.amazon.com.br/dp/B0CL5KNB9M')]]);
  try {
    let r = await buildOffer('Oferta https://amzn.to/q', { stores: ['mercadolivre'] }, cfg);
    assert.equal(r.ok, false);
    r = await buildOffer('Capa de controle https://amzn.to/q', { stores: ['amazon'], blockedWords: 'capa' }, cfg);
    assert.match(r.reason, /bloqueada/);
    r = await buildOffer('Só texto sem link', { stores: ['amazon'] }, cfg);
    assert.match(r.reason, /sem link/);
    r = await buildOffer('R$ 20 https://amzn.to/q', { stores: ['amazon'], filter: { minPrice: 50 } }, cfg);
    assert.match(r.reason, /preço/);
  } finally {
    restore();
  }
});

test('Shopee: assina a chamada da Open API', async () => {
  let auth, body;
  const restore = mockFetch([['open-api.affiliate.shopee', (u, o) => { auth = o.headers.authorization; body = o.body; return json({ data: { generateShortLink: { shortLink: 'https://s.shopee.com.br/MEU' } } }); }]]);
  try {
    const r = await links.convertShopee('https://shopee.com.br/Fone-i.123.456?x=1', { appId: '999', secret: 'sec' });
    assert.equal(r.url, 'https://s.shopee.com.br/MEU');
    assert.match(auth, /^SHA256 Credential=999, Timestamp=\d+, Signature=[a-f0-9]{64}$/);
    assert.match(body, /shopee\.com\.br\/product\/123\/456/);
  } finally {
    restore();
  }
});
