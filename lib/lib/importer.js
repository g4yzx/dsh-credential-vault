/**
 * 目录扫描器：把「一堆散落的凭据文件」读成金库条目。
 *
 * 只做形状识别，不做猜测性解密：json 按 key 取 host/user/password 一类字段，
 * csv 按表头取值，*.txt 当令牌，OpenSSH 私钥整篇当一个密文字段，Markdown 里的
 * 表格按「字段|值」或「一行一条」拆开。原文一个字都不改，也不移动文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SECRET_HDR = /密码|口令|令牌|密钥|私钥|secret|password|token|\bpat\b|\bkey\b/i;
const PRIVATE_KEY = /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----/;
const SKIP_SECTIONS = /腾讯云 CAM|爱快|云服务器 SSH|代码托管|SSH 密钥/;
const SKIP_ROWS = /^(爱快路由|云服务器)$/;
const looksSecretKey = (key) => /pass|pwd|secret|token|key|credential|auth/i.test(key);
const sha = (value) => crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function sectionOf(root, file) {
  const rel = path.relative(root, file).split(path.sep);
  const dir = rel.length > 1 ? rel.slice(0, -1).join(' / ') : '';
  return dir;
}

/** Markdown 表格 → [{title, headers, rows}] */
function parseMarkdownTables(text) {
  const sections = [];
  let current = { title: '总表', tables: [] };
  let table = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      sections.push(current);
      current = { title: heading[1].trim(), tables: [] };
      table = null;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      if (!table) {
        table = [];
        current.tables.push(table);
      }
      table.push(
        line
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim()),
      );
    } else if (table) {
      table = null;
    }
  }
  sections.push(current);
  return sections;
}

/**
 * 扫描一个目录，返回候选条目。
 * @param {string} root 目录绝对路径
 * @param {{source?: string}} options source 用于备注里的来源前缀
 */
export function scanFolder(root, options = {}) {
  const abs = path.resolve(root);
  if (!fs.existsSync(abs)) {
    const error = new Error(`目录不存在：${abs}`);
    error.code = 'BAD_PATH';
    throw error;
  }
  const files = walk(abs).sort();
  const entries = [];
  const clean = (value) => String(value ?? '').replace(/`/g, '').trim();
  const source = options.source ?? abs;
  const push = (item, checks = {}) => entries.push({ item, checks });

  for (const file of files) {
    const name = path.basename(file);
    const rel = path.relative(abs, file).replace(/\\/g, '/');
    const text = fs.readFileSync(file, 'utf8');
    const section = sectionOf(abs, file);
    /* 标题前缀与分组都只看文件自己的位置（父目录名），不看扫描根目录：
       扫 password 还是扫 password/RO2026，同一条会得到同一个标题，去重才有效 */
    const parentDir = path.basename(path.dirname(file));
    const prefix = parentDir || path.basename(abs);
    const folder = parentDir;

    /* OpenSSH 私钥：连同 .pub 一起收 */
    const keyMatch = text.match(PRIVATE_KEY);
    if (keyMatch) {
      const pubFile = `${file}.pub`;
      const pub = fs.existsSync(pubFile) ? fs.readFileSync(pubFile, 'utf8').trim() : '';
      push(
        {
          type: 'key',
          title: `SSH 私钥 ${name}`,
          username: '免密登录（无口令）',
          password: '',
          fields: [
            { key: '私钥', value: text, secret: true, kind: 'multiline' },
            { key: '公钥', value: pub, secret: false, kind: 'multiline' },
          ],
          folder,
          tags: ['导入', 'ssh', '私钥'],
          env: 'prod',
          notes: `来源：${rel}`,
        },
        { fields: { 私钥: sha(text) } },
      );
      continue;
    }

    if (/ssh_config|config$/i.test(name) && /^Host\s+/m.test(text)) {
      push({
        type: 'note',
        title: `SSH 配置 ${name}`,
        fields: [{ key: '配置', value: text, secret: false, kind: 'multiline' }],
        folder,
        tags: ['导入', 'ssh', 'config'],
        notes: `来源：${rel}`,
      });
      continue;
    }

    if (/\.json$/i.test(name)) {
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        continue;
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
      const get = (re) => Object.entries(data).find(([key]) => re.test(key))?.[1];
      const host = get(/^host$|^hostname$|^url$|^endpoint$/i);
      const username = get(/^user$|^username$|^account$|^login$/i);
      const password = get(/^pass(word)?$|^pwd$|^secret$/i);
      if (username === undefined && password === undefined) continue;
      const fields = Object.entries(data)
        .filter(([key]) => !/^host$|^hostname$|^url$|^endpoint$|^user$|^username$|^account$|^login$|^pass(word)?$|^pwd$|^secret$/i.test(key))
        .map(([key, value]) => ({ key, value: String(value ?? ''), secret: looksSecretKey(key), kind: String(value ?? '').length > 90 ? 'multiline' : 'text' }));
      const checks = {};
      if (password !== undefined) checks.password = sha(password);
      for (const field of fields) if (field.secret && field.value) checks[field.key] = sha(field.value);
      push(
        {
          type: /ssh/i.test(rel) || /:\d+$/.test(String(host ?? '')) ? 'server' : 'web',
          title: `${prefix} · ${name.replace(/\.json$/i, '')}`,
          url: String(host ?? ''),
          username: String(username ?? ''),
          password: String(password ?? ''),
          fields,
          folder,
          tags: ['导入', name.replace(/\.json$/i, '')],
          env: 'prod',
          notes: `来源：${rel}`,
        },
        checks,
      );
      continue;
    }

    if (/\.csv$/i.test(name)) {
      const rows = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
      if (rows.length < 2) continue;
      const header = rows[0].split(',').map((cell) => cell.trim());
      const find = (re) => header.findIndex((cell) => re.test(cell));
      const iUser = find(/^user(name)?$|^account$/i);
      const iPass = find(/^pass(word)?$|^pwd$/i);
      const extra = header
        .map((cell, index) => ({ cell, index }))
        .filter(({ index }) => index !== iUser && index !== iPass);
      for (const line of rows.slice(1)) {
        const cells = line.split(',');
        const title = cells[iUser] || `${name.replace(/\.csv$/i, '')} 第 ${entries.length + 1} 行`;
        const checks = {};
        const fields = [];
        for (const { cell, index } of extra) {
          const value = cells[index] ?? '';
          if (!value) continue;
          const secret = SECRET_HDR.test(cell);
          fields.push({ key: cell, value, secret });
          if (secret) checks[fieldHashKey(cell, checks)] = sha(value);
        }
        const password = iPass >= 0 ? cells[iPass] ?? '' : '';
        if (password) checks.password = sha(password);
        push(
          {
            type: 'api',
            title: `${prefix} · ${title}`,
            username: iUser >= 0 ? cells[iUser] : '',
            password,
            fields,
            folder,
            tags: ['导入', name.replace(/\.csv$/i, '')],
            env: 'prod',
            notes: `来源：${rel}`,
          },
          checks,
        );
      }
      continue;
    }

    if (/\.txt$/i.test(name) && text.trim().length < 400 && !/\s/.test(text.trim().slice(0, 60))) {
      const token = text.trim();
      push(
        {
          type: 'token',
          title: `${prefix} · ${name.replace(/\.txt$/i, '')}`,
          password: token,
          folder,
          tags: ['导入', 'token'],
          env: 'prod',
          notes: `来源：${rel}`,
        },
        { password: sha(token) },
      );
      continue;
    }

    if (/\.md$/i.test(name) && /^\s*\|/m.test(text)) {
      for (const section of parseMarkdownTables(text)) {
        if (!section.tables.length) continue;
        /* 这些章节已有结构化文件版本（csv/json/txt/私钥），总表里的同名表跳过 */
        if (SKIP_SECTIONS.test(section.title)) continue;
        for (const table of section.tables) {
          if (table.length < 2) continue;
          const headers = table[0].map(clean);
          const rows = table.slice(1).filter((row) => !row.every((cell) => /^:?-{2,}:?$/.test(cell)));
          /* 「项目 | 入口 | 内容」这类说明表按凭据导入只会添噪声，整表跳过 */
          if (!headers.some((header) => SECRET_HDR.test(header) || /账号|字段|项|名称|平台/.test(header))) continue;
          const pairTable = /^(字段|项|参数)$/.test(headers[0] ?? '') && /^值$/.test(headers[1] ?? '');
          if (pairTable) {
            const fields = [];
            const checks = { fields: {} };
            let username = '';
            let password = '';
            for (const row of rows) {
              const key = clean(row[0]);
              const value = clean(row[1]);
              if (!key) continue;
              if (/账号|用户名|user/i.test(key) && !username) username = value;
              if (/密码|口令/.test(key) && !password) password = value;
              const secret = SECRET_HDR.test(key);
              fields.push({ key, value, secret });
              if (secret && value) checks.fields[key] = sha(value);
            }
            if (password) checks.password = sha(password);
            push(
              {
                type: 'note',
                title: `${prefix} · ${section.title.replace(/^\d+\.\s*/, '')}`,
                username,
                password,
                fields,
                folder,
                tags: ['导入', '总表'],
                notes: `来源：${rel} 第「${section.title}」节`,
              },
              checks,
            );
            continue;
          }
          for (const row of rows) {
            const cells = row.map(clean);
            const title = cells[0];
            if (!title || SKIP_ROWS.test(title)) continue;
            const findCol = (re) => {
              const index = headers.findIndex((header) => re.test(header));
              return index > 0 ? cells[index] ?? '' : '';
            };
            const fields = [];
            const checks = { fields: {} };
            headers.forEach((header, index) => {
              if (index === 0) return;
              const value = cells[index] ?? '';
              if (!value) return;
              if (/^(账号|用户名|user)/i.test(header) || /^(密码|口令|令牌|token|\bpat\b)/i.test(header)) return;
              const secret = SECRET_HDR.test(header);
              fields.push({ key: header, value, secret });
              if (secret) checks.fields[header] = sha(value);
            });
            const password = findCol(/密码|口令|令牌|token|pat/i);
            if (password) checks.password = sha(password);
            push(
              {
                type: 'login',
                title,
                url: findCol(/地址|url|链接/i),
                username: findCol(/账号|用户名|user/i),
                password,
                fields,
                folder,
                tags: ['导入', '总表', section.title.replace(/^\d+\.\s*/, '')],
                notes: `来源：${rel} 第「${section.title}」节`,
              },
              checks,
            );
          }
        }
      }
    }
  }

  return { root: abs, source, entries };
}

/** 同名列撞车时给摘要键加序号，避免覆盖校验项 */
function fieldHashKey(cell, checks) {
  if (!(cell in checks)) return cell;
  let index = 2;
  while (`${cell}#${index}` in checks) index += 1;
  return `${cell}#${index}`;
}

/**
 * 把扫描结果写进金库：同名条目跳过，其余逐条保存。
 * @param {import('./store.js').VaultStore} store
 * @param {{entries: Array<{item: object, checks: object}>}} scanned
 */
export async function importEntries(store, scanned) {
  const existing = new Set(store.list().items.map((row) => row.title));
  const added = [];
  const skipped = [];
  for (const { item } of scanned.entries) {
    const title = item.title || '(未命名)';
    if (existing.has(title)) {
      skipped.push(title);
      continue;
    }
    const saved = await store.save(item);
    existing.add(title);
    added.push({ id: saved.id, title });
  }
  return { added, skipped };
}

/** 只给标题清单，绝不把机密送出去 */
export function describeScan(scanned) {
  return {
    root: scanned.root,
    count: scanned.entries.length,
    preview: scanned.entries.slice(0, 400).map(({ item }) => ({
      title: item.title,
      type: item.type,
      folder: item.folder,
      hasPassword: Boolean(item.password),
      fieldCount: item.fields?.length ?? 0,
    })),
  };
}

export { sha as digestOf };
