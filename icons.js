// icons.js — weapon silhouettes for the weapon wheel and HUD (SVG, 100×50 box,
// drawn in currentColor so CSS can tint them).
export const ICONS = {
  fists: '<rect x="27" y="16" width="44" height="25" rx="9"/><circle cx="34" cy="17" r="7.5"/><circle cx="45" cy="14.5" r="8"/><circle cx="56.5" cy="14.5" r="8"/><circle cx="66" cy="18" r="6.5"/>'
    + '<rect x="22" y="28" width="30" height="10" rx="5" transform="rotate(-10 37 33)"/><rect x="68" y="24" width="16" height="15" rx="4"/>'
    + '<path d="M38 22v8M49 20v8M60 21v8" stroke="rgba(0,0,0,.35)" stroke-width="2.5" fill="none"/>',
  pistol: '<path d="M12 14h62v12H44l-5 20H25l5-20H12z"/><rect x="74" y="16" width="10" height="5" rx="1"/><path d="M44 26h8l-2 9h-9" fill="none" stroke="currentColor" stroke-width="3"/>',
  smg: '<path d="M14 17h50v12H58l-2 16h-9l2-16H38l-3 10h-9l3-10H14z"/><rect x="64" y="20" width="22" height="5" rx="1"/><path d="M4 18h12v9H4z"/><path d="M40 29h8l-1 12h-8z" opacity=".75"/>',
  shotgun: '<path d="M4 25l17-7h20v-3h55v7H42v8H31l-7 9H9z"/><rect x="50" y="23" width="22" height="7" rx="2" opacity=".8"/>',
  rifle: '<path d="M2 26l14-8h38v-5h6v5h26v6H64v5H48l-2 15h-8l1-15h-6l-4 11h-9l4-11H16z"/><path d="M40 29h8l3 15h-8z" opacity=".8"/><rect x="86" y="20" width="12" height="3"/>',
  sniper: '<path d="M2 29l12-8h54v4h30v4H62v4H34l-3 11h-8l3-11H14z"/><rect x="30" y="11" width="28" height="7" rx="3.5"/><rect x="38" y="18" width="4" height="4"/><rect x="50" y="18" width="4" height="4"/>',
  grenade: '<ellipse cx="46" cy="31" rx="13" ry="15"/><rect x="40" y="11" width="12" height="7" rx="2"/><path d="M52 12l15 8-2 4-15-7z"/><circle cx="35" cy="13" r="5" fill="none" stroke="currentColor" stroke-width="3"/>'
    + '<path d="M36 26h20M36 34h20" stroke="rgba(0,0,0,.3)" stroke-width="2.5"/>',
};
// shop extras: a box of rounds and a vest
ICONS.ammo = '<rect x="22" y="22" width="56" height="22" rx="3"/>' + [30, 40, 50, 60, 70].map(x => `<rect x="${x - 3}" y="8" width="6" height="16" rx="3"/>`).join('');
ICONS.armor = '<path d="M34 6 L44 6 Q50 14 56 6 L66 6 L76 14 L72 26 L72 46 L28 46 L28 26 L24 14 Z"/>';
export const iconSvg = id => `<svg viewBox="0 0 100 50" aria-hidden="true" fill="currentColor">${ICONS[id] || ''}</svg>`;
