import { MODE_LABELS, modeInfo } from '../../logic';
import { formatMatchCode, listLine, nameList, type MatchView } from '../../logic/match';
import { matchStore, type MatchApi, type StoredMatch } from '../../net/match/client';
import type { KV } from '../../net';
import { h } from '../dom';
import { icon } from '../kit';
import './turns.css';

/**
 * Your games: every turn-based match this phone has a seat in, newest first, with whose turn it is. The phone keeps
 * the list (no accounts); the server says how each match stands. Matches the server has cleared drop off the list.
 */
export function yourGames(kv: KV, api: MatchApi | undefined, max = 4): HTMLElement | null {
  const store = matchStore(kv);
  const stored = store.all();
  if (stored.length === 0) return null;
  const list = h('div', { class: 'yg', 'data-your-games': '' });
  const rowFor = (m: StoredMatch, v: MatchView | null) => {
    const others = v ? v.players.filter((p) => !p.me).map((p) => p.name) : [];
    const title = m.kind === 'duel'
      ? (others.length ? `${MODE_LABELS[m.game]} vs ${others[0]}` : `${MODE_LABELS[m.game]} duel`)
      : `${MODE_LABELS[m.game]} · ${others.length ? nameList([m.name, ...others].slice(0, 3)) + (others.length > 2 ? ' …' : '') : 'group'}`;
    const line = v ? listLine(v) : { text: `Game ${formatMatchCode(m.code)}`, tone: 'wait' as const };
    return h('a', { class: `yg-row ${line.tone}`, href: `#/m/${m.code}`, 'data-match': m.code, 'data-tone': line.tone },
      icon(modeInfo(m.game).icon, 28),
      h('span', {}, h('span', { class: 'yg-title' }, title), h('span', { class: 'yg-line' }, ` ${line.text}`)),
      icon('chevronRight', 22, 'chev'));
  };
  const paint = (views: Map<string, MatchView>) => {
    const rows = store.all()
      .map((m) => ({ m, v: views.get(m.code) ?? null }))
      // Your turn first, then waiting, then finished; newest first within each.
      .sort((a, b) => rank(a.v) - rank(b.v) || b.m.savedAt - a.m.savedAt)
      .slice(0, max)
      .map(({ m, v }) => rowFor(m, v));
    list.replaceChildren(h('div', { class: 'yg-head' }, 'Your games'), ...rows);
  };
  const rank = (v: MatchView | null) => (!v ? 1 : listLine(v).tone === 'go' ? 0 : listLine(v).tone === 'wait' ? 1 : 2);
  paint(new Map());
  if (api) {
    void api.list(stored.map((m) => ({ code: m.code, token: m.token }))).then((r) => {
      if (!r.ok) return;
      for (const code of r.gone) store.remove(code);
      paint(new Map(r.views.map((v) => [v.code, v])));
    });
  }
  return list;
}
