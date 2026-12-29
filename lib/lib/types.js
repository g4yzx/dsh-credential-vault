/* 凭据「类型模板」：决定新建/编辑表单里出现哪些行、怎么称呼它们。
 *
 * 设计取舍：
 * 1. 类型只是「表单模板 + 显示标签」，不改数据模型：通用字段仍然是
 *    title / url / username / password / notes / otp / folder / tags，
 *    额外的行全部落进 fields[]（key 是稳定英文 id，label 是给人看的名字）。
 *    这样老条目、导入进来的条目都不用迁移。
 * 2. 内置类型在这里写死（跟着插件升级），自定义类型存在金库里
 *    （model.types），跟着加密库一起走、一起导出。
 * 3. 老数据里的 type 可能是 key/server/web/api 这类历史值，用 ALIAS 归一到
 *    内置类型上，图标和标签才对得上。
 */

/** 一行数据的展示类型：决定编辑时用什么控件、详情里怎么显示。 */
export const FIELD_KINDS = ['text', 'multiline', 'url', 'email', 'date', 'bool', 'file'];

const KIND_SET = new Set(FIELD_KINDS);

export function normalizeKind(value) {
  const raw = String(value ?? '').toLowerCase();
  return KIND_SET.has(raw) ? raw : 'text';
}

/** 额外字段的定义：key 稳定、label 给人看、其余是渲染提示。 */
function extra(key, label, options = {}) {
  const multiline = options.multiline === true;
  return {
    key,
    label,
    secret: options.secret === true,
    multiline,
    /* 老类型定义里没有 kind，靠 multiline 推一次，写回时就能落下明确的 kind */
    kind: normalizeKind(options.kind ?? (multiline ? 'multiline' : 'text')),
    placeholder: options.placeholder ? String(options.placeholder).slice(0, 120) : '',
  };
}

/** 「＋ 添加一行」的预设：点一下就知道这一行该叫什么、该怎么显示。 */
export const FIELD_PRESETS = [
  { id: 'text', label: '一行文字', kind: 'text', secret: false, placeholder: '填写内容' },
  { id: 'secret', label: '密钥 / 令牌', kind: 'text', secret: true, placeholder: '打码显示，只有点开才看见' },
  { id: 'url', label: '网址', kind: 'url', secret: false, placeholder: 'https://…' },
  { id: 'email', label: '邮箱', kind: 'email', secret: false, placeholder: 'me@example.com' },
  { id: 'phone', label: '手机 / 电话', kind: 'text', secret: false, placeholder: '138…' },
  { id: 'port', label: '端口', kind: 'text', secret: false, placeholder: '22' },
  { id: 'multiline', label: '多行备注', kind: 'multiline', secret: false, placeholder: '一段说明、几条命令' },
  { id: 'date', label: '日期', kind: 'date', secret: false, placeholder: '' },
  { id: 'bool', label: '开关', kind: 'bool', secret: false, placeholder: '' },
  { id: 'file', label: '文件', kind: 'file', secret: true, placeholder: '' },
];

/** 内置类型：大众常用的一批，够覆盖网站、服务器、云、支付、设备这些场景。 */
export const BUILTIN_TYPES = [
  {
    id: 'login',
    label: '网站登录',
    icon: '🔑',
    hint: '单站点账号密码，覆盖绝大多数网站登录',
    urlLabel: '地址',
    usernameLabel: '账号',
    passwordLabel: '密码',
    extras: [extra('recovery', '备用码', { secret: true, multiline: true, placeholder: '恢复码 / 备用邮箱 / 安全问题答案' })],
  },
  {
    id: 'apikey',
    label: 'API 密钥',
    icon: '🧩',
    hint: '服务商提供的 Key / Secret，用于接口调用',
    urlLabel: '文档 / 控制台地址',
    usernameLabel: '账号',
    passwordLabel: 'API Key',
    extras: [
      extra('service', '服务商', { placeholder: 'OpenAI / 阿里云 / Stripe' }),
      extra('secret', 'Secret Key', { secret: true }),
      extra('scope', '权限范围', { placeholder: 'read-only / 全权限' }),
    ],
  },
  {
    id: 'token',
    label: '访问令牌',
    icon: '🎫',
    hint: '长期或短期访问令牌',
    urlLabel: '用途地址',
    usernameLabel: '账号',
    passwordLabel: '令牌',
    extras: [
      extra('scope', '权限范围'),
      extra('expires', '有效期至', { placeholder: '2026-12-31' }),
    ],
  },
  {
    id: 'ssh',
    label: '服务器 SSH',
    icon: '🖥️',
    hint: 'Linux / 云主机登录，含端口与 sudo 凭据',
    urlLabel: '主机',
    usernameLabel: '用户名',
    passwordLabel: '密码',
    extras: [
      extra('port', '端口', { placeholder: '22' }),
      extra('sudo', 'sudo 密码', { secret: true }),
      extra('keyfile', '私钥位置', { placeholder: '~/.ssh/id_ed25519' }),
    ],
  },
  {
    id: 'database',
    label: '数据库',
    icon: '🗄️',
    hint: 'MySQL / PostgreSQL / Redis / MongoDB 连接信息',
    urlLabel: '主机',
    usernameLabel: '用户名',
    passwordLabel: '密码',
    extras: [
      extra('port', '端口', { placeholder: '3306' }),
      extra('engine', '类型', { placeholder: 'MySQL / PostgreSQL / Redis' }),
      extra('database', '库名'),
    ],
  },
  {
    id: 'key',
    label: '私钥 / 证书',
    icon: '📄',
    hint: 'SSH 私钥、PEM、PFX 等长文本证书材料',
    urlLabel: '用途',
    usernameLabel: '备注名',
    passwordLabel: '口令',
    extras: [
      extra('private', '私钥 / 证书', { secret: true, multiline: true }),
      extra('public', '公钥 / 证书链', { multiline: true }),
    ],
  },
  {
    id: 'file',
    label: '文件凭据',
    icon: '📎',
    hint: '挂载任意文件，使用时释放到临时目录',
    urlLabel: '用途',
    usernameLabel: '备注名',
    passwordLabel: '解压 / 打开口令',
    extras: [],
  },
  {
    id: 'mail',
    label: '邮箱',
    icon: '📧',
    hint: '邮箱账号，含收发服务器配置',
    urlLabel: '网页版地址',
    usernameLabel: '邮箱地址',
    passwordLabel: '密码 / 授权码',
    extras: [
      extra('smtp', 'SMTP', { placeholder: 'smtp.example.com:465' }),
      extra('imap', 'IMAP', { placeholder: 'imap.example.com:993' }),
      extra('recovery', '备用邮箱 / 恢复码', { secret: true }),
    ],
  },
  {
    id: 'cloud',
    label: '云平台',
    icon: '☁️',
    hint: '云服务商控制台账号与访问密钥',
    urlLabel: '控制台地址',
    usernameLabel: '登录账号',
    passwordLabel: '登录密码',
    extras: [
      extra('accountid', '账号 ID'),
      extra('accesskey', 'AccessKey ID'),
      extra('secretkey', 'AccessKey Secret', { secret: true }),
      extra('region', '常用区域', { placeholder: 'cn-hangzhou' }),
    ],
  },
  {
    id: 'card',
    label: '银行卡 / 支付',
    icon: '💳',
    hint: '卡号、有效期与安全码',
    urlLabel: '网银 / 商户后台',
    usernameLabel: '持卡人',
    passwordLabel: '查询密码 / PIN',
    extras: [
      extra('number', '卡号', { secret: true }),
      extra('expiry', '有效期', { placeholder: 'MM/YY' }),
      extra('cvv', 'CVV', { secret: true }),
      extra('billing', '账单地址', { multiline: true }),
    ],
  },
  {
    id: 'wifi',
    label: '无线网络',
    icon: '📶',
    hint: '无线网络接入信息',
    urlLabel: '位置',
    usernameLabel: '备注',
    passwordLabel: '密码',
    extras: [
      extra('ssid', 'SSID'),
      extra('security', '加密方式', { placeholder: 'WPA2 / WPA3' }),
    ],
  },
  {
    id: 'device',
    label: '路由器 / 设备',
    icon: '🛰️',
    hint: '路由器、NAS、摄像头、UPS 等设备管理账号',
    urlLabel: '管理地址',
    usernameLabel: '管理账号',
    passwordLabel: '管理密码',
    extras: [
      extra('port', '端口'),
      extra('model', '型号'),
      extra('serial', '序列号 / SN', { secret: true }),
    ],
  },
  {
    id: 'git',
    label: '代码托管',
    icon: '🐙',
    hint: '代码托管平台账号与访问令牌',
    urlLabel: '仓库地址',
    usernameLabel: '用户名',
    passwordLabel: '密码',
    extras: [
      extra('pat', 'Personal Access Token', { secret: true }),
      extra('sshurl', 'SSH 克隆地址', { placeholder: 'git@github.com:me/repo.git' }),
    ],
  },
  {
    id: 'domain',
    label: '域名 / DNS',
    icon: '🌐',
    hint: '域名注册商账号与 DNS 接口凭据',
    urlLabel: '注册商 / DNS 面板',
    usernameLabel: '账号',
    passwordLabel: '密码',
    extras: [
      extra('registrar', '注册商', { placeholder: '阿里云 / Cloudflare' }),
      extra('apikey', 'API Token', { secret: true }),
      extra('expires', '到期日', { placeholder: '2027-03-01' }),
    ],
  },
  {
    id: 'social',
    label: '社交 / 即时通讯',
    icon: '💬',
    hint: '即时通讯与社交平台账号',
    urlLabel: '主页地址',
    usernameLabel: '账号 / 手机号',
    passwordLabel: '密码',
    extras: [
      extra('phone', '绑定手机'),
      extra('email', '绑定邮箱'),
      extra('recovery', '备用码', { secret: true, multiline: true }),
    ],
  },
  {
    id: 'note',
    label: '纯备注',
    icon: '📝',
    hint: '不含账号密码，仅记录文字信息',
    urlLabel: '相关地址',
    usernameLabel: '—',
    passwordLabel: '—',
    extras: [],
    noSecret: true,
  },
];

/** 老数据里的 type 值归一到内置类型，图标和标签才对得上。 */
export const TYPE_ALIAS = {
  web: 'login',
  account: 'login',
  api: 'apikey',
  server: 'ssh',
  host: 'ssh',
  bank: 'card',
  network: 'wifi',
  repo: 'git',
  cert: 'key',
  text: 'note',
};

const BY_ID = new Map(BUILTIN_TYPES.map((type) => [type.id, type]));

export function canonicalTypeId(id) {
  const raw = String(id ?? '').trim();
  if (!raw) return 'login';
  if (BY_ID.has(raw)) return raw;
  const alias = TYPE_ALIAS[raw];
  if (alias && BY_ID.has(alias)) return alias;
  return raw;
}

/** 没有对应定义时给一个兜底模板，保证表单永远能渲染。 */
export function fallbackType(id) {
  const raw = String(id ?? '').trim() || 'login';
  return {
    id: raw,
    label: raw,
    icon: '🔑',
    hint: '',
    urlLabel: '地址',
    usernameLabel: '账号',
    passwordLabel: '密码',
    extras: [],
    custom: true,
    orphan: true,
  };
}

export function builtinType(id) {
  return BY_ID.get(canonicalTypeId(id)) ?? null;
}

/* ---------- 自定义类型 ---------- */

const ICON_POOL = ['🔧', '🧰', '🗝️', '📦', '🧾', '🪪', '🔐', '🏷️', '🧪', '🛠️'];

function cleanText(value, limit) {
  return String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, limit);
}

/** 自定义类型归一化：字段 key 自动生成稳定 id，重复 key 直接丢掉。 */
export function normalizeCustomType(input, existing = []) {
  const label = cleanText(input?.label ?? input?.name ?? '', 40);
  if (!label) throw Object.assign(new Error('类型得有个名字'), { code: 'BAD_INPUT' });
  const icon = cleanText(input?.icon ?? '', 8) || ICON_POOL[existing.length % ICON_POOL.length];
  const seen = new Set();
  const extras = [];
  for (const raw of Array.isArray(input?.extras) ? input.extras : []) {
    const fieldLabel = cleanText(raw?.label ?? raw?.key ?? '', 40);
    if (!fieldLabel) continue;
    let key = cleanText(raw?.key ?? '', 40).replace(/[^a-zA-Z0-9_-]/g, '');
    if (!key) key = `f${extras.length + 1}`;
    if (seen.has(key)) continue;
    seen.add(key);
    extras.push(extra(key, fieldLabel, raw));
    if (extras.length >= 24) break;
  }
  const id = typeof input?.id === 'string' && /^ct_[a-z0-9]+$/i.test(input.id)
    ? input.id
    : `ct_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    label,
    icon,
    hint: cleanText(input?.hint ?? '', 120),
    urlLabel: cleanText(input?.urlLabel ?? '', 24) || '地址',
    usernameLabel: cleanText(input?.usernameLabel ?? '', 24) || '账号',
    passwordLabel: cleanText(input?.passwordLabel ?? '', 24) || '密码',
    extras,
    custom: true,
  };
}

/** 内置 + 自定义合成一张查找表，客户端只认一份。 */
export function typeCatalog(customTypes = []) {
  const list = BUILTIN_TYPES.map((type) => ({ ...type, custom: false }));
  for (const raw of Array.isArray(customTypes) ? customTypes : []) {
    try {
      const type = normalizeCustomType(raw, list);
      list.push({ ...type, custom: true });
    } catch {
      /* 坏的自定义类型不拖垮整个目录 */
    }
  }
  return list;
}

export function findType(catalog, id) {
  const want = canonicalTypeId(id);
  return catalog.find((type) => type.id === want) ?? catalog.find((type) => type.id === String(id)) ?? fallbackType(id);
}

/** 给会话工具用的摘要：只说类型名和它要哪些行，不带任何机密。 */
export function describeTypes(catalog) {
  return catalog.map((type) => ({
    id: type.id,
    label: type.label,
    custom: Boolean(type.custom),
    fields: [type.urlLabel, type.usernameLabel, type.passwordLabel, ...type.extras.map((item) => item.label)]
      .filter((label) => label && label !== '—'),
  }));
}
