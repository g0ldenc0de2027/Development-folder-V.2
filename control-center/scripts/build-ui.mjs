import esbuild from 'esbuild';
import { buildSkillsRules, readCatalogFrom } from './skills-rules.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const OUT_HTML = path.join(DIST_DIR, 'app.html');
const OUT_TOKEN_WATCH_HTML = path.join(DIST_DIR, 'token-watch.html');

async function build() {
  await fs.mkdir(DIST_DIR, { recursive: true });

  const catalogRoot = process.env.DF_CC_BUILD_CATALOG_ROOT;
  const catalog = await buildSkillsRules(catalogRoot ? readCatalogFrom(catalogRoot) : undefined);
  const bundled = await esbuild.build({
    entryPoints: [path.join(ROOT_DIR, 'src', 'ui', 'app.mjs')],
    bundle: true,
    define: { DF_SKILLS_RULES: JSON.stringify(catalog) },
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    charset: 'utf8',
    minify: true,
    legalComments: 'none',
    treeShaking: true,
    plugins: [
      {
        name: 'tree-shake-zod-locales',
        setup(b) {
          b.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, (args) => ({
            contents: "export { default as en } from './en.js';\nexport { default as ru } from './ru.js';\n",
            loader: 'js',
            resolveDir: path.dirname(args.path),
          }));
        },
      },
      {
        name: 'tree-shake-mcp-client',
        setup(b) {
          b.onLoad({ filter: /[\\/]@modelcontextprotocol[\\/]client[\\/]dist[\\/]index\.mjs$/ }, async (args) => {
            const raw = await fs.readFile(args.path, 'utf8');
            const m = raw.match(/import\s*\{[^}]*\b([A-Za-z0-9_$]+)\s+as\s+Protocol\b[^}]*\}\s*from\s*["'](\.[^"']+)["']/);
            if (!m) return null;
            return { contents: `export { ${m[1]} as Protocol } from ${JSON.stringify(m[2])};\n`, loader: 'js' };
          });
          b.onResolve({ filter: /.*/ }, async (args) => {
            if (args.pluginData?.mcpChecked) return null;
            const fromClient = args.path.includes('@modelcontextprotocol/client')
              || args.importer.includes('@modelcontextprotocol\\client')
              || args.importer.includes('@modelcontextprotocol/client');
            if (!fromClient) return null;
            const r = await b.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: { mcpChecked: true } });
            if (r.errors.length) return r;
            return r.path.includes('@modelcontextprotocol') ? { path: r.path, sideEffects: false } : r;
          });
        },
      },
      {
        name: 'compact-ui-html-templates',
      setup(b) {
        b.onLoad({ filter: /[\\/]src[\\/]ui[\\/].*\.mjs$/ }, async (args) => {
          const raw = await fs.readFile(args.path, 'utf8');
          const contents = raw
            .replace(/(?<!=)>[ \t]*\r?\n[ \t]+(?=<\/?[a-zA-Z]|\$\{)/g, '>')
            .replace(/\}[ \t]*\r?\n[ \t]+(?=<\/?[a-zA-Z]|\$\{)/g, '}')
            .replace(/`[ \t]*\r?\n[ \t]+(?=<\/?[a-zA-Z])/g, '`')
            .replace(/(?<!=)>[ \t]*\r?\n[ \t]+(?=`)/g, '>')
            .replace(/(?<!=)>[ \t]{2,}(?=<\/?[a-zA-Z])/g, '>');
          return { contents, loader: 'js' };
        });
      },
    }],
  });

  const jsCode = bundled.outputFiles[0].text;
  const dsCssPath = path.join(ROOT_DIR, 'design-system', 'dist', 'df-tokens.css');
  let dsCss = '';
  try {
    dsCss = await fs.readFile(dsCssPath, 'utf8');
  } catch {
    throw new Error('DESIGN_SYSTEM_TOKENS_CSS_MISSING_RUN_DS_GENERATE');
  }
  const dsCssMin = (await esbuild.transform(dsCss, { loader: 'css', minify: true })).code;
  if (Buffer.byteLength(dsCssMin, 'utf8') > 22 * 1024) {
    throw new Error('DESIGN_SYSTEM_TOKENS_CSS_EXCEEDS_22KIB');
  }
  const stylesCss = await fs.readFile(path.join(ROOT_DIR, 'src', 'ui', 'styles.css'), 'utf8');
  const cssTransformed = await esbuild.transform(`${dsCss}\n${stylesCss}`, {
    loader: 'css',
    minify: true,
    legalComments: 'none',
  });
  const cssCode = cssTransformed.code;
  const templateRaw = await fs.readFile(path.join(ROOT_DIR, 'src', 'ui', 'template.html'), 'utf8');
  const template = templateRaw.replace(/>\s+</g, '><').trim();

  const escapedJs = jsCode.replace(/<\/script/gi, '<\\/script').replace(/\r\n/g, '\n');
  const jsSha256 = crypto.createHash('sha256').update(escapedJs, 'utf8').digest('base64');
  const html = template
    .replace('__INLINE_JS_SHA256__', () => jsSha256)
    .replace('/*__INLINE_CSS__*/', () => cssCode)
    .replace('/*__INLINE_JS__*/', () => escapedJs)
    .replace(/\r\n/g, '\n');

  if (Buffer.byteLength(html, 'utf8') > 2 * 1024 * 1024) {
    throw new Error('BUNDLE_TOO_LARGE_EXCEEDS_2MIB');
  }
  if (/<script[^>]+src\s*=|<link[^>]+href\s*=\s*["']https?:/i.test(html)) {
    throw new Error('EXTERNAL_CDN_TAG_FORBIDDEN_BY_CSP');
  }
  if (!html.includes('http-equiv="Content-Security-Policy"')) {
    throw new Error('MISSING_CSP_META_TAG');
  }
  if (html.includes('__INLINE_JS_SHA256__') || /script-src[^;]*'unsafe-inline'/i.test(html) || !html.includes(`'sha256-${jsSha256}'`)) {
    throw new Error('INVALID_CSP_SCRIPT_HASH');
  }

  await fs.writeFile(OUT_HTML, html, 'utf8');
  console.log(`Built ${OUT_HTML} (${Math.round(Buffer.byteLength(html, 'utf8') / 1024)} KB)`);

  const twBundled = await esbuild.build({
    entryPoints: [path.join(ROOT_DIR, 'src', 'ui', 'token-watch-app.mjs')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    charset: 'utf8',
    minify: true,
    legalComments: 'none',
    treeShaking: true,
    plugins: [
      {
        name: 'tree-shake-tw-zod-locales',
        setup(b) {
          b.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, (args) => ({
            contents: "export { default as en } from './en.js';\nexport { default as ru } from './ru.js';\n",
            loader: 'js',
            resolveDir: path.dirname(args.path),
          }));
        },
      },
      {
        name: 'tree-shake-tw-mcp-client',
        setup(b) {
          b.onLoad({ filter: /[\\/]@modelcontextprotocol[\\/]client[\\/]dist[\\/]index\.mjs$/ }, async (args) => {
            const raw = await fs.readFile(args.path, 'utf8');
            const m = raw.match(/import\s*\{[^}]*\b([A-Za-z0-9_$]+)\s+as\s+Protocol\b[^}]*\}\s*from\s*["'](\.[^"']+)["']/);
            if (!m) return null;
            return { contents: `export { ${m[1]} as Protocol } from ${JSON.stringify(m[2])};\n`, loader: 'js' };
          });
        },
      },
    ],
  });
  const twJs = twBundled.outputFiles[0].text;
  const twCssRaw = await fs.readFile(path.join(ROOT_DIR, 'src', 'ui', 'token-watch.css'), 'utf8');
  const twCss = (await esbuild.transform(`${dsCss}\n${twCssRaw}`, {
    loader: 'css',
    minify: true,
    legalComments: 'none',
  })).code;
  const twTplRaw = await fs.readFile(path.join(ROOT_DIR, 'src', 'ui', 'token-watch-template.html'), 'utf8');
  const twTpl = twTplRaw.replace(/>\s+</g, '><').trim();
  const escapedTwJs = twJs.replace(/<\/script/gi, '<\\/script').replace(/\r\n/g, '\n');
  const twJsSha256 = crypto.createHash('sha256').update(escapedTwJs, 'utf8').digest('base64');
  const twHtml = twTpl
    .replace('__INLINE_JS_SHA256__', () => twJsSha256)
    .replace('/*__INLINE_CSS__*/', () => twCss)
    .replace('/*__INLINE_JS__*/', () => escapedTwJs)
    .replace(/\r\n/g, '\n');

  if (Buffer.byteLength(twHtml, 'utf8') > 512 * 1024) {
    throw new Error('TOKEN_WATCH_BUNDLE_EXCEEDS_512KIB');
  }
  if (/<script[^>]+src\s*=|<link[^>]+href\s*=\s*["']https?:/i.test(twHtml)) {
    throw new Error('TOKEN_WATCH_EXTERNAL_CDN_FORBIDDEN_BY_CSP');
  }
  if (!twHtml.includes('http-equiv="Content-Security-Policy"')) {
    throw new Error('TOKEN_WATCH_MISSING_CSP_META_TAG');
  }
  if (twHtml.includes('__INLINE_JS_SHA256__') || /script-src[^;]*'unsafe-inline'/i.test(twHtml) || !twHtml.includes(`'sha256-${twJsSha256}'`)) {
    throw new Error('TOKEN_WATCH_INVALID_CSP_SCRIPT_HASH');
  }
  await fs.writeFile(OUT_TOKEN_WATCH_HTML, twHtml, 'utf8');
  console.log(`Built ${OUT_TOKEN_WATCH_HTML} (${Math.round(Buffer.byteLength(twHtml, 'utf8') / 1024)} KB)`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
