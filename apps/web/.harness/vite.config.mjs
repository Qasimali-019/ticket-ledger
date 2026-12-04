import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
const stub = (f) => fileURLToPath(new URL(`./stubs/${f}`, import.meta.url));
const MAP = [[/context\/AuthContext(\.jsx)?$/, 'AuthContext.jsx'], [/context\/WishlistContext(\.jsx)?$/, 'WishlistContext.jsx'], [/hooks\/useCartHolds(\.js)?$/, 'useCartHolds.js'], [/utils\/api(\.js)?$/, 'api.js']];
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), { name: 'stubs', enforce: 'pre', resolveId(src, importer) { if (importer?.includes('.harness')) return null; for (const [re, f] of MAP) if (re.test(src)) return stub(f); return null; } }],
  resolve: { alias: { '@venue-core': fileURLToPath(new URL('../../venue-core/src/index.js', import.meta.url)) } },
  build: { outDir: fileURLToPath(new URL('./dist', import.meta.url)), emptyOutDir: true, chunkSizeWarningLimit: 99999 },
  logLevel: 'error',
});
