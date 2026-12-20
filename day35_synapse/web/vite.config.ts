import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const publicFiles = ['/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];
const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
export default defineConfig({
  plugins: [react(), {
    name: 'day35-synapse-sw', apply: 'build',
    generateBundle(_, bundle) {
      const template = readFileSync(file('./sw.js'), 'utf8');
      const hash = createHash('sha256').update(template);
      for (const [name, asset] of Object.entries(bundle).sort(([a],[b]) => a.localeCompare(b))) {
        hash.update(name).update(asset.type === 'asset' ? asset.source : asset.code);
      }
      for (const path of publicFiles) hash.update(readFileSync(file(`./public${path}`)));
      // Offline dialog uses the static shell. Never pre-download Three.js or the lazy scene on install.
      const shell = new Set<string>();
      function include(name: string) {
        const output = bundle[name];
        if (!output || shell.has(name)) return;
        shell.add(name);
        if (output.type !== 'chunk') return;
        for (const dependency of output.imports) include(dependency);
        for (const css of output.viteMetadata?.importedCss ?? []) include(css);
        for (const asset of output.viteMetadata?.importedAssets ?? []) include(asset);
      }
      for (const output of Object.values(bundle)) if (output.type === 'chunk' && output.isEntry) include(output.fileName);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: template
        .replace('__CACHE_VERSION__', hash.digest('hex').slice(0, 20))
        .replace('/*__PRECACHE__*/[]', JSON.stringify(['/index.html', ...publicFiles, ...[...shell].sort().map(x => `/${x}`)]))
      });
    },
  }],
  server: { host: 'localhost', port: 5135, strictPort: true, fs: { allow: [file('.'), file('../contract/generated/ts/')] }, proxy: { '/api': 'http://127.0.0.1:18535' } },
  preview: { host: 'localhost', port: 4135, strictPort: true, proxy: { '/api': 'http://127.0.0.1:18535' } },
});
