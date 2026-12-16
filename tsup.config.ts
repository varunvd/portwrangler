import { defineConfig } from 'tsup';

// Everything (Ink, React, Commander) is bundled into dist so `npx portwrangler`
// installs a single package with zero runtime dependencies and starts fast.
export default defineConfig({
  entry: { main: 'src/cli.ts' },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  bundle: true,
  // Bundle every dependency except React DevTools, which Ink only loads when DEV=true and it is installed.
  noExternal: [/^(?!react-devtools-core$)/],
  external: ['react-devtools-core'],
  splitting: true,
  sourcemap: false,
  clean: true,
  minify: false,
  banner: {
    js: "import { createRequire as __pwCreateRequire } from 'node:module';\nconst require = __pwCreateRequire(import.meta.url);",
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
