# 神代牌战 KAMIDAI · v5.5 双端发布物

**v5.5（每次自动更新发布 GitHub Release + 应用内自动更新下载）** 的可直接分发版本。云端 Release 资产命名为 `KAMIDAI-android.apk` 与 `KAMIDAI-web.zip`，本地构建为带版本号的 `KAMIDAI-v5.5-*`，均匹配应用内更新检查后缀规则。

| 文件 | 大小 | SHA256 | 用法 |
| --- | --- | --- | --- |
| `KAMIDAI-v5.5-android.apk` | 20,579,621 字节（约 19.63 MB） | `7FEA64F2303B16613C310344E92F4F8DACE7DDB923E0ED1CAE06551CD145F010` | Android 7.0+ 安装包（`versionCode 10` / `versionName 5.5-mobile`）；应用内主页检测到更新后由原生 DownloadManager 下载新 APK 并拉起安装。与旧版使用同一签名密钥，可直接覆盖安装。 |
| `KAMIDAI-v5.5-web.zip` | 20,394,001 字节（约 19.45 MB） | `749188600C770B62144E7A0167E38005E318EC6014E5BDF246168393CCA1E95C` | 网页版静态站点（165 个文件），解压到任意静态服务器根路径即可。 |

- GitHub 仓库：<https://github.com/Lucy2025-creator/kamidai> · Releases：<https://github.com/Lucy2025-creator/kamidai/releases>
- 每次自动更新（GitHub Actions 每日 20:00 UTC / 推送 main / 手动，或本地 `scripts/v5-auto-update.ps1`）都会构建双端并发布一个新的 Release。
- 本地预览：<http://127.0.0.1:5178/>。

## v5.5 相比 v5.4 的变化

- 新增 `src/v5/update.js`（检查最新 Release、比较发布时间/版本、封装原生下载或跳转 Release 页）与构建期注入 `__APP_VERSION__` / `__BUILD_TS__`。
- `V5Home.tsx` 主页：页脚「↻ 检查更新」按钮 + 发现新版本时的更新胶囊（显示新版本 tag、APK 大小，一键下载并安装）。
- `MainActivity.java`：`KamidaiApp.downloadUpdate(url, tag)` 原生下载 APK 并在下载完成后拉起安装，处理 Android 8+ 安装未知应用权限。
- `.github/workflows/hs-ladder-auto.yml`：每次触发都创建新 Release（`v5.5.0-build.<run>`，资产 `KAMIDAI-android.apk` + `KAMIDAI-web.zip`），新增 Linux 构建脚本 `scripts/build-android-ci.sh` 与提交入库的签名密钥 `android/kamidai-release.keystore`。
- 新增 `scripts/v5-publish-release.ps1` 并升级 `scripts/v5-auto-update.ps1`（爬取 → 训练 → 双端打包 → git 推送 → 发布 Release）。
- 版本号：`package.json 5.5.0`、`sw.js` 缓存 `kamidai-web-v55-mobile-1`、构建默认输出 `KAMIDAI-v5.5-*`。

---

# 神代牌战 KAMIDAI · v5.4 双端发布物（历史）

本目录是 **v5.4（炉石传说移动端 UI 全量重设计 / 远征模式 / 移动端深度适配）** 的可直接分发版本，请使用下列文件（v5.3 / v5.2 / v5.1 / v5.0 / v4.0 产物保留作历史对照）。

| 文件 | 大小 | SHA256 | 用法 |
| --- | --- | --- | --- |
| `KAMIDAI-v5.4-android.apk` | 20,571,429 字节（约 19.62 MB） | `3D3D8875680345270AF2AF9A800BD7C3AE3BEC3F5AA9066B7B5DD53372C546FA` | 传到 Android 手机，允许「安装未知来源应用」后点击安装。APK 内已包含全部网页资源、炉石实时天梯数据与英雄/卡面美术，离线可玩；支持横竖屏自由旋转（`fullSensor`）；新的天梯牌表可在连网时通过游戏内「检查最新牌表」获取。 |
| `KAMIDAI-v5.4-web.zip` | 20,391,625 字节（约 19.45 MB） | `C4BBC8464E423D01A6BB382CDBD53F022065C73F7021FF3001C88F723C9F013D` | 解压到任意静态网站**根路径**（Nginx/对象存储/Netlify/Vercel 等）即可访问（`v5/hs/*.json` 使用相对路径 `./v5/hs/` 加载，无需额外配置）。 |

- 网页目录版：`release/web/`（165 个文件，由 `scripts/build-web.ps1` 从 `dist/` 复制，含 `v5/hs/` 实时天梯数据与 `v5/hero_*.jpg`、`v5/art_*.jpg`）。
- 本地预览：<http://127.0.0.1:5178/>。

## v5.4 相比 v5.3 的变化

- **炉石风通用外框**：新增 `src/v5/ui/HsChrome.tsx`（`HsTopBar` 深木纹金边顶栏：段位徽章、玩家名、金币/奥术之尘/卡包资源胶囊、圆形返回钮、大标题+副标；`HsBottomNav` 底部五项导航：主页 / 对战 / 远征 / 收藏 / 开包，SVG 图标、金色激活辉光、角标）与 `src/v5/v5-hs.css`（约 1200 行，作为最后一个样式表加载以覆盖旧样式）。
- **大厅主页重做**：`V5Home.tsx` 重写为炉石移动端主界面——棋盘背景 + 指针视差、徽标标题、主视觉立绘牌匾（有存档时显示远征主将/幕/层/生命）、三枚大按钮（金色「对战模式」/ 紫色「新的远征」/ 绿色「继续远征」）、「更多模式」横向卷轴 6 块牌匾（标准·狂野 / 竞技场 / 酒馆乱斗 / 收藏与开包 / 牌组构筑 / 实时天梯）。
- **主将选择（远征）**：16 主将头像轮盘（原创主将 / 炉石英雄分隔，支持 ←/→ 与 Esc）、视差大立绘 + 角色故事 + 名牌、职业牌匾（定位、被动、状态标签）、英雄技能与起始遗物双小卡、起始固定牌组横滑预览、底部大金按钮「以「X」启程」+ 序号。
- **模式中心**：`V5Modes.jsx` 外壳改为 `hs-modes`（顶栏 + 金色缎带页签 6 个 + 木框滚动面板 + 底部导航）；手机上英雄选择改为横向滑卡、收藏网格 3 列、构筑牌组器单列、开包展示自适应；「对战」页签新增远征入口。
- **对局 HUD（炉石移动端布局）**：`V5Battle.tsx` 顶栏改为幕/场景/层数/棋盘 + 牌组·认输胶囊；新增对手牌库（左上）、左缘战报按钮、底部法力水晶托盘（含过载标签）、右下牌库堆、右缘椭圆「结束回合」按钮（可行动时绿色脉冲）；手牌椭圆托盘；对手手牌顶部探出；英雄区扩大随从通道与中线横幅；删除旧己方侧栏信息。
- **移动端深度适配**：三档断点（桌面 / 横屏手机 ≤560px 高（含 ≤400px 超矮屏）/ 竖屏手机 ≤760px、≤640px、≤360px）；`viewport-fit=cover` + 全量 Safe Area 变量（`--hs-st/sb/sl/sr`）覆盖顶栏、底栏、HUD 与浮层；触控目标 ≥42px、`touch-action: manipulation`、透明高亮；竖屏地图支持横纵平移；Android `screenOrientation` 改为 `fullSensor`；`sw.js` 缓存名升级为 `kamidai-web-v54-mobile-1`。
- **远征地图与浮层**：运行条改炉石木条（遗物横滑、自动换行）、地图画布木/金双框 + 羊皮纸做旧 + 加粗连线；奖励 / 营火 / 事件 / 商店 / 结算 / 牌组模态 / 开包统一为木框 + 羊皮纸 + 金色按钮风格；牌组模态桌面 6 列、竖屏 3 列、横屏 9 列。
- **测试与实测**：`node scripts/v5-test.mjs` **16,481 passed / 0 failed**；Edge headless CDP 实测 1680×960、1440×900、390×844、844×390 四档视口（首页 / 选将 / 地图 / 对局 / 触屏指针拖拽出牌 / 战报 / 牌组模态 / 放弃确认 / 模式中心 6 页签 / 收藏 / 构筑 / 开包 / 竞技场 / 乱斗 / 实时天梯），控制台 0 error。
- **版本号**：`versionName 5.4-mobile`，`versionCode 9`；构建脚本默认输出名为 `KAMIDAI-v5.4-web.zip` / `KAMIDAI-v5.4-android.apk`；`package.json` 5.4.0。

## 校验记录

- **APK**：`com.kamidai.game`，`versionName 5.4-mobile`，`versionCode 9`，`minSdk 24`（Android 7.0），`targetSdk 34`。`fullSensor` 横竖屏自由旋转；完全离线（WebView 从 APK 内 `assets/www/` 读取资源，包含 `v5/hs/*` 与 `v5/hero_*.jpg`）；使用项目本地开发签名密钥签名（v2 + v3 方案通过 `apksigner verify`），**不是应用商店签名**。上架前请用自己的私钥重新签名。
- APK 未在真机/模拟器上安装验证；已做结构、签名、入口与版本号检查（`aapt dump badging`：`versionCode 9` / `versionName 5.4-mobile`）。
- 网页端：`release/web/` 与 `release/KAMIDAI-v5.4-web.zip` 内容一致（165 个文件），含 `v5/hs/{env,catalog,stats,mastery,ladder}.json` 与 11 张英雄肖像；`index.html` 引用最新构建 `dist/assets/index-BzI7mAq9.css` + `index-DPD-Uc3J.js`。
- 浏览器实测（Edge headless CDP）：
  - 桌面 1680×960：大厅（顶部栏 0–52、主体两栏、底部导航 896–960，无横向溢出）；选将（轮盘 + 立绘 636×714 + 信息区）；地图（运行条 52 高、木金双框画布）；对局（顶栏、对手牌库、两条通道、中线、己方英雄、法力托盘、牌库堆、结束回合、手牌托盘全部在视口内不重叠）；模式中心 6 页签；收藏/开包/实时天梯面板；控制台 0 error。
  - 竖屏 390×844：大厅单列（立绘 366×228 + 三枚大按钮 + 模式横滑 + 底栏）；选将整块纵向滚动、底部启程按钮常驻；地图可横纵平移；对局 HUD 敌方英雄顶部、己方英雄底部居中、法力托盘与结束回合右侧、药水左列、牌库右下、手牌 5 张扇形贴底；成功通过合成 PointerEvent 拖拽出牌；牌组模态 3 列、开包、竞技场 4 列、乱斗、实时天梯排版正常。
  - 横屏 844×390：大厅两栏（立绘 213×179 + 按钮列 + 右侧模式架）；选将两栏；对局 HUD 紧凑版，触屏指针拖拽 1 费随从（1/2 荷）成功上阵；牌组模态 9×2。
  - 竖屏 844×390 → 横屏切换、开包（5 张卡 3+2 排布）、放弃确认弹窗，均正常渲染。
- 自动更新（v5.3 引入，保持不变）：`scripts/v5-auto-update.ps1` 每日 04:30 计划任务 `KAMIDAI-HSLadder-AutoUpdate`；`.github/workflows/hs-ladder-auto.yml` 每日 20:00 UTC 云端自动更新。

## 构建命令

```powershell
# 手动触发一次全自动更新（爬虫 → 训练 → 构建）
powershell -ExecutionPolicy Bypass -File scripts/v5-auto-update.ps1

# 仅爬取最新天梯牌表（旧入口 scripts/v5-hs-import.mjs 等价）
node scripts/v5-hs-ladder.mjs

# 构建网页端：dist/ + release/web/ + release/KAMIDAI-v5.4-web.zip
powershell -ExecutionPolicy Bypass -File scripts/build-web.ps1

# 构建 Android APK：自动 vite build + 复制 dist → android/assets/www + 签名
powershell -ExecutionPolicy Bypass -File scripts/build-android.ps1

# 规则内核回归 & 可解率模拟
node scripts/v5-test.mjs
node scripts/v5-solvability.mjs 32 all 0
node scripts/v5-balance.mjs
node scripts/v5-hs-train.mjs --gens 0 --games 48
```

## 历史产物

- `KAMIDAI-v5.3-android.apk` / `KAMIDAI-v5.3-web.zip`（v5.3 实时天梯牌表自动更新 + 炉石 11 位英雄，保留作历史对照）
- `KAMIDAI-v5.2-android.apk` / `KAMIDAI-v5.2-web.zip`（v5.2 移动端 HUD / 平衡校准 / 炉石全卡环境，保留作历史对照）
- `KAMIDAI-v5.1-android.apk` / `KAMIDAI-v5.1-web.zip`（v5.1 黑曜重制，保留作历史对照）
- `KAMIDAI-v5.0-android.apk` / `KAMIDAI-v5.0-web.zip`（v5.0 Redesign，保留作历史对照）
- v4.0 及更早产物见项目 `README.md` 历史章节。