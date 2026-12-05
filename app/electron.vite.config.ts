import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    define: { __CCS_ROOT__: JSON.stringify(resolve(__dirname, '..')) },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/main.ts'),
          sessionsWorker: resolve(__dirname, 'electron/services/sessionsWorker.ts'),
        },
      },
    },
  },
  preload: {
    build: { rollupOptions: { input: { index: resolve(__dirname, 'electron/preload.ts'), preview: resolve(__dirname, 'electron/preview-preload.ts') } } },
  },
  renderer: {
    root: resolve(__dirname, 'src'),
    plugins: [react()],
    build: { rollupOptions: { input: resolve(__dirname, 'src/index.html') } },
  },
});
