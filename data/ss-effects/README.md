# data/ss-effects —— SoloStone 权威效果覆盖

这里的 JSON 由「按 SabberStone 语义移植」的分桶任务产出，再由 `scripts/ss-port.mjs` 应用到
`src/v5/hs-full-data.js`（与编译器产物合并，覆盖优先）。

## 为什么要有这一层

`scripts/hs-compile.mjs` 靠中文卡面文本猜效果，遇到复杂牌会失配。v6.6 起改为：
**以 SoloStone（SabberStoneCore）的 C# 卡定义/任务实现为唯一权威**，逐卡把 effects 写死。

## 文件格式

```json
{
  "meta": { "bucket": "battlecry-deathrattle", "source": "third_party/SoloStone/engine/SabberStoneCore/src/CardSets/*.cs", "author": "bucket-b1" },
  "cards": {
    "hs_at_001": {
      "hsId": "AT_001",
      "effects": [{ "op": "damage", "t": "anyMinion", "v": 8, "trigger": "spell" }],
      "target": "anyMinion",
      "kw": ["TAUNT"],
      "note": "PowerTask = new DamageTask(8, EntityType.TARGET, true)"
    }
  }
}
```

- key 用本地 id（`hs_` + hsId 小写）；`hsId` 必须与 `src/v5/hs-full-data.js` 一致，否则 ss-port 报错。
- `effects` 里每个元素 = 一个 op，字段语义见 `src/v5/engine.js` 的 `resolveOnce`（`op/t/v/trigger/x/cond/times` 等）。
- 只能用引擎已有的 op；需要新 op 时写进 `data/ss-effects/_needs-ops.json`（见下），不要硬编造 op 名。

## 需要新 op 时

```json
{ "ops": [ { "op": "adapt", "why": "AdaptTask", "cards": ["hs_ung_999"], "semantics": "三选一：+1/+1、圣盾、嘲讽…" } ] }
```
ss-port 会把这类列进校验报告，由引擎桶统一实现后再回来写覆盖。

## 命令

```powershell
node scripts/hs-compile.mjs      # 编译器先产出基线
node scripts/ss-port.mjs         # 应用覆盖 + 校验（--check 只校验）
```
