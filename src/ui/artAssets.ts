// v2 free-web art pack (Pollinations / FLUX, generated 2026-12-15) mapping.
// Local JPGs live in public/art/ so the game stays fully offline after build.
const HEROES = new Set(['blade', 'shrine', 'oni', 'onmyo', 'shinobi']);
const NEUTRAL_ARCHS = new Set(['yokai', 'ronin', 'caravan', 'spirit']);
const HERO_ARCHS = {
  blade: ['iai', 'bladeform', 'forge'],
  shrine: ['prayer', 'fox', 'kagura'],
  oni: ['rage', 'iron', 'hellfire'],
  onmyo: ['thunder', 'shikigami', 'star'],
  shinobi: ['poison', 'shadow', 'shuriken'],
};

export function heroArtUrl(heroId) {
  return HEROES.has(heroId) ? `/art/hero_${heroId}.jpg` : null;
}

export function cardArtUrl(card) {
  if (!card) return null;
  const hero = card.hero;
  if (HEROES.has(hero)) {
    if (card.archetype && HERO_ARCHS[hero]?.includes(card.archetype)) return `/art/unit_${hero}_${card.archetype}.jpg`;
    return `/art/hero_${hero}.jpg`;
  }
  if (hero === 'neutral' && NEUTRAL_ARCHS.has(card.archetype)) return `/art/unit_neutral_${card.archetype}.jpg`;
  return null;
}
