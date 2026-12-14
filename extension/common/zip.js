/**
 * 极简 ZIP 读写（不依赖任何第三方库）
 * - 写入使用 STORE（不压缩）模式，图片本身已压缩，体积损失可忽略
 * - 读取同时支持 STORE 与 DEFLATE（通过浏览器内置 DecompressionStream）
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function toBytes(data) {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new Error('不支持的数据类型');
}

class ByteWriter {
  constructor() {
    this.chunks = [];
    this.length = 0;
  }
  u16(v) {
    this.chunks.push(new Uint8Array([v & 0xff, (v >>> 8) & 0xff]));
    this.length += 2;
  }
  u32(v) {
    this.chunks.push(
      new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff])
    );
    this.length += 4;
  }
  bytes(b) {
    this.chunks.push(b);
    this.length += b.length;
  }
  blob(type = 'application/zip') {
    return new Blob(this.chunks, { type });
  }
}

/**
 * 创建 zip
 * @param {Array<{path:string, data:string|Uint8Array|ArrayBuffer}>} entries
 * @returns {Blob}
 */
export function createZip(entries) {
  const encoder = new TextEncoder();
  const out = new ByteWriter();
  const central = [];

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path);
    const data = toBytes(entry.data);
    const crc = crc32(data);
    const offset = out.length;

    out.u32(0x04034b50);
    out.u16(20); // version needed
    out.u16(0x0800); // UTF-8 名称
    out.u16(0); // store
    out.u16(0); // mod time
    out.u16(0x21); // mod date (1996-01-01)
    out.u32(crc);
    out.u32(data.length);
    out.u32(data.length);
    out.u16(nameBytes.length);
    out.u16(0);
    out.bytes(nameBytes);
    out.bytes(data);

    central.push({ nameBytes, crc, size: data.length, offset });
  }

  const cdStart = out.length;
  for (const c of central) {
    out.u32(0x02014b50);
    out.u16(20); // version made by
    out.u16(20); // version needed
    out.u16(0x0800);
    out.u16(0);
    out.u16(0);
    out.u16(0x21);
    out.u32(c.crc);
    out.u32(c.size);
    out.u32(c.size);
    out.u16(c.nameBytes.length);
    out.u16(0);
    out.u16(0);
    out.u16(0);
    out.u16(0);
    out.u32(0);
    out.u32(c.offset);
    out.bytes(c.nameBytes);
  }
  const cdSize = out.length - cdStart;

  out.u32(0x06054b50);
  out.u16(0);
  out.u16(0);
  out.u16(central.length);
  out.u16(central.length);
  out.u32(cdSize);
  out.u32(cdStart);
  out.u16(0);

  return out.blob();
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压，请使用较新版本 Chrome');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 读取 zip
 * @param {Blob|ArrayBuffer|Uint8Array} input
 * @returns {Promise<Array<{path:string, data:Uint8Array}>>}
 */
export async function readZip(input) {
  const buf = input instanceof Blob ? new Uint8Array(await input.arrayBuffer()) : toBytes(input);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // 反向寻找 EOCD
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件');

  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = [];

  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(buf.subarray(offset + 46, offset + 46 + nameLen));

    // 本地头
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    let data = buf.subarray(dataStart, dataStart + compSize);
    if (method === 8) data = await inflateRaw(data);

    entries.push({ path: name, data });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
