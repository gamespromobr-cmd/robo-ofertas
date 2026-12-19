// Conector de IA (MCP): use o robô de dentro do Claude ou do Muse, conversando.
// Endereço: https://SEU-SITE/sistema/mcp/<chave>. A chave fica em data/mcp-token (painel → Configurações → Assistente de IA).
// Protocolo MCP "Streamable HTTP" sem estado: cada POST é uma chamada JSON-RPC e a resposta vem em JSON.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, getConfig } from './store.js';
import { db } from './db.js';
import { build, makeImage, composeFromLink, post, targetName } from './chatbot.js';
import { publishOffer, queueSummary } from './publish.js';
import { performance } from './analytics.js';

const TOKEN_FILE = path.join(DATA_DIR, 'mcp-token');
export function mcpToken({ rotate = false } = {}) {
  if (!rotate) { try { const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); if (t.length >= 32) return t; } catch { /* cria */ } }
  const t = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 });
  return t;
}

const drafts = new Map(); // id -> { text, built, image, at }
const STORE = { mercadolivre: 'Mercado Livre', amazon: 'Amazon', shopee: 'Shopee', magalu: 'Magazine Luiza', aliexpress: 'AliExpress' };
const brl = (v) => (v ? 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '');

function groupsList(wa) {
  const cfg = getConfig();
  const lists = (cfg.lists || []).map((l) => ({ id: 'list:' + l.id, nome: 'Lista: ' + l.name, grupos: l.jids.length }));
  const admin = (wa.listGroups?.() || []).filter((g) => g.isAdmin).map((g) => ({ id: g.jid, nome: g.subject, membros: g.size }));
  return [...lists, ...admin];
}
// Aceita o id do grupo ou o nome (ou parte dele)
function resolveTargets(wa, names = []) {
  const all = groupsList(wa);
  const out = [];
  for (const n of [].concat(names)) {
    const s = String(n).trim().toLowerCase();
    const hit = all.find((g) => g.id === n) || all.find((g) => g.nome.toLowerCase() === s) || all.find((g) => g.nome.toLowerCase().includes(s));
    if (!hit) throw new Error(`grupo não encontrado: "${n}". Use listar_grupos.`);
    out.push(hit.id);
  }
  return [...new Set(out)];
}

const TOOLS = [
  {
    name: 'listar_grupos',
    description: 'Lista os grupos de WhatsApp do Games Promo onde o robô é admin e as listas de disparo. Use antes de postar para saber os nomes.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: ({ wa }) => ({ grupos: groupsList(wa) }),
  },
  {
    name: 'preparar_oferta',
    description: 'Converte uma oferta para os links de afiliado do Games Promo SEM postar. Aceita só o link do produto (o robô busca nome, preço e foto) ou a mensagem inteira de outro grupo (troca todos os links). Devolve o texto final e um rascunho_id para postar_oferta. Mostre o texto ao usuário e peça confirmação antes de postar.',
    inputSchema: { type: 'object', properties: { mensagem: { type: 'string', description: 'Link do produto/cupom ou a mensagem completa da oferta' } }, required: ['mensagem'] },
    run: async ({ args }) => {
      let text = String(args.mensagem || '').trim();
      if (!/https?:\/\/\S+/.test(text)) throw new Error('a mensagem precisa ter pelo menos um link');
      const composed = await composeFromLink(text);
      if (composed?.failed) throw new Error('não consegui ler nome e preço na página da loja: mande o nome e o preço junto do link');
      if (composed) text = composed.text;
      const built = await build(text);
      if (!built.ok) {
        if (built.waiting) return { ok: false, motivo: 'link travado (desconto.games/encurtador do outro grupo). Resolva no painel (Feed → 🔓) ou mande o link direto da loja.' };
        return { ok: false, motivo: built.reason || 'sem link de loja afiliada' };
      }
      const image = await makeImage(built, text).catch(() => null);
      const id = crypto.randomBytes(4).toString('hex');
      drafts.set(id, { text, built, image, at: Date.now() });
      for (const [k, d] of drafts) if (Date.now() - d.at > 3600000) drafts.delete(k);
      return { ok: true, rascunho_id: id, texto_final: built.text, com_foto: !!image, links: (built.links || []).map((l) => ({ loja: STORE[l.store] || l.store, link: l.to })) };
    },
  },
  {
    name: 'postar_oferta',
    description: 'Posta no WhatsApp um rascunho criado por preparar_oferta. Publica de verdade nos grupos: só use depois que o usuário confirmar o texto e os grupos.',
    inputSchema: { type: 'object', properties: { rascunho_id: { type: 'string' }, grupos: { type: 'array', items: { type: 'string' }, description: 'Nomes ou ids dos grupos/listas (veja listar_grupos)' } }, required: ['rascunho_id', 'grupos'] },
    annotations: { destructiveHint: false, openWorldHint: true },
    run: async ({ wa, args }) => {
      const d = drafts.get(args.rascunho_id);
      if (!d) throw new Error('rascunho não encontrado ou expirado (1 h): rode preparar_oferta de novo');
      const targets = resolveTargets(wa, args.grupos);
      const sent = await post(wa, d, targets);
      drafts.delete(args.rascunho_id);
      return { postado_em: sent.map((j) => targetName(wa, j)) };
    },
  },
  {
    name: 'buscar_ofertas_feed',
    description: 'Busca ofertas no Feed do robô (o que chegou dos grupos monitorados e do garimpo), das mais novas para as mais antigas.',
    inputSchema: { type: 'object', properties: {
      busca: { type: 'string', description: 'Palavras do nome (ex.: "ps5", "dualsense")' },
      loja: { type: 'string', enum: ['mercadolivre', 'amazon', 'shopee', 'magalu', 'aliexpress'] },
      preco_max: { type: 'number' }, horas: { type: 'number', description: 'Últimas N horas (padrão 24)' }, limite: { type: 'number', description: 'Máx. 20' },
    } },
    annotations: { readOnlyHint: true },
    run: ({ args }) => {
      const where = ["created_at > ?", "status = 'ok'", "kind IS NOT 'campanha'"];
      const p = [Date.now() - Number(args.horas || 24) * 3600000];
      for (const w of String(args.busca || '').split(/\s+/).filter(Boolean)) { where.push('title LIKE ?'); p.push(`%${w}%`); }
      if (args.loja) { where.push('store = ?'); p.push(args.loja); }
      if (args.preco_max) { where.push('price <= ?'); p.push(Number(args.preco_max)); }
      let rows;
      try { rows = db.prepare(`SELECT id, title, store, price, old_price, coupon, badge, published_count, created_at FROM offers WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`).all(...p, Math.min(Number(args.limite) || 10, 20)); }
      catch { rows = db.prepare(`SELECT id, title, store, price, old_price, coupon, badge, published_count, created_at FROM offers WHERE ${where.filter((w) => !w.includes('kind')).join(' AND ')} ORDER BY created_at DESC LIMIT ?`).all(...p, Math.min(Number(args.limite) || 10, 20)); }
      return { ofertas: rows.map((o) => ({ id: o.id, nome: o.title, loja: STORE[o.store] || o.store, preco: brl(o.price), antes: brl(o.old_price), cupom: o.coupon || '', selo: o.badge || '', ja_postada: o.published_count > 0, chegou: new Date(o.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) })) };
    },
  },
  {
    name: 'publicar_do_feed',
    description: 'Coloca ofertas do Feed (ids de buscar_ofertas_feed) na Fila de Envios para os grupos escolhidos, no modelo e com a arte do Games Promo. Publica de verdade: confirme com o usuário antes.',
    inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'number' } }, grupos: { type: 'array', items: { type: 'string' } } }, required: ['ids', 'grupos'] },
    annotations: { openWorldHint: true },
    run: async ({ wa, args }) => {
      const targets = resolveTargets(wa, args.grupos);
      const out = [];
      for (const id of [].concat(args.ids).slice(0, 10)) {
        try { await publishOffer(Number(id), { targets, origin: 'manual' }); out.push({ id, ok: true }); } catch (e) { out.push({ id, ok: false, erro: e.message }); }
      }
      return { resultado: out, grupos: targets.map((j) => targetName(wa, j)) };
    },
  },
  {
    name: 'ver_fila',
    description: 'Mostra quantas mensagens estão na Fila de Envios por situação (pendente, enviada, erro).',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: () => ({ fila: queueSummary() }),
  },
  {
    name: 'ver_cliques',
    description: 'Cliques nos links do Games Promo no período: total, por dia, por grupo, por loja e as ofertas mais clicadas.',
    inputSchema: { type: 'object', properties: { dias: { type: 'number', description: 'Últimos N dias (padrão 7)' } } },
    annotations: { readOnlyHint: true },
    run: ({ wa, args }) => {
      const d = Math.min(Math.max(Number(args.dias) || 7, 1), 90);
      const day = (t) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
      const r = performance({ from: day(Date.now() - (d - 1) * 86400000), to: day(Date.now()) });
      return {
        total: r.total, por_dia_media: r.perDay,
        por_dia: r.byDay.map((x) => ({ dia: x.d, cliques: x.grupo + x.sem })),
        por_grupo: r.groups.slice(0, 10).map((g) => ({ grupo: g.target ? targetName(wa, g.target) : 'sem grupo (site/outros)', cliques: g.n, pct: g.share })),
        por_loja: r.stores.map((s) => ({ loja: STORE[s.store] || s.store || 'outra', cliques: s.n })),
        mais_clicadas: r.top.slice(0, 10).map((t) => ({ oferta: t.title, loja: STORE[t.store] || t.store, cliques: t.n })),
      };
    },
  },
  {
    name: 'status_robo',
    description: 'Situação do robô: WhatsApp conectado, mensagens aguardando link/foto e fila.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: ({ wa }) => {
      let aguardando = null;
      try { aguardando = db.prepare('SELECT COUNT(*) n FROM mirror_waiting').get().n; } catch { /* outra base */ }
      return { whatsapp: wa.status, numero: wa.me?.id?.split('@')[0]?.split(':')[0], grupos_admin: (wa.listGroups?.() || []).filter((g) => g.isAdmin).length, aguardando_link_ou_foto: aguardando, fila: queueSummary() };
    },
  },
];

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const err = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(wa, msg) {
  const { id, method, params = {} } = msg || {};
  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: params.protocolVersion || '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'games-promo-robo', title: 'Games Promo – Robô de Ofertas', version: '1.0.0' },
      instructions: 'Robô de ofertas do Games Promo (WhatsApp). Para postar uma oferta: preparar_oferta → mostre o texto ao usuário → postar_oferta só depois que ele confirmar. Os nomes dos grupos vêm de listar_grupos. Responda em português.',
    });
  }
  if (method === 'ping') return ok(id, {});
  if (method === 'tools/list') return ok(id, { tools: TOOLS.map(({ run, ...t }) => t) });
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) return err(id, -32602, `ferramenta desconhecida: ${params.name}`);
    try {
      const data = await tool.run({ wa, args: params.arguments || {} });
      return ok(id, { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }], structuredContent: data });
    } catch (e) {
      return ok(id, { content: [{ type: 'text', text: `Erro: ${e.message}` }], isError: true });
    }
  }
  if (method?.startsWith('notifications/')) return null;
  return err(id ?? null, -32601, `método não suportado: ${method}`);
}

export function mcpHandler(wa) {
  return async (req, res) => {
    const t = mcpToken();
    const given = String(req.params.token || '');
    if (given.length !== t.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(t))) return res.status(404).json({ error: 'not found' });
    if (req.method === 'GET') return res.status(405).set('allow', 'POST').end();
    if (req.method === 'DELETE') return res.status(200).end();
    const body = req.body;
    const batch = Array.isArray(body);
    const out = [];
    for (const m of batch ? body : [body]) { const r = await handle(wa, m); if (r && m?.id !== undefined) out.push(r); }
    if (!out.length) return res.status(202).end();
    res.json(batch ? out : out[0]);
  };
}
