import type { DailyRoute } from '../route';
import { mountDailyHow, mountHub } from './daily';
import type { DailyCtx, DailyPage } from './kit';
import { mountLeague, mountNewLeague } from './league';
import { mountPlay } from './play';
import { mountBest, mountClaim, mountDevice, mountProfile } from './profile';
import { mountHalfDone, mountResults, mountYesterday } from './scores';

export type { DailyCtx } from './kit';

/** Open one of the Daily, league or profile pages. */
export function mountDailyPage(root: HTMLElement, c: DailyCtx, r: DailyRoute): DailyPage {
  if (r.page === 'league') return r.view === 'new' ? mountNewLeague(root, c) : mountLeague(root, c, r.code, r.view);
  if (r.page === 'me') {
    return r.view === 'best' ? mountBest(root, c, r.which) : r.view === 'claim' ? mountClaim(root, c, r.code)
      : r.view === 'device' ? mountDevice(root, c) : mountProfile(root, c);
  }
  switch (r.view) {
    case 'how': return mountDailyHow(root, c, r.then);
    case 'play': return mountPlay(root, c, r.half);
    case 'done': return mountHalfDone(root, c, r.half, r.date);
    case 'results': return mountResults(root, c, r.date);
    case 'yesterday': return mountYesterday(root, c);
    default: return mountHub(root, c);
  }
}
