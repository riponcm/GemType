'use strict';
const assert = require('assert');
const { createClipboardKeeper } = require('../clipboardkeeper.js');

const fakeClipboard = (text) => ({ text, readText() { return this.text; }, writeText(t) { this.text = t; } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 1. the result stays available for slow apps, then the user's text returns
  let c = fakeClipboard('mine');
  let k = createClipboardKeeper(c, 60);
  k.paste('fixed', k.read());
  await sleep(20);
  assert.strictEqual(c.text, 'fixed');
  await sleep(80);
  assert.strictEqual(c.text, 'mine');

  // 2. something the user copied meanwhile is not overwritten
  k.paste('fixed', 'mine');
  c.writeText('copied since');
  await sleep(100);
  assert.strictEqual(c.text, 'copied since');

  // 3. a new fix before the restore still remembers the user's own text
  c = fakeClipboard('mine');
  k = createClipboardKeeper(c, 60);
  k.paste('fixed', k.read());
  assert.strictEqual(k.read(), 'mine');
  c.writeText('');                       // capture clears the clipboard
  await sleep(100);
  assert.strictEqual(c.text, '', 'the cancelled restore does not fire');

  // 4. Windows line endings do not hide our own text
  c = fakeClipboard('mine');
  k = createClipboardKeeper(c, 20);
  k.paste('a\nb', 'mine');
  c.text = 'a\r\nb';
  await sleep(50);
  assert.strictEqual(c.text, 'mine');

  // 5. keep() leaves the result for a manual paste
  c = fakeClipboard('mine');
  k = createClipboardKeeper(c, 20);
  k.paste('fixed', 'mine');
  k.keep();
  await sleep(50);
  assert.strictEqual(c.text, 'fixed');

  console.log('clipboardkeeper.test.js: all assertions passed');
})().catch((e) => { console.error('TEST FAILED:', e.message); process.exit(1); });
