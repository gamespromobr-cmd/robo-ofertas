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
