import {
  ALL_DECADES, chosenDecades, countByDecade, decadeLabel, decadeOf, fitsGenres, fitsPopularity, songChoices, summarizePool, toggleDecade,
  type GameSong,
} from '../logic';
import type { HostSession, HostState } from '../net';
import { h, show } from './dom';
import { hostStage } from './kit';
import { RESET_EXPLAIN, confirmButton } from './songTools';

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * The host's Songs screen: which decades are in play, how many songs are still fresh, and "Reset played songs".
 * Counts only: no titles show here.
 */
export function openSongsScreen(root: HTMLElement, o: {
  session: HostSession;
  loadPool: () => Promise<GameSong[]>;
  onBack: () => void;
}): { close(): void } {
  let closed = false;
  let pool: GameSong[] = [];
  let hs: HostState | null = null;
  let notice = '';
  let message = '';

  const reload = async () => {
    hs = await o.session.state();
  };
  const act = async (fn: () => Promise<unknown>, done = '') => {
    notice = ''; message = '';
    try { await fn(); message = done; await reload(); } catch { notice = 'That did not work. Check the connection and try again.'; }
    draw();
  };

  function draw() {
    if (closed) return;
    const back = () => h('button', { class: 'hbtn quiet', 'data-action': 'songs-back', onclick: o.onBack }, 'Back to lobby');
    if (!hs) {
      show(root, hostStage({ class: 'songs-stage', 'data-stage': 'songs-loading' },
        h('div', { class: 'stage-top' }, h('span', { class: 'tag' }, 'SONG SETTINGS'), back()),
        h('section', { class: 'stage-center' }, h('p', { class: 'big-line' }, notice || 'Loading songs…'))));
      return;
    }
    const earlier = hs.played_earlier;
    const chosen = chosenDecades(hs.room.settings);
    const pick = songChoices(hs.room.settings);
    const fits = (s: GameSong) => fitsGenres(s, pick.genres) && fitsPopularity(s, pick.popularity);
    const inChosen = pool.filter((s) => chosen.includes(decadeOf(s.year)) && fits(s));
    const sum = summarizePool(inChosen, { played: [...earlier, ...hs.played_this_game] });
    // Per decade: songs that could still be picked there (fresh).
    const gone = new Set([...earlier, ...hs.played_this_game]);
    const fresh = countByDecade(pool.filter((s) => !gone.has(s.id) && fits(s)));
    show(root, hostStage({ class: 'songs-stage songs', 'data-stage': 'songs' },
      h('div', { class: 'stage-top' }, h('span', { class: 'tag' }, 'SONG SETTINGS'), back()),
      h('section', { class: 'panel decades-panel' },
        h('h2', {}, 'Decades in this game'),
        h('div', { class: 'decade-grid', role: 'group', 'aria-label': 'Decades to include' },
          ...ALL_DECADES.map((d) => {
            const on = chosen.includes(d);
            const onlyOne = on && chosen.length === 1;
            return h('button', {
              class: `decade-btn${on ? ' on' : ''}`, type: 'button', 'data-decade': String(d), 'aria-pressed': String(on),
              'aria-label': `${decadeLabel(d)}, ${plural(fresh[d] ?? 0, 'fresh song')}${onlyOne ? ', at least one decade must stay on' : ''}`,
              onclick: () => { if (!onlyOne) void act(() => o.session.updateRoom({ settings: { decades: toggleDecade(chosen, d) } })); },
            }, h('span', { class: 'decade-name' }, decadeLabel(d)), h('span', { class: 'decade-count' }, String(fresh[d] ?? 0)));
          })),
        h('p', { class: 'hint' }, chosen.length === ALL_DECADES.length
          ? 'All decades are on. Tap a decade to leave it out. The number is how many fresh songs it has.'
          : 'Only the highlighted decades are used. Tap a decade to add or remove it.')),
      h('section', { class: 'panel songs-panel' },
        h('p', { class: 'lead', 'data-available': String(sum.available) }, `${sum.available} of ${sum.total} songs in your choices are still fresh`),
        h('p', { class: 'hint' }, `${plural(sum.played, 'song')} already played.`),
        confirmButton({
          action: 'reset-played', label: 'Reset played songs', confirmLabel: 'Yes, reset played songs',
          explain: RESET_EXPLAIN, cls: 'btn primary',
          onConfirm: () => void act(() => o.session.resetPlayed(), 'All played songs are available again.'),
        }),
        message && h('p', { class: 'hint', role: 'status', 'data-message': '' }, message)),
      notice && h('p', { class: 'stage-alert', role: 'alert' }, notice)));
  }

  draw();
  void Promise.all([o.loadPool().catch(() => [] as GameSong[]), o.session.state()])
    .then(([p, s]) => { pool = p; hs = s; draw(); })
    .catch(() => { notice = 'Could not load the song list.'; draw(); });

  return { close() { closed = true; } };
}
