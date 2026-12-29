"""Pin the webview MCP supervisor's deadlines, restart, watchdog and process helpers.

No browser is launched and no dev server is needed. Most cases use fake engine
connections and synthetic /proc trees; the two process-level smokes launch the
real entry points but only call tools that never start Playwright.
"""

import asyncio
import base64
import os
import signal
import socket
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import playwright.async_api
import playwright.sync_api
import pytest
from mcp import Client
from mcp.client.stdio import StdioServerParameters

import mcp.types as types
from oversolved import webview, webview_server

ROOT = Path(__file__).resolve().parent.parent

ENGINE_TOOL_NAMES = {
    "back", "choose_files", "click", "click_at", "console_log", "controls", "current_url", "drag",
    "drop_files", "hover", "inspect", "move", "open_page", "page_text", "press_key",
    "reload", "reset", "screenshot", "scene", "scroll", "set_viewport", "type_text",
}


@pytest.fixture(autouse=True)
def no_browser_or_dev_server(monkeypatch: pytest.MonkeyPatch) -> None:
    """The gate may not need a browser or the dev server, so nothing here may reach one."""

    def refused(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("the webview server tests must not reach a browser or a dev server")

    monkeypatch.setattr(webview, "async_playwright", refused)
    monkeypatch.setattr(playwright.async_api, "async_playwright", refused)
    monkeypatch.setattr(playwright.sync_api, "sync_playwright", refused)
    monkeypatch.setattr(socket.socket, "connect", refused)
    monkeypatch.setattr(socket, "create_connection", refused)


def text_result(text: str, *, is_error: bool = False) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], is_error=is_error)


def result_text(result: types.CallToolResult) -> str:
    return "\n".join(getattr(block, "text", "") for block in result.content)


def tool(name: str, description: str = "test tool", schema: dict[str, Any] | None = None) -> types.Tool:
    return types.Tool(
        name=name,
        description=description,
        input_schema=schema if schema is not None else {"type": "object", "properties": {}},
    )


class FakeEngine:
    """The engine surface the supervisor uses, without a process or Playwright."""

    def __init__(
        self,
        pid: int,
        tools: list[types.Tool],
        *,
        result: types.CallToolResult | None = None,
    ) -> None:
        self.pid = pid
        self.tools = list(tools)
        self.result = result
        self.calls: list[tuple[str, dict[str, Any] | None]] = []
        self.closed = False
        self.list_tools_error: Exception | None = None
        self.list_tools_handler: Callable[[], Awaitable[list[types.Tool]]] | None = None
        self.call_error: Exception | None = None
        self.call_handler: Callable[[str, dict[str, Any]], Awaitable[types.CallToolResult]] | None = None
        self.close_handler: Callable[[], Awaitable[None]] | None = None

    async def list_tools(self) -> list[types.Tool]:
        if self.list_tools_error is not None:
            raise self.list_tools_error
        if self.list_tools_handler is not None:
            return await self.list_tools_handler()
        return list(self.tools)

    async def call_tool(self, name: str, arguments: dict[str, Any] | None) -> types.CallToolResult:
        self.calls.append((name, arguments))
        if self.call_error is not None:
            raise self.call_error
        if self.call_handler is not None:
            return await self.call_handler(name, arguments or {})
        if self.result is None:
            raise AssertionError("the fake engine has no result")
        return self.result

    async def close(self) -> None:
        if self.close_handler is not None:
            await self.close_handler()
        self.closed = True


class WaitingFakeEngine(FakeEngine):
    """A fake engine whose process wait resolves when the test says it died."""

    def __init__(
        self,
        pid: int,
        tools: list[types.Tool],
        *,
        wait_event: asyncio.Event,
        exit_code: int = 1,
        result: types.CallToolResult | None = None,
    ) -> None:
        super().__init__(pid, tools, result=result)
        self._wait_event = wait_event
        self._exit_code = exit_code

    async def wait(self) -> int:
        await self._wait_event.wait()
        return self._exit_code


class EngineFactory:
    """Hand out one fake engine (or raise one error) per generation."""

    def __init__(self, *items: Any) -> None:
        self.items = list(items)
        self.generations: list[int] = []

    async def __call__(self, generation: int) -> FakeEngine:
        self.generations.append(generation)
        if not self.items:
            raise RuntimeError("no test engine left")
        item = self.items.pop(0)
        if isinstance(item, BaseException):
            raise item
        if callable(item):
            return await item(generation)
        return item


def make_supervisor(
    tmp_path: Path,
    factory: Any,
    **kwargs: Any,
) -> tuple[webview_server.Supervisor, list[int]]:
    kills: list[int] = []

    def kill_group(pgid: int) -> None:
        kills.append(pgid)

    options: dict[str, Any] = {
        "engine_factory": factory,
        "kill_group": kill_group,
        "proc_root": tmp_path / "missing-proc",
        "call_timeout_s": 1.0,
        "start_timeout_s": 1.0,
        "close_timeout_s": 0.05,
        "cpu_interval_s": 0.01,
    }
    options.update(kwargs)
    return webview_server.Supervisor(**options), kills


def write_stat(
    proc: Path,
    pid: int,
    *,
    ppid: int,
    pgrp: int,
    utime: int = 0,
    stime: int = 0,
    comm: str = "engine",
) -> None:
    """Write one synthetic /proc/<pid>/stat atomically for the process helpers."""
    entry = proc / str(pid)
    entry.mkdir(parents=True, exist_ok=True)
    fields = [
        "S", str(ppid), str(pgrp), str(pgrp), "0", "0", "0",
        "0", "0", "0", "0", str(utime), str(stime),
    ]
    fields.extend(["0"] * 10)
    temporary = entry / "stat.tmp"
    temporary.write_text(f"{pid} ({comm}) " + " ".join(fields) + "\n")
    temporary.replace(entry / "stat")


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_tool_list_exposes_engine_tools_plus_restart(tmp_path: Path) -> None:
    async def main() -> None:
        open_tool = tool("open_page", "Open a page", {"type": "object", "properties": {"url": {"type": "string"}}})
        engine = FakeEngine(100, [open_tool], result=text_result("ok"))
        factory = EngineFactory(engine)
        supervisor, _ = make_supervisor(tmp_path, factory)

        listed = await supervisor.list_tools()
        by_name = {entry.name: entry for entry in listed}
        assert set(by_name) == {"open_page", "restart_server"}
        assert by_name["open_page"].description == "Open a page"
        assert by_name["open_page"].input_schema == open_tool.input_schema
        assert by_name["restart_server"].input_schema == {"type": "object", "properties": {}}
        assert factory.generations == [1]
        await supervisor.shutdown()

    asyncio.run(main())


def test_tool_list_survives_startup_failure_with_cache_and_retries(tmp_path: Path) -> None:
    async def main() -> None:
        first = FakeEngine(100, [tool("open_page")], result=text_result("ok"))
        second = FakeEngine(101, [tool("click")], result=text_result("ok"))
        factory = EngineFactory(first, RuntimeError("boom"), second)
        supervisor, _ = make_supervisor(tmp_path, factory)

        listed = await supervisor.list_tools()
        assert {entry.name for entry in listed} == {"open_page", "restart_server"}
        await supervisor.restart()

        # The engine is absent now, and the next spawn fails: the cached schema stays.
        cached = await supervisor.list_tools()
        assert {entry.name for entry in cached} == {"open_page", "restart_server"}

        # A later attempt succeeds and refreshes the cached engine schemas.
        refreshed = await supervisor.list_tools()
        assert {entry.name for entry in refreshed} == {"click", "restart_server"}
        assert factory.generations == [1, 2, 3]
        await supervisor.shutdown()

    asyncio.run(main())


def test_tool_list_survives_startup_timeout_and_retries(tmp_path: Path) -> None:
    async def main() -> None:
        never = asyncio.Event()
        slow = FakeEngine(100, [], result=text_result("ok"))

        async def slow_list() -> list[types.Tool]:
            await never.wait()
            return []

        slow.list_tools_handler = slow_list
        good = FakeEngine(101, [tool("click")], result=text_result("ok"))
        supervisor, kills = make_supervisor(tmp_path, EngineFactory(slow, good), start_timeout_s=0.05)

        listed = await supervisor.list_tools()
        assert [entry.name for entry in listed] == ["restart_server"]
        assert kills == [100]

        retried = await supervisor.list_tools()
        assert {entry.name for entry in retried} == {"click", "restart_server"}
        await supervisor.shutdown()

    asyncio.run(main())


def test_call_tool_forwards_arguments_and_text_result(tmp_path: Path) -> None:
    async def main() -> None:
        engine = FakeEngine(100, [tool("open_page")], result=text_result("hello"))
        supervisor, _ = make_supervisor(tmp_path, EngineFactory(engine))

        result = await supervisor.call_tool("open_page", {"url": "http://localhost:5173/", "wait_for": ".x"})
        assert not result.is_error
        assert result_text(result) == "hello"
        assert engine.calls == [("open_page", {"url": "http://localhost:5173/", "wait_for": ".x"})]
        await supervisor.shutdown()

    asyncio.run(main())


def test_call_tool_preserves_structured_image_and_error_results(tmp_path: Path) -> None:
    async def main() -> None:
        engine = FakeEngine(100, [tool("probe")], result=text_result("unused"))
        supervisor, _ = make_supervisor(tmp_path, EngineFactory(engine))
        image_data = base64.b64encode(b"png-bytes").decode("ascii")
        cases = [
            types.CallToolResult(content=[types.TextContent(type="text", text="plain")]),
            types.CallToolResult(content=[], structured_content={"matches": 3}),
            types.CallToolResult(content=[
                types.ImageContent(type="image", data=image_data, mime_type="image/png"),
            ]),
            types.CallToolResult(
                content=[types.TextContent(type="text", text="no element")], is_error=True,
            ),
        ]
        for index, expected in enumerate(cases):
            engine.result = expected
            result = await supervisor.call_tool("probe", {"n": index})
            assert result.is_error == expected.is_error
            assert result.structured_content == expected.structured_content
            assert len(result.content) == len(expected.content)
            for got_block, expected_block in zip(result.content, expected.content, strict=True):
                assert got_block.type == expected_block.type
                if isinstance(expected_block, types.ImageContent):
                    assert isinstance(got_block, types.ImageContent)
                    assert got_block.data == image_data
                    assert got_block.mime_type == "image/png"
                elif isinstance(expected_block, types.TextContent):
                    assert isinstance(got_block, types.TextContent)
                    assert got_block.text == expected_block.text
        assert [entry[1] for entry in engine.calls] == [{"n": i} for i in range(len(cases))]
        await supervisor.shutdown()

    asyncio.run(main())


def test_server_returns_engine_error_as_tool_error_result(tmp_path: Path) -> None:
    async def main() -> None:
        engine = FakeEngine(100, [tool("click")], result=text_result("no element", is_error=True))
        supervisor, _ = make_supervisor(tmp_path, EngineFactory(engine))
        server = webview_server.build_server(supervisor)

        async with Client(server) as client:
            listed = await client.list_tools()
            assert {entry.name for entry in listed.tools} == {"click", "restart_server"}
            result = await client.call_tool("click", {"selector": ".gone"})
            assert result.is_error is True
            assert result_text(result) == "no element"
        await supervisor.shutdown()

    asyncio.run(main())


def test_call_deadline_kills_group_and_next_call_spawns_fresh_engine(tmp_path: Path) -> None:
    async def main() -> None:
        block = asyncio.Event()
        started = asyncio.Event()
        first = FakeEngine(100, [tool("open_page")], result=text_result("unused"))

        async def hang(name: str, arguments: dict[str, Any]) -> types.CallToolResult:
            started.set()
            await block.wait()
            return text_result("late")

        first.call_handler = hang
        second = FakeEngine(101, [tool("open_page")], result=text_result("fresh"))
        factory = EngineFactory(first, second)
        supervisor, kills = make_supervisor(tmp_path, factory, call_timeout_s=0.05)

        result = await supervisor.call_tool("open_page", {"url": "http://localhost:5173/"})
        message = result_text(result)
        assert result.is_error
        assert "open_page" in message
        assert "0.05" in message
        assert "timed out" in message
        assert "browser and tab were cleared" in message
        assert kills == [100]

        fresh = await supervisor.call_tool("open_page", {"url": "http://localhost:5173/"})
        assert not fresh.is_error
        assert result_text(fresh) == "fresh"
        assert factory.generations == [1, 2]
        assert kills == [100]
        await supervisor.shutdown()

    asyncio.run(main())


def test_call_completing_before_deadline_is_not_killed(tmp_path: Path) -> None:
    async def main() -> None:
        engine = FakeEngine(100, [tool("click")], result=text_result("unused"))

        async def brief(name: str, arguments: dict[str, Any]) -> types.CallToolResult:
            await asyncio.sleep(0.01)
            return text_result("done")

        engine.call_handler = brief
        factory = EngineFactory(engine)
        supervisor, kills = make_supervisor(tmp_path, factory, call_timeout_s=0.5)

        result = await supervisor.call_tool("click", {"selector": ".x"})
        assert not result.is_error
        assert result_text(result) == "done"
        assert kills == []
        again = await supervisor.call_tool("click", {"selector": ".y"})
        assert not again.is_error
        assert factory.generations == [1]
        await supervisor.shutdown()

    asyncio.run(main())


def test_all_inflight_calls_on_a_killed_generation_fail_with_same_reason(tmp_path: Path) -> None:
    async def main() -> None:
        block = asyncio.Event()
        both_started = asyncio.Event()
        started = 0
        engine = FakeEngine(100, [tool("a"), tool("b")], result=text_result("unused"))

        async def hang(name: str, arguments: dict[str, Any]) -> types.CallToolResult:
            nonlocal started
            started += 1
            if started == 2:
                both_started.set()
            await block.wait()
            return text_result("late")

        engine.call_handler = hang
        supervisor, kills = make_supervisor(tmp_path, EngineFactory(engine), call_timeout_s=0.05)

        first = asyncio.create_task(supervisor.call_tool("a", {}))
        second = asyncio.create_task(supervisor.call_tool("b", {}))
        await asyncio.wait_for(both_started.wait(), timeout=1)
        results = await asyncio.wait_for(asyncio.gather(first, second), timeout=1)
        assert all(result.is_error for result in results)
        messages = [result_text(result) for result in results]
        assert messages[0] == messages[1]
        assert "timed out" in messages[0]
        assert "browser and tab were cleared" in messages[0]
        # Both calls crossed the deadline, but the generation is only retired once.
        assert kills == [100]
        await supervisor.shutdown()

    asyncio.run(main())


def test_restart_answers_while_call_blocked_and_next_call_uses_fresh_engine(tmp_path: Path) -> None:
    async def main() -> None:
        started = asyncio.Event()
        block = asyncio.Event()
        old_close = asyncio.Event()
        first = FakeEngine(100, [tool("open_page")], result=text_result("unused"))

        async def hang(name: str, arguments: dict[str, Any]) -> types.CallToolResult:
            started.set()
            await block.wait()
            return text_result("late")

        async def hanging_close() -> None:
            await old_close.wait()

        first.call_handler = hang
        first.close_handler = hanging_close
        second = FakeEngine(200, [tool("open_page")], result=text_result("fresh"))
        factory = EngineFactory(first, second)
        supervisor, kills = make_supervisor(tmp_path, factory, close_timeout_s=0.05)

        call_task = asyncio.create_task(supervisor.call_tool("open_page", {}))
        await asyncio.wait_for(started.wait(), timeout=1)
        loop = asyncio.get_running_loop()
        before = loop.time()
        reply = await asyncio.wait_for(supervisor.call_tool("restart_server", {}), timeout=0.5)
        elapsed = loop.time() - before
        assert not reply.is_error
        assert "restarted" in result_text(reply)
        assert elapsed < 0.3
        assert kills == [100]

        blocked = await asyncio.wait_for(call_task, timeout=0.5)
        assert blocked.is_error
        assert "restarted" in result_text(blocked)
        assert "browser and tab were cleared" in result_text(blocked)

        fresh = await supervisor.call_tool("open_page", {})
        assert not fresh.is_error
        assert result_text(fresh) == "fresh"
        assert factory.generations == [1, 2]
        await supervisor.shutdown()

    asyncio.run(main())


def test_env_float_override_and_malformed_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OVERSOLVED_TEST_FLOAT", raising=False)
    assert webview_server._env_float("OVERSOLVED_TEST_FLOAT", 1.5) == 1.5
    monkeypatch.setenv("OVERSOLVED_TEST_FLOAT", "2.25")
    assert webview_server._env_float("OVERSOLVED_TEST_FLOAT", 1.5) == 2.25
    for raw in ("", "abc", "nan", "inf", "0", "-2", "  "):
        monkeypatch.setenv("OVERSOLVED_TEST_FLOAT", raw)
        assert webview_server._env_float("OVERSOLVED_TEST_FLOAT", 1.5) == 1.5


def test_restart_during_hanging_spawn_answers_and_next_call_uses_fresh_engine(tmp_path: Path) -> None:
    async def main() -> None:
        started = asyncio.Event()
        hang = asyncio.Event()
        generations: list[int] = []
        second = FakeEngine(200, [tool("click")], result=text_result("fresh"))

        async def factory(generation: int) -> FakeEngine:
            generations.append(generation)
            if generation == 1:
                started.set()
                await hang.wait()
            return second

        supervisor, kills = make_supervisor(tmp_path, factory, start_timeout_s=5.0)
        spawn_call = asyncio.create_task(supervisor.call_tool("click", {}))
        await asyncio.wait_for(started.wait(), timeout=1)
        assert supervisor._pending_spawn is not None

        loop = asyncio.get_running_loop()
        before = loop.time()
        reply = await asyncio.wait_for(supervisor.call_tool("restart_server", {}), timeout=0.5)
        elapsed = loop.time() - before
        assert elapsed < 0.3
        assert "restarted" in result_text(reply)
        assert kills == []

        failed = await asyncio.wait_for(spawn_call, timeout=0.5)
        assert failed.is_error
        assert "restarted" in result_text(failed)

        fresh = await supervisor.call_tool("click", {})
        assert not fresh.is_error
        assert result_text(fresh) == "fresh"
        assert generations == [1, 2]
        await supervisor.shutdown()

    asyncio.run(main())


def test_restart_during_hanging_spawn_discards_late_engine(tmp_path: Path) -> None:
    async def main() -> None:
        started = asyncio.Event()
        late = FakeEngine(100, [tool("click")], result=text_result("stale"))
        second = FakeEngine(200, [tool("click")], result=text_result("fresh"))
        generations: list[int] = []

        async def factory(generation: int) -> FakeEngine:
            generations.append(generation)
            if generation == 1:
                started.set()
                try:
                    await asyncio.Event().wait()
                except asyncio.CancelledError:
                    # A late connection that survives cancellation must still
                    # be killed and never installed.
                    return late
            return second

        supervisor, kills = make_supervisor(tmp_path, factory, start_timeout_s=5.0)
        spawn_call = asyncio.create_task(supervisor.call_tool("click", {}))
        await asyncio.wait_for(started.wait(), timeout=1)

        loop = asyncio.get_running_loop()
        before = loop.time()
        reply = await asyncio.wait_for(supervisor.call_tool("restart_server", {}), timeout=0.5)
        assert loop.time() - before < 0.3
        assert "restarted" in result_text(reply)

        failed = await asyncio.wait_for(spawn_call, timeout=0.5)
        assert failed.is_error
        assert "restarted" in result_text(failed)
        assert kills == [100]
        assert supervisor._engine is None

        fresh = await supervisor.call_tool("click", {})
        assert not fresh.is_error
        assert result_text(fresh) == "fresh"
        assert supervisor._engine is not None and supervisor._engine.pid == 200
        assert generations == [1, 2]
        await supervisor.shutdown()

    asyncio.run(main())


def test_shutdown_during_suspended_spawn_discards_late_engine(tmp_path: Path) -> None:
    async def main() -> None:
        started = asyncio.Event()
        release = asyncio.Event()
        late = FakeEngine(100, [tool("click")], result=text_result("late"))

        async def factory(generation: int) -> FakeEngine:
            del generation
            started.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                await release.wait()
            return late

        supervisor, kills = make_supervisor(
            tmp_path, factory, start_timeout_s=5.0, close_timeout_s=0.05,
        )
        call_task = asyncio.create_task(supervisor.call_tool("click", {}))
        await asyncio.wait_for(started.wait(), timeout=1)

        loop = asyncio.get_running_loop()
        before = loop.time()
        await asyncio.wait_for(supervisor.shutdown(), timeout=0.5)
        assert loop.time() - before < 0.4
        assert kills == []

        release.set()
        failed = await asyncio.wait_for(call_task, timeout=0.5)
        assert failed.is_error
        assert "shutting down" in result_text(failed)
        assert kills == [100]
        assert supervisor._engine is None
        await supervisor.shutdown()

    asyncio.run(main())


def test_restart_works_without_an_engine_and_after_engine_death(tmp_path: Path) -> None:
    async def main() -> None:
        first = FakeEngine(100, [tool("open_page")], result=text_result("ok"))
        first.call_error = ConnectionError("EOF")
        second = FakeEngine(200, [tool("open_page")], result=text_result("fresh"))
        factory = EngineFactory(first, second)
        supervisor, kills = make_supervisor(tmp_path, factory)

        before_spawn = await supervisor.call_tool("restart_server", {})
        assert not before_spawn.is_error
        assert "restarted" in result_text(before_spawn)

        crashed = await supervisor.call_tool("open_page", {})
        assert crashed.is_error
        assert "EOF" in result_text(crashed)
        assert kills == [100]

        after_death = await supervisor.call_tool("restart_server", {})
        assert not after_death.is_error
        assert "restarted" in result_text(after_death)
        assert kills == [100]

        recovered = await supervisor.call_tool("open_page", {})
        assert not recovered.is_error
        assert result_text(recovered) == "fresh"
        assert factory.generations == [1, 2]
        await supervisor.shutdown()

    asyncio.run(main())


def test_concurrent_first_calls_spawn_one_engine(tmp_path: Path) -> None:
    async def main() -> None:
        generations: list[int] = []

        async def delayed(generation: int) -> FakeEngine:
            generations.append(generation)
            await asyncio.sleep(0.02)
            return FakeEngine(100, [tool("click")], result=text_result("ok"))

        supervisor, _ = make_supervisor(tmp_path, delayed)
        results = await asyncio.gather(
            supervisor.call_tool("click", {}),
            supervisor.call_tool("click", {}),
        )
        assert all(not result.is_error for result in results)
        assert generations == [1]
        await supervisor.shutdown()

    asyncio.run(main())


def test_engine_crash_during_call_errors_and_recovers_on_next_call(tmp_path: Path) -> None:
    async def main() -> None:
        first = FakeEngine(100, [tool("click")], result=text_result("unused"))
        first.call_error = ConnectionError("pipe closed")  # an EOF from the engine
        second = FakeEngine(200, [tool("click")], result=text_result("recovered"))
        factory = EngineFactory(first, second)
        supervisor, kills = make_supervisor(tmp_path, factory)

        failed = await supervisor.call_tool("click", {})
        assert failed.is_error
        message = result_text(failed)
        assert "pipe closed" in message
        assert "browser and tab were cleared" in message
        assert kills == [100]

        recovered = await supervisor.call_tool("click", {})
        assert not recovered.is_error
        assert result_text(recovered) == "recovered"
        assert factory.generations == [1, 2]
        await supervisor.shutdown()

    asyncio.run(main())


def test_natural_engine_exit_clears_the_slot_and_next_call_recovers(tmp_path: Path) -> None:
    async def main() -> None:
        exit_event = asyncio.Event()
        first = WaitingFakeEngine(
            100,
            [tool("click")],
            wait_event=exit_event,
            exit_code=3,
            result=text_result("unused"),
        )
        second = FakeEngine(200, [tool("click")], result=text_result("fresh"))
        factory = EngineFactory(first, second)
        supervisor, kills = make_supervisor(tmp_path, factory)

        await supervisor.list_tools()
        exit_event.set()
        for _ in range(100):
            if kills:
                break
            await asyncio.sleep(0.01)
        assert kills == [100]

        recovered = await supervisor.call_tool("click", {})
        assert not recovered.is_error
        assert result_text(recovered) == "fresh"
        assert factory.generations == [1, 2]
        await supervisor.shutdown()

    asyncio.run(main())


def test_shutdown_with_blocked_call_exits_promptly_and_kills_group(tmp_path: Path) -> None:
    async def main() -> None:
        started = asyncio.Event()
        block = asyncio.Event()
        engine = FakeEngine(100, [tool("click")], result=text_result("unused"))

        async def hang(name: str, arguments: dict[str, Any]) -> types.CallToolResult:
            started.set()
            await block.wait()
            return text_result("late")

        engine.call_handler = hang
        supervisor, kills = make_supervisor(tmp_path, EngineFactory(engine))
        call_task = asyncio.create_task(supervisor.call_tool("click", {}))
        await asyncio.wait_for(started.wait(), timeout=1)

        loop = asyncio.get_running_loop()
        before = loop.time()
        await asyncio.wait_for(supervisor.shutdown(), timeout=0.5)
        elapsed = loop.time() - before
        assert elapsed < 0.4
        assert kills == [100]

        result = await asyncio.wait_for(call_task, timeout=0.5)
        assert result.is_error
        assert "shutting down" in result_text(result)
        assert "browser and tab were cleared" in result_text(result)

    asyncio.run(main())


def test_late_kill_from_old_generation_never_touches_new_engine(tmp_path: Path) -> None:
    async def main() -> None:
        first = FakeEngine(100, [tool("click")], result=text_result("first"))
        second = FakeEngine(200, [tool("click")], result=text_result("second"))
        supervisor, kills = make_supervisor(tmp_path, EngineFactory(first, second))

        await supervisor.call_tool("click", {})
        old = supervisor._engine
        assert old is not None
        await supervisor.restart()
        await supervisor.call_tool("click", {})
        new = supervisor._engine
        assert new is not None and new.pid == 200
        before = list(kills)

        await supervisor._retire(old, "late watchdog tick")
        assert kills == before
        assert supervisor._engine is new
        result = await supervisor.call_tool("click", {})
        assert result_text(result) == "second"
        await supervisor.shutdown()

    asyncio.run(main())


def test_deadline_reply_not_delayed_by_call_ignoring_cancellation(tmp_path: Path) -> None:
    async def main() -> None:
        release = asyncio.Event()
        engine = FakeEngine(100, [tool("click")], result=text_result("unused"))

        async def stubborn(name: str, arguments: dict[str, Any]) -> types.CallToolResult:
            del name, arguments
            try:
                await release.wait()
            except asyncio.CancelledError:
                await release.wait()
            return text_result("late")

        engine.call_handler = stubborn
        supervisor, kills = make_supervisor(tmp_path, EngineFactory(engine), call_timeout_s=0.05)

        loop = asyncio.get_running_loop()
        before = loop.time()
        result = await asyncio.wait_for(supervisor.call_tool("click", {}), timeout=0.5)
        assert loop.time() - before < 0.3
        assert result.is_error
        assert "timed out" in result_text(result)
        assert kills == [100]

        release.set()
        await asyncio.sleep(0.01)
        await supervisor.shutdown()

    asyncio.run(main())


def test_stale_watchdog_tick_from_old_generation_spares_new_engine(tmp_path: Path) -> None:
    async def main() -> None:
        proc = tmp_path / "proc"
        proc.mkdir()
        clock = FakeClock()
        write_stat(proc, 100, ppid=1, pgrp=100, utime=0, stime=0)
        old = FakeEngine(100, [tool("click")], result=text_result("old"))
        new = FakeEngine(200, [tool("click")], result=text_result("new"))
        supervisor, kills = make_supervisor(
            tmp_path,
            EngineFactory(old, new),
            proc_root=proc,
            cpu_interval_s=0.01,
            cpu_window_s=0.02,
            cpu_limit=0.5,
            clk_tck=100.0,
            clock=clock,
        )
        await supervisor.list_tools()
        old_engine = supervisor._engine
        assert old_engine is not None and old_engine.watchdog_task is not None
        old_watchdog = old_engine.watchdog_task
        # Let the old watchdog take its baseline sample, then detach its task
        # from the engine slot so restart's cancellation cannot stop the tick;
        # this simulates a tick that already escaped cancellation.
        await asyncio.sleep(0.03)
        old_engine.watchdog_task = None

        await supervisor.restart()
        await supervisor.call_tool("click", {})
        new_engine = supervisor._engine
        assert new_engine is not None and new_engine.pid == 200
        kills_before = list(kills)

        # Give the stale tick a strongly spinning old group and a new window.
        write_stat(proc, 100, ppid=1, pgrp=100, utime=1000, stime=0)
        clock.now = 1.0
        await asyncio.sleep(0.05)
        assert kills == kills_before
        assert supervisor._engine is new_engine
        assert result_text(await supervisor.call_tool("click", {})) == "new"
        assert old_watchdog.done()
        await supervisor.shutdown()

    asyncio.run(main())


def test_cpu_watchdog_ignores_short_spikes_and_low_cpu(tmp_path: Path) -> None:
    proc = tmp_path / "proc"
    proc.mkdir()
    clock = FakeClock()
    write_stat(proc, 100, ppid=1, pgrp=100, utime=0, stime=0)
    watchdog = webview_server.CpuWatchdog(
        proc_root=proc, limit=0.9, window_s=20, clock=clock, clk_tck=100,
    )

    assert watchdog.check(100) is None
    # Twenty seconds just short: the last second is low, which resets the streak.
    for second in range(1, 20):
        clock.now = float(second)
        write_stat(proc, 100, ppid=1, pgrp=100, utime=int(second * 95), stime=0)
        assert watchdog.check(100) is None
    clock.now = 20.0
    write_stat(proc, 100, ppid=1, pgrp=100, utime=1850, stime=0)
    assert watchdog.check(100) is None

    # Low CPU for a long while never trips it either.
    for second in range(21, 50):
        clock.now = float(second)
        write_stat(proc, 100, ppid=1, pgrp=100, utime=1850 + (second - 20) * 10, stime=0)
        assert watchdog.check(100) is None


def test_cpu_watchdog_kills_sustained_spin_and_names_reason(tmp_path: Path) -> None:
    proc = tmp_path / "proc"
    proc.mkdir()
    clock = FakeClock()
    write_stat(proc, 100, ppid=1, pgrp=100, utime=0, stime=0)
    watchdog = webview_server.CpuWatchdog(
        proc_root=proc, limit=0.9, window_s=20, clock=clock, clk_tck=100,
    )
    assert watchdog.check(100) is None
    reason: str | None = None
    for second in range(1, 21):
        clock.now = float(second)
        write_stat(proc, 100, ppid=1, pgrp=100, utime=int(second * 95), stime=0)
        reason = watchdog.check(100)
        if second < 20:
            assert reason is None
    assert reason is not None
    assert "CPU watchdog" in reason
    assert "process group 100" in reason
    assert "90%" in reason
    assert "20s" in reason
    assert "browser and tab were cleared" in reason


def test_cpu_watchdog_child_exit_resets_the_streak(tmp_path: Path) -> None:
    proc = tmp_path / "proc"
    proc.mkdir()
    clock = FakeClock()
    write_stat(proc, 100, ppid=1, pgrp=100, utime=0, stime=0)
    write_stat(proc, 101, ppid=100, pgrp=100, utime=0, stime=0)
    watchdog = webview_server.CpuWatchdog(
        proc_root=proc, limit=0.9, window_s=3, clock=clock, clk_tck=100,
    )
    assert watchdog.check(100) is None
    for second in (1, 2):
        clock.now = float(second)
        write_stat(proc, 100, ppid=1, pgrp=100, utime=second * 50, stime=0)
        write_stat(proc, 101, ppid=100, pgrp=100, utime=second * 50, stime=0)
        assert watchdog.check(100) is None

    # The child exits and drops the sum: the streak restarts at this sample.
    clock.now = 3.0
    (proc / "101" / "stat").unlink()
    write_stat(proc, 100, ppid=1, pgrp=100, utime=120, stime=0)
    assert watchdog.check(100) is None
    for second in (4, 5):
        clock.now = float(second)
        write_stat(proc, 100, ppid=1, pgrp=100, utime=120 + (second - 3) * 100, stime=0)
        assert watchdog.check(100) is None
    clock.now = 6.0
    write_stat(proc, 100, ppid=1, pgrp=100, utime=420, stime=0)
    assert watchdog.check(100) is not None


def test_cpu_watchdog_newly_spawned_child_joins_the_sum(tmp_path: Path) -> None:
    proc = tmp_path / "proc"
    proc.mkdir()
    clock = FakeClock()
    write_stat(proc, 100, ppid=1, pgrp=100, utime=0, stime=0)
    watchdog = webview_server.CpuWatchdog(
        proc_root=proc, limit=0.9, window_s=2, clock=clock, clk_tck=100,
    )
    assert watchdog.check(100) is None
    clock.now = 1.0
    write_stat(proc, 100, ppid=1, pgrp=100, utime=10, stime=0)
    assert watchdog.check(100) is None

    # A Chromium child appears and immediately carries CPU ticks into the sum.
    clock.now = 2.0
    write_stat(proc, 100, ppid=1, pgrp=100, utime=10, stime=0)
    write_stat(proc, 101, ppid=100, pgrp=100, utime=100, stime=0)
    assert watchdog.check(100) is None
    clock.now = 3.0
    write_stat(proc, 100, ppid=1, pgrp=100, utime=10, stime=0)
    write_stat(proc, 101, ppid=100, pgrp=100, utime=200, stime=0)
    reason = watchdog.check(100)
    assert reason is not None
    assert "process group 100" in reason


def test_missing_proc_skips_watchdog_and_still_enforces_call_deadline(tmp_path: Path) -> None:
    async def main() -> None:
        started = asyncio.Event()
        block = asyncio.Event()
        engine = FakeEngine(100, [tool("click")], result=text_result("unused"))

        async def hang(name: str, arguments: dict[str, Any]) -> types.CallToolResult:
            started.set()
            await block.wait()
            return text_result("late")

        engine.call_handler = hang
        supervisor, kills = make_supervisor(
            tmp_path, EngineFactory(engine), proc_root=tmp_path / "no-proc-at-all", call_timeout_s=0.05,
        )
        await supervisor.list_tools()
        assert supervisor._engine is not None
        assert supervisor._engine.watchdog_task is None

        result = await supervisor.call_tool("click", {})
        assert result.is_error
        assert "timed out" in result_text(result)
        assert kills == [100]
        await supervisor.shutdown()

    asyncio.run(main())


def test_cpu_watchdog_kills_runaway_engine_once_and_fails_inflight_call(tmp_path: Path) -> None:
    async def main() -> None:
        proc = tmp_path / "proc"
        proc.mkdir()
        write_stat(proc, 100, ppid=1, pgrp=100, utime=0, stime=0)
        started = asyncio.Event()
        block = asyncio.Event()
        engine = FakeEngine(100, [tool("click")], result=text_result("unused"))

        async def hang(name: str, arguments: dict[str, Any]) -> types.CallToolResult:
            started.set()
            await block.wait()
            return text_result("late")

        engine.call_handler = hang
        stop = asyncio.Event()

        async def spinner() -> None:
            ticks = 0
            while not stop.is_set():
                ticks += 100
                write_stat(proc, 100, ppid=1, pgrp=100, utime=ticks, stime=0)
                await asyncio.sleep(0.002)

        supervisor, kills = make_supervisor(
            tmp_path,
            EngineFactory(engine),
            proc_root=proc,
            cpu_interval_s=0.005,
            cpu_window_s=0.03,
            cpu_limit=0.5,
            clk_tck=100.0,
            call_timeout_s=5.0,
        )
        spin_task = asyncio.create_task(spinner())
        try:
            await supervisor.list_tools()
            assert supervisor._engine is not None
            watchdog_task = supervisor._engine.watchdog_task
            assert watchdog_task is not None

            call_task = asyncio.create_task(supervisor.call_tool("click", {}))
            await asyncio.wait_for(started.wait(), timeout=1)
            result = await asyncio.wait_for(call_task, timeout=2)
            assert result.is_error
            message = result_text(result)
            assert "CPU watchdog" in message
            assert "browser and tab were cleared" in message
            assert kills == [100]

            await asyncio.sleep(0.03)
            assert kills == [100]
            await asyncio.sleep(0)
            assert watchdog_task.done()
        finally:
            stop.set()
            await spin_task
            await supervisor.shutdown()

    asyncio.run(main())


def test_watchdog_task_stops_on_shutdown(tmp_path: Path) -> None:
    async def main() -> None:
        proc = tmp_path / "proc"
        proc.mkdir()
        write_stat(proc, 100, ppid=1, pgrp=100, utime=0, stime=0)
        engine = FakeEngine(100, [tool("click")], result=text_result("ok"))
        supervisor, kills = make_supervisor(
            tmp_path, EngineFactory(engine), proc_root=proc, cpu_interval_s=0.01,
        )
        await supervisor.list_tools()
        assert supervisor._engine is not None
        task = supervisor._engine.watchdog_task
        assert task is not None
        await supervisor.shutdown()
        assert kills == [100]
        await asyncio.sleep(0)
        assert task.done()

    asyncio.run(main())


def test_process_group_walk_includes_engine_driver_chromium_only(tmp_path: Path) -> None:
    proc = tmp_path / "proc"
    proc.mkdir()
    write_stat(proc, 10, ppid=1, pgrp=10, comm="supervisor")
    write_stat(proc, 100, ppid=10, pgrp=100, comm="python engine")
    write_stat(proc, 101, ppid=100, pgrp=100, comm="node playwright driver")
    # Chromium changed process group, so the descendant walk has to include it.
    write_stat(proc, 102, ppid=101, pgrp=102, comm="chrome (renderer)")
    write_stat(proc, 200, ppid=1, pgrp=200, comm="unrelated")

    assert webview_server.process_group_pids(proc, 100) == {100, 101, 102}
    assert 10 not in webview_server.process_group_pids(proc, 100)
    assert 200 not in webview_server.process_group_pids(proc, 100)


def test_parse_proc_stat_handles_spaces_and_parentheses_in_comm() -> None:
    line = "4242 (chrome (renderer) helper) S 10 4242 4242 0 0 0 0 0 0 0 25 17 0 0 0 0\n"
    stat = webview_server.parse_proc_stat(line)
    assert stat.pid == 4242
    assert stat.ppid == 10
    assert stat.pgrp == 4242
    assert stat.cpu_ticks == 42


def test_group_cpu_seconds_sums_utime_and_stime(tmp_path: Path) -> None:
    proc = tmp_path / "proc"
    proc.mkdir()
    write_stat(proc, 100, ppid=1, pgrp=100, utime=25, stime=17)
    write_stat(proc, 101, ppid=100, pgrp=100, utime=5, stime=3)
    write_stat(proc, 200, ppid=1, pgrp=200, utime=1000, stime=1000)

    assert webview_server.process_group_pids(proc, 100) == {100, 101}
    assert webview_server.group_cpu_seconds(proc, 100, 100) == pytest.approx(0.5)


def test_kill_process_group_signals_only_the_engine_group(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[int, int]] = []

    def fake_killpg(pgid: int, sig: int) -> None:
        calls.append((pgid, sig))

    monkeypatch.setattr(os, "killpg", fake_killpg)
    webview_server.kill_process_group(100)
    assert calls == [(100, signal.SIGKILL)]
    assert os.getpid() not in {pgid for pgid, _ in calls}

    def missing(pgid: int, sig: int) -> None:
        raise ProcessLookupError

    monkeypatch.setattr(os, "killpg", missing)
    webview_server.kill_process_group(100)


def host_parts() -> tuple[str, list[str], Path]:
    """The real host command and cwd: .venv/bin/python oversolved/webview.py."""
    python = ROOT / ".venv" / "bin" / "python"
    return (str(python) if python.exists() else sys.executable), ["oversolved/webview.py"], ROOT


def test_engine_process_entry_returns_exact_tool_list_and_forwards_console_log() -> None:
    async def main() -> None:
        command, args, cwd = host_parts()
        params = StdioServerParameters(
            command=command,
            args=args,
            env={webview_server.ENGINE_FLAG: "1"},
            cwd=cwd,
        )
        async with Client(params) as client:
            listed = await client.list_tools()
            assert {entry.name for entry in listed.tools} == ENGINE_TOOL_NAMES
            result = await client.call_tool("console_log", {"level": "error"})
            assert not result.is_error
            assert result.structured_content == {"result": []}

    asyncio.run(main())


def test_supervisor_process_entry_proxies_tools_restart_and_next_call() -> None:
    async def main() -> None:
        command, args, cwd = host_parts()
        params = StdioServerParameters(command=command, args=args, cwd=cwd)
        async with Client(params) as client:
            listed = await client.list_tools()
            by_name = {entry.name: entry for entry in listed.tools}
            assert set(by_name) == ENGINE_TOOL_NAMES | {"restart_server"}
            assert by_name["restart_server"].input_schema == {"type": "object", "properties": {}}
            assert "level" in by_name["console_log"].input_schema["properties"]

            first = await client.call_tool("console_log", {})
            assert not first.is_error
            assert first.structured_content == {"result": []}

            restart = await client.call_tool("restart_server", {})
            assert not restart.is_error
            restart_text = "\n".join(getattr(block, "text", "") for block in restart.content)
            assert "restarted" in restart_text

            second = await client.call_tool("console_log", {})
            assert not second.is_error
            assert second.structured_content == {"result": []}

    asyncio.run(main())
