// MEB MARC21 XML üretimi. Saf işlevler: sayfaya yazmaz, ağ çağrısı yapmaz.
// Talimat: MARC21 XML Kataloglama Talimatı (v7 set güncellemesi).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MotoMarc = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GENRES = {
    Roman: { lit: '1', bio: ' ', content: '    ' },
    Hikaye: { lit: 'j', bio: ' ', content: '    ' },
    Şiir: { lit: 'p', bio: ' ', content: '    ' },
    Tiyatro: { lit: 'd', bio: ' ', content: '    ' },
    Deneme: { lit: 'e', bio: ' ', content: '    ' },
    Biyografi: { lit: '0', bio: 'b', content: '    ' },
    Otobiyografi: { lit: '0', bio: 'a', content: '    ' },
    Anı: { lit: '0', bio: 'a', content: '    ' },
    Günlük: { lit: '0', bio: 'a', content: '    ' },
    Mektup: { lit: 'i', bio: ' ', content: '    ' },
    'Ders Kitabı': { lit: '0', bio: ' ', content: '    ' },
    'Yardımcı Kitap': { lit: '0', bio: ' ', content: '    ' },
    'Soru Bankası': { lit: '0', bio: ' ', content: '    ' },
    'Test Kitabı': { lit: '0', bio: ' ', content: '    ' },
    'Referans Kitabı': { lit: '0', bio: ' ', content: '    ' },
    Sözlük: { lit: '0', bio: ' ', content: 'd   ' },
    Ansiklopedi: { lit: '0', bio: ' ', content: 'e   ' },
    Araştırma: { lit: '0', bio: ' ', content: '    ' },
    'Bilimsel Yayın': { lit: '0', bio: ' ', content: '    ' },
    'Akademik Yayın': { lit: '0', bio: ' ', content: '    ' },
    Tez: { lit: '0', bio: ' ', content: 'm   ' },
    Atlas: { lit: '0', bio: ' ', content: '    ' },
    Harita: { lit: '0', bio: ' ', content: '    ' },
    'Resimli Kitap': { lit: 'j', bio: ' ', content: '    ' },
    'Çizgi Roman': { lit: 'c', bio: ' ', content: '    ' },
    'Grafik Roman': { lit: 'c', bio: ' ', content: '    ' },
    Diğer: { lit: '0', bio: ' ', content: '    ' },
  };

  const DIRECT_NAMES = [
    'mehmet rauf', 'yunus emre', 'recaizade mahmut ekrem', 'sami pasazade sezai',
    'samipasazade sezai', 'namik kemal', 'omer seyfettin', 'tevfik fikret',
    'ahmet mithat', 'ahmet mithat efendi', 'muallim naci', 'sinasi', 'ziya pasa',
    'cenap sahabettin',
  ];

  function foldWords(v) {
    return String(v || '').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/\p{M}/gu, '');
  }
  function squeeze(v) {
    return foldWords(v).replace(/[^a-z0-9]+/g, '');
  }
  function fold(v) {
    return squeeze(v);
  }

  function levenshtein(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return -1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let best = cur[0];
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (cur[j] < best) best = cur[j];
      }
      if (best > limit) return -1;
      prev = cur;
    }
    return prev[b.length] <= limit ? prev[b.length] : -1;
  }

  function titlesMatch(a, b) {
    const x = squeeze(a);
    const y = squeeze(b);
    if (!x || !y) return false;
    if (x.length < 4 || y.length < 4) return x === y;
    if (x === y) return true;
    const short = x.length < y.length ? x : y;
    const long = x.length < y.length ? y : x;
    if (short.length / long.length >= 0.72 && long.includes(short)) return true;
    const limit = Math.max(1, Math.round(Math.min(x.length, y.length) * 0.12));
    const dist = levenshtein(x, y, limit);
    return dist >= 0;
  }

  const PUB_STOP = new Set(['yayinlari', 'yayinevi', 'yayincilik', 'yayinlar', 'yayin', 'yay', 'kitaplari', 'kitaplar', 'kitap', 'kitapevi', 'cocuk', 'genc', 'kultur']);
  const PUB_GLUED = ['kitaplari', 'kitapevi', 'kitap', 'yayinlari', 'yayinevi', 'yayincilik', 'yayinlar'];
  function pubWords(v) {
    return foldWords(v).split(/[^a-z0-9]+/).filter(Boolean)
      .map((w) => {
        const g = PUB_GLUED.find((x) => w.length >= x.length + 2 && w.endsWith(x));
        return g ? w.slice(0, -g.length) : w;
      })
      .filter((w) => w && !PUB_STOP.has(w));
  }
  function pubsMatch(a, b) {
    const x = pubWords(a);
    const y = pubWords(b);
    if (!x.length || !y.length) return false;
    const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
    if (shorter.length === 1 && shorter[0].length < 4) return longer.length === 1 && longer[0] === shorter[0];
    return shorter.every((w) => longer.includes(w));
  }

  function authorTokens(name) {
    return foldWords(name).split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  }
  function authorsMatch(a, b) {
    const x = authorTokens(a);
    const y = authorTokens(b);
    if (!x.length || !y.length) return false;
    const ys = new Set(y);
    return x.some((w) => ys.has(w));
  }

  function isbnDigits(v) {
    return String(v || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  }
  function isbn13check(body12) {
    const sum = [...body12].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0);
    return String((10 - (sum % 10)) % 10);
  }
  function parseIsbn(raw) {
    const d = isbnDigits(raw);
    if (!d) return { valid: false, reason: 'boş' };
    if (/^869/.test(d)) return { valid: false, reason: 'barkod' };
    if (d === '9111111111113' || /^9+$/.test(d) || /^0+$/.test(d)) return { valid: false, reason: 'yer tutucu' };
    if (/^97[89]\d{10}$/.test(d)) {
      const ok = [...d].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0) % 10 === 0;
      return ok ? { valid: true, i13: d } : { valid: false, reason: 'kontrol' };
    }
    if (/^\d{9}[\dX]$/.test(d)) {
      const ok = [...d].reduce((a, c, i) => a + (c === 'X' ? 10 : Number(c)) * (10 - i), 0) % 11 === 0;
      if (!ok) return { valid: false, reason: 'kontrol' };
      const body = '978' + d.slice(0, 9);
      return { valid: true, i13: body + isbn13check(body), i10: d };
    }
    return { valid: false, reason: 'biçim' };
  }

  function isbnYearIssue(i13, year) {
    if (!i13 || !year) return '';
    if (i13.startsWith('978605') && year < 2007) return '978-605 ön eki 2007 öncesi bir yılla geldi';
    if (i13.startsWith('978625') && year < 2019) return '978-625 ön eki 2019 öncesi bir yılla geldi';
    if (year < 2007) return '13 haneli ISBN 2007 öncesi bir yılda';
    return '';
  }

  function editionNumber(v) {
    const s = String(v ?? '').trim();
    if (!s || /^0+$/.test(s) || /herhangi|bilinmiyor|belirtilmemiş|yok|—|-/i.test(s)) return null;
    const m = s.match(/\d+/);
    if (!m || Number(m[0]) <= 0) return null;
    return Number(m[0]);
  }

  function yearNumber(v) {
    const m = String(v ?? '').match(/\d{4}/);
    if (!m) return null;
    const n = Number(m[0]);
    if (n < 1400 || n > 2100) return null;
    return n;
  }

  function volumeOf(title) {
    const s = String(title || '');
    const m = s.match(/(?:cilt|vol\.?)\s*(\d+)\b/i) || s.match(/\b(\d+)\s*\.\s*cilt\b/i);
    return m ? String(Number(m[1])) : '';
  }

  function cleanText(v) {
    return String(v ?? '').replace(/\s+/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  }

  function pick(obj, keys) {
    for (const k of keys) {
      if (obj && obj[k] != null && String(obj[k]).trim() !== '') return obj[k];
    }
    return '';
  }

  function normalizeRequest(item) {
    const title = cleanText(pick(item, ['baslik', 'Baslik', 'eserAdi', 'EserAdi', 'title']));
    const author = cleanText(pick(item, ['yazarAdi', 'YazarAdi', 'yazar', 'Yazar', 'author']));
    const publisher = cleanText(pick(item, ['yayinevi', 'Yayinevi', 'publisher']));
    const isbnRaw = cleanText(pick(item, ['isbn', 'Isbn', 'ISBN']));
    const year = yearNumber(pick(item, ['basimYili', 'BasimYili', 'yil', 'Yil']));
    const edition = editionNumber(pick(item, ['basimSayisi', 'BasimSayisi', 'baski', 'Baski']));
    const id = String(pick(item, ['id', 'Id', 'talepId']) || '');
    const isbn = parseIsbn(isbnRaw);
    return { id, title, author, publisher, isbnRaw, isbn, year, edition, volume: volumeOf(title) };
  }

  function roleOf(v) {
    const f = fold(v);
    if (!f) return 'yazar';
    if (/cevir|translator/.test(f)) return 'çeviren';
    if (/resim|illustrat|gorsel/.test(f)) return 'resimleyen';
    if (/editor/.test(f)) return 'editör';
    if (/hazirla/.test(f)) return 'hazırlayan';
    if (/derle|compiled/.test(f)) return 'derleyen';
    if (/sadeles/.test(f)) return 'sadeleştiren';
    if (/yazar|author/.test(f)) return 'yazar';
    return '';
  }

  function decodeXml(s) {
    return String(s || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/&amp;/g, '&');
  }

  function stripPunct(s) {
    return cleanText(decodeXml(s)).replace(/\s*[/:;,]+$/g, '').replace(/\s+\.$/g, '').trim();
  }

  function parseMarcXml(xml) {
    if (!xml || typeof xml !== 'string' || !/<record\b/i.test(xml)) return null;
    const fields = [];
    const re = /<(controlfield|datafield)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = re.exec(xml))) {
      const attrs = m[2];
      const tag = (attrs.match(/\btag="([^"]+)"/i) || [])[1] || '';
      if (m[1].toLowerCase() === 'controlfield') {
        fields.push({ tag, value: decodeXml(m[3]).trim() });
        continue;
      }
      const subs = [];
      const sr = /<subfield\b[^>]*\bcode="([^"]+)"[^>]*>([\s\S]*?)<\/subfield>/gi;
      let sm;
      while ((sm = sr.exec(m[3]))) subs.push([sm[1], stripPunct(sm[2])]);
      fields.push({ tag, subs });
    }
    const sub = (tag, code) => fields.find((f) => f.tag === tag)?.subs?.find((s) => s[0] === code)?.[1] || '';
    const all = (tag) => fields.filter((f) => f.tag === tag);
    const authors = [];
    for (const tag of ['100', '110', '700', '710']) {
      for (const f of all(tag)) {
        const name = (f.subs.find((s) => s[0] === 'a') || [])[1] || '';
        const role = roleOf((f.subs.find((s) => s[0] === 'e') || [])[1] || (tag.startsWith('1') ? 'yazar' : ''));
        if (name && role) authors.push({ name: name.replace(/,\s*$/, ''), role });
      }
    }
    const isbnFields = all('020');
    let isbn = '';
    let setIsbn = false;
    for (const f of isbnFields) {
      const a = (f.subs.find((s) => s[0] === 'a') || [])[1] || '';
      const q = fold((f.subs.find((s) => s[0] === 'q') || [])[1] || '');
      const parsed = parseIsbn(a);
      if (!parsed.valid) continue;
      if (/takim|set/.test(q)) {
        if (!isbn) { isbn = parsed.i13; setIsbn = true; }
        continue;
      }
      isbn = parsed.i13;
      setIsbn = false;
      break;
    }
    const subjects = [];
    for (const f of all('650')) {
      const term = (f.subs.find((s) => s[0] === 'a') || [])[1] || '';
      if (term) subjects.push({ term, kind: '650' });
    }
    for (const f of all('653')) {
      for (const s of f.subs) if (s[0] === 'a' && s[1]) subjects.push({ term: s[1], kind: '653' });
    }
    const seriesName = sub('490', 'a') || sub('830', 'a');
    const seriesNo = sub('490', 'v') || sub('830', 'v');
    const ctrl = (tag) => fields.find((f) => f.tag === tag && f.value)?.value || '';
    const y008 = ctrl('008').slice(7, 11);
    const lang008 = ctrl('008').slice(35, 38).trim();
    const pagesRaw = sub('300', 'a');
    const pages = (pagesRaw.match(/\d+/) || [])[0] || '';
    const illustrated = /resim/i.test(sub('300', 'b') + pagesRaw);
    return {
      from: 'koha',
      title: sub('245', 'a'),
      subtitle: sub('245', 'b'),
      authors,
      isbn,
      setIsbn,
      publisher: sub('264', 'b') || sub('260', 'b'),
      place: sub('264', 'a') || sub('260', 'a'),
      year: yearNumber(sub('264', 'c') || sub('260', 'c') || (/^\d{4}$/.test(y008) ? y008 : '')),
      edition: editionNumber(sub('250', 'a')),
      pages: pages ? Number(pages) : null,
      illustrated,
      subjects,
      series: seriesName ? { name: seriesName, number: (seriesNo.match(/\d+/) || [])[0] || '' } : null,
      originalTitle: sub('240', 'a'),
      originalLang: (all('041').flatMap((f) => f.subs).find((s) => s[0] === 'h') || [])[1] || '',
      language: (all('041').flatMap((f) => f.subs).find((s) => s[0] === 'a') || [])[1] || lang008 || '',
      dewey: (sub('082', 'a') || '').replace(/[^\d.]/g, '').replace(/\.$/, ''),
      summary: sub('520', 'a'),
      contents: all('505').map((f) => (f.subs.find((s) => s[0] === 'a') || [])[1] || '').filter(Boolean),
      genre: GENRES[(sub('655', 'a') || '').trim()] ? sub('655', 'a').trim() : '',
    };
  }

  function sourceFromKoha(item) {
    const parsed = parseMarcXml(pick(item, ['marcXml', 'marcxml', 'MarcXml', 'marcXML'])) || {};
    const authors = parsed.authors?.length
      ? parsed.authors
      : cleanText(item.yazarOzeti || item.yazarAdi || '').split(/\s*;\s*/).filter(Boolean).map((name) => ({ name, role: 'yazar' }));
    return {
      from: 'koha',
      title: parsed.title || cleanText(item.baslik || ''),
      subtitle: parsed.subtitle || cleanText(item.altBaslik || ''),
      authors,
      isbn: parsed.isbn || (parseIsbn(item.isbn).valid ? parseIsbn(item.isbn).i13 : ''),
      setIsbn: !!parsed.setIsbn,
      publisher: parsed.publisher || cleanText(item.yayinevi || ''),
      place: parsed.place || '',
      year: parsed.year || yearNumber(item.basimYili),
      edition: parsed.edition || editionNumber(item.basimSayisi),
      pages: parsed.pages || null,
      illustrated: !!parsed.illustrated,
      subjects: parsed.subjects || [],
      series: parsed.series || null,
      originalTitle: parsed.originalTitle || '',
      originalLang: langCode(parsed.originalLang || ''),
      language: langCode(parsed.language || item.dil || ''),
      dewey: parsed.dewey || '',
      summary: parsed.summary || '',
      contents: parsed.contents || [],
      genre: parsed.genre || '',
    };
  }

  function langCode(v) {
    const f = fold(v);
    const map = {
      tur: 'tur', tr: 'tur', turkish: 'tur', turkce: 'tur',
      eng: 'eng', en: 'eng', english: 'eng', ingilizce: 'eng',
      fre: 'fre', fr: 'fre', french: 'fre', fransizca: 'fre',
      ger: 'ger', de: 'ger', deu: 'ger', german: 'ger', almanca: 'ger',
      rus: 'rus', ru: 'rus', russian: 'rus', rusca: 'rus',
      ara: 'ara', ar: 'ara', arabic: 'ara', arapca: 'ara',
      spa: 'spa', es: 'spa', spanish: 'spa', ispanyolca: 'spa',
      ita: 'ita', it: 'ita', italian: 'ita', italyanca: 'ita',
      per: 'per', fa: 'per', farsça: 'per', farsca: 'per',
    };
    if (map[f]) return map[f];
    if (/^[a-z]{3}$/.test(f)) return f;
    return '';
  }

  function sourceFromGoogle(volume) {
    const v = volume?.volumeInfo || volume || {};
    const ids = v.industryIdentifiers || [];
    const raw = ids.map((x) => x.identifier).find((x) => parseIsbn(x).valid) || '';
    const parsed = parseIsbn(raw);
    return {
      from: 'google',
      title: cleanText(v.title || ''),
      subtitle: cleanText(v.subtitle || ''),
      authors: (v.authors || []).map((name) => ({ name: cleanText(name), role: 'yazar' })),
      isbn: parsed.valid ? parsed.i13 : '',
      setIsbn: false,
      publisher: cleanText(v.publisher || ''),
      place: '',
      year: yearNumber(v.publishedDate),
      edition: null,
      pages: Number(v.pageCount) || null,
      illustrated: false,
      subjects: (v.categories || []).map((term) => ({ term: cleanText(term), kind: '653' })),
      series: null,
      originalTitle: '',
      originalLang: '',
      language: langCode(v.language || ''),
      dewey: '',
      summary: cleanText(String(v.description || '').replace(/<[^>]+>/g, ' ')),
      contents: [],
      genre: '',
    };
  }

  function sourceFromOpenLibrary(doc) {
    const raw = (doc.isbn || []).find((x) => parseIsbn(x).valid) || '';
    const parsed = parseIsbn(raw);
    const ddc = Array.isArray(doc.ddc) ? doc.ddc[0] : doc.ddc;
    return {
      from: 'openlibrary',
      title: cleanText(doc.title || ''),
      subtitle: cleanText(doc.subtitle || ''),
      authors: (doc.author_name || []).map((name) => ({ name: cleanText(name), role: 'yazar' })),
      isbn: parsed.valid ? parsed.i13 : '',
      setIsbn: false,
      publisher: cleanText((doc.publisher || [])[0] || ''),
      place: '',
      year: yearNumber((doc.publish_year || [])[0] || doc.first_publish_year),
      edition: null,
      pages: Number(doc.number_of_pages) || null,
      illustrated: false,
      subjects: (doc.subject || []).slice(0, 8).map((term) => ({ term: cleanText(term), kind: '653' })),
      series: null,
      originalTitle: '',
      originalLang: '',
      language: langCode((doc.language || [])[0] || ''),
      dewey: cleanText(ddc || '').replace(/[^\d.]/g, '').replace(/\.$/, ''),
      summary: '',
      contents: [],
      genre: '',
    };
  }

  function blankSource(from) {
    return {
      from, title: '', subtitle: '', authors: [], isbn: '', setIsbn: false,
      publisher: '', place: '', year: null, edition: null, pages: null, illustrated: false,
      subjects: [], series: null, originalTitle: '', originalLang: '', language: '',
      dewey: '', summary: '', contents: [], genre: '',
    };
  }

  function decodeHtml(s) {
    return String(s || '')
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
  }
  function stripTags(s) {
    return cleanText(decodeHtml(String(s || '').replace(/<[^>]+>/g, ' ')));
  }

  const PUBLISHER_SITES = [
    { word: 'timas', url: (q) => `https://timas.com.tr/arama?q=${encodeURIComponent(q)}` },
    { word: 'beyan', url: (q) => `https://www.beyanyayinlari.com/search?p=Products&q=${encodeURIComponent(q)}` },
  ];
  function publisherQuery(name, q) {
    const words = foldWords(name).split(/[^a-z0-9]+/).filter(Boolean);
    const hit = PUBLISHER_SITES.find((s) => words.includes(s.word));
    return hit && q ? hit.url(q) : '';
  }

  function parsePublisherPage(html, publisherName) {
    const out = [];
    const seen = new Set();
    const push = (title, author, publisher) => {
      const cleanTitle = stripTags(title).replace(/\s*[/:]\s*$/, '');
      if (!cleanTitle || seen.has(fold(cleanTitle))) return;
      seen.add(fold(cleanTitle));
      const src = blankSource('yayinevi');
      src.title = cleanTitle;
      src.publisher = stripTags(publisher || publisherName || '');
      const who = stripTags(author);
      if (who) src.authors = [{ name: who, role: 'yazar' }];
      out.push(src);
    };
    const page = String(html || '');
    for (const m of page.matchAll(/(?:class|data-toggle)="product-title"[^>]*>([^<]+)<[\s\S]{0,500}?class="product-item__author"[^>]*>([^<]*)</gi)) {
      push(m[1], m[2], publisherName);
    }
    for (const m of page.matchAll(/class="name"\s*>\s*<a[^>]*>([^<]+)<\/a>[\s\S]{0,400}?class="publisher"[^>]*>\s*(?:<a[^>]*>)?([^<]+)/gi)) {
      push(m[1], '', m[2]);
    }
    return out.slice(0, 5);
  }

  function parseTokat(html) {
    const chunks = String(html || '').split('<td class="result_headers">Materyal Türü:').slice(1);
    return chunks.map((chunk) => {
      const field = (label) => {
        const m = chunk.match(new RegExp(`class="result_headers">${label}:</td><td>([\\s\\S]*?)</td>`));
        return m ? stripTags(m[1]) : '';
      };
      const src = blankSource('tokat');
      src.title = field('Başlık').split('/')[0].replace(/\s+$/, '');
      const author = field('Yazar').replace(/[.,\s]+$/, '');
      if (author) src.authors = [{ name: author, role: 'yazar' }];
      const isbn = parseIsbn(field('ISBN'));
      if (isbn.valid) src.isbn = isbn.i13;
      src.year = yearNumber(field('Yayın Yılı'));
      src.edition = editionNumber(field('Bası'));
      src.language = langCode(field('Dil'));
      const subject = field('Konu');
      if (subject) src.subjects = [{ term: subject.split(' ').slice(0, 8).join(' '), kind: '653' }];
      return src.title ? src : null;
    }).filter(Boolean).slice(0, 5);
  }

  function parseKasif(payload) {
    const rows = Array.isArray(payload?.d) ? payload.d : (Array.isArray(payload) ? payload : []);
    return rows.map((row) => {
      const src = blankSource('milli');
      src.title = cleanText(row.ArananKelime || '').replace(/\s*[/:]\s*$/, '');
      src.authors = (row.YazLstEach || [])
        .map((y) => ({ name: cleanText(y.yazaradi || y.yazaradiHL || ''), role: 'yazar' }))
        .filter((a) => a.name);
      const placeRaw = cleanText(row.YayinYeri || '');
      const split = placeRaw.match(/^([^:]{2,60})\s*:\s*(.+)$/);
      if (split) {
        src.place = cleanText(split[1]);
        src.publisher = cleanText(split[2].replace(/,?\s*\d{4}.*$/, '').replace(/,\s*$/, ''));
        src.year = yearNumber(row.YayinTarihi) || yearNumber(split[2]);
      } else {
        src.place = placeRaw;
        src.year = yearNumber(row.YayinTarihi);
      }
      src.pages = Number(String(row.SayfaAraligi || '').replace(/\D/g, '')) || null;
      const isbn = parseIsbn(row.ISBN || row.Isbn || '');
      if (isbn.valid) src.isbn = isbn.i13;
      return src.title ? src : null;
    }).filter(Boolean).slice(0, 5);
  }

  function parseMilliList(html) {
    const out = [];
    for (const m of String(html || '').matchAll(/<tr>\s*<td class="text-center">\d+<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td[\s\S]*?<\/td>\s*<td>([\s\S]*?)<\/td>[\s\S]*?href="(\/tr\/books\/catalog\/details\/\d+[^"]*)"/g)) {
      const title = stripTags(m[1]).replace(/\s*[/:]\s*$/, '');
      if (!title) continue;
      out.push({ title, author: stripTags(m[2]), path: m[3] });
    }
    return out.slice(0, 5);
  }

  function sourceFromMilliDetail(html) {
    const fields = {};
    for (const m of String(html || '').matchAll(/<th>\s*([^<]+?)\s*<\/th>\s*<td>([\s\S]*?)<\/td>/g)) {
      fields[stripTags(m[1])] = stripTags(m[2]);
    }
    const src = blankSource('milli');
    src.title = (fields['Eser Adı'] || '').replace(/\s*[/:]\s*$/, '');
    if (fields['Yazar Adı']) src.authors = [{ name: fields['Yazar Adı'], role: 'yazar' }];
    src.year = yearNumber(fields['Yayın Tarihi']);
    src.publisher = fields['Yayınevi'] || fields['Yayınlayan'] || '';
    src.place = (fields['Yayın Yeri'] || fields['İstinsah Yeri'] || '').replace(/:\s*$/, '');
    const isbn = parseIsbn(fields.ISBN || fields['ISBN/ISSN'] || '');
    if (isbn.valid) src.isbn = isbn.i13;
    const pages = Number(String(fields['Sayfa Sayısı'] || '').replace(/\D/g, ''));
    if (pages > 0 && pages < 5000) src.pages = pages;
    return src.title ? src : null;
  }

  function createdCsv(rows) {
    const head = ['sıra', 'ISBN', 'eser adı'];
    const body = [head, ...(rows || [])].map((r) => r.map(csvCell).join(';')).join('\r\n');
    return `\uFEFF${body}\r\n`;
  }

  function sourceAuthorsText(src) {
    return (src.authors || []).filter((a) => a.role === 'yazar').map((a) => a.name).join('; ');
  }

  function scoreSource(req, src) {
    const titleOk = titlesMatch(req.title, src.title) || titlesMatch(req.title, `${src.title || ''} ${src.subtitle || ''}`);
    const isbnSame = !!(req.isbn?.valid && src.isbn && req.isbn.i13 === src.isbn);
    const authorSame = authorsMatch(req.author, sourceAuthorsText(src));
    const pubSame = pubsMatch(req.publisher, src.publisher);
    const yearSame = !!(req.year && src.year && req.year === src.year);
    const adopted = !titleOk && isbnSame && (authorSame || pubSame);
    const hits = [];
    if (titleOk) hits.push('ad');
    if (authorSame) hits.push('yazar');
    if (isbnSame) hits.push('isbn');
    if (pubSame) hits.push('yayınevi');
    if (yearSame) hits.push('yıl');
    const ok = !!src.title && ((titleOk && hits.length >= 3) || (adopted && hits.length >= 2 && (authorSame || pubSame)));
    // adopted already implies isbn + author or publisher. hits then has isbn and one more: length >= 2.
    // Require a third agreement when the title itself did not match: isbn + author + publisher, or isbn + one of them + year.
    const adoptedOk = adopted && hits.length >= 3;
    const fromRank = { yayinevi: 12, koha: 11, milli: 9, tokat: 8, google: 3, openlibrary: 1 };
    const rank = (fromRank[src.from] || 0) + hits.length + (src.dewey ? 2 : 0) + (src.pages ? 1 : 0);
    return { ok: (titleOk && hits.length >= 3) || adoptedOk, hits, titleOk, isbnSame, authorSame, pubSame, yearSame, adopted, rank };
  }

  function heading(name) {
    const clean = cleanText(name).replace(/,\s*$/, '');
    if (!clean) return null;
    if (clean.includes(',')) return { text: clean, direct: false };
    if (DIRECT_NAMES.includes(foldWords(clean).replace(/[^a-z0-9]+/g, ' ').trim())) return { text: clean, direct: true };
    const parts = clean.split(' ');
    if (parts.length === 1) return { text: clean, direct: true };
    const sur = parts.pop();
    return { text: `${sur}, ${parts.join(' ')}`, direct: false };
  }

  function naturalName(head) {
    if (!head) return '';
    if (head.direct || !head.text.includes(',')) return head.text;
    const [sur, rest] = head.text.split(',');
    return `${rest.trim()} ${sur.trim()}`.replace(/\s+/g, ' ');
  }

  function trUpper(s) {
    // Türkçe büyük harf. Latin "i" örnekteki gibi I olur (DIC); ı da I olur. İ, Ç, Ğ, Ö, Ş, Ü korunur.
    let out = '';
    for (const ch of String(s || '')) {
      if (ch === 'i' || ch === 'ı') out += 'I';
      else out += ch.toLocaleUpperCase('tr-TR');
    }
    return out;
  }

  function cutterOf(head, title) {
    let word = '';
    if (head) word = head.direct ? head.text.split(/\s+/)[0] : head.text.split(',')[0];
    else word = cleanText(title).replace(/^(bir|ve|ile|için|the|a|an)\s+/i, '').split(/\s+/)[0] || '';
    return trUpper(word).replace(/[^A-ZÇĞİÖŞÜ0-9]/g, '').slice(0, 3);
  }

  function capToken(w) {
    if (/^[IVXLC]+$/.test(w) || /^\d/.test(w)) return w;
    const lower = w.slice(1).toLocaleLowerCase('tr-TR');
    return w.charAt(0).toLocaleUpperCase('tr-TR') + lower;
  }
  function capWords(s) {
    return cleanText(s).replace(/\.$/, '').split(/\s+/).filter(Boolean).map(capToken).join(' ');
  }

  function genreFromText(text) {
    const f = foldWords(text);
    const rules = [
      [/\bsozluk\b/, 'Sözlük'],
      [/\bansiklopedi\b/, 'Ansiklopedi'],
      [/\batlas\b/, 'Atlas'],
      [/\bharita\b/, 'Harita'],
      [/\bcizgi roman\b|\bgrafik roman\b/, 'Çizgi Roman'],
      [/\bsoru bankasi\b/, 'Soru Bankası'],
      [/\btest kitabi\b|\bdeneme sinavi\b/, 'Test Kitabı'],
      [/\byardimci kitap\b/, 'Yardımcı Kitap'],
      [/\bders kitabi\b/, 'Ders Kitabı'],
      [/\btez\b/, 'Tez'],
      [/\bsiir\b/, 'Şiir'],
      [/\btiyatro\b|\boyun\b/, 'Tiyatro'],
      [/\bdeneme\b/, 'Deneme'],
      [/\botobiyografi\b/, 'Otobiyografi'],
      [/\bgunluk\b/, 'Günlük'],
      [/\bani\b|\banilar\b|\bhatira\b/, 'Anı'],
      [/\bmektup\b/, 'Mektup'],
      [/\bbiyografi\b/, 'Biyografi'],
      [/\bmasal\b|\bfabl\b|\bhikaye\b|\boyku\b/, 'Hikaye'],
      [/\bresimli\b/, 'Resimli Kitap'],
      [/\broman\b|\bkurgusal\b|\bfiction\b/, 'Roman'],
      [/\breferans\b|\bilmihal\b|\bmeal\b/, 'Referans Kitabı'],
      [/\barastirma\b|\binceleme\b/, 'Araştırma'],
    ];
    for (const [re, name] of rules) if (re.test(f)) return name;
    return '';
  }

  function inferGenre(src, req) {
    if (src.genre && GENRES[src.genre]) return { genre: src.genre, guessed: false };
    const blob = [src.title, src.subtitle, req.title, ...(src.subjects || []).map((s) => s.term)].join(' ');
    const g = genreFromText(blob);
    return { genre: g || 'Diğer', guessed: true };
  }

  function remapDewey(dewey, { language, originalLang, translated }) {
    if (!dewey) return { dewey: '', note: '' };
    const turkishLit = originalLang === 'tur' || (!originalLang && language === 'tur' && !translated);
    if (!turkishLit) return { dewey, note: '' };
    let next = dewey;
    if (/^811(\.|$)/.test(dewey)) next = '894.3513';
    else if (/^812(\.|$)/.test(dewey)) next = '894.3523';
    else if (/^814(\.|$)/.test(dewey)) next = '894.354';
    else if (/^81[0-8](\.|$)/.test(dewey)) next = '894.3533';
    if (next !== dewey) return { dewey: next, note: `Dewey: ${dewey} → ${next} (Türk edebiyatı; 81x kullanılmaz)` };
    return { dewey, note: '' };
  }

  function deweyFor(genre, lang) {
    const table = {
      Şiir: { tur: '894.3513' },
      Tiyatro: { tur: '894.3523' },
      Roman: { tur: '894.3533', eng: '823', fre: '843', ger: '833', rus: '891.73' },
      Hikaye: { tur: '894.3533', eng: '823', fre: '843', ger: '833', rus: '891.73' },
      'Resimli Kitap': { tur: '894.3533' },
      Deneme: { tur: '894.354' },
      Mektup: { tur: '894.358' },
      Biyografi: { any: '920' },
      Otobiyografi: { any: '920' },
      Anı: { any: '920' },
      Günlük: { any: '920' },
      Sözlük: { any: '413' },
      Ansiklopedi: { any: '030' },
      Atlas: { any: '912' },
      Harita: { any: '912' },
      'Çizgi Roman': { any: '741.5' },
      'Grafik Roman': { any: '741.5' },
      'Referans Kitabı': { any: '200' },
      Araştırma: { any: '001' },
      'Ders Kitabı': { any: '371.32' },
      'Yardımcı Kitap': { any: '371.32' },
      'Soru Bankası': { any: '371.32' },
      'Test Kitabı': { any: '371.32' },
      Tez: { any: '378.242' },
      Diğer: { any: '000' },
    };
    const row = table[genre];
    if (!row) return '';
    if (lang && row[lang]) return row[lang];
    return row.any || '';
  }

  const STRONG_DEWEY = new Set(['Şiir', 'Tiyatro', 'Roman', 'Hikaye', 'Resimli Kitap', 'Deneme', 'Mektup', 'Biyografi', 'Otobiyografi', 'Anı', 'Günlük', 'Sözlük', 'Ansiklopedi', 'Atlas', 'Harita', 'Çizgi Roman', 'Grafik Roman']);

  function genreFromDewey(dewey) {
    if (/^811|^821|^831|^841|^894\.351/.test(dewey)) return 'Şiir';
    if (/^812|^822|^832|^842|^894\.352/.test(dewey)) return 'Tiyatro';
    if (/^814|^824|^834|^844|^894\.354/.test(dewey)) return 'Deneme';
    if (/^813|^823|^833|^843|^894\.353|^891\.73/.test(dewey)) return 'Roman';
    if (/^398\.2/.test(dewey)) return 'Hikaye';
    if (/^920/.test(dewey)) return 'Biyografi';
    return '';
  }

  function subjectPlan(subjects) {
    const dropGenre = (term) => /^(turk |ingiliz |fransiz |alman |rus |cocuk )?(roman|romani|romanlar|hikaye|hikayeler|oyku|oykuler|siir|siirler|deneme|denemeler|ani|anilar|biyografi|otobiyografi|tiyatro|atlas|harita|sozluk|ansiklopedi|tez|destan|gunluk|mektup|mektuplar|masal|masallar)$/.test(foldWords(term).replace(/[^a-z0-9]+/g, ' ').trim());
    const audience = /cocuk edebiyati|turk edebiyati|çocuk edebiyatı|türk edebiyatı/i;
    const controlled = [];
    const keywords = [];
    for (const s of subjects || []) {
      let term = cleanText(s.term).replace(/\s*--\s*çocuk kitapları/gi, '').replace(/\s*--\s*gençlik edebiyatı/gi, '').trim();
      if (!term) continue;
      if (dropGenre(term)) continue;
      if (audience.test(foldWords(term))) {
        keywords.push(capWords(term));
        continue;
      }
      if (s.kind === '650') controlled.push(capWords(term));
      else keywords.push(capWords(term));
    }
    const uniq = (list) => [...new Set(list.map((x) => fold(x)))].map((k) => list.find((x) => fold(x) === k)).filter(Boolean);
    const c650 = uniq(controlled).slice(0, 6);
    const c650keys = new Set(c650.map(fold));
    const c653 = uniq(keywords).filter((k) => !c650keys.has(fold(k))).slice(0, 6);
    return { controlled: c650, keywords: c653 };
  }

  function looksTurkish(s) {
    return /[çğıöşüÇĞİÖŞÜ]/.test(s) || /\b(ve|bir|ile|için|olan|bu|da)\b/i.test(s);
  }

  function isbd(text, mark) {
    const t = cleanText(text).replace(/[/:;,\s]+$/g, '');
    if (!t) return '';
    if (mark === '.' && /[.?!]$/.test(t)) return t;
    return t + mark;
  }

  function stamp(now) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const g = (t) => parts.find((p) => p.type === t).value;
    return `${g('year')}${g('month')}${g('day')}${g('hour')}${g('minute')}${g('second')}.0`;
  }

  function build008({ date, year, audience, content, literary, bio, lang }) {
    const y = year ? String(year).padStart(4, '0').slice(0, 4) : 'uuuu';
    const s = [
      date,
      's',
      y,
      '    ',
      'tu ',
      '    ',
      audience === 'j' ? 'j' : ' ',
      ' ',
      (content || '    ').padEnd(4, ' ').slice(0, 4),
      ' ',
      '0', '0', '0',
      ' ',
      literary || ' ',
      bio || ' ',
      (lang || 'tur').padEnd(3, ' ').slice(0, 3),
      ' ',
      'd',
    ].join('');
    if (s.length !== 40) throw new Error('008 uzunluğu ' + s.length);
    return s;
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderXml(rec) {
    const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<record xmlns="http://www.loc.gov/MARC21/slim">', `  <leader>${rec.leader}</leader>`];
    const controls = rec.controls.slice().sort((a, b) => a.tag.localeCompare(b.tag));
    for (const f of controls) lines.push(`  <controlfield tag="${f.tag}">${esc(f.value)}</controlfield>`);
    rec.data.forEach((f, i) => { f.i = i; });
    const data = rec.data.slice().sort((a, b) => a.tag.localeCompare(b.tag) || a.i - b.i);
    for (const f of data) {
      lines.push(`  <datafield tag="${f.tag}" ind1="${f.ind1}" ind2="${f.ind2}">`);
      for (const [code, value] of f.subs) lines.push(`    <subfield code="${code}">${esc(value)}</subfield>`);
      lines.push('  </datafield>');
    }
    lines.push('</record>', '');
    return lines.join('\n');
  }

  function fieldsOf(xml) {
    const out = [];
    const re = /<(controlfield|datafield) tag="([^"]+)"([^>]*)>([\s\S]*?)<\/\1>/g;
    let m;
    while ((m = re.exec(xml))) {
      const subs = [];
      const sr = /<subfield code="([^"]+)">([^<]*)<\/subfield>/g;
      let sm;
      while ((sm = sr.exec(m[4]))) subs.push([sm[1], sm[2]]);
      out.push({ kind: m[1], tag: m[2], attrs: m[3], value: m[1] === 'controlfield' ? m[4] : '', subs });
    }
    return out;
  }

  function lintXml(xml) {
    const errors = [];
    if (!String(xml || '').startsWith('<?xml version="1.0" encoding="UTF-8"?>')) errors.push('XML bildirimi yok');
    if ((xml.match(/<record\b/g) || []).length !== 1) errors.push('tek kayıt yok');
    const leader = (xml.match(/<leader>([^<]*)<\/leader>/) || [])[1] || '';
    if (leader.length !== 24) errors.push('lider 24 karakter değil');
    const fields = fieldsOf(xml);
    const tags = fields.map((f) => f.tag);
    if (tags.join() !== tags.slice().sort().join()) errors.push('alan sırası bozuk');
    const c008 = fields.find((f) => f.tag === '008');
    if (!c008 || c008.value.length !== 40) errors.push('008 tam 40 karakter değil');
    if (fields.some((f) => f.tag === '500' || f.tag === '044')) errors.push('500 veya 044 var');
    const f082 = fields.find((f) => f.tag === '082');
    if (!f082 || !f082.subs.some((s) => s[0] === 'a' && s[1]) || !f082.subs.some((s) => s[0] === '2' && s[1] === '23')) errors.push('082 eksik');
    const f655 = fields.filter((f) => f.tag === '655');
    if (f655.length !== 1 || !GENRES[f655[0].subs.find((s) => s[0] === 'a')?.[1] || '']) errors.push('655 geçersiz');
    if (f655[0] && f655[0].subs.some((s) => s[0] !== 'a')) errors.push('655 yalnız $a olmalı');
    const f942 = fields.find((f) => f.tag === '942');
    if (!f942 || f942.subs.some((s) => s[0] === 'b') || !f942.subs.some((s) => s[0] === 'c' && s[1] === 'BK')) errors.push('942');
    const f090 = fields.find((f) => f.tag === '090');
    if (!f090 || f090.subs.some((s) => s[0] !== 'a')) errors.push('090');
    const f020 = fields.find((f) => f.tag === '020');
    if (f020) {
      const a = f020.subs.find((s) => s[0] === 'a')?.[1] || '';
      if (!/^\d{13}$/.test(a) || !parseIsbn(a).valid) errors.push('020');
    }
    const has100 = fields.some((f) => f.tag === '100');
    const f245 = fields.find((f) => f.tag === '245');
    const ind1 = (f245?.attrs.match(/ind1="([01])"/) || [])[1];
    if (!f245 || (ind1 === '1') !== has100) errors.push('245 göstergesi');
    const f250 = fields.find((f) => f.tag === '250');
    if (f250 && !/^\d+\. basım$/.test(f250.subs.find((s) => s[0] === 'a')?.[1] || '')) errors.push('250');
    const f001 = fields.find((f) => f.tag === '001');
    if (!f001 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(f001.value)) errors.push('001');
    return errors;
  }

  function emptyResult(req, status, warnings) {
    return {
      status, xml: '', file: '', fingerprint: '', warnings, corrections: [],
      title: req.title || '', isbn: '', year: req.year || '', edition: req.edition || '', volume: req.volume || '',
    };
  }

  function fingerprintOf(b) {
    return [squeeze(b.title.replace(/\s*[-–:]\s*cilt\s*\d+\s*$/i, '')), b.isbn || '', b.edition || '', b.year || '', b.volume || ''].join('|');
  }

  function fileName(n, title) {
    const map = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'c', Ğ: 'g', İ: 'i', Ö: 'o', Ş: 's', Ü: 'u' };
    let s = String(title || '').replace(/[çğıöşüÇĞİÖŞÜ]/g, (ch) => map[ch]);
    s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    s = s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    return `${String(n).padStart(3, '0')}_${s || 'kitap'}.xml`;
  }

  function schoolSlug(label) {
    return fileName(1, label || 'liste').replace(/^\d+_/, '').replace(/\.xml$/, '') || 'liste';
  }

  function assess(request, candidates, options = {}) {
    const req = request && request.title !== undefined && request.isbn ? request : normalizeRequest(request || {});
    const now = options.now instanceof Date ? options.now : new Date();
    const asgari = !!options.asgari;
    if (!req.title) return emptyResult(req, 'doğrulanamadı', ['Başlık yok']);

    const ranked = (candidates || [])
      .filter((c) => c && c.title)
      .map((c) => ({ c, score: scoreSource(req, c) }))
      .filter((x) => x.score.ok)
      .sort((a, b) => b.score.rank - a.score.rank);

    const warnings = [];
    const corrections = [];
    let base = null;
    let asgariKayit = false;
    if (ranked.length) base = ranked[0].c;
    else if (asgari && req.title && req.publisher) {
      asgariKayit = true;
      base = {
        from: 'talep', title: req.title, subtitle: '', authors: req.author ? [{ name: req.author, role: 'yazar' }] : [],
        isbn: '', setIsbn: false, publisher: req.publisher, place: '', year: req.year, edition: req.edition,
        pages: null, illustrated: false, subjects: [], series: null, originalTitle: '', originalLang: '',
        language: 'tur', dewey: '', summary: '', contents: [], genre: '',
      };
      warnings.push('asgari kayıt');
    } else {
      return emptyResult(req, 'doğrulanamadı', ['En az üç temel alan tutmadı']);
    }

    const fills = ranked.slice(1).map((x) => x.c).filter((c) => titlesMatch(c.title, base.title));
    const take = (key) => {
      if (base[key]) return base[key];
      return fills.find((c) => c[key])?.[key] || base[key];
    };

    let title = cleanText(base.title);
    if (req.title && !titlesMatch(req.title, title) && ranked[0]) {
      corrections.push(`başlık: ${req.title} → ${title}`);
    } else if (req.title && squeeze(req.title) !== squeeze(title)) {
      corrections.push(`başlık: ${req.title} → ${title}`);
    }
    const subtitle = cleanText(take('subtitle') || '');
    const authors = (base.authors && base.authors.length ? base.authors : (req.author ? [{ name: req.author, role: 'yazar' }] : []))
      .map((a) => ({ name: cleanText(a.name), role: roleOf(a.role) || 'yazar' }))
      .filter((a) => a.name && a.role);
    if (!base.authors?.length && req.author) warnings.push('Yazar yalnız talepte var');
    if (!authors.some((a) => a.role === 'yazar') && req.author) warnings.push('Yazar doğrulanamadı');

    const translators = authors.filter((a) => a.role === 'çeviren');
    const language = langCode(take('language') || '') || 'tur';
    const originalLang = langCode(take('originalLang') || '');
    const originalTitle = cleanText(take('originalTitle') || '');
    const translated = translators.length > 0 || (!!originalLang && originalLang !== language);

    let isbn = '';
    let setIsbn = !!base.setIsbn;
    if (ranked.length) {
      const srcIsbn = base.isbn && parseIsbn(base.isbn).valid ? parseIsbn(base.isbn).i13 : '';
      const reqIsbn = req.isbn?.valid ? req.isbn.i13 : '';
      if (req.isbnRaw && !req.isbn.valid) warnings.push(`Talepteki ISBN kullanılmadı (${req.isbn.reason})`);
      if (reqIsbn && srcIsbn && reqIsbn !== srcIsbn) {
        isbn = srcIsbn;
        corrections.push(`ISBN: ${req.isbnRaw || reqIsbn} → ${srcIsbn}`);
        warnings.push('Talepteki ISBN kaynakla aynı kitaba ait değil');
      } else if (reqIsbn && srcIsbn && reqIsbn === srcIsbn) {
        isbn = reqIsbn;
        if (req.isbn.i10) corrections.push(`ISBN-10 ${req.isbn.i10} → ${reqIsbn}`);
      } else if (srcIsbn) {
        isbn = srcIsbn;
      } else if (reqIsbn) warnings.push('Talepteki ISBN kaynakta doğrulanamadı; 020 yazılmadı');
      setIsbn = !!(base.setIsbn && isbn && isbn === srcIsbn);
    } else if (req.isbn?.valid) {
      isbn = req.isbn.i13;
      if (req.isbn.i10) corrections.push(`ISBN-10 ${req.isbn.i10} → ${isbn}`);
      warnings.push('ISBN talepteki numaradan alındı; kaynakta doğrulanmadı');
    } else if (req.isbnRaw) warnings.push(`Talepteki ISBN kullanılmadı (${req.isbn.reason})`);

    const yearPick = (() => {
      const srcYear = yearNumber(base.year) || fills.map((c) => yearNumber(c.year)).find(Boolean) || null;
      const issue = isbnYearIssue(isbn, req.year);
      if (req.year && issue && srcYear && !isbnYearIssue(isbn, srcYear)) {
        return { year: srcYear, correction: `yıl: ${req.year} → ${srcYear} (ISBN ile uyumsuzdu)` };
      }
      if (req.year) {
        return { year: req.year, warning: srcYear && srcYear !== req.year ? `Kaynak yılı ${srcYear}; talepteki ${req.year} kullanıldı` : (issue ? `${issue}; talepteki yıl korundu` : '') };
      }
      if (srcYear) return { year: srcYear, warning: 'Yıl talepte yoktu; kaynaktaki yıl kullanıldı' };
      return { year: null, warning: 'Yıl yok' };
    })();
    if (yearPick.correction) corrections.push(yearPick.correction);
    if (yearPick.warning) warnings.push(yearPick.warning);
    const year = yearPick.year;

    const srcEdition = editionNumber(base.edition);
    const edition = req.edition || srcEdition || null;
    if (req.edition && srcEdition && req.edition !== srcEdition) warnings.push(`Kaynak baskısı ${srcEdition}; talepteki ${req.edition}. basım kullanıldı`);
    else if (!req.edition && srcEdition) warnings.push('Baskı talepte yoktu; kaynaktaki baskı kullanıldı');

    let publisher = cleanText(base.publisher || req.publisher || '');
    if (req.publisher && publisher && squeeze(req.publisher) !== squeeze(publisher)) corrections.push(`yayınevi: ${req.publisher} → ${publisher}`);
    if (!publisher) return emptyResult(req, 'doğrulanamadı', ['Yayınevi yok']);
    const place = cleanText(take('place') || '') || '[Yayın yeri belirtilmemiş]';

    const pages = Number(take('pages')) || null;
    const safePages = pages && pages > 0 && pages < 5000 ? pages : null;
    const illustrated = !!(base.illustrated || fills.some((c) => c.illustrated) || authors.some((a) => a.role === 'resimleyen'));

    const guessedGenre = inferGenre(base, req);
    let genre = guessedGenre.genre;
    const litLang = originalLang || (!translated ? language : '');
    const rawDewey = cleanText(base.dewey || fills.find((c) => c.dewey)?.dewey || '').replace(/[^\d.]/g, '').replace(/\.$/, '');
    let dewey = '';
    let deweyNote = '';
    if (rawDewey) {
      const mapped = remapDewey(rawDewey, { language, originalLang, translated });
      dewey = mapped.dewey;
      deweyNote = mapped.note;
    } else if (STRONG_DEWEY.has(genre)) {
      dewey = deweyFor(genre, litLang);
      if (dewey) deweyNote = `Dewey kaynakta yok; türe göre atandı (${dewey})`;
    }
    if (guessedGenre.guessed) {
      const fromDewey = genreFromDewey(dewey);
      if (genre === 'Diğer' && fromDewey) {
        genre = fromDewey;
        warnings.push(`Alt tür Dewey numarasına göre seçildi: ${genre}`);
      } else if (genre === 'Diğer') warnings.push('Alt tür doğrulanamadı; Diğer yazıldı');
      else warnings.push(`Alt tür metinden seçildi: ${genre}`);
    }
    if (!dewey && asgariKayit) {
      dewey = deweyFor(genre, litLang) || '000';
      deweyNote = dewey === '000'
        ? 'Dewey 000 yer tutucu; içe aktarmadan önce düzeltin'
        : `Dewey kaynakta yok; asgari kayıtta türe göre atandı (${dewey})`;
    }
    if (!dewey) return emptyResult(req, 'doğrulanamadı', ['Dewey doğrulanamadı']);
    if (deweyNote) warnings.push(deweyNote);

    const primary = authors.find((a) => a.role === 'yazar');
    const head = primary ? heading(primary.name) : null;
    const cutter = cutterOf(head, title);
    if (!cutter) return emptyResult(req, 'doğrulanamadı', ['Yer numarası üretilemedi']);
    const call = [dewey, cutter, year || ''].filter(Boolean).join(' ');

    const volume = req.volume || volumeOf(title);
    let titleOut = title;
    if (volume && !/cilt\s*\d+/i.test(titleOut)) titleOut = `${titleOut} - Cilt ${volume}`;

    const plan = subjectPlan([...(base.subjects || []), ...fills.flatMap((c) => c.subjects || [])]);
    const summary = [base.summary, ...fills.map((c) => c.summary)].find((s) => s && looksTurkish(s) && s.length > 40 && s.length < 800) || '';
    const series = base.series || fills.find((c) => c.series)?.series || null;
    const contents = base.contents?.length ? base.contents : (fills.find((c) => c.contents?.length)?.contents || []);

    const audience = /\b(cocuk|genç|genc|resimli kitap)\b/i.test(foldWords([title, genre, ...plan.keywords].join(' '))) || genre === 'Resimli Kitap' ? 'j' : ' ';

    const gmeta = GENRES[genre];
    const created = stamp(now);
    const controls = [
      { tag: '001', value: (options.uuid || (globalThis.crypto?.randomUUID?.() || '00000000-0000-4000-8000-000000000000')) },
      { tag: '003', value: 'TR-MebKutuphane' },
      { tag: '005', value: created },
      { tag: '008', value: build008({
        date: created.slice(2, 8),
        year,
        audience,
        content: gmeta.content,
        literary: genre === 'Resimli Kitap' && audience !== 'j' ? '1' : gmeta.lit,
        bio: gmeta.bio,
        lang: language,
      }) },
    ];

    const data = [];
    const add = (tag, ind1, ind2, subs) => {
      const kept = subs.filter(([, v]) => v != null && String(v) !== '');
      if (kept.length) data.push({ tag, ind1, ind2, subs: kept });
    };

    if (isbn) add('020', ' ', ' ', [['a', isbn], ...(setIsbn ? [['q', 'takım']] : [])]);
    if (setIsbn) warnings.push('Ortak set ISBN kullanıldı; aktarımda mükerrer ISBN engeli çıkabilir');
    add('040', ' ', ' ', [['a', 'TR-MebKutuphane'], ['b', 'tur'], ['e', 'rda'], ['c', 'TR-MebKutuphane']]);
    if (translated && originalLang) add('041', '1', ' ', [['a', language], ['h', originalLang]]);
    else add('041', '0', ' ', [['a', language]]);
    if (translated && !originalLang) warnings.push('Çeviri görünüyor; özgün dil doğrulanamadı');
    add('082', '0', '4', [['a', dewey], ['2', '23']]);
    add('090', ' ', ' ', [['a', call]]);
    if (head) add('100', head.direct ? '0' : '1', ' ', [['a', head.text.replace(/,?\s*$/, '') + ','], ['e', 'yazar']]);
    if (originalTitle && translated) add('240', '1', '0', [['a', originalTitle]]);

    const statementPeople = [];
    const writers = authors.filter((a) => a.role === 'yazar');
    if (writers.length) statementPeople.push(writers.map((a) => naturalName(heading(a.name))).join(', '));
    for (const role of ['çeviren', 'resimleyen', 'hazırlayan', 'editör', 'derleyen', 'sadeleştiren']) {
      const group = authors.filter((a) => a.role === role);
      if (group.length) statementPeople.push(`${role} ${group.map((a) => naturalName(heading(a.name))).join(', ')}`);
    }
    const statement = statementPeople.join(' ; ');
    const aMark = subtitle ? ' :' : (statement ? ' /' : '.');
    const bMark = statement ? ' /' : '.';
    add('245', head ? '1' : '0', '0', [
      ['a', isbd(titleOut, aMark)],
      ['b', subtitle ? isbd(subtitle, bMark) : ''],
      ['c', statement ? isbd(statement, '.') : ''],
    ]);
    if (edition) add('250', ' ', ' ', [['a', `${edition}. basım`]]);
    const pubBits = publisher ? [['b', publisher.replace(/,\s*$/, '') + ',']] : [];
    const placeMark = publisher ? ' :' : ',';
    add('264', ' ', '1', [
      ['a', isbd(place, placeMark)],
      ...pubBits,
      ['c', year ? `${year}.` : '[Tarih belirtilmemiş].'],
    ]);
    if (safePages) {
      add('300', ' ', ' ', [
        ['a', illustrated ? `${safePages} s. :` : `${safePages} s.`],
        ...(illustrated ? [['b', 'resimli']] : []),
      ]);
    }
    add('336', ' ', ' ', [['a', 'metin'], ['b', 'txt'], ['2', 'rdacontent']]);
    add('337', ' ', ' ', [['a', 'işlenmemiş'], ['b', 'n'], ['2', 'rdamedia']]);
    add('338', ' ', ' ', [['a', 'cilt'], ['b', 'nc'], ['2', 'rdacarrier']]);
    if (series?.name && squeeze(series.name) !== squeeze(titleOut)) {
      const num = series.number && /^\d+$/.test(String(series.number)) ? String(series.number) : '';
      add('490', '1', ' ', num ? [['a', `${series.name} ;`], ['v', num]] : [['a', series.name]]);
      add('830', ' ', '0', num ? [['a', `${series.name} ;`], ['v', num]] : [['a', series.name]]);
    }
    if (contents.length) add('505', '0', ' ', [['a', contents.join(' -- ')]]);
    if (summary) add('520', ' ', ' ', [['a', summary]]);
    for (const term of plan.controlled) add('650', ' ', '4', [['a', term]]);
    if (plan.keywords.length) add('653', ' ', ' ', plan.keywords.map((term) => ['a', term]));
    add('655', ' ', '4', [['a', genre]]);
    for (const a of authors.filter((a) => a !== primary)) {
      const h = heading(a.name);
      if (!h) continue;
      add('700', h.direct ? '0' : '1', ' ', [['a', h.text.replace(/,?\s*$/, '') + ','], ['e', a.role]]);
    }
    add('942', ' ', ' ', [['c', 'BK']]);

    if (/seti\b|takımı\b|takimi\b/i.test(title) || (series && /set/i.test(series.name || ''))) {
      warnings.push('Setin diğer kitapları doğrulanamadı; yalnız bulunan kayıt üretildi');
    }

    const xml = renderXml({ leader: '00000nam a2200000 i 4500', controls, data });
    const problems = lintXml(xml);
    if (problems.length) return emptyResult(req, 'doğrulanamadı', [`Kayıt kural denetiminden geçmedi: ${problems.join(', ')}`]);

    const biblio = { title: titleOut, isbn, edition: edition || '', year: year || '', volume };
    return {
      status: 'oluşturuldu',
      xml,
      warnings: [...new Set(warnings.filter(Boolean))],
      corrections,
      title: titleOut,
      isbn,
      year: year || '',
      edition: edition || '',
      volume,
      fingerprint: fingerprintOf(biblio),
      publisher,
      asgari: asgariKayit,
    };
  }

  function catalogIsDuplicate(items, biblio) {
    return (items || []).some((item) => {
      const title = pick(item, ['baslik', 'Baslik']);
      if (!titlesMatch(title, biblio.title)) return false;
      const isbn = parseIsbn(pick(item, ['isbn', 'Isbn']));
      const year = yearNumber(pick(item, ['basimYili', 'BasimYili'])) || '';
      const edition = editionNumber(pick(item, ['basimSayisi', 'BasimSayisi'])) || '';
      const sameIsbn = biblio.isbn && isbn.valid && isbn.i13 === biblio.isbn;
      const sameYear = String(biblio.year || '') === String(year || '');
      const sameEd = String(biblio.edition || '') === String(edition || '');
      if (sameIsbn && sameYear && sameEd) return true;
      if (!biblio.isbn && !isbn.valid && sameYear && sameEd && pubsMatch(pick(item, ['yayinevi', 'Yayinevi']), biblio.publisher || '')) return true;
      return false;
    });
  }

  function catalogIsbnNote(items, biblio) {
    if (!biblio.isbn) return '';
    const hit = (items || []).find((item) => parseIsbn(pick(item, ['isbn', 'Isbn'])).i13 === biblio.isbn);
    if (!hit) return '';
    if (catalogIsDuplicate([hit], biblio)) return '';
    return 'Aynı ISBN katalogda başka bir kayıtta var; içe aktarma reddedilebilir';
  }

  function csvCell(v) {
    const s = String(v ?? '');
    if (/[;"\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }
  function csvDocument(rows) {
    const head = ['sıra', 'talep no', 'ISBN', 'başlık', 'durum', 'yapılan düzeltmeler', 'uyarılar'];
    const body = [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
    return `\uFEFF${body}\r\n`;
  }

  function crc32(bytes) {
    let c = ~0;
    for (const b of bytes) {
      c ^= b;
      for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  }

  function zipStore(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const v = new DataView(local.buffer);
      v.setUint32(0, 0x04034b50, true);
      v.setUint16(4, 20, true);
      v.setUint16(6, 0x0800, true);
      v.setUint16(8, 0, true);
      v.setUint16(10, 0, true);
      v.setUint16(12, 0, true);
      v.setUint32(14, crc, true);
      v.setUint32(18, data.length, true);
      v.setUint32(22, data.length, true);
      v.setUint16(26, name.length, true);
      v.setUint16(28, 0, true);
      local.set(name, 30);
      parts.push(local, data);
      const cen = new Uint8Array(46 + name.length);
      const cv = new DataView(cen.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);
      cen.set(name, 46);
      central.push(cen);
      offset += local.length + data.length;
    }
    let cenSize = 0;
    for (const cen of central) cenSize += cen.length;
    const eocd = new Uint8Array(22);
    const e = new DataView(eocd.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true);
    e.setUint16(10, files.length, true);
    e.setUint32(12, cenSize, true);
    e.setUint32(16, offset, true);
    const chunks = [...parts, ...central, eocd];
    const out = new Uint8Array(chunks.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of chunks) { out.set(p, o); o += p.length; }
    return out;
  }

  return {
    GENRES, fold, titlesMatch, pubsMatch, authorsMatch, parseIsbn, normalizeRequest,
    parseMarcXml, sourceFromKoha, sourceFromGoogle, sourceFromOpenLibrary,
    publisherQuery, parsePublisherPage, parseTokat, parseKasif, parseMilliList, sourceFromMilliDetail,
    assess, lintXml, fieldsOf, fileName, schoolSlug, fingerprintOf,
    catalogIsDuplicate, catalogIsbnNote, csvDocument, createdCsv, zipStore, crc32,
    build008, editionNumber, yearNumber,
  };
});
