"""One Euro Filter: smooths jittery coordinates without adding much lag when moving fast."""
import math


class _LowPass:
    def __init__(self):
        self.y = None

    def __call__(self, x, alpha):
        self.y = x if self.y is None else alpha * x + (1 - alpha) * self.y
        return self.y


class OneEuroFilter:
    def __init__(self, min_cutoff=1.5, beta=0.02, d_cutoff=1.0):
        self.min_cutoff, self.beta, self.d_cutoff = min_cutoff, beta, d_cutoff
        self._x, self._dx = _LowPass(), _LowPass()
        self._prev = None
        self._t_prev = None

    @staticmethod
    def _alpha(cutoff, dt):
        tau = 1.0 / (2 * math.pi * cutoff)
        return 1.0 / (1.0 + tau / dt)

    def reset(self):
        self._x, self._dx = _LowPass(), _LowPass()
        self._prev = self._t_prev = None

    def __call__(self, x, t):
        if self._t_prev is None:
            self._t_prev, self._prev = t, x
            return self._x(x, 1.0)
        dt = max(t - self._t_prev, 1e-4)
        dx = (x - self._prev) / dt
        edx = self._dx(dx, self._alpha(self.d_cutoff, dt))
        cutoff = self.min_cutoff + self.beta * abs(edx)
        out = self._x(x, self._alpha(cutoff, dt))
        self._t_prev, self._prev = t, x
        return out


class PointSmoother:
    """Smooths an (x, y) point using two One Euro filters."""

    def __init__(self, min_cutoff=1.5, beta=0.02):
        self.fx = OneEuroFilter(min_cutoff, beta)
        self.fy = OneEuroFilter(min_cutoff, beta)

    def reset(self):
        self.fx.reset()
        self.fy.reset()

    def __call__(self, x, y, t):
        return self.fx(x, t), self.fy(y, t)
