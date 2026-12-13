"""Pin the webview server's tool surface and what it asks Playwright for.

No browser is launched and no dev server is needed: the page is a fake that
records calls, and the tool list is read through an in-process MCP client, so
the names and arguments a host sees are pinned beside the shaping of each call.
Looking at the running app is what a probe script in tmp/ is for, not a gate.
"""

import asyncio
import base64
import socket
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from inspect import isawaitable
from pathlib import Path
from typing import Any, cast

import playwright.async_api
import playwright.sync_api
import pytest
from mcp import Client
from playwright.async_api import ConsoleMessage
from playwright.async_api import Error as PlaywrightError
from playwright.async_api import TimeoutError as PlaywrightTimeoutError

from oversolved import webview

METRICS = {
    "x": 0,
    "y": 50,
    "width": 1280,
    "height": 800,
    "full_width": 4000,
    "full_height": 6000,
}
BOX = {"x": 10.0, "y": 20.0, "width": 30.0, "height": 40.0}
# The part viewport's canvas as the probe publishes it: CSS pixels, with the
# client origin of its top-left corner. Not at 0,0 on purpose, so a test that
# forgets the conversion fails.
CANVAS = {"x": 40.0, "y": 50.0, "width": 800.0, "height": 600.0}
SETTLE = {"from": 7, "revision": 9, "republished": True, "pickBufferClean": True, "frames": 2}


def bridge_inspect(
    *,
    selection: list[str] | None = None,
    solve: dict[str, Any] | None = None,
    settle: dict[str, Any] | None = SETTLE,
) -> dict[str, Any]:
    """An inspect() reply as the bridge shapes it, for the fake page."""
    return {
        "session": {
            "docId": "doc-1",
            "dirty": False,
            "featureCount": 3,
            "rollback": None,
            "editingFeatureId": None,
            "history": {"undo": ["add rect"], "redo": ["extrude"]},
            "transactions": [],
            "solve": {
                "generation": 4, "pending": False, "running": False, "lastError": None,
                **(solve or {}),
            },
            "validation": {"level": 2, "passed": True},
            "bodies": {"count": 1, "ids": ["b1"]},
        },
        "editor": {
            "normalSelection": list(selection or []),
            "hoveredSelectionId": None,
            "hoveredVertexId": None,
            "activeTool": "select",
            "activeFeatureId": None,
            "editingFeatureId": None,
            "rollbackPosition": None,
            "drawPointCount": 0,
            "dimensionPickCount": 0,
            "activePickField": None,
        },
        "probe": {
            "revision": 9,
            "canvas": dict(CANVAS),
            "camera": None,
            "pickableCount": 3,
            "handleCount": 3,
            "settle": settle,
        },
    }


class Replies(list[Any]):
    """One bridge reply per call, the last one repeating.

    A plain list is a reply (handles is a list of handles); this wrapper says the
    list is a sequence of replies, which is how a click sees the state before and
    the state after.
    """


def gl_handle(
    handle: str, entity_key: str, aim: list[float] | None, layer: str = "face", kind: str = "point",
) -> dict[str, Any]:
    """One handles() entry as the probe shapes it: canvas-relative aim."""
    return {
        "kind": "gl",
        "handle": handle,
        "entityKey": entity_key,
        "layer": layer,
        "screenPoints": [],
        **({"aim": aim} if aim is not None else {}),
    }


def dom_handle(handle: str, rect: list[float]) -> dict[str, Any]:
    """A DOM control's handle: its client rect and the centre of it."""
    x, y, width, height = rect
    return {"kind": "dom", "handle": handle, "rect": rect, "aim": [x + width / 2, y + height / 2]}


async def list_tools() -> list[Any]:
    async with Client(webview.mcp) as client:
        return (await client.list_tools()).tools


def schemas() -> dict[str, dict[str, Any]]:
    return {tool.name: tool.input_schema for tool in asyncio.run(list_tools())}


@pytest.fixture(autouse=True)
def clean_state(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every test starts from a fresh server, and leaves it that way."""
    monkeypatch.setattr(webview, "_page", None)
    monkeypatch.setattr(webview, "_scale", 1.0)
    monkeypatch.setattr(webview, "_viewport", {"width": 1280, "height": 800})
    monkeypatch.setattr(webview, "_messages", [])


@pytest.fixture(autouse=True)
def no_dev_server(monkeypatch: pytest.MonkeyPatch) -> None:
    """The gate may not need the dev server, so nothing here may reach it.

    A dev server is something the user starts; this file is a gate that runs
    without one. Both ways of reaching it are taken away: the browser cannot be
    started, and a connection is refused by name.
    """

    def refused(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("the webview tests must not reach a browser or a dev server")

    monkeypatch.setattr(webview, "async_playwright", refused)
    monkeypatch.setattr(playwright.async_api, "async_playwright", refused)
    monkeypatch.setattr(playwright.sync_api, "sync_playwright", refused)
    monkeypatch.setattr(socket.socket, "connect", refused)
    monkeypatch.setattr(socket, "create_connection", refused)


class FakeKeyboard:
    """Records presses that go to the page rather than to an element."""

    def __init__(self) -> None:
        self.pressed: list[str] = []
        self.held: list[str] = []
        self.released: list[str] = []
        # A release that fails, for the test that checks the gesture's own
        # error survives a tab that dies mid-release.
        self.up_error: str | None = None

    async def press(self, key: str) -> None:
        self.pressed.append(key)

    async def down(self, key: str) -> None:
        self.held.append(key)

    async def up(self, key: str) -> None:
        if self.up_error is not None:
            raise PlaywrightError(self.up_error)
        self.released.append(key)


class FakeCdp:
    def __init__(self, page: "FakePage | None" = None) -> None:
        self.page = page
        self.sent: list[tuple[str, Any]] = []
        self.detached = False

    async def send(self, method: str, params: Any = None) -> dict[str, Any]:
        self.sent.append((method, params))
        if self.page is not None and self.page.send_delay:
            await asyncio.sleep(self.page.send_delay)
        if method == "Page.getNavigationHistory":
            page = self.page
            index = page.history_index if page else 0
            total = page.history_total if page else 1
            return {"currentIndex": index, "entries": [{"id": i} for i in range(total)]}
        if self.page is not None and self.page.capture_error is not None:
            raise PlaywrightError(self.page.capture_error)
        return {"data": base64.b64encode(b"scaled-png").decode()}

    async def detach(self) -> None:
        if self.page is not None and self.page.detach_error:
            raise PlaywrightError("the tab died during the capture")
        self.detached = True


class FakeContext:
    def __init__(self, page: "FakePage") -> None:
        self.page = page
        self.sessions: list[FakeCdp] = []

    async def new_cdp_session(self, page: Any) -> FakeCdp:
        session = FakeCdp(self.page)
        self.sessions.append(session)
        return session


class FakeMouse:
    """Records the wheel and the pointer gestures, which is how a scroll, a
    coordinate click and a drag reach the page."""

    def __init__(self, page: "FakePage") -> None:
        self.page = page
        # A release that fails, for the test that checks the modifier is let go anyway.
        self.up_error: str | None = None
        # A travel that fails, for the test that checks the button is released anyway.
        self.travel_error: str | None = None

    async def wheel(self, dx: int, dy: int) -> None:
        self.page.calls.append(("wheel", dx, dy))

    async def move(self, x: float, y: float, steps: int | None = None) -> None:
        if steps is not None and self.travel_error is not None:
            raise PlaywrightError(self.travel_error)
        self.page.calls.append(("mouse.move", x, y, steps))

    async def down(self, button: str = "left") -> None:
        self.page.calls.append(("mouse.down", button))

    async def up(self, button: str = "left") -> None:
        if self.up_error is not None:
            raise PlaywrightError(self.up_error)
        self.page.calls.append(("mouse.up", button))

    async def click(self, x: float, y: float, button: str = "left", click_count: int = 1) -> None:
        self.page.calls.append(("mouse.click", x, y, button, click_count))


class FakeLocator:
    def __init__(self, page: "FakePage", selector: str) -> None:
        self._page = page
        self._selector = selector
        self.box: dict[str, float] | None = dict(BOX)

    @property
    def first(self) -> "FakeLocator":
        return self

    async def count(self) -> int:
        return self._page.matches

    async def evaluate(self, expression: str, arg: Any = None, timeout: int | None = None) -> Any:
        if expression == webview._IS_FILE_INPUT_JS:
            return self._page.file_input
        if expression == webview._DROP_JS:
            self._page.calls.append(("drop", self._selector, arg, timeout))
            return self._page.drop_outcome
        self._page.calls.append(("locator_evaluate", self._selector, arg))
        return dict(self._page.inspect_result)

    async def set_input_files(self, files: Any, timeout: int) -> None:
        self._page.calls.append(("set_input_files", self._selector, files, timeout))

    async def click(self, timeout: int) -> None:
        self._page.calls.append(("locator.click", self._selector, timeout))
        if self._page.chooser_opens:
            self._page.chooser_pending = True

    async def press(self, key: str, timeout: int) -> None:
        self._page.calls.append(("locator.press", self._selector, key, timeout))

    async def screenshot(self, timeout: int) -> bytes:
        self._page.calls.append(("locator.screenshot", self._selector, timeout))
        return b"element-png"

    async def press_sequentially(self, text: str, timeout: int) -> None:
        self._page.calls.append(("press_sequentially", self._selector, text, timeout))

    async def aria_snapshot(self, timeout: int) -> str:
        self._page.calls.append(("aria_snapshot", self._selector, timeout))
        return self._page.snapshot

    async def scroll_into_view_if_needed(self, timeout: int) -> None:
        self._page.calls.append(("scroll_into_view", self._selector, timeout))

    async def bounding_box(self) -> dict[str, float] | None:
        self._page.calls.append(("bounding_box", self._selector))
        return self.box


class FakeChooser:
    def __init__(self, page: "FakePage") -> None:
        self._page = page

    async def set_files(self, files: Any, timeout: int) -> None:
        self._page.calls.append(("chooser.set_files", files, timeout))


class FakeChooserEvent:
    def __init__(self, page: "FakePage") -> None:
        self._page = page

    @property
    async def value(self) -> FakeChooser:
        return FakeChooser(self._page)


class FakePage:
    """The page surface these tools use, recording every call it receives."""

    def __init__(
        self,
        *,
        settle_error: bool = False,
        has_history: bool = True,
        history_url: str | None = None,
        wait_error: str | None = None,
    ) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.keyboard = FakeKeyboard()
        self.context = FakeContext(self)
        self.listeners: dict[str, Any] = {}
        self.metrics = dict(METRICS)
        self.text = "visible text"
        # What locator.aria_snapshot answers, for controls.
        self.snapshot = '- button "Line"'
        # The dev bridge: whether the part editor installed it, the reply per
        # method (a Replies sequence is consumed one call at a time, so a click
        # can see the state before and after), and every call the tools made.
        self.bridge_present = True
        self.bridge_results: dict[str, Any] = {
            "inspect": lambda: bridge_inspect(),
            "handles": lambda: [],
            "pickAt": lambda: [],
            "worldToScreen": lambda: [],
            "idle": lambda: None,
        }
        self.bridge_calls: list[tuple[str, tuple[Any, ...]]] = []
        # What the in-page inspect script answered, and how many elements matched.
        self.matches = 1
        self.inspect_result: dict[str, Any] = {
            "element": "div.tile",
            "box": {"x": 10.0, "y": 20.0, "width": 30.0, "height": 40.0},
            "page_box": {"x": 10.0, "y": 70.0, "width": 30.0, "height": 40.0},
            "in_viewport": True,
            "covered_by": None,
            "parent": "main",
            "styles": {"display": "grid"},
        }
        self.url = "http://localhost:5173/workspaces"
        # Chromium's history for this tab: six entries, and the tab stands on the last.
        self.history_index = 5
        self.history_total = 6
        self.closed = False
        # A capture or a detach that fails, for the tests that check which of the
        # two errors the caller is told about.
        self.capture_error: str | None = None
        self.detach_error = False
        self.viewport_error = False
        # A compositor that answers slowly, for the capture timeout.
        self.send_delay = 0.0
        self.mouse = FakeMouse(self)
        # Whether the selector names a file input, whether clicking it opens a
        # picker, and what the page made of a drop.
        self.file_input = False
        self.chooser_opens = True
        self.chooser_pending = False
        self.drop_outcome = "taken"
        self._settle_error = settle_error
        self._has_history = has_history
        self._history_url = history_url
        self._wait_error = wait_error

    def on(self, event: str, handler: Any) -> None:
        self.listeners[event] = handler

    async def click(self, selector: str, timeout: int) -> None:
        self.calls.append(("click", selector, timeout))

    async def hover(self, selector: str, timeout: int) -> None:
        self.calls.append(("hover", selector, timeout))

    async def fill(self, selector: str, text: str, timeout: int) -> None:
        self.calls.append(("fill", selector, text, timeout))

    async def evaluate(self, expression: str, arg: Any = None) -> Any:
        if expression == webview._BRIDGE_PRESENT_JS:
            self.calls.append(("evaluate", expression))
            return self.bridge_present
        if expression == webview._BRIDGE_CALL_JS:
            method, args = arg
            self.calls.append(("bridge", method, tuple(args)))
            self.bridge_calls.append((method, tuple(args)))
            if method not in self.bridge_results:
                raise AssertionError(f"the fake page has no bridge reply for {method}")
            reply = self.bridge_results[method]
            if isinstance(reply, Replies):
                # One reply per call, the last one repeating: a click reads the
                # state before and the state after.
                reply = reply.pop(0) if len(reply) > 1 else reply[0]
            result = reply() if callable(reply) else reply
            if isawaitable(result):
                # Playwright awaits a promise the page returns; the fake does too.
                result = await result
            return result
        self.calls.append(("evaluate", expression))
        return dict(self.metrics)

    async def goto(self, url: str, timeout: int) -> None:
        self.url = url
        self.calls.append(("goto", url, timeout))

    async def wait_for_load_state(self, state: str, timeout: int) -> None:
        self.calls.append(("wait_for_load_state", state, timeout))
        if self._settle_error:
            raise PlaywrightError("network never went idle")

    async def wait_for_selector(self, selector: str, timeout: int) -> None:
        self.calls.append(("wait_for_selector", selector, timeout))
        if self._wait_error:
            raise PlaywrightError(self._wait_error)

    async def inner_text(self, selector: str) -> str:
        self.calls.append(("inner_text", selector))
        return self.text

    async def title(self) -> str:
        return "Oversolved"

    async def screenshot(self, **kwargs: Any) -> bytes:
        self.calls.append(("screenshot", kwargs))
        return b"page-png"

    def locator(self, selector: str) -> FakeLocator:
        return FakeLocator(self, selector)

    @asynccontextmanager
    async def expect_file_chooser(self, timeout: int) -> AsyncIterator["FakeChooserEvent"]:
        """Playwright's shape: the event is awaited when the block exits."""
        event = FakeChooserEvent(self)
        yield event
        if not self.chooser_pending:
            raise PlaywrightTimeoutError(f'Timeout {timeout}ms exceeded while waiting for event "filechooser"')

    async def set_viewport_size(self, size: Any) -> None:
        self.calls.append(("set_viewport_size", size))
        if self.viewport_error:
            raise PlaywrightError("the tab will not resize")

    async def reload(self, timeout: int) -> None:
        self.calls.append(("reload", timeout))

    async def go_back(self, timeout: int) -> object | None:
        self.calls.append(("go_back", timeout))
        if not self._has_history:
            return None
        self.history_index -= 1
        if self._history_url is not None:
            # A single-page app moves between same-document entries and has no
            # navigation response to hand back.
            self.url = self._history_url
            return None
        return object()

    async def close(self) -> None:
        self.closed = True

    def is_closed(self) -> bool:
        return self.closed


class FakeBrowser:
    def __init__(self) -> None:
        self.pages: list[FakePage] = []
        self.viewports: list[Any] = []
        self.closed = False
        # A close that fails, for the test that checks reset survives a browser
        # that died on its own.
        self.close_error: str | None = None

    def is_connected(self) -> bool:
        return True

    async def close(self) -> None:
        if self.close_error is not None:
            raise PlaywrightError(self.close_error)
        self.closed = True

    async def new_page(self, viewport: Any = None) -> FakePage:
        page = FakePage()
        self.pages.append(page)
        self.viewports.append(viewport)
        return page


class FakeDriver:
    """The Playwright driver beneath the browser: a reset stops it too."""

    def __init__(self) -> None:
        self.stopped = 0
        self.stop_error: str | None = None

    async def stop(self) -> None:
        if self.stop_error is not None:
            raise PlaywrightError(self.stop_error)
        self.stopped += 1


class FakePlaywright:
    """A starter and driver that yield while launching, so two concurrent
    callers interleave instead of taking turns."""

    def __init__(self, browser: "FakeBrowser") -> None:
        self.browser = browser
        self.starts = 0
        self.launches = 0
        self.chromium = self

    async def start(self) -> "FakePlaywright":
        self.starts += 1
        await asyncio.sleep(0)
        return self

    async def launch(self, headless: bool = True) -> "FakeBrowser":
        self.launches += 1
        await asyncio.sleep(0)
        return self.browser


def install_page(monkeypatch: pytest.MonkeyPatch, fake: FakePage) -> FakePage:
    """Point the server at a fake tab."""

    async def factory() -> FakePage:
        return fake

    monkeypatch.setattr(webview, "page", factory)
    return fake


def refusing_page(monkeypatch: pytest.MonkeyPatch) -> None:
    """A call that cannot work must fail before a tab is asked for."""

    async def factory() -> FakePage:
        raise AssertionError("a tab was acquired for a call that cannot work")

    monkeypatch.setattr(webview, "page", factory)


def test_tool_surface() -> None:
    names = {tool.name for tool in asyncio.run(list_tools())}
    assert names == {
        "back", "choose_files", "click", "click_at", "console_log", "controls", "current_url", "drag",
        "drop_files", "hover", "inspect", "move", "open_page", "page_text", "press_key",
        "reload", "reset", "screenshot", "scene", "scroll", "set_viewport", "type_text",
    }


def test_tool_arguments() -> None:
    properties = {name: set(schema.get("properties", {})) for name, schema in schemas().items()}
    assert properties["open_page"] == {"url", "wait_for"}
    assert properties["screenshot"] == {"full_page", "selector", "clip"}
    assert properties["press_key"] == {"key", "selector"}
    assert properties["set_viewport"] == {"width", "height", "scale"}
    assert properties["console_log"] == {"level"}
    assert properties["click_at"] == {"x", "y", "button", "clicks"}
    assert properties["drag"] == {"x1", "y1", "x2", "y2", "button", "steps", "modifiers"}
    assert properties["move"] == {"x", "y"}
    assert properties["choose_files"] == {"selector", "paths"}
    assert properties["drop_files"] == {"paths", "selector"}
    assert properties["controls"] == {"selector"}
    assert properties["scene"] == {"target", "point", "world", "click", "button"}


def test_argument_defaults() -> None:
    properties = schemas()
    assert properties["console_log"]["properties"]["level"]["default"] == "error"
    assert properties["screenshot"]["properties"]["full_page"]["default"] is False


def test_page_opens_one_tab_and_listens_to_it(monkeypatch: pytest.MonkeyPatch) -> None:
    browser = install_browser(monkeypatch, FakeBrowser())

    first = cast(FakePage, asyncio.run(webview.page()))
    assert set(first.listeners) == {"console", "pageerror"}
    assert browser.viewports == [{"width": 1280, "height": 800}]
    assert asyncio.run(webview.page()) is first
    assert browser.pages == [first]


def install_browser(monkeypatch: pytest.MonkeyPatch, browser: FakeBrowser) -> FakeBrowser:
    """A fake browser standing where a relaunched one would."""
    monkeypatch.setattr(webview, "_pw", object())
    monkeypatch.setattr(webview, "_browser", browser)
    return browser


def test_a_new_tab_starts_at_the_size_last_asked_for(monkeypatch: pytest.MonkeyPatch) -> None:
    browser = install_browser(monkeypatch, FakeBrowser())
    monkeypatch.setattr(webview, "_viewport", {"width": 900, "height": 500})
    asyncio.run(webview.page())
    assert browser.viewports == [{"width": 900, "height": 500}]


def test_a_new_tab_starts_an_empty_console_log(monkeypatch: pytest.MonkeyPatch) -> None:
    install_browser(monkeypatch, FakeBrowser())
    webview._messages.append(("error", "of the tab that died"))
    asyncio.run(webview.page())
    assert webview._messages == []


def test_reset_deletes_the_browser_and_relaunches_fresh(monkeypatch: pytest.MonkeyPatch) -> None:
    browser = install_browser(monkeypatch, FakeBrowser())
    driver = FakeDriver()
    monkeypatch.setattr(webview, "_pw", driver)
    monkeypatch.setattr(webview, "_viewport", {"width": 900, "height": 500})
    monkeypatch.setattr(webview, "_scale", 2.0)
    webview._messages.append(("error", "of the tab that dies"))
    seen: dict[str, Any] = {}

    async def factory() -> FakePage:
        # The relaunch must see a server with no browser, no driver, no tab.
        seen.update(pw=webview._pw, browser=webview._browser, page=webview._page)
        return FakePage()

    monkeypatch.setattr(webview, "page", factory)
    reply = asyncio.run(webview.reset())
    assert "new browser" in reply
    assert browser.closed
    assert driver.stopped == 1
    assert seen == {"pw": None, "browser": None, "page": None}
    assert webview._messages == []
    assert webview._viewport == {"width": 1280, "height": 800}
    assert webview._scale == 1.0


def test_reset_finishes_when_the_browser_died_on_its_own(monkeypatch: pytest.MonkeyPatch) -> None:
    browser = install_browser(monkeypatch, FakeBrowser())
    browser.close_error = "the browser is gone already"
    driver = FakeDriver()
    driver.stop_error = "the driver is gone already"
    monkeypatch.setattr(webview, "_pw", driver)

    async def factory() -> FakePage:
        return FakePage()

    monkeypatch.setattr(webview, "page", factory)
    asyncio.run(webview.reset())
    assert webview._browser is None
    assert webview._pw is None
    assert webview._page is None


@pytest.mark.parametrize("url", [
    "http://localhost:5173/",
    "http://127.0.0.1:5173/workspaces",
    "https://localhost:5173/?a=1",
])
def test_check_url_accepts_the_local_machine(url: str) -> None:
    webview._check_url(url)


@pytest.mark.parametrize("url", [
    "http://192.168.1.20/",
    "https://example.com/workspaces",
    "ftp://localhost/",
    "file:///etc/passwd",
])
def test_check_url_declines_anything_else(url: str) -> None:
    with pytest.raises(webview.ToolError):
        webview._check_url(url)


@pytest.mark.parametrize(("name", "args"), [
    ("open_page", {"url": "http://localhost:5173/", "wait_for": ""}),
    ("open_page", {"url": "  "}),
    ("click", {"selector": "  "}),
    ("hover", {"selector": ""}),
    ("type_text", {"selector": "", "text": "abc"}),
    ("press_key", {"key": "Enter", "selector": ""}),
    ("press_key", {"key": ""}),
    ("scroll", {"selector": ""}),
    ("inspect", {"selector": ""}),
    ("screenshot", {"selector": ""}),
    ("screenshot", {"clip": ""}),
    ("controls", {"selector": ""}),
    ("scene", {"target": "  "}),
])
def test_an_empty_argument_is_a_caller_mistake(
    monkeypatch: pytest.MonkeyPatch, name: str, args: dict[str, Any]
) -> None:
    """Refused here, rather than as a CSS parse error that blames the page."""
    refusing_page(monkeypatch)
    with pytest.raises(webview.ToolError, match="must not be empty"):
        asyncio.run(getattr(webview, name)(**args))


def test_open_page_fences_before_touching_the_browser(monkeypatch: pytest.MonkeyPatch) -> None:
    async def factory() -> FakePage:
        raise AssertionError("the browser was touched")

    monkeypatch.setattr(webview, "page", factory)
    with pytest.raises(webview.ToolError, match="Declined"):
        asyncio.run(webview.open_page("http://example.com/"))


def test_open_page_waits_for_the_given_selector(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    text = asyncio.run(webview.open_page("http://localhost:5173/", wait_for=".doc-tile"))
    assert ("wait_for_selector", ".doc-tile", webview._ACTION_TIMEOUT_MS) in page.calls
    assert text == "Oversolved\n\nvisible text"


def test_open_page_without_wait_for_does_not_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    asyncio.run(webview.open_page("http://localhost:5173/"))
    assert ("goto", "http://localhost:5173/", webview._NAV_TIMEOUT_MS) in page.calls
    assert not any(call[0] == "wait_for_selector" for call in page.calls)


def test_open_page_reports_a_wait_for_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage(wait_error="Timeout waiting for .doc-tile"))
    with pytest.raises(webview.ToolError, match="Timeout waiting for"):
        asyncio.run(webview.open_page("http://localhost:5173/", wait_for=".doc-tile"))


def test_open_page_clears_the_console_log(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage())
    webview._messages.append(("log", "stale"))
    asyncio.run(webview.open_page("http://localhost:5173/"))
    assert webview._messages == []


def test_open_page_survives_a_page_that_never_idles(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage(settle_error=True))
    assert asyncio.run(webview.open_page("http://localhost:5173/")).startswith("Oversolved")


def test_a_long_page_is_cut_with_the_cut_announced(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.text = "#" * (webview._MAX_TEXT + 1000)
    for reply in (asyncio.run(webview.open_page("http://localhost:5173/")), asyncio.run(webview.page_text())):
        assert reply.endswith("[... 1000 more characters]")
        assert reply.count("#") == webview._MAX_TEXT


def test_press_key_goes_to_the_page(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.press_key("Shift+S")) == "pressed Shift+S"
    assert page.keyboard.pressed == ["Shift+S"]


def test_press_key_goes_to_an_element(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    asyncio.run(webview.press_key("Enter", selector="#search"))
    assert ("locator.press", "#search", "Enter", webview._ACTION_TIMEOUT_MS) in page.calls
    assert page.keyboard.pressed == []


def test_click_reports_where_the_tab_ends_up(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.click("button.ok")) == "clicked, at http://localhost:5173/workspaces"
    assert ("click", "button.ok", webview._ACTION_TIMEOUT_MS) in page.calls


def test_click_at_lands_where_the_caller_points(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    reply = asyncio.run(webview.click_at(640.5, 320, button="right", clicks=2))
    assert reply == "clicked at 640.5,320 with right x2"
    assert ("mouse.click", 640.5, 320, "right", 2) in page.calls


def test_click_at_refuses_a_button_the_mouse_does_not_have(monkeypatch: pytest.MonkeyPatch) -> None:
    refusing_page(monkeypatch)
    args: dict[str, Any] = {"x": 10, "y": 20, "button": "side"}
    with pytest.raises(webview.ToolError, match="button must be"):
        asyncio.run(webview.click_at(**args))


def test_click_at_refuses_a_point_the_page_cannot_receive(monkeypatch: pytest.MonkeyPatch) -> None:
    refusing_page(monkeypatch)
    with pytest.raises(webview.ToolError, match="finite"):
        asyncio.run(webview.click_at(float("nan"), 20))


@pytest.fixture
def project(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """A stand-in project root holding one document, with a file just outside it."""
    root = tmp_path / "project"
    (root / "bugreports").mkdir(parents=True)
    (root / "bugreports" / "kiste.yaml").write_text("kind: part\n")
    (tmp_path / "secret.txt").write_text("outside")
    monkeypatch.setattr(webview, "_PROJECT_ROOT", root)
    return root


def test_choose_files_sets_files_on_a_file_input(monkeypatch: pytest.MonkeyPatch, project: Path) -> None:
    page = install_page(monkeypatch, FakePage())
    page.file_input = True
    reply = asyncio.run(webview.choose_files("input[type=file]", ["bugreports/kiste.yaml"]))
    assert reply == "set kiste.yaml on the file input"
    expected = [project / "bugreports" / "kiste.yaml"]
    assert ("set_input_files", "input[type=file]", expected, webview._ACTION_TIMEOUT_MS) in page.calls
    assert not any(call[0] == "locator.click" for call in page.calls)


def test_choose_files_answers_the_picker_a_click_opens(monkeypatch: pytest.MonkeyPatch, project: Path) -> None:
    page = install_page(monkeypatch, FakePage())
    absolute = str(project / "bugreports" / "kiste.yaml")
    reply = asyncio.run(webview.choose_files("text=Import file", [absolute]))
    assert reply == "chose kiste.yaml in the picker 'text=Import file' opened"
    assert ("locator.click", "text=Import file", webview._ACTION_TIMEOUT_MS) in page.calls
    assert ("chooser.set_files", [Path(absolute)], webview._ACTION_TIMEOUT_MS) in page.calls


def test_choose_files_says_when_a_click_opened_no_picker(monkeypatch: pytest.MonkeyPatch, project: Path) -> None:
    page = install_page(monkeypatch, FakePage())
    page.chooser_opens = False
    with pytest.raises(webview.ToolError, match="opened no file picker"):
        asyncio.run(webview.choose_files("button.save", ["bugreports/kiste.yaml"]))


def test_choose_files_needs_a_matching_element(monkeypatch: pytest.MonkeyPatch, project: Path) -> None:
    page = install_page(monkeypatch, FakePage())
    page.matches = 0
    with pytest.raises(webview.ToolError, match="No element matches"):
        asyncio.run(webview.choose_files("#missing", ["bugreports/kiste.yaml"]))


@pytest.mark.parametrize(
    ("paths", "message"),
    [
        ([], "at least one file"),
        ([""], "path must not be empty"),
        (["../secret.txt"], "outside the project"),
        (["bugreports"], "not a file"),
        (["bugreports/missing.yaml"], "not a file"),
    ],
)
def test_file_tools_refuse_paths_before_a_tab_is_asked_for(
    monkeypatch: pytest.MonkeyPatch, project: Path, paths: list[str], message: str
) -> None:
    refusing_page(monkeypatch)
    with pytest.raises(webview.ToolError, match=message):
        asyncio.run(webview.choose_files("input", paths))
    with pytest.raises(webview.ToolError, match=message):
        asyncio.run(webview.drop_files(paths))


def test_file_tools_refuse_an_absolute_path_outside_the_project(
    monkeypatch: pytest.MonkeyPatch, project: Path
) -> None:
    refusing_page(monkeypatch)
    with pytest.raises(webview.ToolError, match="outside the project"):
        asyncio.run(webview.drop_files([str(project.parent / "secret.txt")]))


def test_file_tools_refuse_a_symlink_leading_out_of_the_project(
    monkeypatch: pytest.MonkeyPatch, project: Path
) -> None:
    refusing_page(monkeypatch)
    (project / "link.txt").symlink_to(project.parent / "secret.txt")
    with pytest.raises(webview.ToolError, match="outside the project"):
        asyncio.run(webview.choose_files("input", ["link.txt"]))


def test_drop_files_carries_name_type_and_bytes(monkeypatch: pytest.MonkeyPatch, project: Path) -> None:
    page = install_page(monkeypatch, FakePage())
    reply = asyncio.run(webview.drop_files(["bugreports/kiste.yaml"]))
    assert reply == "dropped kiste.yaml on 'body', and the page took it"
    [drop] = [call for call in page.calls if call[0] == "drop"]
    _, selector, payload, timeout = drop
    assert selector == "body"
    assert timeout == webview._ACTION_TIMEOUT_MS
    assert [entry["name"] for entry in payload] == ["kiste.yaml"]
    assert base64.b64decode(payload[0]["data"]) == b"kind: part\n"
    assert "yaml" in payload[0]["type"]


@pytest.mark.parametrize(
    ("outcome", "reply"),
    [
        ("refused", "no dragover listener accepted kiste.yaml over 'body', so the drag left without a drop"),
        ("ignored", "dropped kiste.yaml on 'body', but no drop listener took it"),
    ],
)
def test_drop_files_says_when_nothing_received_the_drop(
    monkeypatch: pytest.MonkeyPatch, project: Path, outcome: str, reply: str
) -> None:
    page = install_page(monkeypatch, FakePage())
    page.drop_outcome = outcome
    assert asyncio.run(webview.drop_files(["bugreports/kiste.yaml"])) == reply


def test_drop_files_refuses_a_payload_over_the_cap(monkeypatch: pytest.MonkeyPatch, project: Path) -> None:
    refusing_page(monkeypatch)
    monkeypatch.setattr(webview, "_MAX_DROP_BYTES", 4)
    with pytest.raises(webview.ToolError, match="choose_files"):
        asyncio.run(webview.drop_files(["bugreports/kiste.yaml"]))


def test_drag_is_a_press_a_travel_and_a_release(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    reply = asyncio.run(webview.drag(10, 20, 200, 300, button="right", steps=5, modifiers=["Control"]))
    assert reply == "dragged from 10,20 to 200,300 with right"
    assert page.keyboard.held == ["Control"]
    assert page.keyboard.released == ["Control"]
    gestures = [call for call in page.calls if call[0].startswith("mouse.")]
    assert gestures == [
        ("mouse.move", 10, 20, None),
        ("mouse.down", "right"),
        ("mouse.move", 200, 300, 5),
        ("mouse.up", "right"),
    ]


def test_drag_lets_go_of_a_held_modifier_even_when_the_release_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = install_page(monkeypatch, FakePage())
    page.mouse.up_error = "the tab died mid-gesture"
    with pytest.raises(webview.ToolError, match="the tab died"):
        asyncio.run(webview.drag(0, 0, 50, 50, modifiers=["Control"]))
    assert page.keyboard.released == ["Control"]


def test_drag_releases_the_button_when_the_travel_dies(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    # A press the page never sees a release for is a gesture the app keeps
    # alive, and the camera stops turning for every later gesture.
    page.mouse.travel_error = "the travel died mid-gesture"
    with pytest.raises(webview.ToolError, match="the travel died"):
        asyncio.run(webview.drag(0, 0, 50, 50, modifiers=["Control"]))
    assert ("mouse.down", "left") in page.calls
    assert ("mouse.up", "left") in page.calls
    assert page.keyboard.released == ["Control"]


def test_drag_reports_the_gesture_error_when_the_tab_dies_during_release(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = install_page(monkeypatch, FakePage())
    # The finally must not let its own best-effort release replace the
    # gesture's error: the travel death is the informative one.
    page.mouse.travel_error = "the travel died"
    page.keyboard.up_error = "the release died too"
    with pytest.raises(webview.ToolError, match="the travel died"):
        asyncio.run(webview.drag(0, 0, 50, 50, modifiers=["Control"]))


def test_two_concurrent_first_calls_launch_one_browser(monkeypatch: pytest.MonkeyPatch) -> None:
    browser = FakeBrowser()
    pw = FakePlaywright(browser)
    monkeypatch.setattr(webview, "_pw", None)
    monkeypatch.setattr(webview, "_browser", None)
    monkeypatch.setattr(webview, "_page", None)
    monkeypatch.setattr(webview, "async_playwright", lambda: pw)

    async def both() -> tuple[Any, Any]:
        return await asyncio.gather(webview.page(), webview.page())

    first, second = asyncio.run(both())
    # Without the lock both callers pass the lazy-init check while the first
    # launch is in flight, and one driver and one Chromium leak.
    assert pw.starts == 1
    assert pw.launches == 1
    assert first is second
    assert browser.pages == [first]


def test_move_puts_the_mouse_under_a_point(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.move(300, 400)) == "mouse at 300,400"
    assert ("mouse.move", 300, 400, None) in page.calls


def test_hover_and_the_two_ways_to_scroll(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.hover(".badge")) == "hovered"
    assert ("hover", ".badge", webview._ACTION_TIMEOUT_MS) in page.calls
    assert asyncio.run(webview.scroll(dy=400)) == "scrolled"
    assert ("wheel", 0, 400) in page.calls
    assert asyncio.run(webview.scroll(selector=".panel")) == "scrolled"
    assert ("scroll_into_view", ".panel", webview._ACTION_TIMEOUT_MS) in page.calls


def test_typing_clears_or_appends(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.type_text("#search", "abc")) == "typed"
    assert ("fill", "#search", "abc", webview._ACTION_TIMEOUT_MS) in page.calls
    asyncio.run(webview.type_text("#search", "abc", clear=False))
    assert ("press_sequentially", "#search", "abc", webview._ACTION_TIMEOUT_MS) in page.calls


def test_screenshot_clips_a_region(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    image = asyncio.run(webview.screenshot(clip="10,20,300,100"))
    # A clip is page space, and Playwright only takes a clip in that space when
    # the shot is of the whole page.
    assert page.calls[-1] == ("screenshot", {
        "clip": {"x": 10.0, "y": 20.0, "width": 300.0, "height": 100.0},
        "full_page": True,
        "timeout": webview._ACTION_TIMEOUT_MS,
    })
    assert image.data == b"page-png"


def test_screenshot_full_page_passes_through(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    asyncio.run(webview.screenshot(full_page=True))
    assert page.calls[-1] == ("screenshot", {"full_page": True, "timeout": webview._ACTION_TIMEOUT_MS})


def test_screenshot_viewport_passes_through(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    asyncio.run(webview.screenshot())
    assert page.calls[-1] == ("screenshot", {"full_page": False, "timeout": webview._ACTION_TIMEOUT_MS})


@pytest.mark.parametrize(("kwargs", "clip"), [
    ({"clip": "3900,5900,300,300"}, {"x": 3900.0, "y": 5900.0, "width": 100.0, "height": 100.0}),
    ({"clip": "-20,-20,120,120"}, {"x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0}),
])
def test_a_clip_past_the_document_is_trimmed_to_it(
    monkeypatch: pytest.MonkeyPatch, kwargs: dict[str, Any], clip: dict[str, float]
) -> None:
    """Playwright would trim it and Chromium would not, so the tool trims it first."""
    page = zoomed(monkeypatch)
    asyncio.run(webview.screenshot(**kwargs))
    region = capture_params(page)["clip"]
    assert {key: region[key] for key in clip} == clip


def test_a_clip_outside_the_document_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """The reply names the document size, so the caller can pick a crop that exists."""
    install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError, match=r"outside the page, which is 4000x6000"):
        asyncio.run(webview.screenshot(clip="5000,7000,100,100"))


def test_a_capture_too_large_for_chromium_is_named(monkeypatch: pytest.MonkeyPatch) -> None:
    """The refusal says the size and the ratio, which Chromium's own error does not."""
    page = install_page(monkeypatch, FakePage())
    monkeypatch.setattr(webview, "_scale", 4.0)
    with pytest.raises(webview.ToolError, match="16000x24000 pixels at scale 4"):
        asyncio.run(webview.screenshot(full_page=True))
    assert page.context.sessions == []


def test_a_failed_capture_is_reported_even_when_the_detach_also_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    page = zoomed(monkeypatch)
    page.capture_error = "capture refused by the compositor"
    page.detach_error = True
    with pytest.raises(webview.ToolError, match="capture refused by the compositor"):
        asyncio.run(webview.screenshot(full_page=True))


def test_screenshot_of_an_element(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    asyncio.run(webview.screenshot(selector=".badge"))
    assert ("locator.screenshot", ".badge", webview._ACTION_TIMEOUT_MS) in page.calls


@pytest.mark.parametrize("kwargs", [
    {"selector": ".badge", "clip": "0,0,10,10"},
    {"selector": ".badge", "full_page": True},
])
def test_screenshot_takes_one_target(monkeypatch: pytest.MonkeyPatch, kwargs: dict[str, Any]) -> None:
    install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError, match="cannot be combined"):
        asyncio.run(webview.screenshot(**kwargs))


@pytest.mark.parametrize("clip", ["10,20,30", "a,b,c,d", "0,0,-5,10", "0,0,10,0", "nan,0,10,10"])
def test_clip_is_four_finite_numbers(monkeypatch: pytest.MonkeyPatch, clip: str) -> None:
    install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError):
        asyncio.run(webview.screenshot(clip=clip))


def zoomed(monkeypatch: pytest.MonkeyPatch) -> FakePage:
    """A fake tab with the screenshot ratio raised, as set_viewport does."""
    page = install_page(monkeypatch, FakePage())
    monkeypatch.setattr(webview, "_scale", 2.0)
    return page


def capture_params(page: FakePage) -> dict[str, Any]:
    method, params = page.context.sessions[-1].sent[-1]
    assert method == "Page.captureScreenshot"
    return params


def test_zoomed_clip_asks_for_page_pixels(monkeypatch: pytest.MonkeyPatch) -> None:
    page = zoomed(monkeypatch)
    image = asyncio.run(webview.screenshot(clip="10,20,300,100"))
    assert capture_params(page)["clip"] == {"x": 10.0, "y": 20.0, "width": 300.0, "height": 100.0, "scale": 2.0}
    assert capture_params(page)["captureBeyondViewport"] is True
    assert page.context.sessions[-1].detached
    assert image.data == b"scaled-png"


def test_zoomed_page_shot_starts_at_the_scroll_position(monkeypatch: pytest.MonkeyPatch) -> None:
    page = zoomed(monkeypatch)
    asyncio.run(webview.screenshot())
    assert capture_params(page)["clip"] == {"x": 0.0, "y": 50.0, "width": 1280.0, "height": 800.0, "scale": 2.0}
    assert capture_params(page)["captureBeyondViewport"] is False


def test_zoomed_full_page_uses_the_document_size(monkeypatch: pytest.MonkeyPatch) -> None:
    page = zoomed(monkeypatch)
    asyncio.run(webview.screenshot(full_page=True))
    assert capture_params(page)["clip"] == {"x": 0.0, "y": 0.0, "width": 4000.0, "height": 6000.0, "scale": 2.0}
    assert capture_params(page)["captureBeyondViewport"] is True


def test_zoomed_element_shot_adds_the_scroll_offset(monkeypatch: pytest.MonkeyPatch) -> None:
    page = zoomed(monkeypatch)
    asyncio.run(webview.screenshot(selector=".badge"))
    assert ("scroll_into_view", ".badge", webview._ACTION_TIMEOUT_MS) in page.calls
    # bounding_box is viewport relative; the capture call wants page coordinates.
    assert capture_params(page)["clip"] == {"x": 10.0, "y": 70.0, "width": 30.0, "height": 40.0, "scale": 2.0}
    # An element inside the viewport is captured without reaching past it, so
    # sticky and fixed content stays where the user sees it.
    assert capture_params(page)["captureBeyondViewport"] is False


def test_zoomed_element_larger_than_the_viewport_reaches_past_it(monkeypatch: pytest.MonkeyPatch) -> None:
    page = zoomed(monkeypatch)
    locator = FakeLocator(page, ".canvas")
    locator.box = {"x": 0.0, "y": 0.0, "width": 2000.0, "height": 900.0}
    monkeypatch.setattr(page, "locator", lambda selector: locator)
    asyncio.run(webview.screenshot(selector=".canvas"))
    assert capture_params(page)["captureBeyondViewport"] is True


def test_a_capture_that_never_answers_is_stopped(monkeypatch: pytest.MonkeyPatch) -> None:
    """CDP carries no timeout of its own, so this tool supplies one."""
    page = zoomed(monkeypatch)
    page.send_delay = 0.2
    monkeypatch.setattr(webview, "_CAPTURE_TIMEOUT_S", 0.05)
    with pytest.raises(webview.ToolError, match="did not answer within"):
        asyncio.run(webview.screenshot(full_page=True))
    # The session is dropped even when the capture is the part that failed.
    assert page.context.sessions[-1].detached


def test_inspect_refuses_an_empty_property_name(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError, match="empty name"):
        asyncio.run(webview.inspect(".tile", properties=["display", " "]))


def test_typing_nothing_by_appending_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """Appending nothing would answer "typed" having done nothing."""
    page = install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError, match="text must not be empty"):
        asyncio.run(webview.type_text("#search", "", clear=False))
    assert page.calls == []


def test_typing_an_empty_text_with_clear_empties_the_field(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.type_text("#search", "")) == "typed"
    assert ("fill", "#search", "", webview._ACTION_TIMEOUT_MS) in page.calls


def test_zoomed_element_without_a_size_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """Chromium would be handed an empty region and answer with something opaque."""
    page = zoomed(monkeypatch)
    locator = FakeLocator(page, ".hidden")
    locator.box = {"x": 0.0, "y": 0.0, "width": 0.0, "height": 40.0}
    monkeypatch.setattr(page, "locator", lambda selector: locator)
    with pytest.raises(webview.ToolError, match="no size to capture"):
        asyncio.run(webview.screenshot(selector=".hidden"))


def test_a_page_that_fits_the_viewport_is_not_reached_past(monkeypatch: pytest.MonkeyPatch) -> None:
    """Reaching past makes Chromium resize the viewport, and sticky parts move."""
    page = zoomed(monkeypatch)
    page.metrics = {**METRICS, "full_width": 800, "full_height": 600}
    asyncio.run(webview.screenshot(clip="10,20,300,100"))
    assert capture_params(page)["captureBeyondViewport"] is False
    asyncio.run(webview.screenshot(full_page=True))
    assert capture_params(page)["captureBeyondViewport"] is False


def test_zoomed_element_without_a_box_is_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    page = zoomed(monkeypatch)
    locator = FakeLocator(page, ".badge")
    locator.box = None
    monkeypatch.setattr(page, "locator", lambda selector: locator)
    with pytest.raises(webview.ToolError, match="No box"):
        asyncio.run(webview.screenshot(selector=".badge"))


def test_viewport_rejects_a_tiny_box(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError, match="200x200"):
        asyncio.run(webview.set_viewport(199, 800))


def test_viewport_rejects_an_out_of_range_scale(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError, match="scale"):
        asyncio.run(webview.set_viewport(1280, 800, scale=10))


def test_viewport_keeps_the_page_and_the_scale(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.set_viewport(1000, 700, scale=2)) == "viewport 1000x700 at scale 2"
    assert webview._scale == 2
    assert webview._viewport == {"width": 1000, "height": 700}
    assert ("set_viewport_size", {"width": 1000, "height": 700}) in page.calls
    assert asyncio.run(webview.set_viewport(900, 600)) == "viewport 900x600 at scale 2"
    assert ("set_viewport_size", {"width": 900, "height": 600}) in page.calls
    assert not page.closed


def test_a_failed_viewport_change_changes_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    """current_url reports these settings, so a failed call may not claim them."""
    page = install_page(monkeypatch, FakePage())
    page.viewport_error = True
    with pytest.raises(webview.ToolError, match="will not resize"):
        asyncio.run(webview.set_viewport(900, 600, scale=3))
    assert webview._viewport == {"width": 1280, "height": 800}
    assert webview._scale == 1.0
    assert asyncio.run(webview.current_url()).endswith("viewport 1280x800")


def test_inspect_answers_for_the_matches_it_found(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.matches = 3
    result = asyncio.run(webview.inspect(".tile"))
    assert result["matches"] == 3
    # Both boxes come back: the viewport one and the page one a clip can use.
    assert result["page_box"] == {"x": 10.0, "y": 70.0, "width": 30.0, "height": 40.0}
    assert ("locator_evaluate", ".tile", webview._DEFAULT_PROPERTIES) in page.calls


def test_inspect_takes_its_own_property_list(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    asyncio.run(webview.inspect(".tile", properties=["display", "gap"]))
    assert ("locator_evaluate", ".tile", ["display", "gap"]) in page.calls


def test_inspect_asked_for_no_properties_reports_none(monkeypatch: pytest.MonkeyPatch) -> None:
    """An empty list is a request, not a missing one."""
    page = install_page(monkeypatch, FakePage())
    asyncio.run(webview.inspect(".tile", properties=[]))
    assert ("locator_evaluate", ".tile", []) in page.calls


def test_inspect_says_when_nothing_matches(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.matches = 0
    with pytest.raises(webview.ToolError, match="No element matches"):
        asyncio.run(webview.inspect(".nothing-here"))


def test_controls_lists_the_whole_page_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.snapshot = '- button "Line"\n- button "Extrude" [disabled]'
    assert asyncio.run(webview.controls()) == page.snapshot
    assert ("aria_snapshot", "body", webview._ACTION_TIMEOUT_MS) in page.calls


def test_controls_scopes_to_one_selector(monkeypatch: pytest.MonkeyPatch) -> None:
    """A toolbar, panel or dialog is what a long page is read one part at a time."""
    page = install_page(monkeypatch, FakePage())
    page.snapshot = '- button "Line"\n- textbox "Name"'
    assert asyncio.run(webview.controls("#toolbar")) == page.snapshot
    assert ("aria_snapshot", "#toolbar", webview._ACTION_TIMEOUT_MS) in page.calls


def test_controls_says_when_nothing_matches(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.matches = 0
    with pytest.raises(webview.ToolError, match="No element matches"):
        asyncio.run(webview.controls(".nothing-here"))


def test_a_long_snapshot_is_cut_with_the_scope_named(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.snapshot = '- button "Line"\n' * (webview._MAX_TEXT // 10 + 100)
    reply = asyncio.run(webview.controls())
    assert "[... " in reply and "more characters]" in reply
    assert reply.startswith(page.snapshot[:webview._MAX_TEXT])
    assert reply.endswith(webview._CONTROLS_CUT_HINT)


def test_the_bridge_allowlist_is_read_only() -> None:
    assert webview._BRIDGE_METHODS == {"inspect", "idle", "handles", "pickAt", "worldToScreen"}


class UntouchablePage:
    """A page that fails if a refused bridge method is ever run on it."""

    async def evaluate(self, *args: Any, **kwargs: Any) -> Any:
        raise AssertionError("a refused bridge method reached the page")


@pytest.mark.parametrize("method", ["execute", "script", "downloadRepro", "executeMutation", "evaluate"])
def test_the_bridge_refuses_anything_but_reads(method: str) -> None:
    page = cast(Any, UntouchablePage())
    with pytest.raises(webview.ToolError, match="not a read-only bridge method"):
        asyncio.run(webview._bridge(page, method))


def test_scene_without_a_locator_reads_the_editor_state(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    reply = asyncio.run(webview.scene())
    assert reply == {"state": {
        "active_tool": "select",
        "selection": [],
        "hovered": None,
        "editing_feature": None,
        "rollback": None,
        "solve": {"generation": 4, "pending": False, "running": False, "last_error": None},
        "validation": {"level": 2, "passed": True},
        "body_count": 1,
        "undo": ["add rect"],
        "redo": ["extrude"],
    }}
    # Only the state read: no handles, no pick, no gesture.
    assert page.bridge_calls == [("inspect", ())]
    assert not any(call[0] == "mouse.click" for call in page.calls)


def test_scene_aims_a_target_and_checks_what_a_click_would_hit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [gl_handle("f1/b1#face#0", "face@top", [100, 200])]
    page.bridge_results["pickAt"] = [
        {"id": 3, "entityKey": "face@top", "layer": "face", "distanceDevicePx": 1.2},
    ]
    reply = asyncio.run(webview.scene(target="face@top"))
    assert reply["match_count"] == 1
    # The handle's aim is canvas relative; the reply's is page space.
    assert reply["matches"] == [{
        "kind": "gl",
        "handle": "f1/b1#face#0",
        "layer": "face",
        "entityKey": "face@top",
        "aim": [140.0, 250.0],
        "in_view": True,
    }]
    assert reply["aim"] == [140.0, 250.0]
    assert reply["picks"] == [
        {"id": 3, "entityKey": "face@top", "layer": "face", "distanceDevicePx": 1.2},
    ]
    # The canvas origin is added to what comes out and taken off before pickAt.
    assert page.bridge_calls == [("inspect", ()), ("handles", ()), ("pickAt", (100.0, 200.0))]
    assert not any(call[0] == "mouse.click" for call in page.calls)


def test_scene_click_presses_the_aim_and_reports_the_selection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [gl_handle("f1/b1#face#0", "face@top", [100, 200])]
    page.bridge_results["pickAt"] = [{"id": 3, "entityKey": "face@top", "layer": "face"}]
    page.bridge_results["inspect"] = Replies([bridge_inspect(), bridge_inspect(selection=["face@top"])])
    reply = asyncio.run(webview.scene(target="face@top", click=True))
    assert ("mouse.click", 140.0, 250.0, "left", 1) in page.calls
    assert page.bridge_calls == [
        ("inspect", ()),
        ("handles", ()),
        ("pickAt", (100.0, 200.0)),
        ("idle", ()),
        ("inspect", ()),
    ]
    assert reply["clicked"] == {"at": [140.0, 250.0], "button": "left"}
    assert reply["after"]["selection"] == ["face@top"]
    assert reply["target_selected"] is True
    assert reply["settle"] == SETTLE


def test_scene_click_without_the_selection_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [gl_handle("f1/b1#face#0", "face@top", [100, 200])]
    page.bridge_results["inspect"] = Replies([bridge_inspect(), bridge_inspect(selection=["edge@other"])])
    reply = asyncio.run(webview.scene(target="face@top", click=True))
    assert reply["target_selected"] is False
    assert reply["after"]["selection"] == ["edge@other"]


def test_scene_click_refuses_several_matches_and_presses_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [
        gl_handle("f1/b1#face#0", "face@a", [10, 20]),
        gl_handle("f1/b1#face#1", "face@b", [30, 40]),
    ]
    with pytest.raises(webview.ToolError) as info:
        asyncio.run(webview.scene(target="f1/b1#face", click=True))
    message = str(info.value)
    assert "exactly one handle" in message
    assert "face@a" in message and "face@b" in message
    assert not any(call[0] == "mouse.click" for call in page.calls)
    # No pick and no settle: the refusal comes before the gesture.
    assert page.bridge_calls == [("inspect", ()), ("handles", ())]


def test_scene_click_refuses_zero_matches(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError, match="no handle matches"):
        asyncio.run(webview.scene(target="face@missing", click=True))
    assert not any(call[0] == "mouse.click" for call in page.calls)


@pytest.mark.parametrize("kwargs", [
    {"target": "face", "point": [1, 2]},
    {"point": [1, 2], "world": [0, 0, 0]},
    {"target": "face", "world": [0, 0, 0]},
])
def test_scene_takes_one_locator(monkeypatch: pytest.MonkeyPatch, kwargs: dict[str, Any]) -> None:
    """Refused before a tab is asked for."""
    refusing_page(monkeypatch)
    with pytest.raises(webview.ToolError, match="at most one"):
        asyncio.run(webview.scene(**kwargs))


def test_scene_click_needs_a_locator(monkeypatch: pytest.MonkeyPatch) -> None:
    refusing_page(monkeypatch)
    with pytest.raises(webview.ToolError, match="click needs a locator"):
        asyncio.run(webview.scene(click=True))


@pytest.mark.parametrize(("name", "args", "message"), [
    ("scene", {"point": [1, 2, 3]}, "point must be"),
    ("scene", {"point": [float("nan"), 2]}, "finite"),
    ("scene", {"world": [1, 2]}, "world must be"),
    ("scene", {"point": [1, 2], "button": "side"}, "button must be"),
])
def test_scene_refuses_a_malformed_argument_before_a_tab(
    monkeypatch: pytest.MonkeyPatch, name: str, args: dict[str, Any], message: str,
) -> None:
    refusing_page(monkeypatch)
    with pytest.raises(webview.ToolError, match=message):
        asyncio.run(getattr(webview, name)(**args))


def test_scene_takes_a_point_in_page_pixels(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["pickAt"] = []
    reply = asyncio.run(webview.scene(point=[300.0, 400.0]))
    assert reply["point"] == [300.0, 400.0]
    assert reply["aim"] == [300.0, 400.0]
    assert reply["in_view"] is True
    assert reply["picks"] == []
    assert page.bridge_calls == [("inspect", ()), ("pickAt", (260.0, 350.0))]


def test_scene_projects_a_world_point_and_adds_the_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["worldToScreen"] = [[100.5, 200.0]]
    reply = asyncio.run(webview.scene(world=[1, 2, 3]))
    assert reply["world"] == [1, 2, 3]
    assert reply["aim"] == [140.5, 250.0]
    assert page.bridge_calls == [
        ("inspect", ()),
        # worldToScreen takes the points array, as the bridge method does.
        ("worldToScreen", ([[1, 2, 3]],)),
        ("pickAt", (100.5, 200.0)),
    ]


def test_scene_refuses_a_world_point_that_does_not_project_when_clicking(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["worldToScreen"] = [None]
    with pytest.raises(webview.ToolError, match="does not project"):
        asyncio.run(webview.scene(world=[0, 0, 0], click=True))
    assert not any(call[0] == "mouse.click" for call in page.calls)
    # Without click, a point behind the camera is data, not a failure.
    reply = asyncio.run(webview.scene(world=[0, 0, 0]))
    assert reply["aim"] is None
    assert "picks" not in reply


def test_scene_refuses_a_click_off_the_canvas(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    with pytest.raises(webview.ToolError, match="off screen"):
        asyncio.run(webview.scene(point=[2000.0, 2000.0], click=True))
    assert not any(call[0] == "mouse.click" for call in page.calls)


def test_scene_names_the_reason_the_bridge_is_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_present = False
    with pytest.raises(webview.ToolError) as info:
        asyncio.run(webview.scene())
    message = str(info.value)
    assert "not installed" in message
    assert "not a dev build" in message
    assert "part editor page" in message
    assert page.bridge_calls == []


def test_scene_idle_timeout_names_what_was_pending(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [gl_handle("f1/b1#face#0", "face@top", [100, 200])]
    page.bridge_results["idle"] = lambda: asyncio.sleep(1)
    page.bridge_results["inspect"] = Replies([
        bridge_inspect(),
        bridge_inspect(
            solve={"pending": True},
            # A no-geometry edit settles with nothing republished; the timeout
            # message still has to name the pending solve.
            settle={"from": 7, "revision": 7, "republished": False, "pickBufferClean": True, "frames": 4},
        ),
    ])
    monkeypatch.setattr(webview, "_IDLE_TIMEOUT_S", 0.05)
    with pytest.raises(webview.ToolError) as info:
        asyncio.run(webview.scene(target="face@top", click=True))
    message = str(info.value)
    assert "did not settle within" in message
    assert "pending" in message
    assert "republished=False" in message
    assert "pick buffer clean=True" in message


def test_scene_caps_the_match_list_and_says_how_to_narrow_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [
        gl_handle(f"f1/b1#edge#{i}", f"edge@{i}", [float(i), float(i)], layer="edge", kind="polyline")
        for i in range(webview._MAX_MATCHES + 5)
    ]
    reply = asyncio.run(webview.scene(target="f1/b1#edge"))
    assert reply["match_count"] == webview._MAX_MATCHES + 5
    assert len(reply["matches"]) == webview._MAX_MATCHES
    assert "narrow it" in reply["note"]
    # Several matches: no single aim, so no pick.
    assert "aim" not in reply


def test_scene_lists_a_dom_control_at_its_rect_centre(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [dom_handle("toolbar:set_tool_line", [10.0, 20.0, 30.0, 20.0])]
    reply = asyncio.run(webview.scene(target="toolbar:"))
    assert reply["matches"] == [{
        "kind": "dom",
        "handle": "toolbar:set_tool_line",
        "aim": [25.0, 30.0],
        "in_view": True,
    }]
    assert reply["aim"] == [25.0, 30.0]
    # A DOM control is not a canvas point: nothing to resolve, and no error.
    assert reply["picks"] is None
    assert page.bridge_calls == [("inspect", ()), ("handles", ())]


def test_scene_click_presses_a_dom_control(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [dom_handle("toolbar:set_tool_line", [10.0, 20.0, 30.0, 20.0])]
    page.bridge_results["inspect"] = Replies([bridge_inspect(), bridge_inspect()])
    reply = asyncio.run(webview.scene(target="toolbar:set_tool_line", click=True, button="right"))
    assert ("mouse.click", 25.0, 30.0, "right", 1) in page.calls
    assert reply["clicked"] == {"at": [25.0, 30.0], "button": "right"}
    assert "after" in reply
    # A DOM handle has no entityKey, so there is no selection to check.
    assert "target_selected" not in reply


def test_scene_reports_a_target_that_projects_nowhere(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    page.bridge_results["handles"] = [gl_handle("f1/b1#face#0", "face@top", None)]
    reply = asyncio.run(webview.scene(target="face@top"))
    assert reply["matches"][0]["in_view"] is False
    assert "aim" not in reply
    with pytest.raises(webview.ToolError, match="projects nowhere"):
        asyncio.run(webview.scene(target="face@top", click=True))


class FakeConsoleMessage:
    def __init__(self, kind: str, text: str) -> None:
        self.type = kind
        self.text = text


def test_console_log_records_every_kind(monkeypatch: pytest.MonkeyPatch) -> None:
    messages: list[tuple[str, str]] = []
    monkeypatch.setattr(webview, "_messages", messages)
    webview._on_console(cast(ConsoleMessage, FakeConsoleMessage("warning", "careful")))
    webview._on_console(cast(ConsoleMessage, FakeConsoleMessage("log", "hello")))
    webview._record("error", "boom")
    webview._record("assert", "wrong")
    webview._record_page_error(RuntimeError("uncaught"))

    assert asyncio.run(webview.console_log("all")) == [
        "warning: careful", "log: hello", "error: boom", "assert: wrong", "pageerror: uncaught",
    ]
    assert asyncio.run(webview.console_log()) == ["error: boom", "assert: wrong", "pageerror: uncaught"]
    assert asyncio.run(webview.console_log("warning")) == ["warning: careful"]
    assert asyncio.run(webview.console_log("pageerror")) == ["pageerror: uncaught"]


def test_console_log_keeps_the_newest_entries(monkeypatch: pytest.MonkeyPatch) -> None:
    messages: list[tuple[str, str]] = []
    monkeypatch.setattr(webview, "_messages", messages)
    for i in range(webview._MAX_MESSAGES + 5):
        webview._on_console(cast(ConsoleMessage, FakeConsoleMessage("log", str(i))))
    assert len(messages) == webview._MAX_MESSAGES
    assert messages[0] == ("log", "5")


def test_a_failure_outlives_a_log_storm(monkeypatch: pytest.MonkeyPatch) -> None:
    """A dev server logs hundreds of lines between an error and the next read."""
    messages: list[tuple[str, str]] = []
    monkeypatch.setattr(webview, "_messages", messages)
    webview._record("error", "the kernel threw")
    for i in range(webview._MAX_MESSAGES * 2):
        webview._record("log", str(i))
    assert ("error", "the kernel threw") in messages
    assert len(messages) == webview._MAX_MESSAGES
    assert messages[0] == ("error", "the kernel threw")


def test_a_storm_of_failures_still_keeps_the_newest(monkeypatch: pytest.MonkeyPatch) -> None:
    messages: list[tuple[str, str]] = []
    monkeypatch.setattr(webview, "_messages", messages)
    for i in range(webview._MAX_MESSAGES + 3):
        webview._record("error", str(i))
    assert len(messages) == webview._MAX_MESSAGES
    assert messages[0] == ("error", "3")


def test_page_error_is_recorded_as_a_console_entry(monkeypatch: pytest.MonkeyPatch) -> None:
    browser = FakeBrowser()
    monkeypatch.setattr(webview, "_pw", object())
    monkeypatch.setattr(webview, "_browser", browser)
    page = cast(FakePage, asyncio.run(webview.page()))
    page.listeners["pageerror"](RuntimeError("kaboom"))
    assert asyncio.run(webview.console_log()) == ["pageerror: kaboom"]


def test_console_log_rejects_an_unknown_level() -> None:
    with pytest.raises(webview.ToolError, match="level"):
        asyncio.run(webview.console_log("verbose"))


def test_reload_settles_the_page(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.reload()) == "reloaded http://localhost:5173/workspaces"
    assert ("reload", webview._NAV_TIMEOUT_MS) in page.calls
    assert ("wait_for_load_state", "networkidle", webview._ACTION_TIMEOUT_MS) in page.calls


def test_reload_starts_a_fresh_console_log(monkeypatch: pytest.MonkeyPatch) -> None:
    """The reloaded page reports its own errors, so the old document's do not stay."""
    install_page(monkeypatch, FakePage())
    webview._messages.append(("error", "before the reload"))
    asyncio.run(webview.reload())
    assert webview._messages == []


def test_back_returns_to_the_previous_url(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    # Chromium's index says where the tab stands, so the reply names the entry.
    assert asyncio.run(webview.back()) == "back at http://localhost:5173/workspaces, entry 5 of 6"
    assert ("go_back", webview._NAV_TIMEOUT_MS) in page.calls
    assert ("wait_for_load_state", "networkidle", webview._ACTION_TIMEOUT_MS) in page.calls
    assert page.context.sessions[-1].detached


def test_back_carries_the_console_log(monkeypatch: pytest.MonkeyPatch) -> None:
    """An in-app route entry is the same document, and Chromium cannot tell them apart."""
    install_page(monkeypatch, FakePage(history_url="http://localhost:5173/docs/registry"))
    webview._messages.append(("error", "still on this page"))
    asyncio.run(webview.back())
    assert webview._messages == [("error", "still on this page")]


def test_back_follows_a_same_document_history_entry(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage(history_url="http://localhost:5173/docs/registry"))
    assert asyncio.run(webview.back()) == "back at http://localhost:5173/docs/registry, entry 5 of 6"


def test_back_says_so_without_history(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage(has_history=False))
    assert asyncio.run(webview.back()) == "no history to go back to"


def test_current_url_reports_url_title_and_viewport(monkeypatch: pytest.MonkeyPatch) -> None:
    install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.current_url()) == "http://localhost:5173/workspaces\nOversolved\nviewport 1280x800"


def test_current_url_reports_the_scale_in_effect(monkeypatch: pytest.MonkeyPatch) -> None:
    """scale outlives the call that set it, so the status read has to name it."""
    install_page(monkeypatch, FakePage())
    asyncio.run(webview.set_viewport(1000, 700, scale=2))
    assert asyncio.run(webview.current_url()) == "http://localhost:5173/workspaces\nOversolved\nviewport 1000x700 at scale 2"


def test_page_text_reads_without_navigating(monkeypatch: pytest.MonkeyPatch) -> None:
    page = install_page(monkeypatch, FakePage())
    assert asyncio.run(webview.page_text()) == "visible text"
    assert not any(call[0] in ("goto", "reload") for call in page.calls)
