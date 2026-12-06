// Extensão do Robô de Ofertas (Games Promo) — versão 2.
// 1) UM CLIQUE: na lista da extensão (ou no botão "Abrir link do grupo" do painel, ou clicando no link no WhatsApp Web)
//    você abre o link travado; quando a aba chega na página da loja, a extensão lê o endereço e a foto
//    e manda para o robô na hora. A oferta já aparece pronta no Feed.
// 2) AUTOMÁTICO: DESLIGADO por padrão (versão 3.2). Só resolve quando você clica (no Feed, na lista ou em
//    "Resolver todos agora"). Se quiser, dá para ligar de novo no popup.
// 3) SESSÃO (opcional): mantém o cookie do Mercado Livre e da Amazon atualizado no seu robô.
import { BASE, TOKEN } from './config.js';
import { harvestPage } from './harvest.js';
import { readOfferFromPage } from './capture.js';

// Clicar no ícone abre o painel ao lado da página (fica aberto enquanto você navega e garimpa)
chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});

const STORE_HOST = /(^|\.)(amazon\.com\.br|mercadolivre\.com\.br|mercadolibre\.com|shopee\.com\.br|aliexpress\.com|aliexpress\.us|magazineluiza\.com\.br|kabum\.com\.br|nuuvem\.com|terabyteshop\.com\.br|pichau\.com\.br|casasbahia\.com\.br|americanas\.com\.br)$/i;
const MAX_POR_RODADA = 5;
let running = false;
let pending = []; // [{ id, url, title, price, store }]
const watched = new Map(); // tabId -> item (aba aberta por você num link travado)

const settings = async () => ({ auto: false, autoMagalu: true, syncSession: false, closeTab: true, mlTabs: true, photos: true, ...(await chrome.storage.local.get(['auto', 'autoMagalu', 'syncSession', 'closeTab', 'mlTabs', 'photos'])) });

// Baixa a foto aqui no seu navegador e manda a imagem pronta para o robô (a Magalu bloqueia o servidor de baixar a foto)
async function imageData(url) {
  try {
    if (!/^https:/.test(url || '')) return '';
    const r = await fetch(url);
    if (!r.ok) return '';
    const blob = await r.blob();
    if (!/^image\//.test(blob.type) || blob.size < 4000 || blob.size > 3.5 * 1024 * 1024) return '';
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${blob.type};base64,${btoa(bin)}`;
  } catch { return ''; }
}
const needsData = (u) => /magazineluiza|magazinevoce|maga\.lu|mlcdn\.com\.br/i.test(u || '');

// 3.2: quem vinha das versões antigas tinha o automático ligado. Desliga uma vez; você liga de novo se quiser.
chrome.runtime.onInstalled.addListener(async () => {
  const { v32 } = await chrome.storage.local.get('v32');
  if (!v32) await chrome.storage.local.set({ auto: false, v32: true });
  chrome.alarms.create('robo', { periodInMinutes: 1 });
  tick();
});
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('robo', { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => a.name === 'robo' && tick());

async function api(path, body) {
  const r = await fetch(`${BASE}/ext/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-robo-token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `robô respondeu ${r.status}`);
  }
  return r.json();
}
function badge(text, color = '#22D3EE') {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
}
const norm = (u) => { try { const x = new URL(u); x.hash = ''; return x.toString().replace(/\/$/, ''); } catch { return u; } };

async function refreshList() {
  const { items = [] } = await api('list');
  pending = items;
  badge(items.length ? String(items.length) : '');
  return items;
}

async function tick(force = false) {
  if (running) return;
  running = true;
  try {
    const s = await settings();
    // O painel pode ligar/desligar a correção automática de longe (ex.: pelo celular)
    try {
      const remote = await api(`remote?v=${chrome.runtime.getManifest().version}`);
      if (remote.auto === true || remote.auto === false) s.auto = remote.auto;
    } catch { /* usa a opção daqui */ }
    await refreshList();
    if (s.auto || force) {
      const { items = [] } = await api('pending');
      for (const it of items.slice(0, MAX_POR_RODADA)) await resolveMinimized(it);
      await refreshList();
    } else if (s.autoMagalu !== false) {
      // Magalu: resolve sozinho os links travados (até 3 por minuto), mesmo com a correção automática desligada
      const { items = [] } = await api('pending?store=magalu');
      for (const it of items.slice(0, 3)) await resolveMinimized(it);
      if (items.length) await refreshList();
    }
    // Fotos que faltam (Magalu e outras lojas que bloqueiam o servidor): só lê a página por trás,
    // sem abrir aba nenhuma e sem mexer em link. Fica ligado mesmo com a correção automática desligada.
    if (s.photos !== false) {
      const { items: fotos = [] } = await api('photos');
      // até 5 por minuto (Mercado Livre: no máximo 3, cada um abre uma aba rápida em segundo plano)
      let ml = 0;
      for (const f of fotos) {
        if (f.store === 'mercadolivre' && ++ml > 3) continue;
        await photoOne(f);
      }
    }
    if (s.syncSession) await syncSessions();
  } catch (e) {
    console.warn('[robo]', e.message);
    badge('!', '#F87171');
  } finally {
    running = false;
  }
}

// ---------- Um clique: você abre o link, a extensão captura quando chegar na loja ----------
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg.type === 'list') reply({ items: await refreshList().catch((e) => ({ error: e.message })), settings: await settings() });
    else if (msg.type === 'open') {
      const tab = await chrome.tabs.create({ url: msg.item.url, active: true });
      watched.set(tab.id, msg.item);
      reply({ ok: true });
    } else if (msg.type === 'settings') { await chrome.storage.local.set(msg.value); reply({ ok: true }); }
    else if (msg.type === 'run') { await tick(true); reply({ ok: true }); }
    else if (msg.type === 'sync') { reply(await syncSessions().catch((e) => ({ error: e.message }))); }
    else if (msg.type === 'quick-resolve') reply(await quickResolve(msg.item).catch((e) => ({ error: e.message })));
    else if (msg.type === 'harvest') {
      const [r] = await chrome.scripting.executeScript({ target: { tabId: msg.tabId }, func: harvestPage });
      reply(r?.result || { error: 'não consegui ler esta página' });
    } else if (msg.type === 'harvest-convert') reply(await api('harvest-convert', { items: msg.items }).catch((e) => ({ error: e.message })));
    else if (msg.type === 'targets') reply(await api('targets').catch((e) => ({ error: e.message })));
    else if (msg.type === 'harvest-send') reply(await api('harvest', { page: msg.page, items: msg.items, mode: msg.mode, target: msg.target }).catch((e) => ({ error: e.message })));
    else if (msg.type === 'status') reply({ base: BASE, settings: await settings(), pending: (await chrome.storage.local.get('pendingCount')).pendingCount || 0 });
    else if (msg.type === 'capture-tab') reply(await captureTab(msg.tabId).catch((e) => ({ error: e.message })));
    else if (msg.type === 'capture-url') reply(await captureUrl(msg.url).catch((e) => ({ error: e.message })));
    else if (msg.type === 'send') reply(await api('capture', msg.offer).catch((e) => ({ error: e.message })));
  })();
  return true;
});

// Qualquer aba que abrir um link travado da lista (pelo painel, pelo WhatsApp Web, pela extensão) é acompanhada
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  const url = tab.url || info.url || '';
  if (!url) return;
  if (!watched.has(tabId)) {
    const it = pending.find((p) => norm(p.url) === norm(url));
    if (it) watched.set(tabId, it);
    return;
  }
  let host = '';
  try { host = new URL(url).hostname; } catch { return; }
  if (!STORE_HOST.test(host) || tab.status !== 'complete') return;
  const item = watched.get(tabId);
  watched.delete(tabId);
  const data = await readStorePage(tabId, url);
  try {
    const r = await api('resolved', { id: item.id, url: data.url, image: data.image });
    pending = pending.filter((p) => p.id !== item.id);
    badge(pending.length ? String(pending.length) : '');
    await toast(tabId, r.ok ? `✔ Enviado ao robô: ${r.status === 'ok' ? 'oferta pronta no Feed' : 'link salvo (loja sem afiliação)'}` : `Não deu: ${r.error || 'erro'}`, r.ok);
    if (r.ok && (await settings()).closeTab) setTimeout(() => chrome.tabs.remove(tabId).catch(() => {}), 1800);
  } catch (e) {
    await toast(tabId, 'Robô fora do ar: ' + e.message, false);
  }
});
chrome.tabs.onRemoved.addListener((id) => watched.delete(id));

async function readStorePage(tabId, url) {
  const out = { url, image: '' };
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const og = document.querySelector('meta[property="og:image"]')?.content || '';
        let product = '';
        if (/\/social\//.test(location.pathname)) {
          const a = document.querySelector('.rl-card-featured a.poly-component__title, a.poly-component__title, a[href*="/p/MLB"], a[href*="MLB-"]');
          product = a ? a.href : '';
        }
        return { og, product };
      },
    });
    if (r?.result?.product) out.url = r.result.product;
    out.image = r?.result?.og || '';
  } catch { /* página sem permissão: segue só com o endereço */ }
  return out;
}
async function toast(tabId, text, ok) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [text, ok],
      func: (t, good) => {
        const d = document.createElement('div');
        d.textContent = t;
        d.style.cssText = `position:fixed;z-index:2147483647;top:16px;right:16px;padding:12px 16px;border-radius:10px;font:600 14px system-ui;color:#0B1220;background:${good ? '#22D3EE' : '#F87171'};box-shadow:0 6px 20px rgba(0,0,0,.3)`;
        document.body.appendChild(d);
        setTimeout(() => d.remove(), 4000);
      },
    });
  } catch { /* sem permissão para mostrar aviso nessa página */ }
}

// ---------- Automático: janelas minimizadas ----------
async function resolveMinimized(it) {
  let win = null;
  const result = { id: it.id, url: null, image: '' };
  try {
    win = await chrome.windows.create({ url: it.url, state: 'minimized', focused: false });
    const tabId = win.tabs[0].id;
    const final = await waitForStore(tabId, 30000);
    if (final) Object.assign(result, await readStorePage(tabId, final));
  } catch (e) {
    console.warn('[robo] falha ao abrir', it.url, e.message);
  } finally {
    if (win) chrome.windows.remove(win.id).catch(() => {});
  }
  if (result.image) result.image = result.image.replace(/(a-static\.mlcdn\.com\.br\/)\d+x\d+\//, '$11500x1500/');
  if (result.image && needsData(result.url || result.image)) result.imageData = await imageData(result.image);
  result.orig = it.url;
  await api('resolved', result).catch(() => {});
}
function waitForStore(tabId, ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (u) => { if (done) return; done = true; clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpd); resolve(u); };
    const timer = setTimeout(() => finish(null), ms);
    const onUpd = (id, info, tab) => {
      if (id !== tabId) return;
      const u = tab.url || info.url || '';
      try { if (STORE_HOST.test(new URL(u).hostname) && tab.status === 'complete') finish(u); } catch { /* vazio */ }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}
// Mercado Livre: abre o produto numa aba em segundo plano, lê a foto principal e fecha (até 10 s)
async function photoByTab(url) {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 800));
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readOfferFromPage });
        if (res?.result?.image && /^https:/.test(res.result.image)) return res.result.image;
      } catch { /* carregando */ }
    }
    return '';
  } finally { chrome.tabs.remove(tab.id).catch(() => {}); }
}

async function photoOne(f) {
  let image = '';
  if (f.store === 'mercadolivre') {
    const s = await settings();
    if (s.mlTabs === false) return;
    try { image = await photoByTab(f.url); } catch (e) { console.warn('[robo] foto ML', e.message); }
    await api('photo', { id: f.id, image }).catch(() => {});
    return;
  }
  try {
    const r = await fetch(f.url, { credentials: 'include', redirect: 'follow' });
    const html = (await r.text()).slice(0, 800000);
    const m = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    image = m ? m[1].replace(/&amp;/g, '&') : '';
    // Magalu: a foto do og:image vem pequena (470x352); pede a grande
    image = image.replace(/(a-static\.mlcdn\.com\.br\/)\d+x\d+\//, '$11500x1500/');
  } catch (e) { console.warn('[robo] foto', f.url, e.message); }
  const data = image && (f.store === 'magalu' || needsData(f.url)) ? await imageData(image) : '';
  await api('photo', { id: f.id, image, imageData: data }).catch(() => {});
}

// ---------- Sessão do ML e da Amazon (opcional, desligado por padrão) ----------
let lastSent = {};
async function syncSessions() {
  const out = {};
  for (const [store, domain, must] of [['mercadolivre', 'mercadolivre.com.br', /ssid|orgnickp|orguseridp/i], ['amazon', 'amazon.com.br', /session-id|at-acbbr|sess-at/i]]) {
    const cookies = await chrome.cookies.getAll({ domain });
    if (!cookies.some((c) => must.test(c.name))) { out[store] = 'não logado'; continue; }
    const header = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    if (lastSent[store] === header) { out[store] = 'sem mudança'; continue; }
    // ML: manda também a chave de segurança da sessão (a mesma que o Gerador de Links usa)
    let csrf = '';
    if (store === 'mercadolivre') {
      try {
        const html = await (await fetch('https://www.mercadolivre.com.br/afiliados/linkbuilder', { credentials: 'include' })).text();
        csrf = (html.match(/<meta[^>]*name="csrf-token"[^>]*content="([^"]+)"/) || [])[1] || '';
      } catch { /* segue sem */ }
    }
    await api('session', { store, cookie: header, userAgent: navigator.userAgent, csrf });
    lastSent[store] = header;
    out[store] = 'atualizado';
  }
  return out;
}

// ---------- Capturar oferta (página aberta ou link colado) ----------
async function captureTab(tabId) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: readOfferFromPage });
  if (!r?.result) throw new Error('não consegui ler esta página');
  return r.result;
}
async function captureUrl(url) {
  if (!/^https?:\/\//.test(url)) throw new Error('cole um link começando com http');
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    const ok = await waitForStore(tab.id, 25000);
    if (!ok) throw new Error('o link não abriu uma página de loja');
    await new Promise((res) => setTimeout(res, 1500)); // páginas que montam o preço depois de carregar
    return await captureTab(tab.id);
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// ---------- Resolver rápido (botão do Feed): aba em segundo plano, fecha assim que o endereço da loja aparece ----------
async function quickResolve(item) {
  const tab = await chrome.tabs.create({ url: item.url, active: false });
  let finalUrl = null;
  let extra = {};
  try {
    finalUrl = await new Promise((resolve) => {
      const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(onUpd); resolve(null); }, 20000);
      const onUpd = (id, info, t) => {
        if (id !== tab.id) return;
        const u = info.url || t.url || '';
        try {
          if (STORE_HOST.test(new URL(u).hostname)) { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpd); resolve(u); }
        } catch { /* ainda carregando */ }
      };
      chrome.tabs.onUpdated.addListener(onUpd);
    });
    // Todas as lojas: espera a foto principal aparecer na página (até 6 s) e já manda junto com o link.
    if (finalUrl) {
      const until = Date.now() + 6000;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 800));
        try {
          const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readOfferFromPage });
          const d = res?.result;
          if (d?.image && /^https:/.test(d.image)) { extra = { image: d.image, installments: d.installments || '', pix: !!d.pix }; break; }
        } catch { /* página ainda carregando */ }
      }
    }
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
  if (!finalUrl) return { error: 'o link não chegou numa loja em 20 s' };
  // A página não mostrou a foto a tempo: lê a foto por trás (sem abrir aba)
  if (!extra.image && !/mercadoli[bv]re/.test(finalUrl)) {
    try {
      const html = (await (await fetch(finalUrl, { credentials: 'include' })).text()).slice(0, 800000);
      const m = html.match(/data-old-hires="(https:[^"]+)"/) || html.match(/"hiRes":"(https:[^"]+)"/)
        || html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
      if (m && /^https:/.test(m[1])) extra.image = m[1].replace(/&amp;/g, '&');
    } catch { /* segue sem */ }
  }
  if (extra.image) extra.image = extra.image.replace(/(a-static\.mlcdn\.com\.br\/)\d+x\d+\//, '$11500x1500/');
  const imgData = extra.image && needsData(finalUrl) ? await imageData(extra.image) : '';
  const r = await api('resolved', { id: item.id, orig: item.url, url: finalUrl, image: extra.image || '', imageData: imgData, installments: extra.installments, pix: extra.pix });
  return r.ok ? { ok: true, status: r.status } : { error: r.error || 'o robô não aceitou o link' };
}
