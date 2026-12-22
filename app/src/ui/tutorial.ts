import { CONFIG, MODES, NAME_TARGET_LABELS, audioOutput, blitzPoints, nameTarget, normalizeSettings, snippetWindowSeconds, type GameMode, type NameTarget } from '../logic';
import { h, type Child } from './dom';
import { icon, wave, type IconName } from './kit';

const MODE_ICON: Record<(typeof MODES)[number]['icon'], IconName> = { gauge: 'gauge', timeline: 'timeline', bolt: 'bolt', stopwatch: 'stopwatch' };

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
  /** Blitz: songs in the game, seconds per song, and what players name. */
  blitzSongs: number;
  blitzSeconds: number;
  nameTarget: NameTarget;
  /** Snippet: songs in the game. */
  snippetSongs: number;
}

export function guideContext(settings?: Record<string, unknown> | null): GuideContext {
  const st = normalizeSettings(settings ?? {});
  return {
    rounds: st.rounds, targetCards: st.targetCards, roundSeconds: st.roundSeconds, onPhones: settings ? audioOutput(settings) === 'phones' : false, inRoom: !!settings,
    blitzSongs: st.blitzSongs, blitzSeconds: st.blitzSeconds, nameTarget: nameTarget(settings), snippetSongs: st.snippetSongs,
  };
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

export const GUIDE_NAME: Record<GuideId, string> = { closest_year: 'Closest Year', timeline: 'Timeline', blitz: 'Blitz', snippet: 'Snippet', host: 'Hosting' };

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

/** One row per distance that scores, exact year first, then "8+ off" 0 (from CONFIG, so it never drifts from the scoring). */
export function pointsArt(): HTMLElement {
  return h('div', { class: 'tut-points', role: 'table', 'aria-label': 'Year points' },
    ...POINT_ROWS.map(([label, pts]) => h('div', { class: `tut-pt${pts === 0 ? ' zero' : ''}`, role: 'row' },
      h('span', { class: 'l', role: 'cell' }, label),
      h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${(pts / POINT_ROWS[0][1]) * 100}%` })),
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

/** Blitz: the answer box with suggestions under it (made-up names only). */
function guessBoxArt(label: string, button = 'Submit'): HTMLElement {
  return h('div', { class: 'tut-artist' },
    h('div', { class: 'tut-artist-head' }, h('span', {}, label), h('span', { class: 'muted' }, button)),
    h('div', { class: 'tut-input' }, 'Paper Lan'),
    h('div', { class: 'tut-chips' }, h('span', {}, 'Paper Lanterns'), h('span', {}, 'Paper Lantern Parade')));
}

/** Blitz: points for a right answer at a few moments of the song (from blitzPoints, so it never drifts). */
function blitzPointsArt(seconds: number): HTMLElement {
  const at = [0, Math.round(seconds / 4), Math.round(seconds / 2), seconds];
  const max = CONFIG.blitz.maxPoints;
  return h('div', { class: 'tut-points', role: 'table', 'aria-label': 'Points by answer time' },
    ...at.map((s) => {
      const pts = blitzPoints(s * 1000, seconds);
      return h('div', { class: 'tut-pt', role: 'row' },
        h('span', { class: 'l', role: 'cell' }, s === 0 ? 'Right away' : `After ${s} s`),
        h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${(pts / max) * 100}%` })),
        h('span', { class: 'p', role: 'cell' }, String(pts)));
    }));
}

function triesArt(): HTMLElement {
  return h('div', { class: 'tut-lock' },
    h('div', { class: 'tut-btn' }, icon('miss', 22, 'r-miss'), `Not it · try again in ${Math.round(CONFIG.blitz.lockoutMs / 1000)}`),
    h('div', { class: 'tut-btn primary' }, icon('correct', 22), 'Got it! 850 points'));
}

/** Snippet: the clip lengths and their points (from CONFIG, so it never drifts). */
function snippetPointsArt(): HTMLElement {
  const max = CONFIG.snippet.points[0] ?? 1;
  return h('div', { class: 'tut-points', role: 'table', 'aria-label': 'Points by clip length' },
    ...CONFIG.snippet.clipSeconds.map((secs, i) => {
      const pts = CONFIG.snippet.points[i] ?? 0;
      return h('div', { class: 'tut-pt', role: 'row' },
        h('span', { class: 'l', role: 'cell' }, `${secs}-second clip`),
        h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${(pts / max) * 100}%` })),
        h('span', { class: 'p', role: 'cell' }, pts.toLocaleString('en-US')));
    }));
}

function snippetTurnArt(): HTMLElement {
  return h('div', { class: 'tut-lock' },
    h('div', { class: 'tut-btn' }, icon('miss', 22, 'r-miss'), 'Not it · try again on the next clip'),
    h('div', { class: 'tut-btn primary' }, icon('correct', 22), `Got it on the 1-second clip! ${(CONFIG.snippet.points[0] ?? 0).toLocaleString('en-US')} points`));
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
        title: 'Closer scores more', onRules: true, short: `Exact year scores ${POINT_ROWS[0][1]}. A few years off still scores.`, art: pointsArt,
        text: [`Exact year is ${POINT_ROWS[0][1]} points. Even a few years off still scores.`],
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
  if (id === 'blitz') {
    const what = NAME_TARGET_LABELS[ctx.nameTarget].toLowerCase();
    const wait = Math.round(CONFIG.blitz.lockoutMs / 1000);
    return [
      {
        title: ctx.nameTarget === 'artist' ? 'Name the artist' : 'Name the song', onRules: true, short: `Type the ${what} on your phone. Tap a suggestion or press Submit.`, art: () => guessBoxArt(NAME_TARGET_LABELS[ctx.nameTarget]),
        text: [`A song plays ${sound}. Type the ${what} on your phone. Suggestions pop up as you type: tap one, or finish typing and press Submit.`, 'Close spelling is fine.'],
      },
      {
        title: 'Faster scores more', onRules: true, short: `${CONFIG.blitz.maxPoints.toLocaleString('en-US')} points right away, sliding to ${CONFIG.blitz.minPoints} by the end.`, art: () => blitzPointsArt(ctx.blitzSeconds),
        text: [`A right answer scores ${CONFIG.blitz.maxPoints.toLocaleString('en-US')} points at the start of the song, sliding down to ${CONFIG.blitz.minPoints} when time runs out.`],
      },
      {
        title: `${CONFIG.blitz.maxTries} tries`, onRules: true, short: `Wrong? Wait ${wait} seconds, then try once more. Wrong answers cost nothing.`, art: triesArt,
        text: [`Your phone tells you at once: Got it, or Not it. Not it? Wait ${wait} seconds, then you get one more try. Wrong answers cost nothing.`],
      },
      {
        title: 'Most points wins', onRules: true, short: ctx.inRoom ? `After ${ctx.blitzSongs} songs. A tie for 1st goes to sudden death.` : 'A tie for 1st goes to sudden death.',
        art: () => winArt([ctx.inRoom ? `${ctx.blitzSongs} songs` : 'Most points', 'Tie for 1st? Sudden death: first to name it wins.']),
        text: [`${ctx.inRoom ? `After ${ctx.blitzSongs} songs` : 'After the last song'}, the most points wins. A tie for 1st goes to sudden death: the song just plays, and the first of the tied players to name it wins.`],
      },
    ];
  }
  if (id === 'snippet') {
    const what = NAME_TARGET_LABELS[ctx.nameTarget].toLowerCase();
    const clips = CONFIG.snippet.clipSeconds.map((x) => `${x}`).join(', ');
    return [
      {
        title: 'A tiny clip', onRules: true, short: `A 1-second clip plays. Type the ${what} and Lock in.`, art: () => guessBoxArt(NAME_TARGET_LABELS[ctx.nameTarget], 'Lock in'),
        text: [`A 1-second clip plays ${sound}. Type the ${what} on your phone (suggestions pop up) and press Lock in. No idea yet? Just wait for the next clip.`, `Then the clip plays again, longer each time: ${clips} seconds.`],
      },
      {
        title: 'Shorter clip, more points', onRules: true, short: `${CONFIG.snippet.points.map((p) => p.toLocaleString('en-US')).join(', ')} points: the earlier you get it, the more.`, art: snippetPointsArt,
        text: [`Get it on the 1-second clip for ${(CONFIG.snippet.points[0] ?? 0).toLocaleString('en-US')} points. Each longer clip is worth less. Everyone who gets it on the same clip scores the same.`],
      },
      {
        title: 'One answer per clip', onRules: true, short: 'Your phone tells you at once. Not it? Try again on the next clip.', art: snippetTurnArt,
        text: [`You get one answer per clip, and ${CONFIG.snippet.windowSeconds} seconds after each clip to give it (${snippetWindowSeconds(0)} after the 1-second one). Your phone tells you at once. Got it? Sit back for the rest of the song. Not it? Try again on the next clip. Wrong answers cost nothing.`],
      },
      {
        title: 'Most points wins', onRules: true, short: ctx.inRoom ? `After ${ctx.snippetSongs} songs. A tie for 1st goes to sudden death.` : 'A tie for 1st goes to sudden death.',
        art: () => winArt([ctx.inRoom ? `${ctx.snippetSongs} songs` : 'Most points', 'Tie for 1st? Sudden death: first to name it wins.']),
        text: [`${ctx.inRoom ? `After ${ctx.snippetSongs} songs` : 'After the last song'}, the most points wins. A tie for 1st goes to sudden death: the song just plays, and the first of the tied players to name it wins.`],
      },
    ];
  }
  if (id === 'timeline') {
    return [
      {
        title: 'Your own timeline', art: () => timelineArt(EX_CARDS),
        text: ['You start with 2 year cards. They’re yours: everyone gets different ones.'],
      },
      {
        title: 'Place the song', onRules: true, short: 'Put each song on your timeline where you think its year fits. Try it on your phone now.', practice: true, art: () => timelineArt(EX_CARDS, { gaps: true }),
        text: ['When a song plays, put it on your timeline where you think its year fits. Right: it’s added as a new card. Wrong: it isn’t added.', 'Same year as one of your cards? Either side counts. You can change your pick until time runs out.'],
      },
      {
        title: 'Name the artist too', onRules: true, short: 'Each round, also guess who sings it. Artists break ties.', art: () => artistArt('Tiebreaker'),
        text: ['Each round, you also guess who sings the song. Artists don’t win cards, but they break ties: if players fill their timeline on the same song, whoever named the most artists wins.'],
      },
      {
        title: 'Fill your timeline to win', onRules: true, short: 'The first player to reach the target number of cards wins. Your 2 start cards count.',
        art: () => winArt(ctx.inRoom ? [`This game: ${ctx.targetCards} cards`, 'Your 2 start cards count.'] : ['First to the target', 'Your 2 start cards count.']),
        text: ['The first player to reach the target number of cards wins. The host picks the target, and your 2 start cards count toward it.', 'Still tied after artists? Sudden death: one more song, the tied players type a year, and the closest wins.'],
      },
    ];
  }
  return [
    {
      title: 'Use a screen everyone can see', art: hostScreenArt,
      text: ['Open One Track Mind on a TV, laptop or tablet that everyone can see. Players use their phones.', 'Not in the same room? Set Sound to Phones and share your screen on a video call.'],
    },
    {
      title: 'Pick a game', art: () => h('div', { class: 'tut-modes', 'data-tut-modes': '' },
        // The Choose a game screen in small: the four games in a 2 x 2 grid, the first one picked.
        ...MODES.map((m, i) => h('div', { class: `tut-mode${i === 0 ? ' on' : ''}`, 'data-mode': m.id },
          h('span', { class: 'gi', 'aria-hidden': 'true' }, icon(MODE_ICON[m.icon], 22)), h('b', {}, m.name)))),
      text: ['Choose one of four games, then set it up: where the sound plays, how long the game is, and for Blitz and Snippet whether players name the song or the artist.', 'The defaults work well. More options has the song mix (decades, genres) and pacing, like auto-advance and late joiners.'],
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
      text: ['Pause stops the music and timer in every game, and End game is in the pause menu. Skip swaps the song without using up a round.', 'At the end, Play again keeps everyone in.'],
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
  const feedback = h('p', { class: 'tut-feedback', 'aria-live': 'polite', 'data-practice-feedback': '' }, `Try it now: this song came out in ${year}. Tap the gap where it fits.`);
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

