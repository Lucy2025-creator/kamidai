// 自动生成：scripts/v65-mastery-train.mjs —— 隐藏信息 + 对手卡组推断 + 场景化（斩杀/孤注一掷/留牌）专家 AI 世代自对弈训练（12000 局 / 230837 样本 / 牌库 445 套）
export const EXPERT_MODEL = {
  "bias": -0.0187,
  "w": [
    0.4647,
    0.4103,
    0.1392,
    0.5014,
    0.1969,
    0.1654,
    0.0833,
    0.2407,
    0.1609,
    0.1412,
    0.064,
    0.1043,
    0.2737,
    0.1076,
    0.0847,
    0.0945,
    0.392,
    0.1827,
    0.2983,
    0.1409
  ],
  "baseMix": 0.45,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2027-01-02T01:09:56.409Z","version":"v6.5","tag":"v65-mydpsg4u","hiddenInfo":true,"generations":2,"games":12000,"samples":230837,"proDecks":15,"proGames":1900,"proSamples":35694,"envDecks":45,"starters":11,"historicalDecks":132,"featureDim":20,"deckLibrary":445,"trainDecks":372,"unseenDecks":105,"holdoutDecks":73,"synthDecks":32,"minGenWinrate":0.52,"evalGames":100,"finalSearchWidth":8,"finalSearchDepth":2,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.72,"verifyWinrate":0.7,"samplesAtGen":116394,"gamesAtGen":6000,"logloss":0.473,"dominant":true,"record":{"games":100,"candWins":70,"prevWins":30,"draws":0,"winrate":0.7}},{"gen":2,"iterations":1,"searchDepth":2,"searchWidth":8,"tier":"模型+连招搜索 depth2 width8","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.58,"verifyWinrate":0.6,"samplesAtGen":230837,"gamesAtGen":12000,"logloss":0.4661,"dominant":true,"record":{"games":100,"candWins":60,"prevWins":40,"draws":0,"winrate":0.6}}],"allGenerationsDominant":true,"finalLogloss":0.4661,"unknownOpponentEval":{"protocol":"hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；rollout 用 determinizeHidden 按 deck-intel 对手卡组推断后验采样未知区域","unseenDecks":105,"holdoutDecks":73,"synthDecks":32,"trainDecks":372,"vsQuickSeen":{"games":100,"candWins":79,"prevWins":21,"draws":0,"winrate":0.79},"vsQuickUnseen":{"games":100,"candWins":78,"prevWins":22,"draws":0,"winrate":0.78},"vsQuickSynth":{"games":100,"candWins":84,"prevWins":16,"draws":0,"winrate":0.84},"vsGen1Unseen":{"games":100,"candWins":59,"prevWins":41,"draws":0,"winrate":0.59},"generalizationGap":0.01,"trueSkillUnseenWinrate":0.78},"v65":{"featureDim":20,"scenarioWeighting":{"lethal":2.5,"desperation":1.6},"lethalSamples":13179,"desperationSamples":27293,"lethalEval":{"positions":60,"solved":60,"rate":1,"avgMs":0.3},"gambleEval":{"states":16,"flagged":16,"flagRate":1,"stochasticTopRate":0.25},"mulliganEval":{"hands":24,"kept":65,"avgKeepCost":1.71,"avgReplaceCost":5.47,"aggroLowCostRate":1},"beliefEval":{"samples":12,"top1":6,"top3":6,"top1Rate":0.5,"top3Rate":0.5},"strongAiUnified":true,"searchPolicy":"expert.js searchBestAction"},"dataSources":["src/v5/deck-db.js (env + pro + historical + starter)","synthetic-random-decks(32)","public/v5/hs/historical-decks.json"]};
export default { EXPERT_MODEL, EXPERT_META };
