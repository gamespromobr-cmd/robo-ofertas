// Extensão do Robô de Ofertas (Games Promo).
// Pega no robô as ofertas que chegaram com link encurtado/travado de outro grupo, abre cada link numa janela
// minimizada do seu Chrome (como se você clicasse), espera chegar na página da loja, lê o endereço e a foto,
// fecha a janela e devolve para o robô, que troca pelo seu link de afiliado.
import { BASE, TOKEN } from './config.js';

const STORE_HOST = /(^|\.)(amazon\.com\.br|mercadolivre\.com\.br|mercadolibre\.com|shopee\.com\.br|aliexpress\.com|aliexpress\.us|magazineluiza\.com\.br|kabum\.com\.br|nuuvem\.com|terabyteshop\.com\.br|pichau\.com\.br|casasbahia\.com\.br|americanas\.com\.br)$/i;
const MAX_POR_RODADA = 5;
let running = false;

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('robo', { periodInMinutes: 1 });
  tick();
});
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('robo', { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => a.name === 'robo' && tick());
chrome.action.onClicked.addListener(() => tick());

async function api(path, body) {
  const r = await fetch(`${BASE}/ext/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-robo-token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`robô respondeu ${r.status}`);
  return r.json();
}

function badge(text, color = '#22D3EE') {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const { items = [] } = await api('pending');
    badge(items.length ? String(items.length) : '');
    for (const it of items.slice(0, MAX_POR_RODADA)) await resolveOne(it);
    if (items.length) badge('');
    // Fotos que faltam: lê a página do produto (sem abrir janela) e pega a foto principal (og:image)
    const { items: fotos = [] } = await api('photos');
    for (const f of fotos) await photoOne(f);
  } catch (e) {
    console.warn('[robo]', e.message);
    badge('!', '#F87171');
  } finally {
    running = false;
  }
}

async function resolveOne(it) {
  let win = null;
  let result = { id: it.id, url: null, image: '' };
  try {
    win = await chrome.windows.create({ url: it.url, state: 'minimized', focused: false });
    const tabId = win.tabs[0].id;
    const final = await waitForStore(tabId, 30000);
    if (final) {
      result.url = final;
      try {
        const [r] = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            const og = document.querySelector('meta[property="og:image"]')?.content || '';
            // Vitrine "social" do Mercado Livre: pega o produto em destaque
            let product = '';
            if (/\/social\//.test(location.pathname)) {
              const a = document.querySelector('.rl-card-featured a.poly-component__title, a.poly-component__title, a[href*="/p/MLB"], a[href*="MLB-"]');
              product = a ? a.href : '';
            }
            return { og, product };
          },
        });
        if (r?.result?.product) result.url = r.result.product;
        result.image = r?.result?.og || '';
      } catch { /* sem permissão nessa página: segue só com o endereço */ }
    }
  } catch (e) {
    console.warn('[robo] falha ao abrir', it.url, e.message);
  } finally {
    if (win) chrome.windows.remove(win.id).catch(() => {});
  }
  await api('resolved', result).catch(() => {});
}

async function photoOne(f) {
  let image = '';
  try {
    const r = await fetch(f.url, { credentials: 'include', redirect: 'follow' });
    const html = (await r.text()).slice(0, 800000);
    const m = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    image = m ? m[1].replace(/&amp;/g, '&') : '';
  } catch (e) {
    console.warn('[robo] foto', f.url, e.message);
  }
  await api('photo', { id: f.id, image }).catch(() => {});
}

function waitForStore(tabId, ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (u) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpd);
      resolve(u);
    };
    const timer = setTimeout(() => finish(null), ms);
    const onUpd = (id, info, tab) => {
      if (id !== tabId) return;
      const u = tab.url || info.url || '';
      try {
        if (STORE_HOST.test(new URL(u).hostname) && (info.status === 'complete' || tab.status === 'complete')) finish(u);
      } catch { /* endereço ainda vazio */ }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}
