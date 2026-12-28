"""Atomic file-writing helpers.

Temporary files are always created inside the destination directory so ``os.replace`` stays
on the same filesystem and replaces the target in one atomic rename.
"""

from __future__ import annotations

import os
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import IO


@contextmanager
def _replacing(dest: Path, mode: int | None = None) -> Iterator[IO[bytes]]:
    """A temporary file that becomes ``dest`` if the block succeeds and vanishes if not."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{dest.name}.", suffix=".tmp", dir=dest.parent)
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            if mode is not None and hasattr(os, "fchmod"):  # Windows has none
                os.fchmod(fh.fileno(), mode)
            yield fh
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, dest)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def atomic_write_bytes(dest: Path, data: bytes, *, mode: int | None = None) -> None:
    with _replacing(dest, mode) as fh:
        fh.write(data)


def atomic_write_text(dest: Path, text: str, *, mode: int | None = None) -> None:
    atomic_write_bytes(dest, text.encode("utf-8"), mode=mode)


def atomic_move_file(src: Path, dest: Path) -> None:
    """Move across filesystems: copy beside ``dest``, swap it in, then remove ``src``."""
    with _replacing(dest) as out, src.open("rb") as fh:
        shutil.copyfileobj(fh, out, length=1 << 16)
    src.unlink(missing_ok=True)
