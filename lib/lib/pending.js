/**
 * 待确认队列：会话想往金库里写东西时，先把请求挂在这里，等主人在面板上点「允许」。
 *
 * 为什么不用宿主自带的 approval：那套在本机被配置成了自动放行（decide 直接返回
 * allowed-once），门形同虚设。这里的门必须真的有人在面板点一下才开。
 */
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

const requests = new Map();
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

/* 谁在发起请求：本会话里的 AI 还是外部 Agent（MCP）。只用于在授权卡上标明来源，
 * 不参与任何放行判断。外部调用通过 runWithAgent 给这一段异步执行打标签。 */
const agentContext = new AsyncLocalStorage();

/** 当前异步上下文里的调用方标签（没有就是空串）。 */
export function currentAgent() {
  const label = agentContext.getStore()?.agent;
  return typeof label === 'string' ? label : '';
}

/** 在指定调用方标签下执行一段异步逻辑（MCP 外部调用走这里）。 */
export function runWithAgent(agent, fn) {
  return agentContext.run({ agent: String(agent ?? '外部 Agent') }, fn);
}

function summarize(entry) {
  return {
    id: entry.id,
    kind: entry.kind,
    title: entry.title,
    summary: entry.summary,
    agent: entry.agent || '',
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
  };
}

/** 面板轮询用：只给标题层面的信息，不含密码。 */
export function listPending() {
  return [...requests.values()].map(summarize);
}

/**
 * 挂一条待确认请求，等人点。
 * @returns {Promise<'allow'|'deny'|'timeout'|'cancelled'>}
 */
export function ask({ kind = 'save', title, summary = '', timeoutMs = DEFAULT_TIMEOUT_MS, agent }) {
  const id = randomUUID();
  return new Promise((resolve) => {
    const createdAt = Date.now();
    const expiresAt = createdAt + timeoutMs;
    const agentLabel = typeof agent === 'string' && agent ? agent : currentAgent();
    const timer = setTimeout(() => {
      requests.delete(id);
      resolve('timeout');
    }, timeoutMs);
    timer.unref?.();
    requests.set(id, {
      id,
      kind,
      title,
      summary,
      agent: agentLabel,
      createdAt: new Date(createdAt).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
      settle(outcome) {
        clearTimeout(timer);
        requests.delete(id);
        resolve(outcome);
      },
    });
  });
}

/** 主人点了按钮。 */
export function decide(id, allow) {
  const entry = requests.get(id);
  if (!entry) return false;
  entry.settle(allow ? 'allow' : 'deny');
  return true;
}

/** 锁定/卸载时把没答的请求一律按拒绝处理，别让会话一直吊着。 */
export function cancelAll() {
  for (const entry of [...requests.values()]) entry.settle('cancelled');
}
