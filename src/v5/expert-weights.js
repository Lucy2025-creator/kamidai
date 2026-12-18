// 自动生成：scripts/v61-expert-train.mjs —— 专家 AI 世代自对弈训练（13200 局 / 232220 样本 / 15 套职业选手牌组）
export const EXPERT_MODEL = {
  "bias": -0.0644,
  "w": [
    0.6272,
    0.6616,
    0.1248,
    0.4078,
    0.2358,
    -0.0307,
    0.2216,
    -0.1096,
    0.2969,
    0.4403,
    -0.0043,
    0,
    0.7533,
    0.3275,
    0.066,
    0.147
  ],
  "baseMix": 0.72,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2026-12-18T13:34:51.853Z","version":"v6.1","tag":"v61-mxt128xi","generations":2,"games":13200,"samples":232220,"proDecks":15,"proGames":7054,"proSamples":126916,"envDecks":41,"starters":16,"featureDim":16,"minGenWinrate":0.55,"evalGames":100,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.61,"verifyWinrate":0.7,"samplesAtGen":106578,"gamesAtGen":6000,"logloss":0.4865,"dominant":true,"record":{"games":100,"candWins":70,"prevWins":30,"draws":0,"winrate":0.7}},{"gen":2,"iterations":2,"searchDepth":2,"searchWidth":14,"tier":"模型+连招搜索 depth2 width14","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.55,"verifyWinrate":0.58,"samplesAtGen":232220,"gamesAtGen":13200,"logloss":0.49,"dominant":true,"record":{"games":100,"candWins":58,"prevWins":42,"draws":0,"winrate":0.58}}],"allGenerationsDominant":true,"finalLogloss":0.49,"dataSources":["public/v5/hs/env.json","public/v5/hs/pro-decks.json","STARTER_DECKS"]};
export default { EXPERT_MODEL, EXPERT_META };
