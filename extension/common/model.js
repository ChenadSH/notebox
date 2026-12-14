/** 笔记数据模型与序列化 */

import { uuid, now } from './util.js';

export const NOTE_TYPES = ['text', 'image', 'article'];

/** 新建笔记 */
export function createNote(partial = {}) {
  const ts = now();
  return {
    id: partial.id || uuid(),
    type: partial.type || 'text',
    title: partial.title || '',
    content: partial.content || '',
    url: partial.url || '',
    folder: partial.folder || '',
    tags: Array.isArray(partial.tags) ? partial.tags : [],
    starred: !!partial.starred,
    coverAssetId: partial.coverAssetId || '',
    assets: Array.isArray(partial.assets) ? partial.assets : [],
    createdAt: partial.createdAt || ts,
    updatedAt: partial.updatedAt || ts,
  };
}

/** 规范化（用于导入或服务端同步过来的数据） */
export function normalizeNote(raw = {}) {
  return {
    id: raw.id || uuid(),
    type: NOTE_TYPES.includes(raw.type) ? raw.type : 'text',
    title: String(raw.title || ''),
    content: String(raw.content || ''),
    url: String(raw.url || ''),
    folder: String(raw.folder || ''),
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    starred: !!raw.starred,
    coverAssetId: String(raw.coverAssetId || ''),
    assets: Array.isArray(raw.assets) ? raw.assets : [],
    createdAt: Number(raw.createdAt) || now(),
    updatedAt: Number(raw.updatedAt) || now(),
  };
}

/** 笔记摘要（列表展示用） */
export function excerptOf(note, len = 110) {
  const text = String(note.content || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' [图片] ')
    .replace(/[#>*`~|]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > len ? text.slice(0, len) + '…' : text;
}

/** 全部文件夹列表 */
export function foldersOf(notes) {
  const set = new Set();
  for (const n of notes) if (n.folder) set.add(n.folder);
  return [...set].sort();
}

/** 全部标签及计数 */
export function tagsOf(notes) {
  const map = new Map();
  for (const n of notes) for (const t of n.tags || []) map.set(t, (map.get(t) || 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** 全文搜索（标题 / 正文 / 标签 / 来源） */
export function searchNotes(notes, keyword) {
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return notes;
  const terms = kw.split(/\s+/).filter(Boolean);
  return notes.filter((n) => {
    const hay = [n.title, n.content, n.url, n.folder, (n.tags || []).join(' ')]
      .join('\n')
      .toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}
