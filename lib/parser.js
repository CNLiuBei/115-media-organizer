import { getExt } from './filter.js';
import { detectRegion } from './region.js';

const JUNK_TAGS = [
  '1080p', '720p', '2160p', '4k', '8k', '480p', '360p', '576p',
  'bluray', 'blu-ray', 'web-dl', 'webdl', 'webrip', 'hdtv', 'hdrip', 'bdrip', 'brrip', 'dvdrip', 'hdtvrip',
  'x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'av1', 'aac', 'ac3', 'eac3', 'ddp', 'dts', 'truehd', 'atmos', 'flac',
  'remux', 'proper', 'repack', 'extended', 'unrated', 'directors.cut', 'imax',
  'chinese', 'chs', 'cht', 'eng', 'multi', 'dual', 'subbed', 'dubbed',
  'hdr', 'hdr10', 'hdr10+', 'sdr', 'dv', 'dolby', 'vision', 'uhd',
  'sample', 'rarbg', 'yts', 'yify', 'sparks', 'ctrlhd', 'ntb', 'blacktv',
  '10bit', '8bit', 'ma', 'remastered', 'hybrid', 'amzn', 'nf', 'hulu', 'dsnp',
  'bd', 'hd', 'hq', 'hdtc', 'hdts', 'hdcam', '60fps', '120fps',
];

const JUNK_RE = new RegExp(
  `\\b(?:${JUNK_TAGS.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`,
  'gi',
);

// 1080P glued to a prefix or to the title: HD1080P / BD720P / 让子弹飞1080P
const RES_RE = /(?<![A-Za-z0-9])(?:BD|HD|DVD|WEB|UHD)?(?:4320|2160|1440|1080|720|576|540|480|360)[pPiI](?![A-Za-z0-9])/g;

// DDP5.1 / AAC2.0 / DTS-HD.MA.5.1 / H.265 — tokens a plain word boundary cannot catch
const AV_SPEC_RE = /(?<![A-Za-z0-9])(?:(?:DDP?|DD\+|E?AC-?3|AAC|DTS(?:-?HD)?(?:[. ]?MA)?|TrueHD|FLAC|LPCM)[. ]?[1-9][. ][0-9]|[HhXx][. ]26[45])(?![A-Za-z0-9])/gi;

const CN_JUNK_RE = /(?:中英双字|中英字幕|中文字幕|国粤双语|国英双语|国粤英|简繁字幕|双语字幕|特效字幕|蓝光原盘|杜比视界|中字|简中|繁中|简体|繁体|简繁|国语|粤语|国粤|台配|国配|内嵌|内封|外挂|双语|双字|中英|中日|无修|修复|高清|超清|蓝光|原盘|网盘|完整版|枪版|抢先|未删减|最终话|完结篇|高码率|高码|杜比)/g;

// 全36集 / 共36集 / 更新至12集 / 36集全 / 全集 / 1-2季 / 全3季 — pack notes, never part of a title
const PACK_RE = /(?:全|共)\s*\d+\s*[集话話期]|更新至\s*\d+\s*[集话話期]?|\d+\s*[集话話]全|全集|第?\s*[一二两三四五六七八九十\d]+\s*[-~～至到]\s*[一二两三四五六七八九十\d]+\s*季全?|[全共]\s*[一二两三四五六七八九十\d]+\s*季/g;

const RELEASE_GROUP_RE = /[-.](?:BlackTV|RARBG|YTS|YIFY|SPARKS|CTRLHD|NTB|CMCT|WiKi|FRDS|HDS|CHD|ADWeb|HAiKU|NTb|FLUX|AMZN|NF|HULU|DSNP|ATVP|iP|CMCTV|PTer|HHWEB|DBTV|HAWK)\s*$/i;

// First hard technical token — everything from here on is release info, not title/episode
const TECH_CUT_RE = /(?:^|[. _\-\[(（]|(?<=[\u4e00-\u9fff]))(?:(?:BD|HD|DVD|WEB|UHD)?(?:4320|2160|1440|1080|720|576|540|480|360)[pPiI]|[48][kK]|UHD|WEB-?DL|WEB-?Rip|Blu-?Ray|BDRip|BRRip|DVDRip|HDRip|HDTV(?:Rip)?|REMUX|HEVC|AVC|[xXhH][. ]?26[45]|AV1|AAC|AC3|E-?AC-?3|DDP?[257]|DTS|TrueHD|FLAC|Atmos|HDR|10bit|\d{2,3}fps)(?![A-Za-z0-9])/i;

// 【电影天堂】 / [BT天堂] / [www.xxx.com] — a download-site tag, says nothing about the kind
const SITE_TAG_RE = /天堂|迅雷|飘花|阳光电影|电影港|人人影视|影视网|剧集网|www\.|https?:|\.(?:com|net|org|cc|tv|me|vip|xyz|top)(?![a-z])|发布|首发|下载/i;

const SITE_DOMAIN_RE = /(?:https?[:：]\/\/)?(?:www|bbs)[. ][a-z0-9\-]+[. ](?:com|net|org|cc|tv|me|co|la|vip|xyz|top|info|cn|club|fun)(?![a-z])/i;

const CN_NUM_CHARS = '零〇一二两三四五六七八九十百千';
const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_ORDINAL_RE = new RegExp(`第\\s*([${CN_NUM_CHARS}]+)\\s*([季集话話期回])`, 'g');

// Bracket numbers that are a resolution, not an episode: [1080] [720]
const RES_NUMBERS = new Set([360, 480, 540, 576, 720, 1080, 1440, 2160, 4320]);

const GENERIC_FOLDER_RE = /^(?:动画电影|华语电影|外语电影|其他电影|剧集|电影|电视剧|连续剧|动漫|动画|番剧|综艺|纪录片|视频|影视|影片|未分类|合集|下载|我的下载|云下载|离线下载|迅雷下载|我的接收|我的视频|新建文件夹|临时|收藏|追剧|待看|已看|看过|Movies?|Shows|TV|TV Shows|Series|Anime|Videos?|Media|Downloads?|Unsorted|Specials|New Folder|Temp|Tmp)$/i;
const REGION_FOLDER_RE = /^(?:大陆剧|港台剧|日韩剧|欧美剧|其他剧集|国产剧|美剧|韩剧|日剧|英剧|港剧|台剧|泰剧|国产|华语|欧美|日韩|港台|国漫|日漫|美漫)$/;
const SEASON_FOLDER_RE = /^(?:(?:Season|Seasons|Saison)\s*\d+|S\d{1,2}|第\s*\S+\s*季)$/i;

/** Library / category / download folders that never name a show or movie. */
export function isGenericFolderName(name) {
  const n = String(name || '').trim();
  if (!n || GENERIC_FOLDER_RE.test(n) || REGION_FOLDER_RE.test(n)) return true;
  // 4K / 1080P / 国语 — a quality or language sub-folder (a year folder may still carry meta)
  return !/(?:19|20)\d{2}/.test(n.replace(RES_RE, ' ')) && !cleanTitle(cutAtTech(dropParens(n)));
}

/** Replace season / pack / language notes (第二季, 全36集, 国语中字 …) — never part of a title. */
export function stripPackNotes(text, sep = ' ') {
  return String(text || '')
    .replace(PACK_RE, sep)
    .replace(/第\s*[一二两三四五六七八九十百零〇\d]+\s*季/g, sep)
    .replace(CN_JUNK_RE, sep)
    // 叶问合集 / 007系列 — the collection word is not part of the name
    .replace(/(?:全系列|系列|合集|合辑)(?=$|[\s|._\-\[(（【])/g, sep);
}

/** 十二 / 一百零二 / 一〇二 / 12 → number, else null. */
export function cnToInt(text) {
  const s = String(text || '').trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (!s) return null;
  if (!/[十百千]/.test(s)) {
    let out = '';
    for (const ch of s) {
      if (!(ch in CN_DIGIT)) return null;
      out += CN_DIGIT[ch];
    }
    return Number(out);
  }
  let total = 0;
  let cur = 0;
  for (const ch of s) {
    if (ch in CN_DIGIT) cur = CN_DIGIT[ch];
    else if (ch === '十') { total += (cur || 1) * 10; cur = 0; }
    else if (ch === '百') { total += (cur || 1) * 100; cur = 0; }
    else if (ch === '千') { total += (cur || 1) * 1000; cur = 0; }
    else return null;
  }
  return total + cur;
}

/** 第十二集 → 第12集, 第二季 → 第2季 (only before 季/集/话/期/回, titles like 第九区 stay). */
function normalizeCnOrdinals(text) {
  return String(text || '').replace(CN_ORDINAL_RE, (all, num, unit) => {
    const n = cnToInt(num);
    return n == null ? all : `第${n}${unit}`;
  });
}

function prepareName(filename) {
  const ext = getExt(filename);
  let name = String(filename || '');
  if (ext) name = name.slice(0, -(ext.length + 1));
  name = name
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xFEE0))
    .replace(/[－—–]/g, '-')
    // Drop pixel dimensions so 1280x720 is not parsed as 1x02 / S80E720
    .replace(/(?:^|[.\s_\-])\d{3,4}[xX]\d{3,4}(?=$|[.\s_\-])/g, ' ');
  return { name: normalizeCnOrdinals(name), ext };
}

function dropParens(text) {
  return String(text || '').replace(/\([^)]*\)|（[^）]*）/g, ' ');
}

function cutAtTech(text) {
  const s = String(text || '');
  const m = TECH_CUT_RE.exec(s);
  return m ? s.slice(0, m.index) : s;
}

function isYearLike(n) {
  return n >= 1900 && n <= 2099;
}

/** Name with release info removed, so `02.4K` / `12 end` / `11(1)` reduce to the number. */
function stripEpisodeNoise(text) {
  let t = dropParens(text);
  t = t.replace(/\{[^}]*\}/g, ' ');
  t = t.replace(RES_RE, ' ').replace(AV_SPEC_RE, ' ').replace(JUNK_RE, ' ').replace(CN_JUNK_RE, ' ');
  t = t.replace(/(\d)\s*[vV]\d(?![A-Za-z0-9])/g, '$1');
  t = t.replace(/\s+/g, ' ').replace(/^[. _\-]+|[. _\-]+$/g, '');
  t = t.replace(/(\d)[. _\-]*(?:END|FIN|Final|完|终|大结局|完结|全剧终|季终)$/i, '$1');
  return t.trim();
}

/**
 * Unmarked number that may be the episode: `04`, `庆余年01`, `Title - 12`, `01.开端`.
 * Only says what the number would be — the caller decides whether context makes it an episode.
 */
function numberCandidate(name) {
  const core = stripEpisodeNoise(cutAtTech(dropParens(name)));
  if (!core) return null;
  const padded = (s) => s.length >= 2 && s[0] === '0';

  let m = core.match(/^(\d{1,4})$/);
  if (m) {
    const num = Number(m[1]);
    if (num < 1 || isYearLike(num)) return null;
    return { form: 'bare', num, padded: padded(m[1]) };
  }
  m = core.match(/^(\d{1,3})\s*[-~]\s*(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a < 1 || b <= a || b - a > 3) return null;
    return { form: 'bare', num: a, numEnd: b, padded: padded(m[1]) };
  }

  let lead = null;
  m = core.match(/^(\d{1,3})([.、,，:： _\-]+)(.+)$/);
  if (m && Number(m[1]) >= 1 && /[A-Za-z\u4e00-\u9fff\u3040-\u30ff]/.test(m[3])) {
    lead = {
      form: 'lead',
      num: Number(m[1]),
      padded: padded(m[1]),
      restHasYear: /(?:^|[^\d])(?:19|20)\d{2}(?:[^\d]|$)/.test(m[3]),
    };
  }

  // Title - 02 / Title - 02 - Episode Name / Title - 01-02
  m = core.match(/^(.+?)\s+-\s*(\d{1,4})(?:\.5)?(?:\s*[-~]\s*(\d{1,4}))?(?:\s+-\s+(.+))?$/);
  if (m) {
    const num = Number(m[2]);
    const end = m[3] != null ? Number(m[3]) : null;
    if (num >= 1 && !isYearLike(num)) {
      return {
        form: 'dash',
        titleRaw: m[1],
        sep: true,
        num,
        numEnd: end != null && end > num && end - num <= 3 ? end : null,
        padded: padded(m[2]),
      };
    }
  }

  // Title 01-02
  m = core.match(/^(.+?)([. _\-]+)(?<!\d)(\d{1,3})\s*[-~]\s*(\d{1,3})$/);
  if (m) {
    const a = Number(m[3]);
    const b = Number(m[4]);
    if (a >= 1 && b > a && b - a <= 3 && m[3].length === m[4].length) {
      return { form: 'tail', titleRaw: m[1], sep: true, num: a, numEnd: b, padded: padded(m[3]) };
    }
  }

  // Title 02 / Title.02 / 庆余年02
  m = core.match(/^(.+?)([. _\-]*)(?<!\d)(\d{1,4})(?:\.5)?$/);
  if (m) {
    const num = Number(m[3]);
    const tail = {
      form: 'tail',
      titleRaw: m[1],
      sep: m[2].length > 0,
      num,
      padded: padded(m[3]),
    };
    if (num >= 1 && !isYearLike(num) && !(lead && lead.padded && !tail.padded)) return tail;
  }

  return lead;
}

function sameTitle(a, b) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const x = norm(a);
  return !!x && x === norm(b);
}

/**
 * Episode number of a file whose name is only a number, release tags aside
 * (04.mkv / 04.4K.mkv / 04v2.mkv → 4), else null.
 * @param {string} filename
 */
export function bareEpisodeNumber(filename) {
  const { name } = prepareName(filename);
  const cand = numberCandidate(extractBracketMeta(name).name);
  return cand && cand.form === 'bare' ? cand.num : null;
}

/**
 * @param {string} filename
 * @param {{ relPath?: string, numberedSiblings?: boolean, dailySiblings?: boolean }} [opts]
 *   relPath: parent folders (may start with the scanned folder's own name) — hints only
 *   numberedSiblings: other files in the same folder carry the same kind of unmarked
 *   number (01.mkv 02.mkv … / 剧名01 剧名02 …), so the number is an episode
 *   dailySiblings: the same title appears with other dates in the folder
 *   (奔跑吧 20240510 / 奔跑吧 20240517), so the date is an air date
 */
export function parseMediaFilename(filename, opts = {}) {
  const prepared = prepareName(filename);
  const ext = prepared.ext;
  const extOut = ext ? `.${ext}` : '';

  const relPath = opts.relPath || '';
  const pathSeason = seasonFromPath(relPath);
  const pathKind = kindHintFromPath(relPath);

  // [12] / [第12集] / [2010] carry the episode / year — lift them out before tags are dropped
  const lift = liftBracketTokens(prepared.name);
  // Pull [字幕组][良医 第一季] off before SxxExx matching
  const bracketMeta = extractBracketMeta(lift.name);
  const liftCn = lift.cnTitle || (isShortCjkTitle(lift.title) ? lift.title : '');
  if (liftCn) bracketMeta.cnTitle = liftCn.replace(/[\s·・]+/g, '');

  let name = normalizeMarkers(stripSiteAds(bracketMeta.name));
  // 第二季 / S2 / Season 2 / 2nd Season written in the file name itself
  const nameSeasonMeta = extractNameSeason(name);
  name = nameSeasonMeta.name;
  const nameSeason = nameSeasonMeta.season;
  const ctxSeason = nameSeason ?? bracketMeta.season ?? pathSeason;
  const seasonDefault = ctxSeason == null;

  const tags = [...bracketMeta.tagTexts];
  const tagMatches = name.match(JUNK_RE) || [];
  for (const t of tagMatches) tags.push(t.toLowerCase());

  let candidate = null;
  let episodeGuess = null;
  let guessTitle = '';

  const finish = (parsed) => {
    if (!parsed.edition) {
      parsed.edition = extractEdition(filename) || extractEdition(name) || null;
    }
    if (parsed.kind === 'tv' && (parsed.season == null || parsed._seasonFromDefault)) {
      if (ctxSeason != null) parsed.season = ctxSeason;
      // Nothing named a season — 1 is only the default (see seasonFromTitleSuffix)
      else if (parsed._seasonFromDefault) parsed.seasonAssumed = true;
    }
    delete parsed._seasonFromDefault;

    if (parsed.kind === 'unknown' && pathKind) {
      parsed.kind = pathKind;
      if (pathKind === 'tv' && parsed.season == null && ctxSeason != null) {
        parsed.season = ctxSeason;
      }
    }

    // Prefer Chinese title from [良医 第一季] / 【良医】 over English release name
    const latinTitle = parsed.title;
    if (bracketMeta.cnTitle) {
      parsed.originalTitle = parsed.originalTitle || latinTitle
        || (lift.title && !/[\u4e00-\u9fff]/.test(lift.title) ? cleanTitle(lift.title) : '');
      // If parsed title is Latin / mixed junk, replace with clean CN
      if (!/[\u4e00-\u9fff]/.test(parsed.title || '') || isPollutedTitle(parsed.title, bracketMeta.cnTitle)) {
        parsed.title = bracketMeta.cnTitle;
      }
    }

    if (parsed.kind === 'tv' && parsed.year) {
      const stripped = stripYearToken(parsed.title, parsed.year);
      const folderHint = stripped ? '' : (bracketMeta.cnTitle || titleHintFromPath(relPath));
      // 1923.S01E02 — the year is the whole title, unless a folder names the show
      if (stripped || !parsed.title || (folderHint && folderHint !== String(parsed.year))) {
        parsed.title = stripped;
      } else {
        parsed.year = null;
      }
    }
    // 庆余年 Joy of Life → 庆余年 (Latin half kept as originalTitle)
    const dual = splitDualTitle(parsed.title);
    if (dual) {
      parsed.title = dual.title;
      parsed.originalTitle = parsed.originalTitle || dual.original;
    }
    if (!parsed.title || parsed.title === 'unknown') {
      // [字幕组][Sousou no Frieren][12] → the token right before the episode is the title
      const bracketTitle = lift.title ? cleanTitle(lift.title) : '';
      const hint = lift.titleIndex >= 1 && bracketTitle ? '' : titleHintFromPath(relPath);
      if (hint) {
        parsed.title = hint;
        parsed.titleFromPath = true;
      } else if (bracketTitle) {
        parsed.title = bracketTitle;
      }
    }
    if (!parsed.title) parsed.title = 'unknown';
    if (!parsed.year && lift.year) parsed.year = lift.year;

    if (parsed.kind === 'tv') {
      parsed.region = detectRegion({
        filename,
        title: parsed.title,
        relPath,
        tags,
      });
    } else {
      parsed.region = null;
    }

    if (candidate) parsed._cand = candidate;
    if (parsed.episode == null && episodeGuess != null) {
      parsed.episodeGuess = episodeGuess;
      if (guessTitle) parsed.guessTitle = guessTitle;
    }
    return parsed;
  };

  const tvBase = () => ({
    kind: 'tv',
    season: ctxSeason ?? 1,
    _seasonFromDefault: seasonDefault,
    tags,
    ext: extOut,
  });

  // S01E01-E02 / S01E01-02 (multi-episode file → use first ep)
  let m = name.match(
    /^(.*?)[. _\-]*[Ss](\d{1,2})[. _\-]*[Ee][Pp]?[. _\-]*(\d{1,3})([. _\-]*(?:-|~|–|—)[. _\-]*(?:[Ee][Pp]?[. _\-]*)?)(\d{1,3})(?:[. _\-]+(.*))?$/i,
  );
  if (m && isEpisodeRange(Number(m[3]), m[4], Number(m[5]), m[6])) {
    return finish({
      kind: 'tv',
      title: cleanTitle(m[1]),
      year: extractYear(m[1]) || extractYear(m[6] || ''),
      season: Number(m[2]),
      episode: Number(m[3]),
      episodeEnd: Number(m[5]),
      tags,
      ext: extOut,
      rawTitle: m[1],
    });
  }

  // S01E02 / S01EP02 / S01E01E02
  m = name.match(
    /^(.*?)[. _\-]*[Ss](\d{1,2})[. _\-]*[Ee][Pp]?[. _\-]*(\d{1,3})(?:[. _\-]*(?:-|~)?[. _\-]*[Ee][Pp]?[. _\-]*\d{1,3})?(?:[. _\-]+(.*))?$/i,
  );
  if (m) {
    return finish({
      kind: 'tv',
      title: cleanTitle(m[1]),
      year: extractYear(m[1]) || extractYear(m[4] || ''),
      season: Number(m[2]),
      episode: Number(m[3]),
      edition: extractEdition(filename),
      tags,
      ext: extOut,
      rawTitle: m[1],
    });
  }

  // EP07-08 / E05-E06 (two episodes in one file)
  m = name.match(
    /^(.*?)[. _\-]*(?<![A-Za-z])(?:EP|Episode|E)[. _\-]*(\d{1,4})[. _\-]*[-~][. _\-]*(?:EP|Episode|E)?[. _\-]*(\d{1,4})(?:[. _\-]+(.*))?$/i,
  );
  if (m) {
    const ep = Number(m[2]);
    const end = Number(m[3]);
    if (ep >= 1 && end > ep && end - ep <= 3) {
      return finish({
        ...tvBase(),
        title: cleanTitle(m[1]),
        year: extractYear(m[1]) || extractYear(m[4] || ''),
        episode: ep,
        episodeEnd: end,
        rawTitle: m[1],
      });
    }
  }

  // EP01 / Episode 01 (season from path/brackets)
  m = name.match(
    /^(.*?)[. _\-]*(?<![A-Za-z])(?:EP|Episode)[. _\-]*0*(\d{1,4})(?:[. _\-]+(.*))?$/i,
  );
  if (m) {
    const ep = Number(m[2]);
    if (ep >= 1 && !isYearLike(ep)) {
      return finish({
        ...tvBase(),
        title: cleanTitle(m[1]),
        year: extractYear(m[1]) || extractYear(m[3] || ''),
        episode: ep,
        edition: extractEdition(filename),
        rawTitle: m[1],
      });
    }
  }

  // 第01-03集 / 第1～3集
  m = name.match(
    /^(.*?)[. _\-]*第\s*(\d{1,4})\s*[~\-–—到至]\s*(\d{1,4})\s*[集话話期回](.*)$/i,
  );
  if (m) {
    return finish({
      ...tvBase(),
      title: cleanTitle(m[1]),
      year: extractYear(m[1]) || extractYear(m[4] || ''),
      episode: Number(m[2]),
      episodeEnd: Number(m[3]),
      rawTitle: m[1],
    });
  }

  // Specials
  m = name.match(
    /^(.*?)[. _\-]*(?:(?<![A-Za-z])(?:SP|Special|OVA|OAD)|特别篇|番外|小剧场)[. _\-]*0*(\d{1,3})(?:[. _\-]+(.*))?$/i,
  );
  if (m) {
    const title = cleanTitle(m[1].replace(/[. _\-]*(?:Special|特别篇|番外|小剧场)$/i, ''));
    return finish({
      kind: 'tv',
      title: title || cleanTitle(m[1]),
      year: extractYear(m[1]) || extractYear(m[3] || ''),
      season: 0,
      episode: Number(m[2]),
      tags,
      ext: extOut,
      rawTitle: m[1],
    });
  }

  // 1x02 (do not eat 1280x720 / 1920x1080)
  m = name.match(/^(.*?)[. _\-]*(?<!\d)(\d{1,2})[xX](\d{1,3})(?!\d)(?:[. _\-]+(.*))?$/);
  if (m) {
    const season = Number(m[2]);
    const episode = Number(m[3]);
    const rest = m[4] || '';
    if (season >= 1 && season <= 40 && episode >= 1 && episode <= 189) {
      return finish({
        kind: 'tv',
        title: cleanTitle(m[1]),
        year: extractYear(m[1]) || extractYear(rest),
        season,
        episode,
        tags,
        ext: extOut,
        rawTitle: m[1],
      });
    }
  }

  // 上/中/下集
  m = name.match(/^(.*?)[. _\-]*(上|中|下)\s*集(?:[. _\-]+(.*))?$/);
  if (m) {
    const map = { 上: 1, 中: 2, 下: 3 };
    return finish({
      ...tvBase(),
      title: cleanTitle(m[1]),
      year: extractYear(m[1]) || extractYear(m[3] || ''),
      episode: map[m[2]],
      rawTitle: m[1],
    });
  }

  // 第02集 / 第1100话 / 第6期：重庆站 / 第3期（上）
  m = name.match(/^(.*?)[. _\-]*第\s*(\d{1,4})\s*[集话話期回](.*)$/);
  if (m && Number(m[2]) >= 1) {
    let head = m[1];
    let date = airDateOnly(head);
    if (date) {
      head = '';
    } else {
      // 奔跑吧 2024.05.10 第3期 — the air date is not part of the title
      const dm = head.match(/^(.*?)[. _\-]*(?<!\d)((?:19|20)\d{2})[.\-_ ]?(\d{2})[.\-_ ]?(\d{2})$/);
      const tailDate = dm ? airDateOnly(`${dm[2]}-${dm[3]}-${dm[4]}`) : '';
      if (tailDate && cleanTitle(dm[1])) {
        date = tailDate;
        head = dm[1];
      }
    }
    const half = (m[3] || '').match(/^[\s._\-]*[（(]?\s*(上|中|下)\s*[)）]?(?=$|[\s._\-])/);
    const out = {
      ...tvBase(),
      title: cleanTitle(head),
      year: date ? date.slice(0, 4) : (extractYear(m[1]) || extractYear(m[3] || '')),
      episode: Number(m[2]),
      rawTitle: m[1],
    };
    if (date) out.airDate = date;
    if (half) out.part = { 上: 1, 中: 2, 下: 3 }[half[1]];
    return finish(out);
  }

  // 02集 / 12話 / E02
  m = name.match(
    /^(.*?)[. _\-]*(?:(?<![全共\d\-~至到])(\d{1,4})\s*[集話话화](?!全)|(?<![A-Za-z])[Ee][Pp]?\.?\s*(\d{1,4}))(?:[. _\-]+(.*))?$/i,
  );
  if (m) {
    const ep = Number(m[2] || m[3]);
    // E1071 is an episode, E2024 / E1080 are a year / a resolution
    const longE = m[3] != null && m[3].length === 4 && (isYearLike(ep) || RES_NUMBERS.has(ep));
    if (ep >= 1 && ep <= 9999 && !longE) {
      return finish({
        ...tvBase(),
        title: cleanTitle(m[1]),
        year: extractYear(m[1]) || extractYear(m[4] || ''),
        episode: ep,
        rawTitle: m[1],
      });
    }
  }

  // Daily / variety air-date: 奔跑吧.20240115 / Show.2024.01.15 / 20240517期
  m = name.match(
    /^(.*?)[. _\-]*(?<!\d)((?:19|20)\d{2})[.\-_ ]?(\d{2})[.\-_ ]?(\d{2})\s*期?(?:[. _\-]+(.*))?$/i,
  );
  if (m) {
    const y = m[2];
    const mo = Number(m[3]);
    const day = Number(m[4]);
    const title = cleanTitle(m[1]);
    const validDay = mo >= 1 && mo <= 12 && day >= 1 && day <= 31;
    const dateLex = name.slice(m[1].length);
    const hasDateSep = /(?:19|20)\d{2}[.\-_ ]\d{2}/.test(dateLex);
    const sameDateSep = /(?:19|20)\d{2}([.\-_ ])\d{2}\1\d{2}/.test(dateLex);
    const blob = `${filename} ${relPath}`;
    const latinTitle = !!title && !/[\u4e00-\u9fff]/.test(title) && /[A-Za-z]{2,}/.test(title);
    const looksDaily = pathKind === 'tv'
      || opts.dailySiblings === true
      || /综艺|晚会|访谈|真人秀|期|日报|周刊/i.test(blob)
      || (
        hasDateSep
        && /[\u4e00-\u9fff]{2,}/.test(title)
        && !/\b(?:1080|2160|720)p\b/i.test(m[5] || '')
      )
      // The.Daily.Show.2024.01.15 — a full dotted date after a Latin title is an air date
      || (sameDateSep && latinTitle && pathKind !== 'movie');
    const hasTitle = !!title || !!bracketMeta.cnTitle || !!titleHintFromPath(relPath);
    if (hasTitle && validDay && looksDaily) {
      const airDate = `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return finish({
        ...tvBase(),
        title,
        year: y,
        episode: mo * 100 + day,
        airDate,
        _fromAirDate: true,
        rawTitle: m[1],
      });
    }
    // Compact YYYYMMDD on a movie title (流浪地球.20190205) → year only.
    // Several dates under one title in a folder make it a daily show — the caller checks
    // that and parses again with dailySiblings.
    if (title && validDay && !hasDateSep && pathKind !== 'tv') {
      const out = {
        kind: 'movie',
        title,
        year: y,
        season: null,
        episode: null,
        part: null,
        tags,
        ext: extOut,
        rawTitle: m[1],
      };
      // VID_20240101_120000 is a camera file, not an air date
      if (pathKind !== 'movie' && !/^\d{6}(?!\d)/.test(m[5] || '')) {
        out._airCand = {
          key: title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''),
          date: `${y}${m[3]}${m[4]}`,
        };
      }
      return finish(out);
    }
  }

  // Unmarked numbers: 04 / 04.4K / 庆余年01 / Title - 12 / 01.开端.
  // A number is only taken as the episode when the surroundings say this is a series:
  // season known, TV library path, numbered siblings, fansub naming, or the folder is the title.
  // Never on movie paths; anything weaker is kept as episodeGuess for when the kind turns out TV.
  candidate = pathKind === 'movie' ? null : numberCandidate(name);
  if (candidate) {
    const cand = candidate;
    const folderTitle = bracketMeta.cnTitle || titleHintFromPath(relPath);
    const sib = opts.numberedSiblings === true;
    const known = ctxSeason != null;
    const tvPath = pathKind === 'tv';
    // [字幕组] Title - 05 / [组] Title 05 — but 【电影天堂】/[BT天堂] is a site tag on anything
    const fansub = (bracketMeta.tagTexts.length > 0 && !bracketMeta.tagTexts.some((t) => SITE_TAG_RE.test(t)))
      || /动漫|动画|anime|アニメ/i.test(String(filename || ''));
    let ok = false;
    let title = '';
    if (cand.form === 'bare') {
      ok = known || (!!folderTitle && (tvPath || sib));
    } else if (cand.form === 'lead') {
      // 01.开端 vs 01.钢铁侠 (an ordered movie list) look alike, and renaming would throw the
      // text away — numbered siblings are not enough here, the path has to say it is a series
      ok = !cand.restHasYear && (known || (!!folderTitle && tvPath && cand.padded));
    } else {
      title = cleanTitle(cand.titleRaw);
      cand.key = title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const hasText = /[A-Za-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(title);
      const cjk = /[\u4e00-\u9fff\u3040-\u30ff]{2,}/.test(title);
      cand.cjk = cjk;
      const small = cand.num <= 199;
      const solid = cand.padded || cand.num >= 10;
      const folderMatch = !!folderTitle && sameTitle(title, folderTitle)
        && (cand.padded || cand.num >= 20 || tvPath);
      if (known || sib) {
        ok = true;
      } else if (!hasText) {
        ok = false;
      } else if (cand.form === 'dash') {
        ok = tvPath || (solid && (fansub || small)) || folderMatch;
      } else {
        ok = (tvPath && small && (cand.sep || cand.padded))
          || (fansub && cand.sep && solid && small)
          || (cjk && cand.sep && solid && small)
          || (cjk && !cand.sep && cand.padded && small)
          || folderMatch;
      }
    }
    if (ok) {
      const out = {
        ...tvBase(),
        title,
        year: cand.titleRaw ? extractYear(cand.titleRaw) : null,
        episode: cand.num,
        rawTitle: cand.titleRaw || name,
      };
      if (cand.numEnd != null) out.episodeEnd = cand.numEnd;
      return finish(out);
    }
    if (!(cand.form === 'lead' && cand.restHasYear)) {
      episodeGuess = cand.num;
      guessTitle = title || folderTitle || '';
    }
  }

  let part = null;
  const partMatch = name.match(/[. _\-](?:Part|CD|Disc|DVD)[.\s _\-]*(\d{1,2})\b/i);
  if (partMatch) part = Number(partMatch[1]);

  const yearHit = pickYear(name);
  if (yearHit) {
    const title = cleanTitle(yearHit.before);
    if (title && !/[Ss]\d{1,2}[Ee]\d/i.test(yearHit.after || '')) {
      return finish({
        kind: 'movie',
        title,
        year: yearHit.year,
        season: null,
        episode: null,
        part,
        tags,
        ext: extOut,
        rawTitle: yearHit.before,
      });
    }
  }

  const plainTitle = cleanTitle(cutAtTech(dropParens(name))) || cleanTitle(name);

  // Inception [2010] 1080p — the year sat in a bracket tag
  if (lift.year && plainTitle && pathKind !== 'tv') {
    return finish({
      kind: 'movie',
      title: plainTitle,
      year: lift.year,
      season: null,
      episode: null,
      part,
      tags,
      ext: extOut,
      rawTitle: name,
    });
  }

  if (pathKind === 'movie') {
    return finish({
      kind: 'movie',
      title: plainTitle || bracketMeta.cnTitle || titleHintFromPath(relPath) || 'unknown',
      year: extractYear(name),
      season: null,
      episode: null,
      part,
      tags,
      ext: extOut,
      rawTitle: name,
    });
  }

  return finish({
    kind: 'unknown',
    title: plainTitle || bracketMeta.cnTitle || name || 'unknown',
    year: extractYear(name),
    season: null,
    episode: null,
    part,
    tags,
    ext: extOut,
    rawTitle: name,
  });
}

/**
 * S01E01-02 / S01E01-E02 are two episodes in one file; in `S01E05 - 12 Angry Men` the
 * number after the spaced dash starts the episode title.
 */
function isEpisodeRange(ep, gap, end, rest) {
  if (!(end > ep)) return false;
  if (/[Ee]/.test(gap) || !/\s/.test(gap)) return true;
  return !/[A-Za-z\u4e00-\u9fff]/.test(cutAtTech(String(rest || '')).replace(JUNK_RE, ' '));
}

/**
 * 庆余年2 matched to the show 庆余年 → the trailing number is the season.
 * Only when the local title is exactly the matched title plus a small number.
 * @returns {number|null}
 */
export function seasonFromTitleSuffix(localTitle, matchedTitle) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const local = norm(localTitle);
  const hit = norm(matchedTitle);
  if (!hit || /\d$/.test(hit) || local.length <= hit.length || !local.startsWith(hit)) return null;
  const rest = local.slice(hit.length);
  if (!/^\d{1,2}$/.test(rest)) return null;
  const n = Number(rest);
  return n >= 2 && n <= 30 ? n : null;
}

/**
 * The number kept as episodeGuess, once the kind turns out TV — unless the matched title
 * ends with that very number (Room 104), where it belongs to the name.
 * @returns {number|null}
 */
export function confirmedEpisodeGuess(parsed, matchedTitle = '') {
  const n = parsed?.episodeGuess;
  if (n == null) return null;
  const tail = String(matchedTitle || '').replace(/[^\p{L}\p{N}]/gu, '').match(/(\d+)$/);
  return tail && Number(tail[1]) === n ? null : n;
}

/**
 * [12] / [12v2] / [12 END] / [第12集 标题] / [EP12] / [S01E02] → inline episode marker;
 * [2010] → year. Also returns the bracket right before the episode (anime style
 * `[组][Title][12]`), which is the title when nothing sits outside the brackets.
 */
function liftBracketTokens(raw) {
  let year = null;
  let title = '';
  let titleIndex = -1;
  let done = false;
  let prev = '';
  let prevEnd = -1;
  let index = 0;
  let epIndex = -1;
  const texts = [];
  const src = String(raw || '');
  const name = src.replace(/【\s*([^】]*?)\s*】|\[\s*([^\]]*?)\s*\]/g, (all, a, b, offset) => {
    const text = String(a ?? b ?? '').trim();
    texts.push(text);
    const before = prev;
    const adjacent = prevEnd >= 0 && !src.slice(prevEnd, offset).trim();
    const i = index;
    index += 1;
    prev = text;
    prevEnd = offset + all.length;
    if (/^(?:19|20)\d{2}$/.test(text)) {
      if (!year) year = text;
      return ' ';
    }
    if (done) return all;
    let rep = '';
    // [12] / [12v2] / [12 END] — fansubs always pad, a lone [1] is more likely a part number
    let m = text.match(/^(\d{2,4})(?:\s*[vV]\d)?(?:[\s_\-]*(?:END|FIN|完|终))?$/i);
    if (m && Number(m[1]) >= 1 && !RES_NUMBERS.has(Number(m[1]))) rep = `EP${m[1]}`;
    if (!rep) {
      m = text.match(/^第\s*(\d{1,4})\s*[集话話回期](?:\s*[vV]\d)?(?:[\s_\-]*(?:END|FIN|完|终))?$/i);
      if (m && Number(m[1]) >= 1) rep = `EP${m[1]}`;
    }
    if (!rep) {
      m = text.match(/^第\s*(\d{1,4})\s*[集话話回期][\s:：_\-].*$/);
      if (m) rep = `EP${m[1]}`;
    }
    if (!rep) {
      m = text.match(/^(?:EP?|Episode)[\s._\-]*(\d{1,4})(?:\s*[vV]\d)?$/i);
      if (m) rep = `EP${m[1]}`;
    }
    if (!rep) {
      m = text.match(/^(\d{1,3})\s*[-~]\s*(\d{1,3})$/);
      if (m && Number(m[2]) > Number(m[1]) && Number(m[2]) - Number(m[1]) <= 3) {
        rep = `EP${m[1]}-${m[2]}`;
      }
    }
    if (!rep) {
      m = text.match(/^S(\d{1,2})[\s._\-]*E[Pp]?(\d{1,4})$/i);
      if (m) rep = `S${m[1]}E${m[2]}`;
    }
    if (!rep) return all;
    done = true;
    epIndex = i;
    // With a group tag in front ([组][Title][12]) the neighbour is the title even if it
    // reads like a playful group name (葬送的芙莉莲)
    if (i >= 1 && adjacent && isBracketTitleText(before, i >= 2)) {
      title = before;
      titleIndex = i - 1;
    }
    return ` ${rep} `;
  });
  // [字幕组][10月新番][药屋少女的呢喃][Kusuriya no Hitorigoto][24] → 药屋少女的呢喃
  let cnTitle = '';
  if (epIndex >= 2) {
    cnTitle = texts.slice(1, epIndex).find((t) => isShortCjkTitle(t) && isBracketTitleText(t, true)) || '';
  }
  return { name, year, title, titleIndex, cnTitle };
}

/**
 * Bracket text that can be a title (not a site, group or technical tag).
 * `afterGroup`: another tag sits in front, so the X的Y group-name guess does not apply.
 */
function isBracketTitleText(text, afterGroup = false) {
  const t = String(text || '').trim();
  if (!/[A-Za-z\u4e00-\u9fff\u3040-\u30ff]{2,}/.test(t)) return false;
  if (/www\.|http|\.com|\.net|发布|论坛|\d{3,4}[pPiI]\b|\b(?:x26[45]|HEVC|AVC|AAC|FLAC|MP4|MKV|WEB-?DL|WEBRip|BDRip|BluRay|BIG5|GB|CHS|CHT|JPSC|JPTC)\b/i.test(t)) return false;
  if (isBracketJunkText(t)) return false;
  if (afterGroup ? FANSUB_WORD_RE.test(t) : isFansubGroupName(t)) return false;
  return true;
}

function isShortCjkTitle(text) {
  const t = String(text || '').trim();
  return /^[\u4e00-\u9fffA-Za-z0-9·・]{2,16}$/.test(t) && /[\u4e00-\u9fff]{2,}/.test(t);
}

/** Season 1 Episode 02 → S1E02, S01E01E02E03 → S01E01-E03, #05 → EP05. */
function normalizeMarkers(name) {
  return String(name || '')
    .replace(
      /(?<![A-Za-z0-9])Season[. _\-]*(\d{1,2})[. _\-]*(?:Episode|Ep)[. _\-]*(\d{1,4})(?![A-Za-z0-9])/i,
      'S$1E$2',
    )
    .replace(
      /([Ss]\d{1,2}[Ee]\d{1,3})((?:[Ee]\d{1,3})+)(?!\d)/,
      (all, head, tail) => `${head}-E${tail.match(/\d+$/)[0]}`,
    )
    .replace(/(^|[. _\-])#(\d{1,4})(?=$|[. _\-])/, '$1EP$2');
}

/** Strip `www.xxx.com` (and a short site name in front of it) from an unbracketed name. */
function stripSiteAds(name) {
  const s = String(name || '');
  const m = SITE_DOMAIN_RE.exec(s);
  if (!m) return s;
  const before = s.slice(0, m.index);
  const after = s.slice(m.index + m[0].length).replace(/^[\s._\-]+/, '');
  const beforeCore = before.replace(/[\s._\-]+/g, '');
  const afterHasTitle = /[A-Za-z\u4e00-\u9fff]{2,}/.test(cutAtTech(after));
  if (afterHasTitle && beforeCore.length <= 12 && !/\d/.test(beforeCore)) return after;
  return `${before} ${after}`.trim();
}

/**
 * Season written in the file name without an episode attached (第2季 / S2 / Season 2 /
 * 2nd Season). SxxEyy is left alone — its own rule reads it.
 */
function extractNameSeason(name) {
  let out = String(name || '');
  let season = null;
  const take = (re) => {
    if (season != null) return;
    const m = out.match(re);
    if (!m) return;
    season = Number(m[1]);
    out = `${out.slice(0, m.index)} ${out.slice(m.index + m[0].length)}`;
  };
  take(/第\s*(\d{1,2})\s*季/);
  take(/(?<![A-Za-z0-9])(\d{1,2})(?:st|nd|rd|th)[. _\-]*Season(?![A-Za-z0-9])/i);
  take(/(?<![A-Za-z0-9])(?:Season|Saison)[. _]*(\d{1,2})(?![A-Za-z0-9])/i);
  take(/(?<![A-Za-z0-9'’])[Ss](\d{1,2})(?![A-Za-z0-9])(?![. _\-]*[Ee][Pp]?[. _\-]*\d)/);
  return { name: season == null ? out : out.replace(/\s+/g, ' ').trim(), season };
}

/** `2024-05-31` / `20240531` and nothing else → ISO date, else ''. */
function airDateOnly(text) {
  const m = String(text || '').trim().match(/^((?:19|20)\d{2})[.\-_ ]?(\d{2})[.\-_ ]?(\d{2})$/);
  if (!m) return '';
  const mo = Number(m[2]);
  const day = Number(m[3]);
  if (mo < 1 || mo > 12 || day < 1 || day > 31) return '';
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Release year of a movie name: the last plausible year token before the technical tags,
 * with a title in front of it (Blade.Runner.2049.2017 → 2017, 1917.2019 → 2019).
 */
function pickYear(name) {
  const full = String(name || '');
  const maxYear = new Date().getFullYear() + 1;
  const pick = (text) => {
    const hits = [...text.matchAll(/(?:^|[. _\-(（【\[])((?:19|20)\d{2})(?:\s*年)?(?=$|[. _\-)）】\]])/g)];
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i];
      if (Number(h[1]) > maxYear) continue;
      const before = text.slice(0, h.index);
      if (!cleanTitle(before)) continue;
      return { year: h[1], before, after: text.slice(h.index + h[0].length) };
    }
    return null;
  };
  const head = cutAtTech(full);
  return pick(head) || (head !== full ? pick(full) : null);
}

/**
 * 庆余年 Joy of Life → { title: 庆余年, original: Joy of Life }.
 * An all-caps tail (高达 SEED) is part of the title and stays.
 */
function splitDualTitle(title) {
  const t = String(title || '').trim();
  const m = t.match(/^([\u4e00-\u9fff\u3040-\u30ff0-9][^A-Za-z]*?)[\s/|]+([A-Za-z][A-Za-z0-9\s.'’&!?,:+\-]*)$/);
  if (!m) return null;
  const cn = m[1].replace(/[\s/|\-]+$/g, '').trim();
  const latin = m[2].trim();
  if ((cn.match(/[\u4e00-\u9fff\u3040-\u30ff]/g) || []).length < 2) return null;
  if ((latin.match(/[A-Za-z]/g) || []).length < 2) return null;
  if (/^[A-Z0-9 ]+$/.test(latin)) return null;
  return { title: cn, original: latin };
}

/**
 * Strip 【】/[] tags; recover Chinese show title + season from them.
 * e.g. [浪漫的西红柿][良医 第一季]The.Good.Doctor → name=The.Good.Doctor, cnTitle=良医, season=1
 */
export function extractBracketMeta(raw = '') {
  let name = String(raw || '');
  const tagTexts = [];
  let cnTitle = '';
  let season = null;

  const consume = (inner, style) => {
    const text = String(inner || '').trim();
    if (!text) return;
    tagTexts.push(text);

    if (/www\.|http|\.com|\.net|发布|字幕组|论坛|\d+\s*G\b/i.test(text)) return;

    // [良医 第一季] / 【良医 第1季】
    const sm = text.match(
      /^(.+?)\s*第\s*([一二两三四五六七八九十百零〇\d]+)\s*季\s*$/,
    );
    if (sm) {
      const title = sm[1].replace(/[\s·・]+/g, '').trim();
      const s = parseSeasonToken(sm[2]);
      if (title && /[\u4e00-\u9fff]{2,}/.test(title) && !isFansubGroupName(title)) {
        cnTitle = title;
        if (s != null) season = s;
      }
      return;
    }

    // 【良医】 pure short CJK title (fullwidth brackets more often hold titles)
    // Halfwidth [浪漫的西红柿] is usually a fansub — skip unless looks like a tight show name
    if (isShortCjkTitle(text)) {
      if (isFansubGroupName(text) || isBracketJunkText(text)) return;
      if (style === 'square' && text.length >= 5 && /的/.test(text)) return; // 浪漫的西红柿
      if (!cnTitle) cnTitle = text.replace(/[\s·・]+/g, '');
    }
  };

  name = name.replace(/【\s*([^】]*?)\s*】/g, (_, inner) => {
    consume(inner, 'full');
    return ' ';
  });
  name = name.replace(/\[\s*([^\]]*?)\s*\]/g, (_, inner) => {
    consume(inner, 'square');
    return ' ';
  });

  return {
    name: name.replace(/\s+/g, ' ').trim(),
    tagTexts,
    cnTitle,
    season,
  };
}

function parseSeasonToken(tok) {
  const n = cnToInt(tok);
  return n != null && n >= 0 && n <= 99 ? n : null;
}

const FANSUB_WORD_RE = /字幕|压制|工作室|联盟|字幕组|发布组|汉化/i;

function isFansubGroupName(text) {
  const t = String(text || '');
  if (FANSUB_WORD_RE.test(t)) return true;
  // Common playful group pattern: X的Y (浪漫的西红柿)
  if (t.length >= 5 && /的/.test(t) && !/第.+季/.test(t)) return true;
  return false;
}

/** [国语中字] / [全集] / [1080P高清] — attributes, not a title. */
function isBracketJunkText(text) {
  const t = String(text || '').trim();
  if (/^(?:国语|粤语|日语|英语|韩语|国粤|中字|简体|繁体|简繁|双语|内嵌|内封|外挂|完结|全集|合集|高清|超清|蓝光|原盘|修复|重制|新番|连载|剧场版|电影版|TV版|BD版|DVD版|无删减|未删减|国产剧|电视剧|电影|动漫|动画|综艺)+$/i.test(t)) return true;
  if (/字幕|简日|繁日|双语|中字|配音|MP4|MKV|\d{3,4}[pP]|下载|首发|出品|影视|天堂|新番|连载中/i.test(t)) return true;
  return false;
}

/** Title looks like "group + cn + english" pollution */
function isPollutedTitle(title, cnTitle) {
  const t = String(title || '');
  if (!cnTitle) return false;
  if (t.includes(cnTitle) && t.length > cnTitle.length + 3) return true;
  if (/的/.test(t) && t.includes(cnTitle)) return true;
  return false;
}

export function seasonFromPath(relPath = '') {
  const parts = String(relPath || '')
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = normalizeCnOrdinals(parts[i]);
    let m = p.match(/^(?:Season|Seasons|Saison)\s*0*(\d{1,2})$/i);
    if (m) return Number(m[1]);
    m = p.match(/^S0*(\d{1,2})$/i);
    if (m) return Number(m[1]);
    m = p.match(/第\s*(\d{1,2})\s*季/);
    if (m) return Number(m[1]);
    m = p.match(/(?<![A-Za-z0-9])S0*(\d{1,2})(?![A-Za-z0-9])/i);
    if (m && !/S\d{1,2}[. _\-]*E\d/i.test(p)) return Number(m[1]);
    m = p.match(/(?<![A-Za-z0-9])(?:Season|Saison)[. _\-]*0*(\d{1,2})(?![A-Za-z0-9])/i);
    if (m) return Number(m[1]);
  }
  return null;
}

/** Nearest folder that says movie or TV wins; a folder naming both (电影+剧集) says nothing. */
export function kindHintFromPath(relPath = '') {
  const parts = String(relPath || '')
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    const movie = /电影|^Movies?$/i.test(p);
    const tv = /剧集|电视剧|连续剧|动漫|番剧|综艺|美剧|韩剧|日剧|英剧|港剧|台剧|泰剧|国产剧|^(?:TV Shows|Shows?|TV|Anime|Series)$|Season\s*\d|第\s*\S+\s*季/i.test(p);
    if (movie && tv) {
      if (/电影$/.test(p)) return 'movie'; // 动漫电影 / 剧场版电影
      continue;
    }
    if (movie) return 'movie';
    if (tv) return 'tv';
  }
  return null;
}

function titleHintFromPath(relPath = '') {
  const parts = String(relPath || '')
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((p) => !SEASON_FOLDER_RE.test(p))
    .filter((p) => !isGenericFolderName(p));
  for (let i = parts.length - 1; i >= 0; i--) {
    // Prefer bracket Chinese title inside the segment
    const meta = extractBracketMeta(parts[i]);
    if (meta.cnTitle) return meta.cnTitle;
    let t = stripSiteAds(meta.name);
    const head = cutAtTech(t);
    if (cleanTitle(head)) t = head;
    const yearHit = pickYear(t);
    if (yearHit) t = yearHit.before;
    let title = cleanTitle(t);
    const dual = splitDualTitle(title);
    if (dual) title = dual.title;
    if (title) return title;
  }
  return '';
}

function extractYear(text) {
  const maxYear = new Date().getFullYear() + 1;
  for (const m of String(text || '').matchAll(/(?<!\d)((?:19|20)\d{2})(?:\s*年)?(?!\d)/g)) {
    if (Number(m[1]) <= maxYear) return m[1];
  }
  return null;
}

/** Keep release edition tags for rename suffix. */
export function extractEdition(text = '') {
  const raw = String(text || '');
  const m = raw.match(
    /\b(EXTENDED(?:\s*CUT)?|DIRECTORS?(?:[.\s]*CUT)?|REMASTERED|UNRATED|PROPER|REPACK|IMAX|THEATRICAL|CRITERION|LIMITED)\b/i,
  );
  if (!m) return '';
  return m[1]
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\bdirectors?\s*cut\b/i, "Director's Cut")
    .replace(/\bextended(?:\s*cut)?\b/i, 'Extended')
    .replace(/\brepack\b/i, 'REPACK')
    .replace(/\bproper\b/i, 'PROPER');
}

function stripYearToken(title, year) {
  if (!title || !year) return title;
  return String(title)
    .replace(new RegExp(`(?:^|[.\\s_\\-_(（])${year}(?:\\s*年)?(?:[.\\s_\\-_)）]|$)`), ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTitle(text) {
  let t = String(text || '');
  // Brackets should already be stripped; drop any leftovers without merging content
  t = t.replace(/【[^】]*】/g, ' ');
  t = t.replace(/\[[^\]]*]/g, ' ');
  t = t.replace(/\{\s*tmdb(?:id)?\s*[=:\-]?\s*\d+\s*\}/gi, ' ');
  t = t.replace(/\btmdb(?:id)?\s*[=:\-]?\s*\d+\b/gi, ' ');
  t = dropParens(t);
  t = t.replace(RELEASE_GROUP_RE, ' ');
  t = t.replace(RES_RE, ' ');
  t = t.replace(AV_SPEC_RE, ' ');
  t = t.replace(JUNK_RE, ' ');
  t = t.replace(CN_JUNK_RE, ' ');
  t = t.replace(PACK_RE, ' ');
  t = t.replace(/[._]+/g, ' ');
  t = t.replace(/\bS\d{1,2}\b/gi, ' ');
  t = t.replace(/第\s*\S+\s*季/g, ' ');
  t = t.replace(/\b(?:Part|CD|Disc|DVD)[.\s _\-]*\d+\b/gi, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  t = t.replace(/^[-_\s]+|[-_\s：:、，,]+$/g, '').trim();
  return t;
}
