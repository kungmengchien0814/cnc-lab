import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 把 src/ 打包成根目錄的一個 index.html：雙擊就能開，GitHub Pages 也直接用這個檔。
export default defineConfig({
  root: 'src',
  base: './',
  publicDir: false,
  plugins: [viteSingleFile()],
  build: { outDir: '..', emptyOutDir: false, chunkSizeWarningLimit: 2000 },
});
