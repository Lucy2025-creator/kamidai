import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'));

export default defineConfig({
  plugins: [react()],
  base: './',
  // 构建期注入：版本号 + 构建时间戳（应用内据此判断 GitHub 最新 Release 是否比当前安装更新）
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TS__: JSON.stringify(Date.now()),
  },
  server: { host: '127.0.0.1', port: 5178, strictPort: true, watch: { ignored: ['**/.edge-profile/**', '**/.tmp/**', '**/*.tmp', '**/*.tmpdir/**', '**/training/**', '**/dist/**', '**/scripts/**', '**/public/ai/**'] } },
  preview: { host: '127.0.0.1', port: 5178, strictPort: true },
  build: { chunkSizeWarningLimit: 4000, target: 'es2022' },
});