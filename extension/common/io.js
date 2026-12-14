/**
 * 导入 / 导出
 * 导出格式：
 *  - .nbx   完整 JSON 备份（含图片 base64）
 *  - .zip   Markdown + assets 目录（可在 Obsidian/Typora 打开）
 *  - .md    单个 Markdown 文件
 *  - .html  Chrome 书签（仅导入）
 * 导入格式：.nbx / .zip / .md / .html
 */

import { allNotes, allAssets, putNote, putNotes, putAsset, getKV, setKV } from './db.js';
import { createZip, readZip } from './zip.js';
import { noteToMarkdown, markdownToNote } from './markdown.js';
import { createNote, normalizeNote } from './model.js';
import { uuid, bytesToBase64, base64ToBytes, safeFileName, downloadBlob } from './util.js';

const FORMAT_VERSION = 1;

/* ------------------------------ 导出 ------------------------------ */

export async function buildBackup() {
  const notes = await allNotes();
  const assets = await allAssets();

  const assetPayload = [];
  for (const a of assets) {
    const data = a.blob ? bytesToBase64(new Uint8Array(await a.blob.arrayBuffer())) : '';
    assetPayload.push({
      id: a.id,
      noteId: a.noteId,
      name: a.name,
      mime: a.mime,
      size: a.size,
      createdAt: a.createdAt,
      data,
    });
  }

  return {
    format: 'notebox-backup',
    version: FORMAT_VERSION,
    exportedAt: Date.now(),
    notes,
    assets: assetPayload,
  };
}

export async function exportJSON() {
  const backup = await buildBackup();
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `notebox-backup-${stamp()}.nbx`);
  return { count: backup.notes.length, assets: backup.assets.length };
}

export async function exportZip() {
  const notes = await allNotes();
  const assets = await allAssets();
  const entries = [];

  for (const note of notes) {
    const md = noteToMarkdown(note, (a) => `assets/${a.id}${extOf(a.name)}`);
    entries.push({
      path: `notes/${safeFileName(note.title || '无标题')}-${note.id.slice(0, 8)}.md`,
      data: md,
    });
  }

  for (const a of assets) {
    if (!a.blob) continue;
    const bytes = new Uint8Array(await a.blob.arrayBuffer());
    entries.push({ path: `assets/${a.id}${extOf(a.name)}`, data: bytes });
  }

  entries.push({
    path: 'README.txt',
    data: `NoteBox 导出包\n导出时间：${new Date().toLocaleString()}\n笔记数：${notes.length}\n图片数：${assets.length}\n\nnotes/ 目录为 Markdown 笔记，assets/ 目录为对应图片。`,
  });

  const blob = createZip(entries);
  downloadBlob(blob, `notebox-export-${stamp()}.zip`);
  return { count: notes.length, assets: assets.length };
}

export async function exportMarkdownBundle() {
  const notes = await allNotes();
  const entries = notes.map((note) => ({
    path: `${safeFileName(note.title || '无标题')}-${note.id.slice(0, 8)}.md`,
    data: noteToMarkdown(note),
  }));
  const blob = createZip(entries);
  downloadBlob(blob, `notebox-markdown-${stamp()}.zip`);
  return { count: notes.length };
}

export async function exportCSV() {
  const notes = await allNotes();
  const rows = [
    ['标题', '类型', '分类', '标签', '来源', '收藏', '创建时间', '更新时间', '正文'],
    ...notes.map((n) => [
      n.title,
      n.type,
      n.folder,
      (n.tags || []).join(' '),
      n.url,
      n.starred ? '是' : '否',
      new Date(n.createdAt).toLocaleString(),
      new Date(n.updatedAt).toLocaleString(),
      String(n.content || '').replace(/\r?\n/g, ' '),
    ]),
  ];
  const csv = rows
    .map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `notebox-${stamp()}.csv`);
  return { count: notes.length };
}

/* ------------------------------ 导入 ------------------------------ */

export async function importFile(file, options = {}) {
  const name = (file.name || '').toLowerCase();
  if (name.endsWith('.nbx') || name.endsWith('.json')) return importBackupJSON(file);
  if (name.endsWith('.zip')) return importZip(file);
  if (name.endsWith('.md') || name.endsWith('.markdown') || name.endsWith('.txt')) return importMarkdownFile(file, options);
  if (name.endsWith('.html') || name.endsWith('.htm')) return importBookmarksHTML(file);
  throw new Error(`不支持的文件类型：${file.name}`);
}

export async function importBackupJSON(file) {
  const text = await file.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('备份文件不是合法的 JSON');
  }
  if (data.format !== 'notebox-backup' && !Array.isArray(data.notes)) {
    throw new Error('不是有效的 NoteBox 备份文件');
  }

  let notesIn = 0;
  let assetsIn = 0;

  const notes = (data.notes || []).map((n) => normalizeNote(n));
  for (const n of notes) {
    const exist = await getKV(`note:${n.id}`);
    if (exist && exist.updatedAt >= n.updatedAt) continue;
    await putNote(n);
    notesIn++;
  }

  for (const a of data.assets || []) {
    if (!a.data) continue;
    const blob = new Blob([base64ToBytes(a.data)], { type: a.mime || 'application/octet-stream' });
    await putAsset({
      id: a.id,
      noteId: a.noteId,
      name: a.name || 'image',
      mime: a.mime || blob.type,
      size: blob.size,
      createdAt: a.createdAt || Date.now(),
      blob,
    });
    assetsIn++;
  }

  await setKV('lastImportAt', Date.now());
  return { notes: notesIn, assets: assetsIn };
}

export async function importZip(file) {
  const entries = await readZip(file);
  const mdEntries = entries.filter((e) => /\.(md|markdown|txt)$/i.test(e.path));
  const assetEntries = entries.filter((e) => /^assets\//i.test(e.path) && !/\.(md|txt)$/i.test(e.path));

  // 1) 先落图片，拿到 id -> {name,id} 映射
  const assetByPath = new Map();
  for (const e of assetEntries) {
    const id = uuid();
    const name = e.path.split('/').pop();
    const blob = new Blob([e.data]);
    const meta = {
      id,
      noteId: '',
      name,
      mime: blob.type || mimeOf(name),
      size: blob.size,
      createdAt: Date.now(),
    };
    await putAsset({ ...meta, blob });
    await setKV(`assetmeta:${id}`, meta);
    assetByPath.set(e.path, { id, name });
  }

  // 2) 解析 markdown
  const decoder = new TextDecoder();
  const notes = [];
  for (const e of mdEntries) {
    const md = decoder.decode(e.data);
    const parsed = markdownToNote(md, { defaultTitle: fileNameNoExt(e.path) });
    for (const n of parsed) {
      // 把 markdown 中的 assets/xxx 引用换成新生成的 asset id
      const assets = [];
      n.content = n.content.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) => {
        const path = url.replace(/^\.\//, '');
        const hit =
          assetByPath.get(path) ||
          [...assetByPath.entries()].find(([k]) => k.endsWith('/' + path) || k === path)?.[1];
        if (!hit) return m;
        assets.push({ id: hit.id, name: hit.name, mime: mimeOf(hit.name), size: 0 });
        return `![${alt}](asset:${hit.id})`;
      });
      n.assets = assets;
      if (assets.length) n.coverAssetId = assets[0].id;
      notes.push(n);
    }
  }

  await putNotes(notes);
  // 关联图片到笔记
  for (const n of notes) {
    for (const a of n.assets) {
      const meta = await getKV(`assetmeta:${a.id}`);
      if (meta) {
        await putAsset({ ...meta, noteId: n.id });
        await setKV(`assetmeta:${a.id}`, { ...meta, noteId: n.id });
      }
    }
  }
  await setKV('lastImportAt', Date.now());
  return { notes: notes.length, assets: assetEntries.length };
}

export async function importMarkdownFile(file, options = {}) {
  const text = await file.text();
  const notes = markdownToNote(text, { defaultTitle: file.name.replace(/\.[^.]+$/, ''), ...options });
  for (const n of notes) {
    if (!n.id) n.id = uuid();
  }
  await putNotes(notes);
  await setKV('lastImportAt', Date.now());
  return { notes: notes.length, assets: 0 };
}

/** 导入 Chrome 书签 HTML */
export async function importBookmarksHTML(file) {
  const html = await file.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const anchors = [...doc.querySelectorAll('a[href]')];
  const notes = [];
  const folders = new Map();

  // 统计书签所在目录作为分类
  doc.querySelectorAll('dl').forEach((dl) => {
    const dt = dl.previousElementSibling;
    if (dt && dt.tagName === 'DT') {
      const name = dt.textContent.trim();
      if (name) folders.set(dl, name);
    }
  });

  for (const a of anchors) {
    const url = a.getAttribute('href') || '';
    if (!/^https?:/i.test(url)) continue;
    const title = (a.textContent || '').trim() || url;
    let folder = '';
    let node = a;
    while (node) {
      const dl = node.parentElement?.closest('dl');
      if (dl && folders.has(dl)) {
        folder = folders.get(dl);
        break;
      }
      node = node.parentElement;
    }
    notes.push(
      createNote({
        type: 'article',
        title,
        url,
        folder,
        content: `[${title}](${url})`,
        tags: ['书签'],
        createdAt: Date.parse(a.getAttribute('add_date')) || Date.now(),
      })
    );
  }
  await putNotes(notes);
  await setKV('lastImportAt', Date.now());
  return { notes: notes.length, assets: 0 };
}

/* ------------------------------ 辅助 ------------------------------ */

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function extOf(name = '') {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i) : '';
}

function fileNameNoExt(path = '') {
  return path.split('/').pop().replace(/\.[^.]+$/, '');
}

function mimeOf(name = '') {
  const ext = extOf(name).toLowerCase();
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
  };
  return map[ext] || 'application/octet-stream';
}
