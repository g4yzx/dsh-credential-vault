#!/usr/bin/env node
/**
 * `cv` —— 凭据管理的命令行入口。
 *
 * 面板能干的事这里基本都能干，但**不打印任何明文**：密码只能进剪贴板
 * （`cv copy`），要看就自己粘。TOTP 例外，它本身就是几十秒过期的数字。
 *
 * 用法：
 *   cv list [--q 关键词] [--folder 分组]
 *   cv show <条目>
 *   cv copy <条目> [--field password|账号字段名]
 *   cv otp <条目>
 *   cv add --title 名称 [--username x] [--password y] [--url z] [--folder 组]
 *   cv rm <条目>
 *   cv reminders
 *   cv vaults
 *   cv new <名字>
 *   cv switch <名字|root>
 *   cv export --pass 口令 [--trash]
 *   cv import --file 路径 --pass 口令 [--mode skip|update]
 *   cv share <条目> --pass 口令 [--days 7]
 *
 * 主密码库：加 `--pass 主密码`，或者设环境变量 CV_PASSPHRASE。
 */
import os from 'node:os';
import path from 'node:path';
import { VaultStore, resolveVaultRoot, vaultsDir, totp, maskUser } from './store.js';
import { writeClipboard } from './dpapi.js';

const argv = process.argv.slice(2);
const command = argv.shift() ?? 'help';

function flag(name, fallback = null) {
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) return true;
  return value;
}

function positional() {
  return argv.filter((value, index) => {
    if (value.startsWith('--')) return false;
    const prev = argv[index - 1];
    if (prev && prev.startsWith('--') && !['trash'].includes(prev.slice(2))) return false;
    return true;
  });
}

const say = (text = '') => process.stdout.write(`${text}\n`);
const pad = (text, width) => String(text ?? '').padEnd(width, ' ');

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function openStore() {
  const store = new VaultStore({
    root: resolveVaultRoot(),
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  });
  await store.init();
  if (store.state !== 'unlocked') {
    const pass = flag('pass') || process.env.CV_PASSPHRASE || '';
    if (store.kekMode === 'passphrase' && !pass) {
      fail('这个库用主密码保护：加 --pass 你的主密码，或设 CV_PASSPHRASE。');
    }
    try {
      await store.unlock(pass || undefined);
    } catch (error) {
      fail(`打不开：${error.message}`);
    }
  }
  return store;
}

function resolveOne(store, ref) {
  try {
    return store.resolveRef(ref);
  } catch (error) {
    fail(error.message);
  }
}

const commands = {
  async list() {
    const store = await openStore();
    const q = flag('q', '') || '';
    const folder = flag('folder', '') || '';
    const data = store.list({ q, folder: folder === '-' ? '' : folder });
    if (!data.items.length) {
      say('（没有匹配的条目）');
      return;
    }
    say(`${pad('名称', 30)} ${pad('账号', 26)} ${pad('分组', 12)} 更新`);
    for (const row of data.items) {
      say(`${pad(row.title.slice(0, 28), 30)} ${pad((row.usernameMasked || '—').slice(0, 24), 26)} ${pad(row.folder || '—', 12)} ${String(row.updatedAt || '').slice(0, 10)}`);
    }
    say('');
    say(`${data.items.length} 条 · 库 ${store.root} · 版本 ${data.rev}`);
  },

  async show() {
    const [ref] = positional();
    if (!ref) fail('要给一个条目名或 id。');
    const store = await openStore();
    const item = store.get(resolveOne(store, ref).id);
    say(`名称    ${item.title}`);
    if (item.url) say(`地址    ${item.url}`);
    if (item.username) say(`账号    ${item.username}`);
    say(`密码    ${item.password ? '（有，用 cv copy 取到剪贴板）' : '（没有）'}`);
    if (item.otp?.secret) say('动态码  （有，用 cv otp 算）');
    if (item.folder) say(`分组    ${item.folder}`);
    if (item.tags?.length) say(`标签    ${item.tags.join(' ')}`);
    for (const field of item.fields || []) {
      const shown = field.secret ? '（隐藏，用 cv copy --field 取）' : field.value;
      say(`字段    ${field.key}: ${String(shown).slice(0, 80)}`);
    }
    if (item.notes) say(`备注    ${item.notes.slice(0, 200)}`);
    say(`更新    ${item.updatedAt} · 用过 ${item.useCount} 次 · 会话 ${item.agentPolicy || 'allow'}`);
  },

  async copy() {
    const [ref] = positional();
    if (!ref) fail('要给一个条目名或 id。');
    const field = flag('field', 'password');
    const store = await openStore();
    const item = resolveOne(store, ref);
    const entry = store.get(item.id, { reveal: true });
    let value;
    if (field === 'password') value = entry.password;
    else if (field === 'otp') value = totp(entry.otp?.secret, entry.otp || {});
    else {
      const hit = (entry.fields || []).find((candidate) => candidate.key === field);
      value = hit?.value;
    }
    if (!value) fail(`「${entry.title}」没有 ${field} 这一项。`);
    await writeClipboard(String(value));
    say(`已把 ${entry.title} 的 ${field} 放进剪贴板（${String(value).length} 位），${store.config.clipboardSeconds} 秒后请自己清一下。`);
  },

  async otp() {
    const [ref] = positional();
    if (!ref) fail('要给一个条目名或 id。');
    const store = await openStore();
    const item = resolveOne(store, ref);
    const entry = store.get(item.id, { reveal: true });
    if (!entry.otp?.secret) fail(`「${entry.title}」没有 TOTP。`);
    const code = totp(entry.otp.secret, entry.otp);
    const period = entry.otp.period || 30;
    const left = period - (Math.floor(Date.now() / 1000) % period);
    say(`${String(code).slice(0, 3)} ${String(code).slice(3)}  ·  还剩 ${left} 秒`);
  },

  async add() {
    const store = await openStore();
    const title = flag('title');
    if (!title) fail('至少要给 --title。');
    const saved = await store.save({
      type: flag('type', 'login'),
      title,
      url: flag('url', ''),
      username: flag('username', ''),
      password: flag('password', ''),
      folder: flag('folder', ''),
      notes: flag('notes', ''),
    });
    say(`已写入「${saved.title ?? title}」，库版本 ${saved.rev}。`);
  },

  async rm() {
    const [ref] = positional();
    if (!ref) fail('要给一个条目名或 id。');
    const store = await openStore();
    const item = resolveOne(store, ref);
    await store.remove(item.id);
    say(`「${item.title}」已进回收站（面板里能恢复）。`);
  },

  async reminders() {
    const store = await openStore();
    const { reminders } = store.list({});
    if (!reminders.length) {
      say('30 天内没有要到期的东西。');
      return;
    }
    for (const entry of reminders) {
      say(`${entry.bucket === 'overdue' ? '已过期' : '快到了'}  ${entry.days < 0 ? `${-entry.days} 天前` : `${entry.days} 天后`}  ${entry.title}`);
    }
  },

  async vaults() {
    const store = await openStore();
    const data = await store.listVaults();
    for (const row of data.vaults) {
      say(`${row.current ? '●' : ' '} ${pad(row.name, 20)} ${pad(`${(row.bytes / 1024).toFixed(1)} KB`, 10)} ${row.root}`);
    }
    say('');
    say(`具名库都放在 ${vaultsDir()}`);
  },

  async new() {
    const [name] = positional();
    if (!name) fail('要给新库一个名字。');
    const store = await openStore();
    const result = await store.createVault(name);
    say(`建好了并切过去：${result.root}`);
  },

  async switch() {
    const [target] = positional();
    if (!target) fail('要给库名或目录。');
    const store = await openStore();
    const data = await store.listVaults();
    const hit = data.vaults.find((row) => row.name === target || row.root === target);
    if (!hit) fail(`没有叫「${target}」的库。先 cv vaults 看看有哪些。`);
    const result = await store.switchTo(hit.root);
    say(result.changed ? `已切到 ${result.root}` : '本来就在这个库上。');
  },

  async export() {
    const pass = flag('pass');
    if (!pass) fail('导出必须给 --pass（至少 10 位），这份文件就靠它保护。');
    const store = await openStore();
    const result = await store.exportBundle(pass, { includeTrash: Boolean(flag('trash', false)) });
    say(`已导出 ${result.count ?? ''} 条到 ${result.path ?? result.file}`);
  },

  async import() {
    const file = flag('file');
    const pass = flag('pass');
    if (!file || !pass) fail('要 --file 和 --pass。');
    const store = await openStore();
    const result = await store.importBundle(path.resolve(file), pass, { mode: flag('mode', 'skip') });
    say(`导入完成：新增 ${result.added}，更新 ${result.updated}，跳过 ${result.skipped}`);
  },

  async share() {
    const [ref] = positional();
    const pass = flag('pass');
    if (!ref) fail('要给一个条目名或 id。');
    if (!pass) fail('分享必须给 --pass（至少 10 位）。');
    const store = await openStore();
    const item = resolveOne(store, ref);
    const result = await store.exportSingle(item.id, pass, {
      expiresInDays: Number(flag('days', 7)),
      note: flag('note', ''),
    });
    say(`已生成 ${result.file}`);
    say(`${result.expiresAt} 到期。口径令走另一条路告诉对方，别跟文件一起发。`);
  },

  async help() {
    say(`cv —— 凭据管理的命令行版

  cv list [--q 词] [--folder 组]     列出条目（账号打码）
  cv show <条目>                     看一条（密码不显示）
  cv copy <条目> [--field x]         把密码/某字段放进剪贴板
  cv otp <条目>                      算当前动态码
  cv add --title x [--username u] [--password p] [--url u] [--folder f]
  cv rm <条目>                       进回收站
  cv reminders                       30 天内到期的
  cv vaults                          列所有库
  cv new <名字>                      新建一个库并切过去
  cv switch <名字>                   切库
  cv export --pass 口令 [--trash]    导出整库
  cv import --file 路径 --pass 口令  导入
  cv share <条目> --pass 口令 [--days 7]

主密码库：加 --pass 主密码 或设 CV_PASSPHRASE。
密码永远不打印，只进剪贴板。`);
  },
};

const run = commands[command] ?? commands.help;
try {
  await run();
} catch (error) {
  fail(error?.message ?? String(error));
}
