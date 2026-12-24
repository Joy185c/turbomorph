"""Undo/redo stroke history container."""
from typing import List, Tuple

Stroke = List[Tuple[float, float]]


class DrawingHistory:
    def __init__(self):
        self.strokes: List[Stroke] = []
        self._undone: List[Stroke] = []

    def push(self, stroke: Stroke) -> None:
        if len(stroke) >= 2:
            self.strokes.append(list(stroke))
            self._undone.clear()

    def undo(self) -> bool:
        if self.strokes:
            self._undone.append(self.strokes.pop())
            return True
        return False

    def redo(self) -> bool:
        if self._undone:
            self.strokes.append(self._undone.pop())
            return True
        return False

    def clear(self) -> None:
        self.strokes.clear()
        self._undone.clear()
