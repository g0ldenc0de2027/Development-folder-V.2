/**
 * Modular Frontend View Registry.
 * Adding a new tab to DF Control Center = register a view plugin { id, render(ctx), onAction(action, btn, ctx) }.
 */
const views = new Map();

export function registerView(viewPlugin) {
  if (!viewPlugin?.id || typeof viewPlugin.render !== 'function') {
    throw new Error('INVALID_VIEW_PLUGIN');
  }
  views.set(viewPlugin.id, viewPlugin);
}

export function getView(id) {
  return views.get(id) || null;
}

export function getAllViews() {
  return [...views.values()];
}
