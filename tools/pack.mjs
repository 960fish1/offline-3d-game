import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const shell = await readFile(new URL('../src/shell.html', import.meta.url), 'utf8');
const license = await readFile(new URL('../node_modules/three/LICENSE', import.meta.url), 'utf8');
const bundle = await build({ entryPoints: ['src/game.js'], bundle: true, minify: true, write: false, format: 'iife', platform: 'browser', target: 'es2020', legalComments: 'none' });
const script = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
await writeFile('public/index.html', shell.replace('<!-- THREE_LICENSE -->', () => `<!--\n${license}-->`).replace('/* GAME_BUNDLE */', () => script));
