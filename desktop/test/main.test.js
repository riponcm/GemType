// Runs the real main.js flow (hotkey, Gemini call, popup, paste) with Electron,
// the Windows helper and the network replaced. Timers run 20x faster.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { REFINE_PROMPTS } = require('../gemini.js');

Object.defineProperty(process, 'platform', { value: 'win32' });
const realTimeout = global.setTimeout;
const SPEED = 20;
global.setTimeout = (fn, ms, ...a) => realTimeout(fn, ms / SPEED, ...a);
const wait = (appMs) => new Promise((r) => realTimeout(r, appMs / SPEED));

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gemtype-test-'));
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ apiKey: 'K' }));

const ipc = {};       // popup -> main handlers
const keys = {};      // registered global shortcuts
const states = [];    // states sent to the popup
let popup;
const clip = { text: '', readText() { return this.text; }, writeText(t) { this.text = t; }, clear() { this.text = ''; } };
class BrowserWindow {
  constructor() { popup = this; this.shown = false; this.webContents = { send: (_c, s) => states.push(s) }; }
  isVisible() { return this.shown; }
  showInactive() { this.shown = true; }
  hide() { this.shown = false; }
  getSize() { return [460, 260]; }
}
for (const m of ['setAlwaysOnTop', 'setVisibleOnAllWorkspaces', 'loadFile', 'setPosition']) BrowserWindow.prototype[m] = () => {};
const area = { x: 0, y: 0, width: 1920, height: 1080 };
const electron = {
  app: { getPath: () => userData, requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(), on() {}, quit() {} },
  Tray: class { setToolTip() {} setContextMenu() {} },
  Menu: { buildFromTemplate: () => ({}) },
  nativeImage: { createFromPath: () => ({}) },
  screen: { getCursorScreenPoint: () => ({ x: 10, y: 10 }), getDisplayNearestPoint: () => ({ workArea: area }) },
  globalShortcut: { register: (k, cb) => { keys[k] = cb; return true; }, unregister: (k) => { delete keys[k]; }, unregisterAll() {} },
  ipcMain: { on: (c, f) => { ipc[c] = f; }, handle() {} },
  BrowserWindow, clipboard: clip,
};

let sent = [];
let fail = null;      // helper command that should fail
const helper = {
  start() {}, stop() {},
  async send(cmd) {
    sent.push(cmd);
    if (fail && cmd.startsWith(fail)) throw new Error('nope');
    if (cmd === 'copy') clip.text = 'she dont';
    return cmd === 'front' ? '42' : '';
  },
};
const load = Module._load;
Module._load = function (id, ...rest) {
  if (id === 'electron') return electron;
  if (id === './winhelper.js') return { createWinHelper: () => helper };
  return load.call(this, id, ...rest);
};

let geminiMs = 0;
let rewrites = {};    // tone -> { ms, text }, for answers that differ per tone
global.fetch = async (_url, opts) => {
  const prompt = JSON.parse(opts.body).systemInstruction.parts[0].text;
  const tone = Object.keys(rewrites).find((t) => prompt.startsWith(REFINE_PROMPTS[t]));
  const { ms, text } = tone ? rewrites[tone] : { ms: geminiMs, text: "she doesn't" };
  await wait(ms);
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ rewritten: text }) }] } }] }) };
};

const lastState = () => states[states.length - 1];
async function fix() {
  states.length = 0; sent = []; clip.text = 'mine';
  keys['CommandOrControl+Shift+G']();
  for (let i = 0; i < 200 && !(lastState() && lastState().kind !== 'loading'); i++) await wait(100);
  assert.strictEqual(lastState().kind, 'result');
}

(async () => {
  require('../main.js');
  await wait(100);

  // 1. Enter pastes the result into the target, then the clipboard comes back
  await fix();
  keys.Enter();
  await wait(1000);
  assert.deepStrictEqual(sent, ['front', 'copy', 'activate 42', 'paste']);
  assert.strictEqual(clip.text, "she doesn't");
  assert.strictEqual(popup.shown, false);
  await wait(4000);
  assert.strictEqual(clip.text, 'mine');

  // 2. a paste that fails is reported and the result stays on the clipboard
  for (const step of ['paste', 'activate']) {
    fail = step;
    await fix();
    keys.Enter();
    await wait(1000);
    assert.strictEqual(lastState().kind, 'error', `${step} failure is shown`);
    assert.match(lastState().message, /Ctrl\+V/);
    assert.strictEqual(popup.shown, true);
    assert.strictEqual(keys.Enter, undefined, 'Enter goes back to the user\'s app');
    await wait(4000);
    assert.strictEqual(clip.text, "she doesn't", 'result kept for a manual paste');
    if (step === 'activate') assert.ok(!sent.includes('paste'), 'never pastes into another window');
    fail = null;
    keys.Escape();
  }

  // 3. the 20 s auto-close starts when the result arrives, not when loading starts
  geminiMs = 8000;
  await fix();
  await wait(15000);
  assert.strictEqual(popup.shown, true, 'still open 15 s after a slow result');
  await wait(8000);
  assert.strictEqual(popup.shown, false, 'closes in the end');

  geminiMs = 0;

  // 4. switching tone twice shows the last tone, even if its answer came first
  const rerun = (action) => ipc.popup(null, { type: 'rerun', action });
  rewrites = { improve: { ms: 3000, text: 'improved' }, formal: { ms: 500, text: 'formal' } };
  await fix();
  rerun('improve');
  await wait(200);
  rerun('formal');
  await wait(5000);
  assert.deepStrictEqual([lastState().action, lastState().result], ['formal', 'formal'], 'late answer of another tone');

  // 5. Enter while a new tone is loading does not paste the previous result
  rerun('improve');
  await wait(300);
  keys.Enter();
  await wait(700);
  assert.ok(!sent.includes('paste'), 'pasted a result that is no longer shown');
  await wait(4000);
  keys.Enter();
  await wait(1000);
  assert.strictEqual(clip.text, 'improved', 'Enter works once the new tone is there');
  await wait(4000);

  // 6. closing the popup without replacing leaves the user's clipboard alone
  await fix();
  keys.Escape();
  await wait(300);
  assert.strictEqual(clip.text, 'mine', 'clipboard after cancel');

  // 7. something copied while the popup is open survives Replace
  await fix();
  clip.text = 'newer';
  keys.Enter();
  await wait(5000);
  assert.strictEqual(clip.text, 'newer', 'copied while the popup was open');

  // 8. pressing the hotkey twice quickly captures once
  clip.text = 'mine';
  sent = [];
  keys['CommandOrControl+Shift+G']();
  await wait(20);
  keys['CommandOrControl+Shift+G']();
  await wait(1500);
  assert.deepStrictEqual(sent, ['front', 'copy'], 'second press ignored while capturing');
  keys.Escape();
  await wait(300);
  assert.strictEqual(clip.text, 'mine', 'clipboard after a double press');

  fs.rmSync(userData, { recursive: true });
  console.log('main.test.js: all assertions passed');
  process.exit(0);
})().catch((e) => { console.error('TEST FAILED:', e.message); process.exit(1); });
