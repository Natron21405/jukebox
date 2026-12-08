import { CONFIG, audioOutput, normalizeSettings, type GameMode } from '../logic';
import { h, type Child } from './dom';
import { icon, wave } from './kit';

/**
 * How to play / how to host. One set of steps per guide, shown in three places:
 *   - the phone walkthrough in the lobby (phoneGuide.ts): one step per page, Timeline has a practice placement
 *   - the host's screen before the first song (rulesView in hostScreens.ts): the player steps side by side
 *   - the How to play page (#/how) and the setup screen's "Hosting instructions" panel
 * Examples use made-up years only: no real songs, artists or titles.
 */

export type GuideId = GameMode | 'host';

/** What the steps say depends on the room's settings when there is a room (rounds, cards to win, where the sound plays). */
export interface GuideContext {
  rounds: number;
  targetCards: number;
  roundSeconds: number;
  /** Sound comes out of every phone instead of the host's screen. */
  onPhones: boolean;
  /** There is a real room, so its numbers (songs, cards to win) can be named. The How to play page has none. */
  inRoom: boolean;
}

export function guideContext(settings?: Record<string, unknown> | null): GuideContext {
  const st = normalizeSettings(settings ?? {});
  return { rounds: st.rounds, targetCards: st.targetCards, roundSeconds: st.roundSeconds, onPhones: settings ? audioOutput(settings) === 'phones' : false, inRoom: !!settings };
}

export interface GuideStep {
  /** Short, for the step dots and the host's rules screen ("Guess the year"). */
  title: string;
  /** One or two plain sentences. */
  text: string[];
  art?: () => HTMLElement;
  /** Shown on the host's screen before the first song (the rest are phone/page only). */
  onRules?: boolean;
  /** The host's screen uses this one short line instead of `text` (it has to read from across the room). */
  short?: string;
  /** Timeline only: the practice placement (phone walkthrough and the How to play page). */
  practice?: boolean;
}

export const GUIDE_NAME: Record<GuideId, string> = { closest_year: 'Closest Year', timeline: 'Timeline', host: 'Hosting' };

// ------------------------------------------------------------------ art (small pictures built from the game's own pieces)

const POINT_ROWS: Array<[string, number]> = (() => {
  const rows: Array<[string, number]> = [];
  let from = 0;
  for (const r of CONFIG.closestYear.pointsTable) {
    const label = r.maxDistance === 0 ? 'Exact year' : from === r.maxDistance ? `${r.maxDistance} off` : `${from}–${r.maxDistance} off`;
    rows.push([label, r.points]);
    from = r.maxDistance + 1;
  }
  rows.push([`${from}+ off`, 0]);
  return rows;
})();

/** Exact 5 · 1 off 3 · 2–3 off 2 · 4–5 off 1 · more 0 (from CONFIG, so it never drifts from the scoring). */
export function pointsArt(): HTMLElement {
  return h('div', { class: 'tut-points', role: 'table', 'aria-label': 'Year points' },
    ...POINT_ROWS.map(([label, pts]) => h('div', { class: `tut-pt${pts === 0 ? ' zero' : ''}`, role: 'row' },
      h('span', { class: 'l', role: 'cell' }, label),
      h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${(pts / 5) * 100}%` })),
      h('span', { class: 'p', role: 'cell' }, `${pts} ${pts === 1 ? 'pt' : 'pts'}`))));
}

function yearArt(): HTMLElement {
  const dec = (d: string, on = false) => h('span', { class: `tut-dec${on ? ' on' : ''}` }, d);
  return h('div', { class: 'tut-year' },
    h('div', { class: 'tut-year-row' }, h('span', { class: 'tut-step' }, '−1'), h('span', { class: 'tut-big' }, '1984'), h('span', { class: 'tut-step' }, '+1')),
    h('div', { class: 'tut-decs' }, dec('50s'), dec('60s'), dec('70s'), dec('80s', true), dec('90s'), dec('00s'), dec('10s'), dec('20s')));
}

function artistArt(note: string): HTMLElement {
  return h('div', { class: 'tut-artist' },
    h('div', { class: 'tut-artist-head' }, h('span', {}, 'Artist'), h('span', { class: 'muted' }, note)),
    h('div', { class: 'tut-input' }, 'Who sings it?'));
}

function lockArt(): HTMLElement {
  return h('div', { class: 'tut-lock' },
    h('div', { class: 'tut-btn primary' }, icon('lock', 22), 'Lock in 1984'),
    h('div', { class: 'tut-btn' }, 'Change answer'),
    h('p', { class: 'tut-small' }, 'No Lock in? Whatever your phone shows at 0 still counts.'));
}

function winArt(lines: string[]): HTMLElement {
  return h('div', { class: 'tut-win' }, wave('hero'), ...lines.map((l, i) => h('p', { class: i === 0 ? 'tut-win-big' : 'tut-small' }, l)));
}

/** A little timeline of year cards; `fresh` marks the newly won one, `gaps` draws the places a song can go. */
export function timelineArt(years: number[], o: { fresh?: number; gaps?: boolean } = {}): HTMLElement {
  const items: HTMLElement[] = [];
  const gap = (label: string) => h('li', { class: 'tut-gap' }, icon('slotPlus', 22), label);
  years.forEach((y, i) => {
    if (o.gaps) items.push(gap(i === 0 ? `Before ${y}` : `${years[i - 1]}–${y}`));
    items.push(h('li', { class: `tut-card${y === o.fresh ? ' fresh' : ''}` }, h('b', {}, String(y)), h('span', {}, y === o.fresh ? 'New card' : i < 2 && o.fresh === undefined ? 'Start card' : 'Card')));
  });
  if (o.gaps && years.length) items.push(gap(`After ${years[years.length - 1]}`));
  return h('ol', { class: 'tut-tl', 'aria-hidden': 'true' }, ...items);
}

function hostScreenArt(): HTMLElement {
  return h('div', { class: 'tut-devices' }, icon('screen', 64), h('span', { class: 'plus' }, '+'), icon('phone', 40), icon('phone', 40), icon('phone', 40));
}

function codeArt(): HTMLElement {
  return h('div', { class: 'tut-code' }, h('span', { class: 'muted' }, 'Room code'), h('b', {}, 'ABCD'));
}

function judgeArt(): HTMLElement {
  return h('div', { class: 'tut-judge' },
    h('span', { class: 'typed' }, icon('miss', 22, 'r-miss'), '“Birch and Bel”'),
    h('span', { class: 'judge' }, h('span', { class: 'judge-btn' }, 'Count it'), h('span', { class: 'judge-btn' }, 'Reject')));
}

function nextArt(): HTMLElement {
  return h('div', { class: 'tut-next' }, h('span', { class: 'kbd' }, 'Space'), h('span', { class: 'tut-btn primary' }, 'Next song', icon('arrowRight', 22)));
}

function toolsArt(): HTMLElement {
  return h('div', { class: 'tut-tools' },
    h('span', {}, icon('pause', 22), 'Pause'), h('span', {}, icon('skip', 22), 'Skip'), h('span', {}, icon('replay', 22), 'Play again'));
}

// ------------------------------------------------------------------ the guides

/**
 * Timeline examples: start cards are always dealt from 1970-2015 (CONFIG.timeline), so these example years can never
 * be mistaken for a player's real start cards on the same screen.
 */
const EX_CARDS = [1965, 2018];
const EX_SONG = 1969;

export function guideSteps(id: GuideId, ctx: GuideContext): GuideStep[] {
  const sound = ctx.onPhones ? 'from your phone (turn the volume up)' : 'from the host’s screen';
  if (id === 'closest_year') {
    return [
      {
        title: 'Guess the year', onRules: true, short: 'Tap a decade on your phone, then fine-tune the year.', art: yearArt,
        text: [`A song plays ${sound}. On your phone, tap a decade (it jumps to the middle), then fine-tune with −1 and +1.`, 'The answer and scores show on the host’s screen after each song.'],
      },
      {
        title: 'Closer scores more', onRules: true, short: 'Exact year scores 5. A few years off still scores.', art: pointsArt,
        text: ['Exact year is 5 points. Even a few years off still scores.'],
      },
      {
        title: 'Name the artist', onRules: true, short: `Type who sings it for +${CONFIG.artistBonus}. Close spelling is fine.`, art: () => artistArt(`+${CONFIG.artistBonus} pts`),
        text: [`Type who sings it for ${CONFIG.artistBonus} more points. Close spelling is fine. No idea? Guess, or leave it blank.`],
      },
      {
        title: 'Lock in', art: lockArt,
        text: ['Press Lock in when you’re happy. You can change your answer until time runs out.'],
      },
      {
        title: 'Most points wins', onRules: true, short: `After ${ctx.rounds} songs. A tie for 1st goes to sudden death.`, art: () => winArt([ctx.inRoom ? `${ctx.rounds} songs` : 'Most points', 'Tie for 1st? Sudden death: closest year wins.']),
        text: [ctx.inRoom ? `After ${ctx.rounds} songs, the most points wins. A tie for 1st goes to sudden death.` : 'After the last song, the most points wins. A tie for 1st goes to sudden death.'],
      },
    ];
  }
  if (id === 'timeline') {
    const need = Math.max(1, ctx.targetCards - CONFIG.timeline.startingCards);
    return [
      {
        title: 'Your own timeline', art: () => timelineArt(EX_CARDS),
        text: ['You start with 2 year cards. They’re yours: everyone gets different ones.'],
      },
      {
        title: 'Place the song', onRules: true, short: 'Tap the gap in your own timeline where the song’s year fits. Try it on your phone now.', practice: true, art: () => timelineArt(EX_CARDS, { gaps: true }),
        text: [`Everyone has their own timeline of year cards. When a song plays, tap the gap where its year fits, then press Lock in.`, 'You can change it until time runs out. A gap you picked counts even if you forget to lock in.'],
      },
      {
        title: 'Pick the right gap to add the card', onRules: true, short: 'Right gap: the song is added to your timeline. Miss: it isn’t.', art: () => timelineArt([EX_CARDS[0], EX_SONG, EX_CARDS[1]], { fresh: EX_SONG }),
        text: ['Pick the right gap and the song is added to your timeline as a new card. A miss means it isn’t added.', 'Same year as one of your cards? Either side of it counts. More cards make smaller gaps, so scroll to see them all.'],
      },
      {
        title: 'Name the artist too', onRules: true, short: 'Each round, also guess who sings it. Artists settle ties.', art: () => artistArt('Tiebreaker'),
        text: ['Each round, you also guess who sings the song. Artists don’t win cards: if players finish on the same song, most artists named wins.'],
      },
      {
        title: 'Fill your timeline to win', onRules: true, short: `First to ${ctx.targetCards} cards wins. Your 2 start cards count.`,
        art: () => winArt(ctx.inRoom ? [`${ctx.targetCards} cards`, `Your 2 start cards count, so ${need} right answers wins.`] : ['First to the target', 'Your 2 start cards count.']),
        text: [ctx.inRoom
          ? `The first player to have ${ctx.targetCards} cards in their timeline wins. Your 2 start cards count, so you need ${need} right.`
          : 'The first player to reach the target number of cards wins. The host’s screen shows the target, and your 2 start cards count toward it.', 'Still tied after artists? Sudden death: one more song, the tied players type a year, and the closest wins.'],
      },
    ];
  }
  return [
    {
      title: 'Use a screen everyone can see', art: hostScreenArt,
      text: ['Open Jukebox on a TV, laptop or tablet that everyone can see. Players use their phones.', 'Not in the same room? Set Sound to Phones and share your screen on a video call.'],
    },
    {
      title: 'Pick a game', art: () => h('div', { class: 'tut-modes' },
        h('div', {}, h('b', {}, 'Closest Year'), h('span', {}, 'Guess each year. Most points wins.')),
        h('div', {}, h('b', {}, 'Timeline'), h('span', {}, 'Place songs in order. First to the target wins.'))),
      text: ['The defaults work well. Decades with a box around them are included. Tap a decade to leave it out.', 'Auto-advance plays the next song by itself. Late joiners lets people join mid-game.'],
    },
    {
      title: 'Get everyone in', art: codeArt,
      text: ['Players scan the QR code, or go to the address on the screen and type the room code. Press Start game when everyone is in.'],
    },
    {
      title: 'Tutorial, then play', art: nextArt,
      text: ['The screen shows a tutorial on how to play. Skip it if everyone already knows how to play.', 'A song ends when time runs out or everyone locks in. Press Next song (or Space) to go on.'],
    },
    {
      title: 'Artist answers', art: judgeArt,
      text: ['The game checks artist answers for you and is flexible with spelling. To make a correction, tap Count it or Reject on that player’s row.'],
    },
    {
      title: 'Pause, skip and finish', art: toolsArt,
      text: ['Pause stops the music and timer. End game is in the pause menu. Skip swaps the song without using up a round.', 'At the end, Play again keeps everyone in.'],
    },
  ];
}

// ------------------------------------------------------------------ a step, laid out

/** One step as a block: picture, then title and text. `size` picks phone, page or host-screen spacing (CSS). */
export function stepBlock(step: GuideStep, n: number | null, size: 'phone' | 'page' | 'stage', extra?: Child): HTMLElement {
  return h('section', { class: `tut-step-block size-${size}`, 'data-step': step.title },
    step.art && h('div', { class: 'tut-art' }, step.art()),
    h('div', { class: 'tut-words' },
      h('h3', { class: 'tut-title' }, n !== null && h('span', { class: 'tut-n' }, String(n)), step.title),
      ...(size === 'stage' && step.short ? [step.short] : step.text).map((t) => h('p', { class: 'tut-text' }, t))),
    extra);
}

/**
 * Timeline practice: "this song is from 1969, where does it go?" on the two start cards from the steps. Right or wrong,
 * it says why, and the player can try again.
 */
export function timelinePractice(): HTMLElement {
  const year = EX_SONG;
  const cards = EX_CARDS;
  const feedback = h('p', { class: 'tut-feedback', 'aria-live': 'polite', 'data-practice-feedback': '' }, `Practice: this song came out in ${year}. Tap where it goes.`);
  const list = h('ol', { class: 'tut-tl practice', 'data-practice': '' });
  const draw = (picked: number | null) => {
    const items: HTMLElement[] = [];
    const ok = (slot: number) => (slot === 0 || cards[slot - 1] <= year) && (slot === cards.length || year <= cards[slot]);
    for (let slot = 0; slot <= cards.length; slot++) {
      const label = slot === 0 ? `Before ${cards[0]}` : slot === cards.length ? `After ${cards[cards.length - 1]}` : `${cards[slot - 1]}–${cards[slot]}`;
      const chosen = picked === slot;
      items.push(h('li', {}, h('button', {
        class: `tut-gap${chosen ? (ok(slot) ? ' right' : ' wrong') : ''}`, type: 'button', 'data-practice-slot': String(slot),
        onclick: () => {
          draw(slot);
          feedback.textContent = ok(slot)
            ? `Right! ${year} is between ${cards[0]} and ${cards[1]}, so it would become your new card.`
            : `Not quite: ${year} is between ${cards[0]} and ${cards[1]}. A miss means no card. Try again.`;
          feedback.className = `tut-feedback ${ok(slot) ? 'right' : 'wrong'}`;
        },
      }, icon(chosen ? (ok(slot) ? 'correct' : 'miss') : 'slotPlus', 22), label)));
      if (slot < cards.length) items.push(h('li', { class: 'tut-card' }, h('b', {}, String(cards[slot])), h('span', {}, 'Start card')));
    }
    list.replaceChildren(...items);
  };
  draw(null);
  return h('div', { class: 'tut-practice' }, feedback, list);
}

// ------------------------------------------------------------------ the shared tutorial at the start of a game

/**
 * Lobby Start turns the shared tutorial on (`settings.tutorial = { step: 0 }`); the host's screen and every phone show
 * the same step. Finishing or skipping it sets `tutorial: null`. Play again never turns it on (same group).
 */
export function tutorialStep(settings: Record<string, unknown> | null | undefined): number | null {
  const t = settings?.tutorial as { step?: unknown } | null | undefined;
  return t && typeof t.step === 'number' && t.step >= 0 ? t.step : null;
}

/** How long a step stays up before it moves on by itself (ms). */
export function stepMs(step: GuideStep): number {
  return (step.practice ? CONFIG.tutorial.practiceStepSeconds : CONFIG.tutorial.stepSeconds) * 1000;
}
