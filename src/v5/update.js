// @ts-nocheck
// KAMIDAI v5.5 · GitHub Releases 自动更新检查（App 每次自动更新都会发布一个新的 Release）
// Android App 内通过 window.KamidaiApp.downloadUpdate(url, tag) 走原生 DownloadManager 下载并拉起安装；
// 纯网页端则跳转到对应 Release 页面。
export const UPDATE_REPO = 'Lucy2025-creator/kamidai';
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '7.7.0';
export const BUILD_TS = typeof __BUILD_TS__ === 'number' ? __BUILD_TS__ : 0;
export const RELEASES_PAGE = `https://github.com/${UPDATE_REPO}/releases`;

function pickAsset(assets, re) {
  const list = Array.isArray(assets) ? assets : [];
  const hit = list.find((a) => re.test(a.name || '')) || null;
  return hit ? { name: hit.name, url: hit.browser_download_url, size: hit.size || 0 } : null;
}

/** 轻量比较版本号（v5.5.0-auto.12 → 5.5.0），主版本更高也算有更新 */
export function versionNewer(tag) {
  const norm = (s) => String(s || '').replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const a = norm(tag), b = norm(APP_VERSION);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

/**
 * 查询 GitHub 最新 Release。
 * - available：该 Release 的发布时间晚于当前客户端的构建时间（BUILD_TS），或主版本号高于当前版本
 * - 构建期内 __BUILD_TS__ 为 0（如 Node 直接调用）时，只要有 Release 就视为可用
 */
export async function checkForUpdate() {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 9000) : null;
  try {
    const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: ctl ? ctl.signal : undefined,
    });
    if (res.status === 404) return { available: false, reason: 'no-release', htmlUrl: RELEASES_PAGE };
    if (!res.ok) throw new Error('GitHub API HTTP ' + res.status);
    const rel = await res.json();
    const published = Date.parse(rel.published_at || rel.created_at || 0) || 0;
    const apk = pickAsset(rel.assets, /android\.apk$/i) || pickAsset(rel.assets, /\.apk$/i);
    const web = pickAsset(rel.assets, /web\.zip$/i) || pickAsset(rel.assets, /\.zip$/i);
    const newerByTime = BUILD_TS > 0 ? published > BUILD_TS + 15000 : true;
    const available = newerByTime || versionNewer(rel.tag_name);
    const notes = String(rel.body || '').trim();
    return {
      available,
      reason: available ? 'newer' : 'latest',
      tag: rel.tag_name,
      name: rel.name || rel.tag_name,
      notes: notes.length > 600 ? notes.slice(0, 600) + '…' : notes,
      publishedAt: rel.published_at,
      htmlUrl: rel.html_url || RELEASES_PAGE,
      apkUrl: apk ? apk.url : null,
      apkSize: apk ? apk.size : 0,
      webUrl: web ? web.url : null,
      webSize: web ? web.size : 0,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function hasNativeUpdater() {
  return typeof window !== 'undefined' && !!(window.KamidaiApp && typeof window.KamidaiApp.downloadUpdate === 'function');
}

export function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}

/**
 * 开始更新：Android App → 原生下载 APK（完成后自动拉起安装）；网页端 → 打开 Release 页面。
 * 返回 'native' | 'web' | 'none'
 */
export function startUpdateDownload(info) {
  if (!info) return 'none';
  if (hasNativeUpdater() && info.apkUrl) {
    try {
      window.KamidaiApp.downloadUpdate(info.apkUrl, info.tag || '');
      return 'native';
    } catch (e) { /* fall through to web */ }
  }
  const url = info.htmlUrl || RELEASES_PAGE;
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener');
    return 'web';
  }
  return 'none';
}

