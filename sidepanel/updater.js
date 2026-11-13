import { cmpVersion } from '../lib/types.js';

/* ---------- Update check (GitHub-hosted update.json) ----------
 * Unpacked extensions cannot self-update; we only compare versions and show a
 * banner. Throttled to once per 24h via chrome.storage.local; a dismissed
 * version stays hidden until a newer one appears.
 *
 * One-click update: the File System Access API lets the user grant write access
 * to the install directory once; we download the whole tree first, then write it
 * (and drop files the previous update installed but the new tree no longer has).
 * A browser restart picks up the new code.
 */
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const GITHUB_REPO = 'CNLiuBei/115-media-organizer';
const GITHUB_BRANCH = 'main';
/** 上次一键更新写入的文件列表，用于删除新版已移除的文件（只删我们自己写过的） */
const INSTALLED_FILES_KEY = 'updateInstalledFiles';

const $ = (id) => document.getElementById(id);

/**
 * @param {{
 *   log: (msg: string, level?: string) => void,
 *   setStatus: (text: string) => void,
 *   setProgress: (opts: object) => void,
 *   hideProgress: (delay?: number) => void,
 *   isBusy: () => boolean,
 *   getUpdateUrl: () => string,
 *   holdMs: number,
 * }} deps
 */
export function createUpdater(deps) {
  const { log, setStatus, setProgress, hideProgress, isBusy, getUpdateUrl, holdMs } = deps;
  let updateRunning = false;

  function showUpdateBanner(version, url, notes) {
    const box = $('updateBanner');
    if (!box) return;
    $('updateBannerText').textContent = `发现新版本 v${version}（当前 v${chrome.runtime.getManifest().version}）`;
    const notesEl = $('updateBannerNotes');
    const text = String(notes || '').trim().slice(0, 120);
    notesEl.textContent = text;
    notesEl.hidden = !text;
    const link = $('updateBannerLink');
    if (/^https?:\/\//i.test(String(url || ''))) {
      link.href = url;
      link.hidden = false;
    } else {
      link.hidden = true;
    }
    box.dataset.version = version;
    box.hidden = false;
  }

  async function fetchTree(ref) {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
      { cache: 'no-store' },
    );
    if (res.status === 404 || res.status === 422) return null;
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const tree = await res.json();
    if (tree.truncated) throw new Error('仓库文件列表被 GitHub 截断，请手动下载更新');
    return tree;
  }

  async function writeFilePath(rootHandle, path, data) {
    const parts = String(path).split('/').filter(Boolean);
    const name = parts.pop();
    if (!name) return;
    let dir = rootHandle;
    for (const seg of parts) {
      dir = await dir.getDirectoryHandle(seg, { create: true });
    }
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(data);
    await w.close();
  }

  async function removeFilePath(rootHandle, path) {
    const parts = String(path).split('/').filter(Boolean);
    const name = parts.pop();
    if (!name) return;
    let dir = rootHandle;
    for (const seg of parts) {
      dir = await dir.getDirectoryHandle(seg, { create: false });
    }
    await dir.removeEntry(name);
  }

  async function oneClickUpdate(remoteVersion) {
    if (updateRunning) return;
    if (isBusy()) {
      log('请等扫描/整理结束后再一键更新', 'error');
      return;
    }
    if (typeof window.showDirectoryPicker !== 'function') {
      log('当前浏览器不支持目录授权，请手动下载替换', 'error');
      return;
    }

    let rootHandle;
    try {
      rootHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    } catch {
      return; // user cancelled the picker
    }

    const localManifest = chrome.runtime.getManifest();
    // Validate the picked dir is actually this extension's install dir
    try {
      const mf = await rootHandle.getFileHandle('manifest.json');
      const local = JSON.parse(await (await mf.getFile()).text());
      if (local.name !== localManifest.name) {
        log(`所选目录属于「${local.name}」，不是本扩展的安装目录，已中止`, 'error');
        return;
      }
    } catch {
      log('所选目录中没有 manifest.json，不是扩展安装目录，已中止', 'error');
      return;
    }

    updateRunning = true;
    const btn = $('updateBannerInstall');
    if (btn) btn.disabled = true;
    const localVersion = localManifest.version;
    try {
      setStatus('正在获取文件列表…');
      // 优先拉与 update.json 版本对应的标签，没有标签时退回主分支
      let ref = `v${remoteVersion}`;
      let tree = await fetchTree(ref);
      if (!tree) {
        ref = GITHUB_BRANCH;
        tree = await fetchTree(ref);
      }
      if (!tree) throw new Error('找不到远端代码');
      const files = (tree.tree || [])
        .filter((t) => t.type === 'blob' && !t.path.startsWith('.github/'))
        .map((t) => t.path);
      if (!files.length) throw new Error('仓库文件列表为空');

      // 先全部下载到内存：中途断网也不会留下新旧混杂、无法加载的扩展目录
      setProgress({ reset: true, text: `下载 v${localVersion} → v${remoteVersion}` });
      const downloaded = [];
      for (const path of files) {
        const res = await fetch(
          `https://raw.githubusercontent.com/${GITHUB_REPO}/${encodeURIComponent(ref)}/${encodeURI(path)}`,
          { cache: 'no-store' },
        );
        if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
        downloaded.push({ path, data: await res.arrayBuffer() });
        setProgress({
          text: `下载 ${path}`,
          pct: Math.round((downloaded.length / files.length) * 50),
        });
      }

      const manifestEntry = downloaded.find((f) => f.path === 'manifest.json');
      if (!manifestEntry) throw new Error('远端缺少 manifest.json');
      const remoteManifest = JSON.parse(new TextDecoder().decode(manifestEntry.data));
      if (remoteManifest.name !== localManifest.name) {
        throw new Error(`远端扩展名「${remoteManifest.name}」与本地不符`);
      }
      if (cmpVersion(remoteManifest.version, localVersion) <= 0) {
        throw new Error(`远端代码版本 v${remoteManifest.version} 不高于本地 v${localVersion}，已中止`);
      }

      let done = 0;
      for (const { path, data } of downloaded) {
        await writeFilePath(rootHandle, path, data);
        done += 1;
        setProgress({
          text: `写入 ${path}`,
          pct: 50 + Math.round((done / downloaded.length) * 50),
        });
      }

      const store = await chrome.storage.local.get(INSTALLED_FILES_KEY).catch(() => ({}));
      const previous = Array.isArray(store[INSTALLED_FILES_KEY]) ? store[INSTALLED_FILES_KEY] : [];
      const current = new Set(files);
      let removed = 0;
      for (const path of previous) {
        if (current.has(path)) continue;
        try {
          await removeFilePath(rootHandle, path);
          removed += 1;
        } catch {
          /* already gone */
        }
      }
      await chrome.storage.local.set({ [INSTALLED_FILES_KEY]: files }).catch(() => {});

      const newVersion = remoteManifest.version;
      log(
        `一键更新完成：v${localVersion} → v${newVersion}（${ref}），写入 ${done} 个文件` +
        (removed ? `，删除 ${removed} 个旧文件` : ''),
        'ok',
      );
      log('请重启浏览器使新版本生效（unpacked 扩展重启时从磁盘读取代码）', 'info');
      setStatus(`已更新到 v${newVersion}，重启浏览器后生效`);
      hideProgress(holdMs);
      $('updateBanner').hidden = true;
      await chrome.storage.local.set({ dismissedUpdateVersion: remoteVersion }).catch(() => {});
    } catch (err) {
      hideProgress();
      log(`一键更新失败：${err.message || err}（本地文件未改动）`, 'error');
      setStatus('一键更新失败');
    } finally {
      updateRunning = false;
      if (btn) btn.disabled = false;
    }
  }

  async function checkForUpdate({ force = false } = {}) {
    const url = String(getUpdateUrl() || '').trim();
    if (!/^https?:\/\//i.test(url)) return { status: 'disabled' };
    try {
      const store = await chrome.storage.local.get(['lastUpdateCheckAt', 'dismissedUpdateVersion']);
      if (!force && Date.now() - (store.lastUpdateCheckAt || 0) < UPDATE_CHECK_INTERVAL_MS) {
        return { status: 'skipped' };
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) return { status: 'error', error: new Error(`HTTP ${res.status}`) };
      const info = await res.json();
      await chrome.storage.local.set({ lastUpdateCheckAt: Date.now() });
      const remote = String(info?.version || '').trim();
      if (!remote) return { status: 'error', error: new Error('返回的 JSON 缺少 version 字段') };
      const local = chrome.runtime.getManifest().version;
      if (cmpVersion(remote, local) > 0) {
        // force（点击版本号）时忽略 dismissed 标记，用户主动要看
        if (force || store.dismissedUpdateVersion !== remote) {
          showUpdateBanner(remote, info.url, info.notes);
        }
        return { status: 'available', version: remote };
      }
      return { status: 'latest', version: remote };
    } catch (err) {
      // silent for background checks; force callers read the error from the result
      return { status: 'error', error: err };
    }
  }

  // 点击侧边栏版本号 → 立即检查更新（结果写入状态行与日志）
  async function onVersionClick() {
    setStatus('正在检查更新…');
    const r = await checkForUpdate({ force: true });
    if (r.status === 'available') {
      setStatus(`发现新版本 v${r.version}`);
      log(`发现新版本 v${r.version}，可点提示条中的「下载」前往发布页`, 'info');
    } else if (r.status === 'latest') {
      setStatus(`已是最新版本 v${r.version}`);
      log(`已是最新版本 v${r.version}`, 'ok');
    } else if (r.status === 'disabled') {
      setStatus('未配置版本检查地址');
    } else if (r.status === 'error') {
      setStatus('检查更新失败');
      log(`检查更新失败：${r.error?.message || r.error || '未知错误'}`, 'error');
    } else {
      setStatus('准备就绪');
    }
  }

  $('updateBannerClose')?.addEventListener('click', async () => {
    const box = $('updateBanner');
    box.hidden = true;
    const version = box.dataset.version;
    if (version) {
      await chrome.storage.local.set({ dismissedUpdateVersion: version }).catch(() => {});
    }
  });
  $('updateBannerInstall')?.addEventListener('click', () => {
    const version = $('updateBanner')?.dataset?.version;
    if (version) oneClickUpdate(version);
  });
  $('appVersion')?.addEventListener('click', onVersionClick);
  $('appVersion')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onVersionClick();
    }
  });

  return { checkForUpdate };
}
