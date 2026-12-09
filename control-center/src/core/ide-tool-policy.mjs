// MCP Apps visibility controls discovery. Authorization is enforced by this allowlist.
export const ideModuleReadTools = new Map([
  ['app_df_task_action', { property: 'action', values: ['read_task_card'] }],
  ['app_read_artifact', { property: 'kind', values: ['hand-in-report', 'ticket-log', 'job-log'] }],
]);

export function isIdeModuleRead(name, args) {
  const rule = ideModuleReadTools.get(name);
  return Boolean(rule && rule.values.includes(args?.[rule.property]));
}
