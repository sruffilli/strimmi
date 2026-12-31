import * as esbuild from 'esbuild';
import { cpSync, readFileSync, writeFileSync, readdirSync, rmSync, mkdirSync } from 'fs';
import { writeThirdPartyNotices } from './scripts/third-party-notices.mjs';
import { scaleFontSizes } from './scripts/css-transforms.mjs';

const isPreview = process.argv.includes('--preview');
// Read version from package.json (single source of truth)
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;

// Sync version to appinfo.json
const appinfo = JSON.parse(readFileSync('appinfo.json', 'utf8'));
if (appinfo.version !== version) {
  appinfo.version = version;
  writeFileSync('appinfo.json', JSON.stringify(appinfo, null, 2) + '\n');
}

function transformStylesheets(outDir) {
  for (const file of readdirSync(outDir)) {
    if (!file.endsWith('.css')) continue;
    const path = `${outDir}/${file}`;
    writeFileSync(path, scaleFontSizes(readFileSync(path, 'utf8')));
  }
}

// Copy static assets to dist. The source HTML is the production/webOS version;
// preview builds swap only the platform library at build time.
mkdirSync('dist', { recursive: true });
const indexHtml = readFileSync('index.html', 'utf8');
const previewLibsMarker = '<!-- preview-libs -->';
const outputIndexHtml = indexHtml.replace(
  previewLibsMarker,
  isPreview ? '<script src="js/preview-libs.js"></script>' : '',
);
if (outputIndexHtml === indexHtml) {
  throw new Error('Build could not find the preview library marker in index.html.');
}
writeFileSync('dist/index.html', outputIndexHtml);
cpSync('appinfo.json', 'dist/appinfo.json');
rmSync('dist/resources', { recursive: true, force: true });
cpSync('resources', 'dist/resources', { recursive: true });
cpSync('css', 'dist/css', { recursive: true });
transformStylesheets('dist/css');
cpSync('assets/icon80.png', 'dist/icon.png');
cpSync('assets/icon130.png', 'dist/largeIcon.png');
cpSync('assets/group-icons', 'dist/assets/group-icons', { recursive: true });
cpSync('assets/icons', 'dist/assets/icons', { recursive: true });

// Main app bundle — playback libraries remain separate. Shaka is shipped as a
// lazy TV bundle for Widevine and is also used by the desktop preview.
const serviceId = JSON.parse(readFileSync('bundled-service/src/services.json', 'utf8')).id;
const define = {
  '__APP_VERSION__': JSON.stringify(version),
  '__APP_ID__': JSON.stringify(appinfo.id),
  '__SERVICE_ID__': JSON.stringify(serviceId),
  '__ENABLE_PSEUDO_LOCALE__': JSON.stringify(isPreview),
};
// Target Chromium 108 — the engine floor on webOS 24+.
const TARGET = ['chrome108'];

// Shared config for the main app bundle (src/app.ts).
const appBuild = {
  entryPoints: ['src/app.ts'],
  bundle: true,
  outfile: 'dist/js/app.js',
  format: 'iife',
  target: TARGET,
  external: ['hls.js', 'mpegts.js', 'shaka-player'],
  define,
};
const workerBuild = {
  entryPoints: ['src/workers/app-worker.ts'],
  bundle: true,
  outfile: 'dist/js/app-worker.js',
  format: 'iife',
  target: TARGET,
  define,
};
const shippedBuilds = [
  { name: 'app', config: appBuild },
  { name: 'worker', config: workerBuild },
];

// Shipped bundles (minified, both go into the IPK).
const bundled = await Promise.all(shippedBuilds.map(({ config }) =>
  esbuild.build({ ...config, minify: true, metafile: true })));

const shakaBundle = readFileSync('node_modules/shaka-player/dist/shaka-player.dash.js', 'utf8');
writeFileSync('dist/js/shaka-player.dash.js', shakaBundle);

// Desktop-only HLS and MPEG-TS libraries. Shaka stays in its separate lazy
// bundle on both desktop and webOS.
if (isPreview) {
  await esbuild.build({
    entryPoints: ['src/preview-libs.ts'],
    bundle: true,
    outfile: 'dist/js/preview-libs.js',
    format: 'iife',
    target: TARGET,
    minify: true,
  });
} else {
  rmSync('dist/js/preview-libs.js', { force: true });
}

writeThirdPartyNotices({
  outDir: 'dist',
  metafiles: bundled.map(({ metafile }) => metafile),
});

console.log('Build complete.');
