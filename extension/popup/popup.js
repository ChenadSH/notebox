import { allNotes, countNotes, putNote, getKV } from '../common/db.js';
import { createNote, excerptOf } from '../common/model.js';
import { storeAsset } from '../common/assets.js';
import { splitTags, toast, relativeTime, hostOf } from '../common/util.js';
import { exportJSON, importFile } from '../common/io.js';
import { getConfig } from '../common/api.js';
import { syncNow } from '../common/sync.js';

const $ = (sel) => document.querySelector(sel);

let pendingImage = null; // 等待写入正文的图片资源

/* --------------------------- 初始化 --------------------------- */

async function init() {
  bindEvents();
  await refresh();
  const cfg = await getConfig();
  renderSync(cfg);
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
    li.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL(`notes/notes.html?id=${note.id}`) });
      window.close();
    });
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
    }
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
