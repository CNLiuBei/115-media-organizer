import { fileId, fileName, fileSize } from './api115.js';
import { filterMediaFiles, attachCompanions, getMediaType, basenameNoExt } from './filter.js';
import { parseMediaFilename, bareEpisodeNumber, confirmedEpisodeGuess } from './parser.js';
import { buildRenamePlan, sanitizePathSegment } from './rename.js';
import { detectRegion } from './region.js';
import { preferCleanPathTitle, preferSearchTitle, titleFromRelPath } from './pathTitle.js';
import { metaFromRelPath, parseFolderMeta, extractTmdbId } from './folderMeta.js';

/**
 * Keep only the 115 fields the preview needs — full list items carry sha/thumb
 * payloads that bloat `state.rows` for big libraries.
 */
function previewItem(item, relPath) {
  return {
    _relPath: relPath || item?._relPath || '',
    // 非递归列表没有 _parentCid；115 文件行的 cid 就是所在目录
    _parentCid: String(item?._parentCid || item?.cid || ''),
  };
}

// 同一目录里至少这么多个带同类编号的文件（01.mkv 02.mkv … / 剧名01 剧名02 …）才当作分集
const NUMBERED_SIBLINGS_MIN = 3;
// 「片名+数字」既不补零也不带分隔时，要到这么多个才算分集（速度与激情1–10 这类系列电影不算）
const UNPADDED_SERIES_MIN = 11;
// 目录里混着多部作品时，一部作品至少占这么大比例，目录名才算是它的名字
const DOMINANT_TITLE_SHARE = 0.6;

function dirKey(item) {
  return `${item?._parentCid || item?.cid || ''}|${item?._relPath || ''}`;
}

function normTitleKey(title) {
  return String(title || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function candGroupKey(cand) {
  return cand.form === 'bare' || cand.form === 'lead' ? cand.form : `title|${cand.key || ''}`;
}

/** 目录 → 其中没有集数标记、只带数字的视频文件，按写法分组（纯数字 / 数字在前 / 同一片名+数字） */
function collectNumberGroups(entries) {
  const byDir = new Map();
  for (const { item, type, parsed } of entries) {
    if (type !== 'video') continue;
    const key = dirKey(item);
    let dir = byDir.get(key);
    if (!dir) {
      dir = { groups: new Map(), titleless: new Set() };
      byDir.set(key, dir);
    }
    const cand = parsed._cand;
    if (cand) {
      const gk = candGroupKey(cand);
      let g = dir.groups.get(gk);
      if (!g) {
        g = { nums: new Set(), padded: false, sepCjk: true };
        dir.groups.set(gk, g);
      }
      g.nums.add(cand.num);
      if (cand.padded) g.padded = true;
      if (!(cand.sep && cand.cjk)) g.sepCjk = false;
    } else if (parsed.kind === 'tv' && parsed.episode != null && parsed.titleFromPath) {
      // 第04集.mkv / EP05.mkv：和纯数字文件一样靠目录名认剧，算同一部剧的旁证
      dir.titleless.add(parsed.episode);
    }
  }
  return byDir;
}

/** 同目录里有足够多同一写法的编号文件，这个数字才是集号 */
function siblingsConfirm(dir, cand) {
  const g = dir?.groups.get(candGroupKey(cand));
  if (!g) return false;
  if (cand.form === 'bare') {
    return new Set([...g.nums, ...dir.titleless]).size >= NUMBERED_SIBLINGS_MIN;
  }
  // 01.开端 和 01.钢铁侠（按顺序排的电影合集）长得一样，旁证不算数，得目录写明是剧集
  if (cand.form === 'lead' || g.nums.size < NUMBERED_SIBLINGS_MIN) return false;
  // 叶问 1 … 叶问 4 是系列电影：不补零的编号要么够多，要么有超过 10 的
  return g.padded || g.nums.size >= UNPADDED_SERIES_MIN || (g.sepCjk && Math.max(...g.nums) > 10);
}

/** 目录|片名 → 这个片名后面跟过哪些日期（奔跑吧 20240510 / 奔跑吧 20240517 …） */
function collectDateGroups(entries) {
  const byKey = new Map();
  for (const { item, type, parsed } of entries) {
    const air = parsed._airCand;
    if (type !== 'video' || !air) continue;
    const key = `${dirKey(item)}|${air.key}`;
    if (!byKey.has(key)) byKey.set(key, new Set());
    byKey.get(key).add(air.date);
  }
  return byKey;
}

/**
 * Season 2 目录里的 Show 201 / Season 1 里的 friends.103：百位就是季号，后两位才是集号。
 * 同组编号必须全都符合这个读法（夹着 1–99 或整百的是连续编号，不拆）。
 */
function seasonPrefixedEpisode(parsed, cand, group, name) {
  if (!cand || !group || parsed.kind !== 'tv' || parsed.seasonAssumed) return null;
  const season = parsed.season;
  const num = cand.num;
  if (!(season >= 1) || parsed.episode !== num || num < 101) return null;
  const fits = (n) => Math.floor(n / 100) === season && n % 100 >= 1;
  if (!fits(num)) return null;
  for (const n of group.nums) if (!fits(n)) return null;
  // 第 1 季最容易和「连续编号放在 Season 1 里」混淆：只认 friends.103 这种欧美老式写法
  if (season === 1) {
    const latin = !!cand.key && !cand.cjk && /[a-z]/.test(cand.key);
    if (cand.form !== 'tail' || !latin || /[\[【]/.test(name)) return null;
  }
  const end = cand.numEnd != null && fits(cand.numEnd) ? cand.numEnd % 100 : null;
  return { episode: num % 100, episodeEnd: end };
}

/** 文件名自己带的片名（归一化）；片名取自目录、或只是一个没被认成集号的数字时为空 */
function ownTitleKey(parsed) {
  if (parsed.titleFromPath) return '';
  const cand = parsed._cand;
  if (cand && (cand.form === 'bare' || cand.form === 'lead') && parsed.episode == null) return '';
  if (!parsed.title || parsed.title === 'unknown') return '';
  return normTitleKey(parsed.title);
}

/** 目录 → 里面的文件各自带了哪些片名、各有几个 */
function collectOwnTitles(entries) {
  const byDir = new Map();
  for (const { item, type, parsed } of entries) {
    if (type !== 'video') continue;
    const own = ownTitleKey(parsed);
    if (!own) continue;
    const key = dirKey(item);
    let dir = byDir.get(key);
    if (!dir) {
      dir = { titles: new Map(), total: 0 };
      byDir.set(key, dir);
    }
    dir.titles.set(own, (dir.titles.get(own) || 0) + 1);
    dir.total += 1;
  }
  return byDir;
}

function cjkOnly(text) {
  return String(text || '').replace(/[^\u4e00-\u9fff\u3040-\u30ff]/g, '');
}

/**
 * 目录名是不是这个文件的片名。「追剧/庆余年.S02E01 + 繁花.S01E01」「华语/让子弹飞.2010」
 * 这类合集目录不是——拿它当片名会让里面所有文件查成同一部。
 */
function folderNamesThisTitle(dirTitles, ownKey, ownTitle, pathTitle) {
  if (ownKey === normTitleKey(pathTitle)) return true;
  const own = cjkOnly(ownTitle);
  const path = cjkOnly(pathTitle);
  if (own.length >= 2 && path.length >= 2 && !own.includes(path) && !path.includes(own)) {
    let shared = false;
    for (let i = 0; i < own.length - 1 && !shared; i++) {
      shared = path.includes(own.slice(i, i + 2));
    }
    if (!shared) return false;
  }
  if (dirTitles && dirTitles.titles.size >= 2) {
    let family = 0;
    for (const [key, count] of dirTitles.titles) {
      if (sameTitleFamily(ownKey, key)) family += count;
    }
    if (family / (dirTitles.total || 1) < DOMINANT_TITLE_SHARE) return false;
  }
  return true;
}

/** Inception / Inception Making Of 算一家；叶问1 / 叶问2、Iron Man / Iron Man 2 是不同的片子 */
function sameTitleFamily(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long.startsWith(short) && !/^\d+$/.test(long.slice(short.length));
}

const EMPTY_PATH_META = { title: '', year: null, tmdbId: null, folder: '' };

/** 扫描目录自己的名字：剧名 / 年份 / tmdb / 是否一看就是某部作品的目录 */
function rootContext(rootName) {
  const seg = String(rootName || '').replace(/[\\/]+/g, ' ').trim();
  if (!seg) return { seg: '', meta: EMPTY_PATH_META, title: null, isMedia: false };
  return {
    seg,
    meta: metaFromRelPath(seg),
    title: titleFromRelPath(seg),
    isMedia: /\((?:19|20)\d{2}\)|tmdb|第\s*\S+\s*季|Season\s*\d|(?<![A-Za-z0-9])S\d{1,2}(?![A-Za-z0-9])|全\s*\d+\s*集|\d{3,4}p|WEB-?DL|BluRay/i.test(seg),
  };
}

/**
 * Build preview rows from 115 file list items.
 * `rootName`: name of the scanned folder itself. `_relPath` starts below it, so without the
 * name a show folder scanned directly has nothing to say what its numbered files belong to.
 * Used for hints only (title / season / kind); path comparison keeps using `_relPath`.
 */
export function buildPreviewRows(allItems, settings, { enrichMap, sameRoot = true, rootName = '' } = {}) {
  const media = filterMediaFiles(allItems, settings, { primaryOnly: true });
  const companions = (settings.includeSubtitle || settings.includeImage)
    ? attachCompanions(media, allItems).filter((item) => {
      const type = item._mediaType;
      if (type === 'subtitle' && !settings.includeSubtitle) return false;
      if (type === 'image' && !settings.includeImage) return false;
      return true;
    })
    : [];

  const rows = [];
  const videoRowsById = new Map();
  const root = rootContext(rootName);
  const hintPathOf = (relPath) => (root.seg ? (relPath ? `${root.seg}/${relPath}` : root.seg) : relPath);

  // 第一遍：逐个解析，按目录统计没有集数标记的编号文件
  const entries = media.map((item) => {
    const name = fileName(item);
    const relPath = item._relPath || '';
    return {
      item,
      name,
      relPath,
      type: getMediaType(name),
      parsed: parseMediaFilename(name, { relPath: hintPathOf(relPath) }),
    };
  });
  const numberGroups = collectNumberGroups(entries);
  const dateGroups = collectDateGroups(entries);
  // 第二遍：同目录旁证够了的，把那个数字认作集号 / 那个日期认作播出日期重新解析
  for (const entry of entries) {
    if (entry.type !== 'video') continue;
    const dir = numberGroups.get(dirKey(entry.item));
    const cand = entry.parsed._cand;
    const air = entry.parsed._airCand;
    const numbered = !!cand && entry.parsed.episode == null && siblingsConfirm(dir, cand);
    const daily = !!air && (dateGroups.get(`${dirKey(entry.item)}|${air.key}`)?.size || 0) >= 2;
    if (numbered || daily) {
      entry.parsed = parseMediaFilename(entry.name, {
        relPath: hintPathOf(entry.relPath),
        numberedSiblings: numbered,
        dailySiblings: daily,
      });
    }
    const now = entry.parsed._cand;
    const split = seasonPrefixedEpisode(
      entry.parsed,
      now,
      now ? dir?.groups.get(candGroupKey(now)) : null,
      entry.name,
    );
    if (split) {
      entry.parsed.episode = split.episode;
      if (split.episodeEnd != null) entry.parsed.episodeEnd = split.episodeEnd;
      else delete entry.parsed.episodeEnd;
    }
  }
  const ownTitles = collectOwnTitles(entries);

  for (const entry of entries) {
    const { item, name, relPath, type } = entry;
    const hintPath = hintPathOf(relPath);
    let parsed = entry.parsed;
    const ownKey = ownTitleKey(parsed);
    delete parsed._cand;
    delete parsed._airCand;
    let pathMeta = metaFromRelPath(relPath);
    let extractedPathTitle = titleFromRelPath(relPath);
    // 子目录没给出片名时才看扫描目录的名字；文件自带片名的，只有它明显是这部作品的目录才用
    if (!pathMeta.title && !extractedPathTitle && root.meta.title) {
      const rootKey = normTitleKey(root.title || root.meta.title);
      if (!ownKey || root.isMedia || ownKey === rootKey) {
        pathMeta = root.meta;
        extractedPathTitle = root.title;
      }
    }
    // Prefer extracted CJK show title over messy release-folder parse
    let pathTitle = preferCleanPathTitle(pathMeta.title, extractedPathTitle);
    if (
      pathTitle
      && ownKey
      && !pathMeta.tmdbId
      && /[\u4e00-\u9fff]/.test(pathTitle)
      && !folderNamesThisTitle(ownTitles.get(dirKey(item)), ownKey, parsed.title, pathTitle)
    ) {
      pathTitle = null;
      pathMeta = EMPTY_PATH_META;
    }
    parsed.pathTitle = pathTitle || null;
    // 片名取自目录时，用这里更干净的提取结果（去掉发布信息后的那一段）
    if (
      parsed.titleFromPath
      && pathTitle
      && pathTitle !== parsed.title
      && String(parsed.title || '').includes(pathTitle)
    ) {
      parsed.title = pathTitle;
    }
    const localTitle = parsed.title;
    const fileMeta = parseFolderMeta(basenameNoExt(name));
    // Year / TMDB: path folder first, then filename markers
    parsed.seriesYear = pathMeta.year || null;
    if (pathMeta.year && !parsed.year) parsed.year = pathMeta.year;
    // 1923.S01E02：那个年份就是剧名，不是年份
    if (!parsed.year && fileMeta.year && fileMeta.year !== parsed.title) parsed.year = fileMeta.year;
    const tid = pathMeta.tmdbId || fileMeta.tmdbId || extractTmdbId(name) || extractTmdbId(relPath);
    if (tid) parsed.tmdbId = tid;
    // Organized folder title wins when it carries tmdb id (stable series name)
    if (pathMeta.tmdbId && pathMeta.title) {
      if (
        /[\u4e00-\u9fff]/.test(pathMeta.title)
        || !parsed.title
        || parsed.title === 'unknown'
      ) {
        if (
          /[A-Za-z]{3,}/.test(parsed.title || '')
          && !/[\u4e00-\u9fff]/.test(parsed.title || '')
        ) {
          parsed.originalTitle = parsed.originalTitle || parsed.title;
        }
        parsed.title = pathMeta.title;
      }
    }
    // Keep English release name when path provides Chinese show title
    if (
      pathTitle
      && /[\u4e00-\u9fff]/.test(pathTitle)
      && /[A-Za-z]{3,}/.test(parsed.title || '')
      && !/[\u4e00-\u9fff]/.test(parsed.title || '')
    ) {
      parsed.originalTitle = parsed.originalTitle || parsed.title;
    }
    parsed.searchTitle = preferSearchTitle(parsed.title, parsed.pathTitle);
    parsed.relPath = relPath || '';
    parsed.categoryPath = hintPath;
    let enrich = enrichMap?.get(fileId(item));
    // SxxExx locked as TV — never apply a movie TMDB hit (Strawman movie vs 稻草人 series)
    if (
      enrich
      && enrich.kind === 'movie'
      && parsed.kind === 'tv'
      && parsed.season != null
      && parsed.episode != null
    ) {
      enrich = null;
    }
    if (enrich) {
      parsed = {
        ...parsed,
        localTitle,
        pathTitle: parsed.pathTitle,
        searchTitle: parsed.searchTitle,
        title: enrich.title || parsed.title,
        year: enrich.year || parsed.year,
        seriesYear: enrich.year || parsed.seriesYear,
        kind: enrich.kind || parsed.kind,
        metaSource: enrich.source,
        metaScore: enrich.score,
        tmdbId: enrich.id || parsed.tmdbId,
        originalTitle: enrich.originalTitle || parsed.originalTitle,
        originCountries: enrich.originCountries || parsed.originCountries,
        originalLanguage: enrich.originalLanguage || parsed.originalLanguage,
        isAnimation: enrich.isAnimation ?? parsed.isAnimation,
        isAnime: enrich.isAnime || parsed.isAnime,
        posterUrl: enrich.posterUrl || parsed.posterUrl,
        calibrated: enrich.title && enrich.title !== localTitle,
      };
      // Episode markers always win over metadata kind
      if (parsed.season != null && parsed.episode != null) parsed.kind = 'tv';
    } else {
      parsed.localTitle = localTitle;
      // Already organized with {tmdb-id}: treat as calibrated before network round-trip
      if (parsed.tmdbId) {
        parsed.metaSource = 'path-tmdb';
        parsed.metaScore = 1;
      }
    }
    // 04.mkv：认定为剧集但文件名只有集号 → 数字即集数，否则整部剧都排成 E00 互相冲突。
    // 庆余年 8.mp4 这类「片名+数字」只有元数据确认是剧集时才把数字当集号
    if (parsed.kind === 'tv' && parsed.episode == null) {
      const guessEp = bareEpisodeNumber(name)
        ?? (enrich ? confirmedEpisodeGuess(parsed, enrich.title) : null);
      if (guessEp != null) {
        parsed.episode = guessEp;
        if (parsed.season == null) {
          parsed.season = 1;
          parsed.seasonAssumed = true;
        }
      }
    }
    if (parsed.kind === 'tv') {
      // 地区：TMDB 产地优先（见 detectRegion）
      parsed.region = detectRegion({
        filename: name,
        title: parsed.title,
        relPath: hintPath,
        tags: parsed.tags,
        originCountries: parsed.originCountries,
        originalLanguage: parsed.originalLanguage,
        isAnime: parsed.isAnime,
      });
    }
    const plan = buildRenamePlan(parsed, settings);
    const row = {
      id: fileId(item),
      selected: true,
      originalName: name,
      size: fileSize(item),
      mediaType: type,
      parsed,
      newName: plan.newName,
      pathSegments: plan.pathSegments,
      pathDisplay: plan.pathDisplay,
      kind: plan.kind,
      companionOf: null,
      item: previewItem(item, relPath),
      alreadyOrganized: false,
    };
    row.alreadyOrganized = isAlreadyOrganized(row, { sameRoot });
    // Already at target → default off so re-scan won't re-move
    if (row.alreadyOrganized) row.selected = false;
    rows.push(row);
    if (type === 'video') videoRowsById.set(row.id, row);
  }

  for (const item of companions) {
    const parent = videoRowsById.get(item._companionOf);
    if (!parent) continue;
    const name = fileName(item);
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
    const newName = companionNewName(parent.newName, name);
    rows.push({
      id: fileId(item),
      selected: parent.selected,
      originalName: name,
      size: fileSize(item),
      mediaType: item._mediaType,
      parsed: { ...parent.parsed, ext },
      newName,
      pathSegments: [...parent.pathSegments],
      pathDisplay: parent.pathDisplay,
      kind: parent.kind,
      companionOf: parent.id,
      item: previewItem(item),
      alreadyOrganized: parent.alreadyOrganized,
    });
  }

  return rows;
}

const COMPANION_LANG_SUFFIX_RE = /\.(zh|zh-cn|zh-hans|zh-hant|chs|cht|en|eng|jp|jpn|sc|tc|und)$/i;

/** 字幕/NFO 跟随主文件改名，保留原文件的语言后缀（.zh / .eng …）与扩展名。 */
export function companionNewName(parentNewName, companionOriginalName) {
  const original = String(companionOriginalName || '');
  const ext = original.includes('.') ? original.slice(original.lastIndexOf('.')) : '';
  const lang = basenameNoExt(original).match(COMPANION_LANG_SUFFIX_RE)?.[0] || '';
  return `${basenameNoExt(String(parentNewName || ''))}${lang}${ext}`;
}

function normSeg(s) {
  const raw = String(s || '').trim().toLowerCase();
  const season = raw.match(/^season\s*0*(\d+)$/i);
  if (season) return `season ${Number(season[1])}`;
  return raw;
}

function pathSegsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (normSeg(a[i]) !== normSeg(b[i])) return false;
  }
  return true;
}

function isPathSuffix(longSegs, shortSegs) {
  if (!shortSegs.length || shortSegs.length > longSegs.length) return false;
  const offset = longSegs.length - shortSegs.length;
  for (let i = 0; i < shortSegs.length; i++) {
    if (normSeg(longSegs[offset + i]) !== normSeg(shortSegs[i])) return false;
  }
  return true;
}

/**
 * True when file already sits at (or under) the planned destination with the same name.
 * Handles scan-root being above or equal to the media library root.
 *
 * `sameRoot` must be false when the resolved target root is NOT the scan root:
 * the two paths are then relative to different folders and cannot be compared, so we
 * conservatively report "not organized" instead of silently unselecting files that
 * still need to be moved.
 */
export function isAlreadyOrganized(row, { sameRoot = true } = {}) {
  if (!row) return false;
  const nameSame = String(row.newName || '') === String(row.originalName || '');
  if (!nameSame) return false;

  const planned = (row.pathSegments || []).map((s) => String(s || '').trim()).filter(Boolean);
  const current = String(row.item?._relPath || '')
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Rename-only / empty path → name match is enough
  if (!planned.length) return true;

  // Different target root → relative paths are not comparable
  if (!sameRoot) return false;

  // Equal paths, or scan-root is above the library (current is longer).
  // Do not treat current as organized just because it matches a tail segment
  // like "Season 01" while the show folder is still missing.
  if (pathSegsEqual(planned, current) || isPathSuffix(current, planned)) {
    return true;
  }

  // Strong signal: same {tmdb-id} folder + matching Season.
  // planned deeper than current means an extra layout prefix (e.g. 根路径前缀 "媒体库")
  // is still missing on disk — not at target.
  if (planned.length > current.length) return false;
  const tid = String(row.parsed?.tmdbId || '').trim();
  if (/^\d+$/.test(tid)) {
    const marker = `{tmdb-${tid}}`.toLowerCase();
    const inCurrent = current.some((s) => s.toLowerCase().includes(marker));
    const inPlanned = planned.some((s) => s.toLowerCase().includes(marker));
    if (inCurrent && inPlanned) {
      const planFolder = planned.find((s) => s.toLowerCase().includes(marker));
      const curFolder = current.find((s) => s.toLowerCase().includes(marker));
      // Same id in a differently titled folder is not "already at target"
      if (!planFolder || !curFolder || normSeg(planFolder) !== normSeg(curFolder)) {
        return false;
      }
      if (row.kind === 'tv') {
        const curSeason = current.find((s) => /^Season\s*\d+$/i.test(s));
        const planSeason = planned.find((s) => /^Season\s*\d+$/i.test(s));
        if (curSeason && planSeason) return normSeg(curSeason) === normSeg(planSeason);
      }
      return true;
    }
  }
  return false;
}

/** Refresh alreadyOrganized flags after rename/path edits. */
export function refreshOrganizeStatus(rows, { sameRoot = true } = {}) {
  const list = rows || [];
  const companions = new Map();
  for (const c of list) {
    if (!c.companionOf) continue;
    const bucket = companions.get(c.companionOf);
    if (bucket) bucket.push(c);
    else companions.set(c.companionOf, [c]);
  }
  for (const row of list) {
    if (row.companionOf) continue;
    row.alreadyOrganized = isAlreadyOrganized(row, { sameRoot });
    // 已在位不可再勾选：清掉旧勾选，避免底部“已选”计数与禁用的复选框不一致
    if (row.alreadyOrganized) row.selected = false;
    for (const c of companions.get(row.id) || []) {
      c.alreadyOrganized = row.alreadyOrganized;
      if (row.alreadyOrganized) c.selected = false;
    }
  }
  return rows;
}

const RENAME_CHUNK = 50;

function pathKey(segments) {
  return (segments || []).map((s) => String(s || '').trim()).filter(Boolean).join('\u0001');
}

/**
 * Execute rename + move in batches (like official multi-select).
 * 1) ensurePath once per unique destination
 * 2) one/few batch_rename calls
 * 3) one move per destination folder (many fids)
 *
 * @param {object} api createApi115 instance
 * @param {object[]} rows
 * @param {object} options
 */
export async function executeOrganize(api, rows, {
  rootCid = '0',
  moveFiles = true,
  delayMs = 80,
  onProgress,
  signal,
  shouldStop,
} = {}) {
  // Skip empty / bogus ids (fid "0" is not a real file) and anything already at target
  const selected = rows.filter(
    (r) => r.selected && !r.alreadyOrganized && r.id && String(r.id) !== '0',
  );
  const total = selected.length;
  const results = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const stopped = () => !!(signal?.aborted || (typeof shouldStop === 'function' && shouldStop()));
  const pause = async () => {
    if (delayMs > 0) await sleep(delayMs);
  };

  if (!total) return results;

  // Group by destination path
  /** @type {Map<string, { segments: string[], rows: object[] }>} */
  const groups = new Map();
  for (const row of selected) {
    const key = moveFiles ? pathKey(row.pathSegments) : '';
    if (!groups.has(key)) {
      groups.set(key, {
        segments: moveFiles ? (row.pathSegments || []) : [],
        rows: [],
      });
    }
    groups.get(key).rows.push(row);
  }

  /** id → 已记录失败；附属行（字幕/NFO）随主文件一起失败，避免孤零零被改名/移走 */
  const failedIds = new Set();
  const companionsByParent = new Map();
  for (const row of selected) {
    if (!row.companionOf) continue;
    const bucket = companionsByParent.get(row.companionOf);
    if (bucket) bucket.push(row);
    else companionsByParent.set(row.companionOf, [row]);
  }
  const failRow = (row, error) => {
    if (!row || failedIds.has(row.id)) return;
    failedIds.add(row.id);
    results.push({ id: row.id, ok: false, error });
    onProgress?.({
      phase: 'error',
      done: results.length,
      total,
      row,
      ok: false,
      error,
    });
    for (const c of companionsByParent.get(row.id) || []) {
      failRow(c, `主文件未完成，已跳过: ${row.originalName || row.id}`);
    }
  };

  // Same destination + same newName → later rows would overwrite on 115; fail them early
  const claimedTargets = new Set();
  for (const [key, group] of groups) {
    for (const row of group.rows) {
      const name = String(row.newName || row.originalName || '').trim().toLowerCase();
      if (!name) continue;
      const targetKey = `${key}\u0001${name}`;
      if (claimedTargets.has(targetKey)) {
        failRow(row, `目标重名冲突: ${row.newName || row.originalName}`);
      } else {
        claimedTargets.add(targetKey);
      }
    }
  }

  onProgress?.({
    phase: 'plan',
    done: 0,
    total,
    groupCount: groups.size,
  });

  // Resolve destination cid per group (cached ensurePath)
  /** @type {Map<string, string>} */
  const destByKey = new Map();
  let gi = 0;
  for (const [key, group] of groups) {
    if (stopped()) {
      onProgress?.({ phase: 'aborted', done: results.length, total });
      break;
    }
    gi += 1;
    onProgress?.({
      phase: 'mkdir',
      done: 0,
      total,
      groupIndex: gi,
      groupCount: groups.size,
      path: group.segments.join('/'),
    });
    try {
      const dest = moveFiles && group.segments.length
        ? await api.ensurePath(group.segments, rootCid)
        : String(rootCid || '0');
      destByKey.set(key, dest);
    } catch (err) {
      for (const row of group.rows) failRow(row, err.message || String(err));
      destByKey.set(key, null);
    }
    await pause();
  }

  // Batch rename only files whose destination exists (skip collisions / mkdir failures)
  const renameEntries = [];
  if (!stopped()) {
    for (const row of selected) {
      if (failedIds.has(row.id)) continue;
      if (moveFiles) {
        const key = pathKey(row.pathSegments);
        if (!destByKey.get(key)) continue;
      }
      if (row.newName && row.newName !== row.originalName) {
        renameEntries.push([row.id, row.newName]);
      }
    }
  }
  const renameCount = renameEntries.length;
  const renamedIds = new Set();
  if (renameCount && !stopped()) {
    onProgress?.({ phase: 'rename', done: 0, total, renameCount });
    const rowById = new Map(selected.map((r) => [r.id, r]));
    const renameBatch = typeof api.batchRename === 'function'
      ? (map) => api.batchRename(map)
      : (map) => api.batchRenameChunked(map, { chunkSize: RENAME_CHUNK });
    let fellBack = false;
    for (let i = 0; i < renameEntries.length; i += RENAME_CHUNK) {
      if (stopped()) break;
      const chunk = renameEntries.slice(i, i + RENAME_CHUNK);
      try {
        await renameBatch(Object.fromEntries(chunk));
        for (const [id] of chunk) renamedIds.add(id);
      } catch (err) {
        // 只对失败的这一批逐个重试；已成功的批次不重复改名
        if (!fellBack) {
          fellBack = true;
          onProgress?.({ phase: 'rename_fallback', done: 0, total, error: err.message || String(err) });
        }
        for (const [id, name] of chunk) {
          if (stopped()) break;
          try {
            await renameBatch({ [id]: name });
            renamedIds.add(id);
          } catch (e2) {
            failRow(rowById.get(id) || { id }, e2.message || String(e2));
          }
          await pause();
        }
      }
    }
    if (!fellBack) onProgress?.({ phase: 'rename_done', done: 0, total, renameCount });
    await pause();
  }

  // Batch move per destination
  if (moveFiles && !stopped()) {
    gi = 0;
    for (const [key, group] of groups) {
      if (stopped()) {
        onProgress?.({ phase: 'aborted', done: results.length, total });
        break;
      }
      gi += 1;
      const destCid = destByKey.get(key);
      if (!destCid) continue;
      const ids = group.rows.map((r) => r.id).filter((id) => !failedIds.has(id));
      if (!ids.length) continue;

      onProgress?.({
        phase: 'move',
        done: results.filter((r) => r.ok).length,
        total,
        groupIndex: gi,
        groupCount: groups.size,
        moveCount: ids.length,
        path: group.segments.join('/') || '(root)',
        destCid,
      });

      try {
        if (typeof api.moveFilesBatched === 'function') {
          await api.moveFilesBatched(ids, destCid, { chunkSize: 100 });
        } else {
          await api.moveFiles(ids, destCid);
        }
        for (const row of group.rows) {
          if (failedIds.has(row.id)) continue;
          results.push({ id: row.id, ok: true });
          onProgress?.({
            phase: 'done',
            done: results.length,
            total,
            row,
            ok: true,
          });
        }
      } catch (err) {
        // Fallback: move one-by-one for this group
        onProgress?.({
          phase: 'move_fallback',
          done: results.length,
          total,
          error: err.message || String(err),
          path: group.segments.join('/'),
        });
        for (const row of group.rows) {
          if (failedIds.has(row.id)) continue;
          try {
            await api.moveFiles([row.id], destCid);
            results.push({ id: row.id, ok: true });
            onProgress?.({ phase: 'done', done: results.length, total, row, ok: true });
          } catch (e2) {
            failRow(row, e2.message || String(e2));
          }
          await pause();
        }
      }
      await pause();
    }
  } else if (!moveFiles) {
    // 仅重命名：只有真正改过名（或本来就不用改名）的才算成功；中途停止的留给“重试失败”
    const renameNeeded = new Set(renameEntries.map(([id]) => id));
    for (const row of selected) {
      if (failedIds.has(row.id)) continue;
      if (renameNeeded.has(row.id) && !renamedIds.has(row.id)) continue;
      results.push({ id: row.id, ok: true });
      onProgress?.({ phase: 'done', done: results.length, total, row, ok: true });
    }
  }

  onProgress?.({
    phase: 'finished',
    done: results.length,
    total,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
  });

  return results;
}

export function summarizeRows(rows) {
  const selected = rows.filter((r) => r.selected);
  const byKind = { tv: 0, movie: 0, unknown: 0 };
  for (const r of selected) {
    byKind[r.kind] = (byKind[r.kind] || 0) + 1;
  }
  return {
    total: rows.length,
    selected: selected.length,
    byKind,
  };
}

/** Detect duplicate SxxExx within a group of rows. */
export function findDuplicateEpisodes(rows = []) {
  const counts = new Map();
  for (const row of rows) {
    if (row.companionOf || row.parsed?.kind !== 'tv') continue;
    const s = row.parsed.season ?? 1;
    const e = row.parsed.episode ?? 0;
    if (!e) continue;
    const key = `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n > 1)
    .map(([key, n]) => ({ key, count: n }));
}

/**
 * Find missing episode numbers within contiguous ranges per season.
 * e.g. E01,E02,E04 → missing E03 (ignores gaps larger than maxGap).
 */
export function findEpisodeGaps(rows = [], { maxGap = 20 } = {}) {
  /** @type {Map<number, Set<number>>} */
  const bySeason = new Map();
  for (const row of rows) {
    if (row.companionOf || row.parsed?.kind !== 'tv') continue;
    const s = Number(row.parsed.season ?? 1);
    const e = Number(row.parsed.episode ?? 0);
    if (!e) continue;
    if (!bySeason.has(s)) bySeason.set(s, new Set());
    bySeason.get(s).add(e);
    if (row.parsed.episodeEnd) {
      const end = Number(row.parsed.episodeEnd);
      for (let i = e; i <= end; i++) bySeason.get(s).add(i);
    }
  }
  const gaps = [];
  for (const [season, set] of [...bySeason.entries()].sort((a, b) => a[0] - b[0])) {
    const list = [...set].sort((a, b) => a - b);
    if (list.length < 2) continue;
    const min = list[0];
    const max = list[list.length - 1];
    if (max - min > maxGap * 3) continue; // too sparse, likely multi-pack noise
    for (let e = min; e <= max; e++) {
      if (set.has(e)) continue;
      // only report small holes
      const prev = list.filter((x) => x < e).pop();
      const next = list.find((x) => x > e);
      if (prev != null && next != null && next - prev <= maxGap) {
        gaps.push({
          key: `S${String(season).padStart(2, '0')}E${String(e).padStart(2, '0')}`,
          season,
          episode: e,
        });
      }
    }
  }
  return gaps;
}

/** Sort primary media rows by season/episode then name. */
export function sortRowsByEpisode(rows = []) {
  return [...rows].sort((a, b) => {
    if (a.companionOf && !b.companionOf) return 1;
    if (!a.companionOf && b.companionOf) return -1;
    const as = Number(a.parsed?.season ?? 0);
    const bs = Number(b.parsed?.season ?? 0);
    if (as !== bs) return as - bs;
    const ae = Number(a.parsed?.episode ?? 0);
    const be = Number(b.parsed?.episode ?? 0);
    if (ae !== be) return ae - be;
    return String(a.originalName || '').localeCompare(String(b.originalName || ''), 'zh');
  });
}

/**
 * Selected rows that share the same destination path + newName
 * (includes companions — two .zh.srt can overwrite each other on 115).
 * @returns {Array<{ path: string, name: string, ids: string[], count: number }>}
 */
export function findDestinationCollisions(rows = []) {
  const map = new Map();
  for (const row of rows) {
    if (!row.selected) continue;
    const path = (row.pathSegments || []).join('/');
    const name = String(row.newName || '').trim().toLowerCase();
    if (!name) continue;
    const key = `${path}\u0001${name}`;
    if (!map.has(key)) map.set(key, { path, name: row.newName, ids: [] });
    map.get(key).ids.push(row.id);
  }
  return [...map.values()]
    .filter((x) => x.ids.length > 1)
    .map((x) => ({ ...x, count: x.ids.length }));
}

export { sanitizePathSegment };
