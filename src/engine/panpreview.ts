// SPDX-License-Identifier: GPL-3.0-or-later
// Presentation only: reuse finished RGB during a gesture; never feed it into image processing.
import type { Gpu, Program, Target } from './gpu';
import type { View } from './engine';
import quad from './shaders/quad.vert.glsl?raw';

type Snapshot = { target: Target; view: View };
const covers = (a: View, b: View) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
const fragment = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uDetail;
uniform sampler2D uWhole;
uniform vec4 uView;
uniform vec4 uDetailView;
uniform vec4 uWholeView;
void main() {
  vec2 point = uView.xy + vUv * uView.zw;
  vec2 d = (point - uDetailView.xy) / uDetailView.zw;
  vec2 w = (point - uWholeView.xy) / uWholeView.zw;
  outColor = all(greaterThanEqual(d, vec2(0.0))) && all(lessThanEqual(d, vec2(1.0)))
    ? texture(uDetail, d) : texture(uWhole, w);
}`;

/** At most two viewport-sized RGBA8 images: a whole frame and the latest completed detail. */
export class PanPreview {
  private key: string | null = null;
  private whole: Snapshot | null = null;
  private detail: Snapshot | null = null;
  private program: Program | null = null;
  constructor(private gpu: Gpu) {}

  save(key: string, view: View) {
    if (key !== this.key) { this.clear(); this.key = key; }
    const g = this.gpu, gl = g.gl, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const slot = view.w >= .999 && view.h >= .999 ? 'whole' : 'detail';
    let old = this[slot];
    if (old && (old.target.w !== w || old.target.h !== h)) { g.free(old.target); old = null; }
    g.scratch();
    const target = old?.target ?? g.target(w, h, false);
    // The screen's bottom row comes first. Store the same top-first orientation as engine maps.
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.fbo);
    gl.blitFramebuffer(0, 0, w, h, 0, h, w, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this[slot] = { target, view: { ...view } };
    this.program ??= g.program(quad, fragment);
  }

  draw(key: string, view: View, w: number, h: number): boolean {
    if (key !== this.key) return false;
    const detail = this.detail ?? this.whole, whole = this.whole ?? detail;
    if (!detail || !whole || !(covers(detail.view, view) || covers(whole.view, view))) return false;
    const g = this.gpu, p = this.program!;
    g.bind(0, detail.target.tex); g.bind(1, whole.target.tex);
    p.set({ uDetail: 0, uWhole: 1, uView: [view.x, view.y, view.w, view.h],
      uDetailView: [detail.view.x, detail.view.y, detail.view.w, detail.view.h],
      uWholeView: [whole.view.x, whole.view.y, whole.view.w, whole.view.h] });
    g.draw(p, null, w, h, true);
    return true;
  }

  private clear() {
    if (this.whole) this.gpu.free(this.whole.target);
    if (this.detail) this.gpu.free(this.detail.target);
    this.whole = this.detail = null; this.key = null;
  }
  dispose() {
    this.clear();
    if (this.program) this.gpu.gl.deleteProgram(this.program.handle);
    this.program = null;
  }
}
