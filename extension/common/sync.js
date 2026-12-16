/** 同步：本地（IndexedDB）↔ 自建服务器 */

import { allNotes, allAssets, putNote, putNotes, putAsset, getAsset, deleteNote, getKV, setKV, getKVByPrefix, deleteKV } from './db.js';
import { normalizeNote } from './model.js';
import { getConfig, saveConfig, pushNote, pushAsset, pullChanges, fetchAssetBlob, deleteNoteRemote } from './api.js';

let syncing = false;

/**
 * 执行一次双向同步
 * 冲突策略：以 updatedAt 为准的「后写覆盖」（Last-Write-Wins）
 */
export async function syncNow({ force = false } = {}) {
  if (syncing) return { skipped: true, message: '同步正在进行中' };
  const cfg = await getConfig();
  if (!cfg.server) throw new Error('未配置服务器地址，请先在设置中填写');
  // 服务器连通 ≠ 已登录：健康检查不需要鉴权，同步需要 Bearer 令牌。
  // 这里提前拦截，避免用户看到含糊的「登录已失效」。
  if (!cfg.token) {
    throw new Error('尚未登录服务器：请在设置中填写账号密码，点击「登录并保存令牌」');
  }
  syncing = true;
  const started = Date.now();

  try {
    const localNotes = await allNotes();
    const localAssets = await allAssets();
    // 增量游标使用服务端单调序号（cursor），不能用时间戳：
    // 笔记的 updatedAt 属于客户端时钟，与服务端时间不同源
    let cursor = force ? 0 : cfg.lastSyncCursor || 0;

    // 本地数据为空但游标非零 → 本地状态已丢失（换设备 / 清过缓存），
    // 此时必须全量拉取，否则服务端的数据永远拉不回来
    if (cursor > 0 && localNotes.length === 0) {
      cursor = 0;
    }

    /* ---------- 上传本地删除 ---------- */
    // 必须在拉取之前推上去，否则全量拉取会把已删除的笔记复活
    const localDeletions = await getKVByPrefix('deleted:');
    for (const marker of localDeletions) {
      const id = marker?.id;
      if (!id) continue;
      try {
        await deleteNoteRemote(id);
        await deleteKV(`deleted:${id}`);
      } catch {
        /* 离线时保留标记，下次再试 */
      }
    }

    /* ---------- 上传 ---------- */
    let uploadedNotes = 0;
    for (const note of localNotes) {
      const marker = await getKV(`pushed:${note.id}`);
      if (!force && marker && marker.updatedAt >= note.updatedAt && marker.rev) continue;
      try {
        const res = await pushNote(normalizeNote(note));
        uploadedNotes++;
        await setKV(`pushed:${note.id}`, { updatedAt: note.updatedAt, rev: res?.rev || '' });
      } catch (err) {
        if (err.status === 401 || err.status === 403) throw new Error('登录已失效，请重新登录服务器');
        throw err;
      }
    }

    let uploadedAssets = 0;
    // 附件与笔记的关联关系存在笔记的 assets 元信息里，用于回填 noteId
    const assetOwner = new Map();
    for (const note of localNotes) {
      for (const a of note.assets || []) {
        if (a && a.id) assetOwner.set(a.id, note.id);
      }
    }
    for (const asset of localAssets) {
      if (!asset.blob) continue;
      const marker = await getKV(`assetpushed:${asset.id}`);
      if (!force && marker) continue;
      try {
        await pushAsset(asset, assetOwner.get(asset.id) || asset.noteId || '');
        uploadedAssets++;
        await setKV(`assetpushed:${asset.id}`, { at: Date.now() });
      } catch (err) {
        if (err.status === 401 || err.status === 403) throw new Error('登录已失效，请重新登录服务器');
        throw err;
      }
    }

    /* ---------- 下载 ---------- */
    const remote = await pullChanges(cursor);
    const remoteNotes = (remote.notes || []).map(normalizeNote);
    let pulledNotes = 0;
    const toWrite = [];

    for (const rn of remoteNotes) {
      const local = localNotes.find((n) => n.id === rn.id);
      if (local && local.updatedAt > rn.updatedAt) {
        // 本地更新，重新推上去
        try {
          await pushNote(normalizeNote(local));
          await setKV(`pushed:${rn.id}`, { updatedAt: local.updatedAt, rev: '' });
        } catch {
          /* 忽略单条失败 */
        }
        continue;
      }
      if (!local || rn.updatedAt > local.updatedAt) {
        toWrite.push(rn);
        pulledNotes++;
      }
    }

    // 删除同步：服务端已删除 → 本地同步删除
    let removed = 0;
    for (const id of remote.deletedIds || []) {
      const local = localNotes.find((n) => n.id === id);
      if (local) {
        await deleteNote(id);
        removed++;
      }
      await setKV(`deleted:${id}`, { id, updatedAt: Date.now() });
    }

    if (toWrite.length) await putNotes(toWrite);

    // 下载缺失附件（以本地是否真的存在为准，不能只看标记，
// 否则本地数据被清空后会误判为已拥有而永远拉不回来）
    let pulledAssets = 0;
    for (const meta of remote.assets || []) {
      const localAsset = await getAsset(meta.id);
      if (localAsset && localAsset.blob) {
        await setKV(`assetmeta:${meta.id}`, meta);
        continue;
      }
      try {
        const blob = await fetchAssetBlob(meta.id);
        await putAsset({
          id: meta.id,
          noteId: meta.noteId || '',
          name: meta.name || 'image',
          mime: meta.mime || blob.type,
          size: blob.size,
          createdAt: meta.createdAt || Date.now(),
          blob,
        });
        await setKV(`assetmeta:${meta.id}`, meta);
        pulledAssets++;
      } catch {
        /* 忽略单个附件失败 */
      }
    }

    const serverTime = remote.serverTime || Date.now();
    await saveConfig({
      lastSyncAt: serverTime,
      lastSyncCursor: remote.cursor ?? cursor,
      lastSyncResult: `上传 ${uploadedNotes} 笔记 / ${uploadedAssets} 图片，下载 ${pulledNotes} 笔记 / ${pulledAssets} 图片`,
      lastSyncError: '',
    });

    return {
      uploadedNotes,
      uploadedAssets,
      pulledNotes,
      pulledAssets,
      removed,
      duration: Date.now() - started,
    };
  } catch (err) {
    await saveConfig({ lastSyncError: String(err.message || err) });
    throw err;
  } finally {
    syncing = false;
  }
}

/** 把本地删除同步到服务端 */
export async function pushDeletion(id) {
  const cfg = await getConfig();
  if (!cfg.server) return;
  await setKV(`deleted:${id}`, { id, updatedAt: Date.now() });
  try {
    await deleteNoteRemote(id);
    await deleteKV(`deleted:${id}`);
  } catch {
    /* 离线时保留标记，下次同步再试 */
  }
}
