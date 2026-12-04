import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOfferText, dropSoldOutCoupon } from '../src/parse.js';

test('cupom, pix e parcelado vindos da oferta do grupo', () => {
  const p = parseOfferText('*Controle Xbox (Shopee)*\n💸 R$ 289,90 no Pix\n💳 ou R$ 305,15 em 4x\n🏷️ Cupom: 40N0C4RR1NH0\n👉 https://s.shopee.com.br/x');
  assert.equal(p.price, 289.9);
  assert.equal(p.oldPrice, undefined);
  assert.equal(p.coupon, '40N0C4RR1NH0');
  assert.equal(p.installments, 'R$ 305,15 em até 4x');
  assert.equal(p.pix, true);
});

test('preço com cupom é o preço da oferta', () => {
  const p = parseOfferText('*Jogo Y (Amazon)*\nDe R$ 299,90\nPor R$ 239,99 em até 3x sem juros\nR$ 215,99 com cupom CASAELUZ\n👉 https://amzn.to/x');
  assert.equal(p.price, 215.99);
  assert.equal(p.coupon, 'CASAELUZ');
});

test('cupom esgotado não vai para o post', () => {
  const t = '*Headset X (Mercado Livre)*\nR$ 199,90 no pix\nCupom: 40N0C4RR1NH0 Esgotado ❌\n\nOutros cupons ainda disponíveis\n👉 https://desconto.games/QhccDyw\n\n👉 https://desconto.games/prod1';
  const p = parseOfferText(t);
  assert.equal(p.coupon, null);
  assert.equal(p.couponSoldOut, '40N0C4RR1NH0');
  const out = dropSoldOutCoupon(t);
  assert.ok(!/Esgotado|Outros cupons|QhccDyw/.test(out));
  assert.ok(out.includes('prod1'));
});

test('reconhece post de cupom novo e aviso de cupom esgotado', async () => {
  const { couponPostKind } = await import('../src/parse.js');
  assert.equal(couponPostKind('🔥Novo Cupom de Desconto Shopee🔥\n\nR$ 40 OFF em R$ 199\n🏷️ Cupom: 40N0C4RR1NH0\n\nAtive aqui 👉\nhttps://s.shopee.com.br/5fiUevgkda'), 'novo');
  assert.equal(couponPostKind('Renovados - Esquenta 12.12 na Shopee\n\nCupom digitável ainda disponível :\n🏷️ Cupom: 3SQU3NT41212\nAtive aqui 👉\nhttps://s.shopee.com.br/x'), 'novo');
  assert.equal(couponPostKind('Novos Cupons no Mercado Livre - Em selecionados🔥\nClique em "Mostrar Mais"\nhttps://meli.la/x'), 'novo');
  assert.equal(couponPostKind('Cupom: 40N0C4RR1NH0 Esgotado ❌❌😢\n\nOutros cupons ainda disponíveis\n👉 https://desconto.games/QhccDyw'), 'esgotado');
  assert.equal(couponPostKind('*Bravely Default (Mercado Livre)*\n👉 https://desconto.games/x\n🏷️ Cupom: CASAELUZ\nR$ 215,99 à vista'), null);
});

test('lista de cupons é post de cupom', async () => {
  const { couponPostKind } = await import('../src/parse.js');
  assert.equal(couponPostKind('Lista de Cupons Mercado Livre em Selecionados - (Mercado Livre)\n\n25% OFF, Limite de R$ 500 OFF: MIMOTOP25\n👉 https://meli.la/a\n\n30% OFF, Limite de R$ 500 OFF: MIMOTOP30\n👉 https://meli.la/b'), 'novo');
});

test('mesma oferta: PS5 Digital não casa com Bundle PS5 + 2 jogos', async () => {
  const { sameOffer } = await import('../src/feed.js');
  const t = Date.now();
  const a = { title: 'PlayStation 5 Edição Digital', store: 'amazon', price: 4139.1, created_at: t, category: 'Games' };
  const b = { title: 'Bundle Console PlayStation 5 Slim + 2 Jogos — Digital - Magazine Luiza', store: 'amazon', price: 4299, created_at: t - 3600000, category: 'Games' };
  assert.equal(sameOffer(a, b), 0);
  const c = { title: 'Console PlayStation 5 Edição Digital Slim', store: 'amazon', price: 4139.1, created_at: t - 3600000, category: 'Games' };
  assert.ok(sameOffer(a, c) > 0);
});

test('itens de lista com o mesmo cabeçalho não casam entre si', async () => {
  const { sameOffer } = await import('../src/feed.js');
  const t = Date.now();
  const a = { title: 'Games PlayStation Hits — 59,90 · Until Dawn', store: 'amazon', price: 57.9, created_at: t };
  const b = { title: 'Games PlayStation Hits — Medievil', store: 'amazon', price: 57.9, created_at: t };
  assert.equal(sameOffer(a, b), 0);
  const c = { title: 'Jogos PlayStation Hits — Until Dawn PS4', store: 'amazon', price: 57.9, created_at: t };
  assert.ok(sameOffer({ ...a, title: 'Games PlayStation Hits — Until Dawn PS4' }, c) >= 0);
});

test('nome de jogo repetido pelo grupo não é tratado como propaganda', async () => {
  const { stripPromo, learnPromo } = await import('../src/promo.js');
  const src = 'teste-promo@g.us';
  for (let k = 0; k < 5; k++) learnPromo(src, `*Lista ${k} (Amazon)*\n\nMarvel vs Capcom Fighting Collection\n👉 https://x/${k}\nR$ 58,00\n\nRede Teste - entre no nosso grupo do zap agora\n`);
  const out = stripPromo('*Games PS4 (Amazon)*\n\nMarvel vs Capcom Fighting Collection\n👉 https://x/9\nR$ 58,00\n\nRede Teste - entre no nosso grupo do zap agora', src);
  assert.ok(out.includes('Marvel vs Capcom Fighting Collection'));
  assert.ok(!out.includes('entre no nosso grupo'));
});
