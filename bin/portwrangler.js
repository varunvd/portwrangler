#!/usr/bin/env node
// Kept free of modern syntax so that an old Node.js prints a clear message instead of a syntax error.
var parts = process.versions.node.split('.');
var major = Number(parts[0]);
var minor = Number(parts[1]);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(
    'portwrangler needs Node.js 22.12 or newer, but this is ' +
      process.versions.node +
      '.\nInstall a current LTS from https://nodejs.org or with your version manager (for example "nvm install 22").',
  );
  process.exit(1);
}
import('../dist/main.js');
