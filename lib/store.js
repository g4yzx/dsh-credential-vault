/**
 * Vault storage: one AES-256-GCM envelope on disk, an in-memory model, an
 * optimistic `rev` counter, atomic replacement, and rotating backups.
 *
 * Everything secret lives only in this object's memory while unlocked: the
 * 32-byte key, the decrypted model, and nothing else. `lock()` drops both.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { seal, unseal, newKey, envelopeMode } from './crypto.js';
import { protectKey, unprotectKey } from './dpapi.js';
import { normalizeCustomType, typeCatalog, canonicalTypeId, describeTypes, findType, normalizeKind } from './types.js';
import { sha1Hex, onlineScan, loadCorpus, corpusHit } from './breach.js';

const COMMON = new Set([
  '123456', '12345678', '123456789', 'password', 'qwerty', '111111', 'abc123',
  'letmein', 'admin', 'iloveyou', '123123', '000000', '1q2w3e4r', 'qwerty123',
]);

/** 指针文件：记住主人上次选的是哪个库。 */
export function pointerFile() {
  const home = process.env.USERPROFILE || os.homedir();
  return path.join(home, '.dsh', 'credential-vault-active.json');
}

/**
 * 主库位置：环境变量没设就是 Documents/password。
 * 设了环境变量（截图 / 测试用的隔离实例）就当它才是主库，
 * 这样建具名库、列库都不会越界去碰真身。
 */
export function mainVaultRoot() {
  if (process.env.DSH_CREDENTIAL_VAULT_ROOT) return process.env.DSH_CREDENTIAL_VAULT_ROOT;
  const home = process.env.USERPROFILE || os.homedir();
  return path.join(home, 'Documents', 'password');
}

/** 具名库都放在这里（主库仍然是 Documents/password）。 */
export function vaultsDir() {
  if (process.env.DSH_CREDENTIAL_VAULT_ROOT) return `${process.env.DSH_CREDENTIAL_VAULT_ROOT}.vaults`;
  const home = process.env.USERPROFILE || os.homedir();
  return path.join(home, 'Documents', 'password.vaults');
}

export function resolveVaultRoot() {
  if (process.env.DSH_CREDENTIAL_VAULT_ROOT) return process.env.DSH_CREDENTIAL_VAULT_ROOT;
  const home = process.env.USERPROFILE || os.homedir();
  const fallback = path.join(home, 'Documents', 'password');
  /* 多库：指针文件里记着当前用哪个。读不到/坏掉就回到主库，绝不因此打不开。 */
  try {
    const raw = fsSync.readFileSync(pointerFile(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.root === 'string' && path.isAbsolute(parsed.root)) return parsed.root;
  } catch {
    /* 没有指针就是第一次用 */
  }
  return fallback;
}


const DEFAULT_CONFIG = {
  /* config 文件自己的版本：2 = 默认不自动锁定（1 时代默认空闲 10 分钟就锁） */
  schema: 2,
  /* 0 = 解锁过一次就一直开着，不会自己锁回去。
   * 以前默认 10 分钟，任务跑到一半库自己锁上，工具全部抛 VAULT_LOCKED，
   * 主人得回来点一次解锁才能继续 —— 所以默认改成「不自动锁」，
   * 想让它自己锁就在设置里填分钟数。 */
  autoLockMinutes: 0,
  backupKeep: 20,
  revealSeconds: 20,
  clipboardSeconds: 30,
  /* 库的保护方式：dpapi = 本机 DPAPI 免输密码；passphrase = 每次解锁输一遍主密码。
   * 真正以 vault.enc 的头部 mode 为准，这个值只是给面板看的提示。 */
  kekMode: 'dpapi',
  /* 泄露比对。默认关：这是唯一会把数据发到本机之外的动作，必须主人自己打开。
   * 打开后也只发 SHA-1 的前 5 位（k-匿名），明文与完整哈希都不外传。 */
  breachOnline: false,
  /* 本地社工库文件（每行一条：40 位哈希 / 5 位前缀 / 明文）。 */
  breachCorpus: '',
  /* 代理：空 = 直连；例如 http://127.0.0.1:7897 */
  breachProxy: '',
  /* 会话放权（默认关）：打开后，AI 调 vault_guide / vault_save / vault_update
   * 并要求「自动生成随机密码」（autoPassword）时，金库直接生成并加密入库，
   * 不再逐次等主人点确认。明文密码始终不回给模型。普通写入仍要主人确认。 */
  agentDelegate: false,
};

/* schema 3：账号 / 密码也住进 items[].fields，和别的行一样能改名、换格式、排序、删除。
 * item.username / item.password 只是给会话工具和老调用方读的镜像，由行推导出来。
 * 读 1 / 2 不用迁移脚本：loadModel 时在内存里补一次，下次保存写出去就是 3。 */
const SCHEMA_VERSION = 3;

function emptyModel() {
  return {
    schema: SCHEMA_VERSION,
    vaultId: crypto.randomUUID(),
    rev: 0,
    updatedAt: new Date().toISOString(),
    items: [],
    trash: [],
    audit: [],
    /* 显式分组表：允许先建空分组，再往里放条目；条目自带的 folder 也会自动登记进来 */
    folders: [],
    /* 自定义类型模板（内置类型在 lib/types.js 里写死，不占库容量） */
    types: [],
  };
}

export function maskUser(value) {
  const text = String(value ?? '');
  if (text.length === 0) return '';
  const at = text.indexOf('@');
  if (at > 0) {
    const local = text.slice(0, at);
    const keep = local.slice(0, Math.min(2, local.length));
    return `${keep}***${text.slice(at)}`;
  }
  return `${text.slice(0, Math.min(2, text.length))}***`;
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input) {
  const clean = String(input ?? '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of clean) {
    value = (value << 5) | B32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totp(secret, { digits = 6, period = 30 } = {}) {
  const key = base32Decode(secret);
  if (key.length === 0) throw new Error('otp: empty secret');
  const counter = Math.floor(Date.now() / 1000 / period);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter % 2 ** 32, 4);
  const mac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  const code = String(binary % 10 ** digits).padStart(digits, '0');
  const remaining = period - (Math.floor(Date.now() / 1000) % period);
  return { code, remaining, period };
}

/** 随机密码里会用到的特殊符号；不少应用不接受这些字符，默认不会生成。 */
export const PASSWORD_SYMBOLS = '!@#$%^&*-_=+?';
/**
 * 生成随机密码。
 * charset：
 *  - 'alnum'（默认）：只含大小写字母 + 数字，兼容性最好，不会被应用提示「非法字符」；
 *  - 'symbols'：额外包含 !@#$%^&*-_=+? 这些符号（应用明确要求带特殊字符时才用）。
 * 为了兼容旧的调用方，也可以直接传 symbols: true/false；charset 优先于 symbols。
 */
export function generatePassword({ length = 20, upper = true, digits = true, symbols = false, charset } = {}) {
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const useSymbols = charset === 'symbols' || charset === 'full'
    ? true
    : (charset === 'alnum' || charset === 'letters-digits' ? false : symbols === true);
  const pool = [
    lower,
    upper ? 'ABCDEFGHJKLMNPQRSTUVWXYZ' : '',
    digits ? '23456789' : '',
    useSymbols ? PASSWORD_SYMBOLS : '',
  ].filter(Boolean);
  const alphabet = pool.join('');
  const size = Math.max(8, Math.min(128, Number(length) || 20));
  const chars = [];
  for (const group of pool) chars.push(group[crypto.randomInt(group.length)]);
  while (chars.length < size) chars.push(alphabet[crypto.randomInt(alphabet.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  const entropy = Math.round(size * Math.log2(alphabet.length));
  return { value: chars.join(''), entropyBits: entropy };
}

/** 模板里的「主行」：账号 / 密码。不存密码的类型（noSecret）没有主行。 */
function mainFieldDefs(typeId, customTypes) {
  const catalog = typeCatalog(Array.isArray(customTypes) ? customTypes : []);
  const type = findType(catalog, typeId);
  if (type.noSecret) return [];
  return [
    {
      key: 'username',
      label: String(type.usernameLabel ?? '').trim().slice(0, 60) || '账号',
      kind: 'text',
      secret: false,
      main: true,
    },
    {
      key: 'password',
      label: String(type.passwordLabel ?? '').trim().slice(0, 60) || '密码',
      kind: 'text',
      secret: true,
      main: true,
    },
  ];
}

/** 某个类型模板里有哪些行：key → {label, kind, secret, main}。自定义类型也在里面。 */
function templateFields(typeId, customTypes) {
  const catalog = typeCatalog(Array.isArray(customTypes) ? customTypes : []);
  const type = findType(catalog, typeId);
  const map = new Map();
  for (const def of mainFieldDefs(typeId, customTypes)) {
    map.set(def.key, { label: def.label, kind: def.kind, secret: def.secret, main: true });
  }
  for (const entry of type.extras || []) {
    if (!entry || !entry.key || map.has(entry.key)) continue;
    map.set(entry.key, {
      label: String(entry.label ?? entry.key).slice(0, 60),
      kind: normalizeKind(entry.kind ?? (entry.multiline ? 'multiline' : 'text')),
      secret: entry.secret === true,
    });
  }
  return map;
}

/** 归一一行：key 稳定，label / kind / origin 缺了就按模板补一次，之后这行归条目自己。 */
function normalizeField(field, template, index) {
  const key = String(field?.key ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) || `f${index + 1}`;
  const hit = template.get(key) || {};
  const kind = normalizeKind(field?.kind ?? hit.kind ?? 'text');
  const secret =
    kind === 'file'
      ? true
      : field?.secret !== undefined
        ? field.secret !== false
        : hit.secret !== undefined
          ? hit.secret === true
          : true;
  const out = {
    key,
    label: String(field?.label ?? hit.label ?? key).slice(0, 60) || key,
    value: String(field?.value ?? ''),
    secret,
    kind,
    /* main = 模板里的账号 / 密码行（也可以改名、删除）；type = 模板的附加行；custom = 主人自己加的 */
    origin: field?.origin === 'main' || field?.origin === 'type' || field?.origin === 'custom'
      ? field.origin
      : hit.main
        ? 'main'
        : hit.label
          ? 'type'
          : 'custom',
  };
  if (kind === 'file') {
    /* 文件型字段要留下大小与导入时间，否则面板说不清这是什么东西。
       value 里存的是文件内容的 base64，别清掉——materializeFile 还要靠它还原。 */
    out.bytes = Number(field?.bytes) > 0 ? Math.floor(Number(field.bytes)) : 0;
    out.importedAt = field?.importedAt ? String(field.importedAt) : null;
  }
  return out;
}

/** 模板 → 新建条目的初始行（只在新建那一刻播种，之后行归条目自己）。 */
function seedFields(typeId, customTypes) {
  return [...templateFields(typeId, customTypes).entries()].map(([key, def]) => ({
    key,
    label: def.label,
    value: '',
    secret: def.secret,
    kind: def.kind,
    origin: def.main ? 'main' : 'type',
  }));
}

/** 行 key 只允许字母数字下划线横线，重名时加 _2、_3。 */
function uniqueFieldKey(base, fields) {
  const clean = String(base ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || 'field';
  const taken = new Set((Array.isArray(fields) ? fields : []).map((entry) => entry && entry.key));
  if (!taken.has(clean)) return clean;
  let suffix = 2;
  while (taken.has(`${clean}_${suffix}`)) suffix += 1;
  return `${clean}_${suffix}`;
}

/** 某一行当前的值；没有这一行就当空串 */
function rowValue(fields, key) {
  const row = (Array.isArray(fields) ? fields : []).find((field) => field && field.key === key);
  return row && typeof row.value === 'string' ? row.value : '';
}

/**
 * 把一条凭据的所有行收齐。传了 fields 就只认 fields；
 * 列上的 username / password 只在对应行缺失时兜底成行（会话工具 vault_save、老版本导出包还按列传）。
 * 行存在时，列没有权限改它的值——否则删掉的行会被列悄悄复活。
 */
function collectFields(input, template) {
  const list = Array.isArray(input?.fields)
    ? input.fields
        .filter((field) => field && typeof field === 'object')
        .map((field, index) => normalizeField(field, template, index))
    : [];
  const front = [];
  for (const key of ['username', 'password']) {
    if (list.some((field) => field.key === key)) continue;
    const raw = key === 'username' ? input?.username : input?.password;
    if (raw === undefined || raw === null || String(raw) === '') continue;
    const hit = template.get(key) || {};
    front.push(normalizeField({
      key,
      label: hit.label ?? (key === 'username' ? '账号' : '密码'),
      value: key === 'username' ? String(raw).slice(0, 300) : String(raw),
      kind: hit.kind ?? 'text',
      secret: hit.secret !== undefined ? hit.secret === true : key === 'password',
      origin: 'main',
    }, template, 0));
  }
  return front.length ? [...front, ...list] : list;
}

/** 行是唯一真相：把列上的镜像同步过来，给会话工具与检索用 */
function syncMirrors(item) {
  item.username = rowValue(item.fields, 'username').slice(0, 300);
  item.password = rowValue(item.fields, 'password');
}

/** 按列改账号 / 密码（vault_update 走这里）：把值落到对应的行上，没有就补一行 */
function setRowValue(fields, key, value, template) {
  const map = template instanceof Map ? template : new Map();
  const list = Array.isArray(fields) ? fields.slice() : [];
  const at = list.findIndex((field) => field && field.key === key);
  if (at >= 0) {
    list[at] = { ...list[at], value: String(value) };
    return list;
  }
  const hit = map.get(key) || {};
  list.push(normalizeField({
    key,
    label: hit.label ?? (key === 'username' ? '账号' : '密码'),
    value: String(value),
    kind: hit.kind ?? 'text',
    secret: hit.secret !== undefined ? hit.secret === true : key === 'password',
    origin: 'main',
  }, map, list.length));
  return list;
}

/** schema 2 → 3：把列上的账号 / 密码搬进行（只改内存里的模型，下次保存才落盘） */
function promoteMainRows(item, template) {
  if (!Array.isArray(item.fields)) item.fields = [];
  const have = new Set(item.fields.map((field) => field && field.key));
  const main = [...template.entries()].filter(([, def]) => def && def.main);
  const plan = main.length
    ? main.map(([key, def]) => [key, def])
    : [['username', { label: '账号', secret: false }], ['password', { label: '密码', secret: true }]];
  const front = [];
  for (const [key, def] of plan) {
    if (have.has(key)) continue;
    const raw = key === 'username' ? item.username : item.password;
    /* 不带主行的类型（纯文本之类）只在列上真的有值时才建行，别硬塞空账号行 */
    if (!main.length && String(raw ?? '') === '') continue;
    front.push(normalizeField({
      key,
      label: def.label,
      value: String(raw ?? ''),
      kind: 'text',
      secret: def.secret === true,
      origin: 'main',
    }, template, 0));
  }
  if (front.length) item.fields = [...front, ...item.fields];
}

function normalizeItem(input, context = {}) {
  const template = context.template instanceof Map ? context.template : new Map();
  const now = new Date().toISOString();
  const fields = collectFields(input, template);
  const item = {
    id: typeof input.id === 'string' && input.id ? input.id : `itm_${crypto.randomBytes(4).toString('hex')}`,
    /* 老数据里的 web/server/api 这类别名归一到现在的类型 id，图标和表单才对得上 */
    type: canonicalTypeId(typeof input.type === 'string' && input.type ? input.type : 'login'),
    title: String(input.title ?? '').slice(0, 200),
    url: String(input.url ?? '').slice(0, 500),
    username: rowValue(fields, 'username').slice(0, 300),
    password: rowValue(fields, 'password'),
    fields,
    otp: input.otp && typeof input.otp === 'object' && input.otp.secret
      ? {
          secret: String(input.otp.secret).replace(/\s+/g, ''),
          digits: Number(input.otp.digits) || 6,
          period: Number(input.otp.period) || 30,
        }
      : null,
    folder: String(input.folder ?? '').slice(0, 120),
    tags: Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).slice(0, 40)).slice(0, 12) : [],
    env: ['prod', 'staging', 'dev', 'local'].includes(input.env) ? input.env : null,
    notes: String(input.notes ?? '').slice(0, 4000),
    favorite: input.favorite === true,
    expiresAt: input.expiresAt ? String(input.expiresAt) : null,
    agentPolicy: input.agentPolicy === 'deny' ? 'deny' : 'allow',
    createdAt: input.createdAt ?? now,
    updatedAt: now,
    lastUsedAt: input.lastUsedAt ?? null,
    useCount: Number(input.useCount) || 0,
    /* 单条版本号：两个窗口同时改同一条时，用它判断谁读到的是旧副本 */
    rev: Number(input.rev) > 0 ? Math.floor(Number(input.rev)) : 1,
  };
  return item;
}

export class VaultStore {
  constructor({ root, log }) {
    this.root = root;
    this.log = log ?? console;
    this.file = path.join(root, 'vault.enc');
    this.keyFile = path.join(root, 'kek.dpapi');
    this.configFile = path.join(root, 'config.json');
    this.exportDir = path.join(root, 'exports');
    this.backupDir = path.join(root, 'backups');
    this.config = { ...DEFAULT_CONFIG };
    this.state = 'locked';
    this.key = null;
    this.model = null;
    this.error = null;
    this.existed = false;
    /* 磁盘上的 rev（另一个进程写没写过，就看它变没变） */
    this.stampFile = path.join(root, 'vault.rev');
    this.diskRev = null;
    /* 库的保护方式：'dpapi' 本机免输密码；'passphrase' 每次解锁输主密码。
     * 真值以 vault.enc 头部 mode 为准，loadModel 时同步。 */
    this.kekMode = 'dpapi';
    this.passphrase = null;
    this.chain = Promise.resolve();
    this.lockedAt = null;
    this.lockReason = null;
    this.lastActivity = Date.now();
    this.idleTimer = null;
    /* 从库里还原到临时目录的文件：dir -> 删除定时器，锁库/退出时一并抹掉 */
    this.tempDirs = new Map();
  }

  /* ---------------------------------------------------------------- lifecycle */

  async init() {
    await fs.mkdir(this.root, { recursive: true });
    await fs.mkdir(this.backupDir, { recursive: true });
    await fs.mkdir(this.exportDir, { recursive: true });
    await this.loadConfig();
    this.kekMode = await this.detectKekMode();
    if (this.kekMode === 'passphrase') {
      /* 主密码库开机不自动解：没有口令就解不开，等主人在面板里输一遍 */
      this.state = 'locked';
      this.lockReason = 'needs-passphrase';
    } else {
      try {
        await this.unlock();
      } catch (error) {
        this.state = 'locked';
        this.error = error instanceof Error ? error.message : String(error);
        this.log?.warn?.(`credential-vault: unlock on boot failed: ${this.error}`);
      }
    }
    this.startIdleWatch();
  }

  /** 磁盘上这个库现在是哪种保护方式（没有文件就是新建库，按 dpapi 走）。 */
  async detectKekMode() {
    try {
      const raw = await fs.readFile(this.file);
      return envelopeMode(raw) ?? 'dpapi';
    } catch {
      return 'dpapi';
    }
  }

  /* Auto-lock: any read or write counts as activity; a silent vault locks
   * itself after `autoLockMinutes`, which also happens when the screen sleeps. */
  touch() {
    this.lastActivity = Date.now();
  }

  startIdleWatch() {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = setInterval(() => this.checkIdle(), 20_000);
    this.idleTimer.unref?.();
  }

  checkIdle() {
    if (this.state !== 'unlocked') return false;
    const minutes = Number(this.config.autoLockMinutes) || 0;
    if (minutes <= 0) return false;
    if (Date.now() - this.lastActivity < minutes * 60_000) return false;
    this.lock('idle');
    return true;
  }

  async loadConfig() {
    try {
      const raw = await fs.readFile(this.configFile, 'utf8');
      const parsed = JSON.parse(raw);
      this.config = { ...DEFAULT_CONFIG, ...parsed };
    } catch {
      this.config = { ...DEFAULT_CONFIG };
      await this.writeConfig();
      return;
    }
    /* schema 1 的老库：那时默认空闲 10 分钟就自动锁，任务会中途断掉。
     * 只在「还留着那个旧默认值」时迁到 0，主人自己改过的分钟数不动。 */
    if (!(Number(this.config.schema) >= 2)) {
      if (Number(this.config.autoLockMinutes) === 10) this.config.autoLockMinutes = 0;
      this.config.schema = 2;
      await this.writeConfig();
    }
  }

  async writeConfig() {
    const body = `${JSON.stringify(this.config, null, 2)}\n`;
    await fs.writeFile(this.configFile, body, 'utf8');
  }

  /**
   * 解锁。dpapi 模式不需要参数；passphrase 模式必须带主密码，
   * 密码不对当场拒绝（AES-GCM 解不开就是不对），不会等到写盘才炸。
   */
  async unlock(passphrase) {
    this.kekMode = await this.detectKekMode();
    if (this.kekMode === 'passphrase') {
      const pass = typeof passphrase === 'string' ? passphrase : '';
      if (!pass) {
        const error = new Error('该凭据库受主密码保护，请先在面板中输入主密码');
        error.code = 'PASSPHRASE_REQUIRED';
        throw error;
      }
      try {
        this.model = await this.loadModel({ pass });
      } catch (error) {
        const failed = new Error('主密码不正确，无法解开该凭据库');
        failed.code = 'BAD_PASSPHRASE';
        throw failed;
      }
      if (this.key) this.key.fill(0);
      this.key = null;
      this.passphrase = pass;
    } else {
      this.key = await this.loadKey();
      this.model = await this.loadModel({ key: this.key });
      this.passphrase = null;
    }
    this.state = 'unlocked';
    this.error = null;
    this.lockedAt = null;
    this.lockReason = null;
    this.touch();
  }

  lock(reason = 'manual') {
    if (this.key) this.key.fill(0);
    this.key = null;
    /* 字符串抹不掉，只能丢引用；主密码本来也不该长期留在内存里 */
    this.passphrase = null;
    this.model = null;
    this.state = 'locked';
    this.lockedAt = new Date().toISOString();
    this.lockReason = reason;
    /* 趁还知道路径，把导出的临时文件抹了 */
    this.clearTempFiles().catch(() => {});
    try {
      this.onLock?.(reason);
    } catch {
      /* a listener failure must never keep the vault unlocked */
    }
  }

  /**
   * 硬锁：锁上之后，**连同这台电脑上的其他程序**也读不到。
   *
   * 为什么本机密钥模式（dpapi）光 lock() 不够：kek.dpapi 还在盘上，
   * 同一个 Windows 账户下的任何进程都能调 DPAPI 把它解开 —— 也就是说
   * 「锁定」只清掉了本进程内存里的明文，换个进程照样能读。
   *
   * 所以硬锁先整库重封成主密码模式（磁盘上不再有任何能自动解开的密钥，
   * 只剩必须用主密码才能解的信封），再清内存。之后重启 dsh、开 cv 命令行、
   * 写个脚本直连 vault.enc，都得先交出主密码。
   */
  async lockHard(passphrase) {
    const model = this.requireUnlocked();
    const rev = model.rev;
    if (this.kekMode !== 'passphrase') {
      const pass = String(passphrase ?? '');
      if (pass.length < 10) {
        const error = new Error('主密码不得少于 10 位；设置后仅能凭该主密码解锁');
        error.code = 'WEAK_PASSPHRASE';
        throw error;
      }
      await this.setKekMode('passphrase', pass);
    }
    this.lock('manual');
    return { kekMode: this.kekMode, rev };
  }

  async loadKey() {
    try {
      const blob = await fs.readFile(this.keyFile);
      return await unprotectKey(blob);
    } catch (error) {
      const missing = error && error.code === 'ENOENT';
      if (!missing) throw error;
      const key = newKey();
      const protectedBlob = await protectKey(key);
      await fs.writeFile(this.keyFile, protectedBlob, { mode: 0o600 });
      return key;
    }
  }

  /**
   * 换保护方式：整库重封一次。
   * - `passphrase`：以后每次解锁都要输主密码；顺手删掉 kek.dpapi，文件被拷走也解不开。
   * - `dpapi`：回到本机免输密码，新生成一把随机 KEK 用 DPAPI 包起来。
   * 失败就整体回滚，不让库停在「半新半旧」的状态。
   */
  async setKekMode(mode, passphrase) {
    const model = this.requireUnlocked();
    if (mode !== 'passphrase' && mode !== 'dpapi') {
      throw Object.assign(new Error('未知的保护方式'), { code: 'BAD_INPUT' });
    }
    const pass = typeof passphrase === 'string' ? passphrase : '';
    if (mode === 'passphrase' && pass.length < 10) {
      throw Object.assign(new Error('主密码至少 10 位'), { code: 'WEAK_PASSPHRASE' });
    }
    if (mode === this.kekMode) return { kekMode: this.kekMode, rev: model.rev, changed: false };

    const before = { mode: this.kekMode, pass: this.passphrase, key: this.key };
    const prevKeyCopy = this.key ? Buffer.from(this.key) : null;
    try {
      if (mode === 'passphrase') {
        this.kekMode = 'passphrase';
        this.passphrase = pass;
        if (this.key) this.key.fill(0);
        this.key = null;
        this.audit('kek-mode', { note: 'passphrase' });
        await this.persist();
        await fs.rm(this.keyFile, { force: true });
      } else {
        const key = newKey();
        this.kekMode = 'dpapi';
        this.passphrase = null;
        this.key = key;
        this.audit('kek-mode', { note: 'dpapi' });
        await this.persist();
        const blob = await protectKey(key);
        await fs.writeFile(this.keyFile, blob, { mode: 0o600 });
      }
    } catch (error) {
      /* 回滚用副本：passphrase 分支已经把原 key 清零了，不能拿它还原 */
      this.kekMode = before.mode;
      this.passphrase = before.pass;
      this.key = prevKeyCopy;
      if (this.model?.audit?.length) this.model.audit.shift();
      throw error;
    }
    this.config.kekMode = mode;
    await this.writeConfig();
    return { kekMode: this.kekMode, rev: this.model?.rev ?? 0, changed: true };
  }

  async loadModel(secret) {
    let raw;
    try {
      raw = await fs.readFile(this.file);
    } catch (error) {
      if (error && error.code === 'ENOENT') return emptyModel();
      throw error;
    }
    this.existed = true;
    const plaintext = await unseal(raw, secret ?? { key: this.key });
    const model = JSON.parse(plaintext.toString('utf8'));
    this.diskRev = Number(model.rev) || 0;
    /* 老库（没有 items[].rev）平滑升级：读进来就当版本 1，不触发冲突 */
    for (const item of [...(Array.isArray(model.items) ? model.items : []), ...(Array.isArray(model.trash) ? model.trash : [])]) {
      if (!(Number(item.rev) > 0)) item.rev = 1;
    }
    /* 老库（没有 types[]）也平滑升级 */
    if (!Array.isArray(model.types)) model.types = [];
    /* schema 1 / 2 的条目，行上没有 label / kind / origin，读进来按模板补一次；
     * schema 2 → 3 再把列上的账号 / 密码搬成行（会删行的新条目 schema 已是 3，不会复活）。
     * 都只改内存，下次保存才落盘。 */
    const fromSchema = Number(model.schema) || 1;
    const legacyMain = fromSchema < 3;
    model.schema = fromSchema >= SCHEMA_VERSION ? fromSchema : SCHEMA_VERSION;
    for (const item of [...(Array.isArray(model.items) ? model.items : []), ...(Array.isArray(model.trash) ? model.trash : [])]) {
      if (!Array.isArray(item.fields)) item.fields = [];
      const template = templateFields(item.type, model.types);
      item.fields = item.fields.map((field, index) => normalizeField(field, template, index));
      if (legacyMain) promoteMainRows(item, template);
      syncMirrors(item);
    }
    return model;
  }

  dispose() {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
    const pending = this.clearTempFiles().catch(() => {});
    this.lock('dispose');
    return pending;
  }

  /* -------------------------------------------------------------- persistence */

  withLock(task) {
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  requireUnlocked() {
    if (this.state !== 'unlocked' || !this.model) {
      const error = new Error('凭据库已锁定，请在面板中解锁');
      error.code = 'VAULT_LOCKED';
      throw error;
    }
    this.touch();
    return this.model;
  }

  /**
   * 会话侧专用：库锁着但**本机密钥模式**（不需要人输主密码）时，自己把它解开。
   *
   * 为什么不是直接抛错：任务跑到一半库因为空闲自动锁上，工具就全废了，
   * 主人得停下手上的事回来点一次解锁。本机密钥模式下密钥本来就在盘上、
   * 同一账户的进程随时能解，所以这里静默重读一次不降低任何安全性；
   * 主密码模式仍然必须由人输入口令，这里只如实报错。
   */
  async ensureUnlocked() {
    if (this.state === 'unlocked' && this.model) {
      this.touch();
      return this.model;
    }
    const mode = await this.detectKekMode();
    if (mode === 'passphrase') {
      const error = new Error('该凭据库受主密码保护，请先在面板中输入主密码后再让会话继续');
      error.code = 'PASSPHRASE_REQUIRED';
      throw error;
    }
    try {
      await this.unlock();
      this.log?.info?.('credential-vault: re-unlocked for agent call (local key mode)');
    } catch (cause) {
      const error = new Error('凭据库已锁定，且用本机密钥解不开；请到「凭据管理」面板点一次解锁');
      error.code = 'VAULT_LOCKED';
      error.cause = cause;
      throw error;
    }
    return this.model;
  }

  async persist() {
    const model = this.requireUnlocked();
    /* 跨进程护栏：两个 dsh 实例指向同一个库时，谁的盘上版本对不上谁就被拦下 */
    if (this.existed && this.diskRev !== null) {
      const onDisk = await this.readStamp();
      if (onDisk !== null && onDisk !== this.diskRev) {
        const error = new Error(
          `该凭据库已被其他进程修改（磁盘版本 ${onDisk}，当前版本 ${this.diskRev}）。已拒绝写入；请先「锁定」再解锁以重新读取`,
        );
        error.code = 'REV_CONFLICT';
        error.scope = 'vault';
        error.current = onDisk;
        throw error;
      }
    }
    model.rev += 1;
    model.updatedAt = new Date().toISOString();
    const plaintext = Buffer.from(JSON.stringify(model), 'utf8');
    let envelope;
    if (this.kekMode === 'passphrase') {
      if (!this.passphrase) {
        const error = new Error('该凭据库受主密码保护，主密码未在内存中，请重新解锁');
        error.code = 'PASSPHRASE_REQUIRED';
        throw error;
      }
      envelope = await seal(plaintext, { pass: this.passphrase });
    } else {
      envelope = await seal(plaintext, { key: this.key });
    }
    plaintext.fill(0);
    const tmp = `${this.file}.tmp`;
    if (this.existed) await this.backup();
    await fs.writeFile(tmp, envelope, { mode: 0o600 });
    await fs.rename(tmp, this.file);
    this.existed = true;
    this.diskRev = model.rev;
    await this.writeStamp(model.rev);
    return model.rev;
  }

  /** 盘上的版本戳：只有整数 rev，泄露不了任何内容。 */
  async readStamp() {
    try {
      const raw = await fs.readFile(this.stampFile, 'utf8');
      const value = Number(JSON.parse(raw)?.rev);
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }

  async writeStamp(rev) {
    try {
      await fs.writeFile(this.stampFile, JSON.stringify({ rev, at: new Date().toISOString() }), { mode: 0o600 });
    } catch {
      /* 版本戳写不了不该拦着正事 */
    }
  }

  async backup() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(this.backupDir, `vault-${stamp}.enc`);
    try {
      await fs.copyFile(this.file, target);
    } catch {
      return;
    }
    const keep = Math.max(1, Number(this.config.backupKeep) || 20);
    const names = (await fs.readdir(this.backupDir)).filter((name) => name.startsWith('vault-')).sort();
    for (const name of names.slice(0, Math.max(0, names.length - keep))) {
      await fs.rm(path.join(this.backupDir, name), { force: true });
    }
  }

  audit(action, extra = {}) {
    const model = this.model;
    if (!model) return;
    model.audit.unshift({
      at: new Date().toISOString(),
      action,
      ok: true,
      ...extra,
    });
    if (model.audit.length > 300) model.audit.length = 300;
  }

  /* ------------------------------------------------------------------ queries */

  status() {
    return {
      state: this.state,
      error: this.error,
      rev: this.model?.rev ?? 0,
      itemCount: this.model?.items.length ?? 0,
      root: this.root,
      vaultName: path.basename(this.root),
      lockedAt: this.lockedAt,
      lockReason: this.lockReason,
      updatedAt: this.model?.updatedAt ?? null,
      kekMode: this.kekMode,
      config: {
        autoLockMinutes: this.config.autoLockMinutes,
        revealSeconds: this.config.revealSeconds,
        clipboardSeconds: this.config.clipboardSeconds,
        backupKeep: this.config.backupKeep,
        breachOnline: this.config.breachOnline !== false,
        breachCorpus: this.config.breachCorpus || '',
        breachProxy: this.config.breachProxy || '',
      },
    };
  }

  list(query = {}) {
    const model = this.requireUnlocked();
    const text = String(query.q ?? '').trim().toLowerCase();
    const rows = model.items
      .filter((item) => {
        if (query.type && item.type !== query.type) return false;
        if (query.folder && item.folder !== query.folder) return false;
        if (query.tag && !item.tags.includes(query.tag)) return false;
        if (query.env && item.env !== query.env) return false;
        if (!text) return true;
        return [item.title, item.url, item.username, item.folder, item.tags.join(' '), item.notes]
          .join(' ')
          .toLowerCase()
          .includes(text);
      })
      .sort((a, b) => {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
        return String(b.updatedAt).localeCompare(String(a.updatedAt));
      })
      .map((item) => ({
        id: item.id,
        type: item.type,
        title: item.title || '(未命名)',
        url: item.url,
        usernameMasked: maskUser(item.username),
        folder: item.folder,
        tags: item.tags,
        env: item.env,
        favorite: item.favorite,
        hasOtp: Boolean(item.otp),
        hasPassword: item.password.length > 0,
        fieldCount: item.fields.length,
        agentPolicy: item.agentPolicy,
        updatedAt: item.updatedAt,
        useCount: item.useCount,
        expiresAt: item.expiresAt,
      }));
    return { items: rows, folders: summarizeFolders(model.items, model.folders), rev: model.rev, tags: summarizeTags(model.items), reminders: summarizeReminders(model.items) };
  }

  get(id, { reveal = false } = {}) {
    const model = this.requireUnlocked();
    const item = model.items.find((entry) => entry.id === id);
    if (!item) {
      const error = new Error('条目不存在');
      error.code = 'NOT_FOUND';
      throw error;
    }
    const copy = JSON.parse(JSON.stringify(item));
    if (!reveal) {
      copy.password = copy.password ? '•'.repeat(Math.min(16, Math.max(8, copy.password.length))) : '';
      copy.fields = copy.fields.map((field) => ({
        ...field,
        value: field.secret && field.value ? '•'.repeat(Math.min(16, Math.max(8, field.value.length))) : field.value,
      }));
      copy.otp = copy.otp ? { ...copy.otp, secret: '•'.repeat(8) } : null;
    }
    return copy;
  }

  secretOf(id, field = 'password') {
    const model = this.requireUnlocked();
    const item = model.items.find((entry) => entry.id === id);
    if (!item) {
      const error = new Error('条目不存在');
      error.code = 'NOT_FOUND';
      throw error;
    }
    if (field === 'password') return item.password;
    if (field === 'otp') return item.otp?.secret ?? '';
    const found = item.fields.find((entry) => entry.key === field);
    if (!found) {
      const error = new Error(`字段 ${field} 不存在`);
      error.code = 'NOT_FOUND';
      throw error;
    }
    return found.value;
  }

  markUsed(id) {
    const model = this.requireUnlocked();
    const item = model.items.find((entry) => entry.id === id);
    if (!item) return;
    item.lastUsedAt = new Date().toISOString();
    item.useCount += 1;
  }

  /* ----------------------------------------------------------------- mutations */

  setPolicy(id, policy) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const item = model.items.find((entry) => entry.id === id);
      if (!item) {
        const error = new Error('条目不存在');
        error.code = 'NOT_FOUND';
        throw error;
      }
      item.agentPolicy = policy === 'deny' ? 'deny' : 'allow';
      item.updatedAt = new Date().toISOString();
      const rev = await this.persist();
      return { id, agentPolicy: item.agentPolicy, rev };
    });
  }

  /** 会话侧按 id 或标题定位；把「谁也找不到」变成明确错误。 */
  resolveRef(ref) {
    const model = this.requireUnlocked();
    const key = String(ref ?? '').trim();
    if (!key) throw Object.assign(new Error('需要条目 id 或标题'), { code: 'NOT_FOUND' });
    const byId = model.items.find((entry) => entry.id === key);
    if (byId) return byId;
    const lower = key.toLowerCase();
    const exact = model.items.filter((entry) => entry.title.toLowerCase() === lower);
    if (exact.length === 1) return exact[0];
    const partial = model.items.filter((entry) => entry.title.toLowerCase().includes(lower));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      const error = new Error(
        `「${key}」匹配到多个条目：${partial.slice(0, 6).map((entry) => entry.title).join(' / ')}；请使用更精确的标题或 id`,
      );
      error.code = 'AMBIGUOUS';
      throw error;
    }
    throw Object.assign(new Error(`没有找到「${key}」`), { code: 'NOT_FOUND' });
  }

  save(input) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const template = templateFields(input?.type, model.types);
      const raw = { ...(input ?? {}) };
      /* 调用方没给行（会话工具常常只写标题+账号+密码）就按类型模板播种一遍，
         账号 / 密码写进对应的模板行。播种完行就是唯一真相，normalizeItem 从行推导镜像。 */
      if (!Array.isArray(raw.fields) || raw.fields.length === 0) {
        raw.fields = seedFields(raw.type, model.types).map((row) => {
          if (row.key === 'username') return { ...row, value: String(raw.username ?? '').slice(0, 300) };
          if (row.key === 'password') return { ...row, value: String(raw.password ?? '') };
          return row;
        });
      }
      const incoming = normalizeItem(raw, { template });
      const index = model.items.findIndex((entry) => entry.id === incoming.id);
      if (index >= 0) {
        const current = model.items[index];
        incoming.createdAt = current.createdAt;
        incoming.useCount = current.useCount;
        incoming.lastUsedAt = current.lastUsedAt;
        /* 整条替换也要推进单条版本，否则并发检测会漏判 */
        incoming.rev = (Number(current.rev) || 1) + 1;
        model.items[index] = incoming;
      } else {
        incoming.rev = 1;
        model.items.push(incoming);
      }
      ensureFolder(model, incoming.folder);
      this.audit('save', { itemId: incoming.id, note: index >= 0 ? 'update' : 'create' });
      const rev = await this.persist();
      return { id: incoming.id, rev };
    });
  }

  /**
   * 局部更新：只改传进来的字段。密码 / 私钥这类秘密留空表示「保持原样」，
   * 免得面板把掩码字符串当成新密码写回去。
   */
  update(id, patch, options = {}) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const index = model.items.findIndex((entry) => entry.id === id);
      if (index < 0) {
        const error = new Error('条目不存在');
        error.code = 'NOT_FOUND';
        throw error;
      }
      const current = model.items[index];
      /* 乐观锁：调用方带着读到的版本号来，对不上说明别处已经改过，拒写并回传现值 */
      const expected = Number(options.expectedRev);
      if (Number.isFinite(expected) && expected > 0 && expected !== (Number(current.rev) || 1)) {
        const error = new Error(
          `该条目在打开之后已被修改（当前版本 ${current.rev}，本页版本 ${expected}），已拒绝覆盖`,
        );
        error.code = 'REV_CONFLICT';
        error.current = current.rev;
        error.title = current.title;
        error.updatedAt = current.updatedAt;
        throw error;
      }
      const merged = { ...current };
      for (const key of ['title', 'type', 'url', 'username', 'folder', 'notes', 'env', 'expiresAt']) {
        if (patch && patch[key] !== undefined) merged[key] = patch[key];
      }
      if (Array.isArray(patch?.tags)) merged.tags = patch.tags;
      if (patch?.otp && typeof patch.otp === 'object' && patch.otp.secret) {
        merged.otp = { ...(current.otp || {}), ...patch.otp };
      }
      if (Array.isArray(patch?.fields)) {
        /* 面板拿到的是打码后的行值；用户没动这一行就别把掩码写进库。空字符串是「清空」，照常覆盖。 */
        merged.fields = patch.fields.map((field) => {
          const kept = (current.fields || []).find((entry) => entry && field && entry.key === field.key);
          const masked = field && typeof field.value === 'string' && /^•{8,16}$/.test(field.value);
          return kept && masked ? { ...field, value: kept.value } : field;
        });
        /* 面板送来的是整排行：列上的镜像先清掉，稍后由 normalizeItem 从行重算 */
        merged.username = '';
        merged.password = '';
      }
      /* 会话工具 / 旧调用方按列改账号、密码：落到对应的行上（没有这一行就补一行） */
      const rowTemplate = templateFields(merged.type ?? current.type, model.types);
      if (typeof patch?.username === 'string') {
        merged.fields = setRowValue(merged.fields, 'username', patch.username.slice(0, 300), rowTemplate);
      }
      if (typeof patch?.password === 'string' && patch.password) {
        merged.fields = setRowValue(merged.fields, 'password', patch.password, rowTemplate);
      }
      if (patch?.favorite !== undefined) merged.favorite = patch.favorite === true;
      if (patch?.agentPolicy !== undefined) merged.agentPolicy = patch.agentPolicy === 'deny' ? 'deny' : 'allow';
      const next = normalizeItem(merged, { template: templateFields(merged.type, model.types) });
      next.rev = (Number(current.rev) || 1) + 1;
      model.items[index] = next;
      ensureFolder(model, merged.folder);
      this.audit('save', { itemId: id, note: 'update' });
      const rev = await this.persist();
      return { id, rev, itemRev: next.rev };
    });
  }

  /**
   * 逐行改：加一行 / 改一行 / 删一行 / 调顺序。
   * 四个动作共用一次写盘，避免「拖一下顺序就推 4 个版本、做 4 次备份」。
   */
  mutateFields(id, ops = {}, options = {}) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const index = model.items.findIndex((entry) => entry.id === id);
      if (index < 0) throw Object.assign(new Error('条目不存在'), { code: 'NOT_FOUND' });
      const current = model.items[index];
      const expected = Number(options.expectedRev);
      if (Number.isFinite(expected) && expected > 0 && expected !== (Number(current.rev) || 1)) {
        const error = new Error(
          `该条目在打开之后已被修改（当前版本 ${current.rev}，本页版本 ${expected}），已拒绝覆盖`,
        );
        error.code = 'REV_CONFLICT';
        error.current = current.rev;
        throw error;
      }
      const template = templateFields(current.type, model.types);
      let fields = (current.fields || []).map((field, i) => normalizeField(field, template, i));
      const touched = new Set();

      for (const raw of Array.isArray(ops.remove) ? ops.remove : []) {
        const key = String(raw ?? '');
        const before = fields.length;
        fields = fields.filter((field) => field.key !== key);
        if (fields.length !== before) touched.add('remove');
      }
      for (const raw of Array.isArray(ops.update) ? ops.update : []) {
        const key = String(raw?.key ?? '');
        const patch = raw?.patch && typeof raw.patch === 'object' ? raw.patch : {};
        const at = fields.findIndex((field) => field.key === key);
        if (at < 0) continue;
        const merged = { ...fields[at] };
        if (patch.label !== undefined) merged.label = String(patch.label).slice(0, 60) || merged.key;
        if (patch.value !== undefined) merged.value = String(patch.value);
        if (patch.kind !== undefined) merged.kind = normalizeKind(patch.kind);
        if (patch.secret !== undefined) merged.secret = patch.secret !== false;
        fields[at] = normalizeField(merged, template, at);
        touched.add('update');
      }
      for (const raw of Array.isArray(ops.add) ? ops.add : []) {
        if (!raw) continue;
        const key = uniqueFieldKey(raw.key ?? raw.label ?? 'field', fields);
        fields.push(normalizeField({ ...raw, key }, template, fields.length));
        touched.add('add');
      }
      if (Array.isArray(ops.order) && ops.order.length) {
        const rank = new Map(ops.order.map((key, i) => [String(key), i]));
        fields = fields
          .map((field, position) => ({ field, position }))
          .sort(
            (a, b) =>
              (rank.has(a.field.key) ? rank.get(a.field.key) : 1000 + a.position) -
              (rank.has(b.field.key) ? rank.get(b.field.key) : 1000 + b.position),
          )
          .map((entry) => entry.field);
        touched.add('reorder');
      }
      if (touched.size === 0) {
        return { id, rev: model.rev, itemRev: current.rev, keys: fields.map((field) => field.key), changed: false };
      }
      current.fields = fields;
      syncMirrors(current);
      current.updatedAt = new Date().toISOString();
      current.rev = (Number(current.rev) || 1) + 1;
      this.audit(`field-${[...touched][0]}`, { itemId: id, note: [...touched].join('+') });
      const rev = await this.persist();
      return { id, rev, itemRev: current.rev, keys: fields.map((field) => field.key), changed: true };
    });
  }


  /**
   * 批量操作：一次写盘改多条。
   * 一条条 update 会把 rev 推 N 次、也会做 N 次备份，所以这里合并成一次 persist。
   * action: 'folder' 改分组 / 'tag-add' 加标签 / 'tag-remove' 去标签 / 'delete' 进回收站
   */
  bulk(ids, options = {}) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id) : [];
      if (list.length === 0) throw Object.assign(new Error('没有选中任何条目'), { code: 'BAD_INPUT' });
      const action = String(options.action ?? 'folder');
      const now = new Date().toISOString();
      const touched = [];
      const missing = [];

      for (const id of list) {
        const index = model.items.findIndex((entry) => entry.id === id);
        if (index < 0) {
          missing.push(id);
          continue;
        }
        if (action === 'delete') {
          const [item] = model.items.splice(index, 1);
          model.trash.unshift({ ...item, deletedAt: now });
          if (model.trash.length > 50) model.trash.length = 50;
          touched.push(id);
          continue;
        }
        const item = model.items[index];
        if (action === 'folder') {
          item.folder = String(options.folder ?? '').trim().slice(0, 120);
          ensureFolder(model, item.folder);
        } else if (action === 'tag-add') {
          const tag = String(options.tag ?? '').trim().slice(0, 40);
          if (tag && !item.tags.includes(tag) && item.tags.length < 12) item.tags = [...item.tags, tag];
        } else if (action === 'tag-remove') {
          const tag = String(options.tag ?? '').trim();
          item.tags = item.tags.filter((entry) => entry !== tag);
        } else {
          throw Object.assign(new Error(`不支持的批量操作 ${action}`), { code: 'BAD_INPUT' });
        }
        item.updatedAt = now;
        item.rev = (Number(item.rev) || 1) + 1;
        touched.push(id);
      }

      if (touched.length === 0) {
        throw Object.assign(new Error('选中的条目已不存在，请刷新后重试'), { code: 'NOT_FOUND' });
      }
      this.audit('bulk', {
        note: `${action} ×${touched.length}${options.folder ? ` → ${options.folder}` : ''}${options.tag ? ` ${options.tag}` : ''}`,
      });
      const rev = await this.persist();
      return { action, changed: touched.length, missing, rev, itemCount: model.items.length };
    });
  }

  /** 分组树（含空分组），给面板和表单的「选择分组」用。 */
  listFolders() {
    const model = this.requireUnlocked();
    return { folders: summarizeFolders(model.items, model.folders ?? []) };
  }

  /* ------------------------------------------------------------ 类型模板 */

  /** 内置 + 自定义，合成一张给前端用的目录。 */
  listTypes() {
    const model = this.requireUnlocked();
    const catalog = typeCatalog(model.types);
    return {
      types: describeTypes(catalog).map((entry) => {
        const full = catalog.find((type) => type.id === entry.id);
        return {
          ...entry,
          icon: full?.icon ?? '🔑',
          hint: full?.hint ?? '',
          urlLabel: full?.urlLabel ?? '地址',
          usernameLabel: full?.usernameLabel ?? '账号',
          passwordLabel: full?.passwordLabel ?? '密码',
          noSecret: Boolean(full?.noSecret),
          extras: (full?.extras ?? []).map((item) => ({
            key: item.key,
            label: item.label,
            secret: item.secret,
            multiline: item.multiline,
            placeholder: item.placeholder,
          })),
        };
      }),
      counts: (() => {
        const tally = {};
        for (const item of model.items) tally[item.type] = (tally[item.type] || 0) + 1;
        return tally;
      })(),
    };
  }

  /** 存一个自定义类型（同 id 就是改，没有 id 就是新建）。 */
  saveType(input) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      if (!Array.isArray(model.types)) model.types = [];
      const draft = normalizeCustomType(input, model.types);
      /* 不许和内置、以及别的自定义类型重名，否则选择器里两个一样的名字 */
      const taken = typeCatalog(model.types)
        .filter((type) => type.id !== draft.id)
        .map((type) => type.label);
      if (taken.includes(draft.label)) {
        throw Object.assign(new Error(`已经有一个叫「${draft.label}」的类型了`), { code: 'BAD_INPUT' });
      }
      const index = model.types.findIndex((type) => type.id === draft.id);
      if (index >= 0) model.types[index] = draft;
      else model.types.push(draft);
      model.updatedAt = new Date().toISOString();
      this.audit(index >= 0 ? 'type-update' : 'type-add', { note: draft.label });
      await this.persist();
      return { type: draft, rev: model.rev, created: index < 0 };
    });
  }

  /** 删自定义类型；内置类型删不掉。条目本身不动，只是它们会退回通用模板显示。 */
  removeType(id) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const key = String(id ?? '');
      if (!Array.isArray(model.types)) model.types = [];
      const index = model.types.findIndex((type) => type.id === key);
      if (index < 0) {
        throw Object.assign(new Error('内置类型不可删除；如需更换可改用其他类型'), { code: 'BAD_INPUT' });
      }
      const [gone] = model.types.splice(index, 1);
      const used = model.items.filter((item) => item.type === gone.id).length;
      model.updatedAt = new Date().toISOString();
      this.audit('type-remove', { note: `${gone.label}${used ? `（还有 ${used} 条在用）` : ''}` });
      await this.persist();
      return { id: gone.id, rev: model.rev, inUse: used };
    });
  }

  /** 新建一个空分组（先建树，再往里放东西）。 */
  addFolder(name) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const folder = String(name ?? '').trim().slice(0, 120);
      if (!folder) throw Object.assign(new Error('分组名不能为空'), { code: 'BAD_INPUT' });
      if (!Array.isArray(model.folders)) model.folders = [];
      if (model.folders.includes(folder)) {
        throw Object.assign(new Error(`分组「${folder}」已经存在`), { code: 'BAD_INPUT' });
      }
      model.folders.push(folder);
      this.audit('folder-add', { note: folder });
      const rev = await this.persist();
      return { folder, rev };
    });
  }

  /** 改名：注册表和条目一起改，不会留下野分组。 */
  renameFolder(from, to) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const source = String(from ?? '').trim();
      const target = String(to ?? '').trim().slice(0, 120);
      if (!source || !target) throw Object.assign(new Error('分组名不能为空'), { code: 'BAD_INPUT' });
      if (!Array.isArray(model.folders)) model.folders = [];
      if (model.folders.includes(target) && target !== source) {
        throw Object.assign(new Error(`分组「${target}」已经存在`), { code: 'BAD_INPUT' });
      }
      model.folders = model.folders.map((folder) => (folder === source ? target : folder));
      if (!model.folders.includes(target)) model.folders.push(target);
      for (const item of model.items) {
        if ((item.folder || '') === source) item.folder = target;
      }
      this.audit('folder-rename', { note: `${source} → ${target}` });
      const rev = await this.persist();
      return { folder: target, rev };
    });
  }

  /** 删除分组：里面还有东西就拦住，免得条目凭空失去归属。 */
  removeFolder(name) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const folder = String(name ?? '').trim();
      const used = model.items.filter((item) => (item.folder || '') === folder).length;
      if (used > 0) {
        throw Object.assign(new Error(`「${folder}」下仍有 ${used} 条凭据，请先移走后删除分组`), { code: 'BAD_INPUT' });
      }
      model.folders = (model.folders ?? []).filter((entry) => entry !== folder);
      this.audit('folder-remove', { note: folder });
      const rev = await this.persist();
      return { folder, rev };
    });
  }

  remove(id) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const index = model.items.findIndex((entry) => entry.id === id);
      if (index < 0) {
        const error = new Error('条目不存在');
        error.code = 'NOT_FOUND';
        throw error;
      }
      const [item] = model.items.splice(index, 1);
      model.trash.unshift({ ...item, deletedAt: new Date().toISOString() });
      if (model.trash.length > 50) model.trash.length = 50;
      this.audit('delete', { itemId: id });
      const rev = await this.persist();
      return { id, rev };
    });
  }

  restore(id) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const index = model.trash.findIndex((entry) => entry.id === id);
      if (index < 0) {
        const error = new Error('回收站中不存在该条目');
        error.code = 'NOT_FOUND';
        throw error;
      }
      const [item] = model.trash.splice(index, 1);
      delete item.deletedAt;
      model.items.push(item);
      this.audit('restore', { itemId: id });
      const rev = await this.persist();
      return { id, rev };
    });
  }

  health() {
    const model = this.requireUnlocked();
    const byPassword = new Map();
    const weak = [];
    const reused = [];
    const stale = [];
    const noOtp = [];
    const expiring = [];
    const now = Date.now();
    for (const item of model.items) {
      const password = item.password ?? '';
      if (password) {
        const isWeak = password.length < 10 || COMMON.has(password.toLowerCase()) || /^(.{1,3})\1+$/.test(password);
        if (isWeak) weak.push({ id: item.id, title: item.title, reason: password.length < 10 ? '少于 10 位' : '常见/重复模式' });
        const key = crypto.createHash('sha256').update(password).digest('hex');
        const list = byPassword.get(key) ?? [];
        list.push({ id: item.id, title: item.title });
        byPassword.set(key, list);
      }
      if (item.type === 'login' && !item.otp) noOtp.push({ id: item.id, title: item.title });
      const updated = Date.parse(item.updatedAt ?? '');
      if (Number.isFinite(updated) && now - updated > 180 * 24 * 3600 * 1000) {
        stale.push({ id: item.id, title: item.title, updatedAt: item.updatedAt });
      }
      if (item.expiresAt) {
        const at = Date.parse(item.expiresAt);
        if (Number.isFinite(at) && at - now < 30 * 24 * 3600 * 1000) expiring.push({ id: item.id, title: item.title, expiresAt: item.expiresAt });
      }
    }
    for (const [, list] of byPassword) {
      if (list.length > 1) reused.push({ ids: list.map((row) => row.id), titles: list.map((row) => row.title) });
    }
    const score = Math.max(0, 100 - weak.length * 8 - reused.length * 10 - stale.length * 3);
    return {
      score,
      total: model.items.length,
      weak,
      reused,
      stale,
      noOtp: noOtp.slice(0, 20),
      expiring,
      trashCount: model.trash.length,
    };
  }

  auditLog(limit = 50) {
    const model = this.requireUnlocked();
    return model.audit.slice(0, Math.max(1, Math.min(200, Number(limit) || 50)));
  }

  /* ------------------------------------------------------------- settings */

  /** 是否已把「自动随机密码入库」放权给会话（设置里的开关，默认关）。 */
  agentDelegated() {
    return this.config?.agentDelegate === true;
  }

  /** 面板「设置」读到的全部可调项。不回传任何凭据内容。 */
  settings() {
    this.requireUnlocked();
    return {
      autoLockMinutes: Number(this.config.autoLockMinutes) || 0,
      backupKeep: Number(this.config.backupKeep) || 20,
      revealSeconds: Number(this.config.revealSeconds) || 20,
      clipboardSeconds: Number(this.config.clipboardSeconds) || 30,
      breachOnline: this.config.breachOnline === true,
      breachCorpus: this.config.breachCorpus || '',
      breachProxy: this.config.breachProxy || '',
      /* 会话放权：AI 申请自动生成随机密码时直接入库，不再逐次确认。默认关。 */
      agentDelegate: this.config.agentDelegate === true,
      /* 只把「配没配」告诉面板，不把完整路径回显到浏览器以外的地方 */
      breachCorpusReady: Boolean(this.config.breachCorpus),
      /* 泄露比对会把什么发出去，写在设置页上，别让人误以为它完全离线。 */
      privacy: '在线源只发出 SHA-1 的前 5 位十六进制（k-匿名）；明文与完整哈希均不出本机。',
    };
  }

  /**
   * 改设置。只接受白名单字段，越界字段直接忽略（避免面板误传把 config 写脏）。
   * 数值都夹到安全区间，0 表示「不自动锁」这种语义单独放行。
   */
  async saveSettings(patch = {}) {
    this.requireUnlocked();
    const next = { ...this.config };
    const clamp = (value, min, max, fallback) => {
      const number = Number(value);
      if (!Number.isFinite(number)) return fallback;
      return Math.min(max, Math.max(min, Math.round(number)));
    };
    if (patch.autoLockMinutes !== undefined) next.autoLockMinutes = clamp(patch.autoLockMinutes, 0, 240, 10);
    if (patch.backupKeep !== undefined) next.backupKeep = clamp(patch.backupKeep, 1, 200, 20);
    if (patch.revealSeconds !== undefined) next.revealSeconds = clamp(patch.revealSeconds, 3, 300, 20);
    if (patch.clipboardSeconds !== undefined) next.clipboardSeconds = clamp(patch.clipboardSeconds, 5, 600, 30);
    if (patch.breachOnline !== undefined) next.breachOnline = patch.breachOnline === true;
    if (patch.breachCorpus !== undefined) next.breachCorpus = String(patch.breachCorpus || '').trim().slice(0, 500);
    if (patch.breachProxy !== undefined) next.breachProxy = String(patch.breachProxy || '').trim().slice(0, 200);
    if (patch.agentDelegate !== undefined) next.agentDelegate = patch.agentDelegate === true;
    this.config = next;
    await this.withLock(async () => {
      await this.writeConfig();
      this.audit('settings', { note: Object.keys(patch).join(',') });
      await this.persist();
    });
    return this.settings();
  }

  /* ---------------------------------------------------------- breach check */

  /**
   * 泄露比对。三档来源：
   *   online  —— k-匿名发 5 位前缀，拿回该前缀下的全部后缀在本地比对
   *   corpus  —— 本地社工库文件（哈希 / 前缀 / 明文，按行）
   *   offline —— 都不开，只做「弱口令 + 重复使用」这类本机静态判断
   * 返回里**绝不出现明文密码**，只给条目标题与命中次数。
   */
  async breachCheck(options = {}) {
    const model = this.requireUnlocked();
    const useOnline = options.online !== undefined ? options.online === true : this.config.breachOnline === true;
    const corpusPath = String(options.corpus ?? this.config.breachCorpus ?? '').trim();
    const proxy = String(options.proxy ?? this.config.breachProxy ?? '').trim();

    const entries = [];
    for (const item of model.items) {
      const password = item.password ?? '';
      if (!password) continue;
      const hash = sha1Hex(password);
      entries.push({ id: item.id, title: item.title, folder: item.folder || '', hash, length: password.length, plain: password });
    }

    let corpus = null;
    let corpusError = '';
    if (corpusPath) {
      try {
        corpus = await loadCorpus(corpusPath);
      } catch (error) {
        corpusError = error.message || String(error);
      }
    }

    const hits = [];
    for (const entry of entries) {
      let times = 0;
      let source = '';
      if (corpus && corpusHit(entry.plain, corpus)) {
        times = 1;
        source = 'corpus';
      }
      hits.push({ id: entry.id, title: entry.title, folder: entry.folder, times, source, length: entry.length });
    }
    /* 明文用完立刻丢引用，不让它跟着返回值走。 */
    for (const entry of entries) entry.plain = null;

    let onlineErrors = [];
    let onlineChecked = 0;
    if (useOnline) {
      const payload = entries.map((entry) => ({ id: entry.id, hash: entry.hash }));
      const { results, errors } = await onlineScan(payload, { proxy });
      onlineErrors = errors;
      onlineChecked = results.size;
      for (const row of hits) {
        const count = results.get(entries.find((entry) => entry.id === row.id)?.hash) ?? 0;
        if (count > 0) {
          row.times = Math.max(row.times, count);
          row.source = row.source === 'corpus' ? 'corpus+online' : 'online';
        }
      }
    }

    const leaked = hits.filter((row) => row.times > 0).sort((a, b) => b.times - a.times);
    const summary = {
      checked: hits.length,
      leaked: leaked.length,
      online: useOnline,
      onlineChecked,
      onlineErrors,
      corpus: corpus ? { file: corpus.file, lines: corpus.lines, entries: corpus.entries } : null,
      corpusError,
      proxy: proxy || '',
      /* 这是唯一会出网的开关，状态如实回传，面板必需显示出来。 */
      onlineEnabled: useOnline,
    };
    this.audit('breach-check', { note: `在线${useOnline ? '开' : '关'} · 本地库${corpus ? '开' : '关'} · 命中 ${leaked.length}` });
    return { summary, leaked, all: hits };
  }

  /* ------------------------------------------------------------ export / import */

  /* ---------------------------------------------------------------- backups */

  /**
   * 备份清单：backups/ 里都是加密信封，所以「读一份」必须用当前这把 key 解，
   * 只回统计信息（时间、条目数、跟现在差几条），绝不把内容送给浏览器。
   */
  async listBackups() {
    const model = this.requireUnlocked();
    let names = [];
    try {
      names = (await fs.readdir(this.backupDir)).filter((name) => name.startsWith('vault-')).sort().reverse();
    } catch {
      return { backups: [], dir: this.backupDir, current: { rev: model.rev, itemCount: model.items.length } };
    }
    const currentTitles = new Set(model.items.map((item) => item.title));
    const backups = [];
    for (const name of names) {
      const file = path.join(this.backupDir, name);
      let entry = { name, file, at: null, itemCount: null, rev: null, missing: null, extra: null, readable: false };
      try {
        const stat = await fs.stat(file);
        entry.at = stat.mtime.toISOString();
        entry.bytes = stat.size;
        const raw = await fs.readFile(file);
        const plaintext = await unseal(raw, { key: this.key });
        const snapshot = JSON.parse(plaintext.toString('utf8'));
        plaintext.fill(0);
        const titles = new Set((snapshot.items ?? []).map((item) => item.title));
        entry.readable = true;
        entry.rev = snapshot.rev ?? null;
        entry.itemCount = (snapshot.items ?? []).length;
        /* 相对「现在」：这份备份里有哪些已经被删/改名，哪些是后来才加的 */
        entry.missing = currentTitles.size ? [...currentTitles].filter((title) => !titles.has(title)).slice(0, 8) : [];
        entry.extra = [...titles].filter((title) => !currentTitles.has(title)).slice(0, 8);
      } catch (error) {
        entry.error = error?.message ?? String(error);
      }
      backups.push(entry);
    }
    return {
      backups,
      dir: this.backupDir,
      current: { rev: model.rev, itemCount: model.items.length },
    };
  }

  /**
   * 回到某一份备份：先把「现在的库」存成 a restore 前快照（可再回滚），
   * 再用备份内容替换内存模型并落盘。审计里记下来，方便回看谁在什么时候回滚。
   */
  async restoreBackup(name) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const safe = String(name ?? '').trim();
      if (!/^vault-[0-9A-Za-z._-]+\.enc$/.test(safe)) {
        throw Object.assign(new Error('备份文件名不合法'), { code: 'BAD_INPUT' });
      }
      const file = path.join(this.backupDir, safe);
      let raw;
      try {
        raw = await fs.readFile(file);
      } catch {
        throw Object.assign(new Error('该备份文件已不在磁盘上'), { code: 'NOT_FOUND' });
      }
      const plaintext = await unseal(raw, { key: this.key });
      const snapshot = JSON.parse(plaintext.toString('utf8'));
      plaintext.fill(0);
      if (!Array.isArray(snapshot.items)) {
        throw Object.assign(new Error('这份备份的内容不完整，没有条目列表'), { code: 'BAD_INPUT' });
      }
      const before = { rev: model.rev, itemCount: model.items.length };
      /* 先留后路：当前库原样备份一份，回滚错了还能再回来 */
      await this.exportBackupCopy();
      for (const item of snapshot.items) if (!(Number(item.rev) > 0)) item.rev = 1;
      snapshot.folders = Array.isArray(snapshot.folders) ? snapshot.folders : [];
      snapshot.audit = Array.isArray(model.audit) ? model.audit : [];
      snapshot.audit.unshift({
        at: new Date().toISOString(),
        action: 'restore-backup',
        ok: true,
        note: `${safe}（${before.itemCount} → ${snapshot.items.length} 条）`,
      });
      snapshot.rev = Math.max(Number(model.rev) || 0, Number(snapshot.rev) || 0);
      this.model = snapshot;
      const rev = await this.persist();
      return {
        rev,
        restored: safe,
        before,
        after: { rev, itemCount: snapshot.items.length },
      };
    });
  }

  /** 只做「把当前 vault.enc 拷进 backups/」，不走 backup() 的轮转裁剪。 */
  async exportBackupCopy() {
    if (!this.existed) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(this.backupDir, `vault-${stamp}.enc`);
    try {
      await fs.mkdir(this.backupDir, { recursive: true });
      await fs.copyFile(this.file, target);
      const keep = Math.max(1, Number(this.config.backupKeep) || 20);
      const names = (await fs.readdir(this.backupDir)).filter((name) => name.startsWith('vault-')).sort();
      for (const name of names.slice(0, Math.max(0, names.length - keep - 1))) {
        await fs.rm(path.join(this.backupDir, name), { force: true });
      }
      return target;
    } catch {
      return null;
    }
  }

  async exportBundle(passphrase, { includeTrash = false } = {}) {
    const model = this.requireUnlocked();
    if (typeof passphrase !== 'string' || passphrase.length < 10) {
      const error = new Error('导出口令至少 10 位');
      error.code = 'WEAK_PASSPHRASE';
      throw error;
    }
    const payload = {
      schema: SCHEMA_VERSION,
      kind: 'dshvault-export',
      vaultId: model.vaultId,
      exportedAt: new Date().toISOString(),
      items: model.items,
      trash: includeTrash ? model.trash : [],
      /* 自定义类型跟着整库走，换台机器导进来表单才对得上 */
      types: Array.isArray(model.types) ? model.types : [],
    };
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const envelope = await seal(plaintext, { pass: passphrase });
    plaintext.fill(0);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const target = path.join(this.exportDir, `vault-${stamp}.dshvault`);
    await fs.writeFile(target, envelope, { mode: 0o600 });
    this.audit('export', { note: `${model.items.length} items` });
    await this.persist();
    return { path: target, count: model.items.length, bytes: envelope.length };
  }

  importBundle(filePath, passphrase, { mode = 'skip' } = {}) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const raw = await fs.readFile(filePath);
      const plaintext = await unseal(raw, { pass: passphrase });
      const payload = JSON.parse(plaintext.toString('utf8'));
      plaintext.fill(0);
      const incoming = Array.isArray(payload.items) ? payload.items : [];
      let added = 0;
      let updated = 0;
      let skipped = 0;
      for (const candidate of incoming) {
        const item = normalizeItem(candidate);
        item.id = `itm_${crypto.randomBytes(4).toString('hex')}`;
        const same = model.items.find(
          (entry) => entry.title === item.title && entry.username === item.username,
        );
        if (same) {
          if (mode === 'update') {
            item.id = same.id;
            item.createdAt = same.createdAt;
            item.useCount = same.useCount;
            Object.assign(same, item);
            updated += 1;
          } else {
            skipped += 1;
          }
        } else {
          model.items.push(item);
          added += 1;
        }
      }
      this.audit('import', { note: `+${added} ~${updated} =${skipped}` });
      /* 顺手把对方库里的自定义类型并进来（同名同 id 就跳过，不算冲突） */
      if (Array.isArray(payload.types)) {
        if (!Array.isArray(model.types)) model.types = [];
        for (const candidate of payload.types) {
          try {
            const type = normalizeCustomType(candidate, model.types);
            const clash = model.types.find((entry) => entry.id === type.id || entry.label === type.label);
            if (!clash) model.types.push(type);
          } catch {
            /* 坏的类型定义不拦导入 */
          }
        }
      }
      const rev = await this.persist();
      return { added, updated, skipped, total: incoming.length, rev };
    });
  }

  /* --------------------------------------------------------- 文件型凭据 */

  /**
   * 挂一个文件进来（.pem / .ppk / SSH 私钥 / .ovpn / kubeconfig…）。
   * 内容按 base64 塞进一个 secret 字段，和密码一样只有解库之后才读得到；
   * 文件名留在字段 key 上，将来导出时用它还原文件名。
   */
  saveFileFile(filePath, options = {}) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const source = String(filePath ?? '').trim();
      if (!source) throw Object.assign(new Error('请选择要挂进来的文件'), { code: 'BAD_INPUT' });
      let stat;
      try {
        stat = await fs.stat(source);
      } catch {
        throw Object.assign(new Error(`找不到这个文件：${source}`), { code: 'NOT_FOUND' });
      }
      if (!stat.isFile()) throw Object.assign(new Error('这里只能挂单个文件'), { code: 'BAD_INPUT' });
      if (stat.size > 512 * 1024) {
        throw Object.assign(new Error('文件超过 512 KB，不支持纳入凭据库'), { code: 'BAD_INPUT' });
      }
      const raw = await fs.readFile(source);
      const name = path.basename(source);
      const item = normalizeItem({
        type: 'file',
        title: String(options.title ?? '').trim() || name,
        folder: String(options.folder ?? '文件').trim() || '文件',
        tags: ['file'],
        notes: String(options.notes ?? `来源 ${source}`),
        fields: [
          {
            key: name,
            value: raw.toString('base64'),
            secret: true,
            kind: 'file',
            bytes: raw.length,
            importedAt: new Date().toISOString(),
          },
        ],
      });
      raw.fill(0);
      ensureFolder(model, item.folder);
      model.items.push(item);
      item.rev = 1;
      this.audit('import-file', { itemId: item.id, note: `${name}（${stat.size} B）` });
      const rev = await this.persist();
      return { id: item.id, title: item.title, bytes: stat.size, rev };
    });
  }

  /**
   * 把挂着的文件还原到临时目录，给当前这一次用。
   * 返回路径与过期秒数；到点由这个进程删掉，锁库时也一并删。
   */
  async materializeFile(id, fieldKey, { ttlSeconds = 120 } = {}) {
    this.requireUnlocked();
    const item = this.model.items.find((entry) => entry.id === id);
    if (!item) throw Object.assign(new Error('条目不存在'), { code: 'NOT_FOUND' });
    const field = item.fields.find((entry) => entry.key === fieldKey && entry.kind === 'file')
      /* 传进来的可能是文件名而不是 key（key 里的点在落库时被清掉了），退一步找这条唯一的文件 */
      || item.fields.find((entry) => entry.kind === 'file');
    if (!field) throw Object.assign(new Error('该条目没有挂载文件'), { code: 'NOT_FOUND' });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-vault-file-'));
    const safe = path.basename(field.key).replace(/[\\/:*?"<>|]/g, '_') || 'file.bin';
    const target = path.join(dir, safe);
    const bytes = Buffer.from(field.value, 'base64');
    await fs.writeFile(target, bytes, { mode: 0o600 });
    bytes.fill(0);
    const ttl = Math.max(15, Math.min(900, Number(ttlSeconds) || 120));
    const timer = setTimeout(() => {
      fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      this.tempDirs.delete(dir);
    }, ttl * 1000);
    timer.unref?.();
    this.tempDirs.set(dir, timer);
    this.audit('materialize', { itemId: id, note: `${safe} ${ttl}s` });
    await this.persist();
    return { path: target, dir, name: safe, bytes: field.bytes ?? bytes.length, expiresIn: ttl };
  }

  /** 立刻抹掉所有导出的临时文件（锁库、退出时调）。 */
  async clearTempFiles() {
    for (const [dir, timer] of this.tempDirs) {
      clearTimeout(timer);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    this.tempDirs.clear();
  }

  /* ---------------------------------------------------------------- 多库 */

  /** 当前所有库：主库 + 具名库（每个库就是一个装了 vault.enc 的目录）。 */
  async listVaults() {
    const mainRoot = mainVaultRoot();
    const rows = [];
    const consider = async (name, root) => {
      // 刚建好还没存过东西的库只有 kek.dpapi 没有 vault.enc，也要列出来，
      // 否则「建一个新库」之后回到列表会看不见它。
      const candidates = ['vault.enc', 'kek.dpapi'];
      let stat = null;
      for (const file of candidates) {
        try {
          stat = await fs.stat(path.join(root, file));
          if (file === 'vault.enc') break;
        } catch {
          /* 试下一个 */
        }
      }
      if (!stat) return;
      let bytes = 0;
      try {
        bytes = (await fs.stat(path.join(root, 'vault.enc'))).size;
      } catch {
        /* 空库没有 vault.enc */
      }
      rows.push({
        name,
        root,
        current: path.resolve(root) === path.resolve(this.root),
        bytes,
        updatedAt: stat.mtime.toISOString(),
        empty: bytes === 0,
      });
    };
    await consider('主库', mainRoot);
    try {
      const entries = await fs.readdir(vaultsDir(), { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) await consider(entry.name, path.join(vaultsDir(), entry.name));
      }
    } catch {
      /* 还没建过具名库 */
    }
    return { vaults: rows, current: this.root };
  }

  /** 切到另一个库：同一个对象改指向，工具与路由不用重新注册。 */
  async switchTo(root) {
    /* 锁着的时候不许换库：换库会重新 init，等于把锁绕过去 */
    this.requireUnlocked();
    const target = String(root ?? '').trim();
    if (!target) throw Object.assign(new Error('没说切到哪个库'), { code: 'BAD_INPUT' });
    if (path.resolve(target) === path.resolve(this.root)) return { changed: false, root: this.root };
    await this.clearTempFiles().catch(() => {});
    this.lock('switch');
    this.chain = Promise.resolve();
    this.root = target;
    this.file = path.join(target, 'vault.enc');
    this.keyFile = path.join(target, 'kek.dpapi');
    this.configFile = path.join(target, 'config.json');
    this.exportDir = path.join(target, 'exports');
    this.backupDir = path.join(target, 'backups');
    this.stampFile = path.join(target, 'vault.rev');
    this.diskRev = null;
    this.existed = false;
    this.error = null;
    this.config = { ...DEFAULT_CONFIG };
    this.kekMode = 'dpapi';
    await this.init();
    await this.rememberRoot(target);
    return { changed: true, root: this.root, status: this.status() };
  }

  /** 建一个新的具名库并切过去。 */
  async createVault(name) {
    this.requireUnlocked();
    const safe = String(name ?? '').trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 60);
    if (!safe) throw Object.assign(new Error('给这个库起个名字'), { code: 'BAD_INPUT' });
    const target = path.join(vaultsDir(), safe);
    try {
      await fs.stat(path.join(target, 'vault.enc'));
      throw Object.assign(new Error(`「${safe}」已存在，可直接切换过去`), { code: 'BAD_INPUT' });
    } catch (error) {
      if (error.code === 'BAD_INPUT') throw error;
    }
    return this.switchTo(target);
  }

  /** 记住当前库，下次启动直接回到这里。 */
  async rememberRoot(root) {
    // 环境变量指了库根就是在做隔离实例（截图 / 测试），绝不能去改真身用的指针文件，
    // 否则一次测试就能把「下次开哪个库」改掉。
    if (process.env.DSH_CREDENTIAL_VAULT_ROOT) return;
    try {
      await fs.mkdir(path.dirname(pointerFile()), { recursive: true });
      await fs.writeFile(pointerFile(), JSON.stringify({ root, at: new Date().toISOString() }, null, 2));
    } catch (error) {
      this.log?.warn?.(`credential-vault: 记不住当前库：${error?.message ?? error}`);
    }
  }

  /* ---------------------------------------------------------- otpauth 迁移 */



  /**
   * 吃 authelia / Aegis / 1Password / Bitwarden 之流导出的 otpauth:// 链接：
   * 一行一条，`otpauth://totp/Issuer:account?secret=XXX&issuer=Issuer&digits=6&period=30`。
   * 只做归一，不联网、不解密任何别的东西。
   */
  importOtpauth(text, { mode = 'merge' } = {}) {
    return this.withLock(async () => {
      const model = this.requireUnlocked();
      const parsed = parseOtpauthLines(text);
      if (parsed.length === 0) {
        throw Object.assign(new Error('未识别到任何 otpauth:// 链接'), { code: 'BAD_INPUT' });
      }
      let merged = 0;
      let created = 0;
      const skipped = [];
      for (const entry of parsed) {
        if (!entry.secret) {
          skipped.push(`${entry.label}：缺 secret`);
          continue;
        }
        const same = entry.username
          ? model.items.find(
              (item) => item.username && item.username.toLowerCase() === entry.username.toLowerCase(),
            )
          : model.items.find((item) => item.title.toLowerCase() === entry.title.toLowerCase());
        if (same && mode === 'merge') {
          same.otp = { secret: entry.secret, digits: entry.digits, period: entry.period };
          same.updatedAt = new Date().toISOString();
          same.rev = (Number(same.rev) || 1) + 1;
          merged += 1;
          continue;
        }
        const item = normalizeItem({
          type: 'login',
          title: entry.title,
          username: entry.username,
          folder: 'TOTP',
          tags: ['2fa'],
          otp: { secret: entry.secret, digits: entry.digits, period: entry.period },
          notes: entry.issuer ? `来自 otpauth：${entry.issuer}` : '来自 otpauth',
        });
        ensureFolder(model, item.folder);
        model.items.push(item);
        created += 1;
      }
      this.audit('import-otpauth', { note: `+${created} ~${merged} =${skipped.length}` });
      const rev = await this.persist();
      return { parsed: parsed.length, created, merged, skipped, rev };
    });
  }

  /**
   * 单条分享导出：只装一条，带过期时间与用途说明，口令另给。
   * 文件落在 exports/share-<stamp>.dshshare，仍然是 DSHX 信封（口令保护）。
   */
  async exportSingle(id, passphrase, { expiresInDays = 7, note = '' } = {}) {
    this.requireUnlocked();
    if (String(passphrase ?? '').length < 10) {
      throw Object.assign(new Error('分享口令至少 10 位'), { code: 'WEAK_PASSPHRASE' });
    }
    const item = this.get(id, { reveal: true });
    const days = Math.max(1, Math.min(90, Number(expiresInDays) || 7));
    const expiresAt = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
    const payload = {
      schema: SCHEMA_VERSION,
      kind: 'dshvault-share',
      vaultId: this.model.vaultId,
      exportedAt: new Date().toISOString(),
      expiresAt,
      note: String(note ?? '').slice(0, 500),
      title: item.title,
      items: [item],
    };
    await fs.mkdir(this.exportDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(this.exportDir, `share-${stamp}.dshshare`);
    const envelope = await seal(Buffer.from(JSON.stringify(payload), 'utf8'), { pass: passphrase });
    await fs.writeFile(file, envelope);
    this.audit('export-share', { itemId: id, note: `${days} 天` });
    await this.persist();
    return { file, expiresAt, days, title: item.title };
  }

  /** 打开一份分享文件：解出来给面板看，不直接落库。 */
  async readShare(filePath, passphrase) {
    const raw = await fs.readFile(filePath);
    const plaintext = await unseal(raw, { pass: passphrase });
    const payload = JSON.parse(plaintext.toString('utf8'));
    plaintext.fill(0);
    if (payload.kind !== 'dshvault-share') {
      throw Object.assign(new Error('该文件不是有效的分享包'), { code: 'BAD_INPUT' });
    }
    const expired = payload.expiresAt ? Date.parse(payload.expiresAt) < Date.now() : false;
    return {
      title: payload.title,
      note: payload.note ?? '',
      expiresAt: payload.expiresAt ?? null,
      expired,
      exportedAt: payload.exportedAt ?? null,
      items: Array.isArray(payload.items) ? payload.items : [],
    };
  }
}

function summarizeFolders(items, registry = []) {
  const counts = new Map();
  for (const name of registry) counts.set(name, 0);
  for (const item of items) {
    const folder = item.folder || '未分组';
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([folder, count]) => ({ folder, count, empty: count === 0 }))
    .sort((a, b) => b.count - a.count || a.folder.localeCompare(b.folder));
}

/**
 * 到期提醒：面板顶部横条用。只回标题与天数，不含任何机密。
 * buckets: overdue（已过期）/ soon（7 天内）/ later（30 天内）
 */
function summarizeReminders(items, now = Date.now()) {
  const day = 24 * 3600 * 1000;
  const out = [];
  for (const item of items) {
    if (!item.expiresAt) continue;
    const at = Date.parse(item.expiresAt);
    if (!Number.isFinite(at)) continue;
    const days = Math.round((at - now) / day);
    if (days > 30) continue;
    out.push({
      id: item.id,
      title: item.title || '(未命名)',
      expiresAt: item.expiresAt,
      days,
      bucket: days < 0 ? 'overdue' : days <= 7 ? 'soon' : 'later',
    });
  }
  return out.sort((a, b) => a.days - b.days).slice(0, 20);
}

/**
 * 把一段文本里的 otpauth:// 链接抽出来。允许整段是 JSON（key 里带 otpauth 的），
 * 也允许一行一条，甚至粘贴进来的网页文本里夹着几条。
 */
export function parseOtpauthLines(text) {
  const source = String(text ?? '');
  const found = source.match(/otpauth:\/\/[^\s"'<>]+/g) ?? [];
  const out = [];
  for (const link of found) {
    try {
      const url = new URL(link.replace(/^otpauth:\/\//, 'https://'));
      const type = link.slice('otpauth://'.length).split('/')[0].toLowerCase();
      if (type !== 'totp' && type !== 'hotp') continue;
      const rawLabel = decodeURIComponent(url.pathname.replace(/^\//, ''));
      const issuerParam = url.searchParams.get('issuer') ?? '';
      const [labelIssuer, labelAccount] = rawLabel.includes(':')
        ? [rawLabel.slice(0, rawLabel.indexOf(':')), rawLabel.slice(rawLabel.indexOf(':') + 1)]
        : ['', rawLabel];
      const issuer = issuerParam || labelIssuer || '';
      const account = (labelAccount || '').trim();
      out.push({
        issuer,
        username: account.includes('@') ? account : '',
        title: issuer && account ? `${issuer} · ${account}` : issuer || account || 'TOTP',
        secret: (url.searchParams.get('secret') ?? '').toUpperCase().replace(/[^A-Z2-7]/g, ''),
        digits: Math.max(6, Math.min(8, Number(url.searchParams.get('digits')) || 6)),
        period: Math.max(15, Math.min(120, Number(url.searchParams.get('period')) || 30)),
      });
    } catch {
      /* 坏链接跳过，不因为一条烂数据把整批导入废掉 */
    }
  }
  return out;
}

/** 已有标签的去重清单，给「新增时挑一个」用。 */function summarizeTags(items) {
  const counts = new Map();
  for (const item of items) {
    for (const tag of item.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** 条目带了一个不在注册表里的分组 → 自动登记，导入的文件也能落进树里。 */
function ensureFolder(model, name) {
  const folder = String(name ?? '').trim();
  if (!folder) return;
  if (!Array.isArray(model.folders)) model.folders = [];
  if (!model.folders.includes(folder)) model.folders.push(folder);
}
