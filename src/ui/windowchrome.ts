// SPDX-License-Identifier: GPL-3.0-or-later
// The window has no title bar of its own on macOS (titleBarStyle Overlay in tauri.conf.json): the
// app's top row takes its place, with the close, minimise and zoom buttons over its left end.
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { logToTerminal } from '../backend/api';
import { isMac } from './common';

/** A resize reports every step; fullscreen is read once it settles. */
const SETTLE_MS = 60;

/**
 * Marks the page while the window buttons lie over the top row, so styles.css leaves room for them
 * (--window-buttons). macOS hides them in fullscreen, and the row takes the room back.
 */
export function watchWindowButtons(): () => void {
  if (!isMac || !isTauri()) return () => {};
  const root = document.documentElement;
  const win = getCurrentWindow();
  let timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
  const read = async () => {
    const full = await win.isFullscreen();
    if (!stopped) root.toggleAttribute('data-window-buttons', !full);
  };
  const failed = (e: unknown) => logToTerminal('warn', `Window buttons: ${String(e)}`);
  root.toggleAttribute('data-window-buttons', true);
  read().catch(failed);
  const unlisten = win.onResized(() => {
    clearTimeout(timer);
    timer = setTimeout(() => { read().catch(failed); }, SETTLE_MS);
  });
  unlisten.catch(failed);
  return () => {
    stopped = true;
    clearTimeout(timer);
    void unlisten.then(off => off()).catch(() => {});
  };
}
