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
const KEYS = ['auto', 'autoMagalu', 'closeTab', 'syncSession', 'mlTabs'];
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
// Lê a página → mostra a lista (foto, preço, desconto e o SEU link já convertido) → você escolhe e manda
// para a fila de publicação (um grupo seu) ou só para o Feed.
let found = [];
let page = '';
let store = '';
const pct = (i) => (i.oldPrice && i.oldPrice > i.price ? Math.round((1 - i.price / i.oldPrice) * 100) : null);
function visible() {
  const min = Number($('#fMin')?.value || 0);
  const sort = $('#fSort')?.value || '';
  const list = found.map((it, i) => ({ ...it, i })).filter((it) => (pct(it) || 0) >= min);
  if (sort === 'desconto') list.sort((x, y) => (pct(y) ?? -1) - (pct(x) ?? -1));
  if (sort === 'preco') list.sort((x, y) => x.price - y.price);
  return list;
}
function drawList() {
  const list = visible();
  $('#hvList').innerHTML = list.length ? list.map((it) => `<label class="row"><input type="checkbox" data-i="${it.i}" ${it.on !== false ? 'checked' : ''}><img src="${esc(it.image)}" alt=""><div>
      <b title="${esc(it.title)}">${esc(it.title)}</b>
      <span class="p">${brl(it.price)}</span>${it.oldPrice ? `<s>${brl(it.oldPrice)}</s>` : ''}${pct(it) ? ` <span class="off">-${pct(it)}%</span>` : ''}
      <span class="lnk">${it.affiliateUrl ? `🔗 ${esc(it.affiliateUrl.replace(/^https?:\/\//, '').slice(0, 42))}` : it.convError ? `⚠ ${esc(it.convError)}` : 'convertendo o link…'}</span></div></label>`).join('')
    : '<div class="empty">Nenhuma oferta com esse filtro.</div>';
  document.querySelectorAll('#hvList input[type=checkbox]').forEach((b) => (b.onchange = () => { found[b.dataset.i].on = b.checked; count(); }));
  count();
}
function count() {
  const n = visible().filter((it) => found[it.i].on !== false).length;
  $('#hvFila').textContent = `Mandar ${n} para a fila`;
  $('#hvFeed').textContent = `Só para o Feed (${n})`;
  $('#hvFila').disabled = $('#hvFeed').disabled = !n;
}
async function convertAll() {
  // Converte em lotes de 20 para a lista ir aparecendo
  for (let k = 0; k < found.length; k += 20) {
    const part = found.slice(k, k + 20);
    const r = await send({ type: 'harvest-convert', items: part.map((x) => ({ url: x.url })) });
    (r?.items || []).forEach((c, j) => { if (c?.url) found[k + j].affiliateUrl = c.url; else found[k + j].convError = c?.error || 'não converteu'; });
    drawList();
  }
}
async function renderFound() {
  if (!found.length) {
    $('#hvRes').innerHTML = '';
    $('#hvMsg').textContent = store ? 'Não achei ofertas nesta página. Abra uma busca, lista ou página de ofertas da loja.' : 'Esta página não é de uma loja que o robô garimpa (Mercado Livre, Amazon, Magalu, Shopee, KaBuM).';
    return;
  }
  const t = await send({ type: 'targets' });
  const opts = (t?.targets || []).map((g) => `<option value="${esc(g.id)}" ${g.id === t.default ? 'selected' : ''}>${esc(g.name)}</option>`).join('');
  $('#hvRes').innerHTML = `<div class="bar"><span><b>${found.length}</b> ofertas · ${esc(STORE[store] || store)}</span><a id="all">desmarcar todas</a></div>
    <div class="filters"><select id="fSort"><option value="">Ordem da página</option><option value="desconto">Maior desconto</option><option value="preco">Menor preço</option></select>
      <select id="fMin"><option value="0">Qualquer desconto</option><option value="10">10% ou mais</option><option value="20">20% ou mais</option><option value="30">30% ou mais</option><option value="50">50% ou mais</option></select></div>
    <div class="list" id="hvList"></div>
    <div class="send"><select id="hvTarget">${opts || '<option value="">(nenhum grupo seu encontrado)</option>'}</select>
      <button class="btn" id="hvFila">Mandar para a fila</button><button class="btn sec" id="hvFeed">Só para o Feed</button></div>`;
  $('#fSort').onchange = drawList;
  $('#fMin').onchange = drawList;
  $('#all').onclick = () => { const vis = visible(); const on = !vis.some((it) => found[it.i].on !== false); vis.forEach((it) => (found[it.i].on = on)); $('#all').textContent = on ? 'desmarcar todas' : 'marcar todas'; drawList(); };
  const go = async (mode) => {
    const items = visible().filter((it) => found[it.i].on !== false).map((it) => found[it.i]);
    const target = $('#hvTarget').value;
    if (mode === 'fila' && !target) { $('#hvMsg').textContent = 'Escolha o grupo.'; return; }
    $('#hvFila').disabled = $('#hvFeed').disabled = true;
    $('#hvMsg').className = 'msg';
    $('#hvMsg').textContent = 'Enviando…';
    const r = await send({ type: 'harvest-send', page, items, mode, target });
    if (r?.error) { $('#hvMsg').textContent = r.error; count(); return; }
    $('#hvRes').innerHTML = '';
    $('#hvMsg').className = 'msg ok';
    $('#hvMsg').textContent = mode === 'fila'
      ? `✔ ${r.queued} na fila de publicação (saem com intervalo entre uma e outra). Também ficam no Feed, aba ⛏ ${STORE[store] || ''}.`
      : `✔ ${r.added} novas no Feed${r.updated ? `, ${r.updated} com preço atualizado` : ''}. Aba ⛏ ${STORE[store] || ''}.`;
    found = [];
  };
  $('#hvFila').onclick = () => go('fila');
  $('#hvFeed').onclick = () => go('feed');
  drawList();
  convertAll();
}
$('#hv').onclick = async () => {
  const tab = await activeTab();
  $('#hv').disabled = true;
  $('#hv').textContent = 'Garimpando… (rolando a página)';
  $('#hvMsg').className = 'msg';
  $('#hvMsg').textContent = '';
  $('#hvRes').innerHTML = '';
  const r = await send({ type: 'harvest', tabId: tab.id });
  $('#hv').disabled = false;
  $('#hv').textContent = '⛏ Garimpar de novo';
  if (r?.error) { $('#hvMsg').textContent = r.error; return; }
  found = r.items || [];
  page = r.page;
  store = r.store;
  renderFound();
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
