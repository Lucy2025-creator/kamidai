// 自动生成：scripts/v65-mastery-train.mjs —— 隐藏信息 + 对手卡组推断 + 场景化（斩杀/孤注一掷/留牌）专家 AI 世代自对弈训练（48150 局 / 874478 样本 / 牌库 204 套）
export const EXPERT_MODEL = {
  "bias": 0.0423,
  "w": [
    0.467,
    0.4063,
    0.1088,
    0.4469,
    0.2067,
    0.1115,
    0.0381,
    0.1591,
    0.1552,
    0.2366,
    0.0566,
    0.0653,
    0.3566,
    0.1685,
    0.0572,
    0.1596,
    0.4177,
    0.069,
    0.3323,
    0.1578
  ],
  "baseMix": 0.45,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2026-12-18T18:44:52.207Z","version":"v6.5","tag":"v65-final","hiddenInfo":true,"generations":4,"games":48150,"samples":874478,"proDecks":15,"proGames":13000,"proSamples":239028,"envDecks":41,"starters":16,"historicalDecks":132,"featureDim":20,"deckLibrary":204,"trainDecks":172,"unseenDecks":64,"holdoutDecks":32,"synthDecks":32,"minGenWinrate":0.52,"evalGames":100,"finalSearchWidth":28,"finalSearchDepth":2,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.72,"verifyWinrate":0.75,"samplesAtGen":165458,"gamesAtGen":9000,"logloss":0.4796,"dominant":true,"record":{"games":100,"candWins":75,"prevWins":25,"draws":0,"winrate":0.75}},{"gen":2,"iterations":1,"searchDepth":2,"searchWidth":8,"tier":"模型+连招搜索 depth2 width8","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.53,"verifyWinrate":0.55,"samplesAtGen":329832,"gamesAtGen":18000,"logloss":0.477,"dominant":true,"record":{"games":100,"candWins":55,"prevWins":45,"draws":0,"winrate":0.55}},{"gen":3,"iterations":1,"searchDepth":2,"searchWidth":12,"tier":"模型+连招搜索 depth2 width12","prevTier":"模型+连招搜索 depth2 width8","gateWinrate":0.57,"verifyWinrate":0.5,"samplesAtGen":493643,"gamesAtGen":27000,"logloss":0.4799,"dominant":true,"record":{"games":100,"candWins":50,"prevWins":50,"draws":0,"winrate":0.5}},{"gen":4,"iterations":7,"searchDepth":2,"searchWidth":28,"tier":"模型+连招搜索 depth2 width28","prevTier":"模型+连招搜索 depth2 width12","gateWinrate":0.51,"verifyWinrate":0.51,"samplesAtGen":874478,"gamesAtGen":48150,"logloss":0.4806,"dominant":false,"record":{"games":100,"candWins":51,"prevWins":49,"draws":0,"winrate":0.51}}],"allGenerationsDominant":false,"finalLogloss":0.4806,"unknownOpponentEval":{"protocol":"hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；rollout 用 determinizeHidden 按 deck-intel 对手卡组推断后验采样未知区域","unseenDecks":64,"holdoutDecks":32,"synthDecks":32,"trainDecks":172,"vsQuickSeen":{"games":100,"candWins":80,"prevWins":20,"draws":0,"winrate":0.8},"vsQuickUnseen":{"games":100,"candWins":81,"prevWins":19,"draws":0,"winrate":0.81},"vsQuickSynth":{"games":100,"candWins":76,"prevWins":23,"draws":1,"winrate":0.765},"vsGen1Unseen":{"games":100,"candWins":58,"prevWins":42,"draws":0,"winrate":0.58},"generalizationGap":-0.01,"trueSkillUnseenWinrate":0.81},"v65":{"featureDim":20,"scenarioWeighting":{"lethal":2.5,"desperation":1.6},"lethalSamples":49420,"desperationSamples":97310,"lethalEval":{"positions":60,"solved":60,"rate":1,"avgMs":0.5},"gambleEval":{"states":16,"flagged":16,"flagRate":1,"stochasticTopRate":0.5},"mulliganEval":{"hands":24,"kept":69,"avgKeepCost":1.67,"avgReplaceCost":6.3,"aggroLowCostRate":1},"beliefEval":{"samples":12,"top1":4,"top3":6,"top1Rate":0.333,"top3Rate":0.5},"strongAiUnified":true,"searchPolicy":"expert.js searchBestAction"},"dataSources":["src/v5/deck-db.js (env + pro + historical + starter)","synthetic-random-decks(32)","public/v5/hs/historical-decks.json"]};
export default { EXPERT_MODEL, EXPERT_META };
