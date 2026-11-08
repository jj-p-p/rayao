// The presets Milkdrop plays (ADR-0016): "more like kaleidoscopes, not so erratic".
// Chosen by measuring all 107 of Webamp's with real music: each rendered for 5 seconds,
// then scored on how much of the image mirrors itself (left-right, top-bottom, half turn)
// and how much it changes between frames. In order, most symmetric first.
// Kept: symmetry >= 0.45, average change <= 30, largest jump <= 45, not nearly black.

export const MILKDROP_PRESETS: readonly string[] = [
  "Fumbling_Foo + En D & Martin - Mandelverse",
  "Zylot - True Visionary (Final Mix)",
  "Halfbreak - Light of Breakers",
  "Goody - The Wild Vort",
  "Unchained - Unified Drag 2",
  "Rovastar + Loadus + Geiss - FractalDrop (Triple Mix)",
  "$$$ Royal - Mashup (220)",
  "martin - witchcraft reloaded",
  "Unchained - Rewop",
  "Zylot - Star Ornament",
  "Aderrasi - Potion of Spirits",
  "sawtooth grin roam",
  "$$$ Royal - Mashup (197)",
  "Rovastar - Oozing Resistance",
  "ShadowHarlequin - LovelyShinySquares [ liquid starburst rmx ] - unchained + rovaster - luckless - martin - starfield sector",
  "Cope - The Neverending Explosion of Red Liquid Fire",
  "Eo.S. - glowsticks v2 05 and proton lights (+Krash′s beat code) _Phat_remix02b",
  "fiShbRaiN + Flexi - witchcraft 2.0",
  "martin, flexi, fishbrain + sto - enterstate [random mashup]",
  "high-altitude basket unraveling - singh grooves nitrogen argon nz+",
  "Phat+fiShbRaiN+Eo.S_Mandala_Chasers_remix",
];
