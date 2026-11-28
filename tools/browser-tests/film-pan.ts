// SPDX-License-Identifier: GPL-3.0-or-later
// Panning must reuse the overlap of completed film output and match a fresh whole render.
import { Engine, InputMode } from '../../src/engine/engine';
import { FilmRenderGpu } from '../../src/engine/filmrendergpu';
import { defaultRecipe } from '../../src/film/recipe';
import { withLook } from '../../src/film/looks';
import { setLooksBase } from '../../src/engine/lutstore';
const assert = (v: unknown, why: string) => { if (!v) throw Error(why); };
try {
  setLooksBase('/looks/');
  const w = 1536, h = 1024, data = new Uint16Array(w*h*4);
  for (let y=0;y<h;y++) for(let x=0;x<w;x++) data.set([0x2800+x%4096,0x2c00+y%2048,0x2800+(x+y)%2048,0x3c00],4*(y*w+x));
  const engine = new Engine(document.createElement('canvas'));
  const source = engine.sourceFromHalf({ width:w, height:h, fullWidth:w, fullHeight:h, mode:InputMode.SceneLinear, white:null, data });
  const base = withLook({ ...defaultRecipe('neutral'), captureSharpening:0, sharpen:0, grain:0 },'film','gold200');
  await engine.prepare(base);
  const original = FilmRenderGpu.prototype.imageSteps;
  const areas: number[] = [];
  FilmRenderGpu.prototype.imageSteps = function* (...args: Parameters<FilmRenderGpu['imageSteps']>) {
    const core = args[9];
    if (args[0] < w && core) areas.push(core.w*core.h);
    yield* original.apply(this,args);
  };
  const report = [];
  for (const order of ['darktable','log'] as const) for(const detail of [false,true]) {
    engine.detailOrder = order;
    const recipe = { ...base, exposure: detail ? .25 : 0, texture:detail?20:0, clarity:detail?20:0, sharpen:detail?20:0 };
    const view = {x:.4,y:.4,w:.13,h:.13};
    areas.length=0;
    engine.readPixels(source,recipe,256,256,0,false,view,undefined,source);
    const fullArea=areas.reduce((a,b)=>a+b,0), region=Reflect.get(engine,'regionMade');
    assert(fullArea>0,'No initial region film work');
    areas.length=0;
    const moved={...view,x:.414,y:.404};
    const result=engine.readPixels(source,recipe,256,256,0,false,moved,undefined,source).slice();
    const addedArea=areas.reduce((a,b)=>a+b,0);
    assert(Reflect.get(engine,'regionMade')===region,'Pan fixture replaced source region');
    assert(addedArea<fullArea*.4,'Pan redeveloped the overlap: '+JSON.stringify({order,detail,fullArea,addedArea}));
    const expected=engine.readPixels(source,recipe,256,256,0,false,moved).slice();
    let worst=0;
    for(let i=0;i<result.length;i++) worst=Math.max(worst,Math.abs(result[i]-expected[i]));
    assert(worst<=1,'Incremental pan differs from full rendering: '+worst);
    areas.length=0;
    engine.readPixels(source,{...recipe,exposure:recipe.exposure+.5},256,256,0,false,moved,undefined,source);
    assert(areas.reduce((a,b)=>a+b,0)>=fullArea*.8,'Exposure reused stale film pixels');
    report.push({order,detail,fullArea,addedArea,worst});
  }
  const cachedEngine = new Engine(document.createElement('canvas'));
  const cachedSource = cachedEngine.sourceFromHalf({width:w,height:h,fullWidth:w,fullHeight:h,mode:InputMode.SceneLinear,white:null,data});
  const captureRecipe = { ...base, captureSharpening:30 };
  await cachedEngine.prepare(captureRecipe);
  const k=65535/1.8;
  cachedEngine.attachCapture(cachedSource,.7,[k,0,0,0,k,0,0,0,k],new Uint8Array(w*h).fill(1));
  for (const _ of cachedEngine.prepareCapture(cachedSource,captureRecipe)) { void _; }
  const viewA={x:.4,y:.4,w:.13,h:.13}, viewB={...viewA,x:.44};
  areas.length=0;
  cachedEngine.readPixels(cachedSource,captureRecipe,256,256,0,false,viewA,undefined,cachedSource);
  const areaA=areas.reduce((a,b)=>a+b,0), sourceA=Reflect.get(cachedEngine,'regionMade');
  areas.length=0;
  const movedPixels=cachedEngine.readPixels(cachedSource,captureRecipe,256,256,0,false,viewB,undefined,cachedSource).slice();
  const areaB=areas.reduce((a,b)=>a+b,0);
  assert(Reflect.get(cachedEngine,'regionMade')!==sourceA,'Carry fixture did not replace its source region');
  assert(areaB<areaA*.6,'Replacing the source region lost completed film pixels: '+JSON.stringify({areaA,areaB}));
  const fullPixels=cachedEngine.readPixels(cachedSource,captureRecipe,256,256,0,false,viewB).slice();
  let carryError=0;
  for(let i=0;i<fullPixels.length;i++)carryError=Math.max(carryError,Math.abs(fullPixels[i]-movedPixels[i]));
  assert(carryError<=1,'Carried film differs from fresh full rendering: '+carryError);
  areas.length=0;
  const returned=cachedEngine.readPixels(cachedSource,captureRecipe,256,256,0,false,viewA,undefined,cachedSource).slice();
  const returnArea=areas.reduce((a,b)=>a+b,0);
  assert(returnArea<areaA*.05,'Returning to a visited area forgot completed film pixels: '+JSON.stringify({areaA,returnArea}));
  const returnFull=cachedEngine.readPixels(cachedSource,captureRecipe,256,256,0,false,viewA).slice();
  for(let i=0;i<returned.length;i++) assert(Math.abs(returned[i]-returnFull[i])<=1,'Returned film differs from fresh full render');
  report.push({carry:true,areaA,areaB,carryError,returnArea});
  cachedEngine.dispose();
  FilmRenderGpu.prototype.imageSteps=original;
  assert(engine.gpu.gl.getError()===engine.gpu.gl.NO_ERROR,'Pan GL error');
  engine.dispose();
  document.body.dataset.result='PASS: '+JSON.stringify(report);
} catch(e) { document.body.dataset.result='FAIL: '+String(e); }
