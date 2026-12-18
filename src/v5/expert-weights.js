// 自动生成：scripts/v61-expert-train.mjs —— 专家 AI 世代自对弈训练（13200 局 / 232220 样本 / 15 套职业选手牌组）
export const EXPERT_MODEL = {
  "bias": -0.0655,
  "w": [
    0.6278,
    0.6669,
    0.1135,
    0.4237,
    0.2356,
    -0.04,
    0.2229,
    -0.1233,
    0.2938,
    0.45,
    -0.0055,
    0,
    0.7335,
    0.3182,
    0.0643,
    0.1426
  ],
  "baseMix": 0.72,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2026-12-18T13:18:00.037Z","version":"v6.1","tag":"v61-mxt0ggid","generations":2,"games":13200,"samples":232220,"proDecks":15,"proGames":7054,"proSamples":126916,"envDecks":41,"starters":16,"featureDim":16,"minGenWinrate":0.55,"evalGames":100,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.61,"verifyWinrate":0.7,"samplesAtGen":106578,"gamesAtGen":6000,"logloss":0.4868,"dominant":true,"record":{"games":100,"candWins":70,"prevWins":30,"draws":0,"winrate":0.7}},{"gen":2,"iterations":2,"searchDepth":2,"searchWidth":14,"tier":"模型+连招搜索 depth2 width14","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.55,"verifyWinrate":0.57,"samplesAtGen":232220,"gamesAtGen":13200,"logloss":0.4902,"dominant":true,"record":{"games":100,"candWins":57,"prevWins":43,"draws":0,"winrate":0.57}}],"allGenerationsDominant":true,"finalLogloss":0.4902,"dataSources":["public/v5/hs/env.json","public/v5/hs/pro-decks.json","STARTER_DECKS"]};
export default { EXPERT_MODEL, EXPERT_META };
