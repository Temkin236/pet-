import { defineConfig } from 'vite';

export default defineConfig({
  build: { outDir: '../dist', emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  // The API sees the app's own origin, so development needs no CORS exception.
  server: { port: 5173, proxy: { '/api': 'http://localhost:3000', '/oidc': 'http://localhost:3000' } },
});
