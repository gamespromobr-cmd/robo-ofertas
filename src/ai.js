// IA do robô (Muse / ChatGPT / Claude): você ensina, olhando posts reais do grupo de origem,
// o que manter e o que tirar de cada mensagem (e quando usar a imagem deles). As regras ficam salvas
// por grupo e passam a valer nos próximos posts. A IA só ESCOLHE linhas: nunca reescreve texto, link ou preço.
import { getConfig } from './store.js';
import { db as mdb } from './db.js';

mdb.exec(`CREATE TABLE IF NOT EXISTS ai_rules (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, rule TEXT, created_at INTEGER, active INTEGER DEFAULT 1)`);

export const PROVIDERS = {
  meta: { name: 'Muse (Meta)', base: 'https://api.meta.ai/v1', model: 'muse-spark-1.1', kind: 'openai' },
  openai: { name: 'ChatGPT (OpenAI)', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini', kind: 'openai' },
  anthropic: { name: 'Claude (Anthropic)', base: 'https://api.anthropic.com/v1', model: 'claude-haiku-5-5', kind: 'anthropic' },
};

export function aiConfig() {
  const c = getConfig().ai || {};
  const p = PROVIDERS[c.provider] || PROVIDERS.meta;
  return { provider: c.provider || 'meta', key: c.apiKey || '', model: c.model || p.model, base: p.base, kind: p.kind, enabled: c.enabled !== false && !!c.apiKey };
}

// Uma chamada à IA. image: Buffer (jpg/png) opcional. Devolve o texto da resposta.
export async function askAI({ system, messages, image, maxTokens = 700, timeoutMs = 25000 }) {
  const c = aiConfig();
  if (!c.key) throw new Error('configure a chave da IA em Configurações → Assistente de IA');
  const mime = image && image[0] === 0x89 ? 'image/png' : 'image/jpeg';
  const b64 = image ? image.toString('base64') : null;
  const msgs = messages.map((m, i) => ({ ...m }));
  const last = msgs[msgs.length - 1];
  if (c.kind === 'anthropic') {
    if (b64) last.content = [{ type: 'image', source: { type: 'base64', media_type: mime, data: b64 } }, { type: 'text', text: last.content }];
    const r = await fetch(`${c.base}/messages`, {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json', 'x-api-key': c.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: c.model, max_tokens: maxTokens, system, messages: msgs }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`IA: ${j.error?.message || r.status}`);
    return (j.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('');
  }
  if (b64) last.content = [{ type: 'text', text: last.content }, { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }];
  const r = await fetch(`${c.base}/chat/completions`, {
    method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${c.key}` },
    body: JSON.stringify({ model: c.model, max_tokens: maxTokens, temperature: 0.1, messages: [{ role: 'system', content: system }, ...msgs] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`IA: ${j.error?.message || r.status}`);
  return j.choices?.[0]?.message?.content || '';
}

function parseJson(s) {
  const m = String(s || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('a IA não respondeu no formato esperado');
  return JSON.parse(m[0]);
}

const numbered = (text) => String(text || '').split('\n').map((l, i) => `${i + 1}| ${l}`).join('\n');
// Linha com link ou preço nunca sai (a IA só pode tirar texto de divulgação/aviso)
const PROTECTED = /https?:\/\/|r\$\s?\d/i;

export function applyLines(text, { remover = [], manter = [] } = {}) {
  const lines = String(text || '').split('\n');
  const rm = new Set(remover.map(Number));
  const keep = new Set(manter.map(Number).filter((n) => !rm.has(n)).map((n) => (lines[n - 1] || '').trim()).filter(Boolean));
  const out = lines.filter((l, i) => !(rm.has(i + 1) && !PROTECTED.test(l)));
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), keep };
}

// ---- Regras ----
export function rulesFor(source) {
  return mdb.prepare("SELECT * FROM ai_rules WHERE active = 1 AND (source = ? OR source = '*') ORDER BY id").all(source || '');
}
export function listRules() { return mdb.prepare('SELECT * FROM ai_rules ORDER BY id DESC').all(); }
export function addRule({ source, kind, rule }) {
  if (!String(rule || '').trim()) throw new Error('regra vazia');
  const info = mdb.prepare('INSERT INTO ai_rules (source, kind, rule, created_at) VALUES (?, ?, ?, ?)').run(source || '*', kind === 'imagem' ? 'imagem' : 'texto', String(rule).trim().slice(0, 600), Date.now());
  return { id: info.lastInsertRowid };
}
export function delRule(id) { mdb.prepare('DELETE FROM ai_rules WHERE id = ?').run(Number(id)); return { ok: true }; }

const SYSTEM_BASE = `Você ajuda o Eduardo, dono do grupo de ofertas de games "Games Promo" no WhatsApp. Um robô copia ofertas de outros grupos (grupos de origem), troca os links pelos links de afiliado dele e posta no grupo dele.
Sua tarefa é decidir, linha a linha, o que da mensagem do grupo de origem vale para o grupo dele:
- MANTER: informação útil da oferta (nome do produto, preço, parcelamento, cupom, frete, avisos como compra internacional, taxas, ICMS, limite por CPF, validade).
- REMOVER: divulgação do grupo de origem (nome/marca do outro grupo, "siga", "marque", "entre no grupo", @perfis, sites de alerta deles, assinatura).
Você nunca reescreve o texto: só indica números de linhas. Linhas com link ou preço o robô nunca remove.`;

// Conversa no Feed Espelhamento: o Eduardo dá uma instrução sobre um post real
export async function chatAboutPost({ post, history = [], message, image }) {
  const rules = rulesFor(post.source).map((r) => `- [${r.kind}] ${r.rule}`).join('\n') || '(nenhuma ainda)';
  const system = `${SYSTEM_BASE}
Regras já salvas para este grupo:
${rules}

Responda SEMPRE só com um JSON:
{"resposta": "texto curto em português para o Eduardo",
 "remover": [números das linhas a tirar nesta mensagem],
 "manter": [números das linhas que precisam ficar],
 "manter_imagem": true/false/null (null se ele não falou de imagem),
 "regra": {"tipo": "texto" ou "imagem", "texto": "regra geral e reaproveitável para os próximos posts deste grupo, escrita de forma clara", "escopo": "grupo" ou "todos"} ou null}
Quando ele pedir para manter/tirar algo ou falar de um formato de imagem, proponha a "regra" generalizando (ex.: "Manter linhas sobre compra internacional, taxas e ICMS").`;
  const first = `Mensagem do grupo de origem (linhas numeradas):\n${numbered(post.text)}\n${image ? '\nA imagem que veio com a mensagem está anexada.' : '\n(sem imagem)'}`;
  const msgs = [{ role: 'user', content: first }, { role: 'assistant', content: '{"resposta":"Mensagem recebida. O que você quer manter ou tirar?","remover":[],"manter":[],"manter_imagem":null,"regra":null}' }];
  for (const h of history.slice(-8)) msgs.push({ role: h.role === 'ia' ? 'assistant' : 'user', content: String(h.text || '').slice(0, 1500) });
  msgs.push({ role: 'user', content: String(message || '').slice(0, 1500) });
  const raw = await askAI({ system, messages: msgs, image });
  const j = parseJson(raw);
  const preview = applyLines(post.text, { remover: j.remover || [], manter: j.manter || [] }).text;
  return { resposta: j.resposta || '', remover: j.remover || [], manter: j.manter || [], manter_imagem: j.manter_imagem ?? null, regra: j.regra?.texto ? j.regra : null, preview };
}

// Espelhamento: aplica as regras salvas num post novo. Devolve null se não há regra/IA (segue o filtro normal).
export async function applyRules({ source, text, getImage }) {
  const c = aiConfig();
  if (!c.enabled) return null;
  const rules = rulesFor(source);
  // Grupo marcado "Sempre passar pela IA": filtra mesmo sem regra própria (só com o padrão: tirar a divulgação do outro grupo)
  const always = (getConfig().aiGroups || []).includes(source);
  if (!rules.length && !always) return null;
  const imageRules = rules.filter((r) => r.kind === 'imagem');
  let image = null;
  if (imageRules.length && getImage) { try { image = await getImage(); } catch { image = null; } }
  const system = `${SYSTEM_BASE}
Regras do Eduardo para este grupo (siga à risca):
${rules.map((r) => `- [${r.kind}] ${r.rule}`).join('\n') || '(nenhuma: use só o critério padrão acima)'}

Responda SEMPRE só com um JSON: {"remover": [linhas], "manter": [linhas], "manter_imagem": true ou false}
"manter_imagem": true só se uma regra de imagem disser para usar a imagem do grupo de origem neste caso${image ? ' (a imagem está anexada)' : ''}.`;
  const raw = await askAI({ system, messages: [{ role: 'user', content: `Mensagem (linhas numeradas):\n${numbered(text)}${imageRules.length ? (image ? '\nImagem anexada.' : '\n(sem imagem)') : ''}` }], image: imageRules.length ? image : null, maxTokens: 300, timeoutMs: 20000 });
  const j = parseJson(raw);
  const r = applyLines(text, { remover: j.remover || [], manter: j.manter || [] });
  return { text: r.text, keep: r.keep, keepImage: !!(image && j.manter_imagem === true) };
}
