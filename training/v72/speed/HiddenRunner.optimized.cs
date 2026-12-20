using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using SabberStoneCore.Enums;
using SabberStoneCore.Model;
using SabberStoneCore.Model.Entities;
using SabberStoneCore.Tasks.PlayerTasks;

namespace HsSim;

// ─────────────────────────────────────────────────────────────────────────────
// v67 隐藏信息对局 runner。
//
// 与 batch 的区别：
//   · 每个决策点先构造「公开观测」（obs），隐藏信息（对手手牌/牌库/奥秘 cardId）
//     不进入 obs；评测真值走独立 truth 字段，仅供评测。
//   · 策略在 hidden 模式下只基于公开信息 + 己方手牌决策（见 GreedyPolicy.ChooseHidden）。
//   · 导出 obs JSONL：仅前 obsGames 局逐决策写出，控制体积。
// ─────────────────────────────────────────────────────────────────────────────

public sealed class HiddenOptions
{
    public string Suite { get; set; } = "classic";
    public string[] Decks { get; set; }
    public int Games { get; set; } = 1000;
    public int SeedStart { get; set; } = 0;
    public int SeedEnd { get; set; } = 0;
    public string Policy { get; set; } = "greedy";
    public int Workers { get; set; } = 4;
    public string Out { get; set; }
    public string ObsOut { get; set; }
    public int ObsGames { get; set; } = 100;
    public bool Light { get; set; }
    // 牌组理解摘要导出：独立于逐决策观测，按 stride 抽样局。
    public string DeckOut { get; set; }
    public int DeckEvery { get; set; } = 25;
    // 等价性验收用：逐局结果 JSONL（不进生产流）。
    public string RecordsOut { get; set; }
}

public sealed class HiddenGameResult
{
    public string Id { get; set; }
    public string Suite { get; set; }
    public string Player { get; set; }
    public string Opponent { get; set; }
    public int Seed { get; set; }
    public string Policy { get; set; }
    public int Winner { get; set; }
    public int Turns { get; set; }
    public int Actions { get; set; }
    public int PlayedCards { get; set; }
    public string Failure { get; set; }
}

public sealed class HiddenRunOutput
{
    public List<HiddenGameResult> Results { get; set; } = new();
    public List<string> ObsLines { get; set; } = new();
    public List<string> DeckLines { get; set; } = new();
    public long Decisions { get; set; }
    public long Positions { get; set; }
    public long WallMs { get; set; }
    public int ObsLineCount { get; set; }
    public string Profile { get; set; }
}

public static class HiddenRunner
{
    private sealed record Spec(string Suite, string Player, string Opponent, int Seed, string Policy, int Index);

    public static HiddenRunOutput Run(HiddenOptions o)
    {
        ProfileTimer.Reset();
        Stopwatch swSpec = ProfileTimer.IsEnabled ? ProfileTimer.Start() : null;
        string[] ids = o.Decks != null && o.Decks.Length > 0 ? o.Decks : Simulation.DeckIds(o.Suite);
        var specs = new List<Spec>();
        var random = new PolicyRandom(unchecked((ulong)o.SeedStart ^ 0x68494444454EL));
        for (int i = 0; i < o.Games; i++)
        {
            string first = ids[random.Index(ids.Length)];
            string second = ids[random.Index(ids.Length)];
            int seed = unchecked((int)(o.SeedStart + i));
            specs.Add(new Spec(o.Suite, first, second, seed, o.Policy, i));
        }
        ProfileTimer.Add("specBuild", swSpec);

        var results = new ConcurrentBag<HiddenGameResult>();
        var obsLines = new ConcurrentBag<string>();
        var deckLines = new ConcurrentBag<string>();
        long decisions = 0, positions = 0;
        var watch = Stopwatch.StartNew();
        var parallel = new ParallelOptions { MaxDegreeOfParallelism = Math.Max(1, o.Workers) };

        Parallel.ForEach(specs, parallel, spec =>
        {
            HiddenGameResult result;
            List<string> lines = null;
            List<string> deck = null;
            (result, lines, deck, long dec) = RunOne(spec, o);
            results.Add(result);
            Interlocked.Add(ref decisions, dec);
            Interlocked.Add(ref positions, result.Turns);
            if (lines != null) foreach (string line in lines) obsLines.Add(line);
            if (deck != null) foreach (string line in deck) deckLines.Add(line);
        });

        watch.Stop();
        var output = new HiddenRunOutput
        {
            Results = results.OrderBy(r => r.Id).ToList(),
            ObsLines = obsLines.ToList(),
            DeckLines = deckLines.ToList(),
            Decisions = decisions,
            Positions = positions,
            WallMs = watch.ElapsedMilliseconds,
            ObsLineCount = obsLines.Count,
            Profile = ProfileTimer.SnapshotJson(),
        };
        return output;
    }

    private static (HiddenGameResult Result, List<string> Lines, List<string> Deck, long Decisions) RunOne(Spec spec, HiddenOptions o)
    {
        var record = new GameRecord
        {
            Id = $"{spec.Suite}-{spec.Player}-vs-{spec.Opponent}-s{spec.Seed}-{spec.Policy}-hidden",
            Suite = spec.Suite, Player = spec.Player, Opponent = spec.Opponent,
            Seed = spec.Seed, Policy = spec.Policy
        };
        var result = new HiddenGameResult
        {
            Id = record.Id, Suite = spec.Suite, Player = spec.Player, Opponent = spec.Opponent,
            Seed = spec.Seed, Policy = spec.Policy
        };
        // 仅前 obsGames 局逐决策导出观测（spec.Index 按生成顺序）。
        bool exportObs = spec.Index < o.ObsGames;
        // 牌组摘要按 stride 抽样局，独立于逐决策观测。
        bool exportDeck = spec.Index % Math.Max(1, o.DeckEvery) == 0;
        List<string> lines = exportObs ? new List<string>() : null;
        List<string> deck = exportDeck ? new List<string>() : null;

        Game game = null;
        int step = 0;
        long decisions = 0;
        try
        {
            Stopwatch swCreate = ProfileTimer.IsEnabled ? ProfileTimer.Start() : null;
            game = Simulation.Create(record, replay: false);
            ProfileTimer.Add("gameCreate", swCreate);

            var playedBySide = new Dictionary<int, List<string>>();
            var playedEntriesBySide = new Dictionary<int, List<PlayEntry>>();
            var secretsFiredBySide = new Dictionary<int, int>();
            var prevSecretCount = new Dictionary<int, int>();
            foreach (Controller p in new[] { game.Player1, game.Player2 })
            {
                playedBySide[p.PlayerId] = new List<string>();
                playedEntriesBySide[p.PlayerId] = new List<PlayEntry>();
                secretsFiredBySide[p.PlayerId] = 0;
                prevSecretCount[p.PlayerId] = p.SecretZone.Count;
            }

            var oppDeck = Simulation.Deck(record.Opponent).Cards;
            var sideRandom = new PolicyRandom(unchecked((ulong)record.Seed) ^ 0x485353494DUL);

            while (game.State != State.COMPLETE)
            {
                if (game.Turn > 200) throw new InvariantException("termination.turns", $"turn {game.Turn}");
                if (step >= 20000) throw new InvariantException("termination.actions", "20000 actions");
                Stopwatch swLegal = ProfileTimer.IsEnabled ? ProfileTimer.Start() : null;
                List<PlayerTask> legal = Simulation.Legal(game);
                ProfileTimer.Add("legal", swLegal);
                if (legal.Count == 0) throw new InvariantException("legal.empty", $"action {step}, turn {game.Turn}");

                Controller acting = game.CurrentPlayer;
                string actingSide = acting == game.Player1 ? "player" : "opponent";

                // 观测只在被抽样导出的局（oracle 桥接除外）构造：greedy/random 决策不读 obs，
                // 热路径上不再为每局分配公开观测/truth 大对象。
                HiddenObservation obs = null;
                HiddenTruth truth = null;
                bool needObs = lines != null || spec.Policy == "oracle";
                if (needObs)
                {
                    obs = HiddenObserver.Build(acting, playedBySide, secretsFiredBySide);
                    Controller opp = acting.Opponent;
                    truth = HiddenObserver.BuildTruth(opp, oppDeck, playedEntriesBySide[opp.PlayerId]);
                    // 控制体积：truth 只保留评测所需的牌组列表 + 已打出序列；当前手牌/牌库剩余不逐行写出。
                    truth.OpponentHand = new List<string>();
                    truth.OpponentDeckRemaining = new List<string>();
                }

                JsonElement oracleDecision = default;
                bool hasOracleDecision = false;

                int index;
                Stopwatch swDecide = ProfileTimer.IsEnabled ? ProfileTimer.Start() : null;
                try
                {
                    if (spec.Policy == "oracle")
                    {
                        // 逐步桥接：stdout 写出公开观测 + 合法动作，stdin 回传模型选择与决策明细。
                        (index, oracleDecision, hasOracleDecision) = OracleBridge.Decide(
                            record.Id, step, game.Turn, actingSide, obs, legal);
                    }
                    else
                    {
                        index = spec.Policy switch
                        {
                            "first" => 0,
                            "greedy" => GreedyPolicy.ChooseHidden(game, legal),
                            _ => sideRandom.Index(legal.Count)
                        };
                    }
                }
                catch (Exception policyError)
                {
                    result.Failure = "policy: " + policyError.GetType().Name + ": " + policyError.Message;
                    Console.Error.WriteLine($"[hidden] step={step} turn={game.Turn} side={actingSide} policy-error: {result.Failure}");
                    index = 0;
                }
                ProfileTimer.Add("decide", swDecide);
                if (index < 0 || index >= legal.Count) throw new InvariantException("replay.illegal", $"action {step}");
                PlayerTask task = legal[index];

                // 决策点：写出公开观测 + 模型决策明细（oracle 策略）。
                if (lines != null)
                {
                    Stopwatch swJson = ProfileTimer.IsEnabled ? ProfileTimer.Start() : null;
                    var line = new
                    {
                        gameId = record.Id,
                        decisionIndex = step,
                        turn = game.Turn,
                        playerSide = actingSide,
                        obs,
                        truth,
                        decision = hasOracleDecision ? oracleDecision : (object)null,
                    };
                    lines.Add(JsonSerializer.Serialize(line, Program.Json));
                    ProfileTimer.Add("obsJson", swJson);
                }

                if (task.PlayerTaskType == PlayerTaskType.PLAY_CARD && task.Source?.Card != null)
                {
                    result.PlayedCards++;
                    playedBySide[acting.PlayerId].Add(task.Source.Card.Id);
                    playedEntriesBySide[acting.PlayerId].Add(new PlayEntry { Turn = game.Turn, Id = task.Source.Card.Id });
                }

                Stopwatch swProc = ProfileTimer.IsEnabled ? ProfileTimer.Start() : null;
                if (!Simulation.Process(game, task)) throw new InvariantException("legal.rejected", $"action {step}");
                ProfileTimer.Add("process", swProc);

                // 奥秘触发计数：本方奥秘区数量减少即记一次触发/移除（不读 cardId）。
                foreach (Controller p in new[] { game.Player1, game.Player2 })
                {
                    int now = p.SecretZone.Count;
                    if (now < prevSecretCount[p.PlayerId]) secretsFiredBySide[p.PlayerId] += prevSecretCount[p.PlayerId] - now;
                    prevSecretCount[p.PlayerId] = now;
                }

                step++;
                decisions++;
            }
            result.Turns = game.Turn;
            result.Actions = step;
            result.Winner = game.Player1.PlayState == PlayState.WON ? 1 : game.Player2.PlayState == PlayState.WON ? 2 : 0;

            if (deck != null)
            {
                var oppPlayed = playedEntriesBySide[game.Player2.PlayerId].Select(e => e.Id).ToList();
                var deckRec = new
                {
                    gameId = record.Id,
                    heroId = record.Player,
                    opponentHeroId = record.Opponent,
                    opponentPlayed = oppPlayed,
                    turns = result.Turns,
                    truthOppDeck = oppDeck,
                };
                deck.Add(JsonSerializer.Serialize(deckRec, Program.Json));
            }
        }
        catch (Exception error)
        {
            result.Turns = game?.Turn ?? 0;
            result.Actions = step;
            string policyNote = result.Failure == null ? "" : result.Failure + "; ";
            result.Failure = policyNote + error.ToString();
        }
        return (result, lines, deck, decisions);
    }

    // 供 Program.cs 命令行入口聚合写出。
    public static HiddenStats Summarize(HiddenOptions o, HiddenRunOutput output)
    {
        int games = output.Results.Count;
        int failures = output.Results.Count(r => r.Failure != null);
        int winner1 = output.Results.Count(r => r.Winner == 1);
        int winner2 = output.Results.Count(r => r.Winner == 2);
        int draw = output.Results.Count(r => r.Winner == 0);
        double wallSeconds = output.WallMs / 1000.0;
        return new HiddenStats
        {
            Masked = true,
            Policy = o.Policy,
            Suite = o.Suite,
            Games = games,
            Decisions = (int)output.Decisions,
            PositionSamples = (int)output.Positions,
            Winner1 = winner1,
            Winner2 = winner2,
            Draw = draw,
            Failures = failures,
            WallSeconds = Math.Round(wallSeconds, 3),
            GamesPerSecond = wallSeconds > 0 ? Math.Round(games / wallSeconds, 3) : 0,
            Workers = o.Workers,
            ObsGames = Math.Min(o.ObsGames, games),
            ObsLines = output.ObsLineCount,
            PolicyRestriction = "hidden 策略只基于公开信息 + 己方手牌决策：不枚举对手手牌/牌库内容，不读取对手奥秘 cardId；obs 中对手手牌/牌库仅为张数，奥秘仅为数量与触发计数。",
            Note = "truth 字段仅供评测，不参与策略或训练；样本口径：决策样本=每局 actions 之和，局面样本=每局 turns 之和。",
        };
    }
}

public sealed class HiddenStats
{
    public bool Masked { get; set; }
    public string Policy { get; set; }
    public string Suite { get; set; }
    public int Games { get; set; }
    public int Decisions { get; set; }
    public int PositionSamples { get; set; }
    public int Winner1 { get; set; }
    public int Winner2 { get; set; }
    public int Draw { get; set; }
    public int Failures { get; set; }
    public double WallSeconds { get; set; }
    public double GamesPerSecond { get; set; }
    public int Workers { get; set; }
    public int ObsGames { get; set; }
    public int ObsLines { get; set; }
    public string PolicyRestriction { get; set; }
    public string Note { get; set; }
}

// ─────────────────────────────────────────────────────────────────────────────
// oracle/model 策略桥接：每步把公开观测 + 合法动作列表写到 stdout，
// 从 stdin 读取我方模型回传的选择索引与决策明细。引擎仍由 SoloStone 推进。
// ─────────────────────────────────────────────────────────────────────────────
internal static class OracleBridge
{
    static OracleBridge()
    {
        // 桥接协议统一 UTF-8（无 BOM）：后台重定向 stdio 时默认控制台代码页为 GBK，
        // 会把模型回传 JSON 中的中文/UTF-8 字节误解码导致 JsonException。
        try
        {
            var utf8 = new UTF8Encoding(false);
            Console.InputEncoding = utf8;
            Console.OutputEncoding = utf8;
        }
        catch { /* 重定向场景忽略 */ }
    }

    public static (int Index, JsonElement Decision, bool HasDecision) Decide(
        string gameId, int step, int turn, string side, HiddenObservation obs, List<PlayerTask> legal)
    {
        var request = new
        {
            phase = "decision",
            gameId,
            step,
            turn,
            side,
            obs,
            legal = legal.Select(LegalTask).ToList(),
        };
        lock (Console.Out)
        {
            Console.Out.WriteLine(JsonSerializer.Serialize(request, Program.Json));
            Console.Out.Flush();
        }
        string answer = Console.In.ReadLine();
        if (string.IsNullOrWhiteSpace(answer)) throw new InvariantException("oracle.empty", "bridge returned empty line");
        var resp = JsonSerializer.Deserialize<JsonElement>(answer, Program.Json);
        int index = resp.GetProperty("index").GetInt32();
        JsonElement decision = resp.TryGetProperty("decision", out var d) ? d : default;
        return (index, decision, true);
    }

    private static Dictionary<string, object> LegalTask(PlayerTask t)
    {
        var src = t.Source;
        var target = t.ActionTarget ?? t.Target;
        return new Dictionary<string, object>
        {
            ["type"] = t.PlayerTaskType.ToString(),
            ["sourceId"] = src?.Card?.Id,
            ["sourceName"] = src?.Card?.Name,
            ["targetId"] = target?.Card?.Id,
            ["targetName"] = target?.Card?.Name,
            ["chooseOne"] = (t is PlayCardTask play) ? play.ChooseOne : null,
        };
    }
}
