/** Why the artist check said no (only when it did): a tooltip on the host screen. The phone shows it on its result row. */
export function noteAttrs(note: string | null | undefined, hit: boolean): Record<string, string> {
  return note && !hit ? { title: note, 'data-artist-note': note } : {};
}
