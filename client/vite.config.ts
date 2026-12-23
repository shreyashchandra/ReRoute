import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In production the server serves client/dist. In dev (npm run dev:client), Vite proxies API calls to the server on :3000.
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000', '/health': 'http://localhost:3000' },
  },
});
