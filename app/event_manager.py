"""Lightweight publish-subscribe event bus for decoupled application events."""
from collections import defaultdict
from typing import Any, Callable, Dict, List


class EventManager:
    def __init__(self):
        self._subscribers: Dict[str, List[Callable[[Any], None]]] = defaultdict(list)

    def subscribe(self, event_name: str, callback: Callable[[Any], None]) -> None:
        if callback not in self._subscribers[event_name]:
            self._subscribers[event_name].append(callback)

    def unsubscribe(self, event_name: str, callback: Callable[[Any], None]) -> None:
        if callback in self._subscribers[event_name]:
            self._subscribers[event_name].remove(callback)

    def emit(self, event_name: str, payload: Any = None) -> None:
        for cb in list(self._subscribers.get(event_name, ())):
            cb(payload)
