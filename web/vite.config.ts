import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` in web/ proxies the API to a server started with `npm run dev` at the root.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: process.env.KIOSKHUB_API ?? 'http://127.0.0.1:18095', changeOrigin: false } },
    fs: { allow: ['..'] },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 800 },
});
