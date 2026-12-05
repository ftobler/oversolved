"""Entry script for `just icons` and `just icons-check`: render the icon package.

`from icons import draw_all` resolves to the sibling `icons/` package (a
package shadows a top-level module of the same name), so importing it populates
icon_cairo's registry and draw_all writes every SVG. Keeping this file means
the build invocation stays `python oversolved/icons.py`.

With `--check` the same registry is rendered in memory and compared against the
committed files, so a gate can fail on a stale SVG without writing one.
"""

import logging
import sys

from icons import check_all, draw_all

if __name__ == "__main__":
    # icon_cairo logs each SVG it creates or updates; without a handler those
    # lines were dropped and `just icons` said nothing, so a change to a shared
    # helper gave no list of the icons it touched.
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    if "--check" in sys.argv[1:]:
        stale = check_all()
        if stale:
            for path in stale:
                print(path)
            print("stale icon SVGs; run `just icons` and commit the result")
            raise SystemExit(1)
    else:
        draw_all()
