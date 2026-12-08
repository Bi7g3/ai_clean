// Sayfa dünyasındaki panel ile arka plan arasındaki köprü. Adres arka planda bir kez daha süzülür.
window.addEventListener('message', (ev) => {
  if (ev.source !== window) return;
  const data = ev.data;
  if (!data || data.source !== 'moto-marc-page' || data.type !== 'fetch-json') return;
  chrome.runtime.sendMessage({
    type: 'fetch-json', url: data.url, method: data.method, body: data.body, accept: data.accept,
  }, (res) => {
    const error = chrome.runtime.lastError;
    window.postMessage({
      source: 'moto-marc-ext',
      type: 'fetch-json',
      id: data.id,
      res: res || { ok: false, error: error ? error.message : 'cevap yok' },
    }, '*');
  });
});
