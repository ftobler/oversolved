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
- `os-logo-black.svg`, `os-logo-white.svg`: the README logo, the OS mark bare with
  no tile behind it, one file per page scheme.

## In the app

`frontend/src/components/brand/` implements the mark: the "OS" glyphs are
outlined to a path (`osGlyphs.ts`), so the app ships no Montserrat. The
letters are a mask with the slash cut out, so the slash always shows the
surface behind the mark. The header logo is the mark alone, "Colour on
black", with the "two shutters" reveal on hover. The splash is
"Loading: triangle wave" as a gauge: the wave's height is the load progress
and only its teeth's sideways flow runs freely.

`os-logo-black.svg` and `os-logo-white.svg` are the README logo: the OS mark bare, with
no tile behind it, one ink colour per page scheme. Black marks a light page, white a dark
one, and the README picks between them with `prefers-color-scheme`. Both use full
`#000000` / `#FFFFFF`; the study paints its "Black on white" letters `#14161A`, and the
logo does not keep that ink. The slash is still a cut, so it shows the page behind the
letters, and the glyph outline is the app's, kept equal by a test. A viewer that ignores
the media query falls back to the black one, and a site theme picked by hand can answer
the query for the page rather than for the reader.

## Viewing

Under `just dev`, open `/brand`: the study page beside the marks the app draws
today (the real components, with a slider for the splash gauge). The gallery
swaps the page's Google Fonts link for self-hosted Montserrat and Space
Grotesk (`@fontsource`, dev dependencies only), since the app fetches nothing
from a CDN. The route exists only in the dev server.
