// "Produtos selecionados para você" do Programa de Afiliados do Mercado Livre → Feed de Ofertas.
// É a mesma lista do painel de afiliados (com foto, preço, desconto e produtos com comissão).
// Usa a sessão da sua conta (o cookie do ML colado em Programas de Afiliado).
import { db, logEvent } from './db.js';
import { getConfig } from './store.js';
import { normalizeCookie, UA, mlItemId } from './links.js';
import { addOffer } from './feed.js';
import { alert } from './alerts.js';

const HUB = 'https://www.mercadolivre.com.br/affiliate-program/api/hub/search?is_affiliate=true&device=desktop';

function comp(card, type) {
  return (card.components || []).find((c) => c.type === type)?.[type];
}

export function parseHubCard(card) {
  const meta = card.metadata || {};
  const title = comp(card, 'title')?.text;
  const price = comp(card, 'price') || {};
  const picId = card.pictures?.pictures?.[0]?.id;
  if (!title || !meta.url) return null;
  const cur = price.current_price?.value ?? null;
  const prev = price.previous_price?.value ?? null;
  const disc = Number((price.discount_label?.text || '').match(/(\d+)%/)?.[1]) || (cur && prev ? Math.round((1 - cur / prev) * 100) : null);
  const inst = price.installments;
  let installments = null;
  if (inst?.text) {
    const vals = Object.fromEntries((inst.values || []).map((v) => [v.key, v.label?.text ?? (v.price ? 'R$ ' + Number(v.price.value).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '')]));
    installments = inst.text.replace(/\{(\w+)\}/g, (m, k) => vals[k] ?? '').replace(/\s+/g, ' ').replace(/^ou\s+/i, '').trim();
    installments = installments.replace(/^R\$ [\d.,]+ em /, 'em ');
  }
  const url = 'https://' + String(meta.url).replace(/^https?:\/\//, '');
  return {
    title, price: cur, oldPrice: prev && prev > (cur || 0) ? prev : null, discount: disc, installments,
    productUrl: url, image: picId ? `https://http2.mlstatic.com/D_NQ_NP_2X_${picId}-O.webp` : null,
    mlId: meta.product_id || meta.id || mlItemId(url),
  };
}

export async function fetchHubPage(cookie, offset = 0) {
  const res = await fetch(HUB, {
    method: 'POST',
    headers: {
      cookie, 'content-type': 'application/json', accept: 'application/json', 'user-agent': getConfig().credentials.mercadolivre?.userAgent || UA,
      origin: 'https://www.mercadolivre.com.br', referer: 'https://www.mercadolivre.com.br/afiliados/hub',
    },
    body: JSON.stringify(offset ? { offset } : {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  if (res.status >= 300 && res.status < 400) throw new Error('sessão do Mercado Livre expirada (o ML pediu login de novo)');
  if (res.status === 401 || res.status === 403) throw new Error(`sessão do Mercado Livre expirada (${res.status})`);
  const j = await res.json().catch(() => null);
  const cards = j?.polycard_client_model?.polycards;
  if (!Array.isArray(cards)) throw new Error(`resposta inesperada do ML (${res.status})`);
  return { items: cards.map(parseHubCard).filter(Boolean), next: j.next_offset };
}

// Busca até `pages` páginas e põe no Feed o que for novo (ou mudou de preço)
export async function syncMlHub({ pages = 3 } = {}) {
  const cfg = getConfig();
  const cookie = normalizeCookie(cfg.credentials.mercadolivre?.cookie);
  if (!cookie) throw new Error('cole o cookie da sessão do Mercado Livre em Programas de Afiliado');
  let offset = 0;
  let added = 0;
  for (let p = 0; p < pages; p++) {
    const { items, next } = await fetchHubPage(cookie, offset);
    for (const it of items) {
      const key = it.mlId ? `ml:${String(it.mlId).replace(/[^A-Z0-9]/gi, '').toUpperCase()}` : null;
      const dup = key && db.prepare('SELECT id FROM offers WHERE product_key = ? AND price = ? AND created_at > ?').get(key, it.price, Date.now() - 24 * 3600000);
      if (dup) continue;
      addOffer({
        source: 'ml_hub', sourceName: 'ML · Produtos selecionados', title: it.title, store: 'mercadolivre', price: it.price,
        oldPrice: it.oldPrice, discount: it.discount, installments: it.installments, image: it.image, productUrl: it.productUrl,
        productKey: key, status: 'ok',
      });
      added++;
    }
    if (!next || !items.length) break;
    offset = next;
  }
  return added;
}

export class MlHubRunner {
  start() {
    const run = async () => {
      const c = getConfig().mlHub || {};
      if (!c.enabled) return;
      try {
        const n = await syncMlHub({ pages: Number(c.pages || 3) });
        if (n) logEvent('feed', `ML Produtos selecionados: ${n} ofertas novas`);
      } catch (e) {
        logEvent('feed', 'ML Produtos selecionados falhou', { error: e.message });
        if (/sess[aã]o/.test(e.message)) alert('ml', 'A sessão do Mercado Livre expirou: os "Produtos selecionados" pararam de chegar. Cole o cookie de novo em Programas de Afiliado.');
      }
    };
    setTimeout(run, 20000);
    setInterval(run, Math.max(10, Number(getConfig().mlHub?.intervalMin || 30)) * 60000).unref();
  }
}
