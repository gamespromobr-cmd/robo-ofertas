const $ = (s) => document.querySelector(s);
const brl = (n) => (n ? 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '');
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function load() {
  chrome.runtime.sendMessage({ type: 'list' }, (r) => {
    const items = Array.isArray(r?.items) ? r.items : [];
    $('#list').innerHTML = r?.items?.error ? `<li class="muted">${esc(r.items.error)}</li>`
      : items.length ? items.map((it, i) => `<li><div><b title="${esc(it.title)}">${esc(it.title)}</b><span class="muted">${esc(it.store || '')} ${brl(it.price)}</span></div><button data-i="${i}">Resolver</button></li>`).join('')
      : '<li class="muted">Nenhum link travado agora ✔</li>';
    document.querySelectorAll('#list button').forEach((b) => (b.onclick = () => chrome.runtime.sendMessage({ type: 'open', item: items[b.dataset.i] }, () => window.close())));
    for (const k of ['auto', 'closeTab', 'syncSession', 'mlTabs']) $('#' + k).checked = !!r?.settings?.[k];
  });
}
for (const k of ['auto', 'closeTab', 'syncSession', 'mlTabs']) {
  $('#' + k).onchange = (e) => chrome.runtime.sendMessage({ type: 'settings', value: { [k]: e.target.checked } }, () => {
    if (k === 'syncSession' && e.target.checked) chrome.runtime.sendMessage({ type: 'sync' }, (r) => ($('#sync').textContent = r?.error ? r.error : `ML: ${r?.mercadolivre || '-'} · Amazon: ${r?.amazon || '-'}`));
  });
}
$('#run').onclick = () => { $('#run').textContent = 'Resolvendo…'; chrome.runtime.sendMessage({ type: 'run' }, () => { $('#run').textContent = 'Resolver todos agora'; load(); }); };
load();

// ---------- Capturar oferta ----------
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
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.runtime.sendMessage({ type: 'capture-tab', tabId: tab.id }, showCap);
};
$('#capGo').onclick = () => {
  const url = $('#capUrl').value.trim();
  if (!url) return;
  $('#capMsg').textContent = 'Abrindo o link…';
  chrome.runtime.sendMessage({ type: 'capture-url', url }, showCap);
};
$('#capUrl').onkeydown = (e) => { if (e.key === 'Enter') $('#capGo').click(); };
$('#cSend').onclick = () => {
  if (!cap) return;
  const offer = { ...cap, title: $('#cTitle').value.trim(), price: num($('#cPrice').value), oldPrice: num($('#cOld').value), coupon: $('#cCoupon').value.trim(), installments: $('#cInst').value.trim(), pix: $('#cPix').checked };
  if (!offer.price) { $('#capMsg').textContent = 'Digite o preço.'; return; }
  $('#cSend').disabled = true;
  chrome.runtime.sendMessage({ type: 'send', offer }, (r) => {
    $('#cSend').disabled = false;
    $('#capMsg').textContent = r?.error ? r.error : r.status === 'ok' ? '✔ Está no Feed, pronta para publicar (com o seu link de afiliado).' : `Foi para o Feed, mas: ${r.note || r.status}`;
    if (!r?.error) { $('#capForm').style.display = 'none'; $('#capUrl').value = ''; cap = null; }
  });
};
