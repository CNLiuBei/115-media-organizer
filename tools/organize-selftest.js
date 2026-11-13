/**
 * 整理 / 清理 / 115 接口层回归测试（假 api，不碰网络）
 * Run: node tools/organize-selftest.js
 */
import { executeOrganize, companionNewName } from '../lib/organizer.js';
import { cleanFoldersWithoutVideo } from '../lib/cleanup.js';
import { createApi115 } from '../lib/api115.js';
import { isCleanupJunkFile } from '../lib/filter.js';

let fail = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('ok', name);
  else {
    fail += 1;
    console.log('FAIL', name, detail);
  }
}

const MB = 1024 * 1024;

/* ---------- executeOrganize ---------- */

{
  // 第 2 批重命名失败：只对第 2 批逐个重试，第 1 批不再重复改名
  const renameCalls = [];
  const api = {
    async ensurePath() { return 'd1'; },
    async batchRename(map) {
      const ids = Object.keys(map);
      renameCalls.push(ids);
      if (ids.length > 1 && ids.includes('f60')) throw new Error('batch fail');
      if (ids.length === 1 && ids[0] === 'f61') throw new Error('single fail');
    },
    async moveFilesBatched() {},
  };
  const rows = Array.from({ length: 80 }, (_, i) => ({
    id: `f${i}`, selected: true, originalName: `a${i}.mkv`, newName: `b${i}.mkv`, pathSegments: ['Show'],
  }));
  const results = await executeOrganize(api, rows, { rootCid: 'r', delayMs: 0 });
  const singles = renameCalls.filter((c) => c.length === 1).map((c) => c[0]);
  check(
    'rename fallback only retries the failed chunk',
    singles.length === 30 && singles.every((id) => Number(id.slice(1)) >= 50),
    JSON.stringify(singles),
  );
  check(
    'rename single failure only fails that file',
    results.filter((r) => !r.ok).map((r) => r.id).join() === 'f61'
      && results.filter((r) => r.ok).length === 79,
  );
}

{
  // 冲突被拦下的视频：它的字幕也不能被改名 / 移动
  const calls = [];
  const api = {
    async ensurePath() { return 'd1'; },
    async batchRename(map) { calls.push(['rename', Object.keys(map)]); },
    async moveFilesBatched(ids) { calls.push(['move', ids.slice()]); },
  };
  const results = await executeOrganize(api, [
    { id: 'a', selected: true, originalName: 'A.mkv', newName: 'Same.mkv', pathSegments: ['S'] },
    { id: 'b', selected: true, originalName: 'B.mkv', newName: 'Same.mkv', pathSegments: ['S'] },
    { id: 'bs', selected: true, originalName: 'B.srt', newName: 'Same2.srt', pathSegments: ['S'], companionOf: 'b' },
  ], { rootCid: 'r', delayMs: 0 });
  const touched = calls.flatMap((c) => c[1]);
  check(
    'companion of blocked video is skipped',
    !touched.includes('bs') && results.some((r) => r.id === 'bs' && !r.ok),
    JSON.stringify({ calls, results }),
  );
}

{
  // 主文件改名失败：字幕跟着失败，不单独移走
  const moved = [];
  const api = {
    async ensurePath() { return 'd1'; },
    async batchRename(map) {
      if (Object.keys(map).includes('v')) throw new Error('rename fail');
    },
    async moveFilesBatched(ids) { moved.push(...ids); },
  };
  await executeOrganize(api, [
    { id: 'v', selected: true, originalName: 'V.mkv', newName: 'X.mkv', pathSegments: ['S'] },
    { id: 'vs', selected: true, originalName: 'V.srt', newName: 'X.srt', pathSegments: ['S'], companionOf: 'v' },
  ], { rootCid: 'r', delayMs: 0 });
  check('companion not moved when parent rename fails', !moved.includes('vs') && !moved.includes('v'), JSON.stringify(moved));
}

{
  // 移动模式下在改名阶段停止：不能把没移动的文件报成功
  let stop = false;
  const api = {
    async ensurePath() { return 'd1'; },
    async batchRename() { stop = true; },
    async moveFilesBatched() { throw new Error('should not move'); },
  };
  const results = await executeOrganize(api, [
    { id: 'a', selected: true, originalName: 'A.mkv', newName: 'B.mkv', pathSegments: ['S'] },
  ], { rootCid: 'r', delayMs: 0, shouldStop: () => stop });
  check('stop before move reports no success', !results.some((r) => r.ok), JSON.stringify(results));
}

{
  // 仅重命名模式中途停止：没改到的不算成功
  let n = 0;
  const api = {
    async batchRename() { n += 1; },
  };
  const rows = Array.from({ length: 60 }, (_, i) => ({
    id: `r${i}`, selected: true, originalName: `a${i}.mkv`, newName: `b${i}.mkv`, pathSegments: [],
  }));
  const results = await executeOrganize(api, rows, {
    rootCid: 'r', moveFiles: false, delayMs: 0, shouldStop: () => n >= 1,
  });
  check('rename-only stop marks only renamed rows ok', results.filter((r) => r.ok).length === 50, String(results.length));
}

check(
  'companionNewName keeps lang suffix',
  companionNewName('良医 - S01E01.mkv', 'The.Good.Doctor.S01E01.chs.srt') === '良医 - S01E01.chs.srt',
);

/* ---------- cleanFoldersWithoutVideo ---------- */

/** tree: cid → items；文件夹项 { fc:'0', cid, n }，文件项 { fc:'1', fid, n, s } */
function fakeCleanupApi(tree) {
  const deleted = [];
  return {
    deleted,
    async listAllFiles(cid) { return tree[cid] || []; },
    async deleteFiles(ids) { deleted.push(...ids); },
  };
}
const dir = (cid, n) => ({ fc: '0', cid, n });
const file = (fid, n, s = 1 * MB) => ({ fc: '1', fid, n, s });

{
  // 限定模式：只删源目录（及其仅含垃圾的子目录/祖先），不动无关的文档目录
  const api = fakeCleanupApi({
    root: [dir('dl', '下载'), dir('docs', '文档'), dir('music', '音乐')],
    dl: [dir('rel', 'Show.S01.1080p')],
    rel: [file('nfo', 'Show.nfo'), dir('smp', 'Sample')],
    smp: [file('smpv', 'show-sample.mkv', 20 * MB)],
    docs: [file('pdf', '合同.pdf')],
    music: [file('m1', '01.mp3', 8 * MB)],
  });
  await cleanFoldersWithoutVideo(api, 'root', { delayMs: 0, onlyCids: ['rel'] });
  check(
    'limited cleanup removes only source branch',
    api.deleted.includes('dl') && !api.deleted.includes('docs') && !api.deleted.includes('music'),
    JSON.stringify(api.deleted),
  );
}

{
  // 限定模式：祖先目录里有非垃圾文件时保留祖先
  const api = fakeCleanupApi({
    root: [dir('dl', '下载')],
    dl: [dir('rel', 'Show'), file('pdf', '说明书.pdf')],
    rel: [file('nfo', 'Show.nfo')],
  });
  await cleanFoldersWithoutVideo(api, 'root', { delayMs: 0, onlyCids: ['rel'] });
  check(
    'ancestor with user files survives',
    api.deleted.includes('rel') && !api.deleted.includes('dl'),
    JSON.stringify(api.deleted),
  );
}

{
  // 手动（全量）模式：音乐目录不再被当成空夹删除
  const api = fakeCleanupApi({
    root: [dir('music', '音乐'), dir('empty', '空')],
    music: [file('m1', '01.mp3', 8 * MB), file('m2', 'Track 02.flac', 25 * MB)],
    empty: [],
  });
  await cleanFoldersWithoutVideo(api, 'root', { delayMs: 0 });
  check(
    'audio folder kept in full cleanup',
    !api.deleted.includes('music') && !api.deleted.includes('m1') && api.deleted.includes('empty'),
    JSON.stringify(api.deleted),
  );
}

{
  // 超过 maxDepth 没扫到的目录：内容未知，不能删
  const api = fakeCleanupApi({
    root: [dir('a', 'a')],
    a: [dir('b', 'b')],
    b: [file('v', 'Movie.2020.mkv', 2000 * MB)],
  });
  await cleanFoldersWithoutVideo(api, 'root', { delayMs: 0, maxDepth: 1 });
  check('unscanned deep folder is protected', api.deleted.length === 0, JSON.stringify(api.deleted));
}

{
  // 扫描中途停止：一个都不删
  let calls = 0;
  const api = fakeCleanupApi({
    root: [dir('a', 'a'), dir('b', 'b')],
    a: [],
    b: [],
  });
  const result = await cleanFoldersWithoutVideo(api, 'root', {
    delayMs: 0,
    shouldStop: () => (calls += 1) > 2,
  });
  check('aborted scan deletes nothing', result.aborted && api.deleted.length === 0, JSON.stringify(api.deleted));
}

check('01.mp3 is not junk', isCleanupJunkFile({ fc: '1', fid: '1', n: '01.mp3', s: 8 * MB }) === false);
check('ad-named mp3 is still junk', isCleanupJunkFile({ fc: '1', fid: '1', n: '更多资源请访问 www.abc.com.mp3', s: 1 * MB }) === true);

/* ---------- createApi115 ---------- */

/** 假 115：folders: cid → [{ cid, n }]，files: cid → [{ fid, n }] */
function fake115({ folders = {}, files = {} } = {}) {
  const listCalls = [];
  let nextCid = 1000;
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const json = (data) => ({ status: 200, text: async () => JSON.stringify(data) });
    if (u.pathname === '/files') {
      const cid = u.searchParams.get('cid');
      listCalls.push(cid);
      const data = [
        ...(folders[cid] || []).map((f) => ({ fc: '0', cid: f.cid, n: f.n })),
        ...(files[cid] || []).map((f) => ({ fc: '1', fid: f.fid, cid, n: f.n, s: 100 * MB })),
      ];
      return json({ state: true, errno: '0', count: data.length, data });
    }
    if (u.pathname === '/files/add') {
      const form = new URLSearchParams(init.body);
      const cid = String(nextCid++);
      (folders[form.get('pid')] ||= []).push({ cid, n: form.get('cname') });
      return json({ state: true, cid, cname: form.get('cname') });
    }
    return json({ state: false, error: 'unknown' });
  };
  return { fetchFn, listCalls };
}

{
  const { fetchFn } = fake115({ files: { 1: [{ fid: 'x', n: 'a.mkv' }] } });
  const api = createApi115(fetchFn);
  let ok = true;
  try {
    await api.listFiles('1');
  } catch {
    ok = false;
  }
  check('errno "0" is not treated as error', ok);
}

{
  // 同一父目录下新建多个子目录：父目录只列一次
  const { fetchFn, listCalls } = fake115({ folders: { r: [{ cid: 'tv', n: '剧集' }] } });
  const api = createApi115(fetchFn);
  for (let i = 0; i < 5; i++) await api.ensurePath(['剧集', `Show ${i}`, 'Season 01'], 'r');
  const tvLists = listCalls.filter((c) => c === 'tv').length;
  check('ensurePath lists each parent once', tvLists === 1, JSON.stringify(listCalls));
}

{
  // 并发递归扫描：所有层级文件都拿到，且带相对路径
  const { fetchFn } = fake115({
    folders: { r: [{ cid: 'a', n: 'A' }, { cid: 'b', n: 'B' }], a: [{ cid: 'a1', n: 'A1' }] },
    files: { r: [{ fid: 'f0', n: '0.mkv' }], a: [{ fid: 'f1', n: '1.mkv' }], a1: [{ fid: 'f2', n: '2.mkv' }], b: [{ fid: 'f3', n: '3.mkv' }] },
  });
  const api = createApi115(fetchFn);
  const files = await api.listAllFilesRecursive('r', { delayMs: 0, concurrency: 3 });
  const rel = Object.fromEntries(files.map((f) => [f.fid, f._relPath]));
  check(
    'recursive scan with concurrency',
    files.length === 4 && rel.f2 === 'A/A1' && rel.f3 === 'B' && rel.f0 === '',
    JSON.stringify(rel),
  );
}

console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
process.exit(fail ? 1 : 0);
