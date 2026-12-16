// build.mjs — bundles the game (source/src/*.js + source/lib/) into ../game.js, a plain script
// that index.html loads with <script src>. A plain script works when you open
// index.html straight from disk, as well as from GitHub Pages or any web server.
// Only needed if you change the code in src/:   npm i esbuild   then   node build.mjs   (run inside this source folder)
import * as esbuild from 'esbuild';
import fs from 'fs';
const lib = p => new URL('./lib/' + p, import.meta.url).pathname;
const alias = {
  name: 'alias',
  setup(b) {
    b.onResolve({ filter: /^three$/ }, () => ({ path: lib('three/build/three.module.js') }));
    b.onResolve({ filter: /^three\/addons\// }, a => ({ path: lib('three/addons/' + a.path.slice('three/addons/'.length)) }));
    b.onResolve({ filter: /^jolt-physics$/ }, () => ({ path: lib('jolt-physics.wasm-compat.js') }));
  },
};
const out = await esbuild.build({
  stdin: { contents: "import './src/main.js';", resolveDir: new URL('.', import.meta.url).pathname },
  bundle: true, format: 'esm', write: false, minify: true, target: 'es2022', external: ['node:*'], plugins: [alias], legalComments: 'none',
  define: { 'import.meta.url': 'location.href' }, logLevel: 'warning',
});
let code = out.outputFiles[0].text;
if (/^\s*(import|export)\s/m.test(code.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, ''))) throw new Error('bundle still has import/export statements');
// The physics engine starts asynchronously (top-level await), so the whole game runs inside an async function.
code = '/* Port Meridian — built from src/ by build.mjs. Three.js and JoltPhysics.js are MIT licensed (see lib/). */\n' +
  '(async () => {\n' + code + '\n})().catch(e => { console.error(e); dispatchEvent(new ErrorEvent("error", { error: e, message: e && e.message || String(e) })); });\n';
fs.writeFileSync(new URL('../game.js', import.meta.url), code);
console.log('game.js', (code.length / 1e6).toFixed(2), 'MB');
