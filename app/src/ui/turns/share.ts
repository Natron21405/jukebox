/**
 * Send: the phone's share sheet (iPhone and Android) with the ready-made line and the link, so the player picks
 * Messages, WhatsApp or anything else. Where there is no share sheet (most computers) the line and link are copied.
 */
export type ShareHow = 'shared' | 'copied' | 'cancelled' | 'failed';
export type ShareFn = (d: { text: string; url: string }) => Promise<ShareHow>;

export const shareLink: ShareFn = async ({ text, url }) => {
  const nav = globalThis.navigator as Navigator | undefined;
  if (nav?.share) {
    try {
      await nav.share({ text, url });
      return 'shared';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
      // Not allowed here (e.g. some in-app browsers): fall back to copying.
    }
  }
  try {
    await nav!.clipboard.writeText(`${text} ${url}`);
    return 'copied';
  } catch {
    return 'failed';
  }
};
