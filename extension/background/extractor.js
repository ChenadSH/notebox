/**
 * 网页正文提取（供 chrome.scripting.executeScript 调用）
 * 该函数必须完全自包含：不能引用模块作用域的任何变量
 */
export function extractArticleInPage() {
  const ABS = document.querySelectorAll('[rel="canonical"]');

  function absUrl(u) {
    if (!u) return '';
    try {
      return new URL(u, document.baseURI).href;
    } catch (e) {
      return '';
    }
  }
  function meta(selector) {
    const el = document.querySelector(selector);
    return el ? (el.getAttribute('content') || el.textContent || '').trim() : '';
  }
  function textOf(el) {
    return (el && el.textContent ? el.textContent : '').replace(/\s+/g, ' ').trim();
  }
  function linkDensity(el) {
    const total = textOf(el).length || 1;
    let linkLen = 0;
    el.querySelectorAll('a').forEach((a) => {
      linkLen += textOf(a).length;
    });
    return linkLen / total;
  }
  function score(el) {
    if (!el) return 0;
    const p = el.querySelectorAll('p, pre, blockquote, li').length;
    const len = textOf(el).length;
    let s = Math.sqrt(len) + p * 4;
    s *= 1 - Math.min(linkDensity(el), 0.9);
    if (el.tagName === 'ARTICLE') s *= 1.35;
    if (el.id === 'content' || el.className === 'content') s *= 1.1;
    return s;
  }

  const out = {
    title: '',
    url: location.href,
    siteName: '',
    author: '',
    publishedAt: '',
    cover: '',
    excerpt: '',
    text: '',
    images: [],
    selection: '',
    lang: document.documentElement.lang || '',
    wordCount: 0,
  };

  out.title =
    meta('meta[property="og:title"]') || textOf(document.querySelector('h1')) || document.title || '';
  out.siteName = meta('meta[property="og:site_name"]') || location.hostname.replace(/^www\./, '');
  out.author = meta('meta[name="author"]') || meta('meta[property="article:author"]');
  out.publishedAt = meta('meta[property="article:published_time"]') || meta('meta[name="date"]');
  out.cover = absUrl(meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]'));
  out.excerpt = meta('meta[name="description"]') || meta('meta[property="og:description"]');
  out.url = absUrl(ABS[0] && ABS[0].getAttribute('href')) || location.href;

  const sel = window.getSelection ? String(window.getSelection()) : '';
  out.selection = sel.trim();

  // 选择正文容器
  const candidates = Array.prototype.slice.call(
    document.querySelectorAll(
      'article, main, [role="main"], .article-content, .article-body, .post-content, .entry-content, .markdown-body, #article, #content, .content, .post, .content-body'
    )
  );
  let best = null;
  let bestScore = 0;
  candidates.forEach((el) => {
    const s = score(el);
    if (s > bestScore) {
      bestScore = s;
      best = el;
    }
  });
  if (!best || textOf(best).length < 200) {
    best = document.body || document.documentElement;
  }

  // 生成 Markdown 风格正文
  const blocks = [];
  const nodes = best.querySelectorAll('h1, h2, h3, h4, p, pre, blockquote, ul, ol, table, figure');
  let lastText = '';
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const tag = el.tagName.toLowerCase();
    if (el.closest('nav, footer, aside, .comment, .comments, .related, .share, .breadcrumb, .sidebar')) continue;
    let value = '';
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const t = textOf(el);
      if (t) value = '#'.repeat(Number(tag[1])) + ' ' + t;
    } else if (tag === 'p') {
      const t = textOf(el);
      if (t && t.length > 1) value = t;
    } else if (tag === 'pre') {
      const t = el.textContent.replace(/^\n+|\n+$/g, '');
      if (t) value = '```\n' + t + '\n```';
    } else if (tag === 'blockquote') {
      const t = textOf(el);
      if (t) value = t.split(/\n+/).map((x) => '> ' + x).join('\n');
    } else if (tag === 'ul' || tag === 'ol') {
      const items = Array.prototype.slice.call(el.querySelectorAll(':scope > li'));
      if (items.length) {
        value = items
          .map((li, idx) => {
            const t = textOf(li);
            if (!t) return '';
            return tag === 'ol' ? (idx + 1) + '. ' + t : '- ' + t;
          })
          .filter(Boolean)
          .join('\n');
      }
    } else if (tag === 'table') {
      const rows = Array.prototype.slice.call(el.querySelectorAll('tr'));
      if (rows.length) {
        value = rows
          .map((r) =>
            Array.prototype.slice
              .call(r.querySelectorAll('th,td'))
              .map((c) => textOf(c).replace(/\|/g, '\\|'))
              .join(' | ')
          )
          .join('\n');
      }
    } else if (tag === 'figure') {
      const img = el.querySelector('img');
      if (img) {
        const src = absUrl(img.getAttribute('data-src') || img.getAttribute('src'));
        if (src && !src.startsWith('data:')) {
          value = '![' + (img.getAttribute('alt') || '') + '](' + src + ')';
          out.images.push({ url: src, alt: img.getAttribute('alt') || '' });
        }
      }
    }
    if (value && value !== lastText) {
      blocks.push(value);
      lastText = value;
    }
  }

  if (!blocks.length) {
    const body = textOf(best);
    if (body) blocks.push(body);
  }

  out.text = blocks.join('\n\n');
  out.wordCount = out.text.replace(/\s+/g, '').length;

  // 正文图片补充
  if (out.images.length < 30) {
    const imgs = best.querySelectorAll('img');
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      const w = Number(img.getAttribute('width') || img.naturalWidth || 0);
      const h = Number(img.getAttribute('height') || img.naturalHeight || 0);
      if (w && h && (w < 120 || h < 120)) continue;
      const src = absUrl(img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('src'));
      if (!src || src.startsWith('data:')) continue;
      if (/logo|avatar|icon|sprite|banner|ad[_-]/i.test(src)) continue;
      if (!out.images.some((x) => x.url === src)) {
        out.images.push({ url: src, alt: img.getAttribute('alt') || '' });
      }
    }
  }

  return out;
}
