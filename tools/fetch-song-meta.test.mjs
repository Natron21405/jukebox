// Offline test (stubbed fetch, made-up songs).  Run: node --test tools/fetch-song-meta.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient, runSongs, runArtists, CONFIG } from './fetch-song-meta.mjs';

const songs = [
  { id: 't-001', title: 'Zorble Night', artists: ['The Quixotic Trio'], artistAliases: [], year: 1971 },
  { id: 't-002', title: 'Moon Parade', artists: ['Wanda Plimsoll'], artistAliases: [], year: 1984 },
  { id: 't-003', title: 'Nothing Here', artists: ['Nobody Known'], artistAliases: [], year: 2005 },
];
const tags = (...names) => ({ toptags: { tag: names.map((name, i) => ({ name, count: 100 - i })) } });
const json = (body, status = 200) => ({ status, ok: status < 400, json: async () => body });

function stub({ limitOnce = false } = {}) {
  const calls = [];
  let limited = limitOnce;
  const fetchImpl = async (url) => {
    const u = new URL(url);
    const p = Object.fromEntries(u.searchParams);
    calls.push(p.method || u.pathname);
    if (u.host === 'ws.audioscrobbler.com') {
      if (limited) { limited = false; return json({ error: 29, message: 'Rate limit exceeded' }); }
      if (p.method === 'track.getInfo') {
        if (p.track === 'Zorble Night') return json({ track: { listeners: '5000', playcount: '90000' } });
        if (p.track === 'Moon Parade') return json({ track: { listeners: '300', playcount: '1200' } });
        return json({ error: 6, message: 'Track not found' });
      }
      if (p.method === 'track.getTopTags') return json(p.track === 'Zorble Night' ? tags('Rock', 'classic rock', '70s') : tags('pop'));
      if (p.method === 'artist.getTopTags') return json(p.artist === 'Wanda Plimsoll' ? tags('synthpop', '80s', 'new wave') : { toptags: { tag: [] } });
      if (p.method === 'chart.getTopArtists') return json({ artists: { artist: p.page === '1' ? [{ name: 'Chart Person' }] : [] } });
      if (p.method === 'artist.getInfo') return json(p.artist === 'Nobody Known' ? { error: 6 } : { artist: { name: p.artist, stats: { listeners: p.artist.length * 1000, playcount: '1' } } });
      if (p.method === 'artist.getTopTracks') return json({ toptracks: { track: [{ name: 'Made Up Hit', listeners: '10', playcount: '20' }] } });
    }
    if (u.host === 'api.deezer.com') {
      if (u.pathname === '/search') {
        if (p.q.includes('Zorble')) return json({ data: [
          { title: 'Zorble Night (Remastered 2009)', rank: 400000, artist: { name: 'The Quixotic Trio' }, album: { id: 7 } },
          { title: 'Zorble Night', rank: 650000, artist: { name: 'Quixotic Trio' }, album: { id: 8 } },
          { title: 'Zorble Night', rank: 990000, artist: { name: 'Karaoke Stars' }, album: { id: 9 } },
        ] });
        if (p.q === 'Wanda Plimsoll Moon Parade') return json({ data: [
          { title: 'Moon Parade - 2011 Remaster', rank: 777, artist: { name: 'Wanda Plimsoll' }, album: { id: 8, title: 'X' } },
        ] });
        return json({ data: [] });
      }
      if (u.pathname === '/chart/0/artists') return json({ data: [{ name: 'Chart Person' }] });
      if (u.pathname === '/search/artist') return json({ data: p.q === 'Nobody Known' ? [] : [{ id: p.q.length, name: p.q, nb_fan: p.q.length * 10 }] });
      if (/^\/artist\/\d+\/top$/.test(u.pathname)) return json({ data: [{ title: 'Made Up Hit', rank: 5000 }] });
      if (u.pathname.startsWith('/album/')) return json({ genres: { data: [{ name: 'Rock' }] } });
    }
    return json({}, 404);
  };
  return { fetchImpl, calls };
}

const fast = { ...CONFIG, lastfmGapMs: 0, deezerGapMs: 0, backoffMs: 1, networkRetryMs: 1, saveEvery: 1, progressEvery: 1000 };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meta-'));

test('song meta: counts, tag fallback, Deezer best matching rank, resume', async () => {
  const dir = tmp();
  const input = path.join(dir, 'songs.json');
  const output = path.join(dir, 'song-meta.json');
  fs.writeFileSync(input, JSON.stringify(songs));
  const { fetchImpl, calls } = stub({ limitOnce: true });
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: async () => {}, config: fast });
  const logs = [];
  const r = await runSongs({ input, output, client, config: fast, log: (l) => logs.push(l) });
  assert.equal(r.done, 3);
  assert.equal(r.error, null);
  const meta = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.deepEqual(meta.map((m) => m.id), ['t-001', 't-002', 't-003']);
  const [a, b, c] = meta;
  assert.equal(a.lastfmListeners, 5000);
  assert.equal(a.tagSource, 'track');
  assert.equal(a.tags[0].name, 'rock');
  assert.equal(a.deezerRank, 650000); // karaoke result ignored
  assert.deepEqual(a.deezerGenres, ['Rock']);
  assert.equal(b.tagSource, 'artist'); // only one track tag
  assert.equal(b.tags[0].name, 'synthpop');
  assert.equal(b.deezerRank, 777); // found by the looser second search
  assert.equal(c.lastfmListeners, null);
  assert.deepEqual(c.tags, []);
  assert.ok(!logs.join(' ').includes('Zorble'), 'logs must not name songs');
  const before = calls.length;
  await runSongs({ input, output, client, config: fast, log: () => {} });
  assert.equal(calls.length, before, 'a finished run makes no new calls');
});

test('artists: pool + chart artists, top tracks for the biggest', async () => {
  const dir = tmp();
  const input = path.join(dir, 'songs.json');
  const output = path.join(dir, 'artist-top.json');
  fs.writeFileSync(input, JSON.stringify(songs));
  const { fetchImpl } = stub();
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: async () => {}, config: fast });
  const r = await runArtists({ input, output, client, config: { ...fast, chartPages: 2, topArtists: 2 }, log: () => {} });
  assert.equal(r.error, null);
  assert.equal(r.found, 3); // 2 pool artists found + 1 chart artist; one pool artist unknown
  assert.equal(r.withTop, 2);
  const st = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.deepEqual(st.chart, ['Chart Person']);
});

test('without a Last.fm key only Deezer is called', async () => {
  const dir = tmp();
  const input = path.join(dir, 'songs.json');
  const output = path.join(dir, 'song-meta.json');
  fs.writeFileSync(input, JSON.stringify(songs));
  const { fetchImpl, calls } = stub();
  const client = createClient({ apiKey: undefined, fetchImpl, sleep: async () => {}, config: fast });
  const r = await runSongs({ input, output, client, config: fast, log: () => {} });
  assert.equal(r.done, 3);
  assert.equal(r.deezer, 2);
  assert.equal(r.lastfm, 0);
  assert.ok(calls.every((c) => c === '/search' || c.startsWith('/album/')));
});

test('artists without a Last.fm key use Deezer', async () => {
  const dir = tmp();
  const input = path.join(dir, 'songs.json');
  const output = path.join(dir, 'artist-top.json');
  fs.writeFileSync(input, JSON.stringify(songs));
  const { fetchImpl, calls } = stub();
  const client = createClient({ apiKey: undefined, fetchImpl, sleep: async () => {}, config: fast });
  const r = await runArtists({ input, output, client, config: { ...fast, topArtists: 2 }, log: () => {} });
  assert.equal(r.error, null);
  assert.equal(r.found, 3);
  assert.equal(r.withTop, 2);
  const st = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.equal(Object.values(st.top)[0][0].deezerRank, 5000);
  assert.ok(calls.every((c) => !c.includes('.')), 'no Last.fm calls');
});

test('--retry-unmatched redoes only songs with no Deezer match', async () => {
  const dir = tmp();
  const input = path.join(dir, 'songs.json');
  const output = path.join(dir, 'song-meta.json');
  fs.writeFileSync(input, JSON.stringify(songs));
  fs.writeFileSync(output, JSON.stringify([
    { id: 't-001', deezerRank: 5, deezerGenres: [], tags: [] },
    { id: 't-002', deezerRank: null, deezerGenres: [], tags: [] },
    { id: 't-003', deezerRank: 9, deezerGenres: [], tags: [] },
  ]));
  const { fetchImpl } = stub();
  const client = createClient({ apiKey: undefined, fetchImpl, sleep: async () => {}, config: fast });
  await runSongs({ input, output, retryUnmatched: true, client, config: fast, log: () => {} });
  const meta = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.deepEqual(meta.map((m) => m.deezerRank), [5, 777, 9]);
});
