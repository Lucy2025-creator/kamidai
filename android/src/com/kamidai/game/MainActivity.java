package com.kamidai.game;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import org.json.JSONArray;
import org.json.JSONObject;
import org.mozilla.javascript.Context;
import org.mozilla.javascript.Scriptable;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * KAMIDAI v6 · 原生 Android 客户端（纯 Java Canvas 绘制 + Rhino 运行对局引擎与专家 AI）
 * 不嵌入 WebView：棋牌、卡面、拖拽、提示、牌组、AI 胜率/推荐/代打全部由原生视图完成。
 */
public class MainActivity extends Activity {
  private GameView view;
  private Engine engine;

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    try {
      engine = new Engine(getAssets());
      engine.call("KMR.heroes()");
    } catch (Throwable t) { t.printStackTrace(); }
    view = new GameView(this, engine);
    setContentView(view);
  }

  @Override public void onBackPressed() {
    if (view != null && view.handleBack()) return;
    super.onBackPressed();
  }

  @Override protected void onDestroy() { super.onDestroy(); }
}

/** Rhino 引擎封装：每次调用 enter/exit Context，作用域常驻。 */
class Engine {
  private final Scriptable scope;
  private final org.mozilla.javascript.ContextFactory factory = new org.mozilla.javascript.ContextFactory();

  Engine(android.content.res.AssetManager assets) {
    Scriptable sc = null;
    try {
      String src = readAsset(assets, "kmr-bundle-es5.js");
      Context cx = factory.enterContext();
      try {
        cx.setLanguageVersion(Context.VERSION_ES6);
        cx.setOptimizationLevel(-1);
        sc = cx.initStandardObjects();
        cx.evaluateString(sc, "var __nlog=[]; function print(x){__nlog.push(String(x));}", "boot", 1, null);
        cx.evaluateString(sc, src, "kmr-bundle", 1, null);
      } finally { Context.exit(); }
    } catch (Throwable t) { t.printStackTrace(); sc = null; }
    scope = sc;
  }

  private static String readAsset(android.content.res.AssetManager am, String name) throws Exception {
    InputStream in = am.open(name);
    BufferedReader br = new BufferedReader(new InputStreamReader(in, "UTF-8"));
    StringBuilder sb = new StringBuilder();
    char[] buf = new char[16384]; int n;
    while ((n = br.read(buf)) > 0) sb.append(buf, 0, n);
    br.close();
    return sb.toString();
  }

  synchronized String call(String js) {
    if (scope == null) return "";
    Context cx = factory.enterContext();
    try {
      cx.setLanguageVersion(Context.VERSION_ES6);
      cx.setOptimizationLevel(-1);
      Object r = cx.evaluateString(scope, js, "call", 1, null);
      return r == null ? "" : String.valueOf(r);
    } catch (Throwable t) {
      t.printStackTrace();
      return "";
    } finally { Context.exit(); }
  }

  static String q(String s) { return JSONObject.quote(s == null ? "" : s); }
}

class GameView extends View {
  private final Engine E;
  private final Handler UI = new Handler(Looper.getMainLooper());
  private final Paint P = new Paint(Paint.ANTI_ALIAS_FLAG);
  private final Paint TP = new Paint(Paint.ANTI_ALIAS_FLAG);
  private final Map<String, Bitmap> bmpCache = new HashMap<>();
  private final Map<String, RectF> hit = new LinkedHashMap<>();
  private final Map<String, RectF> handRects = new LinkedHashMap<>();
  private final Map<String, RectF> targetRects = new LinkedHashMap<>();
  private final Map<String, RectF> homeHeroRects = new LinkedHashMap<>();

  private int W, H;
  private float d;
  private boolean loading = true;
  private int screen = 0; // 0 home, 1 battle
  private JSONArray heroes = new JSONArray();
  private int heroIdx = 0, enemyIdx = 1;
  private RectF rStart = new RectF(), rEnd = new RectF();
  private JSONObject snap = null, popup = null, popupCard = null;
  private Bitmap popupBmp = null;
  private String message = "";
  private long messageAt = 0;
  private boolean showDeck = false;
  private JSONArray deckList = new JSONArray();
  private int deckPage = 0;

  // interaction
  private int dragKind = 0; // 1 hand, 2 minion attack, 3 hero attack
  private int dragIndex = -1, dragUid = -1;
  private float downX, downY, dragX, dragY;
  private boolean dragging = false;
  private long downAt = 0;
  private Runnable longPress = null;
  private boolean longPressed = false;
  private String selectedAtk = null; // "minion:player:uid" / "hero:player"
  private int selectedHand = -1;
  private boolean powerSelect = false;
  private String legalTargetsKey = null;
  private List<String> activeTargets = new ArrayList<>();
  private float winrate = -1f;
  private String recommend = "";
  private boolean autoPlay = false;
  private boolean busy = false;
  private boolean enemyRunning = false;
  private boolean autoQueued = false;
  private int gen = 0;
  private float animT = 0;

  public GameView(android.content.Context ctx, Engine engine) {
    super(ctx);
    E = engine;
    d = ctx.getResources().getDisplayMetrics().density;
    TP.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
    String hs = E.call("KMR.heroes()");
    try { heroes = new JSONArray(hs); } catch (Exception e) { heroes = new JSONArray(); }
    if (heroes.length() > 1) enemyIdx = (int) (Math.random() * heroes.length());
    if (enemyIdx == heroIdx) enemyIdx = (enemyIdx + 1) % Math.max(1, heroes.length());
    UI.postDelayed(new Runnable() { public void run() { invalidate(); } }, 60);
  }

  // ------------------------------------------------------------------ assets
  Bitmap asset(String path) {
    Bitmap b = bmpCache.get(path);
    if (b != null) return b;
    try { InputStream in = getContext().getAssets().open("www/v5/" + path); b = BitmapFactory.decodeStream(in); in.close(); } catch (Throwable t) { b = null; }
    if (b != null) {
      if (bmpCache.size() > 220) { // 简单限容：清掉卡面缓存，保留常用
        List<String> rm = new ArrayList<>();
        for (String k : bmpCache.keySet()) if (k.startsWith("cardart/")) rm.add(k);
        for (String k : rm) bmpCache.remove(k);
      }
      bmpCache.put(path, b);
    }
    return b;
  }
  Bitmap heroBmp(String heroId) { return asset("hero_" + heroId + ".jpg"); }
  Bitmap faceBmp(String cardId) {
    if (cardId == null) return null;
    String id = cardId.replace("+", "");
    if (id.startsWith("hs_")) { Bitmap b = asset("cardart/" + id + ".webp"); if (b != null) return b; }
    return null;
  }
  Bitmap fallbackArt(String cls, String type) {
    Bitmap b = asset("art_" + cls + "_" + type + ".jpg");
    if (b == null) b = asset("art_neutral_minion.jpg");
    return b;
  }

  // ------------------------------------------------------------------ helpers
  void toast(String s) { message = s == null ? "" : s; messageAt = System.currentTimeMillis(); }
  JSONObject obj(JSONObject o, String k) { return o == null ? null : o.optJSONObject(k); }
  JSONArray arr(JSONObject o, String k) { return o == null ? null : o.optJSONArray(k); }
  JSONObject player() { return obj(snap, "player"); }
  JSONObject enemy() { return obj(snap, "enemy"); }
  boolean myTurn() { return snap != null && snap.optBoolean("myTurn", false) && snap.optString("winner", "").isEmpty(); }
  String winner() { return snap == null ? "" : snap.optString("winner", ""); }

  void refreshSnap() {
    String s = E.call("KMR.snap()");
    try { snap = new JSONObject(s); } catch (Exception e) { snap = null; }
    if (snap == null || snap.has("error")) { snap = null; return; }
    if (!myTurn()) { selectedAtk = null; selectedHand = -1; powerSelect = false; legalTargetsKey = null; activeTargets.clear(); }
    invalidate();
    if (myTurn() && !autoPlay) calcWinrateAndRec();
    if (myTurn() && autoPlay && !busy && !enemyRunning) queueAuto(30);
    if (winner() != null && !winner().isEmpty()) { autoPlay = false; }
  }

  void queueAuto(int delay) {
    if (autoQueued || !autoPlay) return;
    autoQueued = true;
    final int g = gen;
    UI.postDelayed(new Runnable() { public void run() {
      autoQueued = false;
      if (g != gen || !autoPlay) return;
      autoTick();
    } }, delay);
  }

  void calcWinrateAndRec() {
    final String w = E.call("KMR.winrate(70)");
    try { winrate = Float.parseFloat(w); } catch (Exception e) { winrate = -1; }
    final String r = E.call("KMR.recommend(110)");
    try { recommend = new JSONObject(r).optString("text", ""); } catch (Exception e) { recommend = ""; }
    invalidate();
  }

  void startBattle() {
    JSONObject ph = heroes.optJSONObject(heroIdx), eh = heroes.optJSONObject(enemyIdx);
    String hid = ph != null ? ph.optString("id", "warrior") : "warrior";
    String eid = eh != null ? eh.optString("id", "mage") : "mage";
    if (hid.equals(eid)) eid = "mage".equals(hid) ? "warrior" : "mage";
    long seed = (System.currentTimeMillis() ^ (long) (Math.random() * 0x7fffffffL)) & 0x7fffffffL;
    E.call("KMR.start(" + Engine.q(hid) + "," + Engine.q(eid) + "," + seed + ")");
    gen++; autoQueued = false;
    screen = 1; selectedAtk = null; selectedHand = -1; powerSelect = false; autoPlay = false; enemyRunning = false; busy = false; showDeck = false; popup = null;
    winrate = -1; recommend = "";
    refreshSnap();
  }

  void doEndTurn() {
    if (!myTurn() || enemyRunning) return;
    selectedAtk = null; selectedHand = -1; powerSelect = false; activeTargets.clear(); legalTargetsKey = null;
    String r = E.call("KMR.endTurn()");
    try { String m = new JSONObject(r).optString("msg", ""); if (m.length() > 0) toast(m); } catch (Exception e) {}
    refreshSnap();
    startEnemyTurns();
  }

  void startEnemyTurns() {
    if (enemyRunning) return;
    enemyRunning = true;
    final int g = gen;
    UI.postDelayed(new Runnable() { public void run() { if (g == gen && enemyRunning) enemyTick(); } }, 320);
  }

  void enemyTick() {
    final int g = gen;
    if (g != gen || screen != 1) { enemyRunning = false; return; }
    if (winner() != null && !winner().isEmpty()) { enemyRunning = false; refreshSnap(); return; }
    JSONObject st = null;
    try { st = new JSONObject(E.call("KMR.snap()")); } catch (Exception e) {}
    if (st == null || !"enemy".equals(st.optString("active", ""))) { enemyRunning = false; refreshSnap(); return; }
    final String r = E.call("KMR.enemyStep()");
    boolean done = false;
    try { JSONObject o = new JSONObject(r); done = o.optBoolean("done", false); String m = o.optString("msg", ""); if (m.length() > 0) toast(m); } catch (Exception e) {}
    refreshSnapLight();
    if (done) {
      enemyRunning = false;
      UI.postDelayed(new Runnable() { public void run() { if (g == gen) refreshSnap(); } }, 420);
    } else {
      UI.postDelayed(new Runnable() { public void run() { if (g == gen && enemyRunning) enemyTick(); } }, 520);
    }
  }

  void refreshSnapLight() {
    String s = E.call("KMR.snap()");
    try { snap = new JSONObject(s); } catch (Exception e) {}
    invalidate();
  }

  void autoTick() {
    final int g = gen;
    if (!autoPlay || screen != 1 || !myTurn() || busy || enemyRunning || g != gen) return;
    busy = true;
    final String r = E.call("KMR.expert(150)");
    busy = false;
    if (g != gen) return;
    String act = "end", msg = "";
    try { JSONObject o = new JSONObject(r); act = o.optString("action", "end"); msg = o.optString("msg", ""); } catch (Exception e) {}
    if (msg.length() > 0) toast(msg);
    if ("end".equals(act) || winner().length() > 0) {
      if (winner().length() > 0) { autoPlay = false; refreshSnap(); return; }
      refreshSnapLight();
      UI.postDelayed(new Runnable() { public void run() { if (g == gen && autoPlay) doEndTurn(); } }, 380);
    } else {
      refreshSnapLight();
      queueAuto(420);
    }
  }

  void gatherTargets() {
    targetRects.clear(); activeTargets.clear();
    if (snap == null) return;
    JSONArray pArr = arr(player(), "hand");
    if (selectedHand >= 0 && pArr != null && selectedHand < pArr.length()) {
      JSONObject c = pArr.optJSONObject(selectedHand);
      JSONArray tk = arr(c, "targetKeys");
      if (tk != null) for (int i = 0; i < tk.length(); i++) activeTargets.add(tk.optString(i));
    }
    if (powerSelect) {
      JSONArray tk = arr(player(), "hpTargets");
      if (tk != null) for (int i = 0; i < tk.length(); i++) activeTargets.add(tk.optString(i));
    }
    if (selectedAtk != null) {
      JSONObject am = obj(player(), "atkMap");
      JSONArray tk = am == null ? null : am.optJSONArray(selectedAtk);
      if (tk != null) for (int i = 0; i < tk.length(); i++) activeTargets.add(tk.optString(i));
    }
  }

  void clearSelection() { selectedAtk = null; selectedHand = -1; powerSelect = false; activeTargets.clear(); }

  // ------------------------------------------------------------------ touch
  @Override public boolean onTouchEvent(MotionEvent ev) {
    if (loading) return true;
    if (screen == 1 && snap == null) {
      refreshSnap();
      return true;
    }
    float x = ev.getX(), y = ev.getY();
    int act = ev.getActionMasked();
    if (screen == 0) return touchHome(ev, act, x, y);
    return touchBattle(ev, act, x, y);
  }

  boolean touchHome(MotionEvent ev, int act, float x, float y) {
    if (act == MotionEvent.ACTION_UP) {
      if (rStart.contains(x, y)) {
        if (heroIdx >= heroes.length()) heroIdx = 0;
        if (enemyIdx >= heroes.length() || enemyIdx == heroIdx) enemyIdx = (heroIdx + 1) % Math.max(1, heroes.length());
        startBattle();
        return true;
      }
      for (Map.Entry<String, RectF> e : homeHeroRects.entrySet()) {
        if (e.getValue().contains(x, y)) { heroIdx = Integer.parseInt(e.getKey()); invalidate(); return true; }
      }
    }
    return true;
  }

  boolean touchBattle(MotionEvent ev, int act, float x, float y) {
    if (act == MotionEvent.ACTION_DOWN) {
      downX = x; downY = y; dragX = x; dragY = y; dragging = false; longPressed = false; downAt = System.currentTimeMillis();
      if (popup != null) { popup = null; popupCard = null; popupBmp = null; invalidate(); return true; }
      if (showDeck) { showDeck = false; invalidate(); return true; }
      // 按钮
      RectF rb = hit.get("btn:deck");
      if (rb != null && rb.contains(x, y)) { deckList = safeArr(E.call("KMR.deckView()")); showDeck = true; deckPage = 0; invalidate(); return true; }
      rb = hit.get("btn:menu");
      if (rb != null && rb.contains(x, y)) { goHome(); return true; }
      rb = hit.get("btn:auto");
      if (rb != null && rb.contains(x, y)) { autoPlay = !autoPlay; if (autoPlay) { clearSelection(); autoTick(); } invalidate(); return true; }
      if (rEnd.contains(x, y)) { doEndTurn(); return true; }
      rb = hit.get("btn:again");
      if (rb != null && rb.contains(x, y)) { startBattle(); return true; }
      if (winner().length() > 0) return true;

      // 手牌 / 随从 / 英雄交互
      int handI = -1;
      for (Map.Entry<String, RectF> e : handRects.entrySet()) if (e.getValue().contains(x, y)) handI = Integer.parseInt(e.getKey());
      if (handI >= 0) {
        dragKind = 1; dragIndex = handI; dragUid = -1;
        scheduleLongPress("hand:" + handI);
        return true;
      }
      String heroKey = null;
      for (Map.Entry<String, RectF> e : targetRects.entrySet()) if (e.getValue().contains(x, y)) heroKey = e.getKey();
      if (heroKey != null && heroKey.startsWith("minion:player:")) {
        JSONArray pb = arr(player(), "board");
        JSONObject mu = findUid(pb, uidOf(heroKey));
        if (mu != null && mu.optBoolean("canAtk", false) && myTurn()) {
          dragKind = 2; dragIndex = -1; dragUid = uidOf(heroKey); scheduleLongPress("unit:" + heroKey); return true;
        }
        if (mu != null) { scheduleLongPress("unit:" + heroKey); return true; }
      }
      if (heroKey != null && heroKey.equals("hero:player")) {
        JSONObject wp = obj(player(), "weapon"); JSONObject am = obj(player(), "atkMap");
        if (wp != null && am != null && am.has("hero:player") && myTurn()) { dragKind = 3; dragIndex = -1; dragUid = -1; scheduleLongPress("unit:hero:player"); }
        else { scheduleLongPress("unit:hero:player"); }
        return true;
      }
      if (heroKey != null) {
        // 对方随从/英雄：没有选中手牌或攻击者时只支持长按查看描述
        scheduleLongPress("unit:" + heroKey);
        tapTargetKey(heroKey);
        return true;
      }
      // 点击目标判定（选中手牌 / 英雄技能 / 已选攻击者后的点击）
      if (heroKey != null) { tapTargetKey(heroKey); return true; }
      rb = hit.get("power:player");
      if (rb != null && rb.contains(x, y)) {
        JSONObject hp = obj(player(), "heroPower");
        if (hp != null && hp.optBoolean("usable", false) && myTurn()) {
          if (hp.optBoolean("target", false)) {
            JSONArray tk = arr(player(), "hpTargets");
            if (tk != null && tk.length() == 1) powerOn(tk.optString(0));
            else { powerSelect = true; selectedHand = -1; selectedAtk = null; gatherTargets(); toast("选择英雄技能的目标"); invalidate(); }
          } else powerOn(null);
        } else toast(hp != null && hp.optBoolean("used", false) ? "本回合已使用过英雄技能" : "法力水晶不足");
        return true;
      }
      // 点英雄技能等空白取消选择
      if (selectedHand >= 0 || selectedAtk != null || powerSelect) { clearSelection(); invalidate(); }
      return true;
    }
    if (act == MotionEvent.ACTION_MOVE) {
      dragX = x; dragY = y;
      if (!dragging && dragKind != 0 && Math.hypot(x - downX, y - downY) > 8 * d) {
        dragging = true; longPressed = true; stopLongPress();
        if (dragKind == 1) {
          JSONObject c = arr(player(), "hand") == null ? null : arr(player(), "hand").optJSONObject(dragIndex);
          JSONArray tk = c == null ? null : arr(c, "targetKeys");
          activeTargets.clear();
          if (tk != null) for (int i = 0; i < tk.length(); i++) activeTargets.add(tk.optString(i));
        } else if (dragKind == 2 && dragUid >= 0) {
          JSONObject am = obj(player(), "atkMap"); JSONArray tk = am == null ? null : am.optJSONArray("minion:player:" + dragUid);
          activeTargets.clear(); if (tk != null) for (int i = 0; i < tk.length(); i++) activeTargets.add(tk.optString(i));
        } else if (dragKind == 3) {
          JSONObject am = obj(player(), "atkMap"); JSONArray tk = am == null ? null : am.optJSONArray("hero:player");
          activeTargets.clear(); if (tk != null) for (int i = 0; i < tk.length(); i++) activeTargets.add(tk.optString(i));
        }
      }
      if (dragging) invalidate();
      return true;
    }
    if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) {
      stopLongPress();
      if (dragKind == 0) return true;
      int dk = dragKind, di = dragIndex, du = dragUid;
      dragKind = 0; dragIndex = -1; dragUid = -1; activeTargets.clear();
      if (act == MotionEvent.ACTION_CANCEL) { dragging = false; invalidate(); return true; }
      if (!dragging) {
        if (!longPressed && System.currentTimeMillis() - downAt < 380) tapUnit(dk, di, du);
        dragging = false; invalidate(); return true;
      }
      dragging = false;
      String best = nearestTarget(x, y, 26 * d);
      if (dk == 1) {
        JSONObject c = arr(player(), "hand").optJSONObject(di);
        if (c == null) return true;
        boolean needTarget = c.optBoolean("needTarget", false);
        String type = c.optString("type", "");
        if (best != null) { tryPlay(di, best, "minion".equals(type) ? boardPosAt(x) : -1); return true; }
        if ("minion".equals(type) && myTurn()) {
          // 松手在己方半场（中线以下）
          RectF lane = hit.get("zone:play");
          if (lane != null && y > lane.top && y < lane.bottom) { tryPlay(di, null, boardPosAt(x)); return true; }
        }
        if (!needTarget && myTurn()) { tryPlay(di, null, "minion".equals(type) ? boardPosAt(x) : -1); return true; }
        invalidate(); return true;
      }
      if (dk == 2 || dk == 3) {
        if (best != null) tryAttack(dk == 3 ? "hero" : "minion", du, best);
        invalidate(); return true;
      }
      return true;
    }
    return true;
  }

  void scheduleLongPress(final String what) {
    stopLongPress();
    longPress = new Runnable() { public void run() {
      longPressed = true; dragKind = 0; dragging = false;
      showPopupFor(what); invalidate();
    } };
    UI.postDelayed(longPress, 420);
  }
  void stopLongPress() { if (longPress != null) { UI.removeCallbacks(longPress); longPress = null; } }

  void showPopupFor(String what) {
    try {
      if (what.startsWith("hand:")) {
        int i = Integer.parseInt(what.substring(5));
        JSONObject c = arr(player(), "hand").optJSONObject(i);
        if (c != null) { popup = c; popupCard = new JSONObject(E.call("KMR.card(" + Engine.q(c.optString("cardId")) + ")")); popupBmp = faceBmp(c.optString("cardId")); }
      } else if (what.startsWith("unit:")) {
        String key = what.substring(5);
        String side = key.split(":")[1];
        JSONObject c = null;
        if (key.startsWith("hero:")) {
          JSONObject hs = side.equals("player") ? player() : enemy();
          c = new JSONObject(); c.put("cardId", hs.optString("heroId")); c.put("name", hs.optString("heroName")); c.put("text", "生命 " + hs.optInt("hp") + " / " + hs.optInt("maxHp") + " · 护甲 " + hs.optInt("armor") + "\n英雄技能：" + obj(hs, "heroPower").optString("name", "") + "（" + obj(hs, "heroPower").optInt("cost", 2) + "费）" + obj(hs, "heroPower").optString("text", ""));
          popup = c; popupCard = c; popupBmp = heroBmp(hs.optString("heroId"));
        } else {
          int uid = uidOf(key);
          JSONArray b = arr(side.equals("player") ? player() : enemy(), "board");
          JSONObject u = findUid(b, uid);
          if (u != null) { popup = u; popupCard = new JSONObject(E.call("KMR.card(" + Engine.q(u.optString("cardId")) + ")")); popupBmp = faceBmp(u.optString("cardId")); if (popupBmp == null) popupBmp = fallbackArt(u.optString("cls", "neutral"), "minion"); }
        }
      }
    } catch (Exception e) { popup = null; }
  }

  int uidOf(String key) { try { return Integer.parseInt(key.substring(key.lastIndexOf(':') + 1)); } catch (Exception e) { return -1; } }
  JSONObject findUid(JSONArray arr, int uid) { if (arr == null) return null; for (int i = 0; i < arr.length(); i++) { JSONObject o = arr.optJSONObject(i); if (o != null && o.optInt("uid", -1) == uid) return o; } return null; }
  JSONArray safeArr(String s) { try { return new JSONArray(s); } catch (Exception e) { return new JSONArray(); } }

  int boardPosAt(float x) {
    JSONArray b = arr(player(), "board"); int n = b == null ? 0 : b.length();
    for (int i = 0; i < n; i++) { RectF r = targetRects.get("minion:player:" + b.optJSONObject(i).optInt("uid")); if (r != null && x < r.centerX()) return i; }
    return n;
  }

  String nearestTarget(float x, float y, float slack) {
    if (activeTargets.isEmpty()) return null;
    String best = null; float bd = Float.MAX_VALUE;
    for (String k : activeTargets) {
      RectF r = targetRects.get(k); if (r == null) continue;
      float dx = Math.max(r.left - x, Math.max(0, x - r.right));
      float dy = Math.max(r.top - y, Math.max(0, y - r.bottom));
      float dd = (float) Math.hypot(dx, dy);
      if (dd <= slack && dd < bd) { bd = dd; best = k; }
    }
    return best;
  }

  // 点按交互
  void tapUnit(int dk, int di, int du) {
    if (!myTurn()) { scheduleLongPress(dk == 1 ? "hand:" + di : "unit:minion:player:" + du); return; }
    if (dk == 1) {
      JSONObject c = arr(player(), "hand").optJSONObject(di);
      if (c == null) return;
      if (!c.optBoolean("playable", false)) { toast(c.optInt("cost", 0) > player().optInt("mana", 0) ? "法力水晶不足" : "当前无法打出这张牌"); return; }
      if (c.optBoolean("needTarget", false)) {
        JSONArray tk = arr(c, "targetKeys");
        if (tk == null || tk.length() == 0) { toast("没有合法目标"); return; }
        if (selectedHand == di) { clearSelection(); invalidate(); return; }
        clearSelection(); selectedHand = di; gatherTargets(); toast("请选择「" + c.optString("name") + "」的目标"); invalidate(); return;
      }
      tryPlay(di, null, "minion".equals(c.optString("type")) ? (arr(player(), "board") == null ? 0 : arr(player(), "board").length()) : -1);
      return;
    }
    if (dk == 2) {
      String key = "minion:player:" + du;
      if (key.equals(selectedAtk)) { clearSelection(); invalidate(); return; }
      clearSelection(); selectedAtk = key; gatherTargets();
      JSONObject u = findUid(arr(player(), "board"), du);
      toast(u != null ? "选择「" + u.optString("name") + "」的攻击目标" : "选择攻击目标"); invalidate(); return;
    }
    if (dk == 3) {
      if ("hero:player".equals(selectedAtk)) { clearSelection(); invalidate(); return; }
      clearSelection(); selectedAtk = "hero:player"; gatherTargets(); toast("选择攻击目标"); invalidate(); return;
    }
  }

  void tapTargetKey(String key) {
    if (!myTurn()) return;
    if (selectedHand >= 0) { tryPlay(selectedHand, key, -1); return; }
    if (powerSelect) { powerOn(key); return; }
    if (selectedAtk != null) {
      JSONArray tk = tkeys(selectedAtk);
      boolean legal = false; if (tk != null) for (int i = 0; i < tk.length(); i++) if (tk.optString(i).equals(key)) legal = true;
      if (legal) {
        String[] sp = selectedAtk.split(":");
        tryAttack(sp[0].equals("hero") ? "hero" : "minion", sp[0].equals("hero") ? -1 : Integer.parseInt(sp[2]), key);
      } else toast("不能攻击该目标");
      return;
    }
    // 没有选择时：点对方随从/英雄无效
  }
  JSONArray tkeys(String k) { JSONObject am = obj(player(), "atkMap"); return am == null ? null : am.optJSONArray(k); }

  void tryPlay(int i, String targetKey, int pos) {
    if (!myTurn()) return;
    JSONObject q = new JSONObject();
    try {
      q.put("i", i);
      if (targetKey != null) { JSONObject t = new JSONObject(); String[] sp = targetKey.split(":"); t.put("type", sp[0]); t.put("side", sp[1]); if (sp[0].equals("minion")) t.put("uid", Integer.parseInt(sp[2])); q.put("target", t); }
      if (pos >= 0) q.put("pos", pos);
    } catch (Exception e) {}
    String r = E.call("KMR.play(" + Engine.q(q.toString()) + ")");
    boolean ok = false; String msg = "";
    try { JSONObject o = new JSONObject(r); ok = o.optBoolean("ok", false); msg = o.optString("msg", ""); } catch (Exception e) {}
    clearSelection();
    if (!ok) { toast(msg.length() > 0 ? msg : "无法使用这张牌"); refreshSnapLight(); return; }
    if (msg.length() > 0) toast(msg);
    refreshSnap();
  }

  void tryAttack(String kind, int uid, String targetKey) {
    if (!myTurn()) return;
    JSONObject q = new JSONObject();
    try {
      q.put("kind", kind); if (uid >= 0) q.put("uid", uid);
      JSONObject t = new JSONObject(); String[] sp = targetKey.split(":"); t.put("type", sp[0]); t.put("side", sp[1]); if (sp[0].equals("minion")) t.put("uid", Integer.parseInt(sp[2])); q.put("target", t);
    } catch (Exception e) {}
    String r = E.call("KMR.attack(" + Engine.q(q.toString()) + ")");
    boolean ok = false; String msg = "";
    try { JSONObject o = new JSONObject(r); ok = o.optBoolean("ok", false); msg = o.optString("msg", ""); } catch (Exception e) {}
    clearSelection();
    if (!ok) { toast(msg.length() > 0 ? msg : "不能攻击该目标"); refreshSnapLight(); return; }
    if (msg.length() > 0) toast(msg);
    refreshSnap();
  }

  void powerOn(String targetKey) {
    JSONObject q = new JSONObject();
    try { if (targetKey != null) { JSONObject t = new JSONObject(); String[] sp = targetKey.split(":"); t.put("type", sp[0]); t.put("side", sp[1]); if (sp[0].equals("minion")) t.put("uid", Integer.parseInt(sp[2])); q.put("target", t); } } catch (Exception e) {}
    String r = E.call("KMR.power(" + Engine.q(q.toString()) + ")");
    boolean ok = false; String msg = "";
    try { JSONObject o = new JSONObject(r); ok = o.optBoolean("ok", false); msg = o.optString("msg", ""); } catch (Exception e) {}
    clearSelection();
    if (!ok) { toast(msg.length() > 0 ? msg : "无法使用英雄技能"); refreshSnapLight(); return; }
    if (msg.length() > 0) toast(msg);
    refreshSnap();
  }

  void goHome() {
    autoPlay = false; enemyRunning = false; autoQueued = false; gen++; screen = 0; snap = null; showDeck = false; popup = null; clearSelection();
    winrate = -1; recommend = "";
    invalidate();
  }
  boolean handleBack() {
    if (screen == 1) {
      if (showDeck) { showDeck = false; invalidate(); return true; }
      if (popup != null) { popup = null; invalidate(); return true; }
      autoPlay = false; enemyRunning = false; goHome(); return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ drawing
  @Override protected void onSizeChanged(int w, int h, int ow, int oh) { W = w; H = h; super.onSizeChanged(w, h, ow, oh); }
  @Override protected void onDraw(Canvas c) {
    if (W == 0) { W = getWidth(); H = getHeight(); }
    if (W == 0) return;
    if (E == null) return;
    if (screen == 0) drawHome(c); else if (snap != null) drawBattle(c);
    // 持续小动画（AI 代打 / 敌方回合时刷新）
    if (autoPlay || enemyRunning) { animT += 1; if (animT % 12 == 0) invalidate(); }
  }

  void rrect(Canvas c, RectF r, float rad, int fill, int stroke, float sw) {
    P.setStyle(Paint.Style.FILL); P.setColor(fill); P.setShader(null); c.drawRoundRect(r, rad, rad, P);
    if (stroke != 0) { P.setStyle(Paint.Style.STROKE); P.setColor(stroke); P.setStrokeWidth(sw); c.drawRoundRect(r, rad, rad, P); P.setStyle(Paint.Style.FILL); }
  }
  void text(Canvas c, String s, float x, float y, float size, int color, Paint.Align align, boolean bold) {
    TP.setTextSize(size); TP.setColor(color); TP.setTextAlign(align); TP.setFakeBoldText(bold); c.drawText(s == null ? "" : s, x, y, TP);
  }
  void textShadow(Canvas c, String s, float x, float y, float size, int color, Paint.Align align, boolean bold) {
    TP.setShadowLayer(4, 0, 2, Color.BLACK); text(c, s, x, y, size, color, align, bold); TP.clearShadowLayer();
  }
  void drawCover(Canvas c, Bitmap b, RectF dst) {
    if (b == null) return;
    float bw = b.getWidth(), bh = b.getHeight(), dw = dst.width(), dh = dst.height();
    float scale = Math.max(dw / bw, dh / bh);
    float sw = dw / scale, sh = dh / scale;
    Rect src = new Rect((int) ((bw - sw) / 2), (int) ((bh - sh) / 2), (int) ((bw + sw) / 2), (int) ((bh + sh) / 2));
    P.setFilterBitmap(true); c.drawBitmap(b, src, dst, P);
  }
  void drawCenterCrop(Canvas c, Bitmap b, RectF dst) { drawCover(c, b, dst); }

  // ------------------------------------------------------------------ HOME
  void drawHome(Canvas c) {
    homeHeroRects.clear();
    Paint bg = new Paint(); bg.setShader(new LinearGradient(0, 0, 0, H, new int[]{0xFF3a2210, 0xFF1a0e07, 0xFF0a0604}, null, Shader.TileMode.CLAMP)); c.drawRect(0, 0, W, H, bg);
    // 装饰光
    Paint glow = new Paint(); glow.setColor(0x22ffc670); c.drawCircle(W * 0.5f, H * 0.12f, W * 0.45f, glow);
    textShadow(c, "神代牌战 · KAMIDAI", W / 2f, H * 0.09f, Math.min(W * 0.055f, H * 0.042f), 0xFFFFE3A2, Paint.Align.CENTER, true);
    text(c, "v6.0 原生版 · 炉石式对局 · 16 职业 · 专家 AI", W / 2f, H * 0.09f + Math.min(W * 0.04f, H * 0.03f), Math.max(11 * d, H * 0.016f), 0xFFD6BE92, Paint.Align.CENTER, false);

    boolean land = W > H;
    int cols = land ? 8 : 4;
    int n = heroes.length();
    float top = H * 0.135f;
    float panelH = land ? H * 0.27f : H * 0.23f;
    float gridBottom = H - panelH - (66 * d);
    float cellW = (W - 24 * d) / cols;
    float cellH = Math.min((gridBottom - top) / (float) Math.ceil(Math.max(1, n) / (float) cols), land ? H * 0.30f : H * 0.155f);
    float ringR = Math.min(cellW * 0.36f, cellH * 0.40f);
    for (int i = 0; i < n; i++) {
      JSONObject h = heroes.optJSONObject(i);
      int col = i % cols, row = i / cols;
      float cx = 12 * d + cellW * (col + 0.5f), cy = top + cellH * row + cellH * 0.48f;
      boolean sel = i == heroIdx;
      if (sel) {
        Paint hp = new Paint(Paint.ANTI_ALIAS_FLAG); hp.setColor(0x55FFD070); c.drawCircle(cx, cy, ringR + 10 * d, hp);
      }
      Bitmap hb = heroBmp(h.optString("id"));
      Path clip = new Path(); clip.addCircle(cx, cy, ringR, Path.Direction.CW);
      c.save(); c.clipPath(clip);
      if (hb != null) drawCenterCrop(c, hb, new RectF(cx - ringR, cy - ringR, cx + ringR, cy + ringR));
      c.restore();
      P.setStyle(Paint.Style.STROKE); P.setStrokeWidth((sel ? 3.5f : 2f) * d); P.setColor(sel ? 0xFFFFD070 : 0xFF6a4a20); c.drawCircle(cx, cy, ringR, P); P.setStyle(Paint.Style.FILL);
      try { P.setColor(Color.parseColor(h.optString("color", "#d8b36a"))); } catch (Exception e) { P.setColor(0xFFd8b36a); }
      c.drawCircle(cx + ringR * 0.72f, cy - ringR * 0.72f, 7 * d, P);
      text(c, h.optString("name", "").split("·")[0], cx, cy + ringR + 16 * d, Math.max(11.5f * d, cellH * 0.13f), sel ? 0xFFFFE6A8 : 0xFFD9C4A0, Paint.Align.CENTER, sel);
      RectF hr = new RectF(cx - cellW / 2, cy - cellH / 2, cx + cellW / 2, cy + cellH / 2);
      homeHeroRects.put(String.valueOf(i), hr);
    }
    // 选中英雄信息面板
    JSONObject h = heroes.optJSONObject(heroIdx);
    float py = gridBottom + 6 * d;
    RectF panel = new RectF(10 * d, py, W - 10 * d, H - 66 * d);
    rrect(c, panel, 14 * d, 0xE01a0f08, 0xFFB4853A, 1.6f * d);
    if (h != null) {
      String title = h.optString("name", "") + "  ·  " + h.optString("archetype", "");
      text(c, title, panel.left + 12 * d, py + 22 * d, Math.max(14 * d, H * 0.022f), 0xFFFFE3A2, Paint.Align.LEFT, true);
      String story = h.optString("story", "");
      int lines = drawWrapped(c, story, panel.left + 12 * d, py + 42 * d, panel.width() - 24 * d, Math.max(11 * d, H * 0.016f), 0xFFD9C8AC, land ? 2 : 3, 1.35f);
      JSONObject pw = h.optJSONObject("power");
      float by = py + 42 * d + lines * Math.max(11 * d, H * 0.016f) * 1.42f + 4 * d;
      if (pw != null) text(c, "英雄技能：" + pw.optString("name") + "（" + pw.optInt("cost", 2) + "费）", panel.left + 12 * d, by, Math.max(11 * d, H * 0.016f), 0xFFFFD98A, Paint.Align.LEFT, true);
      if (land && pw != null) {
        String pt = pw.optString("text", "");
        drawWrapped(c, pt, panel.left + 12 * d, by + 18 * d, panel.width() - 24 * d, Math.max(10.5f * d, H * 0.015f), 0xFFD9C8AC, 1, 1.3f);
      }
    }
    // 开始按钮
    float bw = Math.min(W * 0.62f, 380 * d), bh = 52 * d;
    rStart.set((W - bw) / 2, H - bh - 10 * d, (W + bw) / 2, H - 10 * d);
    Paint gp = new Paint(Paint.ANTI_ALIAS_FLAG); gp.setShader(new LinearGradient(0, rStart.top, 0, rStart.bottom, new int[]{0xFFFFEBAD, 0xFFE2A63E, 0xFFA8691C}, null, Shader.TileMode.CLAMP)); c.drawRoundRect(rStart, bh / 2, bh / 2, gp);
    rrect(c, rStart, bh / 2, 0, 0xFF4f2e0c, 2.5f * d);
    text(c, "开始对战 · 30 张标准起始牌组", W / 2f, rStart.centerY() + 6 * d, Math.max(15 * d, bh * 0.34f), 0xFF2e1806, Paint.Align.CENTER, true);
    text(c, "对手英雄：" + (heroes.optJSONObject(enemyIdx) == null ? "随机" : heroes.optJSONObject(enemyIdx).optString("name", "")) + "（每次开局随机）", W / 2f, rStart.top - 10 * d, Math.max(10.5f * d, H * 0.014f), 0xFFCBB894, Paint.Align.CENTER, false);
  }

  int drawWrapped(Canvas c, String s, float x, float y, float maxW, float size, int color, int maxLines, float lh) {
    if (s == null) return 0;
    TP.setTextSize(size); TP.setColor(color); TP.setTextAlign(Paint.Align.LEFT); TP.setFakeBoldText(false);
    int lines = 0; String[] paras = s.split("\n");
    for (String para : paras) {
      int start = 0;
      while (start < para.length() && lines < maxLines) {
        int count = TP.breakText(para, start, para.length(), true, maxW, null);
        if (count <= 0) count = 1;
        String line = para.substring(start, Math.min(para.length(), start + count));
        if (lines == maxLines - 1 && start + count < para.length()) line = line.substring(0, Math.max(0, line.length() - 1)) + "…";
        c.drawText(line, x, y + lines * size * lh, TP);
        start += count; lines++;
      }
      if (lines >= maxLines) break;
      y += 0; // 段落共用一个换行
      if (lines < maxLines) { lines++; }
    }
    return lines;
  }

  // ------------------------------------------------------------------ BATTLE
  void drawBattle(Canvas c) {
    hit.clear(); targetRects.clear(); handRects.clear();
    JSONObject pl = player(), en = enemy();
    if (pl == null || en == null) return;
    boolean land = W > H;
    float topBar = Math.max(46 * d, H * 0.07f);

    // 棋盘背景：6 种随机主题（图片 or 程序化渐变）
    JSONObject bd = obj(snap, "board");
    int bid = bd == null ? 0 : bd.optInt("id", 0);
    String accentHex = bd == null ? "#ffd98a" : bd.optString("accent", "#ffd98a");
    int accent = 0xFFFFD98A; try { accent = Color.parseColor(accentHex); } catch (Exception e) {}
    Bitmap bgB = asset("board_" + bid + ".jpg");
    if (bgB != null) drawCover(c, bgB, new RectF(0, 0, W, H));
    else {
      int c1, c2;
      if (bid == 4) { c1 = 0xFF1c4e78; c2 = 0xFF071b30; }
      else if (bid == 5) { c1 = 0xFF2c6a3d; c2 = 0xFF0b2414; }
      else { c1 = 0xFF4a1a0c; c2 = 0xFF120503; }
      Paint bgp = new Paint(); bgp.setShader(new LinearGradient(0, 0, W, H, new int[]{c1, c2}, null, Shader.TileMode.CLAMP)); c.drawRect(0, 0, W, H, bgp);
      Paint gl = new Paint(Paint.ANTI_ALIAS_FLAG); gl.setColor((accent & 0x00FFFFFF) | 0x28000000); c.drawCircle(W * 0.5f, H * 0.5f, W * 0.42f, gl);
    }
    // 木质边框
    P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(10 * d); P.setColor(0xFF3a1f0d); c.drawRect(0, 0, W, H, P);
    P.setStrokeWidth(3 * d); P.setColor(0xFFC9963E); c.drawRect(5 * d, 5 * d, W - 5 * d, H - 5 * d, P); P.setStyle(Paint.Style.FILL);
    Paint vig = new Paint(); vig.setShader(new LinearGradient(0, 0, 0, H, new int[]{0x55000000, 0x00000000, 0x00000000, 0x66000000}, new float[]{0, 0.16f, 0.82f, 1}, Shader.TileMode.CLAMP)); c.drawRect(0, 0, W, H, vig);

    float R = Math.max(28 * d, Math.min(Math.min(W, H) * 0.085f, 56 * d));
    float handH = Math.max(86 * d, Math.min(H * 0.245f, 188 * d)); if (land) handH = Math.max(78 * d, Math.min(H * 0.27f, 120 * d));
    float handW = handH * 0.68f;
    float pHeroCy = H - handH * 0.92f - R - 8 * d;
    float eHeroCy = topBar + R + 4 * d;
    float pHeroCx = W * 0.5f, eHeroCx = W * 0.5f;
    float laneH = Math.max(38 * d, Math.min((pHeroCy - eHeroCy) * 0.22f, 110 * d));
    float eLaneCy = eHeroCy + R + 10 * d + laneH * 0.5f;
    float pLaneCy = pHeroCy - R - 12 * d - laneH * 0.5f;
    float midY = (eLaneCy + pLaneCy) * 0.5f;

    // 中线
    Paint ml = new Paint(); ml.setColor(0x66FFD98A); ml.setStrokeWidth(2 * d); c.drawLine(W * 0.12f, midY, W * 0.88f, midY, ml);
    textShadow(c, "第 " + snap.optInt("turn", 1) + " 回合 · " + ("player".equals(snap.optString("active")) ? "你的回合" : "对手回合"), W / 2f, midY + 4.5f * d, 12 * d, 0xFFFFE9B8, Paint.Align.CENTER, true);

    // ---------------- 顶部：AI 面板 / 牌组 / 菜单
    float aiW = Math.min(W * 0.62f, 420 * d), aiX = (W - aiW) / 2f, aiY = 7 * d, aiH = 30 * d;
    if (land) { aiW = Math.min(W * 0.5f, 380 * d); aiX = (W - aiW) / 2f; aiH = 26 * d; }
    rrect(c, new RectF(aiX, aiY, aiX + aiW, aiY + aiH), 12 * d, 0xE62a190c, autoPlay ? 0xFF8FE08A : 0xFFD6A858, 1.4f * d);
    float wr = winrate < 0 ? 0.5f : winrate;
    text(c, "AI胜率", aiX + 8 * d, aiY + aiH * 0.66f, 10.5f * d, 0xFFFFD98A, Paint.Align.LEFT, true);
    RectF bar = new RectF(aiX + 50 * d, aiY + aiH * 0.30f, aiX + 50 * d + Math.min(86 * d, aiW * 0.22f), aiY + aiH * 0.70f);
    rrect(c, bar, 4 * d, 0xFF5a1a12, 0xFF120805, 1 * d);
    rrect(c, new RectF(bar.left, bar.top, bar.left + bar.width() * wr, bar.bottom), 4 * d, 0xFF3AA8F0, 0, 0);
    text(c, String.format("%.0f%%", wr * 100), bar.right + 5 * d, aiY + aiH * 0.68f, 12.5f * d, 0xFFEAF7FF, Paint.Align.LEFT, true);
    float autoW = 62 * d, autoX = aiX + aiW - autoW - 4 * d;
    RectF rAuto = new RectF(autoX, aiY + 3 * d, autoX + autoW, aiY + aiH - 3 * d);
    rrect(c, rAuto, (aiH - 6 * d) / 2, autoPlay ? 0xFF4FBF48 : 0xFFE0A842, 0xFF3d2208, 1.2f * d);
    text(c, autoPlay ? "停止代打" : "AI代打", rAuto.centerX(), rAuto.centerY() + 3.6f * d, 10.5f * d, autoPlay ? 0xFFFFFBE6 : 0xFF2E1806, Paint.Align.CENTER, true);
    hit.put("btn:auto", rAuto);
    String recTxt = recommend.length() > 0 ? ("推荐: " + recommend) : (autoPlay ? "AI 正在代打…" : "正在分析…");
    float recLeft = bar.right + 40 * d, recRight = autoX - 4 * d;
    if (recRight - recLeft > 30 * d) {
      TP.setTextSize(11 * d); TP.setTextAlign(Paint.Align.LEFT); TP.setFakeBoldText(true); TP.setColor(0xFFFFE9C4);
      String cut = recTxt; float avail = recRight - recLeft - 4 * d;
      while (cut.length() > 2 && TP.measureText(cut) > avail) cut = cut.substring(0, cut.length() - 2);
      c.drawText(cut + (cut.length() < recTxt.length() ? "…" : ""), recLeft + 2 * d, aiY + aiH * 0.68f, TP);
    }
    float btnH = 28 * d, btnY = 7 * d;
    RectF rDeck = new RectF(W - 8 * d - 74 * d, btnY, W - 8 * d, btnY + btnH);
    rrect(c, rDeck, 12 * d, 0xE63a2212, 0xFFD6A858, 1.3f * d);
    text(c, "牌组 " + (arr(pl, "hand") == null ? 0 : 0) + (obj(pl, "deckCount") == null ? "" : "") , rDeck.centerX(), rDeck.centerY() + 4 * d, 11 * d, 0xFFFFE3A8, Paint.Align.CENTER, true);
    // 覆盖显示牌库数
    rrect(c, rDeck, 12 * d, 0xE63a2212, 0xFFD6A858, 1.3f * d);
    text(c, "牌组·" + pl.optInt("deckCount", 0), rDeck.centerX(), rDeck.centerY() + 4 * d, 11 * d, 0xFFFFE3A8, Paint.Align.CENTER, true);
    hit.put("btn:deck", rDeck);
    RectF rMenu = new RectF(8 * d, btnY, 8 * d + 54 * d, btnY + btnH);
    rrect(c, rMenu, 12 * d, 0xE63a2212, 0xFF8a5a2a, 1.3f * d);
    text(c, "菜单", rMenu.centerX(), rMenu.centerY() + 4 * d, 11 * d, 0xFFFFD9A0, Paint.Align.CENTER, true);
    hit.put("btn:menu", rMenu);

    // ---------------- 英雄
    drawHero(c, en, "enemy", eHeroCx, eHeroCy, R, false, false);
    boolean pHeroCanAtk = obj(pl, "atkMap") != null && obj(pl, "atkMap").has("hero:player") && myTurn();
    drawHero(c, pl, "player", pHeroCx, pHeroCy, R, true, pHeroCanAtk);
    // 英雄技能
    JSONObject hp = obj(pl, "heroPower");
    float powR = R * 0.44f, powCx = pHeroCx + R * 1.28f, powCy = pHeroCy - R * 0.05f;
    boolean usable = hp != null && hp.optBoolean("usable", false) && myTurn();
    P.setColor(usable ? 0xFFFFE08A : 0xFF3a2a1a); c.drawCircle(powCx, powCy, powR, P);
    P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(2.5f * d); P.setColor(usable ? 0xFFFFFFFF : 0xFF7a5a2a); c.drawCircle(powCx, powCy, powR, P); P.setStyle(Paint.Style.FILL);
    text(c, String.valueOf(hp == null ? 2 : hp.optInt("cost", 2)), powCx, powCy + powR * 0.3f, powR * 0.85f, usable ? 0xFF1f3d9a : 0xFF8a7a5a, Paint.Align.CENTER, true);
    if (powR > 14 * d) textShadow(c, "技能", powCx, powCy + powR + 12 * d, 9.5f * d, 0xFFffe3a8, Paint.Align.CENTER, true);
    hit.put("power:player", new RectF(powCx - powR - 6 * d, powCy - powR - 6 * d, powCx + powR + 6 * d, powCy + powR + 6 * d));
    // 玩家武器
    JSONObject wp = obj(pl, "weapon");
    if (wp != null) {
      float wx = pHeroCx - R * 1.42f, wy = pHeroCy;
      RectF wr2 = new RectF(wx - 16 * d, wy - 22 * d, wx + 16 * d, wy + 22 * d);
      rrect(c, wr2, 6 * d, 0xFF3a2a16, pHeroCanAtk ? 0xFFFFE08A : 0xFF9a7a42, 2 * d);
      text(c, wp.optInt("atk", 0) + "/" + wp.optInt("dur", 0), wr2.centerX(), wr2.centerY() + 4 * d, 10.5f * d, 0xFFFFE9B8, Paint.Align.CENTER, true);
    }

    // ---------------- 战场随从
    drawBoard(c, en, "enemy", eLaneCy, laneH, R);
    drawBoard(c, pl, "player", pLaneCy, laneH, R);
    // 己方半场落点区
    hit.put("zone:play", new RectF(W * 0.05f, pHeroCy - R - 6 * d, W * 0.95f, pHeroCy + R));

    // ---------------- 法力 + 结束回合 + 牌库
    float manaX = 8 * d, manaY = pHeroCy - 4 * d;
    int mana = pl.optInt("mana", 0), maxMana = pl.optInt("maxMana", 0);
    float cr = Math.max(5.5f * d, Math.min(R * 0.16f, 9 * d));
    int colsM = 5;
    for (int i = 0; i < Math.max(maxMana, 0) && i < 12; i++) {
      float cx = manaX + cr + (i % colsM) * (cr * 2 + 2 * d), cy = manaY + cr + (i / colsM) * (cr * 2 + 2 * d);
      P.setColor(i < mana ? 0xFF3AA8F0 : 0xFF1c2c40); c.drawCircle(cx, cy, cr, P);
      P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(1 * d); P.setColor(i < mana ? 0xFFBFEBFF : 0xFF0b1626); c.drawCircle(cx, cy, cr, P); P.setStyle(Paint.Style.FILL);
    }
    textShadow(c, mana + "/" + maxMana, manaX + 1, manaY + 2 * cr + 28 * d, 12 * d, 0xFFEAF6FF, Paint.Align.LEFT, true);

    float ebW = Math.max(74 * d, Math.min(W * 0.17f, 116 * d)), ebH = 46 * d;
    float ebX = W - 8 * d - ebW, ebY = pHeroCy - ebH * 0.5f;
    if (land) { ebY = pHeroCy - ebH * 0.5f; }
    rEnd = new RectF(ebX, ebY, ebX + ebW, ebY + ebH);
    boolean ready = myTurn() && !enemyRunning;
    Paint ep = new Paint(Paint.ANTI_ALIAS_FLAG);
    ep.setShader(new LinearGradient(0, rEnd.top, 0, rEnd.bottom, ready ? new int[]{0xFFC8FF9A, 0xFF62CC52, 0xFF2A7A2C} : new int[]{0xFF6a5a3a, 0xFF4a3a22}, null, Shader.TileMode.CLAMP));
    c.drawRoundRect(rEnd, 22 * d, 22 * d, ep);
    rrect(c, rEnd, 22 * d, 0, ready ? 0xFF1F5214 : 0xFF2a1c0a, 2.2f * d);
    textShadow(c, ready ? "结束回合" : (enemyRunning ? "对手行动" : "等待…"), rEnd.centerX(), rEnd.centerY() + 4.5f * d, Math.max(12 * d, ebW * 0.16f), ready ? 0xFFFFFBE6 : 0xFFCBB894, Paint.Align.CENTER, true);

    // 对手手牌背面 + 牌库
    int eHandN = en.optInt("handCount", 0);
    for (int i = 0; i < Math.min(eHandN, 10); i++) {
      float cw = 16 * d, ch = 22 * d;
      float cx = W / 2f + (i - (Math.min(eHandN, 10) - 1) / 2f) * cw * 0.72f;
      rrect(c, new RectF(cx - cw / 2, topBar - 12 * d, cx + cw / 2, topBar - 12 * d + ch), 3 * d, 0xFF2a1a4a, 0xFFd9aa54, 1.2f * d);
    }
    textShadow(c, "对手牌库 " + en.optInt("deckCount", 0) + " · 手牌 " + eHandN, 10 * d, topBar + 4 * d, 10 * d, 0xFFEAD8B8, Paint.Align.LEFT, false);

    // ---------------- 手牌
    JSONArray hand = arr(pl, "hand");
    int n = hand == null ? 0 : hand.length();
    float availW = W - 24 * d;
    float step = n > 1 ? Math.min(handW * 0.82f, (availW - handW) / (n - 1)) : 0;
    float total = handW + step * Math.max(0, n - 1);
    float hx0 = (W - total) / 2f, handTop = H - handH - 2 * d;
    for (int i = 0; i < n; i++) {
      JSONObject card = hand.optJSONObject(i);
      float x = hx0 + i * step;
      float y = handTop;
      boolean selected = i == selectedHand;
      boolean draggingThis = dragging && dragKind == 1 && dragIndex == i;
      if (selected) y -= 16 * d;
      RectF cr2 = new RectF(x, y, x + handW, y + handH);
      handRects.put(String.valueOf(i), cr2);
      if (draggingThis) continue;
      boolean playable = card.optBoolean("playable", false) && myTurn();
      drawCard(c, card.optString("cardId"), card.optString("name"), card.optInt("cost", 0), card.optInt("atk", 0), card.optInt("hp", 0), card.optString("type", "minion"), card.optString("cls", "neutral"), cr2, playable, selected);
    }

    // ---------------- 拖拽中的卡 / 箭头 / 目标高亮
    // 注意：不要在这里调用 gatherTargets()，否则会清掉拖拽过程中 MOVE 阶段计算出的可攻击目标。
    if (dragging && dragKind == 1 && hand != null) {
      JSONObject card = hand.optJSONObject(dragIndex);
      if (card != null) {
        float gw = handW * 1.18f, gh = handH * 1.18f;
        RectF gr = new RectF(dragX - gw / 2, dragY - gh * 0.86f, dragX + gw / 2, dragY + gh * 0.14f);
        drawCard(c, card.optString("cardId"), card.optString("name"), card.optInt("cost", 0), card.optInt("atk", 0), card.optInt("hp", 0), card.optString("type", "minion"), card.optString("cls", "neutral"), gr, true, true);
      }
    }
    if ((dragging && dragKind >= 2) || selectedAtk != null) {
      for (String k : activeTargets) {
        RectF r = targetRects.get(k); if (r == null) continue;
        boolean hot = nearestTarget(dragX, dragY, 26 * d) != null && k.equals(nearestTarget(dragX, dragY, 26 * d));
        P.setStyle(Paint.Style.STROKE); P.setStrokeWidth((hot ? 4f : 2.4f) * d); P.setColor(hot ? 0xFFFF5A3C : 0xCCFFC24A); c.drawRoundRect(new RectF(r.left - 4 * d, r.top - 4 * d, r.right + 4 * d, r.bottom + 4 * d), 8 * d, 8 * d, P); P.setStyle(Paint.Style.FILL);
      }
      if (dragging && dragKind >= 2) {
        Paint ap = new Paint(Paint.ANTI_ALIAS_FLAG); ap.setColor(0xCCFFE08A); ap.setStrokeWidth(4 * d); ap.setStyle(Paint.Style.STROKE);
        float sx = dragX, sy = dragY;
        c.drawLine(downX, downY, sx, sy, ap); c.drawCircle(sx, sy, 12 * d, ap); ap.setStyle(Paint.Style.FILL);
      }
    }
    if (selectedHand >= 0 || powerSelect) {
      for (String k : activeTargets) {
        RectF r = targetRects.get(k); if (r == null) continue;
        P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(3f * d); P.setColor(0xFFFFC24A); c.drawRoundRect(new RectF(r.left - 4 * d, r.top - 4 * d, r.right + 4 * d, r.bottom + 4 * d), 8 * d, 8 * d, P); P.setStyle(Paint.Style.FILL);
      }
    }

    // ---------------- 提示 / 飘字 / 结算
    if (message != null && message.length() > 0 && System.currentTimeMillis() - messageAt < 2200) {
      float tw = Math.min(W * 0.9f, 420 * d), th = 26 * d;
      RectF mr = new RectF((W - tw) / 2f, midY + 14 * d, (W + tw) / 2f, midY + 14 * d + th);
      rrect(c, mr, 10 * d, 0xE6140b05, 0xFFC99A48, 1.2f * d);
      TP.setTextSize(11.5f * d); TP.setColor(0xFFFFE9C4); TP.setTextAlign(Paint.Align.CENTER); TP.setFakeBoldText(true);
      String m = message; while (m.length() > 3 && TP.measureText(m) > tw - 16 * d) m = m.substring(0, m.length() - 2);
      c.drawText(m + (m.length() < message.length() ? "…" : ""), W / 2f, mr.centerY() + 4 * d, TP);
      invalidate();
    }
    if (winner() != null && !winner().isEmpty()) drawResult(c);

    // ---------------- 弹层：卡牌详情 / 牌组一览
    if (popup != null) drawPopup(c);
    if (showDeck) drawDeckOverlay(c);
  }

  void drawHero(Canvas c, JSONObject p, String side, float cx, float cy, float R, boolean isPlayer, boolean canAtk) {
    boolean enemySide = !isPlayer;
    if (canAtk) { Paint gp = new Paint(Paint.ANTI_ALIAS_FLAG); gp.setColor(0x66FFD060); c.drawCircle(cx, cy, R + 10 * d, gp); }
    Bitmap hb = heroBmp(p.optString("heroId"));
    Path clip = new Path(); clip.addCircle(cx, cy, R, Path.Direction.CW);
    c.save(); c.clipPath(clip);
    Paint bgp = new Paint(); bgp.setColor(0xFF2a1a0c); c.drawCircle(cx, cy, R, bgp);
    if (hb != null) drawCenterCrop(c, hb, new RectF(cx - R, cy - R, cx + R, cy + R)); else text(c, p.optString("heroName", ""), cx, cy, R * 0.4f, 0xFFFFD98A, Paint.Align.CENTER, true);
    c.restore();
    P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(5 * d); P.setColor(0xFF3a2208); c.drawCircle(cx, cy, R + 2 * d, P);
    P.setStrokeWidth(2.6f * d); P.setColor(canAtk ? 0xFFFFE08A : 0xFFE0AD52); c.drawCircle(cx, cy, R + 2 * d, P); P.setStyle(Paint.Style.FILL);
    // 生命宝石
    float hx = cx + R * 0.82f, hy = cy + R * 0.72f, hr = R * 0.34f;
    Paint hpP = new Paint(Paint.ANTI_ALIAS_FLAG); hpP.setColor(enemySide ? 0xFFb63a2a : 0xFFd93a2a); c.drawCircle(hx, hy, hr, hpP);
    P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(2 * d); P.setColor(0xFF3a0f0a); c.drawCircle(hx, hy, hr, P); P.setStyle(Paint.Style.FILL);
    int hp = p.optInt("hp", 0);
    text(c, String.valueOf(hp), hx - (p.optInt("armor", 0) > 0 ? hr * 0.28f : 0), hy + hr * 0.38f, hr * 1.15f, 0xFFFFFFFF, Paint.Align.CENTER, true);
    int armor = p.optInt("armor", 0);
    if (armor > 0) {
      float ax = hx - hr * 0.78f, ay = hy - hr * 0.5f, ar = hr * 0.62f;
      P.setColor(0xFFBFD8EA); c.drawCircle(ax, ay, ar, P);
      P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(1.5f * d); P.setColor(0xFF2a3d50); c.drawCircle(ax, ay, ar, P); P.setStyle(Paint.Style.FILL);
      text(c, String.valueOf(armor), ax, ay + ar * 0.45f, ar * 1.1f, 0xFF1d2a36, Paint.Align.CENTER, true);
    }
    targetRects.put("hero:" + side, new RectF(cx - R, cy - R, cx + R, cy + R));
  }

  void drawBoard(Canvas c, JSONObject p, String side, float laneCy, float laneH, float heroR) {
    JSONArray b = arr(p, "board");
    int n = b == null ? 0 : b.length();
    float mw = Math.min(W * 0.088f, laneH * 0.92f);
    float mh = mw * 1.16f;
    float step = Math.min(mw * 1.04f, (W - 20 * d) / 7f);
    float total = mw + step * Math.max(0, n - 1);
    float x0 = (W - total) / 2f;
    for (int i = 0; i < n; i++) {
      JSONObject u = b.optJSONObject(i);
      float cx = x0 + i * step + mw / 2f, cy = laneCy;
      RectF r = new RectF(cx - mw / 2, cy - mh / 2, cx + mw / 2, cy + mh / 2);
      String key = "minion:" + side + ":" + u.optInt("uid");
      targetRects.put(key, r);
      boolean selected = key.equals(selectedAtk);
      // 随从底板
      rrect(c, r, 10 * d, 0xFF2a1a0c, selected ? 0xFFFFE08A : 0xFFB4853A, (selected ? 3.4f : 2f) * d);
      Bitmap fb = faceBmp(u.optString("cardId"));
      if (fb == null) fb = fallbackArt(u.optString("cls", "neutral"), "minion");
      if (fb != null) { c.save(); Path cp = new Path(); cp.addRoundRect(r, 10 * d, 10 * d, Path.Direction.CW); c.clipPath(cp); drawCover(c, fb, r); c.restore(); }
      else { text(c, u.optString("name", ""), cx, cy, 10 * d, 0xFFFFE9C4, Paint.Align.CENTER, true); }
      // 盾 / 嘲讽
      if (u.optBoolean("taunt", false)) { P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(3.5f * d); P.setColor(0xFFB8B8C8); c.drawRoundRect(new RectF(r.left - 4 * d, r.top - 6 * d, r.right + 4 * d, r.bottom + 4 * d), 12 * d, 12 * d, P); P.setStyle(Paint.Style.FILL); }
      if (u.optBoolean("shield", false)) { Paint sp = new Paint(Paint.ANTI_ALIAS_FLAG); sp.setStyle(Paint.Style.STROKE); sp.setStrokeWidth(3 * d); sp.setColor(0xFFFFF2A0); c.drawRoundRect(new RectF(r.left - 1 * d, r.top - 1 * d, r.right + 1 * d, r.bottom + 1 * d), 11 * d, 11 * d, sp); }
      float ar = Math.max(8.5f * d, mw * 0.17f);
      Paint ap = new Paint(Paint.ANTI_ALIAS_FLAG); ap.setColor(0xFFE0A830); c.drawCircle(r.left, r.bottom, ar, ap);
      P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(1.5f * d); P.setColor(0xFF3a2008); c.drawCircle(r.left, r.bottom, ar, P); P.setStyle(Paint.Style.FILL);
      text(c, String.valueOf(u.optInt("atk", 0)), r.left, r.bottom + ar * 0.36f, ar * 1.12f, 0xFF3a1c04, Paint.Align.CENTER, true);
      Paint hpp = new Paint(Paint.ANTI_ALIAS_FLAG); hpp.setColor(u.optInt("hp", 1) < u.optInt("maxHp", 1) ? 0xFFc23a2a : 0xFFd93a2a); c.drawCircle(r.right, r.bottom, ar, hpp);
      P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(1.5f * d); P.setColor(0xFF3a0f0a); c.drawCircle(r.right, r.bottom, ar, P); P.setStyle(Paint.Style.FILL);
      text(c, String.valueOf(u.optInt("hp", 1)), r.right, r.bottom + ar * 0.36f, ar * 1.12f, 0xFFFFFFFF, Paint.Align.CENTER, true);
      if ("player".equals(side) && u.optBoolean("canAtk", false) && myTurn() && !selected) {
        Paint rp = new Paint(Paint.ANTI_ALIAS_FLAG); rp.setStyle(Paint.Style.STROKE); rp.setStrokeWidth(2.2f * d); rp.setColor(0xCCB8FF8A); c.drawRoundRect(new RectF(r.left - 3 * d, r.top - 3 * d, r.right + 3 * d, r.bottom + 3 * d), 11 * d, 11 * d, rp);
      }
      if (u.optBoolean("frozen", false)) { P.setColor(0x66BFE8FF); c.drawRoundRect(r, 10 * d, 10 * d, P); }
    }
    if (n == 0) text(c, side.equals("player") ? "拖拽手牌到场上召唤随从" : "", W / 2f, laneCy + 4 * d, 10.5f * d, 0x88FFE3B8, Paint.Align.CENTER, false);
  }

  void drawCard(Canvas c, String cardId, String name, int cost, int atk, int hp, String type, String cls, RectF r, boolean playable, boolean selected) {
    float rad = Math.max(5 * d, r.width() * 0.075f);
    P.setShader(null); P.setStyle(Paint.Style.FILL); P.setColor(0x66000000); c.drawRoundRect(new RectF(r.left + 2 * d, r.top + 4 * d, r.right + 2 * d, r.bottom + 4 * d), rad, rad, P);
    Bitmap fb = faceBmp(cardId);
    if (fb != null) {
      c.save(); Path cp = new Path(); cp.addRoundRect(r, rad, rad, Path.Direction.CW); c.clipPath(cp);
      P.setFilterBitmap(true); c.drawBitmap(fb, null, r, P);
      c.restore();
    } else {
      rrect(c, r, rad, 0xFF2a1a0f, 0xFFB4853A, 2 * d);
      RectF art = new RectF(r.left + 4 * d, r.top + r.height() * 0.14f, r.right - 4 * d, r.top + r.height() * 0.56f);
      Bitmap fa = fallbackArt(cls, "spell".equals(type) ? "spell" : "minion");
      if (fa != null) { c.save(); Path cp = new Path(); cp.addRoundRect(art, 5 * d, 5 * d, Path.Direction.CW); c.clipPath(cp); drawCover(c, fa, art); c.restore(); }
      text(c, name, r.centerX(), r.top + r.height() * 0.66f, Math.max(8.5f * d, r.width() * 0.15f), 0xFFFFE9C4, Paint.Align.CENTER, true);
    }
    // 费用宝石
    float cr = Math.max(8.5f * d, r.width() * 0.185f);
    Paint cp2 = new Paint(Paint.ANTI_ALIAS_FLAG); cp2.setShader(new LinearGradient(r.left, r.top, r.left + cr * 2, r.top + cr * 2, new int[]{0xFF8FD0FF, 0xFF1f5fc0}, null, Shader.TileMode.CLAMP));
    c.drawCircle(r.left + cr * 0.55f, r.top + cr * 0.55f, cr, cp2);
    P.setStyle(Paint.Style.STROKE); P.setStrokeWidth(1.6f * d); P.setColor(0xFF0a2a5a); c.drawCircle(r.left + cr * 0.55f, r.top + cr * 0.55f, cr, P); P.setStyle(Paint.Style.FILL);
    text(c, String.valueOf(cost), r.left + cr * 0.55f, r.top + cr * 0.55f + cr * 0.40f, cr * 1.18f, 0xFFFFFFFF, Paint.Align.CENTER, true);
    if (!playable && r.width() > 40 * d) { P.setColor(0x55000000); c.drawRoundRect(r, rad, rad, P); }
    if (playable) {
      Paint gp = new Paint(Paint.ANTI_ALIAS_FLAG); gp.setStyle(Paint.Style.STROKE); gp.setStrokeWidth(2.2f * d); gp.setColor(0xDD8CFF7A); c.drawRoundRect(new RectF(r.left - 1.5f * d, r.top - 1.5f * d, r.right + 1.5f * d, r.bottom + 1.5f * d), rad, rad, gp);
    }
    if (selected) {
      Paint gp = new Paint(Paint.ANTI_ALIAS_FLAG); gp.setStyle(Paint.Style.STROKE); gp.setStrokeWidth(3.4f * d); gp.setColor(0xFFFFE08A); c.drawRoundRect(new RectF(r.left - 2.5f * d, r.top - 2.5f * d, r.right + 2.5f * d, r.bottom + 2.5f * d), rad + 2 * d, rad + 2 * d, gp);
    }
    if (fb != null && r.width() > 60 * d && ("minion".equals(type) || "weapon".equals(type))) {
      float br = Math.max(8 * d, r.width() * 0.145f);
      P.setColor(0xFFE0A830); c.drawCircle(r.left + br * 0.9f, r.bottom - br * 0.9f, br, P); text(c, String.valueOf(atk), r.left + br * 0.9f, r.bottom - br * 0.9f + br * 0.38f, br * 1.15f, 0xFF3a1c04, Paint.Align.CENTER, true);
      P.setColor(0xFFd93a2a); c.drawCircle(r.right - br * 0.9f, r.bottom - br * 0.9f, br, P); text(c, String.valueOf(hp), r.right - br * 0.9f, r.bottom - br * 0.9f + br * 0.38f, br * 1.15f, 0xFFFFFFFF, Paint.Align.CENTER, true);
    }
  }

  void drawPopup(Canvas c) {
    c.drawColor(0x99000000);
    float pw = Math.min(W * 0.78f, 440 * d), faceH = Math.min(H * 0.52f, pw * 1.42f), faceW = faceH * 0.66f;
    float infoH = 76 * d;
    RectF fr = new RectF((W - faceW) / 2, (H - faceH - infoH - 14 * d) / 2, (W + faceW) / 2, (H - faceH - infoH - 14 * d) / 2 + faceH);
    if (popupBmp != null) { c.save(); Path cp = new Path(); cp.addRoundRect(fr, 12 * d, 12 * d, Path.Direction.CW); c.clipPath(cp); P.setFilterBitmap(true); c.drawBitmap(popupBmp, null, fr, P); c.restore(); }
    else {
      rrect(c, fr, 12 * d, 0xFF2a1a0f, 0xFFD6A858, 2 * d);
      String nm = popup.optString("name", "");
      textShadow(c, nm, fr.centerX(), fr.centerY(), 20 * d, 0xFFFFE9C4, Paint.Align.CENTER, true);
    }
    RectF ir = new RectF(fr.left - 8 * d, fr.bottom + 8 * d, fr.right + 8 * d, fr.bottom + 8 * d + infoH);
    rrect(c, ir, 12 * d, 0xF21a0f08, 0xFFB4853A, 1.6f * d);
    String nm = popup.optString("name", "");
    String costTxt = popupCard != null ? (popupCard.optInt("cost", 0) + " 费 · " + popupCard.optString("typeName", "") + " · " + popupCard.optString("rarityName", "")) : "";
    text(c, nm + "  " + costTxt, ir.left + 10 * d, ir.top + 20 * d, 13 * d, 0xFFFFE3A2, Paint.Align.LEFT, true);
    String desc = popupCard != null && popupCard.optString("text", "").length() > 0 ? popupCard.optString("text", "") : popup.optString("text", "");
    drawWrapped(c, desc, ir.left + 10 * d, ir.top + 38 * d, ir.width() - 20 * d, 11.5f * d, 0xFFEDE0C8, 3, 1.32f);
    text(c, "点击任意处关闭", ir.right - 8 * d, ir.bottom - 7 * d, 9.5f * d, 0x88EAD8B8, Paint.Align.RIGHT, false);
  }

  void drawDeckOverlay(Canvas c) {
    c.drawColor(0xDD000000);
    textShadow(c, "牌组一览（战斗中乱序） · 共 " + deckList.length() + " 张", W / 2f, 26 * d, 14 * d, 0xFFFFE3A2, Paint.Align.CENTER, true);
    int cols = W > H ? 10 : 6;
    float cw = (W - 20 * d) / cols, ch = cw / 0.66f;
    float top = 40 * d;
    int rows = (int) Math.max(1, Math.floor((H - top - 20 * d) / (ch + 6 * d)));
    int perPage = cols * rows;
    int totalPages = Math.max(1, (deckList.length() + perPage - 1) / perPage);
    int page = Math.min(deckPage, totalPages - 1);
    for (int i = 0; i < perPage; i++) {
      int idx = page * perPage + i;
      if (idx >= deckList.length()) break;
      JSONObject d0 = deckList.optJSONObject(idx);
      int col = i % cols, row = i / cols;
      float x = 10 * d + col * cw, y = top + row * (ch + 6 * d);
      drawCard(c, d0.optString("cardId"), d0.optString("name"), d0.optInt("cost", 0), 0, 0, "minion", "neutral", new RectF(x + 2 * d, y, x + cw - 2 * d, y + ch), false, false);
    }
    text(c, "第 " + (page + 1) + " / " + totalPages + " 页 · 点击关闭" + (totalPages > 1 ? "（再次打开牌组翻页）" : ""), W / 2f, H - 8 * d, 10.5f * d, 0xCCEAD8B8, Paint.Align.CENTER, false);
    deckPage = (deckPage + 1) % totalPages; // 下次打开自动到下一页
  }

  void drawResult(Canvas c) {
    c.drawColor(0x88000000);
    float bw = Math.min(W * 0.82f, 420 * d), bh = 150 * d;
    RectF r = new RectF((W - bw) / 2, (H - bh) / 2, (W + bw) / 2, (H + bh) / 2);
    rrect(c, r, 18 * d, 0xF22a180c, 0xFFD9AA54, 2.5f * d);
    String w = winner();
    String t = "player".equals(w) ? "胜 利" : "draw".equals(w) ? "平 局" : "败 北";
    int col = "player".equals(w) ? 0xFFFFE08A : "draw".equals(w) ? 0xFFCFE0FF : 0xFFFF9A8A;
    textShadow(c, t, r.centerX(), r.top + 52 * d, 34 * d, col, Paint.Align.CENTER, true);
    RectF rb = new RectF(r.centerX() - 90 * d, r.bottom - 54 * d, r.centerX() + 90 * d, r.bottom - 14 * d);
    rrect(c, rb, 20 * d, 0xFFE0A842, 0xFF5a3510, 2 * d);
    text(c, "再来一局", rb.centerX(), rb.centerY() + 4.5f * d, 14 * d, 0xFF2E1806, Paint.Align.CENTER, true);
    hit.put("btn:again", rb);
  }
}