/** 轻量 Markdown 渲染与「笔记 ↔ Markdown」转换 */

import { escapeHtml } from './util.js';

/**
 * 渲染 Markdown 为 HTML
 * @param {string} md
 * @param {(id:string)=>string} [resolveAsset] 把 asset:ID 解析为可访问 URL
 */
export function renderMarkdown(md, resolveAsset) {
  const src = String(md || '').replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  const out = [];
  let inCode = false;
  let codeBuf = [];
  let listType = null;

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  const inline = (text) => {
    let s = escapeHtml(text);
    // 图片 ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (m, alt, url, title) => {
      const src = url.startsWith('asset:') && resolveAsset ? resolveAsset(url.slice(6)) : url;
      return `<img src="${src}" alt="${alt}" loading="lazy"${title ? ` title="${title}"` : ''}>`;
    });
    // 链接 [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, txt, url) => {
      const safe = /^(https?:|mailto:|asset:|#)/i.test(url) ? url : '#';
      return `<a href="${safe}" target="_blank" rel="noreferrer noopener">${txt}</a>`;
    });
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/==([^=]+)==/g, '<mark>$1</mark>');
    return s;
  };

  for (let raw of lines) {
    const line = raw.replace(/\s+$/, '');

    if (/^```/.test(line)) {
      if (inCode) {
        out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        closeList();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(raw);
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      closeList();
      out.push('<hr>');
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      closeList();
      out.push(`<blockquote>${inline(quote[1])}</blockquote>`);
      continue;
    }

    const ul = /^[-*+]\s+(.*)$/.exec(line);
    if (ul) {
      if (listType !== 'ul') {
        closeList();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }

    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    if (ol) {
      if (listType !== 'ol') {
        closeList();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }

  if (inCode && codeBuf.length) {
    out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`);
  }
  closeList();
  return out.join('\n');
}

/** 把纯文本转换为 Markdown 段落（保留换行） */
export function textToMarkdown(text) {
  return String(text || '')
    .split(/\n{2,}/)
    .map((p) => p.replace(/\n/g, '  \n'))
    .join('\n\n')
    .trim();
}

/**
 * 笔记导出为 Markdown 文本
 * @param {object} note
 * @param {(assetId:string)=>string} [assetUrl] 图片相对路径生成器
 */
export function noteToMarkdown(note, assetUrl) {
  const lines = [];
  lines.push(`# ${note.title || '无标题笔记'}`);
  lines.push('');
  const meta = [];
  if (note.url) meta.push(`来源: <${note.url}>`);
  if (note.folder) meta.push(`分类: ${note.folder}`);
  if (note.tags && note.tags.length) meta.push(`标签: ${note.tags.join(', ')}`);
  meta.push(`创建: ${new Date(note.createdAt || Date.now()).toLocaleString()}`);
  meta.push(`更新: ${new Date(note.updatedAt || Date.now()).toLocaleString()}`);
  lines.push(`> ${meta.join('  \n> ')}`);
  lines.push('');
  if (note.content) {
    lines.push(note.content);
    lines.push('');
  }
  if (note.assets && note.assets.length) {
    lines.push('## 附件');
    lines.push('');
    for (const a of note.assets) {
      const path = assetUrl ? assetUrl(a) : `assets/${a.id}-${a.name}`;
      lines.push(`![${a.name}](${path})`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * 从 Markdown 文本解析回笔记（导入用）
 * @param {string} md
 * @param {object} opts
 */
export function markdownToNote(md, opts = {}) {
  const text = String(md || '').replace(/\r\n/g, '\n');
  const notes = [];
  const chunks = text.split(/^#\s+/m).filter((c) => c.trim());

  if (!chunks.length) {
    return [makeNoteFromBody(text, opts)];
  }

  for (const chunk of chunks) {
    const nl = chunk.indexOf('\n');
    const title = (nl === -1 ? chunk : chunk.slice(0, nl)).trim();
    const body = nl === -1 ? '' : chunk.slice(nl + 1);
    notes.push(makeNoteFromBody(body, opts, title));
  }
  return notes;
}

function makeNoteFromBody(body, opts = {}, titleFromHeading = '') {
  let content = body;
  const meta = {};
  // 形如：
  // > 来源: https://example.com
  // > 分类: 设计
  // > 标签: a, b
  const tagMatch = /^\s*>\s*([\s\S]*?)(?=\n\s*\n|$)/.exec(body);
  if (tagMatch) {
    for (const raw of tagMatch[1].split('\n')) {
      const line = raw.replace(/^\s*>\s?/, '').trim();
      const m = /^([^:：]+)[:：]\s*(.*)$/.exec(line);
      if (m) meta[m[1].trim()] = m[2].trim();
    }
    content = body.slice(tagMatch[0].length).replace(/^\s*\n/, '');
  }

  const title =
    titleFromHeading ||
    meta['标题'] ||
    meta['title'] ||
    opts.defaultTitle ||
    content.replace(/[#>*`\[\]]/g, '').trim().slice(0, 30) ||
    '导入笔记';

  const tags = []
    .concat(meta['标签'] ? meta['标签'].split(/[,，\s]+/) : [])
    .concat(opts.tags || [])
    .map((t) => t.trim())
    .filter(Boolean);

  const urlMatch = /https?:\/\/[^\s<)]+/.exec(content);

  return {
    id: opts.id,
    type: opts.type || (urlMatch ? 'article' : 'text'),
    title,
    content: content.trim(),
    url: meta['来源'] ? meta['来源'].replace(/[<>]/g, '') : opts.url || (urlMatch ? urlMatch[0] : ''),
    folder: meta['分类'] || opts.folder || '',
    tags: [...new Set(tags)],
    starred: !!opts.starred,
    coverAssetId: opts.coverAssetId || '',
    assets: opts.assets || [],
    createdAt: opts.createdAt || Date.now(),
    updatedAt: opts.updatedAt || Date.now(),
  };
}
