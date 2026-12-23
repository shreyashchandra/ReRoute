import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// A standalone static app. It talks to the server at VITE_API_URL (see .env.example).
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 5173 },
  preview: { port: 5173 },
});
