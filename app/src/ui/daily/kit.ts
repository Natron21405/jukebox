import { CONFIG } from '../../logic';
import { HALF_NAME, marksOf, points, songKind, songLines, type SongKind } from '../../logic/daily/view';
import type { Half, HalfView } from '../../logic/daily/play';
import { dailyPlayer, ensureDailyPlayer, type DailyApi, type Fail } from '../../net/daily/client';
import type { ScoreToBeat, TodayView } from '../../net/daily/protocol';
import type { KV } from '../../net';
import { h, type Child } from '../dom';
import { icon, logoMark, type IconName } from '../kit';
import { loadSuggesters } from '../names';
import { DAILY_HOW_HASH, HOME_HASH, ME_HASH, halfHash } from '../route';
import type { TurnSound } from '../turns/kit';
import type { ShareFn } from '../turns/share';
import './daily.css';

/**
 * Shared pieces of the Daily, league and profile screens (Daily design canvas). One markup serves both sizes: phones up
 * to 899px wide, computers above. `.d-ph` parts show only on phones and `.d-pc` parts only on computers (daily.css).
 */

export interface DailyCtx {
  api: DailyApi;
  kv: KV;
  /** Go to another page of the app (a hash). */
  go(hash: string): void;
  sound: TurnSound;
  now(): number;
  share: ShareFn;
  /** The page's address, for the links players send each other. */
  pageUrl(): string;
  /** The game whose Play was just tapped. Phones only play sound after a tap, and a song's clock starts as it is handed
   *  out, so a play page opened without one (a reload, a typed address) goes back to the Daily page first. */
  armed?: Half | null;
  /** Today as the Daily page last had it, for the first moments of a play page. Never trusted for more than looks. */
  lastToday?: TodayView | null;
  /** Tests: another countdown before the first song than CONFIG.daily.leadInMs. */
  leadMs?: number;
}

export interface DailyPage { stop(): Promise<void> }

export const page = (stop: () => void = () => undefined): DailyPage => ({ async stop() { stop(); } });

// ------------------------------------------------------------------ this browser's player

export const myToken = (c: DailyCtx) => dailyPlayer(c.kv).get()?.token ?? null;
export const myName = (c: DailyCtx) => dailyPlayer(c.kv).get()?.lastName || null;
/** Keep the main name the server knows, so headers can show it without asking. */
export function rememberName(c: DailyCtx, name: string | null | undefined) { if (name) dailyPlayer(c.kv).setName(name); }

/** The token, making a guest player the first time. */
export async function needToken(c: DailyCtx): Promise<{ ok: true; token: string } | Fail> {
  const p = await ensureDailyPlayer(c.api, c.kv);
  return p.ok ? { ok: true, token: p.token } : p;
}

const HOW_SEEN = 'jukebox.daily.how';
export const sawHow = (c: DailyCtx) => { try { return c.kv.getItem(HOW_SEEN) === '1'; } catch { return true; } };
export const markHow = (c: DailyCtx) => { try { c.kv.setItem(HOW_SEEN, '1'); } catch { /* blocked: it shows again */ } };

/** Computer-sized screen: only decides which extra data to fetch. What shows is up to daily.css. */
export const wide = () => typeof window !== 'undefined' && !!window.matchMedia?.('(min-width: 900px)').matches;

// ------------------------------------------------------------------ small parts

export const row = (cls: string, ...kids: Child[]) => h('div', { class: `d-row ${cls}`.trim() }, ...kids);
export const col = (cls: string, ...kids: Child[]) => h('div', { class: `d-col ${cls}`.trim() }, ...kids);
export const label = (text: string, cls = '') => h('span', { class: `d-lab ${cls}`.trim() }, text);
export const num = (n: number | string, cls = '') => h('b', { class: `d-num ${cls}`.trim() }, typeof n === 'number' ? points(n) : n);
export const flame = (days: number, size = 15) => h('span', { class: 'd-streak', 'aria-label': `${days} days in a row`, 'data-streak': days }, icon('flame', size), days);
export const daysWord = (n: number) => (n === 1 ? 'day' : 'days');
export const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '?';
export const avatar = (name: string, cls = '') => h('span', { class: `d-avatar ${cls}`.trim(), 'aria-hidden': 'true' }, initial(name));

type Look = 'pri' | 'plain' | 'ghost' | 'danger' | 'danger-ghost' | 'text';
interface ButtonOptions { look?: Look; ic?: IconName; size?: 'sm' | 'lg'; href?: string; onClick?: (b: HTMLElement) => void; action?: string; cls?: string }
/** A button, or a link that looks like one when `href` is given. */
export function button(text: string, o: ButtonOptions = {}): HTMLElement {
  const props = { class: `d-btn d-${o.look ?? 'plain'}${o.size ? ` d-${o.size}` : ''}${o.cls ? ` ${o.cls}` : ''}`, 'data-action': o.action };
  const kids = [o.ic ? icon(o.ic, o.size === 'sm' ? 20 : 22) : null, h('span', {}, text)];
  const el = o.href ? h('a', { ...props, href: o.href }, ...kids) : h('button', { ...props, type: 'button' }, ...kids);
  if (o.onClick) el.addEventListener('click', () => o.onClick!(el));
  return el;
}
export function setBusy(b: HTMLElement, busy: boolean, text?: string) {
  if (b instanceof HTMLButtonElement) b.disabled = busy;
  if (text) b.querySelector('span')!.textContent = text;
}

/** Play for one Daily. The first Daily on this device goes through How the Daily works. */
export function playLink(c: DailyCtx, half: Half, text: string, o: ButtonOptions = {}): HTMLElement {
  const el = button(text, { look: 'pri', ic: 'play', action: `play-${half}`, href: sawHow(c) ? halfHash(half) : `${DAILY_HOW_HASH}/${halfHash(half).slice(8)}`, ...o });
  el.addEventListener('click', () => { if (sawHow(c)) arm(c, half); });
  return el;
}
/**
 * Get what the first song needs before Play is tapped: a connection to the clips' host (setting one up is most of the
 * wait on a phone) and the list of names for the suggestions, so neither has to share the line with the clip.
 */
export function warmUp() {
  void loadSuggesters().catch(() => undefined);
  document.head.querySelector('[data-warm]')?.remove(); // a new link connects again if the last connection has closed
  document.head.append(h('link', { rel: 'preconnect', href: CONFIG.daily.clipHost, 'data-warm': '' }));
}
/** Call inside a tap: sound may start by itself from now on, and the play page may open. */
export function arm(c: DailyCtx, half: Half) {
  c.armed = half;
  warmUp();
  void c.sound.unlock().catch(() => undefined);
}

export const toBeat = (s: ScoreToBeat | null | undefined, cls = '') =>
  (s ? h('p', { class: `d-beat ${cls}`.trim(), 'data-to-beat': '' }, icon('trophy', 16), 'To beat: ', h('b', {}, `${s.name} · ${points(s.score)}`)) : null);

const KIND_ICON: Record<SongKind, IconName> = { right: 'correct', close: 'diamond', miss: 'miss' };
const KIND_WORD: Record<SongKind, string> = { right: 'right', close: 'close', miss: 'missed' };
export const kindIcon = (k: SongKind, size = 20) => icon(KIND_ICON[k], size, `d-k-${k}`);

/** Five squares, one per song, with a symbol inside (never colour alone). */
export function tiles(half: Half, v: HalfView, size: 16 | 18 | 24 = 18): HTMLElement {
  const marks = marksOf(half, v);
  return h('span', { class: `d-tiles d-tiles-${size}`, role: 'img', 'aria-label': `${HALF_NAME[half]}: ${marks.map((k) => (k ? KIND_WORD[k] : 'not played')).join(', ')}`, 'data-tiles': marks.map((k) => k?.[0] ?? '-').join('') },
    ...marks.map((k) => h('i', { class: `d-tile${k ? ` d-t-${k}` : ''}` }, k ? icon(KIND_ICON[k], Math.round(size * 0.62)) : null)));
}

/** Progress over the five songs: each finished one in its colour, the one being played in pink. */
export const dots = (half: Half, v: HalfView, playing: number | null) => h('div', { class: 'd-dots', 'aria-hidden': 'true' },
  ...marksOf(half, v).map((k, i) => h('i', { class: k ? `d-t-${k}` : i === playing ? 'd-now' : '' })));

/** The songs of one half as a list, with your answers. */
export const songList = (half: Half, v: HalfView, why = true) => h('div', { class: 'd-list', 'data-songs': half },
  ...v.songs.map((s) => {
    const t = songLines(half, s, why);
    return h('div', { class: 'd-line' }, kindIcon(songKind(half, s)),
      h('span', { class: 'd-sp d-stack' }, h('b', { class: 'd-name' }, t.title), h('span', { class: 'd-sub' }, t.sub)),
      num(s.points));
  }));

// ------------------------------------------------------------------ the page around a screen

export interface ShellOptions {
  /** data-page, for tests and styling. */
  name: string;
  back?: { label: string; href?: string; onClick?: () => void } | null;
  /** Phones: what sits at the right of the back link. */
  right?: Child;
  /** Pages opened from a link somebody sent: only the logo on top. */
  brand?: boolean;
}

function backLink(b: NonNullable<ShellOptions['back']>): HTMLElement {
  const kids = [icon('chevronLeft', 20), h('span', { class: 'd-ell' }, b.label)];
  if (b.href) return h('a', { class: 'd-back', href: b.href, 'data-action': 'back' }, ...kids);
  return h('button', { class: 'd-back', type: 'button', 'data-action': 'back', onclick: () => b.onClick?.() }, ...kids);
}
export const brandLink = (size = 36) => h('a', { class: 'd-brand', href: HOME_HASH }, logoMark(size), h('b', {}, 'One Track Mind'));
export const profilePill = (name: string) => h('a', { class: 'd-me', href: ME_HASH, 'data-action': 'profile' }, avatar(name), h('span', { class: 'd-ell' }, name));

export function shell(c: DailyCtx, o: ShellOptions, ...kids: Child[]): HTMLElement {
  const name = myName(c);
  return h('main', { class: `dl dl-${o.name}`, 'data-page': o.name },
    o.brand
      ? h('div', { class: 'd-brandtop' }, brandLink(36))
      : h('header', { class: 'd-header d-pc' }, brandLink(), o.back ? h('span', { class: 'd-divider' }) : null, o.back ? backLink(o.back) : null, h('span', { class: 'd-sp' }), name ? profilePill(name) : null),
    !o.brand && (o.back || o.right) ? h('div', { class: 'd-top d-ph' }, o.back ? backLink(o.back) : null, h('span', { class: 'd-sp' }), o.right ?? null) : null,
    ...kids);
}

/** A page that only says something: an icon, a headline, a line, and what to do next. */
export function notice(c: DailyCtx, o: ShellOptions, n: { ic: IconName; tone?: 'ok'; title: string; text: string }, ...actions: Child[]): HTMLElement {
  return shell(c, o, h('div', { class: 'd-notice' },
    h('span', { class: `d-disc${n.tone ? ` d-disc-${n.tone}` : ''}` }, icon(n.ic, 40)), h('h1', { class: 'd-h2' }, n.title), h('p', { class: 'd-mut' }, n.text)),
  h('span', { class: 'd-push' }), h('div', { class: 'd-actions' }, ...actions));
}

export const cantReach = (c: DailyCtx, retry: () => void) => notice(c, { name: 'cant-reach', back: { label: 'Home', href: HOME_HASH } },
  { ic: 'offline', title: 'Can’t reach the Daily', text: 'Check your connection and try again.' },
  button('Try again', { look: 'pri', action: 'try-again', onClick: retry }));

/** An empty page while the first answer is on its way (usually well under a second, so no spinner). */
export const loading = (c: DailyCtx, o: ShellOptions) => shell(c, o, h('p', { class: 'd-mut d-loading', role: 'status' }, 'Loading…'));

// ------------------------------------------------------------------ sheets

/** A question or small form over the page: up from the bottom on phones, in the middle on computers. Returns close(). */
export function openSheet(root: HTMLElement, title: string, ...kids: Child[]): () => void {
  const before = document.activeElement as HTMLElement | null;
  // The box replaces any that is open; the page under it cannot be reached until it closes.
  root.querySelector('[data-sheet]')?.remove();
  const mains = [...root.querySelectorAll('main:not([data-under])')];
  const close = () => { el.remove(); for (const m of mains) m.removeAttribute('inert'); document.removeEventListener('keydown', onKey); before?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  const box = h('section', { class: 'd-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: -1 },
    h('i', { class: 'd-grip d-ph', 'aria-hidden': 'true' }),
    row('', h('h2', { class: 'd-sp d-sheet-title' }, title), closeButton(close, 'd-pc')), ...kids);
  const el = h('div', { class: 'd-over', 'data-sheet': '' }, h('div', { class: 'd-scrim', onclick: () => close() }), box);
  root.append(el);
  for (const m of mains) m.setAttribute('inert', '');
  document.addEventListener('keydown', onKey);
  (box.querySelector<HTMLElement>('input') ?? box).focus();
  return close;
}
export const closeButton = (close: () => void, cls = '') =>
  h('button', { class: `d-x ${cls}`.trim(), type: 'button', 'aria-label': 'Close', 'data-action': 'close', onclick: () => close() }, icon('x', 24));

/** Computers show Start a league, Invite and League settings as a box over the (dimmed) league page; phones as a page. */
export function overPage(under: HTMLElement, panel: HTMLElement): Node[] {
  under.setAttribute('inert', '');
  under.setAttribute('data-under', '');
  under.setAttribute('aria-hidden', 'true');
  under.classList.add('d-under');
  panel.classList.add('d-panel');
  return [under, panel];
}

// ------------------------------------------------------------------ forms

export function field(text: string, o: { id: string; value?: string; max: number; placeholder?: string; name?: boolean }): { el: HTMLElement; input: HTMLInputElement } {
  const input = h('input', {
    class: 'd-inp', id: o.id, type: 'text', maxlength: o.max, autocomplete: o.name ? 'nickname' : 'off', autocapitalize: 'words', spellcheck: 'false',
    enterkeyhint: 'done', placeholder: o.placeholder, value: o.value ?? '',
  });
  return { el: col('d-field', h('label', { for: o.id }, text), input), input };
}
export const nameField = (value = '') => field('Your name', { id: 'player-name', value, max: CONFIG.maxNameLength, name: true });

/** Where a form says what went wrong. */
export function errorSlot(): { el: HTMLElement; say(text: string): void } {
  const el = h('p', { class: 'd-error', role: 'alert', 'data-error': '' });
  el.hidden = true;
  return { el, say(text) { el.textContent = text; el.hidden = !text; } };
}

export function failText(reason: string): string {
  switch (reason) {
    case 'empty': case 'no-name': return 'Type a name.';
    case 'too-long': return `Names can be up to ${CONFIG.maxNameLength} letters.`;
    case 'empty-league-name': return 'Give the league a name.';
    case 'league-name-too-long': return `League names can be up to ${CONFIG.daily.leagueNameMax} letters.`;
    case 'too-many-leagues': return `You can be in up to ${CONFIG.daily.maxLeaguesPerPlayer} leagues.`;
    case 'full': return `Leagues hold up to ${CONFIG.daily.maxLeagueMembers} players.`;
    case 'taken': return 'That name is taken here. Pick another.';
    case 'no-league': return 'This league is gone.';
    default: return 'That did not go through. Check your connection and try again.';
  }
}

// ------------------------------------------------------------------ links to send

/** A link in a card, with Share and Copy link under it. `text` goes along with a shared link. */
export function linkCard(c: DailyCtx, o: { label: string; hash: string; text: string; note?: string }): HTMLElement[] {
  const url = siteLink(c, o.hash);
  const shown = url.replace(/^https?:\/\//, '');
  const cut = shown.lastIndexOf('/') + 1;
  const copy = button('Copy link', { look: 'ghost', action: 'copy-link', onClick: () => void copyText(url).then((ok) => flash(copy, ok ? 'Copied' : 'Could not copy')) });
  return [
    h('section', { class: 'd-card d-linkcard' }, label(o.label), h('p', { class: 'd-link', 'data-link': url }, shown.slice(0, cut), h('wbr'), shown.slice(cut)), o.note ? h('p', { class: 'd-mut d-14' }, o.note) : null),
    h('span', { class: 'd-push' }),
    h('div', { class: 'd-actions d-linkactions' },
      shareButton(c, { text: o.text, url }), copy),
  ];
}
export function shareButton(c: DailyCtx, d: { text: string; url: string }, o: ButtonOptions = {}): HTMLElement {
  const b = button('Share', {
    look: 'pri', ic: 'share', action: 'share', ...o,
    onClick: () => void c.share(d).then((how) => { if (how === 'copied') flash(b, 'Copied'); else if (how === 'failed') flash(b, 'Could not share'); }),
  });
  return b;
}
export function siteLink(c: DailyCtx, hash = ''): string {
  const u = new URL(c.pageUrl());
  return `${u.origin}${u.pathname}${hash}`;
}
/** The game's address as people read it: onetrackmindgame.com */
export const siteName = (c: DailyCtx) => siteLink(c).replace(/^https?:\/\//, '').replace(/\/$/, '');

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
/** Say something on a button for a moment, then its own words again. */
export function flash(b: HTMLElement, text: string) {
  const s = b.querySelector('span')!;
  const was = b.dataset.was ?? s.textContent ?? '';
  b.dataset.was = was;
  s.textContent = text;
  setTimeout(() => { s.textContent = was; delete b.dataset.was; }, 1600);
}
