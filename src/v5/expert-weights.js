// 自动生成：scripts/v61-expert-train.mjs —— 专家 AI 世代自对弈训练（20100 局 / 351731 样本 / 15 套职业选手牌组）
export const EXPERT_MODEL = {
  "bias": -0.0668,
  "w": [
    0.6286,
    0.6766,
    0.1019,
    0.4452,
    0.2346,
    -0.0512,
    0.2242,
    -0.1413,
    0.2902,
    0.463,
    -0.007,
    0,
    0.7037,
    0.3045,
    0.0623,
    0.1361
  ],
  "baseMix": 0.72,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2026-12-18T10:11:44.130Z","version":"v6.1","tag":"v61-mxstojgr","generations":2,"games":20100,"samples":351731,"proDecks":15,"proGames":10716,"proSamples":191865,"envDecks":41,"starters":16,"featureDim":16,"minGenWinrate":0.55,"evalGames":100,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.61,"verifyWinrate":0.7,"samplesAtGen":106578,"gamesAtGen":6000,"logloss":0.4874,"dominant":true,"record":{"games":100,"candWins":70,"prevWins":30,"draws":0,"winrate":0.7}},{"gen":2,"iterations":7,"searchDepth":2,"searchWidth":24,"tier":"模型+连招搜索 depth2 width24","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.54,"verifyWinrate":0.58,"samplesAtGen":351731,"gamesAtGen":20100,"logloss":0.4901,"dominant":true,"record":{"games":100,"candWins":58,"prevWins":42,"draws":0,"winrate":0.58}}],"allGenerationsDominant":true,"finalLogloss":0.4901,"dataSources":["public/v5/hs/env.json","public/v5/hs/pro-decks.json","STARTER_DECKS"]};
export default { EXPERT_MODEL, EXPERT_META };
