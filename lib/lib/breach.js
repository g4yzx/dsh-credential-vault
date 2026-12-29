/* 泄露密码比对。
 *
 * 隐私铁律：**明文密码与完整哈希都不出本机，也不写进日志或审计**。
 * 在线源走 k-匿名范围查询：只把 SHA-1 的前 5 位十六进制发出去，
 * 服务端返回该前缀下的全部后缀与出现次数，本机再比对后缀。
 * 这样服务端学不到完整哈希，更学不到密码。
 *
 * 本地源支持「社工库」常见的几种落盘格式（每行一条）：
 *   40 位十六进制      → 视为 SHA-1 哈希
 *   5 位十六进制       → 视为哈希前缀（命中即算泄露）
 *   其它文本           → 视为明文密码，比对时现场哈希
 * 也支持第 2 列带次数（`hash:12` / `hash,12` / `hash\t12`）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

export const RANGE_HOST = 'api.pwnedpasswords.com';
const RANGE_TIMEOUT = 8000;
const RANGE_CACHE_MS = 10 * 60 * 1000;

/** 大写十六进制 SHA-1；这里的密码只用于求摘要，不外传。 */
export function sha1Hex(value) {
  return crypto.createHash('sha1').update(String(value ?? ''), 'utf8').digest('hex').toUpperCase();
}

export function splitHash(hash) {
  return { prefix: hash.slice(0, 5), suffix: hash.slice(5) };
}

function parseProxy(proxy) {
  const text = String(proxy || '').trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`);
    return {
      host: url.hostname,
      port: Number(url.port) || 8080,
      auth: url.username ? `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}` : '',
    };
  } catch {
    return null;
  }
}

/* 可选支持 HTTPS_PROXY：本机挂了 Clash 之类时走 CONNECT 隧道，否则直连。
 * 只为了「能连通」，不改变任何数据面的隐私约定。 */
function agentFor(proxy, host) {
  const target = parseProxy(proxy);
  if (!target) return undefined;
  return {
    agent: false,
    createConnection: (_options, callback) => {
      const raw = net.connect(target.port, target.host);
      const fail = (error) => {
        raw.destroy();
        callback(error);
      };
      raw.once('error', fail);
      raw.once('connect', () => {
        const auth = target.auth ? `Proxy-Authorization: Basic ${Buffer.from(target.auth).toString('base64')}\r\n` : '';
        raw.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n${auth}\r\n`);
      });
      raw.once('data', (chunk) => {
        if (!/^HTTP\/1\.[01] 200/.test(String(chunk))) {
          fail(new Error('proxy CONNECT rejected'));
          return;
        }
        raw.removeListener('error', fail);
        raw.removeAllListeners('data');
        callback(null, tls.connect({ socket: raw, servername: host }));
      });
    },
  };
}

function request(path, { timeoutMs = RANGE_TIMEOUT, proxy = '' } = {}) {
  return new Promise((resolve, reject) => {
    const tunnel = agentFor(proxy, RANGE_HOST);
    const options = {
      host: RANGE_HOST,
      port: 443,
      path,
      method: 'GET',
      headers: {
        'Add-Padding': 'true',
        'User-Agent': 'dsh-credential-vault',
        Accept: 'text/plain',
      },
    };
    if (tunnel) options.createConnection = tunnel.createConnection;
    const req = https.request(options, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`泄露库接口返回 ${res.statusCode}`));
        return;
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => resolve(data));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('泄露库接口超时')));
    req.on('error', reject);
    req.end();
  });
}

const rangeCache = new Map();

/** 查一个前缀，返回 Map<suffix, count>。只发 5 位前缀。 */
export async function fetchRange(prefix, options = {}) {
  const key = String(prefix || '').toUpperCase();
  const hit = rangeCache.get(key);
  if (hit && Date.now() - hit.at < RANGE_CACHE_MS) return hit.map;
  const body = await request(`/range/${key}`, options);
  const map = new Map();
  for (const line of body.split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    const [suffix, count] = text.split(':');
    if (!suffix) continue;
    map.set(suffix.trim().toUpperCase(), Number(count) || 1);
  }
  rangeCache.set(key, { at: Date.now(), map });
  return map;
}

export function clearRangeCache() {
  rangeCache.clear();
}

const HASH40 = /^[0-9a-fA-F]{40}$/;
const HASH5 = /^[0-9a-fA-F]{5}$/;

/**
 * 解析一行。
 * 优先按「整行就是一个哈希」判断——明文密码里可能有冒号，不能见到 ':' 就切。
 * 只有冒号左边本身是 40 位或 5 位十六进制时，才把它当成 pwned 的 `hash:count` 格式。
 */
export function parseCorpusLine(raw, hashes, plains) {
  const line = String(raw || '').trim();
  if (!line || line.startsWith('#')) return false;
  if (HASH40.test(line)) {
    hashes.add(line.toUpperCase());
    return true;
  }
  if (HASH5.test(line)) {
    hashes.add(`${line.toUpperCase()}*`);
    return true;
  }
  const colon = line.indexOf(':');
  if (colon > 0) {
    const head = line.slice(0, colon).trim();
    if (HASH40.test(head)) {
      hashes.add(head.toUpperCase());
      return true;
    }
    if (HASH5.test(head)) {
      hashes.add(`${head.toUpperCase()}*`);
      return true;
    }
  }
  /* 其它分隔符（逗号 / 分号 / 制表 / 竖线）后面常跟次数或说明，取第一列 */
  const token = line.split(/[,;\t|]/)[0].trim();
  if (HASH40.test(token)) {
    hashes.add(token.toUpperCase());
    return true;
  }
  if (HASH5.test(token)) {
    hashes.add(`${token.toUpperCase()}*`);
    return true;
  }
  if (token.length >= 6) {
    plains.add(token);
    return true;
  }
  return false;
}

/** 读本地泄露库文件。大文件按行流式读，避免一次读进内存。 */
export async function loadCorpus(filePath) {
  const path = String(filePath || '').trim();
  if (!path) throw Object.assign(new Error('请先在「设置」里指定本地泄露库文件'), { code: 'BAD_INPUT' });
  let handle;
  try {
    handle = await fs.open(path, 'r');
  } catch {
    throw Object.assign(new Error(`找不到这个泄露库文件：${path}`), { code: 'NOT_FOUND' });
  }
  const hashes = new Set();
  const plains = new Set();
  let lines = 0;
  try {
    const stream = handle.createReadStream({ encoding: 'utf8' });
    let rest = '';
    for await (const chunk of stream) {
      const text = rest + chunk;
      const parts = text.split(/\r?\n/);
      rest = parts.pop() ?? '';
      for (const part of parts) {
        const line = part.trim();
        if (!line || line.startsWith('#')) continue;
        lines += 1;
        parseCorpusLine(line, hashes, plains);
      }
    }
    const tail = rest.trim();
    if (tail && !tail.startsWith('#')) {
      lines += 1;
      parseCorpusLine(tail, hashes, plains);
    }
  } finally {
    await handle.close().catch(() => {});
  }
  return { file: path, hashes, plains, lines, entries: hashes.size + plains.size };
}

/** 在本地库里查一条密码，命中返回 true。 */
export function corpusHit(password, corpus) {
  if (!corpus) return false;
  const hash = sha1Hex(password);
  if (corpus.hashes.has(hash)) return true;
  if (corpus.hashes.has(`${hash.slice(0, 5)}*`)) return true;
  return corpus.plains.has(String(password ?? ''));
}

/** 逐条查在线源；同一前缀只发一次请求。 */
export async function onlineScan(entries, options = {}) {
  const results = new Map();
  const errors = [];
  const byPrefix = new Map();
  for (const entry of entries) {
    const { prefix, suffix } = splitHash(entry.hash);
    const list = byPrefix.get(prefix) ?? [];
    list.push({ ...entry, suffix });
    byPrefix.set(prefix, list);
  }
  for (const [prefix, list] of byPrefix) {
    let map;
    try {
      map = await fetchRange(prefix, options);
    } catch (error) {
      errors.push(error.message || String(error));
      continue;
    }
    for (const entry of list) {
      const count = map.get(entry.suffix) ?? 0;
      results.set(entry.hash, count);
    }
  }
  return { results, errors };
}
