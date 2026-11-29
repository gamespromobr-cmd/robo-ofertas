// Divulgador automático: de tempos em tempos escolhe a melhor oferta do Feed que passa nas regras e publica.
import { db, logEvent } from './db.js';
import { publishOffer } from './publish.js';
import { hasBlockedWord } from './text.js';

export const DEFAULT_AUTOMATION = {
  targets: [],              // grupos de destino
  stores: [],               // vazio = todas as lojas configuradas
  categories: [],           // vazio = todas
  onlyGames: false,         // só games, PC e hardware
  keywords: '',             // se preenchido, o título precisa ter uma destas (uma por linha)
  blockedWords: '',
  sourceGroups: [],         // vazio = qualquer grupo monitorado
  minDiscount: '', minPrice: '', maxPrice: '',
  badges: [],               // imperdivel | excelente | bom (vazio = qualquer)
  requireImage: false,
  includeSearchMatches: true, // aceitar ofertas achadas pela busca por nome
  maxAgeMin: 90,            // só ofertas que chegaram há até X minutos
  intervalMin: 10,          // espera mínima entre posts deste divulgador
  window: { enabled: true, from: 8, to: 23 },
  templateId: null,
  site: false,              // publicar também no site
  mode: 'publicar',         // publicar | curadoria (fica esperando aprovação)
  art: 'padrao',            // padrao (segue Templates → Imagem) | foto | cabecalho | arte
};

const BADGE_RANK = { imperdivel: 3, excelente: 2, bom: 1 };

function hourNow() {
  return Number(new Intl.DateTimeFormat('pt-BR', { hour: 'numeric', hour12: false, timeZone: 'America/Sao_Paulo' }).format(new Date()));
}

export function matchesRules(o, c) {
  if (o.status !== 'ok') return 'sem link pronto';
  if (c.stores?.length && !c.stores.includes(o.store)) return 'loja fora da regra';
  if (c.categories?.length && !c.categories.includes(o.category)) return 'categoria fora da regra';
  if (c.onlyGames && !o.is_games) return 'não é de games';
  if (c.sourceGroups?.length && !c.sourceGroups.includes(o.source_jid)) return 'grupo de origem fora da regra';
  if (c.minDiscount && !(o.discount >= Number(c.minDiscount))) return 'desconto baixo';
  if (c.minPrice && !(o.price >= Number(c.minPrice))) return 'preço abaixo do mínimo';
  if (c.maxPrice && !(o.price <= Number(c.maxPrice))) return 'preço acima do máximo';
  if (c.badges?.length && !c.badges.includes(o.badge)) return 'sem o selo exigido';
  if (c.requireImage && !o.image_path && !o.image_url) return 'sem foto';
  if (!c.includeSearchMatches && o.match_score) return 'achada pela busca';
  const kws = String(c.keywords || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (kws.length && !hasBlockedWord(o.title, kws)) return 'sem palavra-chave';
  if (hasBlockedWord(o.title, c.blockedWords)) return 'palavra bloqueada';
  return null;
}

export function listAutomations() {
  return db.prepare('SELECT * FROM automations ORDER BY id').all().map((a) => ({ ...a, config: { ...DEFAULT_AUTOMATION, ...JSON.parse(a.config) } }));
}

export function saveAutomation({ id, name, enabled, config }) {
  const json = JSON.stringify({ ...DEFAULT_AUTOMATION, ...config });
  if (id) db.prepare('UPDATE automations SET name=?, enabled=?, config=? WHERE id=?').run(name, enabled ? 1 : 0, json, id);
  else id = db.prepare('INSERT INTO automations (name, enabled, config) VALUES (?, ?, ?)').run(name, enabled ? 1 : 0, json).lastInsertRowid;
  return id;
}

// Mostra o que o divulgador postaria agora (sem postar)
export function previewAutomation(config, limit = 10) {
  const c = { ...DEFAULT_AUTOMATION, ...config };
  const rows = db.prepare('SELECT * FROM offers WHERE created_at > ? ORDER BY created_at DESC LIMIT 300').all(Date.now() - Number(c.maxAgeMin || 90) * 60000);
  return rows.map((o) => ({ id: o.id, title: o.title, store: o.store, price: o.price, badge: o.badge, motivo: matchesRules(o, c) }))
    .sort((a, b) => (a.motivo ? 1 : 0) - (b.motivo ? 1 : 0)).slice(0, limit);
}

export class AutomationRunner {
  start() {
    setInterval(() => this.tick().catch((e) => console.error('[divulgador]', e)), 30000).unref();
  }

  async tick() {
    for (const a of listAutomations()) {
      if (!a.enabled) continue;
      const c = a.config;
      if (!c.targets?.length) continue;
      const h = hourNow();
      if (c.window?.enabled) {
        const from = Number(c.window.from);
        const to = Number(c.window.to);
        const inside = from <= to ? h >= from && h <= to : h >= from || h <= to;
        if (!inside) continue;
      }
      const curadoria = c.mode === 'curadoria';
      if (!curadoria && a.last_post_at && Date.now() - a.last_post_at < Number(c.intervalMin || 10) * 60000) continue;

      const rows = db.prepare("SELECT * FROM offers WHERE status = 'ok' AND created_at > ? ORDER BY created_at DESC LIMIT 300")
        .all(Date.now() - Number(c.maxAgeMin || 90) * 60000);
      const posted = new Set(db.prepare('SELECT product_key FROM automation_posts WHERE automation_id = ? AND at > ?')
        .all(a.id, Date.now() - 86400000).map((r) => r.product_key));
      const candidates = rows.filter((o) => !matchesRules(o, c) && !posted.has(o.product_key || `id:${o.id}`))
        .sort((x, y) => (BADGE_RANK[y.badge] || 0) - (BADGE_RANK[x.badge] || 0) || (y.discount || 0) - (x.discount || 0) || y.created_at - x.created_at);

      if (curadoria) {
        for (const o of candidates.slice(0, 30)) {
          db.prepare("UPDATE offers SET curation = 'pendente', curation_automation = ? WHERE id = ? AND curation IS NULL").run(a.id, o.id);
          db.prepare('INSERT INTO automation_posts (automation_id, offer_id, product_key, at) VALUES (?, ?, ?, ?)').run(a.id, o.id, o.product_key || `id:${o.id}`, Date.now());
        }
        db.prepare('UPDATE automations SET last_run_at = ? WHERE id = ?').run(Date.now(), a.id);
        continue;
      }
      const art = c.art === 'arte' ? true : c.art === 'cabecalho' ? 'cabecalho' : c.art === 'foto' ? false : undefined;
      for (const o of candidates.slice(0, 3)) {
        try {
          const r = await publishOffer(o.id, { targets: c.targets, templateId: c.templateId, origin: `auto:${a.id}`, site: !!c.site, art });
          db.prepare('INSERT INTO automation_posts (automation_id, offer_id, product_key, at) VALUES (?, ?, ?, ?)').run(a.id, o.id, o.product_key || `id:${o.id}`, Date.now());
          if (r.queued) {
            db.prepare('UPDATE automations SET last_post_at = ?, last_run_at = ? WHERE id = ?').run(Date.now(), Date.now(), a.id);
            break;
          }
        } catch (e) {
          // Não deu para gerar o link: marca para não tentar de novo e passa para a próxima
          db.prepare('INSERT INTO automation_posts (automation_id, offer_id, product_key, at) VALUES (?, ?, ?, ?)').run(a.id, o.id, o.product_key || `id:${o.id}`, Date.now());
          db.prepare("UPDATE offers SET resolve_note = COALESCE(resolve_note,'') || ? WHERE id = ?").run(` · divulgador: ${e.message}`, o.id);
          logEvent('divulgador', e.message, { automation: a.id, offer: o.id });
        }
      }
      db.prepare('UPDATE automations SET last_run_at = ? WHERE id = ?').run(Date.now(), a.id);
    }
  }
}

// Curadoria: aprovar (publica com as regras do divulgador que separou) ou descartar
export async function decideCuration(ids, approve) {
  const results = [];
  for (const id of ids) {
    const o = db.prepare('SELECT * FROM offers WHERE id = ?').get(id);
    if (!o) continue;
    if (!approve) {
      db.prepare("UPDATE offers SET curation = 'descartada' WHERE id = ?").run(id);
      results.push({ id, ok: true });
      continue;
    }
    const a = listAutomations().find((x) => x.id === o.curation_automation);
    try {
      const c = a?.config || DEFAULT_AUTOMATION;
      const art = c.art === 'arte' ? true : c.art === 'cabecalho' ? 'cabecalho' : c.art === 'foto' ? false : undefined;
      const r = await publishOffer(id, { targets: c.targets, templateId: c.templateId, origin: `curadoria:${a?.id || ''}`, site: !!c.site, art });
      db.prepare("UPDATE offers SET curation = 'aprovada' WHERE id = ?").run(id);
      results.push({ id, ok: true, queued: r.queued });
    } catch (e) {
      results.push({ id, error: e.message });
    }
  }
  return results;
}
