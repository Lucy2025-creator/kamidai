// v7.5 fast pipeline 静态与产物自检（不干扰在途管线）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
const read = (p) => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch { return ''; } };
const src = read('third_party/SoloStone/sim/HsSim/HiddenV74Policy.cs');
ok(src.length > 1000, 'HiddenV74Policy.cs 存在');
ok(/Math\.Exp\(/.test(src) && /NextDouble\(\)/.test(src), '策略为 softmax 概率分布采样（非随机/贪心）');
ok(/Math\.Log/.test(src) && /_entropySum/.test(src) && /_kl \* \(_w\[k\] - _ref\[k\]\)/.test(src), '含熵正则与 KL 锚定');
ok(/_lr \* grad/.test(src), '含在线策略梯度权重更新');
ok(!/opp\.HandZone|opp\.DeckZone|OnHandZone|OnDeckZone/.test(src), '隐藏信息 0 泄漏：不读对手手牌/牌库');
ok(!/SecretZone/.test(src), '隐藏信息 0 泄漏：不读对手奥秘');
let w = null; try { w = JSON.parse(read('training/v74/live-policy/fast/weights.json')); } catch { }
ok(!!w && Array.isArray(w.w) && w.w.length === 18, 'fast 权重存在且 18 维');
ok(!!w && w.updates > 0, '权重 updates > 0（真实学习发生）');
let l = null; try { l = JSON.parse(read('training/v71/solo/ledger.json')); } catch { }
ok(!!l && l.pipeline === 'v74-fast-native', 'ledger 已切 v74-fast-native');
ok(!!l && l.checkpoint && Number.isFinite(l.checkpoint.nextSeed), 'nextSeed 连续存在');
ok(!!l && l.totalGames >= 66207370, '累计总对局连续（>=66,207,370）');
ok(!!l && Number.isFinite(l.failures), 'failures 数值已记账（含历史累计；会话失败数见 summary.json）');
let s = null; try { s = JSON.parse(read('training/v71/solo/status.json')); } catch { }
ok(!!s && s.fastPolicy && s.fastPolicy.games > 0, 'status 已写入 fastPolicy（monitor 可读）');
let c = null; try { c = JSON.parse(read('training/v74/live-policy/fast/curve-fast.json')); } catch { }
ok(!!c && Array.isArray(c.curve) && c.curve.length > 0, 'fast 曲线已落盘');
ok(!!c && c.curve.every((x) => Number.isFinite(x.gpsWave) && x.entropy >= 0), '曲线含 gps/熵真实字段');
console.log(`===== v75-fast-test: ${pass} passed, ${fail} failed =====`);
process.exit(fail ? 1 : 0);