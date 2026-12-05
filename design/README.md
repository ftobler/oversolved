# Design references

Design studies made outside the repo, kept here as references. None of them is
production code; the app implements what it takes from them in its own
components.

Each study has a dev-only gallery under `just dev`, named after its folder:
`/brand` and `/ui-style-lit`. A gallery reads the folder directly (edit,
reload) and draws the app's current look beside the study.

- `brand/`: the brand study (logo, mark, splash). Partly applied: see its README.
- `ui-style-lit/`: "Oversolved Lit", a UI style study (tokens, component specs,
  icon redraws). The designer worked from screenshots only, without repo
  access, so it is not applied. Its values and claims ("Changed" notes, sampled
  colours, component names) are to be checked against the app, and the user
  directs which parts are taken before any of it lands. Its icons in
  particular are an independent take drawn without the app's set and are not
  trusted by default: the app's icons come from `oversolved/icons/`.
