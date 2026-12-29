/**
 * 会话引导：会话需要某个凭据、而库里还没有（或主人想现在给一个）时，
 * 模型先把除密码以外的信息备好（标题 / 类型 / 地址 / 账号 / 分组 / 标签 / 备注 / 附加行），
 * 在这里挂一条「引导请求」。浏览器在会话输入框上方渲染一张引导卡，
 * 主人只填密码（其余信息可改可不改），点「保存到凭据库」就直接加密落库。
 *
 * 安全边界：
 *  - 引导请求只活在本进程内存里，不落盘、不进会话记录；
 *  - 列表接口只回「模型填好的那些信息」，密码从头到尾只在提交那一次 loopback POST 里出现；
 *  - 密码由主人在浏览器里亲手输入，也可以点「随机生成」让金库用安全随机数填一个；
 *  - 会话放权后，模型可以在请求里写 autoPassword:true，由金库在入库那一刻生成随机强密码，
 *    明文从头到尾不经过模型、不进会话记录；
 *  - 模型拿到的只是 saved / cancelled / timeout 与条目 id。
 */
import { randomUUID } from 'node:crypto';
import { normalizeKind } from './types.js';
import { generatePassword } from './store.js';
import { currentAgent } from './pending.js';

/**
 * 自动生成用的密码规格：20 位、大小写 + 数字，默认不含符号。
 * 有些应用会拒绝特殊字符并提示「非法字符」；需要特殊字符时在请求里传 passwordCharset:'symbols'。
 */
export const AUTO_PASSWORD_OPTIONS = Object.freeze({ length: 20, upper: true, digits: true, symbols: false });

/** 主人可能过一会儿才回来看卡片，给足 5 分钟；工具那边 timeoutMs 还要更长一点。 */
export const GUIDE_TIMEOUT_MS = 5 * 60 * 1000;

const requests = new Map();

function viewOf(entry) {
  return {
    id: entry.id,
    ...entry.draft,
    reason: entry.reason,
    agent: entry.agent || '',
    createdAt: entry.createdAt,
    expiresAt: new Date(entry.expiresAt).toISOString(),
    remainingMs: Math.max(0, entry.expiresAt - Date.now()),
  };
}

/** 引导卡轮询用：只有模型填好的那些信息（不含任何密码）。 */
export function listGuides() {
  return [...requests.values()].map(viewOf);
}

/**
 * 挂一条引导请求。
 * @returns {{id:string, promise:Promise<{outcome:'saved'|'cancelled'|'timeout', result?:object}>}}
 */
export function requestGuide({ draft, reason = '', timeoutMs = GUIDE_TIMEOUT_MS, signal } = {}) {
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const waitMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : GUIDE_TIMEOUT_MS;
  const expiresAt = Date.now() + waitMs;
  let timer = null;
  let resolveOutcome;
  const promise = new Promise((resolve) => {
    resolveOutcome = resolve;
  });
  const entry = {
    id,
    draft,
    reason: String(reason ?? '').slice(0, 300).trim(),
    agent: currentAgent(),
    createdAt,
    expiresAt,
    outcome: null,
    settle(outcome, result) {
      if (entry.outcome) return false;
      entry.outcome = outcome;
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener?.('abort', onAbort);
      requests.delete(id);
      resolveOutcome(result ? { outcome, result } : { outcome });
      return true;
    },
  };
  const onAbort = () => entry.settle('cancelled');
  requests.set(id, entry);
  timer = setTimeout(() => entry.settle('timeout'), waitMs);
  timer.unref?.();
  if (signal) {
    if (signal.aborted) entry.settle('cancelled');
    else signal.addEventListener?.('abort', onAbort, { once: true });
  }
  return { id, promise };
}

/**
 * 把模型给的「其余信息」整理成引导卡的样子：类型、地址、账号、分组、标签、备注、附加行全部就位，
 * 只留密码给主人填。不认识的类型回退到 login；没给的字段留空。
 */
export function buildGuideDraft(store, input = {}) {
  const title = String(input?.title ?? '').trim().slice(0, 120);
  if (!title) throw new Error('title 不能为空');
  const catalog = store?.listTypes?.()?.types ?? [];
  const wanted = String(input?.type ?? '').trim();
  const meta = catalog.find((entry) => entry.id === wanted)
    || catalog.find((entry) => entry.id === 'login')
    || catalog[0]
    || {
      id: 'login', label: '网站登录', icon: '🔑',
      urlLabel: '地址', usernameLabel: '账号', passwordLabel: '密码', extras: [],
    };
  const extras = Array.isArray(meta.extras) ? meta.extras : [];
  const fields = Array.isArray(input?.fields)
    ? input.fields
        /* 账号 / 密码只认专属参数与宿主生成的值，附加行里同名的直接忽略，避免覆盖。 */
        .filter((entry) => entry && entry.key && entry.key !== "password" && entry.key !== "username")
        .map((entry) => {
          const key = String(entry.key).slice(0, 80);
          const known = extras.find((item) => item.key === key);
          return {
            key,
            label: entry.label ? String(entry.label).slice(0, 60) : (known?.label || key),
            kind: normalizeKind(entry.kind ?? known?.kind),
            value: String(entry.value ?? ''),
            secret: entry.secret !== undefined ? entry.secret !== false : Boolean(known?.secret),
          };
        })
        .slice(0, 40)
    : [];
  return {
    title,
    type: meta.id,
    typeLabel: meta.label || meta.id,
    typeIcon: meta.icon || '🔑',
    typeHint: meta.hint || '',
    noSecret: Boolean(meta.noSecret),
    url: String(input?.url ?? '').trim().slice(0, 500),
    urlLabel: meta.urlLabel || '地址',
    username: String(input?.username ?? '').trim().slice(0, 300),
    usernameLabel: meta.usernameLabel || '账号',
    passwordLabel: meta.passwordLabel || '密码',
    folder: String(input?.folder ?? '').trim().slice(0, 60),
    tags: Array.isArray(input?.tags)
      ? input.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 12)
      : [],
    notes: String(input?.notes ?? '').slice(0, 4000),
    fields,
    /* 会话申请「密码留空时由金库随机生成」：卡片上会提示，主人点保存时若没填密码就自动生成。 */
    autoPassword: input?.autoPassword === true,
    /* 自动随机密码用哪套字符集：默认 alnum（仅字母数字，最兼容）；'symbols' 才带特殊符号。 */
    passwordCharset: input?.passwordCharset === 'symbols' ? 'symbols' : 'alnum',
  };
}

/**
 * 主人在引导卡里点了「保存到凭据库」。密码只在这里被写进金库；
 * 保存失败（例如库被锁了）时请求保持挂着，主人可以解锁后再点一次。
 */
export async function submitGuide(id, payload = {}, store) {
  const entry = requests.get(String(id ?? ''));
  if (!entry || entry.outcome) {
    throw Object.assign(new Error('这条凭据引导已失效（可能已保存、取消或超时）'), { code: 'NOT_FOUND' });
  }
  await store.ensureUnlocked();

  const draft = entry.draft;
  const body = payload && typeof payload === 'object' ? payload : {};
  const trimmed = (value, fallback, max) => {
    if (typeof value !== 'string') return fallback;
    const text = value.trim();
    return text ? text.slice(0, max) : fallback;
  };
  const rawOr = (value, fallback, max) => {
    if (typeof value !== 'string') return fallback;
    return value.slice(0, max);
  };
  const ownerPassword = typeof body.password === 'string' ? body.password : '';
  const requestedCharset = body.passwordCharset === 'symbols' || body.passwordCharset === 'alnum'
    ? body.passwordCharset
    : draft.passwordCharset;
  const charset = requestedCharset === 'symbols' ? 'symbols' : 'alnum';
  /* 申请了自动生成、且主人没有亲手填 / 随机生成过 → 入库这一刻由宿主生成强密码。 */
  const autoGenerated = draft.autoPassword === true && ownerPassword.length === 0;
  /* 引导卡里主人手工加的输入行，连同会话备好的附加行一起保存；同名 key 以主人填的为准。 */
  const draftFields = Array.isArray(draft.fields) ? draft.fields : [];
  const addedFields = Array.isArray(body.fields)
    ? body.fields
        .filter((entry) => entry && typeof entry === 'object' && entry.key && entry.key !== 'password' && entry.key !== 'username')
        .map((entry) => ({
          key: String(entry.key).slice(0, 80),
          label: String(entry.label ?? entry.key).slice(0, 60),
          kind: normalizeKind(entry.kind),
          value: String(entry.value ?? '').slice(0, 4000),
          secret: entry.secret !== undefined ? entry.secret !== false : false,
          origin: 'custom',
        }))
    : [];
  const addedByKey = new Map(addedFields.map((entry) => [entry.key, entry]));
  const fields = [
    ...draftFields.map((entry) => {
      const override = addedByKey.get(entry.key);
      if (!override) return entry;
      addedByKey.delete(entry.key);
      return { ...entry, label: override.label, value: override.value, secret: override.secret, kind: override.kind };
    }),
    ...addedByKey.values(),
  ].slice(0, 40);
  const item = {
    title: trimmed(body.title, draft.title, 120) || draft.title,
    type: draft.type,
    url: rawOr(body.url, draft.url, 500).trim(),
    username: rawOr(body.username, draft.username, 300).trim(),
    password: autoGenerated ? generatePassword({ ...AUTO_PASSWORD_OPTIONS, charset }).value : ownerPassword,
    folder: rawOr(body.folder, draft.folder, 60).trim(),
    tags: Array.isArray(body.tags)
      ? body.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 12)
      : draft.tags,
    notes: rawOr(body.notes, draft.notes, 4000),
    fields,
  };

  let saved;
  try {
    saved = await store.save(item);
  } catch (error) {
    /* 保存失败不结算请求：卡片还在，主人解锁或修好之后能再点一次。 */
    throw error;
  }
  store.audit?.('guide-save', { itemId: saved.id, note: autoGenerated ? 'auto-generated' : 'owner-filled' });
  const status = typeof store.status === 'function' ? store.status() : {};
  entry.settle('saved', {
    id: saved.id,
    title: item.title,
    rev: saved.rev,
    itemCount: status.itemCount,
    generated: autoGenerated,
  });
  return { id: saved.id, title: item.title, rev: saved.rev, itemCount: status.itemCount, generated: autoGenerated };
}

/**
 * 会话放权开启时：AI 申请「自动生成随机密码」的引导不弹卡，直接由宿主生成强密码入库。
 * 只服务于 autoPassword 的请求；普通引导与普通写入仍然要主人确认。
 */
export async function autoSaveGuide(draft, store) {
  await store.ensureUnlocked();
  const pending = requestGuide({ draft: { ...draft, autoPassword: true } });
  try {
    return await submitGuide(pending.id, { password: '' }, store);
  } catch (error) {
    cancelGuide(pending.id);
    throw error;
  }
}

/** 主人在引导卡里点了「取消」。 */
export function cancelGuide(id) {
  const entry = requests.get(String(id ?? ''));
  if (!entry) return false;
  return entry.settle('cancelled');
}

/** 锁定 / 卸载时把还挂着的引导请求一律作废，别让会话一直吊着等。 */
export function cancelAllGuides(outcome = 'cancelled') {
  for (const entry of [...requests.values()]) entry.settle(outcome);
}
