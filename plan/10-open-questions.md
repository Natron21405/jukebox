## Open questions for Nathan

Nathan has answered every earlier question, and the answers are built into this plan. One small item remains, and the agent can proceed on its default.

**Confirmed by Nathan**

- The 12-card Timeline target includes the two starting cards, so a player needs 10 correct placements.
- Starting cards are two year-only cards per player with different years between 1970 and 2015, and no two players get the same pair where possible.
- Timeline sudden death: if players are still tied after the artist-hit tiebreak, only the tied players answer further songs and the closest year guess wins, repeating until one winner remains. Closest Year mode uses the same style of sudden death.
- Songs played in earlier games are also skipped, until the host taps Reset played songs.
- A player who lost their phone's session can take back their seat by entering the room code and their old name, as long as that seat is not currently connected.
- The static site is hosted on **GitHub Pages**.
- Nathan has no Supabase project yet. **Creating the Supabase project and the GitHub repository is part of the build.**

**Still open (proceed on the default)**

- [ ] **Player limit.** Default: up to 12 players per room. Is that enough for the biggest group?

**Later versions (not in v1, but do not design them out)**

- ~~Playing the song on every phone as well as the host.~~ Built (setup screen "Sound: Phones").
- Title guessing as a second bonus.
- Teams, and a speed bonus.
- **Async "challenge" play (Nathan wants this, 2026-12-08).** Someone makes a challenge with a fixed set of songs; each player plays all of them on their own time, solo or in a group, and results unlock when everyone is done or at a deadline. Closest Year fits as is (each song's points stand alone); Timeline works if everyone gets the same songs in the same order. Sudden death does not fit, so ties are shared or broken by total years off. No host is online, so scoring and the artist matcher must run on the server (new Supabase tables for challenges and answers, plus a scoring function). Cheating is easier alone (Shazam; the public song list holds every year), so accept it or move years off the public file. Before building it, improve the home page and first screens so people can tell the party game and the challenge apart and know what they are starting.
