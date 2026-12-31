// Every tunable number for the game lives here. Pure data, no imports.

export const CONFIG = {
  maxPlayers: 20,
  maxNameLength: 20,
  roundSeconds: 40,

  /** Host year-range setting: lower bound default. The upper bound is the current year (see defaultYearMax). */
  songYearMin: 1950,

  timeline: {
    /** First player to hold this many cards wins (starting cards included). */
    targetCards: 12,
    startingCards: 2,
    startYearMin: 1970,
    startYearMax: 2015,
  },

  /** Genre and popularity choices (songMix.ts). pop is a song's popularity within its decade, 0 to 1. */
  songMix: {
    /** Hits: songs at or above this pop (the best-known 30% of each decade). */
    hitsMinPop: 0.7,
    /** Deep cuts: songs at or below this pop (the least-known 30% of each decade). */
    deepMaxPop: 0.3,
    /** The setup screen offers genres or popularity once this share of songs has the data. */
    minTaggedShare: 0.8,
  },

  closestYear: {
    rounds: 15,
    /** Year guesses outside this range are ignored (treated as no answer). The upper bound is generous on purpose. */
    guessYearMin: 1900,
    guessYearMax: 2100,
    /** Checked in order: first row whose maxDistance >= distance wins. Beyond the last row: 0 points. */
    pointsTable: [
      { maxDistance: 0, points: 750 },
      { maxDistance: 1, points: 600 },
      { maxDistance: 2, points: 450 },
      { maxDistance: 3, points: 350 },
      { maxDistance: 4, points: 250 },
      { maxDistance: 5, points: 150 },
      { maxDistance: 6, points: 100 },
      { maxDistance: 7, points: 50 },
    ] as ReadonlyArray<{ maxDistance: number; points: number }>,
    /**
     * The first scoring (before 2026-12-21). Only for Duels and Groups started on it: they finish on the points they
     * began with (MatchSettings.cyScale is missing on them).
     */
    legacy: {
      pointsTable: [
        { maxDistance: 0, points: 5 },
        { maxDistance: 1, points: 3 },
        { maxDistance: 3, points: 2 },
        { maxDistance: 5, points: 1 },
      ] as ReadonlyArray<{ maxDistance: number; points: number }>,
      artistBonus: 2,
    },
  },

  /** Closest Year: points for the right artist. With the exact year, a perfect song is 1,000, as in Blitz and Snippet. */
  artistBonus: 250,

  /** Typed guesses (Blitz and Snippet): suggestions under the answer box, and how guesses are limited. */
  guessing: {
    /** Suggestions shown under the box. */
    suggestions: 4,
    /** From this many typed letters on, names one letter off are suggested too ("beyonse" finds the right name). */
    fuzzyFromLetters: 4,
    /** Longest guess a phone may send. */
    maxGuessLength: 100,
    /**
     * A phone reports its own answer time. The server accepts it only if it is at most this much shorter than the time
     * measured on arrival (network delay), otherwise it uses the arrival time.
     */
    maxReportedEarlyMs: 3000,
    /** Guesses sent before the song (or clip) starts are refused; this much slack covers phone clocks a little ahead. */
    earlyStartSlackMs: 300,
    /** When time is about to run out, whatever is typed (and not sent) is sent this long before the end. */
    autoSendMs: 400,
  },

  /** Clock sync: phones and host ask the server for the time this many times and keep the fastest round trip. */
  clockSync: { samples: 5, resyncSeconds: 60 },

  /** Blitz: the song plays, the faster you name it the more points. */
  blitz: {
    /** Default number of songs (range: lobby.blitzSongs). */
    songs: 15,
    /** Default seconds each song plays (range: lobby.blitzSeconds). Points slide from maxPoints to minPoints over it. */
    seconds: 20,
    maxPoints: 1000,
    minPoints: 500,
    /** "Get ready" countdown while every device loads the clip. */
    countdownMs: 3000,
    /** Tries per song, and the wait after a wrong one. */
    maxTries: 2,
    lockoutMs: 3000,
    /**
     * A wrong answer's wait runs from when the phone first saw the verdict. A phone that loads (a refresh) and finds a
     * verdict older than this counts the wait from the guess's time plus this much instead, so a refresh never restarts it.
     */
    verdictSeenWithinMs: 1000,
    /** Where in Apple's 30-second preview the clip starts. */
    clipStartSeconds: 1.5,
  },

  /** Snippet: clips of growing length; the shorter the clip you got it on, the more points. */
  snippet: {
    /** Default number of songs (range: lobby.snippetSongs). */
    songs: 12,
    /** Clip lengths in seconds, one per stage, and the points for getting it on that stage. */
    clipSeconds: [1, 3, 5, 10] as ReadonlyArray<number>,
    points: [1000, 700, 450, 250] as ReadonlyArray<number>,
    /** Seconds to answer after each clip (closes early once everyone still in has answered or passed). */
    windowSeconds: 6,
    /**
     * Extra answer seconds on top of windowSeconds, by stage (missing = 0). Nathan, 2026-12-13: 2 more after the
     * 1-second clip only, so the first window is 8 s.
     */
    extraWindowSeconds: [2] as ReadonlyArray<number>,
    countdownMs: 3000,
    /** Every clip starts here in the preview, so each longer clip includes the shorter ones. */
    clipStartSeconds: 1.5,
    /** Pause before each longer clip ("Next clip: 3 seconds"), so every device can rewind and players can look up. */
    nextClipMs: 1500,
    /** After a window's time is up, wait this long for answers already on their way before the next clip starts. */
    stageGraceMs: 600,
  },

  /**
   * Sudden death in the speed games (Blitz and Snippet; a full tie for 1st after the last song): one song on the Blitz
   * rules among the tied players. It runs this long: the whole preview plays (from clipStartSeconds to its end, about
   * 28 s), then the rest is time to answer. Points slide from CONFIG.blitz.maxPoints to minPoints over it (shown, never
   * added to the totals). It ends early once the places are settled.
   */
  /**
   * Sudden death never runs forever (Nathan, 2026-12-11): after this many sudden-death songs in a row that leave the
   * same players still level, the game ends in a tie between them (every live game).
   */
  suddenDeathMaxSongs: 3,

  speedSuddenDeath: {
    seconds: 40,
    clipStartSeconds: 1.5,
  },

  /**
   * Turn-based play (Duel = 2 players, Group = 2 to maxPlayers): sets of songs played on each person's own time and
   * passed on by message. A set opens once every player still in has finished the one before.
   */
  turns: {
    /**
     * Songs in a game (Nathan, 2026-12-23: no more sets; one game is this many songs, and more is a rematch). Matches
     * made before then may still have several sets (MatchSettings.sets); they finish the old way.
     */
    songs: { min: 3, max: 20, default: 10 },
    /** Old matches only: the most songs a set could have. */
    songsPerSet: { min: 3, max: 20 },
    /**
     * A Group is open this long from its start: anyone with the link can join and play. It ends then, or sooner when
     * the starter ends it once everyone who joined has played (Duels have no time limit).
     */
    turnHours: 24,
    /** Finished or closed matches (and ones nobody touched) are deleted after this many days without activity. */
    keepDays: 14,
    /** A Duel has no time limit (Nathan, 2026-12-11): an open one is kept this long after its last turn. */
    duelKeepDays: 365,
    /** The match code: this many characters from the alphabet below (shown as two groups of 4: K7QF-29XB). */
    codeLength: 8,
    /** No 0/O, 1/I/L, 5/S, 2/Z: easy to read back. */
    codeAlphabet: 'ABCDEFGHJKMNPQRTUVWXY346789',
    /**
     * The server times each song from when it hands out the clip, but the phone's timer only starts once the sound
     * does (a slow connection, the silent switch, "Tap to hear the song"). So the server accepts an answer up to this
     * long after the song's own time is up; later than that, the song is closed as no answer. 20 s was too short: a
     * player who took a while to get the sound going lost a song while their phone still showed time left.
     */
    lateGraceMs: 120000,
    /** Closest Year tie-break (fewer total years off): a song with no usable year counts as this far off. */
    noAnswerYearsOff: 50,
    /** A phone keeps at most this many matches in Your games (oldest dropped). */
    maxRemembered: 30,
    /**
     * A song whose clip will not play can be skipped: if nobody has finished it yet it is swapped for a spare song (at
     * most this many per match); otherwise (it played for someone, so it is likely the phone's connection) it counts as
     * a miss for the player who skipped.
     */
    maxSwaps: 5,
  },

  /** Year picker on the phone (Closest Year). */
  yearPicker: {
    /** Press-and-hold on the plus/minus buttons: wait this long, then repeat every holdRepeatMs. */
    holdDelayMs: 350,
    holdRepeatMs: 110,
    /** After this many repeats the hold speeds up to holdFastRepeatMs. */
    holdFastAfter: 10,
    holdFastRepeatMs: 55,
    /** Pause after the last change before the phone saves the answer (it is saved at once on Lock In). */
    saveDebounceMs: 400,
    /** Tick labels under the slider: every 10 years, or every 5 when the range is this short or shorter. */
    shortRangeYears: 40,
  },


  host: {
    /** How often the host screen redraws the countdown and checks whether the round should end. */
    tickMs: 1000,
    /**
     * After the timer reaches zero the host waits this long before closing the round, so the answers phones send at the
     * last moment (they freeze and send at zero) still arrive. Absorbs network delay and small clock differences.
     */
    closeGraceMs: 1000,
  },

  /** Host lobby: what the host may choose, and when the Start button turns on. */
  lobby: {
    minPlayersToStart: 2,
    roomCodeLength: 4,
    /** Timeline: first to this many cards wins. */
    targetCards: { min: 4, max: 20, step: 1 },
    /** Closest Year: number of rounds. */
    rounds: { min: 5, max: 30, step: 1 },
    /** Seconds to answer each song. */
    roundSeconds: { min: 15, max: 90, step: 5 },
    /** Blitz and Snippet: number of songs (each game keeps its own). */
    blitzSongs: { min: 5, max: 30, step: 1 },
    snippetSongs: { min: 5, max: 30, step: 1 },
    /** Blitz: seconds each song plays. */
    blitzSeconds: { min: 15, max: 30, step: 5 },
    /** Where the song plays unless the host picks otherwise on the setup screen. */
    audioDefault: 'host' as 'host' | 'phones',
    /**
     * Auto-advance: after each answer (and the sudden-death tie screen, and the last answer) the game moves on by
     * itself after this many seconds. 0 = off, the default: the host presses Next as before.
     */
    autoAdvance: { min: 0, max: 60, step: 5, default: 0 },
    /** New players may join a game that has started (they come in at the next song). */
    lateJoinDefault: true,
  },


  net: {
    /** Join game offers the way back into this phone's last room only if that room did something this recently. */
    recentRoomMinutes: 120,
    /** Phones ping this often so the database knows the seat is alive (seat is "live" for 60 s after a ping). */
    heartbeatSeconds: 20,
    /** The host re-syncs the connected flags from presence this often, on top of every presence change. */
    presenceSyncSeconds: 15,
    /** Every screen re-reads the room from the database this often, in case a realtime event was lost. */
    resyncSeconds: 10,
    /** One extra re-read this long after subscribing: Realtime can report SUBSCRIBED slightly before changes flow. */
    firstResyncSeconds: 2,
    /** A screen that failed to load its state tries again after this long. */
    retrySeconds: 2,
    /** A button press that has not finished after this long is given up, so the buttons never stay dead. */
    actionTimeoutSeconds: 20,
    /** A phone shows "Reconnecting…" once it has been cut off (offline, or a heartbeat failed) for this long. */
    reconnectingAfterSeconds: 3,
    /**
     * The host screen dropped out of presence (tab closed, reloaded, or its connection died). After this long, phones
     * show "Waiting for the host…": short enough to explain a stall, long enough to ride out a blip or End game.
     */
    hostAwaySeconds: 8,
    /** After this long without the host screen, phones say it has closed and offer to join another game. */
    hostGoneSeconds: 60,
    /** While cut off, a phone pings this often to notice as soon as the connection is back. */
    offlineProbeSeconds: 3,
    /**
     * Game over: phones keep the winner back until the host shows the final results (settings.finalShown). If that never
     * arrives (the host screen closed), phones show the standings anyway after this long.
     */
    finalWaitSeconds: 120,
  },

  matcher: {
    /** Typo tolerance by length of the (spaceless, normalised) target. Last row whose minLength <= length applies. */
    editsByLength: [
      { minLength: 0, maxEdits: 0 },
      { minLength: 5, maxEdits: 1 },
      { minLength: 11, maxEdits: 2 },
    ] as ReadonlyArray<{ minLength: number; maxEdits: number }>,
    /**
     * Typo tolerance for song titles (Blitz, Snippet): one typo from 4 letters. Safe because a guess that is exactly
     * another title in the bank never counts as a typo (the song's titleDecoys, tools/title-checks.mjs).
     */
    titleEditsByLength: [
      { minLength: 0, maxEdits: 0 },
      { minLength: 4, maxEdits: 1 },
      { minLength: 11, maxEdits: 2 },
    ] as ReadonlyArray<{ minLength: number; maxEdits: number }>,
    /** Small words a title guess may leave out (one of them, in a title of 3 or more words): "Rock Around Clock". */
    titleFillerWords: ['the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'for', 'and', 'or', 'with', 'from', 'by', 'o'] as ReadonlyArray<string>,
    /** A surname alone is accepted only if it has at least this many letters. */
    minSurnameLength: 4,
    /** Artists everyone calls by a first name: it counts for the full name on every song (their surname already does). */
    knownAs: { 'Kanye West': ['Kanye'] } as Readonly<Record<string, ReadonlyArray<string>>>,
  },

  /** The Daily: one hand-picked Blitz Daily and one Closest Year Daily a day, the same for everyone, compared in leagues. */
  daily: {
    /** A new Daily starts at midnight in this time zone, for everyone. */
    timeZone: 'America/Chicago',
    /** Songs in each half (a day file must have exactly this many). */
    songsPerHalf: 5,
    /** Blitz Daily: seconds each song plays, and players name the title. */
    blitzSeconds: 30,
    /** Closest Year Daily: seconds to answer each song. */
    roundSeconds: 40,
    /**
     * Server timing. The server times each song from when it hands out the clip. The phone's timer only starts once the
     * sound does, so the server allows this much for the clip to load and the answer to travel. An answer later than the
     * song's time plus this scores 0; a Blitz answer is credited at no less than the server's time minus this.
     * (Duels allow 120 s of grace and trust the phone's time; that must not carry over to a scored board.)
     */
    loadGraceMs: 5000,
    /** A clip that will not load can be started again (its clock restarts) this many times per half, before any try. */
    retriesPerHalf: 1,
    /** ...and only this soon after the song was handed out (later, the clip had time to play). */
    retryWithinMs: 15000,
    /** Each half is worth up to this much; Closest Year's 0 to 7 points a song are scaled to it. */
    halfMax: 5000,
    /**
     * Closest Year Daily points a song (Nathan, 2026-12-21): by years off, [exact, 1, 2, ... 7], 8 or more off 0; the
     * right artist adds cyArtistPoints, so a perfect song is 1,000 and a half up to 5,000. Always this scale in the Daily
     * (party games and Duels move to the same numbers in their own change; Duels already started keep the old scale).
     */
    cyYearPoints: [750, 600, 450, 350, 250, 150, 100, 50] as ReadonlyArray<number>,
    cyArtistPoints: 250,
    /** Spot check: a run is flagged for Nathan when this many Blitz titles were named faster than flagFastMs. */
    flagFastCount: 3,
    flagFastMs: 1500,
    /** Leagues. */
    leagueNameMax: 40,
    maxLeaguesPerPlayer: 20,
    maxLeagueMembers: 100,
    /** A league with no plays and no joins for this many days is deleted. */
    leagueIdleDays: 60,
    /** A starter unseen this many days hands the league to the longest-standing member seen in that time (Nathan 2026-12-22). */
    starterAwayDays: 14,
    /** Backup Daily when no day was uploaded (play.ts pickBackupDay): popularity rules, and how many unused songs to draw from. */
    backup: { blitzPopMin: 0.7, closestYearPopMin: 0.4, sundayPopBelow: 0.5, poolSize: 400 },
    /**
     * Profile: a best decade shows after this many Closest Year Dailies (about a week), so it isn't based on a few songs
     * (Nathan, 2026-12-23), and only a decade with at least this many answered songs can be it.
     */
    bestDecadeDays: 7,
    bestDecadeSongs: 4,
    /** How often a player's last-seen time is saved (ms). */
    seenEveryMs: 3_600_000,
    /** "Add another phone" and "Let Sam back in" links work once, for this long. */
    linkHours: 24,
    /** Codes for leagues and phone links: same length and letters as match codes. */
    codeLength: 8,
    /** Screens: the countdown before a game's first song, to tap into the answer box (the party games count 3 seconds too). */
    leadInMs: 3000,
    /** Screens: the song is asked for this long before the countdown ends, so its clip can load. */
    leadAskMs: 2000,
    /** Song clips come from this host: the Daily pages connect to it ahead of the first song. */
    clipHost: 'https://audio-ssl.itunes.apple.com',
    /**
     * Screens: a clip still silent this long after the song was asked for pauses the server's clock by itself (the
     * half's one retry), so slow loading costs the player nothing. Well under loadGraceMs less sendMarginMs.
     */
    clipPauseMs: 3500,
    /** Screens: how long to wait for a clip's sound before saying "Song didn't start": when the clock could not be paused... */
    clipWaitMs: 6000,
    /** ...and this much longer once it is paused. */
    clipPausedWaitMs: 12_000,
    /** Screens: time up on the phone comes this much before the server stops taking answers, for the answer to travel. */
    sendMarginMs: 800,
    /** Screens: an answer the network lost is sent again this often. */
    resendMs: 1500,
    /** Screens: leagues shown in short lists before "Show N more". */
    leaguesShown: 3,
    /** Screens: how often an open results page checks whether a new Daily is out. */
    dayCheckMs: 20_000,
  },
};

export type Config = typeof CONFIG;

export function defaultYearMax(now: Date = new Date()): number {
  return now.getFullYear();
}
