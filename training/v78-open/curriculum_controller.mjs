// KAMIDAI v7.8 · 课程控制器（对接 curriculum-rl.json）
//
// 职责：
//   · 按阶段（A/B/C）与弱项倾斜权重抽取对手/自对弈
//   · 结果奖励塑形：基础胜负分 + 困难对手胜利加成（失败不放大惩罚）
//   · 暴露 BC/模仿轨迹配置（权重、轨迹占比上限、记录字段、隐藏信息合规）
//   · 落盘 consumed-config 快照与 episode 日志（jsonl）
//
// 边界：本控制器只做采样/奖励/配置装配，不更新权重；真实权重更新在受保护的
// V77 训练进程内进行。不修改 training/v77/train_v77.py、model_v77.py。
//
// 用法（被训练/评测入口 import，或单独做干跑）：
//   node training/v78-open/curriculum_controller.mjs --dry-run --episodes 24

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../../scripts/v75-common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = C.ROOT;
export const V78_DIR = __dirname;
export const CURRICULUM_PATH = path.join(ROOT, 'training', 'v77', 'open-eval', 'curriculum-rl.json');
export const CONSUMED_CONFIG_PATH = path.join(V78_DIR, 'consumed-config.json');
export const EPISODE_LOG_PATH = path.join(V78_DIR, 'episode-log.jsonl');

/** 载入课程配置；缺文件时抛错（不静默回退到无倾斜配比）。 */
export function loadCurriculum(p = CURRICULUM_PATH) {
  const raw = fs.readFileSync(p, 'utf8');
  return JSON.parse(raw);
}

function stageExternalWeights(stage) {
  // C 阶段优先用 tiltAdjustedExternal（已归一化），否则 external 基线；B 阶段 external 直接用。
  const base = stage.tiltAdjustedExternal || stage.external || stage.externalBase || {};
  const total = Object.values(base).reduce((s, w) => s + (Number(w) || 0), 0);
  if (total <= 0) return {};
  const selfW = Number(stage.selfPlay || 0);
  const extShare = Math.max(0, 1 - selfW);
  return Object.fromEntries(Object.entries(base).map(([k, w]) => [k, +(Number(w) / total * extShare).toFixed(6)]));
}

/**
 * 课程控制器。
 * @param {object} config curriculum-rl.json 解析结果
 * @param {object} opts { stage?: 'A-基础期'|'B-中期'|'C-后期', seed?: number }
 */
export class CurriculumController {
  constructor(config, opts = {}) {
    this.config = config;
    this.stages = config.stages || [];
    const ids = this.stages.map((s) => s.id);
    this.stageId = opts.stage || (ids.includes('C-后期') ? 'C-后期' : ids[ids.length - 1]);
    this.rng = C.mkRng(opts.seed || 771201);
    this.episodeCount = 0;
    this.opponentCounts = {};
    this.rewardStats = { wins: 0, draws: 0, losses: 0, bonusTotal: 0 };
  }

  stage() {
    return this.stages.find((s) => s.id === this.stageId) || this.stages[this.stages.length - 1];
  }

  /** 解析当前阶段的外部对手权重（归一化后）。 */
  externalWeights() {
    return stageExternalWeights(this.stage());
  }

  /**
   * 抽取一个回合配置。
   * @returns {{isSelfPlay:boolean, opponent:string|null, stage:string, weight:number}}
   */
  sampleOpponent() {
    const stage = this.stage();
    const selfW = Number(stage.selfPlay || 0);
    const ext = this.externalWeights();
    const extKeys = Object.keys(ext).filter((k) => !(stage.excluded || []).includes(k));
    const extTotal = extKeys.reduce((s, k) => s + ext[k], 0);
    const total = selfW + extTotal;
    if (total <= 0 || extTotal <= 0) {
      return { isSelfPlay: true, opponent: null, stage: stage.id, weight: selfW };
    }
    const r = this.rng() * total;
    if (r < selfW) {
      return { isSelfPlay: true, opponent: null, stage: stage.id, weight: selfW };
    }
    let pick = r - selfW;
    let chosen = extKeys[0];
    for (const k of extKeys) {
      pick -= ext[k];
      if (pick <= 0) { chosen = k; break; }
    }
    return { isSelfPlay: false, opponent: chosen, stage: stage.id, weight: ext[chosen] };
  }

  /**
   * 奖励塑形。
   * @param {string|null} opponent 对手 id（自对弈为 null）
   * @param {'player'|'enemy'|'draw'} winner 回合胜负（受测方视角）
   * @param {string} subjectSide 受测方所在侧
   * @returns {{reward:number, base:number, bonus:number, outcome:string}}
   */
  shapeReward(opponent, winner, subjectSide) {
    const rewardCfg = this.config.weaknessTilt?.resultReward || {};
    const bonusTable = rewardCfg.difficultyBonus || {};
    const subjectWon = winner !== 'draw' && winner === subjectSide;
    let base = rewardCfg.draw ?? 0;
    let bonus = 0;
    let outcome = 'draw';
    if (subjectWon) {
      base = rewardCfg.win ?? 1.0;
      bonus = opponent ? Number(bonusTable[opponent] || 0) : 0;
      outcome = 'win';
    } else if (winner === 'draw') {
      base = rewardCfg.draw ?? 0;
      outcome = 'draw';
    } else {
      base = rewardCfg.loss ?? -1.0;
      outcome = 'loss';
    }
    const reward = +(base + bonus).toFixed(6);
    this.rewardStats[outcome === 'win' ? 'wins' : outcome === 'draw' ? 'draws' : 'losses'] += 1;
    this.rewardStats.bonusTotal += bonus;
    return { reward, base, bonus, outcome };
  }

  /** BC/模仿轨迹配置（供离线克隆分支读取）。 */
  bcConfig() {
    const it = this.config.weaknessTilt?.imitationTrajectory || {};
    return {
      opponents: it.opponents || [],
      bcWeight: it.bcWeight ?? 0.3,
      maxTrajectoryRatio: it.maxTrajectoryRatio ?? 0.25,
      recordFields: it.recordFields || [],
      hiddenInfoCompliance: it.hiddenInfoCompliance || '',
    };
  }

  /** 记录一个回合到 jsonl 日志。 */
  logEpisode(entry) {
    this.episodeCount += 1;
    const opp = entry.opponent || 'selfPlay';
    this.opponentCounts[opp] = (this.opponentCounts[opp] || 0) + 1;
    fs.appendFileSync(EPISODE_LOG_PATH, JSON.stringify({ seq: this.episodeCount, ...entry }) + '\n');
  }

  /** 生成已消费配置快照（含解析后的阶段权重、计数、BC 配置、时间戳）。 */
  consumedConfig() {
    const stage = this.stage();
    return {
      schema: 'v78-curriculum-consumed/1',
      generatedAt: new Date().toISOString(),
      source: CURRICULUM_PATH,
      activeStage: stage.id,
      stageGoal: stage.goal,
      resolvedExternalWeights: this.externalWeights(),
      selfPlayWeight: Number(stage.selfPlay || 0),
      excluded: stage.excluded || [],
      weaknessTilt: this.config.weaknessTilt || null,
      bc: this.bcConfig(),
      episodeCount: this.episodeCount,
      opponentCounts: this.opponentCounts,
      rewardStats: this.rewardStats,
      integrationLayer: {
        sampling: '控制器在 episode 采集层按阶段权重抽对手/自对弈',
        reward: '回合结束后按 resultReward 塑形（基础分 + 困难胜利加成）',
        bc: '轨迹字段由采集层落盘，供离线克隆分支读取；本进程不做权重更新',
        notWired: '受保护 V77 训练主循环尚未直接调用本控制器；当前为前置采样/奖励层，真实 PPO/更新仍在原训练进程内。',
      },
    };
  }

  writeConsumedConfig() {
    C.atomicWrite(CONSUMED_CONFIG_PATH, this.consumedConfig());
  }
}

// ---------------------------------------------------------------- 干跑

function parseArgs(a) {
  const o = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--')) {
      const v = a[i + 1];
      o[a[i].slice(2)] = v === undefined || v.startsWith('--') ? true : (isNaN(Number(v)) ? v : Number(v));
      if (v !== undefined && !v.startsWith('--')) i++;
    }
  }
  return o;
}

if (process.argv[1] && process.argv[1].endsWith('curriculum_controller.mjs')) {
  const args = parseArgs(process.argv);
  const cfg = loadCurriculum();
  const ctrl = new CurriculumController(cfg, { stage: args.stage, seed: Number(args.seed || 771201) });
  const episodes = Number(args['episodes'] || 24);
  for (let i = 0; i < episodes; i++) {
    const pick = ctrl.sampleOpponent();
    const reward = ctrl.shapeReward(pick.opponent, i % 3 === 2 ? 'draw' : 'player', 'player');
    ctrl.logEpisode({ ...pick, outcome: reward.outcome, reward: reward.reward, base: reward.base, bonus: reward.bonus });
  }
  ctrl.writeConsumedConfig();
  console.log(JSON.stringify({ ok: true, episodes, opponentCounts: ctrl.opponentCounts, rewardStats: ctrl.rewardStats, consumed: CONSUMED_CONFIG_PATH }, null, 2));
}
