/** 附件（图片）管理 */

import { putAsset, getAsset, deleteAsset } from './db.js';
import { uuid } from './util.js';

const urlCache = new Map();

/** 保存一个 Blob 为附件，返回元信息 */
export async function storeAsset({ blob, name, noteId = '' }) {
  const id = uuid();
  const meta = {
    id,
    noteId,
    name: name || guessName(blob),
    mime: blob.type || 'image/png',
    size: blob.size || 0,
    createdAt: Date.now(),
    blob,
  };
  await putAsset(meta);
  return { id: meta.id, name: meta.name, mime: meta.mime, size: meta.size };
}

/** 获取附件的 objectURL（带缓存） */
export async function assetUrl(id) {
  if (!id) return '';
  if (urlCache.has(id)) return urlCache.get(id);
  const asset = await getAsset(id);
  if (!asset || !asset.blob) return '';
  const url = URL.createObjectURL(asset.blob);
  urlCache.set(id, url);
  return url;
}

/** 预加载一批附件的 objectURL */
export async function assetUrlMap(ids = []) {
  const map = {};
  for (const id of ids) {
    const url = await assetUrl(id);
    if (url) map[id] = url;
  }
  return map;
}

export async function removeAsset(id) {
  const url = urlCache.get(id);
  if (url) {
    URL.revokeObjectURL(url);
    urlCache.delete(id);
  }
  await deleteAsset(id);
}

export function guessName(blob) {
  const mime = blob.type || 'image/png';
  const map = {
    'image/png': 'image.png',
    'image/jpeg': 'image.jpg',
    'image/gif': 'image.gif',
    'image/webp': 'image.webp',
    'image/svg+xml': 'image.svg',
    'image/avif': 'image.avif',
    'image/bmp': 'image.bmp',
  };
  const base = map[mime] || 'image.bin';
  return `${Date.now().toString(36)}-${base}`;
}
