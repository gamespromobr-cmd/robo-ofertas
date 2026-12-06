// Leads: quem entra e sai dos seus grupos (eventos do WhatsApp) + tamanho dos grupos ao longo do tempo
import { db } from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS group_events (id INTEGER PRIMARY KEY, at INTEGER, jid TEXT, participant TEXT, phone TEXT, action TEXT);
CREATE INDEX IF NOT EXISTS group_events_at ON group_events(at);
CREATE INDEX IF NOT EXISTS group_events_p ON group_events(jid, participant);
CREATE TABLE IF NOT EXISTS group_sizes (at INTEGER, jid TEXT, n INTEGER);
CREATE INDEX IF NOT EXISTS group_sizes_at ON group_sizes(at);`);

// Evento do Baileys: { id: jid do grupo, participants: [string | {id, phoneNumber}], action: add|remove|promote|demote }
export function recordParticipants(ev, isMine) {
  if (!ev?.id || !['add', 'remove'].includes(ev.action)) return;
  if (isMine && !isMine(ev.id)) return; // só os seus grupos
  const now = Date.now();
  for (const p of ev.participants || []) {
    const id = typeof p === 'string' ? p : p?.id || '';
    const pn = typeof p === 'string' ? '' : p?.phoneNumber || '';
    const phone = (/@s\.whatsapp\.net$/.test(pn) ? pn : /@s\.whatsapp\.net$/.test(id) ? id : '').split('@')[0].split(':')[0];
    db.prepare('INSERT INTO group_events (at, jid, participant, phone, action) VALUES (?, ?, ?, ?, ?)').run(now, ev.id, id, phone || null, ev.action === 'add' ? 'entrou' : 'saiu');
  }
}

// Foto do tamanho dos grupos (no máximo 1 por hora por grupo)
export function snapshotSizes(groups) {
  const now = Date.now();
  for (const g of groups) {
    if (!g.isAdmin) continue;
    const last = db.prepare('SELECT at FROM group_sizes WHERE jid = ? ORDER BY at DESC LIMIT 1').get(g.jid);
    if (!last || now - last.at > 3600000) db.prepare('INSERT INTO group_sizes (at, jid, n) VALUES (?, ?, ?)').run(now, g.jid, g.size || 0);
  }
}

const DDD_UF = { 11: 'SP', 12: 'SP', 13: 'SP', 14: 'SP', 15: 'SP', 16: 'SP', 17: 'SP', 18: 'SP', 19: 'SP', 21: 'RJ', 22: 'RJ', 24: 'RJ', 27: 'ES', 28: 'ES',
  31: 'MG', 32: 'MG', 33: 'MG', 34: 'MG', 35: 'MG', 37: 'MG', 38: 'MG', 41: 'PR', 42: 'PR', 43: 'PR', 44: 'PR', 45: 'PR', 46: 'PR', 47: 'SC', 48: 'SC', 49: 'SC',
  51: 'RS', 53: 'RS', 54: 'RS', 55: 'RS', 61: 'DF', 62: 'GO', 64: 'GO', 63: 'TO', 65: 'MT', 66: 'MT', 67: 'MS', 68: 'AC', 69: 'RO', 71: 'BA', 73: 'BA', 74: 'BA', 75: 'BA', 77: 'BA',
  79: 'SE', 81: 'PE', 87: 'PE', 82: 'AL', 83: 'PB', 84: 'RN', 85: 'CE', 88: 'CE', 86: 'PI', 89: 'PI', 91: 'PA', 93: 'PA', 94: 'PA', 92: 'AM', 97: 'AM', 95: 'RR', 96: 'AP', 98: 'MA', 99: 'MA' };
const ufOf = (phone) => (phone && phone.startsWith('55') ? DDD_UF[Number(phone.slice(2, 4))] || null : phone ? 'Exterior' : null);

const DAY = 86400000;
const SP = 3 * 3600000;
const dayKey = (t) => new Date(t - SP).toISOString().slice(0, 10);

export function leadStats(q = {}, groups = []) {
  const from = q.from ? Date.parse(`${q.from}T00:00:00-03:00`) : Date.now() - 7 * DAY;
  const to = q.to ? Date.parse(`${q.to}T23:59:59.999-03:00`) : Date.now();
  const mine = groups.filter((g) => g.isAdmin && (!q.jid || g.jid === q.jid));
  const jids = new Set(mine.map((g) => g.jid));
  const inSet = (r) => jids.has(r.jid);
  const ev = db.prepare('SELECT * FROM group_events WHERE at BETWEEN ? AND ? ORDER BY at').all(from, to).filter(inSet);
  const entradas = ev.filter((e) => e.action === 'entrou');
  const saidas = ev.filter((e) => e.action === 'saiu');
  // Coorte: quem entrou no período e se saiu depois (até agora)
  let retidos = 0;
  let desist = 0;
  const stays = [];
  for (const e of entradas) {
    const out = db.prepare("SELECT at FROM group_events WHERE jid = ? AND participant = ? AND action = 'saiu' AND at > ? ORDER BY at LIMIT 1").get(e.jid, e.participant, e.at);
    if (out) { desist++; stays.push(out.at - e.at); } else retidos++;
  }
  const days = [];
  for (let t = Date.parse(`${dayKey(from)}T12:00:00-03:00`); dayKey(t) <= dayKey(to); t += DAY) days.push(dayKey(t));
  const byDay = Object.fromEntries(days.map((d) => [d, { entradas: 0, saidas: 0 }]));
  const byHour = Array.from({ length: 24 }, () => ({ entradas: 0, saidas: 0 }));
  for (const e of ev) {
    const k = e.action === 'entrou' ? 'entradas' : 'saidas';
    if (byDay[dayKey(e.at)]) byDay[dayKey(e.at)][k]++;
    byHour[new Date(e.at - SP).getUTCHours()][k]++;
  }
  // Evolução: soma do último tamanho conhecido de cada grupo, por dia
  const sizes = db.prepare('SELECT at, jid, n FROM group_sizes WHERE at <= ? ORDER BY at').all(to).filter(inSet);
  const lastByJid = new Map();
  let si = 0;
  const evolution = days.map((d) => {
    const end = Date.parse(`${d}T23:59:59.999-03:00`);
    while (si < sizes.length && sizes[si].at <= end) { lastByJid.set(sizes[si].jid, sizes[si].n); si++; }
    return { d, n: lastByJid.size ? [...lastByJid.values()].reduce((a, b) => a + b, 0) : null };
  });
  const ufs = new Map();
  for (const e of entradas) { const uf = ufOf(e.phone) || 'Desconhecido'; ufs.set(uf, (ufs.get(uf) || 0) + 1); }
  const perGroup = new Map(mine.map((g) => [g.jid, { jid: g.jid, subject: g.subject, size: g.size || 0, entradas: 0, saidas: 0 }]));
  for (const e of ev) { const g = perGroup.get(e.jid); if (g) g[e.action === 'entrou' ? 'entradas' : 'saidas']++; }
  return {
    membros: mine.reduce((a, g) => a + (g.size || 0), 0), grupos: mine.length,
    entradas: entradas.length, saidas: saidas.length, saldo: entradas.length - saidas.length,
    retidos, desistencias: desist, retencao: entradas.length ? Math.round((retidos / entradas.length) * 1000) / 10 : 0,
    tempoMedio: stays.length ? stays.reduce((a, b) => a + b, 0) / stays.length : null,
    byDay: days.map((d) => ({ d, ...byDay[d], saldo: byDay[d].entradas - byDay[d].saidas })), byHour, evolution,
    ufs: [...ufs.entries()].sort((a, b) => b[1] - a[1]).map(([uf, n]) => ({ uf, n })),
    ranking: [...perGroup.values()].sort((a, b) => b.size - a.size),
    eventos: ev.slice(-300).reverse().map((e) => ({ at: e.at, jid: e.jid, phone: e.phone ? `+${e.phone.slice(0, 4)} •••• ${e.phone.slice(-4)}` : 'número oculto pelo WhatsApp', uf: ufOf(e.phone), action: e.action })),
    desde: db.prepare('SELECT MIN(at) t FROM group_events').get().t,
  };
}
