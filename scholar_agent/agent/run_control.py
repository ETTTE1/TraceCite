import asyncio
import threading
from contextvars import ContextVar


class RunControl:
    def __init__(self) -> None:
        self.ready = asyncio.Event()
        self.threads = threading.Event()
        self.owner = threading.get_ident()
        self.closed = False
        self.resume()

    def pause(self) -> None:
        self.threads.clear()
        self.ready.clear()

    def resume(self) -> None:
        self.threads.set()
        self.ready.set()

    def close(self) -> None:
        self.closed = True
        self.resume()

    def wait_sync(self) -> None:
        self.threads.wait()
        if self.closed:
            raise asyncio.CancelledError

    async def wait(self) -> None:
        while not self.ready.is_set():
            await self.ready.wait()
        if self.closed:
            raise asyncio.CancelledError


current_control: ContextVar[RunControl | None] = ContextVar("current_control", default=None)


async def checkpoint() -> None:
    control = current_control.get()
    if control:
        await control.wait()


def thread_checkpoint() -> None:
    control = current_control.get()
    if control and threading.get_ident() != control.owner:
        control.wait_sync()
