"""
ELARION — tiny in-process TTL cache.

Used to avoid repeating the same remote round trips (the DB, Redis and S3 may
live in other regions, where every trip costs hundreds of milliseconds). Per
worker process; entries expire after `ttl` seconds. Not shared across workers,
so a change made on one worker is visible on another within `ttl` seconds.
"""
from __future__ import annotations

import time
from typing import Any, Callable, Hashable


class TTLCache:
    def __init__(self, ttl_seconds: float, max_items: int = 2000) -> None:
        self.ttl = float(ttl_seconds)
        self.max_items = max_items
        self._d: dict[Hashable, tuple[float, Any]] = {}

    def get(self, key: Hashable) -> Any | None:
        if self.ttl <= 0:
            return None
        item = self._d.get(key)
        if item is None:
            return None
        expires, value = item
        if expires <= time.monotonic():
            self._d.pop(key, None)
            return None
        return value

    def set(self, key: Hashable, value: Any) -> None:
        if self.ttl <= 0:
            return
        if len(self._d) >= self.max_items:
            now = time.monotonic()
            for k in [k for k, (exp, _) in self._d.items() if exp <= now]:
                self._d.pop(k, None)
            if len(self._d) >= self.max_items:
                self._d.clear()
        self._d[key] = (time.monotonic() + self.ttl, value)

    def delete(self, key: Hashable) -> None:
        self._d.pop(key, None)

    def delete_where(self, predicate: Callable[[Hashable], bool]) -> None:
        """Remove every entry whose key satisfies `predicate(key)`."""
        for key in [k for k in self._d if predicate(k)]:
            self._d.pop(key, None)

    def clear(self) -> None:
        self._d.clear()
