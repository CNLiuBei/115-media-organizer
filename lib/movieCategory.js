/** Movie library categories; translated titles and dubbed audio do not establish origin. */
export const MOVIE_CATEGORIES = ['动画电影', '华语电影', '外语电影', '其他电影'];

const CHINESE_COUNTRIES = new Set(['CN', 'HK', 'TW', 'MO']);

export function detectMovieCategory(parsed = {}) {
  const pathParts = String(parsed.categoryPath || parsed.relPath || '').split(/[\\/]+/);
  const existing = [...pathParts].reverse().find((part) => MOVIE_CATEGORIES.includes(part));
  const hints = [parsed.filename, ...(parsed.tags || []), ...pathParts].filter(Boolean).join(' ');
  if (parsed.isAnimation || parsed.isAnime || existing === '动画电影'
    || /动画电影|動畫電影|动漫电影|動畫片|动画片|\banimation\b|\banime\b/i.test(hints)) {
    return '动画电影';
  }
  const language = String(parsed.originalLanguage || '').trim().toLowerCase();
  if (/^(?:zh(?:-\w+)*|yue|cmn|nan|hak)$/.test(language)) return '华语电影';
  if (language && !['und', 'xx', 'zxx', 'unknown'].includes(language)) return '外语电影';
  const countries = (parsed.originCountries || []).map((code) => String(code).toUpperCase());
  if (countries.some((code) => CHINESE_COUNTRIES.has(code))) return '华语电影';
  if (countries.some((code) => /^[A-Z]{2}$/.test(code) && !['XX', 'ZZ'].includes(code))) return '外语电影';
  if (existing) return existing;
  if (/华语|華語|国产电影|國產電影/.test(hints)) return '华语电影';
  if (/外语|外語|欧美电影|日韩电影/.test(hints)) return '外语电影';
  return '其他电影';
}
