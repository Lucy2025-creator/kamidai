// 构建原生 APK 使用的 Rhino ES5 引擎包：esbuild 打包 → TypeScript 转 ES5 → android/assets/kmr-bundle-es5.js
import esbuild from 'esbuild';
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out1 = path.join(ROOT, '.tmp/kmr-bundle.js');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/v5/native-entry.js')],
  bundle: true, format: 'iife', target: 'es2016', platform: 'neutral', mainFields: ['module', 'main'],
  outfile: out1, logLevel: 'warning', charset: 'utf8',
});
const src = fs.readFileSync(out1, 'utf8');
const t0 = Date.now();
const out = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES5, allowJs: true, removeComments: true, downlevelIteration: true }, fileName: 'bundle.js', reportDiagnostics: false });
const es5 = '(function(){\n' + out.outputText + '\n}).call(this);\n';
const dstDir = path.join(ROOT, 'android/assets');
fs.mkdirSync(dstDir, { recursive: true });
const dst = path.join(dstDir, 'kmr-bundle-es5.js');
fs.writeFileSync(dst, es5, 'utf8');
console.log('native bundle bytes', (es5.length / 1048576).toFixed(2) + 'MB', 'ms', Date.now() - t0, '→', dst);