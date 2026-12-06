"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm");
const n=require("../static/review-navigation.js");
const inline=require("../static/review-inline-image.js");
const labels={correct:"正确",incorrect:"错误",blank:"未作答",uncertain:"无法判定"};
const items=[
  {number:"1",page:1,status:"correct",reviewed:false},
  {number:"2",page:1,status:"incorrect",reviewed:false},
  {number:"3",page:1,status:"blank",reviewed:false},
  {number:"4",page:2,status:"uncertain",reviewed:false},
  {number:"5",page:2,status:"correct",judgment_pending:true,reviewed:false}
];
assert.deepEqual(n.priorities(items),{urgent:[3,4],errors:[1,2],candidates:[3,4]});
assert.equal(n.nextPriority(items,0),3);
assert.equal(n.nextPriority(items,3),4);
assert.equal(n.nextPriority(items,4),3,"wrap priority list");
items[3].reviewed=true;items[4].reviewed=true;
assert.deepEqual(n.priorities(items),{urgent:[],errors:[1,2],candidates:[1,2]});
assert.equal(n.nextPriority(items,2),1,"errors follow urgent and wrap");
items[1].reviewed=true;items[2].reviewed=true;
assert.equal(n.nextPriority(items,2),null,"never jump to already reviewed items");
const html=n.navigationHTML(items,labels,0);
assert.match(html,/aria-label="题目快速导航"/);
assert.match(html,/disabled>重点题已核对/);
assert.match(html,/第2页 · 4 · 无法判定/);
assert.match(html,/data-review-step="-1"/);
assert.equal(n.navigationHTML([items[0]],labels),"");
const dangerous=[{number:'<img src=x onerror=alert(1)>',page:1,status:'correct'}];
assert.doesNotMatch(n.navigationHTML(dangerous.concat(items),labels),/<img/,"escape source in select");
assert.match(n.navigationHTML(dangerous.concat(items),labels),/&lt;img/);
assert.deepEqual(items.map(x=>x.number),["1","2","3","4","5"],"no mutation");

// Exercise the actual list edit and image synchronization with only the DOM shell mocked.
const source=fs.readFileSync(require.resolve('../static/app.js'),'utf8');
function actual(name){const start=source.search(new RegExp(`^function ${name}\\(`,'m'));assert.ok(start>=0);return source.slice(start,source.indexOf('\n}',start)+2);}
function listHarness(current){
  const questions=[0,1,2].map(i=>({id:'q'+i,page:i+1,number:String(i+1),status:'correct',red_strokes:[{points:[{x:.1,y:.2},{x:.3,y:.4}]}]}));
  const state={job:{id:'job',result:{questions,observations:[],warnings:[]},teacher_notes:'',feedback:'',photos:questions.map(q=>({id:q.id,page:q.page}))},route:'#review/job',dirty:false,feedbackDirty:false};
  const nodes={'#review-view':{dataset:{jobId:'job',reviewNavIndex:String(current)}},'#image-dialog':{close(){}},'#inline-photo-panel [data-inline-enlarge]':{},'#inline-photo-title':{},'#inline-photo-image':{removeAttribute(){},dataset:{}},'#inline-photo-panel':{},'#inline-photo-error':{},'#inline-photo-regions':{replaceChildren(){}},'#inline-photo-hint':{}};
  let html='';
  const ctx=vm.createContext({state,structuredClone,AutoGradeNavigation:n,AutoGradeInlineImage:inline,inlinePhotoOpen:true,inlinePhotoSupported:()=>true,labels,$:s=>nodes[s],$$:()=>[],noteEntries:()=>[],createSubmitKey:()=> 'new-id',snapshotReview:()=>({result:structuredClone(state.job.result),teacher_notes:'',feedback:'',feedbackDirty:false}),renderReview:()=>{html=n.navigationHTML(state.job.result.questions,labels,Number(nodes['#review-view'].dataset.reviewNavIndex));ctx.syncInlinePhoto(Number(nodes['#review-view'].dataset.reviewNavIndex));},updateReviewActions(){},persistDraft(){},busyStates:new Set(),applyInlineZoom(){}});
  vm.runInContext(actual('syncInlinePhoto'),ctx);vm.runInContext(actual('editQuestionList'),ctx);
  return {state,nodes,ctx,html:()=>html};
}
const last=listHarness(2);
last.ctx.editQuestionList(questions=>questions.splice(2,1));
assert.equal(last.nodes['#review-view'].dataset.reviewNavIndex,'1');
assert.match(last.html(),/<option value="1" selected/);
assert.equal(last.nodes['#inline-photo-image'].src,'/images/q1');
assert.equal(last.nodes['#inline-photo-image'].hidden,false);
assert.equal(last.nodes['#inline-photo-error'].hidden,true);
const before=listHarness(2);
before.ctx.editQuestionList(questions=>questions.splice(0,1));
assert.equal(before.nodes['#review-view'].dataset.reviewNavIndex,'1');
assert.equal(before.state.job.result.questions[1].id,'q2');
assert.equal(before.nodes['#inline-photo-image'].src,'/images/q2');
const after=listHarness(0);
after.ctx.editQuestionList(questions=>questions.splice(2,1));
assert.equal(after.nodes['#review-view'].dataset.reviewNavIndex,'0');
assert.equal(after.state.job.result.questions[0].id,'q0');
const added=listHarness(1),original=structuredClone(added.state.job.result.questions);
added.ctx.editQuestionList(questions=>questions.push({page:1,number:'4',status:'uncertain'}));
assert.equal(added.nodes['#review-view'].dataset.reviewNavIndex,'1');
assert.equal(added.state.job.result.questions[1].id,'q1');
assert.deepEqual(added.state.job.result.questions.slice(0,3),original,'existing question and red ink data stay intact');
assert.equal(added.state.job.result.questions[3].id,'new-id');
console.log("Review navigation: PASS");
