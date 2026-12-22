import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { seededRng } from '../rng';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { pickBackupDay } from './play';

// Made-up songs only ("Paper Lantern N" by "The Fake Band N", pop = (N % 10) / 10).
const POOL = fakeTurnSongs(200);
const byId = new Map(POOL.map((s) => [s.id, s]));
const B = CONFIG.daily.backup;

describe('backup Daily pick', () => {
  it('picks 5 + 5 different songs by 10 different artists, popular on a weekday', () => {
    const p = pickBackupDay(POOL, false, seededRng(3))!;
    expect(p.blitz).toHaveLength(5);
    expect(p.closestYear).toHaveLength(5);
    const all = [...p.blitz, ...p.closestYear];
    expect(new Set(all).size).toBe(10);
    expect(new Set(all.map((id) => byId.get(id)!.artists[0])).size).toBe(10);
    expect(p.blitz.every((id) => byId.get(id)!.pop! >= B.blitzPopMin)).toBe(true);
    expect(p.closestYear.every((id) => byId.get(id)!.pop! >= B.closestYearPopMin)).toBe(true);
  });

  it('Sunday is deep cuts', () => {
    const p = pickBackupDay(POOL, true, seededRng(4))!;
    expect([...p.blitz, ...p.closestYear].every((id) => byId.get(id)!.pop! < B.sundayPopBelow)).toBe(true);
  });

  it('keeps bracketed or shared titles out of Blitz, loosens the rules when short, and gives up under 10 songs', () => {
    const odd = POOL.slice(0, 30).map((s, i) => ({ ...s, title: i < 20 ? `${s.title} (Live)` : s.title, pop: 0.1 }));
    const p = pickBackupDay(odd, false, seededRng(5))!;
    expect(p.blitz.every((id) => !odd.find((s) => s.id === id)!.title.includes('('))).toBe(true);
    expect(p.closestYear).toHaveLength(5); // nothing popular: any unused song
    expect(pickBackupDay(POOL.slice(0, 9), false, seededRng(6))).toBeNull();
    expect(pickBackupDay(POOL.slice(0, 20).map((s) => ({ ...s, previewUrl: undefined })), false, seededRng(6))).toBeNull();
  });
});
