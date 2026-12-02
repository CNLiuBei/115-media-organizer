import assert from 'node:assert/strict';
import { searchTmdbWeb, searchTmdb, enrichParsed } from '../lib/metadata.js';
import { parseMediaFilename } from '../lib/parser.js';
import { buildRenamePlan } from '../lib/rename.js';
import { resolveOrganizeSettings } from '../lib/settings.js';

const detail = `<script type="application/ld+json">${JSON.stringify({
  '@type': 'Movie', name: '霸王别姬', datePublished: '1993-01-01',
  countryOfOrigin: [{ name: '中国' }], genre: ['剧情'],
})}</script>`;
function card(attributes, title = 'Farewell My Concubine') {
  return `<a ${attributes}><img alt="${title}" src="poster.jpg"></a>
    <h2><span>${title}</span><span class="font-light"> (霸王别姬)</span></h2>
    <span class="release_date">July 26, 1993</span>`;
}
const query = { title: 'Farewell My Concubine', year: '1993', kind: 'movie' };
const formats = [
  'data-media-type="movie" href="/movie/10997-farewell-my-concubine?language=en-US"',
  'href="/movie/10997?language=en-US" class="flex" data-media-type="movie"',
  "href='/movie/10997?language=en-US' data-media-type='movie'",
];
for (const attributes of formats) {
  const fetchFn = async (url) => ({ ok: true, text: async () => url.includes('/search/')
    ? card('href="/tv/999" data-media-type="tv"') + card(attributes)
    : detail });
  const hit = await searchTmdbWeb(fetchFn, query);
  assert.equal(hit.id, 10997);
  assert.equal(hit.kind, 'movie');
  assert.equal(hit.title, '霸王别姬');
  assert.equal(hit.originalLanguage, 'zh');
  assert.equal(hit.year, '1993');
}

// A temporary empty response must not prevent a subsequent retry.
let isEmpty = true;
let requests = 0;
const retryFetch = async (url) => {
  requests += 1;
  return { ok: true, text: async () => isEmpty ? '' : url.includes('/search/') ? card(formats[1]) : detail };
};
assert.equal(await searchTmdb(retryFetch, '', query), null);
const failedRequests = requests;
isEmpty = false;
assert.equal((await searchTmdb(retryFetch, '', query)).id, 10997);
assert.ok(requests > failedRequests);

// Screenshot filename: parse, calibrate without API key, and classify as a Chinese film.
const filename = 'Farewell.My.Concubine.1993.Bluray.1080p.DTS-HDMA5.1.x265.10bit-DreamHD.mkv';
const parsed = parseMediaFilename(filename);
assert.equal(parsed.title, 'Farewell My Concubine');
const hit = await enrichParsed(retryFetch, { enableMetadata: true, tmdbApiKey: '' }, parsed);
const plan = buildRenamePlan({ ...parsed, ...hit, tmdbId: hit.id }, resolveOrganizeSettings({}));
assert.equal(plan.pathDisplay, '华语电影/霸王别姬 (1993) {tmdb-10997}');
assert.equal(plan.newName, '霸王别姬 (1993).mkv');
console.log('ALL PASS TMDB attribute order, media kind, empty-result retry, screenshot filename');
