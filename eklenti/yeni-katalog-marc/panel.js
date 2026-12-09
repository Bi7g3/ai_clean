// Yeni katalog taleplerini okur, MARC21 XML üretir, klasöre yazar.
// Siteye kayıt yazmaz: Fulfill, PUT ve DELETE çağrılmaz. Yalnız liste ve arama okunur.
(function () {
  'use strict';
  if (window.__motoMarc) return;
  window.__motoMarc = 1;
  const MM = window.MotoMarc;
  if (!MM) return;

  const PAGE_SIZE = 50;
  const PART_SIZE = 50;
  const REG_KEY = 'moto-marc-isler';
  const TAB_KEY = 'moto-marc-sekme';
  const SET_KEY = 'moto-marc-ayar';

  let last = null;
  let pageItems = [];
  let pageCount = 0;
  let running = false;
  let stopFlag = false;
  let ws = null;
  let dirHandle = null;
  let ui = null;
  try { ws = sessionStorage.getItem(TAB_KEY); } catch { /* yok */ }

  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSend = XHR.send;
  const origHeader = XHR.setRequestHeader;

  function isList(url) {
    return /\/api\/[^?]*talep[^?]*getlist/i.test(String(url));
  }

  XHR.open = function (method, url) {
    this.__mm = { method: String(method).toUpperCase(), url: String(url), headers: {} };
    return origOpen.apply(this, arguments);
  };
  XHR.setRequestHeader = function (name, value) {
    if (this.__mm) this.__mm.headers[name] = value;
    return origHeader.apply(this, arguments);
  };
  XHR.send = function (body) {
    const r = this.__mm;
    if (r && last && r.url.includes('/api/')) {
      const k = Object.keys(r.headers).find((h) => /^authorization$/i.test(h));
      if (k && r.headers[k]) setAuth(r.headers[k]);
    }
    if (r && isList(r.url)) {
      const headers = {};
      for (const k of Object.keys(r.headers)) {
        if (/^(accept|content-type|authorization)$/i.test(k)) headers[k] = r.headers[k];
      }
      last = { method: r.method, url: r.url, headers, body: typeof body === 'string' ? body : '{}' };
      this.addEventListener('load', () => rememberPage(this));
      if (!running) {
        try {
          const hit = findWorkspace(filterKey(last.body));
          if (hit) useWorkspace(hit);
        } catch { /* gövde JSON değil */ }
      }
      refresh();
    }
    return origSend.apply(this, arguments);
  };

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const pending = origFetch.apply(this, arguments);
    if (isList(url)) {
      pending.then((res) => {
        res.clone().json().then((j) => {
          const items = j.items || j.data?.items;
          if (Array.isArray(items)) holdPage(items, j.count ?? j.data?.count);
        }).catch(() => {});
      }).catch(() => {});
    }
    return pending;
  };

  function holdPage(items, count) {
    pageItems = items;
    if (Number(count) > 0) pageCount = Number(count);
    if (!running) say(pageCount
      ? `Bu süzgeçte ${pageCount} talep var. "Tümünü üret" hepsini arar; 50 kayıtta durmaz.`
      : `Bu sayfada ${items.length} talep var.`);
    refresh();
  }
  function rememberPage(xhr) {
    if (xhr.status !== 200) return;
    try {
      const j = JSON.parse(xhr.responseText || '');
      const items = j.items || j.data?.items;
      if (Array.isArray(items)) holdPage(items, j.count ?? j.data?.count);
    } catch { /* liste değil */ }
  }

  function selectedItems() {
    const head = document.querySelector('thead input.row-checkbox');
    const table = head && head.closest('table');
    const rows = [...(table ? table.querySelectorAll('tbody tr') : document.querySelectorAll('table tbody tr'))];
    if (!pageItems.length) return { error: 'Sayfayı bir kez yenileyin. Tablo görününce satırları işaretleyin.' };
    if (rows.length && rows.length !== pageItems.length) return { error: 'Tablo ile listedeki sayfa uyuşmuyor. Sayfayı yenileyip yeniden işaretleyin.' };
    const items = [];
    rows.forEach((tr, i) => {
      const box = tr.querySelector('input.row-checkbox');
      if (box && box.checked && pageItems[i]) items.push(pageItems[i]);
    });
    if (!items.length) return { error: 'Seçili satır yok. 20 işaretlerseniz 20, 50 işaretlerseniz 50 talep aranır.' };
    return { items };
  }

  function ensureWorkspace() {
    if (ws && registry()[ws]) return;
    const key = last ? filterKey(last.body) : 'secim';
    let name = findWorkspace(key);
    if (!name) {
      name = 'moto-marc-secim';
      const r = registry();
      r[name] = { key, label: labelOf(last && last.body) || 'Seçilen talepler' };
      saveRegistry(r);
    }
    useWorkspace(name);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function setAuth(value) {
    if (!last) return;
    const k = Object.keys(last.headers).find((h) => /^authorization$/i.test(h)) || 'Authorization';
    last.headers[k] = value;
  }
  let refreshing = null;
  function refreshAuth() {
    refreshing ||= (async () => {
      try {
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const r = await fetch(new URL('/api/Auth/RefreshToken', location.origin), { credentials: 'include' });
            if (r.ok) {
              const j = await r.json();
              const t = (j?.accessToken ?? j?.AccessToken)?.token;
              if (t) {
                const old = Object.entries(last?.headers || {}).find(([h]) => /^authorization$/i.test(h))?.[1] || '';
                setAuth(/\s/.test(old) ? old.replace(/\S+$/, t) : 'Bearer ' + t);
                return true;
              }
            }
          } catch { /* yeniden dene */ }
          if (attempt < 3) await sleep(1500 * attempt);
        }
        return false;
      } finally {
        setTimeout(() => { refreshing = null; }, 0);
      }
    })();
    return refreshing;
  }

  function apiRoot() {
    const path = new URL(last.url, location.origin).pathname;
    const m = path.match(/^(.*\/api\/[^/]+)\//i);
    return m ? m[1] : '/api/KatalogTalepleri';
  }

  function apiOnce(method, path, body) {
    return new Promise((res, rej) => {
      const x = new XMLHttpRequest();
      origOpen.call(x, method, new URL(path, location.origin).toString());
      for (const [k, v] of Object.entries(last.headers)) {
        if (method === 'GET' && /^content-type$/i.test(k)) continue;
        origHeader.call(x, k, v);
      }
      if (body != null) origHeader.call(x, 'Content-Type', 'application/json');
      x.timeout = 90000;
      x.onload = () => {
        if (x.status === 401 || x.status === 403) return rej(Object.assign(new Error('oturum'), { auth: true, status: x.status }));
        if (x.status < 200 || x.status >= 300) return rej(Object.assign(new Error('Sunucu ' + x.status), { status: x.status }));
        try { res(x.responseText ? JSON.parse(x.responseText) : {}); }
        catch { rej(new Error('Beklenmeyen cevap')); }
      };
      x.onerror = () => rej(Object.assign(new Error('Bağlantı hatası'), { status: 0 }));
      x.ontimeout = () => rej(Object.assign(new Error('Zaman aşımı'), { status: 504 }));
      origSend.call(x, body == null ? null : JSON.stringify(body));
    });
  }
  async function api(method, path, body) {
    let renewed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await apiOnce(method, path, body);
      } catch (e) {
        if (e.auth && !renewed && await refreshAuth()) { renewed = true; attempt--; continue; }
        if (e.auth || (e.status && e.status < 500) || attempt === 2 || stopFlag) throw e;
        say(`${e.message}. ${[5, 15, 30][attempt]} sn sonra yeniden deneniyor…`);
        await sleep([5000, 15000, 30000][attempt]);
      }
    }
  }

  function listRequest(pageIndex, body) {
    const u = new URL(last.url, location.origin);
    u.searchParams.set('PageIndex', pageIndex);
    u.searchParams.set('PageSize', PAGE_SIZE);
    const method = last.method === 'GET' ? 'GET' : 'POST';
    const sent = method === 'GET' ? null : JSON.parse(body);
    return apiOnce(method, u.pathname + u.search, sent).then((j) => {
      const items = j.items || j.data?.items;
      if (!Array.isArray(items)) throw new Error('Beklenmeyen cevap');
      return { items, pages: j.pages ?? j.data?.pages ?? 1, count: j.count ?? j.data?.count ?? items.length };
    });
  }
  async function listRetry(pageIndex, body) {
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      try { return await listRequest(pageIndex, body); }
      catch (e) {
        if (e.auth && !renewed && await refreshAuth()) { renewed = true; attempt--; continue; }
        if (e.auth || attempt >= 4 || stopFlag) throw e;
        say(`${e.message}. ${attempt * 5} sn sonra yeniden deneniyor…`);
        await sleep(attempt * 5000);
      }
    }
  }
  function sortedBody(raw, withId) {
    const b = JSON.parse(raw || '{}');
    b.sort = [{ field: 'TalepTarihi', dir: 'asc' }];
    if (withId) b.sort.push({ field: 'Id', dir: 'asc' });
    return JSON.stringify(b);
  }
  function filterKey(raw) {
    return JSON.stringify(JSON.parse(raw || '{}').filter || null);
  }
  function labelOf(rawBody) {
    const out = [];
    const walk = (v) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        if ('value' in v && typeof v.value === 'string' && !/^\s*\d*\s*$/.test(v.value)) out.push(v.value.trim());
        Object.values(v).forEach((x) => typeof x === 'object' && walk(x));
      }
    };
    try { walk(JSON.parse(rawBody || '{}').filter); } catch { /* yok */ }
    return [...new Set(out)].join(' · ') || 'Filtresiz liste';
  }

  const registry = () => { try { return JSON.parse(localStorage.getItem(REG_KEY)) || {}; } catch { return {}; } };
  const saveRegistry = (r) => localStorage.setItem(REG_KEY, JSON.stringify(r));
  const findWorkspace = (key) => Object.entries(registry()).find(([, v]) => v.key === key)?.[0] || null;
  function useWorkspace(name) {
    if (running || ws === name) return;
    ws = name;
    dbPromise = null;
    try { name ? sessionStorage.setItem(TAB_KEY, name) : sessionStorage.removeItem(TAB_KEY); } catch { /* yok */ }
  }
  const wsLabel = () => (ws && registry()[ws]?.label) || '';
  if (ws && !registry()[ws]) ws = null;

  let dbPromise;
  function db() {
    dbPromise ||= new Promise((res, rej) => {
      const q = indexedDB.open('moto-marc', 1);
      q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains('kv')) q.result.createObjectStore('kv'); };
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    return dbPromise;
  }
  function kvGet(key) {
    return db().then((d) => new Promise((res, rej) => {
      const r = d.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  }
  function kvSet(key, value) {
    return db().then((d) => new Promise((res, rej) => {
      const t = d.transaction('kv', 'readwrite');
      t.objectStore('kv').put(value, key);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    }));
  }
  function kvDel(key) {
    return db().then((d) => new Promise((res, rej) => {
      const t = d.transaction('kv', 'readwrite');
      t.objectStore('kv').delete(key);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    }));
  }
  const kState = () => `state:${ws}`;
  const kIds = () => `ids:${ws}`;
  const kRow = (id) => `row:${ws}:${id}`;
  const kDone = (id) => `done:${ws}:${id}`;
  const kReport = () => `report:${ws}`;
  const kFps = () => `fps:${ws}`;

  function setting(name) {
    try { return { ...{ asgari: false }, ...JSON.parse(localStorage.getItem(SET_KEY) || '{}') }[name]; }
    catch { return name === 'asgari' ? false : undefined; }
  }
  function saveSetting(name, value) {
    const cur = (() => { try { return JSON.parse(localStorage.getItem(SET_KEY)) || {}; } catch { return {}; } })();
    cur[name] = value;
    localStorage.setItem(SET_KEY, JSON.stringify(cur));
  }

  function say(text) {
    if (ui?.msg) ui.msg.textContent = text;
  }

  async function exclusive(fn) {
    if (!ws) return say('Önce listeyi yakalayın: okul adını arayıp talep sekmesine tıklayın.');
    if (running) return;
    return navigator.locks.request('moto-marc:' + ws, { ifAvailable: true }, async (lock) => {
      if (!lock) return say(`"${wsLabel()}" için başka bir sekmede iş sürüyor.`);
      return fn();
    });
  }

  async function loadList() {
    if (!last) return say('Önce talep listesini açın ve bir sekmeye tıklayın.');
    const key = filterKey(last.body);
    let name = findWorkspace(key);
    if (!name) {
      name = 'moto-marc-' + Date.now().toString(36);
      const r = registry();
      r[name] = { key, label: labelOf(last.body) };
      saveRegistry(r);
    }
    useWorkspace(name);
    return exclusive(() => loadHere(key));
  }

  async function loadHere(key) {
    running = true;
    stopFlag = false;
    refresh();
    try {
      let state = await kvGet(kState()) || null;
      if (state && state.key !== key) {
        if (!confirm(`"${wsLabel()}" için kayıtlı liste var. Silinip bu süzgeçten yeniden alınsın mı?`)) return;
        await clearWorkspace();
        state = null;
      }
      if (state?.done) {
        if (!confirm('Liste daha önce alındı. Baştan okunsun mu? Üretilmiş XML parmak izleri durur.')) return;
        state = { ...state, next: 0, done: false, pages: null };
        await kvSet(kIds(), []);
      }
      if (!state) {
        let body = sortedBody(last.body, true);
        try { await listRequest(0, body); } catch (e) {
          if (e.auth) throw e;
          body = sortedBody(last.body, false);
        }
        state = { key, body, next: 0, pages: null, count: null, done: false, seq: 0, part: 1, partCount: 0, made: 0, dup: 0, miss: 0 };
        await kvSet(kIds(), []);
      }
      const ids = await kvGet(kIds()) || [];
      while (!stopFlag) {
        const j = await listRetry(state.next, state.body);
        state.pages = j.pages;
        state.count = j.count;
        for (const item of j.items) {
          const id = String(item.id ?? item.Id ?? '');
          if (!id || ids.includes(id)) continue;
          ids.push(id);
          await kvSet(kRow(id), item);
        }
        state.next += 1;
        state.done = state.next >= state.pages || j.items.length === 0;
        await kvSet(kIds(), ids);
        await kvSet(kState(), state);
        say(`Sayfa ${state.next} / ${state.pages || '?'} · ${ids.length} talep`);
        if (state.done) break;
        await sleep(120);
      }
      if (!state.done) say('Liste durdu. "Listeyi al" kaldığı yerden sürer.');
      else say(`Liste hazır: ${ids.length} talep. "Sonraki 50 üret" ile MARC yazılır.`);
    } catch (e) {
      say(e.auth ? 'Oturum doldu. Sayfayı yenileyip yeniden girin, sonra "Listeyi al".' : `Durdu: ${e.message}`);
    } finally {
      running = false;
      refresh();
    }
  }

  async function clearWorkspace() {
    const ids = await kvGet(kIds()) || [];
    for (const id of ids) { await kvDel(kRow(id)); await kvDel(kDone(id)); }
    for (const fp of await kvGet(kFps()) || []) await kvDel('fp:' + fp);
    await kvDel(kIds());
    await kvDel(kState());
    await kvDel(kReport());
    await kvDel(kFps());
  }

  const extPending = new Map();
  let extSeq = 0;
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.source !== 'moto-marc-ext' || d.type !== 'fetch-json') return;
    const done = extPending.get(d.id);
    if (!done) return;
    extPending.delete(d.id);
    done(d.res || { ok: false, error: 'boş cevap' });
  });
  function extFetch(spec) {
    const id = ++extSeq;
    return new Promise((resolve) => {
      const t = setTimeout(() => { extPending.delete(id); resolve({ ok: false, error: 'zaman aşımı' }); }, 12000);
      extPending.set(id, (res) => { clearTimeout(t); resolve(res); });
      window.postMessage({ source: 'moto-marc-page', type: 'fetch-json', id, ...spec }, '*');
    });
  }
  function extJson(url) {
    return extFetch({ url, accept: 'application/json' });
  }

  async function catalogItems(req) {
    const items = [];
    if (req.isbn?.valid) {
      const j = await api('POST', '/api/Kataloglar/GetList/ByDynamic?PageIndex=0&PageSize=20', { filter: { field: 'Isbn', operator: 'eq', value: req.isbn.i13 } });
      items.push(...(j.items || []));
    }
    return items;
  }

  async function kohaSources(id, req) {
    const paths = [`${apiRoot()}/${encodeURIComponent(id)}/SearchKtb?limit=20`];
    if (!paths[0].includes('/api/KatalogTalepleri/')) paths.push(`/api/KatalogTalepleri/${encodeURIComponent(id)}/SearchKtb?limit=20`);
    let j = null;
    let error = '';
    for (const path of paths) {
      try { j = await api('GET', path); break; }
      catch (e) {
        error = e.message;
        if (e.auth) throw e;
        if (e.status === 404) continue;
        break;
      }
    }
    if (!j) return { sources: [], error };
    const raw = [...(j.isbnEslesenleri || []), ...(j.baslikEslesenleri || [])];
    const sources = raw.map((item) => MM.sourceFromKoha(item)).filter((s) => s.title);
    return { sources, error: '' };
  }

  function kasifBody(term, fld) {
    return JSON.stringify({
      sorgu: term, yazar: '', dergi: '', konu: '', dil: '', baslangic: '1',
      yayinyil: '', yayinbityil: '', detay: '', aramatip: '', detayliara: '0', aramayonu: '',
      makale_yazar: '', sadeceyazardergi: '', dergiid: '', dosyayaz: '', yazarid: '',
      mattur: '', fld: String(fld), Cond: '', NvBar: '0', YEvi: '', YilFlt: '', MatN: '5',
      fld2: '', fld3: '', Cond3: '',
    });
  }
  function tokatUrl(host, keyword, field) {
    const q = new URLSearchParams({
      _f: '1', the_page: '1', cwid: '2', keyword, tokat_search_field: String(field), order: '0', command: 'Tara',
    });
    return `https://${host}/?${q}`;
  }
  async function kasifSources(term, fld) {
    const res = await extFetch({
      url: 'https://kasif.mkutup.gov.tr/OpacArama.aspx/IcerikGetir',
      method: 'POST', body: kasifBody(term, fld), accept: 'application/json',
    });
    return res.ok ? MM.parseKasif(res.json) : [];
  }
  async function tokatSources(keyword, field) {
    for (const host of ['toplukatalog.tr', 'www.toplukatalog.gov.tr']) {
      const res = await extFetch({ url: tokatUrl(host, keyword, field), accept: 'text/html' });
      const html = res.ok ? (res.text || '') : '';
      if (html.includes('result_headers')) return MM.parseTokat(html);
    }
    return [];
  }
  async function milliSources(term) {
    const listUrl = 'https://dijital-kutuphane.mkutup.gov.tr/tr/books/catalog/list/?BooksCatalogListPageNo=1&BookCatalogSearchCriteria=' + encodeURIComponent(term);
    const res = await extFetch({ url: listUrl, accept: 'text/html' });
    if (!res.ok || !res.text) return [];
    const rows = MM.parseMilliList(res.text);
    const sources = [];
    for (const row of rows.slice(0, 2)) {
      const path = row.path.includes('?') ? row.path : `${row.path}?SearchType=1`;
      const detail = await extFetch({ url: 'https://dijital-kutuphane.mkutup.gov.tr' + path, accept: 'text/html' });
      const src = detail.ok ? MM.sourceFromMilliDetail(detail.text || '') : null;
      if (src) {
        if (!src.authors.length && row.author) src.authors = [{ name: row.author, role: 'yazar' }];
        sources.push(src);
      } else if (row.title) {
        sources.push({ ...MM.parseKasif({ d: [{ ArananKelime: row.title, YazLstEach: row.author ? [{ yazaradi: row.author }] : [] }] })[0] });
      }
    }
    return sources.filter((s) => s && s.title);
  }
  async function publisherSources(req) {
    const q = req.title || (req.isbn?.valid ? req.isbn.i13 : '');
    const url = MM.publisherQuery(req.publisher, q);
    if (!url) return [];
    const res = await extFetch({ url, accept: 'text/html' });
    return res.ok ? MM.parsePublisherPage(res.text || '', req.publisher) : [];
  }
  async function webSources(req) {
    const sources = [];
    const queries = [];
    if (req.isbn?.valid) queries.push({ g: 'isbn:' + req.isbn.i13, o: 'isbn=' + encodeURIComponent(req.isbn.i13) });
    if (req.title) {
      const g = [`intitle:${req.title}`];
      if (req.author) g.push(`inauthor:${req.author}`);
      queries.push({ g: g.join('+'), o: `title=${encodeURIComponent(req.title)}${req.author ? '&author=' + encodeURIComponent(req.author) : ''}` });
    }
    for (const q of queries.slice(0, 2)) {
      if (stopFlag) break;
      const g = await extJson('https://www.googleapis.com/books/v1/volumes?q=' + encodeURIComponent(q.g) + '&maxResults=5');
      if (g.ok) for (const item of g.json.items || []) sources.push(MM.sourceFromGoogle(item));
      const o = await extJson('https://openlibrary.org/search.json?' + q.o + '&limit=5');
      if (o.ok) for (const doc of o.json.docs || []) sources.push(MM.sourceFromOpenLibrary(doc));
      if (sources.length) break;
    }
    return sources.filter((s) => s.title);
  }
  async function gather(jobs) {
    const batches = await Promise.all(jobs.map(async (job) => {
      try { return await job(); }
      catch { return []; }
    }));
    return batches.flat().filter((s) => s && s.title);
  }
  async function externalSources(req) {
    const term = req.isbn?.valid ? req.isbn.i13 : req.title;
    const fld = req.isbn?.valid ? '4' : '1';
    const tokatField = req.isbn?.valid ? '4' : '2';
    let sources = await gather([
      () => publisherSources(req),
      () => (term ? kasifSources(term, fld) : []),
      () => (term ? tokatSources(term, tokatField) : []),
      () => (term ? milliSources(term) : []),
    ]);
    const hit = () => sources.some((s) => MM.titlesMatch(req.title, s.title) || (req.isbn?.valid && s.isbn === req.isbn.i13));
    if (req.isbn?.valid && req.title && !hit() && !stopFlag) {
      sources = sources.concat(await gather([
        () => kasifSources(req.title, '1'),
        () => tokatSources(req.title, '2'),
      ]));
    }
    if (!hit() && !stopFlag) sources = sources.concat(await webSources(req));
    return sources.filter((s) => s.title);
  }

  function downloadBlob(bytes, name, type) {
    const blob = new Blob([bytes], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  }

  async function writeText(dir, name, text, type) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(new Blob([text], { type }));
    await w.close();
  }

  async function pickDir() {
    if (typeof showDirectoryPicker !== 'function') return null;
    dirHandle = await showDirectoryPicker({ mode: 'readwrite', id: 'moto-marc' });
    await kvSet('dir', dirHandle);
    return dirHandle;
  }
  async function readyDir() {
    if (!dirHandle?.queryPermission) return dirHandle || null;
    try {
      let perm = await dirHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') perm = await dirHandle.requestPermission({ mode: 'readwrite' });
      return perm === 'granted' ? dirHandle : null;
    } catch {
      return null;
    }
  }
  async function schoolDir() {
    const root = await readyDir();
    if (!root) return null;
    return root.getDirectoryHandle(MM.schoolSlug(wsLabel()), { create: true });
  }

  async function produce(limit) {
    if (!ws) return say('Önce "Listeyi al".');
    const state = await kvGet(kState());
    if (!state?.done) return say('Önce "Listeyi al" ile liste tamamlansın.');
    running = true;
    stopFlag = false;
    refresh();
    const memory = new Map();
    state.files ||= {};
    try {
      const ids = await kvGet(kIds()) || [];
      const todo = [];
      for (const id of ids) {
        const done = await kvGet(kDone(id));
        if (done && (done.status === 'oluşturuldu' || done.status === 'tekrar')) continue;
        todo.push(id);
        if (limit && todo.length >= limit) break;
      }
      if (!todo.length) return say('İşlenecek talep kalmadı. Doğrulanamayanlar için "Yeniden dene".');
      const report = await kvGet(kReport()) || [];
      const fps = new Set(await kvGet(kFps()) || []);
      const school = await schoolDir();
      let n = 0;
      for (const id of todo) {
        if (stopFlag) break;
        n += 1;
        const item = await kvGet(kRow(id));
        const req = MM.normalizeRequest(item || { id });
        say(`${n} / ${todo.length} · ${req.title || id}`);
        let row;
        try { row = await one(req, state, fps); }
        catch (e) {
          if (e.auth) throw e;
          row = { status: 'doğrulanamadı', title: req.title, isbn: '', corrections: [], warnings: [e.message], file: '' };
        }
        if (row.status === 'oluşturuldu') {
          state.seq = (state.seq || 0) + 1;
          state.part = state.part || 1;
          state.partCount = state.partCount || 0;
          const file = MM.fileName(state.seq, row.title);
          row.file = file;
          row.seq = state.seq;
          const part = state.part;
          const bucket = memory.get(part) || [];
          bucket.push({ name: file, data: row.xml });
          memory.set(part, bucket);
          state.files[part] = [...(state.files[part] || []), file];
          if (school) {
            const partDir = await school.getDirectoryHandle(partName(part), { create: true });
            await writeText(partDir, file, row.xml, 'application/xml');
          }
          await kvSet('fp:' + row.fingerprint, { file, ws, title: row.title });
          fps.add(row.fingerprint);
          await kvSet(kFps(), [...fps]);
          state.partCount += 1;
          if (state.partCount >= PART_SIZE) {
            if (school) await zipPart(school, part, state.files[part]);
            else downloadBlob(MM.zipStore(memory.get(part)), `${MM.schoolSlug(wsLabel())}-${partName(part)}.zip`, 'application/zip');
            memory.delete(part);
            state.part += 1;
            state.partCount = 0;
          }
        }
        const line = [row.seq || '', id, row.isbn || '', row.title || '', row.status, (row.corrections || []).join(' | '), (row.warnings || []).join(' | ')];
        const at = report.findIndex((r) => String(r[1]) === id);
        if (at >= 0) report[at] = line;
        else report.push(line);
        await kvSet(kDone(id), { status: row.status, file: row.file || '', fingerprint: row.fingerprint || '' });
        await kvSet(kState(), state);
        await sleep(150);
      }
      await kvSet(kReport(), report);
      const csv = MM.csvDocument(report);
      const totals = await countDone();
      if (school) {
        await writeText(school, '_rapor.csv', csv, 'text/csv');
        for (const [part, names] of Object.entries(state.files || {})) {
          if (names.length) await zipPart(school, part, names);
        }
      } else {
        for (const [part, files] of memory) {
          const zip = MM.zipStore([...files, { name: '_rapor.csv', data: csv }]);
          downloadBlob(zip, `${MM.schoolSlug(wsLabel())}-${partName(part)}.zip`, 'application/zip');
        }
        if (!memory.size) downloadBlob(new TextEncoder().encode(csv), `${MM.schoolSlug(wsLabel())}-_rapor.csv`, 'text/csv');
      }
      say(stopFlag
        ? 'Durdu. Yeniden basınca kaldığı talepten sürer.'
        : `Bitti. Oluşan: ${totals.made} · tekrar: ${totals.dup} · doğrulanamayan: ${totals.miss}. Siteye yazılmadı.`);
    } catch (e) {
      say(e.auth ? 'Oturum doldu. Yeniden girip devam edin.' : `Durdu: ${e.message}`);
    } finally {
      running = false;
      refresh();
    }
  }

  function partName(part) {
    return 'parca' + String(part).padStart(2, '0');
  }
  async function zipPart(school, part, names) {
    if (!names?.length) return;
    const partDir = await school.getDirectoryHandle(partName(part), { create: true });
    const files = [];
    for (const name of names) {
      try {
        const fh = await partDir.getFileHandle(name);
        files.push({ name, data: await (await fh.getFile()).text() });
      } catch { /* klasöre yazılmamış eski ad */ }
    }
    if (!files.length) return;
    const zip = MM.zipStore(files);
    const out = await school.getFileHandle(partName(part) + '.zip', { create: true });
    const w = await out.createWritable();
    await w.write(new Blob([zip], { type: 'application/zip' }));
    await w.close();
  }
  async function countDone() {
    const ids = await kvGet(kIds()) || [];
    const t = { made: 0, dup: 0, miss: 0, left: 0 };
    for (const id of ids) {
      const d = await kvGet(kDone(id));
      if (!d) t.left += 1;
      else if (d.status === 'oluşturuldu') t.made += 1;
      else if (d.status === 'tekrar') t.dup += 1;
      else if (d.status === 'doğrulanamadı') t.miss += 1;
      else t.left += 1;
    }
    return t;
  }

  async function one(req, state, fps) {
    const warnings = [];
    let catalog = [];
    try { catalog = await catalogItems(req); }
    catch (e) { if (e.auth) throw e; warnings.push('Katalog taraması yapılamadı'); }
    const koha = await kohaSources(req.id, req);
    if (koha.error) warnings.push('Koha: ' + koha.error.slice(0, 80));
    let sources = koha.sources;
    let result = MM.assess(req, sources, { asgari: false });
    if (result.status !== 'oluşturuldu' && !stopFlag) {
      try { sources = sources.concat(await externalSources(req)); }
      catch (e) { warnings.push('Dış arama yapılamadı'); }
      if (req.isbn?.valid && !sources.some((s) => (s.from === 'milli' || s.from === 'tokat' || s.from === 'yayinevi') && s.isbn === req.isbn.i13)) {
        warnings.push('ISBN Türkiye Ajansı e-Devlet ile kapalı; numara KAŞİF ve TO-KAT ISBN alanında arandı');
      }
      if (req.publisher && !MM.publisherQuery(req.publisher, req.title || 'kitap')) {
        warnings.push('Bu yayınevinin sitesi için açık arama adresi yok');
      }
      result = MM.assess(req, sources, { asgari: setting('asgari') });
    }
    result.warnings = [...warnings, ...(result.warnings || [])];
    if (result.status !== 'oluşturuldu') return result;
    const note = MM.catalogIsbnNote(catalog, result);
    if (note) result.warnings.push(note);
    if (MM.catalogIsDuplicate(catalog, result)) {
      return { ...result, status: 'tekrar', xml: '', warnings: [...result.warnings, 'Otomasyon kataloğunda aynı baskı var'] };
    }
    if (result.fingerprint && (fps.has(result.fingerprint) || await kvGet('fp:' + result.fingerprint))) {
      const prev = await kvGet('fp:' + result.fingerprint);
      return { ...result, status: 'tekrar', xml: '', warnings: [...result.warnings, `Daha önce üretildi${prev?.file ? ' (' + prev.file + ')' : ''}`] };
    }
    return result;
  }

  function createdFromReport(report) {
    return MM.createdCsv((report || []).filter((r) => r[4] === 'oluşturuldu').map((r) => [r[0], r[2], r[3]]));
  }

  async function produceAll() {
    if (!last) return say('Sayfayı yenileyin. Sekme açılınca listenin tamamı yakalanır.');
    ensureWorkspace();
    return exclusive(() => runAll());
  }

  async function runAll() {
    running = true;
    stopFlag = false;
    refresh();
    const key = filterKey(last.body);
    const memory = new Map();
    let state = await kvGet(kState()) || { seq: 0, part: 1, partCount: 0, files: {} };
    state.files ||= {};
    state.seq = state.seq || 0;
    state.part = state.part || 1;
    state.partCount = state.partCount || 0;
    let report = [];
    let fps = new Set();
    let school = null;
    try {
      if (state.mode === 'all' && state.key && state.key !== key) {
        if (!confirm('Başka bir süzgecin kaydı duruyor. Silinip bu sekmenin tüm talepleri baştan aransın mı? Klasördeki dosyalar durur.')) return;
        await clearWorkspace();
        state = { seq: 0, part: 1, partCount: 0, files: {} };
      }
      if (state.mode === 'all' && state.key === key && state.finished) {
        say(`Bu sekmedeki ${state.count || ''} talep daha önce tarandı. Baştan almak için "Üretim kaydını sil"e basın.`);
        return;
      }
      let body = state.mode === 'all' && state.key === key && state.body ? state.body : null;
      let pending = null;
      if (!body) {
        body = sortedBody(last.body, true);
        try { pending = await listRetry(0, body); }
        catch (e) {
          if (e.auth) throw e;
          body = sortedBody(last.body, false);
          pending = await listRetry(0, body);
        }
        const total = pending.count || pending.items.length;
        if (!confirm(`Bu sekmede ${total} talep var. Hepsi sırayla aranacak. Dosyalar 50'şer parçaya yazılır; iş 50 kayıtta durmaz. Başlasın mı?`)) return;
        state = { ...state, mode: 'all', key, body, next: 0, pages: pending.pages, count: total, finished: false };
      } else if (state.next > 0) {
        const left = (state.count || 0) - state.next * PAGE_SIZE;
        if (!confirm(`Kaldığı yer sayfa ${state.next + 1} / ${state.pages || '?'}. Kalan yaklaşık ${left > 0 ? left : 'talep'} sürdürülsün mü?`)) return;
      }
      report = await kvGet(kReport()) || [];
      fps = new Set(await kvGet(kFps()) || []);
      school = await schoolDir();
      const atById = new Map(report.map((r, i) => [String(r[1]), i]));
      let pageIndex = state.next || 0;
      let looked = pageIndex * PAGE_SIZE;
      say(`Tüm liste aranıyor. ${state.count || '?'} talep, 50 kayıtta durmaz.`);
      while (!stopFlag) {
        const j = pending || await listRetry(pageIndex, state.body);
        pending = null;
        state.pages = j.pages || state.pages;
        state.count = j.count || state.count;
        for (const item of j.items) {
          if (stopFlag) break;
          const req = MM.normalizeRequest(item);
          const id = String(req.id || '');
          looked += 1;
          if (id) {
            const done = await kvGet(kDone(id));
            if (done && (done.status === 'oluşturuldu' || done.status === 'tekrar')) continue;
          }
          say(`Sayfa ${pageIndex + 1} / ${state.pages || '?'} · ${looked} / ${state.count || '?'}\n${req.title || id}`);
          let row;
          try { row = await one(req, state, fps); }
          catch (e) {
            if (e.auth) throw e;
            row = { status: 'doğrulanamadı', title: req.title, isbn: '', corrections: [], warnings: [e.message], file: '' };
          }
          if (row.status === 'oluşturuldu') {
            state.seq += 1;
            const file = MM.fileName(state.seq, row.title);
            row.file = file;
            row.seq = state.seq;
            const part = state.part;
            const bucket = memory.get(part) || [];
            bucket.push({ name: file, data: row.xml });
            memory.set(part, bucket);
            state.files[part] = [...(state.files[part] || []), file];
            if (school) {
              const partDir = await school.getDirectoryHandle(partName(part), { create: true });
              await writeText(partDir, file, row.xml, 'application/xml');
            }
            await kvSet('fp:' + row.fingerprint, { file, ws, title: row.title });
            fps.add(row.fingerprint);
            await kvSet(kFps(), [...fps]);
            state.partCount += 1;
            if (state.partCount >= PART_SIZE) {
              if (school) await zipPart(school, part, state.files[part]);
              else downloadBlob(MM.zipStore(memory.get(part)), `${MM.schoolSlug(wsLabel())}-${partName(part)}.zip`, 'application/zip');
              memory.delete(part);
              state.part += 1;
              state.partCount = 0;
            }
          }
          const line = [row.seq || '', id, row.isbn || '', row.title || '', row.status, (row.corrections || []).join(' | '), (row.warnings || []).join(' | ')];
          if (id && atById.has(id)) report[atById.get(id)] = line;
          else {
            if (id) atById.set(id, report.length);
            report.push(line);
          }
          if (id) await kvSet(kDone(id), { status: row.status, file: row.file || '', fingerprint: row.fingerprint || '' });
          await kvSet(kState(), state);
          await sleep(150);
        }
        if (stopFlag) break;
        pageIndex += 1;
        state.next = pageIndex;
        state.finished = pageIndex >= (state.pages || 1) || j.items.length === 0;
        await kvSet(kState(), state);
        await kvSet(kReport(), report);
        if (school) {
          await writeText(school, '_rapor.csv', MM.csvDocument(report), 'text/csv');
          await writeText(school, '_olusan.csv', createdFromReport(report), 'text/csv');
        }
        if (state.finished) break;
        await sleep(120);
      }
      await kvSet(kReport(), report);
      const csv = MM.csvDocument(report);
      const createdDoc = createdFromReport(report);
      const created = report.filter((r) => r[4] === 'oluşturuldu');
      const tekrar = report.filter((r) => r[4] === 'tekrar').length;
      const miss = report.filter((r) => r[4] === 'doğrulanamadı').length;
      const tail = created.slice(-15).map((r) => `${r[0]}. ${r[2] || 'ISBN yok'} · ${r[3] || ''}`).join('\n');
      if (school) {
        await writeText(school, '_rapor.csv', csv, 'text/csv');
        await writeText(school, '_olusan.csv', createdDoc, 'text/csv');
        for (const [part, names] of Object.entries(state.files || {})) {
          if (names.length) await zipPart(school, part, names);
        }
      } else if (memory.size) {
        for (const [part, files] of memory) {
          downloadBlob(MM.zipStore([...files, { name: '_rapor.csv', data: csv }, { name: '_olusan.csv', data: createdDoc }]), `${MM.schoolSlug(wsLabel())}-${partName(part)}.zip`, 'application/zip');
        }
      } else {
        downloadBlob(new TextEncoder().encode(createdDoc), `${MM.schoolSlug(wsLabel())}-_olusan.csv`, 'text/csv');
      }
      say((stopFlag ? `Durdu. Sayfa ${state.next + 1}. "Tümünü üret" kaldığı yerden sürer.\n` : `Bitti. ${state.count || report.length} talep tarandı.\n`)
        + `${created.length} oluşturuldu, ${tekrar} tekrar, ${miss} doğrulanamadı.`
        + (tail ? `\n\nSon oluşanlar:\n${tail}\n\nTamamı klasörde _olusan.csv` : ''));
    } catch (e) {
      say(e.auth ? 'Oturum doldu. Yeniden girip "Tümünü üret"e basın; kaldığı sayfadan sürer.' : `Durdu: ${e.message}`);
    } finally {
      running = false;
      refresh();
    }
  }

  async function produceSelected() {
    const picked = selectedItems();
    if (picked.error) return say(picked.error);
    ensureWorkspace();
    return exclusive(() => produceItems(picked.items));
  }

  async function produceItems(items) {
    running = true;
    stopFlag = false;
    refresh();
    const memory = new Map();
    let state = await kvGet(kState()) || { seq: 0, part: 1, partCount: 0, files: {} };
    state.files ||= {};
    state.seq = state.seq || 0;
    state.part = state.part || 1;
    state.partCount = state.partCount || 0;
    try {
      const report = await kvGet(kReport()) || [];
      const fps = new Set(await kvGet(kFps()) || []);
      const school = await schoolDir();
      say(`${items.length} seçili talep aranacak. Yayınevi sitesi, KAŞİF ve TO-KAT bakılır.`);
      const made = [];
      let tekrar = 0;
      let miss = 0;
      let n = 0;
      for (const item of items) {
        if (stopFlag) break;
        n += 1;
        const req = MM.normalizeRequest(item);
        const id = req.id || String(n);
        say(`${n} / ${items.length} · ${req.title || id}`);
        let row;
        try { row = await one(req, state, fps); }
        catch (e) {
          if (e.auth) throw e;
          row = { status: 'doğrulanamadı', title: req.title, isbn: '', corrections: [], warnings: [e.message], file: '' };
        }
        if (row.status === 'tekrar') tekrar += 1;
        else if (row.status !== 'oluşturuldu') miss += 1;
        if (row.status === 'oluşturuldu') {
          state.seq += 1;
          const file = MM.fileName(state.seq, row.title);
          row.file = file;
          row.seq = state.seq;
          made.push([String(state.seq), row.isbn || '', row.title || '']);
          const part = state.part;
          const bucket = memory.get(part) || [];
          bucket.push({ name: file, data: row.xml });
          memory.set(part, bucket);
          state.files[part] = [...(state.files[part] || []), file];
          if (school) {
            const partDir = await school.getDirectoryHandle(partName(part), { create: true });
            await writeText(partDir, file, row.xml, 'application/xml');
          }
          await kvSet('fp:' + row.fingerprint, { file, ws, title: row.title });
          fps.add(row.fingerprint);
          await kvSet(kFps(), [...fps]);
          state.partCount += 1;
          if (state.partCount >= PART_SIZE) {
            if (school) await zipPart(school, part, state.files[part]);
            else downloadBlob(MM.zipStore(memory.get(part)), `${MM.schoolSlug(wsLabel())}-${partName(part)}.zip`, 'application/zip');
            memory.delete(part);
            state.part += 1;
            state.partCount = 0;
          }
        }
        const line = [row.seq || '', id, row.isbn || '', row.title || '', row.status, (row.corrections || []).join(' | '), (row.warnings || []).join(' | ')];
        const at = report.findIndex((r) => String(r[1]) === id);
        if (at >= 0) report[at] = line;
        else report.push(line);
        if (req.id) await kvSet(kDone(req.id), { status: row.status, file: row.file || '', fingerprint: row.fingerprint || '' });
        await kvSet(kState(), state);
        await sleep(150);
      }
      await kvSet(kReport(), report);
      const csv = MM.csvDocument(report);
      const createdDoc = MM.createdCsv(made);
      const createdLines = made.map((r) => `${r[0]}. ${r[1] || 'ISBN yok'} · ${r[2] || ''}`).join('\n');
      const headline = `${items.length} seçildi, ${made.length} oluşturuldu, ${tekrar} tekrar, ${miss} doğrulanamadı.`;
      if (school) {
        await writeText(school, '_rapor.csv', csv, 'text/csv');
        await writeText(school, '_olusan.csv', createdDoc, 'text/csv');
        for (const [part, names] of Object.entries(state.files || {})) {
          if (names.length) await zipPart(school, part, names);
        }
      } else if (memory.size) {
        for (const [part, files] of memory) {
          downloadBlob(MM.zipStore([...files, { name: '_rapor.csv', data: csv }, { name: '_olusan.csv', data: createdDoc }]), `${MM.schoolSlug(wsLabel())}-${partName(part)}.zip`, 'application/zip');
        }
      } else {
        downloadBlob(new TextEncoder().encode(csv), `${MM.schoolSlug(wsLabel())}-_rapor.csv`, 'text/csv');
        downloadBlob(new TextEncoder().encode(createdDoc), `${MM.schoolSlug(wsLabel())}-_olusan.csv`, 'text/csv');
      }
      say((stopFlag ? 'Durdu. İşaretli satırlar kaldığı yerden sürer.\n' : '')
        + headline
        + (createdLines ? `\n\nOluşan eserler:\n${createdLines}\n\nAynı liste klasörde _olusan.csv` : ''));
    } catch (e) {
      say(e.auth ? 'Oturum doldu. Yeniden girip seçili satırlarla devam edin.' : `Durdu: ${e.message}`);
    } finally {
      running = false;
      refresh();
    }
  }

  async function retryMisses() {
    const ids = await kvGet(kIds()) || [];
    for (const id of ids) {
      const done = await kvGet(kDone(id));
      if (done?.status === 'doğrulanamadı') await kvDel(kDone(id));
    }
    say('Doğrulanamayanlar yeniden denenecek. "Sonraki 50 üret"e basın.');
    refresh();
  }

  async function refresh() {
    if (!ui) return;
    ui.school.textContent = 'Açık sekmenin tüm talepleri';
    const marked = pageItems.length ? selectedItems() : { items: [] };
    const markedCount = marked.items ? marked.items.length : 0;
    ui.count.textContent = pageCount
      ? `Süzgeçte ${pageCount} talep · bu sayfada ${pageItems.length} · işaretli ${markedCount}`
      : (pageItems.length ? `Bu sayfada ${pageItems.length} talep` : 'Sayfayı yenileyin');
    ui.all.disabled = running;
    ui.next.disabled = running;
    ui.stop.disabled = !running;
    ui.asgari.checked = !!setting('asgari');
    ui.folder.textContent = dirHandle ? 'Klasör hazır' : 'Klasör seç';
  }

  function mount() {
    if (document.getElementById('moto-marc-host')) return;
    if (!document.body) return;
    const host = document.createElement('div');
    host.id = 'moto-marc-host';
    host.style.cssText = 'position:fixed;z-index:2147483646;right:16px;bottom:16px;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        * { box-sizing: border-box; font: 13px/1.4 system-ui, sans-serif; }
        button, label { font: inherit; }
        .tab { border: 0; background: #146c43; color: #fff; border-radius: 999px; padding: 8px 14px; cursor: pointer; }
        .panel { display: none; width: 340px; max-height: 70vh; overflow: auto; background: #fff; color: #1c1c1c; border: 1px solid #d7ddd8; border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.18); padding: 12px; margin-bottom: 8px; }
        .panel.open { display: block; }
        h2 { margin: 0 0 4px; font-size: 15px; }
        .muted { color: #526056; margin: 0 0 8px; }
        .row { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
        button.b { border: 1px solid #146c43; background: #fff; color: #146c43; border-radius: 8px; padding: 6px 8px; cursor: pointer; }
        button.b:disabled { opacity: .45; cursor: default; }
        button.go { background: #146c43; color: #fff; border-color: #146c43; }
        .msg { min-height: 2.8em; white-space: pre-wrap; }
        .opt { display: flex; gap: 6px; align-items: flex-start; margin: 8px 0; }
      </style>
      <div class="panel" data-k="panel">
        <h2>Katalog talepleri MARC</h2>
        <p class="muted" data-k="school"></p>
        <p class="muted" data-k="count"></p>
        <div class="row">
          <button class="b" data-k="folder" type="button">Klasör seç</button>
          <button class="b go" data-k="all" type="button">Tümünü üret</button>
          <button class="b" data-k="stop" type="button">Durdur</button>
        </div>
        <div class="row">
          <button class="b" data-k="next" type="button">Seçilenleri üret</button>
        </div>
        <label class="opt"><input type="checkbox" data-k="asgari"> Doğrulanamayanı listedeki bilgilerle oluştur (asgari kayıt)</label>
        <p class="msg" data-k="msg">Tümünü üret, açık sekmedeki bütün talepleri arar. 50'şer dosya yazar, 50 kayıtta durmaz.</p>
        <div class="row">
          <button class="b" data-k="wipe" type="button">Üretim kaydını sil</button>
        </div>
      </div>
      <button class="tab" data-k="tab" type="button">MARC</button>`;
    document.body.appendChild(host);
    const q = (k) => root.querySelector(`[data-k="${k}"]`);
    ui = {
      panel: q('panel'), school: q('school'), count: q('count'), msg: q('msg'),
      folder: q('folder'), all: q('all'), next: q('next'), stop: q('stop'), asgari: q('asgari'),
    };
    q('tab').onclick = () => ui.panel.classList.toggle('open');
    q('folder').onclick = async () => {
      try {
        await pickDir();
        say('Klasör hazır. "Tümünü üret" açık sekmedeki bütün talepleri arar.');
      } catch (e) {
        if (e?.name !== 'AbortError') say('Klasör açılamadı. Klasör yokken üretim ZIP indirir.');
      }
      refresh();
    };
    q('all').onclick = () => produceAll();
    q('next').onclick = () => produceSelected();
    q('stop').onclick = () => { stopFlag = true; say('Durduruluyor…'); };
    q('asgari').onchange = () => saveSetting('asgari', q('asgari').checked);
    document.addEventListener('change', (e) => {
      if (e.target && e.target.matches && e.target.matches('input.row-checkbox')) refresh();
    }, true);
    q('wipe').onclick = () => { ensureWorkspace(); exclusive(async () => {
      if (!confirm(`"${wsLabel()}" listesinin ilerleme kaydı silinsin mi? Klasördeki dosyalar durur.`)) return;
      await clearWorkspace();
      const r = registry();
      delete r[ws];
      saveRegistry(r);
      ws = null;
      try { sessionStorage.removeItem(TAB_KEY); } catch { /* yok */ }
      say('Üretim kaydı silindi. Klasördeki dosyalar durur.');
      refresh();
    }); };
    kvGet('dir').then((h) => { dirHandle = h || null; refresh(); }).catch(() => refresh());
  }

  const boot = () => mount();
  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot);
})();
