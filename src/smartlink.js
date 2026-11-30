// Link inteligente: um link só (gamespromo.com.br/r/grupos) para a bio e os anúncios.
// Leva cada pessoa para o primeiro grupo da lista que ainda tem vaga. Quando um enche, passa para o próximo sozinho.
// Avisa no seu WhatsApp quando os grupos estiverem quase cheios, para você criar um novo a tempo.
import { getConfig } from './store.js';
import { db, logEvent } from './db.js';
import { alert } from './alerts.js';

const WA_MAX = 1024; // limite do WhatsApp por grupo
const invites = new Map(); // jid -> { code, at }
let lastRefresh = 0;

export const DEFAULT_SMARTLINK = { enabled: false, groups: [], limit: 1000, warnPct: 90, fallback: '' };

async function freshSizes(wa) {
  // Atualiza o tamanho dos grupos no máximo a cada 10 min (evita limite de consultas do WhatsApp)
  if (Date.now() - lastRefresh > 10 * 60000) {
    lastRefresh = Date.now();
    try { await wa.refreshGroups(); } catch (e) { console.error('[link inteligente]', e.message); }
  }
}

async function inviteFor(wa, jid) {
  const c = invites.get(jid);
  if (c && Date.now() - c.at < 6 * 3600000) return c.code;
  const code = await wa.sock.groupInviteCode(jid); // precisa ser admin do grupo
  invites.set(jid, { code, at: Date.now() });
  return code;
}

export async function pickGroup(wa) {
  const cfg = { ...DEFAULT_SMARTLINK, ...(getConfig().smartLink || {}) };
  if (!cfg.enabled || !cfg.groups.length || wa.status !== 'conectado') return { url: cfg.fallback || null };
  await freshSizes(wa);
  const limit = Math.min(Number(cfg.limit) || 1000, WA_MAX);
  const list = cfg.groups.map((jid) => ({ jid, ...(wa.groups.get(jid) || { size: 0, subject: jid }) }))
    .sort((a, b) => String(a.subject).localeCompare(String(b.subject), 'pt-BR', { numeric: true }));
  const open = list.find((g) => g.size < limit && g.isAdmin !== false);
  // Aviso: o último grupo com vaga já passou do limite de alerta
  const room = list.filter((g) => g.size < limit);
  if (room.length <= 1 && (!room.length || room[0].size >= limit * (Number(cfg.warnPct) || 90) / 100)) {
    alert('grupos', room.length
      ? `Link inteligente: o último grupo com vaga ("${room[0].subject}") está com ${room[0].size}/${limit}. Crie um grupo novo e coloque na lista do link inteligente.`
      : `Link inteligente: todos os grupos da lista estão cheios (${limit}). Crie um grupo novo e coloque na lista.`);
  }
  if (!open) return { url: cfg.fallback || null, full: true };
  try {
    const code = await inviteFor(wa, open.jid);
    return { url: `https://chat.whatsapp.com/${code}`, group: open };
  } catch (e) {
    logEvent('link inteligente', 'não consegui o convite do grupo', { group: open.subject, error: e.message });
    return { url: cfg.fallback || null };
  }
}

export function countSmartClick(jid) {
  db.prepare('INSERT INTO clicks (code, at) VALUES (?, ?)').run(`grupos:${jid || 'sem-vaga'}`, Date.now());
}

export function smartStats(wa) {
  const cfg = { ...DEFAULT_SMARTLINK, ...(getConfig().smartLink || {}) };
  const since = Date.now() - 7 * 86400000;
  return cfg.groups.map((jid) => {
    const g = wa.groups.get(jid) || {};
    const clicks = db.prepare('SELECT COUNT(*) n FROM clicks WHERE code = ? AND at > ?').get(`grupos:${jid}`, since).n;
    return { jid, subject: g.subject || jid, size: g.size || 0, isAdmin: !!g.isAdmin, clicks7d: clicks };
  });
}
