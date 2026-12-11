const destinations = new Map([
  ['antigravity', (url) => url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)],
  ['project-viewer', (url) => url.protocol === 'http:' && url.hostname === '127.0.0.1'],
  ['deepseek', (url) => url.origin === 'https://api.deepseek.com'],
  ['npm', (url) => url.origin === 'https://registry.npmjs.org'],
]);

export async function fetchChecked(service, target, options) {
  if (!URL.canParse(target)) {
    throw new Error('HTTP_EGRESS_DESTINATION_DENIED');
  }
  const url = new URL(target);
  if (url.username || url.password || !destinations.get(service)?.(url)) {
    throw new Error('HTTP_EGRESS_DESTINATION_DENIED');
  }
  return fetch(url.href, { ...options, redirect: 'error' });
}
