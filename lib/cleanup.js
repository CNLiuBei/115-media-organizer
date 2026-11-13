import { fileName, folderCid, isFolder } from './api115.js';
import { getMediaType, isCleanupJunkFile, isJunkMediaName, isKeepableVideoFile } from './filter.js';

/**
 * Walk directory tree under rootCid:
 * 1) Delete ad/sample/tiny junk files (including inside no-video leftovers)
 * 2) Delete folders whose subtree has no keepable video/audio
 * Never deletes rootCid itself or any cid in protectCids.
 *
 * `onlyCids` limits deletion to those folders (typically the source folders files were
 * just moved out of), their subfolders and their ancestors below rootCid. Subfolders and
 * ancestors are only removed when they hold nothing but junk and every child folder is
 * removable too, so unrelated folders (文档 / 照片 …) survive.
 *
 * @param {ReturnType<import('./api115.js').createApi115>} api
 * @param {string} rootCid
 * @param {{
 *   delayMs?: number,
 *   maxDepth?: number,
 *   purgeJunkFiles?: boolean,
 *   protectCids?: Iterable<string>,
 *   onlyCids?: Iterable<string> | null,
 *   onProgress?: (p: object) => void,
 *   signal?: AbortSignal,
 *   shouldStop?: () => boolean,
 * }} [opts]
 * @returns {Promise<{
 *   scanned: number,
 *   deleted: Array<{cid:string,name:string,path:string}>,
 *   deletedJunk: Array<{id:string,name:string,path:string}>,
 *   skipped: number,
 *   aborted: boolean,
 * }>}
 */
export async function cleanFoldersWithoutVideo(api, rootCid, opts = {}) {
  const delayMs = opts.delayMs == null ? 300 : Math.max(0, Number(opts.delayMs) || 0);
  const maxDepth = Number(opts.maxDepth) || 40;
  const purgeJunk = opts.purgeJunkFiles !== false;
  const keepOpts = {
    // Do not apply organize minSizeMB here — a 40MB named episode must still
    // keep its folder. Scan size filter is for preview rows, not deletion.
    minSizeMB: 0,
    // 广告音视频几乎都 ≤30MB；有集数/片名/分辨率的小文件不按广告删
    adMaxBytes: opts.adMaxBytes != null ? Number(opts.adMaxBytes) : 30 * 1024 * 1024,
    absoluteMinBytes: opts.absoluteMinBytes != null
      ? Number(opts.absoluteMinBytes)
      : 5 * 1024 * 1024,
  };
  const protect = new Set(
    [...(opts.protectCids || [])].map(String).filter(Boolean),
  );
  const root = String(rootCid || '0');
  protect.add(root);
  protect.add('0');
  const onlySet = opts.onlyCids
    ? new Set([...opts.onlyCids].map(String).filter(Boolean))
    : null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const stopped = () => !!(opts.signal?.aborted || (typeof opts.shouldStop === 'function' && opts.shouldStop()));

  /** @type {Map<string, {
   *   cid: string,
   *   name: string,
   *   parentCid: string,
   *   depth: number,
   *   path: string[],
   *   scanned: boolean,
   *   hasVideo: boolean,
   *   hasOther: boolean,
   *   childCids: string[],
   *   junkFiles: Array<{ id: string, name: string }>,
   * }} */
  const nodes = new Map();
  /** Junk files directly under scan root (root itself is never deleted). */
  const rootJunk = [];
  /** @type {string[]} */
  let rootChildCids = [];
  const queue = [{ cid: root, name: '', parentCid: '', depth: 0, path: [] }];
  const visited = new Set();
  let scanned = 0;
  let aborted = false;

  const finish = (deleted = [], deletedJunk = [], skipped = 0) => {
    opts.onProgress?.({
      phase: 'done',
      scanned,
      deleted: deleted.length,
      deletedJunk: deletedJunk.length,
      skipped,
      aborted,
    });
    return { scanned, deleted, deletedJunk, skipped, aborted };
  };

  while (queue.length) {
    if (stopped()) {
      aborted = true;
      break;
    }
    const cur = queue.shift();
    if (!cur || visited.has(cur.cid) || cur.depth > maxDepth) continue;
    visited.add(cur.cid);
    scanned += 1;

    opts.onProgress?.({
      phase: 'scan',
      cid: cur.cid,
      path: cur.path.join('/'),
      scanned,
      queued: queue.length,
    });

    const items = await api.listAllFiles(cur.cid);
    let hasVideo = false;
    let hasOther = false;
    const childCids = [];
    /** @type {Array<{ id: string, name: string }>} */
    const junkFiles = [];

    for (const item of items) {
      if (isFolder(item)) {
        const child = folderCid(item);
        if (!child || visited.has(child)) continue;
        const name = fileName(item);
        childCids.push(child);
        nodes.set(child, {
          cid: child,
          name,
          parentCid: cur.cid,
          depth: cur.depth + 1,
          path: [...cur.path, name],
          scanned: false,
          hasVideo: false,
          hasOther: false,
          childCids: [],
          junkFiles: [],
        });
        queue.push({
          cid: child,
          name,
          parentCid: cur.cid,
          depth: cur.depth + 1,
          path: [...cur.path, name],
        });
      } else if (isKeepableMediaFile(item, keepOpts)) {
        hasVideo = true;
      } else if (isCleanupJunkFile(item, keepOpts)) {
        if (!purgeJunk) continue;
        // Files must use fid — cid is the parent folder on 115 file rows
        const id = String(item.fid || item.file_id || '').trim();
        const name = fileName(item);
        if (id && id !== '0') junkFiles.push({ id, name });
      } else {
        hasOther = true;
      }
    }

    if (cur.cid === root) {
      rootChildCids = childCids;
      rootJunk.push(...junkFiles.map((j) => ({ ...j, path: j.name })));
    } else {
      const node = nodes.get(cur.cid);
      if (node) {
        node.scanned = true;
        node.hasVideo = hasVideo;
        node.hasOther = hasOther;
        node.childCids = childCids;
        node.junkFiles = junkFiles;
      }
    }

    if (queue.length && delayMs > 0) await sleep(Math.min(delayMs, 200));
  }

  // 中途停止：目录树不完整，任何删除都可能误伤，直接收手
  if (aborted) return finish();

  // 超出 maxDepth 等原因没扫到的目录：内容未知，按“有视频”保护
  for (const node of nodes.values()) {
    if (!node.scanned) node.hasVideo = true;
  }

  // Propagate hasVideo from children to parents (deepest first)
  const ordered = [...nodes.values()].sort((a, b) => b.depth - a.depth);
  for (const node of ordered) {
    if (node.hasVideo) continue;
    for (const childId of node.childCids) {
      const child = nodes.get(childId);
      if (child?.hasVideo) {
        node.hasVideo = true;
        break;
      }
    }
  }

  // 限定模式：只允许 onlyCids、它们的子目录和祖先（扫描根以下）参与清理
  let allowed = null;
  if (onlySet) {
    allowed = new Set();
    const stack = [];
    for (const cid of onlySet) {
      if (cid === root) {
        stack.push(...rootChildCids);
        continue;
      }
      if (!nodes.has(cid)) continue;
      stack.push(cid);
      // 祖先只加自己，不展开它们的其它子目录
      let up = nodes.get(nodes.get(cid).parentCid);
      while (up && !allowed.has(up.cid)) {
        allowed.add(up.cid);
        up = nodes.get(up.parentCid);
      }
    }
    const expanded = new Set();
    while (stack.length) {
      const cid = stack.pop();
      if (expanded.has(cid)) continue;
      expanded.add(cid);
      allowed.add(cid);
      stack.push(...(nodes.get(cid)?.childCids || []));
    }
  }
  const junkAllowedAt = (cid) => !allowed || allowed.has(cid) || (cid === root && onlySet.has(root));

  // removable: 整棵子树无视频；限定模式下还要求子目录都可删，且非源目录里只有垃圾
  const removable = new Set();
  for (const node of ordered) {
    if (node.hasVideo || protect.has(node.cid)) continue;
    if (allowed) {
      if (!allowed.has(node.cid)) continue;
      if (!node.childCids.every((id) => removable.has(id))) continue;
      if (!onlySet.has(node.cid) && node.hasOther) continue;
    }
    removable.add(node.cid);
  }

  const deletedJunk = [];
  let skipped = 0;

  // 1) Always purge junk files first (root + every folder, including no-video leftovers).
  //    Folder delete alone can fail / leave promo PNGs behind on 115.
  if (purgeJunk) {
    const junkJobs = [];
    if (junkAllowedAt(root)) {
      for (const j of rootJunk) {
        junkJobs.push({ parentCid: root, path: j.path || j.name, ...j });
      }
    }
    for (const node of ordered) {
      if (protect.has(node.cid) || !junkAllowedAt(node.cid)) continue;
      for (const j of node.junkFiles || []) {
        junkJobs.push({
          parentCid: node.cid,
          path: [...node.path, j.name].join('/'),
          id: j.id,
          name: j.name,
        });
      }
    }

    for (let i = 0; i < junkJobs.length; i++) {
      if (stopped()) {
        aborted = true;
        break;
      }
      const job = junkJobs[i];
      opts.onProgress?.({
        phase: 'junk',
        name: job.name,
        path: job.path,
        done: i,
        total: junkJobs.length,
      });
      try {
        await api.deleteFiles([job.id], job.parentCid);
        deletedJunk.push({ id: job.id, name: job.name, path: job.path });
      } catch (err) {
        opts.onProgress?.({
          phase: 'error',
          name: job.name,
          path: job.path,
          error: err?.message || String(err),
        });
        skipped += 1;
      }
      if (delayMs > 0) await sleep(delayMs);
    }
  }
  if (aborted) return finish([], deletedJunk, skipped);

  // 2) Delete maximal removable folders (prefer deleting parent once)
  const toDelete = ordered.filter((node) => removable.has(node.cid) && !removable.has(node.parentCid));
  toDelete.sort((a, b) => b.depth - a.depth);

  const deleted = [];

  for (const node of toDelete) {
    if (stopped()) {
      aborted = true;
      break;
    }

    opts.onProgress?.({
      phase: 'delete',
      cid: node.cid,
      name: node.name,
      path: node.path.join('/'),
      done: deleted.length,
      total: toDelete.length,
    });

    const parentCid = node.parentCid || root;
    let ok = false;
    try {
      await api.deleteFiles([node.cid], parentCid);
      ok = true;
    } catch (err) {
      // Fallback: empty leftover files then retry folder once
      try {
        const leftovers = await api.listAllFiles(node.cid);
        const ids = leftovers
          .map((it) => (isFolder(it) ? folderCid(it) : String(it.fid || it.file_id || '').trim()))
          .filter((id) => id && id !== '0');
        if (ids.length) {
          await api.deleteFiles(ids, node.cid);
          if (delayMs > 0) await sleep(delayMs);
        }
        await api.deleteFiles([node.cid], parentCid);
        ok = true;
      } catch (err2) {
        opts.onProgress?.({
          phase: 'error',
          cid: node.cid,
          name: node.name,
          path: node.path.join('/'),
          error: err2?.message || err?.message || String(err2 || err),
        });
        skipped += 1;
      }
    }

    if (ok) {
      deleted.push({
        cid: node.cid,
        name: node.name,
        path: node.path.join('/'),
      });
    }

    if (delayMs > 0) await sleep(delayMs);
  }

  return finish(deleted, deletedJunk, skipped);
}

/** 能让文件夹“保留”的内容：有效视频，或非广告的音频（音乐目录不能被当空夹删）。 */
function isKeepableMediaFile(item, keepOpts) {
  if (isKeepableVideoFile(item, keepOpts)) return true;
  const name = fileName(item);
  return getMediaType(name) === 'audio' && !isJunkMediaName(name);
}
