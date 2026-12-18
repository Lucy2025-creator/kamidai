// 自动生成：scripts/v65-mastery-train.mjs —— 隐藏信息 + 对手卡组推断 + 场景化（斩杀/孤注一掷/留牌）专家 AI 世代自对弈训练（3000 局 / 54055 样本 / 牌库 204 套）
export const EXPERT_MODEL = {
  "bias": -0.0208,
  "w": [
    0.4174,
    0.4365,
    0.163,
    0.4804,
    0.203,
    0.1916,
    0.0565,
    0.2916,
    0.1445,
    0.1166,
    0.0703,
    0.1161,
    0.1752,
    0.1207,
    0.0803,
    0.1301,
    0.4092,
    0.2347,
    0.2911,
    0.1406
  ],
  "baseMix": 0.45,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2026-12-18T19:01:00.607Z","version":"v6.5","tag":"kamidai-round2","hiddenInfo":true,"generations":2,"games":3000,"samples":54055,"proDecks":15,"proGames":828,"proSamples":14806,"envDecks":41,"starters":16,"historicalDecks":132,"featureDim":20,"deckLibrary":204,"trainDecks":172,"unseenDecks":64,"holdoutDecks":32,"synthDecks":32,"minGenWinrate":0.52,"evalGames":60,"finalSearchWidth":8,"finalSearchDepth":2,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.633,"verifyWinrate":0.717,"samplesAtGen":27516,"gamesAtGen":1500,"logloss":0.4776,"dominant":true,"record":{"games":60,"candWins":43,"prevWins":17,"draws":0,"winrate":0.717}},{"gen":2,"iterations":1,"searchDepth":2,"searchWidth":8,"tier":"模型+连招搜索 depth2 width8","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.633,"verifyWinrate":0.633,"samplesAtGen":54055,"gamesAtGen":3000,"logloss":0.4696,"dominant":true,"record":{"games":60,"candWins":38,"prevWins":22,"draws":0,"winrate":0.633}}],"allGenerationsDominant":true,"finalLogloss":0.4696,"unknownOpponentEval":{"protocol":"hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；rollout 用 determinizeHidden 按 deck-intel 对手卡组推断后验采样未知区域","unseenDecks":64,"holdoutDecks":32,"synthDecks":32,"trainDecks":172,"vsQuickSeen":{"games":60,"candWins":47,"prevWins":13,"draws":0,"winrate":0.783},"vsQuickUnseen":{"games":60,"candWins":45,"prevWins":15,"draws":0,"winrate":0.75},"vsQuickSynth":{"games":60,"candWins":45,"prevWins":14,"draws":1,"winrate":0.758},"vsGen1Unseen":{"games":60,"candWins":35,"prevWins":25,"draws":0,"winrate":0.583},"generalizationGap":0.033,"trueSkillUnseenWinrate":0.75},"v65":{"featureDim":20,"scenarioWeighting":{"lethal":2.5,"desperation":1.6},"lethalSamples":3110,"desperationSamples":6112,"lethalEval":{"positions":18,"solved":18,"rate":1,"avgMs":0.1},"gambleEval":{"states":16,"flagged":16,"flagRate":1,"stochasticTopRate":0.438},"mulliganEval":{"hands":24,"kept":69,"avgKeepCost":1.67,"avgReplaceCost":6.3,"aggroLowCostRate":1},"beliefEval":{"samples":12,"top1":3,"top3":4,"top1Rate":0.25,"top3Rate":0.333},"strongAiUnified":true,"searchPolicy":"expert.js searchBestAction"},"dataSources":["src/v5/deck-db.js (env + pro + historical + starter)","synthetic-random-decks(32)","public/v5/hs/historical-decks.json"]};
export default { EXPERT_MODEL, EXPERT_META };
