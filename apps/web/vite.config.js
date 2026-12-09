import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const webDir = fileURLToPath(new URL('.', import.meta.url));

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // VITE_API_URL=same-origin (production images): the app calls the API on whatever address served the page,
  // so one image works through the preview tunnel and on the final domain (nginx proxies /api and /socket.io)
  const sameOrigin = loadEnv(mode, webDir, 'VITE_').VITE_API_URL === 'same-origin';
  return {
  plugins: [react()],
  define: sameOrigin ? { 'import.meta.env.VITE_API_URL': 'window.location.origin' } : {},
  resolve: {
    alias: {
      // Venue geometry shared with the API (apps/venue-core), so previews and booking match the server
      '@venue-core': fileURLToPath(new URL('../venue-core/src/index.js', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: true,
  },
  };
});
