// Moto Moto — katalog taleplerini Excel'e aktarır ve katalogda eşini arar. Tek yazan işlem "Bağla"dır (onay sorar).
(function () {
  'use strict';

  // Ekip sürümü (ekip-derle.sh true yapar): dış kaynaklar (Millî Kütüphane, Kitapyurdu) yok.
  const TEAM = true;
  const SURUM = '1.63'; // derle.sh manifest ile aynı mı diye bakar
  const LIST_PATH = '/api/KatalogTalepleri/GetList/ByDynamic';
  const PAGE_SIZE = 50;          // sitenin sunduğu en büyük sayfa boyutu
  const DELAY_MS = 100;          // liste sayfaları arası bekleme
  const PACE = { start: 8, min: 2, max: 16 }; // eşleştirmede aynı anda işlenen talep: hata yoksa ve hızlanıyorsa artar, hata olursa yarıya iner
  const DB_NAME = 'talep-aktar';
  const SISTEM_DB = 'talep-aktar-sistem';
  const SISTEM_KEY = 'sistem-hazir';
  const SISTEM_BATCH = 5000; // bir dilimde alınan, karşılaştırılan ve onaylanan talep
  const SISTEM_GROUP_MAX = SISTEM_BATCH; // aynı dilimin kesin eşleşenleri tek onayda bağlanır

  // ---- Sayfanın kendi liste isteğini hatırla (oturum başlığı yalnız bellekte tutulur) ----
  let last = null; // { url, headers, body }
  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open, origSend = XHR.send, origHeader = XHR.setRequestHeader;

  XHR.open = function (method, url) {
    this.__ta = { method: String(method).toUpperCase(), url: String(url), headers: {} };
    return origOpen.apply(this, arguments);
  };
  XHR.setRequestHeader = function (name, value) {
    if (this.__ta) this.__ta.headers[name] = value;
    return origHeader.apply(this, arguments);
  };
  XHR.send = function (body) {
    const r = this.__ta;
    // Site anahtarı kendi yeniliyor; her /api/ isteğindeki güncel anahtar eklentiye de geçer.
    if (r && last && r.url.includes('/api/')) {
      const k = Object.keys(r.headers).find((h) => /^authorization$/i.test(h));
      if (k && r.headers[k]) setAuth(r.headers[k]);
    }
    if (r && r.url.includes(LIST_PATH)) {
      const headers = {};
      for (const k of Object.keys(r.headers)) {
        if (/^(accept|content-type|authorization)$/i.test(k)) headers[k] = r.headers[k];
      }
      last = { url: r.url, headers, body: typeof body === 'string' ? body : '{}' };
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

  // ---- Yardımcılar ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function setAuth(value) {
    if (!last) return;
    const k = Object.keys(last.headers).find((h) => /^authorization$/i.test(h)) || 'Authorization';
    last.headers[k] = value;
  }
  // Oturum anahtarının süresi dolunca sitenin kendi yaptığı gibi yeniler (çerezle, GET /api/Auth/RefreshToken).
  let refreshing = null;
  function refreshAuth() {
    refreshing ||= (async () => {
      try {
        // Başka sekme aynı anda yenilediyse ilk deneme reddedilebilir: çerez güncellenince bir kez daha denenir.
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
          } catch { /* ağ hatası: yeniden dene */ }
          if (attempt < 3) await sleep(1500 * attempt);
        }
        return false;
      } finally {
        setTimeout(() => { refreshing = null; }, 0);
      }
    })();
    return refreshing;
  }

  function isbnDurumu(v) {
    const d = String(v || '').replace(/[\s-]/g, '').toUpperCase();
    if (!d) return 'Boş';
    if (/^97[89]\d{10}$/.test(d)) {
      return [...d].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0) % 10 === 0 ? 'Geçerli' : 'Hatalı';
    }
    if (/^\d{9}[\dX]$/.test(d)) {
      return [...d].reduce((a, c, i) => a + (c === 'X' ? 10 : Number(c)) * (10 - i), 0) % 11 === 0 ? 'Geçerli' : 'Hatalı';
    }
    return 'Hatalı';
  }

  // Okul ve kişi bilgileri bilerek alınmaz.
  const COLUMNS = [
    ['Talep No', 'id'], ['ISBN', 'isbn'], ['ISBN Kontrol', (x) => isbnDurumu(x.isbn)],
    ['Eser Adı', 'baslik'], ['Yazar', 'yazarAdi'], ['Yayınevi', 'yayinevi'],
    ['Basım Yılı', 'basimYili'], ['Basım Sayısı', 'basimSayisi'], ['Açıklama', 'aciklama'],
    ['Durum Kodu', 'talepDurumu'], ['Talep Tarihi', 'talepTarihi'],
    ['Katalogda ISBN Eşleşme Sayısı', 'veritabaniIsbnEslesmeSayisi'], ['Tam Eşleşme', 'tamEslesmeMi'],
    ['Önerilen Eser Adı', 'onerilenKatalogBaslik'], ['Önerilen Yayınevi', 'onerilenKatalogYayinevi'],
    ['Önerilen Katalog No', 'onerilenKatalogId'], ['Bağlı Katalog No', 'katalogId'],
    ['Kütüphane', (x) => libraryOf(x).name], ['Kütüphane No', (x) => libraryOf(x).id],
  ];

  const toRow = (item) => COLUMNS.map(([, key]) => {
    const v = typeof key === 'function' ? key(item) : item[key];
    if (v === null || v === undefined) return '';
    if (typeof v === 'boolean') return v ? 'Evet' : 'Hayır';
    return v;
  });

  // ---- Okullar: her okulun (filtrenin) kendi deposu var; her sekme hangi okulda olduğunu kendisi tutar ----
  const REG_KEY = 'talep-aktar-isler';  // localStorage: { depoAdı: { key, label } }
  const TAB_KEY = 'talep-aktar-sekme';  // sessionStorage: bu sekmenin okulu
  let ws = null;
  try { ws = sessionStorage.getItem(TAB_KEY); } catch { /* yok */ }
  const registry = () => {
    try { return JSON.parse(localStorage.getItem(REG_KEY)) || {}; } catch { return {}; }
  };
  const saveRegistry = (r) => localStorage.setItem(REG_KEY, JSON.stringify(r));
  if (ws && !registry()[ws]) ws = null;
  const findWorkspace = (key) => Object.entries(registry()).find(([, v]) => v.key === key)?.[0] || null;
  // Filtredeki yazılar (okul adı gibi) okulun adı olur; yalnız rakam olanlar (durum kodu) alınmaz.
  function labelOf(rawBody) {
    const out = [];
    const walk = (v) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') { if ('value' in v && typeof v.value === 'string' && !/^\s*\d*\s*$/.test(v.value)) out.push(v.value.trim()); Object.values(v).forEach((x) => typeof x === 'object' && walk(x)); }
    };
    try { walk(JSON.parse(rawBody || '{}').filter); } catch { /* yok */ }
    return [...new Set(out)].join(' · ') || 'Filtresiz liste';
  }
  function useWorkspace(name) {
    if (running || ws === name) return;
    ws = name;
    dbPromise?.then((d) => d.close()).catch(() => {});
    dbPromise = null;
    try { name ? sessionStorage.setItem(TAB_KEY, name) : sessionStorage.removeItem(TAB_KEY); } catch { /* yok */ }
  }
  const wsLabel = () => (ws && registry()[ws]?.label) || '';
  const isSystemWs = () => !!(ws && registry()[ws]?.key === SISTEM_KEY);
  // v1.14 ve öncesinin tek deposu ("talep-aktar") silinmeden ilk okul olarak kaydedilir.
  async function adoptLegacy() {
    const r = registry();
    if (r[DB_NAME]) return;
    const names = (await indexedDB.databases?.() || []).map((d) => d.name);
    if (!names.includes(DB_NAME)) return;
    const d = await new Promise((res, rej) => { const q = indexedDB.open(DB_NAME, 1); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); q.onupgradeneeded = () => { q.result.createObjectStore('rows'); q.result.createObjectStore('meta'); }; });
    const state = await new Promise((res) => { const g = d.transaction('meta').objectStore('meta').get('state'); g.onsuccess = () => res(g.result); g.onerror = () => res(null); });
    d.close();
    if (!state?.key) return;
    const now = registry();
    if (Object.values(now).some((v) => v.key === state.key)) return;
    now[DB_NAME] = { key: state.key, label: labelOf(state.body) };
    saveRegistry(now);
  }
  // Aynı okulda iki sekme aynı anda çalışmasın.
  async function exclusive(fn) {
    if (!ws) return say('Önce okulu seçin: arama kutusuna okul adını yazıp "Beklemede"ye tıklayın, sonra "1 Talepleri al".');
    if (running) return;
    return navigator.locks.request('talep-aktar:' + ws, { ifAvailable: true }, async (lock) => {
      if (!lock) return say(`"${wsLabel()}" için başka bir sekmede iş sürüyor. Orada bitmesini bekleyin.`);
      const started = Date.now();
      try {
        return await fn();
      } finally {
        if (Date.now() - started > 4000) notifyDone(ui?.msg.textContent || '');
      }
    });
  }

  // ---- Kalıcı ara kayıt (kaldığı yerden devam için) ----
  let dbPromise;
  function db() {
    if (!ws) return Promise.reject(new Error('Okul seçilmedi'));
    dbPromise ||= new Promise((res, rej) => {
      const q = indexedDB.open(ws, 1);
      q.onupgradeneeded = () => {
        q.result.createObjectStore('rows');
        q.result.createObjectStore('meta');
      };
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    return dbPromise;
  }
  async function tx(stores, mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(stores, mode);
      const out = fn(t);
      t.oncomplete = () => res(out && out.result);
      t.onerror = t.onabort = () => rej(t.error);
    });
  }
  const getState = () => tx(['meta'], 'readonly', (t) => t.objectStore('meta').get('state'));
  const rowCount = () => tx(['rows'], 'readonly', (t) => t.objectStore('rows').count());
  const clearAll = () => tx(['rows', 'meta'], 'readwrite', (t) => {
    t.objectStore('rows').clear();
    t.objectStore('meta').clear();
  });
  // Satırlar talep numarasına göre yazılır: aynı talep iki kez eklenmez.
  const savePage = (items, state) => tx(['rows', 'meta'], 'readwrite', (t) => {
    for (const item of items) t.objectStore('rows').put(toRow(item), String(item.id));
    t.objectStore('meta').put(state, 'state');
  });

  // ---- Liste isteği ----
  function request(pageIndex, body) {
    return new Promise((res, rej) => {
      const u = new URL(last.url, location.origin);
      u.searchParams.set('PageIndex', pageIndex);
      u.searchParams.set('PageSize', PAGE_SIZE);
      const x = new XMLHttpRequest();
      origOpen.call(x, 'POST', u.toString());
      for (const [k, v] of Object.entries(last.headers)) origHeader.call(x, k, v);
      x.timeout = 120000;
      x.onload = () => {
        if (x.status === 401 || x.status === 403) return rej(Object.assign(new Error('oturum'), { auth: true }));
        if (x.status !== 200) return rej(new Error('Sunucu hatası ' + x.status));
        try {
          const j = JSON.parse(x.responseText);
          if (!Array.isArray(j.items)) throw new Error();
          res(j);
        } catch {
          rej(new Error('Beklenmeyen cevap'));
        }
      };
      x.onerror = () => rej(new Error('Bağlantı hatası'));
      x.ontimeout = () => rej(new Error('Zaman aşımı'));
      origSend.call(x, body);
    });
  }

  async function requestWithRetry(pageIndex, body) {
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      try {
        return await request(pageIndex, body);
      } catch (e) {
        if (e.auth && !renewed && await refreshAuth()) { renewed = true; attempt--; continue; }
        if (e.auth || attempt >= 4 || stopFlag) throw e;
        say(`${e.message}. ${attempt * 5} sn sonra yeniden deneniyor…`);
        await sleep(attempt * 5000);
      }
    }
  }

  // Eskiden yeniye sıralanır; böylece yeni gelen talepler sayfaları daha az kaydırır.
  function sortedBody(raw, withId) {
    const b = JSON.parse(raw || '{}');
    b.sort = [{ field: 'TalepTarihi', dir: 'asc' }];
    if (withId) b.sort.push({ field: 'Id', dir: 'asc' });
    return JSON.stringify(b);
  }
  const filterKey = (raw) => JSON.stringify(JSON.parse(raw || '{}').filter || null) + new URL(last.url, location.origin).searchParams.get('SadeceKatalogdaHazir');

  // ---- Aktarım ----
  let running = false, stopFlag = false;

  async function run(limitPages) {
    if (running) return;
    if (!last) return say('Önce sayfada bir sekmeye (ör. Beklemede) tıklayın.');
    const key = filterKey(last.body);
    let name = findWorkspace(key);
    if (!name) {
      name = DB_NAME + '-' + Date.now().toString(36);
      const r = registry();
      r[name] = { key, label: labelOf(last.body) };
      saveRegistry(r);
    }
    useWorkspace(name);
    if (ws !== name) return say('Bu sekmede iş sürüyor; okul değiştirilemedi.');
    return exclusive(() => runHere(limitPages, key));
  }

  async function runHere(limitPages, key) {
    running = true;
    stopFlag = false;
    refresh();
    try {
      let state = await getState();
      const mode = limitPages ? 'deneme' : 'tam';
      if (state && (state.key !== key || state.mode !== mode || state.done)) {
        if (!state.done && state.mode === 'tam' && !confirm('Yarım kalan aktarım silinip yenisi başlasın mı?')) return;
        if (state.done && state.mode === 'tam' && !confirm(`"${wsLabel()}" daha önce aktarılmış. Bu okulun kayıtları (eşleştirme sonuçları dahil) silinip yeniden aktarılsın mı? Diğer okullar etkilenmez.`)) return;
        await clearAll();
        state = null;
      }
      if (!state) {
        await clearAll();
        let body = sortedBody(last.body, true);
        say('İlk sayfa okunuyor…');
        try {
          await request(0, body);
        } catch (e) {
          if (e.auth) throw e;
          body = sortedBody(last.body, false); // sunucu ikinci sıralamayı kabul etmezse
        }
        state = { key, mode, body, next: 0, pages: null, count: null, done: false };
      }

      const started = Date.now();
      const first = state.next;
      while (!stopFlag) {
        const j = await requestWithRetry(state.next, state.body);
        state.pages = limitPages ? Math.min(limitPages, j.pages) : j.pages;
        state.count = j.count;
        state.next += 1;
        state.done = state.next >= state.pages || j.items.length === 0;
        await savePage(j.items, state);
        const perPage = (Date.now() - started) / (state.next - first);
        const left = Math.ceil((perPage * Math.max(0, state.pages - state.next)) / 60000);
        say(`Sayfa ${state.next} / ${state.pages} · ${await rowCount()} talep · kalan yaklaşık ${left} dk`);
        if (state.done) break;
        await sleep(DELAY_MS);
      }

      if (!state.done) return say('Duraklatıldı. "1 Talepleri almaya devam et" ile sürdürün.');
      await exportXlsx(state);
    } catch (e) {
      say(e.auth
        ? 'Oturum süresi doldu. Sayfayı yenileyin (gerekirse giriş yapın), sonra "1 Talepleri almaya devam et".'
        : `Durdu: ${e.message}. "1 Talepleri almaya devam et" ile kaldığı yerden sürer.`);
    } finally {
      running = false;
      refresh();
    }
  }

  // İkinci tur: kayma yüzünden atlanan talepleri toplar, olanları tekrar eklemez.
  async function secondPass() {
    return exclusive(async () => {
      const state = await getState();
      if (!state || running) return;
      state.next = 0;
      state.done = false;
      await savePage([], state);
      await runHere(state.mode === 'deneme' ? 5 : 0, state.key);
    });
  }

  // ---- Eşleştirme: ara kayıttaki talepleri katalogda arar. Yalnız arar; hiçbir şeyi bağlamaz. ----
  const CAT_PATH = '/api/Kataloglar/GetList/ByDynamic';
  const MATCH_LIMIT = 5000;
  const RESULT_ORDER = ['Kesin', 'Kontrol: yazım farkı', 'Kontrol: şüpheli', 'Kontrol: yayınevi farklı', 'Kontrol: ad tam değil', 'Kontrol: yıl farklı', 'Koha: Kesin', 'Koha: Kontrol', 'Bulunamadı'];
  const YEAR_LEVEL = 5;
  const MATCH_RULES = 3; // v1.61: ? ! ve kesme işareti aramada silinir, da/de kökü ve eksik harf de aday olur
  const KOHA_FAILED = 'Koha araması yapılamadı';
  const KOHA_PENDING = "Veritabanında yok; Koha'ya henüz bakılmadı";
  const NOWHERE = 'Hiçbir yerde yok';
  // Millet Kütüphanesi (katalog.mk.gov.tr) araması: yalnız kullanıcı tıklayınca yeni sekmede açılır (robots.txt otomatik aramaya izin vermez).
  const millet = (title, isbn) => 'https://katalog.mk.gov.tr/?' + new URLSearchParams(isbn?.valid
    ? { p: '1', dil: '0', q: isbn.i13, alan: 'qISBNISSN_str', gorunum: 'liste' }
    : { p: '1', dil: '0', q: requestTitle(title), alan: 'qEser_txt', gorunum: 'liste' });
  const kohaPending = (m) => m?.[3] === 'Bulunamadı' && (String(m[12]).startsWith(KOHA_PENDING) || String(m[12]).startsWith(KOHA_FAILED));
  const MATCH_COLUMNS = [['Talep No', 38], ['Talep: Eser Adı', 45], ['Talep: Yayınevi', 24], ['Sonuç', 24],
    ['Katalog: Eser Adı', 45], ['Katalog: Yayınevi', 24], ['Yıl', 8], ['Baskı', 8], ['ISBN', 16],
    ['Katalog No', 38], ['Uyan Kayıt', 11], ['Uyan Yıllar', 28], ['Neden', 40], ['Kural', 6]];

  const fold = (v) => String(v || '').toLocaleLowerCase('tr')
    .replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  // Yayınevi adı kelimelere ayrılır; "yayınları, kitap, çocuk" gibi ekler (bitişik yazılmışsa da: "UÇANKİTAP") atılır.
  const PUB_STOP = new Set(['yayinlari', 'yayinevi', 'yayincilik', 'yayinlar', 'yayin', 'yay', 'kitaplari', 'kitaplar', 'kitap', 'kitapevi', 'cocuk', 'genc']);
  const PUB_GLUED = ['kitaplari', 'kitapevi', 'kitap', 'yayinlari', 'yayinevi', 'yayincilik', 'yayinlar', 'cocuk'];
  function pubWords(v) {
    const words = String(v || '').toLocaleLowerCase('tr').split(/[^\p{L}\p{N}]+/u).map(fold).filter(Boolean)
      .map((w) => { const g = PUB_GLUED.find((x) => w.length >= x.length + 2 && w.endsWith(x)); return g ? w.slice(0, -g.length) : w; })
      .filter((w) => !PUB_STOP.has(w));
    return words.join('') === 'yky' ? ['yapi', 'kredi'] : words;
  }
  const pubKey = (v) => pubWords(v).join('');
  const samePub = (a, b) => {
    const wa = pubWords(a), wb = pubWords(b);
    const x = wa.join(''), y = wb.join('');
    if (!x || !y) return false;
    if (x === y) return true;
    // Uzun adlar birbirinin içinde geçebilir ("Doğan" ⊂ "Doğan Egmont"); kısa ad ("Can", "Nar") ancak baştaki kelime(ler) olarak.
    if (Math.min(x.length, y.length) >= 5 && (x.includes(y) || y.includes(x))) return true;
    const [s, l] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
    return s.join('') === l.slice(0, s.length).join('');
  };

  // "Ad/Yazar/Yayınevi", baştaki "4   " sıra numarası ve "İ Ongun" gibi yazar parçaları ayıklanır.
  // segments: iki boşluk, " - " ya da ":" ile ayrılmış parçalar (okul dizi adını başa yazabiliyor).
  function cleanTitle(raw, publisher) {
    const parts = String(raw || '').split('/').map((p) => p.trim()).filter(Boolean);
    const first = (parts[0] || '').replace(/[’‘´`]/g, "'").replace(/^\d+\s*[-.]?\s{2,}/, '')
      .replace(/\s{2,}(antik|gençlik)[\p{L}\s]*klasikleri\s*$/iu, '').trim(); // sondaki dizi adı
    const text = first.replace(/\s+/g, ' ');
    const segments = first.split(/\s{2,}|\s+-\s+|\s*:\s*/).map((p) => p.trim())
      .filter((p) => fold(p).length >= 6 && fold(p) !== fold(text) && !/klasikleri$/.test(fold(p)))
      .sort((a, b) => b.length - a.length);
    // Atılan parça yayınevi ya da yazar değilse (alt başlık olabilir) sonuç "kesin" sayılmaz.
    const cut = parts.slice(1).some((p) => !samePub(p, publisher) && !/^\p{L}\.?\s+\p{L}+$/u.test(p));
    return { text, segments, cut };
  }

  // Okulun adın sonuna yazdığı dizi adı ("Gençlik Klasikleri", "Antik Okul Klasikleri", "100 Temel Eser").
  // Aynı yayınevinin aynı kitabı farklı dizide başka baskıdır (ör. Timaş Çocuk/Gençlik Klasikleri).
  const SERIES_END = /(klasikleri|temel\s*eser(ler)?|dizisi|serisi)$/iu;
  function seriesOf(raw) {
    const first = String(raw || '').split('/')[0].replace(/[’‘´`]/g, "'").replace(/^\d+\s*[-.]?\s{2,}/, '').trim();
    const parts = first.split(/\s{2,}|\s+-\s+|\s*:\s*/).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2 || !SERIES_END.test(parts[parts.length - 1])) return '';
    let i = parts.length - 1;
    if (!/\s/.test(parts[i]) && i > 1) i--; // "Antik Okul  Klasikleri": tek kelime kaldıysa öncekiyle birleştir
    return parts.slice(i).join(' ');
  }
  const seriesText = (c) => fold([fullTitle(c), ...Object.entries(c || {}).filter(([k]) => /seri|dizi/i.test(k)).map(([, v]) => v)].join(' '));
  const hasSeries = (c, series) => seriesText(c).includes(fold(series));
  const SERIES_REASON = (series) => `talepte dizi adı var ("${series}"); katalog kaydında yok, farklı baskı olabilir`;

  // ISBN: 10 ya da 13 hane, kontrol hanesi doğru olmalı. Katalog aynı kitabı iki biçimde de tutabiliyor.
  function isbnParse(raw) {
    const d = String(raw || '').toUpperCase().replace(/[^0-9X]/g, '');
    const ok13 = (v) => /^97[89]\d{10}$/.test(v) && [...v].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0) % 10 === 0;
    const ok10 = (v) => /^\d{9}[\dX]$/.test(v) && [...v].reduce((a, c, i) => a + (c === 'X' ? 10 : Number(c)) * (10 - i), 0) % 11 === 0;
    const to13 = (v) => { const b = '978' + v.slice(0, 9); return b + ((10 - [...b].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0) % 10) % 10); };
    const to10 = (v) => { const b = v.slice(3, 12); const k = (11 - [...b].reduce((a, c, i) => a + Number(c) * (10 - i), 0) % 11) % 11; return b + (k === 10 ? 'X' : k); };
    if (ok13(d)) return { valid: true, i13: d, i10: d.startsWith('978') ? to10(d) : '' };
    if (ok10(d)) return { valid: true, i10: d, i13: to13(d) };
    return { valid: false, raw: d };
  }
  const isbnKeys = (v) => new Set(String(v || '').split(/[^0-9Xx-]+/).map((t) => isbnParse(t).i13).filter(Boolean));
  const editionOf = (v) => { const m = String(v ?? '').match(/\d+/); return m ? Number(m[0]) : 0; };
  // Talepteki yıl, baskı ve ISBN (liste satırından ya da sitedeki kayıttan).
  function reqOf(row) {
    if (!row) return {};
    const y = Number(String(row[6] ?? '').match(/\d{4}/)?.[0]) || 0;
    const isbn = isbnParse(row[1]);
    return { year: y >= 1800 && y <= new Date().getFullYear() + 1 ? y : 0, edition: editionOf(row[7]), isbn, isbnRaw: String(row[1] || '').trim() };
  }

  const numbers = (v) => (String(v || '').match(/\d+/g) || []).map(Number).sort((a, b) => a - b).join(',');
  const isBook = (c) => !/sureli|dergi|gorsel|multimedya|ekitap|elektronik|kaset|dvd|seskaydi/.test(fold(`${c.materyalTuru || ''} ${c.materyalAltTuru || ''}`));
  const fullTitle = (c) => [c.baslik, c.altBaslik].filter(Boolean).join(' : ');
  // Talep adına yazılacak ad: katalog/Koha adından sorumluluk bilgisi (yazar, çev., res., haz.) ve boş parçalar atılır.
  const RESP = /(^|[\s;:(,])(çev|çeviren|çevirmen|res|resimleyen|resimler|resim|haz|hazırlayan|yazan|yazar|editör|ed|derleyen|der|çizen|çizer|illüstrasyon|illüstratör|uyarlayan|sunan|anlatan)\s*[.:]/i;
  function requestTitle(name) {
    const raw = String(name || '').split(' / ')[0];
    const parts = raw.split(/\s+:\s*|\s*:\s+/).map((v) => v.trim()).filter(Boolean);
    const keep = [];
    for (const [i, v] of parts.entries()) {
      if (i > 0 && (v.includes(';') || RESP.test(' ' + v + (parts[i + 1] !== undefined ? ':' : '')))) break;
      keep.push(v.replace(/[\s:;,]+$/, ''));
    }
    const out = keep.filter(Boolean).join(' : ').replace(/\s+/g, ' ').trim();
    return out.length >= 3 ? out : String(name || '').trim();
  }

  // Aynı adlı kayıtların yazarları hiç ortak kelime taşımıyorsa farklı kitap olabilirler.
  function differentAuthors(list) {
    const sets = list.map((c) => String(c.yazarAdi || '').split(/[^\p{L}]+/u).map(fold).filter((w) => w.length > 2))
      .filter((w) => w.length);
    return sets.some((a) => sets.some((b) => !a.some((w) => b.includes(w))));
  }

  // İki metin arasındaki harf farkı sayısı (en çok "limit"e kadar ilgilenilir).
  function distance(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    let row = [...Array(b.length + 1).keys()];
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      row = next;
    }
    return row[b.length];
  }

  // Karar. En küçük şüphede "Kesin" verilmez; neden ayrıca yazılır.
  function judge(title, publisher, items, req = {}, opts = {}) {
    const { text, segments, cut } = cleanTitle(title, publisher);
    const want = fold(text);
    const wantNumbers = numbers(String(title || '').split('/')[0]);
    const keys = (c) => [fold(c.baslik), fold(`${c.baslik} ${c.altBaslik || ''}`)];
    const books = items.filter(isBook);
    const exact = books.filter((c) => keys(c).includes(want));
    const mine = exact.filter((c) => samePub(c.yayinevi, publisher));
    const near = books.filter((c) => samePub(c.yayinevi, publisher) && ((want.length >= 8 && keys(c)[1].includes(want))
      || segments.some((seg) => keys(c).includes(fold(seg)))));
    const limit = want.length >= 14 ? 2 : 1;
    const typo = want.length < 10 ? [] : books.filter((c) => samePub(c.yayinevi, publisher)
      && numbers(fullTitle(c)) === numbers(text) && keys(c).some((k) => distance(k, want, limit) <= limit));

    let level, found, reasons = [];
    const notes = [];
    // Talepte geçerli ISBN varsa en güçlü işaret odur (ad da tutmalı).
    const byIsbn = req.isbn?.valid ? books.filter((c) => isbnKeys(c.isbn).has(req.isbn.i13)) : [];
    const titleClose = (c) => keys(c).includes(want) || (want.length >= 8 && keys(c)[1].includes(want))
      || segments.some((seg) => keys(c).includes(fold(seg)));
    const titleTypo = (c) => want.length >= 10 && keys(c).some((k) => distance(k, want, limit) <= limit);
    const titleOk = (c) => titleClose(c) || titleTypo(c);
    if (req.isbnRaw && !req.isbn?.valid) notes.push(`talepteki ISBN geçersiz (${req.isbnRaw})`);
    if (byIsbn.length && byIsbn.some(titleOk)) {
      found = byIsbn.filter(titleOk);
      level = found.some(titleClose) ? 0 : 1;
      notes.push(level === 0 ? 'talepteki ISBN ile bulundu' : 'talepteki ISBN tutuyor, adda küçük yazım farkı var');
    } else if (byIsbn.length) {
      found = byIsbn;
      reasons.push('ISBN tutuyor ama ad farklı');
      level = 2;
    } else if (mine.length) {
      found = mine;
      const sameNumbers = mine.filter((c) => numbers(fullTitle(c)) === wantNumbers || numbers(fullTitle(c)) === numbers(text));
      if (sameNumbers.length) found = sameNumbers; else reasons.push('cilt/sayı numarası tutmuyor');
      if (new Set(found.map((c) => fold(c.altBaslik)).filter(Boolean)).size > 1) reasons.push('farklı alt başlıklı kayıtlar var');
      if (differentAuthors(found)) reasons.push('farklı yazarlı kayıtlar var');
      if (!found.some((c) => c.isbn)) reasons.push('hiçbir kayıtta ISBN yok');
      const pub = pubKey(publisher);
      if (pub.length < 3 || pub === 'kolektif') reasons.push('yayınevi adı çok kısa ya da genel');
      if (cut) reasons.push('talepte "/" sonrası ek bilgi var');
      if (req.isbn?.valid) reasons.push('talepteki ISBN katalogda yok, farklı baskı olabilir');
      level = reasons.length ? 2 : 0;
    } else if (near.length) {
      found = near;
      level = 4;
    } else if (typo.length && new Set(typo.map((c) => fold(c.baslik))).size === 1) {
      found = typo;
      level = 1;
    } else if (exact.length) {
      found = exact;
      level = 3;
    } else {
      found = [];
      level = RESULT_ORDER.length - 1; // Bulunamadı
    }
    const series = seriesOf(title);
    if (series && found.length) {
      const inSeries = found.filter((c) => hasSeries(c, series));
      if (inSeries.length) found = inSeries;
      else if (level <= 1) {
        reasons.push(SERIES_REASON(series));
        level = 2;
      }
    }
    const year = (c) => Number(c.basimYili) || 0;
    const years = [...new Set(found.map(year).filter(Boolean))].sort().join(', ');
    // Talepte yıl varsa yalnız o yılın kaydı (baskı yazılmışsa o baskı) "Kesin" olabilir.
    // Yıl boşsa yönetici kuralı: birini seç (ISBN'li, en yeni).
    if (req.year && found.length) {
      const sameYear = found.filter((c) => year(c) === req.year);
      if (sameYear.length) {
        found = sameYear;
        if (req.edition) {
          const sameEd = sameYear.filter((c) => editionOf(c.basimSayisi) === req.edition);
          if (sameEd.length) found = sameEd;
          else if (sameYear.every((c) => editionOf(c.basimSayisi))) {
            reasons.push(`talepteki baskı (${req.edition}) bu yılın kayıtlarında yok`);
            if (level <= 1) level = 2;
          }
        }
      } else {
        reasons.push(`talepteki yıl (${req.year}) katalogda yok; en yakın yıl önerildi`);
        if (level <= 2) level = YEAR_LEVEL;
      }
    }
    const best = found.slice().sort((a, b) => (req.year ? Math.abs(year(a) - req.year) - Math.abs(year(b) - req.year) : 0)
      || !!b.isbn - !!a.isbn || year(b) - year(a) || String(a.id).localeCompare(String(b.id)))[0];
    // Aynı ISBN farklı adlı kayıtlarda geçiyorsa takım (set) ISBN'i olabilir.
    if (best?.isbn && level <= 1) {
      const k = [...isbnKeys(best.isbn)][0];
      const same = books.filter((c) => k && isbnKeys(c.isbn).has(k));
      // Koha ortak katalog: aynı kitap her kütüphanede ayrı kayıt, ad yazımı farklı olabilir.
      // Orada yalnız cilt/sayı numarası farklı kayıtlar takım ISBN'i sayılır.
      const nums = new Set(same.map((c) => numbers(fullTitle(c))).filter(Boolean));
      const conflict = opts.koha ? nums.size > 1 : new Set(same.map((c) => fold(c.baslik))).size > 1;
      if (conflict) {
        reasons.push('aynı ISBN farklı adlı kayıtlarda var (takım ISBN\'i olabilir)');
        level = 2;
      }
    }
    return { level, best, count: found.length, years, reason: [...reasons, ...notes].join('; '),
      settled: mine.length > 0 || byIsbn.some(titleOk), hasNear: near.length > 0 };
  }

  // Aramaya giden metin: ? ! ve kesme işareti silinir. "Adana'da" ile "Adanada" aynı harflere iner.
  function plainTitle(v) {
    return String(v || '').replace(/[’‘´`']/g, '').replace(/[?!.,:;…“”"()]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // "Adanada" → "Adana", "İstanbulda" → "İstanbul". Kısa kök aranmaz.
  function stemWord(word) {
    const clean = plainTitle(word);
    const m = clean.match(/^(.*?)(?:dan|den|tan|ten|da|de|ta|te)$/iu);
    if (!m || m[1].length < 4) return '';
    return m[1];
  }
  // Sırayla denenecek sorgular. Sunucu kesme işaretine ve Türkçe harfe duyarlı olduğundan
  // sonlara doğru kısa parçalar aranır; eşleşme kararı yine tam ada göre burada verilir.
  function queries(title, publisher) {
    const { text, segments } = cleanTitle(title, publisher);
    const plain = plainTitle(text);
    const split = (v) => v.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const words = split(plain);
    const list = [['startswith', plain], ['contains', plain], ...segments.slice(0, 2).map((v) => ['contains', plainTitle(v)])];
    for (const w of [words, ...segments.slice(0, 1).map(split)]) {
      if (w.length > 1 && w[0].length >= 3) list.push(['contains', `${w[0]} ${w[1].slice(0, 3)}`]);
    }
    if (words.length > 2) list.push(['contains', `${words[words.length - 2]} ${words[words.length - 1].slice(0, 3)}`]); // baştaki harf hatası için
    const longest = words.slice().sort((a, b) => b.length - a.length)[0] || '';
    if (longest.length >= 7) list.push(['contains', longest]);
    if (longest.length >= 8) {
      list.push(['contains', longest.slice(0, 5)]);
      list.push(['contains', longest.slice(-5)]);
    }
    for (const w of words) {
      const stem = stemWord(w);
      if (stem) list.push(['contains', stem]);
    }
    return list.filter(([, v]) => v.length >= 3);
  }

  function catalog(operator, value, pageIndex, field = 'Baslik') {
    return new Promise((res, rej) => {
      const u = new URL(CAT_PATH, new URL(last.url, location.origin));
      u.searchParams.set('PageIndex', pageIndex);
      u.searchParams.set('PageSize', 100);
      const x = new XMLHttpRequest();
      origOpen.call(x, 'POST', u.toString());
      for (const [k, v] of Object.entries(last.headers)) if (!/^content-type$/i.test(k)) origHeader.call(x, k, v);
      origHeader.call(x, 'Content-Type', 'application/json');
      x.timeout = 90000;
      x.onload = () => {
        if (x.status === 401 || x.status === 403) return rej(Object.assign(new Error('oturum'), { auth: true }));
        if (x.status !== 200) return rej(new Error('Sunucu hatası ' + x.status));
        try {
          const j = JSON.parse(x.responseText);
          if (!Array.isArray(j.items)) throw new Error();
          res(j);
        } catch {
          rej(new Error('Beklenmeyen cevap'));
        }
      };
      x.onerror = () => rej(new Error('Bağlantı hatası'));
      x.ontimeout = () => rej(new Error('Zaman aşımı'));
      origSend.call(x, JSON.stringify({ filter: { field, operator, value } }));
    });
  }

  // ---- Kademeli hız: eşleştirme sırasında aynı anda kaç talep işleneceği ----
  const pace = { on: false, limit: PACE.start, active: 0, winStart: 0, winDone: 0, prevRate: null, calmUntil: 0, troubles: 0 };
  function paceReset() {
    Object.assign(pace, { on: true, limit: PACE.start, active: 0, winStart: Date.now(), winDone: 0, prevRate: null, calmUntil: 0, troubles: 0 });
  }
  // Sunucu hatası, zaman aşımı, bağlantı hatası: yarıya in, bir süre artırma.
  function paceTrouble() {
    if (!pace.on) return;
    pace.troubles += 1;
    pace.limit = Math.max(PACE.min, Math.ceil(pace.limit / 2));
    pace.prevRate = null;
    pace.winStart = Date.now();
    pace.winDone = 0;
    pace.calmUntil = Date.now() + 60000;
  }
  // Her 16 talepte bir hız ölçülür: gerçekten hızlandıysa 2 artır, yavaşladıysa 2 azalt.
  function remainLabel(minutes) {
    const min = Math.max(1, Math.ceil(minutes));
    if (min < 90) return min + ' dk';
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? h + ' saat ' + m + ' dk' : h + ' saat';
  }
  function paceDone() {
    if (!pace.on) return;
    pace.winDone += 1;
    if (pace.winDone < 16) return;
    const rate = pace.winDone / (Date.now() - pace.winStart);
    if (Date.now() >= pace.calmUntil) {
      if (pace.prevRate === null || rate > pace.prevRate * 1.1) pace.limit = Math.min(PACE.max, pace.limit + 2);
      else if (rate < pace.prevRate * 0.9) pace.limit = Math.max(PACE.min, pace.limit - 2);
    }
    pace.prevRate = rate;
    pace.winStart = Date.now();
    pace.winDone = 0;
  }

  // Aynı eşleştirme turunda aynı sorgu bir kez gider (ör. "Gençlik Klasikleri" parçaları).
  let queryCache = null;
  async function catalogWithRetry(operator, value, pageIndex, field = 'Baslik') {
    const key = `${field}|${operator}|${value}|${pageIndex}`;
    if (queryCache?.has(key)) return queryCache.get(key);
    const p = loc.ready ? localCatalog(operator, value, pageIndex, field) : catalogFresh(operator, value, pageIndex, field);
    if (queryCache) {
      if (queryCache.size > 5000) queryCache.clear();
      queryCache.set(key, p);
      p.catch(() => queryCache?.delete(key));
    }
    return p;
  }
  // ---- Yerel katalog (v1.58): eklentiyle gelen katalog.tsv.gz bu bilgisayarın tarayıcısına bir kez yüklenir; eşleştirmenin
  // veritabanı aramaları (ISBN eşitliği, adın başı, içinde geçen) sunucu yerine burada yapılır. Sonradan eklenen kayıtlar
  // eşleştirmeden önce sunucunun "en yeni" listesinden alınır. Koha, talep listesi ve bağlama yine sunucudadır.
  const LOC_DB = 'motomoto-yerel';
  const LOC_FIELDS = ['id', 'baslik', 'altBaslik', 'isbn', 'yayinevi', 'basimYili', 'basimSayisi', 'materyalTuru', 'diziAdi', 'yazarAdi'];
  const LOC_SYNC_EVERY = 20 * 60 * 1000;
  let locBase = null;
  window.addEventListener('message', (e) => { if (e.source === window && e.data?.moto === 'base' && e.data.url) locBase = e.data.url; });
  window.postMessage({ moto: 'base?' }, location.origin);
  const loc = { db: null, meta: null, ready: false, off: false };
  // Kelimeler; kesme işaretli olanlar ("Başkent'ten") hem parçalı hem birleşik ("başkentten") dizine girer.
  const LOC_INDEX = 2; // dizin biçimi değişince yerel katalog yeniden yüklenir
  const locSplit = (v) => String(v || '').toLocaleLowerCase('tr').split(/[^\p{L}\p{N}]+/u).map(fold).filter((w) => w.length >= 3);
  const locWords = (v) => [...new Set([...locSplit(v), ...locSplit(String(v || '').replace(/['’‘`´]/g, ''))])];
  const locIsbns = (v) => [...new Set(String(v || '').toUpperCase().split(/[^0-9X-]+/).map((t) => t.replace(/-/g, '')).filter((t) => t.length >= 8))];
  const locRecord = (o) => ({ ...o, w: locWords(o.baslik), i: locIsbns(o.isbn) });
  function locOpen() {
    if (loc.db) return Promise.resolve(loc.db);
    return new Promise((res, rej) => {
      const q = indexedDB.open(LOC_DB, 1);
      q.onupgradeneeded = () => {
        const s = q.result.createObjectStore('k', { keyPath: 'id' });
        s.createIndex('w', 'w', { multiEntry: true });
        s.createIndex('i', 'i', { multiEntry: true });
        q.result.createObjectStore('info');
      };
      q.onsuccess = () => { loc.db = q.result; res(q.result); };
      q.onerror = () => rej(q.error);
    });
  }
  const locReq = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const locPutMeta = async (m) => { loc.meta = m; const d = await locOpen(); await new Promise((res, rej) => { const t = d.transaction('info', 'readwrite'); t.objectStore('info').put(m, 'meta'); t.oncomplete = res; t.onerror = () => rej(t.error); }); };
  async function locPut(records) {
    const d = await locOpen();
    await new Promise((res, rej) => {
      const t = d.transaction('k', 'readwrite');
      const s = t.objectStore('k');
      for (const r of records) s.put(locRecord(r));
      t.oncomplete = res;
      t.onerror = () => rej(t.error);
    });
  }
  // Eklentiyle gelen dosyanın başlığı: "#motomoto-katalog \t 1 \t enSonEklenme \t kayıtSayısı"
  async function locFileHead() {
    if (!locBase) { for (let i = 0; i < 20 && !locBase; i++) { window.postMessage({ moto: 'base?' }, location.origin); await sleep(100); } }
    if (!locBase) return null;
    const r = await window.fetch(locBase + 'katalog.tsv.gz').catch(() => null);
    if (!r?.ok) return null;
    return r;
  }
  // Hazır mı? Değilse (ilk kez ya da eklentiyle yeni dosya geldiyse) dosyadan yükler. Dosya yoksa sunucu kullanılır.
  async function ensureLocal() {
    if (loc.off) return false;
    try {
      const d = await locOpen();
      loc.meta = loc.meta || await locReq(d.transaction('info').objectStore('info').get('meta')) || null;
      const resp = await locFileHead();
      if (!resp) { loc.ready = !!loc.meta?.complete; return loc.ready; }
      const lines = resp.body.pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream());
      const reader = lines.getReader();
      let buf = '', head = null, cols = null, batch = [], n = 0, skip = 0;
      let started = Date.now();
      const flush = async () => { if (batch.length) { await locPut(batch); batch = []; } };
      for (;;) {
        const { value, done } = await reader.read();
        if (value) buf += value;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!head) {
            head = line.split('\t'); // #motomoto-katalog, 1, maxCreated, count
            const stamp = `${LOC_INDEX}|${head.slice(1).join('|')}`;
            if (loc.meta?.complete && loc.meta.stamp === stamp) { reader.cancel(); loc.ready = true; return true; }
            if (loc.meta?.stamp !== stamp) {
              await new Promise((res) => { const t = d.transaction(['k', 'info'], 'readwrite'); t.objectStore('k').clear(); t.objectStore('info').clear(); t.oncomplete = res; });
              await locPutMeta({ stamp, total: Number(head[3]) || 0, maxCreated: head[2] || '', loaded: 0, complete: false, syncAt: 0 });
            }
            skip = loc.meta.loaded || 0; // yarıda kaldıysa kaldığı satırdan
            started = Date.now(); // eski kopyanın silinmesi süreye sayılmasın
            continue;
          }
          if (!cols) { cols = line.split('\t'); continue; }
          n += 1;
          if (n <= skip) continue;
          const p = line.split('\t');
          const o = {};
          cols.forEach((c, i) => { o[c] = p[i] ?? ''; });
          if (o.id) batch.push(o);
          if (batch.length >= 2000) {
            await flush();
            loc.meta.loaded = n;
            await locPutMeta(loc.meta);
            const left = Math.ceil(((Date.now() - started) / (n - skip)) * (loc.meta.total - n) / 60000);
            say(`Yerel katalog yükleniyor (bu bilgisayarda bir kez): ${n} / ${loc.meta.total} kayıt · kalan yaklaşık ${left} dk. Sitede hiçbir şey değişmez.`);
            if (stopFlag) { reader.cancel(); return false; }
          }
        }
        if (done) break;
      }
      await flush();
      loc.meta.loaded = n;
      loc.meta.complete = true;
      await locPutMeta(loc.meta);
      loc.ready = true;
      say(`Yerel katalog hazır: ${n} kayıt. Eşleştirme artık bu bilgisayarda yapılıyor.`);
      return true;
    } catch (e) {
      say(`Yerel katalog kullanılamadı (${e.message}); arama sunucudan yapılacak.`);
      loc.ready = false;
      return false;
    }
  }
  // Döküm tarihinden sonra eklenen kayıtlar: sunucunun en yeniden eskiye listesi, dökümdeki en son tarihe kadar.
  async function syncLocal(force = false) {
    if (!loc.ready || !loc.meta) return;
    if (!force && Date.now() - (loc.meta.syncAt || 0) < LOC_SYNC_EVERY) return;
    const since = loc.meta.maxCreated || '';
    let newest = since, added = 0;
    for (let p = 0; p < 20 && !stopFlag; p++) {
      const j = await api('GET', `/api/Kataloglar/GetList/Search?PageIndex=${p}&PageSize=2000`);
      const list = j?.items || [];
      const fresh = list.filter((c) => String(c.createdDate || '') > since);
      if (fresh.length) {
        await locPut(fresh.map((c) => Object.fromEntries(LOC_FIELDS.map((f) => [f, c[f] ?? '']))));
        added += fresh.length;
        for (const c of fresh) if (String(c.createdDate) > newest) newest = String(c.createdDate);
      }
      if (fresh.length < list.length || !list.length) break;
    }
    loc.meta.maxCreated = newest;
    loc.meta.syncAt = Date.now();
    await locPutMeta(loc.meta);
    if (added) say(`Yerel katalog güncellendi: ${added} yeni kayıt eklendi.`);
  }
  // Sunucunun Kataloglar/GetList/ByDynamic cevabıyla aynı biçim: {items (100'lük sayfa), count, pages}.
  async function localCatalog(operator, value, pageIndex, field) {
    const d = await locOpen();
    const idx = (name) => d.transaction('k').objectStore('k').index(name);
    let list = [];
    if (field === 'Isbn') {
      list = await locReq(idx('i').getAll(String(value).toUpperCase().replace(/-/g, '')));
    } else {
      const toks = String(value).replace(/['’‘`´]/g, '').toLocaleLowerCase('tr').split(/[^\p{L}\p{N}]+/u).map(fold).filter(Boolean);
      const want = fold(value);
      // En az kayıt dönen kelimeden aday al (son kelime yarım olabilir: önek olarak aranır), sonra tam koşulla süz.
      const keys = [];
      toks.forEach((t, i) => {
        if (t.length < 3) return;
        const last = i === toks.length - 1;
        keys.push(last ? IDBKeyRange.bound(t, t + '\uffff') : IDBKeyRange.only(t));
      });
      if (!keys.length || !want) return { items: [], count: 0, pages: 0 };
      const counts = await Promise.all(keys.map((k) => locReq(idx('w').count(k))));
      const best = keys[counts.indexOf(Math.min(...counts))];
      if (Math.min(...counts) > 60000) return { items: [], count: 99999, pages: 1 }; // çok genel
      const cand = await locReq(idx('w').getAll(best));
      const seen = new Set();
      list = cand.filter((c) => {
        if (seen.has(c.id)) return false;
        seen.add(c.id);
        const t = fold(c.baslik);
        if (operator === 'startswith') return t.startsWith(want);
        if (t.includes(want)) return true;
        const limit = want.length >= 14 ? 2 : want.length >= 10 ? 1 : 0;
        return limit > 0 && distance(t, want, limit) <= limit;
      });
    }
    const items = list.slice(pageIndex * 100, pageIndex * 100 + 100).map(({ w, i, ...c }) => c);
    return { items, count: list.length, pages: Math.ceil(list.length / 100) };
  }
  // Yalnız taklit sunucuda (localhost) deneme için.
  if (location.hostname === 'localhost') window.__moto = { lookup: (...a) => lookup(...a), reqOf, ensureLocal, localCatalog, loc, judge, RESULT_ORDER, queries: (...a) => queries(...a), catalogWithRetry: (...a) => catalogWithRetry(...a) };

  async function catalogFresh(operator, value, pageIndex, field) {
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      try {
        return await catalog(operator, value, pageIndex, field);
      } catch (e) {
        if (e.auth && !renewed && await refreshAuth()) { renewed = true; attempt--; continue; }
        if (e.auth || attempt >= 4 || stopFlag) throw e;
        paceTrouble();
        await sleep(attempt * 5000);
      }
    }
  }

  async function lookup(title, publisher, req = {}) {
    let items = [], verdict = judge(title, publisher, items, req);
    const add = (list) => { items = items.concat(list.filter((c) => !items.some((o) => o.id === c.id))); };
    if (req.isbn?.valid) {
      for (const v of [req.isbn.i13, req.isbn.i10].filter(Boolean)) {
        if (stopFlag) break;
        add((await catalogWithRetry('eq', v, 0, 'Isbn')).items);
      }
      verdict = judge(title, publisher, items, req);
    }
    let qi = 0;
    for (const [operator, value] of queries(title, publisher)) {
      if (stopFlag) break;
      // Tam adın ilk sorguları birkaç sayfa okunur. Kısa parça sorguları tek sayfadır; yoksa süre şişer.
      const maxPage = qi++ < 2 || String(value).length >= 12 ? 3 : 1;
      for (let page = 0; page < maxPage; page++) {
        const j = await catalogWithRetry(operator, value, page);
        if (j.count > 1500) break; // çok genel sorgu
        add(j.items);
        verdict = judge(title, publisher, items, req);
        if (page + 1 >= j.pages) break;
      }
      // Kesin ya da yazım farkı bulunduysa daha genel sorgulara geçme.
      if (verdict.settled || verdict.level <= 1 || (verdict.hasNear && operator === 'contains')) break;
    }
    return verdict;
  }

  // Okul adı yanlış yazmış olabilir ("Pıknıkcıler"); sunucu araması Türkçe harfe duyarlı olduğu için
  // veritabanındaki doğru yazılmış kaydı bulamaz. Koha'nın bulduğu adla veritabanında bir daha aranır.
  async function lookupByKohaTitle(title, publisher, kohaBest, req = {}) {
    const name = String(kohaBest?.baslik || '').replace(/\s+/g, ' ').trim();
    if (name.length < 3) return null;
    let items = [];
    for (const operator of ['startswith', 'contains']) {
      const j = await catalogWithRetry(operator, name, 0);
      if (j.count > 1500) continue;
      items = items.concat(j.items.filter((c) => !items.some((o) => o.id === c.id)));
    }
    const v = judge(title, publisher, items, req);
    if (v.settled) return { ...v, reason: [v.reason, "Koha'daki adla veritabanında bulundu"].filter(Boolean).join('; ') };
    const w = judge(fullTitle(kohaBest), publisher, items, req);
    if (w.settled) {
      return { ...w, level: Math.max(w.level, 1), reason: ["talep adı katalogdakinden farklı yazılmış; Koha'daki adla veritabanında bulundu", w.reason].filter(Boolean).join('; ') };
    }
    return null;
  }

  // Koha'dan aktarmadan önce hafif veritabanı kontrolü. Eşleştirme bütün ad aramalarını zaten yapıp kitabı bulamamıştı;
  // burada yalnız sonradan eklenmiş kaydı yakalamak gerekir: ISBN (talep ve Koha kaydı, 10/13) ve "ile başlar" (Koha adı ve talep adı).
  async function quickDbCheck(title, publisher, kohaBest, req = {}) {
    let items = [];
    const add = (list) => { items = items.concat(list.filter((c) => !items.some((o) => o.id === c.id))); };
    const isbns = new Set();
    for (const p of [req.isbn, isbnParse(kohaBest?.isbn)]) if (p?.valid) [p.i13, p.i10].filter(Boolean).forEach((v) => isbns.add(v));
    for (const v of isbns) add((await catalogWithRetry('eq', v, 0, 'Isbn')).items);
    const names = [String(kohaBest?.baslik || '').replace(/\s+/g, ' ').trim(), cleanTitle(title, publisher).text]
      .filter((v, i, a) => v.length >= 3 && a.findIndex((o) => fold(o) === fold(v)) === i);
    for (const v of names) {
      const j = await catalogWithRetry('startswith', v, 0);
      if (j.count <= 1500) add(j.items);
    }
    const v = judge(title, publisher, items, req);
    if (v.settled) return v;
    if (!kohaBest) return null; // Koha kaydı olmadan (yeniden bakmada) yalnız talep adıyla
    const w = judge(fullTitle(kohaBest), publisher, items, req);
    if (w.settled) {
      return { ...w, level: Math.max(w.level, 1), reason: ["talep adı katalogdakinden farklı yazılmış; Koha'daki adla veritabanında bulundu", w.reason].filter(Boolean).join('; ') };
    }
    // Ad tutmasa da Koha kaydının ISBN'i veritabanında varsa kitap büyük olasılıkla zaten kayıtlı: aktarma, elle baksın.
    const kohaKeys = isbnKeys(kohaBest?.isbn);
    const same = items.filter((c) => [...isbnKeys(c.isbn)].some((k) => kohaKeys.has(k)));
    if (same.length) {
      return { best: same[0], level: 2, settled: true, count: same.length, years: [...new Set(same.map((c) => c.basimYili).filter(Boolean))].join(', '),
        reason: "Koha kaydının ISBN'i veritabanında başka adla var; aktarılmadı, elle bakın" };
    }
    return null;
  }

  // Veritabanında hiç aday yoksa Koha'ya bakılır (sitenin "Koha'dan Aktar" sekmesindeki arama).
  // Yalnız arar; aktarma yapılmaz, bu yüzden Koha satırlarının "Katalog No"su boş kalır.
  async function koha(id, title, publisher, req = {}) {
    for (let attempt = 1; ; attempt++) {
      try {
        const j = await api('GET', `/api/KatalogTalepleri/${encodeURIComponent(id)}/SearchKtb?limit=100`);
        const items = [...(j?.isbnEslesenleri || []), ...(j?.baslikEslesenleri || [])]
          .map((c, i) => ({ ...c, id: 'koha-' + i, yazarAdi: c.yazarOzeti }));
        const v = judge(title, publisher, items, req, { koha: true });
        if (!v.best) {
          return { ...v, label: 'Bulunamadı', reason: items.length ? `Koha'da ${items.length} sonuç var ama ad ya da yayınevi uymuyor` : '' };
        }
        const why = v.level === 0 ? '' : v.reason || RESULT_ORDER[v.level].replace('Kontrol: ', '');
        return { ...v, label: v.level === 0 ? 'Koha: Kesin' : 'Koha: Kontrol', reason: why };
      } catch (e) {
        if (/^Sunucu 401/.test(e.message)) throw Object.assign(e, { auth: true });
        if (/^Sunucu 400/.test(e.message)) {
          // Site, işlenmiş talep için Koha aramasını "Rule violation" ile reddediyor.
          const t = await api('GET', `/api/KatalogTalepleri/${encodeURIComponent(id)}`).catch(() => null);
          if (t && String(t.talepDurumu) !== '1') {
            return { label: 'Bulunamadı', count: 0, years: '', reason: `Talep artık Beklemede değil (durum: ${t.talepDurumu}); Koha'ya bakılmadı` };
          }
          return { label: 'Bulunamadı', count: 0, years: '', reason: `${KOHA_FAILED} (${e.message.slice(0, 120)})` };
        }
        if (attempt >= 3 || stopFlag) return { label: 'Bulunamadı', count: 0, years: '', reason: `${KOHA_FAILED} (${e.message.slice(0, 60)})` };
        paceTrouble();
        await sleep(attempt * 3000);
      }
    }
  }

  function matchRow(id, title, publisher, label, v, fromKoha) {
    const b = v.best || {};
    return [id, title, publisher, label, v.best ? fullTitle(b) : '', b.yayinevi || '',
      b.basimYili ?? '', b.basimSayisi ?? '', b.isbn || '', fromKoha ? '' : b.id || '', v.count, v.years, v.reason || '', MATCH_RULES, Date.now()];
  }
  // v1.14: eski sürümün "Kesin" dediği dizi adlı talepleri yeniden eşleştirmeden düşürür.
  async function reclassStored() {
    const rows = await readStore('meta', 'getAll', matchRange());
    let n = 0;
    for (const m of rows) {
      const series = seriesOf(m[1]);
      if (!series || !m[4] || fold(m[4]).includes(fold(series))) continue;
      const to = m[3] === 'Kesin' || m[3] === 'Kontrol: yazım farkı' ? 'Kontrol: şüpheli' : m[3] === 'Koha: Kesin' ? 'Koha: Kontrol' : '';
      if (!to) continue;
      m[3] = to;
      m[12] = [m[12], SERIES_REASON(series)].filter(Boolean).join('; ');
      await saveMatch(m);
      n++;
    }
    return n;
  }
  const saveMatch = (row) => tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(row, 'm5:' + row[0]));

  const readStore = (store, method, arg) => tx([store], 'readonly', (t) => t.objectStore(store)[method](arg));
  const matchRange = () => IDBKeyRange.bound('m5:', 'm5:\uffff');

  // ---- Dış kaynaklar (v1.46): Millî Kütüphane ve Kitapyurdu. Yalnız okunur; istekler kopru.js → arka.js ile gider. ----
  // Veritabanında ve Koha'da bulunamayan talepler için künye bulunur, kayıt 'd:<id>' altında saklanır (MARCXML için).
  // Dışarıya yalnız ISBN, kitap adı ve yayınevi adı gider.
  const EXTERNAL = 'Dış kaynakta var';
  const EXT_PAUSE = 1000; // aynı siteye iki istek arası
  const EXT_RULES = 2; // 2: Kitapyurdu ISBN'siz taleplerde de (ad + yayınevi). Eski "yok" sonuçları yeniden aranır.
  const extRange = () => IDBKeyRange.bound('d:', 'd:\uffff');
  let extSeq = 0;
  function extFetch(url, init = {}) {
    return new Promise((res, rej) => {
      const id = `x${++extSeq}-${Math.random().toString(36).slice(2)}`;
      const on = (e) => {
        if (e.source !== window || e.data?.moto !== 'res' || e.data.id !== id) return;
        clearTimeout(timer);
        window.removeEventListener('message', on);
        const r = e.data.res || {};
        r.error ? rej(new Error(r.error)) : res(r);
      };
      const timer = setTimeout(() => {
        window.removeEventListener('message', on);
        rej(new Error('Dış kaynak yanıt vermedi (eklentiyi yeniden yükleyip sayfayı yenileyin)'));
      }, 50000);
      window.addEventListener('message', on);
      window.postMessage({ moto: 'req', id, req: { url, method: init.method || 'GET', headers: init.headers || {}, body: init.body || null } }, location.origin);
    });
  }
  const words = (v) => String(v || '').toLocaleLowerCase('tr').split(/[^\p{L}\p{N}]+/u).map(fold).filter((w) => w.length > 2);
  // Talep adının anlamlı kelimelerinin en az %70'i kaynaktaki adda geçmeli.
  function sameTitle(request, found) {
    const a = new Set(words(requestTitle(request))), b = new Set(words(found));
    if (!a.size) return false;
    return [...a].filter((w) => b.has(w)).length / a.size >= 0.7;
  }
  const pubOk = (pub, text) => { const p = pubWords(pub)[0]; return !!p && fold(text).includes(p); };
  const stripTags = (v) => String(v || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
  const MK_KEYS = ['yazar', 'dergi', 'konu', 'dil', 'yayinyil', 'yayinbityil', 'detay', 'aramatip', 'aramayonu', 'makale_yazar', 'sadeceyazardergi', 'dergiid',
    'dosyayaz', 'yazarid', 'mattur', 'Cond', 'YEvi', 'YilFlt', 'MatN', 'fld2', 'fld3', 'Cond3', 'gm', 'kk', 'tp'];
  // Millî Kütüphane (kasif.mkutup.gov.tr) araması: fld 4 = ISBN, 1 = eser adı.
  async function mkSearch(q, fld) {
    const body = JSON.stringify({ sorgu: encodeURIComponent(q), baslangic: '1', detayliara: '0', fld: String(fld), NvBar: '0', ...Object.fromEntries(MK_KEYS.map((k) => [k, 'undefined'])) });
    const r = await extFetch('https://kasif.mkutup.gov.tr/OpacArama.aspx/IcerikGetir', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body });
    if (r.status !== 200) throw new Error(`Millî Kütüphane ${r.status}`);
    const d = JSON.parse(r.text).d || [];
    return d.filter((x) => x.ArananKelime).map((x) => {
      // YayinYeri: "Ankara : Ata Yayıncılık, [2017?]. 16 s. : "
      const yy = stripTags(x.YayinYeri);
      const m = yy.match(/^(.*?)\s*:\s*(.*?),\s*\[?[ckö]?\.?\s*(\d{4})\??\]?/i) || [];
      return { ad: stripTags(x.ArananKelime).replace(/[\s:/]+$/, ''), yazar: stripTags(x.YazarAd).replace(/,\s*$/, ''), yer: m[1] || '', yayinevi: m[2] || yy,
        yil: m[3] || '', sayfa: yy.match(/(\d+)\s*s\./)?.[1] || '', kunye: yy, mkId: x.MakaleId };
    });
  }
  const mkUrl = (q, fld) => `https://kasif.mkutup.gov.tr/OpacArama.aspx?Ara=${encodeURIComponent(q)}&DtSrc=0&fld=${fld}&NvBar=0`;
  async function kyGet(url) {
    const r = await extFetch(url);
    if (r.status === 403 || r.status === 429) throw new Error(`Kitapyurdu ${r.status} (istekleri reddediyor)`);
    return r.status === 200 ? r.text : '';
  }
  // Kitapyurdu ISBN ile aramıyor: adla aranır, ürün sayfasındaki ISBN talep ISBN'iyle aynıysa alınır.
  // Talepte geçerli ISBN yoksa (i13 boş): ürün adı talep adıyla (%70 kelime) ve yayınevi talepteki yayınevi ile tutmalı.
  async function kySearch(title, publisher, i13) {
    const t = requestTitle(title).replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    // Kitapyurdu araması bütün kelimeleri arar: okulun eklediği "Seti", "1-" gibi parçalar sonucu boşaltır.
    // Önce tam ad, sonra adın parçaları (tire, iki nokta, eğik çizgiden bölünmüş), uzun olandan başlayarak.
    const parts = requestTitle(title).split(/\s*[-–—:\/()]\s*/).map((v) => v.replace(/^\d+[.\s]*/, '').trim()).filter((v) => words(v).length >= 2);
    // Sayıdan önceki baştaki kelimeler ("Tom Sawyer 100 Temel Eser" → "Tom Sawyer").
    const lead = t.split(/\s+\d/)[0].trim();
    const queries = [...new Set([t, ...parts.sort((a, b) => b.length - a.length), ...(words(lead).length >= 2 ? [lead] : [])])].slice(0, 3);
    const want = words(t).filter((w) => !KY_NOISE.has(w));
    const score = (u) => { const slug = u.split('/').slice(-2, -1)[0] || ''; return want.length ? want.filter((w) => slug.includes(w)).length / want.length : 0; };
    const seen = new Set();
    let opened = 0;
    for (const q of queries) {
      if (stopFlag) return null;
      const h = await kyGet('https://www.kitapyurdu.com/index.php?route=product/search&filter_name=' + encodeURIComponent(q));
      await sleep(EXT_PAUSE);
      const links = [...new Set([...h.matchAll(/href="(https:\/\/www\.kitapyurdu\.com\/kitap\/[^"?]+?\/\d+\.html)(?:\?[^"]*)?"/g)].map((m) => m[1]))]
        .filter((u) => !seen.has(u) && (i13 || score(u) >= 0.6)); // ISBN'siz: adresi talep adına benzemeyen ürün açılmaz
      links.sort((a, b) => score(b) - score(a));
      for (const url of links) {
        if (stopFlag || opened >= 4) return null;
        seen.add(url);
        opened += 1;
        const p = await kyGet(url);
        await sleep(EXT_PAUSE);
        for (const block of p.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
          let j;
          try { j = JSON.parse(block[1]); } catch { continue; }
          const book = (j['@graph'] || [j]).find((n) => [].concat(n['@type']).includes('Book'));
          const name = (v) => [].concat(v || []).map((x) => (typeof x === 'object' ? x.name : x)).filter(Boolean).join(', ');
          if (!book) continue;
          if (i13 ? isbnParse(book.isbn).i13 !== i13 : !(kyTitleOk(t, book.name) && pubOk(publisher, name(book.publisher)))) continue;
          return { ad: book.name || '', yazar: name(book.author), yayinevi: name(book.publisher), yil: String(book.datePublished || '').slice(0, 4),
            sayfa: String(book.numberOfPages || ''), url, isbn: isbnParse(book.isbn).i13 || '',
            uyari: !i13 && numbers(t) !== numbers(book.name) ? `Dikkat: numara farklı (talep: ${numbers(t) || 'yok'}, Kitapyurdu: ${numbers(book.name) || 'yok'})` : '' };
        }
      }
    }
    return null;
  }
  // ISBN'siz Kitapyurdu eşleşmesi daha sıkı: talep adındaki anlamlı kelimelerin %85'i ürün adında olmalı ("Seti", "Serisi" sayılmaz);
  // ürün takım/set ise ("10 kitap", "set") talep de takım olmalı.
  const KY_NOISE = new Set(['seti', 'set', 'serisi', 'seri', 'ciltli', 'kitap', 'kitabi', 'ilkogretim', 'ile', 've']);
  function kyTitleOk(request, found) {
    const a = words(request).filter((w) => !KY_NOISE.has(w)), b = new Set(words(found));
    if (!a.length || a.filter((w) => b.has(w)).length / a.length < 0.85) return false;
    const isSet = (v) => /(^|\s)seti?(\s|$)|\d+\s*(kitap|'?l[iıu]k?\s*(set|kitap))/.test(String(v).toLocaleLowerCase('tr'));
    return isSet(found) === isSet(request) || !isSet(found);
  }
  // Bir talep için dış kaynak: önce Millî Kütüphane (ISBN, yoksa ad+yayınevi), sonra Kitapyurdu (yalnız geçerli ISBN'le doğrulanabilir).
  async function externalOne(r) {
    const [id, title, publisher] = [r[0], r[3], r[5]];
    const req = reqOf(r);
    const base = { id: String(id), zaman: Date.now(), isbn: req.isbn?.valid ? req.isbn.i13 : '', v: EXT_RULES };
    if (req.isbn?.valid) {
      for (const q of [req.isbn.i13, req.isbn.i10].filter(Boolean)) {
        const hit = (await mkSearch(q, 4)).find((x) => sameTitle(title, x.ad));
        await sleep(EXT_PAUSE);
        if (hit) return { ...base, kaynak: 'Millî Kütüphane', nasil: 'ISBN', ...hit, url: mkUrl(q, 4) };
        if (stopFlag) return null;
      }
      const ky = await kySearch(title, publisher, req.isbn.i13);
      if (ky) return { ...base, kaynak: 'Kitapyurdu', nasil: 'ad + ISBN', ...ky, isbn: req.isbn.i13 };
    } else {
      const t = requestTitle(title).slice(0, 60);
      const hit = (await mkSearch(t, 1)).slice(0, 20).find((x) => sameTitle(title, x.ad) && pubOk(publisher, x.kunye));
      await sleep(EXT_PAUSE);
      if (hit) return { ...base, kaynak: 'Millî Kütüphane', nasil: 'ad + yayınevi', ...hit, isbn: '', url: mkUrl(t, 1) };
      if (stopFlag) return null;
      const ky = await kySearch(title, publisher, '');
      if (ky) return { ...base, kaynak: 'Kitapyurdu', nasil: 'ad + yayınevi', ...ky };
    }
    return stopFlag ? null : { ...base, kaynak: '' };
  }
  async function external(limit = 0) {
    if (running) return;
    if (!last) return say('Önce sayfada bir sekmeye (ör. Beklemede) tıklayın.');
    running = true;
    stopFlag = false;
    refresh();
    try {
      const rows = await readStore('rows', 'getAll');
      const rowById = new Map(rows.map((r) => [String(r[0]), r]));
      const bound = new Set((await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'))).map((k) => String(k).slice(2)));
      const seen = new Set((await readStore('meta', 'getAll', extRange())).filter((d) => d.kaynak || (d.v || 1) >= EXT_RULES).map((d) => String(d.id)));
      let todo = (await readStore('meta', 'getAll', matchRange()))
        .filter((m) => m[3] === 'Bulunamadı' && !kohaPending(m) && !bound.has(String(m[0])) && !seen.has(String(m[0])) && rowById.has(String(m[0])))
        .map((m) => rowById.get(String(m[0])));
      const kohaWait = (await readStore('meta', 'getAll', matchRange())).filter(kohaPending).length;
      if (!todo.length) return say(kohaWait ? `Önce "Koha: tümü" ile Koha'ya bakın: ${kohaWait} talep bekliyor. Dış kaynaklara yalnız Koha'da da bulunamayanlar gider.`
        : "Dış kaynakta aranacak talep yok: veritabanında ve Koha'da bulunamayanların hepsine bakıldı (ya da önce eşleştirin).");
      if (limit) todo = todo.slice(0, limit);
      say(`Dış kaynaklar 0 / ${todo.length} · Millî Kütüphane ve Kitapyurdu'nda aranıyor (her siteye saniyede en çok bir istek)…`);
      const started = Date.now();
      let n = 0, mk = 0, ky = 0, none = 0, failed = 0, lastErr = '';
      for (const r of todo) {
        if (stopFlag) break;
        let res = null;
        try {
          res = await externalOne(r);
        } catch (e) {
          failed += 1;
          lastErr = e.message;
          if (/köprü|yeniden yükleyip|reddediyor|İzin verilmeyen/.test(e.message) || failed >= 5) { stopFlag = true; break; }
          await sleep(5000);
          continue;
        }
        if (!res) break;
        await tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(res, 'd:' + res.id));
        n += 1;
        if (res.kaynak === 'Millî Kütüphane') mk += 1; else if (res.kaynak === 'Kitapyurdu') ky += 1; else none += 1;
        const left = Math.ceil(((Date.now() - started) / n) * (todo.length - n) / 60000);
        say(`Dış kaynaklar ${n} / ${todo.length} · Millî Kütüphane: ${mk} · Kitapyurdu: ${ky} · yok: ${none} · kalan yaklaşık ${left} dk`);
      }
      say(`Dış kaynaklar: ${n} talebe bakıldı. Millî Kütüphane: ${mk} · Kitapyurdu: ${ky} · hiçbir yerde yok: ${none}`
        + `${failed ? ` · ${failed} hata (son: ${lastErr.slice(0, 120)})` : ''}${stopFlag && n < todo.length ? ' · durdu, yeniden basınca kaldığı yerden sürer' : ''}. Hiçbir talep değiştirilmedi.`);
    } catch (e) {
      say(`Dış kaynaklar durdu: ${e.message}. Yeniden basınca kaldığı yerden sürer.`);
    } finally {
      running = false;
      refresh();
    }
  }

  const RESCAN_AFTER = 24 * 3600 * 1000; // yeniden taramada son 1 günde bakılanlar atlanır

  // mode 'rescan': eşleştirilmiş ama Kesin olmayan ve bağlanmamış talepler yeniden aranır (sonradan eklenen kayıtlar için).
  async function match(limit, mode = 'normal') {
    if (running) return;
    if (!last) return say('Önce sayfada bir sekmeye (ör. Beklemede) tıklayın.');
    running = true;
    stopFlag = false;
    refresh();
    try {
      await reclassStored();
      const state = await getState();
      const sistem = state?.mode === 'sistem';
      if (!state || !state.done || (state.mode !== 'tam' && !sistem)) return say('Önce okulu arayıp "Beklemede"ye tıklayın, sonra "1 Talepleri al".');
      // Yerel katalog: hazır değilse yüklenir (ilk kez birkaç dakika); hazırsa sonradan eklenen kayıtlar alınır.
      if (mode !== 'koha' && await ensureLocal()) { try { await syncLocal(); } catch { /* güncellenemedi: yerel kopyayla sürer */ } }
      if (stopFlag) return say('Duraklatıldı. Yeniden basınca kaldığı yerden sürer.');
      let rows = await readStore('rows', 'getAll');
      if (sistem && state.wave) {
        const ids = await waveIds(state.wave);
        if (ids.size) rows = rows.filter((r) => ids.has(String(r[0])));
      }
      if (!sistem && rows.length > MATCH_LIMIT) return say(`Listede ${rows.length} talep var. Tek okula daraltıp yeniden aktarın (en çok ${MATCH_LIMIT}).`);
      // Koha'sı yapılamamış satırlar yeniden denenir.
      const rowById = new Map(rows.map((r) => [String(r[0]), r]));
      const bound = new Set((await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'))).map((k) => String(k).slice(2)));
      // Eski kural sürümüyle yazılmış ve henüz bağlanmamış sonuçlar bir kez yeniden eşleştirilir.
      const stale = (m) => !bound.has(String(m[0])) && (m[13] || 1) < MATCH_RULES;
      const done = new Set((await readStore('meta', 'getAll', matchRange()))
        .filter((m) => !(String(m[12]).startsWith(KOHA_FAILED) && setting('kohaInMatch')) && !stale(m)).map((m) => 'm5:' + m[0]));
      let todo = rows.filter((r) => !done.has('m5:' + r[0]));
      if (mode === 'koha') {
        const waiting = (await readStore('meta', 'getAll', matchRange())).filter((m) => kohaPending(m) && !bound.has(String(m[0])) && rowById.has(String(m[0])));
        if (!waiting.length) return say("Koha'da aranacak talep yok: veritabanında bulunamayanların hepsine Koha'da bakıldı (ya da önce eşleştirin).");
        todo = waiting.map((m) => rowById.get(String(m[0])));
      }
      const before = new Map(), prevLabel = new Map();
      if (mode === 'rescan') {
        const prev = (await readStore('meta', 'getAll', matchRange())).filter((m) => m[3] !== 'Kesin' && !bound.has(String(m[0])) && rowById.has(String(m[0])));
        let cand = prev;
        const fresh = prev.filter((m) => !m[14] || Date.now() - m[14] > RESCAN_AFTER);
        if (!prev.length) return say('Yeniden taranacak talep yok: hepsi Kesin ya da bağlanmış.');
        if (!fresh.length) {
          if (!confirm(`Kesin olmayan ${prev.length} talebin hepsi son 24 saatte tarandı.\n\nYine de yeniden taransın mı? (Yalnız okur, hiçbir şeyi değiştirmez.)`)) return say('Yeniden tarama yapılmadı.');
        } else cand = fresh;
        for (const m of cand) { before.set(String(m[0]), m[3]); prevLabel.set(String(m[0]), m[3]); }
        todo = cand.map((m) => rowById.get(String(m[0])));
      }
      if (!todo.length) { await exportMatches(rows); return; }
      if (sistem && mode !== 'koha' && mode !== 'rescan' && !limit && todo.length > SISTEM_BATCH) {
        const later = todo.slice(SISTEM_BATCH);
        todo = todo.slice(0, SISTEM_BATCH);
        await parkLater(state, later);
        const keep = new Set(todo.map((r) => String(r[0])));
        rows = rows.filter((r) => keep.has(String(r[0])) || done.has('m5:' + r[0]));
      }
      if (limit) todo = todo.slice(0, limit); // "Sonraki 30": henüz eşleştirilmemiş ilk 30
      const started = Date.now();
      let n = 0, next = 0;
      let failure = null;
      const worker = async () => {
        try {
          await work();
        } catch (e) {
          failure ||= e; // ilk hata saklanır, öteki aramalar da durur
          stopFlag = true;
        }
      };
      const work = async () => {
        while (!stopFlag && next < todo.length) {
          while (!stopFlag && pace.active >= pace.limit) await sleep(250);
          if (stopFlag || next >= todo.length) return;
          const r = todo[next++];
          pace.active += 1;
          try {
            await one(r);
          } finally {
            pace.active -= 1;
          }
        }
      };
      const one = async (r) => {
        {
          const [id, title, publisher] = [r[0], r[3], r[5]];
          const req = reqOf(r);
          // Koha kipinde veritabanına zaten bakıldı: doğrudan Koha'ya geçilir.
          let v = mode === 'koha' ? { level: RESULT_ORDER.length - 1, count: 0, years: '' } : await lookup(title, publisher, req);
          let label = RESULT_ORDER[v.level];
          let fromKoha = false;
          const askKoha = !sistem && (mode === 'koha' || mode === 'both' || setting('kohaInMatch') || String(prevLabel.get(String(id)) || '').startsWith('Koha'));
          if (!stopFlag && label === 'Bulunamadı' && !askKoha) v = { ...v, reason: KOHA_PENDING };
          if (!stopFlag && label === 'Bulunamadı' && askKoha) {
            v = await koha(id, title, publisher, req);
            label = v.label;
            fromKoha = true;
            const again = v.best && !stopFlag ? await lookupByKohaTitle(title, publisher, v.best, req) : null;
            if (again) {
              v = again;
              label = RESULT_ORDER[again.level];
              fromKoha = false;
            }
          }
          if (stopFlag) return; // yarım kalan arama kaydedilmez
          await saveMatch(matchRow(id, title, publisher, label, v, fromKoha));
          n += 1;
          paceDone();
          const leftMin = ((Date.now() - started) / n) * (todo.length - n) / 60000;
          const left = n < 30 ? 'ölçülüyor' : remainLabel(leftMin);
          if (!stopFlag) say(`${mode === 'koha' ? 'Koha · ' : ''}Eşleştirme ${n} / ${todo.length}${sistem ? ' · bu dilim' : ''} · kalan ${left} · aynı anda ${pace.limit} talep${pace.troubles ? ` · ${pace.troubles} kez yavaşladı` : ''}`);
        }
      };
      paceReset();
      queryCache = new Map();
      try {
        await Promise.all(Array.from({ length: PACE.max }, worker));
      } finally {
        pace.on = false;
        queryCache = null;
      }
      if (failure) throw failure;
      await exportMatches(rows);
      if (mode === 'koha') {
        const after = new Map((await readStore('meta', 'getAll', matchRange())).map((m) => [String(m[0]), m]));
        const res = todo.map((r) => after.get(String(r[0]))).filter(Boolean);
        const c = (f) => res.filter(f).length;
        say(`Koha araması: ${res.length} talep. Veritabanında (Koha'daki adla) bulunan: ${c((m) => !String(m[3]).startsWith('Koha') && m[3] !== 'Bulunamadı')} · `
          + `Koha: Kesin: ${c((m) => m[3] === 'Koha: Kesin')} · Koha: Kontrol: ${c((m) => m[3] === 'Koha: Kontrol')} · Hiçbir yerde yok: ${c((m) => m[3] === 'Bulunamadı' && !kohaPending(m))}`
          + `${c(kohaPending) ? ` · Koha'ya bakılamayan: ${c(kohaPending)} (yeniden basınca denenir)` : ''}. Hiçbir talep değiştirilmedi.`);
      }
      if (mode === 'rescan') {
        const now = new Map((await readStore('meta', 'getAll', matchRange())).map((m) => [String(m[0]), m[3]]));
        const moves = new Map();
        let checked = 0;
        for (const [id, was] of before) {
          const is = now.get(id);
          if (!is) continue;
          checked += 1;
          if (is !== was) moves.set(`${was} → ${is}`, (moves.get(`${was} → ${is}`) || 0) + 1);
        }
        const toKesin = [...moves].filter(([k]) => k.endsWith('→ Kesin')).reduce((a, [, n]) => a + n, 0);
        const left = before.size - checked;
        say(`Yeniden tarama: ${checked} talep tarandı${left ? ` (${left} talep yarıda kaldı, yeniden basınca sürer)` : ''}. `
          + (moves.size ? `${toKesin} talep Kesin'e çıktı. Değişenler: ${[...moves].map(([k, n]) => `${k}: ${n}`).join(' · ')}.` : 'Hiçbir talebin sınıfı değişmedi.')
          + ' Sistemde hiçbir şey değişmedi; yeni sonuçlar onay ekranında.');
      }
    } catch (e) {
      say(e.auth
        ? 'Oturum süresi doldu. Sayfayı yenileyin, sonra "2 Eşleştir" ile sürdürün.'
        : `Durdu: ${e.message}. "2 Eşleştir" ile kaldığı yerden sürer.`);
    } finally {
      running = false;
      refresh();
    }
  }

  // Otomatik Excel yalnız ayar açıksa ("İşlemlerden sonra Excel indir", varsayılan kapalı); özet mesaj her zaman yazılır.
  async function exportMatches(rows, force = false) {
    const wanted = new Set(rows.map((r) => String(r[0])));
    const all = (await readStore('meta', 'getAll', matchRange())).filter((r) => wanted.has(String(r[0])));
    all.sort((a, b) => RESULT_ORDER.indexOf(a[3]) - RESULT_ORDER.indexOf(b[3]) || String(a[1]).localeCompare(String(b[1]), 'tr'));
    if (force || setting('autoReport')) {
      const chunks = [sheetHead(MATCH_COLUMNS.map(([, w]) => w)), rowXml(MATCH_COLUMNS.map(([t]) => t)),
        ...all.map((r) => rowXml(r.slice(0, MATCH_COLUMNS.length))), '</sheetData></worksheet>'];
      await download(chunks, 'Eşleştirme', `eslestirme-${new Date().toISOString().slice(0, 10)}.xlsx`);
    }
    const counts = RESULT_ORDER.map((k) => [k, all.filter((r) => r[3] === k).length]).filter(([, n]) => n).map(([k, n]) => `${k}: ${n}`).join(' · ');
    say(`${all.length} / ${rows.length} talep eşleştirildi. ${counts}. Hiçbir talep değiştirilmedi.`);
  }

  // ---- Bağlama: sistemi DEĞİŞTİRİR. Yalnız "Kesin" eşleşmeler, kullanıcı listeyi onaylarsa. ----
  // Sitenin kendi "Seç ve Tamamla" isteği: POST /api/KatalogTalepleri/{talepId}/FulfillFromExisting {katalogId}
  const BIND_MAX = 25; // bir seferde en çok
  const KESIN_MAX = 50; // yalnız "Kesin" sınıfında (bir sayfa)
  const KOHA_MAX = 20; // Koha'dan aktarma kataloğa kayıt ekler; kontroller paralel, yazma tek tek
  const KOHA_CHECKERS = 5; // aktarmadan önceki kontroller (veritabanı + Koha) aynı anda en çok bu kadar kitapta

  // Sitenin geçici hataları (502/503/504, bağlantı kopması, zaman aşımı) için bekleme süreleri.
  const TRANSIENT_WAITS = [5, 15, 30];
  const isTransient = (e) => /^Sunucu 50[234]|^Bağlantı hatası|^Zaman aşımı/.test(e?.message || '');
  // GET ve PUT aynı istekle tekrarlanabilir: geçici hatada bekleyip yeniden denenir. POST (bağlama) burada tekrarlanmaz.
  async function api(method, path, body, timeout) {
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        return await apiOnce(method, path, body, timeout);
      } catch (e) {
        if (/^Sunucu 401/.test(e.message) && !renewed && await refreshAuth()) { renewed = true; attempt--; continue; }
        if (method === 'POST' || !isTransient(e) || attempt >= TRANSIENT_WAITS.length || stopFlag) throw e;
        const w = TRANSIENT_WAITS[attempt];
        say(`Site geçici olarak yanıt vermiyor (${e.message.slice(0, 40)}). ${w} sn sonra yeniden deneniyor (${attempt + 1}/${TRANSIENT_WAITS.length})…`);
        await sleep(w * 1000);
      }
    }
  }
  function apiOnce(method, path, body, timeout) {
    return new Promise((res, rej) => {
      const x = new XMLHttpRequest();
      origOpen.call(x, method, new URL(path, new URL(last.url, location.origin)).toString());
      for (const [k, v] of Object.entries(last.headers)) if (!/^content-type$/i.test(k)) origHeader.call(x, k, v);
      if (body) origHeader.call(x, 'Content-Type', 'application/json');
      x.timeout = timeout || 120000;
      x.onload = () => {
        if (x.status < 200 || x.status >= 300) return rej(new Error(`Sunucu ${x.status}: ${String(x.responseText).slice(0, 200)}`));
        try { res(x.responseText ? JSON.parse(x.responseText) : null); } catch { res(null); }
      };
      x.onerror = () => rej(new Error('Bağlantı hatası'));
      x.ontimeout = () => rej(new Error('Zaman aşımı (işlem yapılmış olabilir, sistemden kontrol edin)'));
      origSend.call(x, body ? JSON.stringify(body) : null);
    });
  }

  // Sitenin "Güncelle" penceresinin gönderdiği alanlar (KatalogTalepleriView: Fa()). Yalnız baslik değişir.
  const TALEP_FIELDS = ['id', 'kutuphaneId', 'katalogId', 'isbn', 'baslik', 'yazarAdi', 'yayinevi', 'basimYili', 'basimSayisi',
    'talepDurumu', 'aciklama', 'redAciklamasi', 'talepEdenKullaniciId', 'kataloglayanKullaniciId', 'talepTarihi', 'tamamlanmaTarihi'];
  const cleanName = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

  // Talep adını katalogdaki adla değiştirir. Döner: 'aynı' | 'değişti'. Bir terslik olursa hata fırlatır (bağlama yapılmaz).
  // Talebi bağlamadan önce düzeltir: adı katalogdaki adla (istenirse), ISBN'i yalnız talepteki geçersiz ya da boşsa
  // katalogdaki geçerli ISBN ile. Döner: { title, isbn, oldIsbn } durum yazıları. Terslikte hata fırlatır (bağlama yapılmaz).
  function catalogIsbn(v) {
    for (const t of String(v || '').split(/[^0-9Xx-]+/)) if (isbnParse(t).valid) return t.replace(/-/g, '').toUpperCase();
    return '';
  }
  // ISBN ve ad katalog kaydıyla tutuyor mu (eşleştirme bu yüzden "talepteki ISBN ile bulundu" der)? Yayınevi yalnız o zaman düzeltilir.
  const isbnMatches = (reqIsbn, catIsbn) => { const q = isbnParse(reqIsbn); return q.valid && isbnKeys(catIsbn).has(q.i13); };
  async function updateRequest(path, before, { title = null, isbn = null, publisher = null } = {}) {
    const out = { title: title === null ? 'İstenmedi' : 'Zaten aynıydı', isbn: isbn === null ? 'İstenmedi' : '', oldIsbn: String(before.isbn ?? ''),
      pub: publisher === null ? 'İstenmedi' : 'Zaten aynıydı', oldPub: String(before.yayinevi ?? '') };
    const body = {};
    for (const k of TALEP_FIELDS) body[k] = before[k];
    const changed = [];
    if (title !== null) {
      const want = cleanName(title);
      if (!want) throw new Error('Katalog adı boş; talep değiştirilmedi');
      if (cleanName(before.baslik) !== want) { body.baslik = want; changed.push('baslik'); out.title = 'Değişti'; }
    }
    if (isbn !== null) {
      const newIsbn = catalogIsbn(isbn);
      const had = String(before.isbn ?? '').trim();
      if (isbnParse(before.isbn).valid) out.isbn = 'Geçerliydi, dokunulmadı';
      else if (newIsbn) { body.isbn = newIsbn; changed.push('isbn'); out.isbn = `Değişti (${newIsbn})`; }
      else if (had) { body.isbn = ''; changed.push('isbn'); out.isbn = 'Geçersizdi, silindi (katalogda geçerli ISBN yok)'; }
      else out.isbn = 'Boştu, katalogda da geçerli ISBN yok';
    }
    if (publisher !== null) {
      const want = cleanName(publisher);
      if (want && cleanName(before.yayinevi) !== want) { body.yayinevi = want; changed.push('yayinevi'); out.pub = 'Değişti'; }
    }
    if (!changed.length) return out;
    const missing = TALEP_FIELDS.filter((k) => !(k in before));
    if (missing.length) throw new Error(`Talep kaydında beklenen alan yok (${missing.join(', ')}); talep değiştirilmedi`);
    if (String(before.talepDurumu) !== '1') throw new Error('Talep Beklemede değil; talep değiştirilmedi');
    await api('PUT', '/api/KatalogTalepleri', body);
    const after = await api('GET', path);
    if (String(after?.talepDurumu) !== '1') throw new Error(`Talep düzeltildikten sonra durum ${after?.talepDurumu ?? '?'} oldu; bağlanmadı, sistemden kontrol edin`);
    if (changed.includes('baslik') && cleanName(after?.baslik) !== body.baslik) throw new Error(`Ad değişmedi (sunucudaki: "${after?.baslik ?? '?'}"); bağlanmadı`);
    if (changed.includes('isbn') && String(after?.isbn ?? '').replace(/-/g, '').trim().toUpperCase() !== body.isbn) throw new Error(`ISBN değişmedi (sunucudaki: "${after?.isbn ?? '?'}"); bağlanmadı`);
    // Sitenin kendi düzenleme penceresinde yayınevi yok: sunucu kabul etmezse bağlama yine yapılır, not düşülür.
    if (changed.includes('yayinevi') && cleanName(after?.yayinevi) !== body.yayinevi) out.pub = `Sunucu değiştirmedi (sistemdeki: ${after?.yayinevi ?? '?'})`;
    for (const k of TALEP_FIELDS) {
      if (changed.includes(k) || k === 'talepDurumu') continue;
      if (k === 'yayinevi' && publisher !== null) continue;
      if (JSON.stringify(after[k] ?? null) !== JSON.stringify(before[k] ?? null) && !/tarihi$/i.test(k)) {
        throw new Error(`Talep düzeltilirken "${k}" alanı da değişti; bağlanmadı, sistemden kontrol edin`);
      }
    }
    return out;
  }

  async function pending() {
    const wanted = new Set((await readStore('rows', 'getAll')).map((r) => String(r[0])));
    const tried = new Set(await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff')));
    return (await readStore('meta', 'getAll', matchRange()))
      .filter((m) => (m[9] || m[3] === 'Koha: Kesin') && wanted.has(String(m[0])) && !tried.has('b:' + m[0]))
      .sort((a, b) => RESULT_ORDER.indexOf(a[3]) - RESULT_ORDER.indexOf(b[3]) || String(a[1]).localeCompare(String(b[1]), 'tr'));
  }

  // Katalog adında, talep adında karşılığı olmayan harfleri işaretler (noktalama ve Türkçe harf farkı sayılmaz).
  function marked(request, catalogTitle) {
    const a = [...fold(request)];
    const chars = [...String(catalogTitle)];
    const b = chars.map((ch) => fold(ch));
    const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        L[i][j] = b[j] && a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      }
    }
    const same = b.map((x) => !x);
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
      if (b[j] && a[i] === b[j] && L[i][j] === L[i + 1][j + 1] + 1) { same[j] = true; i++; j++; }
      else if (!b[j] || L[i][j + 1] >= L[i + 1][j]) j++;
      else i++;
    }
    const out = document.createElement('span');
    chars.forEach((ch, j) => {
      if (same[j]) return out.append(ch);
      const m = document.createElement('mark');
      m.textContent = ch;
      out.append(m);
    });
    return out;
  }

  // ---- Tüm sistem: bekleyen taleplerin hepsi alınır, eklenti kataloğu kendisi karşılaştırır.
  // Sitenin "Katalogda hazır" menüsü kullanılmaz. Her satır yalnız kendi kütüphanesine bağlanır. Kişi adı tutulmaz.
  function libraryOf(item) {
    if (!item || typeof item !== 'object') return { name: '', id: '' };
    const nested = item.kutuphane || item.Kutuphane || {};
    const name = [item.kutuphaneAdi, item.KutuphaneAdi, nested.ad, nested.Ad, nested.adi, nested.Adi]
      .map((v) => String(v ?? '').replace(/\s+/g, ' ').trim()).find(Boolean) || '';
    const id = [item.kutuphaneId, item.KutuphaneId, nested.id, nested.Id]
      .map((v) => (v == null || v === '' ? '' : String(v).trim())).find(Boolean) || '';
    return { name, id };
  }
  // Kütüphane adı zorunlu. Kimlik iki tarafta da varsa o da tutmalı; biri boşsa ad yeter.
  function sameLibrary(storedName, storedId, fresh) {
    const lib = libraryOf(fresh);
    if (!lib.name || !storedName) return false;
    if (fold(lib.name) !== fold(storedName)) return false;
    if (storedId && lib.id && String(storedId) !== String(lib.id)) return false;
    return true;
  }
  // Talep kaydı okul alanı döndürmezse grup detayındaki doğrulama geçerli kalır.
  // Ad veya kimlik döndüyse listedeki kütüphane ile çelişmemelidir.
  function liveLibraryOk(storedName, storedId, fresh) {
    const lib = libraryOf(fresh);
    if (lib.name && (!storedName || fold(lib.name) !== fold(storedName))) return false;
    if (lib.id && storedId && String(lib.id) !== String(storedId)) return false;
    if (!storedName) return false;
    return true;
  }
  const groupKey = (katalogId, anahtar) => JSON.stringify([String(katalogId || ''), String(anahtar || '')]);
  async function waveIds(wave) {
    const keys = await readStore('meta', 'getAllKeys', IDBKeyRange.bound('wv:', 'wv:\uffff'));
    const vals = await readStore('meta', 'getAll', IDBKeyRange.bound('wv:', 'wv:\uffff'));
    const ids = new Set();
    keys.forEach((k, i) => { if (vals[i] === wave) ids.add(String(k).slice(3)); });
    return ids;
  }
  async function saveWave(items, state) {
    return tx(['rows', 'meta'], 'readwrite', (t) => {
      for (const item of items) {
        const id = String(item.id ?? item.Id ?? '');
        if (!id) continue;
        t.objectStore('rows').put(toRow(item), id);
        t.objectStore('meta').put(state.wave, 'wv:' + id);
      }
      t.objectStore('meta').put(state, 'state');
    });
  }
  const putState = (state) => tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(state, 'state'));
  async function advanceWave(state) {
    state.wave = (state.wave || 1) + 1;
    state.waveOpen = false;
    state.done = false;
    const ahead = (await waveIds(state.wave + 1)).size > 0;
    state.more = !!state.more || ahead;
    await putState(state);
  }
  async function parkLater(state, later) {
    let wave = state.wave || 1;
    let n = 0;
    await tx(['meta'], 'readwrite', (t) => {
      for (const r of later) {
        if (n === 0) wave += 1;
        t.objectStore('meta').put(wave, 'wv:' + r[0]);
        n += 1;
        if (n >= SISTEM_BATCH) n = 0;
      }
      state.more = true;
      t.objectStore('meta').put(state, 'state');
    });
  }
  async function unboundKesin(wave) {
    const ids = await waveIds(wave);
    if (!ids.size) return 0;
    const tried = new Set((await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'))).map((k) => String(k).slice(2)));
    const rows = new Map((await readStore('rows', 'getAll')).map((r) => [String(r[0]), r]));
    let n = 0;
    for (const m of await readStore('meta', 'getAll', matchRange())) {
      const id = String(m[0]);
      const row = rows.get(id);
      if (!ids.has(id) || tried.has(id) || !row || !row[17]) continue;
      if (m[3] === 'Kesin' && m[9]) n += 1;
    }
    return n;
  }
  async function openSystem() {
    const r = registry();
    r[SISTEM_DB] = { key: SISTEM_KEY, label: 'Tüm sistem · kendi karşılaştırması' };
    saveRegistry(r);
    useWorkspace(SISTEM_DB);
    if (ws !== SISTEM_DB) throw new Error('Bu sekmede başka bir iş sürüyor');
  }
  async function runSystem() {
    if (running) return;
    if (!last) return say('Önce Katalog Talepleri sayfasında bir sekmeye tıklayın (oturum için). Okul aramanız gerekmez.');
    try { await openSystem(); } catch (e) { return say(e.message); }
    for (;;) {
      const before = await getState().catch(() => null);
      if (!(before?.kendi === 1 && before.waveOpen)) await exclusive(runSystemHere);
      if (stopFlag) return;
      const after = await getState().catch(() => null);
      if (!after?.waveOpen || after.kendi !== 1) return;
      await exclusive(() => match(0, 'sistem'));
      if (stopFlag) return;
      const step = await reviewSystem();
      if (step !== 'next') return;
    }
  }
  async function runSystemHere() {
    running = true;
    stopFlag = false;
    refresh();
    try {
      let state = await getState();
      if (state && state.kendi !== 1) {
        if (!confirm('Bu liste sitenin "Katalogda hazır" menüsünden alınmış. Silinip talepler 5000\'lik dilimler halinde alınıp eklenti kendisi karşılaştırsın mı? Sitedeki bağlar geri açılmaz.')) {
          return say('Liste duruyor.');
        }
        await clearAll();
        state = null;
      }
      if (state?.kendi === 1 && state.done && !state.wave) {
        if (!confirm('Kayıtlar artık 5000\'lik dilimler halinde alınacak. Mevcut liste silinip ilk 5000 yeniden alınsın mı? Sitedeki bağlar durur.')) {
          const keys = await readStore('rows', 'getAllKeys');
          state.wave = 1;
          state.waveOpen = true;
          state.more = keys.length > SISTEM_BATCH;
          state.done = true;
          await tx(['meta'], 'readwrite', (t) => {
            let w = 1, n = 0;
            for (const key of keys) {
              t.objectStore('meta').put(w, 'wv:' + key);
              if (++n >= SISTEM_BATCH) { w += 1; n = 0; }
            }
            t.objectStore('meta').put(state, 'state');
          });
          return say(`Mevcut liste ${SISTEM_BATCH}'lik dilimlere bölündü. Önce ilk dilim karşılaştırılır; süre bütün listeye göre hesaplanmaz.`);
        }
        await clearAll();
        state = null;
      }
      if (state?.waveOpen) return;
      if (!state || state.kendi !== 1) state = { key: SISTEM_KEY, mode: 'sistem', kendi: 1, wave: 1, waveOpen: false, more: false, done: false };
      state.mode = 'sistem';
      state.kendi = 1;
      const known = new Set((await readStore('rows', 'getAllKeys')).map(String));
      let added = (await waveIds(state.wave)).size;
      if (added >= SISTEM_BATCH) {
        const ahead = (await waveIds(state.wave + 1)).size > 0;
        state.waveOpen = true;
        state.done = true;
        state.more = ahead || !!state.more;
        await putState(state);
        return say(`Dilimin ${state.wave}: ${Math.min(added, SISTEM_BATCH)} talep. Karşılaştırma yalnız bu dilim için.`);
      }
      let size = 100;
      let withId = true;
      let page = 0;
      while (!stopFlag && added < SISTEM_BATCH) {
        const body = { sort: [{ field: 'TalepTarihi', dir: 'asc' }], filter: { field: 'TalepDurumu', operator: 'eq', value: '1' } };
        if (withId) body.sort.push({ field: 'Id', dir: 'asc' });
        let j;
        try {
          j = await api('POST', `/api/KatalogTalepleri/GetList/ByDynamic?PageIndex=${page}&PageSize=${size}`, body);
        } catch (e) {
          const msg = e.message || '';
          if (withId && page === 0) { withId = false; continue; }
          if (size > 50 && /^Sunucu (400|500)/.test(msg)) { size = 50; continue; }
          throw e;
        }
        const items = j?.items || j?.Items || [];
        if (!Array.isArray(items)) throw new Error('Talep listesi beklenen biçimde gelmedi');
        const pages = j.pages || j.Pages || 0;
        state.count = j.count ?? j.Count ?? state.count;
        const fresh = [];
        for (const it of items) {
          const id = String(it?.id ?? it?.Id ?? '');
          if (!id || known.has(id)) continue;
          fresh.push(it);
        }
        const take = fresh.slice(0, SISTEM_BATCH - added);
        if (take.length) {
          for (const it of take) known.add(String(it.id ?? it.Id));
          added += take.length;
          await saveWave(take, state);
        }
        const listDone = items.length === 0 || (pages > 0 ? page + 1 >= pages : items.length < size);
        say(`Dilimin ${state.wave}: ${added} / ${SISTEM_BATCH} talep · sayfa ${page + 1} / ${pages || '?'}`);
        if (added >= SISTEM_BATCH) {
          state.more = take.length < fresh.length || !listDone;
          break;
        }
        if (listDone) {
          state.more = false;
          break;
        }
        page += 1;
        await sleep(DELAY_MS);
      }
      if (stopFlag) {
        state.waveOpen = false;
        state.done = false;
        await putState(state);
        return say('Duraklatıldı. "Tüm sistem" bu dilimi 5000\'e tamamlar. Yarım dilim bağlanmaz.');
      }
      if (!added) {
        state.waveOpen = false;
        state.done = true;
        state.more = false;
        await putState(state);
        return say('Bekleyen yeni talep kalmadı.');
      }
      state.waveOpen = true;
      state.done = true;
      await putState(state);
      const ids = await waveIds(state.wave);
      const schools = new Set((await readStore('rows', 'getAll')).filter((r) => ids.has(String(r[0])) && r[17]).map((r) => r[17]));
      say(`Dilimin ${state.wave}: ${added} talep, ${schools.size} kütüphane. Katalogla karşılaştırılacak. Hazır menüsü kullanılmıyor.`);
    } catch (e) {
      say(e.auth
        ? 'Oturum süresi doldu. Sayfayı yenileyin, sonra "Tüm sistem" ile sürdürün.'
        : `Durdu: ${e.message}. "Tüm sistem" ile kaldığı yerden sürer.`);
    } finally {
      running = false;
      refresh();
    }
  }

  async function reviewSystem() {
    if (running) return;
    if (!last) return say('Önce Katalog Talepleri sayfasında bir sekmeye tıklayın.');
    const state = await getState();
    if (!state || state.mode !== 'sistem' || !state.done || state.kendi !== 1 || !state.waveOpen) return say('Önce "Tüm sistem" ile bu dilimin 5000 talebini alıp karşılaştırmayı bitirin.');
    const inWave = state.wave ? await waveIds(state.wave) : new Set();
    const tried = new Set((await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'))).map((k) => String(k).slice(2)));
    const byId = new Map((await readStore('rows', 'getAll')).map((r) => [String(r[0]), r]));
    const allViews = [];
    for (const m of await readStore('meta', 'getAll', matchRange())) {
      const r = byId.get(String(m[0]));
      if (!r || tried.has(String(m[0])) || !m[9]) continue;
      if (inWave.size && !inWave.has(String(m[0]))) continue;
      if (m[3] !== 'Kesin' && m[3] !== 'Kontrol: yazım farkı') continue;
      const anahtar = `${m[6] ?? ''}|${m[7] ?? ''}`;
      allViews.push([m[0], r[17] || '', r[18] || '', m[9], m[4] || '', m[5] || '', m[8] || '', m[6] ?? '', m[7] ?? '',
        r[3] || m[1] || '', r[5] || m[2] || '', r[1] || '', r[6] ?? '', r[7] ?? '', m[3], anahtar]);
    }
    if (!allViews.length) {
      if (state.more) {
        say(`Bu dilimde bağlanacak eşleşme yok. Sonraki ${SISTEM_BATCH} alınıyor.`);
        await advanceWave(state);
        return 'next';
      }
      return say('Kesin ya da yazım farkı eşleşmesi yok.');
    }
    let klass = 'Kesin';
    document.getElementById('talep-onay')?.remove();
    const host = document.createElement('div');
    host.id = 'talep-onay';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
    applyTheme(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      *{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
      .back{position:absolute;inset:0;background:#0f1e2a8c;display:flex;padding:18px}
      .box{margin:auto;width:min(980px,100%);max-height:100%;display:flex;flex-direction:column;background:#fff;color:#1d2329;border-radius:18px;overflow:hidden}
      .top{display:flex;align-items:center;gap:12px;padding:12px 16px;background:linear-gradient(135deg,var(--acc),var(--acc2));color:#fff}
      .ttl{flex:1}.ttl b{display:block;font-size:17px}.ttl small{display:block;opacity:.92;margin-top:2px}
      .hb{padding:8px 12px;border:0;border-radius:10px;background:#ffffff26;color:#fff;font-weight:600;cursor:pointer}
      .find{display:flex;gap:8px;padding:10px 16px;border-bottom:1px solid #eceff2;background:#f8f9fb}
      .find input{flex:1;padding:8px 10px;border:1px solid #d5dbe0;border-radius:10px;font-size:13px}
      .find button.on{background:var(--acc);color:#fff;border-color:var(--acc)}
      .list{overflow:auto;flex:1;padding:8px 0}
      .g{margin:0 12px 12px;border:1px solid #e4e8ec;border-radius:12px;overflow:hidden}
      .gh{padding:10px 12px;background:#f6f8f9}
      .gh b{display:block}.gh small{color:#5c6770}
      .school{display:flex;gap:10px;align-items:flex-start;padding:8px 12px;border-top:1px solid #f0f2f4;font-size:13.5px}
      .school input{margin-top:2px;accent-color:var(--acc)}
      .school .name{font-weight:700}
      .school .bad{color:#9a3412;font-weight:700}
      .school small{display:block;color:#6a727c;font-weight:400}
      footer{display:flex;gap:10px;align-items:center;padding:12px 16px;border-top:1px solid #eceff2}
      .cnt{flex:1;font-size:13px;color:#4d5862}.cnt b{color:#1d2329}
      button.go{padding:12px 18px;border:0;border-radius:12px;background:#b3261e;color:#fff;font-weight:700;cursor:pointer}
      button.go:disabled{opacity:.4}
      button.one{margin-top:8px;padding:6px 10px;border:1px solid var(--acc);border-radius:9px;background:#fff;color:var(--acc2);font-weight:650;cursor:pointer}
      button.bar{padding:8px 12px;border:1px solid var(--acc);border-radius:9px;background:#fff;color:var(--acc2);font-weight:650;cursor:pointer}
      button.bar:disabled{opacity:.4;cursor:default}
      :host([data-mode=dark]) .box{background:#1b1f24;color:#e6e9ec}
      :host([data-mode=dark]) .find,:host([data-mode=dark]) footer{background:#20252b;border-color:#2c333b}
      :host([data-mode=dark]) .find input,:host([data-mode=dark]) button.one,:host([data-mode=dark]) button.bar{background:#232930;color:#e6e9ec;border-color:#3a434d}
      :host([data-mode=dark]) .g{border-color:#2c333b}
      :host([data-mode=dark]) .gh{background:#232930}
      :host([data-mode=dark]) .school{border-color:#262c33}
      :host([data-mode=dark]) .gh small,:host([data-mode=dark]) .school small,:host([data-mode=dark]) .cnt{color:#8f99a3}
    </style>
    <div class="back"><div class="box">
      <header class="top"><div class="ttl"><b>Tüm sistem · kendi karşılaştırması</b><small data-k="sub"></small></div>
        <button class="hb" data-k="close">Kapat</button></header>
      <div class="find">
        <button class="bar on" data-k="kesin" type="button">Kesin</button>
        <button class="bar" data-k="yazi" type="button">Yazım farkı</button>
        <input data-k="q" placeholder="Okul veya kitap ara — yanlış okulu elemek için">
      </div>
      <div class="list" data-k="list"></div>
      <footer>
        <button class="bar" data-k="all" type="button">Hepsini seç</button>
        <button class="bar" data-k="none" type="button">Seçimi temizle</button>
        <span class="cnt" data-k="count"></span>
        <button class="go" data-k="go" disabled>Seçilen okullara bağla</button>
      </footer>
    </div></div>`;
    const el = {};
    for (const n of root.querySelectorAll('[data-k]')) el[n.dataset.k] = n;
    const chosen = new Map();
    const rowsOf = () => allViews.filter((r) => r[14] === klass);
    const bindable = (r) => !!(r[1] && r[3]);
    const visibleBindable = () => {
      const q = fold(el.q.value);
      return rowsOf().filter((r) => bindable(r) && (!q || fold(`${r[1]} ${r[4]} ${r[6]} ${r[9]}`).includes(q)));
    };
    const tally = () => {
      const rows = rowsOf();
      const schools = new Set([...chosen.values()].map((r) => r[1]));
      const ready = visibleBindable();
      const kesinN = allViews.filter((r) => r[14] === 'Kesin').length;
      const yaziN = allViews.length - kesinN;
      el.kesin.textContent = `Kesin (${kesinN})`;
      el.yazi.textContent = `Yazım farkı (${yaziN})`;
      el.kesin.classList.toggle('on', klass === 'Kesin');
      el.yazi.classList.toggle('on', klass !== 'Kesin');
      el.sub.textContent = state.more
        ? `Dilimin ${state.wave || 1}. Kesinlerin hepsi seçili. Onaylanınca sonraki ${SISTEM_BATCH} alınır. Her satır yalnız yazılan kütüphaneye bağlanır.`
        : `Dilimin ${state.wave || 1}. Kesinlerin hepsi seçili. Bu son dilim. Her satır yalnız yazılan kütüphaneye bağlanır.`;
      el.go.textContent = chosen.size ? `${chosen.size} talebi bağla` : 'Seçilen okullara bağla';
      el.all.textContent = ready.length > SISTEM_GROUP_MAX ? `Hepsini seç (ilk ${SISTEM_GROUP_MAX})` : `Hepsini seç (${ready.length})`;
      el.count.innerHTML = chosen.size
        ? `<b>${chosen.size}</b> talep · <b>${schools.size}</b> kütüphane · en çok ${SISTEM_GROUP_MAX}`
        : `${rows.length} talep bekliyor · kütüphane adı yazmayan satır seçilemez`;
      el.go.disabled = !chosen.size || chosen.size > SISTEM_GROUP_MAX;
      el.all.disabled = !ready.length;
    };
    const draw = () => {
      const q = fold(el.q.value);
      const groups = new Map();
      for (const r of rowsOf()) {
        const gk = groupKey(r[3], r[15]);
        if (!groups.has(gk)) groups.set(gk, []);
        groups.get(gk).push(r);
      }
      const ordered = [...groups.values()].sort((a, b) => String(a[0][4]).localeCompare(String(b[0][4]), 'tr'));
      el.list.replaceChildren();
      for (const list of ordered) {
        const shown = list.filter((r) => !q || fold(`${r[1]} ${r[4]} ${r[6]} ${r[9]}`).includes(q));
        if (!shown.length) continue;
        const box = document.createElement('section');
        box.className = 'g';
        const head = document.createElement('div');
        head.className = 'gh';
        const sample = list[0];
        head.innerHTML = `<b></b><small></small>`;
        head.querySelector('b').textContent = sample[4] || 'Adsız katalog kaydı';
        const bits = [sample[5], sample[7], sample[8] ? sample[8] + '. baskı' : '', sample[6], 'Katalog no ' + sample[3]].filter(Boolean);
        head.querySelector('small').textContent = bits.join(' · ') + ` · ${list.length} okul`;
        const ready = list.filter(bindable);
        if (ready.length) {
          const one = document.createElement('button');
          one.className = 'one';
          one.type = 'button';
          one.textContent = ready.length > SISTEM_GROUP_MAX
            ? `Bu kaydın ilk ${SISTEM_GROUP_MAX} okulunu seç`
            : `Bu kaydın okullarını seç (${ready.length})`;
          one.onclick = () => {
            chosen.clear();
            for (const r of ready.slice(0, SISTEM_GROUP_MAX)) chosen.set(String(r[0]), r);
            draw();
          };
          head.append(one);
        }
        box.append(head);
        for (const r of shown) {
          const lab = document.createElement('label');
          lab.className = 'school';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          const ok = bindable(r);
          cb.disabled = !ok;
          cb.checked = chosen.has(String(r[0]));
          cb.onchange = () => {
            if (cb.checked) chosen.set(String(r[0]), r);
            else chosen.delete(String(r[0]));
            tally();
          };
          const text = document.createElement('div');
          const name = document.createElement('div');
          name.className = ok ? 'name' : 'bad';
          name.textContent = ok ? r[1] : 'Kütüphane adı yok — bağlanmaz';
          const sub = document.createElement('small');
          sub.textContent = ['Talep ' + r[0], r[9] || '', r[12] || 'yıl yok', r[13] ? r[13] + '. baskı' : '', r[11] || 'ISBN yok', r[10] || ''].filter(Boolean).join(' · ');
          text.append(name, sub);
          lab.append(cb, text);
          box.append(lab);
        }
        el.list.append(box);
      }
      tally();
    };
    const pickClass = (name) => { klass = name; chosen.clear(); draw(); };
    el.kesin.onclick = () => pickClass('Kesin');
    el.yazi.onclick = () => pickClass('Kontrol: yazım farkı');
    el.q.oninput = draw;
    el.all.onclick = () => {
      chosen.clear();
      for (const r of visibleBindable().slice(0, SISTEM_GROUP_MAX)) chosen.set(String(r[0]), r);
      draw();
    };
    el.none.onclick = () => { chosen.clear(); draw(); };
    el.close.onclick = () => host.remove();
    el.go.onclick = async () => {
      const picked = [...chosen.values()];
      host.remove();
      const done = await exclusive(() => bindSystem(picked));
      if (done) await afterSystemBind();
    };
    for (const r of allViews) {
      if (r[14] === 'Kesin' && r[1] && r[3] && chosen.size < SISTEM_BATCH) chosen.set(String(r[0]), r);
    }
    document.body.appendChild(host);
    draw();
  }
  async function afterSystemBind() {
    const st = await getState().catch(() => null);
    if (!st || st.kendi !== 1 || !st.wave) return;
    const left = await unboundKesin(st.wave);
    if (left > 0) {
      say(`Bu dilimde ${left} kesin talep duruyor. Hepsi bağlanınca sonraki ${SISTEM_BATCH} alınır.`);
      return reviewSystem();
    }
    if (!st.more) return say('Bu dilim bitti. Bekleyen başka talep kalmadı.');
    say(`Dilimin ${st.wave} onaylandı. Sonraki ${SISTEM_BATCH} alınıyor.`);
    await advanceWave(st);
    return runSystem();
  }

  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (!stopFlag && i < items.length) {
        const k = i++;
        await fn(items[k], k);
      }
    }));
  }
  async function bindSystem(picked) {
    if (running || !picked.length) return;
    const uniqueSchools = [...new Set(picked.map((r) => r[1]).filter(Boolean))];
    const preview = uniqueSchools.slice(0, 25).map((s) => '· ' + s).join('\n');
    const more = uniqueSchools.length > 25 ? `\n· ve ${uniqueSchools.length - 25} kütüphane daha` : '';
    if (!confirm(`${picked.length} talep, ${uniqueSchools.length} kütüphane.\n\nHer talep yalnız kendi kütüphanesine bağlanır. Listede olmayan okula yazılmaz.\nAdı son kontrolde uyuşmayan satır atlanır.\nMateryali olmayan okullara sitenin kendi işlemi nüsha açar.\n\n${preview}${more}\n\nDevam edilsin mi?`)) {
      say('Vazgeçildi. Hiçbir talep bağlanmadı.');
      return false;
    }
    running = true;
    stopFlag = false;
    refresh();
    const report = [];
    const keep = (row) => tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(row, 'b:' + row[0]));
    try {
      const byGroup = new Map();
      for (const r of picked) {
        if (!r[1] || !r[3] || !r[0]) {
          report.push([r[0], r[1] || '', r[4] || '', r[3] || '', 'Atlandı: kütüphane veya katalog no yok']);
          continue;
        }
        const gk = groupKey(r[3], r[15]);
        if (!byGroup.has(gk)) byGroup.set(gk, []);
        byGroup.get(gk).push(r);
      }
      let gi = 0;
      for (const list of byGroup.values()) {
        if (stopFlag) break;
        gi += 1;
        const katalogId = String(list[0][3]);
        say(`Kontrol ${gi} / ${byGroup.size}: her talep kendi kütüphanesiyle okunuyor, henüz bağlanmadı`);
        const verified = [];
        await pool(list, 4, async (r) => {
          const before = await api('GET', `/api/KatalogTalepleri/${encodeURIComponent(r[0])}`);
          if (String(before?.talepDurumu) !== '1' || !liveLibraryOk(r[1], r[2], before)) {
            const now = libraryOf(before);
            const row = [r[0], r[1], r[4], katalogId, `Atlandı: talep kontrolü uyuşmadı (durum ${before?.talepDurumu ?? '?'}, kütüphane "${now.name || 'yok'}")`];
            report.push(row);
            if (before && !liveLibraryOk(r[1], r[2], before)) await logError(r[0], r[4], 'talep okunurken okul', row[4], { kutuphane: r[1], sistem: now.name });
            else if (before?.talepDurumu != null) await keep([r[0], r[4], r[4], katalogId, `Atlandı (durum: ${before.talepDurumu})`]);
            return;
          }
          verified.push(r);
        });
        for (let i = 0; i < verified.length && !stopFlag; i += 25) {
          const chunk = verified.slice(i, i + 25);
          const ids = chunk.map((r) => r[0]);
          say(`Bağlanıyor: ${chunk[0][4]} → ${chunk.length} okul`);
          await api('POST', '/api/KatalogTalepleri/BulkFulfillFromExisting', { katalogId, katalogTalebiIds: ids });
          await pool(chunk, 4, async (r) => {
            const after = await api('GET', `/api/KatalogTalepleri/${encodeURIComponent(r[0])}`);
            const now = libraryOf(after);
            let result;
            if (!liveLibraryOk(r[1], r[2], after)) {
              result = `UYARI: bağlandıktan sonra kütüphane "${now.name || 'yok'}" göründü, listede "${r[1]}" vardı. Sistemden kontrol edin.`;
              await logError(r[0], r[4], 'bağlandıktan sonra okul', result, { kutuphane: r[1], sistem: now.name, katalogId });
            } else if (String(after?.talepDurumu) === '1') {
              result = `İstek kabul edildi ama durum hâlâ Beklemede · ${r[1]}`;
            } else {
              result = `Bağlandı · ${r[1]} (durum: ${after?.talepDurumu ?? '?'})`;
            }
            const row = [r[0], r[4], r[4], katalogId, result];
            report.push(row);
            await keep(row);
          });
        }
      }
      const bound = report.filter((r) => /^Bağlandı/.test(r[4])).length;
      const skipped = report.filter((r) => /^Atlandı|^UYARI/.test(r[4])).length;
      say(`Bitti: ${bound} talep kendi kütüphanesine bağlandı${skipped ? `, ${skipped} satır atlandı veya uyarıldı` : ''}. ${report.slice(0, 8).map((r) => `${r[1]}: ${r[4]}`).join(' | ')}`);
      return !stopFlag;
    } catch (e) {
      say(`Durdu: ${e.message}. Bağlanmayan satırlar listede kalır. Okul adı uyuşmayanlar yazılmadı.`);
      return false;
    } finally {
      running = false;
      refresh();
      updateStats(true);
    }
  }

  async function exportSystemXlsx() {
    const rows = await readStore('rows', 'getAll');
    const matches = new Map((await readStore('meta', 'getAll', matchRange())).map((m) => [String(m[0]), m]));
    rows.sort((a, b) => String(a[17]).localeCompare(String(b[17]), 'tr') || String(a[3]).localeCompare(String(b[3]), 'tr'));
    const head = ['Kütüphane', 'Kütüphane No', 'Talep No', 'Talep: Eser Adı', 'Talep: Yayınevi', 'Talep: ISBN', 'Talep: Yıl', 'Talep: Baskı',
      'Katalog No', 'Katalog: Eser Adı', 'Katalog: Yayınevi', 'Katalog: ISBN', 'Katalog: Yıl', 'Katalog: Baskı', 'Sonuç'];
    const out = rows.map((r) => {
      const m = matches.get(String(r[0])) || [];
      return [r[17], r[18], r[0], r[3], r[5], r[1], r[6], r[7], m[9] || '', m[4] || '', m[5] || '', m[8] || '', m[6] ?? '', m[7] ?? '', m[3] || ''];
    });
      await download([sheetHead([32, 38, 38, 42, 22, 16, 10, 10, 38, 42, 22, 16, 12, 12, 24]), rowXml(head), ...out.map(rowXml), '</sheetData></worksheet>'],
      'Tam eşleşen', `tum-sistem-tam-eslesen-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }


  async function review() {
    if (isSystemWs()) {
      const step = await reviewSystem();
      if (step === 'next') return runSystem();
      return;
    }
    if (running) return;
    if (!ws) return say('Önce okulu seçin: panelin üstündeki listeden ya da okul adını arayıp "Beklemede"ye tıklayarak.');
    if (!last) return say('Önce sayfada bir sekmeye (ör. Beklemede) tıklayın.');
    const moved = await reclassStored();
    if (moved) say(`${moved} dizi adlı talep "Kontrol" sınıfına alındı (farklı baskı olabilir).`);
    const all = await pending();
    const reqRows = new Map((await readStore('rows', 'getAll')).map((r) => [String(r[0]), r]));
    // Veritabanında ve Koha'da bulunamayanlar: seçilemez, yalnız Millet Kütüphanesi'nde elle aramak için.
    const tried = new Set(await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff')));
    const ext = new Map((await readStore('meta', 'getAll', extRange())).map((d) => [String(d.id), d]));
    for (const m of await readStore('meta', 'getAll', matchRange())) {
      if (m[3] !== 'Bulunamadı' || kohaPending(m) || !reqRows.has(String(m[0])) || tried.has('b:' + m[0])) continue;
      const d = ext.get(String(m[0]));
      if (d?.kaynak) {
        // Dış kaynaktaki künye katalog sütunlarına konur ("Bu sınıfı indir" de aynı sütunları yazar).
        all.push(Object.assign([...m], { 3: EXTERNAL, 4: d.ad, 5: d.yayinevi, 6: d.yil, 7: '', 8: d.isbn, 9: '', 10: 1, 11: d.yil,
          12: [d.uyari, d.kaynak + ' (' + d.nasil + ')', d.yazar, d.yer, d.sayfa && d.sayfa + ' sayfa'].filter(Boolean).join(' · '), ext: d }));
      } else all.push(Object.assign([...m], { 3: NOWHERE, 12: d ? 'Millî Kütüphane ve Kitapyurdu\'nda da yok' : m[12] }));
    }
    if (!all.length) return say('Onay bekleyen eşleşme yok. Önce "2 Eşleştir"e basın.');
    document.getElementById('talep-onay')?.remove();
    const host = document.createElement('div');
    host.id = 'talep-onay';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
    applyTheme(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      *{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
      [hidden]{display:none!important}
      .back{position:absolute;inset:0;background:#0f1e2a8c;backdrop-filter:blur(2px);display:flex;padding:22px}
      .box{margin:auto;width:min(1120px,100%);max-height:100%;display:flex;flex-direction:column;background:#fff;color:#1d2329;border-radius:18px;overflow:hidden;box-shadow:0 24px 60px #0f1e2a55}
      .top{display:flex;align-items:center;gap:12px;padding:12px 14px 12px 16px;background:linear-gradient(135deg,var(--acc),var(--acc2));color:#fff}
      .masc{width:48px;height:48px;flex:none;filter:drop-shadow(0 2px 3px #0003)}
      .masc .eye{transform-box:fill-box;transform-origin:center;animation:blink 5s infinite}
      @keyframes blink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}
      .ttl{flex:1;min-width:0}.ttl b{display:block;font-size:17px;letter-spacing:.01em}.ttl small{display:block;font-size:12.5px;color:#fff;opacity:.92;margin-top:2px}
      .hb{padding:8px 12px;border:0;border-radius:10px;background:#ffffff26;color:#fff;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap}
      .hb:hover{background:#ffffff42}.hb.x{width:36px;padding:8px 0;font-size:15px}
      .tabs{display:flex;gap:6px;flex-wrap:wrap;padding:12px 16px 10px;border-bottom:1px solid #eceff2}
      .tab{display:flex;align-items:center;gap:7px;padding:7px 12px;border:1px solid #dde2e7;border-radius:999px;background:#fff;color:#3b444d;font-size:12.5px;font-weight:600;cursor:pointer;transition:background .12s}
      .tab:hover{border-color:var(--k)}
      .tab i{width:8px;height:8px;border-radius:50%;background:var(--k)}
      .tab em{font-style:normal;font-size:11.5px;padding:1px 7px;border-radius:999px;background:#f1f3f5;color:#4d5862}
      .tab.on{background:var(--k);border-color:var(--k);color:#fff}.tab.on i{background:#fff}.tab.on em{background:#ffffff33;color:#fff}
      .tab[data-kind=ok]{--k:#1f8a4c}.tab[data-kind=warn]{--k:#b7791f}.tab[data-kind=koha]{--k:#2b6cd6}.tab[data-kind=mute]{--k:#6b7580}
      .tool{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:9px 16px;background:#f8f9fb;border-bottom:1px solid #eceff2;font-size:12.5px;color:#4d5862}
      .tool .info b{color:#1d2329}
      .sp{flex:1}
      .tb{padding:6px 11px;border:1px solid #d5dbe0;border-radius:9px;background:#fff;color:#1d2329;font-size:12.5px;cursor:pointer}
      .tb:hover:not(:disabled){border-color:var(--acc);color:var(--acc2)}
      button:disabled{opacity:.4;cursor:default}
      .list{overflow:auto;flex:1 1 auto;min-height:120px}
      label.row{display:grid;grid-template-columns:26px minmax(0,1fr) 22px minmax(0,1.15fr);gap:12px;align-items:start;padding:11px 16px;border-bottom:1px solid #f0f2f4;font-size:13.5px;cursor:pointer;transition:background .12s}
      label.row:hover{background:#f7f9fa}
      label.row.on{background:var(--soft);box-shadow:inset 3px 0 0 var(--acc)}
      label.row.ro{cursor:default}
      label.row input{width:18px;height:18px;margin:1px 0 0;accent-color:var(--acc);cursor:pointer}
      .t{font-weight:600;line-height:1.35}
      .arr{color:#a3acb5;font-size:16px;text-align:center;line-height:1.3}
      small{display:block;color:#6a727c;font-size:11.5px;margin-top:3px}
      .meta{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}.meta span{font-size:11px;padding:1px 7px;border-radius:6px;background:#f1f3f5;color:#4d5862}
      .why{color:#9a5b00;font-size:11.5px;margin-top:5px}
      mark{background:#ffe27a;color:inherit;border-radius:3px;padding:0 1px}
      a.mk{display:inline-block;margin-top:7px;padding:5px 11px;border:1px solid var(--acc);border-radius:9px;color:var(--acc);text-decoration:none;font-size:12px;font-weight:600}
      a.mk:hover{background:var(--soft)}
      .pager{display:flex;gap:6px;align-items:center;justify-content:center;flex-wrap:wrap;padding:10px 16px;border-top:1px solid #eceff2}
      .pager button{min-width:36px;padding:6px 10px;border:1px solid #d5dbe0;border-radius:9px;background:#fff;color:#1d2329;font-size:12.5px;cursor:pointer}
      .pager button.cur{background:var(--acc);border-color:var(--acc);color:#fff;font-weight:700;opacity:1}
      .pager span{color:#6a727c;padding:0 2px}
      footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;border-top:1px solid #eceff2;background:#fbfcfd}
      details.fix summary{cursor:pointer;font-size:12.5px;color:#3b444d;list-style:none;padding:7px 11px;border:1px solid #dde2e7;border-radius:9px;background:#fff}
      details.fix summary::-webkit-details-marker{display:none}
      details.fix[open] summary{border-color:var(--acc)}
      .opts{display:flex;flex-direction:column;gap:6px;margin-top:9px;font-size:12.5px}
      label.opt{display:flex;gap:7px;align-items:center;cursor:pointer}
      label.opt input{accent-color:var(--acc)}
      .cnt{font-size:13px;color:#4d5862;text-align:right}.cnt b{color:#1d2329;font-size:16px}
      button.go{padding:12px 22px;border:0;border-radius:12px;background:#b3261e;color:#fff;font-size:14.5px;font-weight:700;cursor:pointer;box-shadow:0 6px 16px #b3261e40;white-space:nowrap}
      button.go:hover:not(:disabled){background:#9a1f18}
      button.go.koha{background:#2b6cd6;box-shadow:0 6px 16px #2b6cd640}
      button.go:disabled{box-shadow:none}
      :host([data-mode=dark]){color-scheme:dark}
      :host([data-mode=dark]) .box{background:#1b1f24;color:#e6e9ec}
      :host([data-mode=dark]) .tabs,:host([data-mode=dark]) .tool,:host([data-mode=dark]) footer,:host([data-mode=dark]) .pager{border-color:#2c333b}
      :host([data-mode=dark]) .tool{background:#20252b;color:#b7c0c9}:host([data-mode=dark]) .tool .info b{color:#fff}
      :host([data-mode=dark]) footer{background:#1e2328}
      :host([data-mode=dark]) .tab{background:#232930;border-color:#3a434d;color:#c3cbd3}:host([data-mode=dark]) .tab em{background:#2c333b;color:#c3cbd3}
      :host([data-mode=dark]) .tab.on{background:var(--k);border-color:var(--k);color:#fff}:host([data-mode=dark]) .tab.on em{background:#ffffff33;color:#fff}
      :host([data-mode=dark]) .tb,:host([data-mode=dark]) .pager button,:host([data-mode=dark]) details.fix summary{background:#232930;border-color:#3a434d;color:#e6e9ec}
      :host([data-mode=dark]) .pager button.cur{background:var(--acc);border-color:var(--acc);color:#fff}
      :host([data-mode=dark]) label.row{border-color:#262c33}:host([data-mode=dark]) label.row:hover{background:#222830}
      :host([data-mode=dark]) label.row.on{background:color-mix(in srgb,var(--acc) 22%,#1b1f24)}
      :host([data-mode=dark]) small,:host([data-mode=dark]) .cnt{color:#8f99a3}:host([data-mode=dark]) .ttl small{color:#fff}:host([data-mode=dark]) .cnt b{color:#fff}
      :host([data-mode=dark]) .meta span{background:#2c333b;color:#c3cbd3}
      :host([data-mode=dark]) .why{color:#f0b35a}
      :host([data-mode=dark]) mark{background:#d9b12b;color:#1b1f24}
      :host([data-mode=dark]) a.mk{color:color-mix(in srgb,var(--acc) 55%,#fff);border-color:color-mix(in srgb,var(--acc) 70%,#fff)}
    </style>
    <div class="back"><div class="box">
      <header class="top">
        <svg class="masc" data-k="masc" viewBox="0 0 64 64" aria-hidden="true"></svg>
        <div class="ttl"><b>Onay ekranı</b><small data-k="hint"></small></div>
        <button class="hb" data-k="dl" title="Bu sınıfın bütün satırlarını Excel'e indirir">⬇ Excel</button>
        <button class="hb" data-k="sync" title="Elle işlenen ya da reddedilen talepleri listeden çıkarır; bulunamayanlara veritabanında yeniden bakar (MARCXML ile eklenenler Kesin'e geçer). Yalnız okur.">⟳ Sistemden güncelle</button>
        <button class="hb x" data-k="close" title="Kapat">✕</button>
      </header>
      <nav class="tabs" data-k="tabs"></nav>
      <select data-k="cat" hidden></select>
      <div class="tool">
        <span class="info" data-k="info"></span><span class="sp"></span>
        <button class="tb" data-k="pick"></button><button class="tb" data-k="pickAll" hidden>Bu sayfanın hepsini seç (50)</button><button class="tb" data-k="clear">Seçimi temizle</button>
      </div>
      <div class="list" data-k="list"></div>
      <div class="pager" data-k="pager" hidden></div>
      <footer>
        <details class="fix" data-k="fixBox"><summary data-k="fixSum"></summary><div class="opts">
          <label class="opt"><input type="checkbox" data-k="rename" checked> Talep adını katalogdaki adla değiştir</label>
          <label class="opt"><input type="checkbox" data-k="fixIsbn" checked> Geçersiz ISBN'i katalogdakiyle değiştir (katalogda yoksa sil)</label>
          <label class="opt"><input type="checkbox" data-k="fixPub" checked> Yayınevini katalogdakiyle değiştir (yalnız ISBN ve ad tutuyorsa)</label>
        </div></details>
        <span class="sp"></span>
        <span class="cnt" data-k="count"></span>
        <button class="go" data-k="go" disabled>Seçilenleri bağla</button>
      </footer>
    </div></div>`;
    const el = {};
    for (const n of root.querySelectorAll('[data-k]')) el[n.dataset.k] = n;
    const chosen = new Map();
    const isKoha = () => el.cat.value === 'Koha: Kesin';
    const readOnly = () => el.cat.value === NOWHERE || el.cat.value === EXTERNAL;
    const cap = () => (isKoha() ? KOHA_MAX : el.cat.value === 'Kesin' ? KESIN_MAX : BIND_MAX);
    const HINTS = {
      Kesin: 'Ad ve yayınevi tutuyor. Yine de hızlıca göz atın, sonra işaretleyip bağlayın.',
      'Kontrol: yazım farkı': 'Adda küçük yazım farkı var: sarı yerlere bakın.',
      'Kontrol: şüpheli': 'Cilt, dizi, alt başlık ya da yazar farkı olabilir: tek tek bakın.',
      'Kontrol: yayınevi farklı': 'Ad tutuyor, yayınevi farklı: doğru baskı mı bakın.',
      'Kontrol: ad tam değil': 'Katalogdaki ad daha uzun ya da kısa: aynı kitap mı bakın.',
      'Kontrol: yıl farklı': 'Talepteki yıl katalogda yok; en yakın yılın kaydı önerildi.',
      'Koha: Kesin': "Koha'da bulundu. Aktarınca kayıt kataloğa EKLENİR, sonra talep bağlanır.",
      [EXTERNAL]: 'Künye Millî Kütüphane ya da Kitapyurdu\'nda bulundu. Henüz bağlanamaz (MARCXML sonra).',
      [NOWHERE]: "Hiçbir yerde bulunamadı. Millet Kütüphanesi'nde elle arayabilirsiniz.",
    };
    const kindOf = (k) => (k === 'Kesin' ? 'ok' : k.startsWith('Kontrol') ? 'warn' : k === 'Koha: Kesin' ? 'koha' : 'mute');
    const tally = () => {
      const n = chosen.size, kesin = el.cat.value === 'Kesin', ro = readOnly();
      el.hint.textContent = HINTS[el.cat.value] || '';
      el.count.innerHTML = ro ? '' : n ? `<b>${n}</b> / ${cap()} seçili` : `En çok ${cap()} talep seçebilirsiniz`;
      el.go.textContent = isKoha() ? `Koha'dan aktar${n ? ` (${n})` : ''}` : `Seçilenleri bağla${n ? ` (${n})` : ''}`;
      el.go.classList.toggle('koha', isKoha());
      el.go.hidden = ro;
      el.pick.textContent = `Bu sayfadan ${kesin ? BIND_MAX : cap()} tanesini seç`;
      el.pickAll.hidden = !kesin;
      el.pick.hidden = el.clear.hidden = ro;
      el.clear.disabled = !n;
      el.go.disabled = ro || !n || n > cap();
      el.fixBox.hidden = ro;
      const on = [el.rename, el.fixIsbn, el.fixPub].filter((b) => b.checked).length;
      el.fixSum.textContent = `⚙ Bağlarken düzelt: ${on ? `${on} / 3 açık` : 'kapalı'}`;
      if (ro) el.count.textContent = el.cat.value === NOWHERE ? 'Bağlama yok · elle arayın' : 'Bağlama yok · MARCXML adımı sonra';
    };
    for (const b of ['rename', 'fixIsbn', 'fixPub']) el[b].addEventListener('change', () => tally());
    const line = (parent, tag, text, cls) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      n.append(text);
      parent.append(n);
      return n;
    };
    // Sınıf değişince 1. sayfaya dönülür ve seçim temizlenir; sayfa değişince seçim korunur.
    const PER_PAGE = 50;
    let page = 0;
    const draw = () => {
      chosen.clear();
      page = 0;
      drawPage();
    };
    const drawPage = () => {
      const shown = all.filter((m) => m[3] === el.cat.value);
      const pages = Math.max(1, Math.ceil(shown.length / PER_PAGE));
      page = Math.min(page, pages - 1);
      el.info.innerHTML = shown.length > PER_PAGE
        ? `<b>${shown.length}</b> talep · ${page * PER_PAGE + 1}–${Math.min(shown.length, (page + 1) * PER_PAGE)} arası gösteriliyor`
        : `<b>${shown.length}</b> talep`;
      const ro = readOnly();
      el.list.replaceChildren(...shown.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map((m) => {
        if (ro) return m.ext ? externalRow(m) : nowhereRow(m);
        const row = document.createElement('label');
        row.className = 'row';
        const box = line(row, 'input', '');
        box.type = 'checkbox';
        box.checked = chosen.has(m[0]);
        row.classList.toggle('on', box.checked);
        box.onchange = () => { box.checked ? chosen.set(m[0], m) : chosen.delete(m[0]); row.classList.toggle('on', box.checked); tally(); };
        reqSide(row, m, true);
        line(row, 'span', '→', 'arr');
        const right = line(row, 'div', '');
        line(right, 'div', marked(m[1], m[4]), 't');
        metaLine(right, [m[5] || 'yayınevi yok', m[6] || 'yıl yok', m[7] || 'baskı yok', m[8] || 'ISBN yok', `${m[10]} kayıt`]);
        if (m[12]) line(right, 'div', m[12], 'why');
        return row;
      }));
      el.list.scrollTop = 0;
      drawPager(pages);
      tally();
    };
    // Sayfa düğmeleri: ‹ 1 … 4 5 [6] 7 8 … 20 ›
    const drawPager = (pages) => {
      el.pager.hidden = pages <= 1;
      if (pages <= 1) return el.pager.replaceChildren();
      const want = new Set([0, pages - 1]);
      for (let i = page - 2; i <= page + 2; i++) if (i >= 0 && i < pages) want.add(i);
      const btn = (text, to, cur) => {
        const b = document.createElement('button');
        b.textContent = text;
        if (cur) b.className = 'cur';
        b.disabled = to < 0 || to >= pages || cur;
        b.onclick = () => { page = to; drawPage(); };
        return b;
      };
      const out = [btn('‹ Önceki', page - 1)];
      let prev = -1;
      for (const i of [...want].sort((a, b) => a - b)) {
        if (i - prev > 1) { const d = document.createElement('span'); d.textContent = '…'; out.push(d); }
        out.push(btn(String(i + 1), i, i === page));
        prev = i;
      }
      out.push(btn('Sonraki ›', page + 1));
      el.pager.replaceChildren(...out);
    };
    const metaLine = (parent, parts) => {
      const d = line(parent, 'div', '', 'meta');
      for (const p of parts) line(d, 'span', p);
      return d;
    };
    // Sol taraf: okulun yazdığı talep.
    const reqSide = (row, m, withEdition) => {
      const rq = reqOf(reqRows.get(String(m[0])));
      const left = line(row, 'div', '');
      line(left, 'div', m[1], 't');
      line(left, 'small', ['Talep', m[2] || 'yayınevi yok', rq.year, withEdition && rq.edition ? rq.edition + '. baskı' : '', rq.isbn?.valid ? 'ISBN ' + rq.isbn.i13 : ''].filter(Boolean).join(' · '));
      return rq;
    };
    const nowhereRow = (m) => {
      const row = document.createElement('label');
      row.className = 'row ro';
      line(row, 'span', '');
      const rq = reqSide(row, m, false);
      line(row, 'span', '→', 'arr');
      const right = line(row, 'div', '');
      if (m[12]) line(right, 'div', m[12], 'why');
      const a = line(right, 'a', rq.isbn?.valid ? "Millet Kütüphanesi'nde ISBN ile ara" : "Millet Kütüphanesi'nde adla ara", 'mk');
      a.href = millet(m[1], rq.isbn);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = 'Yeni sekmede açılır; arama sizin tıklamanızla yapılır';
      return row;
    };
    const externalRow = (m) => {
      const row = document.createElement('label');
      row.className = 'row ro';
      line(row, 'span', '');
      reqSide(row, m, false);
      line(row, 'span', '→', 'arr');
      const right = line(row, 'div', '');
      line(right, 'div', m[4], 't');
      metaLine(right, [m[5] || 'yayınevi yok', m[6] || 'yıl yok', m[8] || 'ISBN yok']);
      line(right, 'div', m[12], 'why');
      const a = line(right, 'a', m.ext.kaynak === 'Kitapyurdu' ? "Kitapyurdu'nda aç" : `${m.ext.kaynak}'de aç`, 'mk');
      a.href = m.ext.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      return row;
    };
    const tabs = [];
    for (const k of [...RESULT_ORDER, EXTERNAL, NOWHERE]) {
      const n = all.filter((m) => m[3] === k).length;
      if (!n) continue;
      const o = line(el.cat, 'option', `${k} (${n})`);
      o.value = k;
      const t = line(el.tabs, 'button', '', 'tab');
      t.dataset.kind = kindOf(k);
      t.dataset.cat = k;
      t.innerHTML = '<i></i>';
      t.append(k);
      line(t, 'em', String(n));
      t.onclick = () => { if (el.cat.value === k) return; el.cat.value = k; el.cat.onchange(); };
      tabs.push(t);
    }
    el.cat.onchange = () => { for (const t of tabs) t.classList.toggle('on', t.dataset.cat === el.cat.value); draw(); };
    el.clear.onclick = () => { chosen.clear(); drawPage(); };
    el.masc.innerHTML = mascot()[2];
    // Bu sayfadaki ilk N satır işaretlenir; başka sayfalardaki seçim kaldırılır.
    const pickFirst = (n) => {
      chosen.clear();
      const boxes = [...el.list.querySelectorAll('input')];
      boxes.forEach((b, i) => { b.checked = i < n; });
      boxes.forEach((b) => b.onchange());
    };
    el.pick.onclick = () => pickFirst(el.cat.value === 'Kesin' ? BIND_MAX : cap());
    el.pickAll.onclick = () => pickFirst(KESIN_MAX);
    el.close.onclick = () => host.remove();
    el.dl.onclick = async () => {
      const cat = el.cat.value;
      const list = all.filter((m) => m[3] === cat);
      const head = ['Talep No', 'Talep: Eser Adı', 'Talep: Yayınevi', 'Talep: Yıl', 'Talep: Baskı', 'Talep: ISBN', 'Sınıf', 'Katalog: Eser Adı',
        'Katalog: Yayınevi', 'Katalog: Yıl', 'Katalog: Baskı', 'Katalog: ISBN', 'Katalog No', 'Uyan Kayıt', 'Uyan Yıllar', 'Neden'];
      const out = list.map((m) => {
        const r = reqRows.get(String(m[0])) || [];
        return [m[0], m[1], m[2], r[6] ?? '', r[7] ?? '', r[1] ?? '', m[3], m[4], m[5], m[6] ?? '', m[7] ?? '', m[8], m[9], m[10], m[11], m[12]];
      });
      const name = cat.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').toLocaleLowerCase('tr');
      await download([sheetHead([38, 42, 20, 8, 8, 16, 22, 42, 22, 8, 10, 16, 38, 10, 24, 44]), rowXml(head), ...out.map(rowXml), '</sheetData></worksheet>'],
        'Sınıf', `${name}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      el.info.textContent = `${list.length} satır Excel'e indirildi`;
    };
    // Sistemden güncelle: (1) artık Beklemede olmayanlar listeden çıkar, (2) bulunamayanlara veritabanında yeniden bakılır
    // (MARCXML ile sonradan eklenen kayıt Kesin'e düşsün diye). İkisi de yalnız okur.
    el.sync.onclick = async () => {
      host.remove();
      await exclusive(syncAndRecheck);
      review();
    };
    el.go.onclick = () => {
      const picked = [...chosen.values()];
      host.remove();
      const opt = { rename: el.rename.checked, fixIsbn: el.fixIsbn.checked, fixPub: el.fixPub.checked };
      exclusive(() => (isKoha() ? bindKoha(picked, opt) : bind(picked, opt)));
    };
    document.body.appendChild(host);
    el.cat.onchange();
  }

  // Koha'dan aktar ve tamamla. Kataloğa YENİ KAYIT ekler; bu yüzden her kitap için hemen önce
  // veritabanına yeniden bakılır, Koha sonucu yeniden alınıp eşleştirmedeki kayıtla karşılaştırılır.
  async function bindKoha(picked, { rename = false, fixIsbn = false, fixPub = false } = {}) {
    if (running || !picked.length || picked.length > KOHA_MAX) return;
    running = true;
    stopFlag = false;
    refresh();
    const report = [];
    let current = null; // yazma aşamasında işlenen satır
    let kstep = '';
    const keep = (row) => tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(row, 'b:' + row[0]));
    try {
      if (!confirm(`${picked.length} kitap Koha'dan KATALOĞA EKLENECEK ve talepleri tamamlanacak. Geri alınamayabilir.\n\n`
        + 'Her kitap için önce veritabanına yeniden bakılır; artık oradaysa aktarılmaz.\n'
        + (rename ? 'Talep adları Koha kaydının adıyla DEĞİŞTİRİLECEK (eski adlar indirilen dosyada kalır).' : 'Talep adları değiştirilmeyecek.')
        + (fixIsbn ? '\nGeçersiz ya da boş ISBN\'ler Koha kaydının ISBN\'i ile değiştirilecek; Koha kaydında geçerli ISBN yoksa geçersiz ISBN silinecek.' : '')
        + (fixPub ? '\nISBN ve adı Koha kaydıyla tutan taleplerde yayınevi Koha kaydındakiyle değiştirilecek.' : '')
        + '\n\nSeçtiğiniz satırlar doğru mu?')) {
        return say('Vazgeçildi. Hiçbir talep değiştirilmedi.');
      }
      // 1) Kontroller (salt okuma) seçilen kitapların hepsinde aynı anda: durum, veritabanı, Koha, Koha adıyla veritabanı.
      const plans = picked.map((m) => {
        const [id, title, , , wantTitle] = m;
        const row = [id, title, wantTitle, '', '', rename ? 'Değiştirilmedi' : 'İstenmedi', '', fixIsbn ? 'Değiştirilmedi' : 'İstenmedi', '', fixPub ? 'Değiştirilmedi' : 'İstenmedi'];
        report.push(row);
        return { m, row, k: null, done: false };
      });
      const check = async (plan) => {
        const [id, title, publisher, , wantTitle, , , , wantIsbn] = plan.m;
        const { row } = plan;
        const path = `/api/KatalogTalepleri/${encodeURIComponent(id)}`;
        const before = await api('GET', path);
        if (String(before?.talepDurumu) !== '1') {
          row[4] = `Atlandı (durum: ${before?.talepDurumu ?? 'okunamadı'})`;
          if (before?.talepDurumu != null) await keep(row);
          return;
        }
        const req = reqOf(await readStore('rows', 'get', String(id)));
        const k = await koha(id, title, publisher, req);
        if (stopFlag) return;
        if (k.label !== 'Koha: Kesin' || !k.best?.marcXml) {
          row[4] = `Atlandı: Koha sonucu artık kesin değil (${k.reason || k.label})`;
          // Yeni sonuç kaydedilir: talep bir daha "Koha: Kesin" listesine gelmez (Koha'ya ulaşılamadıysa eskisi kalır).
          if (!String(k.reason || '').startsWith(KOHA_FAILED)) await saveMatch(matchRow(id, title, publisher, k.label, k, true));
          return;
        }
        const db = await quickDbCheck(title, publisher, k.best, req);
        if (db) {
          await saveMatch(matchRow(id, title, publisher, RESULT_ORDER[db.level], db, false));
          row[3] = db.best?.id || '';
          row[4] = 'Atlandı: kitap artık veritabanında var. Onay ekranındaki ilgili sınıftan bağlayın.';
          return;
        }
        if (fold(fullTitle(k.best)) !== fold(wantTitle) || String(k.best.isbn || '') !== String(wantIsbn || '')) {
          row[4] = 'Atlandı: Koha kaydı eşleştirmedekinden farklı geldi';
          return;
        }
        plan.k = k;
      };
      let next = 0, checked = 0;
      // Yerel katalog en yeni kayıtlarla güncellenir: ekipten biri bu kitabı az önce eklediyse ikinci kez aktarılmasın.
      if (loc.ready) await syncLocal(true);
      queryCache = new Map();
      try {
        say(`Kontrol ediliyor: 0 / ${plans.length} (veritabanı ve Koha'ya yeniden bakılıyor, henüz hiçbir şey değişmedi)`);
        await Promise.all(Array.from({ length: Math.min(KOHA_CHECKERS, plans.length) }, async () => {
          while (!stopFlag && next < plans.length) {
            const plan = plans[next++];
            try {
              await check(plan);
            } catch (e) {
              plan.row[4] = 'Atlandı, kontrol hatası: ' + e.message.slice(0, 120);
              await logError(plan.m[0], plan.m[1], "Koha aktarımı öncesi kontrol", e.message, { sinif: 'Koha: Kesin' });
              if (/^Sunucu 401/.test(e.message)) stopFlag = true;
            }
            plan.done = true;
            say(`Kontrol ediliyor: ${++checked} / ${plans.length} (henüz hiçbir şey değişmedi)`);
          }
        }));
      } finally {
        queryCache = null;
      }
      for (const plan of plans) if (!plan.done) plan.row[4] = 'Durduruldu, kontrol edilmedi';
      const ready = plans.filter((p) => p.k);
      // 2) Yazma tek tek: her kitapta hemen önce talep durumu yeniden okunur.
      const imported = new Set();
      let n = 0, halt = false;
      for (const plan of ready) {
        if (stopFlag || halt) { plan.row[4] = 'Durduruldu, aktarılmadı'; continue; }
        const { row, k } = plan;
        current = row;
        const [id, title, , , wantTitle, , , , wantIsbn] = plan.m;
        const path = `/api/KatalogTalepleri/${encodeURIComponent(id)}`;
        say(`Aktarılıyor ${++n} / ${ready.length}: ${title}`);
        const bookKey = fold(wantTitle) + '|' + String(wantIsbn || '');
        if (imported.has(bookKey)) {
          row[4] = 'Atlandı: aynı kitap bu partide aktarıldı. Yeniden eşleştirip veritabanından bağlayın.';
          continue;
        }
        kstep = 'talep durumu okunurken';
        const fresh = await api('GET', path);
        if (String(fresh?.talepDurumu) !== '1') {
          row[4] = `Atlandı (durum: ${fresh?.talepDurumu ?? 'okunamadı'})`;
          if (fresh?.talepDurumu != null) await keep(row);
          continue;
        }
        if (rename || fixIsbn || fixPub) {
          kstep = 'talep adı/ISBN/yayınevi düzeltilirken (PUT)';
          const pubOk = fixPub && k.best.yayinevi && isbnMatches(fresh.isbn, k.best.isbn);
          const u = await updateRequest(path, fresh, { title: rename ? requestTitle(fullTitle(k.best)) : null, isbn: fixIsbn ? (k.best.isbn || '') : null,
            publisher: pubOk ? k.best.yayinevi : null });
          [row[5], row[6], row[7], row[8], row[9]] = [u.title, u.oldIsbn, u.isbn, u.oldPub, fixPub && !pubOk ? 'ISBN tutmuyor, dokunulmadı' : u.pub];
        }
        row[4] = 'Gönderildi, cevap yok';
        await keep(row);
        imported.add(bookKey);
        kstep = "Koha'dan aktarılırken (FulfillFromKtb)";
        await sendFulfill(id, 'POST', `${path}/FulfillFromKtb`, { marcXmlContent: k.best.marcXml });
        kstep = 'aktarıldıktan sonra durum okunurken';
        const after = await api('GET', path);
        const still = String(after?.talepDurumu) === '1';
        row[4] = still ? 'İstek kabul edildi ama durum hâlâ Beklemede' : `Aktarıldı ve bağlandı (durum: ${after?.talepDurumu ?? '?'})`;
        await keep(row);
        if (still) { await logError(id, title, 'Koha aktarımından sonra', 'İstek kabul edildi ama durum hâlâ Beklemede', { sinif: 'Koha: Kesin' }); halt = true; continue; }
        await sleep(300);
      }
      say(report.map((r) => `${r[1]}: ${r[4]}`).join(' | '));
    } catch (e) {
      if (current) current[4] = 'Hata: ' + e.message;
      for (const r of report) if (!r[4]) r[4] = 'Aktarılmadı (iş durdu)';
      if (current) await logError(current[0], current[1], kstep, e.message, { sinif: 'Koha: Kesin', katalogAd: current[2] });
      say(`Durdu: ${e.message}${current ? ' (hata kaydedildi: ⚙ Ayarlar → "Okul verisini dışa aktar" ile gönderebilirsiniz)' : ''}`);
    } finally {
      if (report.length && setting('autoReport')) {
        const head = ['Talep No', 'Talep: Eski Ad', 'Koha: Eser Adı', 'Katalog No', 'Sonuç', 'Talep Adı', 'Talep: Eski ISBN', 'ISBN', 'Talep: Eski Yayınevi', 'Yayınevi'];
        await download([sheetHead([38, 45, 45, 38, 60, 18, 18, 28, 24, 28]), rowXml(head), ...report.map(rowXml), '</sheetData></worksheet>'],
          'Koha aktarma', `koha-aktarma-${new Date().toISOString().slice(0, 10)}.xlsx`);
      }
      running = false;
      refresh();
    }
  }

  // Sunucu isteği 4xx ile geri çevirdiyse işlem yapılmamıştır: "gönderildi" işareti kaldırılır, talep onay ekranına döner.
  // Bağlama (POST) geçici hatada körlemesine tekrarlanmaz: önce talebin durumu okunur; işlem yapılmışsa
  // başarı sayılır, hâlâ Beklemede ise beklenip yeniden gönderilir.
  async function sendFulfill(id, method, path, body) {
    const talepPath = path.replace(/\/[A-Za-z]+$/, '');
    for (let attempt = 0; ; attempt++) {
      try {
        return await api(method, path, body);
      } catch (e) {
        if (/^Sunucu 4\d\d/.test(e.message)) {
          await tx(['meta'], 'readwrite', (t) => t.objectStore('meta').delete('b:' + id));
          throw e;
        }
        if (!isTransient(e) || stopFlag) throw e;
        const w = TRANSIENT_WAITS[Math.min(attempt, TRANSIENT_WAITS.length - 1)];
        say(`Site geçici olarak yanıt vermiyor (${e.message.slice(0, 40)}). ${w} sn sonra talebin durumuna bakılacak…`);
        await sleep(w * 1000);
        const t = await api('GET', talepPath).catch(() => null);
        if (t && String(t.talepDurumu) !== '1') return null; // istek aslında işlenmiş
        if (attempt >= TRANSIENT_WAITS.length - 1) {
          if (t && String(t.talepDurumu) === '1') await tx(['meta'], 'readwrite', (q) => q.objectStore('meta').delete('b:' + id));
          throw new Error(`${e.message.slice(0, 120)} — site yanıt vermedi; talep bağlanmadı, onay ekranında kaldı. Biraz sonra yeniden deneyin.`);
        }
      }
    }
  }

  // Bağlama/aktarma hataları okul deposunda 'e:<zaman>:<talep>' altında saklanır; "Okul verisini dışa aktar" dosyasına girer.
  async function logError(id, title, step, msg, extra = {}) {
    const rec = { at: new Date().toISOString(), surum: SURUM, id: String(id), title, step, msg: String(msg).slice(0, 600), ...extra };
    try { await tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(rec, `e:${Date.now()}:${id}`)); } catch { /* kayıt yazılamadı */ }
  }
  async function bind(picked, { rename = false, fixIsbn = false, fixPub = false } = {}) {
    if (running || !picked.length || picked.length > (picked.every((m) => m[3] === 'Kesin') ? KESIN_MAX : BIND_MAX)) return;
    running = true;
    stopFlag = false;
    refresh();
    const report = [];
    let step = '', cur = null;
    try {
      const doubtful = picked.filter((m) => m[3] !== 'Kesin').length;
      if (!confirm(`${picked.length} talep GERÇEKTEN tamamlanacak. Geri alınamayabilir.`
        + `${doubtful ? `\n${doubtful} tanesi "Kontrol" sınıfından.` : ''}`
        + (rename ? '\nTalep adları katalogdaki adla DEĞİŞTİRİLECEK (eski adlar indirilen dosyada kalır).' : '\nTalep adları değiştirilmeyecek.')
        + (fixIsbn ? '\nGeçersiz ya da boş ISBN\'ler katalogdaki ISBN ile değiştirilecek; katalogda geçerli ISBN yoksa geçersiz ISBN silinecek (eskiler dosyada kalır).' : '')
        + (fixPub ? '\nISBN ve adı katalogla tutan taleplerde yayınevi katalogdakiyle değiştirilecek.' : '')
        + '\n\nSeçtiğiniz satırlar doğru mu?')) {
        return say('Vazgeçildi. Hiçbir talep değiştirilmedi.');
      }
      for (const m of picked) {
        if (stopFlag) break;
        const [id, title, , , catTitle, catPub, , , catIsbn, catId] = m;
        const path = `/api/KatalogTalepleri/${encodeURIComponent(id)}`;
        say(`Bağlanıyor ${report.length + 1} / ${picked.length}: ${title}`);
        cur = m;
        step = 'talep durumu okunurken';
        // Başkası bu arada işlemiş olabilir: yalnız hâlâ "Beklemede" (1) olanı bağla.
        const before = await api('GET', path);
        if (String(before?.talepDurumu) !== '1') {
          report.push([id, title, catTitle, catId, `Atlandı (durum: ${before?.talepDurumu ?? 'okunamadı'})`]);
          if (before?.talepDurumu != null) await tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(report[report.length - 1], 'b:' + id));
          continue;
        }
        const row = [id, title, catTitle, catId, '', rename ? 'Değiştiriliyor' : 'İstenmedi', String(before?.isbn ?? ''), fixIsbn ? 'Değiştiriliyor' : 'İstenmedi',
          String(before?.yayinevi ?? ''), fixPub ? 'Değiştiriliyor' : 'İstenmedi'];
        report.push(row);
        if (rename || fixIsbn || fixPub) {
          step = 'talep adı/ISBN/yayınevi düzeltilirken (PUT)';
          const pubOk = fixPub && catPub && isbnMatches(before.isbn, catIsbn);
          const u = await updateRequest(path, before, { title: rename ? requestTitle(catTitle) : null, isbn: fixIsbn ? (catIsbn || '') : null, publisher: pubOk ? catPub : null });
          [row[5], row[6], row[7], row[8], row[9]] = [u.title, u.oldIsbn, u.isbn, u.oldPub, fixPub && !pubOk ? 'ISBN tutmuyor, dokunulmadı' : u.pub];
        }
        row[4] = 'Gönderildi, cevap yok';
        await tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(row, 'b:' + id));
        step = 'bağlanırken (FulfillFromExisting)';
        await sendFulfill(id, 'POST', `${path}/FulfillFromExisting`, { katalogId: catId });
        step = 'bağlandıktan sonra durum okunurken';
        const after = await api('GET', path);
        row[4] = String(after?.talepDurumu) === '1' ? 'İstek kabul edildi ama durum hâlâ Beklemede' : `Bağlandı (durum: ${after?.talepDurumu ?? '?'})`;
        await tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(row, 'b:' + id));
        if (String(after?.talepDurumu) === '1') {
          await logError(id, title, 'bağlandıktan sonra', 'İstek kabul edildi ama durum hâlâ Beklemede', { katalogId: catId, katalogAd: catTitle, sinif: m[3] });
          break;
        }
        await sleep(300);
      }
      say(report.map((r) => `${r[1]}: ${r[4]}`).join(' | '));
    } catch (e) {
      if (report.length) report[report.length - 1][4] = 'Hata: ' + e.message;
      if (cur) await logError(cur[0], cur[1], step, e.message, { katalogId: cur[9], katalogAd: cur[4], sinif: cur[3], secilen: picked.length });
      say(`Durdu: ${e.message}${cur ? ' (hata kaydedildi: ⚙ Ayarlar → "Okul verisini dışa aktar" ile gönderebilirsiniz)' : ''}`);
    } finally {
      if (report.length && setting('autoReport')) {
        const head = ['Talep No', 'Talep: Eski Ad', 'Katalog: Eser Adı', 'Katalog No', 'Sonuç', 'Talep Adı', 'Talep: Eski ISBN', 'ISBN', 'Talep: Eski Yayınevi', 'Yayınevi'];
        await download([sheetHead([38, 45, 45, 38, 45, 18, 18, 28, 24, 28]), rowXml(head), ...report.map(rowXml), '</sheetData></worksheet>'],
          'Bağlama', `baglama-${new Date().toISOString().slice(0, 10)}.xlsx`);
      }
      running = false;
      refresh();
    }
  }

  // ---- Durum: her talep şu an nerede? (liste + eşleştirme + bağlama kayıtları) ----
  const STATUS = ['Bağlandı', "Koha'dan aktarıldı", 'Başka durumda', 'Sistemde kontrol edin', 'Onay bekliyor',
    "Koha'dan aktarılabilir", 'Elle bakılmalı (Koha)', 'Bulunamadı (MARCXML)', 'Eşleştirilmedi', "Koha'ya bakılmadı"];
  function statusOf(m, b) {
    if (b) {
      const r = String(b[4] || '');
      if (/^Bağlandı/.test(r)) return 0;
      if (/^Aktarıldı/.test(r)) return 1;
      if (/^(Atlandı \(durum|Sistemde durum)/.test(r)) return 2;
      return 3;
    }
    if (!m) return 8;
    if (m[3] === 'Koha: Kesin') return 5;
    if (m[9]) return 4;
    if (m[3] === 'Koha: Kontrol') return 6;
    if (kohaPending(m)) return 9;
    return 7;
  }
  // Bağlanmış talepte yıl ya da yayınevi talepten farklıysa uyarı (eski sürümlerin hatalarını bulmak için).
  function warnOf(r, m, b) {
    if (!b || !m || !/^(Bağlandı|Aktarıldı)/.test(String(b[4] || ''))) return '';
    const q = reqOf(r), w = [];
    const y = Number(m[6]) || 0;
    if (q.year && y && y !== q.year) w.push(`farklı yılın kaydına bağlandı (talep ${q.year}, kayıt ${y})`);
    if (m[5] && r[5] && !samePub(r[5], m[5])) w.push(`farklı yayınevinin kaydına bağlandı (${m[5]})`);
    return w.join('; ');
  }
  async function collectStatus() {
    const rows = await readStore('rows', 'getAll');
    const matches = new Map((await readStore('meta', 'getAll', matchRange())).map((m) => [String(m[0]), m]));
    const binds = new Map();
    const keys = await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'));
    const vals = await readStore('meta', 'getAll', IDBKeyRange.bound('b:', 'b:\uffff'));
    keys.forEach((k, i) => binds.set(String(k).slice(2), vals[i]));
    return rows.map((r) => {
      const id = String(r[0]);
      const m = matches.get(id), b = binds.get(id);
      return { id, r, m, b, st: statusOf(m, b), warn: warnOf(r, m, b) };
    });
  }
  // Panel özeti (sık çağrılır; okuma 1-2 bin satırda hızlıdır).
  let statsAt = 0, statsWs = null;
  async function updateStats(force) {
    if (!ui || (!force && statsWs === ws && Date.now() - statsAt < 8000)) return;
    statsAt = Date.now();
    statsWs = ws;
    if (isSystemWs()) {
      let rows = [];
      try { rows = await readStore('rows', 'getAll'); } catch { rows = []; }
      const state = await getState().catch(() => null);
      const schoolAt = state?.kendi === 1 ? 17 : 1;
      let schools = new Set();
      let bound = 0, pending = 0, compared = 0, wave = new Set();
      try {
        const keys = await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'));
        const vals = await readStore('meta', 'getAll', IDBKeyRange.bound('b:', 'b:\uffff'));
        const doneIds = new Set(keys.map((k) => String(k).slice(2)));
        if (state?.kendi === 1 && state.wave) wave = await waveIds(state.wave);
        const inWave = (id) => !wave.size || wave.has(String(id));
        bound = vals.filter((b, i) => inWave(String(keys[i]).slice(2)) && /^Bağlandı/.test(String(b?.[4] || ''))).length;
        if (state?.kendi === 1) {
          const ms = await readStore('meta', 'getAll', matchRange());
          compared = ms.filter((m) => inWave(m[0])).length;
          pending = ms.filter((m) => inWave(m[0]) && (m[3] === 'Kesin' || m[3] === 'Kontrol: yazım farkı') && m[9] && !doneIds.has(String(m[0]))).length;
        } else pending = Math.max(0, rows.length - keys.length);
        const pool = wave.size ? rows.filter((r) => wave.has(String(r[0]))) : rows;
        schools = new Set(pool.map((r) => r[schoolAt]).filter(Boolean));
      } catch { /* depo yok */ }
      const batchRows = wave.size ? rows.filter((r) => wave.has(String(r[0]))).length : rows.length;
      const left = state?.kendi === 1 ? Math.max(0, batchRows - compared) : 0;
      const shown = wave.size ? batchRows : rows.length;
      ui.sTotal.textContent = shown;
      ui.sDone.textContent = bound;
      ui.sBar.style.width = shown ? (100 * Math.min(bound, shown)) / shown + '%' : '0';
      ui.sChips.innerHTML = rows.length
        ? (state?.wave ? `<span class="chip"><b>${state.wave}</b>. dilim</span>` : '')
          + `<span class="chip"><b>${schools.size}</b> kütüphane</span>`
          + (left ? `<span class="chip dim"><b>${left}</b> karşılaştırılacak</span>` : '')
          + (pending ? `<span class="chip go"><b>${pending}</b> onay bekliyor</span>` : '')
          + (bound ? `<span class="chip"><b>${bound}</b> bağlandı</span>` : '')
        : '<span class="chip dim">Henüz liste yok</span>';
      return;
    }
    let list = [];
    try { list = ws ? await collectStatus() : []; } catch { list = []; }
    const c = STATUS.map((_, i) => list.filter((x) => x.st === i).length);
    const done = c[0] + c[1] + c[2];
    const warned = list.filter((x) => x.warn).length;
    ui.sTotal.textContent = list.length;
    ui.sDone.textContent = done;
    ui.sBar.style.width = list.length ? (100 * done) / list.length + '%' : '0';
    const chip = (n, t, cls) => (n ? `<span class="chip ${cls}"><b>${n}</b> ${t}</span>` : '');
    ui.sChips.innerHTML = list.length
      ? chip(c[4] + c[5], 'onayınızı bekliyor', 'go') + chip(c[8] + c[9], 'henüz aranmadı', 'dim') + chip(c[7], 'bulunamadı', 'mid')
        + chip(c[3] + c[6], 'elle bakılacak', 'mid') + chip(warned, 'yanlış yıl/yayınevi?', 'warn')
      : '<span class="chip dim">Henüz liste yok</span>';
  }

  // Okulun listesi siteden yeniden okunur (yalnız okuma). Artık Beklemede olmayan eşleşmiş talepler
  // (elle reddedilen, elle tamamlanan, başkasının işlediği) "Başka durumda" işaretlenir ve onay ekranından düşer.
  async function syncStatus() {
    running = true;
    stopFlag = false;
    refresh();
    try {
      const state = await getState();
      if (!state || !last) return say('Önce okulu arayıp "Beklemede"ye tıklayın.');
      const pendingIds = new Set(), statusById = new Map();
      let page = 0, pages = 1, seen = 0;
      while (page < pages && !stopFlag) {
        const j = await requestWithRetry(page, state.body);
        pages = j.pages || 0;
        for (const it of j.items) {
          seen += 1;
          statusById.set(String(it.id), it.talepDurumu);
          if (it.talepDurumu == null || String(it.talepDurumu) === '1') pendingIds.add(String(it.id));
        }
        page += 1;
        say(`Durumlar sistemden okunuyor: sayfa ${page} / ${pages}`);
        if (!j.items.length) break;
      }
      if (stopFlag) return say('Durum güncelleme yarıda kesildi; hiçbir şey işaretlenmedi.');
      const matches = await readStore('meta', 'getAll', matchRange());
      const bound = new Set((await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'))).map((k) => String(k).slice(2)));
      const gone = matches.filter((m) => !bound.has(String(m[0])) && !pendingIds.has(String(m[0])));
      if (!seen || !pendingIds.size) return say('Sistemden bekleyen talep listesi boş geldi; güvenlik için hiçbir şey işaretlenmedi.');
      if (gone.length > 50 && !confirm(`${gone.length} eşleşmiş talep artık Beklemede görünmüyor (elle işlenmiş, reddedilmiş ya da başkası işlemiş).\n\nOnay ekranından çıkarılsınlar mı? Sistemde hiçbir şey değişmez.`)) {
        return say('Vazgeçildi; hiçbir şey işaretlenmedi.');
      }
      for (const m of gone) {
        const st = statusById.get(String(m[0]));
        const row = [m[0], m[1], m[4] || '', m[9] || '', st != null ? `Sistemde durum: ${st}` : 'Sistemde durum: Beklemede değil'];
        await tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(row, 'b:' + m[0]));
      }
      say(`Durumlar güncellendi: sistemde ${pendingIds.size} talep Beklemede. ${gone.length ? `${gone.length} talep artık Beklemede değil, onay ekranından çıkarıldı.` : 'Onay ekranında değişiklik yok.'}`);
    } catch (e) {
      say(e.auth ? 'Oturum süresi doldu. Sayfayı yenileyin, sonra yeniden deneyin.' : `Durum güncellenemedi: ${e.message}`);
    } finally {
      running = false;
      refresh();
      updateStats(true);
    }
  }

  // Veritabanında bulunamamış talepler (Hiçbir yerde yok, Dış kaynakta var, Koha: Kesin) veritabanında hızlıca yeniden aranır:
  // sonradan MARCXML ile ya da elle eklenen kayıt bulunursa talep Kesin (ya da uygun Kontrol) sınıfına geçer. 24 saat sınırı yok.
  // Yalnız ISBN eşitliği ve adın başı (startswith) sorulur; bulunamayanın eski sonucu aynen kalır. Hiçbir talep değişmez.
  async function recheckMissing() {
    running = true;
    stopFlag = false;
    refresh();
    try {
      const rows = new Map((await readStore('rows', 'getAll')).map((r) => [String(r[0]), r]));
      const bound = new Set((await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'))).map((k) => String(k).slice(2)));
      const todo = (await readStore('meta', 'getAll', matchRange()))
        .filter((m) => ((m[3] === 'Bulunamadı' && !kohaPending(m)) || m[3] === 'Koha: Kesin') && !bound.has(String(m[0])) && rows.has(String(m[0])));
      if (!todo.length) return '';
      let n = 0, next = 0;
      const moved = new Map();
      const work = async () => {
        while (!stopFlag && next < todo.length) {
          const m = todo[next++];
          const r = rows.get(String(m[0]));
          const [id, title, publisher] = [r[0], r[3], r[5]];
          const kohaBest = m[3] === 'Koha: Kesin' ? { baslik: m[4], isbn: m[8] } : null;
          const v = await quickDbCheck(title, publisher, kohaBest, reqOf(r));
          if (v?.best && !stopFlag) {
            const label = RESULT_ORDER[v.level];
            await saveMatch(matchRow(id, title, publisher, label, v, false));
            const k = `${m[3] === 'Bulunamadı' ? 'Hiçbir yerde yok' : m[3]} → ${label}`;
            moved.set(k, (moved.get(k) || 0) + 1);
          }
          n += 1;
          say(`Veritabanına yeniden bakılıyor: ${n} / ${todo.length} (bulunamayanlar; sonradan eklenen kayıtlar için)`);
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, todo.length) }, work));
      const found = [...moved.values()].reduce((a, b) => a + b, 0);
      return `Bulunamayan ${n} talebe veritabanında yeniden bakıldı: ${found ? `${found} tanesi artık bulundu (${[...moved].map(([k, c]) => `${k}: ${c}`).join(' · ')}).` : 'yeni kayıt bulunmadı.'}`
        + (stopFlag && n < todo.length ? ' Yarıda kesildi.' : '');
    } catch (e) {
      return `Yeniden bakma durdu: ${e.message}`;
    } finally {
      running = false;
      refresh();
      updateStats(true);
    }
  }

  // Hızlı yol: kataloğa en son eklenen kayıtlar (Katalog Yönetimi'nin boş araması en yeniden eskiye sıralı gelir)
  // bulunamayan taleplerle bilgisayarda karşılaştırılır. Siteye 1-5 istek gider. Sıralama beklenen gibi değilse null döner
  // (o zaman tek tek bakılır). Son bakma zamanı okul başına 'recentAt' altında tutulur.
  const RECENT_PAGE = 500, RECENT_PAGES = 5, DAY = 24 * 3600 * 1000;
  async function recentCheck() {
    running = true;
    stopFlag = false;
    refresh();
    try {
      const rows = new Map((await readStore('rows', 'getAll')).map((r) => [String(r[0]), r]));
      const bound = new Set((await readStore('meta', 'getAllKeys', IDBKeyRange.bound('b:', 'b:\uffff'))).map((k) => String(k).slice(2)));
      const todo = (await readStore('meta', 'getAll', matchRange()))
        .filter((m) => ((m[3] === 'Bulunamadı' && !kohaPending(m)) || m[3] === 'Koha: Kesin') && !bound.has(String(m[0])) && rows.has(String(m[0])));
      if (!todo.length) return '';
      const lastAt = Number(await readStore('meta', 'get', 'recentAt')) || 0;
      const since = Math.max(Date.now() - DAY, lastAt - 10 * 60 * 1000); // 10 dk pay
      const started = Date.now();
      const items = [];
      let newest = 0, reached = false, prev = Infinity;
      for (let p = 0; p < RECENT_PAGES && !stopFlag; p++) {
        say(`Kataloğa son eklenen kayıtlar okunuyor: sayfa ${p + 1} (en çok ${RECENT_PAGES})…`);
        const j = await api('GET', `/api/Kataloglar/GetList/Search?PageIndex=${p}&PageSize=${RECENT_PAGE}`);
        const list = j?.items || [];
        if (!list.length) { reached = true; break; }
        for (const c of list) {
          const t = Date.parse(c.createdDate);
          if (!Number.isFinite(t) || t > prev + 60000) return null; // en yeniden eskiye sıralı değil: bu yol kullanılamaz
          prev = Math.min(prev, t);
          newest = Math.max(newest, t);
          if (t < since) { reached = true; break; }
          items.push(c);
        }
        if (reached) break;
      }
      if (stopFlag) return 'Son eklenenlere bakma yarıda kesildi.';
      // Her talep için yalnız ISBN'i ya da adının kelimeleri tutan yeni kayıtlar değerlendirilir; karar eşleştirmedeki kurallarla.
      const moved = new Map();
      let found = 0;
      for (const m of todo) {
        const r = rows.get(String(m[0]));
        const [id, title, publisher] = [r[0], r[3], r[5]];
        const req = reqOf(r);
        const keys = req.isbn?.valid ? new Set([req.isbn.i13]) : new Set();
        const want = words(cleanTitle(title, publisher).text);
        const cand = items.filter((c) => [...isbnKeys(c.isbn)].some((k) => keys.has(k))
          || (want.length && want.filter((w) => words(fullTitle(c)).includes(w)).length / want.length >= 0.6));
        if (!cand.length) continue;
        const v = judge(title, publisher, cand, req);
        if (!v.settled || !v.best) continue;
        const label = RESULT_ORDER[v.level];
        await saveMatch(matchRow(id, title, publisher, label, v, false));
        const k = `${m[3] === 'Bulunamadı' ? 'Hiçbir yerde yok' : m[3]} → ${label}`;
        moved.set(k, (moved.get(k) || 0) + 1);
        found += 1;
      }
      if (reached || items.length) await tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(reached ? started : newest, 'recentAt'));
      const span = items.length ? `${items.length} yeni katalog kaydı` : 'yeni katalog kaydı yok';
      return `Son eklenenler (${span}${reached ? '' : `, en çok ${RECENT_PAGES * RECENT_PAGE} kayda bakıldı`}) bulunamayan ${todo.length} talepte arandı: `
        + (found ? `${found} tanesi bulundu (${[...moved].map(([k, c]) => `${k}: ${c}`).join(' · ')}).` : 'yeni eşleşme yok.')
        + (reached ? '' : ' Daha eski eklenen kayıt için "Diğer işlemler → Bulunamayanlara tek tek bak".');
    } catch (e) {
      return null; // hızlı yol çalışmadı: tek tek bakılır
    } finally {
      running = false;
      refresh();
      updateStats(true);
    }
  }
  // Sistemden güncelle / Durumları güncelle: durumlar, sonra son eklenenler (olmazsa tek tek).
  async function syncAndRecheck() {
    await syncStatus();
    const first = ui.msg.textContent;
    if (stopFlag || !/^Durumlar güncellendi/.test(first)) return;
    // Yerel katalog varsa: önce en yeni kayıtlar alınır, sonra bulunamayanlar yerelde yeniden aranır (saniyeler).
    if (await ensureLocal()) {
      try { await syncLocal(true); } catch { /* güncellenemedi */ }
      const t = await recheckMissing();
      if (t) say(`${first} ${t}`);
      return;
    }
    let second = await recentCheck();
    if (second === null && !stopFlag) second = await recheckMissing();
    if (second) say(`${first} ${second}`);
  }

  // ---- Okul verisini taşıma: bir okulun tarayıcıdaki bütün kayıtları (liste, eşleştirmeler, bağlama kayıtları) tek .json dosyası ----
  // Dışa aktarma iki sürümde de var (sorun yaşayan arkadaş gönderir); içe aktarma yalnız tam sürümde, ayrı bir okul olarak eklenir.
  async function exportData() {
    if (!ws) return say('Önce okulu seçin.');
    const all = async (store) => {
      const [keys, vals] = await Promise.all([readStore(store, 'getAllKeys'), readStore(store, 'getAll')]);
      return keys.map((k, i) => [k, vals[i]]);
    };
    const dump = { format: 'motomoto-okul', v: 1, label: wsLabel(), key: registry()[ws]?.key || '', at: new Date().toISOString(), rows: await all('rows'), meta: await all('meta') };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(dump)], { type: 'application/json' }));
    const slug = wsLabel().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'okul';
    a.download = `${slug}-motomoto-veri-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    say(`"${wsLabel()}" verisi dosyaya yazıldı: ${dump.rows.length} talep, ${dump.meta.length} kayıt. Dosyayı gönderebilirsiniz; içinde okul ve kişi bilgisi yok, talep adları var.`);
  }
  async function importData(file) {
    let dump;
    try { dump = JSON.parse(await file.text()); } catch { return say('Dosya okunamadı: Moto Moto veri dosyası (.json) seçin.'); }
    if (dump?.format !== 'motomoto-okul' || !Array.isArray(dump.rows) || !Array.isArray(dump.meta)) return say('Bu bir Moto Moto okul verisi dosyası değil.');
    const stamp = new Date().toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const name = `talep-aktar-${Date.now()}`;
    const reg = registry();
    // Anahtar değiştirilir: sayfadaki okul listesine tıklanınca bu kopya değil, kendi okul kaydınız açılır.
    reg[name] = { key: `${dump.key} · içe aktarıldı ${Date.now()}`, label: `📥 ${dump.label} (içe aktarıldı ${stamp})` };
    saveRegistry(reg);
    useWorkspace(name);
    await tx(['rows', 'meta'], 'readwrite', (t) => {
      for (const [k, v] of dump.rows) t.objectStore('rows').put(v, k);
      for (const [k, v] of dump.meta) t.objectStore('meta').put(v, k);
    });
    say(`İçe aktarıldı: "${dump.label}" · ${dump.rows.length} talep, ${dump.meta.length} kayıt (dışa aktarma: ${String(dump.at).slice(0, 16).replace('T', ' ')}). Okul listesinde 📥 ile görünür; kendi kayıtlarınıza karışmaz.`);
    refresh();
    updateStats(true);
  }

  // ---- Katalog dökümü (yalnız tam sürüm): bütün katalog yerel kopyaya alınır, sonra sıkıştırılmış dosyaya yazılır ----
  // Kaynak: Katalog Yönetimi'nin filtresiz listesi (GetList/Search, en yeniden eskiye). 5000'lik sayfalar, tek tek, arada 1 sn.
  // İlerleme 'motomoto-katalog' veritabanında tutulur; Duraklat/hata sonrası kaldığı sayfadan sürer. Kayıt anahtarı katalog no
  // (yeni kayıt eklenip sayfalar kayarsa aynı kayıt iki kez gelir, bir kez saklanır).
  const KAT_DB = 'motomoto-katalog';
  const KAT_FIELDS = ['id', 'baslik', 'altBaslik', 'isbn', 'yayinevi', 'basimYili', 'basimSayisi', 'materyalTuru', 'materyalAltTuru', 'diziAdi', 'yazarAdi', 'createdDate'];
  const KAT_PAGE = 5000;
  const katDb = () => new Promise((res, rej) => {
    const q = indexedDB.open(KAT_DB, 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('kat'); q.result.createObjectStore('info'); };
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
  const idbReq = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  async function catalogDump() {
    if (running) return;
    return navigator.locks.request('motomoto-katalog', { ifAvailable: true }, async (lock) => {
      if (!lock) return say('Katalog dökümü başka bir sekmede sürüyor.');
      running = true;
      stopFlag = false;
      refresh();
      const d = await katDb();
      try {
        let prog = await idbReq(d.transaction('info').objectStore('info').get('prog'));
        if (prog?.done) {
          if (!confirm(`Katalog dökümü ${new Date(prog.finishedAt).toLocaleString('tr-TR')} tarihinde bitmiş (${prog.count} kayıt).\n\nBaştan yeniden alınsın mı? (Yaklaşık 1 saat; yalnız okur.)`)) return say('Döküm yeniden alınmadı. "Dökümü dosyaya yaz" ile indirebilirsiniz.');
          await new Promise((res) => { const t = d.transaction(['kat', 'info'], 'readwrite'); t.objectStore('kat').clear(); t.objectStore('info').clear(); t.oncomplete = res; });
          prog = null;
        }
        prog ||= { page: 0, size: KAT_PAGE, startedAt: Date.now(), pages: 0, done: false };
        const t0 = Date.now();
        let n = 0;
        while (!stopFlag) {
          const j = await api('GET', `/api/Kataloglar/GetList/Search?PageIndex=${prog.page}&PageSize=${prog.size}`);
          const items = j?.items || [];
          prog.pages = j?.pages || prog.pages;
          prog.total = j?.count || prog.total;
          prog.page += 1;
          if (!items.length || prog.page >= prog.pages) { prog.done = true; prog.finishedAt = Date.now(); }
          await new Promise((res, rej) => {
            const t = d.transaction(['kat', 'info'], 'readwrite');
            const st = t.objectStore('kat');
            for (const c of items) if (c?.id) st.put(KAT_FIELDS.map((f) => c[f] ?? ''), c.id);
            t.objectStore('info').put(prog, 'prog');
            t.oncomplete = res;
            t.onerror = () => rej(t.error);
          });
          n += 1;
          const left = Math.ceil(((Date.now() - t0) / n) * (prog.pages - prog.page) / 60000);
          say(`Katalog dökümü ${prog.page} / ${prog.pages} sayfa · sitedeki ${prog.total} kayıt · kalan yaklaşık ${left} dk (Duraklat ile durup sonra sürdürebilirsiniz)`);
          if (prog.done) break;
          await sleep(1000);
        }
        const count = await idbReq(d.transaction('kat').objectStore('kat').count());
        if (prog.done) {
          prog.count = count;
          await new Promise((res) => { const t = d.transaction('info', 'readwrite'); t.objectStore('info').put(prog, 'prog'); t.oncomplete = res; });
          say(`Katalog dökümü bitti: ${count} kayıt yerel kopyada. ⚙ Ayarlar → "Dökümü dosyaya yaz" ile indirin.`);
        } else say(`Katalog dökümü duraklatıldı: ${prog.page} / ${prog.pages} sayfa, ${count} kayıt. Yeniden basınca kaldığı yerden sürer.`);
      } catch (e) {
        say(`Katalog dökümü durdu: ${e.message}. Yeniden basınca kaldığı yerden sürer.`);
      } finally {
        d.close();
        running = false;
        refresh();
      }
    });
  }
  // Yerel kopya sıkıştırılmış sekmeyle ayrılmış metin (.tsv.gz) olarak iner: ilk satır alan adları.
  async function catalogExport() {
    if (running) return;
    running = true;
    refresh();
    const d = await katDb();
    try {
      const count = await idbReq(d.transaction('kat').objectStore('kat').count());
      if (!count) return say('Yerel katalog boş. Önce "Katalog dökümü al".');
      const prog = await idbReq(d.transaction('info').objectStore('info').get('prog'));
      const cs = new CompressionStream('gzip');
      const w = cs.writable.getWriter();
      const out = new Response(cs.readable).blob();
      const enc = new TextEncoder();
      const clean = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
      await w.write(enc.encode(KAT_FIELDS.join('\t') + '\n'));
      let last = null, done = 0;
      for (;;) {
        const range = last === null ? null : IDBKeyRange.lowerBound(last, true);
        const store = d.transaction('kat').objectStore('kat');
        const [keys, vals] = await Promise.all([idbReq(store.getAllKeys(range, 20000)), idbReq(store.getAll(range, 20000))]);
        if (!keys.length) break;
        await w.write(enc.encode(vals.map((r) => r.map(clean).join('\t')).join('\n') + '\n'));
        last = keys[keys.length - 1];
        done += keys.length;
        say(`Dosyaya yazılıyor: ${done} / ${count}`);
      }
      await w.close();
      const blob = await out;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `katalog-${new Date(prog?.finishedAt || Date.now()).toISOString().slice(0, 10)}-${count}.tsv.gz`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 120000);
      say(`Katalog dosyası indi: ${count} kayıt, ${(blob.size / 1048576).toFixed(1)} MB${prog?.done ? '' : ' (döküm henüz bitmedi, eksik)'}.`);
    } catch (e) {
      say(`Dosyaya yazılamadı: ${e.message}`);
    } finally {
      d.close();
      running = false;
      refresh();
    }
  }

  async function statusReport() {
    running = true;
    stopFlag = false;
    refresh();
    try {
      const state = await getState();
      if (!state) return say('Bu okulun listesi yok. Önce "1 Talepleri al".');
      if (state.mode === 'sistem') {
        await exportSystemXlsx();
        const n = await rowCount();
        return say(`Tam eşleşen listesi indi: ${n} talep. İlk sütun kütüphane adıdır.`);
      }
      let list = await collectStatus();
      // Bağlama sırasında cevabı belirsiz kalanlar sistemden okunur (yalnız okuma).
      const unsure = list.filter((x) => x.st === 3);
      if (unsure.length && last) {
        let i = 0;
        for (const x of unsure) {
          if (stopFlag) break;
          say(`Belirsiz kalan talepler sistemden okunuyor ${++i} / ${unsure.length}`);
          const t = await api('GET', `/api/KatalogTalepleri/${encodeURIComponent(x.id)}`).catch(() => null);
          if (!t || t.talepDurumu == null) continue;
          if (String(t.talepDurumu) === '1') {
            await tx(['meta'], 'readwrite', (q) => q.objectStore('meta').delete('b:' + x.id)); // bağlanmamış: onay ekranına döner
          } else {
            x.b[4] = String(t.talepDurumu) === '3' ? 'Bağlandı (sistemde doğrulandı)' : `Sistemde durum: ${t.talepDurumu}`;
            await tx(['meta'], 'readwrite', (q) => q.objectStore('meta').put(x.b, 'b:' + x.id));
          }
        }
        list = await collectStatus();
      }
      list.sort((a, b) => a.st - b.st || String(a.r[3]).localeCompare(String(b.r[3]), 'tr'));
      list.sort((a, b) => !!b.warn - !!a.warn);
      const head = ['Talep No', 'Talep: Eser Adı', 'Talep: Yayınevi', 'Talep: Yıl', 'Talep: Baskı', 'Talep: ISBN', 'Durum', 'UYARI',
        'Eşleştirme Sınıfı', 'Katalog: Eser Adı', 'Katalog: Yayınevi', 'Katalog: Yıl', 'Katalog: Baskı', 'Katalog: ISBN', 'Katalog No',
        'Bağlama Sonucu', 'Talep Adı', 'Talep: Eski ISBN', 'ISBN Düzeltme', 'Talep: Eski Yayınevi', 'Yayınevi Düzeltme', 'Neden'];
      const out = list.map(({ id, r, m, b, st, warn }) => [id, r[3] ?? '', r[5] ?? '', r[6] ?? '', r[7] ?? '', r[1] ?? '', STATUS[st], warn,
        m?.[3] || '', b?.[2] || m?.[4] || '', m?.[5] || '', m?.[6] ?? '', m?.[7] ?? '', m?.[8] || '', b?.[3] || m?.[9] || '',
        b?.[4] || '', b?.[5] || '', b?.[6] || '', b?.[7] || '', b?.[8] || '', b?.[9] || '', m?.[12] || '']);
      await download([sheetHead([38, 42, 20, 8, 8, 16, 22, 40, 22, 42, 22, 8, 10, 16, 38, 34, 14, 18, 28, 22, 28, 40]), rowXml(head), ...out.map(rowXml), '</sheetData></worksheet>'],
        'Durum', `durum-raporu-${new Date().toISOString().slice(0, 10)}.xlsx`);
      const c = STATUS.map((_, i) => list.filter((x) => x.st === i).length);
      const warned = list.filter((x) => x.warn).length;
      say(`Durum raporu indi: ${list.length} talep. ` + STATUS.map((t, i) => (c[i] ? `${t}: ${c[i]}` : '')).filter(Boolean).join(' · ')
        + (warned ? ` · UYARI: ${warned} talep farklı yıl/yayınevi kaydına bağlanmış (dosyanın başında)` : '')
        + (unsure.length ? ` (${unsure.length} belirsiz talep sistemden kontrol edildi)` : ''));
    } catch (e) {
      say(`Rapor hazırlanamadı: ${e.message}`);
    } finally {
      running = false;
      refresh();
      updateStats(true);
    }
  }

  // ---- XLSX üretimi (kütüphanesiz) ----
  const enc = new TextEncoder();
  const CRC = new Uint32Array(256).map((_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });

  const xml = (s) => String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .slice(0, 32000)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const cell = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e9
    ? `<c><v>${v}</v></c>`
    : v === '' ? '<c/>' : `<c t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  const rowXml = (values) => `<row>${values.map(cell).join('')}</row>`;

  async function deflate(chunks) {
    let crc = 0xffffffff, size = 0;
    const cs = new CompressionStream('deflate-raw');
    const done = new Response(cs.readable).arrayBuffer();
    const w = cs.writable.getWriter();
    for await (const text of chunks) {
      const bytes = enc.encode(text);
      for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
      size += bytes.length;
      await w.write(bytes);
    }
    await w.close();
    return { data: new Uint8Array(await done), crc: (crc ^ 0xffffffff) >>> 0, size };
  }

  async function zip(files) {
    const parts = [], central = [];
    let offset = 0;
    const header = (len, fields) => {
      const v = new DataView(new ArrayBuffer(len));
      for (const [at, val, bytes] of fields) bytes === 4 ? v.setUint32(at, val, true) : v.setUint16(at, val, true);
      return new Uint8Array(v.buffer);
    };
    for (const [name, chunks] of files) {
      const n = enc.encode(name);
      const f = await deflate(chunks);
      const local = header(30, [[0, 0x04034b50, 4], [4, 20, 2], [8, 8, 2], [12, 33, 2],
        [14, f.crc, 4], [18, f.data.length, 4], [22, f.size, 4], [26, n.length, 2]]);
      central.push(header(46, [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [10, 8, 2], [14, 33, 2],
        [16, f.crc, 4], [20, f.data.length, 4], [24, f.size, 4], [28, n.length, 2], [42, offset, 4]]), n);
      parts.push(local, n, f.data);
      offset += local.length + n.length + f.data.length;
    }
    const cdSize = central.reduce((a, p) => a + p.length, 0);
    const end = header(22, [[0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, cdSize, 4], [16, offset, 4]]);
    return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  const sheetHead = (widths) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews>'
    + `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>`;

  // Satırları parça parça okur (241 bin satırı tek metinde tutmamak için).
  async function* sheetChunks() {
    yield sheetHead([38, 16, 13, 45, 28, 24, 11, 13, 25, 11, 21, 16, 12, 45, 24, 38, 38, 32, 38]);
    yield rowXml(COLUMNS.map(([title]) => title));
    const d = await db();
    let after = null;
    for (;;) {
      const batch = await new Promise((res, rej) => {
        const store = d.transaction('rows', 'readonly').objectStore('rows');
        const range = after === null ? null : IDBKeyRange.lowerBound(after, true);
        const keys = store.getAllKeys(range, 2000);
        const values = store.getAll(range, 2000);
        values.onsuccess = () => res({ keys: keys.result, values: values.result });
        values.onerror = () => rej(values.error);
      });
      if (!batch.keys.length) break;
      after = batch.keys[batch.keys.length - 1];
      yield batch.values.map(rowXml).join('');
    }
    yield '</sheetData></worksheet>';
  }

  async function download(chunks, sheetName, fileName) {
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const blob = await zip([
      ['[Content_Types].xml', [head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>']],
      ['_rels/.rels', [head + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`]],
      ['xl/workbook.xml', [head + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`]],
      ['xl/_rels/workbook.xml.rels', [head + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`]],
      ['xl/worksheets/sheet1.xml', chunks],
    ]);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const slug = wsLabel().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    a.download = slug ? `${slug}-${fileName}` : fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  async function exportXlsx(state, force = false) {
    if (state?.mode === 'sistem') {
      if (force || setting('autoReport')) await exportSystemXlsx();
      const n = await rowCount();
      return say(`Tam eşleşen listesi: ${n} talep. İlk sütun hangi kütüphaneye yazılacağını gösterir.`);
    }
    const file = force || setting('autoReport');
    if (file) {
      say('Excel dosyası hazırlanıyor…');
      await download(sheetChunks(), 'Talepler', `katalog-talepleri-${state.mode}-${new Date().toISOString().slice(0, 10)}.xlsx`);
    }
    const n = await rowCount();

    const expected = state.mode === 'deneme' ? Math.min(state.pages * PAGE_SIZE, state.count) : state.count;
    say(n >= expected
      ? `Bitti: ${n} talep alındı${file ? ' ve dosyaya yazıldı' : ''} (sitedeki sayı: ${state.count}).`
      : `${n} / ${expected} talep alındı, ${expected - n} talep eksik görünüyor. "İkinci tur" ile tamamlayın.`);
  }

  // ---- Panel: küçük bir düğme; tıklayınca açılır, sürüklenip taşınır ----
  let ui;
  const POS_KEY = 'talep-aktar-yer';
  const SET_KEY = 'talep-aktar-ayar';
  const DEFAULTS = { kohaInMatch: false, autoReport: false, theme: 'yesil', mode: 'acik', mascot: 'hippo', sound: true, titleFlash: true, desktop: false };
  const MODES = { acik: 'Açık', koyu: 'Koyu', sistem: 'Sistem' };
  // Maskotlar: 64×64 yüz; gözler "eye" sınıfında (göz kırpar). Başlıktaki küçük maskot ayrıca el sallar (pati rengi).
  const eyes = (x1, x2, y, r, c) => [x1, x2].map((x) => `<g class="eye"><circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/><circle cx="${x + r * 0.33}" cy="${y - r * 0.33}" r="${r * 0.36}" fill="#fff"/></g>`).join('');
  const blush = (x1, x2, y) => `<ellipse cx="${x1}" cy="${y}" rx="4.2" ry="2.6" fill="#f2a3bf" opacity=".75"/><ellipse cx="${x2}" cy="${y}" rx="4.2" ry="2.6" fill="#f2a3bf" opacity=".75"/>`;
  const MASCOTS = {
    hippo: ['Hippo', '#a596cf', `<ellipse cx="17" cy="15" rx="6.5" ry="6" fill="#a596cf"/><ellipse cx="47" cy="15" rx="6.5" ry="6" fill="#a596cf"/>
      <ellipse cx="17" cy="15.5" rx="3.4" ry="3.2" fill="#eaa9c4"/><ellipse cx="47" cy="15.5" rx="3.4" ry="3.2" fill="#eaa9c4"/>
      <ellipse cx="32" cy="29" rx="22" ry="18.5" fill="#a596cf"/><ellipse cx="32" cy="44" rx="20.5" ry="13.5" fill="#c6bce8"/>
      ${blush(13.5, 50.5, 36)}${eyes(23, 41, 26, 4.3, '#2f2648')}
      <ellipse cx="25.5" cy="40.5" rx="2.4" ry="3" fill="#6d5f99"/><ellipse cx="38.5" cy="40.5" rx="2.4" ry="3" fill="#6d5f99"/>
      <path d="M25.5 49.5 Q32 54.5 38.5 49.5" fill="none" stroke="#5a4c86" stroke-width="2.2" stroke-linecap="round"/>
      <rect x="29.2" y="51" width="2.6" height="3" rx=".8" fill="#fff"/><rect x="32.2" y="51" width="2.6" height="3" rx=".8" fill="#fff"/>`],
    penguen: ['Penguen', '#2f3a4f', `<ellipse cx="32" cy="33" rx="24" ry="23" fill="#2f3a4f"/>
      <ellipse cx="24.5" cy="37" rx="11" ry="14.5" fill="#fff"/><ellipse cx="39.5" cy="37" rx="11" ry="14.5" fill="#fff"/>
      ${blush(17, 47, 44)}${eyes(25, 39, 31, 4, '#1d2330')}
      <path d="M27 38.5 Q32 36.5 37 38.5 L32 45.5 Z" fill="#f5a524"/>`],
    kedi: ['Kedi', '#f2a24d', `<path d="M10 26 L15 5 L30 17 Z" fill="#f2a24d"/><path d="M54 26 L49 5 L34 17 Z" fill="#f2a24d"/>
      <path d="M15 21 L17 11 L24 17 Z" fill="#f7c1cf"/><path d="M49 21 L47 11 L40 17 Z" fill="#f7c1cf"/>
      <ellipse cx="32" cy="35" rx="23" ry="20" fill="#f2a24d"/>
      <path d="M28 17 q4 5 8 0 M23 20 q2 3 4 0 M37 20 q2 3 4 0" stroke="#d9822b" stroke-width="2" fill="none" stroke-linecap="round"/>
      <ellipse cx="32" cy="43" rx="12" ry="8.5" fill="#fde3c4"/>${blush(14, 50, 41)}${eyes(23, 41, 32, 4.2, '#2b2118')}
      <path d="M29.6 38.8 h4.8 l-2.4 2.8 z" fill="#e76f8a"/>
      <path d="M32 41.6 v1.8 M32 43.4 q-3 3 -5 0 M32 43.4 q3 3 5 0" stroke="#7a4a2a" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      <path d="M5 39 h10 M5 44 l10 -2 M59 39 h-10 M59 44 l-10 -2" stroke="#b9772f" stroke-width="1.2" stroke-linecap="round"/>`],
    baykus: ['Baykuş', '#8d6e63', `<path d="M11 20 L17 4 L27 15 Z" fill="#8d6e63"/><path d="M53 20 L47 4 L37 15 Z" fill="#8d6e63"/>
      <ellipse cx="32" cy="35" rx="24" ry="23" fill="#8d6e63"/><ellipse cx="32" cy="47" rx="14" ry="10.5" fill="#d7c2a8"/>
      <path d="M25.5 45 q2 2 4 0 M34.5 45 q2 2 4 0 M30 50 q2 2 4 0" stroke="#b89c7e" stroke-width="1.4" fill="none" stroke-linecap="round"/>
      <circle cx="22" cy="29" r="10" fill="#fff" stroke="#c9a27c" stroke-width="2"/><circle cx="42" cy="29" r="10" fill="#fff" stroke="#c9a27c" stroke-width="2"/>
      ${blush(11, 53, 41)}${eyes(22, 42, 30, 5, '#2b2118')}
      <path d="M28.5 36 L35.5 36 L32 42.5 Z" fill="#f5a524"/>`],
    panda: ['Panda', '#26272b', `<circle cx="15" cy="14" r="7.5" fill="#26272b"/><circle cx="49" cy="14" r="7.5" fill="#26272b"/>
      <ellipse cx="32" cy="32" rx="24" ry="21.5" fill="#fff" stroke="#d9dde2" stroke-width="1.5"/>
      <ellipse cx="22" cy="30" rx="6.5" ry="8.5" transform="rotate(-25 22 30)" fill="#26272b"/><ellipse cx="42" cy="30" rx="6.5" ry="8.5" transform="rotate(25 42 30)" fill="#26272b"/>
      ${blush(12, 52, 40)}
      <g class="eye"><circle cx="23" cy="29.5" r="3" fill="#fff"/><circle cx="23.7" cy="29" r="1.4" fill="#26272b"/></g>
      <g class="eye"><circle cx="41" cy="29.5" r="3" fill="#fff"/><circle cx="41.7" cy="29" r="1.4" fill="#26272b"/></g>
      <ellipse cx="32" cy="39" rx="4" ry="2.8" fill="#26272b"/>
      <path d="M32 41.6 v2.4 M32 44 q-3 3 -5.5 .5 M32 44 q3 3 5.5 .5" stroke="#26272b" stroke-width="1.6" fill="none" stroke-linecap="round"/>`],
    porsuk: ['Bal porsuğu', '#2b2b2e', `<circle cx="14" cy="18" r="6.5" fill="#2b2b2e"/><circle cx="50" cy="18" r="6.5" fill="#2b2b2e"/>
      <circle cx="14" cy="18.5" r="3.2" fill="#55555b"/><circle cx="50" cy="18.5" r="3.2" fill="#55555b"/>
      <ellipse cx="32" cy="35" rx="23.5" ry="21" fill="#2b2b2e"/>
      <path d="M9.5 31 Q11 13 32 12 Q53 13 54.5 31 Q45 22.5 32 22.5 Q19 22.5 9.5 31 Z" fill="#e8e6e1"/>
      <ellipse cx="32" cy="45" rx="13.5" ry="9.5" fill="#3b3b40"/>
      <path d="M15.5 25.5 L28.5 30.5 M48.5 25.5 L35.5 30.5" stroke="#141416" stroke-width="3.4" stroke-linecap="round"/>
      <g class="eye"><ellipse cx="23" cy="33" rx="3.8" ry="3" fill="#fff"/><circle cx="24" cy="33.3" r="1.8" fill="#141416"/></g>
      <g class="eye"><ellipse cx="41" cy="33" rx="3.8" ry="3" fill="#fff"/><circle cx="40" cy="33.3" r="1.8" fill="#141416"/></g>
      <ellipse cx="32" cy="39" rx="3.8" ry="2.6" fill="#0d0d0f"/>
      <path d="M22.5 45 Q32 40.5 41.5 45 L39.5 51.5 Q32 55 24.5 51.5 Z" fill="#8a1f2d"/>
      <path d="M24 45.3 L26.4 48.6 L28.8 44.4 L31.2 48.6 L33.6 44.2 L36 48.6 L38.4 44.6 L40.4 45.6 Z" fill="#fff"/>
      <path d="M26.5 52 L28.3 49.6 L30.2 52.7 L32 49.4 L33.8 52.7 L35.7 49.6 L37.5 52 Z" fill="#fff"/>
      <g stroke="#e53935" stroke-width="2" stroke-linecap="round" fill="none"><path d="M52.5 7 Q56.5 7 56.5 3"/><path d="M59.5 3 Q59.5 7 63.5 7"/><path d="M52.5 10 Q56.5 10 56.5 14"/><path d="M59.5 14 Q59.5 10 63.5 10"/></g>`],
  };
  const mascot = () => MASCOTS[setting('mascot')] || MASCOTS.hippo;
  const pawSvg = (c) => `<g class="paw"><path d="M50 44 Q60 38 64 26" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round"/>
      <ellipse cx="65" cy="22" rx="6.5" ry="7" fill="${c}"/><path d="M61.5 17.5 v3 M65 16.5 v3 M68.5 17.5 v3" stroke="#00000040" stroke-width="1.4" stroke-linecap="round"/></g>`;
  function renderMascot() {
    if (!ui) return;
    const [, paw, face] = mascot();
    ui.bigMascot.innerHTML = face;
    ui.mini.innerHTML = pawSvg(paw) + face;
  }
  const THEMES = {
    yesil: ['Yeşil', '#1f7a4a', '#155c36', '#eef6f1', '#cfe5d8'],
    mavi: ['Mavi', '#1d5fbf', '#154a96', '#eef3fb', '#cddcf3'],
    lacivert: ['Lacivert', '#2b4470', '#1d3050', '#eef1f7', '#d3dae8'],
    mor: ['Mor', '#6b3fb0', '#52308a', '#f4f0fb', '#ddd2f0'],
    turuncu: ['Turuncu', '#c0600f', '#964a0b', '#fdf4eb', '#f1d8bf'],
    bordo: ['Bordo', '#a3243b', '#7d1b2d', '#fcf0f2', '#efcdd4'],
  };
  const darkMq = window.matchMedia?.('(prefers-color-scheme: dark)');
  const isDark = () => setting('mode') === 'koyu' || (setting('mode') === 'sistem' && !!darkMq?.matches);
  function applyTheme(el) {
    if (!el) return;
    const t = THEMES[setting('theme')] || THEMES.yesil;
    for (const [k, v] of [['--acc', t[1]], ['--acc2', t[2]], ['--soft', t[3]], ['--line', t[4]]]) el.style.setProperty(k, v);
    el.dataset.mode = isDark() ? 'dark' : 'light';
  }
  const reTheme = () => ['talep-aktar', 'talep-onay'].forEach((id) => applyTheme(document.getElementById(id)));
  darkMq?.addEventListener?.('change', reTheme);
  // Koyu görünüm: açık renkler yerine koyu zemin (panel ve onay ekranı ortak).
  const DARK_CSS = `
      :host([data-mode=dark]){color-scheme:dark}
      :host([data-mode=dark]) .panel,:host([data-mode=dark]) .box{background:#1b1f24;color:#e6e9ec;border-color:#2c333b}
      :host([data-mode=dark]) select,:host([data-mode=dark]) button.b,:host([data-mode=dark]) .sw button,:host([data-mode=dark]) .box button:not(.go),:host([data-mode=dark]) .box select{background:#232930;color:#e6e9ec;border-color:#3a434d}
      :host([data-mode=dark]) button.b:hover:not(:disabled){background:#2b323a;border-color:#4a545f}
      :host([data-mode=dark]) button.main{background:var(--acc);border-color:var(--acc);color:#fff}
      :host([data-mode=dark]) button.out{color:color-mix(in srgb,var(--acc) 55%,#fff);border-color:color-mix(in srgb,var(--acc) 70%,#fff)}
      :host([data-mode=dark]) button.out:hover:not(:disabled){background:color-mix(in srgb,var(--acc) 18%,#1b1f24)}
      :host([data-mode=dark]) button.danger{color:#ff8a80;border-color:#c5544b}
      :host([data-mode=dark]) button.danger:hover:not(:disabled){background:#3a2124}
      :host([data-mode=dark]) button.stop{background:#3a2e1c;border-color:#7a5a2a;color:#f3c27a}
      :host([data-mode=dark]) .stats{background:color-mix(in srgb,var(--acc) 16%,#1b1f24);border-color:color-mix(in srgb,var(--acc) 38%,#1b1f24)}
      :host([data-mode=dark]) .sum{color:#b7c0c9}:host([data-mode=dark]) .sum b{color:color-mix(in srgb,var(--acc) 50%,#fff)}
      :host([data-mode=dark]) .bar2{background:#ffffff1f}
      :host([data-mode=dark]) .chip{background:#232930;border-color:#3a434d;color:#b7c0c9}:host([data-mode=dark]) .chip b{color:#e6e9ec}
      :host([data-mode=dark]) .chip.warn{background:#3a2e1c;border-color:#7a5a2a}:host([data-mode=dark]) .chip.mid{background:#20252b}
      :host([data-mode=dark]) .msg{background:#232930;color:#c3cbd3}
      :host([data-mode=dark]) .track{background:#2c333b}
      :host([data-mode=dark]) .sec{border-color:#2c333b}
      :host([data-mode=dark]) .lbl,:host([data-mode=dark]) .step small,:host([data-mode=dark]) .set small,:host([data-mode=dark]) .perm{color:#8f99a3}
      :host([data-mode=dark]) .set{color:#d2d8de}
      :host([data-mode=dark]) header,:host([data-mode=dark]) footer{border-color:#2c333b}
      :host([data-mode=dark]) header{border-top-color:var(--acc)}
      :host([data-mode=dark]) .box label{border-color:#262c33}
      :host([data-mode=dark]) .box label:hover{background:#222830}
      :host([data-mode=dark]) .box small{color:#8f99a3}
      :host([data-mode=dark]) .why{color:#f0b35a}
      :host([data-mode=dark]) mark{background:#d9b12b;color:#1b1f24}`;

  // ---- İş bitti haberi: sekme başlığı yanıp söner, kısa ses, istenirse masaüstü bildirimi ----
  let titleTimer = null, baseTitle = null;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && titleTimer) {
      clearInterval(titleTimer);
      titleTimer = null;
      document.title = baseTitle;
      baseTitle = null;
    }
  });
  function chime(ok) {
    try {
      const a = new (window.AudioContext || window.webkitAudioContext)();
      (ok ? [660, 880, 1175] : [523, 392]).forEach((f, i) => {
        const o = a.createOscillator(), g = a.createGain(), t = a.currentTime + i * 0.16;
        o.type = 'sine';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
        o.connect(g).connect(a.destination);
        o.start(t);
        o.stop(t + 0.16);
      });
      setTimeout(() => a.close(), 1200);
    } catch { /* ses yok */ }
  }
  function notifyDone(text) {
    const away = document.hidden || !document.hasFocus();
    if (!away) return;
    const ok = !/Durdu|Oturum|hazırlanamadı|güncellenemedi|Vazgeçildi|boş geldi/.test(text);
    const head = `${ok ? '✅ Moto Moto: iş bitti' : '⚠️ Moto Moto: durdu'} · ${wsLabel() || 'Katalog talepleri'}`;
    if (setting('titleFlash') && document.hidden) {
      baseTitle ??= document.title;
      clearInterval(titleTimer);
      let on = false;
      titleTimer = setInterval(() => { document.title = (on = !on) ? head : baseTitle; }, 1000);
    }
    if (setting('sound')) chime(ok);
    if (setting('desktop') && window.Notification?.permission === 'granted') {
      try {
        const n = new Notification(head, { body: String(text).slice(0, 180), tag: 'talep-aktar' });
        n.onclick = () => { window.focus(); n.close(); };
      } catch { /* bildirim yok */ }
    }
  }
  function setting(name) {
    try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SET_KEY) || '{}') }[name]; } catch { return DEFAULTS[name]; }
  }
  function setSetting(name, value) {
    let cur = {};
    try { cur = JSON.parse(localStorage.getItem(SET_KEY) || '{}'); } catch { /* bozuk ayar */ }
    localStorage.setItem(SET_KEY, JSON.stringify({ ...cur, [name]: value }));
  }

  function say(text) {
    if (!ui) return;
    ui.msg.textContent = text;
    const m = text.match(/(?:Sayfa|Eşleştirme|Dış kaynaklar|Katalog dökümü|Dosyaya yazılıyor:|Tam eşleşen) (\d+) \/ (\d+)/);
    ui.pct = m ? Math.floor((100 * m[1]) / m[2]) : null;
    ui.bar.style.width = (ui.pct ?? 0) + '%';
    ui.track.hidden = ui.pct === null;
    label();
  }

  function label() {
    ui.pillText.textContent = running ? `Çalışıyor ${ui.pct === null ? '…' : '%' + ui.pct}` : 'Moto Moto';
    ui.pill.classList.toggle('busy', running);
  }

  async function refresh() {
    if (!ui) return;
    const onPage = location.pathname.startsWith('/katalog-talepleri');
    ui.host.style.display = onPage || running ? 'block' : 'none';
    const reg = registry();
    const sig = JSON.stringify([ws, reg]);
    if (ui.wsSig !== sig) {
      ui.wsSig = sig;
      ui.ws.replaceChildren(new Option('— okul seçilmedi —', ''), ...Object.entries(reg).map(([k, v]) => new Option(v.label, k)));
      ui.ws.value = ws || '';
    }
    ui.ws.disabled = running;
    let state = null;
    try { state = await getState(); } catch { /* okul seçilmedi ya da depo yok */ }
    ui.trial.disabled = ui.all.disabled = running;
    const systemMode = state?.mode === 'sistem';
    ui.match.disabled = ui.recheck.disabled = ui.rescan.disabled = ui.koha30.disabled = ui.kohaAll.disabled = running || !state || !state.done || state.mode !== 'tam';
    ui.bind.disabled = running || !state || !state.done || (state.mode !== 'tam' && !systemMode);
    ui.stop.hidden = !running;
    if (ui.katDump) ui.katDump.disabled = ui.katExport.disabled = running;
    if (ui.ext) ui.ext.disabled = ui.match.disabled;
    ui.again.disabled = running || !state || !state.done || systemMode;
    ui.save.disabled = running || !state;
    ui.wipe.disabled = running || !state;
    ui.report.disabled = running || !state;
    ui.sync.disabled = running || !state || !state.done || systemMode;
    ui.system.disabled = running;
    ui.allText.textContent = state && !state.done && state.mode === 'tam' ? 'Talepleri almaya devam et' : 'Talepleri al';
    ui.systemText.textContent = state?.mode === 'sistem' && !state.done ? 'Tüm sistemi almaya devam et' : 'Tüm sistem';
    label();
    if (!running) updateStats(!!ui.wasRunning);
    ui.wasRunning = running;
  }

  // Alt kenara göre yerleştirilir (panel yukarı doğru büyür) ve hep ekranın içinde kalır.
  function waveHello() {
    const m = ui?.mini;
    if (!m) return;
    const paw = m.querySelector('.paw');
    m.classList.add('hi');
    paw.style.animation = 'none'; // animasyonu baştan başlat
    paw.getBoundingClientRect();
    paw.style.animation = '';
  }

  function place(x, y) { // x: soldan, y: alttan uzaklık
    const w = ui.host.offsetWidth || 90, h = ui.host.offsetHeight || 34;
    ui.x = Math.min(Math.max(8, x), innerWidth - w - 8);
    ui.y = Math.max(8, Math.min(y, innerHeight - h - 8));
    ui.host.style.left = ui.x + 'px';
    ui.host.style.bottom = ui.y + 'px';
  }

  function setOpen(open) {
    ui.panel.hidden = !open;
    ui.pill.hidden = open;
    if (open) waveHello();
    place(ui.x, ui.y);
  }

  function draggable(handle, onClick) {
    handle.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('button');
      if (e.button !== 0 || (btn && btn !== handle)) return; // başlıktaki ⚙ ve – sürüklemeyi başlatmaz; küçük düğmenin kendisi başlatır
      const sx = e.clientX, sy = e.clientY, ox = ui.x, oy = ui.y;
      let moved = false;
      handle.setPointerCapture(e.pointerId);
      const move = (ev) => {
        moved ||= Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 4;
        if (moved) place(ox + ev.clientX - sx, oy - (ev.clientY - sy));
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        if (moved) localStorage.setItem(POS_KEY, JSON.stringify([ui.x, ui.y]));
        else onClick?.();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  function mount() {
    const host = document.createElement('div');
    host.id = 'talep-aktar';
    host.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      *{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
      [hidden]{display:none!important}
      :host{--acc:#1f7a4a;--acc2:#155c36;--soft:#eef6f1;--line:#cfe5d8}
      .pill{position:relative;display:flex;align-items:center;height:56px;margin-top:56px;padding:0 24px 0 112px;border:0;border-radius:28px;background:linear-gradient(135deg,var(--acc),var(--acc2));color:#fff;font-size:16px;font-weight:700;letter-spacing:.01em;box-shadow:0 8px 22px #0003;cursor:grab;touch-action:none;user-select:none;overflow:visible}
      .pill:hover .hippo{transform:translateY(-4px) rotate(-4deg)}
      .hippo{position:absolute;left:2px;bottom:-4px;width:108px;height:108px;transition:transform .2s;filter:drop-shadow(0 3px 4px #0003);cursor:pointer}
      .hippo .eye{transform-box:fill-box;transform-origin:center;animation:blink 5s infinite}
      .pill.busy .hippo{animation:bob .9s ease-in-out infinite}
      @keyframes blink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}
      @keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
      .panel{width:312px;max-height:calc(100vh - 32px);display:flex;flex-direction:column;background:#fff;color:#1d2329;border:1px solid #e2e6ea;border-radius:16px;overflow:hidden;box-shadow:0 18px 48px #0f1e2a33}
      .head{display:flex;align-items:center;gap:6px;padding:11px 10px 11px 16px;background:linear-gradient(135deg,var(--acc),var(--acc2));color:#fff;cursor:grab;touch-action:none;user-select:none}
      .head div{flex:1;min-width:0}.head b{display:block;font-size:14px}.head small{font-size:11px;opacity:.8}
      .mini{flex:none;width:44px;height:36px;margin:-4px 2px -4px -6px;filter:drop-shadow(0 2px 2px #0003);cursor:pointer}
      .mini .eye{transform-box:fill-box;transform-origin:center;animation:blink 5s infinite}
      .mini .paw{transform-box:view-box;transform-origin:50px 44px;transform:rotate(70deg);opacity:0;animation:wave 7s ease-in-out infinite}
      .mini.hi .paw{animation:wave1 1.4s ease-in-out 1, wave 7s ease-in-out 1.4s infinite}
      @keyframes wave{0%,70%,100%{transform:rotate(70deg);opacity:0}75%{transform:rotate(-4deg);opacity:1}79%{transform:rotate(16deg);opacity:1}83%{transform:rotate(-4deg);opacity:1}87%{transform:rotate(16deg);opacity:1}91%{transform:rotate(0);opacity:1}96%{transform:rotate(70deg);opacity:0}}
      @keyframes wave1{0%,100%{transform:rotate(70deg);opacity:0}10%{transform:rotate(-4deg);opacity:1}25%,55%{transform:rotate(16deg);opacity:1}40%,70%{transform:rotate(-4deg);opacity:1}85%{transform:rotate(0);opacity:1}}
      .head button{width:28px;height:28px;border:0;border-radius:8px;background:#ffffff24;color:#fff;font-size:15px;line-height:1;cursor:pointer}
      .head button:hover{background:#ffffff3d}.head button[data-k=gear]{font-size:17px}.head button.on{background:#fff;color:var(--acc2)}
      .body{padding:12px 14px 14px;display:flex;flex-direction:column;gap:8px;overflow:auto;overscroll-behavior:contain}
      .body>*{flex-shrink:0} /* panel ekrana sığmazsa bölümler ezilmez, panel kayar (Windows'ta mesaj kutusu sıkışıyordu) */
      .lbl{font-size:10.5px;font-weight:700;color:#6b7580;text-transform:uppercase;letter-spacing:.05em}
      select{width:100%;padding:8px 10px;border:1px solid #d5dbe0;border-radius:10px;background:#fff;color:#1d2329;font-size:12.5px}
      select:focus{outline:2px solid var(--line);border-color:var(--acc)}
      .stats{padding:11px 12px;border-radius:12px;background:var(--soft);border:1px solid var(--line)}
      .sum{display:flex;align-items:baseline;gap:6px;font-size:12px;color:#4d5862}.sum b{font-size:22px;color:var(--acc2)}
      .bar2{height:7px;margin:7px 0 8px;border-radius:4px;background:#ffffffb3;overflow:hidden}.bar2 i{display:block;height:100%;width:0;background:var(--acc);transition:width .4s}
      .chips{display:flex;flex-wrap:wrap;gap:5px}.chip{font-size:11px;padding:3px 8px;border-radius:20px;background:#fff;border:1px solid #dde3e8;color:#4d5862}
      .chip b{color:#1d2329}.chip.go{border-color:var(--line)}.chip.warn{border-color:#f2c48d;background:#fff5e8}.chip.mid{background:#f7f8fa}.chip.dim{opacity:.75}
      .msg{margin:0;padding:8px 10px;max-height:92px;overflow:auto;border-radius:10px;background:#f6f7f9;font-size:11.5px;line-height:1.45;color:#46505a;word-break:break-word}
      .track{height:5px;border-radius:3px;background:#e7eaed;overflow:hidden}.track i{display:block;height:100%;width:0;background:var(--acc);transition:width .3s}
      .sec{display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid #eef0f2}
      .step{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650}
      .step span{flex:none;display:grid;place-items:center;width:19px;height:19px;border-radius:50%;background:var(--acc);color:#fff;font-size:10.5px}
      .step small{font-weight:400;color:#6b7580;font-size:11px;margin-left:auto;text-align:right}
      .row{display:grid;grid-template-columns:1fr 1fr;gap:6px}
      button.big{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;border:1px solid #d5dbe0;border-radius:12px;background:#fff;color:#1d2329;font-size:15px;font-weight:700;text-align:left;cursor:pointer}
      button.big>span{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:50%;background:#ffffff38;font-size:14px}
      button.big small{display:block;margin-top:2px;font-size:11.5px;font-weight:400;opacity:.85}
      button.big.main{background:var(--acc);border-color:var(--acc);color:#fff}button.big.main:hover:not(:disabled){background:var(--acc2)}
      button.big.out{background:#fff;border:2px solid var(--acc);color:var(--acc2)}button.big.out>span{background:var(--acc);color:#fff}button.big.out:hover:not(:disabled){background:var(--soft)}
      button.big.danger{background:#fff;border:2px solid #b3261e;color:#b3261e}button.big.danger>span{background:#b3261e;color:#fff}button.big.danger:hover:not(:disabled){background:#fdf1f0}
      button.b.n{padding:11px 8px;font-size:14px;font-weight:650}
      .hint{margin:0;font-size:11px;color:#6b7580;line-height:1.4}
      details.more{border-top:1px solid #eef0f2;padding-top:6px}
      details.more summary{cursor:pointer;font-size:12px;color:#6b7580;padding:4px 2px;list-style:none}
      details.more summary::before{content:'▸ '}details.more[open] summary::before{content:'▾ '}
      details.more[open]{display:flex;flex-direction:column;gap:6px}
      button.b{padding:8px 8px;border:1px solid #d5dbe0;border-radius:10px;background:#fff;color:#1d2329;font-size:12.5px;cursor:pointer;transition:background .15s,border-color .15s}
      button.b:hover:not(:disabled){background:#f3f6f8;border-color:#c3cbd2}
      button.main{background:var(--acc);border-color:var(--acc);color:#fff;font-weight:650}button.main:hover:not(:disabled){background:var(--acc2);border-color:var(--acc2)}
      button.out{border-color:var(--acc);color:var(--acc);font-weight:650}button.out:hover:not(:disabled){background:var(--soft)}
      button.danger{border-color:#b3261e;color:#b3261e;font-weight:650}button.danger:hover:not(:disabled){background:#fdf1f0}
      button.stop{background:#fff5e8;border-color:#f2c48d;color:#8a4b00;font-weight:650}
      button:disabled{opacity:.4;cursor:default}
      .set{display:flex;gap:8px;align-items:flex-start;font-size:12px;color:#3d4650;line-height:1.35;cursor:pointer}
      .set input{margin:1px 0 0;accent-color:var(--acc)}
      .set small{display:block;color:#6b7580;font-size:11px}
      .sw{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
      .sw button{display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid #d5dbe0;border-radius:9px;background:#fff;font-size:11.5px;color:#1d2329;cursor:pointer}
      .sw button i{width:14px;height:14px;border-radius:50%;flex:none}
      .sw button.on{border-color:var(--acc);box-shadow:0 0 0 2px var(--line)}
      .perm{font-size:11px;color:#6b7580}
      .sw.m{grid-template-columns:repeat(3,1fr)}
      .sw button svg{flex:none;margin:-3px 0}
      .sw.mas{grid-template-columns:repeat(2,1fr)}.sw button{white-space:nowrap}
      ${DARK_CSS}
    </style>
    <button class="pill" data-k="pill" title="Moto Moto · katalog talepleri (sürükleyip taşıyabilirsiniz)"><svg class="hippo" data-k="bigMascot" viewBox="0 0 64 64" aria-hidden="true"></svg><span data-k="pillText">Moto Moto</span></button>
    <div class="panel" data-k="panel" hidden>
      <div class="head" data-k="head"><svg class="mini" data-k="mini" viewBox="0 2 78 62" aria-hidden="true"></svg><div><b>Moto Moto</b><small data-k="sub">Eşleştir · onayla · bağla</small></div>
        <button data-k="gear" title="Ayarlar">&#9881;</button><button data-k="min" title="Küçült">&#8211;</button></div>
      <div class="body" data-k="main">
        <div class="lbl">Okul</div>
        <select data-k="ws" title="Bu sekmede çalışılan okul"></select>
        <div class="stats">
          <div class="sum"><b data-k="sDone">0</b><span>/ <span data-k="sTotal">0</span> talep tamamlandı</span></div>
          <div class="bar2"><i data-k="sBar"></i></div>
          <div class="chips" data-k="sChips"></div>
        </div>
        <button class="b stop" data-k="stop" hidden>Duraklat</button>
        <div class="track" data-k="track" hidden><i data-k="bar"></i></div>
        <p class="msg" data-k="msg">Okul adını arayıp "Beklemede"ye tıklayın, sonra adımları sırayla izleyin. Talepler yalnız 3. adımda, sizin onayınızla değişir.</p>
        <button class="big main" data-k="all"><span>1</span><div><b data-k="allText">Talepleri al</b><small>Önce okulu arayıp "Beklemede"ye tıklayın</small></div></button>
        <button class="big out" data-k="system"><span>☰</span><div><b data-k="systemText">Tüm sistem</b><small>5000 talep alır, kesinlerin hepsini seçer. Onaydan sonra sonraki 5000.</small></div></button>
        <button class="big out" data-k="match" title="Önce veritabanında, sonra bulunamayanlar Koha'da${TEAM ? '' : ', sonra Millî Kütüphane ve Kitapyurdu\'nda'}"><span>2</span><div>Eşleştir<small>Kitapları arar, hiçbir şeyi değiştirmez</small></div></button>
        <button class="big danger" data-k="bind"><span>3</span><div>Onayla ve bağla<small>Siz seçersiniz, bağlamadan önce sorar</small></div></button>
        <details class="more">
          <summary>Diğer işlemler</summary>
          <div class="row"><button class="b" style="grid-column:1/-1" data-k="recheck" title="Hiçbir yerde yok / Dış kaynakta var / Koha: Kesin taleplerini veritabanında tek tek yeniden arar (sonradan eklenen kayıtlar; yavaş, yalnız okur)">Bulunamayanlara tek tek bak</button></div>
          <div class="row"><button class="b" style="grid-column:1/-1" data-k="rescan" title="Kesin olmayan ve bağlanmamış talepleri yeniden arar (yalnız okur)">Yeniden tara (Kesin olmayanlar)</button></div>
          <div class="row"><button class="b" data-k="koha30" title="Veritabanında bulunamayanlardan sıradaki 30'u Koha'da arar">Koha: sonraki 30</button><button class="b" data-k="kohaAll" title="Veritabanında bulunamayanların hepsini Koha'da arar">Koha: tümü</button></div>
          ${TEAM ? '' : '<div class="row"><button class="b" style="grid-column:1/-1" data-k="ext" title="Veritabanında ve Koha\'da bulunamayanları Millî Kütüphane ve Kitapyurdu\'nda arar (yalnız okur)">Millî Kütüphane + Kitapyurdu</button></div>'}
          <div class="row"><button class="b" data-k="sync" title="Elle işlenen ya da reddedilen talepleri onay ekranından çıkarır; bulunamayanlara veritabanında yeniden bakar (yalnız okur)">Durumları güncelle</button><button class="b" data-k="report">Durum raporu</button></div>
          <div class="row"><button class="b" data-k="again" title="Liste alınırken atlanan sayfaları yeniden ister">İkinci tur</button><button class="b" data-k="save">Listeyi indir</button></div>
        </details>
      </div>
      <div class="body" data-k="matchMenu" hidden>
        <div class="lbl">Kaç talep eşleştirilsin?</div>
        <p class="msg" data-k="mmInfo"></p>
        <div class="row"><button class="b n" data-n="10">10 talep</button><button class="b n" data-n="20">20 talep</button></div>
        <div class="row"><button class="b n" data-n="30">30 talep</button><button class="b n" data-n="50">50 talep</button></div>
        <button class="big out" data-n="0"><span>∞</span><div>Tümünü eşleştir<small>Bütün talepler; uzun sürebilir, kaldığı yerden sürer</small></div></button>
        <p class="hint">Sıradaki talepler önce veritabanında, bulunamazsa Koha'da aranır. Hiçbir şey değiştirilmez; sonuçlar "3 Onayla ve bağla"da.</p>
        <button class="b" data-k="mmBack">← Geri</button>
      </div>
      <div class="body" data-k="settings" hidden>
        <div class="lbl">Maskot</div>
        <div class="sw mas" data-k="mascots"></div>
        <div class="lbl">Görünüm</div>
        <div class="sw m" data-k="modes"></div>
        <div class="lbl">Renk</div>
        <div class="sw" data-k="swatches"></div>
        <div class="sec">
          <div class="lbl">İş bitince (başka sekmedeyken)</div>
          <label class="set"><input type="checkbox" data-k="titleFlash"><span>Sekme başlığında göster<small>"✅ Moto Moto: iş bitti" yanıp söner</small></span></label>
          <label class="set"><input type="checkbox" data-k="sound"><span>Kısa ses çal</span></label>
          <label class="set"><input type="checkbox" data-k="desktop"><span>Masaüstü bildirimi<small data-k="perm" class="perm"></small></span></label>
        </div>
        <div class="sec">
          <div class="lbl">Yerel katalog</div>
          <p class="perm" data-k="locInfo"></p>
        </div>
        <div class="sec">
          <div class="lbl">Raporlar</div>
          <label class="set"><input type="checkbox" data-k="autoReport"><span>İşlemlerden sonra Excel indir<small>Liste alınınca, eşleştirme ve bağlama bitince. Kapalıyken de kayıtlar tutulur; "Durum raporu" ve "Listeyi indir" her zaman indirir.</small></span></label>
        </div>
        <div class="sec">
          <div class="lbl">Diğer işlemler</div>
          <div class="row"><button class="b" data-k="trial">Deneme (5 sayfa)</button><button class="b" data-k="wipe">Okulun kaydını sil</button></div>
          <div class="row"><button class="b" data-k="exportData" title="Bu okulun tarayıcıdaki bütün kayıtlarını tek dosyaya indirir (sorun incelemek için gönderilir)" ${TEAM ? 'style="grid-column:1/-1"' : ''}>Okul verisini dışa aktar</button>${TEAM ? '' : '<button class="b" data-k="importData" title="Dışa aktarılmış okul verisini ayrı bir okul olarak ekler">Okul verisini içe aktar</button>'}</div>
          ${TEAM ? '' : '<input type="file" accept=".json,application/json" data-k="importFile" hidden>'}
          ${TEAM ? '' : '<div class="row"><button class="b" data-k="katDump" title="Bütün kataloğu (≈1,5 milyon kayıt) 5000\'lik sayfalarla yerel kopyaya alır; yaklaşık 1 saat, yalnız okur, kaldığı yerden sürer">Katalog dökümü al</button><button class="b" data-k="katExport" title="Yerel katalog kopyasını sıkıştırılmış dosyaya (.tsv.gz) yazar">Dökümü dosyaya yaz</button></div>'}
        </div>
        <button class="b main" data-k="back">Ayarları kapat</button>
      </div>
    </div>`;
    ui = { host, pct: null };
    for (const el of root.querySelectorAll('[data-k]')) ui[el.dataset.k] = el;
    ui.ws.onchange = () => {
      useWorkspace(ui.ws.value || null);
      say(ws ? `Okul: ${wsLabel()}` : 'Okul seçilmedi.');
      refresh();
      updateStats(true);
    };
    ui.report.onclick = () => exclusive(statusReport);
    // Ayarlar
    const showSettings = (on) => {
      ui.settings.hidden = !on;
      ui.matchMenu.hidden = true;
      ui.main.hidden = on;
      ui.gear.classList.toggle('on', on);
      ui.sub.textContent = on ? 'Ayarlar' : 'Eşleştir · onayla · bağla';
      if (on) drawSettings();
    };
    const drawSettings = () => {
      ui.swatches.replaceChildren(...Object.entries(THEMES).map(([k, t]) => {
        const b = document.createElement('button');
        b.innerHTML = `<i style="background:${t[1]}"></i>${t[0]}`;
        b.classList.toggle('on', setting('theme') === k);
        b.onclick = () => { setSetting('theme', k); reTheme(); drawSettings(); };
        return b;
      }));
      ui.mascots.replaceChildren(...Object.entries(MASCOTS).map(([k, m]) => {
        const b = document.createElement('button');
        b.innerHTML = `<svg viewBox="0 0 64 64" width="22" height="22" aria-hidden="true">${m[2]}</svg>${m[0]}`;
        b.classList.toggle('on', setting('mascot') === k);
        b.onclick = () => { setSetting('mascot', k); renderMascot(); waveHello(); drawSettings(); };
        return b;
      }));
      ui.modes.replaceChildren(...Object.entries(MODES).map(([k, t]) => {
        const b = document.createElement('button');
        b.textContent = (k === 'acik' ? '☀︎ ' : k === 'koyu' ? '☾ ' : '◐ ') + t;
        b.title = k === 'sistem' ? "Mac'in açık/koyu ayarını izler" : '';
        b.classList.toggle('on', setting('mode') === k);
        b.onclick = () => { setSetting('mode', k); reTheme(); drawSettings(); };
        return b;
      }));
      for (const k of ['autoReport', 'sound', 'titleFlash', 'desktop']) ui[k].checked = !!setting(k);
      (async () => {
        try {
          const d = await locOpen();
          const m = await locReq(d.transaction('info').objectStore('info').get('meta'));
          ui.locInfo.textContent = !m ? 'Henüz yüklenmedi: ilk eşleştirmede bu bilgisayara bir kez yüklenir (birkaç dakika). Sonra eşleştirme sunucuya sormadan yapılır.'
            : !m.complete ? `Yükleme yarıda: ${m.loaded} / ${m.total} kayıt. Eşleştir'e basınca kaldığı yerden sürer.`
              : `${m.total} kayıt (döküm) · en yeni kayıt ${String(m.maxCreated).slice(0, 16).replace('T', ' ')} · son güncelleme ${m.syncAt ? new Date(m.syncAt).toLocaleString('tr-TR') : 'yok'}. Eşleştirme bu bilgisayarda yapılıyor.`;
        } catch { ui.locInfo.textContent = 'Okunamadı.'; }
      })();
      const p = window.Notification ? Notification.permission : 'yok';
      ui.perm.textContent = p === 'granted' ? 'Tarayıcı izni var' : p === 'denied' ? 'Tarayıcı izni kapalı: adres çubuğundaki site ayarlarından açın' : p === 'yok' ? 'Bu tarayıcı desteklemiyor' : 'İşaretleyince tarayıcı izin ister';
    };
    ui.gear.onclick = () => showSettings(ui.settings.hidden);
    ui.mini.addEventListener('click', waveHello);
    ui.back.onclick = () => showSettings(false);
    for (const k of ['autoReport', 'sound', 'titleFlash']) ui[k].onchange = () => setSetting(k, ui[k].checked);
    ui.desktop.onchange = async () => {
      if (ui.desktop.checked && window.Notification && Notification.permission === 'default') {
        await Notification.requestPermission();
      }
      setSetting('desktop', ui.desktop.checked && window.Notification?.permission === 'granted');
      drawSettings();
    };
    ui.sound.addEventListener('change', () => { if (ui.sound.checked) chime(true); });
    applyTheme(host);
    renderMascot();
    ui.sync.onclick = () => exclusive(syncAndRecheck);
    ui.recheck.onclick = () => exclusive(async () => { const t = await recheckMissing(); if (t) say(t); else say('Yeniden bakılacak bulunamayan talep yok.'); });
    ui.trial.onclick = () => run(5);
    ui.all.onclick = () => run(0);
    ui.system.onclick = () => runSystem();
    // "2 Eşleştir" menüsü: 10/20/30/50 ya da tümü; "← Geri" ana görünüme döner.
    const showMatchMenu = async (on) => {
      ui.matchMenu.hidden = !on;
      ui.main.hidden = on;
      ui.sub.textContent = on ? 'Eşleştir' : 'Eşleştir · onayla · bağla';
      if (!on) return;
      ui.mmInfo.textContent = 'Sayılıyor…';
      try {
        const rows = await readStore('rows', 'getAll');
        const ms = await readStore('meta', 'getAll', matchRange());
        const doneIds = new Set(ms.map((m) => String(m[0])));
        const fresh = rows.filter((r) => !doneIds.has(String(r[0]))).length;
        const koha = ms.filter(kohaPending).length;
        ui.mmInfo.textContent = fresh || koha
          ? `Henüz aranmamış: ${fresh} talep${koha ? ` · Koha'ya bakılacak: ${koha}` : ''}`
          : 'Bu okulun bütün talepleri eşleştirildi. "3 Onayla ve bağla"ya geçin.';
      } catch { ui.mmInfo.textContent = ''; }
    };
    // N talep: önce hiç aranmamışlardan N tanesi (veritabanı + Koha birlikte); hepsi arandıysa Koha'sı bekleyenlerden N tanesi.
    const matchSome = (n) => exclusive(async () => {
      const ms = await readStore('meta', 'getAll', matchRange());
      const doneIds = new Set(ms.map((m) => String(m[0])));
      const fresh = (await readStore('rows', 'getAll')).filter((r) => !doneIds.has(String(r[0]))).length;
      if (fresh) return match(n, 'both');
      if (ms.some(kohaPending)) return match(n, 'koha');
      if (!TEAM && ms.some((m) => m[3] === 'Bulunamadı')) return external(n);
      return match(n);
    });
    ui.mmBack.onclick = () => showMatchMenu(false);
    for (const b of ui.matchMenu.querySelectorAll('[data-n]')) {
      b.onclick = () => {
        const n = Number(b.dataset.n);
        showMatchMenu(false);
        if (n) matchSome(n); else matchAll();
      };
    }
    ui.match.onclick = () => showMatchMenu(true);
    // "Tümünü eşleştir": önce bütün talepler veritabanında (hızlı, sonuçlar hemen onay ekranında),
    // ardından bulunamayanlar kendiliğinden Koha'da aranır.
    const matchAll = () => exclusive(async () => {
      await match(0);
      if (stopFlag || /Durdu|Oturum|Önce/.test(ui.msg.textContent)) return;
      const waiting = (await readStore('meta', 'getAll', matchRange())).filter(kohaPending).length;
      if (waiting) {
        say(`Veritabanı bitti, sonuçlar onay ekranında. Şimdi ${waiting} talep Koha'da aranıyor…`);
        await sleep(1500);
        await match(0, 'koha');
        if (stopFlag || /Durdu|Oturum|Önce/.test(ui.msg.textContent)) return;
      }
      // Üçüncü aşama: hiçbir yerde bulunamayanlar Millî Kütüphane ve Kitapyurdu'nda (ekip sürümünde yok).
      if (TEAM) return;
      const seen = new Set((await readStore('meta', 'getAll', extRange())).filter((d) => d.kaynak || (d.v || 1) >= EXT_RULES).map((d) => String(d.id)));
      const left = (await readStore('meta', 'getAll', matchRange())).filter((m) => m[3] === 'Bulunamadı' && !kohaPending(m) && !seen.has(String(m[0]))).length;
      if (!left) return;
      const kohaMsg = ui.msg.textContent;
      say(`${waiting ? kohaMsg + ' ' : ''}Şimdi ${left} talep Millî Kütüphane ve Kitapyurdu'nda aranıyor…`);
      await sleep(1500);
      await external();
    });
    ui.rescan.onclick = () => exclusive(() => match(0, 'rescan'));
    ui.koha30.onclick = () => exclusive(() => match(30, 'koha'));
    ui.kohaAll.onclick = () => exclusive(() => match(0, 'koha'));
    if (ui.ext) ui.ext.onclick = () => exclusive(() => external());
    ui.bind.onclick = review;
    ui.stop.onclick = () => { stopFlag = true; say('Duraklatılıyor…'); };
    ui.again.onclick = secondPass;
    ui.save.onclick = () => exclusive(async () => { const st = await getState(); if (st) await exportXlsx(st, true); });
    ui.wipe.onclick = () => exclusive(async () => {
      if (!confirm(`"${wsLabel()}" okulunun tarayıcıdaki kayıtları (eşleştirme sonuçları dahil) silinsin mi? Diğer okullar ve indirdiğiniz dosyalar etkilenmez.`)) return;
      const name = ws;
      await clearAll();
      const r = registry();
      delete r[name];
      saveRegistry(r);
      useWorkspace(null);
      indexedDB.deleteDatabase(name);
      say('Bu okulun kayıtları silindi.');
      refresh();
    });
    ui.exportData.onclick = () => { showSettings(false); exclusive(exportData); };
    if (ui.katDump) {
      ui.katDump.onclick = () => { showSettings(false); catalogDump(); };
      ui.katExport.onclick = () => { showSettings(false); catalogExport(); };
    }
    if (ui.importData) {
      ui.importData.onclick = () => { if (!running) ui.importFile.click(); };
      ui.importFile.onchange = async () => {
        const f = ui.importFile.files?.[0];
        ui.importFile.value = '';
        if (f) { showSettings(false); await importData(f); }
      };
    }
    ui.min.onclick = () => { showSettings(false); setOpen(false); };
    ui.pill.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true); } };
    draggable(ui.pill, () => setOpen(true));
    draggable(ui.head);
    document.body.appendChild(host);
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(POS_KEY)); } catch { /* ilk açılış */ }
    // Varsayılan yer sol alt: tablodaki işlem düğmelerini kapatmaz.
    place(saved?.[0] ?? 16, saved?.[1] ?? 16);
    new ResizeObserver(() => place(ui.x, ui.y)).observe(host);
    window.addEventListener('resize', () => place(ui.x, ui.y));
    adoptLegacy().catch(() => {}).then(refresh);
    setInterval(refresh, 2000);
    window.addEventListener('beforeunload', (e) => { if (running) e.preventDefault(); });
  }

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
