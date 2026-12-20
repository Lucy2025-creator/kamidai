// v7.7 JS 侧教师可行性探针：在 Node 无头 JS 引擎里跑 lookahead / uct-strong 对局，测量完成率与速度。
// 不改动 src/、不在跑 v3 / fast pipeline。仅 3 局/策略。
import { loadDeckPoolSync, getPolicy, playGame } from './v75-common.mjs';

const pool = loadDeckPoolSync().decks;
console.log(`[js-probe] decks=${pool.length}`);
const A = pool[0], B = pool[1] || pool[0];
for (const name of ['lookahead', 'uct-strong', 'score']) {
  const pol = getPolicy(name, { mctsPlayouts: 16 });
  const t0 = Date.now();
  const res = [];
  for (let i = 0; i < 3; i++) {
    const r = playGame(A, B, pol, pol, 9800001 + i);
    res.push(r);
  }
  const wall = Date.now() - t0;
  const fails = res.filter((r) => r.failure).length;
  console.log(`[js-probe] ${name} games=3 fails=${fails} wall=${wall}ms avg=${Math.round(wall / 3)}ms winner=${JSON.stringify(res.map((r) => r.winner))}`);
}
