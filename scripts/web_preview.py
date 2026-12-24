"""Ultra-Smooth Fullscreen Mobile & Desktop AR Video-Game Server for TURBO.

Serves:
  - HTTP  on 0.0.0.0:8000  (PC: http://127.0.0.1:8000, Mobile auto-redirects to HTTPS :8443)
  - HTTPS on 0.0.0.0:8443  (Mobile AR Camera Game: https://<PC-IP>:8443)

Features:
  - TCP_NODELAY low-latency streaming & input sockets (zero Nagle buffering lag).
  - Auto-opening fullscreen phone camera + zero-lag touch & air-finger drawing.
  - Circle -> Auto-Wheel snapping, 2 Wheels + Body -> 3D Monster Truck.
  - Live 3D AR Driving Road + automatic Green Detour Road & spoken/visual obstacle advice.
  - Full on-screen driving cockpit: Speed -/+, Cruise, Steer Left/Right, Reverse, Brake, Drive, Boost, & Hand RC.
"""
import json
import logging
import queue
import socket
import ssl
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import config

HOST = "0.0.0.0"
HTTP_PORT = 8000
HTTPS_PORT = 8443
BUF_W, BUF_H = 1280, 1280
CERT_FILE = config.LOG_DIR / "preview_cert.pem"
KEY_FILE = config.LOG_DIR / "preview_key.pem"


def detect_lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


class NoDelayHTTPServer(ThreadingHTTPServer):
    """Disables Nagle's algorithm (TCP_NODELAY) on every client socket for <5ms control & video latency."""

    daemon_threads = True

    def get_request(self):
        conn, addr = super().get_request()
        try:
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except Exception:
            pass
        return conn, addr


class MobileCamera:
    """Receives live JPEG frames posted from a mobile browser's rear or front camera."""

    def __init__(self, width: int = 640, height: int = 360):
        self.width = width
        self.height = height
        self.error = ""
        self.running = False
        self.mirror = False
        self.measured_fps = 0.0
        self._lock = threading.Lock()
        self._frame = self._waiting_frame(width, height)
        self._frame_id = 1
        self._count = 0
        self._t0 = time.time()
        self.size_changed = False

    @staticmethod
    def _waiting_frame(w: int, h: int) -> np.ndarray:
        img = np.full((h, w, 3), 18, dtype=np.uint8)
        msg = "Opening AR Camera..."
        (tw, _), _ = cv2.getTextSize(msg, cv2.FONT_HERSHEY_SIMPLEX, 0.7, 2)
        cv2.putText(img, msg, (max(16, (w - tw) // 2), h // 2),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.7, (190, 196, 202), 2, cv2.LINE_AA)
        return img

    def start(self) -> bool:
        with self._lock:
            self.running = True
            self.error = ""
            self._frame = self._waiting_frame(self.width, self.height)
            self._frame_id += 1
        return True

    def push_jpeg(self, raw_bytes: bytes) -> None:
        arr = np.frombuffer(raw_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            return
        if self.mirror:
            img = cv2.flip(img, 1)
        h, w = img.shape[:2]
        with self._lock:
            if (w, h) != (self.width, self.height):
                self.width, self.height = w, h
                self.size_changed = True
            self._frame = img
            self._frame_id += 1
            self._count += 1
            dt = time.time() - self._t0
            if dt >= 1.0:
                self.measured_fps = self._count / dt
                self._count = 0
                self._t0 = time.time()

    def read(self):
        with self._lock:
            return self._frame_id, self._frame

    def stop(self) -> None:
        self.running = False


MOBILE_CAM = MobileCamera()


HTML_PAGE = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
  <title>TURBO AR</title>
  <style>
    :root {
      --bg: #0e1013;
      --hud: rgba(20, 23, 27, 0.84);
      --hud-solid: #14171b;
      --surface: #1c2025;
      --surface-active: #282e36;
      --hairline: rgba(255, 255, 255, 0.08);
      --text: #e8eaed;
      --text-2: #9aa0a6;
      --muted: #6b7178;
      --accent: #00a8ff;
      --accent-ink: #060e14;
      --ok: #5cc88c;
      --warn: #e8b24c;
      --err: #ec6460;
      --safe-t: env(safe-area-inset-top, 0px);
      --safe-b: env(safe-area-inset-bottom, 0px);
      --safe-l: env(safe-area-inset-left, 0px);
      --safe-r: env(safe-area-inset-right, 0px);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
    html, body {
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--bg);
      color: var(--text);
      font-family: Inter, "Segoe UI", system-ui, -apple-system, sans-serif;
      user-select: none;
      touch-action: none;
    }

    #stage {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100dvh;
      background: var(--bg);
    }
    #stream {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    body.fit-contain #stream { object-fit: contain; }

    #touchCanvas {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100dvh;
      z-index: 10;
      touch-action: none;
    }

    #localPreview {
      position: fixed;
      right: calc(12px + var(--safe-r));
      top: calc(64px + var(--safe-t));
      width: 60px;
      border-radius: 8px;
      border: 1px solid var(--hairline);
      background: #000;
      display: none;
      pointer-events: none;
      z-index: 15;
    }

    /* ---- First-Time Mobile Camera Gate ---- */
    #startGate {
      position: fixed;
      inset: 0;
      background: rgba(14, 16, 19, 0.92);
      z-index: 40;
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
      text-align: center;
    }
    #startGate.show { display: flex; }
    .gate-card {
      max-width: 340px;
      background: var(--hud-solid);
      border: 1px solid var(--hairline);
      border-radius: 16px;
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      align-items: center;
    }
    .gate-title { font-size: 20px; font-weight: 700; }
    .gate-sub { font-size: 14px; color: var(--text-2); line-height: 1.5; }

    /* ---- Top Compact Game HUD ---- */
    .top-hud {
      position: fixed;
      top: calc(12px + var(--safe-t));
      left: calc(12px + var(--safe-l));
      right: calc(12px + var(--safe-r));
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      z-index: 20;
      pointer-events: none;
    }
    .hud-group {
      display: flex;
      align-items: center;
      gap: 8px;
      pointer-events: auto;
    }
    .status-chip {
      height: 44px;
      padding: 0 12px;
      border-radius: 12px;
      background: var(--hud);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      border: 1px solid var(--hairline);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .brand-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); flex-shrink: 0; }
    .brand-dot.warn { background: var(--warn); }
    .brand-dot.err { background: var(--err); }
    .brand-name { font-size: 13px; font-weight: 700; letter-spacing: 0.04em; }
    .divider { width: 1px; height: 16px; background: var(--hairline); flex-shrink: 0; }
    #speedBox { font-size: 13px; font-weight: 700; color: var(--text); font-variant-numeric: tabular-nums; }

    button, a.btn-link {
      min-width: 44px;
      min-height: 44px;
      padding: 0 12px;
      border-radius: 12px;
      border: 1px solid var(--hairline);
      background: var(--hud);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      color: var(--text);
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      cursor: pointer;
      text-decoration: none;
      touch-action: manipulation;
      transition: background 150ms ease-out, border-color 150ms ease-out;
    }
    button:active { background: var(--surface-active); }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    button.icon-only { width: 44px; padding: 0; }
    button.primary, a.btn-link.primary {
      background: var(--accent);
      color: var(--accent-ink);
      border-color: var(--accent);
    }
    button.toggled { border-color: var(--accent); color: var(--accent); }
    button.brake-btn { border-color: rgba(236, 100, 96, 0.45); color: #f5b3b1; }
    svg.ic {
      width: 18px;
      height: 18px;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.9;
      stroke-linecap: round;
      stroke-linejoin: round;
      flex-shrink: 0;
    }

    /* ---- Smart Coach & Obstacle Detour Advisor Card ---- */
    #advisorWrap {
      position: fixed;
      top: calc(64px + var(--safe-t));
      left: 12px;
      right: 12px;
      display: flex;
      justify-content: center;
      z-index: 21;
      pointer-events: none;
    }
    #coachBar {
      max-width: 560px;
      padding: 10px 16px;
      border-radius: 12px;
      background: var(--hud);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      border: 1px solid var(--hairline);
      font-size: 13px;
      font-weight: 500;
      line-height: 1.45;
      color: var(--text);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 10px;
      text-align: center;
      pointer-events: auto;
    }
    #coachBar.warn {
      border-color: var(--warn);
      color: var(--warn);
      background: rgba(20, 23, 27, 0.93);
    }
    #btnSmartEvade {
      display: none;
      min-height: 36px;
      padding: 0 12px;
      border-radius: 8px;
      background: var(--ok);
      color: #07140d;
      border-color: var(--ok);
      font-weight: 700;
    }
    #btnSmartEvade.show { display: inline-flex; }

    /* ---- Bottom Drawing HUD ---- */
    #drawDock {
      position: fixed;
      bottom: calc(16px + var(--safe-b));
      left: calc(12px + var(--safe-l));
      right: calc(12px + var(--safe-r));
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      z-index: 20;
      pointer-events: none;
    }
    #drawDock.hidden { display: none; }
    .steps-row {
      display: flex;
      gap: 8px;
      padding: 6px 12px;
      border-radius: 12px;
      background: var(--hud);
      border: 1px solid var(--hairline);
      font-size: 12px;
      color: var(--muted);
    }
    .step-pill.done { color: var(--ok); font-weight: 600; }
    .step-pill.now { color: var(--text); font-weight: 600; }
    .dock-btns { display: flex; gap: 8px; pointer-events: auto; }

    /* ---- Full Video-Game Driving Cockpit ---- */
    #rcHud {
      position: fixed;
      bottom: calc(12px + var(--safe-b));
      left: calc(12px + var(--safe-l));
      right: calc(12px + var(--safe-r));
      display: none;
      flex-direction: column;
      gap: 8px;
      z-index: 20;
      pointer-events: none;
    }
    #rcHud.active { display: flex; }

    /* Top utility strip inside cockpit: Speed - / Gear / Speed + | Cruise | Road | Hand RC | + New */
    .cockpit-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 8px;
      pointer-events: auto;
    }
    .gear-box {
      display: inline-flex;
      align-items: center;
      background: var(--hud);
      border: 1px solid var(--hairline);
      border-radius: 12px;
      overflow: hidden;
      height: 44px;
    }
    .gear-box button {
      border: none;
      border-radius: 0;
      background: transparent;
      min-width: 44px;
      min-height: 44px;
      font-size: 16px;
      font-weight: 700;
    }
    #gearLabel {
      padding: 0 10px;
      font-size: 12px;
      font-weight: 700;
      color: var(--text);
      white-space: nowrap;
      border-left: 1px solid var(--hairline);
      border-right: 1px solid var(--hairline);
    }

    /* Main Left Steering + Right Pedals row */
    .cockpit-main {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
    }
    .rc-cluster {
      display: flex;
      align-items: center;
      gap: 8px;
      pointer-events: auto;
    }
    .rc-steer {
      width: 60px;
      height: 56px;
      border-radius: 12px;
    }
    .rc-pedal {
      min-width: 58px;
      height: 56px;
      padding: 0 12px;
      border-radius: 12px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.02em;
      flex-direction: column;
      gap: 2px;
    }
    .rc-pedal.drive-main {
      min-width: 72px;
      height: 64px;
      font-size: 13px;
    }
    .rc-steer.held, .rc-pedal.held {
      background: var(--accent);
      color: var(--accent-ink);
      border-color: var(--accent);
    }
    .pedal-sub { font-size: 10px; font-weight: 500; opacity: 0.85; }

    /* ---- Slide-Up Settings Sheet ---- */
    #sheetBackdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.45);
      z-index: 30;
      display: none;
    }
    #sheetBackdrop.open { display: block; }
    #sheet {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      max-height: 82dvh;
      overflow-y: auto;
      background: var(--hud-solid);
      border-top: 1px solid var(--hairline);
      border-radius: 16px 16px 0 0;
      padding: 20px 20px calc(24px + var(--safe-b));
      z-index: 31;
      transform: translateY(105%);
      transition: transform 200ms ease-out;
      display: flex;
      flex-direction: column;
      gap: 16px;
      touch-action: pan-y;
    }
    #sheet.open { transform: translateY(0); }
    @media (min-width: 768px) {
      #sheet {
        left: auto;
        right: 16px;
        bottom: 16px;
        width: 380px;
        border: 1px solid var(--hairline);
        border-radius: 16px;
      }
    }
    .sheet-head { display: flex; align-items: center; justify-content: space-between; }
    .sheet-title { font-size: 16px; font-weight: 600; }
    .sec-label { font-size: 12px; font-weight: 600; color: var(--text-2); margin-bottom: 8px; }
    .seg-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .seg-row-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
    .toggle-list { display: flex; flex-direction: column; gap: 8px; }
    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px;
      border-radius: 12px;
      background: var(--surface);
      border: 1px solid var(--hairline);
      font-size: 13px;
    }
    .toggle-sub { font-size: 11px; color: var(--text-2); margin-top: 4px; }
    .telemetry-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
    .stat-card { padding: 12px; border-radius: 8px; background: var(--surface); border: 1px solid var(--hairline); }
    .stat-k { font-size: 11px; color: var(--muted); }
    .stat-v { font-size: 13px; font-weight: 600; margin-top: 4px; }
    canvas.hidden { display: none; }
  </style>
</head>
<body>
  <div id="stage">
    <img id="stream" src="/stream.mjpg" alt="TURBO live AR camera">
  </div>
  <canvas id="touchCanvas"></canvas>
  <video id="localPreview" autoplay playsinline muted></video>

  <!-- First-Time Mobile Camera Permission Gate -->
  <div id="startGate">
    <div class="gate-card">
      <div class="gate-title">TURBO AR</div>
      <div class="gate-sub">Open your real camera, draw 2 circles for wheels + a car body on any table, and drive your 3D Monster Truck.</div>
      <button id="btnGateStart" class="primary" type="button" style="width:100%;min-height:48px;font-size:15px">
        Launch AR Camera
      </button>
    </div>
  </div>

  <!-- Top Game HUD -->
  <div class="top-hud">
    <div class="hud-group">
      <div class="status-chip">
        <span id="statusDot" class="brand-dot"></span>
        <span class="brand-name">TURBO</span>
        <span class="divider"></span>
        <span id="speedBox">0 KM/H</span>
      </div>
    </div>

    <div class="hud-group">
      <button id="btnPaint" type="button">Paint: Yellow</button>
      <button id="btnQuickCam" class="icon-only" type="button" title="Switch Camera">
        <svg class="ic" viewBox="0 0 24 24"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>
      </button>
      <button id="btnMenu" class="icon-only" type="button" title="Settings">
        <svg class="ic" viewBox="0 0 24 24"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>
      </button>
    </div>
  </div>

  <!-- Smart Obstacle Detour Advisor & Step Coach -->
  <div id="advisorWrap">
    <div id="coachBar">
      <span id="coachText">Draw a circle on the table to create Wheel 1</span>
      <button id="btnSmartEvade" type="button" data-action="smart_evade">Auto Bypass</button>
    </div>
  </div>

  <!-- Bottom Drawing Mode HUD -->
  <div id="drawDock">
    <div class="steps-row">
      <span id="sp1" class="step-pill now">1. Wheel 1</span>
      <span>·</span>
      <span id="sp2" class="step-pill">2. Wheel 2</span>
      <span>·</span>
      <span id="sp3" class="step-pill">3. Car Body</span>
    </div>
    <div class="dock-btns">
      <button type="button" data-action="undo">
        <svg class="ic" viewBox="0 0 24 24"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>
        <span>Undo</span>
      </button>
      <button type="button" data-action="clear">
        <svg class="ic" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
        <span>Clear</span>
      </button>
      <button class="primary" type="button" data-action="spawn">Instant Truck</button>
    </div>
  </div>

  <!-- Full On-Screen Video-Game Driving Cockpit -->
  <div id="rcHud">
    <div class="cockpit-top">
      <div class="gear-box">
        <button type="button" data-action="speed_down" aria-label="Decrease Speed">-</button>
        <span id="gearLabel">SPEED 2/4</span>
        <button type="button" data-action="speed_up" aria-label="Increase Speed">+</button>
      </div>
      <button id="btnCruise" type="button" data-action="cruise_toggle">AUTO DRIVE</button>
      <button id="btnRoadQuick" class="toggled" type="button" data-action="road_toggle">ROAD</button>
      <button id="btnGestureQuick" class="toggled" type="button" data-action="gesture_rc">HAND RC</button>
      <button type="button" data-action="reset">+ NEW</button>
    </div>

    <div class="cockpit-main">
      <!-- Left Steering Pads -->
      <div class="rc-cluster">
        <button class="rc-steer" type="button" data-drive="arrow_left" aria-label="Steer Left">
          <svg class="ic" viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <button class="rc-steer" type="button" data-drive="arrow_right" aria-label="Steer Right">
          <svg class="ic" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>

      <!-- Right Dedicated Pedals: Reverse, Brake, Drive, Boost -->
      <div class="rc-cluster">
        <button class="rc-pedal" type="button" data-drive="reverse">
          <span>REV</span>
          <span class="pedal-sub">Back</span>
        </button>
        <button class="rc-pedal brake-btn" type="button" data-drive="brake">
          <span>BRAKE</span>
          <span class="pedal-sub">Stop</span>
        </button>
        <button class="rc-pedal primary drive-main" type="button" data-drive="arrow_up">
          <span>DRIVE</span>
          <span class="pedal-sub">Gas</span>
        </button>
        <button class="rc-pedal" type="button" data-drive="boost">
          <span>BOOST</span>
          <span class="pedal-sub">Turbo</span>
        </button>
      </div>
    </div>
  </div>

  <!-- Slide-Up Settings Sheet -->
  <div id="sheetBackdrop"></div>
  <div id="sheet" role="dialog" aria-label="Settings">
    <div class="sheet-head">
      <span class="sheet-title">Game & AR Settings</span>
      <button id="btnCloseSheet" class="icon-only" type="button">
        <svg class="ic" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>

    <div>
      <div class="sec-label">Camera Source</div>
      <div class="seg-row">
        <button id="btnBackCam" class="primary" type="button">Phone Back</button>
        <button id="btnFrontCam" type="button">Phone Front</button>
        <button id="btnPcCam" type="button">PC Webcam</button>
      </div>
    </div>

    <div>
      <div class="sec-label">Screen Fit</div>
      <div class="seg-row-2">
        <button id="btnFillMode" class="primary" type="button">Fullscreen Fill</button>
        <button id="btnFitMode" type="button">Uncropped Fit</button>
      </div>
    </div>

    <div>
      <div class="sec-label">Smart Driving Assists</div>
      <div class="toggle-list">
        <div class="toggle-row">
          <div>
            <div>Auto AR Road & Detour Guide</div>
            <div class="toggle-sub">Shows live driving road and green bypass lane on obstacles</div>
          </div>
          <button id="togRoad" class="toggled" type="button" data-action="road_toggle">On</button>
        </div>
        <div class="toggle-row">
          <div>
            <div>Obstacle Auto-Brake & Voice Alert</div>
            <div class="toggle-sub">Brakes before real objects and suggests clearer side</div>
          </div>
          <button id="togObstacle" class="toggled" type="button" data-action="obstacle_toggle">On</button>
        </div>
        <div class="toggle-row">
          <div>
            <div>Voice Guidance</div>
            <div class="toggle-sub">Speaks obstacle & detour suggestions aloud</div>
          </div>
          <button id="togVoice" class="toggled" type="button">On</button>
        </div>
        <div class="toggle-row">
          <div>
            <div>Hand Gesture Remote Control</div>
            <div class="toggle-sub">Open Hand = Drive & Steer, Fist = Stop, 2-Finger = Reverse</div>
          </div>
          <button id="togGesture" class="toggled" type="button" data-action="gesture_rc">On</button>
        </div>
      </div>
    </div>

    <div>
      <div class="sec-label">Tabletop Calibration (Optional)</div>
      <div class="seg-row-2">
        <button type="button" data-action="calib_marker">ArUco Marker</button>
        <button type="button" data-action="calib_points">4-Point Tap</button>
      </div>
    </div>

    <div>
      <div class="sec-label">Telemetry</div>
      <div class="telemetry-grid">
        <div class="stat-card"><div class="stat-k">Camera</div><div class="stat-v" id="stCam">-</div></div>
        <div class="stat-card"><div class="stat-k">Frame Rate</div><div class="stat-v" id="stFps">-</div></div>
        <div class="stat-card"><div class="stat-k">AR Surface</div><div class="stat-v" id="stAr">-</div></div>
        <div class="stat-card"><div class="stat-k">Obstacle Radar</div><div class="stat-v" id="stObs">-</div></div>
      </div>
    </div>
  </div>

  <canvas id="camCanvas" class="hidden"></canvas>

  <script>
    const img = document.getElementById("stream");
    const touchCanvas = document.getElementById("touchCanvas");
    const tctx = touchCanvas.getContext("2d");
    const startGate = document.getElementById("startGate");
    const coachBar = document.getElementById("coachBar");
    const coachText = document.getElementById("coachText");
    const btnSmartEvade = document.getElementById("btnSmartEvade");
    const speedBox = document.getElementById("speedBox");
    const statusDot = document.getElementById("statusDot");
    const drawDock = document.getElementById("drawDock");
    const rcHud = document.getElementById("rcHud");
    const sheet = document.getElementById("sheet");
    const sheetBackdrop = document.getElementById("sheetBackdrop");
    const video = document.getElementById("localPreview");
    const camCanvas = document.getElementById("camCanvas");
    const cctx = camCanvas.getContext("2d");

    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    const isSecure = window.isSecureContext || location.protocol === "https:" || location.hostname === "127.0.0.1" || location.hostname === "localhost";
    const httpsTarget = "https://" + location.hostname + ":__HTTPS_PORT__/";

    if (isMobile && !isSecure) {
      window.location.replace(httpsTarget);
    }

    let currentCamSource = "pc";
    let voiceEnabled = true;
    let wasObstacleBlocked = false;
    let lastSpokenAt = 0;
    let lastTel = { truck_active: false, calibrating_points: -1, wheels_count: 0 };

    function speakAdvice(side) {
      if (!voiceEnabled || !("speechSynthesis" in window)) return;
      const now = Date.now();
      if (now - lastSpokenAt < 5000) return;
      lastSpokenAt = now;
      try {
        window.speechSynthesis.cancel();
        const msg = new SpeechSynthesisUtterance(
          "Obstacle ahead! Reverse slightly and take the green road on the " + side + "."
        );
        msg.rate = 1.05;
        window.speechSynthesis.speak(msg);
      } catch (_e) {}
    }

    document.getElementById("togVoice").addEventListener("click", (ev) => {
      voiceEnabled = !voiceEnabled;
      ev.currentTarget.classList.toggle("toggled", voiceEnabled);
      ev.currentTarget.textContent = voiceEnabled ? "On" : "Off";
    });

    function resizeTouchCanvas() {
      touchCanvas.width = window.innerWidth;
      touchCanvas.height = window.innerHeight;
    }
    window.addEventListener("resize", resizeTouchCanvas);
    resizeTouchCanvas();

    function sendInput(payload) {
      fetch("/input", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).catch(() => {});
    }

    function toCameraFraction(clientX, clientY) {
      const r = img.getBoundingClientRect();
      const nw = img.naturalWidth || 640;
      const nh = img.naturalHeight || 360;
      const contain = document.body.classList.contains("fit-contain");
      const scale = contain ? Math.min(r.width / nw, r.height / nh) : Math.max(r.width / nw, r.height / nh);
      const dw = nw * scale, dh = nh * scale;
      const ox = (r.width - dw) / 2, oy = (r.height - dh) / 2;
      const fx = (clientX - r.left - ox) / Math.max(dw, 1);
      const fy = (clientY - r.top - oy) / Math.max(dh, 1);
      return { fx: Math.max(0, Math.min(1, fx)), fy: Math.max(0, Math.min(1, fy)) };
    }

    // ---- Zero-Lag Touchscreen Drawing + 4-Point Calibration ----
    let drawingTouch = false;
    let localPts = [];
    let lastTouchSend = 0;

    function drawLocalInk() {
      tctx.clearRect(0, 0, touchCanvas.width, touchCanvas.height);
      if (localPts.length < 2) return;
      tctx.lineCap = "round";
      tctx.lineJoin = "round";
      tctx.strokeStyle = "rgba(245, 248, 252, 0.72)";
      tctx.lineWidth = 8;
      tctx.beginPath();
      localPts.forEach((p, i) => { if (i === 0) tctx.moveTo(p.x, p.y); else tctx.lineTo(p.x, p.y); });
      tctx.stroke();

      tctx.strokeStyle = "#181a1e";
      tctx.lineWidth = 5;
      tctx.beginPath();
      localPts.forEach((p, i) => { if (i === 0) tctx.moveTo(p.x, p.y); else tctx.lineTo(p.x, p.y); });
      tctx.stroke();

      const tip = localPts[localPts.length - 1];
      const grad = tctx.createRadialGradient(tip.x, tip.y, 2, tip.x, tip.y, 18);
      grad.addColorStop(0, "rgba(255, 248, 220, 1)");
      grad.addColorStop(0.45, "rgba(255, 190, 50, 0.85)");
      grad.addColorStop(1, "rgba(255, 180, 40, 0)");
      tctx.fillStyle = grad;
      tctx.beginPath();
      tctx.arc(tip.x, tip.y, 18, 0, Math.PI * 2);
      tctx.fill();
    }

    touchCanvas.addEventListener("pointerdown", (ev) => {
      if (lastTel.calibrating_points >= 0) {
        const { fx, fy } = toCameraFraction(ev.clientX, ev.clientY);
        sendInput({ type: "calib_click", fx, fy });
        return;
      }
      if (lastTel.truck_active) return;
      touchCanvas.setPointerCapture(ev.pointerId);
      drawingTouch = true;
      localPts = [{ x: ev.clientX, y: ev.clientY }];
      drawLocalInk();
      const { fx, fy } = toCameraFraction(ev.clientX, ev.clientY);
      sendInput({ type: "touch_draw", phase: "start", fx, fy });
    });

    touchCanvas.addEventListener("pointermove", (ev) => {
      if (!drawingTouch) return;
      localPts.push({ x: ev.clientX, y: ev.clientY });
      drawLocalInk();
      const now = performance.now();
      if (now - lastTouchSend < 18) return;
      lastTouchSend = now;
      const { fx, fy } = toCameraFraction(ev.clientX, ev.clientY);
      sendInput({ type: "touch_draw", phase: "move", fx, fy });
    });

    function finishPointer(ev) {
      if (!drawingTouch) return;
      drawingTouch = false;
      const { fx, fy } = toCameraFraction(ev.clientX, ev.clientY);
      sendInput({ type: "touch_draw", phase: "move", fx, fy });
      sendInput({ type: "touch_draw", phase: "end" });
      setTimeout(() => { localPts = []; tctx.clearRect(0, 0, touchCanvas.width, touchCanvas.height); }, 110);
    }
    touchCanvas.addEventListener("pointerup", finishPointer);
    touchCanvas.addEventListener("pointercancel", finishPointer);

    // ---- Sheet & Display Fit ----
    function setSheet(open) {
      sheet.classList.toggle("open", open);
      sheetBackdrop.classList.toggle("open", open);
    }
    document.getElementById("btnMenu").addEventListener("click", () => setSheet(!sheet.classList.contains("open")));
    document.getElementById("btnCloseSheet").addEventListener("click", () => setSheet(false));
    sheetBackdrop.addEventListener("click", () => setSheet(false));

    document.getElementById("btnFillMode").addEventListener("click", () => {
      document.body.classList.remove("fit-contain");
      document.getElementById("btnFillMode").classList.add("primary");
      document.getElementById("btnFitMode").classList.remove("primary");
    });
    document.getElementById("btnFitMode").addEventListener("click", () => {
      document.body.classList.add("fit-contain");
      document.getElementById("btnFitMode").classList.add("primary");
      document.getElementById("btnFillMode").classList.remove("primary");
    });

    document.getElementById("btnPaint").addEventListener("click", () => {
      sendInput({ type: "action", action: "paint" });
    });

    document.querySelectorAll("[data-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.action;
        sendInput({ type: "action", action: act });
        if (act === "calib_points" || act === "calib_marker") setSheet(false);
      });
    });

    // ---- Responsive Multi-Touch Pedals & Steering ----
    document.querySelectorAll("[data-drive]").forEach((btn) => {
      const key = btn.dataset.drive;
      const press = (e) => {
        e.preventDefault();
        btn.classList.add("held");
        sendInput({ type: "key", key, down: true });
      };
      const release = (e) => {
        e.preventDefault();
        if (!btn.classList.contains("held")) return;
        btn.classList.remove("held");
        sendInput({ type: "key", key, down: false });
      };
      btn.addEventListener("mousedown", press);
      btn.addEventListener("mouseup", release);
      btn.addEventListener("mouseleave", release);
      btn.addEventListener("touchstart", press, { passive: false });
      btn.addEventListener("touchend", release, { passive: false });
      btn.addEventListener("touchcancel", release, { passive: false });
    });

    // ---- Fast Low-Latency Phone Camera Streaming (640px, 2-slot pipelined) ----
    let phoneStream = null;
    let sendTimer = null;
    let inFlight = 0;

    function stopLocalStream() {
      if (sendTimer) { clearInterval(sendTimer); sendTimer = null; }
      if (phoneStream) {
        phoneStream.getTracks().forEach((t) => t.stop());
        phoneStream = null;
      }
      video.style.display = "none";
    }

    function updateCamButtons(mode) {
      currentCamSource = mode;
      document.getElementById("btnBackCam").classList.toggle("primary", mode === "back");
      document.getElementById("btnFrontCam").classList.toggle("primary", mode === "front");
      document.getElementById("btnPcCam").classList.toggle("primary", mode === "pc");
    }

    async function startPhoneCamera(facing, silent = false) {
      if (!isSecure || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (!silent) window.location.href = httpsTarget;
        return false;
      }
      stopLocalStream();
      try {
        try {
          phoneStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { exact: facing }, width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 30 } },
            audio: false
          });
        } catch (_e1) {
          try {
            phoneStream = await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 30 } },
              audio: false
            });
          } catch (_e2) {
            phoneStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          }
        }
        video.srcObject = phoneStream;
        video.style.display = "block";
        await video.play();
        if (video.readyState < 2 || video.videoWidth === 0) {
          await new Promise((resolve) => {
            video.addEventListener("loadeddata", resolve, { once: true });
            setTimeout(resolve, 900);
          });
        }
        await fetch("/camera_mode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "mobile", mirror: facing === "user" })
        });
        updateCamButtons(facing === "user" ? "front" : "back");
        startGate.classList.remove("show");
        setSheet(false);
        sendTimer = setInterval(captureAndUpload, 42);
        return true;
      } catch (_err) {
        if (silent) {
          startGate.classList.add("show");
        } else {
          coachText.textContent = "Camera blocked: allow camera permission in browser settings";
          coachBar.className = "warn";
        }
        return false;
      }
    }

    function captureAndUpload() {
      if (!phoneStream || inFlight >= 2 || video.videoWidth === 0) return;
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.max(2, Math.round(video.videoWidth * scale));
      const h = Math.max(2, Math.round(video.videoHeight * scale));
      if (camCanvas.width !== w || camCanvas.height !== h) {
        camCanvas.width = w;
        camCanvas.height = h;
      }
      cctx.drawImage(video, 0, 0, w, h);
      inFlight++;
      camCanvas.toBlob((blob) => {
        if (!blob) { inFlight--; return; }
        fetch("/mobile_frame", { method: "POST", body: blob })
          .catch(() => {})
          .finally(() => { inFlight--; });
      }, "image/jpeg", 0.66);
    }

    async function switchToPcCamera() {
      stopLocalStream();
      await fetch("/camera_mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "pc" })
      });
      updateCamButtons("pc");
      setSheet(false);
    }

    document.getElementById("btnGateStart").addEventListener("click", () => startPhoneCamera("environment", false));
    document.getElementById("btnQuickCam").addEventListener("click", () => {
      if (currentCamSource === "back") startPhoneCamera("user", false);
      else startPhoneCamera("environment", false);
    });
    document.getElementById("btnBackCam").addEventListener("click", () => startPhoneCamera("environment", false));
    document.getElementById("btnFrontCam").addEventListener("click", () => startPhoneCamera("user", false));
    document.getElementById("btnPcCam").addEventListener("click", switchToPcCamera);

    if (isMobile && isSecure) {
      startPhoneCamera("environment", true);
    }

    // ---- Live Game HUD Polling ----
    function setToggleBtn(id, on) {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle("toggled", !!on);
      el.textContent = on ? "On" : "Off";
    }

    async function pollState() {
      try {
        const res = await fetch("/state");
        if (!res.ok) return;
        const t = await res.json();
        lastTel = t;

        document.getElementById("btnPaint").textContent = "Paint: " + (t.paint === "red" ? "Red" : "Yellow");
        document.getElementById("gearLabel").textContent = "SPEED " + (t.speed_level || 2) + "/4";
        document.getElementById("btnCruise").classList.toggle("toggled", !!t.cruise_on);
        document.getElementById("btnRoadQuick").classList.toggle("toggled", !!t.road_on);
        document.getElementById("btnGestureQuick").classList.toggle("toggled", !!t.gesture_rc_on);

        drawDock.classList.toggle("hidden", !!t.truck_active);
        rcHud.classList.toggle("active", !!t.truck_active);

        const wc = t.wheels_count || 0;
        document.getElementById("sp1").className = "step-pill " + (wc >= 1 ? "done" : "now");
        document.getElementById("sp2").className = "step-pill " + (wc >= 2 ? "done" : (wc === 1 ? "now" : ""));
        document.getElementById("sp3").className = "step-pill " + (wc >= 2 ? "now" : "");

        if (t.calibrating_points >= 0 && t.calibrating_points < 4) {
          const corners = ["near-left", "near-right", "far-right", "far-left"];
          coachText.textContent = "Tap table corner " + (t.calibrating_points + 1) + "/4 (" + corners[t.calibrating_points] + ")";
          coachBar.className = "warn";
          btnSmartEvade.classList.remove("show");
          speedBox.textContent = "CALIBRATE";
        } else if (t.truck_active) {
          const kmh = Math.round(Math.abs(t.speed || 0) * 2.4);
          speedBox.textContent = (t.speed < -0.2 ? "REV " : "") + kmh + " KM/H";
          if (t.obstacle_blocked) {
            coachText.textContent = t.suggestion_text || "সামনে বাধা! গাড়ি একটু REV দিয়ে সবুজ রাস্তা দিয়ে ঘুরিয়ে নিন।";
            coachBar.className = "warn";
            btnSmartEvade.classList.add("show");
            statusDot.className = "brand-dot warn";
            if (!wasObstacleBlocked) {
              speakAdvice(t.suggest_side || "right");
            }
            wasObstacleBlocked = true;
          } else {
            wasObstacleBlocked = false;
            btnSmartEvade.classList.remove("show");
            statusDot.className = "brand-dot";
            coachBar.className = "";
            coachText.textContent = (t.gesture_rc_on && t.rc_label && t.rc_label !== "No hand" && t.rc_label !== "Idle")
              ? t.rc_label
              : "Use DRIVE / REV / BRAKE / SPEED +/- or Hand Gestures";
          }
        } else {
          wasObstacleBlocked = false;
          btnSmartEvade.classList.remove("show");
          speedBox.textContent = wc + "/2 WHEELS";
          statusDot.className = t.camera_ok ? "brand-dot" : "brand-dot err";
          coachBar.className = "";
          coachText.textContent = t.step_hint || "Draw a circle on the table to create Wheel 1";
        }

        setToggleBtn("togRoad", t.road_on);
        setToggleBtn("togObstacle", t.obstacle_enabled);
        setToggleBtn("togGesture", t.gesture_rc_on);

        document.getElementById("stCam").textContent = t.camera_ok ? t.camera_res : "Stopped";
        document.getElementById("stFps").textContent = t.fps + " render / " + t.cam_fps + " cam";
        document.getElementById("stAr").textContent = t.ar_status;
        document.getElementById("stObs").textContent = !t.obstacle_enabled ? "Off" : (t.obstacle_blocked ? "OBSTACLE!" : "Clear");
      } catch (_e) {}
    }
    setInterval(pollState, 200);
    pollState();

    // ---- Desktop Keyboard Shortcuts ----
    const KEY_ACTIONS = {
      " ": "spawn", "c": "clear", "C": "clear", "z": "undo", "Z": "undo",
      "r": "reset", "R": "reset", "+": "speed_up", "=": "speed_up", "-": "speed_down"
    };
    const ARROW_MAP = {
      "ArrowUp": "arrow_up", "ArrowDown": "reverse", "b": "brake", "B": "brake",
      "ArrowLeft": "arrow_left", "ArrowRight": "arrow_right", "Shift": "boost"
    };
    window.addEventListener("keydown", (ev) => {
      if (ARROW_MAP[ev.key]) { ev.preventDefault(); sendInput({ type: "key", key: ARROW_MAP[ev.key], down: true }); }
      else if (KEY_ACTIONS[ev.key] && !ev.repeat) { ev.preventDefault(); sendInput({ type: "action", action: KEY_ACTIONS[ev.key] }); }
    });
    window.addEventListener("keyup", (ev) => {
      if (ARROW_MAP[ev.key]) { ev.preventDefault(); sendInput({ type: "key", key: ARROW_MAP[ev.key], down: false }); }
    });
  </script>
</body>
</html>
""".replace("__HTTPS_PORT__", str(HTTPS_PORT))


class FrameBroadcaster:
    def __init__(self):
        self._cond = threading.Condition()
        self.jpeg: bytes = b""
        self.seq: int = 0

    def publish(self, jpeg_bytes: bytes) -> None:
        with self._cond:
            self.jpeg = jpeg_bytes
            self.seq += 1
            self._cond.notify_all()

    def wait_next(self, last_seq: int, timeout: float = 1.0) -> tuple[int, bytes]:
        with self._cond:
            if self.seq == last_seq:
                self._cond.wait(timeout=timeout)
            return self.seq, self.jpeg


BROADCASTER = FrameBroadcaster()
EVENT_QUEUE: "queue.Queue[dict]" = queue.Queue()
LATEST_TELEMETRY: dict = {"state": "INITIALIZING", "truck_active": False, "calibrating_points": -1}


class PreviewHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send_bytes(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/" or self.path.startswith("/?") or self.path.startswith("/index.html"):
            self._send_bytes(HTTPStatus.OK, "text/html; charset=utf-8", HTML_PAGE.encode("utf-8"))
            return

        if self.path.startswith("/state"):
            body = json.dumps(LATEST_TELEMETRY).encode("utf-8")
            self._send_bytes(HTTPStatus.OK, "application/json", body)
            return

        if self.path.startswith("/health"):
            self._send_bytes(HTTPStatus.OK, "application/json", b'{"status":"ok"}')
            return

        if self.path.startswith("/stream.mjpg"):
            self.send_response(HTTPStatus.OK)
            self.send_header("Age", "0")
            self.send_header("Cache-Control", "no-cache, private")
            self.send_header("Pragma", "no-cache")
            self.send_header("Connection", "close")
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
            self.end_headers()
            seq = 0
            try:
                while True:
                    seq, jpg = BROADCASTER.wait_next(seq, timeout=1.0)
                    if not jpg:
                        continue
                    header = (
                        b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                        + str(len(jpg)).encode("ascii")
                        + b"\r\n\r\n"
                    )
                    self.wfile.write(header + jpg + b"\r\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, ssl.SSLError, OSError):
                return
            return

        self._send_bytes(HTTPStatus.NOT_FOUND, "text/plain", b"Not found")

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b""

        if self.path == "/mobile_frame":
            if raw:
                MOBILE_CAM.push_jpeg(raw)
            self._send_bytes(HTTPStatus.OK, "text/plain", b"ok")
            return

        if self.path == "/camera_mode":
            try:
                payload = json.loads(raw.decode("utf-8"))
                EVENT_QUEUE.put_nowait({
                    "type": "camera_mode",
                    "mode": payload.get("mode", "pc"),
                    "mirror": bool(payload.get("mirror", False)),
                })
            except Exception:
                pass
            self._send_bytes(HTTPStatus.OK, "text/plain", b"ok")
            return

        if self.path == "/input":
            try:
                payload = json.loads(raw.decode("utf-8"))
                EVENT_QUEUE.put_nowait(payload)
            except Exception:
                pass
            self._send_bytes(HTTPStatus.OK, "text/plain", b"ok")
            return

        self._send_bytes(HTTPStatus.NOT_FOUND, "text/plain", b"Not found")


def main():
    global LATEST_TELEMETRY
    from panda3d.core import GraphicsOutput, Texture

    from app.application import build_app, setup_logging
    from ar.ar_manager import ARManager

    setup_logging()
    log = logging.getLogger("turbo.web_preview")
    lan_ip = detect_lan_ip()

    app = build_app(test_mode=False, offscreen=True, size=(BUF_W, BUF_H), headless_ui=True)
    active_mode = "pc"

    orig_on_action = app.on_action

    def wrapped_on_action(action, value=None):
        if action == "camera" and active_mode == "mobile":
            if app.webcam:
                app.stop_camera()
            else:
                app.start_camera(MOBILE_CAM)
            return
        orig_on_action(action, value)

    app.on_action = wrapped_on_action
    app.ui.on_action = wrapped_on_action

    tex = Texture("preview_capture")
    app.win.addRenderTexture(tex, GraphicsOutput.RTMCopyRam)

    http_server = NoDelayHTTPServer((HOST, HTTP_PORT), PreviewHandler)
    threading.Thread(target=http_server.serve_forever, daemon=True).start()
    print(f"HTTP  preview: http://127.0.0.1:{HTTP_PORT}  |  Mobile Wi-Fi: http://{lan_ip}:{HTTP_PORT}", flush=True)

    https_server = None
    if CERT_FILE.exists() and KEY_FILE.exists():
        https_server = NoDelayHTTPServer((HOST, HTTPS_PORT), PreviewHandler)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(certfile=str(CERT_FILE), keyfile=str(KEY_FILE))
        https_server.socket = ctx.wrap_socket(https_server.socket, server_side=True)
        threading.Thread(target=https_server.serve_forever, daemon=True).start()
        print(f"HTTPS preview (Phone Camera): https://{lan_ip}:{HTTPS_PORT}", flush=True)

    encode_params = [int(cv2.IMWRITE_JPEG_QUALITY), 76]
    try:
        while True:
            t0 = time.perf_counter()
            if app.webcam is MOBILE_CAM and MOBILE_CAM.size_changed:
                MOBILE_CAM.size_changed = False
                app.cam_size = (MOBILE_CAM.width, MOBILE_CAM.height)
                app.ar = ARManager(*app.cam_size)
                app.scene3d.set_camera(app.ar.pose, app.cam_size)
                app._relayout()

            while True:
                try:
                    ev = EVENT_QUEUE.get_nowait()
                except queue.Empty:
                    break
                kind = ev.get("type")
                if kind == "camera_mode":
                    active_mode = ev.get("mode", "pc")
                    MOBILE_CAM.mirror = bool(ev.get("mirror", False))
                    app.stop_camera()
                    if active_mode == "mobile":
                        app.start_camera(MOBILE_CAM)
                        log.info("Switched camera source to MOBILE_CAM (mirror=%s)", MOBILE_CAM.mirror)
                    else:
                        app.start_camera(None)
                        log.info("Switched camera source to PC Webcam")
                elif kind == "touch_draw":
                    ph = ev.get("phase")
                    if ph in ("start", "move"):
                        wrapped_on_action(f"touch_{ph}", (float(ev.get("fx", 0.5)), float(ev.get("fy", 0.5))))
                    elif ph == "end":
                        wrapped_on_action("touch_end", None)
                elif kind == "calib_click":
                    wrapped_on_action("camera_click", (float(ev.get("fx", 0.5)), float(ev.get("fy", 0.5))))
                elif kind == "setting":
                    wrapped_on_action(ev.get("key"), ev.get("value"))
                elif kind == "action":
                    act = ev.get("action")
                    if act and act != "quit":
                        wrapped_on_action(act, None)
                elif kind == "key":
                    k = ev.get("key")
                    if k in app.keys:
                        app._set_key(k, bool(ev.get("down", False)))

            app.taskMgr.step()
            LATEST_TELEMETRY = app.get_telemetry()

            if tex.hasRamImage():
                raw = tex.getRamImageAs("BGR")
                bh, bw = tex.getYSize(), tex.getXSize()
                vw, vh = app.compositor.viewport_px
                vw, vh = min(vw, bw), min(vh, bh)
                full_bgr = np.frombuffer(raw, dtype=np.uint8).reshape((bh, bw, 3))
                crop_bgr = np.ascontiguousarray(full_bgr[:vh, :vw][::-1])
                ok, buf = cv2.imencode(".jpg", crop_bgr, encode_params)
                if ok:
                    BROADCASTER.publish(buf.tobytes())

            elapsed = time.perf_counter() - t0
            if elapsed < 1 / 35:
                time.sleep(1 / 35 - elapsed)
    except KeyboardInterrupt:
        pass
    finally:
        http_server.shutdown()
        if https_server:
            https_server.shutdown()
        app.cleanup()


if __name__ == "__main__":
    main()
