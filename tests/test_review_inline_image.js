"use strict";
const assert=require("node:assert/strict");
const panel=require("../static/review-inline-image.js");
const fs=require('node:fs');
const appSource=fs.readFileSync(require('node:path').join(__dirname,'../static/app.js'),'utf8');
assert.ok(appSource.includes("$$('#inline-photo-panel [data-inline-zoom]').forEach"),'image zoom must iterate multiple controls');
assert.ok(appSource.includes("$$('#review-view [data-toggle-inline-photo]').forEach"),'toggle sync must iterate both controls');
const photos=[{page:2,id:"p-2"},{page:1,id:"p-1"}];
assert.equal(panel.photoForQuestion(photos,{page:1}),1,"page lookup uses page numbers, not page minus one");
assert.equal(panel.photoForQuestion(photos,{page:2}),0);
assert.equal(panel.photoForQuestion(photos,{page:9}),-1,"unknown pages must not silently show the first photo");
assert.equal(panel.photoForQuestion(photos,null),-1);
assert.equal(panel.photoForQuestion([],{}),-1);
const rect={x:.2,y:.15,width:.35,height:.25};
assert.deepEqual(panel.validBox(rect),rect);
for(const box of [null,{x:-.1,y:0,width:1,height:1},{x:0,y:0,width:1.2,height:1},
 {x:0,y:0,width:"1",height:1},{x:NaN,y:0,width:.2,height:.2},
 {x:0,y:0,width:0,height:.2}])assert.equal(panel.validBox(box),null);
const qs=[
 {page:1,number:'19(1)',status:'correct',bbox:rect},
 {page:1,number:'<img src=x>',status:'incorrect',bbox:{x:.7,y:.5,width:.2,height:.3}},
 {page:2,number:'20',status:'blank',bbox:rect},
 {page:1,number:'out',status:'uncertain',bbox:{x:1,y:1,width:.8,height:.1}}
];
const html=panel.regionsHTML(qs,1,0,{correct:'正确',incorrect:'错误'});
assert.match(html,/data-inline-region="0"/);
assert.match(html,/inline-photo-region selected/);
assert.match(html,/left:20%;top:15%;width:35%;height:25%/);
assert.doesNotMatch(html,/data-inline-region="2"/);
assert.doesNotMatch(html,/data-inline-region="3"/);
assert.doesNotMatch(html,/<img src=x>/);
assert.match(html,/&lt;img src=x&gt;/);
assert.match(panel.panelHTML(),/aria-label="可滚动的原图"/);
assert.match(panel.panelHTML(),/data-inline-enlarge/);
console.log("Inline photo panel helpers: PASS");
