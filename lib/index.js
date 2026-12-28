/**
 * Credential vault — Host half.
 *
 * Owns the encrypted file, the local key, the HTTP surface the panel reads
 * through, and the three agent tools. Nothing here writes a secret into the
 * session log: the panel talks to `/api/credential-vault/*`, tools hand values
 * to the system clipboard inside this process, and clipboard delivery happens
 * inside this process.
 */
import { VaultStore, resolveVaultRoot } from './store.js';
import { cancelAll } from './pending.js';
import { cancelAllGuides } from './guide.js';
import { registerVaultRoutes, clearVaultClipboard } from './server.js';
import { registerVaultTools, vaultPromptSection } from './tools.js';
import { registerVaultMcp } from './mcp.js';

export const inject = ['webServer', 'tools', 'systemPrompt'];

export function apply(ctx) {
  const log = ctx.logger ?? console;
  const root = resolveVaultRoot();
  const store = new VaultStore({ root, log });

  /* A vault that locks itself also wipes the password we may have put on the
   * clipboard, so an idle machine never leaves a secret sitting there. */
  store.onLock = () => {
    clearVaultClipboard();
    /* 锁上之后会话的写入请求一律作废，别让工具一直吊着等一个不会来的确认。 */
    cancelAll();
    /* 引导卡也一样：库锁着没法存，会话那边直接收到「已取消」。 */
    cancelAllGuides('cancelled');
  };

  store.ready = store.init().catch((error) => {
    log.warn?.(`credential-vault: init failed: ${error?.message ?? error}`);
  });

  registerVaultRoutes(ctx, store);
  /* 给 Codex / 其他 Agent 的 MCP 入口；未启用或令牌不对一律拒绝。 */
  registerVaultMcp(ctx, store);

  /* Agent tools stay usable while the vault is unlocked; each call checks. */
  ctx.effect(() => registerVaultTools(ctx, store));
  ctx.effect(() => ctx.systemPrompt.section(vaultPromptSection()));

  ctx.effect(() => () => {
    cancelAll();
    cancelAllGuides('cancelled');
    clearVaultClipboard();
    store.dispose();
  });

  log.info?.(`credential-vault: vault root ${root}`);
}
