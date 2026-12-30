/**
 * Agent 侧入口：`vault_list` / `vault_copy` / `vault_otp`。
 *
 * 这三个工具只暴露「名字 + 掩码」，真值要么投进系统剪贴板（copy），要么是
 * 一眼就失效的 6 位验证码（otp）。所以无论是对话记录还是工具日志，都拿不到
 * 条目里的密码——这也是这套设计里唯一允许 agent 触碰金库的通道。
 */
import { writeClipboard } from './dpapi.js';
import { ask } from './pending.js';
import { totp, generatePassword } from './store.js';
import { normalizeKind } from './types.js';
import { buildGuideDraft, requestGuide, autoSaveGuide, AUTO_PASSWORD_OPTIONS } from './guide.js';

const MASK = (value) => {
  const text = String(value ?? '');
  if (!text) return '';
  const at = text.indexOf('@');
  if (at > 0) return `${text.slice(0, 2)}***${text.slice(at)}`;
  if (text.length <= 4) return `${text[0] ?? ''}***`;
  return `${text.slice(0, 2)}***`;
};

const denyMessage = (title) =>
  `「${title}」被标记为「只许人看」（agentPolicy=deny）。要投递请主人到面板里点「会话可用」改成允许，或者本人点复制。`;

/**
 * 条目里所有可复制的位置（只给元数据，不带值）：主行（账号/密码）+ 自定义/模板行 + TOTP。
 * 列表里拿到的条目机密值已打码成圆点，仍然非空，所以 hasValue 照样准。
 */
export function fieldCatalog(item) {
  const rows = [];
  const seen = new Set();
  const push = (key, label, kind, secret, value) => {
    const clean = typeof key === 'string' ? key.trim() : '';
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    rows.push({
      key: clean,
      label: String(label || clean),
      kind: typeof kind === 'string' && kind ? kind : 'text',
      secret: secret === true,
      hasValue: typeof value === 'string' ? value.length > 0 : Boolean(value),
    });
  };
  for (const field of Array.isArray(item.fields) ? item.fields : []) {
    if (!field || typeof field !== 'object') continue;
    push(field.key, field.label, field.kind, field.secret === true, field.value);
  }
  /* 老数据或还没播种成行的条目，列上的账号/密码兜底成可复制的位置 */
  if (item.username && !seen.has('username')) push('username', '账号', 'text', false, item.username);
  if (item.password && !seen.has('password')) push('password', '密码', 'text', true, item.password);
  if (item.otp && typeof item.otp === 'object' && item.otp.secret) push('otp', 'TOTP 密钥', 'text', true, item.otp.secret);
  return rows;
}

/**
 * 把 vault_copy 的 field 参数解析成一个真正有值的字段。
 * - 不传 / auto / primary / default / password：主密码有值取主密码；主密码为空时取第一个有值的机密字段
 *   （SSH 私钥的 private、多库备注里的登录服密码…）；都没有就报错并列出字段。
 * - 其余按 key、再按标签（忽略大小写和首尾空白）匹配；notes / url 可直接取备注与登录地址。
 * 报错信息只列字段名与「有没有值」，绝不带值。
 */
export function resolveCopyField(item, requested) {
  const rows = (Array.isArray(item.fields) ? item.fields : [])
    .filter((row) => row && typeof row === 'object' && typeof row.key === 'string')
    .map((row) => ({
      key: row.key,
      label: String(row.label || row.key),
      secret: row.secret === true,
      value: typeof row.value === 'string' ? row.value : String(row.value ?? ''),
    }));
  const catalog = fieldCatalog(item);
  const describe = () =>
    catalog.length
      ? catalog.map((f) => `${f.key}(${f.label}${f.secret ? '·机密' : ''}${f.hasValue ? '' : '·空'})`).join('、')
      : '（无）';
  const raw = typeof requested === 'string' ? requested.trim() : '';
  const wanted = raw.toLowerCase();
  const primary = () => {
    const passwordRow = rows.find((row) => row.key === 'password');
    const main = item.password || (passwordRow ? passwordRow.value : '');
    if (main) return { key: 'password', label: passwordRow?.label || '密码', value: main };
    const secretRow = rows.find((row) => row.secret && row.value);
    if (secretRow) return { key: secretRow.key, label: secretRow.label, value: secretRow.value };
    return null;
  };
  if (!wanted || ['auto', 'primary', 'default', 'password'].includes(wanted)) {
    const hit = primary();
    if (hit) return hit;
    throw new Error(
      `「${item.title}」没有可默认复制的机密值（主密码为空，也没有有值的机密字段）。这条凭据现有字段：${describe()}。请按 vault_list 列出的字段指定 field；若需要的是备注或登录地址，传 field:"notes" 或 field:"url"。`,
    );
  }
  if (wanted === 'notes' || wanted === 'note') {
    const notes = typeof item.notes === 'string' ? item.notes : '';
    if (notes) return { key: 'notes', label: '备注', value: notes };
    throw new Error(`「${item.title}」没有备注内容。这条凭据现有字段：${describe()}。`);
  }
  if (wanted === 'otp') {
    const secret = item.otp && typeof item.otp === 'object' ? String(item.otp.secret || '') : '';
    if (secret) return { key: 'otp', label: 'TOTP 密钥', value: secret };
    throw new Error(`「${item.title}」没有配置 TOTP。这条凭据现有字段：${describe()}。`);
  }
  if (wanted === 'url' && !rows.some((row) => row.key.toLowerCase() === 'url')) {
    const url = typeof item.url === 'string' ? item.url : '';
    if (url) return { key: 'url', label: '登录地址', value: url };
    throw new Error(`「${item.title}」没有登录地址。这条凭据现有字段：${describe()}。`);
  }
  let hit = rows.find((row) => row.key.trim().toLowerCase() === wanted);
  if (!hit) hit = rows.find((row) => row.label.trim().toLowerCase() === wanted);
  if (!hit && (wanted === 'username' || wanted === 'account') && item.username) {
    hit = { key: 'username', label: '账号', secret: false, value: item.username };
  }
  if (!hit) {
    throw new Error(
      `「${item.title}」里没有叫「${raw}」的字段。这条凭据现有字段：${describe()}。field 可以传字段 key 或标签（vault_list 里列出的都能用），备注/地址传 notes / url。`,
    );
  }
  if (!hit.value) {
    throw new Error(
      `「${item.title}」的字段「${hit.label}」(${hit.key}) 是空的，没有可复制的值。这条凭据现有字段：${describe()}。请换一个有值的字段；如果是凭据本身没填全，请主人到「凭据管理」面板补上。`,
    );
  }
  return { key: hit.key, label: hit.label, value: hit.value };
}

export function registerVaultTools(ctx, store, { writeClipboardImpl = writeClipboard } = {}) {
  const tools = [];

  tools.push(
    ctx.tools.register({
      name: 'vault_list',
      description:
        '列出本地凭据库里的条目（名称、类型、账号掩码、分组、标签，以及每条有哪些可复制字段：key、标签、是否机密、是否有值）。返回的账号是掩码，密码永远不出现。需要取密码给某个命令用时，先这里定位条目并看清字段 key，再调 vault_copy 把值投进系统剪贴板。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '按标题/账号/地址/标签/备注模糊过滤' },
          folder: { type: 'string', description: '只看某个分组' },
          limit: { type: 'number', description: '最多返回多少条，默认 40' },
        },
        required: [],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            count: { type: 'integer' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string' },
                  title: { type: 'string' },
                  type: { type: 'string' },
                  username: { type: 'string' },
                  folder: { type: 'string' },
                  tags: { type: 'array', items: { type: 'string' } },
                  hasPassword: { type: 'boolean' },
                  hasOtp: { type: 'boolean' },
                  agentPolicy: { type: 'string' },
                  fields: {
                    type: 'array',
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        key: { type: 'string' },
                        label: { type: 'string' },
                        kind: { type: 'string' },
                        secret: { type: 'boolean' },
                        hasValue: { type: 'boolean' },
                      },
                      required: ['key', 'secret', 'hasValue'],
                    },
                  },
                },
                required: ['id', 'title', 'agentPolicy'],
              },
            },
          },
          required: ['count', 'items'],
        },
        render: (_args, value) => [
          {
            type: 'text',
            text:
              value.count === 0
                ? '凭据库里没有匹配的条目。'
                : `凭据库 ${value.count} 条：\n${value.items
                    .map((row) => {
                      const fields = (row.fields || []).length
                        ? `；字段：${row.fields.map((f) => `${f.key}(${f.label}${f.secret ? '·机密' : ''}${f.hasValue ? '' : '·空'})`).join('、')}`
                        : '';
                      return `- ${row.title}（${row.type}${row.folder ? ` · ${row.folder}` : ''}）账号 ${row.username || '—'}${row.hasOtp ? ' · TOTP' : ''}${row.agentPolicy === 'deny' ? ' · 只许人看' : ''}${fields}`;
                    })
                    .join('\n')}`,
          },
        ],
      },
      async execute(args) {
        /* 库锁着但用的是本机密钥时自己解开：任务跑到一半因为空闲锁上，
           不该让主人放下手头的事回来点一次解锁。主密码模式仍必须人工输入。 */
        await store.ensureUnlocked();
        const data = store.list({ q: args.query, folder: args.folder });
        const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(200, Math.floor(args.limit))) : 40;
        const items = data.items.slice(0, limit).map((row) => {
          /* list() 只给摘要；这里按 id 取一份打码副本，只为拿到字段目录（key/标签/机密/是否为空），值仍是圆点 */
          let fields = [];
          try {
            fields = fieldCatalog(store.get(row.id));
          } catch {
            fields = [];
          }
          return {
            id: row.id,
            title: row.title,
            type: row.type,
            username: row.usernameMasked,
            folder: row.folder,
            tags: row.tags,
            hasPassword: row.hasPassword,
            hasOtp: row.hasOtp,
            agentPolicy: row.agentPolicy ?? 'allow',
            fields,
          };
        });
        return { count: items.length, items };
      },
    }),
  );

  tools.push(
    ctx.tools.register({
      name: 'vault_copy',
      description:
        '把某个凭据字段投进用户这台机器的系统剪贴板，明文不会出现在对话里，返回只包含字段名、长度和过期秒数。不传 field 时自动取主密码；主密码为空时自动取第一个有值的机密字段（如 SSH 私钥的 private、多库条目里的登录服密码）。要别的字段就传 field：vault_list 列出的 key 或标签都行（如 private、sudo、登录服 · 密码），备注/地址传 notes / url。需要密码去登录/填表时用这个，不要试图把值读出来贴在回复里。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: '条目 id 或标题（标题可唯一部分匹配）' },
          field: { type: 'string', description: '要复制的字段：不传（默认）= 主密码，主密码为空时取第一个有值的机密字段；也可以传 vault_list 里列出的字段 key 或标签（username、password、private、sudo…），备注/地址传 notes / url，TOTP 密钥传 otp' },
        },
        required: ['ref'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string' },
            field: { type: 'string' },
            label: { type: 'string' },
            chars: { type: 'integer' },
            ttl: { type: 'integer' },
          },
          required: ['title', 'field', 'chars', 'ttl'],
        },
        render: (_args, value) => [
          {
            type: 'text',
            text: `已把「${value.title}」的「${value.label || value.field}」(${value.field}) 放进剪贴板（${value.chars} 字符，${value.ttl} 秒后自动清空）。值本身没有进入对话。`,
          },
        ],
      },
      async execute(args) {
        /* 库锁着但用的是本机密钥时自己解开：任务跑到一半因为空闲锁上，
           不该让主人放下手头的事回来点一次解锁。主密码模式仍必须人工输入。 */
        await store.ensureUnlocked();
        const item = store.resolveRef(args.ref);
        if (item.agentPolicy === 'deny') throw new Error(denyMessage(item.title));
        const hit = resolveCopyField(item, args.field);
        await writeClipboardImpl(hit.value);
        store.markUsed(item.id);
        store.audit('agent-copy', { itemId: item.id, field: hit.key });
        await store.persist();
        return {
          title: item.title,
          field: hit.key,
          label: hit.label,
          chars: hit.value.length,
          ttl: store.config.clipboardSeconds,
        };
      },
    }),
  );

  tools.push(
    ctx.tools.register({
      name: 'vault_otp',
      description:
        '取某条凭据当前的一次性验证码（TOTP）。验证码本身只活几十秒，可以出现在对话里；密码不行。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: '条目 id 或标题' },
        },
        required: ['ref'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string' },
            code: { type: 'string' },
            remaining: { type: 'integer' },
            period: { type: 'integer' },
          },
          required: ['title', 'code', 'remaining', 'period'],
        },
        render: (_args, value) => [
          {
            type: 'text',
            text: `「${value.title}」当前验证码 ${value.code}，还剩 ${value.remaining} 秒（每 ${value.period} 秒换一次）。`,
          },
        ],
      },
      async execute(args) {
        /* 库锁着但用的是本机密钥时自己解开：任务跑到一半因为空闲锁上，
           不该让主人放下手头的事回来点一次解锁。主密码模式仍必须人工输入。 */
        await store.ensureUnlocked();
        const item = store.resolveRef(args.ref);
        if (item.agentPolicy === 'deny') throw new Error(denyMessage(item.title));
        const secret = store.secretOf(item.id, 'otp');
        if (!secret) throw new Error(`「${item.title}」没有配置 TOTP`);
        const code = totp(secret, { digits: item.otp?.digits, period: item.otp?.period });
        store.markUsed(item.id);
        store.audit('agent-otp', { itemId: item.id });
        await store.persist();
        return { title: item.title, code: code.code, remaining: code.remaining, period: code.period };
      },
    }),
  );

  tools.push(
    ctx.tools.register({
      name: 'vault_save',
      description:
        '往凭据库里**新建**一条凭据。写入前会把请求挂到面板上，必须主人在「凭据管理」面板点「允许」才会真的落库；主人点「拒绝」或 5 分钟没点就作废。适合场景：主人在对话里给出账号密码让你存起来。已经存在的条目请让主人用面板改，这个工具只新建。主人没给密码、或要给新账号配一个随机强密码时：传 autoPassword:true，由金库用安全随机数生成 20 位强密码直接入库（默认只含大小写字母+数字，避免部分应用报「非法字符」；目标应用明确要求带特殊字符时再加 passwordCharset:"symbols"）——你不要自己编密码，明文也不会回给你；若主人在设置里开启了「会话放权」，这类请求会直接保存、不再弹确认，否则仍要主人点允许。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '名称，例如「GitHub 主账号」' },
          type: {
            type: 'string',
            description:
              '凭据类型 id，默认 login。内置有 login / apikey / token / ssh / database / key / file / mail / cloud / card / wifi / device / git / domain / social / note，自定义类型是 ct_xxx；不确定就用 vault_types 查一遍',
          },
          fields: {
            type: 'array',
            description: '这个类型自带的额外行（比如 SSH 的端口、云平台的 AccessKey）。key 用 vault_types 给出的字段名',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', description: '行的稳定 id，例如 port' },
                label: { type: 'string', description: '这一行的显示名，例如「端口」；不填就用模板里的名字' },
                kind: { type: 'string', description: '显示类型：text / multiline / url / email / date / bool / file，默认 text' },
                value: { type: 'string' },
                secret: { type: 'boolean', description: '默认 true；勾 false 表示不当机密看待' },
              },
              required: ['key'],
            },
          },
          url: { type: 'string', description: '登录地址' },
          username: { type: 'string', description: '账号' },
          password: { type: 'string', description: '密码或令牌本体' },
          autoPassword: { type: 'boolean', description: '设为 true 时由金库随机生成 20 位强密码入库（忽略 password 参数，明文不回传）；放权开启时直接保存，否则仍等主人确认' },
          passwordCharset: {
            type: 'string',
            enum: ['alnum', 'symbols'],
            description: '只在 autoPassword:true 时生效：默认 alnum 只含大小写字母和数字（最兼容，不会被应用提示「非法字符」）；应用明确要求带特殊符号时传 symbols（!@#$%^&*-_=+?）',
          },
          folder: { type: 'string', description: '分组，例如「工作」' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签' },
          notes: { type: 'string', description: '备注' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      /* 主人可能过几分钟才看到弹窗，工具别在 5 分钟确认窗口还没走完就先超时。 */
      timeoutMs: 330_000,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', description: 'saved / denied / timeout / cancelled' },
            id: { type: 'string' },
            title: { type: 'string' },
            rev: { type: 'integer' },
            itemCount: { type: 'integer' },
            generated: { type: 'boolean', description: '密码是否由金库随机生成' },
          },
          required: ['status', 'title'],
        },
        render: (_args, value) => {
          if (value.status === 'saved') {
            if (value.generated) {
              return [{
                type: 'text',
                text: `凭据「${value.title}」已加密存进本地金库，密码由金库随机生成（20 位强密码，内容隐藏，现共 ${value.itemCount} 条，id ${value.id}）。需要用时用 vault_copy 投递到剪贴板，明文不会进入对话。`,
              }];
            }
            return [{ type: 'text', text: `主人已确认，凭据「${value.title}」已加密存进本地金库（现共 ${value.itemCount} 条）。` }];
          }
          if (value.status === 'denied') {
            return [{ type: 'text', text: `主人在面板上拒绝了这条保存请求，「${value.title}」没有写进金库。` }];
          }
          return [{ type: 'text', text: `「${value.title}」的保存请求没有获批（${value.status}），金库未改动。` }];
        },
      },
      async execute(args) {
        /* 库锁着但用的是本机密钥时自己解开：任务跑到一半因为空闲锁上，
           不该让主人放下手头的事回来点一次解锁。主密码模式仍必须人工输入。 */
        await store.ensureUnlocked();
        const title = String(args.title ?? '').trim();
        if (!title) throw new Error('title 不能为空');
        const autoGenerated = args.autoPassword === true;
        const passwordCharset = args.passwordCharset === 'symbols' ? 'symbols' : 'alnum';
        const password = autoGenerated
          ? generatePassword({ ...AUTO_PASSWORD_OPTIONS, charset: passwordCharset }).value
          : (typeof args.password === 'string' ? args.password : '');
        const item = {
          title,
          type: args.type || 'login',
          url: args.url || '',
          username: args.username || '',
          password,
          folder: args.folder || '',
          tags: Array.isArray(args.tags) ? args.tags : [],
          notes: args.notes || '',
          fields: Array.isArray(args.fields)
            ? args.fields
                /* 自动生成的密码只以 Host 生成的为准：模型若在 fields 里塞了 password 行，丢掉它 */
                .filter((entry) => entry && entry.key && !(autoGenerated && entry.key === 'password'))
                .map((entry) => ({
                  key: String(entry.key).slice(0, 80),
                  label: entry.label ? String(entry.label).slice(0, 60) : '',
                  kind: normalizeKind(entry.kind),
                  value: String(entry.value ?? ''),
                  secret: entry.secret !== false,
                }))
            : [],
        };
        const summary = [
          item.url ? `地址 ${item.url}` : '',
          item.username ? `账号 ${MASK(item.username)}` : '',
          autoGenerated
            ? `密码 由金库随机生成 ${password.length} 位（内容隐藏）`
            : (password ? `密码 ${password.length} 位（内容隐藏）` : '密码 空'),
          item.type !== 'login' ? `类型 ${item.type}` : '',
          item.fields.length ? `附加 ${item.fields.length} 行` : '',
          item.folder ? `分组 ${item.folder}` : '',
        ]
          .filter(Boolean)
          .join(' · ');

        /* 会话放权只覆盖「金库自动生成随机密码」这一类写入；主人亲手给的密码仍要逐次确认。 */
        const delegated = autoGenerated && store.agentDelegated?.() === true;
        const outcome = delegated ? 'allow' : await ask({ kind: 'save', title, summary });
        if (outcome !== 'allow') return { status: outcome === 'deny' ? 'denied' : outcome, title };

        const saved = await store.save(item);
        const note = autoGenerated
          ? (delegated ? 'delegated-auto-password' : 'confirmed-auto-password')
          : 'confirmed-by-owner';
        store.audit('agent-save', { itemId: saved.id, note });
        return {
          status: 'saved',
          id: saved.id,
          title,
          rev: saved.rev,
          itemCount: store.status().itemCount,
          generated: autoGenerated,
        };
      },
    }),
  );

  tools.push(
    ctx.tools.register({
      name: 'vault_update',
      description:
        '改一条已有凭据的字段（标题/地址/账号/分组/标签/备注/密码）。**不会直接写库**：先把改动挂到「凭据管理」面板上，主人点「允许」才生效，点「拒绝」或 5 分钟没点就作废。没传的字段保持原样；密码只在真的要换的时候才传——或传 autoPassword:true 让金库随机生成一个 20 位强密码换上去（默认只含大小写字母+数字，避免部分应用报「非法字符」；需要特殊符号时再加 passwordCharset:"symbols"）（明文不回给你）；主人在设置里开启「会话放权」时这类换密请求直接生效。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: '条目 id 或标题' },
          title: { type: 'string', description: '新名称' },
          url: { type: 'string', description: '登录地址' },
          username: { type: 'string', description: '账号' },
          password: { type: 'string', description: '新密码（只有真的要换密码时才传）' },
          autoPassword: { type: 'boolean', description: '设为 true 时把密码换成金库随机生成的 20 位强密码（忽略 password 参数）；放权开启时直接生效，否则仍等主人确认' },
          passwordCharset: {
            type: 'string',
            enum: ['alnum', 'symbols'],
            description: '只在 autoPassword:true 时生效：默认 alnum 只含大小写字母和数字（最兼容）；应用明确要求带特殊符号时传 symbols（!@#$%^&*-_=+?）',
          },
          folder: { type: 'string', description: '分组' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签（整体替换）' },
          notes: { type: 'string', description: '备注' },
          expiresAt: { type: 'string', description: '到期日，YYYY-MM-DD' },
        },
        required: ['ref'],
        additionalProperties: false,
      },
      timeoutMs: 330_000,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', description: 'saved / denied / timeout / cancelled' },
            id: { type: 'string' },
            title: { type: 'string' },
            changed: { type: 'array', items: { type: 'string' } },
            rev: { type: 'integer' },
            itemRev: { type: 'integer' },
            generated: { type: 'boolean', description: '密码是否由金库随机生成' },
          },
          required: ['status', 'title'],
        },
        render: (_args, value) => {
          if (value.status === 'saved') {
            const note = value.generated ? ' 密码已换成金库随机生成的 20 位强密码（内容隐藏），需要时用 vault_copy 投递。' : '';
            return [{
              type: 'text',
              text: `「${value.title}」改好了（动了 ${(value.changed || []).join('、') || '无'}，条目版本 ${value.itemRev ?? '—'}）。${note}`,
            }];
          }
          if (value.status === 'denied') {
            return [{ type: 'text', text: `主人在面板上拒绝了这次修改，「${value.title}」保持原样。` }];
          }
          return [{ type: 'text', text: `「${value.title}」的修改请求没有获批（${value.status}），库里没有变化。` }];
        },
      },
      async execute(args) {
        /* 库锁着但用的是本机密钥时自己解开：任务跑到一半因为空闲锁上，
           不该让主人放下手头的事回来点一次解锁。主密码模式仍必须人工输入。 */
        await store.ensureUnlocked();
        const item = store.resolveRef(args.ref);
        if (item.agentPolicy === 'deny') throw new Error(denyMessage(item.title));
        const patch = {};
        const changed = [];
        for (const key of ['title', 'url', 'username', 'folder', 'notes', 'expiresAt']) {
          if (typeof args[key] === 'string' && args[key] !== item[key]) {
            patch[key] = args[key];
            changed.push(key);
          }
        }
        if (Array.isArray(args.tags)) {
          patch.tags = args.tags;
          changed.push('tags');
        }
        let passwordShown = '';
        let autoGenerated = false;
        if (args.autoPassword === true) {
          const passwordCharset = args.passwordCharset === 'symbols' ? 'symbols' : 'alnum';
          const generated = generatePassword({ ...AUTO_PASSWORD_OPTIONS, charset: passwordCharset }).value;
          patch.password = generated;
          autoGenerated = true;
          passwordShown = `由金库随机生成的 ${generated.length} 位强密码（内容隐藏）`;
          changed.push('password');
        } else if (typeof args.password === 'string' && args.password) {
          patch.password = args.password;
          passwordShown = `${args.password.length} 位（内容隐藏）`;
          changed.push('password');
        }
        if (changed.length === 0) throw new Error('没有要改的字段');

        const LABEL = {
          title: '名称', url: '地址', username: '账号', folder: '分组',
          notes: '备注', expiresAt: '到期日', tags: '标签', password: '密码',
        };
        const lines = changed.map((key) => {
          if (key === 'password') return `密码 → ${passwordShown}`;
          if (key === 'tags') return `标签 → ${patch.tags.join(' / ') || '（清空）'}`;
          const mask = key === 'username' ? MASK : (value) => String(value ?? '');
          const before = mask(item[key]);
          const after = mask(patch[key]);
          return `${LABEL[key] ?? key} → ${after || '（清空）'}${before && before !== after ? `（原来 ${before}）` : ''}`;
        });
        const delegated = autoGenerated && store.agentDelegated?.() === true;
        const outcome = delegated ? 'allow' : await ask({
          kind: 'update',
          title: item.title,
          summary: lines.join(' · '),
        });
        if (outcome !== 'allow') return { status: outcome === 'deny' ? 'denied' : outcome, title: item.title };

        const saved = await store.update(item.id, patch, {});
        const auditNote = changed.join(',')
          + (autoGenerated ? (delegated ? ',delegated-auto-password' : ',auto-password') : '');
        store.audit('agent-update', { itemId: item.id, note: auditNote });
        await store.persist();
        return {
          status: 'saved',
          id: item.id,
          title: patch.title || item.title,
          changed,
          rev: saved.rev,
          itemRev: saved.itemRev,
          generated: autoGenerated,
        };
      },
    }),
  );

  tools.push(
    ctx.tools.register({
      name: 'vault_delete',
      description:
        '把一条凭据挪进回收站（可恢复，库里保留最近 50 条）。**不会直接删**：先挂到「凭据管理」面板等主人点「允许」。只打算换个名字或改字段的话用 vault_update。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: '条目 id 或标题' },
          reason: { type: 'string', description: '为什么要删（会显示在确认框里，方便主人判断）' },
        },
        required: ['ref'],
        additionalProperties: false,
      },
      timeoutMs: 330_000,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', description: 'deleted / denied / timeout / cancelled' },
            id: { type: 'string' },
            title: { type: 'string' },
            rev: { type: 'integer' },
            itemCount: { type: 'integer' },
          },
          required: ['status', 'title'],
        },
        render: (_args, value) => {
          if (value.status === 'deleted') {
            return [{
              type: 'text',
              text: `主人已确认，「${value.title}」进了回收站（现共 ${value.itemCount} 条，需要在面板里恢复就点回收站）。`,
            }];
          }
          if (value.status === 'denied') {
            return [{ type: 'text', text: `主人在面板上拒绝了删除，「${value.title}」还在库里。` }];
          }
          return [{ type: 'text', text: `「${value.title}」的删除请求没有获批（${value.status}），库里没有变化。` }];
        },
      },
      async execute(args) {
        /* 库锁着但用的是本机密钥时自己解开：任务跑到一半因为空闲锁上，
           不该让主人放下手头的事回来点一次解锁。主密码模式仍必须人工输入。 */
        await store.ensureUnlocked();
        const item = store.resolveRef(args.ref);
        if (item.agentPolicy === 'deny') throw new Error(denyMessage(item.title));
        const summary = [
          item.username ? `账号 ${MASK(item.username)}` : '',
          item.folder ? `分组 ${item.folder}` : '',
          args.reason ? `理由：${String(args.reason).slice(0, 120)}` : '',
        ].filter(Boolean).join(' · ');
        const outcome = await ask({ kind: 'delete', title: item.title, summary });
        if (outcome !== 'allow') return { status: outcome === 'deny' ? 'denied' : outcome, title: item.title };

        const result = await store.remove(item.id);
        store.audit('agent-delete', { itemId: item.id, note: 'confirmed-by-owner' });
        await store.persist();
        return { status: 'deleted', id: item.id, title: item.title, rev: result.rev, itemCount: store.status().itemCount };
      },
    }),
  );

  /* 类型目录：会话里要知道「这类凭据该填哪些行」，否则只会往用户名密码里硬塞。 */
  tools.push(
    ctx.tools.register({
      name: 'vault_types',
      description:
        '列出凭据类型模板（内置 16 个 + 主人自定义的），每个类型带它自己的字段清单。要新建/修改凭据前先查这个，就能知道这个类型该填哪几行、字段的 key 叫什么。返回不含任何机密。',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            count: { type: 'integer' },
            types: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string' },
                  label: { type: 'string' },
                  custom: { type: 'boolean' },
                  noSecret: { type: 'boolean' },
                  fields: { type: 'array', items: { type: 'string' } },
                  extraKeys: { type: 'array', items: { type: 'string' } },
                  count: { type: 'integer' },
                },
                required: ['id', 'label'],
              },
            },
          },
          required: ['count', 'types'],
        },
        render: (_args, value) => [
          {
            type: 'text',
            text: `凭据类型 ${value.count} 个：\n${value.types
              .map(
                (entry) =>
                  `- ${entry.id}（${entry.label}${entry.custom ? ' · 自定义' : ''}${entry.count ? ` · ${entry.count} 条` : ''}）：${entry.fields.join(' / ')}${
                    entry.extraKeys && entry.extraKeys.length ? `；额外行 key：${entry.extraKeys.join('、')}` : ''
                  }`,
              )
              .join('\n')}`,
          },
        ],
      },
      async execute() {
        /* 库锁着但用的是本机密钥时自己解开：任务跑到一半因为空闲锁上，
           不该让主人放下手头的事回来点一次解锁。主密码模式仍必须人工输入。 */
        await store.ensureUnlocked();
        const data = await store.listTypes();
        const types = data.types.map((entry) => ({
          id: entry.id,
          label: entry.label,
          custom: entry.custom === true,
          noSecret: entry.noSecret === true,
          fields: [entry.urlLabel, entry.usernameLabel, entry.passwordLabel].filter(Boolean),
          extraKeys: (entry.extras || []).map((item) => item.key),
          count: data.counts[entry.id] ?? 0,
        }));
        return { count: types.length, types };
      },
    }),
  );

  tools.push(
    ctx.tools.register({
      name: 'vault_field',
      description:
        '改一条已有凭据的「行」：加一行 / 改一行 / 删一行 / 调顺序。凭据现在不是固定表单——每一条拥有自己的行（名字 + 显示类型 + 值 + 是否机密）。**不会直接写库**：请求先挂到「凭据管理」面板，主人点「允许」才生效，点「拒绝」或 5 分钟没点就作废。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: '条目 id 或标题' },
          action: { type: 'string', enum: ['add', 'update', 'remove', 'reorder'], description: '要做的动作' },
          key: { type: 'string', description: 'update / remove 针对的行 key（用 vault_list 或面板里看到的 key）' },
          label: { type: 'string', description: 'add 时的行名；update 时也用它改名' },
          kind: { type: 'string', description: 'text / multiline / url / email / date / bool / file，默认 text' },
          value: { type: 'string', description: 'add / update 的值' },
          secret: { type: 'boolean', description: '是否按机密处理（打码、不投递），默认 true' },
          order: { type: 'array', items: { type: 'string' }, description: 'reorder：按这些 key 的顺序重排' },
        },
        required: ['ref', 'action'],
        additionalProperties: false,
      },
      /* 主人可能过几分钟才看到弹窗 */
      timeoutMs: 330_000,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', description: 'saved / denied / timeout / cancelled' },
            id: { type: 'string' },
            title: { type: 'string' },
            action: { type: 'string' },
            keys: { type: 'array', items: { type: 'string' } },
          },
          required: ['status', 'title'],
        },
        render: (_args, value) => {
          if (value.status === 'saved') {
            return [{
              type: 'text',
              text: `主人已确认，「${value.title}」的行改好了（${value.action}），现在共 ${value.keys.length} 行：${value.keys.join('、') || '（空）'}。`,
            }];
          }
          if (value.status === 'denied') {
            return [{ type: 'text', text: `主人在面板上拒绝了，「${value.title}」的行没有变化。` }];
          }
          return [{ type: 'text', text: `「${value.title}」的行修改请求没有获批（${value.status}），库里没有变化。` }];
        },
      },
      async execute(args) {
        /* 库锁着但用的是本机密钥时自己解开：任务跑到一半因为空闲锁上，
           不该让主人放下手头的事回来点一次解锁。主密码模式仍必须人工输入。 */
        await store.ensureUnlocked();
        const item = store.resolveRef(args.ref);
        if (item.agentPolicy === 'deny') throw new Error(denyMessage(item.title));
        const rows = Array.isArray(item.fields) ? item.fields : [];
        const labelOf = (key) => {
          const hit = rows.find((row) => row.key === key);
          return hit ? hit.label || hit.key : key;
        };
        const action = String(args.action ?? '').trim();
        let ops;
        let summary;
        if (action === 'add') {
          const label = String(args.label ?? '').trim();
          if (!label) throw new Error('add 需要 label（这一行叫什么）');
          const kind = normalizeKind(args.kind);
          ops = {
            add: [{
              key: args.key || label,
              label,
              kind,
              value: String(args.value ?? ''),
              secret: args.secret !== false,
              origin: 'custom',
            }],
          };
          summary = `加一行「${label}」（${kind}）`;
        } else if (action === 'update') {
          const key = String(args.key ?? '');
          if (!key) throw new Error('update 需要 key（要改哪一行）');
          const patch = {};
          if (args.label !== undefined) patch.label = String(args.label);
          if (args.value !== undefined) patch.value = String(args.value);
          if (args.kind !== undefined) patch.kind = normalizeKind(args.kind);
          if (args.secret !== undefined) patch.secret = args.secret !== false;
          if (Object.keys(patch).length === 0) throw new Error('update 没有要改的内容');
          ops = { update: [{ key, patch }] };
          summary = `改「${labelOf(key)}」：${Object.keys(patch).join('、')}`;
        } else if (action === 'remove') {
          const key = String(args.key ?? '');
          if (!key) throw new Error('remove 需要 key');
          if (!rows.some((row) => row.key === key)) throw new Error(`没有 key 为 ${key} 的行`);
          ops = { remove: [key] };
          summary = `删掉「${labelOf(key)}」这一行`;
        } else if (action === 'reorder') {
          const order = Array.isArray(args.order) ? args.order.filter((key) => typeof key === 'string') : [];
          if (!order.length) throw new Error('reorder 需要 order（key 数组）');
          ops = { order };
          summary = `调整行顺序：${order.map(labelOf).join(' → ')}`;
        } else {
          throw new Error('action 只能是 add / update / remove / reorder');
        }
        const outcome = await ask({ kind: 'field', title: item.title, summary });
        if (outcome !== 'allow') {
          return { status: outcome === 'deny' ? 'denied' : outcome, id: item.id, action, title: item.title, keys: [] };
        }
        const result = await store.mutateFields(item.id, ops, {});
        store.audit('agent-field', { itemId: item.id, note: `${action}:${(result.keys || []).length}` });
        return { status: 'saved', id: item.id, action, title: item.title, keys: result.keys || [] };
      },
    }),
  );

  tools.push(
    ctx.tools.register({
      name: 'vault_guide',
      description:
        '当会话需要某个网站/服务器/API 的凭据（登录密码、令牌、密钥…），而凭据库里还没有——或主人想现在给一个——时调用：会在当前会话的输入框上方弹出一张「凭据引导」卡片。你负责把除密码以外的信息补齐作预填（title 必填；type、url、username、folder、tags、notes、fields 尽量按已知上下文填好，不知道就留空），主人在卡片里只需填密码（或点「🎲 随机生成」让金库填一个强密码；默认只含字母+数字，卡片上可勾「含符号」）并点「保存到凭据库」，就会直接加密落库。密码由主人输入或金库生成，不会进入对话或工具结果——所以别让主人把密码贴在聊天里。想让金库直接生成随机强密码时传 autoPassword:true：默认只含大小写字母+数字（兼容性最好，避免部分应用提示「非法字符」），已知目标应用强制要求特殊字符时传 passwordCharset:"symbols"；主人在设置里开启「会话放权」后直接入库不弹卡，未放权则卡片上密码可留空、由主人点保存批准后生成；明文始终不回给你。调用默认会等主人提交，最多等 5 分钟；返回 saved / cancelled / timeout 与条目 id。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '凭据名称，例如「GitHub 主账号」' },
          reason: { type: 'string', description: '为什么这个会话需要它：一两句话，显示给主人看' },
          type: {
            type: 'string',
            description:
              '凭据类型 id，默认 login。内置有 login / apikey / token / ssh / database / key / file / mail / cloud / card / wifi / device / git / domain / social / note，自定义类型是 ct_xxx；不确定就先 vault_types 查一遍',
          },
          url: { type: 'string', description: '登录地址（按类型是登录页、主机或接口地址）' },
          username: { type: 'string', description: '账号（用户名 / 邮箱 / AccessKey ID 等）' },
          autoPassword: { type: 'boolean', description: '设为 true 时由金库随机生成 20 位强密码入库（不要自己编密码）；放权开启时直接保存不弹卡，否则卡片上密码留空、由主人点保存后生成' },
          passwordCharset: {
            type: 'string',
            enum: ['alnum', 'symbols'],
            description: '只在 autoPassword:true 时生效：默认 alnum 只含大小写字母和数字（最兼容，不会触发「非法字符」）；目标应用明确要求带特殊符号时传 symbols（!@#$%^&*-_=+?）',
          },
          folder: { type: 'string', description: '分组，例如「工作」' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签' },
          notes: { type: 'string', description: '备注' },
          fields: {
            type: 'array',
            description: '类型自带的附加行（比如 SSH 的端口、数据库的库名），key 用 vault_types 给出的字段名',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string' },
                label: { type: 'string' },
                kind: { type: 'string', description: 'text / multiline / url / email / date / bool / file，默认 text' },
                value: { type: 'string' },
                secret: { type: 'boolean' },
              },
              required: ['key'],
            },
          },
        },
        required: ['title'],
        additionalProperties: false,
      },
      /* 引导卡最多挂 5 分钟，工具超时要比它长一点，别在主人还在打字时先断。 */
      timeoutMs: 330_000,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', description: 'saved / cancelled / timeout' },
            id: { type: 'string' },
            title: { type: 'string' },
            rev: { type: 'integer' },
            itemCount: { type: 'integer' },
            generated: { type: 'boolean', description: '密码是否由金库随机生成' },
          },
          required: ['status', 'title'],
        },
        render: (_args, value) => {
          if (value.status === 'saved') {
            if (value.generated) {
              return [{
                type: 'text',
                text: `「${value.title}」的密码由金库随机生成（20 位强密码，内容隐藏），已加密存进本地金库（现共 ${value.itemCount} 条，id ${value.id}）。之后要取用它，用 vault_copy 按 id 或标题取即可。`,
              }];
            }
            return [{
              type: 'text',
              text: `主人在会话引导卡里填好了「${value.title}」的密码，已加密存进本地金库（现共 ${value.itemCount} 条，id ${value.id}）。之后要取用它，用 vault_copy 按 id 或标题取即可。`,
            }];
          }
          if (value.status === 'timeout') {
            return [{ type: 'text', text: `主人没有在 5 分钟内填写「${value.title}」的凭据引导，未写入金库。需要时再调一次 vault_guide。` }];
          }
          return [{ type: 'text', text: `主人取消了「${value.title}」的凭据引导，未写入金库。` }];
        },
      },
      async execute(args, exec) {
        await store.ensureUnlocked();
        const draft = buildGuideDraft(store, args ?? {});
        if (draft.noSecret) {
          throw new Error(`「${draft.typeLabel}」这种类型不存密码，不适合用凭据引导；请改用 vault_save。`);
        }
        /* 会话放权 + 自动生成密码：不弹卡，宿主直接生成强密码并加密入库。 */
        if (draft.autoPassword === true && store.agentDelegated?.() === true) {
          const info = await autoSaveGuide(draft, store);
          return {
            status: 'saved',
            id: info.id,
            title: info.title || draft.title,
            rev: info.rev,
            itemCount: info.itemCount,
            generated: info.generated === true,
          };
        }
        const request = requestGuide({
          draft,
          reason: String(args.reason ?? ''),
          signal: exec?.signal,
        });
        const settled = await request.promise;
        if (settled.outcome !== 'saved') {
          return { status: settled.outcome === 'timeout' ? 'timeout' : 'cancelled', title: draft.title };
        }
        const info = settled.result || {};
        return {
          status: 'saved',
          id: info.id,
          title: info.title || draft.title,
          rev: info.rev,
          itemCount: info.itemCount,
          generated: info.generated === true,
        };
      },
    }),
  );

  return () => {
    for (const dispose of tools) {
      try {
        dispose?.();
      } catch {
        /* already gone */
      }
    }
  };
}

/** 让模型知道「有这么个库、只能这样取」，而不是自己去找文件。 */
export function vaultPromptSection() {
  return {
    name: 'credential-vault',
    order: 60,
    text: [
      '本机有一个加密凭据库（面板名「凭据管理」，文件在我的文档\\password\\vault.enc）。',
      '需要网站/服务器/API 的账号密码时：先 vault_list 找到条目——它会列出每条有哪些可复制字段（key、标签、是否机密、是否为空）；再 vault_copy 把值投进系统剪贴板供命令使用。',
      'vault_copy 不传 field 时自动取主密码；主密码为空时自动取第一个有值的机密字段（比如 SSH 私钥的 private、多库条目里的登录服密码）。要指定别的字段就传 field，key 或标签都可以（如 field:"private"、"sudo"、"登录服 · 密码"），vault_list 里列出的字段都能这样取；备注、登录地址传 field:"notes" / "url"。',
      '一次性验证码用 vault_otp。密码明文不要写进回复、不要写进命令参数、也不要落进任何脚本文件。',
      '要把新凭据存进库里用 vault_save——它只提交请求，主人在「凭据管理」面板点「允许」之后才会真正写入；被拒绝就别反复重试。',
      '要改某条用 vault_update、要删某条用 vault_delete，两者同样只提交请求、等主人在面板点允许；删除只是进回收站，可恢复。',
      '凭据是分类型的（网站登录 / SSH / 数据库 / API 密钥 / 银行卡 / 云平台…），每个类型的字段不一样：不确定该填哪些行就先 vault_types 查模板，再用 vault_save 的 type + fields 按模板写进去，别把所有的东西都塞进用户名密码。',
      '条目标了「只许人看」时工具会拒绝，请让主人自己在面板里点复制。',
      '会话里需要某个凭据而库里还没有（或主人想现给一个）时，用 vault_guide：你把除密码以外的信息（标题、类型、地址、账号、分组、备注等）补齐作预填，主人在会话输入框上方的引导卡里亲手填密码并点保存；密码不会进对话，所以不要让主人把密码贴在聊天里，也不要自己在 vault_save 里填密码。',
      '需要新账号或想换随机强密码时，可在 vault_guide / vault_save / vault_update 里传 autoPassword:true，由金库用安全随机数生成 20 位强密码并直接入库（默认只含大小写字母+数字，兼容性最好，避免部分应用提示「非法字符」；目标应用明确要求特殊字符时再加 passwordCharset:"symbols"；明文不回给你，需要使用时用 vault_copy 投递到剪贴板）；主人在设置里开启「会话放权」后，这类请求会直接保存、不用逐次等确认，没开则仍要主人在卡片或面板上点允许。绝不要自己编造密码。',
    ].join(''),
  };
}
