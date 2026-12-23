// GemType Desktop — puts a result on the clipboard for pasting, then gives the
// user's own text back. Apps read the clipboard some time after Ctrl/Cmd+V and
// nothing reports when they are done; restoring too early makes a busy app
// paste the old text, so the delay is generous.

'use strict';

function createClipboardKeeper(clipboard, delayMs = 3000) {
  let pending = null; // { result, previous, timer }
  const same = (a, b) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
  const holdsResult = () => same(clipboard.readText(), pending.result);

  // The user's own text, even while a result is still on the clipboard.
  function read() {
    if (!pending) return clipboard.readText();
    const text = holdsResult() ? pending.previous : clipboard.readText();
    clearTimeout(pending.timer);
    pending = null;
    return text;
  }

  function paste(result, previous) {
    if (pending) clearTimeout(pending.timer);
    pending = null;
    clipboard.writeText(result);
    if (!previous) return;
    const timer = setTimeout(() => {
      if (holdsResult()) clipboard.writeText(previous); // else the user copied something new
      pending = null;
    }, delayMs);
    pending = { result, previous, timer };
  }

  // Leave the result on the clipboard, e.g. because pasting it failed.
  function keep() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }

  return { read, paste, keep };
}

module.exports = { createClipboardKeeper };
