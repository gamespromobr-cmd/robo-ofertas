// Robô no privado: você manda (ou encaminha) uma oferta para o número do robô no WhatsApp.
// Ele troca os links pelos seus, monta a imagem, devolve a prévia e posta no grupo que você responder.
import { getConfig, expandTargets } from './store.js';
import { buildOffer, DEFAULT_MIRROR, autoMedia, trackPost } from './mirror.js';
import { configuredStores } from './links.js';
import { couponPostKind } from './parse.js';
import { renderCampaign } from './art.js';
import { fetchProductInfo } from './search.js';

const STORE_NAME = { mercadolivre: 'Mercado Livre', amazon: 'Amazon', shopee: 'Shopee', magalu: 'Magazine Luiza', aliexpress: 'AliExpress' };
const brl = (v) => 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Só o link (sem nome/preço): busca o nome, o preço e a foto na página da loja e monta a oferta
export async function composeFromLink(text) {
  const url = (text.match(/https?:\/\/\S+/) || [])[0];
  const rest = text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (!url || rest.length > 12 || /desconto\.games|descpromo\.com|godg\.me/i.test(url)) return null;
  let info = null;
  try { info = await fetchProductInfo(url); } catch { info = null; }
  if (!info?.title) return { failed: true };
  return { text: `*${info.title}*\n\n👉 ${url}${info.price ? `\n${brl(info.price)}` : ''}`, info };
}

export const BOT_MARK = '🤖';
const pending = new Map(); // jid -> { text, built, image, at }
const TTL = 30 * 60000;

const digits = (s) => String(s || '').replace(/\D/g, '');
// Compara número brasileiro com ou sem o 9 extra: DDD + últimos 8 dígitos
function sameNumber(a, b) {
  const n = (x) => { let d = digits(x); if (d.startsWith('55') && d.length >= 12) d = d.slice(2); return { ddd: d.slice(0, 2), end: d.slice(-8) }; };
  const x = n(a); const y = n(b);
  return x.end.length === 8 && x.end === y.end && x.ddd === y.ddd;
}

export function chatbotConfig() {
  const cfg = getConfig();
  const c = cfg.chatBot || {};
  const numbers = (c.numbers && c.numbers.length ? c.numbers : [cfg.alerts?.phone]).filter(Boolean);
  const targets = c.targets?.length ? c.targets : [...new Set(cfg.mirrors.filter((m) => m.enabled).flatMap((m) => m.targets))];
  return { enabled: c.enabled !== false, numbers, targets, autoSend: !!c.autoSend };
}

// Quem pode mandar ofertas para o robô: os números liberados, ou você mesmo na conversa "você" do número do robô
export function isAllowedSender(phoneJid, isSelf) {
  const c = chatbotConfig();
  if (!c.enabled) return false;
  if (isSelf) return true;
  return c.numbers.some((n) => sameNumber(n, String(phoneJid).split('@')[0]));
}

export async function build(text) {
  const cfg = getConfig();
  const m = { ...DEFAULT_MIRROR, stores: configuredStores(cfg.credentials), onlyStoreLinks: false, dropFailed: false, keepListAsIs: false };
  return buildOffer(String(text || ''), m, cfg);
}

export async function makeImage(built, text) {
  let image = (await autoMedia(built, text).catch(() => null))?.buffer || null;
  if (!image && couponPostKind(text)) {
    const codes = [...new Set([...text.matchAll(/cupom\s*:?\s*\*?`*([A-Z0-9][A-Z0-9_-]{3,24})/gi)].map((x) => x[1]).filter((c) => /[A-Z]/.test(c)))];
    const first = text.split('\n').map((l) => l.replace(/[*_~`]/g, '').trim()).find((l) => l.length > 3) || 'Cupons';
    const st = built.links?.[0]?.store || (/shopee/i.test(text) ? 'shopee' : /amazon/i.test(text) ? 'amazon' : 'mercadolivre');
    try { image = await renderCampaign({ title: first.replace(/[^\p{L}\p{N}\s$%,.!-]/gu, '').trim().slice(0, 100), store: st, coupons: codes.slice(0, 6), highlights: (text.match(/\d+%\s*OFF[^\n]*/i) || []).slice(0, 1) }); } catch { image = null; }
  }
  return image;
}

export function targetName(wa, t) {
  if (String(t).startsWith('list:')) return `Lista: ${(getConfig().lists || []).find((l) => l.id === String(t).slice(5))?.name || t}`;
  return wa.groups?.get?.(t)?.subject || t;
}

export async function post(wa, p, targets) {
  const jids = expandTargets(targets);
  const sent = [];
  for (const jid of jids) {
    try {
      await wa.sendToGroup(jid, { text: p.built.text, image: p.image, linkPreview: !p.image });
      sent.push(jid);
    } catch (e) { console.error('[robô privado]', e.message); }
    await new Promise((r) => setTimeout(r, 2500));
  }
  trackPost({ source: 'privado', text: p.text, mirror: 'Robô no privado', status: sent.length ? 'enviada' : 'erro', out: p.built.text, targets: sent, links: p.built.links });
  return sent;
}

/**
 * Trata uma mensagem do privado. reply(text, image?) responde na mesma conversa.
 * msg: { jid, text, getMedia, mediaType, forwarded }
 */
export async function handlePrivate(wa, msg, reply) {
  const c = chatbotConfig();
  const text = String(msg.text || '').trim();
  const p = pending.get(msg.jid);
  if (p && Date.now() - p.at > TTL) pending.delete(msg.jid);
  const cur = pending.get(msg.jid);
  const hasLink = /https?:\/\/\S+/i.test(text);

  // Resposta à prévia: número(s) do grupo, T = todos, X = cancelar
  if (cur && !hasLink && text) {
    const t = text.toLowerCase();
    if (/^(x|cancela|cancelar|não|nao)$/.test(t)) { pending.delete(msg.jid); return reply('Cancelado. Nada foi postado.'); }
    let chosen = null;
    if (/^(t|todos|sim|s|ok|enviar|posta|postar)$/.test(t)) chosen = cur.targets;
    else if (/^[\d\s,e]+$/.test(t)) chosen = [...new Set(t.match(/\d+/g).map((n) => cur.targets[Number(n) - 1]).filter(Boolean))];
    if (chosen?.length) {
      pending.delete(msg.jid);
      const sent = await post(wa, cur, chosen);
      return reply(sent.length ? `✅ Postado em ${sent.length} grupo(s): ${sent.map((j) => targetName(wa, j)).join(', ')}` : '⚠️ Não consegui postar. Veja a aba Postagens no painel.');
    }
    return reply('Não entendi. Responda com o número do grupo (ex.: *1* ou *1,2*), *T* para todos ou *X* para cancelar.');
  }

  // Foto sua (não encaminhada) sem link, com uma prévia aberta: troca a imagem
  if (cur && !hasLink && msg.mediaType === 'image' && !msg.forwarded && msg.getMedia) {
    try { cur.image = await msg.getMedia(); cur.at = Date.now(); } catch { return reply('Não consegui baixar a foto. Tente de novo.'); }
    return sendPreview(wa, msg.jid, cur, reply, 'Imagem trocada.');
  }

  if (!hasLink) {
    return reply('Mande ou encaminhe uma oferta com o link do produto ou do cupom. Eu troco pelo seu link, mostro a prévia e posto no grupo que você escolher.');
  }

  let offerText = text;
  const composed = await composeFromLink(text);
  if (composed?.failed) return reply('Não consegui ler o nome e o preço na página da loja. Mande de novo com o nome do produto e o preço junto do link.');
  if (composed) offerText = composed.text;
  const built = await build(offerText);
  if (built.ok && composed?.info && built.links?.[0]?.store && !/\((Amazon|Mercado Livre|Shopee|Magazine Luiza|AliExpress)\)/.test(built.text)) {
    built.text = built.text.replace(/^\*(.+?)\*/, `*$1 (${STORE_NAME[built.links[0].store] || built.links[0].store})*`);
  }
  if (!built.ok) {
    if (built.waiting) return reply('🔒 Esse link é travado (desconto.games / encurtador do outro grupo). Resolva no painel (Feed → 🔓) ou mande o link direto da loja.');
    return reply(`Não consegui converter: ${built.reason || 'sem link de loja afiliada'}.`);
  }
  // Foto que VOCÊ mandou junto (não encaminhada) vale; a encaminhada do outro grupo tem a marca deles, então busca a da loja
  let image = null;
  if (msg.mediaType === 'image' && !msg.forwarded && msg.getMedia) image = await msg.getMedia().catch(() => null);
  if (!image) image = await makeImage(built, offerText);
  const item = { text: offerText, built, image, targets: c.targets, at: Date.now() };
  if (c.autoSend && c.targets.length) {
    const sent = await post(wa, item, c.targets);
    return reply(sent.length ? `✅ Convertido e postado em: ${sent.map((j) => targetName(wa, j)).join(', ')}` : '⚠️ Não consegui postar.');
  }
  pending.set(msg.jid, item);
  return sendPreview(wa, msg.jid, item, reply);
}

async function sendPreview(wa, jid, item, reply, note = '') {
  await reply(`${note ? note + '\n' : ''}Prévia (é assim que vai para o grupo):`);
  await reply(item.built.text, item.image, true);
  const opts = item.targets.map((t, i) => `*${i + 1}* – ${targetName(wa, t)}`).join('\n');
  const lines = [
    item.targets.length ? `Para onde posto?\n${opts}\n*T* – todos acima` : 'Nenhum grupo padrão configurado (painel → WhatsApp → Robô no privado).',
    '*X* – cancelar',
    item.image ? '_Para trocar a imagem, mande outra foto (não encaminhada)._' : '_Não achei foto do produto: mande uma foto agora, ou responda o grupo para postar só com o texto._',
  ];
  return reply(lines.join('\n'));
}
