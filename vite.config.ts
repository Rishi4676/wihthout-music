import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

const versionMeta = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, './public/version.json'), 'utf8')
) as { versionCode?: number; versionName?: string };

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION_CODE__: JSON.stringify(Number(versionMeta.versionCode || 0)),
    __APP_VERSION_NAME__: JSON.stringify(String(versionMeta.versionName || '0.0.0')),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
  server: {
    port: 5173,
    host: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore'],
          motion: ['framer-motion', 'lucide-react'],
        },
      },
    },
  },
});
