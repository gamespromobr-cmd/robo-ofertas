import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'robo-dup-'));

const { getConfig, saveConfig } = await import('../src/store.js');
const { Mirrorer, DEFAULT_MIRROR } = await import('../src/mirror.js');
const dupes = await import('../src/dupes.js');
const { db } = await import('../src/db.js');

saveConfig({
  ...getConfig(),
  credentials: { ...getConfig().credentials, amazon: { tag: 'gamespromo-20' } },
  sending: { minDelaySec: 0, maxDelaySec: 0 },
  duplicates: { enabled: true, hours: 12, prioritySources: ['desconto@g.us'] },
  mirrors: [{ id: 'm1', name: 'Espelho', enabled: true, sources: ['desconto@g.us', 'low@g.us'], targets: ['meu@g.us'], stores: ['amazon'], media: 'text', noRepeatProduct: false, noRepeatPhoto: false }],
});
const m = { ...DEFAULT_MIRROR, ...getConfig().mirrors[0] };
const sent = [];
const names = { 'desconto@g.us': 'Desconto em Games 36', 'low@g.us': 'Low Games #12' };
const mirrorer = new Mirrorer({ sendToGroup: async (jid, p) => { sent.push({ jid, text: p.text }); }, groupName: (j) => names[j] });
const post = (cupom) => `*Controle DualSense Remix Green*\n\nR$ 349,20 no PIX\n${cupom}\n👉 https://www.amazon.com.br/dp/B0TESTE123`;

test('chaves de produto: Shopee loja.item = item; página de cupom não conta', () => {
  assert.equal(dupes.normKey('shopee:1930141978.58220452518'), 'shopee:58220452518');
  assert.equal(dupes.realKey('shopee:https://shopee.com.br/m/cupom-de-desconto'), false);
  assert.equal(dupes.realKey('amazon:B0TESTE123'), true);
});

test('a primeira sai; a segunda (mesmo produto, outro cupom, mesmo da fonte prioritária) vai para a disputa', async () => {
  await mirrorer.process({ m, text: post('Cupom: AAA'), source: 'low@g.us' });
  assert.equal(sent.length, 1);
  await mirrorer.process({ m, text: post('Cupom: BBB'), source: 'desconto@g.us' });
  assert.equal(sent.length, 1, 'a duplicada não pode sair sozinha');
  const [d] = dupes.listDisputes('pendente');
  assert.ok(d);
  assert.equal(d.source_name, 'Desconto em Games 36');
  assert.equal(d.priority, true);
  assert.equal(d.matches[0].source_name, 'Low Games #12');
  assert.match(d.matches[0].preview, /Cupom: AAA/);
});

test('mandar pra fila: a duplicada sai e não abre outra disputa', async () => {
  const [d] = dupes.listDisputes('pendente');
  dupes.markDecided(d.id, 'enviada');
  await mirrorer.process({ m, text: d.text, source: d.source, force: true, disputeId: d.id });
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Cupom: BBB/);
  assert.equal(dupes.listDisputes('pendente').length, 0);
});

test('a mesma mensagem chegando de novo não abre duas disputas', async () => {
  await mirrorer.process({ m, text: post('Cupom: CCC'), source: 'low@g.us' });
  await mirrorer.process({ m, text: post('Cupom: CCC'), source: 'low@g.us' });
  assert.equal(dupes.listDisputes('pendente').length, 1);
});

test('sem decisão, expira depois do prazo', () => {
  db.prepare("UPDATE disputes SET created_at = ? WHERE status = 'pendente'").run(Date.now() - 13 * 3600000);
  assert.equal(dupes.expireDisputes(), 1);
  assert.equal(dupes.listDisputes('pendente').length, 0);
  assert.equal(dupes.listDisputes('expirada').length, 1);
});

test('desligado: duplicada sai como antes', async () => {
  saveConfig({ ...getConfig(), duplicates: { ...getConfig().duplicates, enabled: false } });
  const before = sent.length;
  await mirrorer.process({ m, text: post('Cupom: DDD'), source: 'low@g.us' });
  assert.equal(sent.length, before + 1);
});
