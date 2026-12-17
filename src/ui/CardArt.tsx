// @ts-nocheck
// Rebuilt ukiyo-e / cel-shaded vector card illustration engine.
// Every card gets a unique, deterministic, layered illustration driven by its hero, motif, archetype, type, and rarity.
import React, { useId, useMemo } from 'react';

const PALETTES = {
  blade: {
    sky: ['#16060d', '#481022', '#a82c42', '#ffb878'],
    ink: '#12050a', sun: '#ffe9b8', accent: '#ff5d6c', accent2: '#ffd478', glow: '#ff8f70',
  },
  shrine: {
    sky: ['#1f0a1d', '#581d40', '#bd5d88', '#ffd8c2'],
    ink: '#170813', sun: '#fff2d6', accent: '#ff94bb', accent2: '#ffe6bd', glow: '#ffb8d6',
  },
  oni: {
    sky: ['#190705', '#4d140a', '#b83c18', '#ffbd4a'],
    ink: '#130503', sun: '#ffe19c', accent: '#ff6f33', accent2: '#ffd25a', glow: '#ff9642',
  },
  onmyo: {
    sky: ['#050822', '#161958', '#4642b8', '#7ae6ff'],
    ink: '#050618', sun: '#dcebff', accent: '#8e80ff', accent2: '#7ce8ff', glow: '#9cb6ff',
  },
  shinobi: {
    sky: ['#031314', '#082c34', '#136668', '#78e8cf'],
    ink: '#030e0f', sun: '#d8fff5', accent: '#36d9b4', accent2: '#b68cff', glow: '#66f0d6',
  },
  neutral: {
    sky: ['#13101c', '#2d223f', '#7a5970', '#ffd7a8'],
    ink: '#0d0a14', sun: '#ffebd0', accent: '#e8b374', accent2: '#ffdda8', glow: '#ffc78c',
  },
  special: {
    sky: ['#0d0712', '#2b1028', '#681d4e', '#dc799b'],
    ink: '#08040b', sun: '#ffdce6', accent: '#e04a78', accent2: '#ffa07a', glow: '#ff7096',
  },
};
const HERO_KANJI = { blade: '刀', shrine: '祓', oni: '鬼', onmyo: '咒', shinobi: '忍', neutral: '旅', special: '咒' };

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rngFrom(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return `rgb(${Math.round(A[0] + (B[0] - A[0]) * t)},${Math.round(A[1] + (B[1] - A[1]) * t)},${Math.round(A[2] + (B[2] - A[2]) * t)})`;
}

function Blossoms({ rng, color, count = 9, x0 = 20, y0 = 10, x1 = 280, y1 = 130 }) {
  const els = [];
  for (let i = 0; i < count; i++) {
    const x = x0 + rng() * (x1 - x0), y = y0 + rng() * (y1 - y0), s = 0.55 + rng() * 0.85, rot = rng() * 360;
    els.push(
      <g key={i} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(0)}) scale(${s.toFixed(2)})`} opacity={0.6 + rng() * 0.35}>
        {[0, 72, 144, 216, 288].map((r) => <ellipse key={r} cx="0" cy="-5.5" rx="3.4" ry="5.6" fill={color} transform={`rotate(${r})`} />)}
        <circle r="1.9" fill="#ffe9ad" />
      </g>
    );
  }
  return <g>{els}</g>;
}

function Katana({ x, y, rot, len = 125, pal }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot})`}>
      <path d={`M -2 -2 L ${len + 2} -6.5 L ${len + 9} 0 L ${len + 2} 6.5 L -2 7.5 Z`} fill={pal.ink} opacity="0.65" />
      <path d={`M 0 0 L ${len} -5 L ${len + 6} 0 L ${len} 5 L 0 6 Z`} fill="#f7fcff" />
      <path d={`M 4 0 L ${len} -3 L ${len} 0 L 4 2 Z`} fill={pal.accent2} opacity="0.85" />
      <rect x="-5" y="-7" width="8" height="20" rx="2.5" fill="#2d1912" stroke={pal.ink} strokeWidth="1" />
      <rect x="-36" y="1" width="33" height="6.5" rx="3" fill="#1a0f14" />
      {[0, 1, 2, 3].map((i) => <rect key={i} x={-32 + i * 7.5} y="1.2" width="2.2" height="6" fill={pal.accent2} opacity="0.88" />)}
    </g>
  );
}

function Torii({ x, y, s = 1, color = '#e5473c', color2 = '#240c12' }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <rect x="-58" y="-96" width="11" height="100" fill={color} stroke={color2} strokeWidth="1.4" />
      <rect x="47" y="-96" width="11" height="100" fill={color} stroke={color2} strokeWidth="1.4" />
      <rect x="-70" y="-100" width="140" height="12" rx="4" fill={color} stroke={color2} strokeWidth="1.4" />
      <path d="M -82 -113 Q 0 -102 82 -113 L 80 -102 Q 0 -92 -80 -102 Z" fill={color2} />
      <rect x="-52" y="-76" width="104" height="9" fill={color} />
      <rect x="-8" y="-86" width="16" height="20" rx="2" fill={color2} />
      <rect x="-59" y="0" width="14" height="10" fill={color2} opacity="0.7" />
      <rect x="45" y="0" width="14" height="10" fill={color2} opacity="0.7" />
    </g>
  );
}

function FoxMask({ x, y, s = 1, pal }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M -34 -6 L -44 -52 L -14 -30 Z" fill="#fff8ec" stroke={pal.ink} strokeWidth="2" />
      <path d="M 34 -6 L 44 -52 L 14 -30 Z" fill="#fff8ec" stroke={pal.ink} strokeWidth="2" />
      <path d="M -42 -46 L -36 -26 L -24 -34 Z" fill={pal.accent} />
      <path d="M 42 -46 L 36 -26 L 24 -34 Z" fill={pal.accent} />
      <path d="M 0 -34 C 28 -34 44 -8 38 16 C 30 40 12 48 0 52 C -12 48 -30 40 -38 16 C -44 -8 -28 -34 0 -34 Z" fill="#fff8ec" stroke={pal.ink} strokeWidth="2.2" />
      <path d="M -26 2 Q -14 -6 -6 2 Q -16 10 -26 2 Z" fill="#1a0d14" />
      <path d="M 26 2 Q 14 -6 6 2 Q 16 10 26 2 Z" fill="#1a0d14" />
      <path d="M -30 -12 Q -20 -18 -10 -10" fill="none" stroke={pal.accent} strokeWidth="5" strokeLinecap="round" />
      <path d="M 30 -12 Q 20 -18 10 -10" fill="none" stroke={pal.accent} strokeWidth="5" strokeLinecap="round" />
      <path d="M -10 34 Q 0 42 10 34 Q 4 46 0 47 Q -4 46 -10 34 Z" fill="#1a0d14" />
      <path d="M -8 -22 Q 0 -30 8 -22 Q 0 -16 -8 -22 Z" fill={pal.accent} />
      <path d="M -20 20 Q -12 26 -4 22 M 20 20 Q 12 26 4 22" stroke={pal.accent} strokeWidth="3" fill="none" strokeLinecap="round" />
    </g>
  );
}

function OniMask({ x, y, s = 1, pal }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M -28 -28 Q -38 -58 -18 -66 Q -10 -42 -6 -30 Z" fill="#ffe3a1" stroke={pal.ink} strokeWidth="2" />
      <path d="M 28 -28 Q 38 -58 18 -66 Q 10 -42 6 -30 Z" fill="#ffe3a1" stroke={pal.ink} strokeWidth="2" />
      <path d="M -44 -14 Q 0 -38 44 -14 Q 46 26 16 48 Q 0 56 -16 48 Q -46 26 -44 -14 Z" fill={pal.accent} stroke={pal.ink} strokeWidth="2.4" />
      <path d="M -44 -14 Q -22 -30 0 -26 Q 22 -30 44 -14 Q 22 -18 0 -12 Q -22 -18 -44 -14 Z" fill="#231015" opacity="0.82" />
      <path d="M -30 2 Q -18 -8 -6 4 Q -18 12 -30 2 Z" fill="#ffeaa7" />
      <path d="M 30 2 Q 18 -8 6 4 Q 18 12 30 2 Z" fill="#ffeaa7" />
      <circle cx="-19" cy="2" r="3.4" fill="#1a0708" /><circle cx="19" cy="2" r="3.4" fill="#1a0708" />
      <path d="M -22 28 Q 0 20 22 28 Q 14 42 0 44 Q -14 42 -22 28 Z" fill="#240b0d" />
      <path d="M -14 29 L -10 40 L -5 30 Z" fill="#fff4da" />
      <path d="M 14 29 L 10 40 L 5 30 Z" fill="#fff4da" />
      <path d="M -36 -2 L -52 -10 M 36 -2 L 52 -10" stroke={pal.accent2} strokeWidth="4" strokeLinecap="round" />
    </g>
  );
}

function Kunai() {
  return (
    <g>
      <path d="M 0 -70 L 16 -8 L 6 -8 L 6 34 L -6 34 L -6 -8 L -16 -8 Z" fill="#eef6ff" stroke="#101a24" strokeWidth="1.5" />
      <path d="M 0 -56 L 8 -10 L -8 -10 Z" fill="#9bb4c8" opacity="0.65" />
      <rect x="-6" y="34" width="12" height="34" rx="4" fill="#1b1014" />
      <circle cx="0" cy="74" r="10" fill="none" stroke="#d9e6f0" strokeWidth="4" />
    </g>
  );
}

function renderMotif(motif, pal, rng) {
  const A = pal.accent, B = pal.accent2, L = pal.sun;
  const shiftX = (rng() - 0.5) * 24;
  const shiftY = (rng() - 0.5) * 14;
  switch (motif) {
    case 'moon':
      return (
        <g>
          <circle cx={220 + shiftX * 0.4} cy={66 + shiftY * 0.4} r="48" fill={L} opacity="0.16" />
          <circle cx={220 + shiftX * 0.4} cy={66 + shiftY * 0.4} r="36" fill={L} opacity="0.92" />
          <circle cx={220 + shiftX * 0.4} cy={66 + shiftY * 0.4} r="45" fill="none" stroke={B} strokeWidth="1.3" opacity="0.65" />
          <path d="M 30 150 Q 90 128 150 146 T 280 138" fill="none" stroke={L} strokeWidth="7" opacity="0.24" strokeLinecap="round" />
          <Katana x={36 + shiftX * 0.3} y={146} rot={-36 + shiftY * 0.3} len={114} pal={pal} />
          <Blossoms rng={rng} color={A} count={8} x0={145} y0={96} x1={292} y1={182} />
        </g>
      );
    case 'blade':
      return (
        <g>
          <path d="M 12 176 Q 110 92 188 70" fill="none" stroke={A} strokeWidth="26" opacity="0.28" strokeLinecap="round" />
          <path d="M 26 190 Q 132 100 240 66" fill="none" stroke="#fff" strokeWidth="5.5" opacity="0.92" strokeLinecap="round" />
          <path d="M 44 196 Q 152 118 268 86" fill="none" stroke={B} strokeWidth="2.8" opacity="0.85" strokeLinecap="round" />
          <Katana x={54 + shiftX * 0.4} y={162} rot={-44 + shiftY * 0.3} len={130} pal={pal} />
          <g opacity="0.9">{[[70, 90, 5], [110, 60, 3.5], [210, 130, 4.5], [250, 160, 3.5]].map(([x, y, r], i) => <path key={i} d={`M ${x - r} ${y} L ${x} ${y - r} L ${x + r} ${y} L ${x} ${y + r} Z`} fill={L} />)}</g>
        </g>
      );
    case 'sakura':
      return (
        <g>
          <path d="M -10 150 Q 60 120 116 104 Q 160 92 208 64" fill="none" stroke="#1b0c12" strokeWidth="9" strokeLinecap="round" />
          <path d="M 92 112 Q 128 82 164 88 M 150 88 Q 190 110 230 104" fill="none" stroke="#1b0c12" strokeWidth="4" strokeLinecap="round" />
          <Blossoms rng={rng} color={A} count={15} x0={36} y0={30} x1={284} y1={154} />
          <circle cx={66 + shiftX * 0.3} cy={66 + shiftY * 0.3} r="34" fill={L} opacity="0.88" />
        </g>
      );
    case 'fox':
      return (
        <g>
          <circle cx={150 + shiftX * 0.4} cy="100" r="82" fill="none" stroke={B} strokeWidth="1.4" opacity="0.55" strokeDasharray="3 7" />
          <FoxMask x={150 + shiftX * 0.35} y={100 + shiftY * 0.3} s={1.28} pal={pal} />
          <g opacity="0.85">{[[36, 42, 5], [248, 46, 6], [50, 164, 4], [262, 152, 5]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={A} opacity="0.72" />)}</g>
        </g>
      );
    case 'shrine':
      return (
        <g>
          <circle cx={72 + shiftX * 0.3} cy={60 + shiftY * 0.3} r="38" fill={L} opacity="0.9" />
          <Torii x={154 + shiftX * 0.35} y={138} s={1.02} color={A} color2="#1b0b10" />
          <path d="M 0 170 Q 60 156 120 168 T 240 164 T 300 170 L 300 210 L 0 210 Z" fill="#0c0812" opacity="0.45" />
          <Blossoms rng={rng} color={A} count={7} x0={184} y0={28} x1={288} y1={115} />
        </g>
      );
    case 'oni':
      return (
        <g>
          <path d="M 210 40 Q 250 28 280 48 Q 260 58 240 56 Q 228 68 208 66 Z" fill="#170808" opacity="0.6" />
          <circle cx={72 + shiftX * 0.3} cy="62" r="38" fill={L} opacity="0.84" />
          <OniMask x={158 + shiftX * 0.35} y={104 + shiftY * 0.25} s={1.25} pal={pal} />
          <g opacity="0.9">{[[46, 140, 6], [244, 160, 7], [88, 180, 4]].map(([x, y, r], i) => <path key={i} d={`M ${x} ${y - r} Q ${x + r} ${y} ${x} ${y + r} Q ${x - r} ${y} ${x} ${y - r} Z`} fill={B} />)}</g>
        </g>
      );
    case 'flame':
      return (
        <g>
          <circle cx="150" cy="118" r="70" fill={A} opacity="0.24" />
          <path d="M 150 22 Q 190 70 172 104 Q 206 92 202 128 Q 222 180 150 194 Q 78 188 96 136 Q 110 106 128 116 Q 108 72 150 22 Z" fill={A} />
          <path d="M 150 68 Q 174 102 160 128 Q 180 126 176 150 Q 182 178 150 184 Q 116 178 124 150 Q 132 128 142 132 Q 128 100 150 68 Z" fill={B} />
          <path d="M 150 118 Q 164 140 154 158 Q 160 170 150 174 Q 138 170 144 156 Q 134 138 150 118 Z" fill={L} />
          <Katana x={22} y={188} rot={-20} len={90} pal={pal} />
          <g opacity="0.85">{[[42, 60, 4], [250, 50, 5], [268, 120, 3], [60, 130, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={B} />)}</g>
        </g>
      );
    case 'thunder':
      return (
        <g>
          <path d="M 0 60 Q 40 34 80 52 Q 112 26 150 48 Q 190 28 228 50 Q 262 38 300 58 L 300 86 L 0 88 Z" fill="#0a0c26" opacity="0.5" />
          <path d="M 172 14 L 128 100 L 158 96 L 116 186 L 198 84 L 166 88 L 204 14 Z" fill={B} opacity="0.38" />
          <path d="M 172 14 L 128 100 L 158 96 L 116 186 L 198 84 L 166 88 L 204 14 Z" fill={B} />
          <path d="M 172 14 L 144 86 L 166 82 L 140 160 L 184 84 L 162 86 L 190 14 Z" fill="#fff" opacity="0.85" />
          <g opacity="0.85">{[[48, 120, 5], [258, 138, 4], [74, 170, 3], [236, 172, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={L} />)}</g>
        </g>
      );
    case 'talisman':
      return (
        <g>
          <circle cx="152" cy="102" r="78" fill={A} opacity="0.18" />
          <g transform={`rotate(${(-12 + shiftX * 0.2).toFixed(1)} 150 100)`}>
            <rect x="116" y="28" width="66" height="150" rx="4" fill="#fff1d0" stroke={pal.ink} strokeWidth="2" />
            <rect x="124" y="38" width="50" height="130" rx="2" fill="none" stroke={A} strokeWidth="2.5" />
            <text x="149" y="96" textAnchor="middle" fontSize="62" fontFamily="'Microsoft YaHei', sans-serif" fill={A} fontWeight="700">符</text>
            <path d="M 136 118 Q 150 104 164 118 T 136 140 Q 150 150 162 134" fill="none" stroke={A} strokeWidth="3" />
          </g>
          <g opacity="0.85"><path d="M 44 60 Q 64 38 88 54 Q 76 72 52 70 Z" fill="#fff1d0" opacity="0.82" /><path d="M 212 132 Q 238 112 264 130 Q 246 150 216 146 Z" fill="#fff1d0" opacity="0.72" /></g>
          <g opacity="0.75">{[[50, 148, 4], [238, 46, 5], [270, 182, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={B} />)}</g>
        </g>
      );
    case 'star':
      return (
        <g>
          <circle cx="150" cy="100" r="66" fill="none" stroke={B} strokeWidth="1.8" opacity="0.75" />
          <circle cx="150" cy="100" r="46" fill="none" stroke={A} strokeWidth="1.4" opacity="0.75" strokeDasharray="2 6" />
          <path d="M 150 38 L 168 84 L 218 90 L 180 122 L 192 170 L 150 144 L 108 170 L 120 122 L 82 90 L 132 84 Z" fill="none" stroke={B} strokeWidth="2.6" opacity="0.9" />
          <g fill={L}>
            {[[44, 34, 6], [250, 42, 8], [258, 146, 5], [42, 150, 4], [150, 102, 8], [206, 190, 4], [78, 186, 3]].map(([x, y, r], i) => (
              <path key={i} d={`M ${x} ${y - r * 1.6} L ${x + r * 0.45} ${y - r * 0.45} L ${x + r * 1.6} ${y} L ${x + r * 0.45} ${y + r * 0.45} L ${x} ${y + r * 1.6} L ${x - r * 0.45} ${y + r * 0.45} L ${x - r * 1.6} ${y} L ${x - r * 0.45} ${y - r * 0.45} Z`} />
            ))}
          </g>
        </g>
      );
    case 'shadow':
      return (
        <g>
          <path d="M 0 0 L 300 0 L 300 120 Q 220 170 120 130 Q 50 100 0 140 Z" fill="#05070c" opacity="0.35" />
          <circle cx="224" cy="56" r="40" fill={L} opacity="0.88" />
          <path d="M 40 196 Q 46 112 96 82 Q 76 64 88 44 Q 102 28 122 42 Q 144 26 162 44 Q 172 62 154 78 Q 204 106 212 196 Z" fill="#080b12" />
          <path d="M 104 100 Q 118 90 132 100 L 130 108 Q 118 102 106 108 Z" fill={A} />
          <path d="M 136 100 Q 150 90 164 100 L 162 108 Q 150 102 138 108 Z" fill={A} />
          <g transform="rotate(24 212 150)"><Katana x={170} y={136} rot={12} len={92} pal={pal} /></g>
          <path d="M 30 40 Q 64 18 100 34 M 214 168 Q 246 154 272 174" stroke={A} strokeWidth="3" fill="none" opacity="0.55" strokeLinecap="round" />
        </g>
      );
    case 'shinobi':
      return (
        <g>
          <circle cx="222" cy="58" r="42" fill={L} opacity="0.9" />
          <path d="M 0 150 Q 84 118 152 144 T 300 132 L 300 210 L 0 210 Z" fill="#04100f" opacity="0.62" />
          <g transform={`translate(${138 + shiftX * 0.25} 106)`}>
            <path d="M 0 -58 Q 40 -44 42 -4 Q 44 32 0 52 Q -44 32 -42 -4 Q -40 -44 0 -58 Z" fill="#0b1620" stroke={A} strokeWidth="1.5" />
            <path d="M -42 -8 Q 0 -20 42 -8 L 42 4 Q 0 -8 -42 4 Z" fill={A} />
            <path d="M -24 14 Q -12 6 0 14 Q 12 22 26 12" fill="none" stroke="#f3ead8" strokeWidth="3" opacity="0.78" />
            <path d="M 0 -58 Q 16 -74 34 -68" stroke="#0b1620" strokeWidth="8" fill="none" strokeLinecap="round" />
          </g>
          {[0, 1, 2, 3, 4, 5].map((i) => <path key={i} d={`M ${24 + i * 9} ${182 - i * 8} l 20 -8`} stroke={A} strokeWidth="2.5" opacity={0.55 - i * 0.05} strokeLinecap="round" />)}
        </g>
      );
    case 'kunai':
      return (
        <g>
          <circle cx="72" cy="58" r="36" fill={L} opacity="0.82" />
          <g transform={`translate(100 108) rotate(${(-28 + shiftY * 0.5).toFixed(1)})`}><Kunai /></g>
          <g transform={`translate(190 118) rotate(${(152 - shiftY * 0.5).toFixed(1)}) scale(0.86)`}><Kunai /></g>
          <Blossoms rng={rng} color={A} count={6} x0={185} y0={20} x1={288} y1={104} />
        </g>
      );
    case 'poison':
      return (
        <g>
          <circle cx="64" cy="54" r="34" fill={L} opacity="0.55" />
          <path d="M 34 180 Q 66 132 130 124 Q 162 84 212 86 Q 250 90 264 46" fill="none" stroke="#0a2018" strokeWidth="30" strokeLinecap="round" />
          <path d="M 34 180 Q 66 132 130 124 Q 162 84 212 86 Q 250 90 264 46" fill="none" stroke={A} strokeWidth="19" strokeLinecap="round" />
          <path d="M 34 180 Q 66 132 130 124 Q 162 84 212 86 Q 250 90 264 46" fill="none" stroke="#bff7df" strokeWidth="4" strokeLinecap="round" strokeDasharray="12 16" opacity="0.72" />
          <path d="M 250 76 Q 278 56 286 30 L 268 44 Z" fill={A} />
          <circle cx="258" cy="42" r="3.4" fill="#14080f" /><path d="M 244 54 L 228 44" stroke={B} strokeWidth="3" strokeLinecap="round" />
          <g opacity="0.85">{[[210, 160, 5], [238, 182, 3], [176, 186, 4], [92, 62, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={A} opacity="0.7" />)}</g>
        </g>
      );
    case 'shuriken':
      return (
        <g>
          <circle cx="218" cy="56" r="40" fill={L} opacity="0.85" />
          <g transform={`translate(${146 + shiftX * 0.25} 112)`}>
            <circle r="60" fill="none" stroke={A} strokeWidth="2" strokeDasharray="24 10" opacity="0.55" />
            <circle r="82" fill="none" stroke={A} strokeWidth="2" strokeDasharray="8 18" opacity="0.32" />
            <g transform={`rotate(${(18 + shiftX).toFixed(0)})`}>
              {[0, 90, 180, 270].map((r) => <path key={r} d="M 0 -78 L 22 -22 L 62 0 L 22 22 L 0 78 L -22 22 L -62 0 L -22 -22 Z" fill="#e8f6ff" stroke="#0d222c" strokeWidth="1.5" transform={`rotate(${r})`} opacity="0.94" />)}
              <circle r="18" fill="#0e2630" /><circle r="7" fill={A} />
            </g>
          </g>
          <g opacity="0.85">{[[46, 150, 3], [256, 160, 4], [64, 48, 4], [262, 184, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={B} />)}</g>
        </g>
      );
    case 'bell':
      return (
        <g>
          <circle cx="150" cy="96" r="74" fill={A} opacity="0.16" />
          <path d="M 50 18 Q 150 54 250 18" fill="none" stroke="#2a1018" strokeWidth="8" opacity="0.72" />
          <path d="M 150 40 L 150 62" stroke={A} strokeWidth="6" />
          <path d="M 104 74 Q 150 54 196 74 Q 204 112 218 142 L 82 142 Q 96 112 104 74 Z" fill={B} stroke={pal.ink} strokeWidth="2" />
          <path d="M 110 76 Q 150 58 190 76 Q 196 108 208 134 L 92 134 Q 104 108 110 76 Z" fill={A} opacity="0.55" />
          <rect x="72" y="140" width="156" height="12" rx="6" fill="#2a1018" />
          <circle cx="150" cy="164" r="11" fill={B} />
          <path d="M 188 156 Q 212 178 204 204 M 204 190 Q 222 190 230 202" fill="none" stroke={A} strokeWidth="4" strokeLinecap="round" />
          <Blossoms rng={rng} color={A} count={5} x0={30} y0={120} x1={100} y1={190} />
        </g>
      );
    case 'paper':
      return (
        <g>
          <circle cx="80" cy="64" r="34" fill={L} opacity="0.85" />
          <g transform={`translate(${145 + shiftX * 0.25} 104)`}>
            <path d="M 0 -58 L 72 -22 L 18 6 Z" fill="#fff4df" stroke={pal.ink} strokeWidth="1.2" />
            <path d="M 0 -58 L -44 -8 L 18 6 Z" fill="#f2dfc4" stroke={pal.ink} strokeWidth="1.2" />
            <path d="M 18 6 L 78 34 L 8 54 Z" fill="#fff4df" stroke={pal.ink} strokeWidth="1.2" />
            <path d="M 18 6 L -64 26 L 8 54 Z" fill="#ecd5b7" stroke={pal.ink} strokeWidth="1.2" />
            <path d="M 0 -58 L 18 6 L -64 26" fill="none" stroke="#b88a6a" strokeWidth="1.5" />
            <circle cx="20" cy="-2" r="2.6" fill={A} />
          </g>
          <g opacity="0.85">{[[42, 130, 3], [244, 44, 4], [262, 146, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={A} />)}</g>
        </g>
      );
    case 'lantern':
      return (
        <g>
          <path d="M 0 34 Q 80 10 160 30" fill="none" stroke="#1b1014" strokeWidth="4" />
          <g transform={`translate(${192 + shiftX * 0.25} 96)`}>
            <circle r="76" fill={A} opacity="0.18" />
            <circle r="58" fill={B} opacity="0.22" />
            <rect x="-17" y="-40" width="34" height="58" rx="4" fill={A} stroke={pal.ink} strokeWidth="1.6" />
            <rect x="-30" y="-52" width="60" height="14" rx="5" fill="#1c1014" />
            <rect x="-30" y="16" width="60" height="12" rx="4" fill="#1c1014" />
            <rect x="-16" y="-20" width="32" height="14" rx="3" fill="#fff1c9" opacity="0.8" />
            <path d="M 26 28 Q 44 54 34 78" fill="none" stroke={A} strokeWidth="4" strokeLinecap="round" />
          </g>
          <g opacity="0.9">{[[60, 150, 4], [104, 170, 3], [250, 170, 4], [44, 76, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={B} />)}</g>
        </g>
      );
    case 'ghost':
      return (
        <g>
          <circle cx="212" cy="58" r="42" fill={L} opacity="0.88" />
          <path d="M 88 176 Q 66 120 100 84 Q 144 42 186 84 Q 212 112 198 166 Q 190 188 172 170 Q 160 190 142 170 Q 128 188 112 168 Q 98 188 88 176 Z" fill={A} opacity="0.58" />
          <path d="M 116 118 Q 104 88 124 74 Q 150 62 172 78 Q 188 92 180 120 Q 168 146 146 152 Q 126 146 116 118 Z" fill="#fff6e4" opacity="0.9" />
          <path d="M 130 102 Q 140 96 148 102 M 162 102 Q 170 96 178 102" stroke="#1b1014" strokeWidth="4" fill="none" strokeLinecap="round" />
          <path d="M 144 122 Q 152 128 160 122" stroke="#1b1014" strokeWidth="3" fill="none" strokeLinecap="round" />
          <g opacity="0.85">{[[48, 60, 3], [252, 150, 3], [66, 152, 4], [250, 176, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={B} />)}</g>
        </g>
      );
    case 'travel':
      return (
        <g>
          <circle cx="216" cy="58" r="42" fill={L} opacity="0.92" />
          <path d="M 0 154 Q 70 98 150 152 T 300 144 L 300 210 L 0 210 Z" fill="#1a1320" opacity="0.6" />
          <path d="M 150 210 L 168 152 L 142 152 Z" fill="#3a2a34" opacity="0.8" />
          <Torii x={216} y={148} s={0.62} color={A} color2="#1b0b10" />
          <g fill={L} opacity="0.85"><path d="M 60 70 Q 70 60 80 70 Q 88 60 98 70" fill="none" stroke={L} strokeWidth="3" strokeLinecap="round" /><path d="M 84 48 Q 92 40 100 48 Q 108 40 118 48" fill="none" stroke={L} strokeWidth="2.5" strokeLinecap="round" /></g>
          <Katana x={44} y={164} rot={-18} len={80} pal={pal} />
        </g>
      );
    case 'bamboo':
      return (
        <g>
          <circle cx="70" cy="58" r="36" fill={L} opacity="0.86" />
          {[[196, 0.85], [230, 1.05], [262, 0.75]].map(([x, s], i) => (
            <g key={i} transform={`translate(${x} 0) scale(${s})`} opacity="0.92">
              <rect x="-9" y="10" width="18" height="200" rx="4" fill="#1d4638" />
              <rect x="-9" y="48" width="18" height="5" fill="#0f2a22" /><rect x="-9" y="104" width="18" height="5" fill="#0f2a22" /><rect x="-9" y="160" width="18" height="5" fill="#0f2a22" />
              <path d="M 8 56 Q 40 36 58 48 Q 36 64 8 60 Z" fill="#2c6b52" /><path d="M -8 112 Q -42 90 -58 104 Q -38 122 -8 118 Z" fill="#34785c" /><path d="M 8 168 Q 44 150 58 166 Q 34 180 8 174 Z" fill="#3f8567" />
            </g>
          ))}
          <circle cx="126" cy="100" r="26" fill="none" stroke={A} strokeWidth="3" opacity="0.75" />
          <circle cx="126" cy="100" r="9" fill={A} opacity="0.8" />
        </g>
      );
    case 'armor':
      return (
        <g>
          <circle cx="220" cy="60" r="40" fill={L} opacity="0.85" />
          <g transform={`translate(${146 + shiftX * 0.2} 108)`}>
            <path d="M -40 -54 Q 0 -76 40 -54 L 56 14 Q 0 64 -56 14 Z" fill={A} stroke={pal.ink} strokeWidth="2.2" />
            <path d="M -40 -54 Q 0 -76 40 -54 L 40 -28 Q 0 -46 -40 -28 Z" fill="#1b0d12" opacity="0.78" />
            <path d="M -22 -6 Q -10 -16 4 -6 Q -10 4 -22 -6 Z" fill="#0d070a" /><path d="M 22 -6 Q 10 -16 -4 -6 Q 10 4 22 -6 Z" fill="#0d070a" />
            <path d="M 0 -6 L -6 18 L 8 18 Z" fill="#160a0d" />
            <path d="M -46 14 Q 0 34 46 14 M -38 32 Q 0 48 38 32" fill="none" stroke="#1b0d12" strokeWidth="3" opacity="0.7" />
            <path d="M 0 -72 Q 30 -112 74 -100 Q 50 -86 38 -62" fill="none" stroke={B} strokeWidth="7" strokeLinecap="round" />
          </g>
          <path d="M 30 170 L 120 118 M 34 182 L 122 130" stroke={B} strokeWidth="3" opacity="0.55" />
        </g>
      );
    case 'club':
      return (
        <g>
          <circle cx="74" cy="56" r="36" fill={L} opacity="0.82" />
          <g transform="translate(146 110) rotate(-34)">
            <rect x="-12" y="-96" width="44" height="162" rx="16" fill="#2a1720" stroke={pal.ink} strokeWidth="2" />
            <rect x="-4" y="-92" width="28" height="152" rx="12" fill={A} opacity="0.78" />
            {[[-28, -70], [18, -62], [-30, -30], [22, -22], [-26, 10], [20, 16], [8, -86], [-4, 40], [18, 44]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r="5.5" fill={B} />)}
            <rect x="-4" y="64" width="30" height="34" rx="8" fill="#1b0d12" />
          </g>
          <g opacity="0.85">{[[42, 150, 4], [250, 160, 5], [262, 36, 3]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill={B} />)}</g>
        </g>
      );
    case 'curse':
      return (
        <g>
          <circle cx="150" cy="100" r="78" fill="none" stroke={A} strokeWidth="2" opacity="0.38" strokeDasharray="4 10" />
          <path d="M 150 30 Q 200 80 176 120 Q 206 150 168 182 Q 150 196 132 182 Q 94 150 124 120 Q 100 80 150 30 Z" fill="#1a0a16" opacity="0.78" />
          <path d="M 102 96 Q 132 70 150 96 Q 168 122 198 96" fill="none" stroke={A} strokeWidth="4" strokeLinecap="round" />
          <ellipse cx="150" cy="104" rx="30" ry="15" fill={B} opacity="0.88" />
          <ellipse cx="150" cy="104" rx="9" ry="14" fill="#1a0710" />
          <path d="M 44 46 L 72 58 L 60 84 L 88 92 M 256 44 L 228 58 L 242 82 L 214 92" fill="none" stroke={A} strokeWidth="3" opacity="0.72" strokeLinecap="round" />
          <g opacity="0.9">{[[62, 150, 4], [238, 150, 4], [246, 188, 3], [56, 188, 2]].map(([x, y, r], i) => <path key={i} d={`M ${x} ${y - r} Q ${x + r} ${y} ${x} ${y + r} Q ${x - r} ${y} ${x} ${y - r} Z`} fill={A} />)}</g>
        </g>
      );
    default:
      return (
        <g>
          <circle cx="150" cy="100" r="70" fill="none" stroke={B} strokeWidth="2" opacity="0.55" />
          <circle cx="150" cy="100" r="46" fill={A} opacity="0.38" />
          <path d="M 150 34 L 166 86 L 220 94 L 180 126 L 192 180 L 150 150 L 108 180 L 120 126 L 80 94 L 134 86 Z" fill={B} opacity="0.8" />
        </g>
      );
  }
}

export default function CardArt({ card, className = '' }) {
  return <CardArtSvg card={card} className={className} />;
}

function CardArtSvg({ card, className = '' }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const seed = useMemo(() => hashStr(`${card?.id || ''}|${card?.seed || 0}|${card?.name || ''}`), [card?.id, card?.seed, card?.name]);
  const art = useMemo(() => {
    const rng = rngFrom(seed);
    const pal = PALETTES[card?.hero] || PALETTES.neutral;
    const motif = card?.motif || 'moon';
    const isLegend = card?.rarity === 3;
    const isEpic = card?.rarity === 2;
    const sunX = 54 + rng() * 192, sunY = 44 + rng() * 36, sunR = 24 + rng() * 16;
    const fujiX = 70 + rng() * 160;
    const waves = [];
    for (let i = 0; i < 3; i++) {
      const y = 156 + i * 15 + rng() * 5;
      waves.push(
        <path key={i} d={`M -10 ${y} Q 40 ${y - 15 - i * 2} 90 ${y} T 190 ${y} T 310 ${y} L 310 210 L -10 210 Z`}
          fill={mix(pal.ink, pal.sky[2], 0.16 + i * 0.13)} opacity={0.86 - i * 0.12} />
      );
    }
    const stars = [];
    for (let i = 0; i < 20; i++) {
      stars.push(<circle key={i} cx={10 + rng() * 280} cy={8 + rng() * 96} r={0.6 + rng() * 1.6} fill={pal.sun} opacity={0.28 + rng() * 0.6} />);
    }
    const rays = card?.type === 'spell' ? [0, 30, 60, 90, 120, 150] : null;
    return { pal, motif, sunX, sunY, sunR, fujiX, waves, stars, isLegend, isEpic, rays };
  }, [seed, card?.hero, card?.motif, card?.rarity, card?.type]);

  const { pal, motif, sunX, sunY, sunR, fujiX, waves, stars, isLegend, isEpic, rays } = art;
  const rng2 = useMemo(() => rngFrom(seed ^ 0x9e3779b9), [seed]);
  const sealKanji = (card?.name || '神').slice(0, 1);

  return (
    <svg className={`card-art-svg ${className}`} viewBox="0 0 300 210" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={`sky${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={pal.sky[0]} /><stop offset="40%" stopColor={pal.sky[1]} />
          <stop offset="76%" stopColor={pal.sky[2]} /><stop offset="100%" stopColor={pal.sky[3]} />
        </linearGradient>
        <radialGradient id={`glow${uid}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={pal.sun} stopOpacity="0.72" /><stop offset="100%" stopColor={pal.sun} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`ink${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#050308" stopOpacity="0" /><stop offset="100%" stopColor="#050308" stopOpacity="0.65" />
        </linearGradient>
        <pattern id={`wavePat${uid}`} width="24" height="12" patternUnits="userSpaceOnUse">
          <path d="M 0 12 A 12 12 0 0 1 24 12" fill="none" stroke={pal.sun} strokeWidth="0.7" opacity="0.09" />
        </pattern>
      </defs>
      <rect width="300" height="210" fill={`url(#sky${uid})`} />
      <rect width="300" height="210" fill={`url(#wavePat${uid})`} />
      {stars}
      <circle cx={sunX} cy={sunY} r={sunR * 2.3} fill={`url(#glow${uid})`} />
      <circle cx={sunX} cy={sunY} r={sunR} fill={pal.sun} opacity="0.92" />
      <circle cx={sunX} cy={sunY} r={sunR + 8} fill="none" stroke={pal.sun} strokeWidth="1.1" opacity="0.38" />
      {/* Distant Mt. Fuji & ridge silhouettes */}
      <path d={`M ${fujiX - 75} 165 Q ${fujiX - 28} 128 ${fujiX - 10} 92 L ${fujiX + 10} 92 Q ${fujiX + 28} 128 ${fujiX + 75} 165 Z`} fill={pal.ink} opacity="0.28" />
      <path d={`M -10 150 Q 56 96 112 142 Q 148 170 188 134 Q 232 94 310 138 L 310 210 L -10 210 Z`} fill={pal.ink} opacity="0.35" />
      <path d={`M -10 164 Q 40 120 86 152 Q 136 182 182 146 Q 242 108 310 162 L 310 210 L -10 210 Z`} fill={pal.ink} opacity="0.52" />
      {rays && (
        <g transform="translate(150 102)" opacity="0.14">
          {rays.map((a) => <line key={a} x1="-180" y1="0" x2="180" y2="0" stroke={pal.accent2} strokeWidth="1.4" transform={`rotate(${a})`} />)}
        </g>
      )}
      {renderMotif(motif, pal, rng2)}
      {waves}
      <rect width="300" height="210" fill={`url(#ink${uid})`} opacity="0.52" />
      <text x="288" y="54" textAnchor="end" fontSize="54" fontWeight="700" fontFamily="'Microsoft YaHei', sans-serif" fill={pal.sun} opacity="0.14">{HERO_KANJI[card?.hero] || '神'}</text>
      <g transform="translate(264 178)" opacity="0.94">
        <rect x="-17" y="-17" width="34" height="34" rx="4" fill="#b91d2c" transform="rotate(-4)" />
        <rect x="-13" y="-13" width="26" height="26" rx="2" fill="none" stroke="#ffd9c2" strokeWidth="1.2" opacity="0.78" transform="rotate(-4)" />
        <text x="0" y="8" textAnchor="middle" fontSize="21" fontFamily="'Microsoft YaHei', sans-serif" fontWeight="700" fill="#fff3e2" transform="rotate(-4)">{sealKanji}</text>
      </g>
      {(isEpic || isLegend) && (
        <rect x="4" y="4" width="292" height="202" rx="10" fill="none" stroke={isLegend ? pal.accent2 : pal.accent} strokeWidth={isLegend ? 2.2 : 1.4} opacity={isLegend ? 0.65 : 0.42} />
      )}
    </svg>
  );
}
