// Regression check for the 1.5 refresh: key screens, fonts, deck builder/viewer, replay page, ladder custom-deck setup.
import { connectCDP } from './cdp-client.mjs';
const c = await connectCDP(9223);
await c.viewport(1680, 960, 1);
await c.send('Network.setCacheDisabled', { cacheDisabled: true });
await c.goto('http://127.0.0.1:5178/', 3200);
await c.wait(300);
console.log('home', JSON.stringify(await c.eval(`({cta:document.querySelector('.home2-cta.primary')?.innerText.split('\\n').slice(0,2).join(' / '), menu:document.querySelectorAll('.home2-shortcut').length, guide:!!document.querySelector('.guide-modal .modal-panel'), art:document.querySelector('.home2-art img')?.getAttribute('src'), artSize:[document.querySelector('.home2-art img')?.naturalWidth || 0, document.querySelector('.home2-art img')?.naturalHeight || 0]})`)));
console.log('fonts', JSON.stringify(await c.eval(`({body:getComputedStyle(document.body).fontFamily, title:getComputedStyle(document.querySelector('.home2-hero-line h2')).fontFamily, btn:getComputedStyle(document.querySelector('.home2-cta.primary')).fontFamily, nav:getComputedStyle(document.querySelector('.nav-link')).fontFamily})`)));
await c.eval(`document.querySelector('.modal-close')?.click()`); await c.wait(250);
const titles = [];
for (const name of ['卡包', '图鉴', '成就', 'AI 实验室', '复盘', '天梯', '竞技场']) {
  await c.clickText(name, '.nav-link'); await c.wait(900);
  const t = await c.eval(`document.querySelector('.section-title')?.innerText || ''`);
  titles.push(name + ':' + t);
}
console.log('screens', titles.join(' ; '));
// ladder setup + custom deck builder/viewer
await c.clickText('天梯', '.nav-link'); await c.wait(900);
await c.clickText('开始天梯对决', '.btn'); await c.wait(700);
console.log('setup', JSON.stringify(await c.eval(`({open:!!document.querySelector('.ladder-setup-modal .modal-panel'), heroes:document.querySelectorAll('.setup-hero').length, archs:document.querySelectorAll('.setup-arch').length, custom:!!document.querySelector('.setup-arch.custom'), previewRows:document.querySelectorAll('.setup-deck-preview .crow').length, summary:!!document.querySelector('.setup-deck-summary .deck-summary')})`)));
await c.eval(`[...document.querySelectorAll('.modal-panel .btn')].find(b=>b.innerText.includes('查看完整牌组'))?.click()`); await c.wait(650);
console.log('viewer', JSON.stringify(await c.eval(`({open:!!document.querySelector('.deck-viewer-modal .modal-panel'), cards:document.querySelectorAll('.deck-viewer-modal .kui-tile .card').length, desc:document.querySelector('.deck-viewer-modal .card-text-inner')?.innerText.slice(0,40)})`)));
await c.eval(`document.querySelector('.deck-viewer-modal .modal-close')?.click()`); await c.wait(250);
await c.eval(`[...document.querySelectorAll('.modal-panel .btn')].find(b=>b.innerText.includes('自定义牌组') || b.innerText.includes('新建自定义'))?.click()`); await c.wait(800);
console.log('builder', JSON.stringify(await c.eval(`({open:!!document.querySelector('.deck-builder-modal .modal-panel'), cards:document.querySelectorAll('.deck-builder-modal .kui-tile .card').length, actions:[...document.querySelectorAll('.deck-builder-modal .ui-modal-actions .btn')].map(e=>e.innerText)})`)));
await c.eval(`document.querySelector('.deck-builder-modal .modal-close')?.click()`); await c.wait(250);
await c.eval(`document.querySelector('.ladder-setup-modal .modal-close')?.click()`); await c.wait(250);
// campaign map route proof (navigate to 远征)
await c.clickText('远征', '.nav-link'); await c.wait(1000);
console.log('campaign', JSON.stringify(await c.eval(`({map:!!document.querySelector('.map-screen'), select:!!document.querySelector('.hs-screen'), proof:document.querySelector('.route-proof')?.innerText.replace(/\\n/g,' | ') || null, deck:document.querySelector('.deck-side em')?.innerText || null})`)));
console.log('models', JSON.stringify(await c.eval(`({canvases:document.querySelectorAll('canvas').length})`)));
console.log('ERRORS', JSON.stringify(c.errors.slice(0, 6)));
console.log('errLogs', JSON.stringify(c.logs.filter((l) => l.includes('error') || l.includes('kaykit')).slice(0, 5)));
await c.screenshot('.tmp/final_regression.jpg', 85);
c.close();
