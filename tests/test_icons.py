"""Guard the icon set's registry in the oversolved/icons/ package.

Importing the icons package runs every `@icon` decorator against icon_cairo's
module-level registry. `just icons` walks that registry to write the SVGs, so a
duplicate output path would mean one icon silently overwrites another's file.
This is the cheap invariant; per-icon pixel goldens would just pin the art.

Mirrors the build invocation (`python oversolved/icons.py`) by putting
oversolved/ on sys.path: the icons package imports icon_cairo as a top-level module.
"""

import math
import pathlib
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import Counter

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _mirror_brackets():
    """The two mitered bracket paths of feature-mirror.svg as attribute dict and points."""
    root = ET.parse(ROOT / "app/src/assets/icons/feature-mirror.svg").getroot()
    paths = []
    for elem in root.iter("{http://www.w3.org/2000/svg}path"):
        if elem.attrib.get("stroke-linejoin") != "miter":
            continue
        coords = [float(v) for v in re.findall(r"-?\d+(?:\.\d+)?(?:e[-+]?\d+)?", elem.attrib["d"])]
        paths.append((elem.attrib, list(zip(coords[0::2], coords[1::2]))))
    assert len(paths) == 2, "feature-mirror.svg must have two bracket paths"
    return paths


def _load(monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "oversolved"))
    import icon_cairo
    import icons

    return icons, icon_cairo


def _only_entry(monkeypatch, icon_cairo, target, draw):
    """Point the registry at a single icon so the check runs on one file."""
    monkeypatch.setattr(icon_cairo, "_registry", [(str(target), draw, 0, 0, 0)])


def _draw_square(ctx):
    ctx.rectangle(0.2, 0.2, 0.6, 0.6)
    ctx.fill()


def test_icon_registry_output_paths_are_unique(monkeypatch):
    _icons, icon_cairo = _load(monkeypatch)
    paths = [entry[0] for entry in icon_cairo._registry]
    assert paths, "importing icons must register at least one icon"

    duplicates = sorted(p for p, n in Counter(paths).items() if n > 1)
    assert not duplicates, f"duplicate icon output paths: {duplicates}"


def test_every_committed_svg_has_a_generator(monkeypatch):
    """The generator owns the set: a hand-drawn SVG in assets/icons is drift.

    `iconModules` resolves icons by name, so an unused-looking file can still
    be a computed consumer. The set comparison is the honest check: every file
    is generated, and every generator writes a file that exists.
    """
    _icons, icon_cairo = _load(monkeypatch)
    generated = {pathlib.Path(entry[0]).name for entry in icon_cairo._registry}
    committed = {path.name for path in (ROOT / "app/src/assets/icons").glob("*.svg")}

    assert not committed - generated, f"SVGs with no generator: {sorted(committed - generated)}"
    assert not generated - committed, f"generators with no SVG: {sorted(generated - committed)}"


def test_context_menu_svgs_render_distinct_pictures(monkeypatch):
    """A unique file name is not a unique picture: Color and Edit once held one
    shared drawing under two paths, which a name comparison passes. Comparing
    the rendered content is what makes every context-menu slot its own icon."""
    _icons, _icon_cairo = _load(monkeypatch)
    files = sorted((ROOT / "app/src/assets/icons").glob("context-*.svg"))
    assert files, "the context menu has no icons to compare"

    seen: dict[str, str] = {}
    for path in files:
        text = path.read_text().strip()
        assert text not in seen, f"{path.name} renders the same picture as {seen[text]}"
        seen[text] = path.name


def test_check_all_flags_a_stale_svg(tmp_path, monkeypatch):
    _icons, icon_cairo = _load(monkeypatch)
    target = tmp_path / "icons" / "stale.svg"
    target.parent.mkdir(parents=True)
    target.write_text("<svg>stale</svg>")
    _only_entry(monkeypatch, icon_cairo, target, _draw_square)

    assert icon_cairo.check_all() == [str(target)]
    assert target.read_text() == "<svg>stale</svg>", "the check wrote the file"


def test_check_all_flags_a_missing_svg(tmp_path, monkeypatch):
    _icons, icon_cairo = _load(monkeypatch)
    target = tmp_path / "missing" / "gone.svg"
    _only_entry(monkeypatch, icon_cairo, target, _draw_square)

    assert icon_cairo.check_all() == [str(target)]
    assert not target.exists(), "the check created the SVG"
    assert not target.parent.exists(), "the check created the icon directory"


def test_check_all_passes_a_fresh_svg(tmp_path, monkeypatch):
    _icons, icon_cairo = _load(monkeypatch)
    target = tmp_path / "fresh.svg"
    _only_entry(monkeypatch, icon_cairo, target, _draw_square)

    icon_cairo._draw_one(target, _draw_square, 0)

    assert icon_cairo.check_all() == []


def test_render_matches_the_writer(tmp_path, monkeypatch):
    """`render` and the writer share one pass, so a check cannot drift from it."""
    _icons, icon_cairo = _load(monkeypatch)
    target = tmp_path / "sample.svg"

    icon_cairo._draw_one(target, _draw_square, 30, 0.1, -0.2)

    rendered = icon_cairo.render(_draw_square, 30, 0.1, -0.2)
    assert target.read_text().strip() == rendered.strip()


def test_committed_svgs_match_a_fresh_render(monkeypatch):
    """The checked-in SVG is the generator's output, not an older drawing.

    No gate regenerates the SVGs: `just icons-check` and this test both call
    check_all, which renders every registry entry in memory and compares it
    with the committed file, so a stale file fails by name without being
    repaired silently.
    """
    _icons, icon_cairo = _load(monkeypatch)
    # The registry stores repo-relative paths, as `just icons` runs from the root.
    monkeypatch.chdir(ROOT)

    stale = icon_cairo.check_all()

    assert not stale, f"SVGs that do not match their generator: {sorted(stale)}"


def test_icons_check_exits_nonzero_on_drift(tmp_path):
    """The CLI must fail, not repair, when the committed SVGs are not there.

    Running from an empty directory makes every registry path missing, which is
    the drift case without touching the checked-in files.
    """
    result = subprocess.run(
        [sys.executable, str(ROOT / "oversolved/icons.py"), "--check"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 1, result.stdout + result.stderr
    assert "app/src/assets/icons/" in result.stdout
    assert "run `just icons` and commit the result" in result.stdout
    assert list(tmp_path.iterdir()) == [], "the check wrote into the tree"


def test_draw_all_renders_each_registry_entry(tmp_path, monkeypatch):
    _icons, icon_cairo = _load(monkeypatch)
    monkeypatch.setattr(icon_cairo, "_registry", [])

    targets = [tmp_path / "first.svg", tmp_path / "second.svg"]

    def draw(ctx):
        ctx.move_to(0.2, 0.2)
        ctx.line_to(0.8, 0.8)
        icon_cairo.stroke(ctx, 1.5)

    for target in targets:
        icon_cairo.icon(str(target))(draw)

    icon_cairo.draw_all()

    for target in targets:
        assert target.exists(), f"{target.name} was not rendered"
        assert "<svg" in target.read_text()


def test_mirror_brackets_mirror_each_other_with_one_stroke_width():
    """The two brackets are the same weight and mirror images about x = 0.5."""
    paths = _mirror_brackets()
    solid = [(attrs, points) for attrs, points in paths if "stroke-dasharray" not in attrs]
    dashed = [(attrs, points) for attrs, points in paths if "stroke-dasharray" in attrs]
    assert len(solid) == 1 and len(dashed) == 1, "one bracket is solid, the other dashed"
    (left_attr, left_points), (right_attr, right_points) = solid[0], dashed[0]

    assert all(x < 0.5 for x, _ in left_points), "the solid bracket is the left one"
    assert float(left_attr["stroke-width"]) == pytest.approx(float(right_attr["stroke-width"]))
    assert float(left_attr["stroke-width"]) == pytest.approx(1.5 / 24)
    assert len(left_points) == len(right_points) == 4
    for (lx, ly), (rx, ry) in zip(left_points, right_points):
        assert lx == pytest.approx(1.0 - rx, abs=1e-4)
        assert ly == pytest.approx(ry, abs=1e-4)


def test_mirror_bracket_dashes_are_symmetric_and_draw_both_corners():
    """The dashed bracket's pattern fits it evenly and reads the same either way."""
    paths = _mirror_brackets()
    solid = [pair for pair in paths if "stroke-dasharray" not in pair[0]]
    dashed = [pair for pair in paths if "stroke-dasharray" in pair[0]]
    assert len(solid) == 1 and len(dashed) == 1, "one bracket is solid, the other dashed"
    attrs, points = dashed[0]

    dash, gap = (float(v) for v in attrs["stroke-dasharray"].split())
    offset = float(attrs["stroke-dashoffset"])
    period = dash + gap

    # The period is half the back, so a later resize keeps the fit.
    back = abs(points[-1][1] - points[0][1])
    assert period == pytest.approx(back / 2, abs=1e-3)
    # Starting half a dash in centres a dash on every corner and both ends.
    assert offset == pytest.approx(dash / 2, abs=1e-4)

    segments = [math.dist(a, b) for a, b in zip(points, points[1:])]
    length = sum(segments)

    def phase(distance):
        return (distance + offset) % period

    # Both corners sit in the middle of a dash rather than in a gap.
    corner = segments[0]
    for distance in (corner, corner + segments[1]):
        assert phase(distance) == pytest.approx(dash / 2, abs=2e-3)
        assert phase(distance) < dash

    # The phase at the end matches the start, and every sampled point agrees
    # with its mirror across the path's middle.
    assert phase(length) == pytest.approx(offset, abs=2e-3)
    for i in range(1, 200):
        t = length * i / 200
        a, b = phase(t), phase(length - t)
        edge = min(a, abs(a - dash), period - a, b, abs(b - dash), period - b)
        if edge < 2e-3:
            continue
        assert (a < dash) == (b < dash), f"asymmetric dash at {t}"
