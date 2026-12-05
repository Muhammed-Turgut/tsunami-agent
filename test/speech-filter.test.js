const test = require('node:test');
const assert = require('node:assert/strict');
const { splitSentences, toSpeech } = require('../src/main/speech-filter');

test('removes markdown formatting while preserving readable text', () => {
  assert.equal(
    toSpeech('## **Merhaba**\n- [Dokümana bak](https://example.com)'),
    'Merhaba. Dokümana bak',
  );
});

test('skips fenced code and replaces URLs and file paths', () => {
  assert.equal(
    toSpeech('Düzelttim: `src/main/main.js`\n```js\nalert(1)\n```\nhttps://example.com'),
    'Düzelttim: main.js. Kod bloğu atlandı. bağlantı',
  );
});

test('reads Turkish currency as lira', () => {
  assert.equal(toSpeech('Toplam 29₺.'), 'Toplam 29 lira.');
});

test('splits cleaned text into sentences and handles empty input', () => {
  assert.deepEqual(splitSentences('Birinci. **İkinci!**'), ['Birinci.', 'İkinci!']);
  assert.deepEqual(splitSentences('  '), []);
});
