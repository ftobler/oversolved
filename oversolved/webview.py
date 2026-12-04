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
with and what covers it, and hover, type_text, scroll and set_viewport reach
the states a screenshot alone cannot.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import urlsplit

from mcp.server.mcpserver import Image, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from playwright.async_api import Browser, ConsoleMessage, Page, Playwright, ViewportSize, async_playwright
from playwright.async_api import Error as PlaywrightError

mcp = MCPServer("webview", version="0.1.0")
_pw: Playwright | None = None
_browser: Browser | None = None
_page: Page | None = None
_errors: list[str] = []
# Kept outside the page so a relaunched browser comes back at the size last asked for.
_viewport: ViewportSize = {"width": 1280, "height": 800}
_ACTION_TIMEOUT_MS = 5000
# The fence of _check_url. Only the user widens it.
_ALLOWED_HOSTS = {"localhost", "127.0.0.1", "::1"}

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
    in_viewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
    covered_by: covered ? describe(top) : null,
    parent: describe(el.parentElement),
    styles,
  };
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


def _on_console(message: ConsoleMessage) -> None:
    if message.type == "error":
        _errors.append(message.text)


async def page() -> Page:
    """Start the browser on first use, then reuse the same tab."""
    global _pw, _browser, _page
    # The driver is started once: a failed launch used to leak a new one per retry.
    if _pw is None:
        _pw = await async_playwright().start()
    if _browser is None or not _browser.is_connected():
        _browser = await _pw.chromium.launch(headless=True)
        _page = None
    if _page is None or _page.is_closed():
        _page = await _browser.new_page(viewport=_viewport)
        _page.on("console", _on_console)
        _page.on("pageerror", lambda e: _errors.append(str(e)))
    return _page


@mcp.tool()
async def open_page(url: str) -> str:
    """Open an http(s) URL and return the title and visible text."""
    _check_url(url)
    async with _tool_errors():
        p = await page()
        _errors.clear()
        await p.goto(url)
        # An SPA renders after "load"; give its module graph a moment to settle,
        # but never fail the call because the page keeps a socket busy.
        try:
            await p.wait_for_load_state("networkidle", timeout=_ACTION_TIMEOUT_MS)
        except PlaywrightError:
            pass
        text = await p.inner_text("body")
        return f"{await p.title()}\n\n{text[:5000]}"


@mcp.tool()
async def screenshot(full_page: bool = False, selector: str | None = None) -> Image:
    """Take a screenshot of the current page, or of one element when selector is given."""
    async with _tool_errors():
        p = await page()
        if selector:
            data = await p.locator(selector).first.screenshot(timeout=_ACTION_TIMEOUT_MS)
        else:
            data = await p.screenshot(full_page=full_page)
        return Image(data=data, format="png")


@mcp.tool()
async def click(selector: str) -> str:
    """Click an element, by CSS selector or Playwright selector like text=Submit."""
    async with _tool_errors():
        p = await page()
        await p.click(selector, timeout=_ACTION_TIMEOUT_MS)
        return "clicked"


@mcp.tool()
async def inspect(selector: str, properties: list[str] | None = None) -> dict[str, Any]:
    """Computed styles, bounding box and occlusion of the first element matching selector.

    properties names the CSS properties to report (default: a layout-oriented set).
    The reply also says how many elements matched, whether the box is in the
    viewport, and which element covers its centre, if any.
    """
    async with _tool_errors():
        p = await page()
        loc = p.locator(selector)
        count = await loc.count()
        if count == 0:
            raise ToolError(f"No element matches {selector!r}")
        result: dict[str, Any] = await loc.first.evaluate(_INSPECT_JS, properties or _DEFAULT_PROPERTIES)
        result["matches"] = count
        return result


@mcp.tool()
async def hover(selector: str) -> str:
    """Move the mouse over an element, so its :hover styles and tooltips apply."""
    async with _tool_errors():
        p = await page()
        await p.hover(selector, timeout=_ACTION_TIMEOUT_MS)
        return "hovered"


@mcp.tool()
async def type_text(selector: str, text: str, clear: bool = True) -> str:
    """Type into an input. clear replaces its value; otherwise keys are appended."""
    async with _tool_errors():
        p = await page()
        if clear:
            await p.fill(selector, text, timeout=_ACTION_TIMEOUT_MS)
        else:
            await p.locator(selector).first.press_sequentially(text, timeout=_ACTION_TIMEOUT_MS)
        return "typed"


@mcp.tool()
async def scroll(selector: str | None = None, dy: int = 0) -> str:
    """Scroll an element into view, or the page by dy pixels when no selector is given."""
    async with _tool_errors():
        p = await page()
        if selector:
            await p.locator(selector).first.scroll_into_view_if_needed(timeout=_ACTION_TIMEOUT_MS)
        else:
            await p.mouse.wheel(0, dy)
        return "scrolled"


@mcp.tool()
async def set_viewport(width: int, height: int) -> str:
    """Resize the viewport, to check a layout at another screen size."""
    global _viewport
    if width < 200 or height < 200:
        raise ToolError("Viewport must be at least 200x200")
    async with _tool_errors():
        _viewport = {"width": width, "height": height}
        p = await page()
        await p.set_viewport_size(_viewport)
        return f"viewport {width}x{height}"


@mcp.tool()
async def console_errors() -> list[str]:
    """JavaScript errors seen since the last open_page."""
    return list(_errors)


if __name__ == "__main__":
    mcp.run()  # stdio
