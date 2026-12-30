"""Headless Chromium as an MCP server, to look at the running dev server.

Setup: `.venv/bin/playwright install chromium` fetches the browser, but it
also needs system libraries the venv cannot provide. Without them every tool
failed with a bare "Error executing tool open_page"; the real cause was
`chrome-headless-shell: error while loading shared libraries: libnspr4.so`.
Install them once per machine with `sudo .venv/bin/playwright install-deps
chromium`. Tool failures now carry Playwright's message, so a missing library
names itself.

Beyond looking (open_page, screenshot), the tools are shaped for CSS
debugging: inspect answers which rule values and box an element ended up
with and what covers it, and hover, type_text, press_key, scroll and
set_viewport reach the states a screenshot alone cannot. reload, back,
current_url and page_text follow the tab through those states, and
console_log carries everything the console said. Screenshots take a clip
region so a small badge can be read without shrinking the viewport, and
set_viewport's scale rasterizes screenshots at a higher pixel ratio for the
cases a crop still leaves too small.

click, hover and type_text name things by selector, and a selector click
lands on the middle of its element. controls lists what there is to name: a
role and an accessible name per control, which is how an icon-only toolbar is
discovered and how a button becomes the selector `role=button[name="Line"]`.
click_at, drag and move address the page by coordinate instead: the only way to
press a spot on a canvas, since a canvas is one large element and the app draws
its whole viewport into it. scene is the canvas's controls: it names a 3D target
(through the dev bridge the part editor installs), says where it aims and what a
click there would resolve, and can press it. Find and aim through the bridge,
act only through real input.

choose_files and drop_files bring files from the project into the page. A
raw mouse drag never becomes an HTML5 drop (Chromium makes no DataTransfer
out of it) and a native file picker has nobody to answer it, so both import
paths were out of reach before.

reset deletes the whole browser and relaunches one that has never seen this
page, so a session does not inherit the last one's documents or cookies.

The script runs as two processes. The MCP host starts the supervisor
(`webview_server.py`), which owns the stdio connection and starts this module
again with `OVERSOLVED_WEBVIEW_ENGINE=1` as a child engine process in its own
process group. The engine owns Playwright, the browser and the tab. A proxied
tool call that passes 60 seconds, or a CPU watchdog that sees the engine group
burn a core for 20 seconds, kills the whole engine group and clears the browser
and tab; the next call starts a fresh engine. `restart_server` kills the engine
on demand, even while another call is hung. Editing this file is picked up by
the next engine; editing `webview_server.py` needs a host reconnect.
"""

import asyncio
import base64
import ctypes
import mimetypes
import os
import signal
import sys
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from math import isfinite
from pathlib import Path
from typing import Any, Literal, TypedDict
from urllib.parse import urlsplit

from mcp.server.mcpserver import Image, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from playwright.async_api import Browser, CDPSession, ConsoleMessage, Page, Playwright, ViewportSize, async_playwright
from playwright.async_api import Error as PlaywrightError
from playwright.async_api import TimeoutError as PlaywrightTimeoutError

mcp = MCPServer("webview", version="0.1.0")
_pw: Playwright | None = None
_browser: Browser | None = None
_page: Page | None = None
# The SDK dispatches every request in its own task, so two concurrent first
# calls could both pass page()'s lazy-init check before either assigns: each
# would start a driver and launch a Chromium, and one of each leaks. The lock
# makes init and teardown one critical section; an unlocked Lock's fast path
# does not yield, so sequential calls pay nothing.
_init_lock = asyncio.Lock()
_messages: list[tuple[str, str]] = []
# Kept outside the page so a relaunched browser comes back at the size last
# asked for.
_viewport: ViewportSize = {"width": 1280, "height": 800}
# Screenshot pixels per CSS pixel. It never touches the page, only the capture.
_scale: float = 1.0
_ACTION_TIMEOUT_MS = 5000
# A load can outlast an interaction: a cold dev server spends its first seconds
# on the optimize-deps pass.
_NAV_TIMEOUT_MS = 30000
# A reply is not the place for a whole document tree.
_MAX_TEXT = 5000
# What a cut controls reply suggests: the snapshot can be the whole page, and
# one region at a time is how the rest of it is read.
_CONTROLS_CUT_HINT = "ask controls for one region with selector to see the rest"
# Chromium's own texture limit is about 16384; the error it answers with past it
# does not mention scale, so the limit is stated here instead.
_MAX_CAPTURE_PX = 16000
# A CDP capture carries no timeout of its own, and a compositor that never
# answers would hold the tool call open forever.
_CAPTURE_TIMEOUT_S = 20.0
# A dev server chatters; the window is bounded, with failures exempt (see _record).
_MAX_MESSAGES = 200
# The types console_log filters by: Playwright's console types, plus the
# pageerror event, which is an uncaught exception rather than a console call.
_CONSOLE_TYPES = ("debug", "log", "info", "warning", "error", "assert", "pageerror")
# What console_log's "error" level means: things that broke, not chatter.
_FAILURES = ("error", "assert", "pageerror")
# The fence of _check_url. Only the user widens it.
_ALLOWED_HOSTS = {"localhost", "127.0.0.1", "::1"}
# The bridge methods the webview may call: read-only shaping of what the page
# already shows. The bridge's mutation, script and repro paths reach past the UI
# and would test nothing, so they are not on this list and there is no generic
# evaluate behind it.
_BRIDGE_METHODS = frozenset({"inspect", "idle", "handles", "pickAt", "worldToScreen"})
# Runs in the page: the bridge the part editor installs in a dev build. Checked
# before every call, so a tab that navigated between two calls answers with the
# reason rather than a TypeError about undefined.
_BRIDGE_PRESENT_JS = "() => typeof window.__oversolved !== 'undefined' && window.__oversolved !== null"
_BRIDGE_CALL_JS = "([method, args]) => window.__oversolved[method](...args)"
_BRIDGE_MISSING = (
    "window.__oversolved is not installed: this is not a dev build (the bridge exists in "
    "development and test builds only), or the tab is not on a part editor page (the assembly "
    "and drawing editors install none, which is out of scope for this tool)"
)
# How long a click waits for the solve and the probe republish behind it.
_IDLE_TIMEOUT_S = 30.0
# scene lists this many matches: enough to choose from, not a whole model.
_MAX_MATCHES = 40
# The matches a refusal names before it counts the rest.
_MAX_LISTED = 8
# The files choose_files and drop_files may hand the page: this checkout only,
# the same edge every agent tool keeps to. A relative path is read from here,
# not from wherever the server process happened to start.
_PROJECT_ROOT = Path(__file__).resolve().parent.parent
# A drop carries its bytes as base64 inside one CDP message, which is not the
# place for a large archive; choose_files hands the path over instead.
_MAX_DROP_BYTES = 32 * 1024 * 1024


class _Clip(TypedDict):
    """The region a screenshot clips to, in page coordinates."""

    x: float
    y: float
    width: float
    height: float


# The properties that usually decide a layout question; inspect takes its own list too.
_DEFAULT_PROPERTIES = [
    "display", "position", "box-sizing", "width", "height", "min-width", "max-width",
    "margin", "padding", "border", "top", "left", "right", "bottom", "z-index",
    "overflow", "flex", "flex-direction", "align-items", "justify-content", "gap",
    "grid-template-columns", "color", "background-color", "font-family", "font-size",
    "font-weight", "line-height", "opacity", "visibility", "transform", "pointer-events",
]

# Runs in the page. elementFromPoint at the box centre names whatever is on top
# there, which answers "why is my click/hover not reaching this" directly.
_INSPECT_JS = """
(el, props) => {
  const cs = getComputedStyle(el);
  const styles = {};
  for (const p of props) styles[p] = cs.getPropertyValue(p);
  const r = el.getBoundingClientRect();
  const describe = (n) => {
    if (!n) return null;
    let s = n.tagName.toLowerCase();
    if (n.id) s += "#" + n.id;
    if (typeof n.className === "string" && n.className.trim())
      s += "." + n.className.trim().split(/\\s+/).join(".");
    return s;
  };
  const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  const covered = top !== null && top !== el && !el.contains(top);
  return {
    element: describe(el),
    box: {x: r.x, y: r.y, width: r.width, height: r.height},
    // The same box in the space a screenshot clip takes, because getBoundingClientRect
    // is viewport relative and a scrolled page shifts the two apart.
    page_box: {x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height},
    in_viewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
    covered_by: covered ? describe(top) : null,
    parent: describe(el.parentElement),
    styles,
  };
}
"""

# Where the page is and how big it is, read once per zoomed capture. The sizes
# are the max of scroll and offset because a short document element does not
# cover sticky positioning inside a taller body, and because that is the pair
# Playwright's own screenshot size takes, which the tool has to agree with.
_METRICS_JS = """
({
  x: scrollX,
  y: scrollY,
  width: innerWidth,
  height: innerHeight,
  full_width: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth,
    document.documentElement.offsetWidth, document.body.offsetWidth),
  full_height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight,
    document.documentElement.offsetHeight, document.body.offsetHeight),
})
"""

# Whether choose_files can set its files directly or has to click for a picker.
_IS_FILE_INPUT_JS = "el => el instanceof HTMLInputElement && el.type === 'file'"

# Runs in the page: the drag events a real file drop fires, carrying a
# DataTransfer whose types include "Files". A browser only fires the drop when
# a dragover handler cancelled its default; otherwise the drag leaves, and the
# script does the same, so a page without a receiver answers as it would to a
# real drop.
_DROP_JS = """
(el, files) => {
  const transfer = new DataTransfer();
  for (const f of files) {
    const raw = atob(f.data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    transfer.items.add(new File([bytes], f.name, {type: f.type}));
  }
  const r = el.getBoundingClientRect();
  const fire = (type) => {
    const event = new DragEvent(type, {
      bubbles: true, cancelable: true, composed: true, dataTransfer: transfer,
      clientX: r.x + r.width / 2, clientY: r.y + r.height / 2,
    });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  };
  fire("dragenter");
  if (!fire("dragover")) {
    fire("dragleave");
    return "refused";
  }
  return fire("drop") ? "taken" : "ignored";
}
"""


@asynccontextmanager
async def _tool_errors() -> AsyncIterator[None]:
    """Report a Playwright failure with its text.

    The SDK hides the message of any exception that is not a ToolError, which
    turned a missing system library into a bare "Error executing tool".
    """
    try:
        yield
    except PlaywrightError as exc:
        raise ToolError(exc.message.split("\nCall log:")[0]) from exc


def _check_url(url: str) -> None:
    """Decline anything but the local machine.

    A fence, not a guard: without it the server reached a LAN device and
    switched a real lamp. Widening it is meant to be a deliberate edit of
    _ALLOWED_HOSTS by the user, never a workaround an agent picks on its own.
    It guards the URL asked for, not where that URL redirects: a local page
    can still send the browser anywhere, which is the accepted limitation.
    """
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise ToolError("Only http and https URLs are allowed")
    if parts.hostname not in _ALLOWED_HOSTS:
        raise ToolError(
            f"Declined: {parts.hostname!r} is not the local machine. The webview only opens "
            f"{', '.join(sorted(_ALLOWED_HOSTS))} (the dev server). Reaching another host is the "
            "user's decision: ask them, do not work around this check."
        )


def _parse_clip(clip: str) -> _Clip:
    """Read a screenshot's clip region, "x,y,width,height" in CSS pixels."""
    try:
        x, y, width, height = (float(part) for part in clip.split(","))
    except ValueError as exc:
        raise ToolError(f'clip must be "x,y,width,height", got {clip!r}') from exc
    if not all(isfinite(value) for value in (x, y, width, height)) or width <= 0 or height <= 0:
        raise ToolError(f"clip needs four finite numbers with a positive size, got {clip!r}")
    return _Clip(x=x, y=y, width=width, height=height)


# The buttons the mouse has. Playwright names them, and a gesture tool refuses
# anything else rather than letting the press land nowhere.
_MouseButton = Literal["left", "middle", "right"]


def _check_point(x: float, y: float) -> None:
    """A point the page can receive: finite CSS pixels of the viewport."""
    if not all(isfinite(value) for value in (x, y)):
        raise ToolError(f"coordinates must be finite numbers, got {x!r},{y!r}")


def _check_button(button: _MouseButton) -> _MouseButton:
    """The button a gesture presses, refused here rather than dropped by the page."""
    if button not in ("left", "middle", "right"):
        raise ToolError(f"button must be one of left, middle, right, got {button!r}")
    return button


def _page_point(point: list[float] | None) -> tuple[float, float] | None:
    """A [x, y] in CSS pixels of the page, the space click_at takes."""
    if point is None:
        return None
    if len(point) != 2:
        raise ToolError(f"point must be [x, y], got {len(point)} numbers")
    x, y = point
    _check_point(x, y)
    return x, y


def _world_point(world: list[float] | None) -> tuple[float, float, float] | None:
    """A [x, y, z] in the document's model coordinates."""
    if world is None:
        return None
    if len(world) != 3:
        raise ToolError(f"world must be [x, y, z], got {len(world)} numbers")
    if not all(isfinite(value) for value in world):
        raise ToolError(f"world must be three finite numbers, got {world!r}")
    return world[0], world[1], world[2]


def _fit_clip(clip: _Clip, full_width: float, full_height: float) -> _Clip:
    """Fit a requested region to the document, so a crop means the same at any scale.

    Playwright trims a clip to the document and errors when it lies wholly
    outside it; Chromium's capture call answers with blank bands instead. Both
    are a surprise, so the region is fitted here and the caller is told when the
    request has no part of the page in it.
    """
    left = max(clip["x"], 0.0)
    top = max(clip["y"], 0.0)
    right = min(clip["x"] + clip["width"], full_width)
    bottom = min(clip["y"] + clip["height"], full_height)
    if right <= left or bottom <= top:
        raise ToolError(
            f"clip {clip['x']:g},{clip['y']:g},{clip['width']:g},{clip['height']:g} lies outside the page, "
            f"which is {full_width:g}x{full_height}"
        )
    return _Clip(x=left, y=top, width=right - left, height=bottom - top)


def _capture_limit(region: _Clip) -> None:
    """Refuse a capture surface Chromium cannot rasterize.

    The scale multiplies the region, and past its texture limit Chromium answers
    with an internal error that never mentions the scale, so the limit is named
    here.
    """
    width = region["width"] * _scale
    height = region["height"] * _scale
    if width > _MAX_CAPTURE_PX or height > _MAX_CAPTURE_PX:
        raise ToolError(
            f"that capture is {int(width)}x{int(height)} pixels at scale {_scale:g}, over the "
            f"{_MAX_CAPTURE_PX} limit; lower scale or use a smaller clip"
        )


async def _clip_region(p: Page, clip: str) -> _Clip:
    """The clip argument, read and fitted to the page's document."""
    info = await p.evaluate(_METRICS_JS)
    return _fit_clip(_parse_clip(clip), float(info["full_width"]), float(info["full_height"]))


def _capped(text: str) -> str:
    """Cut visible page text to the reply size, and say when the page was longer."""
    if len(text) <= _MAX_TEXT:
        return text
    return text[:_MAX_TEXT] + f"\n[... {len(text) - _MAX_TEXT} more characters]"


def _record(kind: str, text: str) -> None:
    """Keep the newest entries, but let a failure outlive a log storm.

    A dev server can log hundreds of lines between two errors (the kernel's
    STEP writer alone does), so the oldest successful message goes first.
    """
    _messages.append((kind, text))
    if len(_messages) <= _MAX_MESSAGES:
        return
    for index, (other, _) in enumerate(_messages):
        if other not in _FAILURES:
            del _messages[index]
            return
    del _messages[0]


def _on_console(message: ConsoleMessage) -> None:
    _record(message.type, message.text)


def _matches(kind: str, level: str) -> bool:
    """Whether a recorded message belongs to the level console_log was asked for.

    "error" carries page errors and failed assertions too: an uncaught
    exception, console.error and console.assert are the same question, and a
    separate level would only be forgotten.
    """
    if level == "all":
        return True
    if level == "error":
        return kind in _FAILURES
    return kind == level


def _named(value: str, name: str) -> str:
    """A selector or region the caller really meant.

    Playwright answers an empty selector with a CSS parse error, which reads like
    a problem with the page rather than with the call.
    """
    if not value.strip():
        raise ToolError(f"{name} must not be empty")
    return value


def _argument(value: str | None, name: str) -> str | None:
    """An optional argument: left out is absent, an empty string is a mistake."""
    return None if value is None else _named(value, name)


def _project_files(paths: list[str]) -> list[Path]:
    """The files a call names, each one a regular file inside the project.

    A relative path is read from the project root. The fence is checked on the
    resolved path, so a symlink or a ".." that leads out of the checkout is
    refused like an absolute path outside it.
    """
    if not paths:
        raise ToolError("paths must name at least one file")
    files: list[Path] = []
    for raw in paths:
        raw = _named(raw, "path")
        resolved = (_PROJECT_ROOT / raw).resolve()  # an absolute raw replaces the root
        if not resolved.is_relative_to(_PROJECT_ROOT):
            raise ToolError(f"{raw!r} lies outside the project ({_PROJECT_ROOT}); only its files can be handed over")
        if not resolved.is_file():
            raise ToolError(f"{raw!r} is not a file in the project")
        files.append(resolved)
    return files


def _drop_payload(files: list[Path]) -> list[dict[str, str]]:
    """The files as the drop script builds them: name, type and base64 bytes."""
    contents = [file.read_bytes() for file in files]
    total = sum(len(content) for content in contents)
    if total > _MAX_DROP_BYTES:
        raise ToolError(
            f"those files are {total} bytes, over the {_MAX_DROP_BYTES} a drop carries; "
            "choose_files hands a large file over by path"
        )
    return [
        {
            "name": file.name,
            "type": mimetypes.guess_type(file.name)[0] or "",
            "data": base64.b64encode(content).decode("ascii"),
        }
        for file, content in zip(files, contents, strict=True)
    ]


def _record_page_error(error: BaseException) -> None:
    """An uncaught exception is a console entry with the pageerror type."""
    _record("pageerror", str(error))


async def _capture_scaled(p: Page, full_page: bool, selector: str | None, clip: str | None) -> bytes:
    """Capture at _scale pixels per CSS pixel.

    Playwright renders a screenshot at CSS pixels whatever the page's ratio, so
    a raised ratio goes through Chromium's capture call. Its clip is in page
    coordinates, while bounding_box answers in viewport coordinates, hence the
    scroll offset. The page itself is untouched, so its storage and state stay.
    The capture skips Playwright's own font wait and caret handling, which only
    matters for a page whose fonts are still loading, and it is where the capture
    size is refused: at scale 1 Playwright sizes the surface itself.
    """
    info = await p.evaluate(_METRICS_JS)
    scroll_x = float(info["x"])
    scroll_y = float(info["y"])
    width = float(info["width"])
    height = float(info["height"])
    full_width = float(info["full_width"])
    full_height = float(info["full_height"])
    # Playwright reaches past the viewport only when the document is larger than
    # it, which is worth matching: reaching past makes Chromium resize the
    # viewport to the content, and a sticky header moves with it.
    past_viewport = full_width > width or full_height > height
    if clip is not None:
        region = _fit_clip(_parse_clip(clip), full_width, full_height)
        beyond = past_viewport
    elif selector is not None:
        loc = p.locator(selector).first
        await loc.scroll_into_view_if_needed(timeout=_ACTION_TIMEOUT_MS)
        # Scrolling moved the page, and the box is in viewport coordinates.
        info = await p.evaluate(_METRICS_JS)
        scroll_x = float(info["x"])
        scroll_y = float(info["y"])
        box = await loc.bounding_box()
        if box is None:
            raise ToolError(f"No box for {selector!r}; is it visible?")
        if box["width"] <= 0 or box["height"] <= 0:
            # Chromium would be handed a region with nothing in it and answer with
            # an error that names no selector. Playwright's own path also refuses
            # these, but by timing out on the way to scrolling the element in.
            raise ToolError(f"{selector!r} has no size to capture")
        region = _Clip(
            x=box["x"] + scroll_x,
            y=box["y"] + scroll_y,
            width=box["width"],
            height=box["height"],
        )
        # An element larger than the viewport is the one case that needs the
        # capture to reach past it.
        beyond = box["width"] > width or box["height"] > height
    elif full_page:
        region = _Clip(x=0.0, y=0.0, width=full_width, height=full_height)
        beyond = past_viewport
    else:
        region = _Clip(x=scroll_x, y=scroll_y, width=width, height=height)
        beyond = False
    _capture_limit(region)
    cdp = await p.context.new_cdp_session(p)
    try:
        # CDP has no timeout of its own, and a compositor that never answers
        # would wedge the call.
        result = await asyncio.wait_for(cdp.send("Page.captureScreenshot", {
            "format": "png",
            "clip": {
                "x": region["x"],
                "y": region["y"],
                "width": region["width"],
                "height": region["height"],
                "scale": _scale,
            },
            "captureBeyondViewport": beyond,
        }), timeout=_CAPTURE_TIMEOUT_S)
    except TimeoutError as exc:
        raise ToolError(f"the capture did not answer within {_CAPTURE_TIMEOUT_S:g}s") from exc
    finally:
        await _detach(cdp)
    return base64.b64decode(result["data"])


async def _detach(cdp: CDPSession) -> None:
    """Drop the capture session without hiding the call's own failure."""
    try:
        await cdp.detach()
    except PlaywrightError:
        pass


async def page() -> Page:
    """Start the browser on first use, then reuse the same tab."""
    global _pw, _browser, _page
    async with _init_lock:
        # The driver is started once: a failed launch used to leak a new one per retry.
        if _pw is None:
            _pw = await async_playwright().start()
        # A relaunched browser is a new profile, not this tab coming back: its
        # IndexedDB starts empty, which is why the library shows no workspaces.
        if _browser is None or not _browser.is_connected():
            _browser = await _pw.chromium.launch(headless=True)
            _page = None
        if _page is None or _page.is_closed():
            _page = await _browser.new_page(viewport=_viewport)
            # A new tab has said nothing yet, and the log belongs to a tab.
            _messages.clear()
            _page.on("console", _on_console)
            _page.on("pageerror", _record_page_error)
        return _page


async def _settle(p: Page) -> None:
    """Give an SPA's module graph a moment after a load.

    Never fails the call: a page that keeps a socket busy is normal here.
    """
    try:
        await p.wait_for_load_state("networkidle", timeout=_ACTION_TIMEOUT_MS)
    except PlaywrightError:
        pass


@mcp.tool()
async def open_page(url: str, wait_for: str | None = None) -> str:
    """Open an http(s) URL and return the title and visible text.

    wait_for is a selector to wait for before reading, for a page whose content
    is painted after the load event. Without it the call returns as soon as the
    network settles. The visible text is cut at a reply limit, and the cut is
    announced rather than silent.
    """
    url = _named(url, "url")
    _check_url(url)
    wait_for = _argument(wait_for, "wait_for")
    async with _tool_errors():
        p = await page()
        _messages.clear()
        await p.goto(url, timeout=_NAV_TIMEOUT_MS)
        await _settle(p)
        if wait_for is not None:
            await p.wait_for_selector(wait_for, timeout=_ACTION_TIMEOUT_MS)
        text = await p.inner_text("body")
        return f"{await p.title()}\n\n{_capped(text)}"


@mcp.tool()
async def screenshot(full_page: bool = False, selector: str | None = None, clip: str | None = None) -> Image:
    """Screenshot the page, one element (selector), or one page region (clip).

    clip is "x,y,width,height" in CSS pixels of the page, not of the viewport:
    it stays on the same content while the page scrolls, and it may reach past
    the viewport. A crop that reaches past the document edge is trimmed to the
    page; one wholly outside it is refused. It is a crop instead of shrinking the
    viewport just to read a small badge. selector is exclusive with clip and with
    full_page; a clip is already a page-space region, so full_page beside it
    changes nothing. A set_viewport scale above 1 rasterizes the same region at
    more pixels, and current_url reports the scale in effect.
    """
    # Read the target before acquiring the tab: a mistyped call must not start a
    # browser. An empty argument is a mistake, not a target, and one rule keeps a
    # target from slipping from one capture path to the other.
    selector = _argument(selector, "selector")
    clip = _argument(clip, "clip")
    # The combination is refused here too, before the tab is asked for: a
    # mistyped call must not start a browser, which is what the two _argument
    # calls above already honour.
    if selector is not None and (clip is not None or full_page):
        raise ToolError("selector cannot be combined with clip or full_page")
    async with _tool_errors():
        p = await page()
        if _scale != 1:
            data = await _capture_scaled(p, full_page, selector, clip)
        elif clip is not None:
            # Playwright takes a clip in viewport coordinates unless the shot is
            # of the whole page, which is the space the tool promises.
            data = await p.screenshot(clip=await _clip_region(p, clip), full_page=True, timeout=_ACTION_TIMEOUT_MS)
        elif selector is not None:
            data = await p.locator(selector).first.screenshot(timeout=_ACTION_TIMEOUT_MS)
        else:
            data = await p.screenshot(full_page=full_page, timeout=_ACTION_TIMEOUT_MS)
        return Image(data=data, format="png")


@mcp.tool()
async def click(selector: str) -> str:
    """Click an element, by CSS selector or Playwright selector like text=Submit.

    A control's accessible name is a selector: role=button[name="Line"] presses
    the Line tool, and controls lists every role and name the page offers. Prefer
    that over button[title=...], because the tip layer strips title while the
    pointer rests on a control.
    The reply names the URL the tab reports after the click, because a click meant
    to navigate that did not is the failure worth seeing. A click that does start a
    navigation is read before it lands, so current_url or page_text is how to check
    after it. Playwright answers a window.confirm with cancel, so a click the app
    gates behind a confirm (leaving a dirty editor is one) stops there, and the URL
    says so.
    """
    async with _tool_errors():
        selector = _named(selector, "selector")
        p = await page()
        await p.click(selector, timeout=_ACTION_TIMEOUT_MS)
        return f"clicked, at {p.url}"


@mcp.tool()
async def click_at(x: float, y: float, button: _MouseButton = "left", clicks: int = 1) -> str:
    """Click a point of the page by coordinate, in CSS pixels of the viewport.

    click names an element and lands on the middle of its box; this lands where
    the caller points, which is the only way to reach a spot on a canvas that a
    selector cannot name. Finding that spot is scene's job: scene(target=...)
    names a 3D target, checks what a click there would resolve, and returns the
    page point to press. clicks is the click count, so 2 is a double click.
    """
    _check_point(x, y)
    _check_button(button)
    if clicks < 1:
        raise ToolError(f"clicks must be at least 1, got {clicks}")
    async with _tool_errors():
        p = await page()
        await p.mouse.click(x, y, button=button, click_count=clicks)
    suffix = "" if clicks == 1 else f" x{clicks}"
    return f"clicked at {x:g},{y:g} with {button}{suffix}"


@mcp.tool()
async def drag(
    x1: float,
    y1: float,
    x2: float,
    y2: float,
    button: _MouseButton = "left",
    steps: int = 10,
    modifiers: list[str] | None = None,
) -> str:
    """Press at one point, travel to another, release: the gesture a click cannot make.

    The app's viewport turns on a right drag, pans on a middle drag or a right
    drag held under Control, and dollies on a right drag held under Shift; a
    left drag is a selection press, so rotation asks for button "right". steps
    splits the travel into that many mouse moves, and modifiers are held for
    the whole gesture ("Control", "Shift", "Meta"). scene(target=...) reports
    where a 3D target sits before the drag names its endpoints: a drag from a
    guessed coordinate is a camera turn nobody can read. A travel that dies mid-way
    still releases the button: a press the page never sees a release for is a
    gesture the app keeps alive, and every later press then arrives as a drag
    already under way, so the camera stops turning.
    """
    _check_point(x1, y1)
    _check_point(x2, y2)
    _check_button(button)
    if steps < 1:
        raise ToolError(f"steps must be at least 1, got {steps}")
    held = modifiers or []
    async with _tool_errors():
        p = await page()
        for modifier in held:
            await p.keyboard.down(modifier)
        pressed = False
        released = False
        try:
            await p.mouse.move(x1, y1)
            await p.mouse.down(button=button)
            pressed = True
            await p.mouse.move(x2, y2, steps=steps)
            await p.mouse.up(button=button)
            released = True
        finally:
            # The compensating release is best-effort: a tab that died
            # mid-travel dies mid-release too, and the gesture's own error is
            # the one worth reporting.
            if pressed and not released:
                try:
                    await p.mouse.up(button=button)
                except PlaywrightError:
                    pass
            # The modifier must not stay held when the gesture dies mid-way,
            # but a tab that dies mid-release dies here too, and the gesture's
            # own error is the one worth reporting.
            try:
                for modifier in reversed(held):
                    await p.keyboard.up(modifier)
            except PlaywrightError:
                pass
    return f"dragged from {x1:g},{y1:g} to {x2:g},{y2:g} with {button}"


@mcp.tool()
async def move(x: float, y: float) -> str:
    """Move the mouse to a point without pressing anything.

    scroll's wheel goes wherever the mouse already is, so this is how a point
    is put under it before the wheel asks for the zoom.

    Constraint tiles appear 500 ms after the pointer rests on their geometry
    and are clicked by name or handle; a resting pointer keeps them up.
    """
    _check_point(x, y)
    async with _tool_errors():
        p = await page()
        await p.mouse.move(x, y)
    return f"mouse at {x:g},{y:g}"


@mcp.tool()
async def choose_files(selector: str, paths: list[str]) -> str:
    """Hand project files to a file input, or to the file picker a click opens.

    When selector names an <input type=file> (hidden ones too) the files are set
    on it directly. Anything else is clicked, and the picker that click opens is
    answered with the files, which is how a menu item that calls input.click()
    is exercised as the user meets it. Either way the input fires its change
    event. paths are relative to the project root, or absolute inside it.
    """
    selector = _named(selector, "selector")
    files = _project_files(paths)
    names = ", ".join(file.name for file in files)
    async with _tool_errors():
        p = await page()
        loc = p.locator(selector)
        if await loc.count() == 0:
            raise ToolError(f"No element matches {selector!r}")
        target = loc.first
        if await target.evaluate(_IS_FILE_INPUT_JS):
            await target.set_input_files(files, timeout=_ACTION_TIMEOUT_MS)
            return f"set {names} on the file input"
        clicked = False
        try:
            async with p.expect_file_chooser(timeout=_ACTION_TIMEOUT_MS) as chooser:
                await target.click(timeout=_ACTION_TIMEOUT_MS)
                clicked = True
        except PlaywrightTimeoutError as exc:
            # A click that opened nothing is the finding, not the timeout.
            if clicked:
                raise ToolError(f"clicking {selector!r} opened no file picker") from exc
            raise
        await (await chooser.value).set_files(files, timeout=_ACTION_TIMEOUT_MS)
        return f"chose {names} in the picker {selector!r} opened"


@mcp.tool()
async def drop_files(paths: list[str], selector: str = "body") -> str:
    """Drop project files on an element, as a file dragged in from the desktop.

    The element (default the body) receives dragenter, dragover and drop at its
    centre, carrying a DataTransfer whose types include "Files", and the events
    bubble to the window. As in a real drop, the drop only fires when a dragover
    listener cancelled its default; otherwise the drag leaves again. The reply
    says which happened, since a drop nothing received looks the same on a
    screenshot as one still loading. paths are relative to the project root, or
    absolute inside it.
    """
    selector = _named(selector, "selector")
    files = _project_files(paths)
    payload = _drop_payload(files)
    names = ", ".join(file.name for file in files)
    async with _tool_errors():
        p = await page()
        loc = p.locator(selector)
        if await loc.count() == 0:
            raise ToolError(f"No element matches {selector!r}")
        outcome = await loc.first.evaluate(_DROP_JS, payload, timeout=_ACTION_TIMEOUT_MS)
    if outcome == "refused":
        return f"no dragover listener accepted {names} over {selector!r}, so the drag left without a drop"
    if outcome == "ignored":
        return f"dropped {names} on {selector!r}, but no drop listener took it"
    return f"dropped {names} on {selector!r}, and the page took it"


@mcp.tool()
async def inspect(selector: str, properties: list[str] | None = None) -> dict[str, Any]:
    """Computed styles, bounding box and occlusion of the first element matching selector.

    properties names the CSS properties to report (default: a layout-oriented set).
    The reply also says how many elements matched, whether the box is in the
    viewport, and which element covers its centre, if any. box is viewport
    relative, as getBoundingClientRect is; page_box is the same box in the page
    coordinates screenshot's clip takes.
    """
    async with _tool_errors():
        selector = _named(selector, "selector")
        p = await page()
        loc = p.locator(selector)
        count = await loc.count()
        if count == 0:
            raise ToolError(f"No element matches {selector!r}")
        names = properties if properties is not None else _DEFAULT_PROPERTIES
        if any(not name.strip() for name in names):
            raise ToolError("properties must not contain an empty name")
        result: dict[str, Any] = await loc.first.evaluate(_INSPECT_JS, list(names))
        result["matches"] = count
        return result


async def _bridge(p: Page, method: str, *args: Any) -> Any:
    """Call one read-only method of the page's dev bridge.

    The allowlist is the whole surface: the bridge also carries execute, script,
    a repro download and a mutation path, and none of them belong here. A pick
    that misses, a hover that fights a click or a dead button is a finding, so
    the webview only ever reads through the bridge and acts with real input.

    The bridge is absent in a production build and on the assembly and drawing
    pages, and the error says so instead of reporting an undefined property.
    """
    if method not in _BRIDGE_METHODS:
        allowed = ", ".join(sorted(_BRIDGE_METHODS))
        raise ToolError(
            f"{method!r} is not a read-only bridge method; this tool may call {allowed}. "
            "A change goes through the UI (click, click_at, drag, press_key), never the bridge."
        )
    # Checked per call, not once per tool: a call and its check must not be
    # split by a navigation, and the check is one cheap evaluate.
    if not await p.evaluate(_BRIDGE_PRESENT_JS):
        raise ToolError(_BRIDGE_MISSING)
    return await p.evaluate(_BRIDGE_CALL_JS, [method, list(args)])


def _editor_state(inspection: dict[str, Any]) -> dict[str, Any]:
    """The part editor facts an agent needs, trimmed out of inspect().

    Undo and redo travel as their labels rather than as counts: the label is what
    says whether the last action was the one meant, and the count is its length.
    """
    editor = inspection["editor"]
    session = inspection["session"]
    solve = session["solve"]
    bodies = session["bodies"]
    return {
        "active_tool": editor["activeTool"],
        "selection": list(editor["normalSelection"]),
        "hovered": editor["hoveredSelectionId"],
        "editing_feature": editor["editingFeatureId"],
        "rollback": editor["rollbackPosition"],
        "solve": {
            "generation": solve["generation"],
            "pending": solve["pending"],
            "running": solve["running"],
            "last_error": solve["lastError"],
        },
        "validation": session["validation"],
        "body_count": bodies["count"] if bodies else None,
        "undo": list(session["history"]["undo"]),
        "redo": list(session["history"]["redo"]),
    }


def _to_page(aim: Sequence[float], canvas: dict[str, Any]) -> tuple[float, float]:
    """A canvas-relative point in page CSS pixels, the space click_at takes."""
    return canvas["x"] + aim[0], canvas["y"] + aim[1]


def _to_canvas(aim: tuple[float, float], canvas: dict[str, Any]) -> tuple[float, float]:
    """A page point in canvas-relative CSS pixels, the space pickAt takes."""
    return aim[0] - canvas["x"], aim[1] - canvas["y"]


def _page_aim(handle: dict[str, Any], canvas: dict[str, Any]) -> tuple[float, float] | None:
    """Where to press a handle, in page CSS pixels.

    A GL mark's aim is canvas relative, so the canvas's client origin is added
    here and nowhere else. A DOM handle's rect is already page space.
    """
    aim = handle.get("aim")
    if not aim:
        return None
    if handle.get("kind") == "gl":
        return _to_page(aim, canvas)
    return float(aim[0]), float(aim[1])


def _in_view(handle: dict[str, Any], canvas: dict[str, Any]) -> bool:
    """Whether the handle is on screen at all.

    A GL mark is on screen when its canvas-relative aim lies on the canvas; a
    DOM handle when its rect centre is inside the viewport the tool set.
    """
    aim = handle.get("aim")
    if not aim:
        return False
    if handle.get("kind") == "gl":
        return 0 <= aim[0] <= canvas["width"] and 0 <= aim[1] <= canvas["height"]
    return 0 <= aim[0] <= _viewport["width"] and 0 <= aim[1] <= _viewport["height"]


def _handle_match(handle: dict[str, Any], canvas: dict[str, Any]) -> dict[str, Any]:
    """One match, compactly: what it is, its selection id, where to press it."""
    aim = _page_aim(handle, canvas)
    match: dict[str, Any] = {
        "kind": handle.get("kind"),
        "handle": handle.get("handle"),
        "aim": [aim[0], aim[1]] if aim is not None else None,
        "in_view": _in_view(handle, canvas),
    }
    if handle.get("layer") is not None:
        match["layer"] = handle["layer"]
    if handle.get("entityKey") is not None:
        match["entityKey"] = handle["entityKey"]
    return match


def _match_listing(matches: list[dict[str, Any]]) -> str:
    """The first matches of a refusal, then how many were left out."""
    listed = [f"{m.get('layer') or m['kind']} {m.get('entityKey') or m['handle']}" for m in matches[:_MAX_LISTED]]
    if len(matches) > len(listed):
        listed.append(f"and {len(matches) - len(listed)} more")
    return "; ".join(listed)


async def _idle_pending(p: Page, timeout: float) -> str:
    """What was still going when the click's settle timed out.

    Read from the page: the session solve state says whether a solve is still
    pending or running, and the probe's settle says whether the viewport caught
    up. The read is best-effort, so a page busy enough to miss the timeout does
    not turn this into a second timeout.
    """
    try:
        inspection = await asyncio.wait_for(
            _bridge(p, "inspect"), timeout=_ACTION_TIMEOUT_MS / 1000)
    except (PlaywrightError, TimeoutError):
        return f"the app did not settle within {timeout:g}s, and a state read afterwards did not answer either"
    solve = inspection["session"]["solve"]
    pending = [f"solve generation {solve['generation']}"]
    if solve["pending"]:
        pending.append("pending")
    if solve["running"]:
        pending.append("running")
    if solve["lastError"] is not None:
        pending.append(f"last error {solve['lastError']!r}")
    settle = inspection["probe"]["settle"]
    if settle is None:
        pending.append("no probe settle has run")
    else:
        pending.append(
            f"probe revision {settle['revision']} from {settle['from']}, "
            f"republished={settle['republished']}, pick buffer clean={settle['pickBufferClean']}"
        )
    return f"the app did not settle within {timeout:g}s: {'; '.join(pending)}"


@mcp.tool()
async def scene(
    target: str | None = None,
    point: list[float] | None = None,
    world: list[float] | None = None,
    click: bool = False,
    button: _MouseButton = "left",
) -> dict[str, Any]:
    """Find a 3D target, aim at it, check what a click would hit, and optionally click.

    The recipe is: locate, check picks, click, read after. Pass one locator:
    target is a handle prefix or an exact entityKey (scene() with no locator
    lists the editor state instead); point is [x, y] page CSS pixels; world is
    [x, y, z] model coordinates. All coordinates in and out are page CSS pixels,
    the space click_at takes, so the aim a reply names can be handed straight to
    click_at or drag.

    target lists its matches (layer, kind, entityKey, where it aims, and whether
    it is on screen); a reply is cut at a match limit with a note to narrow it.
    DOM controls come along by their rect centre, which is how a toolbar or tree
    row is pressed through the same tool.

    Every canvas aim replies with picks, the ordered hits a click there would
    resolve (the same resolver the click dispatch runs, so it is occlusion
    aware). A missing pick pipeline is an error, not an empty list; a DOM
    control's picks is null, since no id buffer is under it.

    click=True presses that aim point with a real mouse event and waits for the
    app to settle. It needs exactly one aim point: zero matches, several
    matches, or none of the locators is refused. The reply then carries after
    (the editor state again) and, when the target named an entityKey,
    target_selected saying whether the selection holds it. A settle that runs out
    is an error naming what was still pending.

    A click that selects the wrong thing, or selects nothing, is the finding.
    Double clicks, drags and modifiers stay with click_at and drag, fed the aim
    this tool returned.
    """
    # Every argument is checked before a tab is asked for: a mistyped call must
    # not start a browser.
    target = _argument(target, "target")
    xy = _page_point(point)
    xyz = _world_point(world)
    _check_button(button)
    given = [name for name, value in (("target", target), ("point", xy), ("world", xyz)) if value is not None]
    if len(given) > 1:
        raise ToolError(f"give at most one of target, point, world, got {', '.join(given)}")
    if click and not given:
        raise ToolError("click needs a locator: give target, point or world, or leave click off to read the state")

    async with _tool_errors():
        p = await page()
        inspection = await _bridge(p, "inspect")
        canvas = inspection["probe"]["canvas"]
        reply: dict[str, Any] = {"state": _editor_state(inspection)}
        aim: tuple[float, float] | None = None
        # A DOM control's aim is a page point, not a canvas point: there is no id
        # buffer under it, so pickAt is not asked about it.
        on_canvas = False
        entity_key: str | None = None

        if target is not None:
            # One call, filtered two ways: an exact entityKey match wins over a
            # prefix that merely starts it, so a caller who names one entity gets
            # that entity even when a sibling shares the prefix.
            handles = await _bridge(p, "handles")
            matches = [h for h in handles if h.get("entityKey") == target]
            if not matches:
                matches = [h for h in handles if str(h.get("handle", "")).startswith(target)]
            if not matches:
                raise ToolError(
                    f"no handle matches {target!r}; try a layer prefix (face, edge, vertex), a "
                    "plane id like @builtin_plane_top, or a DOM control listed by controls"
                )
            summarized = [_handle_match(h, canvas) for h in matches]
            reply["target"] = target
            reply["match_count"] = len(matches)
            reply["matches"] = summarized[:_MAX_MATCHES]
            if len(matches) > _MAX_MATCHES:
                reply["note"] = (
                    f"{len(matches)} handles match {target!r} and the reply lists the first "
                    f"{_MAX_MATCHES}; narrow it with a longer prefix or the exact entityKey"
                )
            if click and len(matches) != 1:
                raise ToolError(
                    f"click needs exactly one handle and {len(matches)} match {target!r}: "
                    f"{_match_listing(summarized)}. Give the exact entityKey instead."
                )
            if len(matches) == 1:
                aim = _page_aim(matches[0], canvas)
                on_canvas = matches[0].get("kind") == "gl"
                entity_key = matches[0].get("entityKey")
                reply["in_view"] = _in_view(matches[0], canvas)
                if aim is None and click:
                    raise ToolError(
                        f"{target!r} projects nowhere on screen (it is behind the camera or "
                        "outside the canvas), so it cannot be aimed at"
                    )
        elif xy is not None:
            aim = xy
            on_canvas = True
            reply["point"] = [xy[0], xy[1]]
        elif xyz is not None:
            screens = await _bridge(p, "worldToScreen", [list(xyz)])
            screen = screens[0] if screens else None
            reply["world"] = [xyz[0], xyz[1], xyz[2]]
            if screen is None:
                if click:
                    raise ToolError(
                        f"world {xyz!r} does not project onto the canvas (it is behind the camera), "
                        "so it cannot be clicked"
                    )
                reply["aim"] = None
            else:
                aim = _to_page(screen, canvas)
                on_canvas = True

        if aim is not None:
            reply["aim"] = [aim[0], aim[1]]
            if on_canvas:
                # The probe's aim is page space; pickAt speaks canvas space.
                canvas_aim = _to_canvas(aim, canvas)
                picks = await _bridge(p, "pickAt", canvas_aim[0], canvas_aim[1])
                if picks is None:
                    raise ToolError(
                        "no live pick pipeline: the id buffer has not been mounted for this tab "
                        "(open a part editor page and let it render once)"
                    )
                reply["in_view"] = (
                    0 <= aim[0] <= canvas["x"] + canvas["width"]
                    and 0 <= aim[1] <= canvas["y"] + canvas["height"]
                )
                reply["picks"] = picks
            else:
                reply["picks"] = None

        if click:
            if aim is None:
                raise ToolError(
                    f"{(target or 'the locator')!r} has no on-screen aim point, so it cannot be clicked")
            if not reply["in_view"]:
                raise ToolError(
                    f"that aim point ({aim[0]:g},{aim[1]:g}) is off screen (the canvas spans "
                    f"{canvas['x']:g},{canvas['y']:g} to {canvas['x'] + canvas['width']:g},"
                    f"{canvas['y'] + canvas['height']:g}); frame the target first or move the camera"
                )
            await p.mouse.click(aim[0], aim[1], button=button)
            reply["clicked"] = {"at": [aim[0], aim[1]], "button": button}
            try:
                await asyncio.wait_for(_bridge(p, "idle"), timeout=_IDLE_TIMEOUT_S)
            except TimeoutError as exc:
                raise ToolError(await _idle_pending(p, _IDLE_TIMEOUT_S)) from exc
            after = await _bridge(p, "inspect")
            reply["after"] = _editor_state(after)
            reply["settle"] = after["probe"]["settle"]
            if entity_key is not None:
                reply["target_selected"] = entity_key in reply["after"]["selection"]
        return reply


@mcp.tool()
async def controls(selector: str | None = None) -> str:
    """List the page's controls by role and accessible name, as YAML.

    A line like `- button "Line"` is a selector: role=button[name="Line"] presses
    it, and the same holds for `- textbox "Name"` or a `[disabled]` suffix. This
    is how an icon-only toolbar is discovered, since its names are never visible
    text. Prefer it over coordinates and over button[title=...], because the tip
    layer strips a control's title while the pointer rests on it.

    selector scopes the list to one element (a toolbar, a panel, a dialog), which
    is also the answer to a reply cut at the size limit.
    """
    selector = _argument(selector, "selector")
    async with _tool_errors():
        p = await page()
        loc = p.locator(selector if selector is not None else "body")
        if selector is not None and await loc.count() == 0:
            raise ToolError(f"No element matches {selector!r}")
        snapshot = await loc.first.aria_snapshot(timeout=_ACTION_TIMEOUT_MS)
        reply = _capped(snapshot)
        if len(snapshot) > _MAX_TEXT:
            reply += f"\n{_CONTROLS_CUT_HINT}"
        return reply


@mcp.tool()
async def hover(selector: str) -> str:
    """Move the mouse over an element, so its :hover styles and tooltips apply.

    The selector may name a control by its accessible name, which controls lists:
    role=button[name="Line"]. A button[title=...] selector stops matching once the
    pointer is on it, because the tip layer strips the title to draw its own tip.
    """
    async with _tool_errors():
        selector = _named(selector, "selector")
        p = await page()
        await p.hover(selector, timeout=_ACTION_TIMEOUT_MS)
        return "hovered"


@mcp.tool()
async def type_text(selector: str, text: str, clear: bool = True) -> str:
    """Type into an input. clear replaces its value; otherwise keys are appended.

    An empty text with clear=True empties the field; appending nothing is refused.
    It stops at the text: press_key("Enter", selector) is the separate step that
    submits, so a search box can be typed into without committing.
    """
    async with _tool_errors():
        selector = _named(selector, "selector")
        p = await page()
        if clear:
            # An empty text here is the point: it empties the field.
            await p.fill(selector, text, timeout=_ACTION_TIMEOUT_MS)
        else:
            text = _named(text, "text")  # appending nothing would answer "typed"
            await p.locator(selector).first.press_sequentially(text, timeout=_ACTION_TIMEOUT_MS)
        return "typed"


@mcp.tool()
async def press_key(key: str, selector: str | None = None) -> str:
    """Press one key or chord, on the page or on one element.

    Playwright names the keys: "Escape", "Enter", "Tab", "ArrowDown", "Shift+S",
    "Control+Enter". App-wide shortcuts go to the page; with a selector the
    element is focused first, which is what a field needs after type_text. The
    selector may name the element by its accessible name, which controls lists:
    role=textbox[name="Name"].
    """
    async with _tool_errors():
        key = _named(key, "key")
        selector = _argument(selector, "selector")
        p = await page()
        if selector is not None:
            await p.locator(selector).first.press(key, timeout=_ACTION_TIMEOUT_MS)
        else:
            await p.keyboard.press(key)
        return f"pressed {key}"


@mcp.tool()
async def scroll(selector: str | None = None, dy: int = 0) -> str:
    """Scroll an element into view, or the page by dy pixels when no selector is given."""
    async with _tool_errors():
        selector = _argument(selector, "selector")
        p = await page()
        if selector is not None:
            await p.locator(selector).first.scroll_into_view_if_needed(timeout=_ACTION_TIMEOUT_MS)
        else:
            await p.mouse.wheel(0, dy)
        return "scrolled"


@mcp.tool()
async def set_viewport(width: int, height: int, scale: float | None = None) -> str:
    """Resize the viewport, to check a layout at another screen size.

    scale is the pixel ratio screenshots are rasterized at. Above 1 it enlarges
    the pixels without changing the layout, which is how a detail that a clip
    still leaves too small gets legible. Omitting it keeps the last ratio, and
    the page and its storage stay either way. It raises the capture ratio only:
    the page's own devicePixelRatio stays 1, so DOM text comes out sharper while
    a canvas drawn at 1x, the 3D viewport, is merely upscaled. A ratio also
    multiplies the captured area, and a capture too large for Chromium is refused
    with the size it asked for, so lower the scale rather than the viewport.
    """
    global _viewport, _scale
    if width < 200 or height < 200:
        raise ToolError("Viewport must be at least 200x200")
    if scale is not None and not 0.5 <= scale <= 4:
        raise ToolError("scale must be between 0.5 and 4")
    async with _tool_errors():
        p = await page()
        await p.set_viewport_size({"width": width, "height": height})
        # Only once the page has it: current_url reports these, and a call that
        # failed must not leave them claiming a size the page never received.
        _viewport = {"width": width, "height": height}
        if scale is not None:
            _scale = scale
        rendered = f" at scale {_scale:g}" if _scale != 1 else ""
        return f"viewport {width}x{height}{rendered}"


@mcp.tool()
async def reload() -> str:
    """Reload the current page, so a dev-server change shows up, and settle.

    A reload starts a document the way open_page does, so it also starts a fresh
    console log: the reloaded page reports its own errors.
    """
    async with _tool_errors():
        p = await page()
        _messages.clear()
        await p.reload(timeout=_NAV_TIMEOUT_MS)
        await _settle(p)
        return f"reloaded {p.url}"


async def _teardown() -> None:
    """Stop the browser and the driver beneath it, forgetting the tab with them.

    A browser that died on its own answers close with an error, and so does a
    driver whose browser is already gone; the point of a reset is the state it
    leaves behind, so both failures are dropped.
    """
    global _pw, _browser, _page
    async with _init_lock:
        browser, driver = _browser, _pw
        _browser = None
        _page = None
        _pw = None
        _messages.clear()
        if browser is not None:
            try:
                await browser.close()
            except PlaywrightError:
                pass
        if driver is not None:
            try:
                await driver.stop()
            except PlaywrightError:
                pass


@mcp.tool()
async def reset() -> str:
    """Delete the whole browser and relaunch one that has never seen this page.

    Every other call reuses one tab, so a document, a cookie or a setting
    outlives the session that made it. This tears the browser and its driver
    down and launches a fresh one, which is 100% new: no cookies, no storage,
    no history. The console log starts empty with the new tab, the viewport and
    the capture scale return to their defaults, and the new tab waits at
    about:blank until open_page decides what to look at.
    """
    global _viewport, _scale
    async with _tool_errors():
        await _teardown()
        _viewport = {"width": 1280, "height": 800}
        _scale = 1.0
        await page()
    return "reset: new browser, no cookies or storage; the next open_page looks at it"


async def _history(cdp: CDPSession) -> Any:
    """The tab's own history: its entries, and the index saying where the tab stands."""
    return await cdp.send("Page.getNavigationHistory")


@mcp.tool()
async def back() -> str:
    """Go back in the tab's history, the way the browser's back button would.

    Chromium's own history index is what says whether the tab moved: Playwright
    reports a same-document entry, which is every in-app route, as no response,
    and two entries can share one URL (a reload or an error page). The reply names
    the entry it landed on, because a tab's first entry is the blank page it opened
    on, and the entry before the one you came from can carry the same URL.
    """
    async with _tool_errors():
        p = await page()
        cdp = await p.context.new_cdp_session(p)
        try:
            entries = await _history(cdp)
            before = int(entries["currentIndex"])
            count = len(entries["entries"])
            await p.go_back(timeout=_NAV_TIMEOUT_MS)
            after = int((await _history(cdp))["currentIndex"])
        finally:
            await _detach(cdp)
        if after == before:
            return "no history to go back to"
        # The log is not cleared here. Chromium's history entries carry no
        # document marker, and a same-document route entry really is the same
        # document still running, so the entries that survive a back are mostly
        # the ones still on the page.
        await _settle(p)
        return f"back at {p.url}, entry {after + 1} of {count}"


@mcp.tool()
async def current_url() -> str:
    """The tab's current URL, page title, and the viewport and scale in effect.

    scale is the screenshot ratio set_viewport last asked for, reported here
    because it is a setting that outlives the call that set it.
    """
    async with _tool_errors():
        p = await page()
        rendered = f" at scale {_scale:g}" if _scale != 1 else ""
        return f"{p.url}\n{await p.title()}\nviewport {_viewport['width']}x{_viewport['height']}{rendered}"


@mcp.tool()
async def page_text() -> str:
    """The current page's visible text, without navigating away from it.

    open_page returns the same text, but only by loading the URL again, which
    throws away the state a click or a key press just produced. The text is cut
    at a reply limit, and the cut is announced rather than silent. A control's
    accessible name is not text: an icon-only toolbar reads as nothing here, so
    ask controls for its names and selectors.
    """
    async with _tool_errors():
        p = await page()
        return _capped(await p.inner_text("body"))


@mcp.tool()
async def console_log(level: str = "error") -> list[str]:
    """Console messages and page errors as "type: text".

    The window begins at open_page, at reload, and when the server opens a new tab.
    A back, and any in-app route, keeps it: Chromium's history says nothing about
    which document an entry held, and a route entry is the same document still
    running.

    level picks one of "debug", "log", "info", "warning", "error", "assert" or
    "pageerror", or "all". "error" also carries uncaught page errors and failed
    assertions, and is the default so a caller that only cares about failures
    sees them without naming a level. The log keeps the newest entries, and a
    failure is not pushed out by later chatter. A "[vite] hot updated" line
    means the dev server swapped code under the page; a crash right after one
    is retried after a page reload before it is reported as a bug.
    """
    if level != "all" and level not in _CONSOLE_TYPES:
        raise ToolError(f"level must be 'all' or one of {', '.join(_CONSOLE_TYPES)}")
    return [f"{kind}: {text}" for kind, text in _messages if _matches(kind, level)]


def _set_parent_death_signal() -> None:
    """Ask Linux to kill this engine if the supervisor disappears, even by SIGKILL."""
    if not sys.platform.startswith("linux"):
        return
    try:
        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        # PR_SET_PDEATHSIG is 1; SIGKILL is 9 on Linux.
        libc.prctl(1, signal.SIGKILL, 0, 0, 0)
    except (OSError, AttributeError):
        pass


if __name__ == "__main__":
    if os.environ.get("OVERSOLVED_WEBVIEW_ENGINE") == "1":
        _set_parent_death_signal()
        mcp.run()  # stdio
    else:
        # The script directory is on sys.path when the host runs this file, so
        # the sibling supervisor imports without relying on the editable install.
        import webview_server

        webview_server.main()
