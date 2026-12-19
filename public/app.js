// Painel do Robô de Ofertas — páginas com menu lateral.
const NAV = [
  ['inicio', '⌂', 'Início'],
  ['feed', '✦', 'Feed de Ofertas'],
  ['curadoria', '✓', 'Curadoria'],
  ['publicar', '＋', 'Publicar Oferta'],
  ['minhas', '◈', 'Minhas Ofertas'],
  ['cupons', '%', 'Cupons'],
  ['links', '↗', 'Links e cliques'],
  ['§', 'Automações'],
  ['mensagem', '✉', 'Enviar Mensagem'],
  ['divulgador', '⚡', 'Divulgador Automático'],
  ['espelhamento', '⇄', 'Espelhamento'],
  ['postagens', '☷', 'Postagens'],
  ['feedesp', '🧠', 'Feed Espelhamento'],
  ['analytics', '📈', 'Analytics'],
  ['fila', '☰', 'Fila de Envios'],
  ['§', 'Configurações'],
  ['whatsapp', '◉', 'WhatsApp'],
  ['lojas', '🏷', 'Programas de Afiliado'],
  ['templates', '✎', 'Templates'],
  ['config', '⚙', 'Configurações'],
  ['ferramentas', '🔧', 'Ferramentas'],
];
const STORE_NAME = { mercadolivre: 'Mercado Livre', amazon: 'Amazon', shopee: 'Shopee', aliexpress: 'AliExpress', awin: 'Awin', magalu: 'Magalu', kabum: 'KaBuM!', pichau: 'Pichau', terabyte: 'Terabyte' };
const BADGE = { imperdivel: ['IMPERDÍVEL', 'Menor preço do histórico'], excelente: ['EXCELENTE', 'Caiu 10% ou mais'], bom: ['BOM PREÇO', 'Caiu 3% ou mais'] };
const STATUS = { ok: ['pronta', 'ok'], sem_link: ['precisa do link', 'warn'], sem_afiliacao: ['sem afiliação', 'bad'], pendente: ['analisando…', 'info'], erro: ['erro', 'bad'], ignorada: ['ignorada', ''] };

let page = location.hash.slice(1) || 'inicio';
let S = { state: null, cfg: null };
let feedSel = new Set();
let feedQuery = { hours: 24, status: 'todas_afiliaveis', sort: 'recentes' };
try { const saved = JSON.parse(localStorage.getItem('feedQuery') || 'null'); if (saved) { delete saved.games; feedQuery = { ...feedQuery, ...saved }; } } catch {}
const FEED_EVERY = 25;
let feedCountdown = FEED_EVERY;
let feedSeenMax = 0;
let editing = null;
let feedTimer = null;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const brl = (n) => (n == null || n === '' ? '' : 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const store = (s) => STORE_NAME[s] || s || '—';
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'agora' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} d`; };
const dt = (t) => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
// Foto da loja (direto do site da loja, sem guardar nada) tem prioridade; a miniatura do grupo é só reserva
const imgOf = (o) => o.image_url || (o.image_path && (o.photo_ok || o.source !== 'grupo' || S.cfg.images?.groupPhoto === 'usar') ? `img/${o.image_path}` : '');
const groupName = (jid) => S.state?.wa.groups.find((g) => g.jid === jid)?.subject || S.groupNames?.[jid] || (String(jid).endsWith('@g.us') ? 'grupo (carregando nome…)' : jid);

async function api(path, body, method) {
  const r = await fetch('api/' + path, body !== undefined ? { method: method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : method ? { method } : {});
  if (r.status === 401) { location.reload(); throw new Error('login'); }
  const j = await r.json();
  if (j && j.error) throw new Error(j.error);
  return j;
}
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.style.background = bad ? 'var(--bad)' : 'var(--accent)'; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => (t.style.display = 'none'), 3200); }
async function guard(fn) { try { return await fn(); } catch (e) { toast(e.message, true); } }
async function saveStripPhrases() {
  S.cfg.stripPhrases = $('#strip-phrases').value.split('\n').map((x) => x.trim()).filter((x) => x.length >= 4).slice(0, 50);
  await saveCfg('Frases salvas ✔ Saem das próximas mensagens');
}
async function saveCfg(msg = 'Salvo ✔') { S.cfg = await api('config', S.cfg); toast(msg); await refreshState(); }
function openModal(html) { $('#modal-box').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

async function refreshState() {
  S.state = await api('state');
  const w = S.state.wa;
  $('#wa-chip').innerHTML = (w.status === 'conectado' ? '🟢 ' : w.status.includes('QR') ? '🟡 ' : '🔴 ') + esc(w.status === 'conectado' ? (w.me?.id || '').split('@')[0] : w.status);
  const pend = S.state.queue?.pendente || 0;
  document.querySelectorAll('nav a[data-p="fila"] .badge').forEach((b) => (b.textContent = pend || ''));
}

function renderNav() {
  $('#nav').innerHTML = NAV.map((n) => n[0] === '§' ? `<div class="sec">${n[1]}</div>`
    : `<a href="#${n[0]}" data-p="${n[0]}" class="${n[0] === page ? 'on' : ''}"><span class="ic">${n[1]}</span>${n[2]}${n[0] === 'fila' ? '<span class="badge"></span>' : ''}</a>`).join('');
}
// "Mandar pro robô": o favorito do navegador volta para cá com #link=<endereço da página da loja>
async function takeLinkFromHash() {
  if (!location.hash.startsWith('#link=')) return false;
  const [rawUrl, rawImg = ''] = location.hash.slice(6).split('&img=');
  const url = decodeURIComponent(rawUrl);
  const image = decodeURIComponent(rawImg);
  let pend = null;
  try { pend = JSON.parse(localStorage.getItem('pendingLink') || 'null'); } catch {}
  history.replaceState(null, '', location.pathname + '#feed');
  page = 'feed';
  if (pend && Date.now() - pend.at < 2 * 3600000) {
    try {
      const o = await api(`offer/${pend.id}/link`, { url, image });
      localStorage.removeItem('pendingLink');
      toast(o.status === 'ok' ? `Link salvo: "${(pend.title || '').slice(0, 40)}" pronta para publicar ✔` : 'Link salvo, mas essa loja não está nos seus programas de afiliado', o.status !== 'ok');
    } catch (e) { toast(e.message, true); }
  } else {
    toast('Nenhuma oferta esperando link. Use "Abrir link do grupo" no card antes.', true);
  }
  return true;
}
const BOOKMARKLET = () => `javascript:(function(){var m=document.querySelector('meta[property=\\'og:image\\']');location.href='${location.origin}${location.pathname}#link='+encodeURIComponent(location.href)+'&img='+encodeURIComponent(m?m.content:'')})()`;
function openOriginal(id) {
  const o = (S.feedRows || []).find((x) => x.id === id); if (!o) return;
  const urls = JSON.parse(o.original_url || '[]').filter((u) => !/chat\.whatsapp|wa\.me|t\.me\/|instagram|godg\.me/i.test(u));
  if (!urls.length) return toast('Essa oferta veio sem link', true);
  try { localStorage.setItem('pendingLink', JSON.stringify({ id, at: Date.now(), title: o.title })); } catch {}
  window.open(urls[0], '_blank', 'noopener');
  toast('Na página do produto, clique no favorito "📌 Mandar pro robô"');
}
window.addEventListener('hashchange', async () => { if (await takeLinkFromHash()) { renderNav(); return render(); } page = location.hash.slice(1) || 'inicio'; editing = null; document.body.classList.remove('nav-open'); renderNav(); render(); });

// ---------- Componentes ----------
function groupPicker(id, selected = [], { onlyAdmin = false } = {}) {
  const groups = (S.state.wa.groups || []).filter((g) => !onlyAdmin || g.isAdmin);
  const lists = S.cfg.lists || [];
  if (!groups.length) return `<p class="muted">${S.state.wa.status === 'conectado' ? (onlyAdmin ? 'Nenhum grupo em que o número é admin.' : 'Nenhum grupo.') + ' <a href="#" onclick="refreshGroups();return false">Atualizar grupos</a>' : 'Conecte o WhatsApp primeiro (WhatsApp e Grupos).'}</p>`;
  return `<div id="${id}">${lists.length && id !== 'l-groups' ? `<div class="list" style="margin-bottom:8px">${lists.map((l) => `<label class="item"><input type="checkbox" value="list:${l.id}" ${selected.includes('list:' + l.id) ? 'checked' : ''}>
    📋 <b>Lista: ${esc(l.name)}</b><small>${l.jids.length} grupo(s) · grupos que você puser na lista depois também recebem</small></label>`).join('')}</div>` : ''}
    <input type="text" placeholder="Buscar grupo…" oninput="filterList(this)"><div class="list" style="margin-top:6px">${groups.map((g) => `
    <label class="item" data-name="${esc(g.subject.toLowerCase())}"><input type="checkbox" value="${g.jid}" ${selected.includes(g.jid) ? 'checked' : ''}>
    ${esc(g.subject)}<small>${g.size} membros${g.isAdmin ? ' · admin' : ''}</small></label>`).join('')}</div></div>`;
}
function pickedGroups(id) { return [...document.querySelectorAll(`#${id} input[type=checkbox]:checked`)].map((i) => i.value); }
function pickList(id, listId) { const l = (S.cfg.lists || []).find((x) => x.id === listId); l?.jids.forEach((j) => { const c = document.querySelector(`#${id} input[value="${j}"]`); if (c) c.checked = true; }); }
function filterList(inp) { const q = inp.value.toLowerCase(); inp.nextElementSibling.querySelectorAll('.item').forEach((el) => (el.style.display = el.dataset.name.includes(q) ? '' : 'none')); }
async function refreshGroups() { await guard(async () => { await api('groups/refresh', {}); await refreshState(); render(); toast('Grupos atualizados'); }); }
function chips(name, options, selected, multi = true) {
  return `<div class="chips" data-chips="${name}">${options.map(([v, l]) => `<span class="chip ${(multi ? selected.includes(v) : selected === v) ? 'on' : ''}" data-v="${esc(v)}" onclick="toggleChip(this,${multi})">${esc(l)}</span>`).join('')}</div>`;
}
function toggleChip(el, multi) { if (!multi) el.parentElement.querySelectorAll('.chip').forEach((c) => c.classList.remove('on')); el.classList.toggle('on', multi ? !el.classList.contains('on') : true); }
function chipVals(name) { return [...document.querySelectorAll(`[data-chips="${name}"] .chip.on`)].map((c) => c.dataset.v); }
function chipVal(name) { return chipVals(name)[0]; }
const storeOpts = () => Object.keys(S.state.stores).map((k) => [k, store(k)]);
function sparkline(hist) {
  if (!hist || hist.length < 2) return '<span>Ainda sem variação</span>';
  const p = hist.map((h) => h.price); const min = Math.min(...p); const max = Math.max(...p); const w = 90; const hh = 24;
  const pts = p.map((v, i) => `${(i / (p.length - 1)) * w},${max === min ? hh / 2 : hh - ((v - min) / (max - min)) * hh}`).join(' ');
  const first = p[0]; const last = p[p.length - 1]; const pct = ((last - first) / first) * 100;
  return `<svg width="${w}" height="${hh}"><polyline fill="none" stroke="${pct <= 0 ? '#34d399' : '#f87171'}" stroke-width="2" points="${pts}"/></svg><span>${pct > 0 ? '+' : ''}${pct.toFixed(1)}%</span>`;
}
const tplOptions = (sel) => `<option value="">Template padrão</option>` + (S.templates || []).map((t) => `<option value="${t.id}" ${String(sel) === String(t.id) ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
async function loadTemplates() { S.templates = await api('templates'); }

// ---------- Início ----------
function connCard(cx) {
  const dot = (v) => (v.ok === true ? '🟢' : v.ok === false ? '🔴' : '⚪');
  const order = ['WhatsApp', 'Mercado Livre', 'Amazon', 'Shopee', 'AliExpress'];
  const rows = order.filter((k) => cx[k]).map((k) => `<tr><td>${dot(cx[k])} <b>${k}</b></td><td>${esc(cx[k].msg)}</td><td class="muted">${cx[k].ok === false ? 'caiu ' + ago(cx[k].since) : 'testado ' + ago(cx[k].at)}</td></tr>`).join('');
  return `<div class="card"><h2>Conexões</h2>${rows ? `<table>${rows}</table>` : '<p class="muted">Ainda testando (leva até 1 minuto depois de reiniciar).</p>'}
    <p class="muted">🟢 funcionando · 🔴 caiu (você também recebe aviso no WhatsApp${S.cfg.alerts?.phone ? '' : ', <b>cadastre o seu número em Configurações → Preferências</b>'}) · ⚪ não configurado. Testa sozinho a cada 30 min.</p>
    <div class="btns"><button class="btn sec sm" onclick="connCheck(this)">Testar agora</button></div></div>`;
}
async function connCheck(b) { b.disabled = true; b.textContent = 'Testando…'; await guard(async () => { await api('connections/check', {}); render(); }); }
// Cartão do "PC de casa": extensão online? correção automática ligada (de longe)?
async function pcCard() {
  let e;
  try { e = await api('ext-status'); } catch { return ''; }
  const on = e.lastSeen && Date.now() - e.lastSeen < 3 * 60000;
  const auto = e.autoRemote;
  return `<div class="card" style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
    <div style="flex:1;min-width:240px"><h2 style="margin:0 0 4px">PC de casa (extensão do Chrome) ${on ? '<span class="tag ok">🟢 ligado</span>' : `<span class="tag bad">🔴 ${e.lastSeen ? 'sem sinal ' + ago(e.lastSeen) : 'nunca conectou'}</span>`}</h2>
      <p class="muted" style="margin:0">${on ? `Extensão ${esc(e.version || '')} respondendo.` : 'Abra o Chrome com a extensão no PC.'} ${e.pending} oferta(s) do Feed e ${e.waiting} mensagem(ns) do espelho com link travado.</p></div>
    <label class="inline" style="font-weight:600"><input type="checkbox" ${auto === true ? 'checked' : ''} onchange="setRemoteAuto(this.checked)"> Resolver links travados sozinho (todas as lojas)</label>
  </div>`;
}
async function setRemoteAuto(on) {
  S.cfg.extAutoRemote = on;
  await saveCfg(on ? 'O PC vai resolver os links travados sozinho ✔ (até 1 minuto para começar)' : 'Correção automática desligada (a Magalu continua automática)');
  render();
}

async function pInicio() {
  const pc = await pcCard();
  const cx = await api('connections');
  const s = await api('stats');
  const autos = await api('automations');
  const max = Math.max(1, ...s.dias.flatMap((d) => [d.ofertas, d.enviadas, d.cliques]));
  const w = S.state.wa; const cfg = S.cfg;
  const steps = [
    [w.status === 'conectado', 'Conectar o WhatsApp do robô', 'whatsapp'],
    [S.state.configured.length > 0, 'Cadastrar pelo menos uma loja (Programas de Afiliado)', 'lojas'],
    [(cfg.feedSources || []).length > 0, 'Escolher grupos para monitorar no Feed', 'whatsapp'],
    [!!cfg.profile.shortBase, 'Ligar os links curtos com o seu domínio', 'config'],
    [autos.some((a) => a.enabled), 'Criar um Divulgador automático', 'divulgador'],
  ];
  return pc + connCard(cx) + `<div class="stats">
    ${[['Ofertas hoje no Feed', s.hoje.ofertas], ['Prontas para postar', s.prontas], ['Precisam do link', s.semLink], ['Enviadas hoje', s.hoje.enviadas], ['Cliques hoje', s.hoje.cliques], ['Na fila', s.fila.pendente || 0]]
      .map(([l, v]) => `<div class="stat"><span>${l}</span><b>${v}</b></div>`).join('')}</div>
  <div class="row" style="grid-template-columns:2fr 1fr;align-items:start">
   <div class="card"><h2>Últimos 7 dias</h2><div class="legend"><span><span class="tag" style="background:#22D3EE"> </span> ofertas no feed</span><span><span class="tag" style="background:#34d399"> </span> enviadas</span><span><span class="tag" style="background:#facc15"> </span> cliques</span></div>
    <div class="bars">${s.dias.map((d) => `<div class="col"><div class="bw"><div style="height:${(d.ofertas / max) * 120}px;background:#22D3EE" title="${d.ofertas} ofertas"></div><div style="height:${(d.enviadas / max) * 120}px;background:#34d399" title="${d.enviadas} enviadas"></div><div style="height:${(d.cliques / max) * 120}px;background:#facc15" title="${d.cliques} cliques"></div></div>${d.dia}</div>`).join('')}</div></div>
   <div class="card"><h2>Primeiros passos</h2><ul class="check" style="padding-left:18px">${steps.map(([ok, t, p]) => `<li>${ok ? '✅' : '⬜'} <a href="#${p}">${t}</a></li>`).join('')}</ul></div>
  </div>
  <div class="row" style="align-items:start">
   <div class="card"><h2>Lojas no Feed (7 dias)</h2>${s.lojas.length ? `<table>${s.lojas.map((l) => `<tr><td>${esc(store(l.store))}</td><td>${l.n}</td></tr>`).join('')}</table>` : '<p class="muted">Nada ainda.</p>'}</div>
   <div class="card"><h2>Links mais clicados</h2>${s.topLinks.length ? `<table>${s.topLinks.map((l) => `<tr><td>${esc((l.title || l.code).slice(0, 60))}</td><td>${l.clicks}</td></tr>`).join('')}</table>` : '<p class="muted">Nada ainda.</p>'}</div>
  </div>`;
}

// ---------- Feed ----------
const CAT_ICON = { 'Alimentos e Bebidas': '🍫', 'Animais e Pet': '🐾', Automotivo: '🚗', 'Bebê e Criança': '🍼', 'Brinquedos e Hobbies': '🧸', 'Câmeras e Acessórios': '📷', 'Construção e Jardim': '🪴', 'Cursos e Aulas': '🎓', Eletrodomésticos: '🧊', 'Eletrônicos e Áudio': '🎧', Eletroportáteis: '🍳', 'Esportes e Fitness': '🏋️', Farmácia: '💊', Ferramentas: '🔧', Games: '🎮', Informática: '💻', 'Instrumentos Musicais': '🎸', 'Joias e Relógios': '⌚', 'Livros e Revistas': '📚', 'Moda e Acessório': '👕', 'Moda Esportiva': '👟', 'Móveis e Decoração': '🛋️', 'Papelaria e Escritório': '✏️', 'Passagem Aérea': '✈️', Perfumes: '🌸', 'Perfumes e Beleza': '💄', 'Saúde e Bem-estar': '❤️', Smartphones: '📱', 'Software e Apps': '💿', 'Streaming e Assinaturas': '📺', 'Transporte e Mobilidade': '🛴', 'TV e Video': '🖥️', 'Utilidades Domésticas': '🏠', 'Viagem e Turismo': '🧳', Outros: '📦' };
// Caixa de seleção múltipla com busca (como os filtros do Afilimais)
function msel(id, placeholder, options, selected = []) {
  const sel = new Set(selected);
  return `<div class="msel" id="${id}" data-ph="${esc(placeholder)}"><button type="button" class="msel-btn" onclick="toggleMsel('${id}',event)"><span>${mselLabel(placeholder, selected.length)}</span><span>▾</span></button>
   <div class="msel-pop"><input type="text" placeholder="Buscar…" oninput="mselFilter(this)">
    <label class="msel-all"><input type="checkbox" onchange="mselAll('${id}',this.checked)" ${selected.length && selected.length === options.length ? 'checked' : ''}> (Selecionar todos)</label>
    <div class="msel-list">${options.map(([v, l]) => `<label data-n="${esc(l.toLowerCase())}"><input type="checkbox" value="${esc(v)}" ${sel.has(v) ? 'checked' : ''} onchange="mselCount('${id}')"> ${esc(l)}</label>`).join('')}</div></div></div>`;
}
function mselLabel(ph, n) { return n ? `${ph.replace(/^Filtro por /, '')}: ${n} selecionada(s)` : ph; }
function mselVals(id) { return [...document.querySelectorAll(`#${id} .msel-list input:checked`)].map((i) => i.value); }
function mselCount(id) { const el = $('#' + id); el.querySelector('.msel-btn span').textContent = mselLabel(el.dataset.ph, mselVals(id).length); }
function mselAll(id, on) { document.querySelectorAll(`#${id} .msel-list label`).forEach((l) => { if (l.style.display !== 'none') l.querySelector('input').checked = on; }); mselCount(id); }
function mselFilter(inp) { const q = inp.value.toLowerCase(); inp.parentElement.querySelectorAll('.msel-list label').forEach((l) => (l.style.display = l.dataset.n.includes(q) ? '' : 'none')); }
function toggleMsel(id, ev) { ev.stopPropagation(); const el = $('#' + id); const open = !el.classList.contains('open'); document.querySelectorAll('.msel.open').forEach((m) => m.classList.remove('open')); el.classList.toggle('open', open); }
document.addEventListener('click', (e) => { if (!e.target.closest('.msel')) { const had = document.querySelector('.msel.open'); document.querySelectorAll('.msel.open').forEach((m) => m.classList.remove('open')); if (had && page === 'feed') applyFeed(true); } });

function feedFilters() {
  const q = feedQuery;
  const opt = (arr, v) => arr.map(([k, l]) => `<option value="${k}" ${String(v) === String(k) ? 'selected' : ''}>${l}</option>`).join('');
  const split = (v) => String(v || '').split(',').filter(Boolean);
  return `<div class="card"><div class="row" style="grid-template-columns:1fr auto">
    <input type="text" id="f-q" placeholder="🔍 Buscar por nome do produto…" value="${esc(q.q || '')}" onkeydown="if(event.key==='Enter')applyFeed()"><button class="btn" onclick="applyFeed()">Buscar</button></div>
  <div class="filters" style="margin-top:10px">
    ${msel('f-cat', 'Filtro por Categoria', S.state.categories.map((c) => [c, `${CAT_ICON[c] || '•'} ${c}`]), split(q.category))}
    ${msel('f-store', 'Filtro por Loja', [...storeOpts(), ['kabum', 'KaBuM!']], split(q.store))}
    <select id="f-hours" onchange="applyFeed()">${opt([[1, 'Última hora'], [3, 'Últimas 3h'], [6, 'Últimas 6h'], [12, 'Últimas 12h'], [24, 'Últimas 24h'], [72, 'Últimos 3 dias'], [168, 'Últimos 7 dias']], q.hours)}</select>
    <select id="f-sort" onchange="applyFeed()">${opt([['recentes', 'Mais recentes'], ['desconto', 'Maior desconto'], ['menor_preco', 'Menor preço']], q.sort)}</select>
    <select id="f-status" onchange="applyFeed()">${opt([['todas_afiliaveis', 'Todas as ofertas (minhas lojas)'], ['prontas', 'Prontas para publicar'], ['sem_link', 'Precisam do link'], ['sem_afiliacao', 'Lojas sem afiliação']], q.status)}</select>
    <select id="f-badge" onchange="applyFeed()">${opt([['', 'Qualquer selo'], ['imperdivel', 'Imperdível'], ['excelente', 'Excelente'], ['bom', 'Bom preço']], q.badge)}</select>
    <select id="f-disc" onchange="applyFeed()">${opt([['', 'Qualquer desconto'], [10, '10% ou mais'], [20, '20% ou mais'], [30, '30% ou mais'], [50, '50% ou mais']], q.minDiscount || '')}</select>
    <span class="price-range"><input type="number" id="f-pmin" min="0" step="1" placeholder="R$ mín." value="${esc(q.minPrice || '')}" onchange="applyFeed()" style="width:90px"> – <input type="number" id="f-pmax" min="0" step="1" placeholder="R$ máx." value="${esc(q.maxPrice || '')}" onchange="applyFeed()" style="width:90px"></span>
  </div></div>
  <div class="legend">${Object.entries(BADGE).map(([k, [t, d]]) => `<span><span class="bdg b-${k}">${t}</span> ${d}</span>`).join('')}
   <span style="margin-left:auto" class="muted" id="f-count">Atualizando em ${FEED_EVERY}s</span><button class="btn sm" onclick="manualPost()" title="Cole a mensagem de outro grupo: o robô troca os links pelos seus e envia">✍ Publicação manual</button><button class="btn sm" id="lockAll" title="Resolve pela extensão, um por um, os links travados (desconto.games e outros) das ofertas que estão na tela. Cada aba abre em segundo plano e fecha na hora." onclick="resolveAllLocked(this)">🔓 Resolver travados</button><button class="btn ghost sm" onclick="loadFeedGrid()">Atualizar</button></div>`;
}
async function mlHubSync(b) { b.disabled = true; await guard(async () => { const r = await api('mlhub/sync', {}); toast(`${r.added} oferta(s) nova(s) do ML`); loadFeedGrid(); }); b.disabled = false; }
function applyFeed(quiet) {
  feedQuery = { origin: feedQuery.origin || '', q: $('#f-q').value, store: mselVals('f-store').join(','), category: mselVals('f-cat').join(','), hours: $('#f-hours').value, status: $('#f-status').value, sort: $('#f-sort').value, badge: $('#f-badge').value, minDiscount: $('#f-disc').value, minPrice: $('#f-pmin').value, maxPrice: $('#f-pmax').value };
  try { localStorage.setItem('feedQuery', JSON.stringify(feedQuery)); } catch {}
  if (quiet) return loadFeedGrid();
  feedSel.clear(); render();
}

function offerCard(o, { selectable = true, isNew = false } = {}) {
  const [stLabel, stCls] = STATUS[o.status] || [o.status, ''];
  const disc = o.discount || (o.old_price && o.price ? Math.round((1 - o.price / o.old_price) * 100) : null);
  const b = BADGE[o.badge];
  return `<div class="offer ${feedSel.has(o.id) ? 'sel' : ''} ${o.badge || ''} ${isNew ? 'novo' : ''}" id="of-${o.id}">${isNew ? '<span class="novo-tag">NOVA</span>' : ''}
   ${b ? `<div class="ribbon b-${o.badge}"><span>⚡ ${b[0]}</span><span>${o.badge_drop != null && o.badge !== 'imperdivel' ? 'CAIU ' + Math.round(o.badge_drop * 100) + '%' : b[1].toUpperCase()}</span></div>` : ''}
   <div class="img">${imgOf(o) ? `<img src="${esc(imgOf(o))}" loading="lazy" referrerpolicy="no-referrer" alt="" ${o.image_url && o.image_path ? `data-alt="img/${esc(o.image_path)}"` : ''} onerror="if(this.dataset.alt){this.src=this.dataset.alt;delete this.dataset.alt}else this.replaceWith(Object.assign(document.createElement('span'),{className:'noimg',textContent:'sem foto'}))">` : '<span class="noimg">sem foto</span>'}
    ${selectable && o.status === 'ok' ? `<input type="checkbox" class="ck" ${feedSel.has(o.id) ? 'checked' : ''} onchange="toggleSel(${o.id},this.checked)">` : ''}
    ${disc ? `<span class="off">-${disc}%</span>` : ''}</div>
   <div class="body">
    <div class="meta"><span>${esc(store(o.store))}</span><span>${ago(o.created_at)}</span></div>
    <div class="t" title="${esc(o.title)}">${esc(o.title)}</div>
    <div class="meta" style="text-transform:none"><span>${o.kind === 'campanha' ? '📣 Campanha / notícia' : esc(o.category || '')}</span><span class="tag ${stCls}">${stLabel}</span></div>
    ${o.old_price && o.old_price > o.price ? `<div class="old">${brl(o.old_price)}</div>` : ''}
    <div class="price">${o.price ? brl(o.price) : '<span class="muted">sem preço</span>'}${o.pix ? ' <span class="muted" style="font-size:12px;font-weight:600">no PIX</span>' : ''}</div>
    ${o.old_price && o.old_price > o.price ? `<div class="eco">economia de ${brl(o.old_price - o.price)}</div>` : ''}
    ${o.installments ? `<div class="muted">${o.pix ? 'ou ' : ''}${esc(o.installments)}</div>` : ''}
    ${o.coupon ? `<div><span class="cpn">🎟️ ${esc(o.coupon)}</span> <a href="#" class="muted" onclick="editCoupon(${o.id},'${esc(o.coupon)}');return false">editar</a></div>`
      : (o.storeCoupons || []).length ? `<div class="note">💡 Cupom da loja que pode valer: ${o.storeCoupons.map((c) => `<a href="#" onclick="useCoupon(${o.id},'${esc(c.code)}');return false" title="${esc([c.discount, c.min_value ? 'mín. ' + c.min_value : ''].filter(Boolean).join(' · '))}"><b>${esc(c.code)}</b></a>`).join(' · ')} <span class="muted">(clique para usar)</span></div>`
      : `<div><a href="#" class="muted" onclick="editCoupon(${o.id},'');return false">+ cupom</a></div>`}
    <div class="hist">${sparkline(o.history)}</div>
    ${o.bundle_key ? bundleNote(o) : ''}
    <div class="note">${esc(o.source_name || '')}${o.resolve_note ? ' · ' + esc(o.resolve_note) : ''}</div>
   </div>
   <div class="acts">
    ${o.product_url ? `<a class="btn ghost sm" href="${esc(o.product_url)}" target="_blank" rel="noopener">Abrir na loja</a>` : ''}
    ${o.status === 'ok' ? `<button class="btn sm" onclick="openPublish([${o.id}])">Publicar</button>`
      : o.kind === 'campanha' && lockedOf(o).length ? `<button class="btn sm" title="Abre os links travados da campanha pela extensão (aba em segundo plano, fecha na hora)" onclick="resolveCampaign(${o.id},this)">🔓 Resolver ${lockedOf(o).length} link(s)</button>`
      : o.status === 'sem_link' || o.status === 'erro' ? `<button class="btn sm" title="Tenta de novo pelo servidor (memória de links, outras fontes, redirecionamentos); se não der, abre no seu navegador" onclick="resolveNow(${o.id},this)">🔓 Resolver</button>${JSON.parse(o.original_url || '[]').length ? `<button class="btn ghost sm" title="Abre o link do grupo no seu navegador" onclick="openOriginal(${o.id})">↗</button>` : ''}<a class="btn ghost sm" href="${esc(storeSearchUrl(o))}" target="_blank" rel="noopener" title="Procurar o produto na loja">🔎</a><button class="btn ghost sm" onclick="pasteLink(${o.id})">Colar</button>` : ''}
    <button class="btn ghost sm" title="Ignorar" onclick="ignoreOffer(${o.id})">✕</button>
   </div></div>`;
}
async function useCoupon(id, code) { await guard(async () => { await api(`offer/${id}/coupon`, { code }); toast(`Cupom ${code} na oferta ✔`); loadFeedGrid(); }); }
function editCoupon(id, cur) { const code = prompt('Cupom desta oferta (deixe vazio para tirar):', cur || ''); if (code === null) return; useCoupon(id, code.trim().toUpperCase()); }
// Conversa com a extensão (se instalada) pela ponte que ela injeta no painel
function extCall(type, item, timeout = 25000) {
  return new Promise((resolve) => {
    const reqId = Math.random().toString(36).slice(2);
    const onMsg = (ev) => { if (ev.data?.source === 'robo-extensao' && ev.data.reqId === reqId) { window.removeEventListener('message', onMsg); clearTimeout(t); resolve(ev.data); } };
    const t = setTimeout(() => { window.removeEventListener('message', onMsg); resolve(null); }, timeout);
    window.addEventListener('message', onMsg);
    window.postMessage({ source: 'robo-painel', reqId, type, item }, '*');
  });
}
// Links travados (não são de loja nem de rede social) de uma oferta
const NOT_LOCKED = /chat\.whatsapp|wa\.me|t\.me\/|instagram|godg\.me|tiktok|youtu|amazon\.com\.br|mercadolivre\.com\.br|shopee\.com\.br|aliexpress|magazineluiza|kabum/i;
function lockedOf(o) {
  // amzn.to, amzlink.to, meli.la, bit.ly... o servidor abre sozinho; travado é o resto (desconto.games e parecidos)
  const SERVER_OK = /amzn\.to|amzlink\.to|a\.co\/|link\.amazon|meli\.la|s\.shopee|shope\.ee|bit\.ly|tinyurl|cutt\.ly|mercadoli[bv]re/i;
  return JSON.parse(o.original_url || '[]').filter((u) => !NOT_LOCKED.test(u) && !SERVER_OK.test(u) && !(o.known || []).includes(u));
}
async function resolveCampaign(id, btn) {
  const o = (S.feedRows || []).find((x) => x.id === id);
  if (!(await extCall('ping', null, 600))) return toast('Instale ou atualize a extensão (Ferramentas → Baixar extensão 4.3)', true);
  btn.disabled = true;
  let ok = 0;
  const list = lockedOf(o);
  for (const [i, url] of list.entries()) {
    btn.textContent = `Resolvendo ${i + 1}/${list.length}…`;
    const r = await extCall('resolve', { id, url });
    if (r?.ok) ok++;
  }
  toast(`${ok} de ${list.length} links da campanha resolvidos ✔ Na hora de publicar eles viram os seus links.`);
  loadFeedGrid();
}
let lockStop = false;
async function resolveAllLocked(btn) {
  if (btn.dataset.running) { lockStop = true; btn.textContent = 'Parando…'; return; }
  if (!(await extCall('ping', null, 600))) return toast('Instale ou atualize a extensão (Ferramentas → Baixar extensão 4.3) para resolver os links travados', true);
  const rows = (S.feedRows || []).filter((o) => (o.kind === 'campanha' || !o.product_url) && lockedOf(o).length);
  if (!rows.length) return toast('Nenhum link travado nas ofertas da tela');
  btn.dataset.running = '1'; lockStop = false;
  let ok = 0, total = 0;
  for (const o of rows) {
    if (lockStop) break;
    for (const url of (o.kind === 'campanha' ? lockedOf(o) : lockedOf(o).slice(0, 1))) {
      if (lockStop) break;
      total++;
      btn.textContent = `⏹ Parar (${total}/${rows.length})`;
      const r = await extCall('resolve', { id: o.id, url });
      if (r?.ok) ok++;
    }
  }
  delete btn.dataset.running;
  btn.textContent = '🔓 Resolver travados';
  toast(`${ok} de ${total} links resolvidos ✔`);
  loadFeedGrid();
}
async function resolveNow(id, btn) {
  btn.disabled = true; btn.textContent = 'Resolvendo…';
  await guard(async () => {
    // 1) Servidor (memória de links, outras fontes, redirecionamentos)
    const o = await api(`offer/${id}/resolve`, {});
    if (o.status === 'ok' || o.status === 'sem_afiliacao') { toast('Link resolvido ✔ pronto para publicar'); return loadFeedGrid(); }
    // 2) Extensão: abre em segundo plano, pega o link da loja e fecha a aba na hora
    const row = (S.feedRows || []).find((x) => x.id === id);
    const url = JSON.parse(row?.original_url || '[]').find((u) => !/chat\.whatsapp|wa\.me|t\.me\/|instagram|godg\.me/i.test(u));
    if (!url) return toast('Essa oferta veio sem link', true);
    const ping = await extCall('ping', null, 600);
    if (!ping) {
      toast('Instale ou atualize a extensão (Ferramentas → Baixar extensão 4.3) para resolver sem abrir aba. Abrindo no navegador…', true);
      return openOriginal(id);
    }
    const r = await extCall('resolve', { id, url });
    if (r?.ok) { toast(r.status === 'ok' ? 'Link resolvido e convertido ✔ pronto para publicar' : 'Link resolvido (loja sem afiliação cadastrada)'); return loadFeedGrid(); }
    toast('Não deu: ' + (r?.error || 'a extensão não respondeu'), true);
  });
  btn.disabled = false; btn.textContent = '🔓 Resolver';
}
// Post com várias versões/produtos: resolver todos os travados de uma vez e publicar junto (uma mensagem, colagem das fotos)
function bundleRows(key) { return (S.feedRows || []).filter((o) => o.bundle_key === key); }
function bundleNote(o) {
  const all = bundleRows(o.bundle_key);
  const locked = all.filter((x) => !x.product_url && lockedOf(x).length).length;
  const ready = all.filter((x) => x.status === 'ok').length;
  return `<div class="note">📋 veio junto com mais ${all.length - 1} item(ns) ·
    ${locked ? `<a href="#" onclick="resolveBundle('${o.bundle_key}', this);return false">🔓 Resolver todos (${locked} travado${locked > 1 ? 's' : ''})</a>` : `<a href="#" onclick="publishBundle('${o.bundle_key}');return false">📋 Publicar juntos (${ready})</a>`}</div>`;
}
async function resolveBundle(key, a) {
  if (!(await extCall('ping', null, 600))) return toast('Instale ou atualize a extensão (Ferramentas → Baixar extensão 4.3)', true);
  const rows = bundleRows(key).filter((x) => !x.product_url && lockedOf(x).length);
  let ok = 0;
  for (const [i, o] of rows.entries()) {
    a.textContent = `Resolvendo ${i + 1}/${rows.length}…`;
    const r = await extCall('resolve', { id: o.id, url: lockedOf(o)[0] });
    if (r?.ok) ok++;
  }
  toast(`${ok} de ${rows.length} resolvidos ✔ Nada foi enviado: confira e clique em "Publicar juntos".`);
  await loadFeedGrid();
}
async function publishBundle(key) {
  const ids = bundleRows(key).filter((x) => x.status === 'ok').map((x) => x.id);
  if (!ids.length) return toast('Nenhum item com link pronto ainda', true);
  await openPublish(ids);
  const chip = document.querySelector('[data-chips="pub-mode"] [data-v="lista"]');
  if (chip) { toggleChip(chip, false); pubMode(ids); }
}
function selBundle(key) { (S.feedRows || []).filter((o) => o.bundle_key === key && o.status === 'ok').forEach((o) => { feedSel.add(o.id); const c = document.querySelector(`#of-${o.id} .ck`); if (c) c.checked = true; $(`#of-${o.id}`)?.classList.add('sel'); }); renderBulk(); toast('Itens da lista com link selecionados. Use "Publicar selecionadas" → Juntar numa lista.'); }
function toggleSel(id, on) { if (on && feedSel.size === 6) toast('Mais de 6: a lista leva todos no texto, mas a colagem mostra só as 6 primeiras fotos'); on ? feedSel.add(id) : feedSel.delete(id); $(`#of-${id}`)?.classList.toggle('sel', on); renderBulk(); }
function renderBulk() { const b = $('#bulk'); if (!b) return; b.style.display = feedSel.size ? 'flex' : 'none'; b.querySelector('b').textContent = feedSel.size; }
async function ignoreOffer(id) { await guard(async () => { await api(`offer/${id}/ignore`, {}); $(`#of-${id}`)?.remove(); }); }
// Busca do produto no site da loja (abre no seu navegador) para achar o link quando o grupo usa link protegido
function storeSearchUrl(o) {
  const q = String((o.title || '').includes(' — ') ? o.title.split(' — ').pop() : o.title || '').replace(/\(.*?\)|[|•]/g, ' ').replace(/\s+/g, ' ').trim();
  const e = encodeURIComponent(q);
  const slug = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return { amazon: `https://www.amazon.com.br/s?k=${e}`, mercadolivre: `https://lista.mercadolivre.com.br/${slug}`, shopee: `https://shopee.com.br/search?keyword=${e}`,
    aliexpress: `https://pt.aliexpress.com/w/wholesale-${slug}.html`, magalu: `https://www.magazineluiza.com.br/busca/${e}/`, kabum: `https://www.kabum.com.br/busca/${slug}` }[o.store] || `https://www.google.com/search?q=${e}`;
}
async function siteDailyStatusLoad() {
  const el = $('#sd-status'); if (!el) return;
  try {
    const r = await api('site-daily');
    el.innerHTML = (S.cfg.wordpress?.enabled ? '' : '<b>O WordPress está desligado abaixo: ligue e coloque a senha de aplicativo para as ofertas entrarem no site.</b><br>') +
      'Hoje: ' + Object.entries(r.stores).map(([k, v]) => `${store(k)} ${v.done}/${v.quota}`).join(' · ');
  } catch (e) { el.textContent = e.message; }
}
async function siteStraysLoad() {
  const el = $('#sd-strays'); if (!el) return;
  try {
    const r = await api('site/strays');
    el.innerHTML = (r.metaOk === false ? `<p class="tag bad" style="display:block;white-space:normal;padding:8px">O site está recebendo as ofertas, mas o WordPress não grava o preço, o link e as parcelas (o tipo "Oferta" do tema não aceita esses campos pela API). Falta um ajuste de uma linha no site; veja a mensagem do Claude.</p>` : '')
      + (r.items.length ? `<p><b>${r.items.length} oferta(s) no site que nunca foram para o grupo</b> (entraram antes do filtro): ${r.items.slice(0, 6).map((o) => esc(o.title.slice(0, 40))).join(' · ')}${r.items.length > 6 ? '…' : ''}</p>
        <div class="btns"><button class="btn sec" onclick="siteStraysTrash(this, ${r.items.length})">Tirar essas do site (lixeira do WordPress)</button></div>` : '')
      + `<div class="btns"><button class="btn ghost sm" onclick="siteResync(this)">Atualizar no site as ofertas que já estão lá (preço, link, foto)</button></div>`;
  } catch (e) { el.textContent = ''; }
}
async function siteStraysTrash(b, n) {
  if (!confirm(`Mandar ${n} oferta(s) para a lixeira do WordPress? Dá para restaurar por lá (Ofertas → Lixeira) por 30 dias.`)) return;
  b.disabled = true;
  await guard(async () => { const r = await api('site/strays/trash', {}); toast(`${r.trashed} oferta(s) tiradas do site ✔`); siteStraysLoad(); });
  b.disabled = false;
}
async function siteResync(b) {
  b.disabled = true; b.textContent = 'Atualizando…';
  await guard(async () => { const r = await api('site/resync', {}); toast(r.metaOk === false ? `${r.updated} atualizadas, mas o site ainda não grava preço/link (falta o ajuste no WordPress)` : `${r.updated} oferta(s) atualizadas no site ✔`, r.metaOk === false); siteStraysLoad(); });
  b.disabled = false; b.textContent = 'Atualizar no site as ofertas que já estão lá (preço, link, foto)';
}
async function siteDailyRun(b) { b.disabled = true; await guard(async () => { const r = await api('site-daily/run', {}); toast(r.posted ? `${r.posted} oferta(s) publicada(s) no site ✔` : 'Nada para publicar agora (cota do horário já cumprida, sem oferta completa ou WordPress desligado)', !r.posted); siteDailyStatusLoad(); }); b.disabled = false; }
async function saveSmartLink() {
  const groups = pickedGroups('sl-groups').filter((j) => !j.startsWith('list:'));
  S.cfg.smartLink = { ...(S.cfg.smartLink || {}), enabled: $('#sl-on').checked, limit: Number($('#sl-limit').value) || 1000, warnPct: Number($('#sl-warn').value) || 90, fallback: $('#sl-fb').value.trim(), groups };
  await saveCfg('Link inteligente salvo ✔'); render();
}
function pasteLink(id) {
  const o = (S.feedRows || []).find((x) => x.id === id) || {};
  openModal(`<h2>Colar o link do produto</h2><p class="muted">O grupo de origem usou um link protegido (ex.: desconto.games), que o robô não consegue abrir. ${o.store === 'amazon' ? 'Na Amazon não existe busca automática para quem ainda não tem 10 vendas no mês (regra da API da Amazon).' : ''}</p>
   ${o.title ? `<p><b>${esc(o.title)}</b>${o.price ? ' · ' + brl(o.price) : ''}</p>` : ''}
   <ol class="muted" style="padding-left:18px;margin:8px 0"><li>Clique em <b>Procurar na loja</b> (abre a busca numa aba nova).</li><li>Abra o produto certo e copie o endereço da página (ou o link da SiteStripe).</li><li>Cole aqui e salve: o robô troca pelo seu link de afiliado.</li></ol>
   ${o.title ? `<a class="btn sec" href="${esc(storeSearchUrl(o))}" target="_blank" rel="noopener">🔎 Procurar na ${esc(store(o.store) || 'loja')}</a>` : ''}
   <p class="muted">Mais rápido: arraste este botão para a barra de favoritos → <a class="btn sec sm" href="${BOOKMARKLET()}" onclick="toast('Arraste para a barra de favoritos');return false">📌 Mandar pro robô</a>. Depois é só clicar em <b>↗ Abrir link do grupo</b> no card e, na página do produto, clicar no favorito.</p>
   <label>Link do produto</label><input type="url" id="pl-url" placeholder="https://..." onkeydown="if(event.key==='Enter')savePaste(${id})"><div class="btns"><button class="btn" onclick="savePaste(${id})">Salvar</button><button class="btn ghost" onclick="closeModal()">Cancelar</button></div>`);
  $('#pl-url').focus();
}
async function savePaste(id) { await guard(async () => { const o = await api(`offer/${id}/link`, { url: $('#pl-url').value }); closeModal(); toast(o.status === 'ok' ? 'Pronta para publicar ✔' : 'Salvo, mas essa loja não está nos seus programas'); render(); }); }

async function pFeed() {
  clearInterval(feedTimer);
  feedCountdown = FEED_EVERY;
  // Contagem regressiva e atualização automática (pausa com janela aberta ou filtro aberto)
  feedTimer = setInterval(() => {
    if (page !== 'feed') return clearInterval(feedTimer);
    if ($('#modal:not(.hidden)') || document.querySelector('.msel.open')) return;
    feedCountdown--;
    const c = $('#f-count'); if (c) c.textContent = `Atualizando em ${Math.max(0, feedCountdown)}s`;
    if (feedCountdown <= 0) loadFeedGrid();
  }, 1000);
  setTimeout(loadFeedGrid, 0);
  const mlTab = feedQuery.origin === 'ml_hub';
  const o = feedQuery.origin || '';
  const tab = (key, label) => `<button class="${o === key ? 'on' : ''}" onclick="feedQuery.origin='${key}';feedSel.clear();render()">${label}</button>`;
  const garimpo = String(o).startsWith('garimpo');
  const dia = o === 'garimpo_dia';
  return `<div class="tabs">${tab('', 'Geral · grupos')}${tab('garimpo_dia', '⛏ Garimpo do Dia')}${tab('garimpo:mercadolivre', '⛏ Mercado Livre')}${tab('garimpo:amazon', '⛏ Amazon')}${tab('garimpo:magalu', '⛏ Magalu')}${tab('garimpo:shopee', '⛏ Shopee')}${tab('garimpo:kabum', '⛏ KaBuM')}${tab('ml_hub', 'ML · Produtos selecionados')}</div>
   ${dia ? `<div class="card" style="padding:12px 16px"><b>Garimpo do Dia</b> <span class="muted">— tudo o que você garimpou hoje, de todas as lojas. Use a busca, a loja, o desconto e a faixa de preço para achar o que publicar.</span></div>` : ''}
   ${garimpo && !dia ? `<div class="card" style="padding:12px 16px"><b>Garimpo</b> <span class="muted">— ofertas que você garimpou com a extensão: abra uma página de ofertas, busca ou lista da loja, clique no ícone da extensão e em <b>⛏ Garimpar esta página</b>. Elas chegam aqui com foto, preço e parcelas; o link vira o seu na hora de publicar.</span></div>` : ''}
   ${mlTab ? `<div class="card" style="padding:12px 16px"><b>Produtos selecionados para você</b> <span class="muted">(a mesma lista do seu painel de afiliados do ML, com foto e preço). O robô busca sozinho a cada ${S.cfg.mlHub?.intervalMin || 30} min usando o cookie do ML.</span>
     <label class="inline" style="margin-left:10px"><input type="checkbox" ${S.cfg.mlHub?.enabled !== false ? 'checked' : ''} onchange="S.cfg.mlHub={...(S.cfg.mlHub||{}),enabled:this.checked};saveCfg('Salvo ✔')"> ligado</label>
     <button class="btn sm" onclick="mlHubSync(this)">Buscar agora</button></div>` : ''}
   ${feedFilters()}<div id="feed-grid"><p class="muted">Carregando…</p></div>
   <div class="bulk" id="bulk" style="display:none"><span><b>0</b> selecionadas</span><button class="btn" onclick="openPublish([...feedSel])">Publicar selecionadas</button><button class="btn ghost" onclick="feedSel.clear();render()">Limpar</button></div>`;
}
async function loadFeedGrid() {
  const qs = new URLSearchParams(Object.entries(feedQuery).filter(([, v]) => v !== '' && v != null)).toString();
  feedCountdown = FEED_EVERY;
  const r = await api('feed?' + qs + '&limit=80');
  S.feedRows = r.rows;
  const g = $('#feed-grid'); if (!g) return;
  const prevMax = feedSeenMax;
  feedSeenMax = Math.max(feedSeenMax, ...r.rows.map((o) => o.created_at), 0);
  const fresh = prevMax ? r.rows.filter((o) => o.created_at > prevMax).length : 0;
  const needLink = r.rows.filter((o) => o.status === 'sem_link').length;
  g.innerHTML = (needLink ? `<div class="card" style="padding:12px 16px"><b>${needLink} oferta(s) com link protegido do grupo de origem.</b> <span class="muted">Arraste para a barra de favoritos →</span> <a class="btn sec sm" href="${BOOKMARKLET()}" onclick="toast('Arraste para a barra de favoritos');return false">📌 Mandar pro robô</a> <span class="muted">Aí clique em <b>↗ Abrir link do grupo</b> no card e, na página do produto, clique no favorito: o robô troca pelo seu link.</span></div>` : '') + feedFilterNote() + `<p class="muted">${r.total} ofertas${fresh ? ` · <b style="color:var(--accent)">${fresh} nova(s)</b>` : ''} · atualizado às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</p>` + (r.rows.length ? `<div class="grid">${r.rows.map((o) => offerCard(o, { isNew: prevMax && o.created_at > prevMax })).join('')}</div>`
    : `<div class="card"><p>Nenhuma oferta com esses filtros.</p><p class="muted">O Feed se enche com as ofertas dos grupos de promoção em que o número do robô está (todos os grupos em que ele não é admin entram sozinhos; veja <a href="#whatsapp">WhatsApp e Grupos</a>), com o garimpo da <a href="#shopee">Shopee</a> e com o que você cadastrar em <a href="#publicar">Publicar Oferta</a>.</p></div>`);
  renderBulk();
}

// ---------- Publicar (modal) ----------
async function openPublish(ids) {
  await loadTemplates();
  const wp = S.cfg.wordpress?.enabled;
  openModal(`<h2>Publicar ${ids.length > 1 ? ids.length + ' ofertas' : 'oferta'}</h2>
   <label>Grupos</label>${groupPicker('pub-groups', [], { onlyAdmin: true })}
   <div class="row"><div><label>Template</label><select id="pub-tpl" onchange="pubPreview(${ids[0]})">${tplOptions()}</select></div>
   <div><label>Quando</label><input type="datetime-local" id="pub-at"></div></div>
   ${ids.length > 1 ? `<label>Como enviar</label><div class="chips" data-chips="pub-mode"><span class="chip on" data-v="separadas" onclick="toggleChip(this,false);pubMode([${ids}])">Uma mensagem por oferta</span><span class="chip" data-v="lista" onclick="toggleChip(this,false);pubMode([${ids}])">📋 Juntar numa lista (uma mensagem só)</span></div>` : ''}
   <div id="pub-sep"><div class="row"><div><label>Imagem</label><select id="pub-art"><option value="">Padrão (${S.cfg.images?.mode === 'arte' ? (S.cfg.images?.template === 'cabecalho' ? 'foto + cabeçalho' : 'arte') : 'foto'})</option><option value="foto">Foto (da loja)</option><option value="cabecalho">Foto + cabeçalho</option><option value="arte">Arte (template de imagem)</option></select></div></div>
   ${ids.length === 1 ? '<label>Mensagem (pode editar)</label><textarea id="pub-text" style="min-height:200px"></textarea><p class="muted">O link entra no lugar de {link} na hora de enviar.</p>' : `<p class="muted">Cada oferta usa o template escolhido. Elas entram na fila e saem uma de cada vez, com a espera configurada.</p>`}</div>
   <div id="pub-list" style="display:none"><div class="row"><div><label>Título da lista</label><input type="text" id="pl-title" placeholder="Ex.: Lista de Consoles PlayStation 5 Slim"></div>
    <div><label>Imagem</label><select id="pl-img" onchange="plImg([${ids}])"><option value="colagem">Colagem das fotos com o cabeçalho</option><option value="primeira">Foto da primeira oferta</option><option value="nenhuma">Sem imagem</option></select></div></div>
    <div class="btns"><button class="btn sec" onclick="listPreview([${ids}])">Gerar prévia da lista</button></div>
    <div class="row" style="grid-template-columns:1fr 220px;align-items:start"><div><label>Mensagem (pode editar)</label><textarea id="pl-text" style="min-height:260px" placeholder="Clique em Gerar prévia da lista"></textarea></div><div id="pl-imgbox"></div></div>
    <p class="muted" id="pl-note">As ofertas são agrupadas por loja, como nos grupos grandes. Os links já saem prontos (seu link de afiliado).</p></div>
   ${wp ? `<label class="inline"><input type="checkbox" id="pub-site" ${S.cfg.wordpress?.auto ? 'checked disabled' : 'checked'}> Publicar também no site (/ofertas)${S.cfg.wordpress?.auto ? ' — automático' : ''}</label>` : ''}
   <div class="btns"><button class="btn" id="pub-go" onclick="doPublish([${ids}])">Publicar</button><button class="btn ghost" onclick="closeModal()">Cancelar</button></div>`);
  if (ids.length === 1) pubPreview(ids[0]);
}
function pubMode(ids) { const l = chipVal('pub-mode') === 'lista'; $('#pub-sep').style.display = l ? 'none' : ''; $('#pub-list').style.display = l ? '' : 'none'; if (l && !$('#pl-text').value) listPreview(ids); }
function plImg(ids) { const v = $('#pl-img').value; $('#pl-imgbox').innerHTML = v === 'colagem' ? `<label>Imagem</label><img src="api/list/collage?ids=${ids.join(',')}&t=${Date.now()}" style="width:100%;border-radius:10px;border:1px solid var(--line)">` : ''; }
async function listPreview(ids) {
  await guard(async () => {
    $('#pl-text').value = 'Gerando os links…';
    const r = await api('list/preview', { offerIds: ids, title: $('#pl-title').value || null });
    if (!$('#pl-title').value) $('#pl-title').value = r.title;
    $('#pl-text').value = r.text;
    $('#pl-note').innerHTML = `${r.items} oferta(s) na lista.` + (r.skipped.length ? ` <b>Ficaram de fora ${r.skipped.length}</b> (sem link de afiliado): ${r.skipped.map((x) => esc(x.title)).join('; ')}` : '');
    plImg(ids);
  });
}
async function pubPreview(id) { if (!$('#pub-text')) return; const r = await api('preview', { offerId: id, templateId: $('#pub-tpl').value || null }); $('#pub-text').value = r.text; }
async function doPublish(ids) {
  const targets = pickedGroups('pub-groups');
  const site = !!$('#pub-site')?.checked;
  if (!targets.length && !site) return toast('Escolha pelo menos um grupo', true);
  const at = $('#pub-at').value ? new Date($('#pub-at').value).getTime() : null;
  let text = $('#pub-text')?.value;
  if (text) text = text.replace('🔗 (link gerado na hora de enviar)', '{link}');
  $('#pub-go').disabled = true;
  if (chipVal('pub-mode') === 'lista') {
    if (!targets.length) { $('#pub-go').disabled = false; return toast('Escolha pelo menos um grupo', true); }
    await guard(async () => {
      const r = await api('list/publish', { offerIds: ids, targets, at, site, title: $('#pl-title').value || null, text: $('#pl-text').value.startsWith('Gerando') ? null : $('#pl-text').value, image: $('#pl-img').value });
      closeModal(); feedSel.clear();
      toast(`Lista com ${r.items} ofertas na fila para ${r.queued} grupo(s) ✔` + (r.skipped.length ? ` · ${r.skipped.length} ficaram de fora` : ''));
      if (page === 'feed') loadFeedGrid();
    });
    const b2 = $('#pub-go'); if (b2) b2.disabled = false;
    return;
  }
  const artSel = $('#pub-art').value;
  await guard(async () => {
    const res = await api('publish', { offerIds: ids, targets, templateId: $('#pub-tpl').value || null, at, site, art: artSel === 'cabecalho' ? 'arte' : artSel || null, artTemplate: artSel === 'cabecalho' ? 'cabecalho' : null, text: ids.length === 1 ? text : null });
    const errs = res.filter((r) => r.error);
    closeModal(); feedSel.clear();
    toast(errs.length ? `${res.length - errs.length} na fila · ${errs.length} com erro: ${errs[0].error}` : `${res.reduce((a, r) => a + (r.queued || 0), 0)} envios na fila ✔`, !!errs.length);
    if (page === 'feed') loadFeedGrid();
  });
  const b = $('#pub-go'); if (b) b.disabled = false;
}

// ---------- Shopee (garimpo) ----------
let shopeeResults = [];
async function pShopee() {
  if (!S.state.configured.includes('shopee')) return `<div class="card"><h2>Garimpo da Shopee</h2><p>Cadastre o App ID e o Secret da Shopee em <a href="#lojas">Programas de Afiliado</a> para buscar ofertas direto na Shopee.</p></div>`;
  return `<div class="tabs"><button onclick="location.hash='feed'">Geral</button><button class="on">Shopee (garimpo)</button></div>
   <div class="card"><div class="row" style="grid-template-columns:2fr 1fr auto"><input type="text" id="sh-q" placeholder="Ex.: controle ps5, headset gamer, ssd 1tb" onkeydown="if(event.key==='Enter')shopeeSearch()">
   <select id="sh-sort"><option value="2">Mais vendidos</option><option value="5">Maior comissão</option><option value="3">Menor preço</option><option value="1">Relevância</option></select>
   <button class="btn" onclick="shopeeSearch()">Buscar</button></div></div><div id="sh-res"></div>`;
}
async function shopeeSearch() {
  $('#sh-res').innerHTML = '<p class="muted">Buscando…</p>';
  await guard(async () => {
    shopeeResults = await api('shopee/search', { keyword: $('#sh-q').value, sortType: $('#sh-sort').value });
    $('#sh-res').innerHTML = `<div class="grid">${shopeeResults.map((it, i) => `<div class="offer"><div class="img"><img src="${esc(it.image)}" loading="lazy">${it.discount ? `<span class="off">-${it.discount}%</span>` : ''}</div>
      <div class="body"><div class="meta"><span>Shopee</span><span>${it.commission ? 'comissão ' + Math.round(it.commission * 100) + '%' : ''}</span></div><div class="t">${esc(it.title)}</div>
      ${it.oldPrice ? `<div class="old">${brl(it.oldPrice)}</div>` : ''}<div class="price">${brl(it.price)}</div><div class="note">${it.sales ? it.sales + ' vendidos' : ''} ${it.rating ? '· ★ ' + it.rating : ''}</div></div>
      <div class="acts"><a class="btn ghost sm" href="${esc(it.url)}" target="_blank">Abrir</a><button class="btn sm" onclick="shopeeAdd(${i})">Pôr no Feed</button></div></div>`).join('') || '<p>Nada encontrado.</p>'}</div>`;
  });
}
async function shopeeAdd(i) { await guard(async () => { const [id] = await api('shopee/add', { items: [shopeeResults[i]] }); toast('No Feed ✔'); openPublish([id]); }); }

// ---------- Publicar Oferta (colando a URL) ----------
let manual = {};
function pPublicar() {
  return `<div class="card"><h2>Criar oferta a partir do link</h2><p class="muted">Cole o link do produto (de qualquer loja configurada). O robô busca nome, preço e foto; você confere e publica.</p>
   <div class="row" style="grid-template-columns:1fr auto"><input type="url" id="m-url" placeholder="https://..." onkeydown="if(event.key==='Enter')manualFetch()"><button class="btn" onclick="manualFetch()">Buscar dados</button></div></div>
   <div id="m-form"></div>`;
}
async function manualFetch() {
  $('#m-form').innerHTML = '<p class="muted">Lendo a página…</p>';
  await guard(async () => { manual = await api('manual/fetch', { url: $('#m-url').value }); renderManualForm(); });
}
function renderManualForm() {
  const m = manual;
  $('#m-form').innerHTML = `<div class="card"><div class="row" style="grid-template-columns:200px 1fr;align-items:start">
   <div><div class="offer"><div class="img">${m.image ? `<img src="${esc(m.image)}" id="m-prev">` : '<span class="noimg">sem foto</span>'}</div></div>
    <label>Ou envie uma foto</label><input type="file" accept="image/*" id="m-file" onchange="manualFile(this)"></div>
   <div>${m.error ? `<p class="tag warn">${esc(m.error)}</p>` : ''}
    <label>Nome do produto</label><input type="text" id="m-title" value="${esc(m.title || '')}">
    <div class="row"><div><label>Loja</label><select id="m-store">${storeOpts().map(([k, l]) => `<option value="${k}" ${m.store === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
     <div><label>Preço (R$)</label><input type="number" step="0.01" id="m-price" value="${m.price || ''}"></div>
     <div><label>Preço antigo (R$)</label><input type="number" step="0.01" id="m-old" value="${m.oldPrice || ''}"></div></div>
    <div class="row"><div><label>Cupom</label><input type="text" id="m-coupon"></div><div><label>Parcelamento</label><input type="text" id="m-inst" placeholder="Em até 10x sem juros"></div></div>
    <label class="inline"><input type="checkbox" id="m-frete"> Frete grátis</label>
    <label>Link do produto</label><input type="url" id="m-link" value="${esc(m.url || '')}">
    <div class="btns"><button class="btn" onclick="manualCreate(true)">Salvar e publicar</button><button class="btn sec" onclick="manualCreate(false)">Só salvar no Feed</button></div>
   </div></div></div>`;
}
function manualFile(inp) { const f = inp.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => { manual.imageBase64 = r.result; const p = $('#m-prev'); if (p) p.src = r.result; else inp.closest('.row').querySelector('.img').innerHTML = `<img src="${r.result}">`; }; r.readAsDataURL(f); }
async function manualCreate(andPublish) {
  await guard(async () => {
    const { id } = await api('manual/create', { title: $('#m-title').value, store: $('#m-store').value, price: $('#m-price').value, oldPrice: $('#m-old').value, coupon: $('#m-coupon').value, installments: $('#m-inst').value, freeShipping: $('#m-frete').checked, url: $('#m-link').value, image: manual.image, imageBase64: manual.imageBase64 });
    toast('Oferta salva ✔'); if (andPublish) openPublish([id]); manual = {}; $('#m-form').innerHTML = ''; $('#m-url').value = '';
  });
}

// ---------- Curadoria ----------
let curSel = new Set();
async function pCuradoria() {
  const rows = await api('curation');
  curSel = new Set();
  return `<div class="card"><h2>Curadoria</h2><p class="muted">Ofertas que um Divulgador automático (no modo "Mandar para a Curadoria") separou para você aprovar. Ao aprovar, elas saem nos grupos daquele divulgador.</p>
   <div class="btns" style="margin:0"><button class="btn" onclick="decide(true)">Aprovar selecionadas</button><button class="btn danger" onclick="decide(false)">Descartar selecionadas</button><button class="btn ghost" onclick="document.querySelectorAll('.cur-ck').forEach(c=>{c.checked=true;curSel.add(Number(c.value))})">Selecionar todas</button></div></div>
   ${rows.length ? `<div class="grid">${rows.map((o) => offerCard(o, { selectable: false }).replace('<div class="img">', `<div class="img"><input type="checkbox" class="ck cur-ck" value="${o.id}" onchange="this.checked?curSel.add(${o.id}):curSel.delete(${o.id})">`)).join('')}</div>` : '<div class="card"><p class="muted">Nada esperando aprovação.</p></div>'}`;
}
async function decide(approve) {
  if (!curSel.size) return toast('Selecione ofertas', true);
  await guard(async () => { const r = await api('curation', { ids: [...curSel], approve }); const errs = r.filter((x) => x.error); toast(errs.length ? `${errs.length} com erro: ${errs[0].error}` : approve ? 'Aprovadas e na fila ✔' : 'Descartadas'); render(); });
}

// ---------- Minhas Ofertas ----------
async function pMinhas() {
  const r = await api('feed?published=1&hours=720&limit=100');
  return `<div class="card"><h2>Ofertas publicadas (30 dias)</h2>${r.rows.length ? `<table><tr><th>Quando</th><th>Produto</th><th>Loja</th><th>Preço</th><th>Vezes</th><th></th></tr>
   ${r.rows.map((o) => `<tr><td>${dt(o.last_published_at)}</td><td>${esc(o.title)}</td><td>${esc(store(o.store))}</td><td>${brl(o.price)}</td><td>${o.published_count}</td><td><button class="btn sm" onclick="openPublish([${o.id}])">Publicar de novo</button></td></tr>`).join('')}</table>` : '<p class="muted">Nada publicado ainda.</p>'}</div>`;
}

// ---------- Cupons ----------
async function pCupons() {
  const list = await api('coupons');
  return `<div class="card"><h2>Novo cupom</h2><div class="row"><select id="c-store">${storeOpts().map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select><input type="text" id="c-code" placeholder="CÓDIGO"><input type="text" id="c-disc" placeholder="Desconto (ex.: R$ 50 OFF)"><input type="text" id="c-max" placeholder="Limitado a (opcional)"><input type="text" id="c-min" placeholder="Compra mínima (opcional)"></div>
   <div class="row" style="margin-top:8px"><input type="text" id="c-desc" placeholder="Descrição (ex.: válido para casa e decoração)"><input type="url" id="c-link" placeholder="Link (opcional)"><button class="btn" onclick="addCoupon()">Salvar</button></div>
   <p class="muted">Os cupons que aparecem nos grupos monitorados (posts "Novo cupom…") entram aqui sozinhos.</p></div>
   <div class="grid">${list.map((c) => `<div class="card" style="margin:0"><div class="meta" style="display:flex;justify-content:space-between"><b>${esc(store(c.store))}</b><span class="tag ${c.active ? 'ok' : ''}">${c.active ? 'ativo' : 'inativo'}</span></div>
     <pre style="font-size:18px;font-weight:700;text-align:center;letter-spacing:.05em">${esc(c.code)}</pre><div><b>${esc(c.discount || '')}</b> ${c.max_discount ? '· limitado a ' + esc(c.max_discount) : ''} ${c.min_value ? '· a partir de ' + esc(c.min_value) : ''}</div><div class="muted">${esc(c.description || '')}</div><div class="muted">${esc(c.source_name || c.source || '')} · ${ago(c.created_at)}</div>
     <div class="btns"><button class="btn sm" onclick="publishCoupon(${c.id})">Publicar</button><button class="btn ghost sm" onclick="navigator.clipboard.writeText('${esc(c.code)}');toast('Copiado')">Copiar</button><button class="btn ghost sm" onclick="toggleCoupon(${c.id})">${c.active ? 'Desativar' : 'Ativar'}</button><button class="btn ghost sm" onclick="delCoupon(${c.id})">✕</button></div></div>`).join('') || '<p class="muted">Nenhum cupom ainda.</p>'}</div>`;
}
async function addCoupon() { await guard(async () => { await api('coupons', { store: $('#c-store').value, code: $('#c-code').value, discount: $('#c-disc').value, max_discount: $('#c-max').value, min_value: $('#c-min').value, description: $('#c-desc').value, link: $('#c-link').value }); render(); }); }
async function toggleCoupon(id) { const c = (await api('coupons')).find((x) => x.id === id); await api('coupons', { ...c, active: !c.active }); render(); }
async function delCoupon(id) { await api('coupons/' + id, undefined, 'DELETE'); render(); }
async function publishCoupon(id) { const r = await api(`coupons/${id}/text`); openMessage(r.text); }

// ---------- Links ----------
async function pLinks() {
  const list = await api('links');
  const sl = { enabled: false, groups: [], limit: 1000, warnPct: 90, fallback: '', ...(S.cfg.smartLink || {}) };
  const st = (await api('smartlink')).stats;
  const site = (S.cfg.wordpress?.url || 'https://www.gamespromo.com.br').replace(/\/$/, '');
  return `<div class="card"><h2>Link inteligente ${sl.enabled ? '<span class="tag ok">ligado</span>' : '<span class="tag warn">desligado</span>'}</h2>
    <p>Um link só para a bio do Instagram e os anúncios: <b><code>${esc(site)}/r/grupos</code></b> <button class="btn ghost sm" onclick="navigator.clipboard.writeText('${esc(site)}/r/grupos');toast('Copiado')">Copiar</button></p>
    <p class="muted">Leva cada pessoa para o primeiro grupo da lista que ainda tem vaga. Quando ele chega no limite, passa para o próximo sozinho. Quando o último grupo com vaga passar de ${sl.warnPct}% do limite, você recebe um aviso no WhatsApp para criar um grupo novo. O número do robô precisa ser admin dos grupos (para gerar o convite).</p>
    <label class="inline"><input type="checkbox" id="sl-on" ${sl.enabled ? 'checked' : ''}> Ligado</label>
    <div class="row"><div><label>Limite por grupo (o WhatsApp aceita até 1024)</label><input type="number" id="sl-limit" min="50" max="1024" value="${sl.limit}"></div>
     <div><label>Avisar quando o último grupo passar de (%)</label><input type="number" id="sl-warn" min="50" max="100" value="${sl.warnPct}"></div></div>
    <label>Se todos estiverem cheios, mandar para (opcional, ex.: canal do WhatsApp)</label><input type="url" id="sl-fb" value="${esc(sl.fallback)}" placeholder="https://whatsapp.com/channel/...">
    <label>Grupos (enchem em ordem alfabética: dê nomes como "Games Promo 01", "Games Promo 02"...)</label>${groupPicker('sl-groups', sl.groups, { onlyAdmin: true })}
    ${st.length ? `<table style="margin-top:10px"><tr><th>Grupo</th><th>Membros</th><th>Entradas pelo link (7 dias)</th></tr>${st.map((g) => `<tr><td>${esc(g.subject)}</td><td>${g.size}/${sl.limit}${g.size >= sl.limit ? ' <span class="tag bad">cheio</span>' : ''}</td><td>${g.clicks7d}</td></tr>`).join('')}</table>` : ''}
    <div class="btns"><button class="btn" onclick="saveSmartLink()">Salvar</button></div></div>
   <div class="card"><h2>Links curtos</h2><p class="muted">Cada oferta publicada ganha um link ${esc(S.cfg.profile.shortBase || '(configure o endereço em Site, links e ajustes)')}/código. Os cliques são contados aqui.</p>
   ${list.length ? `<table><tr><th>Link</th><th>Produto</th><th>Loja</th><th>Cliques</th><th>Criado</th></tr>${list.map((l) => `<tr><td><code>${esc(l.code)}</code></td><td>${esc(l.title || '')}</td><td>${esc(store(l.store))}</td><td><b>${l.clicks}</b></td><td>${dt(l.created_at)}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhum link ainda.</p>'}</div>`;
}

// ---------- Enviar Mensagem ----------
let msgImage = null;
function openMessage(text = '') { location.hash = 'mensagem'; setTimeout(() => { const t = $('#msg-text'); if (t) t.value = text; }, 50); }
function pMensagem() {
  msgImage = null;
  return `<div class="card"><h2>Mensagem avulsa</h2><p class="muted">Para avisos, cupons ou qualquer texto. Use *negrito*, _itálico_ e ~riscado~.</p>
   <textarea id="msg-text" style="min-height:180px" placeholder="Escreva a mensagem…"></textarea>
   <label>Imagem (opcional)</label><input type="file" accept="image/*" onchange="const f=this.files[0];if(f){const r=new FileReader();r.onload=()=>msgImage=r.result;r.readAsDataURL(f)}">
   <label>Grupos</label>${groupPicker('msg-groups', [], { onlyAdmin: true })}
   <div class="row"><div><label>Agendar (opcional)</label><input type="datetime-local" id="msg-at"></div></div>
   <div class="btns"><button class="btn" onclick="sendMessage()">Colocar na fila</button></div></div>`;
}
async function sendMessage() {
  await guard(async () => {
    const at = $('#msg-at').value ? new Date($('#msg-at').value).getTime() : null;
    const r = await api('message', { targets: pickedGroups('msg-groups'), text: $('#msg-text').value, at, imageBase64: msgImage });
    toast(`${r.queued} envios na fila ✔`); $('#msg-text').value = '';
  });
}

// ---------- Divulgador Automático ----------
async function pDivulgador() {
  await loadTemplates();
  if (editing) return automationEditor();
  const list = await api('automations');
  S.automations = list;
  return `<div class="card"><h2>Divulgador automático</h2><p class="muted">Escolhe sozinho a melhor oferta do Feed que passa nas suas regras e publica nos seus grupos, respeitando o intervalo e o horário. Prioridade: selo Imperdível → Excelente → Bom preço → maior desconto → mais nova.</p>
   ${list.length ? `<div class="list">${list.map((a, i) => `<div class="item" onclick="editAutomation(${i})"><span class="tag ${a.enabled ? 'ok' : 'bad'}">${a.enabled ? 'ligado' : 'pausado'}</span><b>${esc(a.name)}</b><small>${a.config.mode === 'curadoria' ? 'curadoria' : 'a cada ' + a.config.intervalMin + ' min'} · ${a.config.targets.length} grupo(s)${a.last_post_at ? ' · último post ' + ago(a.last_post_at) : ''}</small></div>`).join('')}</div>` : '<p>Nenhum divulgador ainda.</p>'}
   <div class="btns"><button class="btn" onclick="editAutomation(-1)">+ Criar divulgador</button></div></div>`;
}
function editAutomation(i) {
  editing = i >= 0 ? structuredClone(S.automations[i]) : { name: 'Divulgador de games', enabled: true, config: structuredClone(S.state.defaultAutomation) };
  render();
}
function automationEditor() {
  const a = editing; const c = a.config;
  const hours = (sel) => Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${Number(sel) === h ? 'selected' : ''}>${String(h).padStart(2, '0')}h</option>`).join('');
  const feedGroups = (S.state.wa.groups || []).filter((g) => (S.cfg.feedSources || []).includes(g.jid) || S.cfg.mirrors.some((m) => m.sources.includes(g.jid)));
  return `<div class="card"><div class="btns" style="margin:0 0 8px"><button class="btn ghost sm" onclick="editing=null;render()">← Voltar</button></div>
   <div class="row"><div><label>Nome</label><input type="text" id="a-name" value="${esc(a.name)}"></div><div><label>&nbsp;</label><label class="inline"><input type="checkbox" id="a-on" ${a.enabled ? 'checked' : ''}> Ligado</label></div></div>
   <h3>Para onde vai</h3>${groupPicker('a-targets', c.targets, { onlyAdmin: true })}
   <div class="row"><div><label>Template</label><select id="a-tpl">${tplOptions(c.templateId)}</select></div>
    <div><label>&nbsp;</label><label class="inline"><input type="checkbox" id="a-site" ${c.site ? 'checked' : ''} ${S.cfg.wordpress?.enabled ? '' : 'disabled'}> Publicar também no site</label></div></div>
   <div class="row"><div><label>O que fazer com as ofertas escolhidas</label><select id="a-mode"><option value="publicar" ${c.mode !== 'curadoria' ? 'selected' : ''}>Publicar sozinho</option><option value="curadoria" ${c.mode === 'curadoria' ? 'selected' : ''}>Mandar para a Curadoria (eu aprovo)</option></select></div>
    <div><label>Imagem</label><select id="a-art"><option value="padrao" ${!c.art || c.art === 'padrao' ? 'selected' : ''}>Padrão (Templates → Imagem)</option><option value="foto" ${c.art === 'foto' ? 'selected' : ''}>Foto original</option><option value="cabecalho" ${c.art === 'cabecalho' ? 'selected' : ''}>Foto + cabeçalho</option><option value="arte" ${c.art === 'arte' ? 'selected' : ''}>Arte</option></select></div></div>
   <h3>Quais ofertas</h3>
   <label>Lojas (nenhuma marcada = todas as suas)</label>${chips('a-stores', storeOpts().filter(([k]) => S.state.configured.includes(k)), c.stores)}
   <label>Categorias (nenhuma = todas)</label>${chips('a-cats', S.state.categories.map((x) => [x, x]), c.categories)}
   <label class="inline"><input type="checkbox" id="a-games" ${c.onlyGames ? 'checked' : ''}> Só games, PC e hardware</label>
   <label class="inline"><input type="checkbox" id="a-img" ${c.requireImage ? 'checked' : ''}> Só com foto</label>
   <label class="inline"><input type="checkbox" id="a-search" ${c.includeSearchMatches ? 'checked' : ''}> Aceitar ofertas achadas pela busca por nome</label>
   <label>Selos (nenhum = qualquer)</label>${chips('a-badges', [['imperdivel', 'Imperdível'], ['excelente', 'Excelente'], ['bom', 'Bom preço']], c.badges)}
   <div class="row"><div><label>Desconto mínimo (%)</label><input type="number" id="a-mind" value="${esc(c.minDiscount)}"></div><div><label>Preço mínimo (R$)</label><input type="number" id="a-minp" value="${esc(c.minPrice)}"></div><div><label>Preço máximo (R$)</label><input type="number" id="a-maxp" value="${esc(c.maxPrice)}"></div></div>
   <div class="row"><div><label>Palavras obrigatórias (uma por linha; vazio = qualquer)</label><textarea id="a-kw">${esc(c.keywords)}</textarea></div><div><label>Palavras bloqueadas</label><textarea id="a-block">${esc(c.blockedWords)}</textarea></div></div>
   <label>Só destes grupos de origem (nenhum = todos os monitorados)</label>${chips('a-src', feedGroups.map((g) => [g.jid, g.subject]), c.sourceGroups)}
   <h3>Ritmo</h3><div class="row"><div><label>Postar a cada (min)</label><input type="number" id="a-int" value="${c.intervalMin}"></div><div><label>Só ofertas de até (min atrás)</label><input type="number" id="a-age" value="${c.maxAgeMin}"></div>
    <div><label class="inline"><input type="checkbox" id="a-win" ${c.window.enabled ? 'checked' : ''}> Só das</label><div class="row" style="grid-template-columns:1fr 1fr"><select id="a-from">${hours(c.window.from)}</select><select id="a-to">${hours(c.window.to)}</select></div></div></div>
   <div class="btns"><button class="btn" onclick="saveAutomation()">Salvar</button><button class="btn sec" onclick="previewAuto()">Ver o que ele postaria agora</button>${a.id ? '<button class="btn danger" onclick="delAutomation()">Excluir</button>' : ''}</div>
   <div id="a-prev"></div></div>`;
}
function readAutomation() {
  return { id: editing.id, name: $('#a-name').value, enabled: $('#a-on').checked, config: {
    targets: pickedGroups('a-targets'), templateId: $('#a-tpl').value || null, site: $('#a-site').checked, mode: $('#a-mode').value, art: $('#a-art').value,
    stores: chipVals('a-stores'), categories: chipVals('a-cats'), onlyGames: $('#a-games').checked, requireImage: $('#a-img').checked, includeSearchMatches: $('#a-search').checked,
    badges: chipVals('a-badges'), minDiscount: $('#a-mind').value, minPrice: $('#a-minp').value, maxPrice: $('#a-maxp').value,
    keywords: $('#a-kw').value, blockedWords: $('#a-block').value, sourceGroups: chipVals('a-src'),
    intervalMin: Number($('#a-int').value || 10), maxAgeMin: Number($('#a-age').value || 90), window: { enabled: $('#a-win').checked, from: Number($('#a-from').value), to: Number($('#a-to').value) },
  } };
}
async function saveAutomation() { await guard(async () => { const a = readAutomation(); if (!a.config.targets.length) throw new Error('Escolha pelo menos um grupo de destino'); await api('automations', a); editing = null; toast('Salvo ✔'); render(); }); }
async function delAutomation() { if (!confirm('Excluir este divulgador?')) return; await api('automations/' + editing.id, undefined, 'DELETE'); editing = null; render(); }
async function previewAuto() {
  const rows = await api('automations/preview', { config: readAutomation().config });
  $('#a-prev').innerHTML = `<h3>Ofertas recentes e o que ele faria</h3>${rows.length ? `<table>${rows.map((r) => `<tr><td>${r.motivo ? '⛔' : '✅'}</td><td>${esc(r.title)}</td><td>${esc(store(r.store))}</td><td>${brl(r.price)}</td><td class="muted">${esc(r.motivo || 'postaria')}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma oferta recente no Feed.</p>'}`;
}

// ---------- Espelhamento (editor da versão 1) ----------
function pEspelhamento() {
  if (editing) return mirrorEditor();
  const list = S.cfg.mirrors.map((m, i) => `<div class="item" onclick="editMirror(${i})"><span class="tag ${m.enabled ? 'ok' : 'bad'}">${m.enabled ? 'ligado' : 'pausado'}</span><b>${esc(m.name)}</b><small>${m.sources.length} origem → ${m.targets.length} grupo(s) · ${m.stores.length} lojas</small></div>`).join('');
  return `<div class="card"><h2>Espelhamento</h2><p class="muted">Copia tudo o que chega num grupo de origem para os seus grupos, na hora, trocando o link. Diferente do Divulgador, aqui não há escolha: se a oferta passar nos filtros e o link puder ser trocado, ela sai. As origens dos espelhamentos também entram no Feed.</p>
   ${S.cfg.mirrors.length ? `<div class="list">${list}</div>` : '<p>Nenhum espelhamento ainda.</p>'}<div class="btns"><button class="btn" onclick="newMirror()">+ Criar espelhamento</button></div></div>`;
}
function newMirror() { editing = { idx: -1, m: structuredClone({ ...S.state.defaultMirror, name: 'Espelhamento ' + (S.cfg.mirrors.length + 1) }) }; render(); }
function editMirror(i) { editing = { idx: i, m: structuredClone({ ...S.state.defaultMirror, ...S.cfg.mirrors[i] }) }; render(); }
function mirrorEditor() {
  const m = editing.m;
  const hours = (sel) => Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${Number(sel) === h ? 'selected' : ''}>${String(h).padStart(2, '0')}h</option>`).join('');
  return `<div class="card"><div class="btns" style="margin:0 0 8px"><button class="btn ghost sm" onclick="editing=null;render()">← Voltar</button></div>
   <div class="row"><div><label>Nome</label><input type="text" id="mi-name" value="${esc(m.name)}"></div><div><label>&nbsp;</label><label class="inline"><input type="checkbox" id="mi-on" ${m.enabled ? 'checked' : ''}> Ligado</label></div></div>
   <h3>1. De onde vêm</h3>${groupPicker('mi-src', m.sources)}
   <label>Esperar entre ofertas da mesma origem (min, 0 = sem espera)</label><input type="number" id="mi-int" value="${m.intervalMin}">
   <h3>2. Para onde vão</h3>${groupPicker('mi-dst', m.targets, { onlyAdmin: true })}
   <h3>3. Lojas</h3>${chips('mi-stores', storeOpts().filter(([k]) => S.state.configured.includes(k)), m.stores)}
   <label class="inline"><input type="checkbox" id="mi-only" ${m.onlyStoreLinks ? 'checked' : ''}> Postar só ofertas dessas lojas</label>
   <h3>4. Formato</h3>${chips('mi-media', [['original', 'Igual ao post (com foto)'], ['text', 'Só texto']], m.media, false)}
   <label class="inline"><input type="checkbox" id="mi-sp" ${m.storePhoto !== false ? 'checked' : ''}> Post sem foto: buscar a foto na página da loja</label>
   <label class="inline"><input type="checkbox" id="mi-prev" ${m.linkPreview ? 'checked' : ''}> Prévia do link quando for só texto</label>
   <label class="inline"><input type="checkbox" id="mi-rp" ${m.noRepeatProduct ? 'checked' : ''}> Não repetir produto em 24h</label>
   <label class="inline"><input type="checkbox" id="mi-rf" ${m.noRepeatPhoto ? 'checked' : ''}> Não repetir foto em 24h</label>
   <label>@ de quem postou</label>${chips('mi-ment', [['replace', 'Trocar pelo meu'], ['remove', 'Só remover'], ['keep', 'Manter']], m.mentions, false)}
   <label>Sites de quem postou</label>${chips('mi-sites', [['replace', 'Trocar pelo meu'], ['remove', 'Só remover'], ['keep', 'Manter']], m.sites, false)}
   <h3>5. Horário</h3><label class="inline"><input type="checkbox" id="mi-win" ${m.window.enabled ? 'checked' : ''}> Só das</label><div class="row"><select id="mi-from">${hours(m.window.from)}</select><select id="mi-to">${hours(m.window.to)}</select></div>
   <h3>6. Extras</h3><label>Rodapé</label><textarea id="mi-foot">${esc(m.footer)}</textarea>
   <div class="row"><div><label>Palavras bloqueadas</label><textarea id="mi-block">${esc(m.blockedWords)}</textarea></div><div><label>Trocas de texto (uma por linha: de => para)</label><textarea id="mi-repl">${esc((m.replacements || []).map((r) => `${r.from} => ${r.to}`).join('\n'))}</textarea></div></div>
   <div class="row"><input type="number" id="mi-minp" placeholder="Preço mínimo" value="${esc(m.filter.minPrice)}"><input type="number" id="mi-maxp" placeholder="Preço máximo" value="${esc(m.filter.maxPrice)}"><input type="number" id="mi-mind" placeholder="Desconto mínimo %" value="${esc(m.filter.minDiscount)}"></div>
   <div class="btns"><button class="btn" onclick="saveMirror()">Salvar</button>${editing.idx >= 0 ? '<button class="btn danger" onclick="delMirror()">Excluir</button>' : ''}</div></div>
   <div class="card"><h2>Testar</h2><p class="muted">Cole uma oferta como chega na origem. Nada é enviado.</p><textarea id="mi-test" style="min-height:120px"></textarea><div class="btns"><button class="btn sec" onclick="testMirror()">Testar</button></div><div id="mi-res"></div></div>`;
}
function readMirror() {
  return { ...editing.m, name: $('#mi-name').value, enabled: $('#mi-on').checked, sources: pickedGroups('mi-src'), targets: pickedGroups('mi-dst'), intervalMin: Number($('#mi-int').value || 0),
    stores: chipVals('mi-stores'), onlyStoreLinks: $('#mi-only').checked, media: chipVal('mi-media') || 'original', storePhoto: $('#mi-sp').checked, linkPreview: $('#mi-prev').checked, noRepeatProduct: $('#mi-rp').checked, noRepeatPhoto: $('#mi-rf').checked,
    mentions: chipVal('mi-ment') || 'remove', sites: chipVal('mi-sites') || 'remove', window: { enabled: $('#mi-win').checked, from: Number($('#mi-from').value), to: Number($('#mi-to').value) },
    footer: $('#mi-foot').value, blockedWords: $('#mi-block').value, filter: { minPrice: $('#mi-minp').value, maxPrice: $('#mi-maxp').value, minDiscount: $('#mi-mind').value },
    replacements: $('#mi-repl').value.split('\n').map((l) => l.split('=>')).filter((p) => p[0]?.trim()).map(([f, t]) => ({ from: f.trim(), to: (t || '').trim() })) };
}
async function saveMirror() {
  const m = readMirror();
  if (!m.sources.length || !m.targets.length) return toast('Escolha origem e destino', true);
  if (m.targets.some((t) => m.sources.includes(t))) return toast('Um grupo não pode ser origem e destino', true);
  if (editing.idx >= 0) S.cfg.mirrors[editing.idx] = m; else S.cfg.mirrors.push(m);
  await saveCfg(); editing = null; render();
}
async function delMirror() { if (!confirm('Excluir?')) return; S.cfg.mirrors.splice(editing.idx, 1); await saveCfg(); editing = null; render(); }
async function testMirror() { $('#mi-res').innerHTML = '<p class="muted">Testando…</p>'; const r = await api('test', { text: $('#mi-test').value, mirror: readMirror() }); $('#mi-res').innerHTML = r.ok ? `<p class="tag ok">Sairia assim:</p><pre>${esc(r.text)}</pre>` : `<p class="tag bad">Não sairia: ${esc(r.reason)}</p>`; }

// ---------- Fila ----------
let queueTab = 'pendente';
let queueRows = [];
const originLabel = (o) => !o ? '' : o === 'manual' ? 'publicado por você' : o.startsWith('auto') ? 'Divulgador automático' : o === 'garimpo' ? 'Garimpo' : o === 'espelhamento' ? 'Espelhamento' : o;
async function pFila() {
  const rows = await api('queue' + (queueTab ? '?status=' + queueTab : ''));
  queueRows = rows;
  const tabs = [['pendente', 'Pendentes'], ['enviada', 'Enviadas'], ['falha', 'Falhas'], ['', 'Todas']];
  const pic = (q) => q.image_url || q.offer_image || (q.image_path ? `img/${q.image_path}` : '') || (q.offer_image_path ? `img/${q.offer_image_path}` : '');
  const first = (t) => String(t || '').split('\n').map((l) => l.replace(/[*_~]/g, '').trim()).find((l) => l.length > 3) || '';
  const card = (q) => {
    const st = q.status === 'enviada' ? 'ok' : q.status === 'falha' ? 'bad' : q.status === 'pendente' ? 'info' : '';
    const img = pic(q);
    const links = (q.text.match(/https?:\/\/\S+/g) || []).length;
    return `<div class="card" style="display:grid;grid-template-columns:${img ? '84px ' : ''}1fr;gap:16px;padding:16px 18px;margin-bottom:14px">
      ${img ? `<img src="${esc(img)}" style="width:84px;height:84px;object-fit:contain;background:#fff;border-radius:8px" onerror="this.style.display='none'">` : ''}
      <div style="min-width:0">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <span class="tag ${st}">${q.status}</span>
          ${q.store ? `<span class="tag">${esc(store(q.store))}</span>` : ''}
          ${q.price ? `<b>${brl(q.price)}</b>` : ''}
          ${q.bundle_key ? '<span class="tag info">lista</span>' : ''}
          <span class="muted">${q.status === 'enviada' ? 'enviada ' + dt(q.sent_at) : 'sai ' + dt(q.scheduled_at)}</span>
        </div>
        <div style="margin:4px 0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(q.title || first(q.text))}">${esc(q.title || first(q.text))}</div>
        <div class="muted" style="font-size:12px">
          <b>Origem:</b> ${esc(q.source_name || (q.source_jid ? groupName(q.source_jid) : '') || originLabel(q.origin) || '—')}${q.source_name && q.origin ? ` · ${esc(originLabel(q.origin))}` : ''}
          · <b>Para:</b> ${esc(groupName(q.target_jid))} · ${links} link(s)
        </div>
        ${q.last_error ? `<div class="tag bad" style="margin-top:4px">${esc(q.last_error)}</div>` : ''}
        <div class="btns" style="margin:8px 0 0">
          ${['pendente', 'falha'].includes(q.status) ? `<button class="btn" onclick="editQ(${q.id})">✎ Editar mensagem / corrigir link</button>` : ''}
          ${q.status === 'pendente' ? `<button class="btn ghost" onclick="cancelQ(${q.id})">Cancelar</button>` : ''}
          ${q.status === 'falha' ? `<button class="btn ghost" onclick="retryQ(${q.id})">Tentar de novo</button>` : ''}
          <button class="btn ghost" onclick="viewQ(${q.id})">Ver mensagem</button>
        </div>
      </div></div>`;
  };
  return `<div class="tabs">${tabs.map(([k, l]) => `<button class="${queueTab === k ? 'on' : ''}" onclick="queueTab='${k}';render()">${l}</button>`).join('')}</div>
   <div class="card"><div class="btns" style="margin:0"><button class="btn sec sm" onclick="render()">Atualizar</button><button class="btn danger sm" onclick="cancelAll()">Cancelar todas as pendentes</button></div></div>
   ${rows.length ? rows.map(card).join('') : '<div class="card"><p class="muted">Nada aqui.</p></div>'}`;
}
function viewQ(id) {
  const q = queueRows.find((x) => x.id === id);
  openModal(`<h2>Mensagem</h2><pre style="white-space:pre-wrap;font:inherit">${esc(q.text)}</pre><div class="btns"><button class="btn sec" onclick="closeModal()">Fechar</button></div>`);
}
function editQ(id) {
  const q = queueRows.find((x) => x.id === id);
  const links = [...new Set(q.text.match(/https?:\/\/\S+/g) || [])];
  openModal(`<h2>Editar antes de enviar</h2>
    <p class="muted">Origem: <b>${esc(q.source_name || originLabel(q.origin) || '—')}</b> · Para: <b>${esc(groupName(q.target_jid))}</b></p>
    <label>Mensagem</label><textarea id="qe-text" rows="12" style="width:100%">${esc(q.text)}</textarea>
    ${links.length ? `<h3>Corrigir link</h3><p class="muted">Cole o link certo da loja ao lado do link errado. O robô converte para o seu link de afiliado e troca na mensagem.</p>
    ${links.map((l, i) => `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:4px 0"><a href="${esc(l)}" target="_blank" rel="noopener" class="muted" style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l)} ↗</a><input id="qe-l${i}" data-from="${esc(l)}" placeholder="Link certo da loja (opcional)"></div>`).join('')}` : ''}
    <div class="btns"><button class="btn" onclick="saveQ(${id})">Salvar${q.status === 'falha' ? ' e tentar de novo' : ''}</button><button class="btn sec" onclick="closeModal()">Cancelar</button></div>`);
}
async function saveQ(id) {
  const replace = [...document.querySelectorAll('[id^="qe-l"]')].filter((i) => i.value.trim()).map((i) => ({ from: i.dataset.from, url: i.value.trim() }));
  await guard(async () => {
    await api(`queue/${id}/edit`, { text: $('#qe-text').value, replace });
    closeModal();
    toast(replace.length ? 'Link corrigido e mensagem salva ✔' : 'Mensagem salva ✔');
    render();
  });
}
async function cancelQ(id) { await api('queue/cancel', { ids: [id] }); render(); }
async function cancelAll() { if (!confirm('Cancelar todos os envios pendentes?')) return; await api('queue/cancel', { all: true }); render(); }
async function retryQ(id) { await api('queue/retry/' + id, {}); render(); }

// ---------- WhatsApp e Grupos ----------
let wTab = 'numero';
async function pWhatsapp() {
  const w = S.state.wa;
  const conn = w.status === 'conectado'
    ? `<div class="card"><h2>WhatsApp conectado ✔</h2><p>Número <b>${esc(w.me?.id.split('@')[0])}</b> · ${w.groups.length} grupos (${w.groups.filter((g) => g.isAdmin).length} como admin).</p>
       <div class="btns"><button class="btn sec" onclick="refreshGroups()">Atualizar grupos</button><button class="btn danger" onclick="waLogout()">Desconectar</button></div></div>`
    : `<div class="card"><h2>Conecte o WhatsApp</h2><p class="muted">Use um número de WhatsApp Business só para os grupos. Ele funciona como "aparelho conectado".</p>
       ${w.qr ? `<div class="qr"><img src="${w.qr}" width="260" height="260"></div><p>WhatsApp → <b>Aparelhos conectados</b> → <b>Conectar um aparelho</b>. Depois de escanear, espere uns 10 segundos.</p>` : `<p>Gerando QR… (${esc(w.status)})</p>`}
       <h3>Ou com código</h3><div class="row" style="grid-template-columns:1fr auto"><input type="text" id="phone" placeholder="5562999999999"><button class="btn sec" onclick="pair()">Gerar código</button></div>
       ${w.pairingCode ? `<p>Código: <b style="font-size:22px;letter-spacing:3px">${esc(w.pairingCode)}</b></p>` : ''}</div>`;
  const fs = new Set(S.cfg.feedSources || []);
  const all = S.cfg.feedAllGroups !== false;
  const excl = new Set(S.cfg.feedExclude || []);
  const own = new Set([...(S.cfg.lists || []).flatMap((l) => l.jids), ...S.cfg.mirrors.flatMap((m) => m.targets)]);
  const inFeed = (g) => fs.has(g.jid) || (all && !g.isAdmin && !own.has(g.jid) && !excl.has(g.jid));
  const groups = w.groups || [];
  const monit = groups.length ? `<div class="card"><h2>Grupos monitorados</h2><label class="inline"><input type="checkbox" ${all ? 'checked' : ''} onchange="S.cfg.feedAllGroups=this.checked;saveCfg('Salvo ✔').then(render)"> <b>Monitorar no Feed todos os grupos em que o número não é admin</b></label>
     <p class="muted">Quanto mais grupos de promoção o número do robô participar (de games, de tecnologia, de ofertas em geral), mais ofertas chegam no Feed, a qualquer hora. Seus grupos (onde ele é admin) nunca entram. Desmarque um grupo abaixo para tirá-lo do Feed.</p>
     <input type="text" placeholder="Buscar grupo…" oninput="filterRows(this)"><table id="g-table"><tr><th>Grupo</th><th>Membros</th><th>Admin</th><th>Monitorar no Feed</th><th title="Posts só de cupom (lista de cupons, cupom novo, cupom esgotado) deste grupo vão para os seus grupos. O cupom que vem dentro de uma oferta de produto sempre vai junto com ela, de qualquer grupo.">Copiar textos de cupom</th></tr>
     ${groups.map((g) => `<tr data-name="${esc(g.subject.toLowerCase())}"><td>${esc(g.subject)}</td><td>${g.size}</td><td>${g.isAdmin ? '✔' : ''}</td><td><input type="checkbox" ${inFeed(g) ? 'checked' : ''} onchange="toggleFeedSource('${g.jid}',this.checked)"></td><td>${g.isAdmin ? '' : `<input type="checkbox" ${(S.cfg.couponGroups || []).includes(g.jid) ? 'checked' : ''} onchange="toggleCouponGroup('${g.jid}',this.checked)">`}</td></tr>`).join('')}</table>
     <p class="muted"><b>Copiar textos de cupom:</b> marque só os grupos em que você confia para cupons (ex.: Desconto em Games). Posts que são só de cupom (lista de cupons, cupom novo, cupom esgotado) só vão para os seus grupos se vierem de um grupo marcado. O cupom escrito numa oferta de produto vai sempre junto com a oferta.</p></div>
` : '<div class="card"><p class="muted">Conecte o WhatsApp para ver os grupos.</p></div>';
  const listas = `<div class="card"><h2>Listas de disparo</h2><p class="muted">Junte seus grupos numa lista (ex.: "Todos os grupos de ofertas") e escolha a lista ao publicar, no Divulgador ou no Espelhamento: cada oferta sai em todos os grupos da lista, um depois do outro. Quando você abrir um grupo novo, é só colocá-lo na lista.</p>
     ${(S.cfg.lists || []).map((l, i) => `<div class="item"><b>${esc(l.name)}</b><small>${l.jids.length} grupos</small><button class="btn ghost sm" onclick="editList(${i})">Editar</button><button class="btn ghost sm" onclick="delList(${i})">✕</button></div>`).join('')}
     <h3>Nova lista</h3><input type="text" id="l-name" placeholder="Nome da lista">${groupPicker('l-groups', [], { onlyAdmin: true })}<div class="btns"><button class="btn sec" onclick="addList()">Criar lista</button></div></div>`;
  const tabs = [['numero', '📱 Número conectado'], ['monitorados', '👀 Grupos monitorados'], ['listas', '📋 Listas de disparo'], ['leads', '📈 Leads'], ['gerenciar', '🛠 Gerenciar grupos'], ['protecao', '🛡 Proteção'], ['privado', '🤖 Robô no privado'], ['telegram', '✈ Telegram']];
  const head = `<div class="an-tabs" style="flex-wrap:wrap">${tabs.map(([k, l]) => `<button class="${wTab === k ? 'on' : ''}" onclick="wTab='${k}';render()">${l}</button>`).join('')}</div>`;
  if (wTab === 'numero') return head + conn;
  if (wTab === 'monitorados') return head + monit;
  if (wTab === 'listas') return head + listas;
  if (wTab === 'leads' || wTab === 'gerenciar') { gQ.tab = wTab; return head + (await pGrupos(true)); }
  if (wTab === 'protecao') return head + (await pProtecao());
  if (wTab === 'privado') return head + pPrivado();
  return head + `<div class="card"><h2>Telegram</h2><p>Ainda não está ligado no robô. Dá para fazer: ler canais e grupos do Telegram como fonte de ofertas (igual aos grupos do WhatsApp) e publicar no seu canal. Me peça quando quiser que eu implemente.</p></div>`;
}
function pPrivado() {
  const c = S.cfg.chatBot || {};
  const nums = (c.numbers || []).join('\n');
  const alertPhone = S.cfg.alerts?.phone || '';
  const def = c.targets?.length ? c.targets : [...new Set(S.cfg.mirrors.filter((m) => m.enabled).flatMap((m) => m.targets))];
  const me = S.state.wa.me?.id?.split('@')[0]?.split(':')[0] || 'do robô';
  return `<div class="card"><h2>🤖 Robô no privado</h2>
    <p>Mande ou encaminhe uma oferta para o número do robô (<b>${esc(me)}</b>) no WhatsApp. Ele troca os links pelos seus, monta a imagem, te devolve a <b>prévia</b> e pergunta em qual grupo postar. Você responde <b>1</b>, <b>1,2</b>, <b>T</b> (todos) ou <b>X</b> (cancelar).</p>
    <ul class="muted"><li><b>Só o link</b> do produto: ele busca o nome, o preço e a foto na loja e monta a oferta.</li>
    <li><b>Mensagem encaminhada</b> de outro grupo: lê tudo, troca os links e usa a foto da loja (a foto do outro grupo tem a marca deles).</li>
    <li>Mandou uma <b>foto sua</b> (não encaminhada)? Ela vira a imagem da oferta.</li>
    <li>Link travado (desconto.games): ele avisa para resolver no Feed (🔓).</li></ul>
    <label class="inline"><input type="checkbox" id="cb-on" ${c.enabled !== false ? 'checked' : ''}> Ligado</label>
    <label>Números que podem mandar ofertas (um por linha, com DDD)</label>
    <textarea id="cb-nums" rows="3" placeholder="${esc(alertPhone || '5562999999999')}">${esc(nums)}</textarea>
    <p class="muted">${alertPhone ? `Vazio = usa o seu número de alertas (${esc(alertPhone)}).` : 'Coloque o seu número pessoal. Mensagens de outros números são ignoradas.'}</p>
    <label>Grupos que aparecem para escolher (em ordem)</label>${groupPicker('cb-groups', def, { onlyAdmin: true })}
    <label class="inline"><input type="checkbox" id="cb-auto" ${c.autoSend ? 'checked' : ''}> Postar direto, sem prévia (vai para todos os grupos acima)</label>
    <div class="btns"><button class="btn" onclick="savePrivado()">Salvar</button></div></div>`;
}
async function savePrivado() {
  S.cfg.chatBot = { enabled: $('#cb-on').checked, numbers: $('#cb-nums').value.split(/\n|,/).map((x) => x.replace(/\D/g, '')).filter((x) => x.length >= 10), targets: pickedGroups('cb-groups'), autoSend: $('#cb-auto').checked };
  await saveCfg('Robô no privado salvo ✔'); render();
}
async function pProtecao() {
  const p = S.cfg.protection || {};
  const admin = (S.state?.wa.groups || []).filter((g) => g.isAdmin);
  const log = await api('wa/protection-log');
  return `<div class="card"><h2>Proteção contra spam</h2>
    <p class="muted">Nos grupos marcados, o robô apaga na hora a mensagem de quem <b>não é admin</b> que tiver link ou convite de grupo (golpe, divulgação de outro grupo). Funciona porque o número do robô é admin desses grupos. Admins nunca são afetados.</p>
    <table><tr><th>Proteger</th><th>Grupo</th><th>Membros</th></tr>${admin.map((g) => `<tr><td><input type="checkbox" ${(p.groups || []).includes(g.jid) ? 'checked' : ''} onchange="protToggle('${g.jid}',this.checked)"></td><td>${esc(g.subject)}</td><td>${g.size}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">O robô não é admin de nenhum grupo.</td></tr>'}</table>
    <h3>O que apagar</h3>
    <label class="inline"><input type="checkbox" checked disabled> Mensagens com link ou convite (sempre)</label>
    <label class="inline"><input type="checkbox" ${p.media ? 'checked' : ''} onchange="protOpt('media',this.checked)"> Fotos, vídeos, figurinhas e arquivos</label>
    <label class="inline"><input type="checkbox" ${p.allMessages ? 'checked' : ''} onchange="protOpt('allMessages',this.checked)"> Qualquer mensagem de quem não é admin</label></div>
    <div class="card"><h2>Mensagens apagadas</h2>${log.length ? `<table><tr><th>Quando</th><th>Grupo</th><th>Quem</th><th>Motivo</th><th>Mensagem</th></tr>${log.map((l) => `<tr><td>${dt(l.at)}</td><td>${esc(groupName(l.jid))}</td><td>${esc(l.sender)}</td><td>${esc(l.reason)}</td><td class="muted">${esc(l.preview || '')}</td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma mensagem apagada ainda.</p>'}</div>`;
}
async function protToggle(jid, on) { const p = S.cfg.protection || {}; const s = new Set(p.groups || []); if (on) s.add(jid); else s.delete(jid); S.cfg.protection = { ...p, groups: [...s] }; await saveCfg(on ? 'Proteção ligada neste grupo ✔' : 'Proteção desligada neste grupo'); }
async function protOpt(k, on) { S.cfg.protection = { ...(S.cfg.protection || {}), [k]: on }; await saveCfg('Salvo ✔'); }
function filterRows(inp) { const q = inp.value.toLowerCase(); document.querySelectorAll('#g-table tr[data-name]').forEach((r) => (r.style.display = r.dataset.name.includes(q) ? '' : 'none')); }
async function toggleFeedSource(jid, on) {
  const s = new Set(S.cfg.feedSources || []); const x = new Set(S.cfg.feedExclude || []);
  if (on) { s.add(jid); x.delete(jid); } else { s.delete(jid); x.add(jid); }
  S.cfg.feedSources = [...s]; S.cfg.feedExclude = [...x];
  await saveCfg(on ? 'Monitorando no Feed ✔' : 'Removido do Feed');
}
async function toggleCouponGroup(jid, on) {
  const s = new Set(S.cfg.couponGroups || []);
  if (on) s.add(jid); else s.delete(jid);
  S.cfg.couponGroups = [...s];
  await saveCfg(on ? 'Cupons deste grupo serão copiados ✔' : 'Cupons deste grupo não serão mais copiados');
}
async function addList() { const jids = pickedGroups('l-groups').filter((j) => !j.startsWith('list:')); if (!$('#l-name').value || !jids.length) return toast('Dê um nome e escolha grupos', true); S.cfg.lists = [...(S.cfg.lists || []), { name: $('#l-name').value, jids }]; await saveCfg(); render(); }
async function delList(i) { if (!confirm('Excluir a lista? Divulgadores e espelhamentos que usam a lista deixam de enviar para ela.')) return; S.cfg.lists.splice(i, 1); await saveCfg(); render(); }
function editList(i) {
  const l = S.cfg.lists[i];
  openModal(`<h2>Editar lista</h2><label>Nome</label><input type="text" id="el-name" value="${esc(l.name)}">
   <label>Grupos</label>${groupPicker('el-groups', l.jids, { onlyAdmin: true })}
   <div class="btns"><button class="btn" onclick="saveListEdit(${i})">Salvar</button><button class="btn ghost" onclick="closeModal()">Cancelar</button></div>`);
}
async function saveListEdit(i) { const jids = pickedGroups('el-groups').filter((j) => !j.startsWith('list:')); if (!jids.length) return toast('Escolha pelo menos um grupo', true); S.cfg.lists[i] = { ...S.cfg.lists[i], name: $('#el-name').value || S.cfg.lists[i].name, jids }; await saveCfg(); closeModal(); render(); }
async function waLogout() { if (!confirm('Desconectar este número?')) return; await api('wa/logout', {}); setTimeout(async () => { await refreshState(); render(); }, 2000); }
async function pair() { await guard(async () => { await api('pairing', { phone: $('#phone').value }); await refreshState(); render(); }); }

// ---------- Programas de Afiliado ----------
const CRED = {
  mercadolivre: { title: 'Mercado Livre', help: 'Com a <b>sessão do ML</b> (cookie: Cookie-Editor → Export → Header String, ou a opção "manter a sessão" da extensão) o robô gera o <b>meli.la oficial</b>, curto. Se a sessão cair, ele usa o link compacto do produto com a sua etiqueta (tirada do "link de exemplo": gere qualquer link no <a href="https://www.mercadolivre.com.br/afiliados/linkbuilder#hub" target="_blank" rel="noopener">Gerador de Links</a> e cole aqui).', fields: [['mode', 'Como gerar o link', 'select:oficial=meli.la oficial quando houver sessão (recomendado)|somente_longo=Só o link com a etiqueta (não usa a sessão)'], ['sampleLink', 'Seu link de exemplo (meli.la do Gerador de Links)'], ['cookie', 'Cookie da sessão', 'password'], ['tag', 'Etiqueta (opcional)']] },
  amazon: { title: 'Amazon', help: 'Sua tag de associado. Cadastre o grupo do WhatsApp como canal na conta de Associado. Para o link sair curto (link.amazon, o mesmo do "Obter link" da SiteStripe), cole também o cookie da sessão da Amazon: com a Amazon aberta e logada no Chrome, Cookie-Editor → Export → Header String. Trate como senha. Sem o cookie, o link sai completo, mas limpo.', fields: [['tag', 'Tag de afiliado'], ['cookie', 'Cookie da sessão (para link curto)', 'password']] },
  shopee: { title: 'Shopee', help: 'App ID e Secret da Shopee Affiliate Open Platform (affiliate.shopee.com.br → Open API). Também libera o garimpo da Shopee no Feed.', fields: [['appId', 'App ID'], ['secret', 'Secret', 'password'], ['subId', 'Sub ID (opcional)']] },
  aliexpress: { title: 'AliExpress', help: 'App Key, App Secret e Tracking ID do AliExpress Portals.', fields: [['appKey', 'App Key'], ['appSecret', 'App Secret', 'password'], ['trackingId', 'Tracking ID']] },
  awin: { title: 'Awin', help: 'ID de publisher e token da API (Awin → Toolbox → API Credentials). As lojas aprovadas entram sozinhas.', fields: [['publisherId', 'ID de publisher'], ['token', 'Token da API', 'password'], ['overrides', 'Lojas extras (dominio.com.br=ID)', 'textarea']] },
  magalu: { title: 'Magalu', help: 'Parceiro Magalu: gere UM link de qualquer produto no app ou site do Parceiro Magalu e cole aqui. O robô lê a sua identificação (partner, promoter, tag) desse link e monta sozinho o link de qualquer produto da Magalu, sem abrir nada. Se usar a loja antiga do Magazine Você, pode pôr só o nome da loja.', fields: [['sampleLink', 'Um link seu do Parceiro Magalu'], ['store', 'Nome da loja no Magazine Você (opcional)']] },
};
async function pLojas() {
  const modes = S.cfg.linkModes || {};
  return await mlApiCard() + Object.entries(CRED).map(([k, c]) => `<div class="card"><h2>${c.title} ${S.state.configured.includes(k) ? '<span class="tag ok">configurada</span>' : '<span class="tag warn">não configurada</span>'}</h2>
    <p class="muted">${c.help}</p>${c.fields.map(([f, l, t]) => `<label>${l}</label>${String(t).startsWith('select:') ? `<select data-k="${k}" data-f="${f}">${t.slice(7).split('|').map((o) => o.split('=')).map(([v, n]) => `<option value="${v}" ${((S.cfg.credentials[k][f] === 'longo' ? 'oficial' : S.cfg.credentials[k][f]) || (k === 'mercadolivre' ? 'oficial' : '')) === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : t === 'textarea' ? `<textarea data-k="${k}" data-f="${f}">${esc(S.cfg.credentials[k][f])}</textarea>` : `<input type="${t || 'text'}" data-k="${k}" data-f="${f}" value="${esc(S.cfg.credentials[k][f])}" autocomplete="off">`}`).join('')}
    ${k === 'amazon' ? '<p class="muted"><b>Atenção (Amazon):</b> a Amazon recomenda o encurtador dela (link.amazon / amzn.to) e pode banir a conta de quem <b>esconde</b> o link de afiliado. O link pelo seu site redireciona na hora para a Amazon com a sua tag visível (não esconde nada), mas a decisão é sua. Leia as Políticas do Programa de Associados antes.</p>' : ''}${k === 'mercadolivre' ? '<p class="muted"><b>Atenção:</b> a página oficial do programa de afiliados do ML lista "usar encurtador de links externos" no que <b>não</b> fazer. Passar pelo seu site é escolha sua, com esse risco.</p>' : ''}<label ${k === 'amazon' ? 'style="display:none"' : ''}>Link no grupo</label><select data-mode="${k}"><option value="curto" ${(modes[k] || (['amazon', 'mercadolivre'].includes(k) ? 'direto' : 'curto')) === 'curto' ? 'selected' : ''}>Curto, pelo meu site (gamespromo.com.br/r/…)</option><option value="direto" ${(modes[k] || (['amazon', 'mercadolivre'].includes(k) ? 'direto' : 'curto')) === 'direto' ? 'selected' : ''}>${k === 'mercadolivre' ? 'Curto do próprio ML (meli.la), recomendado' : 'Direto da loja'}</option></select>
    <div class="btns"><button class="btn" onclick="saveCreds()">Salvar</button></div></div>`).join('');
}
// API oficial do Mercado Livre: fotos sem depender da sessão do navegador nem do grupo de origem
async function mlApiCard() {
  const st = await api('mlapi').catch(() => ({}));
  const redirect = location.origin + location.pathname.replace(/\/$/, '') + '/api/mlapi/callback';
  const tag = st.connected ? (st.lastError ? '<span class="tag bad">erro</span>' : '<span class="tag ok">conectada</span>') : st.configured ? '<span class="tag warn">falta autorizar</span>' : '<span class="tag warn">não configurada</span>';
  return `<div class="card"><h2>Fotos do Mercado Livre pela API oficial ${tag}</h2>
    <p class="muted">Com isso o robô pega a foto de <b>qualquer</b> oferta do ML pelo código do produto, de qualquer grupo, mesmo com a sessão do navegador caída e o seu PC desligado. Você autoriza uma vez e ele renova sozinho.</p>
    <ol class="muted" style="padding-left:18px">
      <li>Entre em <a href="https://developers.mercadolivre.com.br/devcenter" target="_blank" rel="noopener">developers.mercadolivre.com.br → Minhas aplicações</a> com a sua conta e clique em <b>Criar aplicação</b>.</li>
      <li>Nome: Games Promo Robô. Em <b>URI de redirect</b> cole exatamente: <code>${esc(redirect)}</code></li>
      <li>Permissões: marque só <b>Leitura</b> (read) e <b>Acesso offline</b> (offline_access). Não precisa de notificações.</li>
      <li>Copie o <b>App ID</b> e a <b>Chave secreta</b> (Client Secret) para os campos abaixo, salve e clique em <b>Autorizar no Mercado Livre</b>.</li>
    </ol>
    <label>App ID (Client ID)</label><input id="mla-id" value="${esc(S.cfg.credentials.mlApi?.clientId || '')}" autocomplete="off">
    <label>Chave secreta (Client Secret)</label><input id="mla-secret" type="password" placeholder="${st.configured ? 'já salva (deixe vazio para manter)' : ''}" autocomplete="off">
    ${st.lastError ? `<p class="muted">Último erro: ${esc(st.lastError)}</p>` : ''}${st.lastOk ? `<p class="muted">Última foto pela API: ${ago(st.lastOk)}.</p>` : ''}
    <div class="btns"><button class="btn sec" onclick="mlApiSave('${esc(redirect)}')">Salvar</button>${st.configured ? `<a class="btn" href="api/mlapi/connect">${st.connected ? 'Autorizar de novo' : 'Autorizar no Mercado Livre'}</a>` : ''}</div></div>`;
}
async function mlApiSave(redirectUri) {
  await guard(async () => { await api('mlapi', { clientId: $('#mla-id').value.trim(), clientSecret: $('#mla-secret').value.trim(), redirectUri }); toast('Salvo ✔ Agora clique em Autorizar no Mercado Livre'); render(); });
}
async function saveCreds() {
  document.querySelectorAll('[data-k]').forEach((el) => { S.cfg.credentials[el.dataset.k][el.dataset.f] = el.value.trim(); });
  S.cfg.linkModes = S.cfg.linkModes || {}; document.querySelectorAll('[data-mode]').forEach((el) => { S.cfg.linkModes[el.dataset.mode] = el.value; });
  await saveCfg(); render();
}

// ---------- Templates (Imagem, Texto, Cupons, CTA, CTAs Manuais) ----------
const VARS = ['{produto}', '{loja}', '{preco}', '{preco_original}', '{desconto}', '{desconto_txt}', '{cupom}', '{parcelamento}', '{frete}', '{link}', '{cta}', '{categoria}'];
const CVARS = ['{loja}', '{codigo}', '{desconto}', '{desconto_maximo}', '{valor_minimo}', '{link}', '{descricao}'];
let tplTab = 'padrao';
async function pTemplates() {
  const tabs = [['padrao', 'Padrão'], ['imagem', 'Imagem'], ['texto', 'Texto'], ['cupons', 'Cupons'], ['cta', 'CTA'], ['ctas', 'CTAs Manuais']];
  const head = `<div class="tabs">${tabs.map(([k, l]) => `<button class="${tplTab === k ? 'on' : ''}" onclick="tplTab='${k}';editing=null;render()">${l}</button>`).join('')}</div>`;
  if (tplTab === 'padrao') return head + await tplPadrao();
  if (tplTab === 'imagem') return head + await tplImagem();
  if (tplTab === 'cta') return head + tplCta();
  if (tplTab === 'ctas') return head + await tplCtas();
  return head + await tplTexto(tplTab === 'cupons' ? 'cupom' : 'texto');
}
// Escolha do visual padrão: vale para Publicar (Feed) e para o Divulgador automático (opção "Padrão")
async function tplPadrao() {
  const im = S.cfg.images || {};
  const arts = await api('art/templates');
  const cur = im.mode === 'arte' ? im.template : 'foto';
  const card = (key, name, desc, img) => `<div class="card" style="margin:0;${cur === key ? 'outline:2px solid var(--accent)' : ''}">
    <h3 style="margin-top:0">${esc(name)} ${cur === key ? '<span class="tag ok">padrão</span>' : ''}</h3>
    ${img ? `<img src="${img}" loading="lazy" style="width:100%;border-radius:10px;border:1px solid var(--line)">` : `<div style="aspect-ratio:1;display:flex;align-items:center;justify-content:center;border:1px dashed var(--line);border-radius:10px;text-align:center;padding:16px" class="muted">Só a foto do produto, tirada da loja.<br>Sem arte por cima.</div>`}
    <p class="muted" style="min-height:38px">${desc}</p>
    <button class="btn ${cur === key ? 'ghost' : ''}" ${cur === key ? 'disabled' : ''} onclick="setDefaultLook('${key}')">${cur === key ? 'Em uso' : 'Usar como padrão'}</button></div>`;
  const desc = { cabecalho: 'Sua faixa no topo e a foto do produto em fundo branco.', noite: 'Fundo escuro, foto em cartão branco, nome e cupom.', ciano: 'Fundo ciano, foto em cartão branco, nome e cupom.', claro: 'Fundo claro, foto em cartão branco, nome e cupom.', produto: 'Fundo branco, foto, nome e cupom.' };
  return `<div class="card"><h2>Visual padrão das postagens</h2><p class="muted">O que você escolher aqui é usado em <b>Publicar</b> (Feed) e no <b>Divulgador automático</b> quando a imagem estiver em "Padrão". O preço não vai na imagem: ele já está no texto da mensagem. Nenhuma arte usa foto de outro grupo, só a foto da loja.</p></div>
   <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:14px">
    ${card('foto', 'Só a foto do produto', 'A foto da loja, limpa, como vem no site.', '')}
    ${arts.map((a) => card(a.key, a.name, desc[a.key] || '', `api/art/preview?template=${a.key}&format=whatsapp&t=${Date.now()}`)).join('')}</div>`;
}
async function setDefaultLook(key) {
  S.cfg.images = { ...(S.cfg.images || {}), mode: key === 'foto' ? 'foto' : 'arte', template: key === 'foto' ? (S.cfg.images?.template || 'noite') : key };
  await saveCfg('Visual padrão salvo ✔'); render();
}
async function tplImagem() {
  const im = S.cfg.images || {};
  const arts = await api('art/templates');
  const sel = editing?.art || im.template || 'noite';
  return `<div class="card"><h2>Imagem das postagens</h2>
    <label class="inline"><input type="checkbox" id="im-prev" ${im.linkPreview !== false ? 'checked' : ''}> Utilizar prévia de links (cartão com foto quando a oferta for só texto)</label>
    <label class="inline"><input type="checkbox" id="im-wm" ${im.watermark ? 'checked' : ''}> Marca d'água (símbolo do Games Promo nas artes)</label>
    <div class="row"><div><label>Imagem padrão das ofertas</label><select id="im-mode"><option value="foto" ${im.mode !== 'arte' ? 'selected' : ''}>Foto original do post</option><option value="arte" ${im.mode === 'arte' ? 'selected' : ''}>Arte (template abaixo)</option></select></div>
    <div><label>Template de arte padrão</label><select id="im-tpl">${arts.map((a) => `<option value="${a.key}" ${im.template === a.key ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></div></div>
    <div class="row"><div><label>Foto que vem do grupo de origem</label><select id="im-gp"><option value="nao_usar" ${im.groupPhoto !== 'usar' ? 'selected' : ''}>Não usar (usa a foto da loja)</option><option value="usar" ${im.groupPhoto === 'usar' ? 'selected' : ''}>Usar a foto do post</option></select></div>
      <div><label>Imagem dos posts de cupom (novo cupom, cupom esgotado, campanha)</label><select id="im-cgp"><option value="usar" ${im.couponGroupPhoto !== 'nao' ? 'selected' : ''}>Usar a arte oficial da loja (prévia do link), nunca a arte do outro grupo</option><option value="nao" ${im.couponGroupPhoto === 'nao' ? 'selected' : ''}>Não usar (arte própria com o código)</option></select></div></div>
    <div><label>Tamanho do produto na arte (template Foto + Cabeçalho)</label>
    <div class="grid" style="grid-template-columns:repeat(3,minmax(0,200px));gap:10px;margin:6px 0 10px">
     ${[['grande', 'Grande (atual)'], ['medio', 'Médio'], ['pequeno', 'Pequeno (mais margem)']].map(([k, n]) => { const cur = (im.productSize || 'grande') === k; return `<label style="cursor:pointer;border:2px solid ${cur ? 'var(--accent)' : 'var(--line)'};border-radius:10px;padding:6px;text-align:center"><img src="api/art/preview?template=cabecalho&format=whatsapp&size=${k}&t=${Date.now()}" style="width:100%;border-radius:6px"><div style="margin-top:4px"><input type="radio" name="im-size" value="${k}" ${cur ? 'checked' : ''}> ${n}</div></label>`; }).join('')}
    </div></div>
    <p class="muted">Grupos como o Desconto em Games colocam a faixa deles (logo e QR code dos grupos deles) em cima de cada foto. Por isso o padrão é <b>não</b> repassar essa foto: o robô usa a foto da própria loja.</p>
    <div class="btns"><button class="btn" onclick="saveImagens()">Salvar</button></div></div>
   <div class="card"><h2>Cabeçalho (faixa no topo de cada oferta)</h2>
    <p>Fica em cima da foto do produto no template <b>Foto + Cabeçalho</b> (fundo branco, foto centralizada sem esticar) e nas colagens das listas. Os cupons não usam. As faixas prontas já têm a sua logo e um QR code ${S.cfg.smartLink?.enabled ? 'do link inteligente dos grupos' : 'do seu site (ligue o Link inteligente para virar o link dos grupos)'}.</p>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px">
     ${[['padrao', 'Padrão (Noite Ciano)'], ['natal', 'Natal 🎄'], ['blackfriday', 'Black Friday']].concat(im.header ? [['custom', 'A sua (enviada)']] : []).map(([k, n]) => {
       const cur = (im.headerPreset || (im.header ? 'custom' : 'padrao')) === k;
       return `<div class="card" style="margin:0;${cur ? 'outline:2px solid var(--accent)' : ''}"><b>${n}</b> ${cur ? '<span class="tag ok">em uso</span>' : ''}
        <img src="api/art/header?preset=${k}&t=${Date.now()}" style="width:100%;border-radius:8px;border:1px solid var(--line);margin:8px 0">
        ${cur ? '' : `<button class="btn sm" onclick="setHeaderPreset('${k}')">Usar esta</button>`}</div>`; }).join('')}
    </div>
    <p class="muted" style="margin-top:10px">Quer uma arte sua (ex.: Natal feita no ChatGPT/Canva)? Tamanho <b>1080 × 270 px</b> (4:1), PNG ou JPG, com uns 40 px de margem. Ao enviar, ela passa a ser usada.</p>
    <div class="btns"><label class="btn sec" style="cursor:pointer">Enviar minha faixa<input type="file" accept="image/png,image/jpeg" style="display:none" onchange="uploadHeader(this)"></label>${im.header ? '<button class="btn ghost" onclick="resetHeader()">Apagar a minha faixa</button>' : ''}</div></div>
   <div class="row" style="grid-template-columns:260px 1fr;align-items:start"><div class="card"><h2>Templates de arte</h2><p class="muted">${arts.length} templates · cores Noite Ciano</p>
     <div class="list">${arts.map((a) => `<div class="item" onclick="editing={art:'${a.key}'};render()" style="${a.key === sel ? 'background:var(--accent2)' : ''}"><b>${esc(a.name)}</b><small>${a.key === im.template ? 'padrão' : ''}</small></div>`).join('')}</div></div>
    <div class="card"><h2>${esc(arts.find((a) => a.key === sel)?.name || '')}</h2><p class="muted">Prévia com a oferta mais recente do Feed que tem foto.</p>
     <div class="row" style="grid-template-columns:1fr 1fr;align-items:start"><div><h3>Instagram (vertical)</h3><img src="api/art/preview?template=${sel}&format=instagram&watermark=${im.watermark ? 1 : 0}&t=${Date.now()}" style="width:100%;border-radius:12px;border:1px solid var(--line)"></div>
     <div><h3>WhatsApp / Telegram</h3><img src="api/art/preview?template=${sel}&format=whatsapp&watermark=${im.watermark ? 1 : 0}&t=${Date.now()}" style="width:100%;border-radius:12px;border:1px solid var(--line)"></div></div></div></div>`;
}
async function saveImagens() { S.cfg.images = { ...(S.cfg.images || {}), linkPreview: $('#im-prev').checked, watermark: $('#im-wm').checked, mode: $('#im-mode').value, template: $('#im-tpl').value, groupPhoto: $('#im-gp').value, couponGroupPhoto: $('#im-cgp').value, productSize: document.querySelector('input[name=im-size]:checked')?.value || 'grande' }; await saveCfg(); render(); }
async function uploadHeader(inp) {
  const f = inp.files[0]; if (!f) return;
  const data = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });
  const im = new Image(); im.src = data; await im.decode().catch(() => {});
  await guard(async () => {
    await api('art/header', { imageBase64: data });
    S.cfg = await api('config');
    const ratio = im.width / im.height;
    toast(ratio < 3.2 || ratio > 5 ? `Cabeçalho salvo. Atenção: a imagem tem ${im.width}×${im.height}; o ideal é 1080×270 (4:1).` : 'Cabeçalho salvo ✔', ratio < 3.2 || ratio > 5);
    render();
  });
}
async function setHeaderPreset(p) { await guard(async () => { await api('art/header-preset', { preset: p }); S.cfg = await api('config'); toast('Cabeçalho trocado ✔'); render(); }); }
async function resetHeader() { await guard(async () => { await api('art/header', undefined, 'DELETE'); S.cfg = await api('config'); render(); }); }
async function tplTexto(kind) {
  S.tpls = await api('templates?kind=' + kind);
  const t = editing?.body !== undefined ? editing : S.tpls[0] || { name: 'Novo', body: '' };
  const vars = kind === 'cupom' ? CVARS : VARS;
  const help = kind === 'cupom'
    ? 'Use [se variavel]...[fim] para um trecho que só aparece quando a variável existe. Ex.: [se desconto_maximo]limitado a {desconto_maximo}[fim].'
    : 'Linha com variável vazia some sozinha (ex.: sem cupom, a linha do cupom não aparece). Também aceita [se variavel]...[fim]. {cta} segue a aba CTA.';
  return `<div class="row" style="grid-template-columns:260px 1fr;align-items:start"><div class="card"><h2>${kind === 'cupom' ? 'Templates de cupom' : 'Templates de texto'}</h2>
    <div class="list">${S.tpls.map((x, i) => `<div class="item" onclick="editing=S.tpls[${i}];render()"><b>${esc(x.name)}</b><small>${x.is_default ? 'padrão' : x.store ? store(x.store) : ''}</small></div>`).join('')}</div>
    <div class="btns"><button class="btn sec" onclick="editing={name:'Novo template',body:'',kind:'${kind}'};render()">+ Novo</button></div></div>
   <div class="card"><label>Nome</label><input type="text" id="t-name" value="${esc(t.name)}">
    <label>Texto</label><textarea id="t-body" style="min-height:240px" oninput="tplPrev('${kind}')">${esc(t.body)}</textarea>
    <p class="muted">Variáveis: ${vars.map((v) => `<code style="cursor:pointer" onclick="insertVar('${v}','${kind}')">${v}</code>`).join(' ')}. ${help}</p>
    <div class="row"><div><label>Só para a loja</label><select id="t-store"><option value="">Todas</option>${storeOpts().map(([k, l]) => `<option value="${k}" ${t.store === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div><div><label>&nbsp;</label><label class="inline"><input type="checkbox" id="t-def" ${t.is_default ? 'checked' : ''}> Template padrão</label></div></div>
    <div class="btns"><button class="btn" onclick="saveTpl(${t.id || 'null'},'${kind}')">Salvar</button><button class="btn ghost" onclick="navigator.clipboard.writeText($('#t-body').value);toast('Copiado')">Copiar template</button>${t.id ? `<button class="btn danger" onclick="delTpl(${t.id})">Excluir</button>` : ''}</div>
    <h3>Prévia</h3><pre id="t-prev"></pre></div></div>`;
}
function insertVar(v, kind) { const ta = $('#t-body'); const p = ta.selectionStart; ta.value = ta.value.slice(0, p) + v + ta.value.slice(p); ta.focus(); tplPrev(kind); }
function tplPrev(kind) {
  const el = $('#t-prev'); if (!el) return;
  const sample = kind === 'cupom'
    ? { loja: 'Mercado Livre', codigo: 'CASA50', desconto: 'R$ 50 OFF', desconto_maximo: '', valor_minimo: 'R$ 350', link: 'https://meli.la/abc', descricao: 'Válido para casa e decoração' }
    : { produto: 'Controle DualSense Branco PS5', loja: 'Mercado Livre', preco: 'R$ 379,90', preco_original: 'R$ 499,90', desconto: '24%', desconto_txt: '(-24%)', cupom: 'GAMER10', parcelamento: 'Em até 10x sem juros', frete: 'Frete grátis', link: 'https://www.gamespromo.com.br/r/Ab12Cd', cta: '🚨 *MENOR PREÇO JÁ VISTO!*', categoria: 'Games' };
  let b = $('#t-body').value.replace(/\[se (\w+)\]([\s\S]*?)\[fim\]/g, (m, v, inner) => (sample[v] ? inner : ''));
  el.textContent = b.split('\n').filter((l) => { const u = [...l.matchAll(/\{(\w+)\}/g)].map((m) => m[1]); return !(u.length && u.every((v) => !sample[v])); }).map((l) => l.replace(/\{(\w+)\}/g, (m, k) => sample[k] ?? m)).join('\n');
}
async function saveTpl(id, kind) { await guard(async () => { S.tpls = await api('templates', { id, kind, name: $('#t-name').value, body: $('#t-body').value, store: $('#t-store').value, is_default: $('#t-def').checked }); editing = null; toast('Salvo ✔'); render(); }); }
async function delTpl(id) { if (!confirm('Excluir template?')) return; await guard(async () => { await api('templates/' + id, undefined, 'DELETE'); editing = null; render(); }); }
function tplCta() {
  const c = S.cfg.cta || {};
  return `<div class="card"><h2>Chamadas ({cta})</h2><p class="muted">A chamada é a primeira linha da oferta, tipo "🚨 MENOR PREÇO JÁ VISTO!".</p>
   <label>Fonte das chamadas</label><select id="cta-src">
    <option value="selo" ${c.source === 'selo' ? 'selected' : ''}>Pelo selo de preço (Imperdível, Excelente, Bom preço)</option>
    <option value="manual" ${c.source === 'manual' ? 'selected' : ''}>Manuais (frases da aba CTAs Manuais)</option>
    <option value="manual_selo" ${!c.source || c.source === 'manual_selo' ? 'selected' : ''}>Manuais, com o selo como reserva</option></select>
   <label class="inline"><input type="checkbox" id="cta-up" ${c.upper ? 'checked' : ''}> Chamada em CAIXA ALTA</label>
   <label>Chamada padrão quando não houver selo nem frase manual</label><input type="text" id="cta-def" value="${esc(S.cfg.profile.defaultCta || '')}" placeholder="Ex.: 🎮 Achado gamer do dia">
   <p class="muted">Chamadas geradas por IA (como no Afilimais) ficam para depois; por enquanto use as frases manuais.</p>
   <div class="btns"><button class="btn" onclick="saveCta()">Salvar</button></div></div>`;
}
async function saveCta() { S.cfg.cta = { source: $('#cta-src').value, upper: $('#cta-up').checked }; S.cfg.profile.defaultCta = $('#cta-def').value; await saveCfg(); }
async function tplCtas() {
  const d = await api('ctas');
  return `<div class="card"><h2>Listas de CTAs</h2><div class="row" style="grid-template-columns:1fr auto"><input type="text" id="cl-name" placeholder="Nome da lista (ex.: Urgência)"><button class="btn sec" onclick="addCtaList()">Criar lista</button></div>
    <div class="chips" style="margin-top:10px">${d.lists.map((l) => `<span class="chip">${esc(l.name)} <a href="#" onclick="delCtaList(${l.id});return false">✕</a></span>`).join('') || '<span class="muted">Nenhuma lista ainda.</span>'}</div></div>
   <div class="card"><h2>Cadastrar CTAs</h2><p class="muted">Uma frase por linha. Cole várias de uma vez para importar.</p>
    <div class="row"><select id="ct-list"><option value="">Sem lista</option>${d.lists.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select><select id="ct-store"><option value="">Todas as lojas</option>${storeOpts().map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
    <textarea id="ct-text" placeholder="🔥 CORRE QUE ACABA!\n⚡ PREÇO DE BLACK FRIDAY\n🎮 ACHADO GAMER DO DIA" style="margin-top:8px"></textarea>
    <div class="btns"><button class="btn" onclick="addCtas()">Cadastrar</button></div></div>
   <div class="card"><h2>CTAs (${d.ctas.length})</h2>${d.ctas.length ? `<table><tr><th>Texto</th><th>Lista</th><th>Loja</th><th></th></tr>${d.ctas.map((c) => `<tr><td>${esc(c.text)}</td><td>${esc(c.list || '')}</td><td>${esc(c.store ? store(c.store) : 'Todas')}</td><td><button class="btn ghost sm" onclick="delCta(${c.id})">✕</button></td></tr>`).join('')}</table>` : '<p class="muted">Nenhum CTA cadastrado.</p>'}</div>`;
}
async function addCtaList() { await guard(async () => { await api('cta-lists', { name: $('#cl-name').value }); render(); }); }
async function delCtaList(id) { if (!confirm('Excluir a lista e as frases dela?')) return; await api('cta-lists/' + id, undefined, 'DELETE'); render(); }
async function addCtas() { await guard(async () => { const r = await api('ctas', { listId: $('#ct-list').value || null, store: $('#ct-store').value || null, text: $('#ct-text').value }); toast(`${r.added} CTAs cadastrados`); render(); }); }
async function delCta(id) { await api('ctas/' + id, undefined, 'DELETE'); render(); }

// ---------- Configurações ----------
let cfgTab = 'site';
function pConfig() {
  const tabs = [['site', 'Meu Site'], ['tema', 'Tema'], ['redes', 'Redes Sociais'], ['encurtador', 'Encurtador Próprio'], ['wordpress', 'WordPress'], ['prefs', 'Preferências'], ['ia', '🤖 Assistente de IA'], ['seguranca', 'Segurança']];
  const head = `<div class="tabs">${tabs.map(([k, l]) => `<button class="${cfgTab === k ? 'on' : ''}" onclick="cfgTab='${k}';render()">${l}</button>`).join('')}</div>`;
  const v = S.cfg.vitrine || {}; const p = S.cfg.profile; const w = S.cfg.wordpress || {}; const s = S.cfg.sending; const al = S.cfg.alerts || {};
  const url = location.origin + '/vitrine/';
  const body = {
    site: `<div class="card"><h2>Meu Site (vitrine de ofertas)</h2><p class="muted">Página pública com as ofertas que você publicou, cupons e lojas, como o "Meu Site" do Afilimais. Endereço: <a href="${url}" target="_blank">${url}</a></p>
      <label class="inline"><input type="checkbox" id="v-on" ${v.enabled !== false ? 'checked' : ''}> Vitrine ligada</label>
      <div class="row"><div><label>Título do site</label><input type="text" id="v-title" value="${esc(v.title)}"></div><div><label>Tema</label><select id="v-theme"><option value="escuro" ${v.theme !== 'claro' ? 'selected' : ''}>Escuro</option><option value="claro" ${v.theme === 'claro' ? 'selected' : ''}>Claro</option></select></div></div>
      <label>Descrição (aparece quando o link é compartilhado)</label><input type="text" id="v-desc" value="${esc(v.description)}">
      <label class="inline"><input type="checkbox" id="v-cats" ${v.showCategories !== false ? 'checked' : ''}> Mostrar categorias</label>
      <h3>Rastreamento</h3><p class="muted">Só carrega depois que o visitante aceita o aviso de cookies (LGPD).</p>
      <div class="row"><div><label>Meta Pixel ID</label><input type="text" id="v-pixel" value="${esc(v.metaPixel)}"></div><div><label>Google Tag (G-...)</label><input type="text" id="v-gtag" value="${esc(v.gtag)}"></div></div></div>`,
    tema: `<div class="card"><h2>Tema da vitrine</h2><div class="row"><div><label>Cor primária</label><input type="text" id="v-c1" value="${esc(v.colors?.primary || '#22D3EE')}"></div><div><label>Cor secundária</label><input type="text" id="v-c2" value="${esc(v.colors?.secondary || '#0B1220')}"></div></div>
      <p class="muted">Padrão da marca: ciano #22D3EE e azul-noite #0B1220.</p></div>`,
    redes: `<div class="card"><h2>Redes sociais (rodapé da vitrine)</h2><div class="row">${['instagram', 'facebook', 'whatsapp', 'telegram', 'youtube', 'x', 'twitch'].map((k) => `<div><label>${k[0].toUpperCase() + k.slice(1)}</label><input type="url" id="v-s-${k}" value="${esc(v.social?.[k] || '')}"></div>`).join('')}</div>
      <h3>Para trocar nas ofertas espelhadas</h3><div class="row"><div><label>Seu @ do Instagram</label><input type="text" id="p-insta" value="${esc(p.instagram)}"></div><div><label>Seu site</label><input type="text" id="p-site" value="${esc(p.site)}"></div></div></div>`,
    encurtador: `<div class="card"><h2>Encurtador próprio</h2><label>Endereço base dos links curtos</label><input type="url" id="s-short" value="${esc(p.shortBase)}" placeholder="https://www.gamespromo.com.br/r">
      <p class="muted">Cada oferta vira algo como gamespromo.com.br/r/Ab12Cd, com contagem de cliques (veja em Links e cliques). Já está funcionando no seu domínio, sem precisar mexer em DNS. Em Programas de Afiliado você escolhe, por loja, se o link sai curto ou direto.</p>
      <p class="muted">Quer um domínio curto só para isso (como o desconto.games deles)? Compre um domínio, aponte para o IP da VPS e eu configuro.</p></div>`,
    wordpress: `<div class="card"><h2>Ofertas do dia no site (/ofertas)</h2>
      <p class="muted">Automático: o robô escolhe as melhores ofertas de cada loja (selo de preço e maior desconto) e publica no site, espalhadas entre o horário de início e fim. Só entram ofertas completas: foto da loja, preço, descrição e o seu link de afiliado.</p>
      <label class="inline"><input type="checkbox" id="sd-on" ${(S.cfg.siteDaily?.enabled ?? true) ? 'checked' : ''}> Ligado</label>
      <div class="row">${[['amazon', 'Amazon'], ['mercadolivre', 'Mercado Livre'], ['shopee', 'Shopee']].map(([k, n]) => `<div><label>${n} por dia</label><input type="number" min="0" max="50" id="sd-${k}" value="${S.cfg.siteDaily?.perStore?.[k] ?? 5}"></div>`).join('')}</div>
      <div class="row"><div><label>Horários (Brasília), separados por vírgula</label><input type="text" id="sd-slots" value="${esc((S.cfg.siteDaily?.slots || [12, 19]).join(', '))}" placeholder="12, 19"></div><div><label>Desconto mínimo (%)</label><input type="number" min="0" max="90" id="sd-disc" value="${S.cfg.siteDaily?.minDiscount ?? 0}"></div></div>
      <div id="sd-status" class="muted">Carregando…</div>
      <p class="muted">Só vão para o site ofertas que <b>já foram publicadas no grupo</b> (pelo Feed, pelo divulgador automático ou pelo espelhamento).</p>
      <div id="sd-strays"></div>
      <div class="btns"><button class="btn sec" onclick="siteDailyRun(this)">Publicar o que falta do horário agora</button></div></div>
     <div class="card"><h2>Publicar no WordPress</h2><label class="inline"><input type="checkbox" id="w-on" ${w.enabled ? 'checked' : ''}> Ligado</label>
      <div class="row"><div><label>Endereço do site</label><input type="url" id="w-url" value="${esc(w.url)}"></div><div><label>Usuário</label><input type="text" id="w-user" value="${esc(w.user)}" placeholder="gp-editor"></div></div>
      <label>Senha de aplicativo</label><input type="password" id="w-pass" value="${esc(w.appPassword)}" autocomplete="off"><p class="muted">WordPress → Usuários → Perfil → Senhas de aplicativo → nome "robo".</p>
      <div class="row"><div><label>As ofertas entram</label><select id="w-status"><option value="publish" ${w.status !== 'draft' ? 'selected' : ''}>Publicadas</option><option value="draft" ${w.status === 'draft' ? 'selected' : ''}>Como rascunho</option></select></div></div>
      <label class="inline"><input type="checkbox" id="w-auto" ${w.auto ? 'checked' : ''}> Além das ofertas do dia, mandar para o site toda oferta publicada nos grupos</label>
      <p class="muted">Com o WordPress ligado, a página /vitrine do robô manda o visitante para /ofertas do site, e a vitrine já fica fora do Google. Os campos do tema (link, preço, preço antigo, parcelamento, cupom e "menor preço") já são preenchidos sozinhos.</p>
      <label>Campos extras do tema (avançado, opcional)</label><textarea id="w-meta" style="font-family:monospace">${esc(w.metaMap)}</textarea></div>`,
    prefs: `<div class="card"><h2>Alertas no WhatsApp</h2><label>Seu número pessoal (com DDI e DDD)</label><input type="text" id="al-phone" value="${esc(al.phone)}" placeholder="5562999999999">
      <label class="inline"><input type="checkbox" id="al-ml" ${al.mlSession !== false ? 'checked' : ''}> Sessão do Mercado Livre expirou</label>
      <label class="inline"><input type="checkbox" id="al-q" ${al.queueFailures !== false ? 'checked' : ''}> Envio falhou 3 vezes</label>
      <p class="muted">No máximo um alerta de cada tipo a cada 6 horas. Se o próprio número do robô desconectar, o alerta não tem como sair; nesse caso o aviso aparece no painel.</p></div>
      <div class="card"><h2>Ritmo de envio</h2><div class="row"><div><label>Espera mínima entre mensagens (s)</label><input type="number" id="s-min" value="${s.minDelaySec}"></div><div><label>Espera máxima (s)</label><input type="number" id="s-max" value="${s.maxDelaySec}"></div></div></div>`,
    seguranca: `<div class="card"><h2>Senha do painel</h2><label>Senha atual</label><input type="password" id="pw-cur" autocomplete="current-password"><label>Senha nova (mín. 10 caracteres)</label><input type="password" id="pw-new" autocomplete="new-password">
      <div class="btns"><button class="btn" onclick="changePw()">Trocar senha</button></div><p class="muted">Depois de trocar, você precisa entrar de novo.</p></div>`,
    ia: `<div class="card"><h2>Assistente de IA (Claude e Muse)</h2>
      <p>Use o robô conversando com a sua IA, inclusive no celular. Exemplos: <i>"converte esse link e posta no Games Promo #1"</i>, <i>"quais as ofertas de PS5 no Feed das últimas 6 horas?"</i>, <i>"publica as 3 primeiras na fila"</i>, <i>"quantos cliques tive essa semana e qual grupo rendeu mais?"</i>.</p>
      <label>Endereço do conector (é a sua chave: não compartilhe)</label>
      <div class="row" style="grid-template-columns:1fr auto auto"><input type="text" id="mcp-url" readonly value="carregando…"><button class="btn sec" onclick="navigator.clipboard.writeText($('#mcp-url').value);toast('Copiado')">Copiar</button><button class="btn ghost" onclick="mcpRotate()">Gerar outro</button></div>
      </div><div class="card"><h2>IA do robô (para o Feed Espelhamento)</h2><p class="muted">É a IA que filtra os posts dos grupos de origem com as regras que você ensina. Cole a chave de API de um destes serviços.</p>
      <div class="row"><div><label>Serviço</label><select id="ai-prov">${[['meta', 'Muse (Meta) – dev.meta.ai'], ['openai', 'ChatGPT (OpenAI)'], ['anthropic', 'Claude (Anthropic)']].map(([k, l]) => `<option value="${k}" ${(S.cfg.ai?.provider || 'meta') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div><label>Modelo (deixe vazio para o padrão)</label><input type="text" id="ai-model" value="${esc(S.cfg.ai?.model || '')}" placeholder="muse-spark-1.1 / gpt-4o-mini / claude-haiku-5-5"></div></div>
      <label>Chave da API</label><input type="password" id="ai-key" autocomplete="off" value="${S.cfg.ai?.apiKey ? '__mantido__' : ''}" placeholder="cole a chave aqui">
      <label class="inline"><input type="checkbox" id="ai-on" ${S.cfg.ai?.enabled !== false ? 'checked' : ''}> Ligada</label>
      <div class="btns"><button class="btn" onclick="saveAiCfg()">Salvar IA</button></div></div>
      <div class="card"><h2>Usar o robô de dentro do Claude / Muse</h2>
      <h3>No Claude</h3><ol><li>claude.ai → <b>Configurações → Conectores → Adicionar conector personalizado</b>.</li><li>Nome: <b>Games Promo</b>. URL: cole o endereço acima. Salve.</li><li>Numa conversa, ative o conector no menu de ferramentas (ícone ⚙/+) e peça o que quiser. No app do celular funciona igual.</li></ol>
      <h3>No Muse</h3><ol><li>Mande para o Muse: <i>conecte no games promo pelo mcp</i> e o endereço acima (ou adicione em Conectores/MCP nas configurações dele, se aparecer).</li></ol>
      <p class="muted">Antes de postar, a IA sempre mostra o texto convertido e pede sua confirmação. Se a chave vazar, clique em <b>Gerar outro</b>: o endereço antigo para de funcionar na hora e você cola o novo no Claude/Muse.</p></div>`,
  }[cfgTab];
  if (cfgTab === 'wordpress') setTimeout(() => { siteDailyStatusLoad(); siteStraysLoad(); }, 50);
  if (cfgTab === 'ia') setTimeout(async () => { try { $('#mcp-url').value = (await api('mcp')).url; } catch (e) { $('#mcp-url').value = 'erro: ' + e.message; } }, 30);
  return head + body + (!['seguranca', 'ia'].includes(cfgTab) ? '<div class="btns"><button class="btn" onclick="saveConfigTab()">Salvar</button></div>' : '');
}
async function saveAiCfg() { S.cfg.ai = { provider: $('#ai-prov').value, model: $('#ai-model').value.trim(), apiKey: $('#ai-key').value.trim(), enabled: $('#ai-on').checked }; await saveCfg('IA salva ✔'); render(); }
async function mcpRotate() { if (!confirm('Gerar um endereço novo? O antigo para de funcionar e você precisa colar o novo no Claude/Muse.')) return; $('#mcp-url').value = (await api('mcp/rotate', {})).url; toast('Novo endereço gerado'); }
async function saveConfigTab() {
  const v = S.cfg.vitrine = { ...(S.cfg.vitrine || {}) };
  const val = (id) => $(id)?.value?.trim();
  if (cfgTab === 'site') Object.assign(v, { enabled: $('#v-on').checked, title: val('#v-title'), theme: val('#v-theme'), description: val('#v-desc'), showCategories: $('#v-cats').checked, metaPixel: val('#v-pixel'), gtag: val('#v-gtag') });
  if (cfgTab === 'tema') v.colors = { primary: val('#v-c1'), secondary: val('#v-c2') };
  if (cfgTab === 'redes') { v.social = Object.fromEntries(['instagram', 'facebook', 'whatsapp', 'telegram', 'youtube', 'x', 'twitch'].map((k) => [k, val('#v-s-' + k)])); Object.assign(S.cfg.profile, { instagram: val('#p-insta'), site: val('#p-site') }); }
  if (cfgTab === 'encurtador') S.cfg.profile.shortBase = (val('#s-short') || '').replace(/\/$/, '');
  if (cfgTab === 'wordpress') S.cfg.wordpress = { enabled: $('#w-on').checked, url: val('#w-url'), user: val('#w-user'), appPassword: val('#w-pass'), status: val('#w-status'), metaMap: $('#w-meta').value, auto: $('#w-auto').checked };
    const sd = S.cfg.siteDaily || {};
    S.cfg.siteDaily = { ...sd, enabled: $('#sd-on').checked, slots: ($('#sd-slots').value.match(/\d{1,2}/g) || ['12', '19']).map(Number).filter((h) => h >= 0 && h < 24), minDiscount: Number($('#sd-disc').value) || 0, perStore: { amazon: Number($('#sd-amazon').value) || 0, mercadolivre: Number($('#sd-mercadolivre').value) || 0, shopee: Number($('#sd-shopee').value) || 0 } };
  if (cfgTab === 'prefs') { S.cfg.alerts = { phone: val('#al-phone'), mlSession: $('#al-ml').checked, queueFailures: $('#al-q').checked }; Object.assign(S.cfg.sending, { minDelaySec: Number(val('#s-min')), maxDelaySec: Number(val('#s-max')) }); }
  await saveCfg();
}
async function changePw() { await guard(async () => { await api('security/password', { current: $('#pw-cur').value, next: $('#pw-new').value }); toast('Senha trocada. Entre de novo.'); setTimeout(() => location.reload(), 1500); }); }

// ---------- Ferramentas ----------
async function pFerramentas() {
  const log = await api('log');
  const ext = await api('ext-status');
  const promo = await api('promo-lines').catch(() => ({ items: [], phrases: [] }));
  const on = ext.lastSeen && Date.now() - ext.lastSeen < 3 * 60000;
  return `<div class="card"><h2>Divulgação dos grupos de origem (tirada das mensagens)</h2>
    <p class="muted">O robô tira das ofertas o que é propaganda do grupo de onde veio: "Marque #LowGames nas redes", "Siga nosso Instagram", "Entre no nosso grupo", hashtags e @perfis soltos, e as frases que o mesmo grupo repete em várias mensagens (assinatura). Avisos da oferta (frete, cupom, PIX, prazo de entrega, estoque) nunca saem.</p>
    ${promo.items.length ? `<p class="muted"><b>Assinaturas aprendidas (saem das mensagens):</b><br>${promo.items.slice(0, 12).map((x) => '• ' + esc(x.line.slice(0, 90)) + ` <span class="muted">(${x.n}x)</span>`).join('<br>')}</p>` : ''}
    <label>Outras frases para tirar sempre (uma por linha)</label>
    <textarea id="strip-phrases" rows="3" placeholder="Ex.: Rede Low Games">${esc((promo.phrases || []).join('\n'))}</textarea>
    <div class="btns"><button class="btn sec" onclick="saveStripPhrases()">Salvar</button></div></div>
  `+`<div class="card"><h2>Extensão do Chrome ${on ? '<span class="tag ok">ligada</span>' : '<span class="tag warn">' + (ext.lastSeen ? 'sem sinal desde ' + ago(ext.lastSeen) : 'não instalada') + '</span>'}</h2>
    <p><b>Capturar oferta:</b> numa página de produto da Amazon, Mercado Livre ou Shopee, abra a extensão e clique em <b>Capturar esta página</b> (ou cole um link). Ela lê título, preço, preço antigo e foto; você confere, põe um cupom se quiser e clica em <b>Enviar para o Feed</b>. O robô gera o seu link de afiliado e a oferta fica pronta para publicar.</p>
    <p><b>Link travado, um clique:</b> abra a extensão, clique em <b>Resolver</b> no link travado (ou use o botão <b>↗ Abrir link do grupo</b> no Feed, ou clique no link no WhatsApp Web). Quando a aba chegar na loja, a extensão manda o link e a foto para o robô na hora e a oferta fica pronta no Feed; com o Divulgador ligado, já sai publicada.</p>
    <p class="muted">Opções na extensão: resolver sozinha em janela minimizada enquanto o Chrome está aberto, e manter a sessão do Mercado Livre e da Amazon atualizada no robô (dispensa colar cookie à mão; desligado até você ligar).</p>
    <p class="muted">${ext.pending} oferta(s) esperando a extensão agora. Funciona enquanto o Chrome deste computador estiver aberto.
     Ofertas travadas esperam por até <input type="number" min="1" max="72" value="${ext.hours}" style="width:64px;display:inline-block" onchange="S.cfg.extQueueHours=Number(this.value)||12;saveCfg('Salvo ✔')"> horas (depois disso a promoção provavelmente já acabou).</p>
    <p class="muted">Memória de links: ${ext.memory} link(s) travado(s) já resolvido(s); quando outro grupo repostar o mesmo link, a oferta fica pronta na hora, sem o seu PC.${ext.blocked.length ? ` Sites bloqueando o robô agora (o robô espera antes de tentar de novo): ${ext.blocked.map((b) => esc(b.host)).join(', ')}.` : ''}</p>
    <ol class="muted" style="padding-left:18px"><li>Baixe o arquivo abaixo e descompacte (vira a pasta <b>robo-ofertas-extensao</b>).</li><li>No Chrome, abra <b>chrome://extensions</b> e ligue o <b>Modo do desenvolvedor</b> (canto de cima, à direita).</li><li>Clique em <b>Carregar sem compactação</b> e escolha a pasta.</li><li>Pronto: o ícone mostra quantas ofertas estão na fila; clique nele para rodar na hora.</li></ol>
    <div class="btns"><a class="btn" href="api/ext-download">Baixar extensão 4.3 (já configurada)</a></div>
    <p class="muted">Já tinha uma versão anterior? Baixe de novo, substitua a pasta e clique em ↻ (recarregar) em chrome://extensions.</p>
    <p class="muted">O arquivo traz a chave da extensão para falar com o seu robô: não compartilhe.</p></div>
   <div class="card"><h2>Fotos do Mercado Livre pelo servidor ${!ext.mlSession ? '<span class="tag warn">sem sessão</span>' : ext.mlPhoto.lastOk && ext.mlPhoto.lastOk >= ext.mlPhoto.lastFail ? '<span class="tag ok">funcionando</span>' : ext.mlPhoto.lastFail ? '<span class="tag bad">parou</span>' : '<span class="tag info">aguardando</span>'}</h2>
    <p class="muted">O servidor abre a página do produto com a sessão da sua conta do ML (o cookie em Programas de Afiliado) e pega a foto, mesmo com o seu PC desligado. A cada 5 minutos ele completa as ofertas do ML sem foto. Se o ML parar de aceitar a sessão, você recebe um aviso no WhatsApp ${ext.alertPhone ? '' : '<b>(cadastre o seu número em Configurações → Preferências para receber)</b>'}.</p>
    ${ext.mlPhoto.lastOk ? `<p class="muted">Última foto: ${ago(ext.mlPhoto.lastOk)}.</p>` : ''}${ext.mlPhoto.lastFail && ext.mlPhoto.lastFail > ext.mlPhoto.lastOk ? `<p class="muted">Último erro (${ago(ext.mlPhoto.lastFail)}): ${esc(ext.mlPhoto.lastError)}</p>` : ''}</div>
   <div class="card"><h2>Converter links</h2><textarea id="cv" placeholder="Cole um ou vários links"></textarea><div class="btns"><button class="btn" onclick="convert()">Converter</button></div><div id="cv-res"></div></div>
   <div class="card"><h2>Registro de eventos</h2>${log.length ? `<table>${log.map((l) => `<tr><td>${dt(l.at)}</td><td>${esc(l.kind)}</td><td>${esc(l.message)}</td></tr>`).join('')}</table>` : '<p class="muted">Nada registrado.</p>'}</div>`;
}
async function convert() {
  $('#cv-res').innerHTML = '<p class="muted">Convertendo…</p>';
  const r = await api('convert', { urls: $('#cv').value });
  $('#cv-res').innerHTML = r.map((x) => `<div style="padding:6px 0;border-bottom:1px solid var(--line)"><div class="muted">${esc(x.original)}</div>${x.error ? `<span class="tag bad">${esc(x.error)}</span>` : x.url ? `<span class="tag ok">${esc(store(x.store))}</span> <b>${esc(x.url)}</b>` : `<span class="tag warn">loja não suportada (${esc(x.finalUrl)})</span>`}</div>`).join('');
}

// ---------- Roteador ----------
// ---------- Publicação manual: cola a mensagem de outro grupo, converte os links e envia ----------
let mpState = { mode: 'auto', imageData: '' };
function manualPost() {
  mpState = { mode: 'auto', imageData: '' };
  openModal(`<h2>✍ Publicação manual</h2>
    <p class="muted">Cole a mensagem com um ou vários links (de outro grupo, de um amigo, do site da loja). O robô troca todos os links pelos seus e envia para o seu grupo.</p>
    <label>Mensagem</label><textarea id="mp-text" rows="9" style="width:100%" placeholder="Cole aqui o texto com os links…"></textarea>
    <label>Imagem</label>
    <div style="display:flex;gap:16px;flex-wrap:wrap;margin:6px 0 10px">
      <label class="inline"><input type="radio" name="mp-mode" value="auto" checked onchange="mpMode(this.value)"> Automática (foto do produto, no seu modelo)</label>
      <label class="inline"><input type="radio" name="mp-mode" value="upload" onchange="mpMode(this.value)"> Usar uma imagem minha</label>
      <label class="inline"><input type="radio" name="mp-mode" value="none" onchange="mpMode(this.value)"> Sem imagem</label>
    </div>
    <div id="mp-up" style="display:none;margin-bottom:10px"><input type="file" accept="image/*" onchange="mpFile(this)"><div id="mp-thumb" style="margin-top:8px"></div></div>
    <label class="inline" id="mp-nophoto-wrap"><input type="checkbox" id="mp-nophoto"> Se não achar a foto do produto, enviar mesmo assim (com a prévia do link)</label>
    <label style="margin-top:10px">Enviar para</label>${groupPicker('mp-groups', [], { onlyAdmin: true })}
    <div class="btns"><button class="btn sec" onclick="mpPreview()">Converter e ver prévia</button></div>
    <div id="mp-prev"></div>`);
}
function mpMode(v) { mpState.mode = v; $('#mp-up').style.display = v === 'upload' ? '' : 'none'; $('#mp-nophoto-wrap').style.display = v === 'auto' ? '' : 'none'; }
function mpFile(inp) {
  const f = inp.files?.[0];
  if (!f) return;
  if (f.size > 4 * 1024 * 1024) return toast('Imagem grande demais (até 4 MB)', true);
  const rd = new FileReader();
  rd.onload = () => { mpState.imageData = rd.result; $('#mp-thumb').innerHTML = `<img src="${rd.result}" style="max-width:220px;max-height:220px;border-radius:10px;border:1px solid var(--line)">`; };
  rd.readAsDataURL(f);
}
async function mpPreview() {
  const text = $('#mp-text').value.trim();
  if (!text) return toast('Cole a mensagem', true);
  $('#mp-prev').innerHTML = '<p class="muted">Convertendo os links…</p>';
  await guard(async () => {
    const r = await api('manual-post/preview', { text });
    const locked = (r.locked || []).map((u) => `<div class="pp-link"><span class="tag warn">🔒 travado</span><span class="u">${esc(u.replace(/^https?:\/\//, ''))}</span><button class="btn" onclick="postResolve(this,'${esc(u)}').then(()=>setTimeout(mpPreview,2500))">🔓 Resolver</button></div>`).join('');
    $('#mp-prev').innerHTML = r.ok
      ? `<h3>Como vai sair (dá para editar)</h3><textarea id="mp-final" rows="10" style="width:100%">${esc(r.text)}</textarea>
         <p class="muted">${r.links.length} link(s) convertido(s): ${r.links.map((l) => esc(store(l.store))).join(', ') || '—'}</p>
         <div class="btns"><button class="btn" onclick="mpSend(this)">Enviar para o grupo</button></div>`
      : `<div class="pp-reason">${esc(r.reason || 'não deu para converter')}</div>${locked ? `<div class="pp-locked"><div class="hint">Resolva os links travados e clique em "Converter" de novo:</div>${locked}</div>` : ''}`;
  });
}
async function mpSend(btn) {
  const targets = pickedGroups('mp-groups');
  if (!targets.length) return toast('Escolha o grupo', true);
  if (mpState.mode === 'upload' && !mpState.imageData) return toast('Escolha a imagem', true);
  btn.disabled = true; btn.textContent = 'Enviando…';
  await guard(async () => {
    const r = await api('manual-post/send', { text: $('#mp-text').value, finalText: $('#mp-final').value, mode: mpState.mode, imageData: mpState.imageData, targets, allowNoPhoto: $('#mp-nophoto')?.checked });
    closeModal();
    toast(`Enviado para ${r.sent} grupo(s) ${r.photo ? 'com imagem' : 'sem imagem'} ✔`);
  });
  btn.disabled = false; btn.textContent = 'Enviar para o grupo';
}

// ---------- Postagens: o que veio dos grupos de origem e se foi ou não para o seu grupo ----------
let postsQ = { hours: 24, status: '', source: '', q: '' };
const POST_ST = { enviada: ['enviada', 'ok', '✔'], aguardando: ['aguardando', 'warn', '⏳'], liberada: ['liberada', 'info', '→'], ignorada: ['não foi', '', '✕'], erro: ['erro', 'bad', '!'] };
function postsApply() {
  postsQ = { hours: $('#pq-h').value, status: postsQ.status, source: $('#pq-src').value, q: $('#pq-q').value.trim() };
  render();
}
function postsStatus(st) { postsQ.status = st; render(); }
// Aviso quando filtros salvos estão escondendo ofertas (preço, categoria, loja, desconto, selo)
function feedFilterNote() {
  const q = feedQuery;
  const on = [];
  if (q.minPrice) on.push(`preço a partir de R$ ${q.minPrice}`);
  if (q.maxPrice) on.push(`preço até R$ ${q.maxPrice}`);
  if (q.category) on.push(`${q.category.split(',').length} categoria(s)`);
  if (q.store) on.push(`loja: ${q.store.split(',').map(store).join(', ')}`);
  if (q.minDiscount) on.push(`desconto ${q.minDiscount}%+`);
  if (q.badge) on.push('selo');
  if (q.q) on.push(`busca "${q.q}"`);
  return on.length ? `<div class="card" style="padding:10px 14px;border-color:var(--warn)"><b>Filtros ligados:</b> ${esc(on.join(' · '))}. <span class="muted">Ofertas fora deles (inclusive as que precisam de link) não aparecem.</span> <button class="btn sm" onclick="clearFeedFilters()">Limpar filtros</button></div>` : '';
}
function clearFeedFilters() {
  feedQuery = { origin: feedQuery.origin || '', hours: feedQuery.hours || 24, status: 'todas_afiliaveis', sort: feedQuery.sort || 'recentes' };
  try { localStorage.setItem('feedQuery', JSON.stringify(feedQuery)); } catch {}
  render();
}
let postsOpen = new Set();
// ---------------- Feed Espelhamento: cada post do grupo de origem + IA que você ensina ----------------
let feQ = { hours: 24, source: '', q: '' };
async function pFeedEsp() {
  const qs = new URLSearchParams(Object.entries({ ...feQ, limit: 80 }).filter(([, v]) => v !== '' && v != null)).toString();
  const [d, ai] = await Promise.all([api(`posts?${qs}`), api('ai/rules')]);
  S.feRows = d.rows || [];
  S.groupNames = { ...(S.groupNames || {}), ...(d.names || {}) };
  const gname = (j) => (j === '*' ? 'Todos os grupos' : S.groupNames[j] || j);
  const sources = (d.bySource || []).map((b) => b.source).filter(Boolean);
  const aiGroups = new Set(S.cfg.aiGroups || []);
  const stTag = { enviada: ['enviada', 'ok'], ignorada: ['ignorada', ''], aguardando: ['aguardando', 'warn'], erro: ['erro', 'bad'] };
  return `<div class="page-head"><h1>🧠 Feed Espelhamento</h1><p class="muted">Cada mensagem que chegou dos grupos de origem, completa (imagem e texto originais). Clique em <b>💬 Falar com a IA</b> e diga o que manter, o que tirar e quando usar a imagem do grupo. As regras salvas valem nos próximos posts.</p></div>
  ${ai.configured ? '' : `<div class="card" style="border-color:var(--warn)"><b>Falta a chave da IA.</b> Vá em <a href="#config" onclick="cfgTab='ia'">Configurações → 🤖 Assistente de IA</a> e cole a chave do Muse, do ChatGPT ou do Claude.</div>`}
  <div class="row" style="grid-template-columns:1fr 1fr;align-items:start">
   <div class="card"><h2>Grupos de origem</h2><p class="muted">Marque <b>Sempre passar pela IA</b> para a IA filtrar todo post do grupo (mesmo sem regra sua: tira a divulgação do outro grupo e mantém o que é da oferta).</p>
    <table><tr><th>Grupo</th><th>Posts (24h)</th><th>Sempre passar pela IA</th></tr>${(d.bySource || []).filter((b) => b.source && b.source !== 'manual' && b.source !== 'privado').map((b) => `<tr><td><a href="#" onclick="feQ.source='${b.source}';render();return false">${esc(gname(b.source))}</a></td><td>${b.n}</td><td><input type="checkbox" ${aiGroups.has(b.source) ? 'checked' : ''} onchange="toggleAiGroup('${b.source}',this.checked)"></td></tr>`).join('') || '<tr><td colspan="3" class="muted">Nenhum post ainda.</td></tr>'}</table></div>
   <div class="card"><h2>Regras que você ensinou (${ai.rules.length})</h2>
    ${ai.rules.length ? ai.rules.map((r) => `<div class="item"><span class="tag ${r.kind === 'imagem' ? 'info' : ''}">${r.kind}</span> <span style="flex:1">${esc(r.rule)}</span><small>${esc(gname(r.source))}</small><button class="btn ghost sm" onclick="delAiRule(${r.id})">✕</button></div>`).join('') : '<p class="muted">Nenhuma ainda. Abra um post e fale com a IA.</p>'}</div>
  </div>
  <div class="card"><div class="row" style="grid-template-columns:1fr 200px 160px;gap:8px">
    <input type="text" placeholder="Buscar no texto…" value="${esc(feQ.q)}" onchange="feQ.q=this.value;render()">
    <select onchange="feQ.source=this.value;render()"><option value="">Todos os grupos</option>${sources.map((j) => `<option value="${j}" ${feQ.source === j ? 'selected' : ''}>${esc(gname(j))}</option>`).join('')}</select>
    <select onchange="feQ.hours=this.value;render()">${[[6, '6 horas'], [24, '24 horas'], [72, '3 dias'], [168, '7 dias']].map(([v, l]) => `<option value="${v}" ${Number(feQ.hours) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
  <div class="fe-grid">${S.feRows.map((r, i) => { const t = stTag[r.status] || [r.status, '']; return `<div class="fe-card">
    ${r.image ? `<img src="api/ai/orig-image/${r.id}" loading="lazy" onclick="window.open(this.src)">` : '<div class="fe-noimg">sem imagem</div>'}
    <div class="fe-body"><div class="fe-meta"><b>${esc(gname(r.source))}</b><span class="tag ${t[1]}">${t[0]}</span><small>${new Date(r.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</small></div>
    <pre class="fe-text">${esc(r.orig_text || r.text)}</pre>
    ${r.out_text ? `<details><summary>Como saiu no seu grupo</summary><pre class="fe-text">${esc(r.out_text)}</pre></details>` : r.reason ? `<p class="muted" style="font-size:12px">${esc(r.reason)}</p>` : ''}
    <div class="btns"><button class="btn sm" onclick="aiChat(${i})">💬 Falar com a IA</button></div></div></div>`; }).join('') || '<p class="muted">Nenhuma mensagem no período.</p>'}</div>`;
}
async function toggleAiGroup(jid, on) { const s = new Set(S.cfg.aiGroups || []); on ? s.add(jid) : s.delete(jid); S.cfg.aiGroups = [...s]; await saveCfg(on ? 'Esse grupo agora passa pela IA ✔' : 'Removido da IA'); }
async function delAiRule(id) { if (!confirm('Apagar essa regra?')) return; await api('ai/rules/' + id, undefined, 'DELETE'); render(); }
let aiConv = null;
function aiChat(i) {
  const r = S.feRows[i];
  aiConv = { post: r, history: [], last: null };
  const lines = String(r.orig_text || r.text).split('\n').map((l, n) => `<div class="fe-line"><span>${n + 1}</span>${esc(l) || '&nbsp;'}</div>`).join('');
  openModal(`<h2>💬 Falar com a IA</h2><p class="muted">Grupo: <b>${esc(S.groupNames[r.source] || r.source)}</b>. Ex.: <i>"mantenha as linhas de compra internacional e ICMS"</i>, <i>"tire a linha do alerta do morcegão"</i>, <i>"quando a imagem for um print de cupom assim, use a imagem original no meu grupo"</i>.</p>
   <div class="row" style="grid-template-columns:${r.image ? '200px ' : ''}1fr;align-items:start;gap:12px">${r.image ? `<img src="api/ai/orig-image/${r.id}" style="width:100%;border-radius:10px;border:1px solid var(--line)">` : ''}<div class="fe-lines">${lines}</div></div>
   <div id="ai-log" class="ai-log"></div>
   <div class="row" style="grid-template-columns:1fr auto;gap:8px"><textarea id="ai-msg" rows="2" placeholder="O que você quer que a IA faça com essa mensagem?" onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();aiSend()}"></textarea><button class="btn" id="ai-btn" onclick="aiSend()">Enviar</button></div>
   <div class="btns"><button class="btn ghost" onclick="closeModal()">Fechar</button></div>`);
  setTimeout(() => $('#ai-msg')?.focus(), 50);
}
function aiRender() {
  const box = $('#ai-log'); if (!box) return;
  box.innerHTML = aiConv.history.map((h, k) => h.role === 'eu' ? `<div class="ai-me">${esc(h.text)}</div>` : `<div class="ai-bot">${esc(h.text)}
    ${h.data?.preview != null ? `<details ${k === aiConv.history.length - 1 ? 'open' : ''}><summary>Como a mensagem ficaria</summary><pre class="fe-text">${esc(h.data.preview)}</pre>${h.data.manter_imagem === true ? '<p>🖼 Usaria a imagem do grupo de origem.</p>' : h.data.manter_imagem === false ? '<p>🖼 Não usaria a imagem do grupo de origem.</p>' : ''}</details>` : ''}
    ${h.data?.regra ? `<div class="ai-rule"><b>Regra proposta (${esc(h.data.regra.tipo)}):</b> ${esc(h.data.regra.texto)}<div class="btns"><button class="btn sm" onclick="aiSaveRule(${k},'grupo')">Salvar para este grupo</button><button class="btn sec sm" onclick="aiSaveRule(${k},'todos')">Salvar para todos os grupos</button></div></div>` : ''}</div>`).join('');
  box.scrollTop = box.scrollHeight;
}
async function aiSend() {
  const msg = $('#ai-msg').value.trim(); if (!msg) return;
  $('#ai-msg').value = ''; $('#ai-btn').disabled = true;
  aiConv.history.push({ role: 'eu', text: msg }); aiConv.history.push({ role: 'ia', text: 'Pensando…' }); aiRender();
  try {
    const d = await api('ai/chat', { postId: aiConv.post.id, message: msg, history: aiConv.history.slice(0, -2).map((h) => ({ role: h.role, text: h.role === 'ia' ? JSON.stringify({ resposta: h.text, regra: h.data?.regra || null }) : h.text })) });
    aiConv.history[aiConv.history.length - 1] = { role: 'ia', text: d.resposta || 'Ok.', data: d };
  } catch (e) { aiConv.history[aiConv.history.length - 1] = { role: 'ia', text: 'Erro: ' + e.message }; }
  $('#ai-btn').disabled = false; aiRender();
}
async function aiSaveRule(k, scope) {
  const r = aiConv.history[k].data.regra;
  await guard(async () => { await api('ai/rules', { source: scope === 'todos' ? '*' : aiConv.post.source, kind: r.tipo, rule: r.texto }); toast('Regra salva ✔ Vale a partir do próximo post'); });
}
async function pPostagens() {
  const qs = new URLSearchParams(Object.entries(postsQ).filter(([, v]) => v !== '' && v != null)).toString();
  const d = await api(`posts?${qs}`);
  S.postsRows = d.rows || [];
  S.groupNames = { ...(S.groupNames || {}), ...(d.names || {}) };
  const c = d.counts || {};
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const notSent = total - (c.enviada || 0);
  const stat = (st, label, n, cls) => `<div class="pp-stat ${cls} ${postsQ.status === st ? 'on' : ''}" onclick="postsStatus('${st}')"><span>${label}</span><b>${n}</b></div>`;
  const srcOpts = [...new Set([...(d.bySource || []).map((x) => x.source), ...(S.cfg.mirrors || []).flatMap((m) => m.sources)])].filter((x) => x && !x.startsWith('list:'));
  const first = (t) => String(t || '').split('\n').map((l) => l.replace(/[*_~]/g, '').trim()).find((l) => l.length > 3) || '(sem título)';
  const reasonTxt = (r) => r.status === 'enviada' ? `✔ Enviada para ${(r.targets || []).map(groupName).join(', ') || 'seu grupo'}` : (r.reason || '');
  const item = (r) => {
    const st = POST_ST[r.status] || [r.status];
    const pend = (r.locked || []).filter((l) => !l.resolved);
    const open = postsOpen.has(r.id);
    return `<div class="pp-item st-${r.status}">
      <div class="pp-head"><span class="pp-pill ${r.status}">${st[2] || ''} ${st[0]}</span><span class="grp">${esc(groupName(r.source))}</span>
        ${(r.links || []).map((l) => `<span class="tag">${esc(store(l.store))}</span>`).join('')}
        <span class="when">${dt(r.at)}${r.updated_at - r.at > 60000 ? ` · atualizada ${ago(r.updated_at)}` : ''}</span></div>
      <div class="pp-title">${esc(first(r.text))}</div>
      <div class="pp-reason">${esc(reasonTxt(r))}</div>
      ${r.status === 'aguardando' && (r.locked || []).length ? `<div class="pp-locked">
        <div class="hint">${pend.length ? `${pend.length} de ${r.locked.length} link(s) travado(s). Clique em Resolver: a extensão abre o link em segundo plano, pega o link da loja e fecha. Quando todos estiverem resolvidos, a mensagem vai sozinha para o seu grupo.` : 'Todos os links resolvidos: a mensagem está indo para o seu grupo.'}</div>
        ${r.locked.map((l) => `<div class="pp-link"><span class="tag ${l.resolved ? 'ok' : 'warn'}">${l.resolved ? '✔ resolvido' : '🔒 travado'}</span><span class="u">${esc(l.url.replace(/^https?:\/\//, ''))}</span>
          ${l.resolved ? '' : `<button class="btn" onclick="postResolve(this,'${esc(l.url)}')">🔓 Resolver</button>`}<a class="btn ghost" href="${esc(l.url)}" target="_blank" rel="noopener" title="Abrir no navegador">↗ Abrir</a></div>`).join('')}
        ${pend.length > 1 ? `<div><button class="btn sec" onclick="postResolveAll(this,${r.id})">🔓 Resolver os ${pend.length} links</button></div>` : ''}
      </div>` : ''}
      ${open ? `<div class="pp-cols"><div><h4>Mensagem original · ${esc(groupName(r.source))}</h4><pre>${esc(r.text || '')}</pre></div>
        ${r.out_text ? `<div><h4>${r.status === 'enviada' ? 'Saiu no seu grupo' : 'Como vai sair'}</h4><pre>${esc(r.out_text)}</pre></div>` : '<div><h4>No seu grupo</h4><pre class="muted">Ainda não saiu.</pre></div>'}</div>
        ${(r.steps || []).length > 1 ? `<div class="pp-steps">${r.steps.map((x) => `${new Date(x.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} — ${esc((POST_ST[x.status] || [x.status])[0])}${x.reason ? `: ${esc(x.reason)}` : ''}`).join('<br>')}</div>` : ''}` : ''}
      <div class="pp-foot"><button class="btn ghost" onclick="postToggle(${r.id})">${open ? '▲ Esconder mensagem' : '▼ Ver mensagem original e o que saiu'}</button></div>
    </div>`;
  };
  const bySrc = (d.bySource || []).sort((a, b) => b.n - a.n).map((x) => `<tr><td><b>${esc(groupName(x.source))}</b></td><td>${x.n}</td><td style="color:var(--ok)">${x.sent || 0}</td><td>${x.n - (x.sent || 0)}</td><td>${x.n ? Math.round(((x.sent || 0) / x.n) * 100) : 0}%</td></tr>`).join('');
  return `<p class="muted" style="margin:0 0 16px;font-size:14px">Tudo o que chega dos grupos de origem e o que aconteceu com cada mensagem. Clique num número para filtrar.</p>
    <div class="pp-stats">${stat('', 'Chegaram', total, '')}${stat('enviada', 'Enviadas', c.enviada || 0, 'ok')}${stat('nao_enviada', 'Não foram', notSent, '')}${stat('aguardando', 'Aguardando', c.aguardando || 0, 'warn')}${stat('ignorada', 'Ignoradas', c.ignorada || 0, '')}${stat('erro', 'Erros', c.erro || 0, 'bad')}</div>
    <div class="pp-bar">
      <select id="pq-h" onchange="postsApply()">${[[6, 'Últimas 6 horas'], [24, 'Últimas 24 horas'], [72, 'Últimos 3 dias'], [168, 'Últimos 7 dias']].map(([v, l]) => `<option value="${v}" ${String(postsQ.hours) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="pq-src" onchange="postsApply()"><option value="">Todos os grupos de origem</option>${srcOpts.map((j) => `<option value="${esc(j)}" ${postsQ.source === j ? 'selected' : ''}>${esc(groupName(j))}</option>`).join('')}</select>
      <input id="pq-q" placeholder="🔍 Buscar no texto (ex.: PS5, Shopee) e Enter" value="${esc(postsQ.q)}" onkeydown="if(event.key==='Enter')postsApply()">
    </div>
    ${(d.rows || []).length ? d.rows.map(item).join('') : '<div class="card"><p class="muted">Nenhuma mensagem nesse filtro.</p></div>'}
    ${bySrc ? `<div class="card pp-src" style="margin-top:24px"><h2 style="margin-top:0">Por grupo de origem</h2><table><tr><th>Grupo</th><th>Chegaram</th><th>Enviadas</th><th>Não foram</th><th>Aproveitamento</th></tr>${bySrc}</table></div>` : ''}`;
}
function postToggle(id) { if (postsOpen.has(id)) postsOpen.delete(id); else postsOpen.add(id); render(); }
async function postResolve(btn, url) {
  if (!(await extCall('ping', null, 600))) { toast('Instale ou atualize a extensão (Ferramentas → Baixar extensão) para resolver. Abrindo o link…', true); return window.open(url, '_blank'); }
  btn.disabled = true; btn.textContent = 'Resolvendo…';
  const r = await extCall('resolve', { id: 0, url });
  if (r?.ok) { toast('Link resolvido ✔'); setTimeout(render, 1500); }
  else { toast('Não deu: ' + (r?.error || 'a extensão não respondeu'), true); btn.disabled = false; btn.textContent = '🔓 Resolver'; }
}
async function postResolveAll(btn, id) {
  const r0 = (S.postsRows || []).find((x) => x.id === id);
  const list = (r0?.locked || []).filter((l) => !l.resolved);
  if (!(await extCall('ping', null, 600))) return toast('Instale ou atualize a extensão (Ferramentas → Baixar extensão) para resolver', true);
  btn.disabled = true;
  let ok = 0;
  for (const [i, l] of list.entries()) {
    btn.textContent = `Resolvendo ${i + 1}/${list.length}…`;
    const r = await extCall('resolve', { id: 0, url: l.url });
    if (r?.ok) ok++;
  }
  toast(`${ok} de ${list.length} links resolvidos ✔`);
  setTimeout(render, 1500);
}

// ---------- Analytics: desempenho (cliques), ofertas publicadas e espelhamentos ----------
const anIso = (t) => new Date(t - 3 * 3600000).toISOString().slice(0, 10);
let anQ = { tab: 'desempenho', preset: '7', from: anIso(Date.now() - 6 * 86400000), to: anIso(Date.now()), store: '', target: '', source: '' };
function anPreset(p) {
  const now = Date.now();
  const d = 86400000;
  anQ.preset = p;
  anQ.to = anIso(now);
  if (p === 'hoje') anQ.from = anIso(now);
  else if (p === 'mes') anQ.from = anIso(now).slice(0, 8) + '01';
  else anQ.from = anIso(now - (Number(p) - 1) * d);
  render();
}
function anSet(k, v) { anQ[k] = v; if (k === 'from' || k === 'to') anQ.preset = ''; render(); }
const anDay = (d) => d.slice(8, 10) + '/' + d.slice(5, 7);
function anBars(list, keys, colors, tipFn, labelFn) {
  const max = Math.max(1, ...list.map((x) => keys.reduce((a, k) => a + (x[k] || 0), 0)));
  const every = Math.ceil(list.length / 15);
  return `<div class="an-chart">${list.map((x) => `<div class="an-col" data-tip="${esc(tipFn(x))}">${keys.map((k, i) => `<span class="${colors[i]}" style="height:${((x[k] || 0) / max) * 100}%"></span>`).join('')}</div>`).join('')}</div>
    <div class="an-axis">${list.map((x, i) => `<div>${i % every === 0 ? esc(labelFn(x, i)) : ''}</div>`).join('')}</div>`;
}
function anRank(list, { name, sub, img, val, valSub, share }) {
  if (!list.length) return '<p class="muted">Nada neste período.</p>';
  const max = Math.max(1, ...list.map((x) => x.n));
  return `<div class="an-rank">${list.map((x, i) => {
    const im = img ? img(x) : null;
    return `<div class="an-row ${im === null ? 'noimg' : ''}"><span class="pos">${i + 1}</span>${im !== null ? (im ? `<img src="${esc(im)}" onerror="this.style.visibility='hidden'">` : '<span></span>') : ''}
      <div class="nm"><b title="${esc(name(x))}">${esc(name(x))}</b>${sub ? `<span class="muted" style="font-size:12.5px">${esc(sub(x))}</span>` : ''}<div class="an-bar"><span style="width:${(x.n / max) * 100}%"></span></div></div>
      <div class="val">${esc(String(val ? val(x) : x.n))}<small>${esc(valSub ? valSub(x) : (share !== false ? `${x.share}%` : ''))}</small></div></div>`;
  }).join('')}</div>`;
}
async function pAnalytics() {
  const base = { from: anQ.from, to: anQ.to };
  const stat = (label, v, cls = '') => `<div class="pp-stat ${cls}" style="cursor:default"><span>${label}</span><b>${v}</b></div>`;
  const tabs = [['desempenho', 'Desempenho'], ['ofertas', 'Ofertas'], ['espelhamentos', 'Espelhamentos']];
  const presets = [['hoje', 'Hoje'], ['7', '7 dias'], ['30', '30 dias'], ['90', '90 dias'], ['mes', 'Mês atual']];
  const storeOpts = (sel) => `<option value="">Todas as lojas</option>${Object.entries(STORE_NAME || {}).map(([k, v]) => `<option value="${k}" ${sel === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;
  const head = `<div class="an-tabs">${tabs.map(([k, l]) => `<button class="${anQ.tab === k ? 'on' : ''}" onclick="anSet('tab','${k}')">${l}</button>`).join('')}</div>
    <div class="an-period">${presets.map(([k, l]) => `<button class="${anQ.preset === k ? 'on' : ''}" onclick="anPreset('${k}')">${l}</button>`).join('')}
      <input type="date" value="${anQ.from}" onchange="anSet('from',this.value)"> até <input type="date" value="${anQ.to}" onchange="anSet('to',this.value)">
      <button onclick="render()">↻ Atualizar</button></div>`;
  const brlv = (v) => (v == null ? '—' : brl(v));
  if (anQ.tab === 'desempenho') {
    const d = await api('analytics/performance?' + new URLSearchParams({ ...base, store: anQ.store, target: anQ.target }));
    S.groupNames = { ...(S.groupNames || {}), ...(d.names || {}) };
    const gname = (j) => (j ? groupName(j) : 'Sem grupo identificado');
    const tgtOpts = `<option value="">Todos os grupos de destino</option>${(S.state?.wa.groups || []).filter((g) => g.isAdmin).map((g) => `<option value="${esc(g.jid)}" ${anQ.target === g.jid ? 'selected' : ''}>${esc(g.subject)}</option>`).join('')}<option value="sem" ${anQ.target === 'sem' ? 'selected' : ''}>Sem grupo identificado</option>`;
    return head + `<p class="muted" style="margin:0 0 12px">Os cliques nos seus links curtos (gamespromo.com.br/r/…): quais ofertas e grupos mais engajam, e em que dia e horário.</p>
      <div class="an-filters"><select onchange="anSet('store',this.value)">${storeOpts(anQ.store)}</select><select onchange="anSet('target',this.value)">${tgtOpts}</select></div>
      <div class="pp-stats">${stat('Cliques', d.total, 'ok')}${stat('Ofertas com cliques', d.offers)}${stat('Grupos com cliques', d.groupsCount)}${stat('Identificados por grupo', d.withGroup)}${stat('Sem grupo', d.withoutGroup)}${stat('Média por dia', d.perDay)}</div>
      <div class="an-box"><h3>Cliques por dia</h3><p class="sub">Horário de Brasília.</p>${anBars(d.byDay, ['grupo', 'sem'], ['a', 'b'], (x) => `${anDay(x.d)}: ${x.grupo + x.sem} cliques`, (x) => anDay(x.d))}
        <div class="an-legend"><span><i style="background:var(--accent)"></i>Identificados por grupo</span><span><i style="background:#4a5878"></i>Sem grupo identificado</span></div></div>
      <div class="an-box"><h3>Cliques por hora do dia</h3><p class="sub">Somando todo o período: mostra os melhores horários para postar.</p>${anBars(d.byHour.map((x, h) => ({ ...x, h })), ['grupo', 'sem'], ['a', 'b'], (x) => `${String(x.h).padStart(2, '0')}h: ${x.grupo + x.sem} cliques`, (x) => `${String(x.h).padStart(2, '0')}h`)}</div>
      <div class="an-box"><h3>Ofertas mais clicadas</h3><p class="sub">Até 50, por cliques no período.</p>${anRank(d.top, { name: (x) => x.title || x.code, sub: (x) => `${store(x.store) || ''}${x.price ? ' · ' + brl(x.price) : ''} · /r/${x.code}`, img: (x) => x.image_url || (x.image_path ? 'img/' + x.image_path : ''), val: (x) => `${x.n} cliques` })}</div>
      <div class="an-two"><div class="an-box"><h3>Grupos de destino</h3><p class="sub">Use o filtro acima para ver um grupo só.</p>${anRank(d.groups, { name: (x) => gname(x.target) })}</div>
        <div class="an-box"><h3>Lojas por cliques</h3><p class="sub">Participação de cada loja.</p>${anRank(d.stores, { name: (x) => store(x.store) || 'outra' })}</div></div>
      <p class="an-note">Conta só os links que passam pelo seu encurtador (/r/…). Amazon e Mercado Livre vão direto para a loja (link.amazon, meli.la), e os cliques deles aparecem no painel de cada programa. Acessos de robôs e da prévia de link do WhatsApp não contam, e o mesmo aparelho clicando de novo em 30 s conta uma vez. Cliques "sem grupo" são de links enviados antes desta versão ou abertos fora do WhatsApp.</p>`;
  }
  if (anQ.tab === 'ofertas') {
    const d = await api('analytics/published?' + new URLSearchParams({ ...base, store: anQ.store, source: anQ.source }));
    S.groupNames = { ...(S.groupNames || {}), ...(d.names || {}) };
    const srcOpts = `<option value="">Todos os grupos de origem</option>${d.sources.filter((x) => x.key).map((x) => `<option value="${esc(x.key)}" ${anQ.source === x.key ? 'selected' : ''}>${esc(groupName(x.key))}</option>`).join('')}`;
    const avgSub = (x) => `${x.share}%${x.avg ? ' · média ' + brl(x.avg) : ''}`;
    return head + `<p class="muted" style="margin:0 0 12px">Tudo o que foi publicado nos seus grupos (Fila de Envios + Espelhamento): quantas ofertas, de onde vieram e o ticket médio.</p>
      <div class="an-filters"><select onchange="anSet('store',this.value)">${storeOpts(anQ.store)}</select><select onchange="anSet('source',this.value)">${srcOpts}</select></div>
      <div class="pp-stats">${stat('Ofertas publicadas', d.total, 'ok')}${stat('Média por dia', d.perDay)}${stat('Lojas', d.storesCount)}${stat('Preço médio', brlv(d.avg))}${stat('Mediana', brlv(d.median))}${stat('Menor / maior', d.min == null ? '—' : `<span style="font-size:18px">${brl(d.min)} / ${brl(d.max)}</span>`)}</div>
      <div class="an-box"><h3>Ofertas por dia</h3><p class="sub">Pela data de envio.</p>${anBars(d.byDay, ['n'], ['a'], (x) => `${anDay(x.d)}: ${x.n} ofertas`, (x) => anDay(x.d))}</div>
      <div class="an-two"><div class="an-box"><h3>Lojas</h3><p class="sub">Quantidade, participação e preço médio.</p>${anRank(d.stores, { name: (x) => store(x.key) || 'outra', valSub: avgSub })}</div>
        <div class="an-box"><h3>Origens</h3><p class="sub">Como a oferta chegou ao grupo.</p>${anRank(d.origins, { name: (x) => x.key, valSub: avgSub })}</div></div>
      <div class="an-box"><h3>Grupos de origem</h3><p class="sub">De quais grupos vieram as ofertas publicadas.</p>${anRank(d.sources, { name: (x) => (x.key ? groupName(x.key) : 'Feito por você / sem grupo de origem'), valSub: avgSub })}</div>`;
  }
  const d = await api('analytics/mirroring?' + new URLSearchParams({ ...base, store: anQ.store, source: anQ.source }));
  S.groupNames = { ...(S.groupNames || {}), ...(d.names || {}) };
  const srcOpts = `<option value="">Todos os grupos de origem</option>${d.sources.filter((x) => x.key).map((x) => `<option value="${esc(x.key)}" ${anQ.source === x.key ? 'selected' : ''}>${esc(groupName(x.key))}</option>`).join('')}`;
  return head + `<p class="muted" style="margin:0 0 12px">O espelhamento copia as mensagens dos grupos de origem para os seus grupos, trocando os links pelos seus. Aqui você vê quantas chegaram, quantas foram enviadas e quais grupos de origem rendem mais.</p>
    <div class="an-filters"><select onchange="anSet('store',this.value)">${storeOpts(anQ.store)}</select><select onchange="anSet('source',this.value)">${srcOpts}</select></div>
    <div class="pp-stats">${stat('Chegaram', d.received)}${stat('Enviadas', d.sent, 'ok')}${stat('Aproveitamento', d.rate + '%')}${stat('Enviadas por dia', d.perDay)}${stat('Aguardando', d.waiting, 'warn')}</div>
    <div class="an-box"><h3>Por dia</h3><p class="sub">Mensagens que chegaram e as que foram enviadas.</p>${anBars(d.byDay.map((x) => ({ ...x, resto: x.chegaram - x.enviadas })), ['enviadas', 'resto'], ['a', 'b'], (x) => `${anDay(x.d)}: ${x.chegaram} chegaram, ${x.enviadas} enviadas`, (x) => anDay(x.d))}
      <div class="an-legend"><span><i style="background:var(--accent)"></i>Enviadas</span><span><i style="background:#4a5878"></i>Não foram (ou aguardando)</span></div></div>
    <div class="an-box"><h3>Grupos de origem</h3><p class="sub">Enviadas / chegaram e o aproveitamento de cada grupo.</p>${anRank(d.sources.map((x) => ({ ...x, n: x.sent })), { name: (x) => groupName(x.key), val: (x) => `${x.sent} de ${x.n}`, valSub: (x) => `${x.rate}% aproveitado` })}</div>
    <div class="an-two"><div class="an-box"><h3>Lojas</h3><p class="sub">Enviadas por loja.</p>${anRank(d.stores.map((x) => ({ ...x, n: x.sent })), { name: (x) => store(x.key), val: (x) => x.sent, valSub: (x) => `${x.share}%` })}</div>
      <div class="an-box"><h3>Seus grupos (destino)</h3><p class="sub">Para onde foram.</p>${anRank(d.targets, { name: (x) => groupName(x.key) })}</div></div>
    <p class="an-note">Conta a partir de quando a aba Postagens começou a registrar (03/12).</p>`;
}

// ---------- Leads e Grupos: entradas/saídas dos seus grupos e gerenciamento ----------
let gQ = { tab: 'leads', preset: '7', from: anIso(Date.now() - 6 * 86400000), to: anIso(Date.now()), jid: '' };
let gSel = new Set();
function gSet(k, v) { gQ[k] = v; if (k === 'from' || k === 'to') gQ.preset = ''; render(); }
function gPreset(p) { const now = Date.now(); gQ.preset = p; gQ.to = anIso(now); gQ.from = p === 'hoje' ? anIso(now) : p === 'mes' ? anIso(now).slice(0, 8) + '01' : anIso(now - (Number(p) - 1) * 86400000); render(); }
const dur = (ms) => (ms == null ? '—' : ms < 3600000 ? `${Math.round(ms / 60000)} min` : ms < 86400000 ? `${Math.round(ms / 3600000)} h` : `${Math.round(ms / 86400000)} dias`);
async function pGrupos(noHead) {
  const tabs = [['leads', 'Leads (entradas e saídas)'], ['gerenciar', 'Gerenciar grupos']];
  const head = noHead ? '' : `<div class="an-tabs">${tabs.map(([k, l]) => `<button class="${gQ.tab === k ? 'on' : ''}" onclick="gSet('tab','${k}')">${l}</button>`).join('')}</div>`;
  if (gQ.tab === 'leads') {
    const d = await api('leads?' + new URLSearchParams({ from: gQ.from, to: gQ.to, jid: gQ.jid }));
    S.groupNames = { ...(S.groupNames || {}), ...(d.names || {}) };
    const stat = (label, v, sub = '', cls = '') => `<div class="pp-stat ${cls}" style="cursor:default"><span>${label}</span><b>${v}</b>${sub ? `<div class="muted" style="margin-top:4px">${sub}</div>` : ''}</div>`;
    const presets = [['hoje', 'Hoje'], ['7', '7 dias'], ['30', '30 dias'], ['90', '90 dias'], ['mes', 'Mês atual']];
    const admin = (S.state?.wa.groups || []).filter((g) => g.isAdmin);
    const evo = d.evolution.filter((x) => x.n != null);
    return head + `<p class="muted" style="margin:0 0 12px">Quem entra e sai dos seus grupos (onde o número do robô é admin). Mostra quais grupos crescem, quais perdem gente e em que horário.${d.desde ? ` Registrando desde ${dt(d.desde)}.` : ' Começa a registrar a partir de agora.'}</p>
      <div class="an-period">${presets.map(([k, l]) => `<button class="${gQ.preset === k ? 'on' : ''}" onclick="gPreset('${k}')">${l}</button>`).join('')}
        <input type="date" value="${gQ.from}" onchange="gSet('from',this.value)"> até <input type="date" value="${gQ.to}" onchange="gSet('to',this.value)"><button onclick="render()">↻ Atualizar</button></div>
      <div class="an-filters"><select onchange="gSet('jid',this.value)"><option value="">Todos os seus grupos (${admin.length})</option>${admin.map((g) => `<option value="${esc(g.jid)}" ${gQ.jid === g.jid ? 'selected' : ''}>${esc(g.subject)}</option>`).join('')}</select></div>
      <div class="pp-stats">${stat('Membros agora', d.membros, `${d.grupos} grupo(s)`)}${stat('Entradas', d.entradas, 'no período', 'ok')}${stat('Saídas', d.saidas, 'no período', 'bad')}${stat('Saldo', (d.saldo > 0 ? '+' : '') + d.saldo, 'entradas − saídas', d.saldo >= 0 ? 'ok' : 'bad')}</div>
      <div class="pp-stats">${stat('Ficaram', d.retidos, 'entraram e continuam')}${stat('Desistiram', d.desistencias, 'entraram e saíram')}${stat('Retenção', d.retencao + '%', `evasão de ${d.entradas ? Math.round((100 - d.retencao) * 10) / 10 : 0}%`, 'ok')}${stat('Tempo médio', dur(d.tempoMedio), 'de quem entrou e saiu')}</div>
      <div class="an-box"><h3>Entradas e saídas por dia</h3><p class="sub">Verde = entradas, cinza = saídas.</p>${anBars(d.byDay, ['entradas', 'saidas'], ['a', 'b'], (x) => `${anDay(x.d)}: +${x.entradas} / −${x.saidas} (saldo ${x.saldo})`, (x) => anDay(x.d))}</div>
      <div class="an-two"><div class="an-box"><h3>Por hora do dia</h3><p class="sub">Quando as pessoas entram e saem.</p>${anBars(d.byHour.map((x, h) => ({ ...x, h })), ['entradas', 'saidas'], ['a', 'b'], (x) => `${String(x.h).padStart(2, '0')}h: +${x.entradas} / −${x.saidas}`, (x) => `${String(x.h).padStart(2, '0')}h`)}</div>
        <div class="an-box"><h3>Evolução de membros</h3><p class="sub">Total nos seus grupos, por dia.</p>${evo.length ? anBars(evo, ['n'], ['a'], (x) => `${anDay(x.d)}: ${x.n} membros`, (x) => anDay(x.d)) : '<p class="muted">Começa a desenhar a partir de hoje (uma foto por hora).</p>'}</div></div>
      <div class="an-two"><div class="an-box"><h3>Ranking de grupos</h3><p class="sub">Membros agora e movimento no período.</p>${anRank(d.ranking.map((g) => ({ ...g, n: g.size })), { name: (g) => g.subject, sub: (g) => `+${g.entradas} entraram · −${g.saidas} saíram`, val: (g) => g.size, valSub: () => 'membros', share: false })}</div>
        <div class="an-box"><h3>Entradas por estado</h3><p class="sub">Pelo DDD (o WhatsApp esconde o número de algumas pessoas).</p>${anRank(d.ufs.map((u) => ({ ...u, share: d.entradas ? Math.round((u.n / d.entradas) * 1000) / 10 : 0 })), { name: (u) => u.uf })}</div></div>
      <div class="an-box"><h3>Últimos eventos</h3><p class="sub">Número parcialmente escondido.</p>${d.eventos.length ? `<table><tr><th>Quando</th><th>Grupo</th><th>Número</th><th>Estado</th><th></th></tr>${d.eventos.slice(0, 100).map((e) => `<tr><td>${dt(e.at)}</td><td>${esc(groupName(e.jid))}</td><td>${esc(e.phone)}</td><td>${esc(e.uf || '—')}</td><td><span class="tag ${e.action === 'entrou' ? 'ok' : 'bad'}">${e.action}</span></td></tr>`).join('')}</table>` : '<p class="muted">Nenhuma entrada ou saída registrada no período.</p>'}</div>`;
  }
  const list = await api('wa/manage');
  S.manageRows = list;
  const all = list.filter((g) => !g.error).map((g) => g.jid);
  const row = (g) => `<tr><td><input type="checkbox" ${gSel.has(g.jid) ? 'checked' : ''} onchange="gPick('${g.jid}',this.checked)"></td><td><b>${esc(g.subject)}</b>${g.error ? `<div class="tag bad">${esc(g.error)}</div>` : `<div class="muted" style="max-width:420px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.desc || 'sem descrição')}</div>`}</td>
    <td>${g.size ?? '—'}</td><td>${g.error ? '' : g.announce ? '<span class="tag info">só admins</span>' : '<span class="tag">todos</span>'}</td><td>${g.error ? '' : g.joinApproval ? '<span class="tag warn">com aprovação</span>' : '<span class="tag">livre</span>'}</td>
    <td><button class="btn ghost sm" onclick="gInvite('${g.jid}',false)">🔗 Link</button></td></tr>`;
  return head + `<p class="muted" style="margin:0 0 12px">Os grupos em que o número do robô é admin. Marque os grupos e escolha a ação; ela é feita um grupo por vez, com uma pausa entre eles.</p>
    <div class="card"><div class="btns" style="margin:0">
      <button class="btn" onclick="gBulk('invite')">🔗 Pegar links de convite</button>
      <button class="btn sec" onclick="gBulk('revoke')">♻ Trocar links (o antigo para de funcionar)</button>
      <button class="btn sec" onclick="gBulk('desc')">✎ Editar descrição</button>
      <button class="btn sec" onclick="gBulk('announcement')">🔒 Só admins mandam mensagem</button>
      <button class="btn sec" onclick="gBulk('not_announcement')">💬 Todos mandam mensagem</button>
      <button class="btn sec" onclick="gBulk('approval-on')">✋ Ligar aprovação para entrar</button>
      <button class="btn sec" onclick="gBulk('approval-off')">Desligar aprovação</button>
    </div><p class="muted" style="margin:10px 0 0">${gSel.size} de ${all.length} grupo(s) marcados · <a href="#" onclick="gSel=new Set(${esc(JSON.stringify(all))});render();return false">marcar todos</a> · <a href="#" onclick="gSel=new Set();render();return false">desmarcar</a></p></div>
    <div class="card"><table><tr><th></th><th>Grupo</th><th>Membros</th><th>Quem fala</th><th>Entrada</th><th></th></tr>${list.map(row).join('') || '<tr><td colspan="6" class="muted">O robô não é admin de nenhum grupo.</td></tr>'}</table></div>
    <div id="g-out"></div>`;
}
function gPick(jid, on) { if (on) gSel.add(jid); else gSel.delete(jid); }
async function gInvite(jid, revoke) {
  await guard(async () => {
    const [r] = await api('wa/manage/invite', { jids: [jid], revoke });
    if (!r.ok) throw new Error(r.error);
    openModal(`<h2>Link de convite</h2><p><b>${esc(groupName(jid))}</b></p><input type="text" value="${esc(r.value)}" readonly onclick="this.select()" style="width:100%"><div class="btns"><button class="btn" onclick="navigator.clipboard.writeText('${esc(r.value)}');toast('Copiado ✔')">Copiar</button><button class="btn sec" onclick="closeModal()">Fechar</button></div>`);
  });
}
async function gBulk(action) {
  const jids = [...gSel];
  if (!jids.length) return toast('Marque pelo menos um grupo', true);
  if (action === 'desc') {
    return openModal(`<h2>Descrição dos grupos</h2><p class="muted">Vai para os ${jids.length} grupo(s) marcados. Use {grupo} para colocar o nome de cada grupo.</p><textarea id="g-desc" rows="8" style="width:100%"></textarea><div class="btns"><button class="btn" onclick="gDesc()">Salvar nos grupos</button><button class="btn sec" onclick="closeModal()">Cancelar</button></div>`);
  }
  if (action === 'revoke' && !confirm(`Trocar o link de ${jids.length} grupo(s)? Os links antigos param de funcionar (inclusive os da bio e do site).`)) return;
  const ep = action === 'invite' || action === 'revoke' ? ['wa/manage/invite', { jids, revoke: action === 'revoke' }]
    : action.startsWith('approval') ? ['wa/manage/approval', { jids, on: action === 'approval-on' }] : ['wa/manage/setting', { jids, setting: action }];
  toast(`Fazendo em ${jids.length} grupo(s)…`);
  await guard(async () => {
    const res = await api(ep[0], ep[1]);
    const ok = res.filter((r) => r.ok).length;
    if (action === 'invite' || action === 'revoke') {
      openModal(`<h2>Links de convite</h2><textarea rows="12" style="width:100%" readonly>${esc(res.map((r) => `${groupName(r.jid)}: ${r.ok ? r.value : 'erro: ' + r.error}`).join('\n'))}</textarea><div class="btns"><button class="btn sec" onclick="closeModal()">Fechar</button></div>`);
    } else toast(`${ok} de ${res.length} grupo(s) atualizados${ok < res.length ? ' (veja os erros na lista)' : ' ✔'}`, ok < res.length);
    if (action !== 'invite') render();
  });
}
async function gDesc() {
  const text = $('#g-desc').value;
  await guard(async () => {
    const res = await api('wa/manage/description', { jids: [...gSel], text });
    closeModal();
    toast(`Descrição salva em ${res.filter((r) => r.ok).length} de ${res.length} grupo(s)`);
    render();
  });
}

const PAGES = { inicio: pInicio, feed: pFeed, curadoria: pCuradoria, config: pConfig, shopee: pShopee, publicar: pPublicar, minhas: pMinhas, cupons: pCupons, links: pLinks, mensagem: pMensagem, divulgador: pDivulgador, espelhamento: pEspelhamento, postagens: pPostagens, feedesp: pFeedEsp, analytics: pAnalytics, grupos: pGrupos, fila: pFila, whatsapp: pWhatsapp, lojas: pLojas, templates: pTemplates, ferramentas: pFerramentas };
async function render() {
  const fn = PAGES[page] || pInicio;
  const nav = NAV.find((n) => n[0] === page) || (page === 'shopee' ? [0, 0, 'Feed de Ofertas · Shopee'] : NAV[0]);
  $('#page-title').textContent = nav[2];
  try { $('#main').innerHTML = await fn(); } catch (e) { $('#main').innerHTML = `<div class="card"><p class="tag bad">${esc(e.message)}</p></div>`; }
  if (page === 'templates' && (tplTab === 'texto' || tplTab === 'cupons')) tplPrev(tplTab === 'cupons' ? 'cupom' : 'texto');
}

(async () => {
  await refreshState();
  S.cfg = await api('config');
  await takeLinkFromHash();
  renderNav();
  await render();
  setInterval(async () => {
    const before = S.state?.wa.status + S.state?.wa.qr;
    await refreshState().catch(() => {});
    if (page === 'whatsapp' && before !== S.state.wa.status + S.state.wa.qr) render();
  }, 5000);
})();

// Tema claro (prévia): botão no rodapé do menu; fica salvo neste navegador
function toggleTheme() {
  const on = document.documentElement.classList.toggle('light');
  try { localStorage.setItem('tema', on ? 'claro' : 'escuro'); } catch {}
  const b = document.getElementById('theme-btn');
  if (b) b.textContent = on ? '☾' : '☀︎';
}
(() => { const b = document.getElementById('theme-btn'); if (b && document.documentElement.classList.contains('light')) b.textContent = '☾'; })();
