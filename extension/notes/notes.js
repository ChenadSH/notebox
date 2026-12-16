import { allNotes, getNote, putNote, deleteNote, storageEstimate } from '../common/db.js';
import { createNote, excerptOf, foldersOf, tagsOf, searchNotes } from '../common/model.js';
import { storeAsset, assetUrl, removeAsset } from '../common/assets.js';
import { renderMarkdown } from '../common/markdown.js';
import { splitTags, toast, debounce, formatTime, formatBytes, safeFileName } from '../common/util.js';
import {
  exportJSON,
  exportZip,
  exportMarkdownBundle,
  exportCSV,
  importFile,
} from '../common/io.js';
import { getConfig, remoteExport } from '../common/api.js';
import { syncNow, pushDeletion } from '../common/sync.js';

const $ = (sel) => document.querySelector(sel);

const state = {
  notes: [],
  view: 'all', // all | starred | recent | folder | tag
  folder: '',
  tag: '',
  keyword: '',
  sort: 'updated',
  currentId: '',
  preview: false,
  dirty: false,
};

let saveTimer = null;

/* ============================ 启动 ============================ */

async function init() {
  bindUI();
  await reload();
  await renderConnStatus();

  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  if (id && state.notes.some((n) => n.id === id)) openNote(id);
}

/**
 * 顶栏连接状态徽标。
 * 服务器地址能连通 ≠ 已登录：健康检查无需鉴权，同步需要 Bearer 令牌，
 * 所以这里要区分「未配置 / 未登录 / 已连接」三种状态。
 */
async function renderConnStatus() {
  const el = $('#conn-status');
  const text = $('#conn-text');
  if (!el || !text) return;
  const cfg = await getConfig();
  el.classList.remove('on', 'warn', 'err');

  if (!cfg.server) {
    text.textContent = '未配置服务器';
    el.title = '尚未配置服务器地址，点击打开设置';
    return;
  }
  if (!cfg.token) {
    text.textContent = '未登录';
    el.title = `已连接 ${cfg.server}，但尚未登录。点击打开设置，点击「登录并保存令牌」后才能同步`;
    el.classList.add('warn');
    return;
  }
  text.textContent = '已连接';
  el.title = `已连接 ${cfg.server}（用户 ${cfg.username || '—'}）${cfg.lastSyncAt ? '，上次同步 ' + new Date(cfg.lastSyncAt).toLocaleString() : ''}`;
  el.classList.add('on');
}

async function reload(keepSelection = true) {
  state.notes = await allNotes();
  renderSidebar();
  renderList();
  if (keepSelection && state.currentId) {
    const still = state.notes.find((n) => n.id === state.currentId);
    if (still) {
      fillEditor(still);
    } else {
      state.currentId = '';
      $('#editor').classList.add('hidden');
      $('#editor-empty').classList.remove('hidden');
    }
  }
  $('#total').textContent = state.notes.length;
  updateStorageInfo();
}

/* ============================ 侧边栏 ============================ */

function renderSidebar() {
  const starred = state.notes.filter((n) => n.starred).length;
  const recent = state.notes.filter((n) => Date.now() - n.updatedAt < 7 * 86400000).length;
  $('#c-all').textContent = state.notes.length;
  $('#c-star').textContent = starred;
  $('#c-recent').textContent = recent;

  document.querySelectorAll('.side-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.view && !state.folder && !state.tag);
  });

  const folders = foldersOf(state.notes);
  const fl = $('#folder-list');
  fl.innerHTML = '';
  if (!folders.length) {
    fl.innerHTML = '<div class="side-item" style="color:var(--muted);cursor:default">暂无分类</div>';
  }
  for (const f of folders) {
    const btn = document.createElement('button');
    btn.className = 'side-item' + (state.view === 'folder' && state.folder === f ? ' active' : '');
    const count = state.notes.filter((n) => n.folder === f).length;
    btn.innerHTML = `<span class="chip">📁 ${escapeText(f)}</span><em>${count}</em>`;
    btn.addEventListener('click', () => {
      state.view = 'folder';
      state.folder = f;
      state.tag = '';
      renderSidebar();
      renderList();
    });
    fl.appendChild(btn);
  }

  const tags = tagsOf(state.notes);
  const tl = $('#tag-list');
  tl.innerHTML = '';
  if (!tags.length) {
    tl.innerHTML = '<div class="side-item" style="color:var(--muted);cursor:default">暂无标签</div>';
  }
  for (const [t, count] of tags) {
    const btn = document.createElement('button');
    btn.className = 'side-item' + (state.view === 'tag' && state.tag === t ? ' active' : '');
    btn.innerHTML = `<span class="chip"># ${escapeText(t)}</span><em>${count}</em>`;
    btn.addEventListener('click', () => {
      state.view = 'tag';
      state.tag = t;
      state.folder = '';
      renderSidebar();
      renderList();
    });
    tl.appendChild(btn);
  }
}

function escapeText(s) {
  const d = document.createElement('div');
  d.textContent = String(s);
  return d.innerHTML;
}

async function updateStorageInfo() {
  const { usage, quota } = await storageEstimate();
  const text = usage
    ? `本地已用 ${formatBytes(usage)}${quota ? ' / ' + formatBytes(quota) : ''}`
    : '本地存储不可用';
  $('#storage-info').textContent = text;
}

/* ============================ 列表 ============================ */

function filteredNotes() {
  let list = state.notes;
  if (state.view === 'starred') list = list.filter((n) => n.starred);
  else if (state.view === 'recent') {
    list = list.filter((n) => Date.now() - n.updatedAt < 7 * 86400000);
  } else if (state.view === 'folder') list = list.filter((n) => n.folder === state.folder);
  else if (state.view === 'tag') list = list.filter((n) => (n.tags || []).includes(state.tag));

  if (state.keyword) list = searchNotes(list, state.keyword);

  const sort = state.sort;
  list = [...list].sort((a, b) => {
    if (sort === 'created') return (b.createdAt || 0) - (a.createdAt || 0);
    if (sort === 'title') return String(a.title || '').localeCompare(String(b.title || ''), 'zh');
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
  return list;
}

function renderList() {
  const list = filteredNotes();
  const box = $('#note-list');
  box.innerHTML = '';
  $('#list-empty').classList.toggle('hidden', list.length > 0);

  const titleMap = {
    all: '全部笔记',
    starred: '收藏',
    recent: '最近编辑',
    folder: state.folder ? `分类 · ${state.folder}` : '分类',
    tag: state.tag ? `#${state.tag}` : '标签',
  };
  $('#list-title').textContent = state.keyword
    ? `搜索 “${state.keyword}” · ${list.length}`
    : `${titleMap[state.view]} · ${list.length}`;

  for (const note of list) {
    const card = document.createElement('div');
    card.className = 'note-card' + (note.id === state.currentId ? ' active' : '');
    card.dataset.id = note.id;

    const thumbWrap = document.createElement('div');
    const iconMap = { text: '📝', image: '🖼️', article: '🌐' };
    if (note.coverAssetId) {
      const img = document.createElement('img');
      img.className = 'thumb';
      img.alt = '';
      assetUrl(note.coverAssetId).then((u) => {
        if (u) img.src = u;
      });
      thumbWrap.appendChild(img);
    } else {
      thumbWrap.className = 'thumb icon';
      thumbWrap.textContent = iconMap[note.type] || '📝';
    }

    const body = document.createElement('div');
    body.className = 'body';
    const title = document.createElement('div');
    title.className = 'n-title';
    title.textContent = note.title || excerptOf(note, 26) || '无标题';
    const excerpt = document.createElement('div');
    excerpt.className = 'n-excerpt';
    excerpt.textContent = excerptOf(note, 120) || '（空笔记）';
    const meta = document.createElement('div');
    meta.className = 'n-meta';
    const time = document.createElement('span');
    time.textContent = formatTime(note.updatedAt);
    meta.appendChild(time);
    for (const t of (note.tags || []).slice(0, 3)) {
      const pill = document.createElement('span');
      pill.className = 'tag-pill hot';
      pill.textContent = '#' + t;
      meta.appendChild(pill);
    }
    if (note.starred) {
      const star = document.createElement('span');
      star.textContent = '⭐';
      meta.appendChild(star);
    }

    body.append(title, excerpt, meta);
    card.append(thumbWrap, body);
    card.addEventListener('click', () => openNote(note.id));
    box.appendChild(card);
  }
}

/* ============================ 编辑器 ============================ */

function openNote(id) {
  const note = state.notes.find((n) => n.id === id);
  if (!note) return;
  state.currentId = id;
  fillEditor(note);
  renderList();
  history.replaceState(null, '', `?id=${id}`);
}

function fillEditor(note) {
  $('#editor-empty').classList.add('hidden');
  $('#editor').classList.remove('hidden');
  $('#ed-title').value = note.title || '';
  $('#ed-folder').value = note.folder || '';
  $('#ed-tags').value = (note.tags || []).join(' ');
  $('#ed-content').value = note.content || '';
  $('#ed-star').textContent = note.starred ? '⭐' : '☆';
  $('#ed-star').classList.toggle('on', !!note.starred);
  $('#ed-time').textContent = `创建 ${formatTime(note.createdAt)} · 更新 ${formatTime(note.updatedAt)}`;
  const origin = $('#open-origin');
  if (note.url) {
    origin.href = note.url;
    origin.hidden = false;
  } else {
    origin.hidden = true;
  }
  setDirty(false);
  renderPreview();
  renderAssets(note);
}

function currentNote() {
  return state.notes.find((n) => n.id === state.currentId);
}

function setDirty(dirty) {
  state.dirty = dirty;
  const el = $('#save-status');
  el.textContent = dirty ? '未保存…' : '已保存';
  el.classList.toggle('dirty', dirty);
}

/** 通知其它页面（弹窗）本地数据已变化，让它们刷新 */
function notifyChanged() {
  try {
    chrome.runtime.sendMessage({ type: 'notebox:changed' });
  } catch {
    /* 没有接收方时忽略 */
  }
}

const autosave = debounce(async () => {
  await saveCurrent(false);
}, 700);

async function saveCurrent(showToast = true) {
  const note = currentNote();
  if (!note) return;
  note.title = $('#ed-title').value.trim();
  note.folder = $('#ed-folder').value.trim();
  note.tags = splitTags($('#ed-tags').value);
  note.content = $('#ed-content').value;
  note.updatedAt = Date.now();
  if (!note.title) note.title = excerptOf(note, 26) || '无标题';
  await putNote(note);
  const idx = state.notes.findIndex((n) => n.id === note.id);
  if (idx >= 0) state.notes[idx] = note;
  setDirty(false);
  renderSidebar();
  renderList();
  notifyChanged();
  if (showToast) toast('已保存', 'success');
}

async function renderAssets(note) {
  const box = $('#asset-list');
  box.innerHTML = '';
  const assets = note.assets || [];
  if (!assets.length) {
    box.innerHTML = '<div style="font-size:12px;color:var(--muted)">暂无附件</div>';
    return;
  }
  for (const a of assets) {
    const item = document.createElement('div');
    item.className = 'asset-item';
    const img = document.createElement('img');
    img.alt = a.name || '';
    img.title = a.name || '';
    assetUrl(a.id).then((u) => {
      if (u) img.src = u;
    });
    img.addEventListener('click', () => openLightbox(a.id));
    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.title = '移除附件';
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      const content = $('#ed-content').value.split(`asset:${a.id}`).join('');
      $('#ed-content').value = content.replace(/\n{3,}/g, '\n\n');
      note.assets = (note.assets || []).filter((x) => x.id !== a.id);
      if (note.coverAssetId === a.id) note.coverAssetId = note.assets[0]?.id || '';
      await removeAsset(a.id);
      await saveCurrent(false);
      renderAssets(note);
    });
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = a.name || 'image';
    item.append(img, del, name);
    box.appendChild(item);
  }
}

function renderPreview() {
  const note = currentNote();
  const content = $('#ed-content').value;
  $('#ed-preview').innerHTML = renderMarkdown(content, (id) => assetUrl(id));
  if (note && note.coverAssetId) {
    /* 预览区已通过 resolveAsset 处理 asset: 引用 */
  }
}

function openLightbox(assetId) {
  assetUrl(assetId).then((u) => {
    if (!u) return;
    const box = document.createElement('div');
    box.className = 'lightbox';
    const img = document.createElement('img');
    img.src = u;
    box.appendChild(img);
    box.addEventListener('click', () => box.remove());
    document.body.appendChild(box);
  });
}

/* ============================ 工具栏 ============================ */

function applyMarkdown(kind) {
  const ta = $('#ed-content');
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const value = ta.value;
  const selected = value.slice(start, end);

  const wrappers = {
    bold: ['**', '**'],
    italic: ['*', '*'],
    strike: ['~~', '~~'],
    code: ['`', '`'],
  };

  let insert = '';
  let selStart = start;
  let selEnd = end;

  if (wrappers[kind]) {
    const [a, b] = wrappers[kind];
    insert = a + selected + b;
    selStart = start + a.length;
    selEnd = end + a.length;
  } else if (kind === 'h') {
    insert = '## ' + selected;
    selStart = start + 3;
    selEnd = end + 3;
  } else if (kind === 'ul') {
    insert =
      (selected || '列表项')
        .split('\n')
        .map((l) => '- ' + l)
        .join('\n');
    selStart = start;
    selEnd = start + insert.length;
  } else if (kind === 'ol') {
    insert =
      (selected || '列表项')
        .split('\n')
        .map((l, i) => `${i + 1}. ${l}`)
        .join('\n');
    selStart = start;
    selEnd = start + insert.length;
  } else if (kind === 'quote') {
    insert =
      (selected || '引用内容')
        .split('\n')
        .map((l) => '> ' + l)
        .join('\n');
    selStart = start;
    selEnd = start + insert.length;
  } else if (kind === 'link') {
    const url = window.prompt('链接地址', 'https://');
    if (!url) return;
    insert = `[${selected || url}](${url})`;
    selStart = start;
    selEnd = start + insert.length;
  } else if (kind === 'image') {
    $('#file-image').click();
    return;
  }

  ta.value = value.slice(0, start) + insert + value.slice(end);
  ta.focus();
  ta.setSelectionRange(selStart, selEnd);
  onEditorInput();
}

async function insertImages(files) {
  const note = currentNote();
  if (!note) return;
  const ta = $('#ed-content');
  let cursor = ta.selectionStart;
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    const asset = await storeAsset({ blob: file, name: file.name || 'image.png', noteId: note.id });
    note.assets = [...(note.assets || []), asset];
    if (!note.coverAssetId) note.coverAssetId = asset.id;
    const snippet = `\n![${asset.name}](asset:${asset.id})\n`;
    ta.value = ta.value.slice(0, cursor) + snippet + ta.value.slice(cursor);
    cursor += snippet.length;
  }
  ta.setSelectionRange(cursor, cursor);
  onEditorInput();
  await saveCurrent(false);
  renderAssets(note);
}

function onEditorInput() {
  setDirty(true);
  autosave();
  renderPreview();
}

/* ============================ 事件绑定 ============================ */

function bindUI() {
  // 搜索
  $('#search').addEventListener('input', (e) => {
    state.keyword = e.target.value;
    renderList();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('#search').focus();
      $('#search').select();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      newNote();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      saveCurrent();
    }
  });

  // 视图
  document.querySelectorAll('.side-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.view = btn.dataset.view;
      state.folder = '';
      state.tag = '';
      renderSidebar();
      renderList();
    });
  });

  // 排序
  $('#sort').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderList();
  });

  // 新建
  $('#btn-new').addEventListener('click', newNote);

  // 编辑器
  $('#ed-title').addEventListener('input', onEditorInput);
  $('#ed-folder').addEventListener('input', onEditorInput);
  $('#ed-tags').addEventListener('input', onEditorInput);
  $('#ed-content').addEventListener('input', onEditorInput);
  $('#ed-content').addEventListener('paste', async (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const imgItem = items.find((i) => i.type.startsWith('image/'));
    if (!imgItem) return;
    e.preventDefault();
    const file = imgItem.getAsFile();
    if (file) await insertImages([file]);
  });
  $('#ed-content').addEventListener('drop', async (e) => {
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    await insertImages(files);
  });
  $('#ed-content').addEventListener('dragover', (e) => e.preventDefault());

  $('#ed-star').addEventListener('click', async () => {
    const note = currentNote();
    if (!note) return;
    note.starred = !note.starred;
    $('#ed-star').textContent = note.starred ? '⭐' : '☆';
    $('#ed-star').classList.toggle('on', note.starred);
    await saveCurrent(false);
  });

  $('#ed-delete').addEventListener('click', async () => {
    const note = currentNote();
    if (!note) return;
    if (!confirm(`确定删除笔记「${note.title || '无标题'}」吗？此操作不可撤销。`)) return;
    await deleteNote(note.id);
    await pushDeletion(note.id);
    state.currentId = '';
    $('#editor').classList.add('hidden');
    $('#editor-empty').classList.remove('hidden');
    toast('已删除');
    await reload(false);
    notifyChanged();
  });

  $('#ed-copy').addEventListener('click', async () => {
    const note = currentNote();
    if (!note) return;
    await navigator.clipboard.writeText(note.content || '');
    toast('已复制 Markdown', 'success');
  });

  $('#ed-mode').addEventListener('click', () => {
    state.preview = !state.preview;
    $('#ed-content').classList.toggle('hidden', state.preview);
    $('#ed-preview').classList.toggle('hidden', !state.preview);
    $('#ed-mode').textContent = state.preview ? '编辑' : '预览';
    if (state.preview) renderPreview();
  });

  document.querySelectorAll('.ed-toolbar button[data-md]').forEach((btn) => {
    btn.addEventListener('click', () => applyMarkdown(btn.dataset.md));
  });

  $('#ed-add-img').addEventListener('click', () => $('#file-image').click());
  $('#file-image').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    await insertImages(files);
  });

  // 更多菜单
  const menu = $('#more-menu');
  $('#btn-more').addEventListener('click', (e) => {
    e.stopPropagation();
    menu.classList.toggle('open');
  });
  document.addEventListener('click', () => menu.classList.remove('open'));
  menu.addEventListener('click', async (e) => {
    const act = e.target.dataset?.act;
    if (!act) return;
    menu.classList.remove('open');
    await handleMenuAction(act);
  });

  // 同步
  $('#btn-sync').addEventListener('click', async () => {
    const btn = $('#btn-sync');
    btn.disabled = true;
    btn.textContent = '⟳ 同步中';
    try {
      const r = await syncNow();
      toast(
        `同步完成：上传 ${r.uploadedNotes} 笔记 / ${r.uploadedAssets} 图片，下载 ${r.pulledNotes} 笔记 / ${r.pulledAssets} 图片`,
        'success'
      );
      await reload();
      notifyChanged();
    } catch (err) {
      const msg = String(err.message || err);
      toast('同步失败：' + msg, 'error', 6000);
      // 未登录 / 令牌失效 → 顶栏徽标立即变红，并引导去登录
      if (/登录|令牌|401|403/.test(msg)) {
        await renderConnStatus();
        const el = $('#conn-status');
        el?.classList.add('err');
        setTimeout(() => el?.classList.remove('err'), 6000);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '⟳ 同步';
      await renderConnStatus();
    }
  });

  // 点击连接状态徽标 → 打开设置页登录
  $('#conn-status')?.addEventListener('click', () => chrome.runtime.openOptionsPage());

  $('#btn-settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

  $('#file-import').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    let total = 0;
    for (const f of files) {
      try {
        const r = await importFile(f);
        total += r.notes || 0;
      } catch (err) {
        toast(`导入 ${f.name} 失败：${err.message}`, 'error');
      }
    }
    if (total) {
      toast(`导入完成，共 ${total} 条笔记`, 'success');
      await reload(false);
    }
  });
}

async function handleMenuAction(act) {
  try {
    switch (act) {
      case 'export-nbx': {
        const r = await exportJSON();
        toast(`已导出 ${r.count} 条笔记（含 ${r.assets} 个附件）`, 'success');
        break;
      }
      case 'export-zip': {
        const r = await exportZip();
        toast(`已导出 ${r.count} 条笔记 + ${r.assets} 张图片`, 'success');
        break;
      }
      case 'export-md': {
        const r = await exportMarkdownBundle();
        toast(`已导出 ${r.count} 条 Markdown`, 'success');
        break;
      }
      case 'export-csv': {
        const r = await exportCSV();
        toast(`已导出 ${r.count} 条笔记（CSV）`, 'success');
        break;
      }
      case 'import': {
        $('#file-import').click();
        break;
      }
      case 'server-export': {
        const cfg = await getConfig();
        if (!cfg.server) {
          toast('尚未配置服务器', 'error');
          return;
        }
        const data = await remoteExport();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `notebox-server-${Date.now()}.nbx`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        toast('服务器备份已下载', 'success');
        break;
      }
    }
  } catch (err) {
    toast('操作失败：' + err.message, 'error');
  }
}

async function newNote() {
  const note = createNote({ type: 'text', title: '' });
  await putNote(note);
  state.notes.unshift(note);
  $('#total').textContent = state.notes.length;
  openNote(note.id);
  $('#ed-title').focus();
  toast('已新建笔记');
}

init();
