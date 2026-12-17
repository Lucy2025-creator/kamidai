// KAMIDAI v5.3 · 炉石实时天梯数据运行时注册（浏览器与 Node 脚本共用）
import { V5_CARDS } from './cards.js';

let _env = null;
let _catalog = null;
let _loading = null;
const VER = '5.3';

export function registerHsEnv(env) {
  if (!env || !env.cards) return env;
  for (const [id, c] of Object.entries(env.cards)) {
    if (!V5_CARDS[id]) V5_CARDS[id] = { ...c, id };
  }
  _env = env;
  return env;
}

export function getHsEnv() { return _env; }
export function setHsCatalog(cat) { _catalog = cat; return cat; }
export function getHsCatalog() { return _catalog; }

export async function loadHsEnv(force = false) {
  if (_env && !force) return _env;
  if (_loading && !force) return _loading;
  const stamp = force ? `&t=${Date.now()}` : '';
  _loading = fetch(`./v5/hs/env.json?v=${VER}${stamp}`, { cache: 'no-store' })
    .then((r) => { if (!r.ok) throw new Error('env.json ' + r.status); return r.json(); })
    .then((env) => registerHsEnv(env))
    .finally(() => { _loading = null; });
  return _loading;
}

/** 立即重新拉取最新牌表（用于「检查更新」按钮，绕过本地缓存） */
export async function refreshHsEnv() {
  _catalog = null;
  return loadHsEnv(true);
}

export async function loadHsCatalog() {
  if (_catalog) return _catalog;
  const r = await fetch(`./v5/hs/catalog.json?v=${VER}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('catalog.json ' + r.status);
  _catalog = await r.json();
  return _catalog;
}

export async function loadHsStats() {
  const r = await fetch(`./v5/hs/stats.json?v=${VER}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('stats.json ' + r.status);
  return r.json();
}

export async function loadHsMastery() {
  try {
    const r = await fetch(`./v5/hs/mastery.json?v=${VER}`, { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}