import { getConfig, saveConfig, normalizeServer, login, register, health } from '../common/api.js';
import { exportJSON, exportZip, exportMarkdownBundle, exportCSV, importFile } from '../common/io.js';
import { wipeAll, countNotes, storageEstimate } from '../common/db.js';
import { toast, formatBytes } from '../common/util.js';

const $ = (sel) => document.querySelector(sel);

async function init() {
  const cfg = await getConfig();
  $('#cfg-server').value = cfg.server || '';
  $('#cfg-username').value = cfg.username || '';
  $('#cfg-token').value = cfg.token || '';
  $('#cfg-autosync').checked = !!cfg.autoSync;
  renderLoginState(cfg);

  $('#version').textContent = `NoteBox v${chrome.runtime.getManifest().version}`;
  await updateStorage();
  bind();
}

/** 登录状态徽标：区分「地址已配但未登录」与「已登录」 */
function renderLoginState(cfg) {
  const el = $('#login-state');
  if (!el) return;
  if (cfg?.token) {
    el.textContent = '已登录' + (cfg.username ? `（${cfg.username}）` : '');
    el.classList.add('on');
    el.title = `令牌有效期至 ${cfg.lastSyncAt ? new Date(cfg.lastSyncAt).toLocaleString() : '—'}`;
  } else {
    el.textContent = cfg?.server ? '未登录' : '未配置';
    el.classList.remove('on');
    el.title = cfg?.server
      ? '服务器地址已保存，但尚未登录。同步需要登录后获得的令牌。'
      : '尚未配置服务器地址';
  }
}

function bind() {
  $('#btn-save-server').addEventListener('click', async () => {
    await saveConfig({
      server: normalizeServer($('#cfg-server').value),
      username: $('#cfg-username').value.trim(),
      autoSync: $('#cfg-autosync').checked,
    });
    renderLoginState(await getConfig());
    toast('设置已保存', 'success');
    await testConnection();
  });

  $('#btn-login').addEventListener('click', async () => {
    const server = normalizeServer($('#cfg-server').value);
    const username = $('#cfg-username').value.trim();
    const password = $('#cfg-password').value;
    if (!server || !username || !password) {
      setStatus('请填写服务器地址、用户名与密码', 'err');
      return;
    }
    await saveConfig({ server, username });
    try {
      const res = await login(username, password);
      $('#cfg-token').value = res.token || '';
      renderLoginState(await getConfig());
      setStatus(`登录成功，令牌有效期至 ${new Date(res.expiresAt).toLocaleString()}`, 'ok');
      toast('登录成功，现在可以同步了', 'success');
    } catch (err) {
      setStatus('登录失败：' + err.message, 'err');
    }
  });

  $('#btn-register').addEventListener('click', async () => {
    const server = normalizeServer($('#cfg-server').value);
    const username = $('#cfg-username').value.trim();
    const password = $('#cfg-password').value;
    if (!server || !username || !password) {
      setStatus('请填写服务器地址、用户名与密码', 'err');
      return;
    }
    await saveConfig({ server, username });
    try {
      const res = await register(username, password);
      if (res?.token) {
        $('#cfg-token').value = res.token;
        await saveConfig({ token: res.token });
      }
      renderLoginState(await getConfig());
      setStatus('注册成功，现在可以同步了', 'ok');
      toast('注册成功', 'success');
    } catch (err) {
      setStatus('注册失败：' + err.message, 'err');
    }
  });

  $('#btn-test').addEventListener('click', testConnection);

  $('#exp-nbx').addEventListener('click', async () => {
    const r = await exportJSON();
    toast(`已导出 ${r.count} 条笔记`, 'success');
  });
  $('#exp-zip').addEventListener('click', async () => {
    const r = await exportZip();
    toast(`已导出 ${r.count} 条笔记 + ${r.assets} 张图片`, 'success');
  });
  $('#exp-md').addEventListener('click', async () => {
    const r = await exportMarkdownBundle();
    toast(`已导出 ${r.count} 条 Markdown`, 'success');
  });
  $('#exp-csv').addEventListener('click', async () => {
    const r = await exportCSV();
    toast(`已导出 ${r.count} 条笔记`, 'success');
  });

  $('#imp-file').addEventListener('click', () => $('#file-import').click());
  $('#file-import').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    let count = 0;
    for (const f of files) {
      try {
        const r = await importFile(f);
        count += r.notes || 0;
      } catch (err) {
        toast(`导入 ${f.name} 失败：${err.message}`, 'error');
      }
    }
    if (count) {
      toast(`导入完成，共 ${count} 条笔记`, 'success');
      await updateStorage();
    }
  });

  $('#btn-reload').addEventListener('click', updateStorage);

  $('#btn-wipe').addEventListener('click', async () => {
    if (!confirm('确定清空本地所有笔记与图片吗？此操作不可撤销，建议先导出备份。')) return;
    if (!confirm('再次确认：真的要删除全部本地数据吗？')) return;
    await wipeAll();
    toast('本地数据已清空');
    await updateStorage();
  });
}

async function testConnection() {
  const server = normalizeServer($('#cfg-server').value);
  if (!server) {
    setStatus('尚未配置服务器', '');
    return;
  }
  await saveConfig({ server });
  setStatus('正在连接…', '');
  try {
    const info = await health();
    const cfg = await getConfig();
    if (cfg.token) {
      setStatus(`连接成功：${info.name || 'NoteBox Server'} v${info.version || '?'}（用户数 ${info.users ?? '?'}）· 已登录`, 'ok');
    } else {
      setStatus(
        `连接成功：${info.name || 'NoteBox Server'} v${info.version || '?'}（用户数 ${info.users ?? '?'}）—— 但尚未登录，同步还需要令牌`,
        'ok'
      );
    }
  } catch (err) {
    setStatus('连接失败：' + err.message, 'err');
  }
}

function setStatus(text, type = '') {
  const el = $('#server-status');
  el.textContent = text;
  el.className = 'status' + (type ? ' ' + type : '');
}

async function updateStorage() {
  const count = await countNotes();
  const { usage, quota } = await storageEstimate();
  $('#storage-info').textContent = `本地笔记 ${count} 条；已用空间 ${formatBytes(usage)}${
    quota ? ' / ' + formatBytes(quota) : ''
  }`;
}

init();
