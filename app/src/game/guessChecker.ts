import type { GuessVerdict, HostGuessRow, HostSession } from '../net';

/**
 * Host side of the typed-guess games (Blitz, Snippet): read the round's guesses with their text, judge each one that
 * has no verdict yet, and mark it, so the phone shows "Got it" or "Not it" at once (and the server lets it try again
 * after the wait). `judge` returns the verdict and the points for one guess, or null to leave it unchecked.
 * Returns every guess of the round as it stands after marking, oldest first.
 *
 * Safe to call often and from several places: a guess is marked only while it has no verdict, and marking the same
 * guess twice with the same result changes nothing.
 */
export async function checkNewGuesses(
  session: Pick<HostSession, 'guesses' | 'markGuess'>, roundId: string,
  judge: (g: HostGuessRow) => { verdict: GuessVerdict; points: number } | null,
): Promise<HostGuessRow[]> {
  const all = await session.guesses(roundId);
  const out: HostGuessRow[] = [];
  for (const g of all) {
    if (g.verdict !== null) { out.push(g); continue; }
    const v = judge(g);
    if (!v) { out.push(g); continue; }
    const marked = await session.markGuess(g.id, v.verdict, v.points);
    out.push(marked ? { ...g, ...marked, text: g.text } : g);
  }
  return out;
}
