// Ponto de entrada: WhatsApp + Feed + espelhamento + fila + divulgador automático + painel.
import { WhatsApp } from './wa.js';
import { Mirrorer } from './mirror.js';
import { createServer } from './server.js';
import { getConfig, saveConfig } from './store.js';
import { db } from './db.js';
import { ingestMessage, recategorizeOld, backfillAmazonPhotos, crossMatchAll, resetGroupPhotos } from './feed.js';
import { QueueWorker } from './publish.js';
import { AutomationRunner } from './automations.js';
import { MlHubRunner } from './mlhub.js';
import { PhotoRunner } from './photos.js';
import { SiteRunner } from './siteauto.js';
import { HealthRunner } from './health.js';
import { cleanup } from './db.js';
import { setAlertSender } from './alerts.js';

const PORT = Number(process.env.PORT || 3100);
const HOST = process.env.HOST || '127.0.0.1';

let mirrorer;
const wa = new WhatsApp({
  onGroupMessage: async (msg) => {
    // Baixa a foto uma vez só, mesmo que o espelhamento e o Feed usem
    let mediaPromise;
    const getMedia = msg.getMedia ? () => (mediaPromise ||= msg.getMedia()) : null;
    const m = { ...msg, getMedia };
    const cfg = getConfig();
    const monitored = new Set([...(cfg.feedSources || []), ...cfg.mirrors.filter((x) => x.enabled).flatMap((x) => x.sources)]);
    // "Monitorar todos": todo grupo em que o número não é admin (os grupos de ofertas dos outros) entra no Feed
    const g = wa.groups.get(msg.source);
    const own = new Set([...(cfg.lists || []).flatMap((l) => l.jids), ...cfg.mirrors.flatMap((x) => x.targets)]);
    const auto = cfg.feedAllGroups !== false && g && !g.isAdmin && !own.has(msg.source) && !(cfg.feedExclude || []).includes(msg.source);
    if (monitored.has(msg.source) || auto) {
      ingestMessage({ ...m, sourceName: wa.groups.get(msg.source)?.subject || msg.source }).catch((e) => console.error('[feed]', e));
    }
    await mirrorer.onGroupMessage(m);
  },
});
mirrorer = new Mirrorer({ sendToGroup: (jid, payload) => wa.sendToGroup(jid, payload) });

setAlertSender(wa);
recategorizeOld();
backfillAmazonPhotos();
if (!getConfig().migrations?.headerDefault) {
  // Visual padrão das ofertas: foto do produto centralizada com o cabeçalho da marca em cima
  const c = getConfig();
  saveConfig({ ...c, images: { ...(c.images || {}), mode: 'arte', template: 'cabecalho' }, migrations: { ...(c.migrations || {}), headerDefault: true } });
}
// Links longos do ML gerados antes: refaz na próxima publicação (sai o meli.la ou o link compacto)
db.prepare("UPDATE offers SET affiliate_url = NULL WHERE store = 'mercadolivre' AND affiliate_url IS NOT NULL AND affiliate_url NOT LIKE '%meli.la%' AND length(affiliate_url) > 110").run();
if (!getConfig().migrations?.siteDaily) {
  // Site passa a receber as "ofertas do dia" (cota por loja) em vez de toda oferta publicada nos grupos
  const c = getConfig();
  saveConfig({ ...c, wordpress: { ...c.wordpress, auto: false }, migrations: { ...(c.migrations || {}), siteDaily: true } });
}
setTimeout(() => import('./feed.js').then((m) => console.log(`[memória] ${m.rememberCrossMatched()} links travados lembrados`)).catch(() => {}), 8000);
if (!getConfig().migrations?.campaigns2) {
  setTimeout(() => import('./feed.js').then((m) => console.log(`[migração] ${m.unclassifyWrongCampaigns()} ofertas voltaram a ser produto`)).catch(() => {}), 5000);
  saveConfig({ ...getConfig(), migrations: { ...(getConfig().migrations || {}), campaigns2: true } });
}
if (!getConfig().migrations?.campaigns) {
  import('./feed.js').then((m) => m.reclassifyCampaigns()).then((n) => console.log(`[migração] ${n} posts viraram campanha`)).catch(() => {});
  saveConfig({ ...getConfig(), migrations: { ...(getConfig().migrations || {}), campaigns: true } });
}
if (!getConfig().migrations?.groupPhotosReset) {
  console.log('[feed] fotos de grupo apagadas:', resetGroupPhotos());
  saveConfig({ ...getConfig(), migrations: { ...(getConfig().migrations || {}), groupPhotosReset: true } });
}
console.log('[feed] ofertas com link protegido resolvidas por outra fonte:', crossMatchAll());
const app = createServer({ wa });
app.listen(PORT, HOST, () => console.log(`[painel] ouvindo em http://${HOST}:${PORT}${process.env.BASE_PATH || ''}/`));

wa.start().catch((e) => console.error('[wa] falha ao iniciar:', e));
new QueueWorker({ wa }).start();
new AutomationRunner().start();
new MlHubRunner().start();
new PhotoRunner().start();
new SiteRunner().start();
new HealthRunner(wa).start();
try { cleanup(); } catch (e) { console.error("[limpeza]", e.message); }
setInterval(cleanup, 6 * 3600000).unref();

process.on('unhandledRejection', (e) => console.error('[erro]', e));
