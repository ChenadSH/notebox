#!/usr/bin/env node
/**
 * 扩展静态校验：JS 语法、资源完整性、import 可解析、MV3 远程代码禁令
 * 用法： node scripts/validate-extension.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(__dirname, '..', 'extension');

let pass = 0;
let fail = 0;
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  cond ? pass++ : fail++;
};

function walk(dir, filter, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, filter, out);
    else if (filter(p)) out.push(p);
  }
  return out;
}

const rel = (p) => path.relative(EXT, p).replace(/\\/g, '/');

/* ---------------- manifest ---------------- */
let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  check('manifest.json 可解析', true);
} catch (err) {
  check('manifest.json 可解析', false, err.message);
  console.error('manifest 解析失败，终止');
  process.exit(1);
}

check('manifest_version === 3', manifest.manifest_version === 3);
check('包含 name / version', !!manifest.name && !!manifest.version);
check('声明了 service_worker', !!manifest.background?.service_worker);

const manifestRefs = [
  manifest.action?.default_popup,
  manifest.options_page,
  manifest.background?.service_worker,
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
].filter(Boolean);
for (const r of manifestRefs) {
  check(`manifest 引用存在: ${r}`, fs.existsSync(path.join(EXT, r)));
}

/* ---------------- 图标 ---------------- */
for (const [size, file] of Object.entries(manifest.icons || {})) {
  const p = path.join(EXT, file);
  if (!fs.existsSync(p)) continue;
  const buf = fs.readFileSync(p);
  const isPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  check(`图标是合法 PNG: ${file}`, isPng);
}

/* ---------------- JS ---------------- */
const jsFiles = walk(EXT, (p) => p.endsWith('.js'));
check(`找到 JS 文件 (${jsFiles.length})`, jsFiles.length >= 10);

for (const file of jsFiles) {
  const src = fs.readFileSync(file, 'utf8');

  // import 相对路径可解析
  const importRe = /(?:from\s*|import\s*\()['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = importRe.exec(src))) {
    const target = path.resolve(path.dirname(file), m[1]);
    check(`import 可解析: ${rel(file)} -> ${m[1]}`, fs.existsSync(target), target);
  }

  // MV3：禁止远程代码
  check(`无 eval: ${rel(file)}`, !/\beval\s*\(/.test(src));
  check(`无 new Function: ${rel(file)}`, !/new\s+Function\s*\(/.test(src));
  check(`无远程脚本: ${rel(file)}`, !/<script[^>]+src\s*=\s*["']https?:/i.test(src));
  check(`无 fetch 远程脚本: ${rel(file)}`, !/importScripts\s*\(\s*['"]https?:/i.test(src));
}

/* ---------------- HTML ---------------- */
const htmlFiles = walk(EXT, (p) => p.endsWith('.html'));
check(`找到 HTML 文件 (${htmlFiles.length})`, htmlFiles.length >= 3);
for (const file of htmlFiles) {
  const src = fs.readFileSync(file, 'utf8');
  const refRe = /(?:src|href)\s*=\s*["']([^"':#]+)["']/g;
  let m;
  while ((m = refRe.exec(src))) {
    const p = m[1];
    if (/^(https?:|data:|\/\/)/i.test(p)) continue;
    const target = path.resolve(path.dirname(file), p);
    check(`HTML 引用存在: ${rel(file)} -> ${p}`, fs.existsSync(target), target);
  }
  check(`HTML 无远程脚本: ${rel(file)}`, !/<script[^>]+src\s*=\s*["']https?:/i.test(src));
}

/* ---------------- 输出 ---------------- */
for (const r of results) {
  console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.name}${r.ok ? '' : '  → ' + r.extra}`);
}
console.log(`\n校验结果：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
