// Ponte entre o painel do robô e a extensão: o botão "Resolver" do Feed pede para a extensão abrir o link
// numa aba em segundo plano, pegar o link da loja assim que ela aparecer e fechar a aba na hora.
window.addEventListener('message', (ev) => {
  if (ev.source !== window || ev.data?.source !== 'robo-painel') return;
  const { reqId, type, item } = ev.data;
  if (type === 'ping') return window.postMessage({ source: 'robo-extensao', reqId, ok: true, version: chrome.runtime.getManifest().version }, '*');
  if (type === 'resolve') {
    chrome.runtime.sendMessage({ type: 'quick-resolve', item }, (r) => window.postMessage({ source: 'robo-extensao', reqId, ...(r || { error: 'sem resposta da extensão' }) }, '*'));
  }
});
