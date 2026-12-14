/** 同步：本地（IndexedDB）↔ 自建服务器 */

import { allNotes, allAssets, putNote, putNotes, putAsset, getKV, setKV } from './db.js';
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
  syncing = true;
  const started = Date.now();

  try {
    const localNotes = await allNotes();
    const localAssets = await allAssets();
    const since = force ? 0 : cfg.lastSyncAt || 0;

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
    for (const asset of localAssets) {
      if (!asset.blob) continue;
      const marker = await getKV(`assetpushed:${asset.id}`);
      if (!force && marker) continue;
      try {
        await pushAsset(asset);
        uploadedAssets++;
        await setKV(`assetpushed:${asset.id}`, { at: Date.now() });
        await setKV(`assetmeta:${asset.id}`, {
          id: asset.id,
          noteId: asset.noteId || '',
          name: asset.name,
          mime: asset.mime,
          size: asset.size,
          createdAt: asset.createdAt,
        });
      } catch (err) {
        if (err.status === 401 || err.status === 403) throw new Error('登录已失效，请重新登录服务器');
        throw err;
      }
    }

    /* ---------- 下载 ---------- */
    const remote = await pullChanges(since);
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

    // 删除同步
    let removed = 0;
    for (const id of remote.deletedIds || []) {
      const deleted = await getKV(`deleted:${id}`);
      if (deleted) {
        await setKV(`deleted:${id}`, { ...deleted, updatedAt: Date.now() });
      } else {
        await setKV(`deleted:${id}`, { updatedAt: Date.now() });
        removed++;
      }
    }

    if (toWrite.length) await putNotes(toWrite);

    // 下载缺失附件
    let pulledAssets = 0;
    for (const meta of remote.assets || []) {
      const exists = await getKV(`assetmeta:${meta.id}`);
      if (exists) continue;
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
  try {
    await deleteNoteRemote(id);
    await setKV(`deleted:${id}`, { updatedAt: Date.now() });
  } catch {
    /* 离线时忽略 */
  }
}
