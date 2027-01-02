"""The notes of payments with no known result, and the count of one UTC day, as files in one folder."""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
from pathlib import Path

WIDTH = 30


class DailyLimit(Exception):
    """The payment does not fit in what is left of the day."""


def _sync_folder(folder: Path) -> None:
    fd = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def note_path(folder: Path, method: str, url: str, body: bytes) -> Path:
    """One request, one name. The same call gives the same name after a restart."""
    request = json.dumps([method, url, hashlib.sha256(body).hexdigest()])
    return folder / f"{hashlib.sha256(request.encode()).hexdigest()}.pending"


def write_note(path: Path, note: dict) -> None:
    """On disk before anything is signed. FileExistsError when another call holds the same request."""
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(note, file)
            file.flush()
            os.fsync(fd)
        _sync_folder(path.parent)
    except BaseException:
        # Nothing is signed without a whole note, so this one would only block the next call.
        path.unlink(missing_ok=True)
        raise


def remove_note(path: Path) -> None:
    path.unlink(missing_ok=True)
    _sync_folder(path.parent)


def add_units(path: Path, units: int, limit: int | None) -> None:
    """Add to the count of one day under a lock that other processes on this machine see too.

    The count has a fixed width, so a write never leaves a shorter number behind.
    """
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        raw = os.read(fd, WIDTH + 1)
        if raw and not re.fullmatch(rb"[0-9]{%d}" % WIDTH, raw):
            raise ValueError(f"The count in {path} cannot be read.")
        before = int(raw or 0)
        total = max(before + units, 0)
        if total >= 10**WIDTH:
            raise ValueError(f"The count in {path} would pass {WIDTH} digits.")
        if limit is not None and total > limit:
            raise DailyLimit(f"{units} units do not fit in daily_units. {before} of {limit} are used today (UTC).")
        os.pwrite(fd, b"%0*d" % (WIDTH, total), 0)
        try:
            os.fsync(fd)
        except OSError:
            # The caller reads this error as not counted.
            os.pwrite(fd, b"%0*d" % (WIDTH, before), 0)
            raise
    finally:
        os.close(fd)
