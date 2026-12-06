// 保存。設定とプリセットは localStorage、曲（Blob）は IndexedDB。
// すべて端末の中だけで完結し、外へは送らない。

import { normalizePreset } from './engine.js';
import { TEMPLATES } from './exercises.js';

const KP = 'ct.presets.v1';
const KS = 'ct.settings.v1';

export const Settings = {
  defaults: { theme: 'spartan', beepVolume: 80 },
  get() {
    try { return { ...this.defaults, ...JSON.parse(localStorage.getItem(KS) || '{}') }; }
    catch { return { ...this.defaults }; }
  },
  set(patch) {
    const v = { ...this.get(), ...patch };
    localStorage.setItem(KS, JSON.stringify(v));
    return v;
  },
};

export const Presets = {
  all() {
    let raw = localStorage.getItem(KP);
    if (raw === null) {
      const seeded = TEMPLATES.map((t, i) => normalizePreset({ ...t, id: 'seed-' + t.key, updated: TEMPLATES.length - i }));
      localStorage.setItem(KP, JSON.stringify(seeded));
      return seeded;
    }
    try {
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list.map(normalizePreset) : [];
    } catch { return []; }
  },
  get(id) { return this.all().find(p => p.id === id) || null; },
  save(p) {
    const n = normalizePreset({ ...p, updated: Date.now() });
    const list = this.all();
    const i = list.findIndex(x => x.id === n.id);
    if (i >= 0) list[i] = n; else list.push(n);
    localStorage.setItem(KP, JSON.stringify(list));
    return n;
  },
  remove(id) {
    localStorage.setItem(KP, JSON.stringify(this.all().filter(p => p.id !== id)));
  },
  /** ひな形からメニューを作る（同じ名前があれば番号を付ける） */
  fromTemplate(t) {
    const names = new Set(this.all().map(p => p.name));
    let name = t.name, n = 2;
    while (names.has(name)) name = `${t.name} (${n++})`;
    return this.save({ ...t, id: undefined, name });
  },
  duplicate(id) {
    const p = this.get(id);
    if (!p) return null;
    return this.save({ ...p, id: undefined, name: p.name + ' のコピー' });
  },
};

// ---- 曲 ----
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open('circuit-timer', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('tracks', { keyPath: 'id' });
      r.onsuccess = () => {
        const d = r.result;
        // 接続が切られたら次回は開き直す（iOS はバックグラウンドで切ることがある）
        d.onclose = () => { dbp = null; };
        d.onversionchange = () => { d.close(); dbp = null; };
        res(d);
      };
      r.onerror = () => { dbp = null; rej(r.error); };
    });
  }
  return dbp;
}
function tx1(mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction('tracks', mode);
    const out = fn(t.objectStore('tracks'));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}
/** 閉じた接続で失敗したら、1回だけ開き直して再試行する */
function tx(mode, fn) {
  return tx1(mode, fn).catch(err => {
    if (err && err.name === 'InvalidStateError') { dbp = null; return tx1(mode, fn); }
    throw err;
  });
}

export const Tracks = {
  async add(file) {
    // iOS の Safari は File をそのまま入れると読めなくなることがあるので、Blob に詰め替える
    const buf = await file.arrayBuffer();
    const blob = new Blob([buf], { type: file.type || 'audio/mpeg' });
    const rec = {
      id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: file.name.replace(/\.[^.]+$/, ''),
      type: blob.type, size: blob.size, added: Date.now(), blob,
    };
    await tx('readwrite', s => s.put(rec));
    return { id: rec.id, name: rec.name, size: rec.size };
  },
  /** 一覧（Blob は含めない） */
  async list() {
    const all = await tx('readonly', s => s.getAll());
    return (all || []).sort((a, b) => a.added - b.added).map(({ id, name, size }) => ({ id, name, size }));
  },
  async blob(id) {
    const rec = await tx('readonly', s => s.get(id));
    return rec ? rec.blob : null;
  },
  async remove(id) { await tx('readwrite', s => s.delete(id)); },
};

/** ブラウザに勝手に消されないよう、永続保存を頼む（断られても動作は変わらない） */
export function requestPersist() {
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

// ---- 同梱のサンプル曲 ----
// music/index.json に [{ "file": "a.mp3", "title": "曲名", "credit": "作者・ライセンス", "size": 123 }] を書く。
// id は 'b:<file>'。端末の IndexedDB には入れず、アプリと一緒に配信する（service worker が保存する）。
let bundledP = null;
export const Bundled = {
  list() {
    if (!bundledP) {
      // 404（一覧なし）は「曲なし」。通信の失敗は「読めない」として reject し、次回また取りに行く
      // （失敗を空の一覧で確定すると、編集画面が同梱曲の割り当てを消してしまう）
      bundledP = fetch('music/index.json', { cache: 'no-cache' })
        .then(r => (r.ok ? r.json() : r.status === 404 ? [] : Promise.reject(new Error('music index ' + r.status))))
        .then(a => (Array.isArray(a) ? a : []).filter(t => t && t.file).map(t => ({
          id: 'b:' + t.file, name: t.title || t.file.replace(/\.[^.]+$/, ''), size: t.size || 0,
          credit: t.credit || '', bundled: true, url: bundledUrl('b:' + t.file),
        })))
        .catch(err => { bundledP = null; throw err; });
    }
    return bundledP;
  },
};
export const isBundled = id => typeof id === 'string' && id.startsWith('b:');
export const bundledUrl = id => 'music/' + encodeURIComponent(id.slice(2));

/** 同梱曲＋取り込んだ曲。取り込んだ曲の一覧を読めなければ reject する（呼ぶ側が「読めない」と「無い」を区別するため） */
export async function allTracks() {
  const [b, u] = await Promise.all([Bundled.list(), Tracks.list()]);
  return [...b, ...u];
}
