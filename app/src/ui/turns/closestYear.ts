import { artistBox } from '../artistSuggest';
import { CONFIG, yearRangeOf } from '../../logic';
import type { CyResult } from '../../logic/match';
import { h } from '../dom';
import { yearResult } from '../kit';
import { appleCredit } from '../hostScreens';
import { artistInput, bigButton, card, errorLine, phoneScreen, phoneTimer, resultRow, songCard, stateRow, youSaid } from '../phoneKit';
import { closeWithin } from '../phoneShared';
import { createYearPicker } from '../yearPicker';
import { endsAt, othersBlock, songTop, startOrTap, type TurnGameScreens, type TurnSongDeps } from './kit';

/**
 * Closest Year in turns: the party game's answer screen (year picker, artist box, Lock in) with the clip playing on
 * this phone and the timer starting when the sound does, then the song's result with the other players' answers.
 * The last year picked carries over to the next song, as in the party game (by design).
 */
const lastYear = new Map<string, number>();

function cyWords(r: unknown, points: number) {
  const x = (r ?? {}) as Partial<CyResult>;
  if (x.year == null && !x.artist) return { said: 'no answer', word: '', kind: 'none' as const };
  const kind = yearResult(x.year == null ? null : x.distance ?? null, closeWithin());
  const yearBit = x.year == null ? 'no year' : `${x.year}${x.distance ? ` · off by ${x.distance}` : ' · exact'}`;
  const artistBit = x.artist ? (x.artistHit ? ' · artist ✓' : ' · artist ✗') : '';
  return { said: `${yearBit}${artistBit}`, word: '', kind: points <= 0 ? 'miss' as const : kind === 'correct' ? 'correct' as const : 'close' as const };
}

export function closestYearSong(d: TurnSongDeps) {
  const { view, song, now } = d;
  let stopped = false;
  let sent = false;
  let cutoff: ReturnType<typeof setTimeout> | undefined;
  const limit = song.limitMs;
  // Until the sound starts, the timer shows the full time (or what is left, on a reload mid-song).
  let endAt = now() + Math.max(0, limit - song.elapsedMs);
  const timer = phoneTimer(() => endsAt(endAt), limit / 1000, now);
  const range = yearRangeOf({});
  const carried = lastYear.get(view.code) ?? null;
  const picker = createYearPicker({ range, initial: carried, touched: carried !== null, onChange: (y) => { lastYear.set(view.code, y); paint(); } });
  const artist = artistInput('');
  const lockBtn = bigButton('', { 'data-action': 'lock' });
  const message = errorLine('', { 'data-message': 'answer' });
  message.hidden = true;
  const tapSlot = h('div', { class: 'tb-tap' });
  artist.addEventListener('input', () => paint());

  function paint() {
    if (sent) return;
    const ready = picker.touched();
    lockBtn.disabled = !ready;
    lockBtn.textContent = !ready ? 'Pick a year to lock in' : `Lock in ${picker.value()} · ${artist.value.trim() || 'no artist'}`;
  }

  async function send(final: { year: number | null; artist: string }, label: string) {
    if (sent || stopped) return;
    sent = true;
    clearTimeout(cutoff);
    picker.disable();
    artist.readOnly = true; artist.blur();
    lockBtn.disabled = true; lockBtn.textContent = label;
    const elapsed = Math.max(0, limit - Math.max(0, endAt - now()));
    for (let attempt = 0; attempt < 3 && !stopped; attempt++) {
      const r = await d.answer(final, Math.round(elapsed));
      if (stopped) return;
      if (r.ok && r.final && r.played) { result(r.points, r.r as CyResult, r); return; }
      if (!r.ok && r.reason !== 'network') break;
    }
    if (stopped) return;
    sent = false;
    message.querySelector('.ph-error-text')!.textContent = 'That did not go through. Check your connection and tap Lock in again.';
    message.hidden = false;
    lockBtn.disabled = false; lockBtn.textContent = 'Try again';
  }

  lockBtn.addEventListener('click', () => {
    if (!picker.touched()) return;
    void send({ year: picker.value(), artist: artist.value }, 'Locking in…');
  });

  d.root.replaceChildren(phoneScreen('answer', {
    head: [songTop(view, song.index), stateRow('Year + artist', timer.status, timer.box), timer.bar],
    body: [
      tapSlot,
      card('Year', `up to ${CONFIG.closestYear.pointsTable[0].points} pts`, picker.el),
      card('Artist', `+${CONFIG.artistBonus} pts`, artistBox(artist)),
      message,
    ],
    foot: lockBtn,
    attrs: { 'data-turn': 'closest_year' },
  }));
  paint();

  // The clip starts where this song has got to (a reload resumes it); the timer runs from when the sound starts.
  void startOrTap(tapSlot, () => d.sound.play(song.clipUrl, song.elapsedMs / 1000), d.skip).then((startedAt) => {
    if (stopped || sent) return;
    endAt = startedAt + Math.max(0, limit - song.elapsedMs);
    cutoff = setTimeout(() => void send({ year: picker.touched() ? picker.value() : null, artist: artist.value }, 'Time is up'), Math.max(0, endAt - now()));
  });
  if (song.elapsedMs >= limit) void send({ year: null, artist: '' }, 'Time is up');

  function result(points: number, r: CyResult, out: Extract<Awaited<ReturnType<TurnSongDeps['answer']>>, { ok: true }>) {
    timer.stop();
    const played = out.played!;
    const yr = yearResult(r.year === null ? null : r.distance, closeWithin());
    const yearRow = r.year === null
      ? resultRow({ kind: 'none', label: 'Year', word: 'No year in time', points: '0', attrs: { 'data-mark': 'year' } })
      : resultRow({
        kind: yr, label: youSaid('Year', String(r.year)), word: yr === 'correct' ? 'Correct' : yr === 'close' ? 'Close' : 'Miss',
        detail: r.distance === 0 ? 'exact year' : `off by ${r.distance}`, points: r.yearPoints > 0 ? `+${r.yearPoints}` : '0',
        attrs: { 'data-mark': 'year', 'data-year-guess': String(r.year) },
      });
    const artistRow = r.artist
      ? resultRow({
        kind: r.artistHit ? 'correct' : 'miss', label: youSaid('Artist', r.artist), word: r.artistHit ? 'Correct' : 'Miss',
        detail: !r.artistHit && r.note ? r.note : undefined, points: r.artistPoints > 0 ? `+${r.artistPoints}` : '0',
        attrs: { 'data-artist-hit': String(r.artistHit) },
      })
      : resultRow({ kind: 'none', label: 'Artist', word: 'No artist', points: '0', attrs: { 'data-artist-hit': 'false' } });
    const next = bigButton(d.nextLabel, { 'data-action': 'next' }, 'primary', () => { d.sound.stop(); d.next(out.view); });
    d.root.replaceChildren(phoneScreen('result', {
      head: [songTop(out.view, song.index), stateRow('Song result', `+${points} this song`)],
      body: [
        songCard(played.song),
        appleCredit(played.song.title, played.song.artists),
        h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result' }, yearRow, artistRow),
        othersBlock(out.view, played, cyWords),
      ],
      foot: next,
      attrs: { 'data-turn': 'closest_year' },
    }));
  }

  return { stop() { stopped = true; clearTimeout(cutoff); timer.stop(); picker.destroy(); } };
}

export const closestYearScreens: TurnGameScreens = {
  game: 'closest_year',
  song: closestYearSong,
  short: (r, points) => {
    const x = (r ?? {}) as Partial<CyResult>;
    return x.year == null ? `no year · +${points}` : `${x.distance === 0 ? 'exact' : `off by ${x.distance}`} · +${points}`;
  },
};
