// Regras do espelhamento: recebe uma mensagem do grupo de origem e decide o que sai nos seus grupos.
import { safeFetch } from './netguard.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig, addHistory, wasSeen, markSeen, saveOffer, expandTargets } from './store.js';
import {
  extractUrls, hasBlockedWord, passesPriceFilter, handleMentions, applyReplacements, tidy, parsePrice,
} from './text.js';
import { convertLink, awinDomains, detectStore, isShortener, amazonAsin } from './links.js';
import { amazonImage, rememberedFinal, linkEvents } from './feed.js';
import { db as mdb, IMAGES_DIR } from './db.js';
import { renderArt, renderCollage, renderCampaign } from './art.js';
import { detectCampaign, splitMultiOffer, dropSoldOutCoupon, couponPostKind, isCouponLink } from './parse.js';
import { fetchProductInfo } from './search.js';
import { publicLink } from './publish.js';

const LOCKED_HOST = /desconto\.games|descpromo\.com|godg\.me\/r/i;
const FAIL = '\u0000falhou\u0000';
const OFF = '\u0000loja-desligada\u0000';

export const DEFAULT_MIRROR = {
  id: '',
  name: 'Novo espelhamento',
  enabled: true,
  sources: [], // JIDs dos grupos de origem
  targets: [], // JIDs dos seus grupos
  stores: ['mercadolivre', 'amazon', 'shopee', 'aliexpress', 'awin', 'magalu'],
  onlyStoreLinks: true,
  intervalMin: 0, // esperar entre ofertas da mesma origem
  window: { enabled: false, from: 8, to: 23 },
  media: 'original', // 'original' | 'text'
  storePhoto: true, // post sem foto → usa a foto da página da loja
  linkPreview: false,
  noRepeatPhoto: true,
  noRepeatProduct: true,
  mentions: 'remove', // 'remove' | 'replace' | 'keep'
  sites: 'remove', // 'remove' | 'replace' | 'keep'
  footer: '',
  blockedWords: '',
  filter: { minPrice: '', maxPrice: '', minDiscount: '' },
  replacements: [],
  offerPage: [], // lojas que passam pela página de oferta com botão
};

function nowInWindow(win) {
  if (!win?.enabled) return true;
  const h = Number(new Intl.DateTimeFormat('pt-BR', { hour: 'numeric', hour12: false, timeZone: 'America/Sao_Paulo' }).format(new Date()));
  const from = Number(win.from);
  const to = Number(win.to);
  return from <= to ? h >= from && h <= to : h >= from || h <= to;
}

// Monta o texto final e os links. Não envia nada. Usado também pelo "testar" do painel.
export async function buildOffer(text, mirror, cfg = getConfig()) {
  const m = { ...DEFAULT_MIRROR, ...mirror };
  const log = { steps: [] };
  if (!text || !text.trim()) return { ok: false, reason: 'mensagem sem texto' };

  const blocked = hasBlockedWord(text, m.blockedWords);
  if (blocked) return { ok: false, reason: `palavra bloqueada: "${blocked}"` };

  // Post de cupom (novo ou esgotado) vai como veio; filtro de preço não se aplica ("R$ 40 OFF em R$ 199" não é preço)
  const couponPost = couponPostKind(text);
  const price = couponPost ? { ok: true } : passesPriceFilter(text, m.filter);
  if (!price.ok) return { ok: false, reason: `filtro de preço: ${price.reason}` };

  // Cupom esgotado + "Outros cupons disponíveis 👉 link" saem do post
  if (!couponPost) text = dropSoldOutCoupon(text);
  const awinMap = m.stores.includes('awin') ? await awinDomains(cfg.credentials.awin) : new Map();
  const urls = extractUrls(text);
  let out = text;
  let converted = 0;
  let couponConverted = 0; // links de "resgate o cupom" convertidos (não são produto, mas são link da loja)
  let couponDropped = 0; // links de cupom travados que saíram
  let offStore = '';
  const productKeys = [];
  const links = [];

  // Substitui do fim para o começo para não bagunçar as posições
  for (const u of [...urls].reverse()) {
    let replacement = null;
    // "Resgate aqui o cupom 👉 desconto.games/..." travado: o link some (o texto do cupom fica); não segura o post
    if (LOCKED_HOST.test(u.url) && !rememberedFinal(u.url) && (isCouponLink(text, u) || couponPost)) {
      // Shopee: acha a página do cupom pela API (pelo nome escrito no post); se não achar, a página geral de cupons
      // da Shopee com a sua ID. Assim o post de cupom não fica travado.
      let camp = null;
      // Mercado Livre / Amazon: o cupom vale na página de cupons da loja (o código é digitado no carrinho)
      const COUPON_PAGE = /mercado\s*livre|\bml\b|meli/i.test(text) && m.stores.includes('mercadolivre') ? 'https://www.mercadolivre.com.br/cupons'
        : /amazon/i.test(text) && m.stores.includes('amazon') ? 'https://www.amazon.com.br/cupons' : null;
      if (!/shopee/i.test(text) && COUPON_PAGE) {
        try { camp = { url: (await convertLink(COUPON_PAGE, cfg.credentials, { enabledStores: m.stores })).url }; } catch { camp = null; }
      }
      if (!camp && /shopee/i.test(text) && m.stores.includes('shopee') && cfg.credentials?.shopee?.appId) {
        const { shopeeCampaignLink } = await import('./search.js');
        const before = text.slice(Math.max(0, u.index - 160), u.index).split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ');
        // Páginas conhecidas da Shopee pelo que está escrito no post (a API de campanhas só traz categorias)
        const PAGES = [
          [/super\s*ofertas/i, 'https://shopee.com.br/m/super-ofertas'],
          [/rel[aâ]mpago|flash/i, 'https://shopee.com.br/flash_sale'],
          [/frete\s*gr[aá]tis/i, 'https://shopee.com.br/m/frete-gratis'],
          ...Object.entries(cfg.shopeePages || {}).map(([k, v]) => [new RegExp(k, 'i'), v]),
        ];
        // primeiro o que está escrito logo antes do link; depois o título do post ("Cupons Super Ofertas na Shopee")
        const head = text.split('\n').map((l) => l.trim()).find((l) => l.length > 3) || '';
        const onlyValue = before.replace(/r\$\s?[\d.,]+|\d+\s*%?|\b(off|em|no|na|de|acima|cupom|aqui|resgate)\b/gi, '').replace(/[^\p{L}]/gu, '').length < 4;
        const page = PAGES.find(([re]) => re.test(before)) || (onlyValue ? PAGES.find(([re]) => re.test(head)) : null);
        if (page) {
          try { camp = { url: (await convertLink(page[1], cfg.credentials, { enabledStores: m.stores })).url }; } catch { /* segue */ }
        }
        if (!camp) camp = await shopeeCampaignLink(cfg.credentials.shopee, before);
        if (!camp) {
          try { camp = { url: (await convertLink('https://shopee.com.br/m/cupom-de-desconto', cfg.credentials, { enabledStores: m.stores })).url }; } catch { /* segue */ }
        }
      }
      if (camp?.url) {
        out = out.slice(0, u.index) + camp.url + out.slice(u.index + u.raw.length);
        couponConverted++;
        continue;
      }
      out = out.slice(0, u.index) + out.slice(u.index + u.raw.length);
      couponDropped++;
      continue;
    }
    try {
      // Link de perfil/grupo de quem postou (linktr.ee, Instagram, grupo de WhatsApp...): sai do post, nem tenta converter.
      // (o linktr.ee de alguns grupos redireciona para a vitrine deles no ML e travava o post inteiro)
      if (/chat\.whatsapp\.com|wa\.me\/|whatsapp\.com\/channel|t\.me\/|linktr\.ee|beacons\.ai|bio\.link|instagram\.com|tiktok\.com/i.test(u.url)) {
        out = out.slice(0, u.index) + out.slice(u.index + u.raw.length);
        continue;
      }
      // Nome da oferta (para vitrines com vários produtos): o título do post, ou o rótulo logo antes do link em listas
      const near = text.slice(Math.max(0, u.index - 200), u.index).split('\n').map((l) => l.trim()).filter((l) => l && !/^👉?$/.test(l)).slice(-2).join(' ');
      const hint = splitMultiOffer(text) ? near : firstTitle(text);
      const r = await convertLink(rememberedFinal(u.url) || u.url, cfg.credentials, { enabledStores: m.stores, awinMap, hint });
      if (r.store && !r.skipped && r.url) {
        // Segue o que você escolheu em Programas de Afiliado: pelo seu domínio (gamespromo.com.br/r/…) ou direto da loja
        let finalLink = publicLink(r.url, { store: r.store, id: null, title: null });
        if (r.store !== 'amazon' && (m.offerPage || []).includes(r.store) && cfg.profile.offerPageBase) {
          const id = crypto.randomBytes(5).toString('base64url');
          saveOffer(id, { url: r.url, store: r.store, text: stripUrls(text), price: parsePrice(text) });
          finalLink = `${cfg.profile.offerPageBase.replace(/\/$/, '')}/o/${id}`;
        }
        replacement = finalLink;
        // Link de "Resgate aqui o cupom 👉" é convertido (vira seu), mas não é produto: não entra na colagem,
        // nem no "a partir de", nem no controle de produto repetido
        if (isCouponLink(text, u)) couponConverted++;
        else {
          converted++;
          productKeys.push(r.productKey);
          links.push({ store: r.store, from: u.url, to: finalLink, final: r.finalUrl });
        }
      } else if (r.store && r.skipped) {
        // Loja desligada (ex.: AliExpress) num post com outras lojas: só essa parte sai; se for a única, o post não vai
        replacement = OFF;
        offStore = r.store;
      } else {
        // Link que não é de loja: site de quem postou, grupo, Instagram...
        if (/chat\.whatsapp\.com|wa\.me|whatsapp\.com\/channel|t\.me\/|linktr\.ee|beacons\.ai|bio\.link|instagram\.com|tiktok\.com/i.test(u.url)) replacement = '';
        else if (m.sites === 'remove') replacement = '';
        else if (m.sites === 'replace' && cfg.profile.site) replacement = cfg.profile.site;
        else replacement = u.raw;
      }
    } catch (e) {
      // Se uma loja ligada falhar, não posta: senão sairia o link de outra pessoa
      // Link travado que JÁ foi resolvido: o problema é na conversão da loja (sessão, link da Magalu...), não no link
      const known = rememberedFinal(u.url);
      const store = detectStore(u.url) || (known ? detectStore(known) || 'loja' : null) || (isShortener(u.url) ? 'encurtador' : null);
      if (store && !m.dropFailed) return { ok: false, reason: `falha ao converter ${known ? `(${store}) ` : ''}${u.url}: ${e.message}` };
      // Link travado (página de verificação, como o desconto.games): marca para tratar a versão inteira.
      // Outro link que não abriu: some da mensagem (pode ser link de afiliado de outro grupo)
      replacement = LOCKED_HOST.test(u.url) ? FAIL : (m.sites === 'replace' && cfg.profile.site ? cfg.profile.site : '');
    }
    out = out.slice(0, u.index) + replacement + out.slice(u.index + u.raw.length);
  }

  if (out.includes(OFF)) {
    if (!converted) return { ok: false, reason: `link de loja desligada (${offStore}) — não vou repassar link de outro afiliado` };
    if (splitMultiOffer(text)) out = out.split(/\n[ \t]*\n/).filter((blk) => !blk.includes(OFF)).join('\n\n');
    out = out.split('\n').filter((l) => !l.includes(OFF)).join('\n');
  }

  // Post com várias versões/produtos (PS4 👉 link / R$ ...): a versão cujo link não abriu sai inteira
  // (rótulo, link e preço), em vez de ficar "PS4 👉" sem link
  if (out.includes(FAIL)) {
    // Post com várias versões e algum link travado: não sai pela metade. Fica no Feed para você
    // clicar em "Resolver todos" e publicar junto (com a colagem das fotos).
    if (splitMultiOffer(text) && !m.dropFailed) return { ok: false, waiting: true, reason: 'tem link travado: fica aguardando. Assim que você resolver os links no Feed (🔓), sai sozinho no formato original' };
    if (!converted && !m.dropFailed) return { ok: false, waiting: true, reason: 'link travado: fica aguardando. Assim que você resolver no Feed (🔓), sai sozinho no formato original' };
    if (splitMultiOffer(text) && !couponPost) {
      out = out.split(/\n[ \t]*\n/).filter((b) => !(b.includes(FAIL) && !/https?:\/\//.test(b.replaceAll(FAIL, '')))).join('\n\n');
    }
    out = out.split('\n').filter((l) => !(l.includes(FAIL) && !/https?:\/\//.test(l) && l.replaceAll(FAIL, '').replace(/[👉➡️🔗:\s-]/gu, '').length < 3)).join('\n').replaceAll(FAIL, '');
  }

  // Só tinha link de cupom travado: espera (nunca manda post de cupom sem o link)
  if (!converted && !couponConverted && couponDropped) return { ok: false, waiting: true, reason: 'link do cupom travado: fica aguardando. Assim que você resolver no Feed (🔓), sai sozinho' };
  if (m.onlyStoreLinks && converted + couponConverted === 0) return { ok: false, reason: 'sem link das lojas escolhidas' };
  // Nunca manda mensagem sem nenhum link quando o post original tinha link
  if (urls.length && !/https?:\/\//.test(out)) return { ok: false, reason: 'nenhum link convertido: não vou mandar o post sem link' };

  out = handleMentions(out, m.mentions, cfg.profile.instagram);
  out = applyReplacements(out, m.replacements);
  out = tidy(out);
  if (m.footer?.trim()) out += '\n\n' + m.footer.trim();
  log.links = links;
  // Lista em que alguns itens vêm só com 👉 link + preço (sem o nome do produto): coloca o nome do produto da loja
  if (splitMultiOffer(text) && !m.keepListAsIs) out = await nameListItems(out, links);
  return { ok: true, text: out, productKeys, links, storeUrls: links.map((l) => l.final || l.from), title: firstTitle(out), price: parsePrice(text) };
}

// Menor preço de um post com várias ofertas (ignora o valor da parcela "12x de R$ ...")
export function minPriceInText(t) {
  const vals = [...String(t || '').matchAll(/(\d{1,2}\s*x\s*(?:de\s*)?)?R\$\s?([\d.]+(?:,\d{2})?)(\s*(?:de\s*)?off)?/gi)]
    // "12x de R$ ..." e "cupom de R$ 40 OFF" não são preço
    .filter((m) => !m[1] && !m[3]).map((m) => Number(m[2].replace(/\./g, '').replace(',', '.'))).filter((v) => v > 0);
  return vals.length ? Math.min(...vals) : 0;
}

function firstTitle(t) {
  const line = (t || '').split('\n').map((l) => l.replace(/[*_~]/g, '').trim()).find((l) => l.length > 12 && !/https?:|R\$/.test(l));
  return line || 'Oferta';
}

// Foto da loja para a oferta espelhada (nunca a arte do grupo de origem)
// Guarda a imagem original do post que fica aguardando (link travado / foto), para usar quando ele for liberado
async function keepOriginal(getMedia, mediaType) {
  if (mediaType !== 'image' || !getMedia) return null;
  try {
    const buf = await getMedia();
    if (!buf || buf.length < 3000) return null;
    const name = `orig-${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20)}.jpg`;
    const file = path.join(IMAGES_DIR, name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
    return name;
  } catch { return null; }
}
const fromKept = (name) => (name && fs.existsSync(path.join(IMAGES_DIR, name)) ? { getMedia: async () => fs.readFileSync(path.join(IMAGES_DIR, name)), mediaType: 'image' } : { getMedia: null, mediaType: null });

const nameCache = new Map();
function shortName(t) {
  return String(t || '').replace(/\s+/g, ' ').replace(/^(jogo|game)\s+(eletr[oô]nico\s+)?(para\s+)?/i, '').replace(/\s*[-–|,]\s*(sony|nintendo|microsoft|playstation\s*\d?|ps[45]|xbox[^,]*|switch[^,]*)\s*$/i, '')
    .replace(/\s*\((?:edi[çc][aã]o\s+padr[aã]o|standard edition)\)\s*/i, ' ').trim().slice(0, 70).trim();
}
export async function nameListItems(out, links) {
  const blocks = out.split(/\n[ \t]*\n/);
  const jobs = blocks.map(async (blk, i) => {
    const lines = blk.split('\n');
    const firstReal = lines.find((l) => l.trim());
    if (!firstReal || !/^\s*(👉|➡️|🔗|🛒)?\s*https?:\/\//u.test(firstReal)) return; // já tem nome (ou não é item)
    const to = (firstReal.match(/https?:\/\/\S+/) || [])[0];
    const l = links.find((x) => x.to === to);
    const url = l?.final || l?.from;
    if (!url) return;
    let name = nameCache.get(url);
    if (name === undefined) {
      name = null;
      try {
        if (l.store === 'shopee') name = (await (await import('./search.js')).shopeeItem(getConfig().credentials?.shopee, url))?.title || null;
        else if (l.store !== 'mercadolivre' && l.store !== 'magalu') name = (await fetchProductInfo(url))?.title || null;
        if (!name) {
          // Nome que já está no Feed (de outro grupo ou da extensão), menos o cabeçalho da própria lista
          const head = firstTitle(out).toLowerCase();
          const row = mdb.prepare("SELECT title FROM offers WHERE product_url = ? AND title NOT LIKE '% — %' ORDER BY created_at DESC LIMIT 5").all(url).find((r) => !head.includes(String(r.title).toLowerCase().slice(0, 20)));
          name = row?.title || null;
        }
      } catch { /* sem nome */ }
      nameCache.set(url, name);
    }
    if (name) blocks[i] = `${shortName(name)}\n${blk.replace(/^\n+/, '')}`;
  });
  await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, 25000))]);
  return blocks.join('\n\n');
}

// Foto automática da loja para uma oferta já convertida: colagem (vários produtos) ou arte/foto do produto
export async function autoMedia(built, text, imgCfg = getConfig().images || {}) {
  let media = null;
  try {
    // Vários produtos na mesma mensagem (cores, lista): monta uma colagem com as fotos de cada um,
    // embaixo do seu cabeçalho. A mesma foto repetida entra uma vez só.
    const fotos = [];
    if (built.links.length > 1) {
      for (let i = 0; i < built.links.length && fotos.length < 6; i++) {
        const u = await storePhoto(built, i);
        if (u && !fotos.includes(u)) fotos.push(u);
      }
    }
    const asOffer = (u, extra = {}) => (String(u).startsWith('local:') ? { image_path: u.slice(6), ...extra } : { image_url: u, ...extra });
    if (fotos.length > 1) {
      const buf = await renderCollage(fotos.map((u, i) => asOffer(u, { id: 'esp' + i })), { format: 'whatsapp', minPrice: minPriceInText(text), requireImage: true });
      if (buf?.length > 3000) media = { type: 'image', buffer: buf };
    }
    const imgUrl = media ? null : fotos[0] || await storePhoto(built);
    if (imgUrl) {
      let buf = null;
      if (imgCfg.mode === 'arte') {
        try {
          buf = await renderArt(asOffer(imgUrl, { id: 'esp', title: built.title, price: built.price, store: built.links[0].store, requireImage: true }),
            { template: imgCfg.template || 'cabecalho', format: 'whatsapp', watermark: !!imgCfg.watermark, productSize: imgCfg.productSize || 'grande' });
        } catch (e) { console.error('[mirror] arte falhou:', e.message); }
      }
      if (!buf && String(imgUrl).startsWith('local:')) {
        try { buf = fs.readFileSync(path.join(IMAGES_DIR, path.basename(imgUrl.slice(6)))); } catch { buf = null; }
      } else if (!buf) {
        const r = await safeFetch(imgUrl, { signal: AbortSignal.timeout(15000) });
        buf = r.ok && /^image\//.test(r.headers.get('content-type') || 'image/') ? Buffer.from(await r.arrayBuffer()) : null;
      }
      if (buf && buf.length > 3000) media = { type: 'image', buffer: buf };
    }
  } catch { /* sem foto da loja: vai só o texto */ }
  return media;
}

export async function storePhoto(built, idx = 0) {
  const first = built.links?.[idx];
  if (!first) return null;
  const url = first.final || first.from;
  let imgUrl = null;
  // Já tem foto desse produto no Feed (veio de outro grupo, da lista do ML, da extensão...)? Usa ela.
  try {
    const code = (url.match(/\/p\/(MLB\d{5,})/i) || url.match(/\b(MLB-?\d{6,})/i) || url.match(/\/dp\/([A-Z0-9]{10})/i)
      || (/magazine(luiza|voce)/i.test(url) && url.match(/\/p\/([a-z0-9]{6,})\//i)) || [])[1];
    if (code) {
      // Só a foto que a extensão baixou da LOJA (ext-...). A foto salva do post do grupo de origem (com a faixa/QR deles) nunca.
      const row = mdb.prepare(`SELECT image_url, image_path FROM offers WHERE (image_path LIKE 'ext-%' OR (image_url IS NOT NULL AND (photo_ok = 1 OR image_url NOT LIKE '%images/P/%')))
          AND product_url LIKE ? ORDER BY (image_path LIKE 'ext-%') DESC, created_at DESC LIMIT 1`).get(`%${code.replace('-', '')}%`);
      if (row?.image_path && /^ext-/.test(row.image_path)) return `local:${row.image_path}`;
      if (row?.image_url) return row.image_url;
    }
  } catch { /* segue */ }
  // Foto que a extensão já pegou quando o link foi resolvido (Magalu, ML, Shopee...)
  try {
    const row = mdb.prepare("SELECT image_url FROM resolved_links WHERE image_url IS NOT NULL AND (final_url = ? OR url = ?) ORDER BY at DESC LIMIT 1").get(url, first.from);
    if (row?.image_url && !/images\/P\//.test(row.image_url)) return row.image_url;
  } catch { /* segue */ }
  const asin = first.store === 'amazon' && amazonAsin(url);
  if (asin) imgUrl = await (await import('./amzphoto.js')).amazonPhoto(asin);
  else if (first.store === 'shopee') {
    try { imgUrl = (await (await import('./search.js')).shopeeItem(getConfig().credentials?.shopee, url))?.image || null; } catch { /* segue */ }
  } else if (first.store === 'mercadolivre') {
    try { imgUrl = await (await import('./photos.js')).mlPhoto(url); } catch { /* sem sessão do ML */ }
  }
  if (!imgUrl) {
    try {
      const info = await fetchProductInfo(url);
      if (info?.image && /^https?:/.test(info.image) && !/logo|sprite|nav-|prime/i.test(info.image)) imgUrl = info.image;
    } catch { /* loja não deixou ler */ }
  }
  return imgUrl;
}

function stripUrls(text) {
  return tidy(extractUrls(text).reverse().reduce((t, u) => t.slice(0, u.index) + t.slice(u.index + u.raw.length), text));
}

// ---------------- Processamento em tempo real ----------------
// ---- Postagens: uma linha por mensagem copiada dos grupos de origem, com o que aconteceu com ela ----
mdb.exec(`CREATE TABLE IF NOT EXISTS mirror_posts (
  id INTEGER PRIMARY KEY, key TEXT UNIQUE, at INTEGER, updated_at INTEGER, mirror TEXT, source TEXT,
  status TEXT, reason TEXT, text TEXT, out_text TEXT, targets TEXT, links TEXT, steps TEXT)`);
mdb.exec('CREATE INDEX IF NOT EXISTS mirror_posts_at ON mirror_posts(at)');
try { mdb.exec('ALTER TABLE mirror_posts ADD COLUMN orig_text TEXT'); } catch { /* já existe */ }
const origTexts = new Map(); // postKey(texto limpo) -> texto original completo
export const origImageName = (key) => `orig-${key}.jpg`;
const postKey = (source, text) => crypto.createHash('sha1').update(`${source || ''}|${String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600)}`).digest('hex');
export function trackPost({ source, text, mirror, status, reason, out, targets, links, target }) {
  try {
    const key = postKey(source, text);
    const now = Date.now();
    const old = mdb.prepare('SELECT * FROM mirror_posts WHERE key = ?').get(key);
    const step = { at: now, status, reason: reason || '', target: target || '' };
    if (!old) {
      mdb.prepare(`INSERT INTO mirror_posts (key, at, updated_at, mirror, source, status, reason, text, out_text, targets, links, steps, orig_text)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(key, now, now, mirror || '', source || '', status, reason || '', String(text || '').slice(0, 2000),
        out ? String(out).slice(0, 2000) : null, JSON.stringify(targets || []), JSON.stringify((links || []).map((l) => ({ store: l.store, to: l.to }))), JSON.stringify([step]), origTexts.get(key)?.slice(0, 3000) || null);
      return;
    }
    const steps = JSON.parse(old.steps || '[]').concat(step).slice(-12);
    // Enviada é o fim: um "ignorada" depois (outro destino, repetido) não apaga que ela foi enviada
    const keep = old.status === 'enviada' && status !== 'enviada';
    mdb.prepare(`UPDATE mirror_posts SET updated_at = ?, status = ?, reason = ?, out_text = COALESCE(?, out_text), targets = ?, links = COALESCE(?, links), steps = ? WHERE id = ?`)
      .run(now, keep ? old.status : status, keep ? old.reason : (reason || ''), out ? String(out).slice(0, 2000) : null,
        JSON.stringify([...new Set([...JSON.parse(old.targets || '[]'), ...(targets || [])])]), links ? JSON.stringify(links.map((l) => ({ store: l.store, to: l.to }))) : null, JSON.stringify(steps), old.id);
  } catch (e) { console.error('[postagens]', e.message); }
}
export function listPosts({ status = '', source = '', q = '', hours = 24, limit = 300 } = {}) {
  const where = ['at > ?'];
  const args = [Date.now() - Number(hours || 24) * 3600000];
  if (status === 'nao_enviada') where.push("status != 'enviada'");
  else if (status) { where.push('status = ?'); args.push(status); }
  if (source) { where.push('source = ?'); args.push(source); }
  if (q) { where.push('(text LIKE ? OR out_text LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const rows = mdb.prepare(`SELECT * FROM mirror_posts WHERE ${where.join(' AND ')} ORDER BY at DESC LIMIT ?`).all(...args, Math.min(Number(limit) || 300, 1000));
  const counts = Object.fromEntries(mdb.prepare('SELECT status, COUNT(*) n FROM mirror_posts WHERE at > ? GROUP BY status').all(args[0]).map((r) => [r.status, r.n]));
  const bySource = mdb.prepare("SELECT source, COUNT(*) n, SUM(status = 'enviada') sent FROM mirror_posts WHERE at > ? GROUP BY source").all(args[0]);
  mdb.prepare('DELETE FROM mirror_posts WHERE at < ?').run(Date.now() - 15 * 86400000);
  if (Math.random() < 0.1) { try { for (const f of fs.readdirSync(IMAGES_DIR)) if (f.startsWith('orig-') && fs.statSync(path.join(IMAGES_DIR, f)).mtimeMs < Date.now() - 7 * 86400000) fs.unlinkSync(path.join(IMAGES_DIR, f)); } catch { /* limpeza */ } }
  // Links travados de cada mensagem (e se já foram resolvidos): dá para resolver direto na aba Postagens
  const lockedOf = (t) => [...new Set(extractUrls(t || '').filter((u) => LOCKED_HOST.test(u.url)).map((u) => u.url))].map((u) => ({ url: u, resolved: !!rememberedFinal(u) }));
  return { rows: rows.map((r) => ({ ...r, image: fs.existsSync(path.join(IMAGES_DIR, origImageName(r.key))), targets: JSON.parse(r.targets || '[]'), links: JSON.parse(r.links || '[]'), steps: JSON.parse(r.steps || '[]'), locked: lockedOf(r.text) })), counts, bySource };
}

export class Mirrorer {
  constructor({ sendToGroup }) {
    this.sendToGroup = sendToGroup; // async (jid, { text, image, video, linkPreview })
    this.pending = new Map(); // `${mirrorId}|${source}` -> { timer, lastSentAt, latest }
    this.queue = Promise.resolve();
    // Mensagem que esperava a foto: tenta de novo a cada 3 min (o robô vai buscando as fotos); desiste em 30 min
    setInterval(() => this.retryPhotoWaiting(), 3 * 60000).unref?.();
    // Mensagem que esperava link travado: quando você resolve (extensão/Feed), sai no formato original
    linkEvents.on('remembered', () => {
      clearTimeout(this.waitTimer);
      this.waitTimer = setTimeout(() => this.retryWaiting(), 3000); // junta vários resolvidos em sequência
    });
  }

  retryPhotoWaiting() {
    const cfg = getConfig();
    for (const w of mdb.prepare("SELECT * FROM mirror_waiting WHERE kind = 'foto' ORDER BY created_at").all()) {
      const mirror = cfg.mirrors.find((x) => String(x.id) === String(w.mirror_id) && x.enabled);
      mdb.prepare('DELETE FROM mirror_waiting WHERE id = ?').run(w.id);
      if (!mirror) continue;
      if (Date.now() - w.created_at > 30 * 60000) {
        addHistory({ mirror: mirror.name, status: 'ignorada', reason: 'sem foto depois de 30 min: não foi para o grupo', preview: w.text.slice(0, 120) });
        trackPost({ source: w.source, text: w.text, mirror: mirror.name, status: 'ignorada', reason: 'sem foto depois de 30 min: não foi para o grupo' });
        continue;
      }
      this.enqueue({ m: { ...DEFAULT_MIRROR, ...mirror }, text: w.text, ...fromKept(w.media_path), source: w.source, photoWait: { created: w.created_at, tries: (w.tries || 0) + 1, mediaPath: w.media_path } });
    }
  }

  retryWaiting() {
    const cfg = getConfig();
    mdb.prepare('DELETE FROM mirror_waiting WHERE created_at < ?').run(Date.now() - 12 * 3600000);
    for (const w of mdb.prepare("SELECT * FROM mirror_waiting WHERE COALESCE(kind, 'link') = 'link' ORDER BY created_at").all()) {
      const allLocked = extractUrls(w.text).filter((u) => LOCKED_HOST.test(u.url));
      const prodLocked = allLocked.filter((u) => !isCouponLink(w.text, u));
      // Post só de cupom: espera o link do cupom; post de produto: o link do cupom não segura
      const locked = prodLocked.length ? prodLocked : allLocked;
      if (locked.some((u) => !rememberedFinal(u.url))) continue; // ainda falta resolver algum
      const mirror = cfg.mirrors.find((x) => String(x.id) === String(w.mirror_id) && x.enabled);
      mdb.prepare('DELETE FROM mirror_waiting WHERE id = ?').run(w.id);
      if (!mirror) continue;
      addHistory({ mirror: mirror.name, status: 'liberada', reason: 'links travados resolvidos: indo para a fila', preview: w.text.slice(0, 120) });
      trackPost({ source: w.source, text: w.text, mirror: mirror.name, status: 'liberada', reason: 'links travados resolvidos: indo para o grupo' });
      this.enqueue({ m: { ...DEFAULT_MIRROR, ...mirror }, text: w.text, ...fromKept(w.media_path), source: w.source });
    }
  }

  async onGroupMessage({ source, text, getMedia, mediaType, imageHash, fromPreview, previewUrl, previewHQ }) {
    const cfg = getConfig();
    const mirrors = cfg.mirrors.filter((m) => m.enabled && m.sources.includes(source) && m.targets.length);
    for (const mirror of mirrors) {
      const m = { ...DEFAULT_MIRROR, ...mirror };
      if (!nowInWindow(m.window)) {
        addHistory({ mirror: m.name, status: 'ignorada', reason: 'fora do horário', preview: text?.slice(0, 120) });
        trackPost({ source, text, mirror: m.name, status: 'ignorada', reason: 'fora do horário do espelhamento' });
        continue;
      }
      // A imagem da prévia de link do grupo de origem tem a faixa/QR deles: não repassa (usa a foto da loja)
      // Em post de campanha/cupom, a prévia costuma ser a arte da loja (Natal Amazon, 12.12 Shopee): essa pode ir.
      // Prévia do site do concorrente (desconto.games, descpromo...) não, porque traz a marca deles.
      const campPreview = fromPreview && getMedia && !LOCKED_HOST.test(String(previewUrl || '')) && (detectCampaign(text) || couponPostKind(text));
      const item = { m, text, getMedia: campPreview ? (previewHQ || getMedia) : fromPreview ? null : getMedia, mediaType: fromPreview && !campPreview ? null : mediaType, imageHash, source, storePreview: !!campPreview, origMedia: mediaType === 'image' ? (previewHQ || getMedia) : null };
      const intervalMs = Number(m.intervalMin || 0) * 60000;
      if (!intervalMs) {
        this.enqueue(item);
        continue;
      }
      // Intervalo: a primeira sai na hora; durante o intervalo guarda só a última
      const key = `${m.id}|${source}`;
      const st = this.pending.get(key) || { lastSentAt: 0, latest: null, timer: null };
      this.pending.set(key, st);
      const elapsed = Date.now() - st.lastSentAt;
      if (elapsed >= intervalMs && !st.timer) {
        st.lastSentAt = Date.now();
        this.enqueue(item);
      } else {
        if (st.latest) {
          addHistory({ mirror: m.name, status: 'ignorada', reason: 'substituída por oferta mais nova (intervalo)', preview: st.latest.text?.slice(0, 120) });
          trackPost({ source: st.latest.source, text: st.latest.text, mirror: m.name, status: 'ignorada', reason: 'substituída por oferta mais nova (intervalo entre posts)' });
        }
        st.latest = item;
        if (!st.timer) {
          st.timer = setTimeout(() => {
            st.timer = null;
            const next = st.latest;
            st.latest = null;
            if (next) {
              st.lastSentAt = Date.now();
              this.enqueue(next);
            }
          }, intervalMs - Math.min(elapsed, intervalMs));
        }
      }
    }
  }

  enqueue(item) {
    this.queue = this.queue.then(() => this.process(item)).catch((e) => console.error('[mirror]', e));
  }

  async process({ m, text, getMedia, mediaType, imageHash, source, photoWait, storePreview, origMedia }) {
    const cfg = getConfig();
    const original = text;
    // Regras que você ensinou à IA (Feed Espelhamento): o que manter/tirar e quando usar a imagem do grupo
    let aiKeep = new Set();
    let aiKeepImage = false;
    if (!photoWait) {
      try {
        const r = await (await import('./ai.js')).applyRules({ source, text, getImage: origMedia || getMedia });
        if (r) { text = r.text; aiKeep = r.keep; aiKeepImage = r.keepImage; }
      } catch (e) { console.error('[ia]', e.message); }
    }
    // Tira a divulgação do grupo de origem (marque-nos nas redes, siga, entre no grupo, assinatura repetida)
    try { text = (await import('./promo.js')).stripPromo(text, source, aiKeep); } catch { /* segue */ }
    // Feed Espelhamento: guarda a mensagem original completa e a imagem dela (para você ver e ensinar a IA)
    try {
      const k = postKey(source, text);
      origTexts.set(k, original);
      if (origTexts.size > 300) origTexts.delete(origTexts.keys().next().value);
      const file = path.join(IMAGES_DIR, origImageName(k));
      const src = origMedia || (mediaType === 'image' ? getMedia : null);
      if (src && !fs.existsSync(file)) src().then((b) => b?.length && fs.writeFileSync(file, b)).catch(() => {});
    } catch { /* só registro */ }
    const preview = text?.slice(0, 160);
    // Posts de cupom (cupom novo, lista de cupons, cupom esgotado, campanha com cupom) só saem dos grupos que você escolheu
    // em "Cupons: de quais grupos publicar"; dos outros, o resto (ofertas de produto) continua saindo normalmente
    const cupomKind = couponPostKind(text) || (detectCampaign(text)?.coupons?.length ? 'novo' : null);
    if (cupomKind && !(cfg.couponGroups || []).includes(source)) {
      addHistory({ mirror: m.name, status: 'ignorada', reason: 'post de cupom de um grupo sem "Copiar textos de cupom" (WhatsApp e Grupos)', preview });
      trackPost({ source, text, mirror: m.name, status: 'ignorada', reason: 'post de cupom de um grupo sem "Copiar textos de cupom"' });
      return;
    }
    let built;
    try {
      built = await buildOffer(text, detectCampaign(text) || couponPostKind(text) ? { ...m, dropFailed: true } : m, cfg);
    } catch (e) {
      built = { ok: false, reason: `erro: ${e.message}` };
    }
    if (!built.ok) {
      addHistory({ mirror: m.name, status: built.waiting ? 'aguardando' : 'ignorada', reason: built.reason, preview });
      trackPost({ source, text, mirror: m.name, status: built.waiting ? 'aguardando' : 'ignorada', reason: built.reason });
      if (built.waiting) mdb.prepare('INSERT INTO mirror_waiting (created_at, mirror_id, source, text, media_path) VALUES (?, ?, ?, ?, ?)').run(Date.now(), String(m.id), source || '', text, await keepOriginal(getMedia, mediaType));
      return;
    }

    let media = null;
    const imgCfg = cfg.images || {};
    // Foto/arte do grupo de origem: por padrão NÃO repassa (tem a faixa, o QR e o link de grupo deles).
    // Vídeo continua indo. Para repassar a foto deles: Templates → Foto do grupo → Usar.
    // Post de cupom ou campanha: a imagem do grupo é o print do cupom ou a arte da loja (Shopee 12.12, "R$ 40 OFF"...):
    // vai a mesma imagem (desligue em Templates → Imagem do cupom → Não usar)
    const couponPost = couponPostKind(text);
    const isCampOrCoupon = !!(couponPost || detectCampaign(text));
    // Imagem anexada pelo grupo de origem = arte DELES (logo, faixa, QR): nunca vai, nem em post de cupom.
    // Só passa a prévia do link da PRÓPRIA LOJA (arte oficial Amazon/Shopee/ML), que não tem marca de ninguém.
    const useGroupImage = aiKeepImage || imgCfg.groupPhoto === 'usar' || (isCampOrCoupon && storePreview && imgCfg.couponGroupPhoto !== 'nao' && mediaType === 'image');
    if (aiKeepImage && !getMedia && origMedia) { getMedia = origMedia; mediaType = 'image'; }
    if (m.media !== 'text' && getMedia && mediaType && (mediaType === 'video' || useGroupImage)) {
      try {
        media = { type: mediaType, buffer: await getMedia() };
      } catch (e) {
        console.error('[mirror] falha ao baixar mídia:', e.message);
      }
    }
    // Cupom/campanha com produtos (lista de jogos com cupom, controles...): foto/colagem dos produtos no seu modelo
    if (!media && isCampOrCoupon && m.media !== 'text' && m.storePhoto !== false && built.links?.length) {
      try { media = await autoMedia(built, text, imgCfg); } catch { media = null; }
    }
    // Campanha / notícia: arte própria (título, loja, cupons) no lugar da arte do outro grupo
    let camp = !media && m.media !== 'text' ? detectCampaign(text) : null;
    if (!camp && !media && couponPost && m.media !== 'text') {
      // Post de cupom sem imagem: arte própria com o código
      const codes = [...text.matchAll(/cupom\s*:?\s*\*?`*([A-Z0-9][A-Z0-9_-]{3,24})/gi)].map((x) => x[1]).filter((c) => /[A-Z]/.test(c));
      const first = text.split('\n').map((l) => l.replace(/[*_~`]/g, '').trim()).find((l) => l.length > 3) || 'Cupom';
      camp = { title: first.replace(/[^\p{L}\p{N}\s$%,.!-]/gu, '').trim().slice(0, 100), store: built.links?.[0]?.store, coupons: [...new Set(codes)],
        highlights: couponPost === 'esgotado' ? ['Cupom esgotado'] : (text.match(/R\$\s?\d+\s*OFF[^\n]*/i) || []).slice(0, 1) };
    }
    if (camp) {
      try { media = { type: 'image', buffer: await renderCampaign({ ...camp, store: camp.store || built.links?.[0]?.store }) }; } catch { /* segue sem */ }
    }
    // Sem a foto do grupo: foto da loja (Amazon pelo código do produto, ML pela sua sessão), no seu template
    if (!media && !couponPost && m.media !== 'text' && m.storePhoto !== false && built.links?.length) {
      media = await autoMedia(built, text, imgCfg);
    }

    // Sem foto não vai para o grupo: espera a foto chegar (até 30 min) e tenta de novo
    if (!media && !couponPost && m.media !== 'text' && cfg.requirePhoto !== false && built.links?.length) {
      const created = photoWait?.created || Date.now();
      mdb.prepare("INSERT INTO mirror_waiting (created_at, mirror_id, source, text, kind, tries, media_path) VALUES (?, ?, ?, ?, 'foto', ?, ?)").run(created, String(m.id), source || '', text, photoWait?.tries || 0, photoWait?.mediaPath || await keepOriginal(getMedia, mediaType));
      if (!photoWait) addHistory({ mirror: m.name, status: 'aguardando', reason: 'sem foto ainda: espera até 30 min e sai assim que a foto chegar', preview });
      if (!photoWait) trackPost({ source, text, mirror: m.name, status: 'aguardando', reason: 'sem foto ainda: espera até 30 min e sai assim que a foto chegar', out: built.text });
      return;
    }

    const titleSeenKey = couponPost ? '' : String(built.title || '').toLowerCase().replace(/\([^)]*\)\s*$/, '').normalize('NFD').replace(/[^a-z0-9]/g, '').slice(0, 80);
    const sentTo = [];
    for (const target of expandTargets(m.targets)) {
      if (m.noRepeatProduct && built.productKeys.length && built.productKeys.every((k) => wasSeen(`p|${target}|${k}`))) {
        addHistory({ mirror: m.name, status: 'ignorada', reason: `produto já enviado nas últimas 24h`, preview, target });
        trackPost({ source, text, mirror: m.name, status: 'ignorada', reason: 'produto já enviado nas últimas 24h', target });
        continue;
      }
      // Mesma oferta vinda de dois grupos de origem (título igual) em até 6h: sai uma vez só
      if (m.noRepeatProduct && titleSeenKey.length >= 12 && wasSeen(`t|${target}|${titleSeenKey}`, 6 * 3600000)) {
        addHistory({ mirror: m.name, status: 'ignorada', reason: 'mesma oferta (mesmo título) já enviada nas últimas 6h', preview, target });
        trackPost({ source, text, mirror: m.name, status: 'ignorada', reason: 'mesma oferta (mesmo título) já enviada nas últimas 6h', target });
        continue;
      }
      if (m.noRepeatPhoto && imageHash && wasSeen(`i|${target}|${imageHash}`)) {
        addHistory({ mirror: m.name, status: 'ignorada', reason: 'mesma foto já enviada nas últimas 24h', preview, target });
        trackPost({ source, text, mirror: m.name, status: 'ignorada', reason: 'mesma foto já enviada nas últimas 24h', target });
        continue;
      }
      const payload = { text: built.text, linkPreview: m.linkPreview };
      if (media?.type === 'image') payload.image = media.buffer;
      if (media?.type === 'video') payload.video = media.buffer;
      try {
        await this.sendToGroup(target, payload);
        built.productKeys.forEach((k) => markSeen(`p|${target}|${k}`));
        if (titleSeenKey.length >= 12) markSeen(`t|${target}|${titleSeenKey}`);
        if (imageHash) markSeen(`i|${target}|${imageHash}`);
        sentTo.push(target);
      } catch (e) {
        addHistory({ mirror: m.name, status: 'erro', reason: `falha ao enviar: ${e.message}`, preview, target });
        trackPost({ source, text, mirror: m.name, status: 'erro', reason: `falha ao enviar: ${e.message}`, target });
      }
      const { minDelaySec = 4, maxDelaySec = 9 } = cfg.sending || {};
      const wait = (Number(minDelaySec) + Math.random() * Math.max(0, Number(maxDelaySec) - Number(minDelaySec))) * 1000;
      await new Promise((r) => setTimeout(r, wait));
    }
    if (sentTo.length) {
      // As ofertas do Feed com esses produtos contam como "já foram para o grupo" (é o que pode ir para o site)
      try {
        const { db } = await import('./db.js');
        for (const k of (built.productKeys || []).filter(Boolean)) {
          db.prepare('UPDATE offers SET published_count = published_count + 1, last_published_at = ? WHERE product_key = ? AND created_at > ?').run(Date.now(), k, Date.now() - 48 * 3600000);
        }
      } catch { /* só marcação */ }
      addHistory({ mirror: m.name, status: 'enviada', preview: built.text.slice(0, 200), links: built.links, targets: sentTo });
      trackPost({ source, text, mirror: m.name, status: 'enviada', reason: '', out: built.text, targets: sentTo, links: built.links });
    }
  }
}
