// タイマーの中核。DOM にも音にも触らない（node で単体テストできるようにするため）。

export const PHASE = { PREPARE: 'prepare', WORK: 'work', REST: 'rest', SETREST: 'setrest' };

const clampInt = (v, lo, hi, dflt) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
};

/** 保存値を正規化する。壊れた値・欠けた値は既定で埋める */
export function normalizePreset(p = {}) {
  return {
    id: p.id || ('p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
    name: (p.name || '').toString().trim() || '新しいメニュー',
    prepare: clampInt(p.prepare, 0, 600, 10),
    work: clampInt(p.work, 1, 3600, 40),
    rest: clampInt(p.rest, 0, 3600, 20),
    rounds: clampInt(p.rounds, 1, 99, 8),
    sets: clampInt(p.sets, 1, 20, 1),
    setRest: clampInt(p.setRest, 0, 3600, 60),
    menu: Array.isArray(p.menu) ? p.menu.map(s => String(s).trim()).filter(Boolean).slice(0, 50) : [],
    tracks: Array.isArray(p.tracks) ? p.tracks.filter(t => typeof t === 'string') : [],
    bgmVolume: clampInt(p.bgmVolume, 0, 100, 70),
    updated: p.updated || Date.now(),
  };
}

/**
 * 設定から区間の並びを作る。
 * 準備 → [運動 → 休憩]×回数（最終回の後は休憩なし）→ セット間休憩 → … → 終了
 * 種目は回ごとにメニューを先頭から順に割り当て、メニューが尽きたら先頭に戻る。
 */
export function buildSequence(preset) {
  const p = normalizePreset(preset);
  const ex = r => (p.menu.length ? p.menu[(r - 1) % p.menu.length] : '');
  const seq = [];
  if (p.prepare > 0) seq.push({ type: PHASE.PREPARE, dur: p.prepare, set: 1, round: 1, ex: '' });
  for (let s = 1; s <= p.sets; s++) {
    for (let r = 1; r <= p.rounds; r++) {
      seq.push({ type: PHASE.WORK, dur: p.work, set: s, round: r, ex: ex(r) });
      const lastRound = r === p.rounds;
      const lastSet = s === p.sets;
      if (!lastRound) {
        if (p.rest > 0) seq.push({ type: PHASE.REST, dur: p.rest, set: s, round: r, ex: '' });
      } else if (!lastSet) {
        const d = p.setRest > 0 ? p.setRest : p.rest;
        if (d > 0) seq.push({ type: PHASE.SETREST, dur: d, set: s, round: r, ex: '' });
      }
    }
  }
  // 各区間に「次の運動」を持たせる（休憩中の予告表示用）
  let next = null;
  for (let i = seq.length - 1; i >= 0; i--) {
    seq[i].next = next;
    if (seq[i].type === PHASE.WORK) next = { ex: seq[i].ex, set: seq[i].set, round: seq[i].round };
  }
  return seq;
}

export const totalSeconds = seq => seq.reduce((a, s) => a + s.dur, 0);

export function fmt(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** "1:30" / "90" / "1:00:00" を秒に。読めなければ null */
export function parseTime(str) {
  const t = String(str).trim().replace(/[：]/g, ':').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  if (!/^\d+(:\d{1,2}){0,2}$/.test(t)) return null;
  return t.split(':').map(Number).reduce((a, n) => a * 60 + n, 0);
}

/**
 * 進行役。時刻は外から渡す（now）。tick を回すと事象を emit する。
 *   'count'  残り 3・2・1 秒になった瞬間（ピ）
 *   'end'    区間が終わった瞬間（ピー）
 *   'phase'  新しい区間に入った
 *   'finish' 全区間を終えた
 * 時刻は区間の終了時刻を積み上げて持つので、tick の間隔が揺れても誤差が累積しない。
 * アプリから離れて戻ったときは、過ぎた区間を音なしで追いつく（1秒以上遅れた分は鳴らさない）。
 */
export class Timer {
  constructor(seq, emit = () => {}) {
    this.seq = seq;
    this.emit = emit;
    this.idx = 0;
    this.running = false;
    this.finished = false;
    this.phaseEnd = 0;        // 実行中：この区間が終わる時刻（ms）
    this.remainMs = seq.length ? seq[0].dur * 1000 : 0; // 停止中：残り
    this.lastCount = Infinity;
  }
  get phase() { return this.seq[this.idx] || null; }
  remaining(now) { return this.running ? Math.max(0, this.phaseEnd - now) : this.remainMs; }
  /** 全体の残り秒（表示用） */
  totalRemaining(now) {
    let ms = this.remaining(now);
    for (let i = this.idx + 1; i < this.seq.length; i++) ms += this.seq[i].dur * 1000;
    return ms / 1000;
  }
  start(now) {
    if (this.finished || this.running || !this.seq.length) return;
    this.running = true;
    this.phaseEnd = now + this.remainMs;
    if (this.idx === 0 && this.remainMs === this.seq[0].dur * 1000) this.emit('phase', this.phase);
  }
  pause(now) {
    if (!this.running) return;
    this.remainMs = Math.max(0, this.phaseEnd - now);
    this.running = false;
  }
  tick(now) {
    if (!this.running) return;
    let guard = 0;
    while (this.running && guard++ < 10000) {
      const rem = this.phaseEnd - now;
      const ph = this.phase;
      if (rem > 0) {
        const secLeft = Math.ceil(rem / 1000);
        if (secLeft <= 3 && secLeft < ph.dur && secLeft < this.lastCount) {
          this.lastCount = secLeft;
          this.emit('count', secLeft);
        }
        return;
      }
      const late = -rem > 1000; // 1秒以上遅れた＝裏にいた。追いつくだけで鳴らさない
      if (!late) this.emit('end', ph);
      this._enter(this.idx + 1, this.phaseEnd, late);
    }
  }
  _enter(i, startAt, silent = false) {
    this.lastCount = Infinity;
    if (i >= this.seq.length) {
      this.idx = this.seq.length - 1;
      this.running = false;
      this.finished = true;
      this.remainMs = 0;
      this.emit('finish', null);
      return;
    }
    this.idx = i;
    const d = this.seq[i].dur * 1000;
    if (this.running) this.phaseEnd = startAt + d; else this.remainMs = d;
    this.emit('phase', this.phase, { silent });
  }
  next(now) {
    if (this.finished) return;
    this._enter(this.idx + 1, now);
  }
  /** 区間の頭から2秒以上経っていれば頭へ、そうでなければ一つ前へ */
  prev(now) {
    if (this.finished || !this.seq.length) return;
    const elapsed = this.phase.dur * 1000 - this.remaining(now);
    this._enter(elapsed > 2000 || this.idx === 0 ? this.idx : this.idx - 1, now);
  }
}
