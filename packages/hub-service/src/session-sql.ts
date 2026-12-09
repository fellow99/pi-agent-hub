/**
 * 008（C1 修复）：会话列表 SQL 构造（纯函数，无 node:sqlite 依赖，可被 vitest 直接单测）。
 * state 提供时仅返回该状态的行（执行中查询 state='active'）；缺省排除 deleted。
 * 值一律走参数绑定（`?`），不拼字面量——防注入。
 */
export function sessionListSql(state?: string): string {
  return state === undefined
    ? "SELECT * FROM sessions WHERE state != 'deleted' ORDER BY updated_at DESC"
    : "SELECT * FROM sessions WHERE state != 'deleted' AND state = ? ORDER BY updated_at DESC";
}
