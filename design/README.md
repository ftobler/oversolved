# Design references

Design studies made outside the repo, kept here. None of them is production
code; the app implements what it takes from them in its own components.

- `brand/`: the brand study (logo, mark, splash). Partly applied: see its
  README. It has a dev-only gallery under `just dev` at `/brand`, which reads
  the folder directly (edit, reload) and shows the study alone.
- `ui-style-lit/`: "Oversolved Lit", an independent UI style study (tokens,
  component specs, icon redraws), kept here until it moves to its own repo.
  It is self-contained and is viewed through its own site build, not through
  `just dev`; see its `README.md`. Mostly applied to the app since 2026-12-08;
  its `apps/oversolved/reconcile.md` is a frozen record of the decisions and
  what is still open. The designer worked from screenshots only, without repo
  access, so its remaining claims ("Changed" notes, sampled colours) were
  checked against the app as it was then.
