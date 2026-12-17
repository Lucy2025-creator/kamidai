// @ts-nocheck
import React, { useEffect, useState } from 'react';
import { HomeScene } from '../ui/Scene3D.tsx';
import { Modal } from '../ui/Chrome.tsx';
import { sfx } from '../ui/audio.ts';
import { useGame, ALL_CARDS, getMetrics } from '../state/store.tsx';
import { HERO_LIST, HEROES, ACTS, TIERS } from '../game/content.js';
import { KEYWORDS as KW_INFO, CARD_COUNTS } from '../game/cards.js';
import { getRunMap, getCurrentNode } from '../game/campaign.js';
import { heroArtUrl } from '../ui/artAssets.ts';

const HERO_THEME_COLOR = { blade: '#e0505a', shrine: '#f08aa8', oni: '#ff7a3c', onmyo: '#7c6cff', shinobi: '#3ad6b3' };

export default function HomeScreen() {
  const g = useGame();
  const { profile, nav, mutate, selectTitle, pushToast } = g;
  const [heroId, setHeroId] = useState('shrine');
  const [artFailed, setArtFailed] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [titleOpen, setTitleOpen] = useState(false);
  const run = profile.campaign.run;
  const homeRunMap = run ? getRunMap(run) : null;
  const homeRunNode = run ? (run.phase === 'battle' && run.activeNode ? run.activeNode : getCurrentNode(run, homeRunMap)) : null;
  const homeRunRow = homeRunNode && homeRunNode.row >= 0 ? homeRunNode.row + 1 : 1;
  const homeRunRows = homeRunMap?.rows || 16;
  const arena = profile.arena || { active: false, phase: 'idle', wins: 0, losses: 0, deck: [] };
  const arenaSub = arena.active
    ? `${arena.phase === 'draft' ? `征召中 ${arena.deck?.length || 0} / 24 张` : `${arena.wins} 胜 ${arena.losses} 负`} · 继续竞技场征程`
    : '150 灵玉入场 · 12 胜封顶 / 3 败出局 · 征召或自选牌组';
  const hero = HEROES[heroId];
  const metrics = getMetrics(profile);
  const tier = TIERS[Math.min(7, Math.max(0, metrics.maxTier))] || TIERS[0];
  const heroArt = heroArtUrl(heroId);

  useEffect(() => {
    if (!profile.introSeen) { const t = setTimeout(() => setGuideOpen(true), 700); return () => clearTimeout(t); }
  }, []);
  const closeGuide = () => {
    setGuideOpen(false);
    if (!profile.introSeen) mutate((d) => { d.introSeen = true; }, { silent: true });
  };
  const startCampaign = () => { sfx('click'); if (run) nav('map'); else nav('select', { mode: 'campaign' }); };
  const shortcuts = [
    { id: 'packs', glyph: '祈', label: '卡包祈愿', sub: '低肝度轻松收集', action: () => nav('packs') },
    { id: 'collection', glyph: '鉴', label: '万象图鉴', sub: `${metrics.cardsOwned} / ${ALL_CARDS.length} 张已收录`, action: () => nav('collection') },
    { id: 'replays', glyph: '战', label: '战报复盘', sub: `${profile.replays?.length || 0} 场可回看`, action: () => nav('replays') },
    { id: 'achievements', glyph: '勋', label: '成就殿堂', sub: '目标 · 称号 · 灵玉', action: () => nav('achievements') },
    { id: 'ailab', glyph: '智', label: 'AI 实验室', sub: 'KamiNet · 训练与对战基准', action: () => nav('ailab') },
    { id: 'guide', glyph: '案', label: '玩法指南', sub: '规则 · 关键词 · 站位', action: () => setGuideOpen(true) },
  ];

  return (
    <div className="home-screen home2" style={{ ['--hero-color']: HERO_THEME_COLOR[heroId] }}>
      <HomeScene heroId={heroId} quality={profile.settings.quality} />
      <div className="home-shade home2-shade" />
      <div className="home2-float" aria-hidden="true">
        {Array.from({ length: 16 }).map((_, i) => (
          <i key={i} style={{ left: `${(i * 37 + 9) % 100}%`, animationDuration: `${12 + (i % 5) * 2.4}s`, animationDelay: `${-(i * 1.9)}s`, transform: `scale(${0.6 + (i % 4) * 0.28})`, opacity: 0.22 + (i % 4) * 0.1 }} />
        ))}
      </div>
      <div className="home2-content">
        <div className="home2-grid">
          <section className="home2-hero-panel" style={{ ['--hc']: hero.color, ['--hc2']: hero.color2 }}>
            <div className="home2-eyebrow">执一纸神代契约，召唤百鬼与式神</div>
            <div className="home2-hero-line"><h2>{hero.name}</h2><span>{hero.epithet}</span><em>{hero.playstyle}</em></div>
            <p className="home2-hero-desc">{hero.desc}</p>
            <div className="home2-genre">3D 卡牌肉鸽 · 三排站位自动战棋 · 1 能量起步</div>
            <div className="hero-switcher home2-hero-switch">
              {HERO_LIST.map((h) => (
                <button key={h.id} className={`hero-dot ${heroId === h.id ? 'on' : ''}`} style={{ ['--hc']: h.color, ['--hc2']: h.color2 }} onClick={() => { setHeroId(h.id); sfx('select'); }} title={`${h.name} · ${h.epithet}`}>
                  <span className="dot-ring"><i>{h.kanji}</i></span><em>{h.name}</em>
                </button>
              ))}
            </div>
            <div className="home2-stats">
              <button onClick={() => { sfx('click'); setTitleOpen(true); }}><span>旅人称号</span><b>{profile.title}</b></button>
              <div><span>最高段位</span><b>{tier.name}</b></div>
              <div><span>远征通关</span><b>{profile.campaign.clears} <i>次</i></b></div>
              <div><span>图鉴收集</span><b>{metrics.cardsOwned} <i>/ {ALL_CARDS.length}</i></b></div>
            </div>
          </section>

          <section className="home2-menu">
            <button className="home2-cta primary" onClick={startCampaign}>
              <span className="h2c-glyph">征</span>
              <span className="h2c-text"><b>{run ? '继续远征' : '开始远征'}</b>
                <em>{run ? `${ACTS[run.actIdx].name} · 第 ${homeRunRow}/${homeRunRows} 层 · 种子 ${run.seedText || run.seed || '—'}` : '选择角色 · 默认初始牌组 · 三章种子分支地图肉鸽远征'}</em>
                {run && run.routeProof && <i className="h2c-proof">{run.routeProof.verified ? '✓ 本章路线已校验存在通关路线' : run.routeProof.doomed ? '命定歧路 · AI 未找到通关路线（极低概率无解）' : '本章已启用试炼援助'}</i>}
              </span>
              <span className="h2c-arrow">›</span>
            </button>
            <button className="home2-cta" onClick={() => { sfx('click'); nav('ladder'); }}>
              <span className="h2c-glyph">梯</span>
              <span className="h2c-text"><b>天梯对决</b><em>{tier.name} · {profile.ranked.mmr} 分 · 自定义牌组对抗 KamiNet 棋手</em></span>
              <span className="h2c-arrow">›</span>
            </button>
            <button className="home2-cta" onClick={() => { sfx('click'); nav('arena'); }}>
              <span className="h2c-glyph">场</span>
              <span className="h2c-text"><b>竞技场</b><em>{arenaSub}</em></span>
              <span className="h2c-arrow">›</span>
            </button>
            <div className="home2-shortcuts">
              {shortcuts.map((m) => (
                <button key={m.id} className="home2-shortcut" onClick={() => { sfx('click'); m.action(); }}>
                  <span className="h2s-glyph">{m.glyph}</span>
                  <span className="h2s-text"><b>{m.label}</b><em>{m.sub}</em></span>
                </button>
              ))}
            </div>
          </section>
        </div>
      <div className="home2-foot">能量 1 起步 · 三排站位与战术指令 · 开局换牌 · AI 代打与逐回合复盘 · {CARD_COUNTS.total} 张卡牌 · KamiNet</div>
      </div>

      <Modal open={guideOpen} onClose={closeGuide} wide className="guide-modal">
        <div className="ui-modal-head"><div><h2>玩法指南</h2><p>一页看懂战斗、站位、换牌与成长系统</p></div></div>
        <div className="guide-grid">
          <section>
            <h3>战斗流程</h3>
            <ul>
              <li>能量：第 1 回合 <b>1 点</b>，之后每回合 <b>+1</b>，最高 10；首回合额外能量遗物会在此基础上 +1。</li>
              <li>每回合抽 1 张牌；打出单位、法术、装备后点击「结束回合」。</li>
              <li>对手 AI 出牌后，双方场上单位<b>自动开战</b>，最后存活者为主将带来胜利。</li>
              <li>单位没有攻击目标时攻击敌方主将；主将生命归零即失败。</li>
              <li>每场开局可以<b>换牌</b>：最多换掉 4 张手牌，再抽同样数量。</li>
            </ul>
          </section>
          <section>
            <h3>站位与攻击</h3>
            <ul>
              <li>棋盘分<b>前排 2 格</b>、<b>中排 1 格</b>与<b>后排 2 格</b>。近战单位逐排推进：先打前排，前排清空后打中排，最后才是后排。</li>
              <li><b>远程</b>单位（角色/式神/法术类）逐排狙击：优先后排，其次中排，最后才是前排。</li>
              <li>拥有【守护】的单位会被所有敌人优先攻击，无论站在哪一排；放在前排能保护中后排的远程单位。</li>
              <li>单位牌打出的第一步是选择空位：前排会先接战，中排次之，远程/脆皮放后排更安全，但会被敌方远程针对。</li>
              <li>攻击顺序：先手单位最先，然后双方按前排→中排→后排交错行动；点击己方单位可下达集火/强攻/固守/换位指令。</li>
            </ul>
          </section>
          <section>
            <h3>手牌与辅助</h3>
            <ul>
              <li><b>无目标牌</b>：点击即选；单位牌再点空位放置（也可以直接点棋盘自动放置）。</li>
              <li><b>需要目标</b>的牌：单位先选站位，再点金色光环目标；法术直接点目标。</li>
              <li>拖拽同样可用：把牌拖到空位/单位/战场即可；按 Esc 取消选择。</li>
              <li>右上角「<b>AI 代打</b>」会让训练过的 KamiNet·神域 代你出牌，可随时关闭；适合学习打法。</li>
              <li><b>战术指令：</b>轮到你时点击己方单位，可下达【集火】（指定优先目标）、【强攻】（近战 +2 攻）、【固守】（+2 护盾且本回合不出击）、【换位】（移到空位或与友军互换）；每单位每回合 1 次，回合结束清除。</li>
              <li><b>实时胜率：</b>左下角「KamiNet 胜率」由双方视角价值头归一化得出（旧模型校准，主要看变化趋势）；右上角「率」可开关。</li>
              <li>右上角「速」切换 1×–3×；空格结束回合。</li>
            </ul>
          </section>
          <section>
            <h3>成长与系统</h3>
            <ul>
              <li><b>种子分支地图：</b>每章按种子生成 16 层分支路线；AI 用真实战斗引擎推演通关路线，普通章节推演失败会自动启用试炼援助；极低概率（约 0.25%）出现「命定歧路」——AI 未找到通关路线、不提供保底，你仍可尝试挑战。每次进入新章节还有「章节庇护」，生命至少恢复到 45%。</li>
              <li><b>奇遇小游戏：</b>奇遇节点可能遇到命运轮盘、三牌寻忆、神社神签等卡牌小游戏，结果会真实改变牌组、灵玉或生命。</li>
              <li><b>休憩</b>可恢复 45% 最大生命、升级或移除一张牌；战斗奖励可三选一（也可跳过换 15 灵玉）。</li>
              <li><b>自定义牌组：</b>在天梯、竞技场或 AI 实验室的牌组编辑器中使用本角色与中立牌组 20–30 张（同名最多 2 张）；肉鸽远征固定使用默认初始牌组，途中通过战斗奖励与商店强化。</li>
              <li><b>竞技场：</b>150 灵玉入场，可三选一征召 24 张牌，或带已保存的自定义牌组 / 流派预组出战；12 胜封顶、3 败出局，按最终胜场结算灵玉、卡包券与卡牌，也可随时退役，不计天梯段位分。</li>
              <li><b>流派联动：</b>打出一个单位时，若你已有同角色、同流派的另一个友军，新单位获得 <b>+1/+1</b>（衍生物不参与）。牌组越聚焦同一流派，联动越强。</li>
              <li><b>复盘：</b>每场对战自动保存最近 10 场的逐回合牌面快照、出牌和战斗记录，在「战报复盘」里回看。</li>
              <li><b>卡包：</b>每日免费 1 包；5 包必史诗、20 包必传说；重复卡分解星屑，可合成任意卡。</li>
            </ul>
          </section>
          <section className="guide-wide">
            <h3>关键词速查</h3>
            <div className="guide-keywords">
              {Object.entries(KW_INFO).map(([k, v]) => <span key={k} title={v.desc}><b>{v.name}</b>{v.valued ? ' X' : ''}</span>)}
              <span title="回合结束受到等量伤害"><b>灼烧</b></span><span title="回合结束失去等量生命并无视护盾"><b>中毒</b></span>
              <span title="跳过下一次攻击"><b>霜冻</b></span><span title="受到的伤害 +50%"><b>易伤</b></span><span title="造成的伤害 -25%"><b>虚弱</b></span>
            </div>
            <p className="guide-legend">卡面读法：左上角数字是费用；随从左侧是攻击、右侧是生命；「远程/近战」标签决定可以打哪一排；关键词小标签会在悬浮时解释。卡面描述里的「+2/+2」表示攻击/生命各 +2。</p>
          </section>
        </div>
        <div className="ui-modal-actions">
          <span className="hint-text">完整关键词解释可在图鉴与战斗中的悬浮面板查看。</span>
          <div style={{ flex: 1 }} />
          <button className="btn primary" onClick={() => { closeGuide(); if (!run) nav('select', { mode: 'campaign' }); }}>明白了，开始远征</button>
        </div>
      </Modal>

      <Modal open={titleOpen} onClose={() => setTitleOpen(false)} className="title-modal">
        <div className="ui-modal-head"><div><h2>选择旅人称号</h2><p>已解锁的称号可以随时更换</p></div></div>
        <div className="title-list">
          {profile.titles.map((t) => (
            <button key={t} className={`title-option ${profile.title === t ? 'on' : ''}`} onClick={() => { selectTitle(t); sfx('select'); setTitleOpen(false); pushToast(`已更换称号 · ${t}`, 'info'); }}>
              <span className="to-glyph">号</span><b>{t}</b>{profile.title === t && <i>当前</i>}
            </button>
          ))}
        </div>
        <div className="settings-note">解锁更多称号：通关远征、收集卡牌、达成排位段位或完成特定成就。</div>
      </Modal>
    </div>
  );
}
