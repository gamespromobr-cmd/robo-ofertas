// Ofertas do dia no site (WordPress /ofertas), automático: X por loja por dia, em horários fixos
// (padrão 12h e 19h, horário de Brasília), intercalando Mercado Livre, Amazon e Shopee.
// Só entram ofertas completas: foto da loja, preço, link de afiliado e descrição.
import { db, logEvent } from './db.js';
import { getConfig } from './store.js';
import { ensureAffiliate, publicLink, photoPolicy } from './publish.js';
import { publishToWordpress } from './wp.js';

export const DEFAULT_SITE_DAILY = { enabled: true, perStore: { amazon: 5, mercadolivre: 5, shopee: 5 }, slots: [12, 19], minDiscount: 0, fillOthers: true };
const ORDER = ['mercadolivre', 'amazon', 'shopee'];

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

// Quantas já deveriam ter saído até agora: a cota do dia é dividida entre os horários (5 em 2 horários = 3 + 2)
export function allowedNow(quota, cfg, h = today().getHours() + today().getMinutes() / 60) {
  const slots = (cfg.slots?.length ? cfg.slots : [12, 19]).map(Number).sort((a, b) => a - b);
  const passed = slots.filter((s) => h >= s).length;
  return passed ? Math.round((quota * passed) / slots.length) : 0;
}

function candidates(store, cfg) {
  // Só o que JÁ FOI para o grupo (publicado pelo Feed, pelo divulgador ou pelo espelhamento)
  const rows = db.prepare(`SELECT * FROM offers WHERE store = ? AND status = 'ok' AND wp_post_id IS NULL AND price IS NOT NULL
      AND product_url IS NOT NULL AND published_count > 0 AND COALESCE(kind, '') != 'campanha' AND created_at > ? ORDER BY
      CASE badge WHEN 'imperdivel' THEN 0 WHEN 'excelente' THEN 1 WHEN 'bom' THEN 2 ELSE 3 END,
      COALESCE(discount, 0) DESC, created_at DESC LIMIT 40`).all(store, Date.now() - 24 * 3600000);
  return rows.map((o) => photoPolicy(o)).filter((o) => (o.image_url || o.image_path) && (o.discount || 0) >= (Number(cfg.minDiscount) || 0) && o.title && o.title.length > 8);
}

async function postOne(o, store) {
  try {
    const aff = await ensureAffiliate(o);
    const fresh = photoPolicy(db.prepare('SELECT * FROM offers WHERE id = ?').get(o.id));
    await publishToWordpress(fresh, aff, publicLink(aff, fresh));
    db.prepare('UPDATE offers SET wp_posted_at = ? WHERE id = ?').run(Date.now(), o.id);
    logEvent('site', `oferta do dia no site: ${o.title}`, { store });
    return true;
  } catch (e) {
    // Sem link de afiliado ou foto que não carrega: marca para não tentar de novo e passa para a próxima
    db.prepare("UPDATE offers SET resolve_note = COALESCE(resolve_note,'') || ? WHERE id = ?").run(` · site: ${e.message}`.slice(0, 200), o.id);
    db.prepare('UPDATE offers SET wp_post_id = -1 WHERE id = ?').run(o.id);
    logEvent('site', 'falha ao publicar no site', { offerId: o.id, error: e.message });
    if (/401|403|senha|password|rest_/i.test(e.message)) throw e; // problema no WordPress: para tudo
    return false;
  }
}

// Publica o que falta para o horário, intercalando ML → Amazon → Shopee. Loja sem oferta pronta (ex.: Shopee ainda
// sem API) tem a vaga preenchida pelas outras, para o site não ficar vazio.
export async function runSiteDaily({ force = false } = {}) {
  const g = getConfig();
  const cfg = { ...DEFAULT_SITE_DAILY, ...(g.siteDaily || {}) };
  if (!cfg.enabled || !g.wordpress?.enabled) return 0;
  const { stores } = siteDailyStatus();
  const need = {};
  for (const st of ORDER) if (stores[st]) need[st] = Math.max(0, (force ? stores[st].quota : allowedNow(stores[st].quota, cfg)) - stores[st].done);
  let posted = 0;
  const used = new Set();
  const pick = (st) => candidates(st, cfg).find((o) => !used.has(o.id));
  for (let round = 0; round < 60; round++) {
    let did = false;
    for (const st of ORDER) {
      if (!need[st]) continue;
      let o;
      while ((o = pick(st))) {
        used.add(o.id);
        if (await postOne(o, st)) { need[st]--; posted++; did = true; break; }
      }
      if (!o) need[st] = 0; // sem oferta pronta dessa loja agora
    }
    if (!did) break;
  }
  // Vagas que sobraram (ex.: Shopee sem oferta): completa o total do horário intercalando as outras lojas
  if (cfg.fillOthers !== false) {
    const totalQuota = Object.values(stores).reduce((a, x) => a + x.quota, 0);
    const doneTotal = Object.values(stores).reduce((a, x) => a + x.done, 0);
    let rest = (force ? totalQuota : allowedNow(totalQuota, cfg)) - doneTotal - posted;
    for (let i = 0; rest > 0 && i < 40; i++) {
      let did = false;
      for (const st of ORDER) {
        if (rest <= 0) break;
        const o = pick(st);
        if (!o) continue;
        used.add(o.id);
        if (await postOne(o, st)) { rest--; posted++; did = true; }
      }
      if (!did) break;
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
