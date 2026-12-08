const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./marc-kayit.js');

const NOW = new Date('2026-12-08T18:00:00Z');
const UUID = '11111111-1111-4111-8111-111111111111';

test('ISBN-10 13e çevrilir, barkod ve yer tutucu elenir', () => {
  const ok = M.parseIsbn('0-306-40615-2');
  assert.equal(ok.valid, true);
  assert.equal(ok.i13, '9780306406157');
  assert.equal(M.parseIsbn('9780306406157').valid, true);
  assert.equal(M.parseIsbn('9780306406156').valid, false);
  assert.equal(M.parseIsbn('8691234567890').reason, 'barkod');
  assert.equal(M.parseIsbn('9111111111113').reason, 'yer tutucu');
});

test('kısa yayınevi başka adın içine kaçmaz', () => {
  assert.equal(M.pubsMatch('Can', 'Çınar'), false);
  assert.equal(M.pubsMatch('Can', 'Can Yayınları'), true);
  assert.equal(M.pubsMatch('İş Bankası', 'İş Bankası Kültür Yayınları'), true);
  assert.equal(M.pubsMatch('Nar', 'Çınar'), false);
});

test('Dickens kaydı talepteki yıl ve baskıyı korur', () => {
  const marc = `
    <record xmlns="http://www.loc.gov/MARC21/slim">
      <datafield tag="020" ind1=" " ind2=" "><subfield code="a">9780306406157</subfield></datafield>
      <datafield tag="041" ind1="1" ind2=" "><subfield code="a">tur</subfield><subfield code="h">eng</subfield></datafield>
      <datafield tag="100" ind1="1" ind2=" "><subfield code="a">Dickens, Charles,</subfield><subfield code="e">yazar</subfield></datafield>
      <datafield tag="240" ind1="1" ind2="0"><subfield code="a">David Copperfield.</subfield></datafield>
      <datafield tag="245" ind1="1" ind2="0"><subfield code="a">David Copperfield /</subfield></datafield>
      <datafield tag="250" ind1=" " ind2=" "><subfield code="a">1. basım</subfield></datafield>
      <datafield tag="264" ind1=" " ind2="1"><subfield code="a">İstanbul :</subfield><subfield code="b">İş Bankası Kültür Yayınları,</subfield><subfield code="c">2015.</subfield></datafield>
      <datafield tag="300" ind1=" " ind2=" "><subfield code="a">232 s.</subfield></datafield>
      <datafield tag="082" ind1="0" ind2="4"><subfield code="a">823.8</subfield></datafield>
      <datafield tag="650" ind1=" " ind2="4"><subfield code="a">İngiltere</subfield></datafield>
      <datafield tag="650" ind1=" " ind2="4"><subfield code="a">Türk romanı</subfield></datafield>
      <datafield tag="700" ind1="1" ind2=" "><subfield code="a">Yılmaz, Ayşe,</subfield><subfield code="e">çeviren</subfield></datafield>
    </record>`;
  const src = M.sourceFromKoha({ marcXml: marc, baslik: 'David Copperfield' });
  const out = M.assess({
    id: '42', baslik: 'David Copperfield', yazarAdi: 'Charles Dickens',
    isbn: '978-0-306-40615-7', yayinevi: 'İş Bankası', basimYili: 2019, basimSayisi: '16. baskı',
  }, [src], { now: NOW, uuid: UUID });
  assert.equal(out.status, 'oluşturuldu');
  assert.deepEqual(M.lintXml(out.xml), []);
  assert.match(out.xml, /<subfield code="a">16\. basım<\/subfield>/);
  assert.match(out.xml, /<subfield code="c">2019\.<\/subfield>/);
  assert.match(out.xml, /<subfield code="a">823\.8<\/subfield>/);
  assert.match(out.xml, /<subfield code="a">823\.8 DIC 2019<\/subfield>/);
  assert.match(out.xml, /<datafield tag="100" ind1="1" ind2=" ">/);
  assert.match(out.xml, /<subfield code="a">Dickens, Charles,<\/subfield>/);
  assert.match(out.xml, /<subfield code="e">çeviren<\/subfield>/);
  assert.match(out.xml, /<datafield tag="245" ind1="1" ind2="0">/);
  assert.match(out.xml, /çeviren Ayşe Yılmaz/);
  assert.match(out.xml, /<datafield tag="240" ind1="1" ind2="0">/);
  assert.match(out.xml, /<subfield code="h">eng<\/subfield>/);
  assert.match(out.xml, /<subfield code="a">232 s\.<\/subfield>/);
  assert.match(out.xml, /<subfield code="a">İngiltere<\/subfield>/);
  assert.doesNotMatch(out.xml, /Türk romanı/);
  assert.doesNotMatch(out.xml, /tag="500"|tag="044"/);
  assert.match(out.xml, /<subfield code="a">Roman<\/subfield>/);
  assert.match(out.xml, /<subfield code="c">BK<\/subfield>/);
  const c008 = (out.xml.match(/<controlfield tag="008">([^<]*)<\/controlfield>/) || [])[1];
  assert.equal(c008.length, 40);
  assert.equal(c008.slice(0, 6), '261208');
  assert.equal(c008.slice(7, 11), '2019');
  assert.equal(c008.slice(35, 38), 'tur');
  assert.match(out.xml, /20261208210000\.0/);
  assert.ok(out.warnings.some((w) => w.includes('2019')));
  assert.equal(out.isbn, '9780306406157');
});

test('Türk edebiyatına 813 yazılmaz', () => {
  const out = M.assess({
    id: '7', baslik: 'İstanbul Hikayeleri', yazarAdi: 'Mustafa Kutlu',
    isbn: '', yayinevi: 'Dergah', basimYili: 2000, basimSayisi: 1,
  }, [{
    from: 'koha', title: 'İstanbul Hikayeleri', authors: [{ name: 'Mustafa Kutlu', role: 'yazar' }],
    isbn: '', publisher: 'Dergah Yayınları', year: 2000, edition: 1, language: 'tur', dewey: '813',
    subjects: [{ term: 'İstanbul', kind: '650' }],
  }], { now: NOW, uuid: UUID });
  assert.equal(out.status, 'oluşturuldu', out.warnings.join(' | '));
  assert.match(out.xml, /<subfield code="a">894\.3533<\/subfield>/);
  assert.match(out.xml, /894\.3533 KUT 2000/);
  assert.match(out.warnings.join(' '), /813 → 894\.3533/);
  assert.doesNotMatch(out.xml, /<datafield tag="020"/);
});

test('Ömer Seyfettin ters çevrilmez', () => {
  const out = M.assess({
    baslik: 'Kaşağı', yazarAdi: 'Ömer Seyfettin', yayinevi: 'YKY', basimYili: 2015, basimSayisi: 2,
  }, [{
    from: 'koha', title: 'Kaşağı', authors: [{ name: 'Ömer Seyfettin', role: 'yazar' }],
    publisher: 'Yapı Kredi Yayınları', year: 2015, edition: 2, language: 'tur', dewey: '894.3533',
  }], { now: NOW, uuid: UUID });
  assert.equal(out.status, 'oluşturuldu', out.warnings.join(' | '));
  assert.match(out.xml, /<datafield tag="100" ind1="0" ind2=" ">/);
  assert.match(out.xml, /<subfield code="a">Ömer Seyfettin,<\/subfield>/);
  assert.match(out.xml, /ÖME 2015/);
});

test('üç alan tutmuyorsa kayıt uydurulmaz', () => {
  const out = M.assess({
    baslik: 'Veba', yazarAdi: '', yayinevi: '', basimYili: '', isbn: '',
  }, [{ from: 'google', title: 'Bambaşka Kitap', authors: [], publisher: 'X', year: 2020 }], { now: NOW, uuid: UUID });
  assert.equal(out.status, 'doğrulanamadı');
  assert.equal(out.xml, '');
});

test('asgari kayıt yalnız istendiğinde ve uyarıyla üretilir', () => {
  const denied = M.assess({ baslik: 'Veba', yayinevi: 'Can', yazarAdi: 'Albert Camus' }, [], { now: NOW, uuid: UUID });
  assert.equal(denied.status, 'doğrulanamadı');
  const out = M.assess({ baslik: 'Veba', yayinevi: 'Can Yayınları', yazarAdi: 'Albert Camus', basimYili: 2018 }, [], { asgari: true, now: NOW, uuid: UUID });
  assert.equal(out.status, 'oluşturuldu', out.warnings.join(' | '));
  assert.ok(out.warnings.some((w) => w.includes('asgari kayıt')));
  assert.match(out.xml, /<subfield code="a">Camus, Albert,<\/subfield>/);
  assert.equal(M.fileName(7, out.title), '007_veba.xml');
});

test('dosya adı Türkçe karakteri ASCII yapar', () => {
  assert.equal(M.fileName(1, 'Şeker Portakalı'), '001_seker_portakali.xml');
});

test('katalogda aynı baskı tekrar sayılır, farklı yıl sayılmaz', () => {
  const biblio = { title: 'Veba', isbn: '9780306406157', year: 2019, edition: 16, publisher: 'Can' };
  assert.equal(M.catalogIsDuplicate([{ baslik: 'Veba', isbn: '9780306406157', basimYili: 2019, basimSayisi: 16 }], biblio), true);
  assert.equal(M.catalogIsDuplicate([{ baslik: 'Veba', isbn: '9780306406157', basimYili: 2015, basimSayisi: 1 }], biblio), false);
  assert.match(M.catalogIsbnNote([{ baslik: 'Veba', isbn: '9780306406157', basimYili: 2015, basimSayisi: 1 }], biblio), /reddedilebilir/);
});

test('rapor ve zip', () => {
  const csv = M.csvDocument([['1', '42', '9780306406157', 'Veba; yeni', 'oluşturuldu', 'yıl: 2015 → 2019', 'asgari kayıt']]);
  assert.ok(csv.charCodeAt(0) === 0xfeff);
  assert.match(csv, /"Veba; yeni"/);
  const zip = M.zipStore([{ name: '007_veba.xml', data: '<record>veba</record>' }]);
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
  const nameLen = zip[26] + (zip[27] << 8);
  const size = zip[18] + (zip[19] << 8) + (zip[20] << 16) + (zip[21] << 24);
  const payload = Buffer.from(zip.slice(30 + nameLen, 30 + nameLen + size)).toString('utf8');
  assert.equal(payload, '<record>veba</record>');
  const name = Buffer.from(zip.slice(30, 30 + nameLen)).toString('utf8');
  assert.equal(name, '007_veba.xml');
});

test('alanlar artan sırada ve tek kayıt', () => {
  const out = M.assess({
    baslik: 'Sözlük', yazarAdi: 'Ali Veli', yayinevi: 'TDK', basimYili: 2020,
  }, [{
    from: 'koha', title: 'Sözlük', authors: [{ name: 'Ali Veli', role: 'yazar' }],
    publisher: 'TDK', year: 2020, language: 'tur', genre: 'Sözlük', dewey: '413',
  }], { now: NOW, uuid: UUID });
  assert.equal(out.status, 'oluşturuldu', out.warnings.join(' | '));
  const tags = M.fieldsOf(out.xml).map((f) => f.tag);
  assert.deepEqual(tags, tags.slice().sort());
  assert.equal((out.xml.match(/<record\b/g) || []).length, 1);
  assert.match(out.xml, /<subfield code="a">Sözlük<\/subfield>/);
  const c008 = (out.xml.match(/<controlfield tag="008">([^<]*)<\/controlfield>/) || [])[1];
  assert.equal(c008[24], 'd');
});

test('TO-KAT, KAŞİF ve yayınevi sayfası kayda çevrilir', () => {
  const tokat = M.parseTokat(`
    <td class="result_headers">Materyal Türü:</td><td>Kitap</td></tr>
    <tr><td class="result_headers">Başlık:</td><td><a href="x">Raspberry Pi ile Linux</a>/ Özgür Koca</td></tr>
    <tr><td class="result_headers">Yazar:</td><td><a href="x">Koca, Özgür.</a></td></tr>
    <tr><td class="result_headers">ISBN:</td><td><a href="x">9786257811729</a></td></tr>
    <tr><td class="result_headers">Yayın Yılı:</td><td>2020</td></tr>
    <tr><td class="result_headers">Bası:</td><td>1. Baskı: Eylül 2020</td></tr>
    <tr><td class="result_headers">Dil:</td><td>Türkçe</td></tr>`);
  assert.equal(tokat.length, 1);
  assert.equal(tokat[0].from, 'tokat');
  assert.equal(tokat[0].title, 'Raspberry Pi ile Linux');
  assert.equal(tokat[0].isbn, '9786257811729');
  assert.equal(tokat[0].year, 2020);
  assert.equal(tokat[0].edition, 1);
  assert.equal(tokat[0].authors[0].name, 'Koca, Özgür');

  const kasif = M.parseKasif({ d: [{
    ArananKelime: 'Çalıkuşu /',
    YazLstEach: [{ yazaradi: 'Güntekin, Reşat Nuri' }],
    YayinYeri: 'İstanbul : İnkılap Kitabevi, 1939',
    YayinTarihi: '1939',
  }] });
  assert.equal(kasif[0].from, 'milli');
  assert.equal(kasif[0].title, 'Çalıkuşu');
  assert.equal(kasif[0].publisher, 'İnkılap Kitabevi');
  assert.equal(kasif[0].year, 1939);

  const pubs = M.parsePublisherPage(
    '<span class="product-title">Mülk ve Hukuk</span><div class="product-item__author">Mesut Kulan</div>',
    'Timaş Yayınları');
  assert.equal(pubs[0].title, 'Mülk ve Hukuk');
  assert.equal(pubs[0].authors[0].name, 'Mesut Kulan');
  assert.equal(pubs[0].from, 'yayinevi');
  assert.equal(M.publisherQuery('Beyan Yayınları', 'Safahat').includes('beyanyayinlari.com'), true);
  assert.equal(M.publisherQuery('Beyanname Yayınları', 'Safahat'), '');
  assert.equal(M.publisherQuery('Diyanet', 'Kuran'), '');
});

test('oluşan eser raporu yalnız ISBN ve eser adını tutar', () => {
  const csv = M.createdCsv([['1', '9786257811729', 'Raspberry Pi'], ['2', '', 'ISBN siz kitap']]);
  assert.match(csv, /sıra;ISBN;eser adı/);
  assert.match(csv, /1;9786257811729;Raspberry Pi/);
  assert.match(csv, /2;;ISBN siz kitap/);
  assert.equal(csv.includes('talep'), false);
});
