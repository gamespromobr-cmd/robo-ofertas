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
    for (const k of ['auto', 'closeTab', 'syncSession']) $('#' + k).checked = !!r?.settings?.[k];
  });
}
for (const k of ['auto', 'closeTab', 'syncSession']) {
  $('#' + k).onchange = (e) => chrome.runtime.sendMessage({ type: 'settings', value: { [k]: e.target.checked } }, () => {
    if (k === 'syncSession' && e.target.checked) chrome.runtime.sendMessage({ type: 'sync' }, (r) => ($('#sync').textContent = r?.error ? r.error : `ML: ${r?.mercadolivre || '-'} · Amazon: ${r?.amazon || '-'}`));
  });
}
$('#run').onclick = () => { $('#run').textContent = 'Verificando…'; chrome.runtime.sendMessage({ type: 'run' }, () => { $('#run').textContent = 'Verificar agora'; load(); }); };
load();
