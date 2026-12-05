# Oversolved Brand Design: design reference

This is the Oversolved brand study: a design mockup created in a visual
design tool, exported as a standalone page. Treat it as a REFERENCE MOCKUP,
not production code: the markup and inline styles carry the design's precise
values (colors, font sizes, spacing, radii, shadows, layout), which an
implementation should replicate faithfully in its own components and styling
system rather than copy wholesale.

## Contents

- `Brand.dc.html`: the artboard (a Design Component: an `<x-dc>`
  template + a small logic class). The values to replicate live in its
  inline `style="…"` attributes and the `<helmet><style>` block.
- `support.js`, `vendor/react*.js`: the runtime that renders the
  component in a browser; not part of the design.

## In the app

`frontend/src/components/brand/` implements the mark: the "OS" glyphs are
outlined to a path (`osGlyphs.ts`), so the app ships no Montserrat. The
letters are a mask with the slash cut out, so the slash always shows the
surface behind the mark. The header logo is the mark alone, "Colour on
black", with the "two shutters" reveal on hover. The splash is
"Loading: triangle wave" as a gauge: the wave's height is the load progress
and only its teeth's sideways flow runs freely.

`os-tile.svg` is the README logo: the one-colour mark, white on a black
rounded tile, so it reads on light and dark pages alike. Its glyph outline is
the app's, kept equal by a test.

## Viewing

Serve the folder (e.g. `python3 -m http.server`) and open `Brand.dc.html`;
some browsers block the scripts over file://. The page loads Montserrat and
Space Grotesk from Google Fonts, so offline it falls back to system fonts.
This is a design reference only; the app itself never fetches from a CDN.
