// Tira da mensagem o que é divulgação do GRUPO DE ORIGEM (não da oferta):
// "Rede Low Games - Conseguiu comprar no precinho? Marque #LowGames nas redes pra gente saber!",
// "Siga nosso Instagram", "Entre no nosso grupo", @perfil, #hashtag...
// Duas formas: 1) frases típicas de autopromoção; 2) o robô APRENDE: linha sem link e sem preço que o mesmo
// grupo repete em várias mensagens diferentes é assinatura dele (rodapé), não informação da oferta.
// Avisos da oferta (frete, cupom, PIX, prazo de entrega, estoque) nunca são tirados.
import crypto from 'node:crypto';
import { db } from './db.js';
import { getConfig } from './store.js';

db.exec(`CREATE TABLE IF NOT EXISTS promo_lines (source TEXT, h TEXT, line TEXT, n INTEGER DEFAULT 0, last_msg TEXT, first_at INTEGER, last_at INTEGER, PRIMARY KEY (source, h))`);

const PROMO = /(marque\s+[#@]|[#@]\w+\s+nas\s+redes|nas redes (pra|para) (gente|n[oó]s)|conseguiu comprar|comprou\s?\?|siga[- ](a gente|n[oó]s|nosso|nossa|o perfil|a p[aá]gina|no insta)|nosso (grupo|canal|insta(gram)?|perfil|tiktok|site)|nossa (comunidade|p[aá]gina|rede)|entre (no|em nosso|para o) (grupo|canal)|convide (seus )?amigos|compartilhe (com|esse|este|o grupo|nosso)|indique (o grupo|nosso)|^\s*rede\s+[\w ]{2,30}\s*[-–:]|ative as notifica|fixe (o|nosso) grupo|link do (nosso )?grupo)/i;
// Informação da oferta que se repete em muitos posts mas é útil para quem compra (taxa, importação, ICMS, limite...)
const KEEP = /(frete|cupom|pix|parcel|sem juros|entrega|envio|estoque|pr[eé]-venda|lan[cç]amento|garantia|vendido|full|prime|app|aplicativo|desconto|off\b|r\$|internacional|importad|taxa|imposto|icms|tribut|nacional|carrinho|resgat|aplique|ativ[ea] o cupom|limite|por cpf|unidade|meli\+|exclusivo|assinante|lacrad|usado|seminovo|recondicionad|m[ií]dia f[ií]sica|c[oó]digo digital|dublad|legendad|portugu[eê]s|steelbook|edi[cç][aã]o|v[aá]lid|expira|acaba|esgot|at[eé] (as|às|o dia)|\d+\s*h\b|hoje|amanh[aã])/i;
const ONLY_TAGS = /^[\s#@\w.\-|·•]*$/;

const norm = (l) => String(l).replace(/[*_~`]/g, '').replace(/\p{Extended_Pictographic}|️/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const candidate = (n) => n.length >= 12 && n.length <= 180 && !/https?:|www\.|r\$\s?\d/.test(n);

// Aprende as linhas que se repetem (chamar uma vez por mensagem recebida)
export function learnPromo(source, text) {
  if (!source || !text) return;
  const msg = hash(norm(text));
  const now = Date.now();
  const up = db.prepare(`INSERT INTO promo_lines (source, h, line, n, last_msg, first_at, last_at) VALUES (?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(source, h) DO UPDATE SET n = CASE WHEN last_msg = excluded.last_msg THEN n ELSE n + 1 END, last_msg = excluded.last_msg, last_at = excluded.last_at`);
  for (const raw of String(text).split('\n')) {
    const n = norm(raw);
    if (candidate(n)) up.run(source, hash(n), n, msg, now, now);
  }
  if (Math.random() < 0.02) db.prepare('DELETE FROM promo_lines WHERE last_at < ?').run(now - 14 * 86400000);
}

function learned(source) {
  if (!source) return new Set();
  return new Set(db.prepare('SELECT h FROM promo_lines WHERE source = ? AND n >= 4 AND last_at > ?').all(source, Date.now() - 7 * 86400000).map((r) => r.h));
}

// Linha que é nome de produto/título: logo depois vem link ou preço, ou é o título do post, ou cita a loja.
// Essas NUNCA são tratadas como "assinatura que o grupo repete" (nome de jogo se repete muito nos grupos).
const STORE_NAME = /\((amazon|mercado livre|shopee|magalu|magazine luiza|kabum!?|aliexpress)\)|\b(ps[45]|playstation|xbox|switch|nintendo|pc)\b/i;
function looksLikeItem(lines, i) {
  if (STORE_NAME.test(lines[i])) return true;
  if (lines.slice(0, i).every((l) => !l.trim())) return true; // primeira linha = título
  for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) {
    if (!lines[j].trim()) continue;
    return /https?:\/\/|r\$\s?\d|👉/i.test(lines[j]);
  }
  return false;
}

export function isPromoLine(line, sourceSet = new Set(), ctx = null) {
  const n = norm(line);
  if (!n) return false;
  const extra = (getConfig().stripPhrases || []).map((p) => norm(p)).filter((p) => p.length >= 4);
  if (extra.some((p) => n.includes(p))) return true;
  if (/https?:|www\./i.test(line) || /r\$\s?\d/i.test(n)) return false;
  if (PROMO.test(n)) return true;
  if (/^([#@][\w.]+[\s,|·•]*)+$/.test(n) && ONLY_TAGS.test(n)) return true; // só hashtags/@perfis
  if (!KEEP.test(n) && sourceSet.has(hash(n)) && !(ctx && looksLikeItem(ctx.lines, ctx.i))) return true; // assinatura que o grupo repete
  return false;
}

// Devolve o texto sem as linhas de divulgação do grupo de origem
export function stripPromo(text, source, keep = new Set()) {
  if (!text) return text;
  const set = learned(source);
  const lines = String(text).split('\n');
  // keep: linhas que a IA (regras que você ensinou) mandou manter
  let out = lines.filter((l, i) => keep.has(l.trim()) || !isPromoLine(l, set, { lines, i }));
  // Sobra de formatação que ficou sozinha ("_- _", "* *", "—"): sai também
  if (out.length < lines.length) out = out.filter((l) => !l.trim() || /[\p{L}\p{N}]/u.test(l) || /\p{Extended_Pictographic}/u.test(l));
  out = out.join('\n');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

export function promoStats(source) {
  return db.prepare(`SELECT source, line, n FROM promo_lines WHERE n >= 4 AND last_at > ? ${source ? 'AND source = ?' : ''} ORDER BY n DESC LIMIT 60`)
    .all(...[Date.now() - 7 * 86400000, ...(source ? [source] : [])]);
}
