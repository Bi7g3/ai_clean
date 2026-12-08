// Dış bibliyografik sorgular. Okul veya kişi bilgisi taşınmaz.
const GET = [
  /^https:\/\/openlibrary\.org\/search\.json\?/,
  /^https:\/\/www\.googleapis\.com\/books\/v1\/volumes\?/,
  /^https:\/\/kasif\.mkutup\.gov\.tr\/SonucDetay\.aspx\?/,
  /^https:\/\/dijital-kutuphane\.mkutup\.gov\.tr\/tr\/books\/catalog\/(?:list\/?|details\/\d+)\?/,
  /^https:\/\/toplukatalog\.tr\/\?/,
  /^https:\/\/www\.toplukatalog\.gov\.tr\/\?/,
  /^https:\/\/timas\.com\.tr\/arama\?q=/,
  /^https:\/\/www\.beyanyayinlari\.com\/search\?/,
];
const POST = [/^https:\/\/kasif\.mkutup\.gov\.tr\/OpacArama\.aspx\/IcerikGetir$/];

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'fetch-json') return;
  const method = msg.method === 'POST' ? 'POST' : 'GET';
  const url = typeof msg.url === 'string' ? msg.url : '';
  const allowed = (method === 'POST' ? POST : GET).some((re) => re.test(url));
  if (!allowed || url.length > 2000) {
    sendResponse({ ok: false, error: 'izin verilmeyen adres' });
    return;
  }
  const body = method === 'POST' && typeof msg.body === 'string' ? msg.body.slice(0, 4000) : undefined;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  const headers = { accept: msg.accept === 'text/html' ? 'text/html' : 'application/json, text/html' };
  if (method === 'POST') headers['content-type'] = 'application/json; charset=utf-8';
  fetch(url, { method, headers, body, signal: ctrl.signal })
    .then(async (r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const type = r.headers.get('content-type') || '';
      const text = await r.text();
      if (type.includes('json') || /^\s*[\[{]/.test(text)) {
        sendResponse({ ok: true, json: JSON.parse(text) });
      } else {
        sendResponse({ ok: true, text });
      }
    })
    .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }))
    .finally(() => clearTimeout(timer));
  return true;
});
