// Armazenamento simples em arquivos JSON (sem banco de dados para instalar).
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DEFAULT_CONFIG = {
  // Credenciais de afiliado por loja
  credentials: {
    amazon: { tag: '' },
    mercadolivre: { cookie: '', tag: '', endpoint: '' },
    shopee: { appId: '', secret: '', subId: '' },
    aliexpress: { appKey: '', appSecret: '', trackingId: '' },
    awin: { publisherId: '', token: '', overrides: '' },
    magalu: { store: '' },
  },
  // Seus dados para trocar @ e site
  profile: { instagram: '', site: '', offerPageBase: '', shortBase: '', defaultCta: '' },
  // Grupos cujas ofertas entram no Feed (além das origens dos espelhamentos)
  feedSources: [],
  // Como o link sai no grupo, por loja: 'curto' (seu domínio) ou 'direto'
  linkModes: { amazon: 'direto' },
  // Imagens das postagens: foto original ou arte (template de imagem)
  images: { mode: 'foto', template: 'noite', watermark: false, linkPreview: true, groupPhoto: 'nao_usar', header: '' },
  // Chamadas ({cta}): pelo selo de preço, pelas listas manuais ou manuais com selo de reserva
  cta: { source: 'manual_selo', upper: false },
  // Vitrine pública (Meu Site)
  vitrine: {
    enabled: true, title: 'Games Promo | Ofertas', description: 'As melhores ofertas de games, consoles e PC gamer, com link direto para a loja.',
    theme: 'escuro', showCategories: true, metaPixel: '', gtag: '',
    colors: { primary: '#22D3EE', secondary: '#0B1220' },
    social: { instagram: 'https://www.instagram.com/gamespromobr/', facebook: '', whatsapp: 'https://www.gamespromo.com.br/grupos/', telegram: '', youtube: '', x: '', twitch: '' },
  },
  // Alertas no WhatsApp (sessão do ML expirada, número desconectado, falhas na fila)
  alerts: { phone: '', mlSession: true, waDisconnected: true, queueFailures: true, duplicates: true },
  // Ofertas duplicadas: a primeira que chega sai; as outras esperam a sua decisão (expiram depois de X horas)
  // prioritySources fica sem valor até ser escolhida (o robô marca o Desconto em Games na primeira vez)
  duplicates: { enabled: true, hours: 12 },
  // Publicação no site (WordPress)
  wordpress: { enabled: false, url: 'https://www.gamespromo.com.br', user: '', appPassword: '', status: 'publish', metaMap: '{}', auto: false },
  // Espelhamentos
  mirrors: [],
  mlHub: { enabled: true, intervalMin: 30, pages: 3 }, // Produtos selecionados do ML no Feed
  extQueueHours: 12, // ofertas travadas esperam a extensão por até X horas
  smartLink: { enabled: false, groups: [], limit: 1000, warnPct: 90, fallback: '' },
  siteDaily: { enabled: true, perStore: { amazon: 5, mercadolivre: 5, shopee: 5 }, slots: [12, 19], minDiscount: 0, fillOthers: true },
  feedAllGroups: true, // Feed lê todos os grupos em que o número não é admin
  feedExclude: [], // grupos que não entram no Feed mesmo com "todos" ligado
  // Envio
  sending: { minDelaySec: 4, maxDelaySec: 9 },
};

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
  } catch {
    return structuredClone(fallback);
  }
}

function writeJson(file, data) {
  const target = path.join(DATA_DIR, file);
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, target);
}

function deepMerge(base, extra) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return extra ?? base;
  const out = { ...base };
  for (const k of Object.keys(extra || {})) {
    out[k] = k in base && typeof base[k] === 'object' && !Array.isArray(base[k]) && base[k] !== null
      ? deepMerge(base[k], extra[k])
      : extra[k];
  }
  return out;
}

let config = deepMerge(DEFAULT_CONFIG, readJson('config.json', {}));

export function getConfig() {
  return config;
}

export function saveConfig(next) {
  config = deepMerge(DEFAULT_CONFIG, next);
  writeJson('config.json', config);
  return config;
}

// ---- Histórico de ofertas (últimas N) ----
const HISTORY_MAX = 500;
let history = readJson('history.json', []);
let historyDirty = false;

export function addHistory(entry) {
  history.unshift({ at: new Date().toISOString(), ...entry });
  if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
  historyDirty = true;
}

export function getHistory() {
  return history;
}

// ---- Memória de repetição (chave -> timestamp) ----
let seen = readJson('seen.json', {});
let seenDirty = false;
const DAY = 24 * 60 * 60 * 1000;

export function wasSeen(key, windowMs = DAY) {
  const t = seen[key];
  return typeof t === 'number' && Date.now() - t < windowMs;
}

export function markSeen(key) {
  seen[key] = Date.now();
  seenDirty = true;
}

// ---- Páginas de oferta (para o modo "passa pelo site") ----
let offers = readJson('offers.json', {});
let offersDirty = false;

export function saveOffer(id, offer) {
  offers[id] = { ...offer, createdAt: Date.now() };
  offersDirty = true;
}

export function getOffer(id) {
  return offers[id];
}

function flush() {
  const now = Date.now();
  if (seenDirty) {
    for (const k of Object.keys(seen)) if (now - seen[k] > 2 * DAY) delete seen[k];
    writeJson('seen.json', seen);
    seenDirty = false;
  }
  if (historyDirty) {
    writeJson('history.json', history);
    historyDirty = false;
  }
  if (offersDirty) {
    for (const k of Object.keys(offers)) if (now - offers[k].createdAt > 30 * DAY) delete offers[k];
    writeJson('offers.json', offers);
    offersDirty = false;
  }
}

setInterval(flush, 5000).unref();
process.on('exit', flush);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    flush();
    process.exit(0);
  });
}

// Destinos: aceita JIDs de grupos e listas de disparo ("list:<id>"), que são lidas na hora do envio.
// Assim, um grupo novo colocado na lista passa a receber de tudo o que usa a lista.
export function expandTargets(targets = []) {
  const lists = getConfig().lists || [];
  const out = new Set();
  for (const t of targets || []) {
    if (String(t).startsWith('list:')) {
      const l = lists.find((x) => x.id === String(t).slice(5));
      for (const j of l?.jids || []) out.add(j);
    } else if (t) out.add(t);
  }
  return [...out];
}
