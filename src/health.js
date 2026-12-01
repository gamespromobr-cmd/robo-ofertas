// Status das conexões (WhatsApp, Mercado Livre, Amazon, Shopee...) — testa a cada 30 min e avisa no WhatsApp quando cai.
import { getConfig } from './store.js';
import { normalizeCookie, amazonShortUrl } from './links.js';
import { fetchHubPage } from './mlhub.js';
import { alert } from './alerts.js';
import { mlApiStatus } from './mlapi.js';
import { logEvent } from './db.js';

export const conn = {}; // nome -> { ok, msg, at, since }

function set(name, ok, msg) {
  const prev = conn[name];
  conn[name] = { ok, msg, at: Date.now(), since: prev && prev.ok === ok ? prev.since : Date.now() };
  if (prev && prev.ok === true && ok === false) {
    logEvent('conexoes', `${name} caiu: ${msg}`);
    const how = { 'Mercado Livre': 'Entre no Mercado Livre no Chrome (com a extensão "manter a sessão" ligada) ou cole o cookie novo em Programas de Afiliado.', Amazon: 'Entre na Amazon no Chrome (com a extensão "manter a sessão" ligada) ou cole o cookie novo em Programas de Afiliado. Enquanto isso, os links da Amazon saem completos (não curtos).' }[name] || '';
    alert(name === 'Mercado Livre' ? 'ml' : name === 'Amazon' ? 'amazon' : 'conexao', `⚠️ A conexão com ${name} caiu (${msg}). ${how}`);
  }
}

export async function checkAll(wa) {
  const c = getConfig().credentials || {};
  set('WhatsApp', wa?.status === 'conectado', wa?.status === 'conectado' ? 'conectado' : `status: ${wa?.status || 'desconhecido'}`);
  // Mercado Livre: a sessão abre a lista do painel de afiliados?
  const mlCookie = normalizeCookie(c.mercadolivre?.cookie);
  if (!mlCookie) set('Mercado Livre', null, c.mercadolivre?.sampleLink ? 'sem sessão: links saem no formato compacto, sem meli.la e sem fotos' : 'não configurado');
  else {
    try {
      const was = conn['Mercado Livre']?.ok;
      await fetchHubPage(mlCookie, 0);
      set('Mercado Livre', true, 'sessão ativa (meli.la e fotos funcionando)');
      // A sessão voltou: busca na hora as fotos que ficaram faltando
      if (was !== true) import('./photos.js').then((m) => { m.retryMlPhotos(); return m.fillMlPhotos(40); }).catch(() => {});
    }
    catch (e) { set('Mercado Livre', false, e.message); }
  }
  const api = mlApiStatus();
  set('Fotos do ML (API)', api.connected ? !api.lastError : null, api.connected ? (api.lastError ? api.lastError : 'conectada: fotos do ML sem depender da sessão') : 'não configurada (Programas de Afiliado → API oficial)');
  // Amazon: a sessão consegue gerar link curto (link.amazon)?
  if (!c.amazon?.tag) set('Amazon', null, 'não configurado');
  else if (!c.amazon?.cookie) set('Amazon', null, 'sem sessão: links saem completos (com a sua tag)');
  else {
    try {
      await amazonShortUrl('https://www.amazon.com.br/dp/B0CL5KNB9M?tag=' + encodeURIComponent(c.amazon.tag), c.amazon, { noCache: true });
      set('Amazon', true, 'sessão ativa (link curto link.amazon funcionando)');
    } catch (e) { set('Amazon', false, e.message); }
  }
  set('Shopee', c.shopee?.appId && c.shopee?.secret ? true : null, c.shopee?.appId ? 'configurada' : 'não configurada (sem App ID/Secret)');
  set('AliExpress', c.aliexpress?.appKey ? true : null, c.aliexpress?.appKey ? 'configurada' : 'não configurada');
  return conn;
}

export class HealthRunner {
  constructor(wa) { this.wa = wa; }
  start() {
    const run = () => checkAll(this.wa).catch((e) => console.error('[conexoes]', e.message));
    setTimeout(run, 45000);
    setInterval(run, 30 * 60000).unref();
  }
}
