import { allNotes, countNotes, putNote, getKV } from '../common/db.js';
import { createNote, excerptOf } from '../common/model.js';
import { storeAsset, assetUrlMap } from '../common/assets.js';
import { splitTags, toast, relativeTime, hostOf } from '../common/util.js';
import { exportJSON, importFile } from '../common/io.js';
import { getConfig } from '../common/api.js';
import { syncNow } from '../common/sync.js';
import { renderMarkdown } from '../common/markdown.js';

const $ = (sel) => document.querySelector(sel);

let pendingImage = null; // 等待写入正文的图片资源
let previewNote = null; // 当前预览的笔记
let previewPlain = ''; // 预览区的纯文本（供「复制内容」使用）

/* --------------------------- 初始化 --------------------------- */

async function init() {
  bindEvents();
  await refresh();
  const cfg = await getConfig();
  renderSync(cfg);
  // 其它页面（笔记库）完成同步后，主动刷新这里的列表与计数
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'notebox:changed') {
      refresh();
      getConfig().then(renderSync);
    }
  });
}

async function refresh() {
  const count = await countNotes();
  $('#count').textContent = count;
  await renderRecent();
}

async function renderRecent() {
  const notes = (await allNotes()).slice(0, 8);
  const list = $('#recent-list');
  list.innerHTML = '';
  $('#recent-empty').style.display = notes.length ? 'none' : 'block';
  for (const note of notes) {
    const li = document.createElement('li');
    li.innerHTML = `
      <div class="r-title"></div>
      <div class="r-meta"></div>`;
    li.querySelector('.r-title').textContent = note.title || excerptOf(note, 24) || '无标题';
    const meta = [note.folder, note.url ? hostOf(note.url) : '', relativeTime(note.updatedAt)]
      .filter(Boolean)
      .join(' · ');
    li.querySelector('.r-meta').textContent = meta;
    li.title = '点击预览内容';
    // 点笔记 → 就地预览正文（可直接选中复制），不再直接跳走
    li.addEventListener('click', () => openPreview(note));
    list.appendChild(li);
  }
}

function renderSync(cfg) {
  const el = $('#sync-text');
  if (!cfg.server) {
    el.textContent = '未连接服务器（仅本地保存）';
    el.title = '在设置中填写服务器地址后可开启多设备同步';
    return;
  }
  if (!cfg.token) {
    el.textContent = '已连接服务器，但尚未登录';
    el.title = '地址连通不等于已登录：请在设置中点击「登录并保存令牌」';
    return;
  }
  if (cfg.lastSyncError) {
    el.textContent = `同步异常：${cfg.lastSyncError}`;
    el.title = cfg.lastSyncError;
    return;
  }
  if (cfg.lastSyncAt) {
    el.textContent = `已同步 · ${new Date(cfg.lastSyncAt).toLocaleString()}`;
  } else {
    el.textContent = `服务器：${cfg.server}（待同步）`;
  }
}

/* --------------------------- 事件绑定 --------------------------- */

function bindEvents() {
  $('#btn-save-text').addEventListener('click', saveTextNote);

  $('#quick-text').addEventListener('paste', async (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const imgItem = items.find((i) => i.type.startsWith('image/'));
    if (!imgItem) return;
    e.preventDefault();
    const file = imgItem.getAsFile();
    if (!file) return;
    const asset = await storeAsset({ blob: file, name: file.name || 'clipboard.png' });
    pendingImage = asset;
    const ta = e.target;
    ta.value += (ta.value ? '\n' : '') + `[图片已附加：${asset.name}]`;
    toast('图片已附加，填写标题后点击保存');
  });

  $('#btn-save-page').addEventListener('click', async () => {
    const res = await sendMessage({ type: 'saveCurrentPage' });
    if (res?.ok) {
      toast('网页已保存');
      await refresh();
      window.close();
    } else {
      toast(res?.error || '保存失败', 'error');
    }
  });

  $('#btn-shot').addEventListener('click', async () => {
    const res = await sendMessage({ type: 'captureVisible' });
    if (res?.ok) {
      toast('截图已保存');
      await refresh();
    } else {
      toast(res?.error || '截图失败', 'error');
    }
  });

  $('#btn-paste-img').addEventListener('click', () => {
    $('#quick-text').focus();
    toast('按 Ctrl+V 粘贴剪贴板中的图片');
  });

  $('#btn-open').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('notes/notes.html') });
    window.close();
  });

  $('#btn-settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  $('#btn-sync').addEventListener('click', async () => {
    const btn = $('#btn-sync');
    btn.disabled = true;
    btn.textContent = '同步中…';
    try {
      const r = await syncNow();
      toast(
        r.skipped
          ? r.message
          : `同步完成：上传 ${r.uploadedNotes} 笔记，下载 ${r.pulledNotes} 笔记`,
        'success'
      );
    } catch (err) {
      toast('同步失败：' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '同步';
      renderSync(await getConfig());
      // 同步会改动本地数据（新增/覆盖/删除），必须重新渲染列表与计数，
      // 否则弹窗里看到的还是同步前的旧数据
      await refresh();
    }
  });

  /* ---------- 预览面板 ---------- */
  $('#pv-close').addEventListener('click', closePreview);
  $('#pv-copy').addEventListener('click', () => copyText(previewPlain, '内容已复制'));
  $('#pv-copy-src').addEventListener('click', () =>
    copyText(previewNote?.content || '', 'Markdown 源码已复制')
  );
  $('#pv-open').addEventListener('click', () => {
    if (!previewNote) return;
    chrome.tabs.create({ url: chrome.runtime.getURL(`notes/notes.html?id=${previewNote.id}`) });
    window.close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#preview').hidden) closePreview();
  });

  $('#btn-export').addEventListener('click', async () => {
    try {
      const r = await exportJSON();
      toast(`已导出 ${r.count} 条笔记`);
    } catch (err) {
      toast('导出失败：' + err.message, 'error');
    }
  });

  $('#btn-import').addEventListener('click', () => $('#file-import').click());
  $('#file-import').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const r = await importFile(file);
      toast(`导入完成：${r.notes} 条笔记 / ${r.assets} 个附件`);
      await refresh();
    } catch (err) {
      toast('导入失败：' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  });

  $('#btn-help').addEventListener('click', () => {
    toast('快捷键：Ctrl+Shift+S 存网页，Ctrl+Shift+N 打开笔记库');
  });

  $('#quick-text').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') saveTextNote();
  });
}

/* --------------------------- 预览面板 --------------------------- */

/** 打开笔记预览：渲染 Markdown、解析本地图片附件 */
async function openPreview(note) {
  previewNote = note;
  const pv = $('#preview');
  pv.hidden = false;

  $('#pv-title').textContent = note.title || '无标题';

  const meta = $('#pv-meta');
  meta.innerHTML = '';
  const add = (text, cls) => {
    const s = document.createElement('span');
    s.textContent = text;
    if (cls) s.className = cls;
    meta.appendChild(s);
  };
  if (note.folder) add(note.folder);
  if (note.url) add(hostOf(note.url));
  add(relativeTime(note.updatedAt));
  for (const t of note.tags || []) add(`#${t}`, 'tag');

  // 把 asset:ID 解析成本地 objectURL
  const ids = [...String(note.content || '').matchAll(/asset:([0-9a-zA-Z-]+)/g)].map((m) => m[1]);
  const urls = await assetUrlMap([...new Set(ids)]);

  const body = $('#pv-content');
  const raw = String(note.content || '');
  if (!raw.trim()) {
    // 只有标题没有正文时给个明确提示，而不是留个白板
    body.innerHTML = '<div class="pv-empty">这条笔记没有正文内容</div>';
    previewPlain = note.title || '';
  } else {
    body.innerHTML = renderMarkdown(raw, (id) => urls[id] || '');
    previewPlain = (body.innerText || body.textContent || '').trim();
  }
}

/** 关闭预览，回到列表 */
function closePreview() {
  $('#preview').hidden = true;
  previewNote = null;
  previewPlain = '';
}

/** 复制文本到剪贴板（优先用 Clipboard API，失败则回退到 execCommand） */
async function copyText(text, okMsg) {
  const value = String(text || '');
  if (!value) {
    toast('没有可复制的内容', 'error');
    return;
  }
  let ok = false;
  try {
    await navigator.clipboard.writeText(value);
    ok = true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch {
      ok = false;
    }
  }
  toast(ok ? okMsg : '复制失败，请手动选中内容复制', ok ? 'success' : 'error');
}

/* --------------------------- 业务动作 --------------------------- */

async function saveTextNote() {
  const ta = $('#quick-text');
  const text = ta.value.trim();
  const tags = splitTags($('#quick-tags').value);
  if (!text && !pendingImage) {
    toast('写点什么再保存吧', 'error');
    return;
  }

  let content = text;
  const assets = [];
  if (pendingImage) {
    content = `${text}\n\n![${pendingImage.name}](asset:${pendingImage.id})`.trim();
    assets.push(pendingImage);
  }

  const firstLine = text.split('\n')[0] || (pendingImage ? pendingImage.name : '');
  const note = createNote({
    type: pendingImage && !text ? 'image' : 'text',
    title: firstLine.slice(0, 60),
    content,
    tags,
    assets,
    coverAssetId: pendingImage ? pendingImage.id : '',
  });

  await putNote(note);
  ta.value = '';
  $('#quick-tags').value = '';
  pendingImage = null;
  toast('已保存', 'success');
  await refresh();
}

function sendMessage(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(res);
      });
    } catch (err) {
      resolve({ ok: false, error: String(err.message || err) });
    }
  });
}

init();
