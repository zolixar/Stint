from __future__ import annotations

from collections.abc import Callable, Sequence


def longest_increasing_positions(values: Sequence[int]) -> set[int]:
    """Positions (into ``values``) of one longest strictly increasing subsequence.

    Items outside it are the ones that "moved". O(n^2); n is a handful of bullets.
    """
    n = len(values)
    if n == 0:
        return set()
    length = [1] * n
    prev = [-1] * n
    for i in range(n):
        for j in range(i):
            if values[j] < values[i] and length[j] + 1 > length[i]:
                length[i], prev[i] = length[j] + 1, j
    i = max(range(n), key=length.__getitem__)
    keep: set[int] = set()
    while i != -1:
        keep.add(i)
        i = prev[i]
    return keep


def merge_removed[T](kept: list[T], removed: list[T], master_index: Callable[[T], int]) -> list[T]:
    """Insert removed items back where they sat in the master, after their nearest
    preceding neighbour, so a side-by-side view lines up."""
    out = list(kept)
    for item in sorted(removed, key=master_index):
        pos = 0
        for i, other in enumerate(out):
            if master_index(other) < master_index(item):
                pos = i + 1
        out.insert(pos, item)
    return out
