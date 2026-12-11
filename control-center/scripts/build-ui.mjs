import esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const OUT_HTML = path.join(DIST_DIR, 'app.html');

async function build() {
  await fs.mkdir(DIST_DIR, { recursive: true });

  const bundled = await esbuild.build({
    entryPoints: [path.join(ROOT_DIR, 'src', 'ui', 'app.mjs')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
  });

  const jsCode = bundled.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/\r\n?/g, '\n');
  const scriptPolicy = "script-src 'sha256-/*__INLINE_JS_SHA256__*/'";
  const scriptHash = createHash('sha256').update(jsCode, 'utf8').digest('base64');
  const cssCode = await fs.readFile(path.join(ROOT_DIR, 'src', 'ui', 'styles.css'), 'utf8');
  const template = await fs.readFile(path.join(ROOT_DIR, 'src', 'ui', 'template.html'), 'utf8');

  if (!template.includes(scriptPolicy)) {
    throw new Error('MISSING_CSP_SCRIPT_HASH_PLACEHOLDER');
  }
  const html = template
    .replace(scriptPolicy, () => `script-src 'sha256-${scriptHash}'`)
    .replace('/*__INLINE_CSS__*/', () => cssCode)
    .replace('/*__INLINE_JS__*/', () => jsCode);

  if (Buffer.byteLength(html, 'utf8') > 2 * 1024 * 1024) {
    throw new Error('BUNDLE_TOO_LARGE_EXCEEDS_2MIB');
  }
  if (/<script[^>]+src\s*=|<link[^>]+href\s*=\s*["']https?:/i.test(html)) {
    throw new Error('EXTERNAL_CDN_TAG_FORBIDDEN_BY_CSP');
  }
  if (!html.includes('http-equiv="Content-Security-Policy"')) {
    throw new Error('MISSING_CSP_META_TAG');
  }

  await fs.writeFile(OUT_HTML, html, 'utf8');
  console.log(`Built ${OUT_HTML} (${Math.round(Buffer.byteLength(html, 'utf8') / 1024)} KB)`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
