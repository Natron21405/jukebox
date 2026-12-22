import { addDays, dailyDate } from '../logic/daily/dates';
import type { Half } from '../logic/daily/play';
import type { Song } from '../logic/types';
import { fakeDailyServer, type FakeDailyServer } from '../net/daily/client';

/**
 * Made-up Dailies and leagues for the in-memory server: the dev server's /__devdaily and the screen tests. The players
 * play through the real server code, a week and a bit of days, so every board, streak and best score is a real one.
 */
export interface DailySeed {
  server: FakeDailyServer;
  /** Player tokens by name. Sam starts Miller Family and has not played today. */
  tokens: Record<string, string>;
  /** League codes by name. */
  codes: Record<string, string>;
  /** Play one Daily for a player, answering song i well (2), nearly (1) or not at all (0). */
  play(name: string, half: Half, skill: readonly number[], date?: string): Promise<void>;
  songsOf(date: string, half: Half): Song[];
}

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  if (!r.ok) throw new Error(`daily seed: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

export async function seedDaily(o: { songs: Song[]; now: number }): Promise<DailySeed> {
  const PAST = 11;
  const today = dailyDate(o.now);
  const dates = Array.from({ length: PAST + 3 }, (_, i) => addDays(today, i - PAST)); // and the next two days
  const days = dates.map((date, d) => {
    const at = (i: number) => o.songs[(d * 10 + i) % o.songs.length].id;
    return { date, number: d + 1, blitz: [0, 1, 2, 3, 4].map(at), closestYear: [5, 6, 7, 8, 9].map(at) };
  });
  const server = fakeDailyServer({ songs: o.songs, days, now: o.now - PAST * 86_400_000 });
  const { api } = server;
  const tokens: Record<string, string> = {};
  for (const n of ['Sam', 'Mom', 'Jodi', 'Uncle Randy', 'Grandpa', 'Theo', 'Dev']) tokens[n] = ok(await api.hello()).token;

  const songsOf = (date: string, half: Half) => {
    const day = days.find((d) => d.date === date)!;
    return (half === 'blitz' ? day.blitz : day.closestYear).map((id) => o.songs.find((s) => s.id === id)!);
  };
  const play: DailySeed['play'] = async (name, half, skill, date) => {
    const on = date ?? dailyDate(server.now());
    const songs = songsOf(on, half);
    for (const [i, s] of songs.entries()) {
      ok(await api.start(tokens[name], half));
      const ms = 1500 + ((i * 1700 + name.length * 900) % 9000);
      server.advance(ms);
      const how = skill[i % skill.length];
      const input = half === 'blitz' ? (how ? { text: s.title } : { giveUp: true }) : { year: how === 2 ? s.year : s.year + (how === 1 ? 2 : 15), artist: how ? s.artists[0] : '' };
      ok(await api.answer(tokens[name], on, half, i, input, ms));
    }
  };

  const codes: Record<string, string> = {};
  codes['Miller Family'] = ok(await api.createLeague(tokens.Sam, 'Miller Family', 'Sam')).code;
  for (const n of ['Mom', 'Jodi', 'Uncle Randy', 'Grandpa', 'Theo']) ok(await api.joinLeague(tokens[n], codes['Miller Family'], n));
  codes['College group'] = ok(await api.createLeague(tokens.Dev, 'College group', 'Dev')).code;
  codes['Book club'] = ok(await api.createLeague(tokens.Mom, 'Book club')).code;
  codes.Cousins = ok(await api.createLeague(tokens.Jodi, 'Cousins')).code;
  codes['Work crew'] = ok(await api.createLeague(tokens.Sam, 'Work crew')).code;
  for (const n of ['Book club', 'Cousins']) ok(await api.joinLeague(tokens.Sam, codes[n]));
  ok(await api.joinLeague(tokens.Theo, codes['Work crew']));

  const start = server.now();
  for (let d = 0; d < PAST; d++) {
    server.setNow(start + d * 86_400_000);
    await play('Mom', 'blitz', [2, 2, d % 3 ? 2 : 0]); await play('Mom', 'closest_year', [2, 1, 1]);
    if (d % 7 !== 2) { await play('Sam', 'blitz', [2, 0, 2, 2]); await play('Sam', 'closest_year', [2, 1, d % 2, 1]); }
    if (d % 2) { await play('Uncle Randy', 'blitz', [0, 2]); await play('Uncle Randy', 'closest_year', [1, 0]); }
    if (d === 4) await play('Theo', 'closest_year', [1, 0, 2]);
  }
  server.setNow(o.now - 3_600_000);
  await play('Mom', 'blitz', [2, 2, 0, 2]); await play('Mom', 'closest_year', [2, 1, 1]);
  await play('Jodi', 'blitz', [2]);
  await play('Uncle Randy', 'blitz', [0, 2]); await play('Uncle Randy', 'closest_year', [1, 0]);
  server.setNow(o.now);
  return { server, tokens, codes, play, songsOf };
}
