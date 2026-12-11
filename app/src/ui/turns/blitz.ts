import { CONFIG, NAME_TARGET_LABELS, blitzPoints, type Suggester } from '../../logic';
import { bzResultOf, type BzTry } from '../../logic/match';
import { h } from '../dom';
import { wave } from '../kit';
import { appleCredit } from '../hostScreens';
import { bigButton, phoneScreen, phoneTimer, resultRow, songCard, stateRow, youSaid } from '../phoneKit';
import { createGuessBox } from '../guessBox';
import { suggesterFor } from '../names';
import { endsAt, othersBlock, songTop, startOrTap, type TurnGameScreens, type TurnSongDeps } from './kit';
import type { AnswerRes } from './types';
import './blitz.css';

/**
 * Blitz in turns: a ghost race. The clip plays on this phone for the song's time (from CONFIG.blitz.clipStartSeconds
 * into the preview); the timer and the answer times start when the sound does. Each try is one answer call; after a
 * miss the box waits CONFIG.blitz.lockoutMs. At time-up the phone sends `{ giveUp: true }`. The result shows the song,
 * my tries and everyone else's time on it ("Sam · 6.8 s" or "missed").
 * A reload mid-song resumes on the server's clock with the earlier tries (`song.partial`).
 */

/** "6.8 s". */
const secs = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

type Ok = Extract<AnswerRes, { ok: true }>;

export function blitzSong(d: TurnSongDeps) {
  const { view, song, now } = d;
  const target = view.settings.nameTarget;
  const seconds = view.settings.blitzSeconds;
  const limit = song.limitMs;
  const remaining = Math.max(0, limit - song.elapsedMs);
  let tries: BzTry[] = bzResultOf(song.partial).tries;
  let stopped = false;
  let busy = false;
  let done = false;
  let timeUp = false;
  let startedAt: number | null = null;
  let cutoff: ReturnType<typeof setTimeout> | undefined;
  let autoSent = false;
  let suggester: Suggester | null = null;
  void suggesterFor(target).then((s) => { suggester = s; }, () => undefined);

  let endAt = now() + remaining;
  const timer = phoneTimer(() => endsAt(endAt), limit / 1000, now);
  /** Answer time from the song's start: the time gone before this visit, plus this phone's own since its sound began. */
  const elapsed = () => Math.min(limit, song.elapsedMs + (startedAt === null ? 0 : Math.max(0, now() - startedAt)));

  const box = createGuessBox({
    label: NAME_TARGET_LABELS[target],
    placeholder: target === 'artist' ? 'Who sings it?' : 'What’s the song called?',
    suggest: (typed) => suggester?.suggest(typed) ?? [],
    exact: (typed) => suggester?.exact(typed) ?? null,
    onSubmit: (text) => void tryText(text),
  });
  const pointsLine = h('div', { class: 'bz-points', 'data-points-now': '' });
  const tapSlot = h('div', { class: 'tb-tap' });
  const retrySlot = h('div', { class: 'tbz-retry' });
  const paintPoints = () => { pointsLine.textContent = `Up to ${blitzPoints(elapsed(), seconds)} points`; };
  const ticker = setInterval(() => {
    paintPoints();
    // Just before time runs out, send what is typed (if anything), once, so a half-sent answer still counts.
    if (!autoSent && startedAt !== null && !busy && !done && !timeUp && now() >= endAt - CONFIG.guessing.autoSendMs) {
      autoSent = true;
      box.autoSend();
    }
  }, 100);
  const triesLine = () => {
    const left = CONFIG.blitz.maxTries - tries.length;
    if (tries.length === 0) box.setStatus('');
    else box.setStatus(left === 1 ? 'Not it. Last try!' : `Not it. ${left} tries left.`, 'wrong');
  };

  d.root.replaceChildren(phoneScreen('answer', {
    cls: 'bz',
    head: [songTop(view, song.index), stateRow(target === 'artist' ? 'Name the artist' : 'Name the song', timer.status, timer.box), timer.bar, box.el],
    body: [
      tapSlot,
      h('div', { class: 'bz-now' }, wave('phone'), pointsLine,
        h('p', { class: 'ph-hint center' }, `Faster answers score more. ${CONFIG.blitz.maxTries} tries, close spelling is fine.`)),
      retrySlot,
    ],
    attrs: { 'data-turn': 'blitz' },
  }));
  paintPoints();
  box.setDisabled(true, 'Get ready');
  triesLine();

  /** One answer call, retried on a network failure. Null when it did not go through. */
  async function call(input: unknown, ms: number): Promise<Ok | null> {
    for (let attempt = 0; attempt < 3 && !stopped; attempt++) {
      const r = await d.answer(input, Math.round(ms));
      if (r.ok) return r;
      if (r.reason !== 'network') break;
    }
    return null;
  }

  async function tryText(text: string) {
    if (busy || done || timeUp || startedAt === null) return;
    busy = true;
    box.setDisabled(true, 'Checking…');
    box.setStatus('Checking…', 'muted');
    const r = await call({ text }, elapsed());
    busy = false;
    if (stopped) return;
    if (!r) {
      if (timeUp) { void giveUp(); return; }
      box.setDisabled(false);
      box.setStatus('That did not go through. Check your connection and try again.', 'wrong');
      return;
    }
    if (r.final) { result(r); return; }
    tries = bzResultOf(r.r).tries;
    if (timeUp) { void giveUp(); return; }
    box.clear();
    box.setDisabled(false);
    box.lockout(now() + CONFIG.blitz.lockoutMs, now, (s) => `Not it · try again in ${s}`, () => { if (!done && !timeUp) triesLine(); });
  }

  async function giveUp() {
    if (done || stopped) return;
    timeUp = true;
    clearTimeout(cutoff);
    box.setDisabled(true, 'Time’s up');
    if (busy) return; // the try in flight comes back first, then gives up
    busy = true;
    retrySlot.replaceChildren();
    const r = await call({ giveUp: true }, limit);
    busy = false;
    if (stopped) return;
    if (r?.final) { result(r); return; }
    retrySlot.replaceChildren(bigButton('That did not go through · try again', { 'data-action': 'retry' }, 'primary', () => void giveUp()));
  }

  if (remaining <= 0) void giveUp();
  else {
    void startOrTap(tapSlot, () => d.sound.segment({
      url: song.clipUrl, offsetSeconds: CONFIG.blitz.clipStartSeconds + song.elapsedMs / 1000, startAt: now(), lengthMs: remaining,
    }), d.skip).then((t) => {
      if (stopped || done || timeUp) return;
      startedAt = t;
      endAt = t + remaining;
      box.setDisabled(false);
      triesLine();
      box.focus();
      cutoff = setTimeout(() => void giveUp(), Math.max(0, endAt - now()));
    });
  }

  function result(out: Ok) {
    done = true;
    clearTimeout(cutoff);
    clearInterval(ticker);
    timer.stop();
    box.destroy();
    d.sound.stop();
    const played = out.played!;
    const mine = bzResultOf(out.r);
    const label = NAME_TARGET_LABELS[target];
    const rows = mine.tries.length === 0
      ? [resultRow({ kind: 'none', label, word: 'No answer in time', points: '0', attrs: { 'data-mark': 'none' } })]
      : mine.tries.map((t) => resultRow({
        kind: t.right ? 'correct' : 'miss', label: youSaid(label, t.text), word: t.right ? 'Got it' : 'Not it',
        detail: t.right ? secs(t.ms) : undefined, points: t.right ? `+${out.points}` : '0',
        attrs: { 'data-mark': t.right ? 'right' : 'wrong' },
      }));
    const describe = (r: unknown) => {
      const x = bzResultOf(r);
      if (x.rightMs === null) return { said: 'missed', word: '', kind: 'miss' as const };
      const word = mine.rightMs === null ? '' : x.rightMs < mine.rightMs ? 'faster' : x.rightMs > mine.rightMs ? 'slower' : 'same time';
      return { said: secs(x.rightMs), word, kind: 'correct' as const };
    };
    const next = bigButton(d.nextLabel, { 'data-action': 'next' }, 'primary', () => { d.sound.stop(); d.next(out.view); });
    d.root.replaceChildren(phoneScreen('result', {
      head: [songTop(out.view, song.index), stateRow('Song result', mine.rightMs === null ? 'Missed this one' : `Named it in ${secs(mine.rightMs)} · +${out.points}`)],
      body: [
        songCard(played.song),
        appleCredit(played.song.title, played.song.artists),
        h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result', 'data-right-ms': mine.rightMs === null ? '' : String(mine.rightMs) }, ...rows),
        othersBlock(out.view, played, describe),
      ],
      foot: next,
      attrs: { 'data-turn': 'blitz' },
    }));
  }

  return {
    stop() {
      stopped = true;
      clearTimeout(cutoff);
        clearInterval(ticker);
      timer.stop();
      box.destroy();
    },
  };
}

export const blitzScreens: TurnGameScreens = {
  game: 'blitz',
  song: blitzSong,
  short: (r, points) => {
    const x = bzResultOf(r);
    return x.rightMs === null ? 'missed · +0' : `${secs(x.rightMs)} · +${points}`;
  },
};
