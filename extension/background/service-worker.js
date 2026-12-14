/**
 * NoteBox 后台 Service Worker
 * 负责：右键菜单、快捷键、网页抓取、截图捕获、页面与弹窗之间的消息转发
 */

import { putNote, allNotes, countNotes, getKV, setKV } from '../common/db.js';
import { createNote } from '../common/model.js';
import { storeAsset } from '../common/assets.js';
import { hostOf, dataUrlToBlob } from '../common/util.js';
import { extractArticleInPage } from './extractor.js';
import { pushDeletion } from '../common/sync.js';

const MENU_ROOT = 'notebox-root';

chrome.runtime.onInstalled.addListener(async () => {
  await buildMenus();
});

chrome.runtime.onStartup?.addListener(() => {
  buildMenus();
});

async function buildMenus() {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: MENU_ROOT,
    title: 'NoteBox 灵感笔记盒',
    contexts: ['page', 'selection', 'image', 'link'],
  });
  chrome.contextMenus.create({
    id: 'save-page',
    parentId: MENU_ROOT,
    title: '保存整页为笔记',
    contexts: ['page'],
  });
  chrome.contextMenus.create({
    id: 'save-selection',
    parentId: MENU_ROOT,
    title: '保存选中文字为笔记',
    contexts: ['selection'],
  });
  chrome.contextMenus.create({
    id: 'save-image',
    parentId: MENU_ROOT,
    title: '保存图片到笔记',
    contexts: ['image'],
  });
  chrome.contextMenus.create({
    id: 'save-link',
    parentId: MENU_ROOT,
    title: '保存链接为笔记',
    contexts: ['link'],
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === 'save-page') {
      await savePage(tab);
    } else if (info.menuItemId === 'save-selection') {
      await saveSelection(info, tab);
    } else if (info.menuItemId === 'save-image') {
      await saveImage(info);
    } else if (info.menuItemId === 'save-link') {
      await saveLink(info, tab);
    }
  } catch (err) {
    notify('保存失败：' + (err.message || err), 'error');
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'save-page') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) await savePage(tab);
  } else if (command === 'open-notes') {
    openNotesPage();
  }
});

/* --------------------------- 抓取与保存 --------------------------- */

async function runExtract(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: extractArticleInPage,
  });
  return results?.[0]?.result || null;
}

async function savePage(tab) {
  if (!tab?.id) throw new Error('无法获取标签页');
  const data = await runExtract(tab.id);
  if (!data) throw new Error('页面内容提取失败');

  const note = createNote({
    type: 'article',
    title: data.title || hostOf(data.url),
    content: buildArticleMarkdown(data),
    url: data.url,
    folder: data.siteName || '',
    tags: ['网页'],
  });
  await putNote(note);
  notify(`已保存网页：${note.title}`);
  return note;
}

function buildArticleMarkdown(data) {
  const head = [];
  if (data.excerpt) head.push(`> ${data.excerpt}`);
  if (data.author || data.publishedAt) {
    head.push(`> ${[data.author, data.publishedAt].filter(Boolean).join(' · ')}`);
  }
  head.push(`> 来源：${data.url}`);
  const body = data.text || '';
  return head.join('\n>\n') + '\n\n' + body;
}

async function saveSelection(info, tab) {
  const text = (info.selectionText || '').trim();
  if (!text) return;
  let pageInfo = { title: tab?.title || '', url: tab?.url || '' };
  try {
    if (tab?.id) {
      const data = await runExtract(tab.id);
      if (data) pageInfo = { title: data.title, url: data.url };
    }
  } catch {
    /* 忽略抓取失败 */
  }
  const note = createNote({
    type: 'text',
    title: text.slice(0, 40).replace(/\s+/g, ' ') + (text.length > 40 ? '…' : ''),
    content: text,
    url: pageInfo.url,
    tags: ['摘录'],
  });
  await putNote(note);
  notify('已保存选中文字');
  return note;
}

async function saveImage(info) {
  const src = info.srcUrl;
  if (!src) throw new Error('无法获取图片地址');
  if (src.startsWith('data:')) {
    const blob = dataUrlToBlob(src);
    const asset = await storeAsset({ blob, name: 'pasted-image.png' });
    const note = createNote({
      type: 'image',
      title: '图片 ' + new Date().toLocaleString(),
      content: `![${asset.name}](asset:${asset.id})`,
      assets: [asset],
      coverAssetId: asset.id,
      tags: ['图片'],
    });
    await putNote(note);
    notify('已保存图片');
    return note;
  }
  const res = await fetch(src, { credentials: 'include' });
  if (!res.ok) throw new Error(`图片下载失败 (${res.status})`);
  const blob = await res.blob();
  const name = decodeURIComponent(src.split('/').pop().split('?')[0] || 'image');
  const asset = await storeAsset({ blob, name });
  const note = createNote({
    type: 'image',
    title: name,
    content: `![${name}](asset:${asset.id})`,
    assets: [asset],
    coverAssetId: asset.id,
    url: info.pageUrl || '',
    tags: ['图片'],
  });
  await putNote(note);
  notify('已保存图片');
  return note;
}

async function saveLink(info, tab) {
  const url = info.linkUrl || '';
  const note = createNote({
    type: 'article',
    title: info.linkText || url,
    content: `[${info.linkText || url}](${url})`,
    url,
    folder: hostOf(url),
    tags: ['链接'],
  });
  await putNote(note);
  notify('已保存链接');
  return note;
}

/* --------------------------- 消息处理 --------------------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'saveCurrentPage': {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const note = await savePage(tab);
        sendResponse({ ok: true, note });
        break;
      }
      case 'captureVisible': {
        const note = await captureVisible();
        sendResponse({ ok: true, note });
        break;
      }
      case 'openNotes': {
        openNotesPage();
        sendResponse({ ok: true });
        break;
      }
      case 'getState': {
        const count = await countNotes();
        sendResponse({ ok: true, count });
        break;
      }
      case 'deleteNote': {
        const { deleteNote } = await import('../common/db.js');
        await deleteNote(msg.id);
        await pushDeletion(msg.id);
        sendResponse({ ok: true });
        break;
      }
      default:
        sendResponse({ ok: false, error: '未知指令' });
    }
  })().catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
  return true; // 异步响应
});

async function captureVisible() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('无法获取标签页');
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const blob = dataUrlToBlob(dataUrl);
  const asset = await storeAsset({ blob, name: `screenshot-${Date.now()}.png` });
  const note = createNote({
    type: 'image',
    title: tab.title ? `截图 · ${tab.title}` : '页面截图',
    content: `![${asset.name}](asset:${asset.id})`,
    assets: [asset],
    coverAssetId: asset.id,
    url: tab.url || '',
    tags: ['截图'],
  });
  await putNote(note);
  notify('已保存截图');
  return note;
}

function openNotesPage() {
  chrome.tabs.create({ url: chrome.runtime.getURL('notes/notes.html') });
}

function notify(message, type = 'info') {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: 'NoteBox',
      message: String(message).slice(0, 180),
      priority: 1,
    });
  } catch {
    /* 通知失败可忽略 */
  }
}
