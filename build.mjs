// Builds the site in place: app.js, app.css and dict2.js next to index.html.
// index.html already points at those three names, so a rebuild needs no edits.
import { build } from 'esbuild';
import { readFileSync, appendFileSync } from 'node:fs';

const common = {
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['es2019'],
    charset: 'utf8',
    logLevel: 'error',
};

// The app: no dictionary, so the first paint stays small.
await build({
    ...common,
    entryPoints: ['src/main.tsx'],
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: { '@instinct/files': './src/shim.tsx' },
    outfile: 'app.js',
});

// The guess dictionary, loaded by the app after the first paint.
// The page loads the dictionary from dict2.js (see index.html), so the build
// writes that exact name: a rebuild is enough, with no renaming step.
await build({ ...common, entryPoints: ['src/pack.ts'], outfile: 'dict2.js' });

appendFileSync('app.css', readFileSync('src/help-bg.css', 'utf8'));

console.log(
    'app.js', readFileSync('app.js', 'utf8').length,
    'app.css', readFileSync('app.css', 'utf8').length,
    'dict2.js', readFileSync('dict2.js', 'utf8').length,
);
