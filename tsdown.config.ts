import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: {
    server: 'src/main/server.ts',
    migrate: 'src/main/scripts/migrate.ts',
    'bootstrap-admin': 'src/main/scripts/bootstrap-admin.ts',
  },

  outDir: 'dist',

  format: 'esm',
  platform: 'node',

  target: 'node22',

  fixedExtension: false,

  clean: true,
  sourcemap: true,
  minify: false,

  dts: false,

  deps: {
    neverBundle: true,
  },
});
