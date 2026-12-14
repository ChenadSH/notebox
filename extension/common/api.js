/** 后端服务器客户端 */

import { getKV, setKV } from './db.js';

const CFG_KEY = 'serverConfig';

export const DEFAULT_CONFIG = {
  server: '',
  token: '',
  username: '',
  autoSync: false,
  lastSyncAt: 0,
  lastSyncCursor: 0,
  lastSyncResult: '',
  lastSyncError: '',
};

export async function getConfig() {
  const cfg = (await getKV(CFG_KEY)) || {};
  return { ...DEFAULT_CONFIG, ...cfg };
}

export async function saveConfig(patch) {
  const cur = await getConfig();
  const next = { ...cur, ...patch };
  await setKV(CFG_KEY, next);
  return next;
}

export function normalizeServer(url) {
  let s = String(url || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { method = 'GET', body, headers = {}, raw = false, timeout = 30000 } = {}) {
  const cfg = await getConfig();
  if (!cfg.server) throw new ApiError('未配置服务器地址', 0);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${cfg.server}${path}`, {
      method,
      headers: {
        ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
        ...(body && !raw ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      signal: controller.signal,
    });
    if (raw) {
      if (!res.ok) throw new ApiError(await errText(res), res.status);
      return res;
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const msg = (data && (data.detail || data.message)) || `请求失败 (${res.status})`;
      throw new ApiError(String(msg), res.status);
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw new ApiError('请求超时，请检查服务器地址和网络', 0);
    if (err instanceof ApiError) throw err;
    throw new ApiError(`无法连接服务器：${err.message}`, 0);
  } finally {
    clearTimeout(timer);
  }
}

async function errText(res) {
  try {
    const t = await res.text();
    try {
      const j = JSON.parse(t);
      return String(j.detail || j.message || t);
    } catch {
      return t || `请求失败 (${res.status})`;
    }
  } catch {
    return `请求失败 (${res.status})`;
  }
}

/** 健康检查 */
export async function health() {
  const cfg = await getConfig();
  const server = normalizeServer(cfg.server);
  if (!server) throw new ApiError('未配置服务器地址', 0);
  const res = await fetch(`${server}/api/health`, { method: 'GET' });
  if (!res.ok) throw new ApiError(`健康检查失败 (${res.status})`, res.status);
  return res.json();
}

/** 注册（首次使用时创建管理员） */
export async function register(username, password) {
  return request('/api/auth/register', { method: 'POST', body: { username, password } });
}

/** 登录 */
export async function login(username, password) {
  const data = await request('/api/auth/login', { method: 'POST', body: { username, password } });
  if (data && data.token) await saveConfig({ token: data.token, username });
  return data;
}

/** 获取当前用户 */
export async function me() {
  return request('/api/auth/me');
}

/** 上传笔记（幂等 upsert） */
export async function pushNote(note) {
  return request('/api/notes', { method: 'POST', body: note });
}

/** 删除笔记（软删除） */
export async function deleteNoteRemote(id) {
  return request(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** 上传图片附件 */
export async function pushAsset(asset, noteId = '') {
  const cfg = await getConfig();
  const form = new FormData();
  const ext = (asset.name || 'image').split('.').pop();
  form.append('file', asset.blob, `${asset.id}.${ext}`);
  form.append('noteId', noteId || asset.noteId || '');
  form.append('name', asset.name || 'image');
  form.append('assetId', asset.id);
  const res = await fetch(`${cfg.server}/api/assets`, {
    method: 'POST',
    headers: cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {},
    body: form,
  });
  if (!res.ok) throw new ApiError(await errText(res), res.status);
  return res.json();
}

/** 拉取变更（cursor 为服务端单调序号，不能用时间戳） */
export async function pullChanges(cursor = 0) {
  return request(`/api/sync?cursor=${encodeURIComponent(cursor)}`);
}

/** 下载附件二进制 */
export async function fetchAssetBlob(assetId) {
  const res = await request(`/api/assets/${encodeURIComponent(assetId)}`, { raw: true });
  return res.blob();
}

/** 服务端导出 */
export async function remoteExport() {
  return request('/api/export');
}

/** 服务端导入（批量 upsert） */
export async function remoteImport(payload) {
  return request('/api/import', { method: 'POST', body: payload });
}
