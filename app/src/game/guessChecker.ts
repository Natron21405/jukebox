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
  // New guesses are marked all at once, not one after another: with 15-20 players answering together, one round trip
  // each in a row held the last verdict back by a second or two.
  return Promise.all(all.map(async (g) => {
    if (g.verdict !== null) return g;
    const v = judge(g);
    if (!v) return g;
    const marked = await session.markGuess(g.id, v.verdict, v.points);
    return marked ? { ...g, ...marked, text: g.text } : g;
  }));
}
