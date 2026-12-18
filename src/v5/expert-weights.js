// 自动生成：scripts/v61-expert-train.mjs —— 专家 AI 世代自对弈训练（23200 局 / 399083 样本 / 15 套职业选手牌组）
export const EXPERT_MODEL = {
  "bias": -0.0618,
  "w": [
    0.654,
    0.6644,
    0.1328,
    0.4078,
    0.238,
    -0.0274,
    0.2198,
    -0.1066,
    0.295,
    0.4625,
    -0.0037,
    0,
    0.7366,
    0.3028,
    0.0642,
    0.1611
  ],
  "baseMix": 0.72,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2026-12-18T13:38:36.960Z","version":"v6.1","tag":"v61-mxt08b5z","generations":6,"games":23200,"samples":399083,"proDecks":15,"proGames":12452,"proSamples":218542,"envDecks":41,"starters":16,"featureDim":16,"minGenWinrate":0.55,"evalGames":120,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.617,"verifyWinrate":0.7,"samplesAtGen":35174,"gamesAtGen":2000,"logloss":0.4922,"dominant":true,"record":{"games":120,"candWins":84,"prevWins":36,"draws":0,"winrate":0.7}},{"gen":2,"iterations":2,"searchDepth":2,"searchWidth":14,"tier":"模型+连招搜索 depth2 width14","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.55,"verifyWinrate":0.567,"samplesAtGen":77372,"gamesAtGen":4400,"logloss":0.4874,"dominant":true,"record":{"games":120,"candWins":68,"prevWins":52,"draws":0,"winrate":0.567}},{"gen":3,"iterations":7,"searchDepth":2,"searchWidth":24,"tier":"模型+连招搜索 depth2 width24","prevTier":"模型+连招搜索 depth2 width14","gateWinrate":0.5,"verifyWinrate":0.5,"samplesAtGen":158295,"gamesAtGen":9100,"logloss":0.4855,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":60,"draws":0,"winrate":0.5}},{"gen":4,"iterations":7,"searchDepth":2,"searchWidth":24,"tier":"模型+连招搜索 depth2 width24","prevTier":"模型+连招搜索 depth2 width24","gateWinrate":0.492,"verifyWinrate":0.5,"samplesAtGen":238681,"gamesAtGen":13800,"logloss":0.4838,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":60,"draws":0,"winrate":0.5}},{"gen":5,"iterations":7,"searchDepth":2,"searchWidth":24,"tier":"模型+连招搜索 depth2 width24","prevTier":"模型+连招搜索 depth2 width24","gateWinrate":0.508,"verifyWinrate":0.504,"samplesAtGen":319108,"gamesAtGen":18500,"logloss":0.4863,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":59,"draws":1,"winrate":0.504}},{"gen":6,"iterations":7,"searchDepth":2,"searchWidth":24,"tier":"模型+连招搜索 depth2 width24","prevTier":"模型+连招搜索 depth2 width24","gateWinrate":0.5,"verifyWinrate":0.5,"samplesAtGen":399083,"gamesAtGen":23200,"logloss":0.4805,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":60,"draws":0,"winrate":0.5}}],"allGenerationsDominant":false,"finalLogloss":0.4805,"dataSources":["public/v5/hs/env.json","public/v5/hs/pro-decks.json","STARTER_DECKS"]};
export default { EXPERT_MODEL, EXPERT_META };
