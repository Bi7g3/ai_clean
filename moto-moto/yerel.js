// Moto Moto (ISOLATED dünya): eklenti klasörünün adresini sayfadaki aktar.js'e bildirir (katalog.tsv.gz'yi okuyabilsin diye).
const motoBase = () => window.postMessage({ moto: 'base', url: chrome.runtime.getURL('') }, location.origin);
window.addEventListener('message', (e) => { if (e.source === window && e.data?.moto === 'base?') motoBase(); });
motoBase();
