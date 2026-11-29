// SPDX-License-Identifier: GPL-3.0-or-later
// Exercise finished-screen reuse on the same default framebuffer used by DevelopLoop.
import { Gpu } from '../../src/engine/gpu';
import { SHADERS } from '../../src/engine/shaders';
import { PanPreview } from '../../src/engine/panpreview';
const assert=(v:unknown,why:string)=>{if(!v)throw Error(why);};
try {
  const results=[];
  for (const canvas of [document.createElement('canvas'), new OffscreenCanvas(128,128)]) {
  const g=new Gpu(canvas), gl=g.gl, pan=new PanPreview(g);
  const p=g.program(SHADERS.vertex,`#version 300 es
  precision highp float; in vec2 vUv; out vec4 outColor;
  uniform vec4 uView;
  void main(){vec2 q=uView.xy+vUv*uView.zw;outColor=vec4(q.x,q.y,0.25,1.0);}`);
  const draw=(view:{x:number;y:number;w:number;h:number},size=128)=>{p.set({uView:[view.x,view.y,view.w,view.h]});g.draw(p,null,size,size,true);};
  const pixels=()=>{const a=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,a);return a;};
  const full={x:0,y:0,w:1,h:1}, detail={x:.25,y:.25,w:.5,h:.5}, moved={...detail,x:.375};
  draw(full);pan.save('photo/edit',full);
  draw(detail);pan.save('photo/edit',detail);
  if (canvas instanceof OffscreenCanvas) canvas.transferToImageBitmap().close();
  assert(pan.draw('photo/edit',moved,128,128),'Pan did not reuse completed screen pixels');
  const got=pixels();draw(moved);const expected=pixels();
  let worst=0;for(let i=0;i<got.length;i++)worst=Math.max(worst,Math.abs(got[i]-expected[i]));
  assert(worst<=2,'Pan is flipped, offset, or has uncovered edges: '+worst);
  // Repeated motion must sample the originals, without accumulating interpolation.
  pan.draw('photo/edit',{...detail,x:.45},128,128);pan.draw('photo/edit',detail,128,128);
  const back=pixels();draw(detail);const original=pixels();
  assert(back.every((v,i)=>v===original[i]),'Motion degraded completed detail');
  assert(!pan.draw('photo/changed-edit',moved,128,128),'Changed recipe reused stale pixels');
  draw(detail);pan.save('other-photo',detail);
  assert(!pan.draw('photo/edit',moved,128,128),'Changed photo retained stale preview');
  assert(!pan.draw('other-photo',moved,128,128),'Missing whole preview left uncovered edges');
  assert(pan.draw('other-photo',detail,64,64),'Cached image cannot resize for the view');
  pan.dispose();assert(!pan.draw('other-photo',detail,64,64),'Disposed preview retained pixels');
  assert(gl.getError()===gl.NO_ERROR,'Pan preview GL error');
  gl.deleteProgram(p.handle);
  results.push({offscreen:canvas instanceof OffscreenCanvas,worst});
  }
  document.body.dataset.result='PASS: '+JSON.stringify(results);
} catch(e){document.body.dataset.result='FAIL: '+String(e);}
