"""Supervise the webview MCP server's Playwright engine as a child process.

The MCP host owns this process's stdio pipe, so this supervisor stays small and
responsive while the browser and the tools that drive it live in a replaceable
engine process in its own process group. A proxied tool call has a hard
deadline, a CPU watchdog kills a runaway engine group, and `restart_server`
replaces the engine without reconnecting the host. The next tool call after a
timeout, CPU kill, restart or crash starts a fresh engine automatically; a
restart clears the browser, profile, tab, console log, viewport and capture
scale because all of that state lives in the engine process.
"""

from __future__ import annotations

import asyncio
import math
import os
import signal
import sys
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

import anyio
import mcp.types as types
from anyio.abc import Process
from anyio.streams.text import TextReceiveStream
from mcp import Client
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server
from mcp.shared.message import SessionMessage

CALL_TIMEOUT_S = 60.0
ENGINE_START_TIMEOUT_S = 10.0
ENGINE_CLOSE_TIMEOUT_S = 2.0
CPU_LIMIT = 0.9
CPU_WINDOW_S = 20.0
CPU_SAMPLE_INTERVAL_S = 2.0
CLK_TCK = float(os.sysconf("SC_CLK_TCK")) if hasattr(os, "sysconf") else 100.0

ENGINE_FLAG = "OVERSOLVED_WEBVIEW_ENGINE"
WEBVIEW_SCRIPT = Path(__file__).resolve().parent / "webview.py"
PROJECT_ROOT = Path(__file__).resolve().parent.parent

RESTART_TOOL = types.Tool(
    name="restart_server",
    description=(
        "Restart the webview engine process, killing its browser and tab and clearing the profile, "
        "console log, viewport and capture scale. Answers even while another tool call is hung or "
        "the engine is burning CPU; the next tool call starts a fresh engine."
    ),
    input_schema={"type": "object", "properties": {}},
)
RESTART_REPLY = (
    "server restarted; the browser, profile, tab, console log, viewport and capture scale were "
    "cleared; the next tool call starts a fresh engine"
)
RESTART_REASON = "webview server restarted via restart_server; the browser and tab were cleared"
SHUTDOWN_REASON = "webview server is shutting down; the browser and tab were cleared"


def _env_float(name: str, default: float) -> float:
    """A positive numeric override from the environment, ignoring malformed values."""
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    if not math.isfinite(value) or value <= 0:
        return default
    return value


@asynccontextmanager
async def engine_transport(process: Process) -> AsyncIterator[tuple[Any, Any]]:
    """Expose one engine process's stdio pipes as an mcp.Client transport.

    It uses the same newline-delimited JSON-RPC framing as stdio_client, over a
    process the supervisor spawned itself so the engine PID is the process
    group to kill.
    """
    if process.stdin is None or process.stdout is None:
        raise RuntimeError("the engine process must be spawned with stdin and stdout pipes")
    stdin, stdout = process.stdin, process.stdout
    read_writer, read_stream = anyio.create_memory_object_stream[SessionMessage | Exception](0)
    write_stream, write_reader = anyio.create_memory_object_stream[SessionMessage](0)

    async def read_stdout() -> None:
        try:
            async with read_writer:
                buffer = ""
                async for chunk in TextReceiveStream(stdout, encoding="utf-8"):
                    buffer += chunk
                    lines = buffer.split("\n")
                    buffer = lines.pop()
                    for line in lines:
                        if not line.strip():
                            continue
                        try:
                            message = types.jsonrpc_message_adapter.validate_json(line, by_name=False)
                        except ValueError as exc:
                            await read_writer.send(exc)
                        else:
                            await read_writer.send(SessionMessage(message))
        except (anyio.ClosedResourceError, anyio.BrokenResourceError, anyio.EndOfStream, ConnectionError, OSError):
            pass

    async def write_stdin() -> None:
        try:
            async with write_reader:
                async for session_message in write_reader:
                    payload = session_message.message.model_dump_json(by_alias=True, exclude_unset=True)
                    await stdin.send((payload + "\n").encode("utf-8"))
        except (anyio.ClosedResourceError, anyio.BrokenResourceError, ConnectionError, OSError):
            with suppress(anyio.ClosedResourceError, anyio.BrokenResourceError):
                await read_writer.aclose()

    async with anyio.create_task_group() as tg:
        tg.start_soon(read_stdout)
        tg.start_soon(write_stdin)
        try:
            yield read_stream, write_stream
        finally:
            with anyio.CancelScope(shield=True):
                for stream in (write_stream, read_stream, read_writer, write_reader):
                    with suppress(anyio.ClosedResourceError, anyio.BrokenResourceError):
                        await stream.aclose()
            tg.cancel_scope.cancel()


class _ProcessEngine:
    """The real engine, owned by one task so mcp.Client's task groups stay there.

    Entering Client inside an MCP request handler leaves its anyio task group
    as the handler task's current cancel scope, which corrupts the dispatcher's
    own scope when the handler returns. A dedicated owner task opens the
    Client, keeps it open until close, and exits it in that same task.
    """

    def __init__(self, process: Process) -> None:
        self.process = process
        self._pid = process.pid
        self._client: Client | None = None
        self._stop = asyncio.Event()
        self._ready: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        self._owner = asyncio.create_task(self._own())
        self._owner.add_done_callback(_consume_task_result)

    @property
    def pid(self) -> int:
        return self._pid

    async def _own(self) -> None:
        client = Client(engine_transport(self.process), cache=None)
        try:
            await client.__aenter__()
            self._client = client
            if not self._ready.done():
                self._ready.set_result(None)
            await self._stop.wait()
        except BaseException as exc:
            if not self._ready.done():
                if isinstance(exc, asyncio.CancelledError):
                    self._ready.cancel()
                else:
                    self._ready.set_exception(exc)
        finally:
            if self._client is not None:
                with suppress(Exception, asyncio.CancelledError):
                    await self._client.__aexit__(None, None, None)
            self._client = None
            with suppress(Exception, asyncio.CancelledError):
                await self.process.aclose()

    async def wait_ready(self) -> None:
        await self._ready

    async def list_tools(self) -> list[types.Tool]:
        if self._client is None:
            raise RuntimeError("the engine client is not connected")
        result = await self._client.list_tools()
        return list(result.tools)

    async def call_tool(self, name: str, arguments: dict[str, Any] | None) -> types.CallToolResult:
        if self._client is None:
            raise RuntimeError("the engine client is not connected")
        return await self._client.call_tool(name, arguments)

    async def close(self) -> None:
        self._stop.set()
        with suppress(Exception, asyncio.CancelledError):
            await asyncio.shield(self._owner)

    def abort(self) -> None:
        """Stop the owner task without waiting, for a failed or timed-out startup."""
        self._stop.set()
        self._owner.cancel()
        if self._ready.done() and not self._ready.cancelled():
            with suppress(Exception):
                self._ready.exception()

    async def wait(self) -> int:
        return await self.process.wait()


class EngineConnection(Protocol):
    """What the supervisor needs from either the real engine or a test double."""

    @property
    def pid(self) -> int: ...

    async def list_tools(self) -> list[types.Tool]: ...

    async def call_tool(self, name: str, arguments: dict[str, Any] | None) -> types.CallToolResult: ...

    async def close(self) -> None: ...


def engine_command() -> list[str]:
    """The real engine argv: this interpreter on the sibling webview script."""
    return [sys.executable, str(WEBVIEW_SCRIPT)]


async def spawn_engine_process(
    *, kill_group: Callable[[int], None] | None = None
) -> _ProcessEngine:
    """Spawn the engine in its own process group and connect an MCP client to it."""
    killer = kill_group or kill_process_group
    env = {**os.environ, ENGINE_FLAG: "1"}
    process = await anyio.open_process(
        engine_command(),
        cwd=PROJECT_ROOT,
        env=env,
        stderr=None,
        start_new_session=True,
    )
    engine = _ProcessEngine(process)
    try:
        await engine.wait_ready()
    except BaseException:
        # A handshake that was cancelled or failed must not leave the engine or
        # its browser driver running after the reply.
        killer(process.pid)
        engine.abort()
        raise
    return engine


def kill_process_group(pgid: int) -> None:
    """Kill one process group synchronously; callers pass only the engine's own group."""
    try:
        os.killpg(pgid, signal.SIGKILL)
    except ProcessLookupError:
        pass


@dataclass(frozen=True)
class ProcStat:
    """The fields of /proc/<pid>/stat the watchdog and group walk need."""

    pid: int
    ppid: int
    pgrp: int
    cpu_ticks: int


def parse_proc_stat(text: str) -> ProcStat:
    """Read one stat line, using the last `)` so spaces and parentheses in comm work."""
    open_paren = text.find("(")
    close_paren = text.rfind(")")
    if open_paren < 0 or close_paren < open_paren:
        raise ValueError("malformed /proc stat line")
    pid = int(text[:open_paren].strip())
    fields = text[close_paren + 1:].split()
    # fields[0] is state (field 3), so ppid is fields[1], pgrp fields[2],
    # utime fields[11] and stime fields[12] in the full proc_pid_stat order.
    return ProcStat(
        pid=pid,
        ppid=int(fields[1]),
        pgrp=int(fields[2]),
        cpu_ticks=int(fields[11]) + int(fields[12]),
    )


def _read_proc_stats(proc_root: Path) -> dict[int, ProcStat]:
    stats: dict[int, ProcStat] = {}
    if not proc_root.is_dir():
        return stats
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            stat = parse_proc_stat((entry / "stat").read_text())
        except (OSError, ValueError, IndexError):
            continue
        stats[stat.pid] = stat
    return stats


def _group_members(stats: Mapping[int, ProcStat], pgid: int) -> set[int]:
    """PIDs in the engine group plus any descendants that left its group."""
    members = {pid for pid, stat in stats.items() if stat.pgrp == pgid}
    changed = True
    while changed:
        changed = False
        for pid, stat in stats.items():
            if pid not in members and stat.ppid in members:
                members.add(pid)
                changed = True
    return members


def process_group_pids(proc_root: Path, pgid: int) -> set[int]:
    """The engine process, its Playwright driver, Chromium and their descendants."""
    return _group_members(_read_proc_stats(proc_root), pgid)


def group_cpu_seconds(proc_root: Path, pgid: int, clk_tck: float = CLK_TCK) -> float:
    """Total user plus system CPU seconds used by the engine's group and descendants."""
    stats = _read_proc_stats(proc_root)
    members = _group_members(stats, pgid)
    ticks = sum(stats[pid].cpu_ticks for pid in members)
    return ticks / clk_tck


class CpuWatchdog:
    """Track one engine group's CPU use from /proc and name sustained spin."""

    def __init__(
        self,
        *,
        proc_root: Path = Path("/proc"),
        limit: float = CPU_LIMIT,
        window_s: float = CPU_WINDOW_S,
        clock: Callable[[], float] = time.monotonic,
        clk_tck: float = CLK_TCK,
    ) -> None:
        self.proc_root = proc_root
        self.limit = limit
        self.window_s = window_s
        self._clock = clock
        self._clk_tck = clk_tck
        self._last_time: float | None = None
        self._last_cpu: float | None = None
        self._above_since: float | None = None

    def check(self, pgid: int) -> str | None:
        """Sample the group once and return the kill reason when the window elapsed."""
        cpu = group_cpu_seconds(self.proc_root, pgid, self._clk_tck)
        now = self._clock()
        last_time, last_cpu = self._last_time, self._last_cpu
        self._last_time = now
        self._last_cpu = cpu
        if last_time is None or last_cpu is None:
            return None
        # A child exiting drops the running sum; that is not sustained load.
        if cpu < last_cpu:
            self._above_since = None
            return None
        elapsed = now - last_time
        if elapsed <= 0:
            return None
        if (cpu - last_cpu) / elapsed <= self.limit:
            self._above_since = None
            return None
        if self._above_since is None:
            self._above_since = last_time
        if now - self._above_since >= self.window_s:
            return (
                f"CPU watchdog: engine process group {pgid} used more than {self.limit:.0%} "
                f"of one core for {self.window_s:g}s; the browser and tab were cleared"
            )
        return None


@dataclass
class _Engine:
    generation: int
    pid: int
    connection: EngineConnection
    tools: list[types.Tool]
    closed: asyncio.Event = field(default_factory=asyncio.Event)
    reason: str | None = None
    retired: bool = False
    watchdog_task: asyncio.Task[None] | None = None
    monitor_task: asyncio.Task[None] | None = None


@dataclass
class _PendingSpawn:
    """One startup in flight, shared by concurrent callers and cancellable by restart or shutdown."""

    generation: int
    reason: str | None = None
    task: asyncio.Task[tuple[_Engine | None, str | None]] | None = None


def _text_result(text: str) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)])


def _error_result(text: str) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], is_error=True)


def _consume_task_result(task: asyncio.Task[Any]) -> None:
    """Retrieve a background task's exception so its failure never warns at GC."""
    if task.cancelled():
        return
    with suppress(Exception):
        task.exception()


class Supervisor:
    """One engine slot, generation aware, shared by all proxied MCP requests."""

    def __init__(
        self,
        *,
        engine_factory: Callable[[int], Awaitable[EngineConnection]] | None = None,
        kill_group: Callable[[int], None] | None = None,
        proc_root: Path = Path("/proc"),
        clock: Callable[[], float] = time.monotonic,
        call_timeout_s: float | None = None,
        start_timeout_s: float | None = None,
        close_timeout_s: float | None = None,
        cpu_limit: float | None = None,
        cpu_window_s: float | None = None,
        cpu_interval_s: float | None = None,
        clk_tck: float = CLK_TCK,
    ) -> None:
        self._kill_group = kill_group or kill_process_group
        self._engine_factory = engine_factory or self._spawn_process
        self._proc_root = proc_root
        self._clock = clock
        self._call_timeout_s = (
            call_timeout_s
            if call_timeout_s is not None
            else _env_float("OVERSOLVED_WEBVIEW_CALL_TIMEOUT_S", CALL_TIMEOUT_S)
        )
        self._start_timeout_s = (
            start_timeout_s
            if start_timeout_s is not None
            else _env_float("OVERSOLVED_WEBVIEW_START_TIMEOUT_S", ENGINE_START_TIMEOUT_S)
        )
        self._close_timeout_s = close_timeout_s if close_timeout_s is not None else ENGINE_CLOSE_TIMEOUT_S
        self._cpu_limit = (
            cpu_limit if cpu_limit is not None else _env_float("OVERSOLVED_WEBVIEW_CPU_LIMIT", CPU_LIMIT)
        )
        self._cpu_window_s = (
            cpu_window_s if cpu_window_s is not None else _env_float("OVERSOLVED_WEBVIEW_CPU_WINDOW_S", CPU_WINDOW_S)
        )
        self._cpu_interval_s = (
            cpu_interval_s
            if cpu_interval_s is not None
            else _env_float("OVERSOLVED_WEBVIEW_CPU_SAMPLE_S", CPU_SAMPLE_INTERVAL_S)
        )
        self._clk_tck = clk_tck
        self._lock = asyncio.Lock()
        self._engine: _Engine | None = None
        self._generation = 0
        self._pending_spawn: _PendingSpawn | None = None
        self._cached_tools: list[types.Tool] = []
        self._shutdown = False
        self._background: set[asyncio.Task[None]] = set()

    async def _spawn_process(self, generation: int) -> EngineConnection:
        del generation
        return await spawn_engine_process(kill_group=self._kill_group)

    def _cancel_task(self, task: asyncio.Task[Any] | None) -> None:
        if task is None or task is asyncio.current_task():
            return
        task.cancel()

    def _cancel_engine_tasks(self, engine: _Engine) -> None:
        self._cancel_task(engine.watchdog_task)
        self._cancel_task(engine.monitor_task)

    def _schedule_close(self, connection: EngineConnection) -> None:
        task = asyncio.create_task(self._close_connection(connection))
        self._background.add(task)
        task.add_done_callback(self._background.discard)

    async def _close_connection(self, connection: EngineConnection) -> None:
        # The process group is already killed; this only releases the old
        # Client context and its pipes, off the request path and bounded.
        closer = asyncio.create_task(connection.close())
        try:
            done, _ = await asyncio.wait({closer}, timeout=self._close_timeout_s)
            if closer in done:
                _consume_task_result(closer)
            else:
                closer.cancel()
                closer.add_done_callback(_consume_task_result)
        except asyncio.CancelledError:
            closer.cancel()
            closer.add_done_callback(_consume_task_result)
            raise

    def _retire_locked(self, engine: _Engine, reason: str) -> None:
        if engine.retired:
            return
        engine.retired = True
        if engine.reason is None:
            engine.reason = reason
        # SIGKILL the whole engine group synchronously, before any await, so a
        # wedged Playwright call cannot hold up the reply.
        self._kill_group(engine.pid)
        engine.closed.set()
        if self._engine is engine:
            self._engine = None
        self._cancel_engine_tasks(engine)
        self._schedule_close(engine.connection)

    async def _retire(self, engine: _Engine, reason: str) -> None:
        async with self._lock:
            self._retire_locked(engine, reason)

    def _discard_connection(self, connection: EngineConnection, reason: str) -> None:
        del reason
        self._kill_group(connection.pid)
        self._schedule_close(connection)

    def _invalidate_pending_spawn(self, reason: str) -> _PendingSpawn | None:
        pending = self._pending_spawn
        self._pending_spawn = None
        if pending is not None:
            pending.reason = reason
            if pending.task is not None and not pending.task.done():
                pending.task.cancel()
        return pending

    def _start_spawn_locked(self) -> _PendingSpawn:
        self._generation += 1
        pending = _PendingSpawn(generation=self._generation)
        pending.task = asyncio.create_task(self._spawn_engine(pending))
        pending.task.add_done_callback(_consume_task_result)
        self._pending_spawn = pending
        return pending

    async def _spawn_engine(self, pending: _PendingSpawn) -> tuple[_Engine | None, str | None]:
        generation = pending.generation
        connection: EngineConnection | None = None
        try:
            async with asyncio.timeout(self._start_timeout_s):
                connection = await self._engine_factory(generation)
                tools = list(await connection.list_tools())
        except TimeoutError:
            reason = f"the engine did not start within {self._start_timeout_s:g}s"
            if connection is not None:
                self._discard_connection(connection, reason)
            return None, reason
        except asyncio.CancelledError:
            if connection is not None:
                self._discard_connection(connection, pending.reason or "engine startup was cancelled")
            raise
        except Exception as exc:
            reason = f"the engine failed to start: {exc}"
            if connection is not None:
                self._discard_connection(connection, reason)
            return None, reason

        # Install under the short transition lock only after re-checking that a
        # restart or shutdown did not supersede this spawn while it awaited.
        try:
            async with self._lock:
                if self._shutdown:
                    reject_reason: str | None = "the supervisor is shutting down"
                elif self._pending_spawn is not pending:
                    reject_reason = pending.reason or "the engine startup was cancelled"
                else:
                    reject_reason = None
                if reject_reason is not None:
                    if self._pending_spawn is pending:
                        self._pending_spawn = None
                    self._discard_connection(connection, reject_reason)
                    return None, reject_reason
                engine = _Engine(
                    generation=generation, pid=connection.pid, connection=connection, tools=tools,
                )
                self._engine = engine
                self._cached_tools = list(tools)
                self._pending_spawn = None
                self._start_engine_tasks(engine)
                return engine, None
        except asyncio.CancelledError:
            self._discard_connection(connection, pending.reason or "engine startup was cancelled")
            raise

    async def _ensure_engine(self) -> tuple[_Engine | None, str | None]:
        while True:
            async with self._lock:
                if self._shutdown:
                    return None, "the supervisor is shutting down"
                if self._engine is not None and not self._engine.retired:
                    return self._engine, None
                pending = self._pending_spawn
                if pending is None or pending.task is None or pending.task.done():
                    pending = self._start_spawn_locked()
            task = pending.task
            assert task is not None
            try:
                return await asyncio.shield(task)
            except asyncio.CancelledError:
                current = asyncio.current_task()
                if current is not None and current.cancelling():
                    raise
                if self._shutdown:
                    return None, "the supervisor is shutting down"
                return None, pending.reason or "engine startup was cancelled"

    def _start_engine_tasks(self, engine: _Engine) -> None:
        if self._proc_root.is_dir():
            engine.watchdog_task = asyncio.create_task(self._watchdog_loop(engine))
        wait = getattr(engine.connection, "wait", None)
        if callable(wait):
            engine.monitor_task = asyncio.create_task(self._monitor_engine(engine, wait))

    async def _watchdog_loop(self, engine: _Engine) -> None:
        watchdog = CpuWatchdog(
            proc_root=self._proc_root,
            limit=self._cpu_limit,
            window_s=self._cpu_window_s,
            clock=self._clock,
            clk_tck=self._clk_tck,
        )
        try:
            while not engine.retired:
                await asyncio.sleep(self._cpu_interval_s)
                if engine.retired or self._engine is not engine:
                    return
                reason = watchdog.check(engine.pid)
                if reason is not None:
                    await self._retire(engine, reason)
                    return
        except asyncio.CancelledError:
            return

    async def _monitor_engine(self, engine: _Engine, wait: Callable[[], Awaitable[int]]) -> None:
        try:
            code = await wait()
        except asyncio.CancelledError:
            return
        except Exception:
            code = None
        if engine.retired:
            return
        reason = f"the webview engine exited unexpectedly (code {code}); the browser and tab were cleared"
        await self._retire(engine, reason)

    async def list_tools(self) -> list[types.Tool]:
        engine, _ = await self._ensure_engine()
        engine_tools = list(engine.tools) if engine is not None else list(self._cached_tools)
        return [*engine_tools, RESTART_TOOL]

    async def call_tool(self, name: str, arguments: dict[str, Any] | None = None) -> types.CallToolResult:
        if name == RESTART_TOOL.name:
            await self.restart()
            return _text_result(RESTART_REPLY)
        engine, error = await self._ensure_engine()
        if engine is None:
            return _error_result(f"webview tool {name!r} could not run: {error or 'the engine is unavailable'}")
        return await self._call_engine(engine, name, arguments or {})

    async def _call_engine(
        self, engine: _Engine, name: str, arguments: dict[str, Any]
    ) -> types.CallToolResult:
        call_task = asyncio.create_task(engine.connection.call_tool(name, arguments))
        closed_task = asyncio.create_task(engine.closed.wait())
        try:
            done, _ = await asyncio.wait(
                {call_task, closed_task},
                timeout=self._call_timeout_s,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if call_task in done:
                if call_task.cancelled():
                    reason = engine.reason or "the webview engine call was cancelled; the browser and tab were cleared"
                    return _error_result(reason)
                exc = call_task.exception()
                if exc is not None:
                    reason = (
                        f"webview engine failed during tool {name!r}: {exc}; "
                        "the browser and tab were cleared"
                    )
                    await self._retire(engine, reason)
                    return _error_result(engine.reason or reason)
                return call_task.result()
            if closed_task in done:
                reason = engine.reason or "the webview engine stopped; the browser and tab were cleared"
                return _error_result(reason)
            reason = (
                f"webview tool {name!r} timed out after {self._call_timeout_s:g}s; "
                "the engine process group was killed and the browser and tab were cleared"
            )
            await self._retire(engine, reason)
            return _error_result(engine.reason or reason)
        finally:
            # Never await cleanup here: a call coroutine that ignores
            # cancellation must not delay the deadline reply.
            for task in (call_task, closed_task):
                if not task.done():
                    task.cancel()
                task.add_done_callback(_consume_task_result)

    async def restart(self) -> None:
        async with self._lock:
            self._invalidate_pending_spawn(RESTART_REASON)
            engine = self._engine
            if engine is not None:
                self._retire_locked(engine, RESTART_REASON)

    async def shutdown(self) -> None:
        # State changes here are synchronous so shutdown never waits on the
        # transition lock held by an in-progress startup or retirement.
        self._shutdown = True
        pending = self._invalidate_pending_spawn(SHUTDOWN_REASON)
        engine = self._engine
        if engine is not None and not engine.retired:
            self._retire_locked(engine, SHUTDOWN_REASON)
        if pending is not None and pending.task is not None:
            await asyncio.wait({pending.task}, timeout=self._close_timeout_s)
        tasks = list(self._background)
        if tasks:
            await asyncio.wait(tasks, timeout=self._close_timeout_s)
            for task in tasks:
                if not task.done():
                    task.cancel()
        if engine is not None:
            for engine_task in (engine.watchdog_task, engine.monitor_task):
                if engine_task is not None:
                    engine_task.cancel()
                    with suppress(asyncio.CancelledError, Exception):
                        await engine_task


def build_server(supervisor: Supervisor) -> Server[Any]:
    """Build the lowlevel MCP server that exposes the supervisor's handlers."""

    @asynccontextmanager
    async def lifespan(_server: Server[Any]) -> AsyncIterator[dict[str, Any]]:
        try:
            yield {"supervisor": supervisor}
        finally:
            with anyio.CancelScope(shield=True):
                await supervisor.shutdown()

    async def handle_list_tools(ctx: Any, params: Any) -> types.ListToolsResult:
        del ctx, params
        return types.ListToolsResult(tools=await supervisor.list_tools())

    async def handle_call_tool(ctx: Any, params: types.CallToolRequestParams) -> types.CallToolResult:
        del ctx
        return await supervisor.call_tool(params.name, params.arguments)

    return Server(
        "webview",
        version="0.1.0",
        lifespan=lifespan,
        on_list_tools=handle_list_tools,
        on_call_tool=handle_call_tool,
    )


async def _serve_stdio(supervisor: Supervisor) -> None:
    server = build_server(supervisor)
    try:
        async with anyio.create_task_group() as tg:
            async def serve_connection() -> None:
                try:
                    async with stdio_server() as (read_stream, write_stream):
                        await server.run(
                            read_stream,
                            write_stream,
                            server.create_initialization_options(),
                        )
                finally:
                    tg.cancel_scope.cancel()

            async def watch_signals() -> None:
                try:
                    with anyio.open_signal_receiver(signal.SIGTERM, signal.SIGINT) as signals:
                        async for _ in signals:
                            tg.cancel_scope.cancel()
                            return
                except (NotImplementedError, RuntimeError, ValueError):
                    return

            tg.start_soon(serve_connection)
            tg.start_soon(watch_signals)
    finally:
        with anyio.CancelScope(shield=True):
            await supervisor.shutdown()


def main() -> None:
    """Run the supervisor over stdio, the entry point webview.py calls."""
    anyio.run(lambda: _serve_stdio(Supervisor()))


if __name__ == "__main__":
    main()
