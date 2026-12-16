import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';

const publicFiles = ['/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];
const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
export default defineConfig({
  plugins: [react(), {
    name: 'second-brain-sw', apply: 'build',
    generateBundle(_, bundle) {
      const template = readFileSync(file('./sw.js'), 'utf8');
      const hash = createHash('sha256').update(template);
      for (const [name, asset] of Object.entries(bundle).sort(([a],[b]) => a.localeCompare(b))) {
        hash.update(name).update(asset.type === 'asset' ? asset.source : asset.code);
      }
      for (const path of publicFiles) hash.update(readFileSync(file(`./public${path}`)));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: template
        .replace('__CACHE_VERSION__', hash.digest('hex').slice(0, 20))
        .replace('/*__PRECACHE__*/[]', JSON.stringify(['/index.html', ...publicFiles, ...Object.keys(bundle).filter(x => x.startsWith('assets/')).map(x => `/${x}`)]))
      });
    },
  }],
  // Use localhost for day 32 and 127.0.0.1 for day 31: cookies ignore port numbers.
  server: { host: 'localhost', port: 5132, strictPort: true, fs: { allow: [searchForWorkspaceRoot(file('.')), file('../contract/generated/ts/')] }, proxy: { '/api': 'http://127.0.0.1:8032' } },
  preview: { host: 'localhost', port: 4132, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8032' } },
});
