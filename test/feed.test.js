import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'robo-feed-'));

const { parseOfferText, parseCouponOnly, categorize, titleSimilarity } = await import('../src/parse.js');
const { saveConfig, getConfig } = await import('../src/store.js');
const { db } = await import('../src/db.js');
const feed = await import('../src/feed.js');
const { renderTemplate, publishOffer, publicLink } = await import('../src/publish.js');
const { matchesRules, DEFAULT_AUTOMATION } = await import('../src/automations.js');

const ELLIOT = '*The Adventures Of Elliot The Millennium Tales - PS5  (Mercado Livre)*\n\n👉 https://desconto.games/nhR5grH\nR$ 179,10 no pix';
const MONITOR = '🔥 *Monitor Gamer TCL 25" QHD MiniLED 180Hz 25G64 - (KaBuM!)*\n\n~De R$ 1.499,00~\nPor R$ 1.099,00 no PIX\n👉 https://desconto.games/abc1234\n🎟️ Cupom: TCL50';
const SHOPEE = 'Headset Gamer Havit H2002d Preto\nDe R$ 199,90 por R$ 119,99\nEm até 3x sem juros\nFrete Grátis\nhttps://s.shopee.com.br/AbCdEf';

test('lê título, loja, preço e cupom', () => {
  const a = parseOfferText(ELLIOT);
  assert.equal(a.title, 'The Adventures Of Elliot The Millennium Tales - PS5');
  assert.equal(a.store, 'mercadolivre');
  assert.equal(a.price, 179.1);
  const b = parseOfferText(MONITOR);
  assert.equal(b.title, 'Monitor Gamer TCL 25" QHD MiniLED 180Hz 25G64');
  assert.equal(b.store, 'kabum');
  assert.equal(b.price, 1099);
  assert.equal(b.oldPrice, 1499);
  assert.equal(b.coupon, 'TCL50');
  const c = parseOfferText(SHOPEE);
  assert.equal(c.title, 'Headset Gamer Havit H2002d Preto');
  assert.equal(c.price, 119.99);
  assert.ok(c.freeShipping);
  assert.match(c.installments, /3x/);
});

test('cupom solto e categorias', () => {
  const cp = parseCouponOnly('Novo Cupom no Mercado Livre\n10% OFF em R$79 Limitado a R$ 30 OFF\nCupom: BLACKFRIDAY\nhttps://meli.la/1d3V4De');
  assert.equal(cp.code, 'BLACKFRIDAY');
  assert.equal(cp.store, 'mercadolivre');
  assert.equal(cp.discount, '10% OFF');
  assert.equal(cp.maxDiscount, 'R$ 30');
  assert.equal(cp.minValue, 'R$79');
  assert.deepEqual(categorize('Monitor Gamer LG 27'), { category: 'Informática', isGames: true });
  assert.equal(categorize('Console PlayStation 5 Slim').category, 'Games');
  assert.equal(categorize('Smart TV Samsung 55 QLED').category, 'TV e Video');
  assert.equal(categorize('Smartphone Samsung Galaxy A55').category, 'Smartphones');
  assert.equal(categorize('Air Fryer Mondial 4L').category, 'Eletroportáteis');
  assert.equal(categorize('Areia para gatos 4kg').isGames, false);
  assert.ok(titleSimilarity('Headset Gamer Havit H2002d Preto', 'Headset Gamer Havit H2002D, Preto, USB') >= 0.8);
});

function mockFetch(routes) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    for (const [p, fn] of routes) if (String(url).includes(p)) return fn(url, opts);
    throw new Error('rede bloqueada no teste: ' + url);
  };
  return () => (globalThis.fetch = original);
}
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });

test('Feed: link protegido + loja ML → acha pela busca; KaBuM fica sem afiliação', async () => {
  saveConfig({ ...getConfig(), credentials: { ...getConfig().credentials, mercadolivre: { cookie: 'ssid=x; _csrf=T', tag: 'gp' }, amazon: { tag: 'gamespromob06-20' } } });
  const restore = mockFetch([
    ['desconto.games', () => new Response('antibot', { status: 403 })],
    ['api.mercadolibre.com/sites/MLB/search', () => json({ results: [
      { title: 'Jogo The Adventures Of Elliot The Millennium Tales Ps5 Mídia Física', price: 179.1, permalink: 'https://produto.mercadolivre.com.br/MLB-5555555555-jogo-elliot', thumbnail: 'https://http2.mlstatic.com/x-I.jpg' },
      { title: 'Controle Dualsense', price: 399, permalink: 'https://produto.mercadolivre.com.br/MLB-1-x' },
    ] })],
  ]);
  try {
    const id1 = await feed.ingestMessage({ source: 'g1@g.us', sourceName: 'Origem', text: ELLIOT });
    const id2 = await feed.ingestMessage({ source: 'g1@g.us', sourceName: 'Origem', text: MONITOR });
    await new Promise((r) => setTimeout(r, 300));
    const a = db.prepare('SELECT * FROM offers WHERE id=?').get(id1);
    assert.equal(a.status, 'ok', a.resolve_note);
    assert.equal(a.product_key, 'ml:MLB5555555555');
    assert.match(a.resolve_note, /achado pela busca/);
    assert.equal(a.category, 'Games');
    const b = db.prepare('SELECT * FROM offers WHERE id=?').get(id2);
    assert.equal(b.status, 'sem_afiliacao');
    // a mesma mensagem de novo não duplica
    assert.equal(await feed.ingestMessage({ source: 'g1@g.us', sourceName: 'Origem', text: ELLIOT }), id1);
  } finally {
    restore();
  }
});

test('Selos pelo histórico de preço', () => {
  const key = 'amazon:B0TESTE123';
  const now = Date.now();
  for (const [p, d] of [[300, 20], [290, 10], [310, 5]]) db.prepare('INSERT INTO price_history VALUES (?, ?, ?)').run(key, p, now - d * 86400000);
  assert.equal(feed.computeBadge(key, 250).badge, 'imperdivel');
  assert.equal(feed.computeBadge(key, 290).badge, 'bom');
  assert.equal(feed.computeBadge(key, 305).badge, null);
  assert.equal(feed.computeBadge('amazon:NOVO', 100).badge, null);
});

test('Template de cupom com [se ...][fim]', async () => {
  const { renderCoupon } = await import('../src/publish.js');
  const t = renderCoupon({ store: 'mercadolivre', code: 'CASA50', discount: 'R$ 50 OFF', max_discount: null, min_value: 'R$ 350', link: 'https://meli.la/x', description: '' });
  assert.match(t, /Novo cupom Mercado Livre/);
  assert.doesNotMatch(t, /limitado/);
  assert.match(t, /a partir de \*R\$ 350\*/);
  assert.match(t, /```CASA50```/);
});

test('Template: linhas com variável vazia somem', () => {
  const t = '{cta}\n*{produto}* ({loja})\n~De {preco_original}~\n🔥 *Por {preco}* {desconto_txt}\n🎟️ Cupom: *{cupom}*\n👉 {link}';
  const out = renderTemplate(t, { title: 'Mouse X', store: 'amazon', price: 99.9, old_price: null, coupon: null, badge: 'imperdivel' }, 'https://l.ink/a');
  assert.equal(out, '🚨 *MENOR PREÇO JÁ VISTO!*\n*Mouse X* (Amazon)\n🔥 *Por R$ 99,90* \n👉 https://l.ink/a');
});

test('Publicar: gera link curto (exceto Amazon direto) e põe na fila sem repetir', async () => {
  saveConfig({ ...getConfig(), profile: { ...getConfig().profile, shortBase: 'https://www.gamespromo.com.br/r' } });
  const id = feed.addOffer({ title: 'Headset X', store: 'shopee', price: 100, productUrl: 'https://shopee.com.br/product/1/2', affiliateUrl: 'https://s.shopee.com.br/MEU' });
  const r = await publishOffer(id, { targets: ['a@g.us', 'b@g.us'] });
  assert.equal(r.queued, 2);
  assert.match(r.link, /^https:\/\/www\.gamespromo\.com\.br\/r\/[A-Za-z0-9]{6}$/);
  const r2 = await publishOffer(id, { targets: ['a@g.us'], origin: 'auto:1' });
  assert.equal(r2.skipped, 1);
  assert.equal(publicLink('https://www.amazon.com.br/dp/B0X?tag=t', { store: 'amazon', id: 1 }), 'https://www.amazon.com.br/dp/B0X?tag=t');
});

test('Divulgador: regras', () => {
  const o = { status: 'ok', store: 'mercadolivre', is_games: 1, category: 'Jogos', discount: 30, price: 150, badge: 'excelente', title: 'Jogo Elden Ring PS5', image_path: 'x.jpg' };
  const c = { ...DEFAULT_AUTOMATION };
  assert.equal(matchesRules(o, c), null);
  assert.equal(matchesRules(o, { ...c, minDiscount: 40 }), 'desconto baixo');
  assert.equal(matchesRules(o, { ...c, badges: ['imperdivel'] }), 'sem o selo exigido');
  assert.equal(matchesRules(o, { ...c, keywords: 'ps5\nxbox' }), null);
  assert.equal(matchesRules(o, { ...c, blockedWords: 'elden ring' }), 'palavra bloqueada');
  assert.equal(matchesRules({ ...o, is_games: 0 }, c), null);
  assert.equal(matchesRules({ ...o, is_games: 0 }, { ...c, onlyGames: true }), 'não é de games');
});
