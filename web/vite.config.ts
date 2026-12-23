import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The UI is served by the API server in production (web/dist). In dev, Vite proxies API calls to it.
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000', '/health': 'http://localhost:3000' },
  },
});
