import type { PlayerRow } from '../net';
import { h } from './dom';
import { bindSpace, icon } from './kit';

/**
 * "Remove a player" during a game: someone left, or joined twice. A quiet button beside the room code on the screens
 * between songs (How to play, "Everyone ready?", the answer, the tie screen) and on the Paused card, opening one panel
 * with everybody in it. Same two taps as in the lobby (× then "Remove?"). Not offered while a song runs (Pause first),
 * on the final results, or for the last player left (End game does that).
 *
 * The host screens redraw whole, so the open panel lives here and mount() puts it back after every redraw.
 */
export interface RemovePlayer {
  /** After each draw: adds the button, and the panel when it is open. */
  mount(o: { players: readonly PlayerRow[]; allowed: boolean; busy: boolean; error: string }): void;
  stop(): void;
}

const ARM_MS = 4000; // as in the lobby

export function createRemovePlayer(root: HTMLElement, deps: {
  remove: (playerId: string) => unknown;
  /** The panel opened: whatever moves on by itself has to wait. */
  onOpen: () => void;
  redraw: () => void;
}): RemovePlayer {
  let open = false;
  let armed: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const disarm = () => { armed = null; clearTimeout(timer); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  const shut = () => { open = false; disarm(); window.removeEventListener('keydown', onKey); };
  const close = () => { shut(); deps.redraw(); };
  const show = () => { open = true; disarm(); window.addEventListener('keydown', onKey); deps.onOpen(); deps.redraw(); };
  const tap = (id: string) => {
    if (armed === id) { disarm(); void deps.remove(id); return; }
    disarm();
    armed = id;
    timer = setTimeout(() => { armed = null; deps.redraw(); }, ARM_MS);
    deps.redraw();
  };

  function placeButton(stage: HTMLElement, busy: boolean) {
    const btn = h('button', { class: 'hbtn quiet', type: 'button', 'data-action': 'remove-player', disabled: busy ? true : null, onclick: show }, icon('kick', 24), 'Remove a player');
    const paused = stage.querySelector('.paused-actions');
    if (paused) { paused.after(btn); return; }
    const tag = stage.querySelector<HTMLElement>('.room-tag');
    if (!tag) return;
    const tools = h('div', { class: 'tools' });
    tag.replaceWith(tools);
    // On the answer the code sits bottom left, elsewhere top right: the code keeps its corner either way.
    if (stage.dataset.stage === 'reveal') tools.append(tag, btn); else tools.append(btn, tag);
  }

  function panel(players: readonly PlayerRow[], busy: boolean, error: string) {
    const list = [...players].sort((a, b) => a.joined_at.localeCompare(b.joined_at));
    const done = h('button', { class: 'hbtn primary big', type: 'button', 'data-action': 'remove-done', onclick: close }, 'Done');
    bindSpace(() => done);
    return h('div', { class: 'paused-cover', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Remove a player', 'data-remove-panel': '' },
      h('div', { class: 'paused-card remove-card' },
        h('div', { class: 'remove-title' }, 'Remove a player'),
        h('p', { class: 'paused-text' }, 'Their score goes too. Everyone else carries on.'),
        h('ul', { class: 'pgrid' }, ...list.map((p) => {
          const on = armed === p.id;
          return h('li', { class: `pchip tall${p.connected ? '' : ' dim'}${on ? ' armed' : ''}`, 'data-remove-row': p.name },
            h('span', { class: 'pname', title: p.name }, p.name),
            !p.connected && !on && h('span', { class: 'away-word' }, 'away'),
            h('button', {
              class: `kick-x${on ? ' armed' : ''}`, type: 'button', 'data-action': 'remove', disabled: busy ? true : null,
              'aria-label': on ? `Tap again to remove ${p.name}` : `Remove ${p.name}`, onclick: () => tap(p.id),
            }, on ? 'Remove?' : icon('x', 20)));
        })),
        error && h('p', { class: 'remove-error', role: 'alert' }, error),
        done));
  }

  return {
    mount(o) {
      const stage = root.querySelector<HTMLElement>('.stage');
      if (!stage || !o.allowed || o.players.length < 2) { if (open) shut(); return; }
      placeButton(stage, o.busy);
      if (open) stage.append(panel(o.players, o.busy, o.error));
    },
    stop: shut,
  };
}
