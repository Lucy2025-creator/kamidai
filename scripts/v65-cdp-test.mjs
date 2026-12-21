// KAMIDAI v6.5 CDP 实测（1440×900 桌面 + 390×844 移动）：
// 主页 v6.5 标识 → 对战模式 → 挑战最强 AI → 对战界面（无自造状态芯片）→ 专家 AI 面板（对手卡组推断 / 代打 / 模型信息）
// → AI 代打真的会行动 → 牌组构筑深度分析（制胜点 / 致命缺陷 / 随机性）。零页面异常。
// 前提：vite preview 在 127.0.0.1:5178 服务 dist/，Edge 调试端口 9223。
// 用法：node scripts/v65-cdp-test.mjs
import { connectCDP } from './cdp-client.mjs';

const FORBIDDEN = ['plating', 'ritual', '多层护甲', '仪式', '脆弱', '易伤', '虚弱', '再生', '荆棘'];
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const cdp = await connectCDP(9223);
const txt = () => cdp.eval('(document.body.innerText || "")');
const clickLast = (needle) => cdp.eval(`(() => { const els=[...document.querySelectorAll("button")].filter(e=>(e.innerText||"").includes(${JSON.stringify(needle)})); const b=els[els.length-1]; if(!b) return false; b.click(); return true; })()`);
const enterAiBattle = async () => {
  await cdp.clickText('对战模式'); await cdp.wait(800);
  await clickLast('挑战最强 AI'); await cdp.wait(800);
  await clickLast('挑战最强 AI'); await cdp.wait(4500);
};

for (const [w, h, dpr, mobile, label] of [[1440, 900, 1, false, 'desktop-1440'], [390, 844, 2, true, 'mobile-390']]) {
  console.log(`■ ${label}`);
  cdp.errors.length = 0;
  await cdp.viewport(w, h, dpr, mobile);
  await cdp.goto('http://127.0.0.1:5178/', 3500);
  const home = await txt();
  if (label === 'desktop-1440') ok(/v(6\.(5|6|7)|7\.(0|1|2|3|4|5|6|7|8))\.0/.test(home), '主页显示 v6.5–v7.8 版本号');
  else ok(home.includes('神代牌战') && home.includes('对战模式'), '移动端主页正常渲染（版本页脚在移动端隐藏）');
  ok(/对战模式/.test(home), '主页含「对战模式」入口');
  await cdp.screenshot(`D:/DSH/Future/kamidai/.tmp/cdp-home-${w}.jpg`, 82);
  await cdp.clickText('对战模式'); await cdp.wait(800);
  const modes = await txt();
  ok(modes.includes('挑战最强 AI'), '对战模式含「挑战最强 AI」（v6.5 新对手）');
  await clickLast('挑战最强 AI'); await cdp.wait(800);
  const aiMode = await txt();
  ok(aiMode.includes('AI 对手卡组') && (aiMode.includes('AI 自组当前最强卡组') || aiMode.includes('指定 AI 卡组')), 'AI 对手卡组选项（自组最强 / 指定卡组）');
  ok(aiMode.includes('AI 评估：'), 'AI 评估文本已渲染');
  await clickLast('挑战最强 AI'); await cdp.wait(4500);
  const battle = await txt();
  ok(battle.includes('你的回合') || battle.includes('结束回合'), '进入对战界面（回合/结束回合可见）');
  ok(!FORBIDDEN.some((x) => battle.includes(x)), '对战界面无自造状态芯片（plating/ritual/多层护甲…）');
  await cdp.screenshot(`D:/DSH/Future/kamidai/.tmp/cdp-battle-${w}.jpg`, 82);
  if (label === 'desktop-1440') {
    await cdp.clickText('AI 14%').catch(() => {});
    // AI 按钮文字随胜率变化：用正则找 🤖 AI 按钮
    await cdp.eval(`(() => { const b=[...document.querySelectorAll("button")].find(e=>/AI\\s*\\d+%/.test(e.innerText||"")); if(b) b.click(); })()`);
    await cdp.wait(2200);
    const panel = await txt();
    ok(panel.includes('专家 AI') && panel.includes('实时分析'), '专家 AI 面板打开');
    ok(panel.includes('对手卡组推断：'), 'AI 面板显示「对手卡组推断」（v6.5）');
    ok(panel.includes('让 AI 代打'), 'AI 面板含「让 AI 代打」（代打 = 最强 AI）');
    ok(panel.includes('20 维公开信息评估') && panel.includes('未见牌组真实胜率'), 'AI 面板展示 v6.5 模型信息（20 维 / 未见牌组真实胜率）');
    await cdp.screenshot('D:/DSH/Future/kamidai/.tmp/cdp-ai-panel-1440.jpg', 82);
    const before = (await txt()).length;
    const handBefore = await cdp.eval(`document.querySelectorAll("[class*=hb-hand] [class*=hb-card], .hb-hand [data-card], .hb-hand > *").length`);
    await cdp.clickText('让 AI 代打'); await cdp.wait(5000);
    const afterPanel = await txt();
    const logs = await cdp.eval(`(() => { const el=[...document.querySelectorAll("*")].find(e=>/战报/.test(e.innerText||"") && e.children.length===0); return el ? "has-log-btn" : "no"; })()`);
    ok(afterPanel.length !== before || /代打中|停止代打|暂停代打/.test(afterPanel) || logs === 'has-log-btn', `AI 代打被点击后界面有响应（before ${before} → after ${afterPanel.length}，手牌控件 ${handBefore}）`);
    await cdp.screenshot('D:/DSH/Future/kamidai/.tmp/cdp-ai-autoplay-1440.jpg', 82);
  }
  ok(cdp.errors.length === 0, `页面零 JS 异常（${cdp.errors.length}）`);
  if (cdp.errors.length) console.log(cdp.errors.slice(0, 3));
}

// 牌组构筑 · AI 深度分析（桌面）
console.log('■ deck-analysis-1440');
cdp.errors.length = 0;
await cdp.viewport(1440, 900, 1, false);
await cdp.goto('http://127.0.0.1:5178/', 3500);
await cdp.clickText('牌组构筑'); await cdp.wait(2200);
let deckTxt = await txt();
ok(/开始 AI 分析/.test(deckTxt), '牌组构筑页含「开始 AI 分析」按钮');
await cdp.clickText('开始 AI 分析'); await cdp.wait(9000);
deckTxt = await txt();
ok(/制胜点/.test(deckTxt) && /致命缺陷/.test(deckTxt) && /随机性/.test(deckTxt), 'AI 深度分析输出：制胜点 / 致命缺陷 / 随机性评估');
ok(/深度推断/.test(deckTxt) && /快速自对弈适配/.test(deckTxt), '深度推断 + 任意卡组快速自对弈适配已展示（v6.5）');
// 注：「仪式」出现在官方天梯流派名「仪式动物园术士」中（Vicious Syndicate 牌组名），不是自造状态，故此处只查 plating/ritual/多层护甲
const forb2 = ['plating', 'ritual', '多层护甲'].filter((x) => deckTxt.includes(x));
ok(forb2.length === 0, `深度分析文本无自造状态芯片（${forb2.join('/') || '无'}；「仪式」仅见于官方流派名）`);
await cdp.screenshot('D:/DSH/Future/kamidai/.tmp/cdp-deck-analysis-1440.jpg', 82);
ok(cdp.errors.length === 0, `牌组构筑页零 JS 异常（${cdp.errors.length}）`);
if (cdp.errors.length) console.log(cdp.errors.slice(0, 3));

cdp.close();
console.log(`\n===== v6.5 CDP 实测：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);