import { rightSlotLabel, slotLabel, slotRange, type Card } from '../../logic';
import { timelineOf, type MatchView, type TlResult } from '../../logic/match';
import { h } from '../dom';
import { icon } from '../kit';
import { appleCredit } from '../hostScreens';
import { bigButton, errorLine, phoneScreen, phoneTimer, songCard, stateRow } from '../phoneKit';
import { cardRow, createTimelinePicker, defaultTitle, type TitleOf } from '../timelinePicker';
import { endsAt, othersBlock, songTop, startOrTap, type TurnGameScreens, type TurnSongDeps } from './kit';
import './timeline.css';

/**
 * Timeline in turns: the party phone's "Place it" screen (your own timeline, tap a gap, Lock in) with the clip playing
 * on this phone and the timer starting when the sound does, then the song's result: right or wrong, your timeline with
 * the new card, and how the others placed it. At time-up the chosen gap is sent, or no answer if none was chosen.
 */

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** "1980–2000", "Before 1980", "After 2000" from a result's neighbours. */
function gapText(r: Pick<TlResult, 'before' | 'after'>): string {
  if (r.before !== null && r.after !== null) return `${r.before}–${r.after}`;
  if (r.after !== null) return `Before ${r.after}`;
  if (r.before !== null) return `After ${r.before}`;
  return 'Anywhere';
}

const asResult = (r: unknown): TlResult => {
  const x = (r ?? {}) as Partial<TlResult>;
  return { slot: x.slot ?? null, correct: !!x.correct, before: x.before ?? null, after: x.after ?? null, cards: x.cards ?? 0 };
};

function tlWords(r: unknown) {
  const x = asResult(r);
  if (x.slot === null) return { said: 'no answer', word: '', kind: 'none' as const };
  return { said: gapText(x), word: x.correct ? 'Right' : 'Wrong', kind: x.correct ? 'correct' as const : 'miss' as const };
}

/** Card titles from the songs this seat has played (starting cards read "Start card"). */
const titlesFrom = (v: MatchView): TitleOf => {
  const titles = new Map(v.songs.map((s) => [s.song.id, s.song.title]));
  return (c) => (c.songId && titles.get(c.songId)) || defaultTitle(c);
};

export function timelineSong(d: TurnSongDeps) {
  const { view, song, now } = d;
  let stopped = false;
  let sent = false;
  let cutoff: ReturnType<typeof setTimeout> | undefined;
  const limit = song.limitMs;
  const timeline = timelineOf(view.me?.data);
  let endAt = now() + Math.max(0, limit - song.elapsedMs);
  const timer = phoneTimer(() => endsAt(endAt), limit / 1000, now);
  const picker = createTimelinePicker({ timeline, titleOf: titlesFrom(view), onChange: () => paint() });
  const lockBtn = bigButton('', { 'data-action': 'lock' });
  const message = errorLine('', { 'data-message': 'answer' });
  message.hidden = true;
  const tapSlot = h('div', { class: 'tb-tap' });

  function paint() {
    if (sent) return;
    const slot = picker.value();
    lockBtn.disabled = slot === null;
    lockBtn.textContent = slot === null ? 'Pick a spot to lock in' : `Lock in ${slotRange(timeline, slot)}`;
  }

  async function send(slot: number | null, label: string) {
    if (sent || stopped) return;
    sent = true;
    clearTimeout(cutoff);
    picker.disable();
    lockBtn.disabled = true; lockBtn.textContent = label;
    const elapsed = Math.max(0, limit - Math.max(0, endAt - now()));
    for (let attempt = 0; attempt < 3 && !stopped; attempt++) {
      const r = await d.answer({ slot }, Math.round(elapsed));
      if (stopped) return;
      if (r.ok && r.final && r.played) { result(asResult(r.r), r); return; }
      if (!r.ok && r.reason !== 'network') break;
    }
    if (stopped) return;
    sent = false;
    message.querySelector('.ph-error-text')!.textContent = 'That did not go through. Check your connection and tap Lock in again.';
    message.hidden = false;
    lockBtn.disabled = false; lockBtn.textContent = 'Try again';
  }

  lockBtn.addEventListener('click', () => {
    const slot = picker.value();
    if (slot !== null) void send(slot, 'Locking in…');
  });

  d.root.replaceChildren(phoneScreen('answer', {
    cls: 'list',
    head: [songTop(view, song.index), stateRow('Place it', timer.status, timer.box), timer.bar],
    body: [tapSlot, picker.el, message],
    foot: lockBtn,
    attrs: { 'data-turn': 'timeline' },
  }));
  paint();

  void startOrTap(tapSlot, () => d.sound.play(song.clipUrl, song.elapsedMs / 1000), d.skip).then((startedAt) => {
    if (stopped || sent) return;
    endAt = startedAt + Math.max(0, limit - song.elapsedMs);
    cutoff = setTimeout(() => void send(picker.value(), 'Time is up'), Math.max(0, endAt - now()));
  });
  if (song.elapsedMs >= limit) void send(null, 'Time is up');

  function result(r: TlResult, out: Extract<Awaited<ReturnType<TurnSongDeps['answer']>>, { ok: true }>) {
    timer.stop();
    const played = out.played!;
    const after = timelineOf(out.view.me?.data);
    const isNew = (c: Card) => r.correct && c.songId === played.song.id;
    const where = r.slot === null ? null : slotLabel(timeline, r.slot);
    const verdict = r.slot === null
      ? { kind: 'none' as const, word: 'No placement', line: 'Time ran out before you picked a spot' }
      : r.correct
        ? { kind: 'correct' as const, word: 'Right', line: `You placed it ${lowerFirst(where!)}` }
        : { kind: 'miss' as const, word: 'Wrong', line: `You placed it ${lowerFirst(where!)}. It goes ${lowerFirst(rightSlotLabel(timeline, played.song.year))}.` };
    const next = bigButton(d.nextLabel, { 'data-action': 'next' }, 'primary', () => { d.sound.stop(); d.next(out.view); });
    d.root.replaceChildren(phoneScreen('result', {
      head: [songTop(out.view, song.index), stateRow('Song result', `+${out.points} this song`)],
      body: [
        h('section', { class: 'ph-card ph-verdict', 'aria-label': 'Your result', 'data-correct': String(r.correct) },
          icon(verdict.kind === 'none' ? 'clock' : verdict.kind, 40, `r-${verdict.kind}`),
          h('div', { class: 'ph-verdict-text' }, h('span', { class: `ph-verdict-word r-${verdict.kind}` }, verdict.word), h('span', { class: 'ph-verdict-line' }, verdict.line))),
        songCard(played.song),
        appleCredit(played.song.title, played.song.artists),
        h('section', { class: 'ph-card ph-mytl', 'aria-label': 'Your timeline' },
          h('div', { class: 'ph-mytl-head' }, h('span', { class: 'ph-card-label muted' }, 'Your timeline'),
            h('span', { class: 'ph-card-note' }, `${after.length} cards`)),
          h('div', { class: 'ph-mytl-list' }, cardRow(after, isNew, titlesFrom(out.view)))),
        othersBlock(out.view, played, tlWords),
      ],
      foot: next,
      attrs: { 'data-turn': 'timeline' },
    }));
  }

  return { stop() { stopped = true; clearTimeout(cutoff); timer.stop(); } };
}

/** Final screen: everyone's timelines side by side, years only. */
function timelinesSideBySide(v: MatchView): HTMLElement | null {
  const cols = v.players.filter((p) => p.data !== undefined).map((p) => {
    const cards = timelineOf(p.data);
    return h('div', { class: `tlt-col${p.me ? ' me' : ''}`, 'data-timeline-of': p.name },
      h('div', { class: 'tlt-name' }, p.name),
      h('div', { class: 'tlt-count' }, `${cards.length} cards`),
      h('ol', { class: 'tlt-years' }, ...cards.map((c) => h('li', { class: c.starter ? 'start' : '' }, String(c.year)))));
  });
  if (!cols.length) return null;
  return h('section', { class: 'ph-card tlt-final', 'aria-label': 'Timelines' },
    h('div', { class: 'ph-card-head' }, h('span', { class: 'ph-card-label' }, 'Timelines')),
    h('div', { class: 'tlt-cols' }, ...cols));
}

export const timelineScreens: TurnGameScreens = {
  game: 'timeline',
  song: timelineSong,
  short: (r, points) => {
    const x = asResult(r);
    return x.slot === null ? `no answer · +${points}` : `${x.correct ? 'right' : 'wrong'} · +${points}`;
  },
  finalExtra: timelinesSideBySide,
};
