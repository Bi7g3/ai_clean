// Dış bibliyografik sorgular. Yalnız bu iki adres. Okul veya kişi bilgisi taşınmaz.
const ALLOWED = [/^https:\/\/openlibrary\.org\/search\.json\?/, /^https:\/\/www\.googleapis\.com\/books\/v1\/volumes\?/];

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'fetch-json') return;
  if (typeof msg.url !== 'string' || !ALLOWED.some((re) => re.test(msg.url))) {
    sendResponse({ ok: false, error: 'izin verilmeyen adres' });
    return;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  fetch(msg.url, { headers: { accept: 'application/json' }, signal: ctrl.signal })
    .then(async (r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      sendResponse({ ok: true, json: await r.json() });
    })
    .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }))
    .finally(() => clearTimeout(timer));
  return true;
});
