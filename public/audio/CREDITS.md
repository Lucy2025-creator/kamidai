# 音频素材来源与许可（Audio Credits & Licenses）

本目录中的配乐与音效均来自明确采用自由许可（CC0 1.0 或 CC BY 4.0）的公开素材库，
原始文件下载后保存在仓库内，游戏离线运行时不再访问网络。
`src/ui/audio.ts` 仍保留原有的 WebAudio 程序化合成引擎：当某个文件缺失、无法解码或浏览器不支持时，
会自动回退到合成音，不会报错或中断游戏。

- **CC0 1.0**（公有领域贡献）：<https://creativecommons.org/publicdomain/zero/1.0/> — 可自由使用、修改、商用，无需署名（本项目仍在此列出作者以示感谢）。
- **CC BY 4.0**：<https://creativecommons.org/licenses/by/4.0/> — 必须署名；本项目未修改曲目文件本身（循环播放由播放器实现）。

修改说明：除下表明确注明“转换为 OGG / 截取”的文件外，其余文件均为原始文件直接使用。
使用方式中的 `sfx('名称')` 对应 `src/ui/audio.ts` 中的音效名。

---

## 一、背景音乐（`music/`）

| 文件 | 曲目 | 作者 | 来源 | 许可 | 用途 |
| --- | --- | --- | --- | --- | --- |
| `music/calm_hot_springs_town.ogg` | Hot Springs Town | Kistol | [OpenGameArt — Hot Springs Town](https://opengameart.org/content/hot-springs-town)（原文件 `hot_spring_town_1.ogg`，Ogg Vorbis 256 kbps VBR） | **CC0 1.0** | 平和/日常背景音乐：主页、远征地图、天梯、卡包、图鉴、成就、AI 实验室、复盘等非战斗界面（`shrine` / `onmyo` 主题）。 |
| `music/battle_epic_battle_j.ogg` | EpicBattle_J（loop version） | PeriTune（Sei Mutsuki） | [PeriTune — EpicBattle_J](https://peritune.com/blog/2021/09/16/epicbattle_j/)（官方循环包 <https://peritune.com/loop/PerituneMaterial_EpicBattle_J_loop.zip>，文件 `PerituneMaterial_EpicBattle_J_loop.ogg`） | **CC BY 4.0** | 战斗背景音乐：`screen-battle` 战斗界面（`blade` / `shinobi` 主题）。和风交响摇滚，BPM 150。 |
| `music/boss_kengeki.ogg` | Kengeki（loop version） | PeriTune（Sei Mutsuki） | [PeriTune — Kengeki](https://peritune.com/blog/2021/08/17/kengeki/)（官方循环包 <https://peritune.com/loop/PerituneMaterial_Kengeki_loop.zip>，文件 `PerituneMaterial_Kengeki_loop.ogg`） | **CC BY 4.0** | 首领战/高压战斗背景音乐（`oni` 主题）。和风硬摇滚，BPM 165。 |

### PeriTune 许可说明（重要）

PeriTune 于 2026 年 3 月调整了利用规约：**2026 年 2 月以前公开的乐曲继续适用 CC BY 4.0**，之后公开的乐曲改为站点自定义规约（见 [ご利用について](https://peritune.com/about/)）。
本项目选用的两首曲子分别首发于 **2021-09-16**（EpicBattle_J）与 **2021-08-17**（Kengeki），均适用 **CC BY 4.0**。使用时请保留以下署名：

> "EpicBattle_J" and "Kengeki" by PeriTune (Sei Mutsuki) — https://peritune.com/ — licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Loop versions used as-is; no changes were made.

---

## 二、音效（`sfx/`）

### 2.1 Kenney（CC0 1.0）

所有 Kenney 素材包均随附 `License.txt`，声明为 **Creative Commons Zero (CC0)**，可商用、无需署名（自愿署名 "Kenney / www.kenney.nl"）。

| 文件 | 原文件 | 素材包（来源） | 许可 | 用途 |
| --- | --- | --- | --- | --- |
| `sfx/click_1.ogg` | `click_001.ogg` | [Interface Sounds](https://kenney.nl/assets/interface-sounds) | CC0 1.0 | `sfx('click')` 界面点击（变体 1） |
| `sfx/click_2.ogg` | `click_003.ogg` | [Interface Sounds](https://kenney.nl/assets/interface-sounds) | CC0 1.0 | `sfx('click')` 界面点击（变体 2） |
| `sfx/select.ogg` | `select_002.ogg` | [Interface Sounds](https://kenney.nl/assets/interface-sounds) | CC0 1.0 | `sfx('select')` 选择卡牌/英雄/选项 |
| `sfx/error.ogg` | `error_006.ogg` | [Interface Sounds](https://kenney.nl/assets/interface-sounds) | CC0 1.0 | `sfx('error')` 非法操作/能量不足提示 |
| `sfx/hover.ogg` | `rollover2.ogg` | [UI Audio](https://kenney.nl/assets/ui-audio) | CC0 1.0 | `sfx('hover')` 悬停 |
| `sfx/step.ogg` | `footstep04.ogg` | [RPG Audio](https://kenney.nl/assets/rpg-audio) | CC0 1.0 | `sfx('step')` 脚步（保留音效名） |
| `sfx/hit_1.ogg` | `impactPunch_medium_000.ogg` | [Impact Sounds](https://kenney.nl/assets/impact-sounds) | CC0 1.0 | `sfx('hit')` 普通打击（变体 1） |
| `sfx/hit_2.ogg` | `impactPunch_medium_001.ogg` | [Impact Sounds](https://kenney.nl/assets/impact-sounds) | CC0 1.0 | `sfx('hit')` 普通打击（变体 2） |
| `sfx/heavy_1.ogg` | `impactPunch_heavy_000.ogg` | [Impact Sounds](https://kenney.nl/assets/impact-sounds) | CC0 1.0 | `sfx('heavy')` 重击（变体 1） |
| `sfx/heavy_2.ogg` | `impactPunch_heavy_001.ogg` | [Impact Sounds](https://kenney.nl/assets/impact-sounds) | CC0 1.0 | `sfx('heavy')` 重击（变体 2） |
| `sfx/draw.ogg` | `card-slide-2.ogg` | [Casino Audio](https://kenney.nl/assets/casino-audio) | CC0 1.0 | `sfx('draw')` 抽牌/洗牌 |
| `sfx/pack_open.ogg` | `cards-pack-open-2.ogg` | [Casino Audio](https://kenney.nl/assets/casino-audio) | CC0 1.0 | `sfx('pack')` / `sfx('open')` 开启卡包 |

作者：Kenney（Kenney Vleugels，<https://www.kenney.nl>）。

### 2.2 OpenGameArt（CC0 1.0）

| 文件 | 原文件 | 素材包 / 作者 | 来源 | 许可 | 用途 |
| --- | --- | --- | --- | --- | --- |
| `sfx/slash_1.ogg` | `sword.2.ogg` | 20 Sword Sound Effects (Attacks and Clashes) — StarNinjas | [OpenGameArt](https://opengameart.org/content/20-sword-sound-effects-attacks-and-clashes) | CC0 1.0 | `sfx('slash')` / `sfx('attack')` 刀光攻击（变体 1） |
| `sfx/slash_2.ogg` | `sword.5.ogg` | 20 Sword Sound Effects (Attacks and Clashes) — StarNinjas | [OpenGameArt](https://opengameart.org/content/20-sword-sound-effects-attacks-and-clashes) | CC0 1.0 | `sfx('slash')` / `sfx('attack')` 刀光攻击（变体 2） |
| `sfx/shield_1.ogg` | `sword_clash.3.ogg` | 20 Sword Sound Effects (Attacks and Clashes) — StarNinjas | [OpenGameArt](https://opengameart.org/content/20-sword-sound-effects-attacks-and-clashes) | CC0 1.0 | `sfx('shield')` 护盾/格挡（变体 1） |
| `sfx/shield_2.ogg` | `sword_clash.5.ogg` | 20 Sword Sound Effects (Attacks and Clashes) — StarNinjas | [OpenGameArt](https://opengameart.org/content/20-sword-sound-effects-attacks-and-clashes) | CC0 1.0 | `sfx('shield')` 护盾/格挡（变体 2） |
| `sfx/death.ogg` | `creature_die_01.ogg` | 80 CC0 RPG SFX — rubberduck | [OpenGameArt](https://opengameart.org/content/80-cc0-rpg-sfx) | CC0 1.0 | `sfx('death')` 单位死亡 |
| `sfx/coin.ogg` | `item_coins_01.ogg` | 80 CC0 RPG SFX — rubberduck | [OpenGameArt](https://opengameart.org/content/80-cc0-rpg-sfx) | CC0 1.0 | `sfx('coin')` 获得能量/灵玉/金币 |
| `sfx/poison.ogg` | `creature_slime_02.ogg` | 80 CC0 RPG SFX — rubberduck | [OpenGameArt](https://opengameart.org/content/80-cc0-rpg-sfx) | CC0 1.0 | `sfx('poison')` 中毒/毒伤 |
| `sfx/reveal_1.ogg` | `item_gem_01.ogg` | 80 CC0 RPG SFX — rubberduck | [OpenGameArt](https://opengameart.org/content/80-cc0-rpg-sfx) | CC0 1.0 | `sfx('reveal', rarity)` 揭晓普通/稀有卡（rarity < 2） |
| `sfx/reveal_2.ogg` | `item_gem_03.ogg` | 80 CC0 RPG SFX — rubberduck | [OpenGameArt](https://opengameart.org/content/80-cc0-rpg-sfx) | CC0 1.0 | `sfx('reveal', rarity)` 揭晓高稀有卡（rarity ≥ 2） |
| `sfx/thunder.ogg` | `sfx100v2_thunder_01.ogg` | 100 CC0 SFX #2 — rubberduck | [OpenGameArt](https://opengameart.org/content/100-cc0-sfx-2) | CC0 1.0 | `sfx('thunder')` 雷击（**截取前 2.6 秒并加 0.7 秒淡出**，转 OGG） |
| `sfx/summon.ogg` | `magical_1.ogg` | Magic Spell SFX — JaggedStone | [OpenGameArt](https://opengameart.org/content/magic-spell-sfx) | CC0 1.0 | `sfx('summon')` 召唤式神 |
| `sfx/fire.ogg` | `105016__julien-matthey__jm-fx-fireball-01.wav` | Fireball — Julien Matthey | [OpenGameArt](https://opengameart.org/content/fireball-1) | CC0 1.0 | `sfx('fire')` 火焰/灼烧（**WAV → OGG Vorbis q5**） |
| `sfx/ice.ogg` | `freeze.wav` | Freeze Spell — artisticdude | [OpenGameArt](https://opengameart.org/content/freeze-spell-0) | CC0 1.0 | `sfx('ice')` 冰霜/冻结（**WAV → OGG Vorbis q5**） |
| `sfx/heal.ogg` | `Cure2.wav` | Cure Magic — Someoneman | [OpenGameArt](https://opengameart.org/content/cure-magic) | CC0 1.0 | `sfx('heal')` 治疗（**WAV → OGG Vorbis q5**） |
| `sfx/play.ogg` | `battle/sword-unsheathe2.wav` | RPG Sound Pack — artisticdude | [OpenGameArt](https://opengameart.org/content/rpg-sound-pack) | CC0 1.0 | `sfx('play')` 拔刀/进入战斗（**WAV → OGG Vorbis q5**） |
| `sfx/upgrade.ogg` | `power_up_sound_v3.ogg` | Power-Up Sound Effects — Spring Spring | [OpenGameArt](https://opengameart.org/content/power-up-sound-effects) | CC0 1.0 | `sfx('upgrade')` 升级/修行/磨砺 |
| `sfx/victory.ogg` | `winfretless.ogg` | Win Jingle — Fupi | [OpenGameArt](https://opengameart.org/content/win-jingle) | CC0 1.0 | `sfx('victory')` / `sfx('winFight')` 战斗胜利 |
| `sfx/defeat.ogg` | `Game Over II ~ v1.ogg` | Game Over Theme II — CleytonKauffman | [OpenGameArt](https://opengameart.org/content/game-over-theme-ii) | CC0 1.0 | `sfx('defeat')` 战斗失败 |
| `sfx/achievement.ogg` | `achievement.wav` | Achievement — mdkieran | [OpenGameArt](https://opengameart.org/content/achievement) | CC0 1.0 | `sfx('achievement')` 成就解锁（**WAV → OGG Vorbis q5**） |

> 以上 OpenGameArt 条目在各自页面均标注 License(s): CC0。CC0 不要求署名，此处仍完整列出作者与出处。

---

## 三、运行时行为与回退

- 配乐由 HTMLAudioElement 循环播放，切换场景（战斗 / 非战斗）或调用 `setMusicTheme` 时做约 0.9 秒交叉淡入淡出；首次用户手势（点击/按键）后才开始播放，音量随设置里的“音乐音量”滑杆变化。三条曲目按实测响度在运行时做了不同增益配平（不改文件本身）。
- 音效按名字映射到上表文件，同名音效带多文件变体时轮换播放；卡牌揭晓按稀有度选不同文件。
- 任何文件 404、解码失败、浏览器不支持 Ogg Vorbis 或音频 API 不可用时，`src/ui/audio.ts` 会自动回退到原有 WebAudio 程序化合成音效/配乐，不会抛出异常。
- 新增素材时请同步更新本文件：记录 文件 → 来源 URL → 作者 → 许可 → 用途。
