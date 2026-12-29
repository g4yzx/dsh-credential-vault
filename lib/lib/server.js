/**
 * The Host half's HTTP surface for the panel: one prefix route under
 * `/api/credential-vault`, POST + JSON in, JSON out.
 *
 * Plaintext leaves the Host only through `reveal` (single field, the panel
 * shows it for a few seconds) and through `copy` (written straight to the
 * system clipboard, so it never enters the page at all). Everything else is
 * masked in `store.list` / `store.get`.
 */
import { writeClipboard } from './dpapi.js';
import { ask, cancelAll, decide, listPending } from './pending.js';
import { generatePassword, totp } from './store.js';
import { scanFolder, importEntries, describeScan } from './importer.js';
import { buildGuideDraft, cancelAllGuides, cancelGuide, listGuides, requestGuide, submitGuide } from './guide.js';
import {
  buildMcpConfigText,
  mcpDisable,
  mcpEnable,
  mcpInstallCodex,
  mcpRotateToken,
  mcpStatus,
  readMcpConfig,
} from './mcp.js';

const PREFIX = '/api/credential-vault';
const BODY_LIMIT = 8 * 1024 * 1024;

/* Clipboard hygiene: the value we put on the clipboard is wiped again after
 * `clipboardSeconds`, and immediately when the vault locks. We only ever clear
 * content we wrote ourselves. */
let clipboardTimer = null;
let clipboardOwned = false;
/* 上一次扫描结果：面板预览完点「导入」时直接用，避免把机密送进浏览器再传回来。 */
let scanCache = null;

function scheduleClipboardClear(seconds) {
  if (clipboardTimer) clearTimeout(clipboardTimer);
  clipboardTimer = setTimeout(() => {
    clipboardTimer = null;
    if (!clipboardOwned) return;
    clipboardOwned = false;
    writeClipboard('').catch(() => {});
  }, Math.max(5, Number(seconds) || 30) * 1000);
  clipboardTimer.unref?.();
}

export function clearVaultClipboard() {
  if (clipboardTimer) clearTimeout(clipboardTimer);
  clipboardTimer = null;
  if (!clipboardOwned) return;
  clipboardOwned = false;
  writeClipboard('').catch(() => {});
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function loopbackOrigin(origin) {
  if (!origin) return true;
  try {
    const { hostname } = new URL(origin);
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

export function registerVaultRoutes(ctx, store) {
  const handler = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const method = String(url.pathname.slice(PREFIX.length + 1) || 'state');

    if (req.method !== 'POST') {
      send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST 请求' });
      return;
    }
    if (!loopbackOrigin(req.headers.origin)) {
      send(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', message: '已拒绝跨站请求' });
      return;
    }

    let args;
    try {
      const raw = await readBody(req);
      args = raw.trim() ? JSON.parse(raw) : {};
    } catch (error) {
      send(res, 400, { ok: false, code: 'BAD_REQUEST', message: error.message });
      return;
    }

    try {
      const data = await dispatch(method, args, store, ctx);
      send(res, 200, { ok: true, data });
    } catch (error) {
      const code = error?.code ?? 'ERROR';
      const status = code === 'VAULT_LOCKED' ? 423
        : code === 'PASSPHRASE_REQUIRED' ? 423
        : code === 'BAD_PASSPHRASE' ? 401
        : code === 'NOT_FOUND' ? 404
        : code === 'REV_CONFLICT' ? 409
        : 400;
      /* 冲突要把当前版本一起回传，面板才能告诉主人「盘上已经是第几版」 */
      const payload = { ok: false, code, message: error?.message ?? String(error) };
      if (error?.current !== undefined) payload.current = error.current;
      if (error?.title !== undefined) payload.title = error.title;
      if (error?.updatedAt !== undefined) payload.updatedAt = error.updatedAt;
      if (error?.scope !== undefined) payload.scope = error.scope;
      send(res, status, payload);
    }
  };

  ctx.effect(() =>
    ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }),
  );
}

function vaultOrigin(ctx) {
  try {
    return ctx?.webServer?.getOrigin?.() ?? '';
  } catch {
    return '';
  }
}

async function dispatch(method, args, store, ctx) {
  switch (method) {
    case 'state':
      return store.status();

    case 'unlock':
      if (store.state === 'unlocked') return store.status();
      await store.unlock(args.passphrase);
      return store.status();

    /* 换保护方式：dpapi ↔ 主密码。切到主密码会顺手删掉本机密钥文件。 */
    case 'setPassphrase':
      return store.setKekMode(args.mode === 'dpapi' ? 'dpapi' : 'passphrase', args.passphrase);

    case 'lock':
      /* mode='hard'：先整库重封成主密码模式再清内存 —— 锁上之后，同一台电脑上的
         别的程序（另一个 dsh 实例、cv 命令行、随手写的脚本）也读不到了。 */
      if (args.mode === 'hard') {
        const hard = await store.lockHard(args.passphrase);
        clearVaultClipboard();
        return { ...store.status(), ...hard };
      }
      store.lock('manual');
      clearVaultClipboard();
      return store.status();

    case 'list':
      return store.list(args);

    case 'get': {
      const item = store.get(args.id, { reveal: args.reveal === true });
      if (args.reveal === true) {
        store.audit('reveal', { itemId: args.id, note: 'full item' });
        await store.persist();
      }
      return item;
    }

    case 'save': {
      const result = await store.save(args.item);
      return { ...result, status: store.status() };
    }

    case 'update':
      return store.update(args.id, args.patch ?? {}, { expectedRev: args.expectedRev });

    /* 分组树：先建、再选；改名会连条目一起改；里面有东西就不许删。 */
    case 'folders':
      return store.listFolders();

    case 'addFolder':
      return store.addFolder(args.name);

    case 'renameFolder':
      return store.renameFolder(args.from, args.to);

    case 'removeFolder':
      return store.removeFolder(args.name);

    case 'types':
      return store.listTypes();

    case 'saveType':
      return store.saveType(args.type ?? args);

    case 'removeType':
      return store.removeType(args.id);

    /* 逐行改：面板的「加一行 / 改一行 / 删一行 / 拖顺序」都走这里，一次写盘 */
    case 'fieldAdd':
      return store.mutateFields(args.id, { add: [args.field ?? args] }, { expectedRev: args.expectedRev });

    case 'fieldUpdate':
      return store.mutateFields(args.id, { update: [{ key: args.key, patch: args.patch ?? {} }] }, { expectedRev: args.expectedRev });

    case 'fieldRemove':
      return store.mutateFields(args.id, { remove: [args.key] }, { expectedRev: args.expectedRev });

    case 'fieldReorder':
      return store.mutateFields(args.id, { order: args.order }, { expectedRev: args.expectedRev });

    case 'delete':
      return store.remove(args.id);

    case 'restore':
      return store.restore(args.id);

    case 'reveal': {
      const field = typeof args.field === 'string' && args.field ? args.field : 'password';
      const value = store.secretOf(args.id, field);
      store.markUsed(args.id);
      store.audit('reveal', { itemId: args.id, field });
      await store.persist();
      return { value, field, expiresIn: store.config.revealSeconds };
    }

    case 'copy': {
      const field = typeof args.field === 'string' && args.field ? args.field : 'password';
      const value = store.secretOf(args.id, field);
      if (!value) throw Object.assign(new Error('该条目没有可复制的内容'), { code: 'EMPTY_FIELD' });
      try {
        await writeClipboard(value);
        clipboardOwned = true;
        scheduleClipboardClear(store.config.clipboardSeconds);
      } catch (error) {
        store.audit('copy', { itemId: args.id, field, ok: false, note: 'clipboard failed' });
        throw Object.assign(new Error(`写剪贴板失败：${error.message}`), { code: 'CLIPBOARD_FAILED' });
      }
      store.markUsed(args.id);
      store.audit('copy', { itemId: args.id, field, note: `clipboard ${store.config.clipboardSeconds}s` });
      await store.persist();
      return { ok: true, field, chars: value.length, ttl: store.config.clipboardSeconds };
    }

    case 'generate':
      return generatePassword(args);

    case 'otp': {
      const secret = store.secretOf(args.id, 'otp');
      if (!secret) throw Object.assign(new Error('该条目未配置 TOTP'), { code: 'NO_OTP' });
      store.audit('otp', { itemId: args.id });
      return totp(secret, { digits: args.digits, period: args.period });
    }

    case 'health':
      return store.health();

    /* 泄露比对：只发 5 位哈希前缀，回包不含任何明文 */
    case 'breachCheck':
      return store.breachCheck({
        online: args.online,
        corpus: args.corpus,
        proxy: args.proxy,
      });

    /* 设置项：白名单落盘，锁着不许改 */
    case 'settings':
      return store.settings();

    case 'saveSettings':
      return store.saveSettings(args.patch ?? args);

    /* ---------------- 外部 Agent 接入（MCP over Streamable HTTP） ---------------- */
    case 'mcpStatus':
      return mcpStatus(store, vaultOrigin(ctx));

    case 'mcpEnable':
      store.requireUnlocked();
      return mcpEnable(store, vaultOrigin(ctx));

    case 'mcpDisable':
      store.requireUnlocked();
      return mcpDisable(store, vaultOrigin(ctx));

    case 'mcpRotate':
      store.requireUnlocked();
      return mcpRotateToken(store, vaultOrigin(ctx));

    case 'mcpCopy': {
      store.requireUnlocked();
      const config = await readMcpConfig(store);
      if (config.enabled !== true || !config.token) {
        throw Object.assign(new Error('请先启用外部 Agent 接入'), { code: 'MCP_DISABLED' });
      }
      const format = ['json', 'toml', 'url'].includes(args.format) ? args.format : 'json';
      const text = buildMcpConfigText(config, vaultOrigin(ctx), format);
      try {
        await writeClipboard(text);
        clipboardOwned = true;
        scheduleClipboardClear(store.config.clipboardSeconds);
      } catch (error) {
        throw Object.assign(new Error(`写剪贴板失败：${error.message}`), { code: 'CLIPBOARD_FAILED' });
      }
      store.audit('mcp-copy', { note: format });
      await store.persist();
      return { ok: true, format, chars: text.length, ttl: store.config.clipboardSeconds };
    }

    case 'mcpInstallCodex':
      store.requireUnlocked();
      return mcpInstallCodex(store, vaultOrigin(ctx));

    /* 备份回滚：列清单只回统计，回滚本身不传内容 */
    case 'backups':
      return store.listBackups();

    case 'restoreBackup':
      return store.restoreBackup(args.name);

    /* 会话请求写入：挂着的请求给面板看（只有标题+摘要，没有密码），主人点完就结账。 */
    case 'pending':
      return { items: listPending() };

    /* 仅开发/截图用：没有真会话时也能看到确认弹窗。默认关闭，靠环境变量打开。 */
    case 'devPending': {
      if (process.env.DSH_CREDENTIAL_VAULT_DEV !== '1') {
        throw Object.assign(new Error('devPending 只在 DSH_CREDENTIAL_VAULT_DEV=1 时可用'), { code: 'NOT_FOUND' });
      }
      const title = String(args.title || '演示：会话请求保存');
      const kind = ['save', 'update', 'delete', 'field'].includes(args.kind) ? args.kind : 'save';
      ask({
        kind,
        title,
        summary: String(args.summary || '地址 https://example.com · 账号 ag*** · 密码 17 位（内容隐藏） · 分组 测试'),
        agent: typeof args.agent === 'string' && args.agent ? args.agent : undefined,
      }).then(async (outcome) => {
        store.audit('dev-pending', { note: outcome });
        /* 演示用：只让弹窗出现，允许之后不真的改库，免得把演示数据搅乱 */
        if (outcome === 'allow' && kind === 'save') {
          await store.save({ title, username: 'demo-user', password: '', folder: '测试', notes: 'devPending 演示' });
        }
      });
      return { items: listPending() };
    }

    case 'decide': {
      if (typeof args.id !== 'string' || !args.id) throw new Error('id 不能为空');
      const ok = decide(args.id, args.allow === true);
      if (!ok) throw Object.assign(new Error('该请求已失效（可能已超时）'), { code: 'NOT_FOUND' });
      return { id: args.id, allowed: args.allow === true };
    }

    /* 会话引导：卡片轮询 / 提交 / 取消。密码只在 guideSubmit 的请求体里过这一趟。 */
    case 'guideList':
      return { items: listGuides() };

    case 'guideSubmit':
      return submitGuide(args.id, args.draft ?? args, store);

    case 'guideCancel':
      return { id: args.id, cancelled: cancelGuide(args.id) };

    /* 仅开发/截图用：没有真会话时也能看到引导卡。默认关闭，靠环境变量打开。 */
    case 'devGuide': {
      if (process.env.DSH_CREDENTIAL_VAULT_DEV !== '1') {
        throw Object.assign(new Error('devGuide 只在 DSH_CREDENTIAL_VAULT_DEV=1 时可用'), { code: 'NOT_FOUND' });
      }
      cancelAllGuides('cancelled');
      const draft = buildGuideDraft(store, { ...args, title: String(args.title || '演示：会话引导填密码') });
      requestGuide({
        draft,
        reason: String(args.reason || '这个会话需要它来继续下一步；主人只需在下面填密码，其余信息已经帮你备好。'),
      });
      return { items: listGuides() };
    }

    case 'policy':
      return store.setPolicy(args.id, args.agentPolicy);

    /* 目录导入：先扫形状、只回标题，确认后再落库。机密不经过浏览器。 */
    case 'scan': {
      const scanned = scanFolder(args.path ?? store.root, { source: args.path });
      scanCache = scanned;
      return describeScan(scanned);
    }

    case 'importFolder': {
      const scanned = scanCache ?? scanFolder(args.path ?? store.root, { source: args.path });
      const result = await importEntries(store, scanned);
      store.audit('import-folder', { note: `${scanned.root} → +${result.added.length}` });
      await store.persist();
      return { ...result, root: scanned.root, status: store.status() };
    }

    case 'audit':
      return { entries: store.auditLog(args.limit) };

    case 'export':
      return store.exportBundle(args.passphrase, { includeTrash: args.includeTrash === true });

    case 'import':
      if (typeof args.path !== 'string' || !args.path) {
        throw Object.assign(new Error('请填写备份文件路径'), { code: 'BAD_REQUEST' });
      }
      return store.importBundle(args.path, args.passphrase, { mode: args.mode === 'update' ? 'update' : 'skip' });

    case 'bulk':
      return store.bulk(args.ids, {
        action: args.action,
        folder: args.folder,
        tag: args.tag,
      });

    case 'reminders':
      return { reminders: store.list({}).reminders };

    case 'importOtpauth': {
      const result = await store.importOtpauth(String(args.text ?? ''), {
        mode: args.mode === 'new' ? 'new' : 'merge',
      });
      return { ...result, status: store.status() };
    }

    case 'exportSingle': {
      const item = store.get(String(args.id ?? ''), { reveal: false });
      const result = await store.exportSingle(item.id, args.passphrase, {
        expiresInDays: args.expiresInDays,
        note: args.note,
      });
      return result;
    }

    case 'readShare':
      return store.readShare(String(args.path ?? ''), args.passphrase);

    case 'importFile':
      return store.saveFileFile(String(args.source ?? ''), {
        title: args.title,
        folder: args.folder,
        notes: args.notes,
      });

    case 'materialize':
      return store.materializeFile(String(args.id ?? ''), String(args.field ?? ''), {
        ttlSeconds: args.ttlSeconds,
      });

    case 'clearTemp':
      await store.clearTempFiles();
      return { ok: true };

    case 'vaults':
      return store.listVaults();

    case 'switchVault': {
      /* 锁着的时候不许换库：换库会重新 init，等于把锁绕过去 */
      store.requireUnlocked();
      const result = await store.switchTo(String(args.root ?? ''));
      scanCache = null;
      return result;
    }

    case 'createVault': {
      store.requireUnlocked();
      const result = await store.createVault(String(args.name ?? ''));
      scanCache = null;
      return result;
    }

    default:
      throw Object.assign(new Error(`未知接口 ${method}`), { code: 'UNKNOWN_METHOD' });
  }
}
