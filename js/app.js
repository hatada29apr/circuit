import { PHASE, buildSequence, totalSeconds, fmt, parseTime, normalizePreset, Timer } from './engine.js';
import { Presets, Settings, Tracks, requestPersist, allTracks, isBundled } from './store.js';
import { EXERCISES, AREAS, CATS, SAFETY, TEMPLATES, findExercise, getExercise } from './exercises.js';
import * as A from './audio.js';

export const VERSION = '1.2.1';

let app = document.getElementById('app');
const TEST = new URLSearchParams(location.search).has('test');
// 実時刻で数える（端末のスリープ中に performance.now が止まる環境でも、復帰時に追いつけるように）
let clock = () => Date.now();

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = n => `<svg class="i i-${n}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const go = h => { location.hash = h; };
const pad2 = n => String(n).padStart(2, '0');
const mb = b => (b / 1048576).toFixed(1) + ' MB';

const PHASE_LABEL = {
  [PHASE.PREPARE]: ['Ready', '準備'],
  [PHASE.WORK]: ['Work', '運動'],
  [PHASE.REST]: ['Rest', '休憩'],
  [PHASE.SETREST]: ['Set Break', 'セット間休憩'],
};
const THEMES = {
  spartan: { name: 'SPARTAN', sub: '硬派・高コントラスト', color: '#0b0b0c' },
  bloom: { name: 'Bloom', sub: 'やわらかい配色', color: '#f6f0ea' },
};

// ---------------------------------------------------------------- 共通部品
function applyTheme(t) {
  if (!THEMES[t]) t = 'spartan';
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]').setAttribute('content', THEMES[t].color);
}

let toastTimer = 0;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

let lastSheet = null;
/** 下から出るシート。actions: [{label, act, kind}]。押された act を返す */
function sheet({ title = '', body = '', actions = [] }) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    wrap.innerHTML = `
      <div class="sheet-backdrop" data-act="cancel"></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        ${title ? `<div class="sheet-title">${esc(title)}</div>` : ''}
        ${body ? `<div class="sheet-body">${body}</div>` : ''}
        <div class="sheet-actions">
          ${actions.map(a => `<button class="btn ${a.kind || ''}" data-act="${a.act}">${esc(a.label)}</button>`).join('')}
        </div>
      </div>`;
    document.body.appendChild(wrap);
    lastSheet = wrap;
    requestAnimationFrame(() => wrap.classList.add('open'));
    const close = act => {
      wrap.classList.remove('open');
      setTimeout(() => wrap.remove(), 220);
      resolve(act);
    };
    wrap.addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (b && b.dataset.act !== 'noop') close(b.dataset.act);
    });
    wrap._close = close;
  });
}
const confirmSheet = (title, okLabel, kind = 'danger') =>
  sheet({ title, actions: [{ label: okLabel, act: 'ok', kind }, { label: 'キャンセル', act: 'cancel', kind: 'ghost' }] })
    .then(a => a === 'ok');

function presetSummary(p) {
  const total = totalSeconds(buildSequence(p));
  return { total };
}

// ---------------------------------------------------------------- ルーティング
let leave = null; // いまの画面を離れるときの後始末
function route() {
  if (leave) { const f = leave; leave = null; f(); }
  document.querySelectorAll('.sheet-wrap').forEach(w => w.remove());
  // 画面ごとに付けたリスナーを残さないよう、器ごと作り直す
  const fresh = app.cloneNode(false);
  app.replaceWith(fresh);
  app = fresh;
  const [, view, id] = (location.hash.slice(1) || '/').split('/');
  window.scrollTo(0, 0);
  syncTabbar(view);
  if (view === 'edit') return renderEdit(id);
  if (view === 'run') return renderRun(id);
  if (view === 'settings') return renderSettings();
  if (view === 'library') return renderLibrary();
  if (view === 'ex') return renderExercise(id);
  return renderHome();
}

// ---------------------------------------------------------------- 下のタブバー
// 一覧系の画面（メニュー・種目・設定）でだけ出す。編集・実行・種目の詳細では隠して操作に集中させる
const TAB_OF = { '': 'menu', library: 'library', settings: 'settings' };
function syncTabbar(view) {
  const bar = document.getElementById('tabbar');
  if (!bar) return;
  const cur = TAB_OF[view ?? ''];
  bar.hidden = !cur;
  document.body.classList.toggle('has-tabbar', !!cur);
  bar.querySelectorAll('[data-tab]').forEach(b => {
    const on = b.dataset.tab === cur;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

// ---------------------------------------------------------------- ホーム
function renderHome() {
  const list = Presets.all().sort((a, b) => b.updated - a.updated);
  document.body.dataset.view = 'home';
  app.innerHTML = `
    <header class="bar">
      <div class="brand"><span class="brand-mark" aria-hidden="true"></span><span class="brand-name">CIRCUIT</span></div>
    </header>
    <main class="page">
      ${tabs('menu', list.length)}
      ${list.length ? `<ol class="preset-list">${list.map(presetRow).join('')}</ol>`
        : `<p class="empty">まだメニューがありません。<br>下のボタンから作成してください。</p>`}
      <button class="add-row" data-go="#/edit/new">${icon('plus')}<span>新しいメニューを作る</span></button>
    </main>`;
}

function presetRow(p, i) {
  const { total } = presetSummary(p);
  const tags = [
    p.sets > 1 ? `${p.sets}セット` : '',
    p.menu.length ? `${p.menu.length}種目` : '',
    p.tracks.length ? `${icon('music')}${p.tracks.length}` : '',
  ].filter(Boolean);
  return `
    <li class="preset" style="--i:${i}">
      <button class="preset-main" data-go="#/edit/${p.id}" aria-label="${esc(p.name)} を編集">
        <span class="preset-name">${esc(p.name)}</span>
        <span class="preset-spec">
          <span class="spec"><b class="num">${fmt(p.work)}</b><small>運動</small></span>
          <span class="spec"><b class="num">${fmt(p.rest)}</b><small>休憩</small></span>
          <span class="spec"><b class="num">×${p.rounds}</b><small>回</small></span>
        </span>
        <span class="preset-foot"><span class="num">${fmt(total)}</span>${tags.map(t => `<span class="tag">${t}</span>`).join('')}</span>
      </button>
      <button class="preset-go" data-go="#/run/${p.id}" aria-label="${esc(p.name)} を開始">${icon('play')}</button>
    </li>`;
}

// ---------------------------------------------------------------- 編集
const TIME_FIELDS = [
  ['work', '運動', '1回の運動時間'],
  ['rest', '休憩', '運動と運動のあいだ'],
  ['rounds', '回数', '1セットの運動の回数', 'count'],
  ['sets', 'セット', 'くり返すセット数', 'count'],
  ['setRest', 'セット間休憩', 'セットとセットのあいだ'],
  ['prepare', '準備', '開始前のカウントダウン'],
];
const LIMITS = { work: [1, 3600], rest: [0, 3600], setRest: [0, 3600], prepare: [0, 600], rounds: [1, 99], sets: [1, 20] };

async function renderEdit(id) {
  const isNew = id === 'new';
  const base = isNew ? normalizePreset({ name: '' }) : Presets.get(id);
  if (!base) return go('#/');
  const draft = structuredClone(base);
  if (isNew) draft.name = '';
  const original = JSON.stringify(draft);
  let library = [];
  document.body.dataset.view = 'edit';

  app.innerHTML = `
    <header class="bar">
      <button class="icon-btn" data-act="back" aria-label="戻る">${icon('back')}</button>
      <div class="bar-title">${isNew ? '新規作成' : '編集'}</div>
      <button class="text-btn strong" data-act="save">保存</button>
    </header>
    <main class="page edit">
      <label class="name-field">
        <span class="label">名前</span>
        <input id="f-name" type="text" maxlength="40" placeholder="例：朝の10分サーキット" value="${esc(draft.name)}" autocomplete="off" enterkeyhint="done">
      </label>
      <div class="total-line"><span class="label">合計時間</span><span class="num" id="f-total"></span></div>

      <section class="group">
        <h2 class="group-title"><span>01</span>タイマー</h2>
        <div class="rows">
          ${TIME_FIELDS.map(([k, label, hint, kind]) => `
            <div class="row stepper" data-field="${k}" data-kind="${kind || 'time'}">
              <div class="row-label"><span>${label}</span><small>${hint}</small></div>
              <div class="step">
                <button class="step-btn" data-step="-1" aria-label="${label}を減らす"><span>−</span></button>
                <input class="step-val num" inputmode="${kind ? 'numeric' : 'text'}" aria-label="${label}" value="">
                <button class="step-btn" data-step="1" aria-label="${label}を増やす"><span>+</span></button>
              </div>
            </div>`).join('')}
        </div>
      </section>

      <section class="group">
        <h2 class="group-title"><span>02</span>トレーニングメニュー</h2>
        <p class="group-note">運動のたびに上から順に表示します。回数がメニューより多いときは先頭に戻ります。</p>
        <ol class="menu-list" id="menu-list"></ol>
        <div class="menu-tools">
          <div class="add-pair">
            <button class="add-row small strong" data-act="menu-lib">${icon('list')}<span>種目ライブラリから選ぶ</span></button>
            <button class="add-row small" data-act="menu-add">${icon('plus')}<span>自分で入力</span></button>
          </div>
          <button class="chip" id="match-rounds" data-act="match" hidden></button>
        </div>
      </section>

      <section class="group">
        <h2 class="group-title"><span>03</span>音楽</h2>
        <ol class="track-list" id="track-list"></ol>
        <button class="add-row small" data-act="tracks">${icon('music')}<span>曲を選ぶ</span></button>
        <div class="row slider-row">
          <div class="row-label"><span>音量</span></div>
          <input type="range" id="f-vol" min="0" max="100" step="5" value="${draft.bgmVolume}" aria-label="音楽の音量">
          <span class="num slider-val" id="f-vol-v">${draft.bgmVolume}</span>
        </div>
      </section>

      ${isNew ? '' : `
      <section class="group danger-zone">
        <button class="text-btn" data-act="dup">${icon('copy')}<span>複製する</span></button>
        <button class="text-btn danger" data-act="delete">${icon('trash')}<span>削除する</span></button>
      </section>`}
    </main>`;

  const $total = app.querySelector('#f-total');
  const $menu = app.querySelector('#menu-list');
  const $match = app.querySelector('#match-rounds');
  const $tracks = app.querySelector('#track-list');

  const syncSteppers = () => {
    app.querySelectorAll('.stepper').forEach(r => {
      const k = r.dataset.field;
      const inp = r.querySelector('input');
      if (document.activeElement !== inp) inp.value = r.dataset.kind === 'count' ? draft[k] : fmt(draft[k]);
      const [lo, hi] = LIMITS[k];
      r.querySelector('[data-step="-1"]').disabled = draft[k] <= lo;
      r.querySelector('[data-step="1"]').disabled = draft[k] >= hi;
    });
    app.querySelector('[data-field="setRest"]').classList.toggle('muted', draft.sets <= 1);
  };
  const syncSummary = () => {
    $total.textContent = fmt(totalSeconds(buildSequence({ ...draft, menu: draft.menu.filter(s => s.trim()) })));
    const n = draft.menu.filter(s => s.trim()).length;
    $match.hidden = !(n > 0 && n !== draft.rounds);
    $match.textContent = `回数を種目数（${n}）に合わせる`;
  };
  const renderMenu = (focusIdx = -1) => {
    $menu.innerHTML = draft.menu.map((m, i) => `
      <li class="menu-item">
        <span class="menu-no num">${pad2(i + 1)}</span>
        <input type="text" maxlength="30" value="${esc(m)}" data-menu="${i}" placeholder="種目名" enterkeyhint="done" aria-label="種目 ${i + 1}">
        ${findExercise(m) ? `<button class="icon-btn sm" data-act="menu-info" data-i="${i}" aria-label="やり方を見る">${icon('info')}</button>` : ''}
        <button class="icon-btn sm" data-act="menu-up" data-i="${i}" aria-label="上へ" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
        <button class="icon-btn sm" data-act="menu-down" data-i="${i}" aria-label="下へ" ${i === draft.menu.length - 1 ? 'disabled' : ''}>${icon('down')}</button>
        <button class="icon-btn sm" data-act="menu-del" data-i="${i}" aria-label="削除">${icon('close')}</button>
      </li>`).join('');
    if (focusIdx >= 0) $menu.querySelector(`[data-menu="${focusIdx}"]`)?.focus();
    syncSummary();
  };
  let libraryLoaded = false;
  const renderTracks = () => {
    const byId = Object.fromEntries(library.map(t => [t.id, t]));
    // 一覧を読めたときだけ、消された曲を外す（読めなかったのに外すと、保存で割り当てが消える）
    if (libraryLoaded) draft.tracks = draft.tracks.filter(t => byId[t]);
    $tracks.innerHTML = draft.tracks.length
      ? draft.tracks.map((t, i) => `
        <li class="track-item">
          <span class="menu-no num">${pad2(i + 1)}</span>
          <span class="track-name">${esc(byId[t] ? byId[t].name : '（読み込めない曲）')}</span>
          <button class="icon-btn sm" data-act="track-del" data-i="${i}" aria-label="外す">${icon('close')}</button>
        </li>`).join('')
      : `<li class="track-empty">音楽なし（ビープ音のみ）</li>`;
  };

  syncSteppers(); renderMenu(); syncSummary();
  const libraryP = allTracks().then(l => { library = l; libraryLoaded = true; renderTracks(); }).catch(() => renderTracks());

  // 値の増減（押し続けると連続で変わる）
  const bump = (row, dir) => {
    const k = row.dataset.field;
    const [lo, hi] = LIMITS[k];
    const step = row.dataset.kind === 'count' ? 1 : (draft[k] >= 300 ? 30 : draft[k] >= 60 ? 10 : 5);
    let v = draft[k] + dir * step;
    if (row.dataset.kind !== 'count' && dir > 0 && draft[k] % step) v = draft[k] + (step - draft[k] % step);
    if (row.dataset.kind !== 'count' && dir < 0 && draft[k] % step) v = draft[k] - draft[k] % step;
    draft[k] = Math.min(hi, Math.max(lo, v));
    syncSteppers(); syncSummary();
  };
  let holdT = 0, holdI = 0;
  const stopHold = () => { clearTimeout(holdT); clearInterval(holdI); };
  app.addEventListener('pointerdown', e => {
    const b = e.target.closest('.step-btn');
    if (!b || b.disabled) return;
    e.preventDefault();
    const row = b.closest('.stepper'), dir = +b.dataset.step;
    bump(row, dir);
    holdT = setTimeout(() => { holdI = setInterval(() => bump(row, dir), 90); }, 420);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => app.addEventListener(ev, stopHold));

  app.addEventListener('change', e => {
    const inp = e.target;
    const row = inp.closest('.stepper');
    if (row) {
      const k = row.dataset.field, [lo, hi] = LIMITS[k];
      const v = row.dataset.kind === 'count' ? parseInt(inp.value, 10) : parseTime(inp.value);
      if (Number.isFinite(v)) draft[k] = Math.min(hi, Math.max(lo, v));
      else toast('「1:30」または「90」の形で入力してください');
      inp.blur(); syncSteppers(); syncSummary();
    }
  });
  app.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'f-name') draft.name = t.value;
    if (t.dataset.menu !== undefined) { draft.menu[+t.dataset.menu] = t.value; syncSummary(); }
    if (t.id === 'f-vol') { draft.bgmVolume = +t.value; app.querySelector('#f-vol-v').textContent = t.value; }
  });
  app.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.dataset.menu !== undefined) {
      e.preventDefault();
      const i = +e.target.dataset.menu;
      if (i === draft.menu.length - 1 && e.target.value.trim()) { draft.menu.push(''); renderMenu(i + 1); }
      else e.target.blur();
    } else if (e.key === 'Enter' && e.target.matches('input')) e.target.blur();
  });

  const dirty = () => JSON.stringify(draft) !== original;
  const save = () => {
    draft.menu = draft.menu.map(s => s.trim()).filter(Boolean);
    if (!draft.name.trim()) draft.name = `${fmt(draft.work)} / ${fmt(draft.rest)} × ${draft.rounds}`;
    Presets.save(draft);
    toast('保存しました');
    go('#/');
  };

  app.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act, i = +b.dataset.i;
    if (act === 'save') save();
    else if (act === 'back') {
      if (!dirty() || await confirmSheet('変更を保存せずに戻りますか？', '保存せずに戻る')) go('#/');
    } else if (act === 'menu-add') { draft.menu.push(''); renderMenu(draft.menu.length - 1); }
    else if (act === 'menu-lib') {
      const names = await pickExercises();
      if (names.length) { draft.menu = draft.menu.filter(s => s.trim()).concat(names); renderMenu(); toast(`${names.length}種目を追加しました`); }
    }
    else if (act === 'menu-info') { const ex = findExercise(draft.menu[i]); if (ex) exerciseSheet(ex); }
    else if (act === 'menu-del') { draft.menu.splice(i, 1); renderMenu(); }
    else if (act === 'menu-up' && i > 0) { [draft.menu[i - 1], draft.menu[i]] = [draft.menu[i], draft.menu[i - 1]]; renderMenu(); }
    else if (act === 'menu-down' && i < draft.menu.length - 1) { [draft.menu[i + 1], draft.menu[i]] = [draft.menu[i], draft.menu[i + 1]]; renderMenu(); }
    else if (act === 'match') { draft.rounds = Math.min(99, draft.menu.filter(s => s.trim()).length); syncSteppers(); syncSummary(); }
    else if (act === 'track-del') { draft.tracks.splice(i, 1); renderTracks(); }
    else if (act === 'tracks') {
      await libraryP;
      if (!libraryLoaded) { toast('曲の一覧を読み込めませんでした。もう一度お試しください'); return; }
      library = await pickTracks(draft, library); renderTracks();
    }
    else if (act === 'dup') { const c = Presets.duplicate(draft.id); toast('複製しました'); if (c) go('#/edit/' + c.id); }
    else if (act === 'delete') {
      if (await confirmSheet(`「${draft.name || '無題'}」を削除しますか？`, '削除する')) { Presets.remove(draft.id); toast('削除しました'); go('#/'); }
    }
  });
}

/** 曲を選ぶシート。ライブラリから選ぶ／ファイルから取り込む。戻り値は最新のライブラリ */
async function pickTracks(draft, library) {
  const render = () => library.length
    ? library.map(t => `
        <button class="pick ${draft.tracks.includes(t.id) ? 'on' : ''}" data-act="noop" data-pick="${t.id}">
          <span class="pick-box">${icon('check')}</span>
          <span class="pick-name">${esc(t.name)}</span>
          ${t.bundled ? '<span class="tag">サンプル</span>' : `<span class="pick-size num">${mb(t.size)}</span>`}
        </button>`).join('')
    : `<p class="empty sm">まだ曲がありません。「ファイルから取り込む」で、iPhone の「ファイル」に保存した曲（mp3・m4a など）を追加できます。</p>`;
  const p = sheet({
    title: '曲を選ぶ',
    body: `<div class="pick-list">${render()}</div>
      <label class="add-row small file-btn">${icon('import')}<span>ファイルから取り込む</span>
        <input type="file" accept="audio/*,.mp3,.m4a,.aac,.wav" multiple hidden></label>`,
    actions: [{ label: '完了', act: 'done', kind: 'primary' }],
  });
  const wrap = lastSheet;
  const list = wrap.querySelector('.pick-list');
  wrap.addEventListener('click', e => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    const id = b.dataset.pick, k = draft.tracks.indexOf(id);
    if (k >= 0) draft.tracks.splice(k, 1); else draft.tracks.push(id);
    b.classList.toggle('on', k < 0);
  });
  wrap.querySelector('input[type=file]').addEventListener('change', async e => {
    const files = [...e.target.files];
    if (!files.length) return;
    toast('取り込み中…');
    for (const f of files) {
      try { const t = await Tracks.add(f); draft.tracks.push(t.id); }
      catch { toast(`「${f.name}」を取り込めませんでした`); }
    }
    library = await allTracks();
    list.innerHTML = render();
    toast(`${files.length}曲を取り込みました`);
    e.target.value = '';
  });
  await p;
  return library;
}

// ---------------------------------------------------------------- 実行
let wakeLock = null;
async function lockScreen() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } }
  catch { /* 非対応・拒否。画面の自動ロックは端末の設定に従う */ }
}
function unlockScreen() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }

let run = null; // テストから覗けるように外に置く

function renderRun(id) {
  const p = Presets.get(id);
  if (!p) return go('#/');
  const seq = buildSequence(p);
  const total = totalSeconds(seq);
  const settings = Settings.get();
  document.body.dataset.view = 'run';

  const st = { started: false, muted: false, hasBgm: false, activeMs: 0, runFrom: 0, segOpen: false, stopT: 0 }; // activeMs＝一時停止を除いた実働時間
  const timer = new Timer(seq, onEvent);
  run = { timer, seq, st };

  app.innerHTML = `
    <div class="run" data-phase="${seq[0].type}">
      <div class="run-fill" aria-hidden="true"></div>
      <header class="bar run-bar">
        <button class="icon-btn" data-act="stop" aria-label="終了">${icon('close')}</button>
        <div class="bar-title run-name">${esc(p.name)}</div>
        <div class="run-left"><span class="num" id="r-left">${fmt(total)}</span><small>残り</small></div>
      </header>
      <div class="strip" aria-hidden="true">${seq.map(s => `<i class="seg seg-${s.type}" style="flex:${s.dur}"><b></b></i>`).join('')}</div>
      <main class="run-main">
        <div class="phase"><span class="phase-en" id="r-phase-en"></span><span class="phase-ja" id="r-phase-ja"></span></div>
        <div class="exercise" id="r-ex"></div>
        <div class="ex-tip" id="r-tip"></div>
        <div class="digits num" id="r-digits" aria-live="off"></div>
        <div class="counters">
          <div class="counter"><small>ROUND</small><span class="num" id="r-round"></span></div>
          ${p.sets > 1 ? `<div class="counter"><small>SET</small><span class="num" id="r-set"></span></div>` : ''}
        </div>
        <div class="next" id="r-next"></div>
      </main>
      <footer class="run-controls">
        <button class="ctl" data-act="prev" aria-label="前へ">${icon('prev')}</button>
        <button class="ctl main" data-act="toggle" id="r-toggle" aria-label="開始">${icon('play')}</button>
        <button class="ctl" data-act="next" aria-label="次へ">${icon('next')}</button>
      </footer>
      <div class="run-music" id="r-music" hidden>
        <button class="music-btn" data-act="mute">${icon('music')}<span id="r-music-name"></span><span class="music-state" id="r-music-state">${icon('sound')}</span></button>
      </div>
      <div class="run-hint" id="r-hint">タップで開始</div>
    </div>`;

  const $ = s => app.querySelector(s);
  const root = $('.run'), digits = $('#r-digits'), segs = [...app.querySelectorAll('.seg b')];
  let lastDigits = '', lastIdx = -1;

  A.bgmLoad(p.tracks, p.bgmVolume / 100).then(ok => {
    if (!run || run.timer !== timer) return; // もう別の画面
    st.hasBgm = ok;
    // 読み込み前に開始されていたら、いま流す（拒まれたら次のタップで再開する）
    if (ok && timer.running && !st.muted) { A.bgmPlay(); setTimeout(checkAudio, 600); }
    if (ok) {
      $('#r-music').hidden = false;
      allTracks().then(l => { const t = p.tracks.map(id => l.find(x => x.id === id)).find(Boolean); $('#r-music-name').textContent = t ? t.name : ''; }).catch(() => {}); // プレイリストの順で最初の曲
    }
  });

  function paintPhase() {
    const ph = timer.phase;
    if (!ph) return;
    root.dataset.phase = ph.type;
    const [en, ja] = PHASE_LABEL[ph.type];
    $('#r-phase-en').textContent = en;
    $('#r-phase-ja').textContent = ja;
    const showEx = ph.type === PHASE.WORK ? ph.ex : '';
    $('#r-ex').textContent = showEx;
    $('#r-ex').hidden = !showEx;
    // 運動中はその種目のポイント、休憩中は次の種目の概要を一行で
    const exInfo = ph.type === PHASE.WORK ? findExercise(ph.ex) : null;
    const nextInfo = ph.type !== PHASE.WORK && ph.next ? findExercise(ph.next.ex) : null;
    const tip = exInfo ? exInfo.points[0] : nextInfo ? nextInfo.summary : '';
    $('#r-tip').textContent = tip;
    $('#r-tip').hidden = !tip;
    $('#r-round').innerHTML = `${pad2(ph.type === PHASE.PREPARE ? 0 : ph.round)}<em>/${pad2(p.rounds)}</em>`;
    if (p.sets > 1) $('#r-set').innerHTML = `${ph.set}<em>/${p.sets}</em>`;
    const nx = ph.next;
    $('#r-next').innerHTML = nx
      ? `<small>NEXT</small><span>${nx.ex ? esc(nx.ex) : `Round ${pad2(nx.round)}`}</span>`
      : `<small>NEXT</small><span>ラスト！</span>`;
    segs.forEach((b, i) => { b.style.transform = `scaleX(${i < timer.idx ? 1 : 0})`; });
    lastIdx = timer.idx;
  }

  function paint() {
    const now = clock();
    if (timer.idx !== lastIdx) paintPhase();
    const rem = timer.remaining(now);
    const d = fmt(Math.ceil(rem / 1000 - 1e-6));
    if (d !== lastDigits) {
      digits.textContent = d;
      digits.classList.toggle('long', d.length > 5);
      lastDigits = d;
      $('#r-left').textContent = fmt(Math.ceil(timer.totalRemaining(now) - 1e-6));
    }
    const ph = timer.phase;
    if (ph) {
      const frac = 1 - rem / (ph.dur * 1000);
      if (segs[timer.idx]) segs[timer.idx].style.transform = `scaleX(${frac})`;
      root.style.setProperty('--progress', frac.toFixed(4));
    }
  }

  function onEvent(type, data, opt = {}) {
    if (type === 'count') {
      A.duck(true);
      A.beep('short');
      digits.classList.remove('pulse'); void digits.offsetWidth; digits.classList.add('pulse');
    } else if (type === 'end') {
      const last = timer.idx === seq.length - 1;
      A.duck(true);
      A.beep(last ? 'finish' : 'long');
      setTimeout(() => A.duck(false), last ? 1800 : 1000);
    } else if (type === 'phase') {
      if (opt.silent) A.duck(false);
    } else if (type === 'finish') {
      finish();
    }
  }

  let loop = 0;
  let ticks = 0;
  const startLoop = () => {
    if (!loop) loop = setInterval(() => {
      timer.tick(clock());
      if (run && !timer.finished) paint();
      if (++ticks % 20 === 0) checkAudio(); // 2秒ごとに、音が止められていないかを見る
    }, 100);
  };
  const stopLoop = () => { clearInterval(loop); loop = 0; };

  function setToggle() {
    const b = $('#r-toggle');
    if (!b) return;
    b.innerHTML = icon(timer.running ? 'pause' : 'play');
    b.setAttribute('aria-label', timer.running ? '一時停止' : (st.started ? '再開' : '開始'));
    root.classList.toggle('paused', st.started && !timer.running);
    root.classList.toggle('idle', !st.started);
    $('#r-hint').textContent = st.started ? (timer.running ? '' : '一時停止中') : 'タップで開始';
  }

  function toggle() {
    if (timer.finished) return;
    if (timer.running) {
      timer.pause(clock());
      closeSegment();
      A.bgmPause(); A.duck(false);
    } else {
      // ここはタップの中。音の解錠と BGM の再生は同期的に呼ぶ（iPhone の制限）
      A.unlock();
      A.setBeepVolume(Settings.get().beepVolume / 100);
      if (st.hasBgm && !st.muted) A.bgmPlay();
      st.started = true;
      st.runFrom = clock(); st.segOpen = true;
      timer.start(clock());
      lockScreen();
      startLoop();
    }
    setToggle(); paint();
  }

  // 端末の時計が途中で補正されても、負や過大にならないよう区間の長さで抑える
  function closeSegment() { if (st.segOpen) { st.activeMs += Math.min(Math.max(0, clock() - st.runFrom), total * 1000); st.segOpen = false; } }

  function finish() {
    stopLoop();
    unlockScreen();
    st.stopT = setTimeout(() => A.bgmStop(), 2500);
    closeSegment();
    const secs = Math.round(st.activeMs / 1000);
    const works = seq.filter(s => s.type === PHASE.WORK).length;
    root.dataset.phase = 'done';
    root.querySelector('.run-main').innerHTML = `
      <div class="done">
        <div class="phase"><span class="phase-en">Complete</span><span class="phase-ja">お疲れさまでした</span></div>
        <div class="done-stats">
          <div class="counter"><small>TIME</small><span class="num">${fmt(secs)}</span></div>
          <div class="counter"><small>ROUNDS</small><span class="num">${works}</span></div>
        </div>
      </div>`;
    root.querySelector('.run-controls').innerHTML = `
      <button class="btn ghost" data-act="home">ホームへ</button>
      <button class="btn primary" data-act="again">もう一度</button>`;
    root.querySelector('#r-hint').textContent = '';
    root.querySelector('#r-left').textContent = fmt(0);
    segs.forEach(b => { b.style.transform = 'scaleX(1)'; });
    root.classList.remove('paused', 'idle');
  }

  // 着信・他アプリ・画面ロックの後、iOS は音を止めることがある。
  // 戻ったら再開を試み、だめなら「タップで音を戻す」と出して、次のタップで戻す
  const checkAudio = () => {
    if (!timer.running) return;
    $('#r-hint').textContent = A.audioInterrupted() ? '音が止まっています — 画面をタップ' : '';
  };
  const recoverAudio = () => {
    A.unlock();
    if (st.hasBgm && !st.muted) A.bgmPlay();
    setTimeout(checkAudio, 400);
  };
  const onVis = () => {
    if (document.visibilityState === 'visible' && timer.running) {
      lockScreen(); timer.tick(clock()); paint();
      recoverAudio();
    }
  };
  document.addEventListener('visibilitychange', onVis);

  const onClick = async e => {
    const b = e.target.closest('[data-act]');
    // 実行中のタップは、止まった音を戻す機会にする（iPhone はタップの中でしか再生を許さない）
    if (timer.running && A.audioInterrupted()) recoverAudio();
    // 画面のどこをタップしても開始できる（ボタン以外）
    if (!b) { if (!st.started && e.target.closest('.run-main')) toggle(); return; }
    const act = b.dataset.act;
    if (act === 'toggle') toggle();
    else if (act === 'next') { timer.next(clock()); A.duck(false); paint(); }
    else if (act === 'prev') { timer.prev(clock()); A.duck(false); paint(); }
    else if (act === 'mute') {
      st.muted = !st.muted;
      if (st.muted) A.bgmPause(); else if (timer.running) A.bgmPlay();
      $('#r-music-state').innerHTML = icon(st.muted ? 'mute' : 'sound');
      b.classList.toggle('off', st.muted);
    } else if (act === 'stop') {
      if (!st.started || timer.finished) return go('#/');
      const wasRunning = timer.running;
      if (wasRunning) toggle();
      if (await confirmSheet('トレーニングを終了しますか？', '終了する')) go('#/');
      else if (wasRunning) toggle();
    } else if (act === 'home') go('#/');
    else if (act === 'again') { route(); }
  };
  app.addEventListener('click', onClick);

  paintPhase(); paint(); setToggle();

  leave = () => {
    clearTimeout(st.stopT);
    stopLoop();
    timer.pause(clock());
    A.bgmStop(); A.duck(false);
    unlockScreen();
    document.removeEventListener('visibilitychange', onVis);
    app.removeEventListener('click', onClick);
    run = null;
  };
}

// ---------------------------------------------------------------- 種目ライブラリ
/** 画面の見出し（切り替えは下のタブバーが担う） */
function tabs(on, menuCount) {
  const [title, n] = on === 'menu' ? ['メニュー', menuCount ?? Presets.all().length] : ['種目', EXERCISES.length];
  return `
    <div class="page-head">
      <h1 class="page-title">${title}</h1>
      <span class="page-count num">${pad2(n)}</span>
    </div>`;
}

const LEVEL_NAME = ['', 'やさしい', 'ふつう', 'きつい'];
const levelBars = n => `<span class="lv" role="img" aria-label="強度 ${LEVEL_NAME[n]}">${[1, 2, 3].map(k => `<i class="${k <= n ? 'on' : ''}"></i>`).join('')}</span>`;
const FILTERS = [['all', 'すべて'], ...Object.entries(AREAS)];
let libFilter = 'all';
const filterEx = f => (f === 'all' ? EXERCISES : EXERCISES.filter(e => e.area === f || (f === 'core' && e.cat === 'core')));
const chips = (cur, attr) => `<div class="chips" role="group" aria-label="絞り込み">${FILTERS.map(([k, l]) =>
  `<button class="chip ${k === cur ? 'on' : ''}" data-act="noop" ${attr}="${k}" aria-pressed="${k === cur}">${l}</button>`).join('')}</div>`;

function exRow(e) {
  return `
    <li><button class="ex-row" data-go="#/ex/${e.id}">
      <span class="ex-main">
        <span class="ex-name">${esc(e.name)}</span>
        <span class="ex-parts">${esc(e.parts)}</span>
      </span>
      ${levelBars(e.level)}
      ${icon('chev')}
    </button></li>`;
}

function renderLibrary() {
  document.body.dataset.view = 'library';
  app.innerHTML = `
    <header class="bar">
      <div class="brand"><span class="brand-mark" aria-hidden="true"></span><span class="brand-name">CIRCUIT</span></div>
    </header>
    <main class="page">
      ${tabs('library')}
      <section class="group first">
        <h2 class="group-title"><span>01</span>おすすめメニュー</h2>
        <ul class="tpl-list">
          ${TEMPLATES.map(t => `
            <li class="tpl">
              <div class="tpl-main">
                <span class="tpl-name">${esc(t.name)}</span>
                <span class="tpl-spec num">${fmt(t.work)} / ${fmt(t.rest)} × ${t.rounds}${t.sets > 1 ? ` × ${t.sets}` : ''}<em>合計 ${fmt(totalSeconds(buildSequence(t)))}</em></span>
                <span class="tpl-desc">${esc(t.desc)}</span>
              </div>
              <button class="chip" data-act="tpl-add" data-key="${t.key}">追加</button>
            </li>`).join('')}
        </ul>
      </section>
      <section class="group">
        <h2 class="group-title"><span>02</span>種目</h2>
        ${chips(libFilter, 'data-filter')}
        <ol class="ex-list" id="ex-list"></ol>
        <p class="safety">${SAFETY}</p>
      </section>
    </main>`;
  const $list = app.querySelector('#ex-list');
  const paintList = () => { $list.innerHTML = filterEx(libFilter).map(exRow).join(''); };
  paintList();
  app.addEventListener('click', e => {
    const f = e.target.closest('[data-filter]');
    if (f) {
      libFilter = f.dataset.filter;
      app.querySelectorAll('[data-filter]').forEach(b => { b.classList.toggle('on', b === f); b.setAttribute('aria-pressed', b === f); });
      paintList();
      return;
    }
    const b = e.target.closest('[data-act="tpl-add"]');
    if (b) {
      const t = TEMPLATES.find(x => x.key === b.dataset.key);
      const saved = Presets.fromTemplate(t);
      toast(`「${saved.name}」をメニューに追加しました`);
    }
  });
}

/** 種目の説明（詳細画面とシートで共用） */
function exerciseBody(e) {
  return `
    <div class="ex-head">
      <span class="ex-cat">${CATS[e.cat] === AREAS[e.area] ? CATS[e.cat] : `${CATS[e.cat]} ・ ${AREAS[e.area]}`}</span>
      <h1 class="ex-title">${esc(e.name)}</h1>
      <div class="ex-meta"><span>${esc(e.parts)}</span><span class="ex-level">${levelBars(e.level)}${LEVEL_NAME[e.level]}</span></div>
    </div>
    ${e.image ? `<figure class="ex-figure"><img src="${esc(e.image)}" alt="${esc(e.name)} のやり方" loading="lazy"></figure>` : ''}
    <p class="ex-summary">${esc(e.summary)}</p>
    <h2 class="ex-h">やり方</h2>
    <ol class="ex-steps">${e.steps.map((t, i) => `<li><span class="num">${i + 1}</span><p>${esc(t)}</p></li>`).join('')}</ol>
    <h2 class="ex-h">ポイント</h2>
    <ul class="ex-bul ok">${e.points.map(t => `<li>${icon('check')}<span>${esc(t)}</span></li>`).join('')}</ul>
    <h2 class="ex-h">よくある間違い</h2>
    <ul class="ex-bul ng">${e.mistakes.map(t => `<li>${icon('close')}<span>${esc(t)}</span></li>`).join('')}</ul>
    <h2 class="ex-h">きついときは</h2>
    <p class="ex-easier">${esc(e.easier)}</p>
    ${e.note ? `<p class="ex-note">${esc(e.note)}</p>` : ''}`;
}

function renderExercise(id) {
  const e = getExercise(id);
  if (!e) return go('#/library');
  document.body.dataset.view = 'ex';
  app.innerHTML = `
    <header class="bar">
      <button class="icon-btn" data-go="#/library" aria-label="戻る">${icon('back')}</button>
      <div class="bar-title">種目</div>
      <span class="bar-spacer"></span>
    </header>
    <main class="page ex-page">
      ${exerciseBody(e)}
      <p class="safety">${SAFETY}</p>
    </main>
    <div class="dock"><button class="btn primary" data-act="add-to">${icon('plus')}<span>メニューに追加</span></button></div>`;
  app.addEventListener('click', async ev => {
    if (!ev.target.closest('[data-act="add-to"]')) return;
    const list = Presets.all().sort((a, b) => b.updated - a.updated);
    const act = await sheet({
      title: `「${e.name}」を追加するメニュー`,
      body: `<div class="pick-list">${list.map(p => `
        <button class="pick" data-act="p:${p.id}"><span class="pick-name">${esc(p.name)}</span><span class="pick-size">${p.menu.length}種目</span></button>`).join('')}</div>`,
      actions: [{ label: '新しいメニューを作る', act: 'new', kind: 'primary' }, { label: 'キャンセル', act: 'cancel', kind: 'ghost' }],
    });
    if (act === 'new') {
      const p = Presets.save({ name: e.name, menu: [e.name] });
      go('#/edit/' + p.id);
    } else if (act && act.startsWith('p:')) {
      const p = Presets.get(act.slice(2));
      if (p) {
        const saved = Presets.save({ ...p, menu: [...p.menu, e.name] });
        toast(`「${p.name}」に追加しました`);
        // 種目が回数より多くなったら、回数を合わせられるよう編集画面へ
        if (saved.menu.length > saved.rounds) go('#/edit/' + saved.id);
      }
    }
  });
}

/** 種目を1つ見るだけのシート（編集画面から） */
function exerciseSheet(e) {
  return sheet({ body: `<div class="ex-sheet">${exerciseBody(e)}</div>`, actions: [{ label: '閉じる', act: 'close', kind: 'ghost' }] });
}

/** ライブラリから複数選ぶシート。選んだ順に種目名を返す */
async function pickExercises() {
  const chosen = [];
  let filter = 'all';
  const row = e => {
    const k = chosen.indexOf(e.name);
    return `
      <div class="ex-pick ${k >= 0 ? 'on' : ''}">
        <button class="pick-hit" data-act="noop" data-ex="${esc(e.name)}" aria-pressed="${k >= 0}">
          <span class="pick-box">${k >= 0 ? `<span class="num">${k + 1}</span>` : ''}</span>
          <span class="pick-name">${esc(e.name)}<small>${esc(e.parts)}</small></span>
          ${levelBars(e.level)}
        </button>
        <button class="icon-btn sm" data-act="noop" data-info="${e.id}" aria-label="${esc(e.name)} のやり方を見る">${icon('info')}</button>
      </div>`;
  };
  const p = sheet({
    title: '種目を選ぶ',
    body: `<div class="pick-top">${chips(filter, 'data-pf')}</div><div class="pick-list" id="pick-ex"></div>
      <p class="group-note">選んだ順に、メニューの最後へ追加します。</p>`,
    actions: [{ label: '追加する', act: 'done', kind: 'primary' }, { label: 'キャンセル', act: 'cancel', kind: 'ghost' }],
  });
  const wrap = lastSheet;
  const body = wrap.querySelector('.sheet-body');
  const $top = wrap.querySelector('.pick-top');
  const $l = wrap.querySelector('#pick-ex');
  const $done = wrap.querySelector('[data-act="done"]');
  const paint = () => {
    $l.innerHTML = filterEx(filter).map(row).join('');
    $done.textContent = chosen.length ? `${chosen.length}種目を追加する` : '追加する';
  };
  paint();
  wrap.addEventListener('click', ev => {
    const f = ev.target.closest('[data-pf]');
    if (f) {
      filter = f.dataset.pf;
      wrap.querySelectorAll('[data-pf]').forEach(b => { b.classList.toggle('on', b === f); b.setAttribute('aria-pressed', b === f); });
      paint(); return;
    }
    const inf = ev.target.closest('[data-info]');
    if (inf) { // 一覧の上に説明を重ねて見せる（選んだ状態は保つ）
      const e = getExercise(inf.dataset.info);
      const box = document.createElement('div');
      box.className = 'ex-inline';
      box.innerHTML = `<button class="text-btn" data-act="noop" data-back>${icon('back')}<span>一覧に戻る</span></button>${exerciseBody(e)}`;
      $top.hidden = true; $l.hidden = true;
      body.prepend(box);
      box.querySelector('[data-back]').addEventListener('click', () => { box.remove(); $top.hidden = false; $l.hidden = false; });
      return;
    }
    const b = ev.target.closest('[data-ex]');
    if (b) {
      const n = b.dataset.ex, k = chosen.indexOf(n);
      if (k >= 0) chosen.splice(k, 1); else chosen.push(n);
      paint();
    }
  });
  return (await p) === 'done' ? chosen : [];
}

// ---------------------------------------------------------------- 設定
async function renderSettings() {
  const s = Settings.get();
  document.body.dataset.view = 'settings';
  app.innerHTML = `
    <header class="bar">
      <div class="brand"><span class="brand-mark" aria-hidden="true"></span><span class="brand-name">CIRCUIT</span></div>
    </header>
    <main class="page settings">
      <div class="page-head"><h1 class="page-title">設定</h1></div>
      <section class="group">
        <h2 class="group-title"><span>01</span>テーマ</h2>
        <div class="theme-pick">
          ${Object.entries(THEMES).map(([k, t]) => `
            <button class="theme-card ${s.theme === k ? 'on' : ''}" data-theme-pick="${k}" data-theme="${k}" aria-pressed="${s.theme === k}">
              <span class="tc-preview">
                <span class="tc-phase">Work</span>
                <span class="tc-digits num">0:40</span>
                <span class="tc-bar"><i></i></span>
              </span>
              <span class="tc-name">${t.name}</span>
              <span class="tc-sub">${t.sub}</span>
            </button>`).join('')}
        </div>
      </section>

      <section class="group">
        <h2 class="group-title"><span>02</span>合図の音</h2>
        <div class="row slider-row">
          <div class="row-label"><span>音量</span></div>
          <input type="range" id="s-beep" min="0" max="100" step="5" value="${s.beepVolume}" aria-label="合図の音量">
          <span class="num slider-val" id="s-beep-v">${s.beepVolume}</span>
        </div>
        <button class="add-row small" data-act="test-beep">${icon('sound')}<span>試しに鳴らす（ピ・ピ・ピ・ピー）</span></button>
      </section>

      <section class="group">
        <h2 class="group-title"><span>03</span>曲ライブラリ</h2>
        <ol class="track-list" id="lib"></ol>
        <label class="add-row small file-btn">${icon('import')}<span>ファイルから取り込む</span>
          <input type="file" id="s-import" accept="audio/*,.mp3,.m4a,.aac,.wav" multiple hidden></label>
        <p class="group-note" id="s-usage"></p>
      </section>

      <section class="group">
        <h2 class="group-title"><span>04</span>iPhone で使うときは</h2>
        <ul class="tips">
          <li>トレーニング中は画面が消えないようにしています。消えてしまう場合は「設定 → 画面表示と明るさ → 自動ロック」を長めにしてください。</li>
          <li>曲は「ファイル」アプリに保存した音楽ファイルを取り込めます。ミュージックアプリの曲（Apple Music など）は取り込めません。</li>
          <li>取り込んだ曲と設定はこの iPhone の中だけに保存され、外部には送られません。</li>
        </ul>
      </section>
      <p class="version">CIRCUIT v${VERSION}</p>
    </main>`;

  const $lib = app.querySelector('#lib');
  const urls = {}; // 試聴用。タップの中で同期的に再生するため先に作る
  const freeUrls = () => { for (const k in urls) { if (urls[k].startsWith('blob:')) URL.revokeObjectURL(urls[k]); delete urls[k]; } };
  const refresh = async () => {
    const here = app; // 読み込みを待つ間に別の画面へ移ったら、何もしない
    const l = await allTracks().catch(() => []);
    if (here !== app) return;
    freeUrls();
    for (const t of l) {
      if (t.bundled) { urls[t.id] = t.url; continue; }
      const b = await Tracks.blob(t.id).catch(() => null); if (b) urls[t.id] = URL.createObjectURL(b);
    }
    if (here !== app) { freeUrls(); return; }
    $lib.innerHTML = l.length ? l.map(t => `
      <li class="track-item">
        <button class="icon-btn sm" data-act="preview" data-id="${t.id}" aria-label="試聴">${icon('play')}</button>
        <span class="track-name">${esc(t.name)}${t.credit ? `<small class="credit">${esc(t.credit)}</small>` : ''}</span>
        ${t.bundled ? `<span class="tag">サンプル</span>`
          : `<span class="pick-size num">${mb(t.size)}</span>
        <button class="icon-btn sm" data-act="lib-del" data-id="${t.id}" data-name="${esc(t.name)}" aria-label="削除">${icon('trash')}</button>`}
      </li>`).join('') : `<li class="track-empty">曲はまだありません</li>`;
    const own = l.filter(t => !t.bundled);
    const used = own.reduce((a, t) => a + t.size, 0);
    app.querySelector('#s-usage').textContent = own.length ? `取り込んだ曲 ${own.length}曲・${mb(used)}` : '';
  };
  refresh();

  app.addEventListener('input', e => {
    if (e.target.id === 's-beep') {
      app.querySelector('#s-beep-v').textContent = e.target.value;
      Settings.set({ beepVolume: +e.target.value });
    }
  });
  app.addEventListener('change', async e => {
    if (e.target.id !== 's-import') return;
    const files = [...e.target.files];
    toast('取り込み中…');
    for (const f of files) { try { await Tracks.add(f); } catch { toast(`「${f.name}」を取り込めませんでした`); } }
    e.target.value = '';
    await refresh();
    toast(`${files.length}曲を取り込みました`);
  });
  app.addEventListener('click', async e => {
    const tp = e.target.closest('[data-theme-pick]');
    if (tp) {
      const t = tp.dataset.themePick;
      Settings.set({ theme: t }); applyTheme(t);
      app.querySelectorAll('[data-theme-pick]').forEach(b => { b.classList.toggle('on', b === tp); b.setAttribute('aria-pressed', b === tp); });
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'test-beep') {
      A.unlock(); A.setBeepVolume(Settings.get().beepVolume / 100);
      [0, 1000, 2000].forEach(t => setTimeout(() => A.beep('short'), t));
      setTimeout(() => A.beep('long'), 3000);
    } else if (b.dataset.act === 'preview') { A.preview(urls[b.dataset.id]); }
    else if (b.dataset.act === 'lib-del') {
      if (await confirmSheet(`「${b.dataset.name}」を削除しますか？`, '削除する')) { A.stopPreview(); await Tracks.remove(b.dataset.id); refresh(); toast('削除しました'); }
    }
  });
  leave = () => { A.stopPreview(); freeUrls(); };
}

// ---------------------------------------------------------------- 起動
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g) { e.preventDefault(); go(g.getAttribute('data-go')); }
});
window.addEventListener('hashchange', route);

applyTheme(Settings.get().theme);
requestPersist();
route();

if ('serviceWorker' in navigator && !TEST && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // 起動のたびに、同梱曲で未保存のものを裏でそろえてもらう（本体の更新とは切り離してある）
  navigator.serviceWorker.ready.then(r => { if (r.active) r.active.postMessage('sync-music'); }).catch(() => {});
  // 新しい版が有効になったら読み直す（旧版の HTML と新版の部品が混ざらないように）。
  // 初回の導入時と、トレーニング中は読み直さない（中断させない）
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  const reloadWhenIdle = () => {
    if (reloaded) return;
    // 一覧・設定画面にいるときだけ読み直す。編集中（未保存）やトレーニング中は、画面を移るまで待つ
    const v = document.body.dataset.view;
    if (!(v === 'home' || v === 'settings') || document.querySelector('.sheet-wrap')) {
      window.addEventListener('hashchange', reloadWhenIdle, { once: true });
      return;
    }
    reloaded = true; location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) reloadWhenIdle(); });
}

if (TEST) {
  window.__ct = {
    setClock(fn) { clock = fn; },
    get run() { return run; },
    audioLog: A.log,
    bgmPlaying: A.bgmPlaying,
    Presets, Settings, Tracks, VERSION,
  };
}
