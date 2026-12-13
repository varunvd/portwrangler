import { defineConfig } from 'tsup';

// Everything (Ink, React, Commander) is bundled into dist so `npx portwrangler`
// installs a single package with zero runtime dependencies and starts fast.
export default defineConfig({
  entry: { cli: 'src/cli.ts' },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  bundle: true,
  noExternal: [/.*/],
  external: ['react-devtools-core'],
  splitting: true,
  sourcemap: false,
  clean: true,
  minify: false,
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __pwCreateRequire } from 'node:module';\nconst require = __pwCreateRequire(import.meta.url);",
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
