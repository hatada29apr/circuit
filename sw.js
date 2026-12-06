// オフライン用。アプリ本体を端末に保存し、通信なしでも開けるようにする。
// 版を上げるときは CACHE と js/app.js の VERSION を必ず揃える（検証/check.mjs が照合する）。
const CACHE = 'circuit-1.3.0';
// 同梱曲は版と切り離して保存する（版を上げるたびに 23MB を取り直さない。更新を軽く・確実にするため）
const MUSIC = 'circuit-music';
const SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/engine.js', 'js/store.js', 'js/audio.js', 'js/exercises.js',
  'music/index.json',
  'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];

self.addEventListener('install', e => {
  // 本体だけを入れる（約 0.2MB）。cache: 'reload'＝HTTP キャッシュを通さず必ず最新を取る
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== MUSIC).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/**
 * 同梱曲をそろえる。一覧にあって未保存（またはサイズ違い）の曲だけ取りに行き、一覧から外れた曲は消す。
 * アプリが起動するたびに頼まれる（message 'sync-music'）。保存済みなら一覧を1回取るだけで終わる
 */
async function syncMusic() {
  let list;
  try { list = await (await fetch('music/index.json', { cache: 'no-cache' })).json(); } catch { return; } // オフラインなら何もしない
  if (!Array.isArray(list)) return;
  const c = await caches.open(MUSIC);
  const want = new Map(list.filter(t => t && t.file).map(t => [new URL('music/' + encodeURIComponent(t.file), self.registration.scope).href, t]));
  for (const req of await c.keys()) if (!want.has(req.url)) await c.delete(req);
  for (const [url, t] of want) {
    const hit = await c.match(url);
    const len = hit && Number(hit.headers.get('content-length'));
    if (hit && (!t.size || !len || len === t.size)) continue;
    try {
      const r = await fetch(url, { cache: 'reload' });
      if (r.ok && r.status === 200) await c.put(url, r);
    } catch { /* 次の起動でまた試す */ }
  }
}
self.addEventListener('message', e => {
  if (e.data === 'sync-music') e.waitUntil(syncMusic());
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
            .then(r => (r.ok && r.status === 200 ? caches.open(MUSIC).then(c => c.put(url.href, r)) : null))
            .catch(() => {}));
        }
        // 動作図（img/）は一度見たら保存する（全種目で約0.9MB。本体の取り込みを重くしないため最初には入れない）
        if (url.pathname.includes('/img/')) {
          return fetch(e.request).then(r => {
            if (r.ok && r.status === 200) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
            return r;
          });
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
