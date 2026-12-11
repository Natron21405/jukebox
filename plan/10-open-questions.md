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
- **Async "challenge" play (Nathan wants this, 2026-12-08), now designed as turn-based "Duel" and Group matches (2026-12-09).** Design doc: https://claude.ai/artifact/4w8ccUGGM4Dz3eLYzs2ePP. Players pass sets of songs back and forth by sending a link (for example in iMessage). Nathan's decisions: build it for all four games after Blitz and Snippet are finished; the starter picks sets and songs per set (default 3 sets of 5, 40-second timer); each turn has 24 hours; a Duel the other player doesn't play in time counts as a win for the one who played, and counts toward the rematch series; groups use open sets, and anyone who misses the 24 hours is removed (the match ends if only one person played). Removed group players can still open the link and see the scores, marked "Left". No sudden death (a Timeline tie is a shared win), no spectators, light anti-cheat only. The home page button is "Play by message". Scoring and the artist matcher move to the server. Before building it, improve the home page so people can tell the party game and Duels apart.
- **Shared Timeline (idea for later, Nathan 2026-12-09).** A turn-based Timeline where players take turns placing songs into one shared timeline instead of each building their own. Best as a 1v1 Duel; could also work for groups as a passing chain (each person places, then sends it to the next). Needs its own rules and design.
- **Solo practice (idea for later, Nathan 2026-12-09).** A set you play alone with no opponent. Not now.
