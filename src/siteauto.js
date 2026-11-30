// Ofertas do dia no site (WordPress /ofertas), automático: X por loja por dia, espalhadas ao longo do dia.
// Só entram ofertas completas: foto da loja, preço, link de afiliado e descrição.
import { db, logEvent } from './db.js';
import { getConfig } from './store.js';
import { ensureAffiliate, publicLink, photoPolicy } from './publish.js';
import { publishToWordpress } from './wp.js';

export const DEFAULT_SITE_DAILY = { enabled: true, perStore: { amazon: 5, mercadolivre: 5, shopee: 5 }, startHour: 8, endHour: 22, minDiscount: 0 };

const today = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
function dayStart() {
  const n = today();
  const offset = Date.now() - n.getTime(); // diferença do relógio do servidor para o horário de Brasília
  n.setHours(0, 0, 0, 0);
  return n.getTime() + offset;
}

export function siteDailyStatus() {
  const cfg = { ...DEFAULT_SITE_DAILY, ...(getConfig().siteDaily || {}) };
  const since = dayStart();
  const out = {};
  for (const [store, quota] of Object.entries(cfg.perStore || {})) {
    out[store] = { quota: Number(quota) || 0, done: db.prepare('SELECT COUNT(*) n FROM offers WHERE store = ? AND wp_posted_at >= ?').get(store, since).n };
  }
  return { cfg, stores: out };
}

// Quantas já deveriam ter saído até agora (espalha ao longo da janela do dia)
function allowedNow(quota, cfg) {
  const h = today().getHours() + today().getMinutes() / 60;
  const start = Number(cfg.startHour ?? 8);
  const end = Number(cfg.endHour ?? 22);
  if (h < start) return 0;
  if (h >= end) return quota;
  return Math.min(quota, Math.ceil(((h - start) / Math.max(1, end - start)) * quota));
}

function candidates(store, cfg) {
  const rows = db.prepare(`SELECT * FROM offers WHERE store = ? AND status = 'ok' AND wp_post_id IS NULL AND price IS NOT NULL
      AND product_url IS NOT NULL AND created_at > ? ORDER BY
      CASE badge WHEN 'imperdivel' THEN 0 WHEN 'excelente' THEN 1 WHEN 'bom' THEN 2 ELSE 3 END,
      COALESCE(discount, 0) DESC, created_at DESC LIMIT 40`).all(store, Date.now() - 24 * 3600000);
  return rows.map((o) => photoPolicy(o)).filter((o) => (o.image_url || o.image_path) && (o.discount || 0) >= (Number(cfg.minDiscount) || 0) && o.title && o.title.length > 8);
}

export async function runSiteDaily() {
  const g = getConfig();
  const cfg = { ...DEFAULT_SITE_DAILY, ...(g.siteDaily || {}) };
  if (!cfg.enabled || !g.wordpress?.enabled) return 0;
  const { stores } = siteDailyStatus();
  let posted = 0;
  for (const [store, s] of Object.entries(stores)) {
    if (s.done >= allowedNow(s.quota, cfg)) continue;
    for (const o of candidates(store, cfg)) {
      try {
        const aff = await ensureAffiliate(o);
        const fresh = photoPolicy(db.prepare('SELECT * FROM offers WHERE id = ?').get(o.id));
        await publishToWordpress(fresh, aff, publicLink(aff, fresh));
        db.prepare('UPDATE offers SET wp_posted_at = ? WHERE id = ?').run(Date.now(), o.id);
        logEvent('site', `oferta do dia no site: ${o.title}`, { store });
        posted++;
        break; // uma por loja por rodada: espalha ao longo do dia
      } catch (e) {
        // Sem link de afiliado ou foto que não carrega: marca para não tentar de novo e passa para a próxima
        db.prepare("UPDATE offers SET resolve_note = COALESCE(resolve_note,'') || ? WHERE id = ?").run(` · site: ${e.message}`.slice(0, 200), o.id);
        db.prepare('UPDATE offers SET wp_post_id = -1 WHERE id = ?').run(o.id);
        logEvent('site', 'falha ao publicar no site', { offerId: o.id, error: e.message });
      }
    }
  }
  return posted;
}

export class SiteRunner {
  start() {
    const run = () => runSiteDaily().catch((e) => console.error('[site]', e.message));
    setTimeout(run, 60000);
    setInterval(run, 10 * 60000).unref();
  }
}
