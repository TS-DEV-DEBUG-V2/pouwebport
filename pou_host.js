// P: what the game's Java side (classes.js, via web.Js / web.Gfx / android.media.Audio) asks of the browser. Runs in
// the game worker, next to the game: drawing goes to the page's canvas (an OffscreenCanvas), files come from apk/
// (the APK's assets/ and res/), saves go to the page's localStorage, sound / dialogs / microphone are messages.
'use strict';
const P = self.P = {};
{
  const host = self.host;

  // ------------------------------------------------------------ files: apk/<path>, fetched when the game opens them
  // (a refused or broken request is retried: a missing picture or sound would stay missing for the whole session)
  P.file = path => {
    const url = (path === 'res.txt' ? '' : 'apk/') + path;
    for (let attempt = 0; attempt < 4; attempt++) {
      const x = new XMLHttpRequest();
      x.open('GET', url, false);
      x.responseType = 'arraybuffer';
      try { x.send(); } catch (e) { continue; }
      if (x.status === 404) return null;
      if (x.status === 200 && x.response) {
        // a cut-off download is retried; with compression (GitHub Pages: gzip) the header is the packed size, so no check
        const len = +x.getResponseHeader('Content-Length'), packed = x.getResponseHeader('Content-Encoding');
        if (packed || !len || len === x.response.byteLength) return new Uint8Array(x.response);
      }
    }
    self.out('[file] could not load ' + path, 'e');
    return null;
  };

  // ------------------------------------------------------------ screen
  let screen = null;
  P.canvas = null;                                   // set by game_worker.js
  P.frames = 0;
  P.width = () => P.canvas.width;
  P.height = () => P.canvas.height;
  P.screenCtx = (w, h) => {
    if (!screen) screen = P.canvas.getContext('2d', {alpha: false});
    P.frames++;
    if (P.frames === 2) host('ready');
    screen.setTransform(1, 0, 0, 1, 0, 0);
    return screen;
  };

  // ------------------------------------------------------------ 2D helpers for web.Gfx
  const cssCache = new Map();
  P.css = argb => {
    let s = cssCache.get(argb);
    if (s === undefined) {
      const a = (argb >>> 24) / 255, r = (argb >> 16) & 255, g = (argb >> 8) & 255, b = argb & 255;
      s = a >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${+a.toFixed(4)})`;
      if (cssCache.size > 4096) cssCache.clear();
      cssCache.set(argb, s);
    }
    return s;
  };
  // ops: 0 moveTo x y, 1 lineTo x y, 2 quadTo 4, 3 cubicTo 6, 4 close, 5 ellipse cx cy rx ry, 6 rect l t r b
  P.path = (ctx, o) => {
    ctx.beginPath();
    for (let i = 0; i < o.length;) {
      switch (o[i++]) {
        case 0: ctx.moveTo(o[i], o[i + 1]); i += 2; break;
        case 1: ctx.lineTo(o[i], o[i + 1]); i += 2; break;
        case 2: ctx.quadraticCurveTo(o[i], o[i + 1], o[i + 2], o[i + 3]); i += 4; break;
        case 3: ctx.bezierCurveTo(o[i], o[i + 1], o[i + 2], o[i + 3], o[i + 4], o[i + 5]); i += 6; break;
        case 4: ctx.closePath(); break;
        case 5: ctx.moveTo(o[i] + Math.abs(o[i + 2]), o[i + 1]); ctx.ellipse(o[i], o[i + 1], Math.abs(o[i + 2]), Math.abs(o[i + 3]), 0, 0, 2 * Math.PI); i += 4; break;
        case 6: ctx.rect(o[i], o[i + 1], o[i + 2] - o[i], o[i + 3] - o[i + 1]); i += 4; break;
        default: return;
      }
    }
  };
  // bitmaps: every one is its own canvas; their live pixel bytes are counted for the memory check (P.mem)
  P.mem = {live: 0, peak: 0, made: 0};
  const reg = new FinalizationRegistry(n => { P.mem.live -= n; });
  const track = c => { const n = c.canvas.width * c.canvas.height * 4; P.mem.live += n; P.mem.made++; if (P.mem.live > P.mem.peak) P.mem.peak = P.mem.live; reg.register(c, n); return c; };
  P.newBitmap = (w, h) => track(new OffscreenCanvas(Math.max(1, w), Math.max(1, h)).getContext('2d'));
  let pctx = null, m = null;
  P.patternCtx = () => pctx || (pctx = new OffscreenCanvas(1, 1).getContext('2d'));
  P.mctx = () => m || (m = new OffscreenCanvas(1, 1).getContext('2d'));
  P.decodeImage = (bytes, scale, done) => {
    createImageBitmap(new Blob([bytes])).then(bm => {
      const w = Math.max(1, Math.round(bm.width * scale)), h = Math.max(1, Math.round(bm.height * scale));
      const c = P.newBitmap(w, h);
      c.imageSmoothingQuality = 'high';
      c.drawImage(bm, 0, 0, w, h); bm.close();
      done(c);
    }, e => { self.out('[gfx] could not decode an image: ' + e, 'w'); done(null); });
  };
  P.getPixels = (ctx, x, y, w, h) => {
    const d = ctx.getImageData(x, y, w, h).data, o = new Int32Array(w * h);
    for (let i = 0, j = 0; i < o.length; i++, j += 4) o[i] = (d[j + 3] << 24) | (d[j] << 16) | (d[j + 1] << 8) | d[j + 2];
    return o;
  };
  P.setPixels = (ctx, px, x, y, w, h) => {
    const im = ctx.createImageData(w, h), d = im.data;
    for (let i = 0, j = 0; i < w * h; i++, j += 4) { const v = px[i]; d[j] = (v >> 16) & 255; d[j + 1] = (v >> 8) & 255; d[j + 2] = v & 255; d[j + 3] = (v >>> 24) & 255; }
    ctx.putImageData(im, x, y);
  };
  P.png = (ctx, done) => {
    ctx.canvas.convertToBlob({type: 'image/png'}).then(b => b.arrayBuffer()).then(a => done(new Int8Array(a)), () => done(new Int8Array(0)));
  };
  let fontN = 0;
  P.loadFont = (bytes, done) => {
    const name = 'GameFont' + (++fontN);
    const ff = new FontFace(name, bytes.slice().buffer);
    ff.load().then(f => { self.fonts.add(f); done(name); }, e => { self.out('[gfx] font failed: ' + e, 'e'); done(null); });
  };

  // ------------------------------------------------------------ saves: the page's localStorage, keys "pou.<name>"
  P.store = {};
  P.prefGet = k => (('pou.' + k) in P.store ? P.store['pou.' + k] : null);
  P.prefSet = (k, v) => { P.store['pou.' + k] = v; host('ls', {k: 'pou.' + k, v}); };

  // ------------------------------------------------------------ page things
  P.log = s => self.out(s);
  P.openUrl = url => host('open', {url});
  P.share = (subject, text) => host('share', {subject, text});
  P.download = (name, data) => { const b = data.slice().buffer; host('download', {name, bytes: b}, [b]); };
  P.toast = s => host('toast', {text: s});
  P.ready = () => self.out('[pou] activity created', 'o');
  let dlgN = 0; const dlgWait = new Map();
  P.dialog = (title, msg, pos, neg, neu, hint, text, inputType, done) => {
    const id = ++dlgN; dlgWait.clear(); dlgWait.set(id, done);
    host('dialog', {id, title, msg, pos, neg, neu, hint, text, inputType});
  };
  P.closeDialog = () => { dlgWait.clear(); host('dialog-close'); };
  P.dialogAnswer = (id, b, text) => { const f = dlgWait.get(id); if (f) { dlgWait.delete(id); f(b, text); } };

  // ------------------------------------------------------------ sound: the page plays; ids are given out here
  let sndN = 0, streamN = 0;
  const loaded = new Map();
  const a = (op, m) => host('audio', Object.assign({op}, m));
  P.sndLoad = path => { let id = loaded.get(path); if (id) return id; id = ++sndN; loaded.set(path, id); a('load', {id, path}); return id; };
  P.sndPlay = (sound, l, r, loop, rate) => { const id = ++streamN; a('play', {id, sound, l, r, loop, rate}); return id; };
  P.sndStop = id => a('stop', {id});
  P.sndPause = (id, p) => a('pause', {id, p});
  P.sndVolume = (id, l, r) => a('vol', {id, l, r});
  P.sndRate = (id, r) => a('rate', {id, r});
  P.sndLoop = (id, l) => a('loop', {id, l});
  // AudioTrack PCM: queued frames estimated from the play clock (the page schedules chunks back to back)
  let pcmN = 0; const pcm = new Map();
  P.pcmOpen = (rate, ch) => { const h = ++pcmN; pcm.set(h, {rate, ch, end: 0}); a('pcm-open', {h, rate, ch}); return h; };
  P.pcmWrite = (h, data, rate) => {
    const p = pcm.get(h); if (!p) return;
    const frames = data.length / p.ch, now = performance.now();
    p.end = Math.max(p.end, now + 30) + frames * 1000 / rate; p.playRate = rate;
    const d = Int16Array.from(data); a('pcm', {h, data: d, rate});
  };
  // source frames still queued: the page plays them at playRate frames a second
  P.pcmQueued = h => { const p = pcm.get(h); if (!p) return 0; return Math.max(0, (p.end - performance.now()) * (p.playRate || p.rate) / 1000); };
  P.pcmVolume = (h, v) => a('pcm-vol', {h, v});
  P.pcmStop = h => { const p = pcm.get(h); if (p) p.end = 0; a('pcm-stop', {h}); };
  // microphone
  const micQ = []; let micOn = false;
  P.micStart = rate => { micOn = true; micQ.length = 0; host('mic-start', {rate}); return true; };
  P.micStop = () => { micOn = false; micQ.length = 0; host('mic-stop'); };
  P.micData = d => { if (!micOn) return; micQ.push(d); let n = 0; for (const q of micQ) n += q.length; while (n > 44100 * 4 && micQ.length > 1) n -= micQ.shift().length; };
  P.micRead = max => {
    if (!micQ.length) return [];
    const o = []; let n = 0;
    while (micQ.length && n < max) {
      const q = micQ[0], take = Math.min(q.length, max - n);
      for (let i = 0; i < take; i++) o.push(q[i]);
      n += take;
      if (take === q.length) micQ.shift(); else micQ[0] = q.subarray(take);
    }
    return o;
  };

  // accelerometer (android.hardware.SensorManager): m/s^2 on Android's axes; the page sends the phone's tilt or the keys
  P.tilt = [0, 0, 9.81];

  // input callbacks, set by web.Main
  P.onTouch = null; P.onKey = null; P.onVisibility = null;
}
