// Kütüphane adı tutmazsa bağlama kararı verilmez. aktar.js içindeki saf fonksiyonları çalıştırır.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('./aktar.js', import.meta.url), 'utf8');
const fold = (v) => String(v || '').toLocaleLowerCase('tr')
  .replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

function grab(name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(name + ' bulunamadı');
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (!depth) return src.slice(start, i + 1);
    }
  }
  throw new Error(name + ' kapanmadı');
}

const fn = new Function('fold', `${grab('libraryOf')}\n${grab('sameLibrary')}\n${grab('liveLibraryOk')}\n${grab('plainTitle')}\n${grab('stemWord')}\n${grab('remainLabel')}\nreturn { libraryOf, sameLibrary, liveLibraryOk, plainTitle, stemWord, remainLabel };`);
const { libraryOf, sameLibrary, liveLibraryOk, plainTitle, stemWord, remainLabel } = fn(fold);

test('kütüphane adı ve kimliği okunur', () => {
  assert.deepEqual(libraryOf({ kutuphaneAdi: '  Atatürk İlkokulu  ', kutuphaneId: 42 }), { name: 'Atatürk İlkokulu', id: '42' });
  assert.deepEqual(libraryOf({ Kutuphane: { Ad: 'Merkez', Id: 'abc' } }), { name: 'Merkez', id: 'abc' });
  assert.deepEqual(libraryOf(null), { name: '', id: '' });
});

test('aynı okul yazım farkıyla tutar, başka okul tutmaz', () => {
  assert.equal(sameLibrary('Atatürk İlkokulu', '1', { kutuphaneAdi: 'ATATÜRK İLKOKULU', kutuphaneId: '1' }), true);
  assert.equal(sameLibrary('Atatürk İlkokulu', '1', { kutuphaneAdi: 'Cumhuriyet Ortaokulu', kutuphaneId: '2' }), false);
  assert.equal(sameLibrary('Atatürk İlkokulu', '1', { kutuphaneAdi: 'Atatürk İlkokulu', kutuphaneId: '9' }), false);
  assert.equal(sameLibrary('', '1', { kutuphaneAdi: 'Atatürk İlkokulu', kutuphaneId: '1' }), false);
  assert.equal(sameLibrary('Atatürk İlkokulu', '1', {}), false);
});

test('kesme işareti, soru ve ünlem karşılaştırmada düşer', () => {
  assert.equal(fold("Çınar Adana'da"), fold('Çınar Adanada'));
  assert.equal(fold('Ne?'), fold('Ne'));
  assert.equal(fold('Ne!'), fold('Ne'));
  assert.equal(plainTitle("Çınar Adana'da"), 'Çınar Adanada');
  assert.equal(plainTitle('Ne?'), 'Ne');
  assert.equal(plainTitle('Dur!'), 'Dur');
});

test('da/de eki arama köküne iner', () => {
  assert.equal(stemWord('Adanada'), 'Adana');
  assert.equal(stemWord("Adana'da"), 'Adana');
  assert.equal(stemWord('İstanbuldan'), 'İstanbul');
  assert.equal(stemWord('Ada'), '');
  assert.equal(stemWord('Çınar'), '');
});

test('uzun süre saat olarak yazılır', () => {
  assert.equal(remainLabel(35), '35 dk');
  assert.equal(remainLabel(90), '1 saat 30 dk');
  assert.equal(remainLabel(120), '2 saat');
});

test('sistem dilimi 5000 taleptir', () => {
  assert.match(src, /const SISTEM_BATCH = 5000/);
  assert.match(src, /const SISTEM_GROUP_MAX = SISTEM_BATCH/);
});

test('talep kaydı okul alanı döndürmezse grup doğrulaması geçerli kalır', () => {
  assert.equal(liveLibraryOk('Atatürk İlkokulu', '1', { talepDurumu: 1 }), true);
  assert.equal(liveLibraryOk('Atatürk İlkokulu', '1', { kutuphaneAdi: 'Başka Okul', kutuphaneId: '8' }), false);
  assert.equal(liveLibraryOk('Atatürk İlkokulu', '1', { kutuphaneId: '1' }), true);
  assert.equal(liveLibraryOk('Atatürk İlkokulu', '1', { kutuphaneId: '8' }), false);
  assert.equal(liveLibraryOk('', '1', { talepDurumu: 1 }), false);
});
