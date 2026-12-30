/**
 * 外部 Agent 接入（MCP over Streamable HTTP）。
 *
 * 给 Codex 这类外部 Agent 一个调用同一个凭据库的通道：
 *  - 在本机 DSH 的 webServer 上挂一条独立路由 `/api/credential-vault-mcp`（auth: anonymous，
 *    但 handler 自己校验 Bearer 令牌 / ?token=，令牌保存在库目录 mcp.json，只有主人能开关/轮换）；
 *  - 工具定义复用 `registerVaultTools`，所以权限边界完全一样：读只给掩码、密码只进系统剪贴板、
 *    写入/修改/删除仍走 pending 授权卡（会话放权只覆盖 autoPassword 自动随机密码）；
 *  - 外部调用在 AsyncLocalStorage 里打上「外部 Agent」标签，授权卡上会标明来源。
 *
 * 协议：MCP Streamable HTTP，JSON-RPC 2.0。只支持 POST（JSON 响应）和 DELETE（结束会话），
 * GET 的 SSE 流不提供（返回 405，MCP 规范允许）。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { registerVaultTools } from './tools.js';
import { runWithAgent } from './pending.js';

export const MCP_PATH = '/api/credential-vault-mcp';
const MCP_CONFIG_FILE = 'mcp.json';
const BODY_LIMIT = 1024 * 1024;
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST_PROTOCOL = '2025-06-18';
const SERVER_NAME = 'credential-vault';
const SERVER_VERSION = '0.5.3';
const CODEX_SECTION = '[mcp_servers.credential_vault]';
const CODEX_COMMENT = '# 凭据管理（credential-vault）的本地 MCP 接入';

const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  enabled: false,
  token: '',
  origin: '',
  createdAt: '',
  updatedAt: '',
});

function normalizeOrigin(origin) {
  return String(origin ?? '').trim().replace(/\/+$/, '');
}

function newToken() {
  return randomBytes(32).toString('base64url');
}

function configPath(store) {
  return path.join(store.root, MCP_CONFIG_FILE);
}

/** 读外部接入配置（不存在或损坏就当未启用）。 */
export async function readMcpConfig(store) {
  try {
    const raw = await fs.readFile(configPath(store), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_CONFIG,
      enabled: parsed?.enabled === true,
      token: typeof parsed?.token === 'string' ? parsed.token : '',
      origin: typeof parsed?.origin === 'string' ? parsed.origin : '',
      createdAt: typeof parsed?.createdAt === 'string' ? parsed.createdAt : '',
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

async function writeMcpConfig(store, config) {
  const file = configPath(store);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.mkdir(store.root, { recursive: true });
  await fs.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, file);
}

async function record(store, action, note = '') {
  try {
    store.audit?.(action, note ? { note } : {});
    if (typeof store.persist === 'function') await store.persist();
  } catch {
    /* 审计失败不影响接入本身 */
  }
}

function statusOf(config, origin) {
  const base = normalizeOrigin(origin) || normalizeOrigin(config.origin);
  const hasToken = Boolean(config.token);
  return {
    enabled: config.enabled === true && hasToken,
    hasToken,
    url: base ? `${base}${MCP_PATH}` : '',
    endpointPath: MCP_PATH,
    tokenTail: hasToken ? config.token.slice(-4) : '',
    createdAt: config.createdAt || '',
    updatedAt: config.updatedAt || '',
    file: MCP_CONFIG_FILE,
  };
}

/** 面板用：只回状态与令牌尾号，不回完整令牌。 */
export async function mcpStatus(store, origin = '') {
  const config = await readMcpConfig(store);
  return {
    ...statusOf(config, origin),
    agentDelegate: store.agentDelegated?.() === true,
  };
}

/** 开启外部接入；第一次开会随机生成令牌并记下当前端口。 */
export async function mcpEnable(store, origin = '') {
  const config = await readMcpConfig(store);
  const now = new Date().toISOString();
  if (!config.token) config.token = newToken();
  config.enabled = true;
  config.origin = normalizeOrigin(origin) || config.origin;
  config.createdAt = config.createdAt || now;
  config.updatedAt = now;
  await writeMcpConfig(store, config);
  await record(store, 'mcp-enable', '');
  return statusOf(config, origin);
}

/** 关闭外部接入：路由立刻拒绝所有带旧令牌的请求，令牌保留以便再次开启。 */
export async function mcpDisable(store, origin = '') {
  const config = await readMcpConfig(store);
  config.enabled = false;
  config.origin = normalizeOrigin(origin) || config.origin;
  config.updatedAt = new Date().toISOString();
  await writeMcpConfig(store, config);
  await record(store, 'mcp-disable', '');
  return statusOf(config, origin);
}

/** 轮换令牌：旧令牌立刻失效，开关状态不变。 */
export async function mcpRotateToken(store, origin = '') {
  const config = await readMcpConfig(store);
  const now = new Date().toISOString();
  config.token = newToken();
  config.origin = normalizeOrigin(origin) || config.origin;
  config.createdAt = config.createdAt || now;
  config.updatedAt = now;
  await writeMcpConfig(store, config);
  await record(store, 'mcp-rotate', '');
  return statusOf(config, origin);
}

/** 带令牌的完整地址（只放进剪贴板或 Codex 配置文件，不进对话）。 */
export function mcpUrlWithToken(config, origin = '') {
  const base = normalizeOrigin(origin) || normalizeOrigin(config.origin);
  if (!base || !config.token) return '';
  return `${base}${MCP_PATH}?token=${encodeURIComponent(config.token)}`;
}

/** 生成给不同客户端粘贴的配置文本。 */
export function buildMcpConfigText(config, origin = '', format = 'json') {
  const withToken = mcpUrlWithToken(config, origin);
  if (format === 'url') return withToken;
  if (format === 'toml') {
    return [
      CODEX_COMMENT,
      CODEX_SECTION,
      `url = ${JSON.stringify(withToken)}`,
    ].join('\n') + '\n';
  }
  return JSON.stringify({
    mcpServers: {
      'credential-vault': {
        type: 'streamable-http',
        url: withToken,
      },
    },
  }, null, 2) + '\n';
}

function codexConfigPath() {
  return process.env.CREDENTIAL_VAULT_CODEX_CONFIG
    ? process.env.CREDENTIAL_VAULT_CODEX_CONFIG
    : path.join(os.homedir(), '.codex', 'config.toml');
}

/** 在 TOML 文本里写入或替换 `[mcp_servers.credential_vault]` 节，其余内容原样保留。 */
function upsertCodexSection(text, sectionLine, block) {
  const source = String(text ?? '');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const blockLines = block.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  const headerIndex = lines.findIndex((line) => line.trim() === sectionLine);
  if (headerIndex >= 0) {
    let end = headerIndex + 1;
    while (end < lines.length && !/^\s*\[/.test(lines[end])) end += 1;
    const before = lines.slice(0, headerIndex);
    while (before.length && before[before.length - 1].trim() === '') before.pop();
    const after = lines.slice(end);
    while (after.length && after[0].trim() === '') after.shift();
    const out = before.length ? [...before, '', ...blockLines] : [...blockLines];
    if (after.length) out.push('', ...after);
    return `${out.join(eol)}${eol}`;
  }
  const trimmed = source.replace(/\s+$/, '');
  return `${trimmed ? `${trimmed}${eol}${eol}` : ''}${blockLines.join(eol)}${eol}`;
}

/** 一键把当前凭据库写进 Codex 配置（先备份原文件）。只在主人点按钮时调用。 */
export async function mcpInstallCodex(store, origin = '') {
  const config = await readMcpConfig(store);
  if (config.enabled !== true || !config.token) {
    throw Object.assign(new Error('请先启用外部 Agent 接入，再写入 Codex 配置'), { code: 'MCP_DISABLED' });
  }
  const withToken = mcpUrlWithToken(config, origin);
  if (!withToken) throw Object.assign(new Error('无法确定 DSH 端口，请稍后重试'), { code: 'MCP_NO_ORIGIN' });
  const target = codexConfigPath();
  let previous = '';
  let existed = false;
  try {
    previous = await fs.readFile(target, 'utf8');
    existed = true;
  } catch {
    /* 没有旧配置就新建 */
  }
  let backup = '';
  if (existed) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    backup = `${target}.bak-${stamp}`;
    await fs.copyFile(target, backup);
  }
  const block = `${CODEX_SECTION}\nurl = ${JSON.stringify(withToken)}`;
  const next = upsertCodexSection(previous, CODEX_SECTION, block);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, next, 'utf8');
  await record(store, 'mcp-codex-config', existed ? 'updated' : 'created');
  return {
    ok: true,
    path: target,
    backup,
    section: CODEX_SECTION,
    note: '已写入 Codex 配置；重启 Codex（或重新加载配置）后出现 credential_vault 工具。',
  };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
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
        reject(Object.assign(new Error('request body too large'), { code: 'BODY_TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
}

function originAllowed(origin) {
  if (!origin) return true;
  try {
    return isLoopbackHost(new URL(origin).hostname);
  } catch {
    return false;
  }
}

function presentedToken(req, url) {
  const header = req.headers?.authorization;
  if (typeof header === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match) return match[1].trim();
  }
  return url.searchParams.get('token') || '';
}

function tokenMatches(expected, presented) {
  if (!expected || !presented || expected.length !== presented.length) return false;
  const a = createHash('sha256').update(expected).digest();
  const b = createHash('sha256').update(presented).digest();
  return timingSafeEqual(a, b);
}

/** 让外部 Agent 看到工具清单：复用 DSH 侧的工具定义。 */
export function collectVaultToolDefs(store, deps = {}) {
  const defs = new Map();
  const capture = {
    tools: {
      register(definition) {
        defs.set(definition.name, definition);
        return () => {};
      },
    },
  };
  registerVaultTools(capture, store, deps);
  return defs;
}

function toolResultText(def, args, value) {
  let rendered = '';
  try {
    const blocks = def.output?.render?.(args, value);
    if (Array.isArray(blocks)) {
      rendered = blocks.map((block) => (block && typeof block.text === 'string' ? block.text : '')).filter(Boolean).join('\n');
    }
  } catch {
    rendered = '';
  }
  let json = '';
  try {
    json = JSON.stringify(value);
  } catch {
    json = '';
  }
  const text = rendered && json ? `${rendered}\n\n${json}` : (rendered || json || '');
  return text;
}

const INSTRUCTIONS = [
  '这是本机「凭据管理」加密凭据库给外部 Agent 的入口。',
  '需要账号密码时先用 vault_list 找到条目（它会列出每条可复制的字段 key、标签、是否机密、是否有值），再用 vault_copy 把值直接放进系统剪贴板（值不会返回给你，也不要在命令或回复里索要明文）；',
  'vault_copy 不传 field 时自动取主密码，主密码为空时自动取第一个有值的机密字段（如 SSH 私钥的 private、多库条目里的登录服密码）；要别的字段就传 field，key 或标签都行（vault_list 里列出的都能用），备注/地址传 notes / url；',
  '一次性验证码用 vault_otp。新增凭据用 vault_guide（请主人在 DSH 窗口的引导卡里填写/随机生成密码）或 vault_save；',
  '所有写入、修改、删除与字段改动都必须等主人在 DSH 的授权卡上点「允许」；',
  '如果主人已开启「会话放权」，vault_guide / vault_save / vault_update 里传 autoPassword:true 会由金库随机生成 20 位强密码直接入库（默认只含大小写字母+数字，兼容性好；目标应用明确要求特殊字符时可加 passwordCharset:"symbols"），明文同样不回给你。绝不要自己编造密码。',
].join('');

/**
 * 创建 MCP HTTP handler；测试里可以直接挂到临时 http server 上。
 * @param {object} store VaultStore
 * @param {Map<string, object>} [defs] collectVaultToolDefs 的结果
 */
export function createMcpHandler(store, defs = collectVaultToolDefs(store)) {
  const sessions = new Map();
  const sessionAgent = (req) => {
    const id = req.headers?.['mcp-session-id'];
    if (typeof id === 'string' && sessions.has(id)) return sessions.get(id).agent;
    return '外部 Agent';
  };

  const handleMessage = async (message, ctx) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const isNotification = message.id === undefined || message.id === null;
    const id = message.id ?? null;
    const method = typeof message.method === 'string' ? message.method : '';
    if (message.jsonrpc !== '2.0' || !method) {
      return isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
    }
    if (method.startsWith('notifications/')) return null;
    try {
      if (method === 'initialize') {
        const params = message.params && typeof message.params === 'object' ? message.params : {};
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : LATEST_PROTOCOL;
        const clientName = typeof params.clientInfo?.name === 'string' && params.clientInfo.name
          ? params.clientInfo.name.slice(0, 60)
          : '';
        const sessionId = randomUUID();
        sessions.set(sessionId, { agent: clientName ? `外部 Agent（${clientName}）` : '外部 Agent' });
        while (sessions.size > 200) sessions.delete(sessions.keys().next().value);
        ctx.newSessionId = sessionId;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
            instructions: INSTRUCTIONS,
          },
        };
      }
      if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
      if (method === 'tools/list') {
        const tools = [...defs.values()].map((def) => ({
          name: def.name,
          description: def.description || '',
          inputSchema: def.parameters || { type: 'object', properties: {} },
        }));
        return { jsonrpc: '2.0', id, result: { tools } };
      }
      if (method === 'tools/call') {
        const params = message.params && typeof message.params === 'object' ? message.params : {};
        const name = typeof params.name === 'string' ? params.name : '';
        const def = defs.get(name);
        if (!def) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: `未知工具：${name || '(空)'}` } };
        }
        const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? params.arguments
          : {};
        const agent = sessionAgent(ctx.req);
        try {
          const value = await runWithAgent(agent, () => def.execute(args, { signal: ctx.signal }));
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: toolResultText(def, args, value) }],
              isError: false,
            },
          };
        } catch (error) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `工具执行失败：${error?.message ?? String(error)}` }],
              isError: true,
            },
          };
        }
      }
      return isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (error) {
      return isNotification ? null : {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: error?.message ?? String(error) },
      };
    }
  };

  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const remote = req.socket?.remoteAddress || '';
    if (remote && !(remote === '::1' || remote === '127.0.0.1' || remote === '::ffff:127.0.0.1')) {
      sendJson(res, 403, { error: 'forbidden', message: '只接受本机回环地址的请求' });
      return;
    }
    if (!originAllowed(req.headers?.origin)) {
      sendJson(res, 403, { error: 'forbidden_origin', message: '已拒绝跨站请求' });
      return;
    }
    const config = await readMcpConfig(store);
    if (config.enabled !== true || !config.token) {
      sendJson(res, 403, { error: 'mcp_disabled', message: '外部 Agent 接入未启用' });
      return;
    }
    const presented = presentedToken(req, url);
    if (!tokenMatches(config.token, presented)) {
      res.writeHead(401, {
        'content-type': 'application/json; charset=utf-8',
        'www-authenticate': 'Bearer realm="credential-vault"',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify({ error: 'unauthorized', message: '令牌无效' }));
      return;
    }
    if (req.method === 'GET') {
      res.writeHead(405, { allow: 'POST, DELETE', 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'method_not_allowed', message: '不支持 SSE 流，请用 POST 发送 JSON-RPC' }));
      return;
    }
    if (req.method === 'DELETE') {
      const id = req.headers?.['mcp-session-id'];
      if (typeof id === 'string') sessions.delete(id);
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST, DELETE' });
      res.end();
      return;
    }
    let payload;
    try {
      const raw = await readBody(req);
      payload = JSON.parse(raw);
    } catch (error) {
      const code = error?.code === 'BODY_TOO_LARGE' ? 413 : 400;
      sendJson(res, code, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    const isBatch = Array.isArray(payload);
    const messages = isBatch ? payload : [payload];
    const responses = [];
    const ctx = { req, res, signal: controller.signal, newSessionId: '' };
    for (const message of messages) {
      const response = await handleMessage(message, ctx);
      if (response) responses.push(response);
    }
    if (!responses.length) {
      res.writeHead(202, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    const extra = ctx.newSessionId ? { 'mcp-session-id': ctx.newSessionId } : {};
    sendJson(res, 200, isBatch ? responses : responses[0], extra);
  };
}

/** 在 DSH webServer 上注册 MCP 路由（anonymous，由 handler 自己校验令牌）。 */
export function registerVaultMcp(ctx, store, deps = {}) {
  const defs = collectVaultToolDefs(store, deps);
  const handler = createMcpHandler(store, defs);
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: MCP_PATH,
      handler,
      auth: 'anonymous',
    }),
  );
}
