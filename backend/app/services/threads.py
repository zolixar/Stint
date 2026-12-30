"""Running blocking work from the event loop without leaving it behind at shutdown."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable

from starlette.concurrency import run_in_threadpool

SHUTDOWN_WAIT_S = 10.0


async def run_to_end[**P, T](func: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """Like ``run_in_threadpool``, but cancelling it waits for the thread, which can't be
    stopped. The database would otherwise close under work that is still using it. The wait has
    a limit, so a hanging network request can't keep Stint from quitting."""
    job = asyncio.ensure_future(run_in_threadpool(func, *args, **kwargs))
    try:
        return await asyncio.shield(job)
    except asyncio.CancelledError:
        with contextlib.suppress(asyncio.CancelledError):
            await asyncio.wait({job}, timeout=SHUTDOWN_WAIT_S)
        if job.done() and not job.cancelled():
            with contextlib.suppress(Exception):
                job.exception()
        raise
