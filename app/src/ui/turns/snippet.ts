import { CONFIG, NAME_TARGET_LABELS, clipName, type Suggester } from '../../logic';
import { snipResultOf, snipUsed, type SnipResult } from '../../logic/match';
import { h } from '../dom';
import { icon, wave } from '../kit';
import { appleCredit } from '../hostScreens';
import { bigButton, errorLine, phoneScreen, resultRow, songCard, stateRow, youSaid } from '../phoneKit';
import { createGuessBox } from '../guessBox';
import { suggesterFor } from '../names';
import { othersBlock, songTop, startOrTap, type TurnGameScreens, type TurnSongDeps } from './kit';
import type { AnswerRes } from './types';

/**
 * Snippet in turns: the party phone's answer screen, played alone. A short countdown, then the 1-second clip and its
 * answer window, then (after a pass or a wrong guess) a short pause and the next, longer clip. One guess or pass per
 * clip; a window that runs out counts as a pass. A reload resumes on the next clip not yet used (StartedSong.partial).
 * The result shows which clip each player needed.
 */
const C = CONFIG.snippet;
const lastStage = () => C.clipSeconds.length - 1;
const clipMs = (stage: number) => (C.clipSeconds[stage] ?? 0) * 1000;
const pts = (stage: number) => (C.points[stage] ?? 0).toLocaleString('en-US');
const nb = (s: string) => s.replace('-', '‑');

type Phase =
  | { kind: 'ready'; until: number }
  | { kind: 'live'; zero: number; clipEnd: number; windowEnd: number }
  | { kind: 'sending' }
  | { kind: 'done' };

type Ok = Extract<AnswerRes, { ok: true }>;

function snipWords(r: unknown) {
  const x = snipResultOf(r);
  if (x.got !== null) return { said: nb(clipName(x.got)), word: '', kind: 'correct' as const };
  return { said: 'missed', word: '', kind: x.tries.length ? 'miss' as const : 'none' as const };
}

export function snippetSong(d: TurnSongDeps) {
  const { view, song, now } = d;
  const target = view.settings.nameTarget;
  let stopped = false;
  let prev: SnipResult = snipResultOf(song.partial);
  let stage = snipUsed(prev) + 1;
  let phase: Phase = { kind: 'ready', until: now() };
  let gen = 0;
  let note: { text: string; kind: 'wrong' | 'muted' } | null = null;
  let suggester: Suggester | null = null;
  const t0 = now() - song.elapsedMs;
  void suggesterFor(target).then((s) => { suggester = s; }).catch(() => undefined);

  const passBtn = h('button', { class: 'pbtn secondary sn-pass', type: 'button', 'data-action': 'pass', onclick: () => void send({ stage, pass: true }) }, 'Pass, play more') as HTMLButtonElement;
  const box = createGuessBox({
    label: NAME_TARGET_LABELS[target], placeholder: target === 'artist' ? 'Who sings it?' : 'What’s the song called?',
    suggest: (typed) => suggester?.suggest(typed) ?? [],
    exact: (typed) => suggester?.exact(typed) ?? null,
    onSubmit: (text) => void send({ stage, text }),
    submitLabel: 'Lock in', extra: passBtn,
  });
  const timerNum = h('span', { class: 'n', 'data-countdown': '' });
  const timerFill = h('span', {});
  const subLine = h('span', { class: 'ph-playing', 'data-playing': '' });
  const pointsLine = h('div', { class: 'bz-points', 'data-points-now': '' });
  const tapSlot = h('div', { class: 'tb-tap' });
  const message = errorLine('', { 'data-message': 'answer' });
  message.hidden = true;
  const steps = h('ol', { class: 'sn-steps', 'aria-label': 'Clips' },
    ...C.clipSeconds.map((secs, i) => h('li', { 'data-step': String(i) }, h('b', {}, `${secs}s`), h('span', {}, pts(i)))));

  d.root.replaceChildren(phoneScreen('answer', {
    cls: 'bz sn',
    attrs: { 'data-turn': 'snippet', 'data-snippet': '' },
    head: [
      songTop(view, song.index),
      stateRow(target === 'artist' ? 'Name the artist' : 'Name the song', subLine,
        h('div', { class: 'timer-box', role: 'timer' }, timerNum, h('span', { class: 'u' }, 'sec'))),
      h('div', { class: 'timer-bar', role: 'progressbar', 'aria-label': 'Time left' }, timerFill),
      box.el,
    ],
    body: [tapSlot, message, h('div', { class: 'bz-now' }, steps, pointsLine,
      h('p', { class: 'ph-hint center' }, 'One answer or pass per clip. The shorter the clip, the more points.'))],
  }));

  const ticker = setInterval(() => tick(), 100);

  function tick() {
    if (stopped) return;
    if (phase.kind === 'live' && now() >= phase.windowEnd - CONFIG.guessing.autoSendMs) {
      // Time is nearly up on this clip: send what is typed, or pass when the box is empty.
      const typed = box.pick();
      if (typed) void send({ stage, text: typed }, true); else if (now() >= phase.windowEnd) void send({ stage, pass: true }, true);
      if (typed || now() >= phase.windowEnd) return;
    }
    paint();
  }

  function paint() {
    for (const li of steps.querySelectorAll<HTMLElement>('[data-step]')) {
      const n = Number(li.dataset.step);
      li.classList.toggle('on', n === stage);
      li.classList.toggle('done', n < stage);
    }
    const secs = C.clipSeconds[stage] ?? 0;
    const live = phase.kind === 'live';
    if (phase.kind === 'ready') {
      const n = Math.max(1, Math.ceil((phase.until - now()) / 1000));
      timerNum.textContent = String(n);
      timerFill.style.width = '100%';
      subLine.replaceChildren(icon('clock', 18), stage === 0 ? 'Get ready' : `Next clip: ${secs} seconds`);
      pointsLine.textContent = `${secs}-second clip next · ${pts(stage)} points`;
    } else if (phase.kind === 'live') {
      const t = now();
      const left = Math.max(0, phase.windowEnd - t);
      timerNum.textContent = String(Math.ceil(left / 1000));
      timerFill.style.width = `${Math.min(100, (left / (phase.windowEnd - phase.zero)) * 100).toFixed(1)}%`;
      const on = t < phase.clipEnd ? 'clip' : 'window';
      if (subLine.dataset.on !== on) {
        subLine.dataset.on = on;
        subLine.replaceChildren(...(on === 'clip' ? [wave('small'), `${secs}-second clip playing`] : [icon('clock', 18), 'Answer now']));
      }
      pointsLine.textContent = `Worth ${pts(stage)} points`;
    }
    if (!live) delete subLine.dataset.on;
    const wasOff = passBtn.disabled;
    passBtn.disabled = !live;
    if (phase.kind === 'sending') box.setDisabled(true, 'Checking…');
    else if (!live) box.setDisabled(true, phase.kind === 'ready' ? 'Get ready' : 'Done');
    else box.setDisabled(false);
    if (phase.kind === 'sending') box.setStatus('Checking…', 'muted');
    else box.setStatus(note?.text ?? '', note?.kind);
    if (live && wasOff) box.focus();
  }

  /** Wait (countdown or the pause before a longer clip), then play this stage's clip; its window runs from there. */
  function beginStage(first: boolean) {
    if (stage > lastStage()) { void send({ giveUp: true }); return; }
    const my = ++gen;
    const until = now() + (first ? C.countdownMs : C.nextClipMs);
    phase = { kind: 'ready', until };
    paint();
    const len = clipMs(stage);
    void startOrTap(tapSlot, () => d.sound.segment({ url: song.clipUrl, offsetSeconds: C.clipStartSeconds, startAt: until, lengthMs: len }), d.skip).then((zero) => {
      const startAt = Math.max(zero, until);
      const go = () => {
        if (stopped || my !== gen || phase.kind !== 'ready') return;
        phase = { kind: 'live', zero: startAt, clipEnd: startAt + len, windowEnd: startAt + len + C.windowSeconds * 1000 };
        paint();
      };
      // A player that reports a zero still ahead (the clip is scheduled): open the box when it sounds.
      if (startAt > now()) setTimeout(go, startAt - now()); else go();
    });
  }

  async function send(input: Record<string, unknown>, timedOut = false) {
    if (stopped || phase.kind === 'sending' || phase.kind === 'done') return;
    gen++;
    phase = { kind: 'sending' };
    message.hidden = true;
    d.sound.stop();
    paint();
    const elapsed = Math.max(0, Math.round(now() - t0));
    let r: AnswerRes = { ok: false, reason: 'network' };
    for (let attempt = 0; attempt < 3 && !stopped; attempt++) {
      r = await d.answer(input, elapsed);
      if (r.ok || r.reason !== 'network') break;
    }
    if (stopped) return;
    if (!r.ok) {
      phase = { kind: 'done' };
      message.querySelector('.ph-error-text')!.textContent = 'That did not go through. Check your connection and try again.';
      const retry = bigButton('Try again', { 'data-action': 'retry' }, 'secondary', () => {
        retry.remove();
        phase = { kind: 'ready', until: now() };
        void send(input, timedOut);
      });
      message.append(retry);
      message.hidden = false;
      paint();
      return;
    }
    if (r.final && r.played) { phase = { kind: 'done' }; result(r); return; }
    const before = stage;
    prev = snipResultOf(r.r);
    stage = snipUsed(prev) + 1;
    const mine = prev.tries.find((t) => t.stage === before);
    note = !mine ? null
      : mine.pass ? { text: timedOut ? 'Time’s up on that clip. Here comes a longer one.' : 'Passed. Here comes a longer clip.', kind: 'muted' }
      : { text: 'Not it. Try again on the next clip.', kind: 'wrong' };
    if (mine && !mine.pass) box.clear();
    beginStage(false);
  }

  function result(out: Ok) {
    clearInterval(ticker);
    box.destroy();
    const played = out.played!;
    const res = snipResultOf(out.r);
    const label = NAME_TARGET_LABELS[target];
    const rows = res.tries.map((t) => {
      const clip = `${C.clipSeconds[t.stage] ?? '?'}s clip`;
      const attrs = { 'data-try': String(t.stage) };
      if (t.pass) return resultRow({ kind: 'none', label: `${clip} · ${label}`, word: 'Passed', points: '0', attrs });
      return resultRow({
        kind: t.right ? 'correct' : 'miss', label: youSaid(clip, t.text), word: t.right ? 'Correct' : 'Not it',
        points: t.right ? `+${out.points}` : '0', attrs,
      });
    });
    if (!rows.length) rows.push(resultRow({ kind: 'none', label, word: 'No answer in time', points: '0' }));
    const headline = res.got !== null ? `Got it on the ${nb(clipName(res.got))}` : 'Missed this one';
    const next = bigButton(d.nextLabel, { 'data-action': 'next' }, 'primary', () => { d.sound.stop(); d.next(out.view); });
    d.root.replaceChildren(phoneScreen('result', {
      head: [songTop(out.view, song.index), stateRow('Song result', `+${out.points} this song`)],
      body: [
        songCard(played.song),
        appleCredit(played.song.title, played.song.artists),
        h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result', 'data-got': res.got === null ? 'missed' : String(res.got) },
          h('div', { class: 'ph-card-head' }, h('span', { class: 'ph-card-label' }, headline)), ...rows),
        othersBlock(out.view, played, (r) => snipWords(r)),
      ],
      foot: next,
      attrs: { 'data-turn': 'snippet' },
    }));
  }

  if (song.elapsedMs >= song.limitMs || stage > lastStage()) void send({ giveUp: true });
  else beginStage(true);

  return { stop() { stopped = true; gen++; clearInterval(ticker); box.destroy(); } };
}

export const snippetScreens: TurnGameScreens = {
  game: 'snippet',
  song: snippetSong,
  short: (r, points) => {
    const x = snipResultOf(r);
    return x.got === null ? 'missed' : `${C.clipSeconds[x.got] ?? '?'}s · +${points}`;
  },
};
