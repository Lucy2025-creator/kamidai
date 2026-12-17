// Anime art pack generator (free Pollinations/FLUX endpoint, 1 image / 45 s per network).
// Sequential on purpose: background job writes JPGs into public/art/.
import fs from 'node:fs';
import path from 'node:path';
const OUT = path.resolve('public/art');
fs.mkdirSync(OUT, { recursive: true });
const STYLE = '2D Japanese anime key visual, bishoujo card game illustration, flat cel shading, clean bold lineart, large expressive eyes, beautiful cute face, vibrant saturated colors, dynamic composition, detailed, no text, no letters, no logo, no watermark';
const HEROES = {
  blade: 'beautiful anime samurai swordswoman with long dark crimson hair tied high, blue-steel samurai armor with crimson accents, crescent moon crest, holding a glowing crimson katana, cherry blossom petals at night, heroic pose',
  shrine: 'beautiful anime shrine maiden girl with long silver hair, white fox ears and fluffy fox tails, red and white miko outfit, holding a golden bell and paper charms, warm lantern-lit shrine, pink sakura, gentle smile',
  oni: 'beautiful anime oni queen girl with crimson skin, two ivory horns, long wild black hair, horned iron armor, blazing red and gold flames, powerful stance, fierce golden eyes',
  onmyo: 'beautiful anime onmyoji sorceress with long indigo hair, black eboshi hat, blue and white robes with gold talismans, floating paper charms, lightning and constellations, mysterious smile',
  shinobi: 'beautiful anime kunoichi ninja girl with teal hair in a ponytail, black and midnight-purple ninja outfit, red headband, dual short blades and shuriken, moonlit bamboo forest, stealthy dynamic pose',
};
const ARCHS = {
  'blade_iai': 'anime samurai girl executing a lightning-fast iai draw slash, crimson and silver sword aura, falling cherry blossoms, front view',
  'blade_bladeform': 'anime sword dancer girl with multiple floating spirit blades forming a sword formation, blue and gold energy, dynastic hall',
  'blade_forge': 'anime swordsmith girl in armor holding a hammer beside a glowing forge and a rack of legendary katanas, embers and sparks',
  'shrine_prayer': 'anime shrine maiden girl praying with paper charms and a glowing golden protective shield, lotus and sakura petals, shrine steps',
  'shrine_fox': 'anime fox spirit girl with multiple white fox tails, white and red kimono, blue fox-fire flames, torii gate at dusk',
  'shrine_kagura': 'anime kagura dancer girl with golden bells, a ritual fan and flowing red ribbons, sacred shrine stage, sparkling light',
  'oni_rage': 'anime oni girl warrior with red skin and ivory horns charging with a huge iron club, embers and battle aura',
  'oni_iron': 'anime oni girl in heavy black iron samurai armor behind a giant ornate shield, red glowing cracks, defensive stance',
  'oni_hellfire': 'anime oni sorceress girl surrounded by blue and crimson hellfire, horned crown, burning torii gate',
  'onmyo_thunder': 'anime onmyoji girl casting lightning through a paper talisman, storm clouds and golden thunder, indigo robes',
  'onmyo_shikigami': 'anime onmyoji summoner girl surrounded by cute paper shikigami spirits, origami cranes and fox masks, glowing star magic',
  'onmyo_star': 'anime astrologer sorceress girl with a glowing constellation chart and floating star sigils, night sky, deep blue and gold',
  'shinobi_poison': 'anime kunoichi poison mistress with purple mist, kunai and a fan of poisoned needles, dark forest, glowing violet',
  'shinobi_shadow': 'anime shadow assassin girl half-hidden in moonlight and black feathers, glowing cyan eyes, twin daggers, rooftop at night',
  'shinobi_shuriken': 'anime ninja girl throwing a fan of glowing shuriken, teal wind ribbons, dynamic mid-air spin, bamboo forest',
  'neutral_yokai': 'anime yokai spirit girls with kitsune mask, tengu feathers and small lantern spirits, magical night festival',
  'neutral_ronin': 'anime wandering ronin girl with a straw hat, worn traveler kimono and a sheathed katana, autumn road, sunset',
  'neutral_caravan': 'anime traveling merchant girl with a covered wagon, lanterns, fabrics and rare jars, lively market road',
  'neutral_spirit': 'anime gentle spirits and paper lantern girls floating through a moonlit shrine garden, tiny fireflies and cherry petals',
};
const jobs = [];
for (const [k, p] of Object.entries(HEROES)) jobs.push({ name: `hero_${k}.jpg`, prompt: `${STYLE}, full-color vertical poster illustration, upper body portrait with generous detail, ${p}`, width: 768, height: 1024, seed: 200 + jobs.length });
let n = 0;
for (const [k, p] of Object.entries(ARCHS)) jobs.push({ name: `unit_${k}.jpg`, prompt: `${STYLE}, horizontal card illustration, ${p}`, width: 640, height: 448, seed: 100 + (n++) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < jobs.length; i++) {
  const j = jobs[i];
  const file = path.join(OUT, j.name);
  if (fs.existsSync(file) && fs.statSync(file).size > 8000) { console.log('skip', j.name); continue; }
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(j.prompt)}?width=${j.width}&height=${j.height}&seed=${j.seed}&nologo=true&model=flux`;
  let ok = false;
  for (let attempt = 0; attempt < 10 && !ok; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
      if (res.status === 402) {
        let wait = 60000;
        try { const t = await res.text(); const m = t.match(/Retry after (\d+)/); if (m) wait = Math.max(5000, parseInt(m[1], 10) * 1000 + 2000); } catch {}
        console.log(`[${i + 1}/${jobs.length}] ${j.name} free-limit, wait ${Math.round(wait / 1000)}s`); await sleep(wait); continue;
      }
      if (!res.ok) { console.log(`[${i + 1}/${jobs.length}] ${j.name} HTTP ${res.status}, wait 30s`); await sleep(30000); continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 8000 || buf[0] !== 0xff) { console.log(`[${i + 1}/${jobs.length}] ${j.name} bad body ${buf.length}`); await sleep(30000); continue; }
      fs.writeFileSync(file, buf); ok = true; console.log(`[${i + 1}/${jobs.length}] saved ${j.name} (${buf.length} bytes)`);
      if (i < jobs.length - 1) await sleep(47000);
    } catch (e) { console.log(`[${i + 1}/${jobs.length}] ${j.name} error ${e.message}, wait 20s`); await sleep(20000); }
  }
  if (!ok) console.log(`[${i + 1}/${jobs.length}] FAILED ${j.name}`);
}
console.log('DONE');
