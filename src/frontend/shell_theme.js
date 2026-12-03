'use strict';
// Lampa shell design tokens (DECISIONS #10): near-black ground, large rounded
// translucent cards, one accent (#78bfff), Ubuntu type, generous air.
//
// Geometry is in logical px of the full-width page: 1600 x 600 (the
// browser_layout.js override, glass 1920 x 720, so 1 logical px = 1.2 device
// px). Text y is the baseline. Nothing here draws.
//
// Sizes respect the glass:
//   - text never smaller than 21 logical px (about 2.6 mm on the 10.25" panel);
//   - every touch / controller target at least 72 logical px on its short side
//     (11 mm on the 10.25" panel; 13 mm on 12.3", 9.5 mm on 8.8").
// Font sizes are chosen so the baked Ubuntu atlases (label 18/24/32/44,
// bold 24/32/44/64, light 32/64) are never scaled up at 1.2x: label <= 36,
// bold <= 52, light <= 52. The 64 px atlases are Latin-only, so any text that
// may be Cyrillic stays <= 36 (shell_widgets.text() enforces it); `hero` is
// for the Latin wordmark only.

const T = {
    W: 1600,
    H: 600,            // page height incl. the 80 px "extra" strip in fullscreen
    margin: 56,        // left/right page margin
    gutter: 24,        // space between cards
    top: 112,          // first content row below a screen header

    // colours (#rrggbbaa where translucent)
    bg: '#05070a',
    surface: '#ffffff0d',      // resting card / control (5 %)
    surfaceHi: '#ffffff1c',    // the element the controller is on (11 %)
    surfaceSunk: '#00000066',  // input field well
    line: '#ffffff14',         // hairline separators
    text: '#f2f5f9',
    dim: '#9ba7b7',            // secondary text, 8.3:1 on bg
    faint: '#7c8798',          // hints, 5.3:1 on bg
    off: '#5a6473',            // disabled text
    accent: '#78bfff',
    accentInk: '#04111e',      // text on an accent fill
    accentSoft: '#78bfff1f',   // accent-tinted surface (the primary card)
    accentSoftHi: '#78bfff33',
    accentHi: '#9ad0ff',       // a focused primary (accent-filled) button
    raised: '#161b23',         // opaque cards over the scrim: dialogs, overlays, the off-site bar
    toast: '#1e2733',          // the short notice in the header band
    warnSoft: '#ffb02024',     // warn-tinted badge ("experimental")
    disc: '#ffffff12',         // icon discs on the Home cards
    discHi: '#ffffff24',       // the same, focused
    ok: '#5bd68a',
    warn: '#ffb020',
    crit: '#ff5a52',
    scrim: '#05070aeb',        // behind dialogs and over the Lampa page
    cover: '#05070a',          // opaque cover (driving: the picture must go)

    // the display's own focus ring (browser_layout.js _drawChrome); drawn by the
    // kit, never by the shell. Kept here for the PC preview only.
    focusRing: '#ff5b52',

    r: { card: 28, control: 20, key: 16, chip: 22, field: 20 },
    font: { regular: 'label', bold: 'bold', light: 'light' },
    size: { hero: 52, title: 36, h2: 30, value: 26, body: 24, caption: 21, key: 30 },

    tapMin: 72,        // short side of every target
    ctlH: 72,          // buttons
    rowH: 88,          // settings rows / list rows
    minText: 21
};

module.exports = T;
