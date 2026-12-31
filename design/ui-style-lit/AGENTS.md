# Oversolved Lit: guide for agents

This repo is a growing design study: the **Oversolved Lit** UI style and its
component previews. It is not a library, not a runtime dependency and not an
app. Nothing in it is imported by another project.

The first chapter is Oversolved, a browser CAD tool: the tokens, hue roles,
viewport palette and 71 sample icons are its provenance. Later apps add their
own material under `apps/<app>/` the same way.

**Apps diverge from the study.** Adopting it means copying files and adapting
them; there is no shared token import, symlink, package dependency or check
between an app and this repo. Nothing syncs.

## Read first

1. `README.md`: the spec, the four rules, the finish, layout, typography.
2. `tokens.css`: every token and its note. Notes that say "the app" are
   provenance for how a value was chosen, not live requirements.
3. `components/<Name>/preview.html`: open it straight from disk (the three
   head links resolve locally) to see the card at its drawn size. Its
   `README.md` lists states and tokens.
4. `apps/oversolved/reconcile.md`: a frozen snapshot of how the study's
   claims were reconciled with Oversolved. Paths and hashes in it are not
   part of this repo.

`scripts/build-site.mjs` builds the optional static gallery in `_site/` (run
`npm ci` then `npm run build`). The design files need no install or build.

## Adopting the system in an app

1. Copy `tokens.css`, `components/bundle.css` and `assets/fonts/` (with
   `fonts.css`) into a styles folder in the target app, e.g. `styles/lit/`.
   Set up the app's own token sheet or use the copied one as its base.
2. Map the app's semantic roles onto the hue table in the README: pink is an
   open mutation, violet is sketch geometry, blue is panel action and
   selection, orange is viewport selection outside edits, amber is warning,
   red is error, green and dark red are commit and discard. Do not reuse a
   hue for a second job.
3. Use the previews as ground truth when porting a component. Copy the
   markup class and the matching rule from `bundle.css`, then rename it to
   the app's convention; do not invent a look from memory.
4. Bring your own icons if the sample set does not fit: the rule is that an
   icon inherits `currentColor` from the text beside it, never draws its own
   colour.

## The four rules in brief

1. **One line tall is `radius-control` (9px); things that hold others use
   larger radii.** Nesting: a child's radius is at most the parent's minus
   its padding. Only pills that are round by nature (switches, swatches,
   badges, slider tracks) use `radius-pill`. Anything at the window edge is
   square; table rows are square.
2. **No borders; edges come from the finish.** Separation is tone steps
   (`bg` -> `surface`/`surface-frost` -> `raised`/`control`, with `well`
   darker for fields). The only lines are the `edge`/focus tokens applied
   through classes: the focus ring inside the pick-chip slot, the inset edge
   inside `shadow-float`, header and frame hairlines, and the inner ring
   inside the lit finish.
3. **One channel, one meaning.** Row fill and label say how you are
   interacting (rest, hover, selected, related, editing); the icon badge
   says health (warn, error, free); opacity says whether it is in view.
4. **Each hue has one job** (see the README table). Do not introduce a hue
   change on hover.

## Don'ts

- Do not write `border:` in a component; use tone steps or an approved edge
  class.
- Do not use literal radii on controls; pick a token (`--radius-*`).
- Do not draw an outer ring or a second ring around the lit finish.
- Do not change a hue on hover; brighten the control instead. The drawing
  sheet's `hover-ink` is the one exception.
- Do not add a focus ring to ordinary controls; only the pick-chip slot has
  one.
- Do not use `text-transform: uppercase`, extra type sizes, or a hue for a
  status label instead of its badge/icon.

## Validation checklist

- Grep the app for forbidden patterns: `border:`, `border-radius:` with a
  literal px value, `text-transform: uppercase`, and hex colours outside the
  token file.
- Check every new component in each state: rest, hover, selected, disabled,
  and focus. Hover must brighten, never change hue; disabled must be a flat
  reduced-contrast tone; focus must follow the pick-chip exception only.
- Check radii against nesting: child radius <= parent radius - padding.
- Check colour roles against the hue table: no job borrowed from another
  hue.
- Open the matching preview from disk and compare beside your rendering.

## Adding another app's material

Create `apps/<app>/` and put that app's provenance there, e.g.
`apps/<app>/reconcile.md` and `apps/<app>/tokens/`. Keep its tokens, hue map
and notes local to its folder; add a section to `README.md` only when the
material introduces a general rule. Do not edit another app's folder when
adding a new one: the study grows by addition, and each app is free to
diverge from the shared sheet.
