import assert from 'node:assert/strict';
import { detectMovieCategory } from '../lib/movieCategory.js';
import { buildRenamePlan } from '../lib/rename.js';
import { resolveOrganizeSettings } from '../lib/settings.js';
import { buildPreviewRows } from '../lib/organizer.js';
import { isGenericFolderName } from '../lib/parser.js';
import { fetchTmdbById } from '../lib/metadata.js';

const cases = [
  [{ isAnimation: true, originalLanguage: 'zh' }, '动画电影'],
  [{ isAnimation: true, originalLanguage: 'en' }, '动画电影'],
  [{ isAnime: true }, '动画电影'],
  [{ originalLanguage: 'yue' }, '华语电影'],
  [{ originalLanguage: 'zh-CN' }, '华语电影'],
  [{ originCountries: ['TW'] }, '华语电影'],
  [{ originalLanguage: 'en', title: '盗梦空间' }, '外语电影'],
  [{ originalLanguage: 'ja', filename: '某电影.国语.mkv' }, '外语电影'],
  [{ originCountries: ['FR'] }, '外语电影'],
  [{ title: '盗梦空间' }, '其他电影'],
  [{ relPath: '媒体库/华语电影/某片' }, '华语电影'],
  [{ relPath: '外语电影/某片', originalLanguage: 'zh' }, '华语电影'],
  [{ filename: '某片.动画片.mkv' }, '动画电影'],
];
for (const [parsed, expected] of cases) assert.equal(detectMovieCategory(parsed), expected);

for (const layout of ['emby', 'cn_video', 'cn_video_split']) {
  const settings = resolveOrganizeSettings({ folderLayout: layout });
  const plan = buildRenamePlan({ kind: 'movie', title: '片名', originalLanguage: 'zh', ext: '.mkv' }, settings);
  assert.equal(plan.pathDisplay, '华语电影/片名');
}
assert.equal(buildRenamePlan({ kind: 'movie', title: '片名' },
  resolveOrganizeSettings({ folderLayout: 'emby_en' })).pathDisplay, 'Movies/片名');
assert.equal(buildRenamePlan({ kind: 'movie', title: '片名' },
  resolveOrganizeSettings({ folderLayout: 'custom', moviePathTemplate: '自选/{folder}' })).pathDisplay, '自选/片名');
for (const name of ['动画电影', '华语电影', '外语电影', '其他电影']) assert.ok(isGenericFolderName(name));

const settings = resolveOrganizeSettings({ minSizeMB: 0 });
const items = [{ fid: '1', n: '某片.2020.mkv', s: 100000000, _relPath: '电影' }];
const rows = buildPreviewRows(items, settings, { enrichMap: new Map([
  ['1', { kind: 'movie', title: '某片', originalLanguage: 'en', isAnimation: true }],
]) });
// The normal scan path must carry metadata animation flags into planning.
assert.equal(rows.length, 1);
assert.equal(rows[0].pathDisplay, '动画电影/某片 (2020)');
const directRows = buildPreviewRows(items.map((item) => ({ ...item, _relPath: '' })), settings, { rootName: '华语电影' });
assert.equal(directRows[0].pathDisplay, '华语电影/某片 (2020)');
const fetchFn = async () => ({ ok: true, json: async () => ({
  title: '动画片', release_date: '2020-01-01', original_language: 'en', genres: [{ id: 16 }],
}) });
const hit = await fetchTmdbById(fetchFn, 'test-key', 'movie', '123456789');
assert.equal(hit.isAnimation, true);
assert.equal(detectMovieCategory(hit), '动画电影');
console.log(`ALL PASS movie categories (${cases.length} classification cases, layouts, metadata)`);
