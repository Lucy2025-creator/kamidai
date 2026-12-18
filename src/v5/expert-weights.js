// 自动生成：scripts/v63-hidden-train.mjs —— 隐藏信息（未知对手卡组）协议下的专家 AI 世代自对弈训练（104650 局 / 1778277 样本 / 15 套职业选手牌组）
export const EXPERT_MODEL = {
  "bias": 0.1561,
  "w": [
    0.6614,
    0.6703,
    0.0768,
    0.4536,
    0.2557,
    0.0708,
    0.1577,
    0.0982,
    0.2925,
    0.391,
    0.0478,
    0.031,
    0.5312,
    0.1493,
    0.0728,
    0.2233
  ],
  "baseMix": 0.45,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2026-12-18T16:45:19.260Z","version":"v6.4","tag":"v64-train","hiddenInfo":true,"generations":8,"games":104650,"samples":1778277,"proDecks":15,"proGames":54268,"proSamples":943325,"envDecks":41,"starters":16,"featureDim":16,"trainDecks":60,"unseenDecks":36,"holdoutDecks":12,"synthDecks":24,"minGenWinrate":0.52,"evalGames":120,"finalSearchWidth":40,"finalSearchDepth":2,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.717,"verifyWinrate":0.692,"samplesAtGen":122180,"gamesAtGen":7000,"logloss":0.5173,"dominant":true,"record":{"games":120,"candWins":83,"prevWins":37,"draws":0,"winrate":0.692}},{"gen":2,"iterations":1,"searchDepth":2,"searchWidth":8,"tier":"模型+连招搜索 depth2 width8","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.563,"verifyWinrate":0.583,"samplesAtGen":242978,"gamesAtGen":14000,"logloss":0.5072,"dominant":true,"record":{"games":120,"candWins":70,"prevWins":50,"draws":0,"winrate":0.583}},{"gen":3,"iterations":2,"searchDepth":2,"searchWidth":16,"tier":"模型+连招搜索 depth2 width16","prevTier":"模型+连招搜索 depth2 width8","gateWinrate":0.542,"verifyWinrate":0.542,"samplesAtGen":385960,"gamesAtGen":22400,"logloss":0.5031,"dominant":true,"record":{"games":120,"candWins":65,"prevWins":55,"draws":0,"winrate":0.542}},{"gen":4,"iterations":7,"searchDepth":2,"searchWidth":36,"tier":"模型+连招搜索 depth2 width36","prevTier":"模型+连招搜索 depth2 width16","gateWinrate":0.492,"verifyWinrate":0.512,"samplesAtGen":664224,"gamesAtGen":38850,"logloss":0.4979,"dominant":false,"record":{"games":120,"candWins":61,"prevWins":58,"draws":1,"winrate":0.512}},{"gen":5,"iterations":7,"searchDepth":2,"searchWidth":40,"tier":"模型+连招搜索 depth2 width40","prevTier":"模型+连招搜索 depth2 width36","gateWinrate":0.492,"verifyWinrate":0.5,"samplesAtGen":942964,"gamesAtGen":55300,"logloss":0.4954,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":60,"draws":0,"winrate":0.5}},{"gen":6,"iterations":7,"searchDepth":2,"searchWidth":40,"tier":"模型+连招搜索 depth2 width40","prevTier":"模型+连招搜索 depth2 width40","gateWinrate":0.5,"verifyWinrate":0.5,"samplesAtGen":1220622,"gamesAtGen":71750,"logloss":0.4934,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":60,"draws":0,"winrate":0.5}},{"gen":7,"iterations":7,"searchDepth":2,"searchWidth":40,"tier":"模型+连招搜索 depth2 width40","prevTier":"模型+连招搜索 depth2 width40","gateWinrate":0.5,"verifyWinrate":0.5,"samplesAtGen":1499637,"gamesAtGen":88200,"logloss":0.492,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":60,"draws":0,"winrate":0.5}},{"gen":8,"iterations":7,"searchDepth":2,"searchWidth":40,"tier":"模型+连招搜索 depth2 width40","prevTier":"模型+连招搜索 depth2 width40","gateWinrate":0.492,"verifyWinrate":0.508,"samplesAtGen":1778277,"gamesAtGen":104650,"logloss":0.4939,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":58,"draws":2,"winrate":0.508}}],"allGenerationsDominant":false,"finalLogloss":0.4939,"unknownOpponentEval":{"protocol":"hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；rollout 用 determinizeHidden 按职业先验采样未知区域","unseenDecks":36,"holdoutDecks":12,"synthDecks":24,"trainDecks":60,"vsQuickSeen":{"games":120,"candWins":90,"prevWins":30,"draws":0,"winrate":0.75},"vsQuickUnseen":{"games":120,"candWins":97,"prevWins":23,"draws":0,"winrate":0.808},"vsQuickSynth":{"games":120,"candWins":86,"prevWins":34,"draws":0,"winrate":0.717},"vsGen1Unseen":{"games":120,"candWins":68,"prevWins":52,"draws":0,"winrate":0.567},"generalizationGap":-0.058,"trueSkillUnseenWinrate":0.808},"dataSources":["public/v5/hs/env.json","public/v5/hs/pro-decks.json","STARTER_DECKS","synthetic-random-decks(24)"]};
export default { EXPERT_MODEL, EXPERT_META };
