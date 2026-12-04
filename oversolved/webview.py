"""Headless Chromium as an MCP server, to look at the running dev server.

Setup: `.venv/bin/playwright install chromium` fetches the browser, but it
also needs system libraries the venv cannot provide. Without them every tool
failed with a bare "Error executing tool open_page"; the real cause was
`chrome-headless-shell: error while loading shared libraries: libnspr4.so`.
Install them once per machine with `sudo .venv/bin/playwright install-deps
chromium`. Tool failures now carry Playwright's message, so a missing library
names itself.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from mcp.server.mcpserver import Image, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from playwright.async_api import Browser, ConsoleMessage, Page, Playwright, async_playwright
from playwright.async_api import Error as PlaywrightError

mcp = MCPServer("webview", version="0.1.0")
_pw: Playwright | None = None
_browser: Browser | None = None
_page: Page | None = None
_errors: list[str] = []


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
        _page = await _browser.new_page(viewport={"width": 1280, "height": 800})
        _page.on("console", _on_console)
        _page.on("pageerror", lambda e: _errors.append(str(e)))
    return _page


@mcp.tool()
async def open_page(url: str) -> str:
    """Open an http(s) URL and return the title and visible text."""
    if not url.startswith(("http://", "https://")):
        raise ToolError("Only http and https URLs are allowed")
    async with _tool_errors():
        p = await page()
        _errors.clear()
        await p.goto(url)
        # An SPA renders after "load"; give its module graph a moment to settle,
        # but never fail the call because the page keeps a socket busy.
        try:
            await p.wait_for_load_state("networkidle", timeout=5000)
        except PlaywrightError:
            pass
        text = await p.inner_text("body")
        return f"{await p.title()}\n\n{text[:5000]}"


@mcp.tool()
async def screenshot(full_page: bool = False) -> Image:
    """Take a screenshot of the current page."""
    async with _tool_errors():
        p = await page()
        return Image(data=await p.screenshot(full_page=full_page), format="png")


@mcp.tool()
async def click(selector: str) -> str:
    """Click an element, by CSS selector or Playwright selector like text=Submit."""
    async with _tool_errors():
        p = await page()
        await p.click(selector, timeout=5000)
        return "clicked"


@mcp.tool()
async def console_errors() -> list[str]:
    """JavaScript errors seen since the last open_page."""
    return list(_errors)


if __name__ == "__main__":
    mcp.run()  # stdio
