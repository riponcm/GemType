// Runs the real PowerShell helper (Windows only). Sends no keystrokes.
'use strict';
const assert = require('assert');
if (process.platform !== 'win32') { console.log('winhelper.test.js: skipped (Windows only)'); process.exit(0); }
const { createWinHelper } = require('../winhelper.js');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const h = createWinHelper();

  // 1. one process serves every request, in order
  const pid = Number(await h.send('ping'));
  assert.ok(alive(pid), 'helper process is running');
  assert.deepStrictEqual(await Promise.all([h.send('ping'), h.send('front'), h.send('ping')]).then((r) => [r[0], /^\d+$/.test(r[1]), r[2]]),
    [String(pid), true, String(pid)]);

  // 2. a failing command rejects and leaves the helper usable
  await assert.rejects(() => h.send('bogus'), /unknown command/);
  assert.strictEqual(await h.send('ping'), String(pid));

  // 2b. activating a window that cannot come to the front is an error, not a silent no-op
  await assert.rejects(() => h.send('activate 999999'), /not active/);

  // 3. a killed helper rejects the pending request, then restarts on the next one
  const pending = h.send('ping');
  process.kill(pid);
  await pending.catch(() => {});
  await sleep(300);
  const pid2 = Number(await h.send('ping'));
  assert.notStrictEqual(pid2, pid, 'a new helper was started');

  // 4. a helper that does not answer in time rejects instead of hanging
  const slow = createWinHelper({ timeoutMs: 1 });
  await assert.rejects(() => slow.send('ping'), /timed out/);
  slow.stop();

  // 5. stop() ends the process
  h.stop();
  await sleep(500);
  assert.ok(!alive(pid2), 'helper process ended');

  console.log('winhelper.test.js: all assertions passed');
})().catch((e) => { console.error('TEST FAILED:', e.message); process.exit(1); });
