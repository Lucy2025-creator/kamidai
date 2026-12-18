// 自动生成：scripts/v63-hidden-train.mjs —— 隐藏信息（未知对手卡组）协议下的专家 AI 世代自对弈训练（89700 局 / 1524672 样本 / 15 套职业选手牌组）
export const EXPERT_MODEL = {
  "bias": 0.1,
  "w": [
    0.6631,
    0.6738,
    0.0792,
    0.4736,
    0.2583,
    0.1077,
    0.1364,
    0.1556,
    0.2781,
    0.3246,
    0.0649,
    0.0589,
    0.457,
    0.1435,
    0.0793,
    0.2089
  ],
  "baseMix": 0.45,
  "hand": 0.62,
  "loc": 0.38,
  "quest": 0.34,
  "secret": 0.32,
  "heroCard": 0.44,
  "deck": 0.09
};
export const EXPERT_META = {"trainedAt":"2026-12-18T14:41:35.196Z","version":"v6.3","tag":"v63-mxt1x3mm","hiddenInfo":true,"generations":8,"games":89700,"samples":1524672,"proDecks":15,"proGames":46547,"proSamples":809227,"envDecks":41,"starters":16,"featureDim":16,"trainDecks":60,"unseenDecks":36,"holdoutDecks":12,"synthDecks":24,"minGenWinrate":0.52,"evalGames":120,"generationResults":[{"gen":1,"iterations":1,"searchDepth":2,"searchWidth":4,"tier":"模型+连招搜索 depth2 width4","prevTier":"基础启发式（无模型/无连招）","gateWinrate":0.725,"verifyWinrate":0.692,"samplesAtGen":104951,"gamesAtGen":6000,"logloss":0.5191,"dominant":true,"record":{"games":120,"candWins":83,"prevWins":37,"draws":0,"winrate":0.692}},{"gen":2,"iterations":1,"searchDepth":2,"searchWidth":8,"tier":"模型+连招搜索 depth2 width8","prevTier":"模型+连招搜索 depth2 width4","gateWinrate":0.588,"verifyWinrate":0.6,"samplesAtGen":208334,"gamesAtGen":12000,"logloss":0.5117,"dominant":true,"record":{"games":120,"candWins":72,"prevWins":48,"draws":0,"winrate":0.6}},{"gen":3,"iterations":2,"searchDepth":2,"searchWidth":16,"tier":"模型+连招搜索 depth2 width16","prevTier":"模型+连招搜索 depth2 width8","gateWinrate":0.533,"verifyWinrate":0.542,"samplesAtGen":331032,"gamesAtGen":19200,"logloss":0.5061,"dominant":true,"record":{"games":120,"candWins":65,"prevWins":55,"draws":0,"winrate":0.542}},{"gen":4,"iterations":7,"searchDepth":2,"searchWidth":36,"tier":"模型+连招搜索 depth2 width36","prevTier":"模型+连招搜索 depth2 width16","gateWinrate":0.483,"verifyWinrate":0.504,"samplesAtGen":569536,"gamesAtGen":33300,"logloss":0.5023,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":59,"draws":1,"winrate":0.504}},{"gen":5,"iterations":7,"searchDepth":2,"searchWidth":40,"tier":"模型+连招搜索 depth2 width40","prevTier":"模型+连招搜索 depth2 width36","gateWinrate":0.5,"verifyWinrate":0.5,"samplesAtGen":808640,"gamesAtGen":47400,"logloss":0.5036,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":60,"draws":0,"winrate":0.5}},{"gen":6,"iterations":7,"searchDepth":2,"searchWidth":40,"tier":"模型+连招搜索 depth2 width40","prevTier":"模型+连招搜索 depth2 width40","gateWinrate":0.5,"verifyWinrate":0.5,"samplesAtGen":1046661,"gamesAtGen":61500,"logloss":0.4978,"dominant":false,"record":{"games":120,"candWins":60,"prevWins":60,"draws":0,"winrate":0.5}},{"gen":7,"iterations":7,"searchDepth":2,"searchWidth":40,"tier":"模型+连招搜索 depth2 width40","prevTier":"模型+连招搜索 depth2 width40","gateWinrate":0.5,"verifyWinrate":0.508,"samplesAtGen":1285908,"gamesAtGen":75600,"logloss":0.4989,"dominant":false,"record":{"games":120,"candWins":61,"prevWins":59,"draws":0,"winrate":0.508}},{"gen":8,"iterations":7,"searchDepth":2,"searchWidth":40,"tier":"模型+连招搜索 depth2 width40","prevTier":"模型+连招搜索 depth2 width40","gateWinrate":0.5,"verifyWinrate":0.5,"samplesAtGen":1524672,"gamesAtGen":89700,"logloss":0.4983,"dominant":false,"record":{"games":120,"candWins":59,"prevWins":59,"draws":2,"winrate":0.5}}],"allGenerationsDominant":false,"finalLogloss":0.4983,"unknownOpponentEval":{"protocol":"hidden-info: 特征不含对手手牌/牌库/英雄牌/奥秘身份；rollout 用 determinizeHidden 按职业先验采样未知区域","unseenDecks":36,"holdoutDecks":12,"synthDecks":24,"trainDecks":60,"vsQuickSeen":{"games":360,"wins":268,"losses":92,"draws":0,"winrate":0.744},"vsQuickUnseen":{"games":360,"wins":273,"losses":87,"draws":0,"winrate":0.758},"vsQuickSynth":{"games":360,"wins":274,"losses":86,"draws":0,"winrate":0.761},"vsGen1Unseen":{"games":120,"candWins":67,"prevWins":53,"draws":0,"winrate":0.558},"generalizationGap":-0.014,"trueSkillUnseenWinrate":0.758,"vsQuickHoldout":{"games":360,"wins":272,"losses":88,"draws":0,"winrate":0.756},"runtimeExpert":{"games":24,"wins":16,"losses":7,"draws":1,"avgMsPerMove":28}},"dataSources":["public/v5/hs/env.json","public/v5/hs/pro-decks.json","STARTER_DECKS","synthetic-random-decks(24)"],"selectedGeneration":5,"selectedBy":"unseen-deck winrate (holdout + synthetic, vs quick heuristic, depth2 width12)","finalSearchDepth":2,"finalSearchWidth":12,"selectionEval":[{"gen":5,"unseen":{"games":120,"wins":101,"losses":19,"draws":0,"winrate":0.842},"seen":{"games":60,"wins":46,"losses":14,"draws":0,"winrate":0.767},"combined":0.8195},{"gen":2,"unseen":{"games":120,"wins":97,"losses":23,"draws":0,"winrate":0.808},"seen":{"games":60,"wins":49,"losses":11,"draws":0,"winrate":0.817},"combined":0.8107},{"gen":8,"unseen":{"games":120,"wins":98,"losses":22,"draws":0,"winrate":0.817},"seen":{"games":60,"wins":47,"losses":13,"draws":0,"winrate":0.783},"combined":0.8068},{"gen":4,"unseen":{"games":120,"wins":100,"losses":20,"draws":0,"winrate":0.833},"seen":{"games":60,"wins":41,"losses":19,"draws":0,"winrate":0.683},"combined":0.788},{"gen":1,"unseen":{"games":120,"wins":95,"losses":25,"draws":0,"winrate":0.792},"seen":{"games":60,"wins":44,"losses":16,"draws":0,"winrate":0.733},"combined":0.7743},{"gen":3,"unseen":{"games":120,"wins":93,"losses":27,"draws":0,"winrate":0.775},"seen":{"games":60,"wins":44,"losses":16,"draws":0,"winrate":0.733},"combined":0.7624},{"gen":6,"unseen":{"games":120,"wins":91,"losses":29,"draws":0,"winrate":0.758},"seen":{"games":60,"wins":44,"losses":16,"draws":0,"winrate":0.733},"combined":0.7505},{"gen":7,"unseen":{"games":120,"wins":87,"losses":33,"draws":0,"winrate":0.725},"seen":{"games":60,"wins":43,"losses":17,"draws":0,"winrate":0.717},"combined":0.7226}]};
export default { EXPERT_MODEL, EXPERT_META };
