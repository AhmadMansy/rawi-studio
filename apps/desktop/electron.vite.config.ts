import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// @rawi/core and @rawi/cli are TypeScript source: bundle them into main instead of leaving them external.
// mcp-server.js is a second entry: the MCP server on stdio, run by MCP clients through this app's own
// binary with ELECTRON_RUN_AS_NODE=1 (so users need no separate Node.js install).
export default defineConfig({
  main: {
    build: {
      externalizeDeps: { exclude: ['@rawi/core', '@rawi/cli'] },
      rollupOptions: {
        input: { index: resolve('src/main/index.ts'), 'mcp-server': resolve('src/main/mcp-server.ts') },
      },
    },
  },
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: {
    root: resolve('src/renderer'),
    plugins: [react()],
    build: { rollupOptions: { input: resolve('src/renderer/index.html') } },
  },
});
