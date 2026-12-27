import { POSES, normalizePose, matchPose, bestPose, headYaw, KEYS } from "../public/poses.js";
import { evaluateRules, guessScene } from "../public/rules.js";
const KEY_TO_LM = { nose: 0, ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28 };
const MK = { nose: "nose", ls: "rs", rs: "ls", le: "re", re: "le", lw: "rw", rw: "lw", lh: "rh", rh: "lh", lk: "rk", rk: "lk", la: "ra", ra: "la" };
function synth(tpl, {swap=false, flip=false, hip={x:0.5,y:0.55}, torso=0.2, W=1280, H=720, drop=[]}={}) {
  const ar=W/H; const lms=Array.from({length:33},()=>({x:0.5,y:0.5,z:0,visibility:0}));
  for (const k of KEYS){ const p=tpl.pts[swap?MK[k]:k]; if(!p||drop.includes(k)) continue; const x=flip?-p[0]:p[0];
    lms[KEY_TO_LM[k]]={x:hip.x + x*torso/ar, y:hip.y+p[1]*torso, z:0, visibility:0.95}; }
  return lms;
}
let fails=0; const check=(ok,msg)=>{ if(!ok) fails++; console.log((ok?"OK   ":"FAIL ")+msg); };
// 1) all templates, all alignments: recognized as itself with high score
for (const tpl of POSES) for (const swap of [false,true]) for (const flip of [false,true]) {
  const person=normalizePose(synth(tpl,{swap,flip}),{front:false,W:1280,H:720});
  const best=bestPose(person); const m=matchPose(person,tpl);
  check(best.tpl.id===tpl.id && m.score>0.9, `${tpl.id.padEnd(10)} swap=${swap?1:0} flip=${flip?1:0} → ${best.tpl.id.padEnd(10)} score=${m.score.toFixed(2)}`);
}
// 2) discrimination: self score must beat every other template by margin, with noise
let disc=0, total=0, minMargin=9;
for (const tpl of POSES) for (let i=0;i<10;i++) {
  const n=synth(tpl); for(const k of KEYS){const l=n[KEY_TO_LM[k]]; l.x+=(Math.random()-0.5)*0.02; l.y+=(Math.random()-0.5)*0.03;}
  const person=normalizePose(n,{W:1280,H:720}); const self=matchPose(person,tpl).score;
  let other=0; for (const o of POSES) if(o!==tpl) other=Math.max(other, matchPose(person,o).score);
  total++; if(self>other) disc++; minMargin=Math.min(minMargin,self-other);
}
check(disc>=total-2, `discrimination with noise: ${disc}/${total}, min margin ${minMargin.toFixed(2)}`);
const ps=normalizePose(synth(POSES[0]),{W:1280,H:720});
check(matchPose(ps,POSES.find(p=>p.id==="crossarms")).score<0.55, "stand vs crossarms score="+matchPose(ps,POSES.find(p=>p.id==="crossarms")).score.toFixed(2));
// 3) yaw
const lms=synth(POSES[0]); lms[7]={x:0.52,y:0.3,visibility:0.95}; lms[8]={x:0.48,y:0.3,visibility:0.95};
check(!headYaw(lms,{ar:16/9,shoulderW:0.168}).turned, "yaw frontal");
lms[0].x=0.56; check(headYaw(lms,{ar:16/9,shoulderW:0.168}).dir==="right", "yaw turned right");
lms[0].x=0.5; lms[8].visibility=0.1; check(headYaw(lms,{ar:16/9,shoulderW:0.168}).turned, "yaw one ear");
lms[8].visibility=0.95; lms[8].x=0.497; lms[7].x=0.503; check(headYaw(lms,{ar:16/9,shoulderW:0.168}).turned, "yaw profile: "+JSON.stringify(headYaw(lms,{ar:16/9,shoulderW:0.168})));
// 4) rules
const pix={brightness:0.7, sky_ratio:0.3, warm_ratio:0.1, green_ratio:0.05, horizon:{y:0.5,tilt:6,conf:2.5}, grid:new Array(9).fill(0.7)};
const person=normalizePose(synth(POSES[0],{hip:{x:0.5,y:0.5}}),{W:1280,H:720});
const S={person, pix, selectedPose:null, match:null, faceLum:0.2, bgLum:0.7, sceneAuto:"日落"};
const r=evaluateRules(S); console.log("rules:", r.map(x=>`[${x.prio}]${x.text}`).join(" | "));
check(r[0].id==="backlight" && r.some(x=>x.id==="tilt") && r.some(x=>x.id==="center") && r.some(x=>x.id==="horizon")===false, "rules priority order");
// 5) scene guess
check(guessScene({labels:[{name:"seashore"}]}).scene==="海边", "scene label seashore");
check(guessScene({labels:[{name:"coffee mug"}]}).scene==="咖啡店", "scene label coffee mug");
check(guessScene({pix:{brightness:0.5,sky_ratio:0.4,warm_ratio:0.35,green_ratio:0.1}}).scene==="日落", "scene pix sunset");
check(guessScene({pix:{brightness:0.1,sky_ratio:0,green_ratio:0}}).scene==="夜景", "scene pix night");
check(guessScene({}).scene==="通用", "scene unknown");
console.log(fails? "FAILURES: "+fails : "ALL PASS");
