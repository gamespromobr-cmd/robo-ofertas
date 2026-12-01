const $ = (s) => document.querySelector(s);
const brl = (n) => (n ? 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '');
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const send = (msg) => new Promise((res) => chrome.runtime.sendMessage(msg, res));
const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const STORE = { mercadolivre: 'Mercado Livre', amazon: 'Amazon', magalu: 'Magalu', shopee: 'Shopee', kabum: 'KaBuM' };

// ---------- Abas ----------
function openTab(t) {
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  document.querySelectorAll('main section').forEach((s) => s.classList.toggle('on', s.id === 't-' + t));
  chrome.storage.local.set({ popupTab: t });
}
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => openTab(b.dataset.t)));
$('#gear').onclick = () => $('#settings').classList.toggle('on');

// ---------- Ajustes e links travados ----------
const KEYS = ['auto', 'closeTab', 'syncSession', 'mlTabs'];
function load() {
  chrome.runtime.sendMessage({ type: 'list' }, (r) => {
    const items = Array.isArray(r?.items) ? r.items : [];
    if (r?.items?.error) { $('#pill').textContent = 'sem conexão'; $('#pill').classList.add('off'); }
    $('#cnt').hidden = !items.length;
    $('#cnt').textContent = items.length;
    $('#list').innerHTML = r?.items?.error ? `<div class="empty">${esc(r.items.error)}</div>`
      : items.length ? items.map((it, i) => `<div class="row"><div><b title="${esc(it.title)}">${esc(it.title)}</b><span class="hint" style="margin:0">${esc(STORE[it.store] || it.store || '')} <span class="p">${brl(it.price)}</span></span></div><button class="btn sec" style="width:auto;padding:7px 10px" data-i="${i}">Resolver</button></div>`).join('')
      : '<div class="empty">Nenhum link travado agora ✔</div>';
    document.querySelectorAll('#list button').forEach((b) => (b.onclick = () => chrome.runtime.sendMessage({ type: 'open', item: items[b.dataset.i] }, () => window.close())));
    for (const k of KEYS) $('#' + k).checked = !!r?.settings?.[k];
  });
}
for (const k of KEYS) {
  $('#' + k).onchange = (e) => chrome.runtime.sendMessage({ type: 'settings', value: { [k]: e.target.checked } }, () => {
    if (k === 'syncSession' && e.target.checked) chrome.runtime.sendMessage({ type: 'sync' }, (r) => ($('#sync').textContent = r?.error ? r.error : `Mercado Livre: ${r?.mercadolivre || '-'} · Amazon: ${r?.amazon || '-'}`));
  });
}
$('#run').onclick = async () => { $('#run').textContent = 'Resolvendo…'; await send({ type: 'run' }); $('#run').textContent = 'Resolver todos'; load(); };

// ---------- Garimpo ----------
let found = [];
let page = '';
function renderFound(store) {
  if (!found.length) {
    $('#hvRes').innerHTML = '';
    $('#hvMsg').textContent = store ? 'Não achei ofertas nesta página. Abra uma busca, lista ou página de ofertas da loja.' : 'Esta página não é de uma loja que o robô garimpa.';
    return;
  }
  $('#hvRes').innerHTML = `<div class="bar"><span><b>${found.length}</b> ofertas em ${esc(STORE[store] || store)}</span><a id="all">desmarcar todas</a></div>
    <div class="list">${found.map((it, i) => `<label class="row"><input type="checkbox" data-i="${i}" checked><img src="${esc(it.image)}" alt=""><div><b title="${esc(it.title)}">${esc(it.title)}</b><span class="p">${brl(it.price)}</span>${it.oldPrice ? `<s>${brl(it.oldPrice)}</s>` : ''}</div></label>`).join('')}</div>
    <button class="btn" id="hvSend" style="margin-top:10px">Enviar ${found.length} para o Feed</button>`;
  const boxes = () => [...document.querySelectorAll('#hvRes input[type=checkbox]')];
  const upd = () => { const n = boxes().filter((b) => b.checked).length; $('#hvSend').textContent = `Enviar ${n} para o Feed`; $('#hvSend').disabled = !n; $('#all').textContent = n ? 'desmarcar todas' : 'marcar todas'; };
  boxes().forEach((b) => (b.onchange = upd));
  $('#all').onclick = () => { const on = !boxes().some((b) => b.checked); boxes().forEach((b) => (b.checked = on)); upd(); };
  $('#hvSend').onclick = async () => {
    const items = boxes().filter((b) => b.checked).map((b) => found[b.dataset.i]);
    $('#hvSend').disabled = true;
    $('#hvSend').textContent = 'Enviando…';
    const r = await send({ type: 'harvest-send', page, items });
    if (r?.error) { $('#hvMsg').textContent = r.error; $('#hvSend').disabled = false; upd(); return; }
    $('#hvRes').innerHTML = '';
    $('#hvMsg').className = 'msg ok';
    $('#hvMsg').textContent = `✔ ${r.added} novas no Feed${r.updated ? `, ${r.updated} com preço atualizado` : ''}${r.skipped ? ` (${r.skipped} já estavam lá)` : ''}. Veja na aba ⛏ ${STORE[found[0]?.store] || ''} do Feed.`;
    found = [];
  };
}
$('#hv').onclick = async () => {
  const tab = await activeTab();
  $('#hv').disabled = true;
  $('#hv').textContent = 'Garimpando…';
  $('#hvMsg').className = 'msg';
  $('#hvMsg').textContent = '';
  const r = await send({ type: 'harvest', tabId: tab.id });
  $('#hv').disabled = false;
  $('#hv').textContent = '⛏ Garimpar de novo';
  if (r?.error) { $('#hvMsg').textContent = r.error; return; }
  found = r.items || [];
  page = r.page;
  renderFound(r.store);
};

// ---------- Capturar uma oferta ----------
let cap = null;
const num = (v) => { const n = Number(String(v || '').replace(/[^\d,.]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : null; };
function showCap(r) {
  if (r?.error) { $('#capMsg').textContent = r.error; return; }
  cap = r;
  $('#capForm').style.display = '';
  $('#cImg').src = r.image || '';
  $('#cTitle').value = r.title || '';
  $('#cPrice').value = r.price ? String(r.price).replace('.', ',') : '';
  $('#cOld').value = r.oldPrice ? String(r.oldPrice).replace('.', ',') : '';
  $('#cInst').value = r.installments || '';
  $('#cPix').checked = !!r.pix;
  $('#capMsg').textContent = r.price ? 'Confira e envie.' : 'Não achei o preço: digite antes de enviar.';
}
$('#capTab').onclick = async () => {
  $('#capMsg').textContent = 'Lendo a página…';
  const tab = await activeTab();
  showCap(await send({ type: 'capture-tab', tabId: tab.id }));
};
$('#capGo').onclick = async () => {
  const url = $('#capUrl').value.trim();
  if (!url) return;
  $('#capMsg').textContent = 'Abrindo o link…';
  showCap(await send({ type: 'capture-url', url }));
};
$('#capUrl').onkeydown = (e) => { if (e.key === 'Enter') $('#capGo').click(); };
$('#cSend').onclick = async () => {
  if (!cap) return;
  const offer = { ...cap, title: $('#cTitle').value.trim(), price: num($('#cPrice').value), oldPrice: num($('#cOld').value), coupon: $('#cCoupon').value.trim(), installments: $('#cInst').value.trim(), pix: $('#cPix').checked };
  if (!offer.price) { $('#capMsg').textContent = 'Digite o preço.'; return; }
  $('#cSend').disabled = true;
  const r = await send({ type: 'send', offer });
  $('#cSend').disabled = false;
  $('#capMsg').textContent = r?.error ? r.error : r.status === 'ok' ? '✔ Está no Feed, pronta para publicar (com o seu link de afiliado).' : r.note || `Foi para o Feed (${r.status})`;
  if (!r?.error) { $('#capForm').style.display = 'none'; $('#capUrl').value = ''; cap = null; }
};

// ---------- Início: abre na aba certa para a página aberta ----------
(async () => {
  load();
  const tab = await activeTab();
  let host = '';
  try { host = new URL(tab.url).hostname.replace(/^www\./, ''); } catch { /* página interna */ }
  $('#host').textContent = host || 'Games Promo';
  const isProduct = /\/dp\/|\/p\/MLB|produto\.mercadolivre|\/p\/[a-z0-9]+\/|-i\.\d+\.\d+|\/produto\/\d+/i.test(tab.url || '');
  const { popupTab } = await chrome.storage.local.get('popupTab');
  openTab(isProduct ? 'captura' : /mercadoli|amazon|magazineluiza|shopee|kabum/.test(host) ? 'garimpo' : popupTab || 'garimpo');
})();
