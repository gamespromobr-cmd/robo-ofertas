// Alertas para o seu WhatsApp pessoal (número em Configurações → Preferências).
import { getConfig } from './store.js';
import { logEvent } from './db.js';

let wa = null;
const last = new Map();
export function setAlertSender(instance) {
  wa = instance;
}

// Manda no máximo um alerta do mesmo tipo a cada 6 horas
export async function alert(kind, text) {
  logEvent('alerta', text, { kind });
  const cfg = getConfig().alerts || {};
  const flag = { ml: 'mlSession', amazon: 'mlSession', fila: 'queueFailures', grupos: 'groupsFull', duplicada: 'duplicates' }[kind];
  if (!cfg.phone || (flag && cfg[flag] === false)) return;
  if (Date.now() - (last.get(kind) || 0) < 6 * 3600000) return;
  if (!wa || wa.status !== 'conectado') return;
  last.set(kind, Date.now());
  const jid = `${String(cfg.phone).replace(/\D/g, '')}@s.whatsapp.net`;
  try {
    await wa.sock.sendMessage(jid, { text: `🤖 *Robô de Ofertas*\n${text}` });
  } catch (e) {
    console.error('[alerta]', e.message);
  }
}
