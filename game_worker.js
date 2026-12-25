// The game runs here, in a worker, so nothing it does can freeze the page: the page (index.html) shows the canvas,
// forwards input, plays sound and shows dialogs. pou_host.js is what the game's Java side calls (object P);
// classes.js is the game (Pou's own bytecode + the Android shims, compiled by TeaVM).
'use strict';
const host = self.host = (t, m = {}, transfer) => postMessage(Object.assign({t}, m), transfer || []);

// ---------------------------------------------------------------- log, batched to the page
const LOG_MAX = 20000, lines = [];
let logQueue = [], logTimer = 0, lastFlush = 0;
function out(s, c) {
  s = String(s);
  lines.push(s); if (lines.length > LOG_MAX) lines.splice(0, lines.length - LOG_MAX);
  logQueue.push(c ? [s, c] : [s]);
  const now = performance.now();
  if (now - lastFlush > 100) { lastFlush = now; if (logTimer) { clearTimeout(logTimer); logTimer = 0; } host('log', {l: logQueue}); logQueue = []; return; }
  if (!logTimer) logTimer = setTimeout(() => { logTimer = 0; lastFlush = performance.now(); host('log', {l: logQueue}); logQueue = []; }, 100);
}
self.out = out; self.gameLog = lines;
// TeaVM's System.out / System.err and uncaught errors
self.console = Object.assign(Object.create(self.console || {}), {
  log: (...a) => out(a.join(' ')), info: (...a) => out(a.join(' ')), warn: (...a) => out(a.join(' '), 'w'), error: (...a) => out(a.join(' '), 'e'), debug: () => {},
});
self.addEventListener('error', e => { out('[worker] ' + (e.message || e), 'e'); host('fail', {text: 'The game stopped: ' + (e.message || e)}); });
self.addEventListener('unhandledrejection', e => out('[worker] unhandled: ' + (e.reason && e.reason.stack || e.reason), 'e'));

importScripts('pou_host.js?v=aa1a2f7eee');

// FPS for the page's counter (?fps=1)
{ let last = 0; setInterval(() => { const f = P.frames; if (f) host('fps', {fps: (f - last) * 2}); last = f; }, 500); }

onmessage = e => {
  const m = e.data;
  switch (m.t) {
    case 'init':
      P.canvas = m.canvas;
      Object.assign(P.store, m.ls);
      host('status', {text: 'Loading…'});
      try {
        importScripts('classes.js?v=be3dae4a9f');
        main([]);
      } catch (x) { out('[worker] start failed: ' + (x && x.stack || x), 'e'); host('fail', {text: 'The game could not start: ' + x}); }
      break;
    case 'touch': if (P.onTouch) P.onTouch(m.a, m.id, m.x, m.y); break;
    case 'key': if (P.onKey) P.onKey(m.code, m.down); break;
    case 'vis': if (P.onVisibility) P.onVisibility(m.hidden); break;
    case 'dlg': P.dialogAnswer(m.id, m.b, m.text); break;
    case 'mic': P.micData(m.data); break;
    case 'tilt': P.tilt = m.v; break;
    case 'eval': { let v; try { v = (0, eval)(m.code); if (typeof v === 'object') v = JSON.parse(JSON.stringify(v)); } catch (x) { v = 'ERR ' + x; } host('eval-r', {id: m.id, v}); break; }
  }
};
