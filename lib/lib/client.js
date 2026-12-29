/**
 * Credential vault — Client half.
 *
 * Registers the sidebar button and the central panel, then talks to the Host
 * half over `/api/credential-vault/*`. The page never holds a key: masked
 * values come from the Host, `copy` writes the clipboard on the Host side, and
 * `reveal` returns one field for a few seconds at a time.
 */
window.__ModuleLoader__.load({
  id: 'dsh-credential-vault',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;

    const API = '/api/credential-vault/';

    async function call(method, args) {
      const response = await fetch(API + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(args ?? {}),
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!payload || payload.ok !== true) {
        const error = new Error(payload?.message || `请求失败 (${response.status})`);
        error.code = payload?.code ?? `HTTP_${response.status}`;
        /* 版本冲突（别处改过同一条）需要把当前版本带回去，好让面板给主人选 */
        if (payload?.current) error.current = payload.current;
        if (payload?.scope) error.scope = payload.scope;
        throw error;
      }
      return payload.data;
    }

    const CSS = `
/* 所有盒子都按 border-box 算：否则 width:100% 的输入框会再加上 padding/border 往外戳，
   弹窗里那排输入框就是这么溢出右边的 */
.cv-root, .cv-root *, .cv-root *::before, .cv-root *::after,
.cv-guideWrap, .cv-guideWrap *, .cv-guideWrap *::before, .cv-guideWrap *::after { box-sizing: border-box; }
.cv-root { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; container: vault / inline-size;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font-size: 13px; line-height: 1.45; }
.cv-head { display: flex; align-items: center; gap: 8px; padding: 10px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); flex: 0 0 auto; }
.cv-head h1 { font-size: 14px; font-weight: 600; margin: 0 8px 0 0; display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.cv-head .cv-grow { min-width: 0; flex: 1 1 0; gap: 6px; }
.cv-head .cv-search { min-width: 0; flex: 1 1 140px; height: 32px; }
.cv-head .cv-btn { min-height: 32px; justify-content: center; }
.cv-head .cv-search + button { display: block; max-width: min(150px, 32%); overflow: hidden; text-overflow: ellipsis; }
.cv-root button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.cv-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); flex: 0 0 auto; }
.cv-dot.on { background: var(--dsw-alias-state-success-primary); }
.cv-dot.warn { background: var(--dsw-alias-state-warn-primary); }
.cv-grow { flex: 1 1 auto; }
.cv-btn { font: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; padding: 4px 9px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.cv-btn:hover { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l2); }
.cv-btn:disabled { opacity: .5; cursor: default; }
.cv-btn.primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #fff; }
.cv-btn.tiny { padding: 1px 7px; font-size: 12px; border-radius: 6px; }
.cv-search { font: inherit; color: inherit; background: var(--dsw-alias-bg-base); padding: 4px 9px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; width: 200px; }
.cv-search:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }
.cv-body { display: flex; flex: 1 1 auto; min-height: 0; }
.cv-col { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.cv-col > * { flex-shrink: 0; }
.cv-tree { flex: 0 0 150px; border-right: 1px solid var(--dsw-alias-border-l1); overflow: auto; padding: 8px 6px;
  background: var(--dsw-alias-bg-layer-1); }
.cv-list { flex: 0 0 268px; border-right: 1px solid var(--dsw-alias-border-l1); overflow: auto; }
.cv-detail { flex: 1 1 auto; overflow: auto; padding: 14px 18px; }
.cv-treeItem { display: flex; justify-content: space-between; gap: 6px; padding: 4px 8px; border-radius: 6px;
  cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: 12.5px; }
.cv-treeItem:hover { background: var(--dsw-alias-bg-layer-2); }
.cv-treeItem.sel { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-weight: 600; }
.cv-treeTitle { padding: 6px 8px 2px; font-size: 11px; letter-spacing: .04em; text-transform: uppercase;
  color: var(--dsw-alias-label-secondary); }
.cv-treeHead { display: flex; align-items: center; justify-content: space-between; padding-right: 6px; }
.cv-row { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  cursor: pointer; }
.cv-row:hover { background: var(--dsw-alias-bg-layer-1); }
.cv-row.sel { background: var(--dsw-alias-bg-layer-2); box-shadow: inset 3px 0 var(--dsw-alias-brand-primary); }
.cv-rowMain { min-width: 0; flex: 1 1 auto; }
.cv-rowTitle { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cv-rowSub { color: var(--dsw-alias-label-secondary); font-size: 12px; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.cv-avatar { width: 26px; height: 26px; border-radius: 7px; background: var(--dsw-alias-bg-layer-2);
  display: flex; align-items: center; justify-content: center; font-size: 13px; flex: 0 0 auto; }
.cv-field { display: flex; align-items: flex-start; gap: 8px; padding: 7px 0; border-bottom: 1px dashed var(--dsw-alias-border-l1); }
.cv-fieldLabel { flex: 0 0 84px; padding-top: 5px; color: var(--dsw-alias-label-secondary); font-size: 12.5px; }
.cv-gen { margin: 2px 0 10px; padding: 10px 12px; border-radius: 10px;
  background: var(--dsw-alias-bg-l2, #f7f8fa); border: 1px solid var(--dsw-alias-border-l1); }
.cv-genRow { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 3px 0; }
.cv-genValue { flex: 1 1 auto; min-width: 0; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 13px; word-break: break-all; letter-spacing: .5px; }
.cv-genOpt { display: inline-flex; align-items: center; gap: 4px; font-size: 12px;
  color: var(--dsw-alias-label-secondary); cursor: pointer; user-select: none; }
.cv-genDialog { width: min(460px, 100%); }
.cv-fieldValue { flex: 1 1 auto; min-width: 0; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 12.5px; word-break: break-all; }
.cv-mask { letter-spacing: 2px; color: var(--dsw-alias-label-secondary); }
.cv-h { font-size: 17px; font-weight: 650; margin: 2px 0 2px; }
.cv-sub { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.cv-input { font: inherit; color: inherit; background: var(--dsw-alias-bg-layer-1); width: 100%; padding: 6px 9px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; }
.cv-input:hover { border-color: var(--dsw-alias-border-l1); }
.cv-input:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }
.cv-panel { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1);
  padding: 12px 14px; margin-top: 12px; }
.cv-tag { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11.5px; margin-right: 5px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.cv-tags { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
.cv-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px;
  font-size: 12px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary); }
.cv-chip.add { cursor: pointer; color: var(--dsw-alias-label-secondary); background: transparent; }
.cv-chip.add:hover { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.cv-chipX { border: 0; background: transparent; cursor: pointer; padding: 0 1px; line-height: 1;
  color: var(--dsw-alias-label-secondary); font-size: 13px; }
.cv-chipX:hover { color: var(--dsw-alias-state-error-primary); }
.cv-select { width: 100%; max-width: 320px; }
.cv-readonly .cv-fieldValue { white-space: pre-wrap; }
.cv-otp { font-family: ui-monospace, Consolas, monospace; font-size: 19px; letter-spacing: 3px;
  color: var(--dsw-alias-brand-primary); }
.cv-empty { color: var(--dsw-alias-label-secondary); text-align: center; padding: 48px 12px; font-size: 13px; }
.cv-toast { position: sticky; bottom: 10px; margin: 0 14px 10px; align-self: flex-end; padding: 7px 12px;
  border-radius: 8px; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 6px 20px rgba(0,0,0,.18); font-size: 12.5px; z-index: 5; }
.cv-toast.error { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.cv-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
/* 会话请求确认：要挡住整个面板，逼主人看一眼再点 */
.cv-backupList { max-height: 46vh; overflow: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; }
.cv-backupRow { display: flex; align-items: center; gap: 10px; padding: 8px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); }
.cv-backupRow:last-child { border-bottom: 0; }
.cv-backupAt { font-size: 13px; font-weight: 600; }
.cv-warnBox { margin-top: 10px; padding: 10px; border-radius: 8px; font-size: 12.5px;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-state-warn-primary); }
/* 切库弹窗的每个库占一整行：名字/大小一行，路径另起一行，路径太长也不挤坏布局 */
.cv-vaultRow { display: flex; flex-direction: column; gap: 3px; padding: 8px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); }
.cv-vaultRow:last-child { border-bottom: 0; }
.cv-vaultRow.cv-cur { background: var(--dsw-alias-bg-layer-1); }
.cv-vaultTop { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cv-vaultName { font-size: 13px; font-weight: 600; }
.cv-vaultMeta { font-size: 12px; color: var(--dsw-alias-label-secondary); flex: 1 1 auto; }
.cv-vaultPath { font-size: 11.5px; color: var(--dsw-alias-label-secondary);
  word-break: break-all; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.cv-scrim { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: flex;
  align-items: center; justify-content: center; z-index: 60; padding: 16px; }
.cv-lockPass { display: flex; flex-direction: column; gap: 8px; width: 100%; max-width: 300px; margin-top: 12px; }
.cv-passErr { font-size: 12px; color: var(--dsw-alias-label-error, #e5484d); }
/* 弹窗：宽窄跟着视口走，高矮也不许超出屏幕——里面放不下就自己滚 */
.cv-confirm { width: min(460px, 100%); max-height: 100%; overflow: auto; background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-brand-primary); border-radius: 12px; padding: 16px 18px;
  box-shadow: 0 18px 50px rgba(0,0,0,.35); }
.cv-confirm.w-sm { width: min(420px, 100%); }
.cv-confirm.w-md { width: min(520px, 100%); }
.cv-confirm.w-lg { width: min(620px, 100%); }
.cv-confirm.w-xl { width: min(720px, 100%); }
.cv-confirm h3 { margin: 0 0 4px; font-size: 15px; color: var(--dsw-alias-label-primary); }
.cv-confirm .cv-sum { font-size: 12.5px; color: var(--dsw-alias-label-secondary); line-height: 1.7;
  margin: 8px 0 12px; word-break: break-all; }
.cv-badge { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 999px;
  font-size: 11px; background: var(--dsw-alias-state-warn-primary); color: #1b1206; }
.cv-foot { display: flex; gap: 10px; align-items: center; padding: 6px 14px; border-top: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary); font-size: 11.5px; background: var(--dsw-alias-bg-layer-1); flex: 0 0 auto; }
.cv-mask-lock { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
  height: 100%; color: var(--dsw-alias-label-secondary); }
.cv-kbd { font-family: ui-monospace, monospace; font-size: 11px; border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 4px; padding: 0 4px; color: var(--dsw-alias-label-secondary); }
/* 第四批：到期提醒条 / 批量条 / 勾选 / 搜索高亮 / 命令面板 */
/* 泄露比对区块：跟提醒横条同级的独立块，标题一行、动作一行、结果一张表 */
.cv-breach { padding: 12px 14px; margin-bottom: 12px; border-radius: 10px;
  background: var(--dsw-alias-bg-l2, #f7f8fa); border: 1px solid var(--dsw-alias-border-l1, #e3e6ea); }
.cv-breachHead { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 4px; }
.cv-breachTitle { font-weight: 600; font-size: 13.5px; }
.cv-breach .cv-panel { background: transparent; border: none; padding: 0; }
.cv-breach .cv-field:last-child { border-bottom: none; }
.cv-remind { display: flex; align-items: center; gap: 10px; padding: 6px 14px; flex: 0 0 auto;
  border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.cv-remindTag { font-size: 12px; font-weight: 600; white-space: nowrap; }
.cv-remindList { display: flex; gap: 8px; flex: 1 1 auto; overflow: auto; }
.cv-remindItem { border: 1px solid var(--dsw-alias-border-l1); background: transparent; cursor: pointer;
  border-radius: 999px; padding: 2px 10px; font-size: 12px; color: var(--dsw-alias-label-primary); white-space: nowrap; }
.cv-remindItem.overdue { border-color: var(--dsw-alias-label-error, #e5484d); color: var(--dsw-alias-label-error, #e5484d); }
.cv-remindItem.soon { border-color: var(--dsw-alias-state-warn-primary); }
.cv-batchBar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 14px; flex: 0 0 auto;
  border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); font-size: 12.5px; }
.cv-check { margin-top: 2px; width: 15px; height: 15px; accent-color: var(--dsw-alias-brand-primary); cursor: pointer; }
.cv-row.picked { background: var(--dsw-alias-bg-layer-2); }
.cv-row[draggable="true"] { cursor: grab; }
.cv-treeItem.drop { outline: 2px dashed var(--dsw-alias-brand-primary); outline-offset: -2px; }
.cv-hit { background: var(--dsw-alias-state-warn-primary); color: #1b1206; border-radius: 3px; padding: 0 1px; }
.cv-cmd { width: min(560px, 100%); }
.cv-cmdList { max-height: min(460px, 60vh); overflow: auto; margin-top: 10px; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); gap: 2px; }
.cv-cmdGroup { grid-column: 1 / -1; padding: 8px 10px 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 600; }
.cv-cmdItem .cv-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cv-cmdItem { display: flex; align-items: center; justify-content: space-between; gap: 10px; text-align: left;
  background: transparent; border: 0; border-radius: 8px; padding: 8px 10px; cursor: pointer;
  color: var(--dsw-alias-label-primary); font-size: 13px; }
.cv-cmdItem:hover, .cv-cmdItem:focus { background: var(--dsw-alias-bg-layer-2); outline: none; }
/* 类型模板：表单分组 / 只读小标 / 详情页的类型徽章 / 类型管理弹窗 */
.cv-typeGroup { margin: 10px 0 4px; padding: 8px 10px 4px; border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
.cv-typeGroupHead { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin-bottom: 6px; }
.cv-typeSecret { font-size: 11px; opacity: .75; }
.cv-typeBadge { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 999px;
  font-size: 11.5px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.cv-typeCard { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.cv-typeCard.sel { border-color: var(--dsw-alias-brand-primary); }
.cv-typeTop { display: flex; align-items: center; gap: 8px; }
.cv-typeName { flex: 1 1 auto; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.cv-typeHint { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.cv-typeFields { display: flex; flex-wrap: wrap; gap: 4px; }
.cv-typeField { font-size: 11px; padding: 1px 7px; border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.cv-typeEditor { display: flex; flex-direction: column; gap: 8px; margin-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 10px; }
.cv-typeEditorRow { display: flex; align-items: center; gap: 6px; }
.cv-typeList { max-height: 320px; overflow: auto; display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }
.cv-rowsHead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 14px 0 6px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); letter-spacing: .02em; }
.cv-rows { display: flex; flex-direction: column; gap: 8px; }
.cv-frow { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; transition: border-color .12s ease, background .12s ease; }
.cv-frow:hover { border-color: var(--dsw-alias-border-l2); }
.cv-frow.fixed { background: var(--dsw-alias-bg-layer-2); }
.cv-frow.view { padding: 7px 10px; }
.cv-frowHead { display: flex; align-items: center; gap: 6px; min-height: 26px; padding-bottom: 6px; border-bottom: 1px dashed var(--dsw-alias-border-l1); }
.cv-grip { flex: 0 0 auto; cursor: grab; color: var(--dsw-alias-label-secondary); font-size: 13px; user-select: none; }
.cv-grip.off { cursor: default; opacity: .4; }
.cv-rowLabelText { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.cv-rowHint { margin-left: auto; text-align: right; }
.cv-rowValue { font-size: 13px; color: var(--dsw-alias-label-primary); word-break: break-word; }
.cv-rowLabel { flex: 1 1 auto; min-width: 96px; background: transparent; border-color: transparent; font-weight: 600; color: var(--dsw-alias-label-primary); padding-left: 4px; }
.cv-rowLabel:hover { border-color: var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.cv-rowLabel:focus { background: var(--dsw-alias-bg-base); border-color: var(--dsw-alias-brand-primary); }
.cv-rowKind { flex: 0 0 118px; }
.cv-rowInput { width: 100%; }
.cv-frow.view .cv-frowHead { border-bottom: 0; padding-bottom: 0; }
.cv-icon { flex: 0 0 auto; width: 24px; height: 24px; line-height: 1; border-radius: 6px; border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 12px; }
.cv-icon:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l1); }
.cv-icon.on { color: var(--dsw-alias-brand-primary); }
.cv-facts { margin-left: auto; display: flex; gap: 2px; flex-shrink: 0; }
.cv-detail .cv-frowHead { flex-wrap: wrap; }
.cv-detail .cv-rowLabelText { white-space: normal; overflow-wrap: anywhere; }
.cv-detail, .cv-confirm { overflow-wrap: anywhere; }
.cv-confirm .cv-btn { max-width: 100%; white-space: normal; }
.cv-entryActions .cv-btn:not(.primary), .cv-head .cv-btn:not(.primary):not(:hover) { border-color: transparent; background: transparent; }
.cv-entryActions .cv-btn:not(.primary):hover { background: var(--dsw-alias-bg-layer-2); }
.cv-entryActions .cv-h { min-width: 0; flex: 1 1 160px; }
.cv-entryFoot { margin-top: 18px; border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 12px; justify-content: space-between; }
.cv-entryFoot button { color: var(--dsw-alias-label-error, var(--dsw-alias-label-secondary)); }
@container vault (max-width: 900px) {
  .cv-body .cv-tree { flex-basis: 120px; }
  .cv-body .cv-list { flex-basis: 200px; }
  .cv-body .cv-detail { padding: 12px; }
}
@container vault (max-width: 700px) {
  .cv-head, .cv-foot { flex-wrap: wrap; padding: 8px 10px; }
  .cv-head .cv-grow { order: 1; flex-basis: 100%; }
  .cv-head > button { margin-left: auto; }
  .cv-body { display: grid; grid-template-columns: 34% 1fr; grid-template-rows: minmax(0, 30%) minmax(0, 1fr); }
  .cv-body .cv-detail { grid-column: 1 / -1; border-top: 1px solid var(--dsw-alias-border-l1); }
  .cv-body .cv-list { border-right: 0; }
  .cv-foot { overflow-wrap: anywhere; }
  .cv-batchBar, .cv-remind { max-height: 20%; overflow: auto; }
}
@container vault (max-width: 480px) {
  .cv-head .cv-search { flex-basis: 100%; }
  .cv-head .cv-btn { padding-inline: 7px; }
  .cv-detail .cv-presetGrid { grid-template-columns: minmax(0, 1fr); }
}
.cv-fact { border: 1px solid transparent; background: transparent; border-radius: 6px; cursor: pointer; font-size: 12px; padding: 2px 5px; color: var(--dsw-alias-label-secondary); }
.cv-fact:hover { background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l1); }
.cv-section { margin-top: 14px; }
.cv-sectionHead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); letter-spacing: .02em; }
.cv-presetGrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.cv-preset { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); cursor: pointer; text-align: left; color: var(--dsw-alias-label-primary); font-size: 13px; }
.cv-preset:hover { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); }
.cv-presetIcon { flex: 0 0 auto; }
.cv-presetLabel { flex: 1 1 auto; }
/* 会话引导卡：贴在会话输入框上方（conversation.input.dock），主人只填密码 */
.cv-guide { margin: 0 0 8px; padding: 10px 12px; border: 1px solid var(--dsw-alias-brand-primary); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1); box-shadow: 0 4px 16px rgba(0,0,0,.12); font-size: 13px; text-align: left; }
.cv-guideHead { display: flex; align-items: flex-start; gap: 8px; }
.cv-guideIcon { flex: 0 0 auto; font-size: 18px; line-height: 1.2; }
.cv-guideTitleWrap { flex: 1 1 auto; min-width: 0; }
.cv-guideTitle { font-weight: 650; font-size: 13.5px; }
.cv-guideType { margin-left: 6px; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 500;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.cv-guideReason { margin-top: 2px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.cv-guideX { flex: 0 0 auto; border: 0; background: transparent; cursor: pointer; color: var(--dsw-alias-label-secondary);
  font-size: 12px; padding: 2px 6px; border-radius: 6px; }
.cv-guideX:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.cv-guideGrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 10px; margin-top: 10px; }
.cv-guideCell { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.cv-guideCell.wide { grid-column: 1 / -1; }
.cv-guideCell > span { font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.cv-guideCell .cv-input { padding: 5px 8px; font-size: 13px; }
.cv-guidePwdRow { display: flex; align-items: stretch; gap: 6px; min-width: 0; }
.cv-guidePwdRow .cv-input { flex: 1 1 auto; min-width: 0; }
.cv-eye { flex: 0 0 auto; padding: 0 9px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2, #c9d2e0);
  background: var(--dsw-alias-bg-layer-1, #ffffff); color: var(--dsw-alias-label-primary, #172033);
  cursor: pointer; font-size: 14px; line-height: 1.3; white-space: nowrap; }
.cv-eye:hover { background: var(--dsw-alias-bg-layer-2, #eef2f9); }
.cv-eye.on { border-color: var(--dsw-alias-brand-primary, #4d6bfe); color: var(--dsw-alias-brand-primary, #4d6bfe); }
.cv-secretInput { display: flex; align-items: stretch; gap: 6px; min-width: 0; }
.cv-secretInput .cv-input { flex: 1 1 auto; min-width: 0; }
.cv-guideFields { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.cv-guideFieldsHead { display: flex; align-items: center; gap: 8px; font-size: 11.5px; font-weight: 600;
  color: var(--dsw-alias-label-secondary); margin-top: 8px; }
.cv-guideFieldRow { display: grid; grid-template-columns: minmax(90px, 140px) minmax(0, 1fr) auto auto; gap: 6px; align-items: center; }
.cv-guideFieldRow .cv-input { padding: 5px 8px; font-size: 13px; }
.cv-guideRoll { flex: 0 0 auto; white-space: nowrap; padding: 4px 9px; font-size: 12px; }
.cv-guideRollOpt { display: inline-flex; align-items: center; gap: 4px; margin-top: 2px; font-size: 11px; line-height: 1.3;
  color: var(--dsw-alias-label-secondary); cursor: pointer; user-select: none; width: fit-content; }
.cv-guideRollOpt input { margin: 0; width: auto; accent-color: var(--dsw-alias-brand-primary, #4d6bfe); }
.cv-guideRollOpt input:disabled { cursor: default; }
.cv-guideAuto { margin-top: 6px; font-size: 11.5px; color: var(--dsw-alias-brand-primary); }
.cv-guideMeta { margin-top: 8px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.cv-guideBar { display: flex; align-items: center; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.cv-guideHint { flex: 1 1 220px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.cv-guideErr { margin-top: 6px; font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.cv-guideFlash { margin: 0 0 8px; padding: 7px 12px; border-radius: 10px; font-size: 12.5px; text-align: left;
  border: 1px solid var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-brand-primary); }
@media (max-width: 560px) {
  .cv-guideGrid { grid-template-columns: 1fr; }
  .cv-guideFieldRow { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
}
`;

    function PanelIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 20;
      const active = props?.active === true;
      const stroke = active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)';
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('circle', { cx: 9, cy: 9, r: 4.2, stroke, strokeWidth: 1.8 }),
        h('path', { d: 'M12.2 12.2 L19.4 19.4', stroke, strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('path', { d: 'M16.2 16.2 L18.6 13.8', stroke, strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('circle', { cx: 9, cy: 9, r: 1.3, fill: stroke }),
      );
    }

    const TYPE_ICON = {
      login: '🔑',
      apikey: '🧩',
      token: '🎫',
      ssh: '🖥️',
      database: '🗄️',
      card: '💳',
      note: '📝',
      wifi: '📶',
      key: '📄',
      file: '📎',
      mail: '📧',
      cloud: '☁️',
      device: '🛰️',
      git: '🐙',
      domain: '🌐',
      social: '💬',
    };

    /* 老数据里出现过的别名，图标至少别退化成同一个钥匙 */
    const TYPE_ALIAS = {
      web: 'login', account: 'login', api: 'apikey', server: 'ssh', host: 'ssh',
      bank: 'card', network: 'wifi', repo: 'git', cert: 'key', text: 'note',
    };

    function canonicalId(id) {
      const raw = String(id || 'login');
      return TYPE_ICON[raw] ? raw : TYPE_ALIAS[raw] || raw;
    }

    /** 从目录里取一条类型；目录没到（首帧）或类型被删了都退化成通用模板。 */
    function typeMeta(catalog, id) {
      const want = canonicalId(id);
      const hit = (catalog || []).find((entry) => entry.id === want);
      if (hit) return hit;
      return {
        id: want,
        label: want === 'login' ? '网站登录' : want,
        icon: TYPE_ICON[want] || '🔑',
        hint: '',
        urlLabel: '地址',
        usernameLabel: '账号',
        passwordLabel: '密码',
        extras: [],
        noSecret: false,
        custom: false,
        orphan: true,
      };
    }

    /* ---------------- 行模型：一条凭据就是一排「行」 ----------------
       以前表单是写死的：账号、密码、再加几行模板给的。现在固定字段也画成行，
       只读详情和编辑表单都从 buildRows() 拿同一份数据，两边永远对得上。 */

    const KIND_LABEL = {
      text: '一行文字',
      multiline: '多行文字',
      url: '网址',
      email: '邮箱',
      date: '日期',
      bool: '开关',
      file: '文件',
    };

    const KIND_ICON = {
      text: 'Ab',
      multiline: '¶',
      url: '🔗',
      email: '@',
      date: '📅',
      bool: '◐',
      file: '📎',
    };

    /** 归一一个行的显示类型；认不出来就当普通文字，绝不抛错 */
    function kindOf(field) {
      const kind = String((field && field.kind) || 'text');
      return KIND_LABEL[kind] ? kind : 'text';
    }

    function kindLabel(field) {
      return KIND_LABEL[kindOf(field)] || '一行文字';
    }

    function kindIcon(field) {
      return KIND_ICON[kindOf(field)] || 'Ab';
    }

    /**
     * 类型模板自带哪些行：账号、密码（不存密码的类型没有）在前，附加行在后。
     * 新建时摆出来，「↺ 补回模板字段」也用它——都是普通行，之后归条目自己管。
     */
    function templateRows(meta) {
      if (!meta) return [];
      const rows = [];
      if (!meta.noSecret) {
        rows.push({
          key: 'username',
          label: meta.usernameLabel || '账号',
          kind: 'text',
          secret: false,
          origin: 'main',
          value: '',
        });
        rows.push({
          key: 'password',
          label: meta.passwordLabel || '密码',
          kind: 'text',
          secret: true,
          origin: 'main',
          value: '',
        });
      }
      for (const item of Array.isArray(meta.extras) ? meta.extras : []) {
        rows.push({
          key: item.key,
          label: item.label || item.key,
          kind: kindOf(item),
          secret: item.secret === true,
          origin: 'type',
          value: '',
        });
      }
      return rows;
    }

    /**
     * 把一条凭据摊平成行：就是它自己的 fields[]（账号、密码也在里面），
     * 外加一个只读的 TOTP 行（验证码是每次现算的，不是存储的数据行）。
     */
    function buildRows(item, meta) {
      if (!item) return [];
      const rows = [];
      for (const field of Array.isArray(item.fields) ? item.fields : []) {
        if (!field || !field.key) continue;
        rows.push({
          key: field.key,
          label: field.label || field.key,
          value: field.value == null ? '' : field.value,
          kind: kindOf(field),
          secret: field.secret === true,
          origin: field.origin === 'main' ? 'main' : field.origin === 'type' ? 'type' : 'custom',
          bytes: field.bytes,
          importedAt: field.importedAt,
        });
      }
      if (item.otp && item.otp.secret) {
        const slot = {
          key: 'otp',
          label: 'TOTP 验证码',
          value: '',
          kind: 'text',
          secret: true,
          origin: 'main',
          otpSlot: true,
        };
        const at = rows.findIndex((row) => row.key === 'password');
        if (at >= 0) rows.splice(at + 1, 0, slot);
        else rows.unshift(slot);
      }
      return rows;
    }

    /** 改一行（不可变）：返回新的 fields 数组 */
    function patchRowFields(fields, key, patch) {
      const list = Array.isArray(fields) ? fields.slice() : [];
      const index = list.findIndex((field) => field && field.key === key);
      if (index < 0) return list;
      list[index] = { ...list[index], ...patch };
      return list;
    }

    /** 新行自己长一个 key：从名字推，撞了就加序号 */
    function newRowKey(label, fields) {
      const base = String(label || 'field')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'field';
      const used = new Set((Array.isArray(fields) ? fields : []).map((field) => field && field.key));
      if (!used.has(base)) return base;
      let index = 2;
      while (used.has(`${base}-${index}`)) index += 1;
      return `${base}-${index}`;
    }
    const ENV_LABEL = { prod: '生产', staging: '预发', dev: '开发', local: '本地' };

    function maskPreview(value) {
      if (!value) return '—';
      return '•'.repeat(Math.min(14, Math.max(8, value.length)));
    }

    /** 文件大小说人话。 */
    function formatBytes(value) {
      const bytes = Number(value) || 0;
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    }

    /** 搜索高亮：把命中的那几段包成 <mark>，没命中就原样返回一个字符串。 */
    function highlightText(text, query) {
      const source = String(text ?? '');
      const needle = String(query ?? '').trim();
      if (!needle) return [source];
      const lower = source.toLowerCase();
      const target = needle.toLowerCase();
      const parts = [];
      let from = 0;
      for (let at = lower.indexOf(target); at >= 0; at = lower.indexOf(target, from)) {
        if (at > from) parts.push(source.slice(from, at));
        parts.push(h('mark', { className: 'cv-hit' }, source.slice(at, at + target.length)));
        from = at + target.length;
        if (parts.length > 24) break;
      }
      if (from < source.length) parts.push(source.slice(from));
      return parts.length ? parts : [source];
    }

    /* 密码框统一带「👁 查看」开关：写密码时能亲眼核对，默认仍是掩码 */
    function SecretInput({ value, onChange, onKeyDown, placeholder, autoFocus, className = 'cv-input', disabled }) {
      const [show, setShow] = useState(false);
      return h('div', { className: 'cv-secretInput' },
        h('input', {
          className,
          type: show ? 'text' : 'password',
          value: value || '',
          placeholder,
          autoFocus,
          disabled,
          autoComplete: 'off',
          onChange,
          onKeyDown,
        }),
        h('button', {
          className: `cv-eye${show ? ' on' : ''}`,
          type: 'button',
          title: show ? '隐藏密码' : '点击查看密码',
          'aria-label': show ? '隐藏密码' : '点击查看密码',
          disabled,
          onClick: () => setShow((prev) => !prev),
        }, show ? '🙈' : '👁'),
      );
    }

    function App() {
      const [status, setStatus] = useState({ state: 'loading' });
      const [rows, setRows] = useState([]);
      const [folders, setFolders] = useState([]);
      const [query, setQuery] = useState('');
      const [folder, setFolder] = useState('');
      const [selectedId, setSelectedId] = useState(null);
      const [detail, setDetail] = useState(null);
      const [draft, setDraft] = useState(null);
      const [revealed, setRevealed] = useState({});
      const [editing, setEditing] = useState(null);
      const [otp, setOtp] = useState(null);
      const [health, setHealth] = useState(null);
      const [audit, setAudit] = useState(null);
      const [dialog, setDialog] = useState(null);
      const [toast, setToast] = useState(null);
      const [saveState, setSaveState] = useState('idle');
      const [busy, setBusy] = useState(false);
      const [pending, setPending] = useState([]);
      const [allTags, setAllTags] = useState([]);
      const [tagInput, setTagInput] = useState('');
      const [newFolderOpen, setNewFolderOpen] = useState(false);
      const [newFolderName, setNewFolderName] = useState('');
      const [treeFolderOpen, setTreeFolderOpen] = useState(false);
      const [passInput, setPassInput] = useState('');
      const [passConfirm, setPassConfirm] = useState('');
      const [passError, setPassError] = useState('');
      /* 生成器只放在新建/编辑表单里，而且是「先生成预览 → 主人点『用这个』才填进去」。
         以前它在顶栏和详情页各有入口，点一下就把密码改掉还自动保存——手滑一次密码就没了。 */
      const [gen, setGen] = useState({
        open: false, length: 20, upper: true, digits: true, symbols: false, value: '', entropyBits: 0, show: false,
      });
      /* 编辑表单里逐行「👁 显示」，gen.show 则是整表一键显示/隐藏 */
      const [showRows, setShowRows] = useState({});
      /* 第四批：批量选择、到期提醒、Ctrl+K 命令面板、拖拽落点 */
      const [batch, setBatch] = useState(null); // null = 没开批量；{ ids: [] }
      const [reminders, setReminders] = useState([]);
      const [cmdOpen, setCmdOpen] = useState(false);
      const [cmdQuery, setCmdQuery] = useState('');
      const [dragOver, setDragOver] = useState('');
      /* 类型模板：内置 + 主人在库里自定义的，一进来就取一份，表单/详情/侧栏都认它 */
      const [types, setTypes] = useState([]);
      const [typeFilter, setTypeFilter] = useState('');
      const [typeCounts, setTypeCounts] = useState({});
      /* 泄露比对：结果与设置分开存，设置弹窗里改完立刻能重跑 */
      const [breach, setBreach] = useState(null);
      const [settings, setSettings] = useState(null);

      const detailRef = useRef(null);
      const pendingRef = useRef({});
      const saveTimer = useRef(null);
      const toastTimer = useRef(null);
      const revealTimer = useRef(null);
      const searchRef = useRef(null);

      detailRef.current = detail;

      const notify = useCallback((text, tone) => {
        setToast({ text, tone: tone || 'ok' });
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 2800);
      }, []);

      const refresh = useCallback(
        async (opts) => {
          try {
            const next = await call('state');
            setStatus(next);
            if (next.state === 'unlocked') {
              const listed = await call('list', {
                q: opts && opts.q !== undefined ? opts.q : query,
                folder: opts && opts.folder !== undefined ? opts.folder : folder,
                type: opts && opts.type !== undefined ? opts.type : typeFilter,
              });
              setRows(listed.items);
              setFolders(listed.folders);
              setAllTags(listed.tags ?? []);
              setReminders(listed.reminders ?? []);
              /* 类型目录跟着每次刷新走：主人在别处加了类型，这里立刻能选到 */
              const catalog = await call('types');
              setTypes(catalog.types ?? []);
              setTypeCounts(catalog.counts ?? {});
              /* 设置也一并取：比对区块要用它判断「本地库配没配」 */
              try {
                setSettings(await call('settings'));
              } catch { /* 取不到设置不影响主流程 */ }
            } else {
              setRows([]);
              setFolders([]);
              setDetail(null);
              setReminders([]);
            }
          } catch (error) {
            notify(error.message, 'error');
          }
        },
        [query, folder, typeFilter, notify],
      );

      useEffect(() => {
        refresh();
        // eslint-disable-next-line
      }, []);

      // The host locks the vault after a stretch of inactivity; poll the state
      // so the panel switches to the lock screen on its own.
      useEffect(() => {
        const timer = setInterval(() => {
          call('state')
            .then((next) => setStatus((prev) => (prev && prev.state === next.state && prev.rev === next.rev ? prev : next)))
            .catch(() => {});
        }, 30_000);
        return () => clearInterval(timer);
        // eslint-disable-next-line
      }, []);

      useEffect(() => {
        if (!status || status.state !== 'unlocked') return undefined;
        let alive = true;
        const tick = () => {
          call('pending')
            .then((next) => {
              if (!alive) return;
              setPending((prev) => (JSON.stringify(prev) === JSON.stringify(next.items) ? prev : next.items));
            })
            .catch(() => {});
        };
        tick();
        const timer = setInterval(tick, 2000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
        // eslint-disable-next-line
      }, [status && status.state]);

      useEffect(() => {
        if (!status || status.state !== 'unlocked') return undefined;
        const timer = setTimeout(() => refresh({ q: query }), 220);
        return () => clearTimeout(timer);
        // eslint-disable-next-line
      }, [query]);

      const select = useCallback(
        async (id) => {
          setSelectedId(id);
          setDraft(null);
          setEditing(null);
          setRevealed({});
          setHealth(null);
          setAudit(null);
          try {
            const item = await call('get', { id });
            setDetail(item);
          } catch (error) {
            setDetail(null);
            notify(error.message, 'error');
          }
        },
        [notify],
      );

      // Pick the first credential on its own, so the detail pane is never blank.
      useEffect(() => {
        if (!status || status.state !== 'unlocked') return;
        if (selectedId || rows.length === 0) return;
        // 正在「新建」或看体检/审计时不要抢回第一条：select() 会把 draft 清掉，
        // 之前就是这样把刚打开的新建表单瞬间关掉，看起来像按钮没反应
        if (draft || health || audit) return;
        select(rows[0].id);
        // eslint-disable-next-line
      }, [rows, status, selectedId, draft, health, audit]);

      const reveal = useCallback(
        async (field) => {
          if (revealed[field]) {
            setRevealed((prev) => {
              const next = { ...prev };
              delete next[field];
              return next;
            });
            return;
          }
          try {
            const result = await call('reveal', { id: selectedId, field });
            setRevealed((prev) => ({ ...prev, [field]: result.value }));
            if (revealTimer.current) clearTimeout(revealTimer.current);
            const ms = (result.expiresIn || 20) * 1000;
            revealTimer.current = setTimeout(() => setRevealed({}), ms);
          } catch (error) {
            notify(error.message, 'error');
          }
        },
        [revealed, selectedId, notify],
      );

      const copyField = useCallback(
        async (field) => {
          try {
            const result = await call('copy', { id: selectedId, field });
            notify(`已复制 ${result.chars} 个字符，${result.ttl} 秒后自动清除`);
            refresh();
          } catch (error) {
            notify(error.message, 'error');
          }
        },
        [selectedId, notify, refresh],
      );

      const togglePolicy = useCallback(async () => {
        if (!detailRef.current) return;
        const next = detailRef.current.agentPolicy === 'deny' ? 'allow' : 'deny';
        try {
          await call('policy', { id: detailRef.current.id, agentPolicy: next });
          setDetail((prev) => (prev ? { ...prev, agentPolicy: next } : prev));
          notify(next === 'deny' ? '已设为仅本人可见' : '已允许会话使用');
        } catch (error) {
          notify(error.message, 'error');
        }
      }, [notify]);


      const flush = useCallback(async () => {
        const patch = pendingRef.current;
        pendingRef.current = {};
        if (!detailRef.current) return;
        setSaveState('saving');
        /* 放在 try 外面：catch 里要拿它给「用我的覆盖」兜底 */
        const clean = {};
        try {
          // 只把真正改过的字段送上去；detail 里的密码是掩码，整条回写会把密码写坏
          for (const [key, value] of Object.entries(patch)) {
            if (key === 'otp') continue;
            if (typeof value === 'string' && value.includes('•')) continue;
            clean[key] = value;
          }
          if (Object.keys(clean).length) {
            const saved = await call('update', {
              id: detailRef.current.id,
              patch: clean,
              expectedRev: detailRef.current.rev,
            });
            setDetail((prev) => (prev ? { ...prev, rev: saved.itemRev } : prev));
          }
          setSaveState('saved');
          refresh();
        } catch (error) {
          setSaveState('error');
          if (error.code === 'REV_CONFLICT') {
            /* 别处已经改过：把选择权交回主人，绝不静默覆盖 */
            if (error.scope === 'vault') {
              /* 整个库被另一个进程换了，单条覆盖没有意义——只能重新读盘 */
              pendingRef.current = {};
              setDialog({ kind: 'vaultStale', message: error.message });
              return;
            }
            setDialog({ kind: 'conflict', message: error.message, current: error.current, patch: clean });
            return;
          }
          notify(error.message, 'error');
        }
      }, [refresh, notify]);

      const commit = useCallback(
        (patch) => {
          setDetail((prev) => (prev ? { ...prev, ...patch } : prev));
          pendingRef.current = { ...pendingRef.current, ...patch };
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(() => {
            flush();
          }, 450);
        },
        [flush],
      );

      const reload = useCallback(async () => {
        if (!detailRef.current) return;
        try {
          const item = await call('get', { id: detailRef.current.id });
          setDetail(item);
          setRevealed({});
        } catch (error) {
          notify(error.message, 'error');
        }
      }, [notify]);

      useEffect(() => {
        if (!detail || !detail.otp) {
          setOtp(null);
          return undefined;
        }
        let alive = true;
        const tick = () => {
          call('otp', { id: detail.id })
            .then((result) => {
              if (alive) setOtp(result);
            })
            .catch(() => {
              if (alive) setOtp(null);
            });
        };
        tick();
        const timer = setInterval(tick, 5000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [detail && detail.id, detail && detail.otp]);

      useEffect(() => {
        if (status.state !== 'unlocked') {
          setCmdOpen(false);
          setCmdQuery('');
          setBatch(null);
        }
      }, [status.state]);

      useEffect(() => {
        const onKey = (event) => {
          if (!(event.ctrlKey || event.metaKey)) return;
          const key = event.key.toLowerCase();
          if (status.state !== 'unlocked' && key !== 'l') return;
          if (key === 'k') {
            event.preventDefault();
            setCmdQuery('');
            setCmdOpen(true);
          } else if (key === 'f') {
            event.preventDefault();
            searchRef.current?.focus();
          } else if (key === 'n') {
            event.preventDefault();
            startCreate();
          } else if (key === 'l') {
            event.preventDefault();
            toggleLock();
          } else if (key === 'b') {
            event.preventDefault();
            toggleBatch();
          }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // eslint-disable-next-line
      }, [status.state, passInput, folder, typeFilter, types]);

      function startCreate() {
        /* 侧栏选中了某个类型，新建就直接用那个模板 */
        const startType = typeFilter || 'login';
        setDraft({
          type: startType,
          title: '',
          url: '',
          /* 模板自带的行（含账号、密码）先摆出来，想改就改、想删就删、想加就加 */
          fields: templateRows(typeMeta(types, startType)),
          otp: null,
          folder: folder || '',
          tags: [],
          env: null,
          notes: '',
        });
        setDetail(null);
        setSelectedId(null);
        setHealth(null);
        setAudit(null);
        setGen((prev) => ({ ...prev, open: false, value: '', show: false }));
        setShowRows({});
        setEditing('title');
      }

      function startBlank() {
        startCreate();
      }

      /* 「编辑」走同一条表单，只是带上 id：保存时走 update。每一行都是普通行，
         打码的机密行没动就保持原值，动了就按新值存。 */
      function startEdit(item) {
        if (!item) return;
        setDraft({
          id: item.id,
          type: item.type || 'login',
          title: item.title || '',
          url: item.url || '',
          fields: Array.isArray(item.fields) ? item.fields.map((field) => ({ ...field })) : [],
          otp: item.otp || null,
          folder: item.folder || '',
          tags: Array.isArray(item.tags) ? item.tags : [],
          env: item.env || null,
          notes: item.notes || '',
        });
        setGen((prev) => ({ ...prev, open: false, value: '', show: false }));
        setShowRows({});
        setHealth(null);
        setAudit(null);
        setEditing(null);
      }

      async function toggleLock() {
        try {
          if (status.state === 'unlocked') {
            /* 免输密码（本机密钥）模式：光 lock() 只清本进程内存，同一台电脑上的
               别的程序照样解得开 —— 先问主人要不要顺手设个主密码把库真正锁死。 */
            if (status.kekMode !== 'passphrase') {
              setDialog({ kind: 'lockhard', pass: '', again: '' });
              return;
            }
            const locked = await call('lock', { mode: 'hard' });
            notify(`已强化锁定，内存中的明文已清除（版本 ${locked.rev}）`);
          } else {
            /* 主密码库：先在锁屏那张卡里输一遍口令 */
            if (status.kekMode === 'passphrase' && !passInput) {
              setPassError('请输入主密码');
              return;
            }
            await call('unlock', { passphrase: passInput });
            setPassInput('');
            setPassError('');
            notify('已解锁');
          }
          setRevealed({});
          setDetail(null);
          setDraft(null);
          refresh();
        } catch (error) {
          if (error.code === 'BAD_PASSPHRASE' || error.code === 'PASSPHRASE_REQUIRED') setPassError(error.message);
          else notify(error.message, 'error');
        }
      }

      /* 主人点了确认/拒绝 → 结掉这条请求，会话那边才继续往下走。 */
      async function decidePending(id, allow) {
        try {
          await call('decide', { id, allow });
          setPending((prev) => prev.filter((entry) => entry.id !== id));
          notify(allow ? '已允许，库已更新' : '已拒绝，库未发生变更');
          if (allow) await refresh();
        } catch (error) {
          notify(error.message, 'error');
        }
      }

      function renderPending() {
        const req = pending[0];
        if (!req) return null;
        const who = req.agent ? '外部 Agent 请求' : '会话请求';
        return h(
          'div',
          { className: 'cv-scrim' },
          h(
            'div',
            { className: 'cv-confirm' },
            h('h3', null,
              req.kind === 'update' ? `${who}修改凭据`
                : req.kind === 'delete' ? `${who}删除凭据`
                  : req.kind === 'field' ? `${who}修改凭据字段`
                    : `${who}保存凭据`),
            req.agent ? h('div', { className: 'cv-sum' }, `来源：${req.agent}`) : null,
            h('div', { className: 'cv-sum' }, `名称：${req.title}`),
            req.summary ? h('div', { className: 'cv-sum' }, req.summary) : null,
            pending.length > 1 ? h('div', { className: 'cv-sum' }, `另有 ${pending.length - 1} 条请求排队`) : null,
            h(
              'div',
              { className: 'cv-bar', style: { justifyContent: 'flex-end' } },
              h('button', { className: 'cv-btn', onClick: () => decidePending(req.id, false) }, '拒绝'),
              h('button', { className: 'cv-btn primary', onClick: () => decidePending(req.id, true) },
                req.kind === 'delete' ? '允许删除' : req.kind === 'update' || req.kind === 'field' ? '允许修改' : '允许写入'),
            ),
          ),
        );
      }

      /* ——— 分组：下拉选已有的，或就地新建 ——— */
      async function createFolder(apply) {
        const name = newFolderName.trim();
        if (!name) return;
        try {
          await call('addFolder', { name });
          setNewFolderOpen(false);
          setTreeFolderOpen(false);
          setNewFolderName('');
          await refresh();
          apply?.(name);
          notify(`已建立分组「${name}」`);
        } catch (error) {
          notify(error.message, 'error');
        }
      }

      function folderPicker(value, apply) {
        return h(
          'div',
          null,
          h(
            'select',
            {
              className: 'cv-input cv-select',
              value: value || '',
              onChange: (event) => {
                const next = event.target.value;
                if (next === '__new__') {
                  setNewFolderOpen(true);
                  setNewFolderName('');
                  return;
                }
                apply(next);
              },
            },
            h('option', { value: '' }, '未分组'),
            folders.map((entry) =>
              h('option', { key: entry.folder, value: entry.folder },
                entry.count ? `${entry.folder}（${entry.count}）` : `${entry.folder}（空）`)),
            h('option', { value: '__new__' }, '＋ 新建分组…'),
          ),
          newFolderOpen
            ? h(
                'div',
                { className: 'cv-bar', style: { marginTop: 6 } },
                h('input', {
                  className: 'cv-input',
                  autoFocus: true,
                  placeholder: '分组名称，例如 客户 / 阿里云',
                  value: newFolderName,
                  onChange: (event) => setNewFolderName(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') createFolder(apply);
                  },
                }),
                h('button', { className: 'cv-btn tiny primary', onClick: () => createFolder(apply) }, '创建'),
                h('button', {
                  className: 'cv-btn tiny',
                  onClick: () => {
                    setNewFolderOpen(false);
                    setNewFolderName('');
                  },
                }, '取消'),
              )
            : null,
        );
      }

      /* ——— 标签：卡片化，能删、能点已有的加、能回车新加 ——— */
      function tagEditor(tags, apply) {
        const list = Array.isArray(tags) ? tags : [];
        const add = (raw) => {
          const tag = String(raw || '').trim().replace(/^#/, '');
          if (!tag || list.includes(tag)) return;
          apply([...list, tag]);
          setTagInput('');
        };
        const rest = allTags.filter((entry) => !list.includes(entry.tag)).slice(0, 8);
        return h(
          'div',
          null,
          h(
            'div',
            { className: 'cv-tags' },
            list.length
              ? list.map((tag) =>
                  h('span', { className: 'cv-chip', key: tag },
                    `#${tag}`,
                    h('button', {
                      className: 'cv-chipX',
                      title: '移除这个标签',
                      onClick: () => apply(list.filter((entry) => entry !== tag)),
                    }, '×')))
              : h('span', { className: 'cv-sub' }, '暂无标签'),
          ),
          h(
            'div',
            { className: 'cv-bar', style: { marginTop: 6 } },
            h('input', {
              className: 'cv-input',
              list: 'cv-tag-options',
              placeholder: '输入标签后回车确认',
              value: tagInput,
              onChange: (event) => setTagInput(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  add(tagInput);
                }
              },
            }),
            h('datalist', { id: 'cv-tag-options' },
              allTags.map((entry) => h('option', { key: entry.tag, value: entry.tag }))),
          ),
          rest.length
            ? h(
                'div',
                { className: 'cv-tags', style: { marginTop: 6 } },
                h('span', { className: 'cv-sub', style: { marginRight: 4 } }, '已有：'),
                rest.map((entry) =>
                  h('button', { className: 'cv-chip add', key: entry.tag, onClick: () => add(entry.tag) }, `#${entry.tag}`)),
              )
            : null,
        );
      }

      async function saveDraft() {
        if (!draft) return;
        if (!draft.title || !draft.title.trim()) {
          notify('请先填写凭据名称', 'error');
          setEditing('title');
          return;
        }
        setBusy(true);
        const tags = String(draft.tagsText ?? (draft.tags || []).join(', '))
          .split(/[,，;；\s]+/)
          .map((tag) => tag.trim())
          .filter(Boolean);
        try {
          if (draft.id) {
            // 编辑：整张表单的行都送上去；打码的机密行没动，后端会保留库里的原值
            const patch = {
              title: draft.title,
              url: draft.url,
              folder: draft.folder,
              notes: draft.notes,
              tags,
              type: draft.type,
              /* 所有行（含账号、密码）都在这里：改名、换格式、排序、删除都靠它落库 */
              fields: (draft.fields || []).filter((field) => field && field.key),
            };
            const result = await call('update', { id: draft.id, patch });
            setDraft(null);
            setGen((prev) => ({ ...prev, open: false, value: '', show: false }));
        setShowRows({});
            notify('修改已保存');
            await refresh();
            await select(result.id);
          } else {
            const result = await call('save', { item: { ...draft, tags } });
            setDraft(null);
            setGen((prev) => ({ ...prev, open: false, value: '', show: false }));
        setShowRows({});
            notify('已保存');
            await refresh();
            await select(result.id);
          }
        } catch (error) {
          notify(error.message, 'error');
        } finally {
          setBusy(false);
        }
      }

      /* 取消：新建就直接收掉；编辑则回到刚才那条的详情。 */
      function cancelDraft() {
        const id = draft && draft.id;
        setDraft(null);
        setEditing(null);
        setGen((prev) => ({ ...prev, open: false, value: '' }));
        if (id) select(id);
        else refresh();
      }

      async function removeItem() {
        if (!detail) return;
        setBusy(true);
        try {
          await call('delete', { id: detail.id });
          notify('已移入回收站，可在回收站恢复');
          setDetail(null);
          setSelectedId(null);
          refresh();
        } catch (error) {
          notify(error.message, 'error');
        } finally {
          setBusy(false);
        }
      }

      async function runHealth() {
        try {
          const result = await call('health');
          // 体检要占右栏：先把「新建」草稿和已选条目收起来，否则右栏还显示表单
          setDraft(null);
          setDetail(null);
          setSelectedId(null);
          setHealth(result);
          setAudit(null);
          /* 换库或重开时旧比对结果必须清掉：它对应的是上一份条目标题 */
          setBreach(null);
        } catch (error) {
          notify(error.message, 'error');
        }
      }

      async function runAudit() {
        try {
          const result = await call('audit', { limit: 60 });
          setDraft(null);
          setDetail(null);
          setSelectedId(null);
          setAudit(result.entries);
          setHealth(null);
        } catch (error) {
          notify(error.message, 'error');
        }
      }
      async function runBackups() {
        setBusy(true);
        try {
          const data = await call('backups');
          setDialog({ kind: 'backups', data, picking: null, confirmName: null });
        } catch (error) {
          notify(error.message, 'error');
        } finally {
          setBusy(false);
        }
      }

      async function restoreBackup(name) {
        setBusy(true);
        try {
          const result = await call('restoreBackup', { name });
          notify(`已回到 ${result.restored}：${result.before.itemCount} → ${result.after.itemCount} 条`);
          setDialog(null);
          setDetail(null);
          setSelectedId(null);
          await refresh();
        } catch (error) {
          notify(error.message, 'error');
        } finally {
          setBusy(false);
        }
      }

      /* 摇一个候选密码，只放进预览，不碰草稿、更不碰库。 */
      async function rollPassword(patch) {
        const cfg = { ...gen, ...(patch || {}) };
        try {
          const withSymbols = cfg.symbols === true;
          const result = await call('generate', {
            length: cfg.length,
            upper: cfg.upper,
            digits: cfg.digits,
            symbols: withSymbols,
            charset: withSymbols ? 'symbols' : 'alnum',
          });
          setGen((prev) => ({ ...prev, ...(patch || {}), value: result.value, entropyBits: result.entropyBits }));
        } catch (error) {
          notify(error.message, 'error');
        }
      }

      /* 打开面板就顺手摇一个，省得主人多点一下。 */
      async function openGenerator() {
        setGen((prev) => ({ ...prev, open: true }));
        await rollPassword();
      }

      /* 只有这一下会把密码写进表单——而且还得再点「保存」才落库。 */
      function applyGenerated() {
        if (!gen.value) return;
        setDraft((prev) => {
          if (!prev) return prev;
          const fields = Array.isArray(prev.fields) ? prev.fields.slice() : [];
          const at = fields.findIndex((field) => field && field.key === 'password');
          if (at >= 0) fields[at] = { ...fields[at], value: gen.value, secret: true };
          else fields.push({ key: 'password', label: '密码', kind: 'text', secret: true, origin: 'main', value: gen.value });
          return { ...prev, fields };
        });
        setGen((prev) => ({ ...prev, open: false }));
        notify(`已填入 ${gen.value.length} 位密码，点击「保存」后生效`);
      }

      /* ---------------------------------------------------------- 第四批工具 */

      /* 批量：选中态只存在内存里，点「完成」就散。 */
      function toggleBatch() {
        setBatch((prev) => (prev ? null : { ids: [] }));
      }

      function toggleBatchId(id) {
        setBatch((prev) => {
          if (!prev) return { ids: [id] };
          const ids = prev.ids.includes(id) ? prev.ids.filter((entry) => entry !== id) : [...prev.ids, id];
          return { ...prev, ids };
        });
      }

      async function runBulk(payload) {
        const ids = batch?.ids ?? [];
        if (ids.length === 0) {
          notify('请先选择条目', 'error');
          return;
        }
        setBusy(true);
        try {
          const result = await call('bulk', { ids, ...payload });
          const label = { folder: '移到分组', 'tag-add': '加标签', 'tag-remove': '去标签', delete: '删除' }[payload.action];
          notify(`${label}：${result.changed} 条${result.missing.length ? `，${result.missing.length} 条未找到` : ''}`);
          setBatch({ ids: [] });
          setDetail(null);
          setSelectedId(null);
          await refresh();
        } catch (error) {
          notify(error.message, 'error');
        } finally {
          setBusy(false);
        }
      }

      async function moveOne(id, target) {
        try {
          await call('bulk', { ids: [id], action: 'folder', folder: target });
          notify(`已移动至「${target || '未分组'}」`);
          await refresh();
          if (selectedId === id) select(id);
        } catch (error) {
          notify(error.message, 'error');
        }
      }

      /* 文件型凭据：还原到临时目录，把路径写进提示里，到点自己删。 */
      async function materialize(id, fieldKey) {
        try {
          const result = await call('materialize', { id, field: fieldKey, ttlSeconds: 120 });
          notify(`已释放 ${result.name} 至 ${result.path}，${result.expiresIn} 秒后自动删除`);
        } catch (error) {
          notify(error.message, 'error');
        }
      }

      /* 多库：一个窗口可以管几个 vault.enc（工作 / 私人 / 项目）。 */
      /* 设置弹窗：只放「改了立刻生效」的项。改完不立刻关，方便一次调好几项。 */
      async function openSettings() {
        try {
          const [data, mcp] = await Promise.all([
            call('settings'),
            call('mcpStatus').catch(() => null),
          ]);
          setSettings(data);
          setDialog({ kind: 'settings', draft: { ...data }, mcp, saving: false });
        } catch (error) {
          notify(error.message, 'error');
        }
      }

      async function openVaults() {
        setBusy(true);
        try {
          const data = await call('vaults');
          setDialog({ kind: 'vaults', data, newName: '', confirmRoot: null });
        } catch (error) {
          notify(error.message, 'error');
        } finally {
          setBusy(false);
        }
      }

      async function switchVault(root) {
        setBusy(true);
        try {
          const result = await call('switchVault', { root });
          setDialog(null);
          setDraft(null);
          setDetail(null);
          setSelectedId(null);
          setBatch(null);
          await refresh();
          notify(result?.status?.state === 'unlocked'
            ? `已切换至「${result.status.vaultName}」`
            : `已切换至「${result?.status?.vaultName || root}」，该库仍处于锁定状态`);
        } catch (error) {
          notify(error.message, 'error');
        } finally {
          setBusy(false);
        }
      }

      async function createVault() {
        const name = String(dialog.newName || '').trim();
        if (!name) {
          notify('请填写库名称');
          return;
        }
        setBusy(true);
        try {
          const result = await call('createVault', { name });
          setDialog(null);
          setSelectedId(null);
          setDetail(null);
          await refresh();
          notify(`已创建库「${result?.status?.vaultName || name}」，当前为空`);
        } catch (error) {
          notify(error.message, 'error');
        } finally {
          setBusy(false);
        }
      }

      /* 命令面板：一个输入框，回车就跑第一条能匹配上的动作。 */
      function commandList() {
        const actions = [
          { id: 'new', group: '凭据管理', label: '新建一条凭据', hint: 'Ctrl+N', run: () => startBlank() },
          { id: 'batch', label: batch ? '退出批量操作' : '批量操作', hint: 'Ctrl+B', run: toggleBatch },
          { id: 'types', label: '管理凭据类型', run: () => setDialog({ kind: 'types', edit: null }) },
          { id: 'vaults', label: '切换或新建库', run: () => openVaults() },
          { id: 'health', group: '安全与访问', label: '安全核对', run: () => runHealth() },
          { id: 'audit', label: '审计', run: () => runAudit() },
          { id: 'passphrase', label: '保护方式（本机密钥 / 主密码）', run: () => setDialog({ kind: 'passphrase', mode: status.kekMode || 'dpapi', pass: '', again: '' }) },
          { id: 'lock', label: status.state === 'unlocked' ? '锁定金库' : '解锁金库', hint: 'Ctrl+L', run: () => toggleLock() },
          { id: 'settings', label: '设置', run: () => openSettings() },
          { id: 'backup', group: '备份与迁移', label: '备份与回滚', run: () => runBackups() },
          { id: 'export', label: '导出加密备份', run: () => setDialog({ kind: 'export' }) },
          { id: 'import', label: '导入加密备份', run: () => setDialog({ kind: 'import' }) },
          { id: 'otpauth', label: '导入 otpauth（TOTP 迁移）', run: () => setDialog({ kind: 'otpauth', text: '' }) },
          { id: 'file', label: '导入文件凭据（.pem / 私钥）', run: () => setDialog({ kind: 'importFile', source: '', title: '' }) },
          { id: 'folder', label: '从文件夹导入凭据表', run: () => setDialog({ kind: 'folder', path: '', preview: null }) },
          { id: 'share', label: '导出单条分享包', run: () => setDialog({ kind: 'share', passphrase: '', days: 7, note: '' }) },
        ];
        const q = cmdQuery.trim().toLowerCase();
        const matched = q ? actions.filter((entry) => entry.label.toLowerCase().includes(q)) : actions;
        const hits = q
          ? rows
              .filter((row) => row.title.toLowerCase().includes(q) || (row.usernameMasked || '').toLowerCase().includes(q))
              .slice(0, 6)
              .map((row) => ({
                id: `row-${row.id}`,
                label: row.title,
                hint: row.usernameMasked || row.url || '',
                run: () => select(row.id),
              }))
          : [];
        return [...matched, ...hits];
      }

      const locked = status.state !== 'unlocked';


      return h(
        'div',
        { className: 'cv-root' },
        h('style', null, CSS),
        h(
          'header',
          { className: 'cv-head' },
          h(
            'h1',
            null,
            '凭据管理',
            h('span', {
              className: `cv-dot ${status.state === 'unlocked' ? 'on' : ''}`,
              title: status.state === 'unlocked' ? '已解锁' : '已锁定',
            }),
          ),
          h(
            'div',
            { className: 'cv-bar cv-grow' },
            h('input', {
              ref: searchRef,
              className: 'cv-search',
              disabled: locked,
              'aria-label': '搜索凭据',
              placeholder: '搜索标题 / 账号 / 标签…',
              value: query,
              onChange: (event) => setQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Escape') setQuery('');
              },
            }),
            h('button', {
              className: 'cv-btn',
              title: `当前库：${status.vaultName || status.root || ''}。点击可切换或新建库`,
              onClick: openVaults,
              disabled: locked,
            }, `库：${status.vaultName || '选择库'}`),
            h(
              'button',
              { className: 'cv-btn primary', onClick: startBlank, disabled: locked },
              '新建',
            ),
            h('button', { className: 'cv-btn', onClick: openSettings, disabled: locked, title: '自动锁定、剪贴板清除、泄露比对来源' }, '⚙ 设置'),
            h('button', {
              className: 'cv-btn',
              title: '批量操作、安全核对、审计、备份与回滚、导入导出、凭据类型、分享、保护方式（Ctrl+K）',
              onClick: () => {
                setCmdQuery('');
                setCmdOpen(true);
              },
              disabled: locked,
            }, '更多'),
          ),
          h(
            'button',
            { className: 'cv-btn', onClick: toggleLock },
            locked ? '解锁' : '锁定',
          ),
        ),
        !locked && reminders.length
          ? h(
              'div',
              { className: 'cv-remind' },
              h('span', { className: 'cv-remindTag' }, '⏰ 到期提醒'),
              h(
                'div',
                { className: 'cv-remindList' },
                reminders.slice(0, 4).map((entry) =>
                  h(
                    'button',
                    {
                      key: entry.id,
                      className: `cv-remindItem ${entry.bucket}`,
                      title: '点击可跳转至该条目',
                      onClick: () => {
                        setFolder('');
                        refresh({ folder: '' });
                        select(entry.id);
                      },
                    },
                    entry.bucket === 'overdue'
                      ? `${entry.title} · 已过期 ${Math.abs(entry.days)} 天`
                      : `${entry.title} · ${entry.days <= 0 ? '今天' : `${entry.days} 天后`}到期`,
                  ),
                ),
                reminders.length > 4
                  ? h('span', { className: 'cv-sub' }, `还有 ${reminders.length - 4} 条`)
                  : null,
              ),
              h('button', { className: 'cv-btn tiny', onClick: () => setReminders([]) }, '收起'),
            )
          : null,
        !locked && batch
          ? h(
              'div',
              { className: 'cv-batchBar' },
              h('span', null, `已选 ${batch.ids.length} 条`),
              h('button', {
                className: 'cv-btn tiny',
                onClick: () => setBatch({ ids: rows.map((row) => row.id) }),
              }, '全选'),
              h('button', {
                className: 'cv-btn tiny',
                onClick: () => setBatch({ ids: [] }),
              }, '清空'),
              h('button', {
                className: 'cv-btn tiny',
                disabled: !batch.ids.length || busy,
                onClick: () => setDialog({ kind: 'bulkFolder', ids: batch.ids, folder: '' }),
              }, '移到分组…'),
              h('button', {
                className: 'cv-btn tiny',
                disabled: !batch.ids.length || busy,
                onClick: () => setDialog({ kind: 'bulkTag', ids: batch.ids, tag: '', mode: 'add' }),
              }, '加标签…'),
              h('button', {
                className: 'cv-btn tiny',
                disabled: !batch.ids.length || busy,
                onClick: () => setDialog({ kind: 'bulkTag', ids: batch.ids, tag: '', mode: 'remove' }),
              }, '移除标签…'),
              h('button', {
                className: 'cv-btn tiny',
                disabled: !batch.ids.length || busy,
                onClick: () => setDialog({ kind: 'bulkDelete', ids: batch.ids }),
              }, '删除…'),
              h('button', { className: 'cv-btn tiny', onClick: () => setBatch(null) }, '退出多选'),
            )
          : null,
        h(
          'div',
          { className: 'cv-body' },
          h(
            'aside',
            { className: 'cv-tree cv-col' },
            h('div', { className: 'cv-treeHead' },
              h('span', { className: 'cv-treeTitle' }, '分组'),
              h('button', {
                className: 'cv-btn tiny',
                title: '新建分组',
                onClick: () => {
                  setTreeFolderOpen((prev) => !prev);
                  setNewFolderName('');
                },
              }, '＋'),
            ),
            treeFolderOpen
              ? h('div', { className: 'cv-bar', style: { padding: '0 8px 8px' } },
                  h('input', {
                    className: 'cv-input',
                    autoFocus: true,
                    placeholder: '分组名称',
                    value: newFolderName,
                    onChange: (event) => setNewFolderName(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') createFolder();
                      if (event.key === 'Escape') setTreeFolderOpen(false);
                    },
                  }),
                  h('button', { className: 'cv-btn tiny primary', onClick: () => createFolder() }, '创建'),
                )
              : null,
            h(
              'div',
              {
                className: `cv-treeItem ${folder === '' ? 'sel' : ''} ${dragOver === '__all__' ? 'drop' : ''}`,
                onClick: () => {
                  setFolder('');
                  refresh({ folder: '' });
                },
                onDragOver: (event) => {
                  event.preventDefault();
                  setDragOver('__all__');
                },
                onDragLeave: () => setDragOver(''),
                onDrop: (event) => {
                  event.preventDefault();
                  setDragOver('');
                  const id = event.dataTransfer.getData('text/plain');
                  if (id) moveOne(id, '');
                },
              },
              h('span', null, '📁 全部'),
              h('span', null, String(status.itemCount ?? 0)),
            ),
            folders.map((entry) =>
              h(
                'div',
                {
                  key: entry.folder,
                  className: `cv-treeItem ${folder === entry.folder ? 'sel' : ''} ${dragOver === entry.folder ? 'drop' : ''}`,
                  onClick: () => {
                    setFolder(entry.folder);
                    refresh({ folder: entry.folder });
                  },
                  onDragOver: (event) => {
                    event.preventDefault();
                    setDragOver(entry.folder);
                  },
                  onDragLeave: () => setDragOver(''),
                  onDrop: (event) => {
                    event.preventDefault();
                    setDragOver('');
                    const id = event.dataTransfer.getData('text/plain');
                    if (id) moveOne(id, entry.folder);
                  },
                },
                h('span', null, `· ${entry.folder}`),
                h('span', null, String(entry.count)),
              ),
            ),
            /* 类型筛选：同一批条目按「这是什么凭据」再看一遍 */
            h('div', { className: 'cv-treeHead', style: { marginTop: 10 } },
              h('span', { className: 'cv-treeTitle' }, '类型'),
              h('button', {
                className: 'cv-btn tiny',
                title: '新建、修改或删除类型模板',
                onClick: () => setDialog({ kind: 'types', edit: null }),
              }, '⚙'),
            ),
            (types.length ? types : [])
              .filter((entry) => (typeCounts[entry.id] ?? 0) > 0 || typeFilter === entry.id)
              .map((entry) =>
                h(
                  'div',
                  {
                    key: entry.id,
                    className: `cv-treeItem ${typeFilter === entry.id ? 'sel' : ''}`,
                    title: entry.hint || entry.label,
                    onClick: () => {
                      const next = typeFilter === entry.id ? '' : entry.id;
                      setTypeFilter(next);
                      refresh({ type: next });
                    },
                  },
                  h('span', null, `${entry.icon || '•'} ${entry.label}`),
                  h('span', null, String(typeCounts[entry.id] ?? 0)),
                ),
              ),
            typeFilter
              ? h('div', {
                  className: 'cv-treeItem',
                  onClick: () => {
                    setTypeFilter('');
                    refresh({ type: '' });
                  },
                }, h('span', null, '✕ 清除类型筛选'), h('span', null, ''))
              : null,
          ),
          h(
            'section',
            { className: 'cv-list cv-col' },
            locked
              ? h('div', { className: 'cv-empty' }, '凭据库已锁定')
              : rows.length === 0
                ? h('div', { className: 'cv-empty' }, query.trim() || folder || typeFilter
                    ? h('div', null, '没有匹配的凭据', h('div', { style: { marginTop: 8 } },
                        h('button', { className: 'cv-btn tiny', onClick: () => {
                          setQuery('');
                          setFolder('');
                          setTypeFilter('');
                          if (!query) refresh({ q: '', folder: '', type: '' });
                        } }, '清除筛选')))
                    : '暂无凭据，点击「新建」添加')
                : rows.map((row) => {
                    const picked = !!batch && batch.ids.includes(row.id);
                    return h(
                      'div',
                      {
                        key: row.id,
                        className: `cv-row ${selectedId === row.id ? 'sel' : ''} ${picked ? 'picked' : ''}`,
                        draggable: !batch,
                        title: batch ? '点击选择' : '可拖至左侧分组',
                        onDragStart: (event) => {
                          event.dataTransfer.setData('text/plain', row.id);
                          event.dataTransfer.effectAllowed = 'move';
                        },
                        onClick: () => (batch ? toggleBatchId(row.id) : select(row.id)),
                      },
                      batch
                        ? h('input', {
                            type: 'checkbox',
                            className: 'cv-check',
                            checked: picked,
                            readOnly: true,
                          })
                        : h('div', { className: 'cv-avatar', title: typeMeta(types, row.type).label },
                            typeMeta(types, row.type).icon),
                      h(
                        'div',
                        { className: 'cv-rowMain' },
                        h(
                          'div',
                          { className: 'cv-rowTitle' },
                          row.favorite ? '★ ' : '',
                          ...highlightText(row.title, query),
                        ),
                        h(
                          'div',
                          { className: 'cv-rowSub' },
                          ...highlightText(row.usernameMasked || row.url || '—', query),
                        ),
                      ),
                    );
                  }),
          ),
          h(
            'section',
            { className: 'cv-detail cv-col' },
            locked
              ? h(
                  'div',
                  { className: 'cv-mask-lock' },
                  h('div', { style: { fontSize: 26 } }, '🔒'),
                  h('div', null, '库已锁定，内存中不保留明文'),
                  status.error ? h('div', { className: 'cv-sub' }, status.error) : null,
                  status.kekMode === 'passphrase'
                    ? h(
                        'div',
                        { className: 'cv-lockPass' },
                        h('div', { className: 'cv-sub' }, '此库由主密码保护，需输入主密码解锁'),
                        h(SecretInput, {
                          autoFocus: true,
                          placeholder: '主密码',
                          value: passInput,
                          onChange: (event) => {
                            setPassInput(event.target.value);
                            setPassError('');
                          },
                          onKeyDown: (event) => {
                            if (event.key === 'Enter') toggleLock();
                          },
                        }),
                        passError ? h('div', { className: 'cv-passErr' }, passError) : null,
                        h('button', { className: 'cv-btn primary', onClick: toggleLock }, '解锁'),
                      )
                    : h('button', { className: 'cv-btn primary', onClick: toggleLock }, '解锁'),
                )
              : draft
                ? renderDraft()
                : health
                  ? renderCheck()
                  : audit
                    ? renderAudit()
                    : detail
                      ? renderDetail()
                      : h(
                          'div',
                          { className: 'cv-empty' },
                          '从列表选择凭据，或点击「新建」',
                          h('div', { style: { marginTop: 10 } }, h('span', { className: 'cv-kbd' }, 'Ctrl'), ' + ',
                            h('span', { className: 'cv-kbd' }, 'K'), ' 更多操作 · ',
                            h('span', { className: 'cv-kbd' }, 'Ctrl'), ' + ',
                            h('span', { className: 'cv-kbd' }, 'N'), ' 新建 · ',
                            h('span', { className: 'cv-kbd' }, 'Ctrl'), ' + ',
                            h('span', { className: 'cv-kbd' }, 'L'), ' 锁定'),
                        ),
          ),
        ),
        toast ? h('div', { className: `cv-toast ${toast.tone === 'error' ? 'error' : ''}` }, toast.text) : null,
        !locked && cmdOpen ? renderCommandPalette() : null,
        dialog ? renderDialog() : null,
        pending.length ? renderPending() : null,
        h(
          'footer',
          { className: 'cv-foot' },
          h('span', null, `存储位置：${status.root || '…'}`),
          h('span', null, '·'),
          h('span', null, `共 ${status.itemCount ?? 0} 条`),
          h('span', null, '·'),
          h('span', null,
            saveState === 'saving' ? '正在保存…' : saveState === 'saved' ? '已保存' : saveState === 'error' ? '保存失败' : '自动保存已启用'),
        ),
      );

      /* 生成器面板：只存在于表单内部，摇出来的东西先给你看，点「用这个」才填进密码框。 */
      function renderGenerator() {
        const box = (key, label, on) =>
          h('label', { className: 'cv-genOpt' },
            h('input', {
              type: 'checkbox',
              checked: Boolean(gen[key]),
              onChange: (event) => rollPassword({ [key]: event.target.checked }),
            }),
            h('span', null, label),
          );
        return h(
          'div',
          { className: 'cv-gen' },
          h('div', { className: 'cv-genRow' },
            h('span', { className: 'cv-sub' }, '候选密码'),
            h('code', { className: 'cv-genValue' }, gen.value || '…'),
            h('span', { className: 'cv-sub' }, gen.entropyBits ? `强度约 ${gen.entropyBits} bit` : ''),
          ),
          h('div', { className: 'cv-genRow' },
            h('span', { className: 'cv-sub' }, '长度'),
            h('input', {
              className: 'cv-input',
              type: 'number',
              min: 8,
              max: 128,
              style: { width: 70 },
              value: gen.length,
              onChange: (event) => {
                const next = Math.max(8, Math.min(128, Number(event.target.value) || 20));
                setGen((prev) => ({ ...prev, length: next }));
              },
              onBlur: () => rollPassword(),
            }),
            box('upper', '大写', gen.upper),
            box('digits', '数字', gen.digits),
            box('symbols', '符号', gen.symbols),
            h('button', { className: 'cv-btn tiny', onClick: () => rollPassword() }, '🎲 重新生成'),
          ),
          h('div', { className: 'cv-sub', style: { marginTop: 6 } },
            '默认只用大小写字母和数字，避免部分应用提示「非法字符」；应用明确要求特殊字符时再勾选「符号」。'),
          h('div', { className: 'cv-bar', style: { marginTop: 6 } },
            h('button', { className: 'cv-btn primary tiny', onClick: applyGenerated, disabled: !gen.value }, '使用'),
            h('button', { className: 'cv-btn tiny', onClick: () => setGen((prev) => ({ ...prev, open: false })) }, '收起'),
            h('span', { className: 'cv-sub' }, '填入后需点击「保存」才会写入库'),
          ),
        );
      }

      /* 编辑表单：下面的行可以一行一行加，不再写死。
         每一行都能改名字、选怎么填、标不标机密、上下挪或者拖着挪。 */
      function renderDraft() {
        const meta = typeMeta(types, draft.type);
        const fields = Array.isArray(draft.fields) ? draft.fields : [];
        const put = (key, patch) => setDraft({ ...draft, fields: patchRowFields(fields, key, patch) });
        const drop = (key) => setDraft({ ...draft, fields: fields.filter((field) => field && field.key !== key) });
        const move = (key, delta) => {
          const index = fields.findIndex((field) => field && field.key === key);
          const target = index + delta;
          if (index < 0 || target < 0 || target >= fields.length) return;
          const next = fields.slice();
          const [moved] = next.splice(index, 1);
          next.splice(target, 0, moved);
          setDraft({ ...draft, fields: next });
        };

        /* 值控件的形状由这一行自己说了算 */
        const valueControl = (row, onChange, revealed) => {
          const kind = kindOf(row);
          if (kind === 'multiline') {
            return h('textarea', {
              className: 'cv-input cv-rowInput',
              rows: 3,
              placeholder: '支持多行文本',
              value: row.value ?? '',
              onChange: (event) => onChange(event.target.value),
            });
          }
          if (kind === 'bool') {
            return h('select', {
              className: 'cv-input cv-select cv-rowInput',
              value: row.value === '是' || row.value === 'true' ? '是' : '否',
              onChange: (event) => onChange(event.target.value),
            }, ['是', '否'].map((item) => h('option', { key: item, value: item }, item)));
          }
          const inputType = row.secret && !revealed
            ? 'password'
            : kind === 'url'
              ? 'url'
              : kind === 'email'
                ? 'email'
                : 'text';
          const placeholder = kind === 'url'
            ? 'https://example.com'
            : kind === 'email'
              ? 'me@example.com'
              : kind === 'date'
                ? '2026-01-31'
                : '';
          return h('input', {
            className: 'cv-input cv-rowInput',
            type: inputType,
            placeholder,
            value: row.value ?? '',
            onChange: (event) => onChange(event.target.value),
          });
        };

        /* 可以随便加的那种行：改名、换类型、标机密、挪位置、删掉 */
        const dropHandler = (key) => (event) => {
          const from = event.dataTransfer.getData('application/x-cv-field');
          if (!from || from === key) return;
          event.preventDefault();
          const list = fields.slice();
          const fromIndex = list.findIndex((entry) => entry && entry.key === from);
          const toIndex = list.findIndex((entry) => entry && entry.key === key);
          if (fromIndex < 0 || toIndex < 0) return;
          const [moved] = list.splice(fromIndex, 1);
          list.splice(toIndex, 0, moved);
          setDraft({ ...draft, fields: list });
        };

        const fieldCard = (field) => {
          const head = h('div', { className: 'cv-frowHead' },
            h('span', { className: 'cv-grip', title: '拖动可调整顺序' }, '⠿'),
            h('input', {
              className: 'cv-input cv-rowLabel',
              value: field.label ?? field.key,
              placeholder: '字段名称',
              onChange: (event) => put(field.key, { label: event.target.value }),
            }),
            h('select', {
              className: 'cv-input cv-select cv-rowKind',
              value: kindOf(field),
              title: '字段类型',
              onChange: (event) => put(field.key, { kind: event.target.value }),
            }, Object.keys(KIND_LABEL).map((kind) =>
              h('option', { key: kind, value: kind }, `${KIND_ICON[kind]} ${KIND_LABEL[kind]}`))),
            h('button', {
              className: `cv-icon${field.secret ? ' on' : ''}`,
              title: field.secret ? '机密字段：列表打码，会话不投递' : '普通字段：明文显示',
              onClick: () => put(field.key, { secret: !field.secret }),
            }, field.secret ? '🔒' : '🔓'),
            field.secret
              ? h('button', {
                  className: `cv-icon${showRows[field.key] !== undefined ? showRows[field.key] : gen.show ? ' on' : ''}`,
                  title: (showRows[field.key] !== undefined ? showRows[field.key] : gen.show) ? '隐藏这一行密码' : '点击查看这一行密码',
                  'aria-label': (showRows[field.key] !== undefined ? showRows[field.key] : gen.show) ? '隐藏密码' : '查看密码',
                  onClick: () => setShowRows((prev) => ({
                    ...prev,
                    [field.key]: !(prev[field.key] !== undefined ? prev[field.key] : gen.show),
                  })),
                }, (showRows[field.key] !== undefined ? showRows[field.key] : gen.show) ? '🙈' : '👁')
              : null,
            h('button', { className: 'cv-icon', title: '上移', onClick: () => move(field.key, -1) }, '↑'),
            h('button', { className: 'cv-icon', title: '下移', onClick: () => move(field.key, 1) }, '↓'),
            h('button', { className: 'cv-icon', title: '删除该字段', onClick: () => drop(field.key) }, '×'),
          );
          const revealed = showRows[field.key] !== undefined ? Boolean(showRows[field.key]) : Boolean(gen.show);
          const control = valueControl(field, (value) => put(field.key, { value }), revealed);
          /* 密码这一行额外给个「生成」按钮：任何行都能当密码用，但最常见的还是它 */
          const valueArea = field.key === 'password'
            ? h('div', { className: 'cv-bar', style: { gap: 6, alignItems: 'center' } },
                h('div', { style: { flex: '1 1 auto' } }, control),
                h('button', {
                  className: 'cv-btn tiny',
                  title: '生成随机强密码并填入这一行',
                  onClick: () => (gen.open ? setGen((prev) => ({ ...prev, open: false })) : openGenerator()),
                }, gen.open ? '收起' : '✨ 生成'))
            : control;
          return h('div', {
            key: field.key,
            className: 'cv-frow',
            draggable: true,
            onDragStart: (event) => {
              event.dataTransfer.setData('application/x-cv-field', field.key);
              event.dataTransfer.effectAllowed = 'move';
            },
            onDragOver: (event) => {
              const kinds = Array.from(event.dataTransfer.types || []);
              if (kinds.includes('application/x-cv-field')) event.preventDefault();
            },
            onDrop: dropHandler(field.key),
          }, head, valueArea);
        };

        /* 模板里还有、但现在没的行：一键补回来 */
        const reseed = () => {
          const have = new Set(fields.filter(Boolean).map((field) => field.key));
          const missing = templateRows(meta).filter((row) => !have.has(row.key));
          if (!missing.length) {
            notify('模板字段已全部包含');
            return;
          }
          setDraft({ ...draft, fields: [...fields, ...missing] });
          notify(`已补回 ${missing.length} 个字段`);
        };

        /* 换类型：把新模板还缺的行补进来；旧模板里空着的附加行顺手收走，填过的一律留着。
           账号 / 密码行（origin=main）永远保留；称呼没被主人改过的话，跟着新模板改叫法。 */
        const changeType = (next) => {
          const nextMeta = typeMeta(types, next);
          const oldUserLabel = meta.usernameLabel || '账号';
          const oldPassLabel = meta.passwordLabel || '密码';
          const newUserLabel = nextMeta.usernameLabel || '账号';
          const newPassLabel = nextMeta.passwordLabel || '密码';
          const keep = fields
            .filter((field) => field && !(field.origin === 'type' && !String(field.value ?? '').trim()))
            .map((field) => {
              if (field.origin !== 'main') return field;
              if (field.key === 'username' && field.label === oldUserLabel && newUserLabel !== oldUserLabel) {
                return { ...field, label: newUserLabel };
              }
              if (field.key === 'password' && field.label === oldPassLabel && newPassLabel !== oldPassLabel) {
                return { ...field, label: newPassLabel };
              }
              return field;
            });
          const have = new Set(keep.map((field) => field.key));
          const add = templateRows(nextMeta).filter((row) => !have.has(row.key));
          setDraft({ ...draft, type: next, fields: [...keep, ...add] });
        };

        const typeRow = h('div', { className: 'cv-field' },
          h('div', { className: 'cv-fieldLabel' }, '类型'),
          h('div', { className: 'cv-fieldValue' },
            h('select', {
              className: 'cv-input cv-select',
              value: canonicalId(draft.type),
              onChange: (event) => changeType(event.target.value),
            }, (types.length ? types : [meta]).map((entry) =>
              h('option', { key: entry.id, value: entry.id },
                `${entry.icon || ''} ${entry.label}${entry.custom ? '（自定义）' : ''}`)))),
          h('button', {
            className: 'cv-btn tiny',
            title: '管理类型模板',
            onClick: () => setDialog({ kind: 'types', edit: null }),
          }, '⚙ 管理类型'),
        );

        const titleRow = h('div', { className: 'cv-field', style: { alignItems: 'center' } },
          h('div', { className: 'cv-fieldLabel' }, '名称'),
          h('div', { className: 'cv-fieldValue' },
            h('input', {
              className: 'cv-input',
              type: 'text',
              placeholder: '例如 GitHub 主账号',
              value: draft.title ?? '',
              autoFocus: editing === 'title',
              onChange: (event) => setDraft({ ...draft, title: event.target.value }),
            })),
        );

        const urlRow = h('div', { className: 'cv-field', style: { alignItems: 'center' } },
          h('div', { className: 'cv-fieldLabel' }, meta.urlLabel || '地址'),
          h('div', { className: 'cv-fieldValue' },
            h('input', {
              className: 'cv-input',
              type: 'text',
              placeholder: 'https://example.com',
              value: draft.url ?? '',
              onChange: (event) => setDraft({ ...draft, url: event.target.value }),
            })),
        );

        const emptyHint = fields.length
          ? null
          : h('div', { className: 'cv-sub', style: { padding: '6px 2px' } },
              '当前没有字段。可通过「＋ 添加字段」新增，或用「↺ 补回模板字段」把模板自带的字段补回来。');

        /* 字段来源分两种说清楚：模板给的（含账号、密码行）、自己加的。
           所有行地位相同，都能改名、换格式、调顺序、删除。 */
        const rowSummary = (() => {
          const own = fields.filter((field) => field && field.origin === 'custom').length;
          const fromType = fields.length - own;
          return [
            `共 ${fields.length} 项`,
            fromType ? `模板 ${fromType} 项` : '',
            own ? `自定义 ${own} 项` : '',
          ].filter(Boolean).join(' · ');
        })();

        const rowsBlock = h('div', null,
          h('div', { className: 'cv-rowsHead' },
            h('span', null, '字段'),
            h('span', { className: 'cv-bar', style: { gap: 6 } },
              h('span', { className: 'cv-sub' }, rowSummary),
              h('button', {
                className: 'cv-btn tiny',
                title: '一键显示或隐藏所有机密字段，方便核对输入',
                onClick: () => {
                  setGen((prev) => ({ ...prev, show: !prev.show }));
                  setShowRows({});
                },
              }, gen.show ? '🙈 隐藏密码' : '👁 显示密码'))),
          h('div', { className: 'cv-rows' },
            ...fields.filter(Boolean).map(fieldCard),
            emptyHint),
        );

        const addBar = h('div', { className: 'cv-bar', style: { marginTop: 8 } },
          h('button', {
            className: 'cv-btn',
            title: '直接在下面加一行空白输入框，自己填名称和内容',
            onClick: () => {
              const row = {
                key: newRowKey('custom', fields),
                label: '新字段',
                kind: 'text',
                secret: false,
                value: '',
                origin: 'custom',
              };
              setDraft({ ...draft, fields: [...fields, row] });
            },
          }, '＋ 手工加一行'),
          h('button', {
            className: 'cv-btn',
            title: '新增自定义字段，可指定名称、显示格式与保密属性',
            onClick: () => setDialog({ kind: 'fieldPick' }),
          }, '＋ 添加字段'),
          h('button', {
            className: 'cv-btn',
            title: `补回「${meta.label}」模板中缺失的字段`,
            onClick: reseed,
          }, '↺ 补回模板字段'),
        );

        const folderRow = h('div', { className: 'cv-field' },
          h('div', { className: 'cv-fieldLabel' }, '分组'),
          h('div', { className: 'cv-fieldValue' },
            folderPicker(draft.folder, (next) => setDraft({ ...draft, folder: next }))),
        );

        const tagRow = h('div', { className: 'cv-field' },
          h('div', { className: 'cv-fieldLabel' }, '标签'),
          h('div', { className: 'cv-fieldValue' },
            tagEditor(
              Array.isArray(draft.tags) && draft.tags.length
                ? draft.tags
                : String(draft.tagsText ?? '').split(/[,，;；\s]+/).filter(Boolean),
              (nextTags) => setDraft({ ...draft, tags: nextTags, tagsText: nextTags.join(', ') }),
            )),
        );

        const notesRow = h('div', { className: 'cv-field', style: { alignItems: 'flex-start' } },
          h('div', { className: 'cv-fieldLabel' }, '备注'),
          h('div', { className: 'cv-fieldValue' },
            h('textarea', {
              className: 'cv-input',
              rows: 3,
              value: draft.notes ?? '',
              onChange: (event) => setDraft({ ...draft, notes: event.target.value }),
            })),
        );

        const actions = h('div', { className: 'cv-bar', style: { marginTop: 12 } },
          h('button', { className: 'cv-btn primary', onClick: saveDraft, disabled: busy }, busy ? '保存中…' : '保存'),
          h('button', { className: 'cv-btn', onClick: cancelDraft }, '取消'),
        );

        return h('div', null,
          h('div', { className: 'cv-h' }, draft.id ? '编辑凭据' : '新建凭据'),
          h('div', { className: 'cv-sub' },
            draft.id
              ? `当前模板：${meta.label}。每一行都可以改名、换格式、调顺序或删除；改完点击「保存」。`
              : `当前模板：${meta.label}。所有字段都可以修改、新增、删除或调顺序。`),
          h('div', { className: 'cv-panel' },
            typeRow, titleRow, urlRow, rowsBlock, addBar,
            gen.open ? renderGenerator() : null,
            folderRow, tagRow, notesRow),
          actions,
        );
      }
      /* 详情页只负责「看」：所有改动都走右上「✏️ 编辑」那张表单。
         每一行都是一张卡片，鼠标移上去右边才出来一排小按钮（复制/显示/取出文件）。 */
      function renderDetail() {
        const meta = typeMeta(types, detail.type);
        const rows = buildRows(detail, meta);
        const tags = Array.isArray(detail.tags) ? detail.tags : [];

        /* 一行怎么显示，全看它自己的 kind */
        const valueOf = (row) => {
          if (row.otpSlot) {
            return otp
              ? h('span', { className: 'cv-bar', style: { gap: 8 } },
                  h('span', { className: 'cv-otp' }, `${otp.code.slice(0, 3)} ${otp.code.slice(3)}`),
                  h('span', { className: 'cv-sub' }, `${otp.remaining}s`))
              : h('span', { className: 'cv-sub' }, '读取中…');
          }
          if (row.kind === 'file') {
            return h('span', { className: 'cv-sub' },
              `📎 文件 · ${formatBytes(row.bytes)}${row.importedAt ? ` · ${String(row.importedAt).slice(0, 10)} 挂入` : ''}`);
          }
          if (!row.value) return h('span', { className: 'cv-sub' }, '没填');
          if (row.secret && !revealed[row.key]) {
            return h('span', { className: 'cv-mask' }, maskPreview(row.value));
          }
          const shown = row.secret && revealed[row.key] ? revealed[row.key] : row.value;
          if (row.kind === 'bool') return h('span', null, shown === '是' || shown === 'true' ? '✔ 是' : '✕ 否');
          if (row.kind === 'url') {
            return h('a', {
              href: shown,
              target: '_blank',
              rel: 'noreferrer',
              style: { color: 'var(--dsw-alias-brand-primary)' },
            }, shown);
          }
          if (row.kind === 'email') return h('a', { href: `mailto:${shown}` }, shown);
          return h('span', { style: { whiteSpace: 'pre-wrap' } }, shown);
        };

        /* 常显操作，触屏和键盘也能直接访问。 */
        const facts = (row) => {
          if (row.kind === 'file') {
            return [h('button', {
              key: 'm',
              className: 'cv-fact',
              title: '释放至临时目录，到期自动删除',
              onClick: () => materialize(detail.id, row.key),
            }, '临时提取')];
          }
          if (row.otpSlot) {
            return [h('button', { key: 'c', className: 'cv-fact', title: '复制验证码', onClick: () => copyField('otp') }, '复制')];
          }
          const buttons = [];
          if (row.secret) {
            buttons.push(h('button', {
              key: 'r',
              className: 'cv-fact',
              title: revealed[row.key] ? '收起来' : '显示二十秒',
              onClick: () => reveal(row.key),
            }, revealed[row.key] ? '隐藏' : '显示'));
          }
          buttons.push(h('button', { key: 'c', className: 'cv-fact', title: '复制到剪贴板', 'aria-label': `复制${row.label}`, onClick: () => copyField(row.key) }, '复制'));
          return buttons;
        };

        const rowCard = (row) =>
          h('div', { className: 'cv-frow view', key: row.key },
            h('div', { className: 'cv-frowHead' },
              h('span', { className: 'cv-rowLabelText' }, row.label),
              row.secret ? h('span', { className: 'cv-chip' }, '机密') : null,
              row.kind !== 'text' ? h('span', { className: 'cv-chip' }, kindLabel(row)) : null,
              h('span', { className: 'cv-facts' }, ...facts(row)),
            ),
            h('div', { className: 'cv-rowValue' }, valueOf(row)),
          );

        const section = (title, list, hint) =>
          list.length
            ? h('div', { className: 'cv-section' },
                h('div', { className: 'cv-sectionHead' },
                  h('span', null, title),
                  h('span', { className: 'cv-sub' }, hint || `${list.length} 个字段`)),
                ...list.map(rowCard),
              )
            : null;

        return h(
          'div',
          null,
          h(
            'div',
            { className: 'cv-bar cv-entryActions' },
            h('div', { className: 'cv-avatar', style: { width: 32, height: 32, fontSize: 16 },
              title: meta.label },
              meta.icon),
            h('div', { className: 'cv-h' }, detail.title || '(未命名)'),
            h('button', { className: 'cv-btn primary', title: '所有修改均在编辑表单中完成', onClick: () => startEdit(detail) }, '✏️ 编辑'),
            h('button', {
              className: 'cv-btn',
              title: '仅导出本条，带有效期，凭口令打开',
              onClick: () => setDialog({ kind: 'share', itemId: detail.id, passphrase: '', days: 7, note: '' }),
            }, '分享'),
            h('button', { className: 'cv-btn', 'aria-pressed': !!detail.favorite, onClick: () => commit({ favorite: !detail.favorite }) },
              detail.favorite ? '★ 已收藏' : '☆ 收藏'),
          ),
          h('div', { className: 'cv-sub', style: { marginTop: 4 } },
            h('span', { className: 'cv-typeBadge' }, `${meta.icon || ''} ${meta.label}`),
            meta.hint ? h('span', { style: { marginLeft: 8 } }, meta.hint) : null,
          ),
          detail.url
            ? h('div', { className: 'cv-sub', style: { marginTop: 4 } },
                h('a', { href: detail.url, target: '_blank', rel: 'noreferrer',
                  style: { color: 'var(--dsw-alias-brand-primary)' } }, detail.url))
            : null,
          section('字段', rows, `共 ${rows.length} 项`),
          h('div', { className: 'cv-section' },
            h('div', { className: 'cv-sectionHead' },
              h('span', null, '备注'),
              h('span', { className: 'cv-sub' }, detail.notes ? `${detail.notes.length} 字符` : '未填写')),
            h('div', { className: 'cv-frow view' },
              h('div', { className: 'cv-rowValue', style: { whiteSpace: 'pre-wrap' } },
                detail.notes || h('span', { className: 'cv-sub' }, '未填写')),
            ),
          ),
          h('div', { className: 'cv-section' },
            h('div', { className: 'cv-sectionHead' },
              h('span', null, '分组与权限'),
              h('span', { className: 'cv-sub' }, '分组、标签与会话访问')),
            h('div', { className: 'cv-frow view' },
              h('div', { className: 'cv-frowHead' },
                h('span', { className: 'cv-rowLabelText' }, '分组'),
                h('span', { className: 'cv-sub cv-rowHint' }, detail.folder || '未分组'),
              ),
            ),
            h('div', { className: 'cv-frow view' },
              h('div', { className: 'cv-frowHead' },
                h('span', { className: 'cv-rowLabelText' }, '标签'),
                tags.length
                  ? h('span', { className: 'cv-tags' },
                      ...tags.map((tag) => h('span', { key: tag, className: 'cv-chip' }, `#${tag}`)))
                  : h('span', { className: 'cv-sub cv-rowHint' }, '暂无标签'),
              ),
            ),
            h('div', { className: 'cv-frow view' },
              h('div', { className: 'cv-frowHead' },
                h('span', { className: 'cv-rowLabelText' }, '会话可用'),
                h('span', { className: 'cv-sub cv-rowHint' },
                  detail.agentPolicy === 'deny' ? '仅本人可见（会话工具拒绝投递）' : '允许会话投递至剪贴板'),
                h('span', { className: 'cv-facts' },
                  h('button', { key: 'p', className: 'cv-fact', title: '设置本条凭据的会话访问权限', onClick: togglePolicy },
                    detail.agentPolicy === 'deny' ? '🔓' : '🔒')),
              ),
            ),
          ),
          h('div', { className: 'cv-bar cv-entryFoot' },
            h('div', { className: 'cv-sub' },
              `最近更新 ${detail.updatedAt ? new Date(detail.updatedAt).toLocaleString() : '—'} · 使用 ${detail.useCount ?? 0} 次`),
            h('button', { className: 'cv-btn', onClick: removeItem, disabled: busy }, '删除凭据'),
          ),
        );
      }

      /* 安全核对：本机静态检查（弱口令 / 重复 / 陈旧 / 未开二次验证）+ 泄露比对。
         点名不叫「体检」——这不是医学指标，是凭据卫生。 */
      function renderCheck() {
        const section = (title, list, render) =>
          h('div', { style: { marginBottom: 10 } },
            h('div', { className: 'cv-sub', style: { fontWeight: 600 } }, `${title} (${list.length})`),
            list.length === 0
              ? h('div', { className: 'cv-sub' }, '无需处理 ✅')
              : list.map(render),
          );
        const visited = (id) => {
          setHealth(null);
          select(id);
        };
        return h(
          'div',
          null,
          h('div', { className: 'cv-h' }, `🛡️ 安全评分 ${health.score} / 100`),
          h('div', { className: 'cv-sub' },
            `共 ${health.total} 条 · 回收站 ${health.trashCount} 条 · 评分只看本机静态项`),
          renderBreachBlock(),
          h('div', { className: 'cv-panel' },
            section('弱口令', health.weak, (row) =>
              h('div', { key: row.id, className: 'cv-field' },
                h('div', { className: 'cv-fieldValue' }, row.title || row.id),
                h('span', { className: 'cv-sub' }, row.reason),
                h('button', { className: 'cv-btn tiny', onClick: () => visited(row.id) }, '去处理'),
              )),
            section('重复使用同一密码', health.reused, (row, index) =>
              h('div', { key: index, className: 'cv-field' },
                h('div', { className: 'cv-fieldValue' }, row.titles.join(' / ')),
                h('button', { className: 'cv-btn tiny', onClick: () => visited(row.ids[0]) }, '去处理'),
              )),
            section('180 天未更新', health.stale, (row) =>
              h('div', { key: row.id, className: 'cv-field' },
                h('div', { className: 'cv-fieldValue' }, row.title || row.id),
                h('span', { className: 'cv-sub' }, String(row.updatedAt || '').slice(0, 10)),
                h('button', { className: 'cv-btn tiny', onClick: () => visited(row.id) }, '去处理'),
              )),
            section('未启用二次验证', health.noOtp, (row) =>
              h('div', { key: row.id, className: 'cv-field' },
                h('div', { className: 'cv-fieldValue' }, row.title || row.id),
                h('button', { className: 'cv-btn tiny', onClick: () => visited(row.id) }, '去处理'),
              )),
          ),
        );
      }

      /* 泄露比对区块：默认关，点「开始比对」才出网；结果只列标题与命中次数。 */
      function renderBreachBlock() {
        const run = async (options = {}) => {
          setBusy(true);
          try {
            const result = await call('breachCheck', options);
            setBreach(result);
            const { summary } = result;
            if (summary.onlineErrors && summary.onlineErrors.length) {
              notify(`比对完成，但有 ${summary.onlineErrors.length} 个前缀查询失败：${summary.onlineErrors[0]}`, 'error');
            } else if (summary.leaked > 0) {
              notify(`发现 ${summary.leaked} 条密码曾出现在泄露数据中`, 'error');
            } else {
              notify(`比对了 ${summary.checked} 条，未发现泄露记录`);
            }
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };
        const summary = breach && breach.summary;
        const onlineOn = Boolean(summary && summary.online);
        const corpusOn = Boolean(summary && summary.corpus);
        return h('div', { className: 'cv-breach' },
          h('div', { className: 'cv-breachHead' },
            h('span', { className: 'cv-breachTitle' }, '🕵️ 泄露比对'),
            h('span', { className: 'cv-sub' },
              summary
                ? `已比对 ${summary.checked} 条 · 命中 ${summary.leaked} 条`
                : '未比对'),
          ),
          h('div', { className: 'cv-sub' },
            '在线源仅发送 SHA-1 的前 5 位十六进制；明文密码与完整哈希均不出本机。可在「设置」里改用本地泄露库，或全部关闭。'),
          h('div', { className: 'cv-bar', style: { marginTop: 8, flexWrap: 'wrap' } },
            h('button', { className: 'cv-btn primary', disabled: busy, onClick: () => run({}) }, '开始比对'),
            h('button', {
              className: 'cv-btn',
              disabled: busy || !(settings && settings.breachCorpusReady),
              title: settings && settings.breachCorpusReady ? '只用本机泄露库，不出网' : '先在「设置」里指定本地泄露库文件',
              onClick: () => run({ offline: true, online: false }),
            }, '只用本地库'),
            h('button', { className: 'cv-btn', disabled: busy, onClick: () => openSettings() }, '⚙ 设置'),
          ),
          summary
            ? h('div', { className: 'cv-sub', style: { marginTop: 6 } },
                [
                  onlineOn ? '在线源已查' : '在线源未开',
                  corpusOn ? `本地库 ${summary.corpus.lines} 行` : '本地库未开',
                  summary.proxy ? `代理 ${summary.proxy}` : '直连',
                ].join(' · '))
            : null,
          summary && summary.corpusError
            ? h('div', { className: 'cv-passErr', style: { marginTop: 6 } }, summary.corpusError)
            : null,
          summary && summary.leaked === 0
            ? h('div', { className: 'cv-sub', style: { marginTop: 8 } }, '比对范围内没有命中记录 ✅')
            : null,
          summary && summary.leaked > 0
            ? h('div', { className: 'cv-panel', style: { marginTop: 8 } },
                breach.leaked.map((row) =>
                  h('div', { key: row.id, className: 'cv-field' },
                    h('div', { className: 'cv-fieldValue' }, row.title || row.id),
                    h('span', { className: 'cv-sub' },
                      row.source === 'corpus+online'
                        ? `本地库与在线源均命中 · 至少出现 ${row.times.toLocaleString()} 次`
                        : row.source === 'corpus'
                          ? '命中本地泄露库'
                          : `出现过 ${row.times.toLocaleString()} 次`),
                    h('button', {
                      className: 'cv-btn tiny',
                      onClick: () => visited2(row.id),
                    }, '去换密码'),
                  )),
              )
            : null,
        );
        function visited2(id) {
          setHealth(null);
          select(id);
        }
      }

      function renderAudit() {
        return h(
          'div',
          null,
          h('div', { className: 'cv-h' }, '📜 审计日志'),
          h('div', { className: 'cv-sub' }, '显示、复制、保存、删除等操作均记录审计日志。'),
          h('div', { className: 'cv-panel' },
            audit.length === 0
              ? h('div', { className: 'cv-sub' }, '暂无记录')
              : audit.map((entry, index) =>
                  h('div', { key: index, className: 'cv-field' },
                    h('div', { className: 'cv-fieldLabel' }, new Date(entry.at).toLocaleTimeString()),
                    h('div', { className: 'cv-fieldValue' }, `${entry.action}${entry.field ? `:${entry.field}` : ''}`),
                    h('span', { className: 'cv-sub' }, entry.note || entry.itemId || ''),
                  )),
          ),
        );
      }

      function renderFolderDialog() {
        const setValue = (key, value) => setDialog({ ...dialog, [key]: value });
        const scan = async () => {
          setBusy(true);
          try {
            const result = await call('scan', { path: dialog.path });
            setDialog({ ...dialog, preview: result.preview, count: result.count, scannedFrom: result.root });
            notify(`扫描完成，共发现 ${result.count} 条候选`);
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };
        const runImport = async () => {
          setBusy(true);
          try {
            const result = await call('importFolder', { path: dialog.path });
            notify(`导入完成：新增 ${result.added.length} 条，跳过重复 ${result.skipped.length} 条`);
            setDialog(null);
            refresh();
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };
        return h(
          'div',
          {
            className: 'cv-scrim',
            onClick: (event) => {
              if (event.target === event.currentTarget) setDialog(null);
            },
          },
          h(
            'div',
            { className: 'cv-confirm w-md' },
            h('div', { className: 'cv-h' }, '📂 从文件夹导入'),
            h('div', { className: 'cv-sub', style: { marginBottom: 10 } },
              '扫描目录中的 JSON、CSV、TXT 令牌、SSH 私钥与 Markdown 汇总表。原始文件不做修改，同名条目自动跳过；扫描仅返回标题，机密数据不进入浏览器。'),
            h('input', {
              className: 'cv-input',
              placeholder: 'C:\\Users\\you\\Documents\\password',
              value: dialog.path || '',
              onChange: (event) => setValue('path', event.target.value),
            }),
            h('div', { className: 'cv-bar', style: { marginTop: 8 } },
              h('button', { className: 'cv-btn', onClick: scan, disabled: busy }, busy ? '扫描中…' : '🔍 扫描'),
              dialog.count ? h('span', { className: 'cv-sub' }, `候选 ${dialog.count} 条`) : null,
            ),
            dialog.preview
              ? h('div', { className: 'cv-panel', style: { maxHeight: 260, overflow: 'auto', marginTop: 10 } },
                  dialog.preview.map((row, index) =>
                    h('div', { key: index, className: 'cv-field' },
                      h('div', { className: 'cv-fieldValue' }, row.title),
                      h('span', { className: 'cv-sub' }, `${row.type}${row.folder ? ` · ${row.folder}` : ''}${row.fieldCount ? ` · ${row.fieldCount} 字段` : ''}`),
                    )),
                )
              : null,
            h('div', { className: 'cv-bar', style: { marginTop: 12 } },
              h('button', { className: 'cv-btn primary', onClick: runImport, disabled: busy || !dialog.count }, '导入'),
              h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
            ),
          ),
        );
      }

      /* ——— 备份浏览：列出 20 份轮转副本，点一份就回滚（回滚前先给当前库留底） ——— */
      function renderBackups() {
        const scrim = (extra) =>
          h('div', {
            className: 'cv-scrim',
            onClick: (event) => {
              if (event.target === event.currentTarget) setDialog(null);
            },
          }, extra);
        const list = dialog.data?.backups ?? [];
        return scrim(
          h('div', { className: 'cv-confirm w-lg' },
            h('div', { className: 'cv-h' }, '🗂 备份与回滚'),
            h('div', { className: 'cv-sub', style: { marginBottom: 10 } },
              `共 ${list.length} 份副本 · 当前 ${dialog.data?.current?.itemCount ?? 0} 条 / 版本 ${dialog.data?.current?.rev ?? 0}。回滚前将自动备份当前库，可再次回滚到原状态。`),
            h('div', { className: 'cv-backupList' },
              list.length === 0
                ? h('div', { className: 'cv-empty' }, '暂无备份，首次修改后自动生成')
                : list.map((entry) =>
                    h('div', { className: 'cv-backupRow', key: entry.name },
                      h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                        h('div', { className: 'cv-backupAt' },
                          entry.at ? new Date(entry.at).toLocaleString() : entry.name),
                        h('div', { className: 'cv-sub' },
                          entry.readable
                            ? `${entry.itemCount} 条 · 版本 ${entry.rev}${entry.extra?.length ? ` · 含现在没有的：${entry.extra.join(' / ')}` : ''}${entry.missing?.length ? ` · 缺现在的：${entry.missing.join(' / ')}` : ''}`
                            : `无法读取：${entry.error ?? '未知原因'}`)),
                      h('button', {
                        className: 'cv-btn tiny',
                        disabled: busy || !entry.readable,
                        onClick: () => setDialog({ ...dialog, confirmName: entry.name }),
                      }, '回到这份'))),
            ),
            dialog.confirmName
              ? h('div', { className: 'cv-warnBox' },
                  h('div', null, `确认回滚到 ${dialog.confirmName}？当前库将先另存一份备份，随后被该份内容整体替换。`),
                  h('div', { className: 'cv-bar', style: { marginTop: 8, justifyContent: 'flex-end' } },
                    h('button', { className: 'cv-btn', onClick: () => setDialog({ ...dialog, confirmName: null }) }, '取消'),
                    h('button', {
                      className: 'cv-btn primary',
                      disabled: busy,
                      onClick: () => restoreBackup(dialog.confirmName),
                    }, busy ? '正在回滚…' : '确认回滚')))
              : null,
            h('div', { className: 'cv-bar', style: { marginTop: 12, justifyContent: 'flex-end' } },
              h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '关闭')),
          ),
        );
      }

      /* ——— 整库被别人写过了：只能重新读盘（覆盖会把别人的改动整份冲掉） ——— */
      function renderVaultStale() {
        const reread = async () => {
          setBusy(true);
          try {
            pendingRef.current = {};
            await call('lock');
            setDialog(null);
            setSaveState('idle');
            if (status.kekMode === 'passphrase') {
              /* 主密码库没有口令就解不开：退回锁屏，让主人自己输一遍 */
              setPassInput('');
              await refresh();
              notify('已锁定，请输入主密码重新加载');
              return;
            }
            await call('unlock', {});
            await reload();
            await refresh();
            notify('已重新加载，可再次修改');
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };
        return h('div', { className: 'cv-scrim' },
          h('div', { className: 'cv-confirm' },
            h('div', { className: 'cv-h' }, '⚠️ 库已被其他进程修改'),
            h('div', { className: 'cv-sub' },
              `${dialog.message}。该场景不提供覆盖操作：整库写入会一并覆盖其他进程的改动。`),
            h('div', { className: 'cv-bar', style: { marginTop: 14, justifyContent: 'flex-end' } },
              h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '稍后处理'),
              h('button', { className: 'cv-btn primary', onClick: reread, disabled: busy }, busy ? '正在加载…' : '重新加载')),
          ));
      }

      /* ——— 版本冲突：别处改过同一条，让主人选「用我的」还是「用盘上的」 ——— */
      function renderConflict() {
        const reload_ = async () => {
          setDialog(null);
          pendingRef.current = {};
          await reload();
        };
        const force = async () => {
          setBusy(true);
          try {
            /* 用弹窗里存下的那份补丁（flush 在冲突时已经清空 pendingRef），并且故意不带 expectedRev */
            const patch = dialog.patch ?? pendingRef.current ?? {};
            pendingRef.current = {};
            await call('update', { id: detailRef.current.id, patch });
            setDialog(null);
            setSaveState('saved');
            await reload();
            await refresh();
            notify('已以本地修改覆盖');
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };
        return h('div', { className: 'cv-scrim' },
          h('div', { className: 'cv-confirm' },
            h('div', { className: 'cv-h' }, '⚠️ 该条目已被其他窗口修改'),
            h('div', { className: 'cv-sub' },
              `${dialog.message}。本地修改尚未写入，请选择处理方式：`),
            h('div', { className: 'cv-bar', style: { marginTop: 14, justifyContent: 'flex-end' } },
              h('button', { className: 'cv-btn', onClick: reload_ }, '放弃本地修改，载入磁盘版本'),
              h('button', { className: 'cv-btn primary', onClick: force, disabled: busy }, '覆盖磁盘版本')),
          ));
      }

      /* ——— 保护方式：dpapi ↔ 主密码，整库重封一次 ——— */
      function renderPassphraseDialog() {
        const toPass = dialog.mode !== 'passphrase';
        const setValue = (key, value) => setDialog({ ...dialog, [key]: value });
        const submit = async () => {
          if (toPass) {
            if ((dialog.pass || '').length < 10) return notify('主密码不得少于 10 位', 'error');
            if (dialog.pass !== dialog.again) return notify('两次输入的主密码不一致', 'error');
          }
          setBusy(true);
          try {
            const result = await call('setPassphrase', {
              mode: toPass ? 'passphrase' : 'dpapi',
              passphrase: toPass ? dialog.pass : '',
            });
            setDialog(null);
            await refresh();
            notify(
              toPass
                ? `已切换为主密码保护（版本 ${result.rev}）。重新打开面板需输入主密码，本机密钥文件已删除`
                : `已切换为本机密钥保护（版本 ${result.rev}），后续无需输入密码`,
            );
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };
        return h('div', { className: 'cv-scrim' },
          h('div', { className: 'cv-confirm w-md' },
            h('div', { className: 'cv-h' }, '🔐 更换密钥保护方式'),
            h('div', { className: 'cv-sub' },
              toPass
                ? '当前为本机密钥模式，密钥由本机 DPAPI 保管。切换为主密码后，库文件复制到其他计算机仍无法解密，但每次打开面板需输入主密码。'
                : '当前为主密码模式。切换回本机密钥后无需输入密码；仅当库文件与本机密钥文件同时被复制时才可能被解密。'),
            toPass
              ? h('div', { className: 'cv-bar', style: { flexDirection: 'column', alignItems: 'stretch', marginTop: 12, gap: 8 } },
                  h(SecretInput, {
                    autoFocus: true,
                    placeholder: '新主密码（不少于 10 位）',
                    value: dialog.pass || '',
                    onChange: (event) => setValue('pass', event.target.value),
                  }),
                  h(SecretInput, {
                    placeholder: '再次输入',
                    value: dialog.again || '',
                    onChange: (event) => setValue('again', event.target.value),
                    onKeyDown: (event) => { if (event.key === 'Enter') submit(); },
                  }),
                )
              : h('div', { className: 'cv-sub', style: { marginTop: 10 } }, '确认后将重新加密整个库，现有条目不变。'),
            h('div', { className: 'cv-bar', style: { marginTop: 14, justifyContent: 'flex-end' } },
              h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
              h('button', { className: 'cv-btn primary', onClick: submit, disabled: busy },
                busy ? '正在重新加密…' : toPass ? '切换为主密码' : '切换为本机密钥')),
          ));
      }


      /* ——— 锁上之前：只锁界面，还是连钥匙一起从磁盘上撤走 ——— */
      function renderLockHardDialog() {
        const setValue = (key, value) => setDialog({ ...dialog, [key]: value });
        const run = async (mode) => {
          if (mode === 'hard') {
            if ((dialog.pass || '').length < 10) return notify('主密码不得少于 10 位', 'error');
            if (dialog.pass !== dialog.again) return notify('两次输入的主密码不一致', 'error');
          }
          setBusy(true);
          try {
            if (mode === 'hard') await call('lock', { mode: 'hard', passphrase: dialog.pass });
            else await call('lock');
            setDialog(null);
            setRevealed({});
            setDetail(null);
            setDraft(null);
            setPassInput('');
            await refresh();
            notify(mode === 'hard'
              ? '已强化锁定：本机密钥文件已删除，重启 dsh、cv 命令行及其他程序均需主密码'
              : '已锁定界面 —— 本机密钥模式仅限界面，同账户下其他程序仍可解密');
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };
        return h('div', { className: 'cv-scrim' },
          h('div', { className: 'cv-confirm w-md' },
            h('div', { className: 'cv-h' }, '🔒 选择锁定强度'),
            h('div', { className: 'cv-sub' },
              '当前库为本机密钥模式，密钥由本机 DPAPI 保管。直接锁定仅清除面板内存中的明文，同一账户下的其他进程（另一 dsh 实例、cv 命令行、脚本）仍可解密。设置主密码后锁定，密钥将从磁盘移除，锁定后任何进程均无法读取。'),
            h('div', { className: 'cv-bar', style: { flexDirection: 'column', alignItems: 'stretch', marginTop: 12, gap: 8 } },
              h(SecretInput, {
                autoFocus: true,
                placeholder: '主密码（不少于 10 位；遗失将无法恢复，请另行保管）',
                value: dialog.pass || '',
                onChange: (event) => setValue('pass', event.target.value),
              }),
              h(SecretInput, {
                placeholder: '再次输入',
                value: dialog.again || '',
                onChange: (event) => setValue('again', event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') run('hard'); },
              }),
            ),
            h('div', { className: 'cv-sub', style: { marginTop: 8 } },
              '主密码不存储于任何位置，也不写入库文件；下次解锁需使用它。切换后整库重新加密，条目不变。'),
            h('div', { className: 'cv-bar', style: { marginTop: 14, justifyContent: 'flex-end' } },
              h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
              h('button', { className: 'cv-btn', onClick: () => run('soft') }, '仅锁定界面'),
              h('button', { className: 'cv-btn primary', onClick: () => run('hard'), disabled: busy },
                busy ? '正在锁定…' : '设置主密码并锁定')),
          ));
      }

      /* ------------------------------------------------------ 第四批弹窗 */

      function dialogShell(title, sub, body, footer, size) {
        return h(
          'div',
          {
            className: 'cv-scrim',
            onClick: (event) => {
              if (event.target === event.currentTarget) setDialog(null);
            },
          },
          h(
            'div',
            { className: `cv-confirm ${size || ''}`.trim() },
            h('h3', null, title),
            sub ? h('div', { className: 'cv-sub', style: { marginBottom: 10 } }, sub) : null,
            body,
            footer,
          ),
        );
      }

      function renderCommandPalette() {
        const list = commandList();
        const runFirst = () => {
          if (!list.length) return;
          setCmdOpen(false);
          list[0].run();
        };
        return h(
          'div',
          {
            className: 'cv-scrim',
            onClick: (event) => {
              if (event.target === event.currentTarget) {
                setCmdOpen(false);
                setCmdQuery('');
              }
            },
          },
          h(
            'div',
            { className: 'cv-confirm cv-cmd' },
            h('input', {
              className: 'cv-input',
              autoFocus: true,
              placeholder: '搜索操作或凭据',
              'aria-label': '搜索操作或凭据',
              value: cmdQuery,
              onChange: (event) => setCmdQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') runFirst();
                if (event.key === 'Escape') {
                  setCmdOpen(false);
                  setCmdQuery('');
                }
              },
            }),
            h(
              'div',
              { className: 'cv-cmdList' },
              list.length === 0
                ? h('div', { className: 'cv-sub', style: { padding: 10 } }, '无匹配的操作或条目')
                : list.map((entry) => [
                    entry.group && !cmdQuery.trim() ? h('div', { key: `group-${entry.id}`, className: 'cv-cmdGroup' }, entry.group) : null,
                    h(
                      'button',
                      {
                        key: entry.id,
                        className: 'cv-cmdItem',
                        onClick: () => {
                          setCmdOpen(false);
                          setCmdQuery('');
                          entry.run();
                        },
                      },
                      h('span', null, entry.label),
                      entry.hint ? h('span', { className: 'cv-sub' }, entry.hint) : null,
                    ),
                  ]),
            ),
          ),
        );
      }

      function renderBulkFolder() {
        const ids = dialog.ids ?? [];
        return dialogShell(
          '移到分组',
          `选中的 ${ids.length} 条将一并移动。`,
          h('div', { className: 'cv-panel' },
            folderPicker(dialog.folder || '', (next) => setDialog({ ...dialog, folder: next })),
          ),
          h('div', { className: 'cv-bar', style: { justifyContent: 'flex-end', marginTop: 12 } },
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
            h('button', {
              className: 'cv-btn primary',
              disabled: busy,
              onClick: async () => {
                await runBulk({ action: 'folder', folder: dialog.folder || '' });
                setDialog(null);
              },
            }, '确认移动'),
          ),
        );
      }

      function renderBulkTag() {
        const ids = dialog.ids ?? [];
        const removing = dialog.mode === 'remove';
        return dialogShell(
          removing ? '去掉标签' : '加标签',
          `将为选中的 ${ids.length} 条${removing ? '移除该标签' : '添加该标签'}。`,
          h('div', { className: 'cv-panel' },
            tagEditor(dialog.tag ? [dialog.tag] : [], (next) =>
              setDialog({ ...dialog, tag: next[next.length - 1] ?? '' })),
            h('div', { className: 'cv-sub', style: { marginTop: 6 } },
              allTags.length ? `已有：${allTags.map((entry) => entry.tag).slice(0, 12).join(' / ')}` : '还没有标签'),
          ),
          h('div', { className: 'cv-bar', style: { justifyContent: 'flex-end', marginTop: 12 } },
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
            h('button', {
              className: 'cv-btn primary',
              disabled: busy || !dialog.tag,
              onClick: async () => {
                await runBulk({ action: removing ? 'tag-remove' : 'tag-add', tag: dialog.tag });
                setDialog(null);
              },
            }, removing ? '确认移除' : '确认添加'),
          ),
        );
      }

      function renderBulkDelete() {
        const ids = dialog.ids ?? [];
        return dialogShell(
          '⚠️ 删除选中条目',
          `选中的 ${ids.length} 条将移入回收站，并非物理删除；如需恢复可通过回收站还原。`,
          h('div', { className: 'cv-warnBox' }, '删除后条目将从列表移除，数据仍保留在库中，直至回收站被新的删除记录覆盖。'),
          h('div', { className: 'cv-bar', style: { justifyContent: 'flex-end', marginTop: 12 } },
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
            h('button', {
              className: 'cv-btn',
              style: { color: 'var(--dsw-alias-label-error,#e5484d)' },
              disabled: busy,
              onClick: async () => {
                await runBulk({ action: 'delete' });
                setDialog(null);
              },
            }, '确认删除'),
          ),
        );
      }

      function renderOtpauthImport() {
        const setValue = (key, value) => setDialog({ ...dialog, [key]: value });
        return dialogShell(
          '🔢 导入 otpauth（TOTP）',
          '粘贴自 1Password / Aegis / Bitwarden 等工具导出的 otpauth:// 链接，每行一条；账号相同者将合并至已有条目。',
          h('div', { className: 'cv-panel' },
            h('textarea', {
              className: 'cv-input',
              rows: 8,
              autoFocus: true,
              placeholder: 'otpauth://totp/GitHub:me@example.com?secret=XXX&issuer=GitHub',
              value: dialog.text || '',
              onChange: (event) => setValue('text', event.target.value),
            }),
          ),
          h('div', { className: 'cv-bar', style: { justifyContent: 'flex-end', marginTop: 12 } },
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
            h('button', {
              className: 'cv-btn primary',
              disabled: busy || !String(dialog.text || '').trim(),
              onClick: async () => {
                setBusy(true);
                try {
                  const result = await call('importOtpauth', { text: dialog.text, mode: 'merge' });
                  notify(`解析 ${result.parsed} 条：新建 ${result.created}，合并 ${result.merged}，跳过 ${result.skipped.length}`);
                  setDialog(null);
                  await refresh();
                } catch (error) {
                  notify(error.message, 'error');
                } finally {
                  setBusy(false);
                }
              },
            }, busy ? '处理中…' : '开始导入'),
          ),
        );
      }

      function renderImportFile() {
        const setValue = (key, value) => setDialog({ ...dialog, [key]: value });
        return dialogShell(
          '📎 导入文件凭据',
          '选择要纳入库中的文件（.pem / SSH 私钥 / .ovpn / kubeconfig 等，最大 512 KB）。文件随库一同加密，使用时可通过「取出到临时文件」获取。',
          h('div', { className: 'cv-panel' },
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '文件路径'),
              h('div', { className: 'cv-fieldValue' },
                h('input', {
                  className: 'cv-input',
                  autoFocus: true,
                  placeholder: 'C:\\Users\\you\\.ssh\\id_ed25519',
                  value: dialog.source || '',
                  onChange: (event) => setValue('source', event.target.value),
                })),
            ),
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '名称'),
              h('div', { className: 'cv-fieldValue' },
                h('input', {
                  className: 'cv-input',
                  placeholder: '留空则使用文件名',
                  value: dialog.title || '',
                  onChange: (event) => setValue('title', event.target.value),
                })),
            ),
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '分组'),
              h('div', { className: 'cv-fieldValue' },
                folderPicker(dialog.folder || '文件', (next) => setValue('folder', next))),
            ),
          ),
          h('div', { className: 'cv-bar', style: { justifyContent: 'flex-end', marginTop: 12 } },
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
            h('button', {
              className: 'cv-btn primary',
              disabled: busy || !String(dialog.source || '').trim(),
              onClick: async () => {
                setBusy(true);
                try {
                  const result = await call('importFile', {
                    source: dialog.source,
                    title: dialog.title,
                    folder: dialog.folder || '文件',
                  });
                  notify(`已导入：${result.title}（${formatBytes(result.bytes)}）`);
                  setDialog(null);
                  await refresh();
                } catch (error) {
                  notify(error.message, 'error');
                } finally {
                  setBusy(false);
                }
              },
            }, busy ? '正在处理…' : '导入'),
          ),
        );
      }

      function renderShareDialog() {
        const setValue = (key, value) => setDialog({ ...dialog, [key]: value });
        const targets = dialog.itemId ? rows.filter((row) => row.id === dialog.itemId) : rows;
        return dialogShell(
          '📤 导出单条分享包',
          '仅包含本条凭据，受口令保护，到期自动失效。口令请通过独立渠道传达，不要与文件一同发送。',
          h('div', { className: 'cv-panel' },
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '选择条目'),
              h('div', { className: 'cv-fieldValue' },
                h('select', {
                  className: 'cv-select',
                  value: dialog.itemId || '',
                  onChange: (event) => setValue('itemId', event.target.value),
                },
                h('option', { value: '' }, '（请选择）'),
                targets.map((row) => h('option', { key: row.id, value: row.id }, row.title))),
              ),
            ),
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '有效天数'),
              h('div', { className: 'cv-fieldValue' },
                h('input', {
                  className: 'cv-input',
                  type: 'number',
                  min: 1,
                  max: 90,
                  value: dialog.days ?? 7,
                  onChange: (event) => setValue('days', Number(event.target.value) || 7),
                })),
            ),
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '分享口令'),
              h('div', { className: 'cv-fieldValue' },
                h(SecretInput, {
                  placeholder: '不少于 10 位',
                  value: dialog.passphrase || '',
                  onChange: (event) => setValue('passphrase', event.target.value),
                })),
            ),
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '用途说明'),
              h('div', { className: 'cv-fieldValue' },
                h('input', {
                  className: 'cv-input',
                  placeholder: '例如 运维临时登录',
                  value: dialog.note || '',
                  onChange: (event) => setValue('note', event.target.value),
                })),
            ),
          ),
          h('div', { className: 'cv-bar', style: { justifyContent: 'flex-end', marginTop: 12 } },
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
            h('button', {
              className: 'cv-btn primary',
              disabled: busy || !dialog.itemId || String(dialog.passphrase || '').length < 10,
              onClick: async () => {
                setBusy(true);
                try {
                  const result = await call('exportSingle', {
                    id: dialog.itemId,
                    passphrase: dialog.passphrase,
                    expiresInDays: dialog.days,
                    note: dialog.note,
                  });
                  notify(`已导出至 ${result.file}，${result.days} 天后失效`);
                  setDialog(null);
                } catch (error) {
                  notify(error.message, 'error');
                } finally {
                  setBusy(false);
                }
              },
            }, busy ? '正在打包…' : '确认导出'),
          ),
        );
      }

      function renderVaults() {
        const data = dialog.data || { vaults: [], current: status.root };
        return dialogShell(
          '🔀 切换或新建库',
          '每个库为独立加密文件，彼此隔离；切换前将先锁定当前库。',
          h('div', { className: 'cv-panel' },
            h('div', { className: 'cv-treeTitle' }, '现有库'),
            (data.vaults || []).map((row) => h(
              'div',
              { key: row.root, className: `cv-vaultRow${row.current ? ' cv-cur' : ''}` },
              h('div', { className: 'cv-vaultTop' },
                h('span', { className: 'cv-vaultName' },
                  `${row.current ? '● ' : ''}${row.name}`),
                h('span', { className: 'cv-vaultMeta' },
                  `${row.empty ? '空库' : formatBytes(row.bytes)}${row.current ? ' · 当前使用中' : ''}`),
                row.current
                  ? null
                  : h('button', {
                      className: 'cv-btn tiny',
                      disabled: busy,
                      onClick: () => switchVault(row.root),
                    }, '切换')),
              h('div', { className: 'cv-vaultPath' }, row.root),
            )),
            h('div', { className: 'cv-field', style: { marginTop: 10 } },
              h('div', { className: 'cv-fieldLabel' }, '新建库'),
              h('div', { className: 'cv-fieldValue' },
                h('input', {
                  className: 'cv-input',
                  placeholder: '库名称，例如 工作 / 私人',
                  value: dialog.newName || '',
                  onChange: (event) => setDialog({ ...dialog, newName: event.target.value }),
                })),
            ),
          ),
          h('div', { className: 'cv-bar', style: { justifyContent: 'flex-end', marginTop: 12 } },
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '关闭'),
            h('button', {
              className: 'cv-btn primary',
              disabled: busy || !String(dialog.newName || '').trim(),
              onClick: createVault,
            }, busy ? '正在处理…' : '创建并切换'),
          ),
        );
      }

      /* 类型管理：内置 16 个不能改，自定义的能建、能改、能删。改完刷新目录，表单立刻能选到。 */
      /* 「＋ 添加一行」：先问这一行是干什么的，常见形状点一下就好；
         想要模板里没有的，就写个名字自己定。 */
      function renderFieldPicker() {
        const presets = [
          { key: 'note', label: '多行备注', kind: 'multiline', secret: false },
          { key: 'text', label: '一行字', kind: 'text', secret: false },
          { key: 'secret', label: '密钥 / 令牌', kind: 'text', secret: true },
          { key: 'url', label: '网址', kind: 'url', secret: false },
          { key: 'email', label: '邮箱', kind: 'email', secret: false },
          { key: 'phone', label: '手机号', kind: 'text', secret: false },
          { key: 'date', label: '日期', kind: 'date', secret: false },
          { key: 'bool', label: '开关（是/否）', kind: 'bool', secret: false },
        ];
        const add = (preset) => {
          if (!draft) return;
          const label = String(preset.label || '').trim() || '未命名字段';
          const row = {
            key: newRowKey(preset.key || label, draft.fields || []),
            label,
            kind: kindOf(preset),
            secret: preset.secret !== false,
            value: String(preset.value ?? ''),
            origin: 'custom',
          };
          setDraft({ ...draft, fields: [...(Array.isArray(draft.fields) ? draft.fields : []), row] });
          setDialog(null);
          notify(`已添加字段「${label}」`);
        };
        const custom = { label: dialog.label ?? '', value: dialog.value ?? '', kind: dialog.kind ?? 'text', secret: dialog.secret !== false };
        const patch = (next) => setDialog({ ...dialog, ...next });

        return dialogShell(
          '＋ 添加字段',
          '选择字段格式，或自定义名称。添加后可改名、改格式、调整顺序。',
          h('div', null,
            h('div', { className: 'cv-presetGrid' },
              ...presets.map((preset) =>
                h('button', {
                  key: preset.key,
                  className: 'cv-preset',
                  onClick: () => add(preset),
                },
                  h('span', { className: 'cv-presetIcon' }, preset.secret ? '🔒' : '📄'),
                  h('span', { className: 'cv-presetLabel' }, preset.label),
                  h('span', { className: 'cv-sub' }, preset.kind === 'multiline' ? '多行' : (preset.kind === 'bool' ? '是 / 否' : (preset.kind === 'url' ? '链接' : '单行'))),
                )),
            ),
            h('div', { className: 'cv-rowsHead', style: { marginTop: 12 } },
              h('span', null, '自定义字段'),
              h('span', { className: 'cv-sub' }, '名称可自定义填写')),
            h('div', { className: 'cv-frow' },
              h('div', { className: 'cv-frowHead' },
                h('span', { className: 'cv-grip off' }, '·'),
                h('input', {
                  className: 'cv-input cv-rowLabel',
                  placeholder: '字段名称，例如 恢复码 / 车牌 / 房间号',
                  value: custom.label,
                  onChange: (event) => patch({ label: event.target.value }),
                }),
              ),
              custom.secret
                ? h(SecretInput, {
                    value: custom.value,
                    placeholder: '字段内容（机密，可点眼睛核对）',
                    onChange: (event) => patch({ value: event.target.value }),
                  })
                : h('input', {
                    className: 'cv-input',
                    placeholder: '字段内容',
                    value: custom.value,
                    onChange: (event) => patch({ value: event.target.value }),
                  }),
              h('div', { className: 'cv-bar', style: { gap: 6 } },
                h('select', {
                  className: 'cv-input cv-select',
                  style: { flex: '0 0 132px' },
                  value: custom.kind,
                  onChange: (event) => patch({ kind: event.target.value }),
                }, Object.keys(KIND_LABEL).filter((kind) => kind !== 'file').map((kind) =>
                  h('option', { key: kind, value: kind }, `${KIND_ICON[kind]} ${KIND_LABEL[kind]}`))),
                h('button', {
                  className: `cv-btn${custom.secret ? ' on' : ''}`,
                  title: custom.secret ? '机密字段：列表打码，会话不投递' : '普通字段：明文显示',
                  onClick: () => patch({ secret: !custom.secret }),
                }, custom.secret ? '🔒 机密' : '🔓 普通'),
                h('button', {
                  className: 'cv-btn primary',
                  disabled: !String(custom.label).trim(),
                  onClick: () => add({ label: custom.label, value: custom.value, kind: custom.kind, secret: custom.secret, key: custom.label }),
                }, '添加'),
              ),
            ),
          ),
          h('div', { className: 'cv-bar' },
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '关闭'),
          ),
          'w-md',
        );
      }

      function renderTypesDialog() {
        const edit = dialog.edit;
        const setEdit = (patch) => setDialog({ ...dialog, edit: { ...edit, ...patch } });
        const extras = Array.isArray(edit && edit.extras) ? edit.extras : [];
        const setExtra = (index, patch) =>
          setEdit({ extras: extras.map((item, at) => (at === index ? { ...item, ...patch } : item)) });
        const dropExtra = (index) => setEdit({ extras: extras.filter((item, at) => at !== index) });

        const row = (item, index) =>
          h(
            'div',
            { className: 'cv-typeEditorRow', key: `x${index}` },
            h('input', {
              className: 'cv-input',
              style: { flex: '1 1 140px' },
              placeholder: '字段名称，例如 端口',
              value: item.label ?? '',
              onChange: (event) => setExtra(index, { label: event.target.value }),
            }),
            h('input', {
              className: 'cv-input',
              style: { flex: '1 1 110px' },
              placeholder: '内部标识（可留空）',
              title: '库内字段标识；修改显示名不影响既有数据，留空自动生成',
              value: item.key ?? '',
              onChange: (event) => setExtra(index, { key: event.target.value }),
            }),
            h('label', { className: 'cv-genOpt', title: '勾选后列表打码，且不向会话投递' },
              h('input', {
                type: 'checkbox',
                checked: item.secret !== false,
                onChange: (event) => setExtra(index, { secret: event.target.checked }),
              }), '机密'),
            h('label', { className: 'cv-genOpt', title: '多行文本，适用于私钥、证书' },
              h('input', {
                type: 'checkbox',
                checked: item.multiline === true,
                onChange: (event) => setExtra(index, { multiline: event.target.checked }),
              }), '多行'),
            h('button', { className: 'cv-btn tiny', onClick: () => dropExtra(index) }, '×'),
          );

        const save = async () => {
          if (!String((edit && edit.label) || '').trim()) {
            notify('请填写类型名称', 'error');
            return;
          }
          setBusy(true);
          try {
            const result = await call('saveType', { type: edit });
            notify(result.created ? `已新建「${result.type.label}」` : `已更新「${result.type.label}」`);
            setDialog({ kind: 'types', edit: null });
            await refresh();
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };

        const remove = async (entry) => {
          const used = typeCounts[entry.id] ?? 0;
          if (used > 0 && !window.confirm(`该类型下仍有 ${used} 条凭据。删除类型不会删除条目，但这些条目将失去模板。确认删除？`)) return;
          setBusy(true);
          try {
            const result = await call('removeType', { id: entry.id });
            notify(`已删除「${entry.label}」${result.inUse ? `，${result.inUse} 条凭据保留，仅模板失效` : ''}`);
            setDialog({ kind: 'types', edit: null });
            await refresh();
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };

        const card = (entry) => {
          const labels = [
            entry.urlLabel,
            entry.usernameLabel,
            entry.passwordLabel,
            ...(entry.extras || []).map((item) => item.label),
          ].filter(Boolean);
          return h(
            'div',
            { className: `cv-typeCard ${dialog.pickId === entry.id ? 'sel' : ''}`, key: entry.id },
            h(
              'div',
              { className: 'cv-typeTop' },
              h('span', { style: { fontSize: 15 } }, entry.icon || '•'),
              h('span', { className: 'cv-typeName' }, entry.label),
              entry.custom
                ? h('span', { className: 'cv-typeField' }, '自定义')
                : h('span', { className: 'cv-typeField' }, '内置'),
              h('span', { className: 'cv-typeField' }, `${typeCounts[entry.id] ?? 0} 条`),
              entry.custom
                ? h('button', {
                    className: 'cv-btn tiny',
                    onClick: () => setDialog({ ...dialog, edit: { ...entry, extras: (entry.extras || []).map((item) => ({ ...item })) } }),
                  }, '编辑')
                : null,
              entry.custom
                ? h('button', { className: 'cv-btn tiny', disabled: busy, onClick: () => remove(entry) }, '删除')
                : null,
            ),
            entry.hint ? h('div', { className: 'cv-typeHint' }, entry.hint) : null,
            h('div', { className: 'cv-typeFields' },
              labels.map((label, at) => h('span', { className: 'cv-typeField', key: `f${at}` }, label))),
          );
        };

        const editor = edit
          ? h(
              'div',
              { className: 'cv-typeEditor' },
              h('div', { className: 'cv-typeGroupHead' }, edit.id ? `编辑「${edit.label || '未命名'}」` : '新建类型'),
              h('div', { className: 'cv-typeEditorRow' },
                h('input', {
                  className: 'cv-input',
                  style: { flex: '0 0 60px', textAlign: 'center' },
                  placeholder: '🔧',
                  title: '图标（单个字符或 emoji）',
                  value: edit.icon ?? '',
                  onChange: (event) => setEdit({ icon: event.target.value }),
                }),
                h('input', {
                  className: 'cv-input',
                  style: { flex: '1 1 auto' },
                  placeholder: '类型名称，例如 NAS / 打印机 / 游戏账号',
                  value: edit.label ?? '',
                  onChange: (event) => setEdit({ label: event.target.value }),
                }),
              ),
              h('input', {
                className: 'cv-input',
                placeholder: '简要说明（可留空），例如 群晖 DSM 后台',
                value: edit.hint ?? '',
                onChange: (event) => setEdit({ hint: event.target.value }),
              }),
              h('div', { className: 'cv-typeEditorRow' },
                h('input', {
                  className: 'cv-input',
                  placeholder: '地址字段名称（默认 地址）',
                  value: edit.urlLabel ?? '',
                  onChange: (event) => setEdit({ urlLabel: event.target.value }),
                }),
                h('input', {
                  className: 'cv-input',
                  placeholder: '账号字段名称（默认 账号）',
                  value: edit.usernameLabel ?? '',
                  onChange: (event) => setEdit({ usernameLabel: event.target.value }),
                }),
                h('input', {
                  className: 'cv-input',
                  placeholder: '密码字段名称（默认 密码）',
                  value: edit.passwordLabel ?? '',
                  onChange: (event) => setEdit({ passwordLabel: event.target.value }),
                }),
              ),
              h('label', { className: 'cv-genOpt', style: { padding: '2px 0' } },
                h('input', {
                  type: 'checkbox',
                  checked: edit.noSecret === true,
                  onChange: (event) => setEdit({ noSecret: event.target.checked }),
                }), '该类型无账号与密码（如纯备注）'),
              h('div', { className: 'cv-typeGroupHead', style: { marginTop: 6 } }, '附加字段（名称 / 地址 / 账号 / 密码之外）'),
              extras.length ? extras.map(row) : h('div', { className: 'cv-typeHint' }, '暂无附加字段。如需记录端口、型号等信息，可在此添加。'),
              h('div', { className: 'cv-bar' },
                h('button', {
                  className: 'cv-btn tiny',
                  disabled: extras.length >= 24,
                  onClick: () => setEdit({
                    extras: [...extras, { label: '', key: '', secret: true, multiline: false, placeholder: '' }],
                  }),
                }, '＋ 添加字段'),
                h('button', { className: 'cv-btn tiny', onClick: () => setDialog({ ...dialog, edit: null }) }, '取消编辑'),
              ),
            )
          : null;

        return dialogShell(
          '⚙ 凭据类型',
          '内置类型可直接使用；如需自有类型可在下方创建。修改类型仅影响表单结构，不会改动已存储的条目数据。',
          h('div', null,
            h('div', { className: 'cv-typeList' }, types.map(card)),
            editor,
          ),
          h('div', { className: 'cv-bar', style: { justifyContent: 'flex-end', marginTop: 12 } },
            h('button', {
              className: 'cv-btn',
              disabled: !!edit,
              onClick: () => setDialog({ kind: 'types', edit: { label: '', icon: '', hint: '', extras: [] } }),
            }, '＋ 新建类型'),
            edit
              ? h('button', { className: 'cv-btn primary', disabled: busy, onClick: save }, busy ? '保存中…' : '保存类型')
              : null,
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '关闭'),
          ),
          'w-lg',
        );
      }

      function renderSettingsDialog() {
        const draft = dialog.draft || {};
        const setValue = (key, value) => setDialog({ ...dialog, draft: { ...draft, [key]: value } });
        const numberRow = (key, label, hint, min, max) =>
          h('div', { className: 'cv-field' },
            h('div', { className: 'cv-fieldLabel' }, label),
            h('input', {
              className: 'cv-input',
              type: 'number',
              min,
              max,
              value: draft[key] ?? '',
              onChange: (event) => setValue(key, event.target.value === '' ? '' : Number(event.target.value)),
            }),
            h('span', { className: 'cv-sub cv-rowHint' }, hint),
          );
        const save = async () => {
          setDialog({ ...dialog, saving: true });
          try {
            const next = await call('saveSettings', {
              patch: {
                autoLockMinutes: draft.autoLockMinutes === '' ? 0 : Number(draft.autoLockMinutes),
                backupKeep: Number(draft.backupKeep),
                revealSeconds: Number(draft.revealSeconds),
                clipboardSeconds: Number(draft.clipboardSeconds),
                breachOnline: draft.breachOnline === true,
                breachCorpus: draft.breachCorpus || '',
                breachProxy: draft.breachProxy || '',
                agentDelegate: draft.agentDelegate === true,
              },
            });
            setSettings(next);
            setDialog({ ...dialog, draft: { ...next }, mcp: dialog.mcp ? { ...dialog.mcp, agentDelegate: next.agentDelegate === true } : dialog.mcp, saving: false });
            await refresh();
            notify('设置已保存');
          } catch (error) {
            setDialog({ ...dialog, saving: false });
            notify(error.message, 'error');
          }
        };
        const mcp = dialog.mcp || null;
        const mcpBusy = dialog.mcpBusy || '';
        const mcpNote = dialog.mcpNote || null;
        const runMcp = async (action, extra = {}) => {
          if (mcpBusy) return;
          setDialog((prev) => (prev && prev.kind === 'settings' ? { ...prev, mcpBusy: action, mcpNote: null } : prev));
          try {
            if (action === 'mcpCopy') {
              const result = await call('mcpCopy', { format: extra.format || 'json' });
              const label = result.format === 'json' ? '通用 JSON 配置' : result.format === 'toml' ? 'Codex TOML 片段' : '接入地址';
              setDialog((prev) => (prev && prev.kind === 'settings' ? { ...prev, mcpBusy: '', mcpNote: { tone: 'ok', text: `已复制${label}到剪贴板（${result.chars} 字符，${result.ttl} 秒后自动清除）。粘贴到支持 MCP 的客户端即可。` } } : prev));
              return;
            }
            if (action === 'mcpInstallCodex') {
              const result = await call('mcpInstallCodex', {});
              setDialog((prev) => (prev && prev.kind === 'settings' ? { ...prev, mcpBusy: '', mcpNote: { tone: 'ok', text: `已写入 Codex 配置：${result.path}${result.backup ? `（原文件已备份为 ${result.backup}）` : ''}。重启 Codex 后生效。` } } : prev));
              notify('已写入 Codex 配置，重启 Codex 后生效');
              return;
            }
            const next = await call(action, {});
            setDialog((prev) => (prev && prev.kind === 'settings' ? {
              ...prev,
              mcp: { ...(prev.mcp || {}), ...next },
              mcpBusy: '',
              mcpNote: {
                tone: 'ok',
                text: action === 'mcpEnable' ? '已启用外部 Agent 接入。点「一键写入 Codex 配置」或复制 JSON 配置即可用。'
                  : action === 'mcpDisable' ? '已停用外部 Agent 接入，旧令牌暂时失效。'
                    : '已重新生成令牌，旧配置需要重新写入。',
              },
            } : prev));
            notify(action === 'mcpEnable' ? '外部 Agent 接入已启用' : action === 'mcpDisable' ? '外部 Agent 接入已停用' : '令牌已重新生成');
          } catch (error) {
            setDialog((prev) => (prev && prev.kind === 'settings' ? { ...prev, mcpBusy: '', mcpNote: { tone: 'err', text: error?.message || '操作失败' } } : prev));
          }
        };
        return dialogShell(
          '⚙ 设置',
          '改动立即生效，写入当前凭据库的 config.json。',
          h('div', null,
            h('div', { className: 'cv-sectionHead' }, '自动锁定'),
            numberRow(
              'autoLockMinutes',
              '空闲后自动锁定（分钟）',
              '默认 0 = 不自动锁：解锁一次后就一直可用，会话中途不会被打断。填了分钟数才会在空闲到点后锁上，锁上后需重新解锁才能读库。',
              0,
              240,
            ),
            h('div', { className: 'cv-sectionHead' }, '剪贴板与显示'),
            numberRow('clipboardSeconds', '复制到剪贴板后自动清除（秒）', '只清除本插件投递的那次内容，不动主人后来复制的其它东西。', 5, 600),
            numberRow('revealSeconds', '明文显示后自动打码（秒）', '点「显示」看清文后，到点自动恢复打码。', 3, 300),
            h('div', { className: 'cv-sectionHead' }, '会话放权'),
            h('label', { className: 'cv-genOpt', style: { display: 'flex', gap: 6, marginBottom: 6 } },
              h('input', {
                type: 'checkbox',
                checked: draft.agentDelegate === true,
                onChange: (event) => setValue('agentDelegate', event.target.checked),
              }),
              '会话放权：允许 AI 自动随机生成密码并直接入库',
            ),
            h('div', { className: 'cv-sub', style: { marginBottom: 8 } },
              '默认关闭。打开后，AI 调 vault_guide / vault_save / vault_update 并申请「自动生成随机密码」（autoPassword）时，金库直接生成 20 位强密码加密入库，不再逐次弹确认；明文只留在金库里，AI 拿不到，需要用时仍走剪贴板投递。普通写入（含 AI 自己给的密码）仍要主人点允许，随时可以关掉这个开关。'),
            h('div', { className: 'cv-sectionHead' }, '外部 Agent 接入（MCP）'),
            h('div', { className: 'cv-sub', style: { marginBottom: 6 } },
              '给 Codex 或其他支持 MCP 的 Agent 用同一个加密库：模型只看到名称与掩码，密码只进系统剪贴板；写入 / 修改 / 删除仍会弹授权卡等主人点「允许」；开启上面「会话放权」并保存后，外部 Agent 申请自动生成随机密码也会直接入库（明文不回给它）。'),
            mcp
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 8 } },
                  h('div', { className: 'cv-sub' },
                    mcp.enabled
                      ? h('span', null, '● 已启用', h('span', { style: { opacity: .75 } }, ` · 地址 ${mcp.url || '（当前端口未知）'}`))
                      : h('span', null, '○ 未启用')),
                  mcp.hasToken ? h('div', { className: 'cv-sub' }, `令牌：已生成（尾号 ${mcp.tokenTail}）· 配置文件 ${mcp.file}`) : null,
                  h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
                    mcp.enabled
                      ? h('button', { className: 'cv-btn', disabled: !!mcpBusy, onClick: () => runMcp('mcpDisable') }, mcpBusy === 'mcpDisable' ? '处理中…' : '停用')
                      : h('button', { className: 'cv-btn primary', disabled: !!mcpBusy, onClick: () => runMcp('mcpEnable') }, mcpBusy === 'mcpEnable' ? '处理中…' : '启用外部接入'),
                    mcp.hasToken ? h('button', { className: 'cv-btn', disabled: !!mcpBusy, onClick: () => runMcp('mcpRotate'), title: '生成新令牌；旧配置里的令牌立刻失效，需要重新写入' }, mcpBusy === 'mcpRotate' ? '处理中…' : '重新生成令牌') : null,
                  ),
                  mcp.enabled ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
                    h('button', { className: 'cv-btn', disabled: !!mcpBusy, onClick: () => runMcp('mcpCopy', { format: 'json' }) }, mcpBusy === 'mcpCopy' ? '处理中…' : '复制通用 JSON 配置'),
                    h('button', { className: 'cv-btn primary', disabled: !!mcpBusy, onClick: () => runMcp('mcpInstallCodex') }, mcpBusy === 'mcpInstallCodex' ? '处理中…' : '一键写入 Codex 配置'),
                  ) : null,
                  mcpNote ? h('div', { className: 'cv-sub', role: mcpNote.tone === 'err' ? 'alert' : 'status', style: mcpNote.tone === 'err' ? { color: 'var(--dsw-alias-state-error-primary, #e5484d)' } : null }, mcpNote.text) : null,
                  h('div', { className: 'cv-sub' }, '令牌等同于本机凭据库的访问权限，只放在剪贴板或本机配置里，不要贴到聊天里。接入地址跟着 DSH 的端口走；DSH 换了端口后，打开这里再点一次「一键写入 Codex 配置」或重新复制配置即可。'),
                )
              : h('div', { className: 'cv-sub', style: { marginBottom: 8 } }, '正在读取外部接入状态…'),
            h('div', { className: 'cv-sectionHead' }, '备份'),
            numberRow('backupKeep', '保留最近几份备份', '每次写盘前留一份；超出数量的旧备份会被清掉。', 1, 200),
            h('div', { className: 'cv-sectionHead' }, '泄露比对'),
            h('label', { className: 'cv-genOpt', style: { display: 'flex', gap: 6, marginBottom: 6 } },
              h('input', {
                type: 'checkbox',
                checked: draft.breachOnline === true,
                onChange: (event) => setValue('breachOnline', event.target.checked),
              }),
              '允许查询在线泄露库',
            ),
            h('div', { className: 'cv-sub', style: { marginBottom: 8 } },
              '这是本插件唯一会主动出网的动作。打开后只发送 SHA-1 的前 5 位十六进制（k-匿名），服务端返回该前缀下的全部后缀，本机再比对；明文密码与完整哈希都不会离开本机。'),
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '本地泄露库文件'),
              h('input', {
                className: 'cv-input',
                placeholder: 'C:\\Users\\you\\Downloads\\breach.txt',
                value: draft.breachCorpus ?? '',
                onChange: (event) => setValue('breachCorpus', event.target.value),
              }),
              h('span', { className: 'cv-sub cv-rowHint' }, '留空 = 不用本地库。支持每行一条：40 位 SHA-1、5 位哈希前缀，或明文密码。'),
            ),
            h('div', { className: 'cv-field' },
              h('div', { className: 'cv-fieldLabel' }, '代理'),
              h('input', {
                className: 'cv-input',
                placeholder: 'http://127.0.0.1:7897',
                value: draft.breachProxy ?? '',
                onChange: (event) => setValue('breachProxy', event.target.value),
              }),
              h('span', { className: 'cv-sub cv-rowHint' }, '连不上在线源时填这里，例如本机 Clash 的混合端口。留空 = 直连。'),
            ),
          ),
          h('div', { className: 'cv-bar', style: { marginTop: 12 } },
            h('button', { className: 'cv-btn primary', disabled: dialog.saving, onClick: save }, dialog.saving ? '保存中…' : '保存设置'),
            h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '关闭'),
          ),
          'w-lg',
        );
      }

      function renderDialog() {
        if (dialog.kind === 'folder') return renderFolderDialog();
        if (dialog.kind === 'backups') return renderBackups();
        if (dialog.kind === 'conflict') return renderConflict();
        if (dialog.kind === 'vaultStale') return renderVaultStale();
        if (dialog.kind === 'passphrase') return renderPassphraseDialog();
        if (dialog.kind === 'lockhard') return renderLockHardDialog();
        if (dialog.kind === 'bulkFolder') return renderBulkFolder();
        if (dialog.kind === 'bulkTag') return renderBulkTag();
        if (dialog.kind === 'bulkDelete') return renderBulkDelete();
        if (dialog.kind === 'otpauth') return renderOtpauthImport();
        if (dialog.kind === 'importFile') return renderImportFile();
        if (dialog.kind === 'share') return renderShareDialog();
        if (dialog.kind === 'vaults') return renderVaults();
        if (dialog.kind === 'fieldPick') return renderFieldPicker();
        if (dialog.kind === 'types') return renderTypesDialog();
        if (dialog.kind === 'settings') return renderSettingsDialog();
        const isExport = dialog.kind === 'export';
        const setValue = (key, value) => setDialog({ ...dialog, [key]: value });
        const submit = async () => {
          setBusy(true);
          try {
            if (isExport) {
              const result = await call('export', { passphrase: dialog.passphrase });
              notify(`已导出 ${result.count} 条至 ${result.path}`);
              setDialog(null);
            } else {
              const result = await call('import', {
                path: dialog.path,
                passphrase: dialog.passphrase,
                mode: dialog.mode || 'skip',
              });
              notify(`导入完成：新增 ${result.added}，更新 ${result.updated}，跳过 ${result.skipped}`);
              setDialog(null);
              refresh();
            }
          } catch (error) {
            notify(error.message, 'error');
          } finally {
            setBusy(false);
          }
        };
        return h(
          'div',
          {
            className: 'cv-scrim',
            onClick: (event) => {
              if (event.target === event.currentTarget) setDialog(null);
            },
          },
          h(
            'div',
            { className: 'cv-confirm w-sm' },
            h('div', { className: 'cv-h' }, isExport ? '⬇ 导出加密备份' : '⬆ 导入加密备份'),
            h('div', { className: 'cv-sub', style: { marginBottom: 10 } },
              isExport
                ? '备份文件以所设口令加密（不少于 10 位），口令遗失将无法打开。'
                : '填写 .dshvault 文件路径及其口令；同名条目默认跳过。'),
            isExport
              ? null
              : h('input', {
                  className: 'cv-input',
                  style: { marginBottom: 8 },
                  placeholder: 'C:\\Users\\you\\Documents\\password\\exports\\vault-....dshvault',
                  value: dialog.path || '',
                  onChange: (event) => setValue('path', event.target.value),
                }),
            h(SecretInput, {
              placeholder: isExport ? '导出口令（不少于 10 位）' : '备份文件口令',
              value: dialog.passphrase || '',
              onChange: (event) => setValue('passphrase', event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') submit();
                if (event.key === 'Escape') setDialog(null);
              },
            }),
            h('div', { className: 'cv-bar', style: { marginTop: 12, justifyContent: 'flex-end' } },
              h('button', { className: 'cv-btn', onClick: () => setDialog(null) }, '取消'),
              h('button', { className: 'cv-btn primary', onClick: submit, disabled: busy }, busy ? '处理中…' : '确定'),
            ),
          ),
        );
      }
    }

    /* 会话引导卡：模型调 vault_guide 时挂出一条只含「除密码以外信息」的引导请求；
       主人在这里补上密码点保存 → 直接加密进库，密码不进对话记录。 */
    function GuideDock() {
      const [guides, setGuides] = useState([]);
      const [forms, setForms] = useState({});
      const [busy, setBusy] = useState({});
      const [errors, setErrors] = useState({});
      const [flash, setFlash] = useState('');
      const flashTimer = useRef(null);

      useEffect(() => {
        let stopped = false;
        let timer = null;
        const tick = async () => {
          try {
            const data = await call('guideList');
            if (stopped) return;
            const list = Array.isArray(data?.items) ? data.items : [];
            setGuides((prev) => (JSON.stringify(prev) === JSON.stringify(list) ? prev : list));
            setForms((prev) => {
              let next = null;
              for (const guide of list) {
                if (prev[guide.id]) continue;
                if (!next) next = { ...prev };
                next[guide.id] = {
                  title: guide.title || '',
                  url: guide.url || '',
                  username: guide.username || '',
                  password: '',
                  notes: guide.notes || '',
                  showPwd: false,
                  showFields: false,
                  customFields: [],
                };
              }
              if (next) {
                for (const id of Object.keys(next)) {
                  if (!list.some((guide) => guide.id === id)) delete next[id];
                }
                return next;
              }
              return prev;
            });
          } catch {
            /* Host 重启中 / 路由还没挂上：下一拍再试 */
          }
          if (!stopped) timer = setTimeout(tick, 1500);
        };
        tick();
        return () => {
          stopped = true;
          if (timer) clearTimeout(timer);
          if (flashTimer.current) clearTimeout(flashTimer.current);
        };
      }, []);

      const edit = (id, key, value) => setForms((prev) => ({
        ...prev,
        [id]: { ...(prev[id] || {}), [key]: value },
      }));

      /* 引导卡里随手加的自定义输入行：名称、值、是否机密都由主人现填 */
      const patchGuideField = (id, fieldId, patch) => setForms((prev) => {
        const form = prev[id] || {};
        return {
          ...prev,
          [id]: {
            ...form,
            customFields: (form.customFields || []).map((row) => (row.id === fieldId ? { ...row, ...patch } : row)),
          },
        };
      });
      const addGuideField = (id) => setForms((prev) => {
        const form = prev[id] || {};
        const rowId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
        return {
          ...prev,
          [id]: {
            ...form,
            showFields: true,
            customFields: [...(form.customFields || []), { id: rowId, label: '', value: '', secret: false, show: false }],
          },
        };
      });
      const dropGuideField = (id, fieldId) => setForms((prev) => {
        const form = prev[id] || {};
        return {
          ...prev,
          [id]: { ...form, customFields: (form.customFields || []).filter((row) => row.id !== fieldId) },
        };
      });
      const guideFieldsPayload = (form) => (form?.customFields || [])
        .map((row, index) => ({
          key: `custom_${index + 1}`,
          label: String(row.label || '').trim() || `自定义字段 ${index + 1}`,
          value: String(row.value ?? ''),
          kind: 'text',
          secret: row.secret === true,
          origin: 'custom',
        }));

      /* 点「随机生成」：让 Host 用系统安全随机数生成一个 20 位强密码，直接填进密码框（仍是掩码）。
         默认只生成大小写字母+数字（很多应用不接受特殊字符）；勾选「含符号」才会带特殊符号。
         主人可以先看一眼再保存，也可以继续点直到满意。 */
      const rollGuidePassword = async (guide, form) => {
        if (busy[guide.id]) return;
        setErrors((prev) => ({ ...prev, [guide.id]: '' }));
        try {
          const withSymbols = form?.rollSymbols === true;
          const generated = await call('generate', {
            length: 20,
            upper: true,
            digits: true,
            symbols: withSymbols,
            charset: withSymbols ? 'symbols' : 'alnum',
          });
          if (!generated?.value) throw new Error('生成失败');
          edit(guide.id, 'password', generated.value);
        } catch (error) {
          setErrors((prev) => ({ ...prev, [guide.id]: error?.message || '生成随机密码失败' }));
        }
      };

      const forget = (id) => {
        setGuides((prev) => prev.filter((guide) => guide.id !== id));
        setForms((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setErrors((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      };

      const submit = async (guide, form) => {
        if (busy[guide.id]) return;
        setBusy((prev) => ({ ...prev, [guide.id]: true }));
        setErrors((prev) => ({ ...prev, [guide.id]: '' }));
        try {
          await call('guideSubmit', {
            id: guide.id,
            draft: {
              title: form.title,
              url: form.url,
              username: form.username,
              password: form.password || '',
              notes: form.notes,
              passwordCharset: form.rollSymbols === true ? 'symbols' : 'alnum',
              fields: guideFieldsPayload(form),
            },
          });
          forget(guide.id);
          setFlash(`「${(form.title || guide.title || '').trim() || '凭据'}」已加密存进金库，会话可以接着用了`);
          if (flashTimer.current) clearTimeout(flashTimer.current);
          flashTimer.current = setTimeout(() => setFlash(''), 5000);
        } catch (error) {
          setErrors((prev) => ({ ...prev, [guide.id]: error?.message || '保存失败' }));
        } finally {
          setBusy((prev) => {
            const next = { ...prev };
            delete next[guide.id];
            return next;
          });
        }
      };

      const cancel = async (guide) => {
        if (busy[guide.id]) return;
        setBusy((prev) => ({ ...prev, [guide.id]: true }));
        try {
          await call('guideCancel', { id: guide.id });
        } catch {
          /* 已经超时/失效也算取消成功 */
        }
        forget(guide.id);
      };

      if (!guides.length && !flash) return null;

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', { className: 'cv-guideWrap' },
        flash ? h('div', { className: 'cv-guideFlash', role: 'status' }, flash) : null,
        guides.map((guide) => {
          const form = forms[guide.id] || {
            title: guide.title || '',
            url: guide.url || '',
            username: guide.username || '',
            password: '',
            notes: guide.notes || '',
            rollSymbols: guide.passwordCharset === 'symbols',
            showPwd: false,
            showFields: false,
            customFields: [],
          };
          const working = busy[guide.id] === true;
          const bits = [];
          if (guide.folder) bits.push(`分组 ${guide.folder}`);
          if (Array.isArray(guide.tags) && guide.tags.length) bits.push(`标签 ${guide.tags.join(' ')}`);
          if (Array.isArray(guide.fields) && guide.fields.length) bits.push(`附加行 ${guide.fields.map((row) => row.label).join('、')}`);
          const cell = (label, key, value, type, primary, wide) => h('label', { className: `cv-guideCell${wide ? ' wide' : ''}` },
            h('span', null, label),
            h('input', {
              className: 'cv-input',
              type: type === 'password' ? 'password' : 'text',
              value: value || '',
              autoComplete: type === 'password' ? 'new-password' : 'off',
              autoFocus: primary === true,
              disabled: working,
              onChange: (event) => edit(guide.id, key, event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter' && !working) submit(guide, form);
              },
            }),
          );
          const passwordCell = h('div', { className: 'cv-guideCell' },
            h('span', null, guide.passwordLabel || '密码'),
            h('div', { className: 'cv-guidePwdRow' },
              h('input', {
                className: 'cv-input',
                type: form.showPwd ? 'text' : 'password',
                value: form.password || '',
                placeholder: guide.autoPassword && !form.password ? '留空点保存 → 金库自动生成强密码' : '',
                autoComplete: 'new-password',
                autoFocus: true,
                disabled: working,
                onChange: (event) => edit(guide.id, 'password', event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && !working) submit(guide, form);
                },
              }),
              h('button', {
                className: `cv-eye${form.showPwd ? ' on' : ''}`,
                type: 'button',
                title: form.showPwd ? '隐藏密码' : '点击查看密码',
                'aria-label': form.showPwd ? '隐藏密码' : '点击查看密码',
                disabled: working,
                onClick: () => edit(guide.id, 'showPwd', !form.showPwd),
              }, form.showPwd ? '🙈' : '👁'),
              h('button', {
                className: 'cv-btn cv-guideRoll',
                type: 'button',
                title: '用系统安全随机数生成一个 20 位强密码（默认仅字母+数字，勾选「含符号」可带特殊字符），填进左边的密码框',
                'aria-label': '随机生成密码',
                disabled: working,
                onClick: () => rollGuidePassword(guide, form),
              }, '🎲 随机生成'),
            ),
            h('label', { className: 'cv-guideRollOpt', title: '默认只生成大小写字母和数字，兼容大多数应用；应用明确要求特殊字符时再勾选' },
              h('input', {
                type: 'checkbox',
                checked: form.rollSymbols === true,
                disabled: working,
                onChange: (event) => edit(guide.id, 'rollSymbols', event.target.checked),
              }),
              h('span', null, '含符号（部分应用不支持）'),
            ),
          );
          return h('div', { className: 'cv-guide', key: guide.id, role: 'region', 'aria-label': '凭据引导' },
            h('div', { className: 'cv-guideHead' },
              h('span', { className: 'cv-guideIcon' }, guide.typeIcon || '🔑'),
              h('div', { className: 'cv-guideTitleWrap' },
                h('div', { className: 'cv-guideTitle' }, guide.agent ? '外部 Agent 需要一个凭据' : '这个会话需要一个凭据', h('span', { className: 'cv-guideType' }, guide.typeLabel || guide.type || '')),
                guide.agent ? h('div', { className: 'cv-guideReason' }, `来源：${guide.agent}`) : null,
                guide.reason ? h('div', { className: 'cv-guideReason' }, guide.reason) : null,
              ),
              h('button', { className: 'cv-guideX', type: 'button', disabled: working, onClick: () => cancel(guide) }, '取消'),
            ),
            h('div', { className: 'cv-guideGrid' },
              cell('名称', 'title', form.title, 'text'),
              cell(guide.urlLabel || '地址', 'url', form.url, 'text'),
              cell(guide.usernameLabel || '账号', 'username', form.username, 'text'),
              passwordCell,
              cell('备注', 'notes', form.notes, 'text', false, true),
            ),
            form.showFields && (form.customFields || []).length
              ? h('div', { className: 'cv-guideFields' },
                  ...(form.customFields || []).map((row) =>
                    h('div', { className: 'cv-guideFieldRow', key: row.id },
                      h('input', {
                        className: 'cv-input',
                        placeholder: '字段名称，例如 恢复码',
                        value: row.label || '',
                        disabled: working,
                        onChange: (event) => patchGuideField(guide.id, row.id, { label: event.target.value }),
                      }),
                      h('input', {
                        className: 'cv-input',
                        type: row.secret && !row.show ? 'password' : 'text',
                        placeholder: row.secret ? '机密内容' : '字段内容',
                        autoComplete: 'off',
                        value: row.value || '',
                        disabled: working,
                        onChange: (event) => patchGuideField(guide.id, row.id, { value: event.target.value }),
                      }),
                      h('button', {
                        className: `cv-eye${row.secret ? ' on' : ''}`,
                        type: 'button',
                        title: row.secret ? (row.show ? '隐藏这一行' : '显示这一行') : '标为机密（会话不投递）',
                        'aria-label': row.secret ? '机密字段' : '普通字段',
                        disabled: working,
                        onClick: () => patchGuideField(guide.id, row.id,
                          row.secret ? { show: !row.show } : { secret: true, show: false }),
                      }, row.secret ? (row.show ? '🙈' : '🔒') : '🔓'),
                      h('button', {
                        className: 'cv-guideX',
                        type: 'button',
                        title: '删除这一行',
                        'aria-label': '删除这一行',
                        disabled: working,
                        onClick: () => dropGuideField(guide.id, row.id),
                      }, '×'),
                    )),
                )
              : null,
            h('div', { className: 'cv-guideFieldsHead' },
              h('button', {
                className: 'cv-btn tiny',
                type: 'button',
                title: '在引导卡里直接加一行自定义输入，保存时一起加密入库',
                disabled: working,
                onClick: () => addGuideField(guide.id),
              }, '＋ 手工加输入框'),
              (form.customFields || []).length ? h('span', { className: 'cv-sub' }, `已加 ${form.customFields.length} 行`) : null,
            ),
            bits.length ? h('div', { className: 'cv-guideMeta' }, `已由会话备好：${bits.join(' · ')}`) : null,
            guide.autoPassword
              ? h('div', { className: 'cv-guideAuto' }, '本次会话申请由金库自动生成随机强密码（默认仅大小写字母+数字，兼容多数应用；需要特殊字符可勾选「含符号」）：密码框留空直接点「保存到凭据库」即可；也可以自己填，或点「🎲 随机生成」换一个。')
              : null,
            errors[guide.id] ? h('div', { className: 'cv-guideErr', role: 'alert' }, errors[guide.id]) : null,
            h('div', { className: 'cv-guideBar' },
              h('span', { className: 'cv-guideHint' }, '密码只会进金库，不会出现在会话记录里；点「🎲 随机生成」可由金库填一个强密码，其它信息不对可直接改。'),
              h('button', { className: 'cv-btn', type: 'button', disabled: working, onClick: () => cancel(guide) }, '取消'),
              h('button', { className: 'cv-btn primary', type: 'button', disabled: working, onClick: () => submit(guide, form) }, working ? '保存中…' : '保存到凭据库'),
            ),
          );
        }),
        ),
      );
    }

    /* ——— 会话里的授权弹窗 ———
       会话工具挂起的确认请求（pending）以前只在「凭据管理」面板里轮询渲染：
       主人停在会话页和 AI 聊天时根本看不到，AI 只能一直干等到 5 分钟超时。
       AuthDock 挂在会话输入框上方的 dock，自己轮询 pending 并弹出全屏授权窗口：
       带倒计时，点「允许」才真正写入，点「拒绝」立刻放行会话。 */
    const AUTH_CSS = `
.cv-authScrim, .cv-authScrim *, .cv-authScrim *::before, .cv-authScrim *::after { box-sizing: border-box; }
.cv-authScrim { position: fixed; inset: 0; z-index: 80; display: flex; align-items: center; justify-content: center;
  padding: 16px; background: rgba(8, 18, 36, .55); backdrop-filter: blur(2px); }
.cv-authCard { width: min(500px, 100%); max-height: 100%; overflow: auto; display: flex; flex-direction: column; gap: 10px;
  padding: 18px 20px 16px; border-radius: 14px; background: var(--dsw-alias-bg-overlay, #ffffff);
  color: var(--dsw-alias-label-primary, #172033); border: 1px solid var(--dsw-alias-brand-primary, #4d6bfe);
  box-shadow: 0 20px 60px rgba(0, 0, 0, .38); font-size: 13px; line-height: 1.55; }
.cv-authBadge { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600;
  color: var(--dsw-alias-brand-primary, #4d6bfe); letter-spacing: .02em; }
.cv-authCard h3 { margin: 0; font-size: 17px; font-weight: 650; color: var(--dsw-alias-label-primary, #172033); }
.cv-authWait { display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600;
  color: var(--dsw-alias-state-warn-primary, #b7791f); }
.cv-authPulse { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary, #d99a2b);
  flex: 0 0 auto; animation: cvAuthPulse 1.2s ease-in-out infinite; }
@keyframes cvAuthPulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.8); } }
.cv-authBox { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, #f6f8fc); border: 1px solid var(--dsw-alias-border-l1, #dfe5ef); }
.cv-authRow { display: flex; gap: 10px; font-size: 13px; }
.cv-authLabel { flex: 0 0 44px; color: var(--dsw-alias-label-secondary, #667085); font-size: 12.5px; }
.cv-authVal { flex: 1 1 auto; min-width: 0; word-break: break-word; white-space: pre-wrap;
  color: var(--dsw-alias-label-primary, #172033); }
.cv-authQueue { font-size: 12px; color: var(--dsw-alias-label-secondary, #667085); }
.cv-authActions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.cv-authBtn { font: inherit; font-size: 13px; line-height: 1.4; padding: 7px 16px; border-radius: 8px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2, #c9d2e0); background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #172033); white-space: nowrap; }
.cv-authBtn:hover { background: var(--dsw-alias-bg-layer-2, #eef2f9); }
.cv-authBtn:disabled { opacity: .55; cursor: default; }
.cv-authBtn.primary { background: var(--dsw-alias-brand-primary, #4d6bfe); border-color: var(--dsw-alias-brand-primary, #4d6bfe); color: #fff; font-weight: 600; }
.cv-authBtn.primary:hover { filter: brightness(1.06); background: var(--dsw-alias-brand-primary, #4d6bfe); }
.cv-authNote { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #667085); line-height: 1.6; }
.cv-authFlash { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 90;
  padding: 8px 16px; border-radius: 999px; font-size: 12.5px; font-weight: 550; white-space: nowrap;
  background: var(--dsw-alias-label-primary, #172033); color: var(--dsw-alias-bg-base, #ffffff);
  box-shadow: 0 8px 24px rgba(0,0,0,.28); }
.cv-authFlash.err { background: var(--dsw-alias-state-error-primary, #e5484d); color: #fff; }
`;

    function AuthDock() {
      const [pending, setPending] = useState([]);
      const [now, setNow] = useState(Date.now());
      const [busyId, setBusyId] = useState('');
      const [flash, setFlash] = useState(null);
      const flashTimer = useRef(null);

      const showFlash = useCallback((text, tone = 'ok') => {
        setFlash({ text, tone });
        if (flashTimer.current) clearTimeout(flashTimer.current);
        flashTimer.current = setTimeout(() => setFlash(null), tone === 'err' ? 6000 : 4000);
      }, []);

      useEffect(() => {
        let stopped = false;
        let timer = null;
        const tick = async () => {
          try {
            const data = await call('pending');
            if (!stopped) setPending(Array.isArray(data?.items) ? data.items : []);
          } catch {
            /* Host 重启中 / 路由还没挂上：下一拍再试 */
          }
          if (!stopped) timer = setTimeout(tick, 1200);
        };
        tick();
        return () => {
          stopped = true;
          if (timer) clearTimeout(timer);
          if (flashTimer.current) clearTimeout(flashTimer.current);
        };
      }, []);

      /* 有请求时每 500ms 走一次表，用于「剩余 mm:ss」倒计时 */
      useEffect(() => {
        if (!pending.length) return undefined;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(timer);
      }, [pending.length]);

      const decidePending = async (req, allow) => {
        if (busyId) return;
        setBusyId(req.id);
        try {
          await call('decide', { id: req.id, allow });
          const actor = req.agent ? '外部 Agent' : '会话 AI';
          showFlash(allow
            ? (req.kind === 'delete' ? `已允许删除，${actor} 已继续操作` : req.kind === 'update' || req.kind === 'field' ? `已允许修改，${actor} 已继续操作` : `已允许写入，${actor} 已继续操作`)
            : (req.agent ? '已拒绝外部 Agent 的请求，凭据库未发生变更' : '已拒绝，凭据库未发生变更'));
          setPending((prev) => prev.filter((entry) => entry.id !== req.id));
          setNow(Date.now());
        } catch (error) {
          showFlash(error?.message || '授权失败', 'err');
          setPending((prev) => prev.filter((entry) => entry.id !== req.id));
        } finally {
          setBusyId('');
        }
      };

      /* 面板打开时 App 自己会弹确认框，这里就不重复弹 */
      if (typeof document !== 'undefined' && document.querySelector('.cv-root')) return null;
      const req = pending[0];
      if (!req && !flash) return null;

      const titleFor = (entry) => {
        const who = entry?.agent ? '外部 Agent 请求' : '会话请求';
        const kind = entry?.kind;
        return kind === 'update' ? `${who}修改凭据`
          : kind === 'delete' ? `${who}删除凭据`
            : kind === 'field' ? `${who}修改凭据字段`
              : `${who}保存凭据`;
      };
      const allowLabel = (kind) => kind === 'delete' ? '允许删除'
        : kind === 'update' || kind === 'field' ? '允许修改' : '允许写入';
      let remainText = '';
      if (req) {
        const created = Date.parse(req.createdAt || '');
        const expires = Date.parse(req.expiresAt || '');
        const deadline = Number.isFinite(expires) ? expires : (Number.isFinite(created) ? created + 5 * 60 * 1000 : now + 60000);
        const left = Math.max(0, deadline - now);
        const total = Math.ceil(left / 1000);
        const mm = String(Math.floor(total / 60)).padStart(1, '0');
        const ss = String(total % 60).padStart(2, '0');
        remainText = left <= 0 ? '即将超时，正在确认结果…' : `AI 正在等你的回应 · 剩余 ${mm}:${ss}`;
      }

      return h(React.Fragment, null,
        h('style', null, AUTH_CSS),
        req ? h('div', { className: 'cv-authScrim' },
          h('div', { className: 'cv-authCard', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'cv-auth-title' },
            h('div', { className: 'cv-authBadge' }, '🔐 凭据管理 · 需要你的授权'),
            h('h3', { id: 'cv-auth-title' }, titleFor(req)),
            h('div', { className: 'cv-authWait' }, h('span', { className: 'cv-authPulse' }), remainText),
            h('div', { className: 'cv-authBox' },
              req.agent ? h('div', { className: 'cv-authRow' },
                h('span', { className: 'cv-authLabel' }, '来源'),
                h('span', { className: 'cv-authVal' }, req.agent)) : null,
              h('div', { className: 'cv-authRow' },
                h('span', { className: 'cv-authLabel' }, '名称'),
                h('span', { className: 'cv-authVal' }, req.title || '—')),
              req.summary ? h('div', { className: 'cv-authRow' },
                h('span', { className: 'cv-authLabel' }, '摘要'),
                h('span', { className: 'cv-authVal' }, req.summary)) : null,
            ),
            pending.length > 1 ? h('div', { className: 'cv-authQueue' }, `另有 ${pending.length - 1} 条请求排队，处理完这条后会接着弹出`) : null,
            h('div', { className: 'cv-authActions' },
              h('button', { className: 'cv-authBtn', type: 'button', disabled: busyId === req.id, onClick: () => decidePending(req, false) }, busyId === req.id ? '处理中…' : '拒绝'),
              h('button', { className: 'cv-authBtn primary', type: 'button', disabled: busyId === req.id, onClick: () => decidePending(req, true) }, busyId === req.id ? '处理中…' : allowLabel(req.kind)),
            ),
            h('div', { className: 'cv-authNote' }, '只有点「允许」才会写入；拒绝或超时则凭据库不会变化，会话 AI 会收到结果并继续或停手。'),
          ),
        ) : null,
        flash ? h('div', { className: `cv-authFlash${flash.tone === 'err' ? ' err' : ''}`, role: 'status' }, flash.text) : null,
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: 'credential-vault', order: 40, label: '凭据管理' },
            PanelIcon,
          ),
        );
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: 'credential-vault' }, App),
        );
        /* 会话输入框上方：会话需要凭据时弹出引导卡（输入框那一排是 composer.dock，放不下卡片） */
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register({ name: 'conversation.input.dock', id: 'credential-vault-guide', order: 10 }, GuideDock),
        );
        /* 会话里 AI 调写工具时也要弹出授权窗口：挂在同一个 dock，自己轮询 pending 并弹全屏确认框 */
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register({ name: 'conversation.input.dock', id: 'credential-vault-auth', order: 5 }, AuthDock),
        );
      },
    };
  },
});

