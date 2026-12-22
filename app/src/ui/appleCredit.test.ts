// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { appleCredit, appleMusicUrl, revealTop } from './hostScreens';
import { testCtx } from './daily/testCtx';
import { mountHome } from './home';
import { CONTACT_URL, LEGAL_UPDATED, mountLegal } from './legalPage';

describe('Apple attribution and legal line', () => {
  afterEach(() => document.body.replaceChildren());

  it('links each reveal to an Apple Music search for title and main artist', () => {
    expect(appleMusicUrl('Made Up Song', ['Fake Band', 'Guest'])).toBe('https://music.apple.com/us/search?term=Made%20Up%20Song%20Fake%20Band');
    const el = appleCredit('Made Up Song', ['Fake Band']);
    expect(el.textContent).toContain('Preview courtesy of Apple Music');
    const a = el as HTMLAnchorElement;
    expect(a.getAttribute('href')).toContain('music.apple.com');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('shows the credit on the reveal', () => {
    const top = revealTop({ title: 'Made Up Song', artists: ['Fake Band'], featuredArtists: [], year: 1999 }, 'Round 1');
    expect(top.querySelector('.apple-credit')).not.toBeNull();
  });

  it('puts the kids note on the home page', () => {
    const root = document.createElement('div');
    document.body.append(root);
    mountHome(root, testCtx());
    const legal = root.querySelector('[data-legal]')!.textContent!;
    expect(legal).toContain('Under 13');
    expect(legal).toContain('parent');
    expect(legal).not.toMatch(/Jackbox|Hitster/);
    const links = [...root.querySelectorAll<HTMLAnchorElement>('[data-legal] a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['#/terms', '#/privacy']);
  });

  it('shows the Terms and Privacy pages with a date, a contact link and no other game named', () => {
    for (const doc of ['terms', 'privacy'] as const) {
      const root = document.createElement('div');
      document.body.append(root);
      mountLegal(root, doc);
      const text = root.textContent!;
      expect(text).toContain(LEGAL_UPDATED);
      expect(root.querySelector(`a[href="${CONTACT_URL}"]`)).not.toBeNull();
      expect(text).not.toMatch(/Jackbox|Hitster|Jukebox|\[/);
      root.remove();
    }
  });
});
