import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'robo-lista-'));

const { splitMultiOffer, listItemTitle } = await import('../src/parse.js');
const { saveConfig, getConfig, expandTargets } = await import('../src/store.js');
const { db } = await import('../src/db.js');
const feed = await import('../src/feed.js');
const { buildList, publishList, photoPolicy } = await import('../src/publish.js');
const { renderArt, renderCollage } = await import('../src/art.js');

const LISTA = `Lista de Consoles PlayStation 5 Slim

🔹Amazon
Digital + 2 Jogos
👉 https://desconto.games/aEgM7AH
 R$ 3.999,90 em até 12x

Com Leitor + 2 jogos
👉 https://desconto.games/AMDhV88
R$ 4.419,90 em até 12x

🔹KaBuM!
Com Leitor  + Battlefield 6
👉 https://desconto.games/hPkxRmV
R$ 4.698,00 em até 10x

🔹Aliexpress - Estoque oscilando
Digital 👉 https://s.click.aliexpress.com/e/_c3uLBwN7
🏷 Cupom: RELAMP2 ou BLACKAE9 ou AFFBF08
R$ 3.999,00 em até 12x`;

test('divide post com vários produtos por loja', () => {
  const r = splitMultiOffer(LISTA);
  assert.equal(r.title, 'Lista de Consoles PlayStation 5 Slim');
  assert.deepEqual(r.items.map((i) => i.store), ['amazon', 'amazon', 'kabum', 'aliexpress']);
  assert.deepEqual(r.items.map((i) => i.label), ['Digital + 2 Jogos', 'Com Leitor + 2 jogos', 'Com Leitor + Battlefield 6', 'Digital']);
  assert.equal(listItemTitle(r.title, 'Digital'), 'Consoles PlayStation 5 Slim — Digital');
});

test('oferta única não vira lista', () => {
  assert.equal(splitMultiOffer('EA Sports FC 26, PS5 - (KaBuM!)\n\n👉 https://desconto.games/tcmrAsr\n🏷 Cupom: JOGUIN\nR$ 102,24 no PIX'), null);
  assert.equal(splitMultiOffer('Grupo: https://chat.whatsapp.com/abc\nProduto R$ 10\nhttps://amzn.to/x R$ 20'), null);
});

test('lista no Feed vira várias ofertas ligadas', async () => {
  const first = await feed.ingestMessage({ source: 'g@g.us', sourceName: 'Origem', text: LISTA });
  assert.ok(first);
  const rows = db.prepare('SELECT * FROM offers WHERE bundle_key IS NOT NULL ORDER BY id').all();
  assert.equal(rows.length, 4);
  assert.equal(new Set(rows.map((r) => r.bundle_key)).size, 1);
  assert.equal(rows[3].coupon, 'RELAMP2 ou BLACKAE9 ou AFFBF08');
  assert.equal(rows[0].price, 3999.9);
});

test('listas de disparo são lidas na hora do envio', () => {
  saveConfig({ ...getConfig(), lists: [{ id: 'L1', name: 'Todos', jids: ['a@g.us', 'b@g.us'] }] });
  assert.deepEqual(expandTargets(['list:L1', 'b@g.us', 'c@g.us']), ['a@g.us', 'b@g.us', 'c@g.us']);
  assert.deepEqual(expandTargets(['list:nao-existe']), []);
});

test('monta e publica a lista numa mensagem só, agrupada por loja', async () => {
  const mk = (title, store, price, extra = {}) => db.prepare(`INSERT INTO offers (created_at, updated_at, source, title, store, price, status, affiliate_url, installments, coupon)
    VALUES (?, ?, 'manual', ?, ?, ?, 'ok', ?, ?, ?)`).run(Date.now(), Date.now(), title, store, price, `https://loja.example/${encodeURIComponent(title)}`, extra.inst || null, extra.coupon || null).lastInsertRowid;
  const ids = [mk('PS5 Digital', 'amazon', 3999.9, { inst: 'Em até 12x' }), mk('PS5 Leitor', 'amazon', 4419.9), mk('PS5 AliExpress', 'aliexpress', 3999, { coupon: 'RELAMP2' })];
  saveConfig({ ...getConfig(), profile: { ...getConfig().profile, shortBase: '' } });
  const b = await buildList(ids, { title: 'Lista de Consoles' });
  assert.match(b.text, /^\*Lista de Consoles\*/);
  assert.match(b.text, /🔹 \*Amazon\*\nPS5 Digital\n👉 https:\/\/loja\.example\/PS5%20Digital\nR\$ 3\.999,90 em até 12x/);
  assert.match(b.text, /🔹 \*AliExpress\*[\s\S]*🏷️ Cupom: RELAMP2/);
  const r = await publishList(ids, { targets: ['list:L1'], image: 'nenhuma' });
  assert.equal(r.queued, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM queue WHERE origin = 'lista'").get().n, 2);
});

test('foto do grupo de origem não é usada por padrão', () => {
  const o = { source: 'grupo', image_path: '1.jpg', image_url: 'https://loja/foto.jpg' };
  assert.equal(photoPolicy(o).image_path, null);
  assert.equal(photoPolicy(o, { groupPhoto: 'usar' }).image_path, '1.jpg');
});

test('gera foto com cabeçalho e colagem', async () => {
  const a = await renderArt({ id: 1, title: 'Teste', price: 10 }, { template: 'cabecalho' });
  const c = await renderCollage([{ id: 1 }, { id: 2 }]);
  assert.ok(a.length > 1000 && c.length > 1000);
});

test('Feed filtra várias categorias e lojas de uma vez', () => {
  const r = feed.listFeed({ hours: 24, category: 'Games,Outros', store: 'amazon,kabum,aliexpress' });
  assert.ok(r.rows.every((o) => ['Games', 'Outros'].includes(o.category) && ['amazon', 'kabum', 'aliexpress'].includes(o.store)));
});

test('Mercado Livre: link longo com a etiqueta do link de exemplo (não vence)', async () => {
  const { convertMercadoLivre } = await import('../src/links.js');
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => {
    if (String(u).includes('meli.la/EXEMPLO')) return new Response('', { status: 301, headers: { location: 'https://www.mercadolivre.com.br/p/MLB1?matt_word=gamespromo&matt_tool=123456&forceInApp=true' } });
    throw new Error('não devia chamar ' + u);
  };
  try {
    const r = await convertMercadoLivre('https://produto.mercadolivre.com.br/MLB-999-controle-_JM?x=1#pos', { mode: 'longo', sampleLink: 'https://meli.la/EXEMPLO' });
    assert.equal(r.url, 'https://produto.mercadolivre.com.br/MLB-999-controle-_JM?matt_word=gamespromo&matt_tool=123456');
  } finally { globalThis.fetch = orig; }
});

test('oferta com link protegido ganha o link da loja da mesma oferta postada em outra fonte', () => {
  const now = Date.now();
  const ins = (title, price, url, status) => db.prepare(`INSERT INTO offers (created_at, updated_at, source, source_name, title, store, price, product_url, status)
    VALUES (?, ?, 'grupo', 'G', ?, 'amazon', ?, ?, ?)`).run(now, now, title, price, url, status).lastInsertRowid;
  const prot = ins('Console PlayStation 5 Slim Digital 1TB Edição Fortnite', 3499.9, null, 'sem_link');
  const other = ins('Console PlayStation 5 Slim Digital 1TB - Edição Fortnite Cobalt Star', 3499, 'https://www.amazon.com.br/dp/B0TESTE123', 'ok');
  const diffPrice = ins('Console PlayStation 5 Slim Digital 1TB Edição Fortnite', 2999, null, 'sem_link');
  assert.equal(feed.crossMatch(other), 1);
  const p = db.prepare('SELECT * FROM offers WHERE id = ?').get(prot);
  assert.equal(p.product_url, 'https://www.amazon.com.br/dp/B0TESTE123');
  assert.equal(db.prepare('SELECT status FROM offers WHERE id = ?').get(diffPrice).status, 'sem_link');
});

test('ML Produtos selecionados: lê o card do painel de afiliados', async () => {
  const { parseHubCard } = await import('../src/mlhub.js');
  const it = parseHubCard({
    metadata: { product_id: 'MLB66271625', url: 'www.mercadolivre.com.br/philco-air-fryer/p/MLB66271625' },
    pictures: { pictures: [{ id: '123456-MLA80000000000_112024' }] },
    components: [
      { type: 'title', title: { text: 'Philco Air Fryer 15L' } },
      { type: 'price', price: { previous_price: { value: 827.14 }, current_price: { value: 441.91 }, discount_label: { text: '46% OFF no Pix' },
        installments: { text: '{o} {price_total} {en} 15x {price} sem juros', values: [{ key: 'o', label: { text: 'ou' } }, { key: 'price_total', price: { value: 519.89 } }, { key: 'en', label: { text: 'em' } }, { key: 'price', price: { value: 34.66 } }] } } },
    ],
  });
  assert.equal(it.title, 'Philco Air Fryer 15L');
  assert.equal(it.price, 441.91);
  assert.equal(it.oldPrice, 827.14);
  assert.equal(it.discount, 46);
  assert.equal(it.productUrl, 'https://www.mercadolivre.com.br/philco-air-fryer/p/MLB66271625');
  assert.equal(it.image, 'https://http2.mlstatic.com/D_NQ_NP_2X_123456-MLA80000000000_112024-O.webp');
  assert.match(it.installments, /15x R\$ 34,66 sem juros/);
});

test('SSRF: links de grupos não podem apontar para endereços internos', async () => {
  const { guardUrl, isPrivateIp } = await import('../src/netguard.js');
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.equal(isPrivateIp(ip), true, ip);
  assert.equal(isPrivateIp('8.8.8.8'), false);
  for (const u of ['http://127.0.0.1:3100/sistema/api/config', 'http://169.254.169.254/latest/meta-data', 'http://localhost/', 'file:///etc/passwd', 'https://exemplo.com:8443/x', 'http://[::1]/']) {
    await assert.rejects(guardUrl(u), /bloqueado|não permitid/, u);
  }
  const { expandUrl } = await import('../src/links.js');
  await assert.rejects(expandUrl('http://127.0.0.1:3100/sistema/'), /bloqueado|não permitid/);
  await assert.rejects(expandUrl('http://127.0.0.1/sistema/'), /bloqueado/);
});

test('cruzamento não confunde modelos ou capacidades diferentes', () => {
  const now = Date.now();
  const ins = (title, price, url, status) => db.prepare(`INSERT INTO offers (created_at, updated_at, source, source_name, title, store, price, product_url, status)
    VALUES (?, ?, 'grupo', 'G', ?, 'mercadolivre', ?, ?, ?)`).run(now, now, title, price, url, status).lastInsertRowid;
  const a = ins('Smartphone Samsung Galaxy A56 5G 128GB Preto', 1799, null, 'sem_link');
  const b = ins('Smartphone Samsung Galaxy A55 5G 128GB Preto', 1799, 'https://www.mercadolivre.com.br/p/MLB111', 'ok');
  const c = ins('Console PlayStation 5 Slim Digital 825GB', 3299, null, 'sem_link');
  const d = ins('Console PlayStation 5 Slim Digital 1TB', 3299, 'https://www.mercadolivre.com.br/p/MLB222', 'ok');
  const e = ins('Samsung Galaxy A56 5G 128 GB Preto Smartphone', 1789, 'https://www.mercadolivre.com.br/p/MLB333', 'ok');
  feed.crossMatch(b); feed.crossMatch(d);
  assert.equal(db.prepare('SELECT status FROM offers WHERE id = ?').get(a).status, 'sem_link');
  assert.equal(db.prepare('SELECT status FROM offers WHERE id = ?').get(c).status, 'sem_link');
  feed.crossMatch(e);
  assert.equal(db.prepare('SELECT product_url FROM offers WHERE id = ?').get(a).product_url, 'https://www.mercadolivre.com.br/p/MLB333');
});

test('memória de links: link travado resolvido uma vez vale para os próximos', async () => {
  feed.rememberLink('https://desconto.games/ABC123#x', 'https://www.amazon.com.br/dp/B0MEMORIA1', 'amazon', null, 'extensão');
  saveConfig({ ...getConfig(), credentials: { ...getConfig().credentials, amazon: { tag: 'gp-20' } } });
  const now = Date.now();
  const id = db.prepare(`INSERT INTO offers (created_at, updated_at, source, title, store, price, status, original_url) VALUES (?, ?, 'grupo', 'Teste memória', 'amazon', 10, 'pendente', ?)`)
    .run(now, now, JSON.stringify(['https://desconto.games/ABC123'])).lastInsertRowid;
  const o = await feed.resolveOffer(id);
  assert.equal(o.product_url, 'https://www.amazon.com.br/dp/B0MEMORIA1');
  assert.equal(o.status, 'ok');
});

test('foto do ML pela sessão: pega a foto grande e reconhece quando a sessão caiu', async () => {
  const { mlPhoto } = await import('../src/photos.js');
  saveConfig({ ...getConfig(), credentials: { ...getConfig().credentials, mercadolivre: { ...getConfig().credentials.mercadolivre, cookie: 'ssid=abc; orguseridp=1' } } });
  const orig = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (u, o) => {
    seen.push([String(u), o?.headers?.cookie]);
    if (String(u).includes('MLB111')) return new Response('<meta property="og:image" content="https://http2.mlstatic.com/D_NQ_NP_123-MLA1_012026-F.webp">', { status: 200 });
    if (String(u).includes('MLB222')) return new Response('', { status: 302, headers: { location: 'https://www.mercadolivre.com.br/gz/account-verification?go=x' } });
    if (String(u).includes('MLB333')) return new Response('', { status: 302, headers: { location: 'https://outro-site.com/x' } });
    throw new Error('inesperado');
  };
  try {
    assert.equal(await mlPhoto('https://www.mercadolivre.com.br/x/p/MLB111'), 'https://http2.mlstatic.com/D_NQ_NP_123-MLA1_012026-O.webp');
    await assert.rejects(mlPhoto('https://www.mercadolivre.com.br/x/p/MLB222'), (e) => e.session === true);
    await assert.rejects(mlPhoto('https://www.mercadolivre.com.br/x/p/MLB333'), /saiu do Mercado Livre/);
    assert.ok(seen.every(([u]) => /mercadolivre\.com\.br/.test(u)), 'cookie só vai para o ML');
  } finally { globalThis.fetch = orig; }
});

test('link inteligente: manda para o primeiro grupo com vaga e pula os cheios', async () => {
  const { pickGroup } = await import('../src/smartlink.js');
  saveConfig({ ...getConfig(), smartLink: { enabled: true, groups: ['b@g.us', 'a@g.us', 'c@g.us'], limit: 1000, warnPct: 90 } });
  const wa = {
    status: 'conectado', refreshGroups: async () => {},
    groups: new Map([['a@g.us', { subject: 'GP 01', size: 1000, isAdmin: true }], ['b@g.us', { subject: 'GP 02', size: 420, isAdmin: true }], ['c@g.us', { subject: 'GP 03', size: 0, isAdmin: true }]]),
    sock: { groupInviteCode: async (jid) => 'CODE-' + jid[0] },
  };
  const r = await pickGroup(wa);
  assert.equal(r.url, 'https://chat.whatsapp.com/CODE-b');
  wa.groups.get('b@g.us').size = 1000;
  assert.equal((await pickGroup(wa)).url, 'https://chat.whatsapp.com/CODE-c');
});

test('ofertas do dia no site: só ofertas completas, uma por loja por rodada, respeita a cota', async () => {
  const site = await import('../src/siteauto.js');
  const wp = await import('../src/wp.js');
  saveConfig({ ...getConfig(), wordpress: { enabled: true, url: 'https://site.test', user: 'u', appPassword: 'p p', status: 'publish', metaMap: '{}' },
    siteDaily: { enabled: true, perStore: { amazon: 2, mercadolivre: 0, shopee: 0 }, slots: [0] },
    credentials: { ...getConfig().credentials, amazon: { tag: 'gp-20' } } });
  const now = Date.now();
  const ins = (title, img, price) => db.prepare(`INSERT INTO offers (created_at, updated_at, source, title, store, price, status, product_url, image_url, affiliate_url, discount, published_count)
    VALUES (?, ?, 'manual', ?, 'amazon', ?, 'ok', 'https://www.amazon.com.br/dp/B0SITE0001', ?, 'https://www.amazon.com.br/dp/B0SITE0001?tag=gp-20', 30, 1)`).run(now, now, title, price, img).lastInsertRowid;
  const semFoto = ins('Produto sem foto nenhuma', null, 100);
  const comFoto = ins('Controle DualSense Branco PS5', 'https://m.media-amazon.com/images/P/B0SITE0001.01._SL1000_.jpg', 379.9);
  const orig = globalThis.fetch;
  const posts = [];
  globalThis.fetch = async (u, o) => {
    u = String(u);
    if (u.includes('media-amazon')) return new Response(Buffer.alloc(5000), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    if (u.endsWith('/media')) return Response.json({ id: 7 });
    if (u.includes('/loja?search')) return Response.json([{ id: 3, name: 'Amazon' }]);
    if (u.endsWith('/oferta')) { posts.push(JSON.parse(o.body)); return Response.json({ id: 99, link: 'https://site.test/oferta/x' }); }
    throw new Error('inesperado ' + u);
  };
  try {
    const n = await site.runSiteDaily();
    assert.ok(n >= 1 && n <= 2); // cota 2 da Amazon sai toda no horário
    const p = posts.find((x) => x.title === 'Controle DualSense Branco PS5');
    assert.match(p.excerpt, /R\$ 379,90 \(30% OFF\) na Amazon/);
    assert.equal(p.featured_media, 7);
    assert.ok(!posts.some((x) => x.title === 'Produto sem foto nenhuma'));
    assert.equal(db.prepare('SELECT wp_post_id FROM offers WHERE id = ?').get(semFoto).wp_post_id, null);
    assert.ok(db.prepare('SELECT wp_posted_at FROM offers WHERE id = ?').get(comFoto).wp_posted_at);
  } finally { globalThis.fetch = orig; }
});

test('ML: link do grupo sai curto mesmo vindo da vitrine com rastreios (sem sessão)', async () => {
  const { convertMercadoLivre } = await import('../src/links.js');
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => {
    if (String(u).includes('meli.la/EX2')) return new Response('', { status: 301, headers: { location: 'https://www.mercadolivre.com.br/social/odudao?matt_word=odudao&matt_tool=50236183&forceInApp=true' } });
    throw new Error('inesperado ' + u);
  };
  try {
    const r = await convertMercadoLivre('https://www.mercadolivre.com.br/jogo-silent-hill-townfall-day-one-edition-ps5-midia-fisica/p/MLB2113853550?matt_word=odudao&matt_tool=50236183#polycard_client=recommendations_home_affiliate-profile&wid=MLB7701382294&sid=recommendations', { sampleLink: 'https://meli.la/EX2' });
    assert.equal(r.url, 'https://www.mercadolivre.com.br/p/MLB2113853550?matt_word=odudao&matt_tool=50236183');
  } finally { globalThis.fetch = orig; }
});

test('lê vários cupons na mesma linha', async () => {
  const { parseOfferText } = await import('../src/parse.js');
  assert.equal(parseOfferText('PS5 Digital\n👉 https://s.click.aliexpress.com/e/_x\n🏷 Cupom: RELAMP2 ou BLACKAE9 ou AFFBF08\nR$ 3.999,00').coupon, 'RELAMP2 ou BLACKAE9 ou AFFBF08');
  assert.equal(parseOfferText('Silent Hill (Mercado Livre)\n👉 https://desconto.games/u9qL6gc\n🏷️ Cupom: MELIHAZ\nR$ 219,97 no Pix').coupon, 'MELIHAZ');
});

test('status das conexões: marca o que caiu e o que não está configurado', async () => {
  const { checkAll } = await import('../src/health.js');
  saveConfig({ ...getConfig(), credentials: { ...getConfig().credentials, mercadolivre: { cookie: 'ssid=x' }, amazon: { tag: 'gp-20' }, shopee: {} } });
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 403 });
  try {
    const c = await checkAll({ status: 'conectado' });
    assert.equal(c.WhatsApp.ok, true);
    assert.equal(c['Mercado Livre'].ok, false);
    assert.equal(c.Amazon.ok, null);
    assert.equal(c.Shopee.ok, null);
  } finally { globalThis.fetch = orig; }
});

test('encurtador desconhecido (amzlink.to) é aberto e vira link da Amazon com a sua tag', async () => {
  const { convertLink } = await import('../src/links.js');
  const old = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('amzlink.to')) return new Response('', { status: 301, headers: { location: 'https://www.amazon.com.br/dp/B0CK2DP7FX?tag=outro-20' } });
    return new Response('<html></html>', { status: 200 });
  };
  try {
    const r = await convertLink('https://amzlink.to/az0ugyjE8ssxE', { amazon: { tag: 'gamespromob06-20' } });
    assert.equal(r.store, 'amazon');
    assert.match(r.url, /B0CK2DP7FX\?tag=gamespromob06-20/);
    const r2 = await convertLink('https://xyz.example/abc', { amazon: { tag: 'gamespromob06-20' } });
    assert.equal(r2.store, null);
  } finally { globalThis.fetch = old; }
});

test('códigos do ML no link (anúncio, catálogo, item dentro do catálogo)', async () => {
  const { mlIds } = await import('../src/mlapi.js');
  assert.deepEqual(mlIds('https://produto.mercadolivre.com.br/MLB-1234567890-_JM'), { item: 'MLB1234567890', product: null });
  assert.deepEqual(mlIds('https://www.mercadolivre.com.br/p/MLB23422345'), { item: null, product: 'MLB23422345' });
  assert.deepEqual(mlIds('https://www.mercadolivre.com.br/p/MLB23422345?pdp_filters=item_id%3AMLB5551234567'), { item: 'MLB5551234567', product: 'MLB23422345' });
});

test('PIX e parcelas: lê da mensagem e escreve na oferta publicada', async () => {
  const { parseOfferText } = await import('../src/parse.js');
  const { renderTemplate } = await import('../src/publish.js');
  const p = parseOfferText('*Bundle Nintendo Switch 2 + EA Sports FC 27 - (Amazon)*\n\n👉 https://amzn.to/x\nR$ 3.719,91 no PIX\nou em até 12x de R$ 333,38 sem juros');
  assert.equal(p.pix, true);
  assert.equal(p.installments, 'em até 12x de R$ 333,38 sem juros');
  const txt = renderTemplate('*{produto}* ({loja})\n\n🔥 *Por {preco}* {desconto_txt}\n\n👉 {link}', { title: 'Bundle', store: 'amazon', price: 3719.91, pix: 1, installments: p.installments }, 'https://link.amazon/x');
  assert.match(txt, /Por R\$\s?3\.719,91 no PIX/);
  assert.match(txt, /💳 ou em até 12x de R\$ 333,38 sem juros/);
  assert.equal(parseOfferText('Mouse X\nR$ 99,90\nhttps://amzn.to/y').pix, false);
});

test('campanha/notícia: detecta, pega cupons e não confunde com lista de produtos', async () => {
  const { detectCampaign } = await import('../src/parse.js');
  const c = detectCampaign('🖤 _Últimas horas de Black dos Sonhos na Amazon_🖤\n\nConfira as melhores ofertas\n👉 https://amzlink.to/a\n\n20% OFF em Acessórios\n🏷 Cupom: ```TECH20```\n👉 https://desconto.games/9YE3qnZ\n\n15% OFF em Legos\n🏷 Cupom: ```LEGO15```\n👉 https://desconto.games/n7DSt2a');
  assert.equal(c.store, 'amazon');
  assert.deepEqual(c.coupons, ['TECH20', 'LEGO15']);
  assert.equal(detectCampaign('Headset (Amazon)\nPreto 👉 https://amzn.to/a\nR$ 114,99\nBranco 👉 https://amzn.to/b\nR$ 124,99'), null);
});

test('link de "resgate o cupom" não vira o link do produto, e oferta com preço não é campanha', async () => {
  const { parseOfferText, detectCampaign } = await import('../src/parse.js');
  const t = '*Grand Theft Auto Gta VI - Playstation 5 - (Shopee)*\n\nResgate aqui o cupom de 20% OFF\n👉 https://desconto.games/Vcyx9Cb\n\nCompre aqui\n👉 https://desconto.games/ykQccdV\nR$ 374,27 no PIX';
  const p = parseOfferText(t);
  assert.deepEqual(p.urls.map((u) => u.url), ['https://desconto.games/ykQccdV']);
  assert.deepEqual(p.couponUrls, ['https://desconto.games/Vcyx9Cb']);
  assert.equal(detectCampaign(t), null);
});

test('site: cota do dia dividida entre 12h e 19h', async () => {
  const { allowedNow } = await import('../src/siteauto.js');
  const cfg = { slots: [12, 19] };
  assert.equal(allowedNow(5, cfg, 11.9), 0);
  assert.equal(allowedNow(5, cfg, 12.1), 3);
  assert.equal(allowedNow(5, cfg, 18), 3);
  assert.equal(allowedNow(5, cfg, 19.5), 5);
  assert.equal(allowedNow(15, cfg, 12), 8);
});

test('espelho: post com versão travada não sai pela metade (fica no Feed); com dropFailed a versão sai inteira', async () => {
  const { buildOffer } = await import('../src/mirror.js');
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => {
    u = String(u);
    if (u.includes('amzn.to')) return new Response('', { status: 301, headers: { location: 'https://www.amazon.com.br/dp/B086BT95SH' } });
    if (u.includes('desconto.games')) return new Response('<title>Just a moment...</title>', { status: 403 });
    return new Response('', { status: 200 });
  };
  try {
    const t = '*Franquia Ghost Of Tsushima - PlayStation (Amazon)*\n\nPS4 👉 https://amzn.to/x1\nR$ 59,90 em até 2x\n\nVersão do Diretor\nPS4 👉 https://desconto.games/6sXyu8F\nR$ 97,90 em até 4x\n\nPS5  👉 https://desconto.games/ys92ADb\nR$ 157,17 em até 6x';
    const c2 = { ...getConfig(), credentials: { ...getConfig().credentials, amazon: { tag: 'gp-20' } } };
    const r0 = await buildOffer(t, { stores: ['amazon'], sites: 'remove' }, c2);
    assert.equal(r0.ok, false);
    assert.equal(r0.waiting, true);
    const r = await buildOffer(t, { stores: ['amazon'], sites: 'remove', dropFailed: true }, c2);
    assert.equal(r.ok, true);
    assert.match(r.text, /PS4 👉 https?:\/\/\S+\nR\$ 59,90/);
    assert.doesNotMatch(r.text, /97,90|157,17|Versão do Diretor|desconto\.games/);
  } finally { globalThis.fetch = orig; }
});

test('avisos da oferta (prazo de entrega, envio imediato) são guardados', async () => {
  const { extractNotes, splitMultiOffer } = await import('../src/parse.js');
  const t = '*🚨 Atenção ao prazo de entrega!*\n\n*Bundle Console PlayStation 5 Slim Digital + 2 Jogos*\n\nAmazon\n👉 https://desconto.games/NAnMzpv\nR$ 4.249,00 em até 12x\n\nKaBuM!\n👉 https://desconto.games/u5VECZD\nR$ 4.299,00 em até 10x\n\nNa Amazon, o produto está com previsão de entrega após o Natal. Já na KaBuM!, o envio é imediato, sendo a melhor opção para quem deseja receber o console mais rápido!';
  const n = extractNotes(t, splitMultiOffer(t)?.title || 'Bundle Console PlayStation 5 Slim Digital + 2 Jogos');
  assert.match(n, /Atenção ao prazo de entrega/);
  assert.match(n, /envio é imediato/);
  assert.doesNotMatch(n, /Bundle Console|R\$|desconto\.games|^Amazon$/m);
  assert.equal(extractNotes('*Mouse Gamer X*\n👉 https://amzn.to/a\nR$ 99,90\nCorre!'), null);
});

test('fotos do ML pela lista Minhas recomendações: lê produto e foto', async () => {
  const { parseListPhotos, mlCode } = await import('../src/mllist.js');
  const html = '{"metadata":{"id":"MLB111","product_id":"MLB2097193552","url":"x"},"pictures":{"pictures":[{"id":"836773-MLA113000722584_072026"}]}}';
  assert.equal(parseListPhotos(html).MLB2097193552, 'https://http2.mlstatic.com/D_NQ_NP_2X_836773-MLA113000722584_072026-O.webp');
  assert.equal(mlCode('https://www.mercadolivre.com.br/gta/p/MLB2097193552?x=1'), 'MLB2097193552');
  assert.equal(mlCode('https://produto.mercadolivre.com.br/MLB-123456789-x-_JM'), 'MLB123456789');
});

test('Magalu: monta o link com a identificação tirada de um link seu', async () => {
  const { convertMagalu } = await import('../src/links.js');
  const cred = { sampleLink: 'https://www.magazineluiza.com.br/console-x/p/abc123/ga/1234/?partner_id=999&promoter_id=777&utm_source=divulgador&utm_campaign=gamespromo' };
  const r = await convertMagalu('https://www.magazineluiza.com.br/jogo-gta-vi/p/kj8h21/ga/0001/?seller_id=magazineluiza', cred);
  assert.equal(r.url, 'https://www.magazineluiza.com.br/jogo-gta-vi/p/kj8h21/ga/0001/?partner_id=999&promoter_id=777&utm_source=divulgador&utm_campaign=gamespromo');
  assert.equal(r.productKey, 'magalu:kj8h21');
});

test('Amazon: foto vazia do atalho é trocada pela foto da página do produto', async () => {
  const { amazonPhoto } = await import('../src/amzphoto.js');
  const old = globalThis.fetch;
  globalThis.fetch = async (u) => {
    u = String(u);
    if (u.includes('images/P/')) return new Response(new Uint8Array(43), { status: 200, headers: { 'content-type': 'image/gif', 'content-length': '43' } });
    if (u.includes('/dp/B0TESTE001')) return new Response('<img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/71abc._AC_SL1500_.jpg">', { status: 200 });
    return new Response('', { status: 404 });
  };
  try {
    assert.equal(await amazonPhoto('B0TESTE001'), 'https://m.media-amazon.com/images/I/71abc._AC_SL1500_.jpg');
  } finally { globalThis.fetch = old; }
});

test('divulgação do grupo de origem sai; avisos da oferta ficam', async () => {
  const { stripPromo, learnPromo } = await import('../src/promo.js');
  const t = '*Mortal Shell II - PS5 (Mercado Livre)*\n👉 https://meli.la/x\nR$ 251,87\n🚚 Frete grátis\n\nRede Low Games - Conseguiu comprar no precinho?\nMarque #LowGames nas redes pra gente saber!';
  const out = stripPromo(t, 'g1');
  assert.doesNotMatch(out, /Marque|Conseguiu comprar|Rede Low Games/);
  assert.match(out, /Frete grátis/);
  assert.match(out, /R\$ 251,87/);
  // assinatura aprendida (repetida em 4 mensagens)
  for (let i = 0; i < 4; i++) learnPromo('g2', `Produto ${i}\nR$ ${i}0,00\nObrigado por fazer parte da família dos caçadores de ofertas`);
  assert.doesNotMatch(stripPromo('Produto X\nR$ 10,00\nObrigado por fazer parte da família dos caçadores de ofertas', 'g2'), /família/);
});

test('sobra de formatação da divulgação removida ("_- _")', async () => {
  const { stripPromo } = await import('../src/promo.js');
  const out = stripPromo('*Jogo X - PS5*\n👉 https://amzn.to/a\nR$ 99,90\n\n_- _\n_Rede Low Games - Conseguiu comprar no precinho?_\n_Marque #LowGames nas redes pra gente saber!_', 'g3');
  assert.doesNotMatch(out, /_- _|Low Games/);
  assert.match(out, /R\$ 99,90/);
});
