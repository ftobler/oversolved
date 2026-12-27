# Design references

Design studies made outside the repo, kept here as references. None of them is
production code; the app implements what it takes from them in its own
components.

Each study has a dev-only gallery under `just dev`, named after its folder:
`/brand` and `/ui-style-lit`. A gallery reads the folder directly (edit,
reload) and draws the app's current look beside the study.

- `brand/`: the brand study (logo, mark, splash). Partly applied: see its README.
- `ui-style-lit/`: "Oversolved Lit", a UI style study (tokens, component specs,
  icon redraws). Mostly applied since 2026-12-08; `RECONCILE.md` holds the
  user's decisions and what is still open. The designer worked from screenshots
  only, without repo access, so its remaining claims ("Changed" notes, sampled
  colours) are to be checked against the app, and the user directs which
  further parts are taken. Its icons in
  particular are an independent take drawn without the app's set and are not
  trusted by default: the app's icons come from `oversolved/icons/`.
