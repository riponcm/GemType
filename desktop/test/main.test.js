// Runs the real main.js flow (hotkey, Gemini call, popup, paste) with Electron,
// the Windows helper and the network replaced. Timers run 20x faster.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

Object.defineProperty(process, 'platform', { value: 'win32' });
const realTimeout = global.setTimeout;
const SPEED = 20;
global.setTimeout = (fn, ms, ...a) => realTimeout(fn, ms / SPEED, ...a);
const wait = (appMs) => new Promise((r) => realTimeout(r, appMs / SPEED));

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gemtype-test-'));
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ apiKey: 'K' }));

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
  ipcMain: { on() {}, handle() {} },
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
global.fetch = async () => {
  await wait(geminiMs);
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"rewritten":"she doesn\'t"}' }] } }] }) };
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

  fs.rmSync(userData, { recursive: true });
  console.log('main.test.js: all assertions passed');
  process.exit(0);
})().catch((e) => { console.error('TEST FAILED:', e.message); process.exit(1); });
