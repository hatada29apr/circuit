// 音。ビープは Web Audio で合成し、BGM は <audio> を Web Audio に通して音量を絞れるようにする。
// iPhone の Safari は <audio>.volume を無視するので、音量は必ず GainNode で扱う。

import { Tracks, isBundled, bundledUrl } from './store.js';

let ctx = null, master = null, beepBus = null, bgmBus = null;
let el = null, elSource = null;
let playlist = [], plIndex = 0, objectUrl = null;
let bgmLevel = 0.7, beepLevel = 0.8, ducked = false;
export const log = [];     // テスト用：鳴らした音の記録
const LOG_MAX = 200;

function ensure() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  ctx = new AC();
  master = ctx.createGain();
  master.connect(ctx.destination);
  beepBus = ctx.createGain(); beepBus.gain.value = beepLevel; beepBus.connect(master);
  bgmBus = ctx.createGain(); bgmBus.gain.value = bgmLevel; bgmBus.connect(master);
  return ctx;
}

/** ユーザー操作の中で呼ぶ。iPhone はここでしか音を許さない */
export function unlock() {
  // マナーモードでも鳴らす（iOS 17 以降の Safari）
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  ensure();
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  // 無音を1つ鳴らして経路を開く
  const b = ctx.createBuffer(1, 1, 22050);
  const s = ctx.createBufferSource(); s.buffer = b; s.connect(master); s.start(0);
}

export function setBeepVolume(v) {
  beepLevel = Math.max(0, Math.min(1, v));
  if (beepBus) beepBus.gain.setTargetAtTime(beepLevel, ctx.currentTime, 0.02);
}
export function setBgmVolume(v) {
  bgmLevel = Math.max(0, Math.min(1, v));
  if (bgmBus) bgmBus.gain.setTargetAtTime(ducked ? bgmLevel * 0.25 : bgmLevel, ctx.currentTime, 0.05);
}

/**
 * ビープ。kind = 'short'（ピ）| 'long'（ピー）| 'finish'（終了）
 * 正弦波に矩形波を少し重ね、ジムの騒音や BGM の上でも埋もれない音にする
 */
export function beep(kind = 'short') {
  log.push({ kind, t: performance.now() });
  if (log.length > LOG_MAX) log.shift();
  ensure();
  const spec = {
    short: [{ f: 1000, d: 0.13 }],
    long: [{ f: 1000, d: 0.75 }],
    finish: [{ f: 1000, d: 0.18 }, { f: 1000, d: 0.18, at: 0.25 }, { f: 1320, d: 1.0, at: 0.5 }],
  }[kind];
  const t0 = ctx.currentTime + 0.01;
  for (const n of spec) {
    const t = t0 + (n.at || 0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.9, t + 0.005);
    g.gain.setValueAtTime(0.9, t + n.d - 0.03);
    g.gain.linearRampToValueAtTime(0, t + n.d);
    g.connect(beepBus);
    const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = n.f;
    const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = n.f;
    const g2 = ctx.createGain(); g2.gain.value = 0.12;
    o1.connect(g); o2.connect(g2); g2.connect(g);
    o1.start(t); o2.start(t); o1.stop(t + n.d + 0.02); o2.stop(t + n.d + 0.02);
  }
}

/** ビープの間だけ BGM を下げる */
export function duck(on) {
  if (ducked === on || !bgmBus) { ducked = on; return; }
  ducked = on;
  bgmBus.gain.setTargetAtTime(on ? bgmLevel * 0.25 : bgmLevel, ctx.currentTime, on ? 0.03 : 0.25);
}

// ---- BGM ----
// 要素は1つを使い回す（iOS は一度タップで再生を許した要素なら、曲の切替後も再生を許す）
// gen は「いまの読み込みの世代」。画面を離れたり別のメニューを開いたりしたら進め、
// 古い読み込みが await から戻ってきても、新しい曲を上書きしないようにする。
let gen = 0, wantPlay = false;

async function load(myGen) {
  const id = playlist[plIndex];
  let url = null, own = false;
  if (isBundled(id)) url = bundledUrl(id); // 同梱曲はそのまま URL で
  else {
    const blob = id ? await Tracks.blob(id).catch(() => null) : null;
    if (blob) { url = URL.createObjectURL(blob); own = true; }
  }
  if (myGen !== gen || !url) { if (own) URL.revokeObjectURL(url); return false; }
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = own ? url : null;
  const a = el || new Audio();
  if (!el) { el = a; wire(); }
  a.loop = playlist.length === 1;
  a.src = url;
  return true;
}

let errors = 0; // 続けて読めなかった曲の数（全部だめなら止める）
function wire() {
  el.preload = 'auto';
  el.setAttribute('playsinline', '');
  el.addEventListener('playing', () => { errors = 0; });
  // 読めない曲（保存し損ねた同梱曲など）は飛ばして次へ
  el.addEventListener('error', async () => {
    if (!el.getAttribute('src') || playlist.length < 2 || ++errors >= playlist.length) return;
    const myGen = gen;
    plIndex = (plIndex + 1) % playlist.length;
    if (await load(myGen) && myGen === gen && wantPlay) el.play().catch(() => {});
  });
  el.addEventListener('ended', async () => {
    if (playlist.length < 2) return;
    const myGen = gen;
    plIndex = (plIndex + 1) % playlist.length;
    if (await load(myGen) && myGen === gen && wantPlay) el.play().catch(() => {});
  });
}

/**
 * 曲の並びを先に読み込んでおく（再生はしない）。
 * iPhone は「タップの中」で play() を呼ばないと再生を拒む。IndexedDB を待つと
 * タップの外に出てしまうので、読み込みは実行画面を開いた時点で済ませる。
 */
export async function bgmLoad(trackIds, volume) {
  const myGen = ++gen;
  wantPlay = false;
  bgmLevel = Math.max(0, Math.min(1, volume));
  playlist = trackIds.slice();
  for (plIndex = 0; plIndex < playlist.length; plIndex++) { // 消された曲は飛ばす
    if (await load(myGen)) return true;
    if (myGen !== gen) return false;
  }
  if (myGen === gen) playlist = [];
  return false;
}
export const bgmReady = () => !!(el && el.src && playlist.length);

/** タップの中で同期的に呼ぶ */
export function bgmPlay() {
  wantPlay = true;
  if (!bgmReady()) return;
  if (!elSource) { // 初回だけ Web Audio に接続（音量を GainNode で扱うため）
    try { elSource = ensure().createMediaElementSource(el); elSource.connect(bgmBus); } catch {}
  }
  setBgmVolume(bgmLevel);
  el.play().catch(() => {});
}
export function bgmPause() { wantPlay = false; if (el && !el.paused) el.pause(); }
export function bgmStop() {
  gen++;
  wantPlay = false;
  if (el) { el.pause(); el.removeAttribute('src'); el.load(); }
  if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
  playlist = [];
}
export const bgmPlaying = () => !!(el && !el.paused);

/** 音が止まっているか（着信・他アプリの再生・画面ロックの後に、iOS が止めることがある） */
export function audioInterrupted() {
  if (!ctx) return false;
  return ctx.state !== 'running' || (wantPlay && bgmReady() && el.paused);
}

/**
 * 設定画面の試聴用。url は画面を開いた時点で作っておいた Blob URL を渡す
 * （タップの中で同期的に play() するため。IndexedDB を待つと iPhone が再生を拒む）
 */
let previewEl = null, previewTimer = 0;
export function preview(url) {
  stopPreview();
  if (!url) return;
  previewEl = new Audio(url);
  previewEl.play().catch(() => {});
  previewTimer = setTimeout(stopPreview, 12000);
}
export function stopPreview() {
  clearTimeout(previewTimer);
  if (previewEl) { previewEl.pause(); previewEl = null; }
}
