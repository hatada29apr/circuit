// オフライン用。アプリ本体を端末に保存し、通信なしでも開けるようにする。
// 版を上げるときは CACHE と js/app.js の VERSION を必ず揃える（検証/check.mjs が照合する）。
const CACHE = 'circuit-1.2.0';
const SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/engine.js', 'js/store.js', 'js/audio.js', 'js/exercises.js',
  'music/index.json',
  'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];

// 同梱のサンプル曲も入れておく（一覧は music/index.json）。曲が取れなくてもアプリ本体の導入は止めない
async function precacheMusic(c) {
  try {
    const list = await (await fetch('music/index.json', { cache: 'no-cache' })).json();
    await Promise.all((Array.isArray(list) ? list : []).filter(t => t && t.file)
      .map(t => c.add(new Request('music/' + encodeURIComponent(t.file), { cache: 'reload' })).catch(() => {})));
  } catch { /* 曲なし */ }
}
self.addEventListener('install', e => {
  // cache: 'reload'＝ブラウザの HTTP キャッシュを通さず、必ず最新を取る（版を上げても古い中身が入らないように）
  e.waitUntil(caches.open(CACHE).then(async c => {
    await c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })));
    await precacheMusic(c);
  }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
// 保存済みを先に返す。無いものだけ取りに行く（外部への通信は発生しない作り）
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true, ignoreVary: true })
      .then(hit => {
        if (hit) return rangeOf(e.request, hit);
        // 保存し損ねた同梱曲は、再生のついでに全体を取り直して保存する（次からオフラインで鳴る）
        const url = new URL(e.request.url);
        if (url.pathname.includes('/music/') && !url.pathname.endsWith('.json')) {
          e.waitUntil(fetch(url.href, { cache: 'reload' })
            .then(r => (r.ok && r.status === 200 ? caches.open(CACHE).then(c => c.put(url.href, r)) : null))
            .catch(() => {}));
        }
        return fetch(e.request);
      })
  );
});

// iPhone の Safari は曲を Range 要求（部分取得）で読む。保存済みの曲に全体を返すと再生できないので、
// 求められた範囲を切り出して 206 で返す
async function rangeOf(req, res) {
  const range = req.headers.get('range');
  if (!range) return res;
  const buf = await res.arrayBuffer();
  const len = buf.byteLength;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m || (m[1] === '' && m[2] === '')) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${len}` } });
  let start, end;
  if (m[1] === '') { start = Math.max(0, len - Number(m[2])); end = len - 1; } // 末尾 N バイト
  else { start = Number(m[1]); end = m[2] === '' ? len - 1 : Math.min(Number(m[2]), len - 1); }
  if (start >= len || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${len}` } });
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${len}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}
