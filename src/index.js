// Ponto de entrada: liga WhatsApp + espelhamento + painel.
import { WhatsApp } from './wa.js';
import { Mirrorer } from './mirror.js';
import { createServer } from './server.js';

const PORT = Number(process.env.PORT || 3100);
const HOST = process.env.HOST || '127.0.0.1';

let mirrorer;
const wa = new WhatsApp({ onGroupMessage: (msg) => mirrorer.onGroupMessage(msg) });
mirrorer = new Mirrorer({ sendToGroup: (jid, payload) => wa.sendToGroup(jid, payload) });

const app = createServer({ wa });
app.listen(PORT, HOST, () => console.log(`[painel] ouvindo em http://${HOST}:${PORT}${process.env.BASE_PATH || ''}/`));

wa.start().catch((e) => console.error('[wa] falha ao iniciar:', e));

process.on('unhandledRejection', (e) => console.error('[erro]', e));
