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
      { maxDistance: 0, points: 5 },
      { maxDistance: 1, points: 3 },
      { maxDistance: 3, points: 2 },
      { maxDistance: 5, points: 1 },
    ] as ReadonlyArray<{ maxDistance: number; points: number }>,
  },

  artistBonus: 2,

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
    /** A surname alone is accepted only if it has at least this many letters. */
    minSurnameLength: 4,
  },
};

export type Config = typeof CONFIG;

export function defaultYearMax(now: Date = new Date()): number {
  return now.getFullYear();
}
