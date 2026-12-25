import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/** Writes sw.js with the list of built files, versioned by their content. */
function serviceWorker() {
  return {
    name: 'service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const publicFiles = fs.readdirSync('public').map((f) => `/${f}`);
      const files = ['/', ...publicFiles, ...Object.keys(bundle).filter((f) => f !== 'index.html' && !f.endsWith('.woff')).map((f) => `/${f}`)];
      const hash = createHash('sha256').update(files.join());
      for (const f of ['index.html', 'src/sw.js', ...publicFiles.map((p) => `public${p}`)]) hash.update(fs.readFileSync(f));
      const source = fs.readFileSync('src/sw.js', 'utf8').replace('= __FILES__', `= ${JSON.stringify(files)}`).replace('krikbuzz-__VERSION__', `krikbuzz-${hash.digest('hex').slice(0, 12)}`);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// In development the API and WebSocket run on :8080; Vite proxies them so the site uses one origin.
const api = process.env.API_URL || 'http://localhost:8080';
export default defineConfig({
  plugins: [react(), serviceWorker()],
  server: { port: 5173, proxy: { '/api': api, '/ws': { target: api, ws: true } } },
  test: { environment: 'jsdom', setupFiles: './tests/setup.js', include: ['tests/**/*.test.{js,jsx}'] },
});
