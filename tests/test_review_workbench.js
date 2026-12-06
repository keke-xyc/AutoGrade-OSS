// Exercise entry guards and focus with delayed saves/MathLive; no paid API calls.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../static/app.js'),'utf8');
function code(name){const start=source.indexOf(`function ${name}(`);return source.slice(source.lastIndexOf('\n',start)+1,source.indexOf('\n}',start)+2);}
function harness(){
  const state={job:{id:'A',status:'review',result:{questions:[{id:'q1',reviewed:true}],observations:[],warnings:[]}},route:'#review/A',generation:0,authEpoch:0,dirty:false,feedbackDirty:false,actionPending:false};
  const view={dataset:{}},dialog={open:true},reply={value:'回复草稿'},calls=[];
  const c=vm.createContext({state,imageOpenSerial:1,busyStates:new Set(['processing']),
    $:s=>s==='#review-view'?view:s==='#image-dialog'?dialog:s==='#feedback'?reply:null,
    collectReview:()=>({result:state.job.result}),noteEntries:()=>[],
    updateReviewActions(){},updateReviewJump(){},persistDraft(){calls.push('draft');},renderRegions(){},syncSavedReview(){calls.push('sync');},
    saveReview:async()=>{calls.push('review');state.dirty=false;},saveFeedback:async()=>{calls.push('feedback');state.feedbackDirty=false;},
    openImage:async(...args)=>calls.push(['open',...args]),toggleCrop:()=>calls.push('toggle')});
  for(const name of ['requestContext','contextCurrent','prepareCrop'])vm.runInContext(code(name),c);
  return {state,c,calls,view,dialog,reply};
}
async function main(){
  const imageHelpers=require('../static/review-inline-image.js');
  const q={page:1,number:'1',status:'incorrect',question:'1+1',student_answer:'1',bbox:{x:0,y:.9,width:.5,height:.1}};
  const layout=vm.createContext({state:{job:{photos:[{page:1,id:'photo'}]}},AutoGradeInlineImage:imageHelpers,
    needsQuestionReview:()=>false,AutoGradeText:{mixedHTML:x=>x},escapeHTML:x=>x,badge:()=>'',stepReviewHTML:()=>'',regionSources:{},labels:{correct:'正确',incorrect:'错误',blank:'未作答',uncertain:'无法判定'}});
  vm.runInContext(code('questionHTML'),layout);
  const box=structuredClone(q.bbox),html=layout.questionHTML(q,0);
  const width=Number(html.match(/data-crop-width="([^"]+)"/)[1]),height=Number(html.match(/data-crop-height="([^"]+)"/)[1]);
  assert.equal(width,.525);assert(Math.abs(height-.105)<1e-9);assert.deepEqual(q.bbox,box);
  assert.match(html,/data-src="\/images\/photo"/);assert.doesNotMatch(html,/<img src=/);
  for(const bbox of [null,{x:0,y:0,width:0,height:.2},{x:.9,y:0,width:.2,height:.2}]){
    assert.doesNotMatch(layout.questionHTML({...q,bbox},0),/class="question-crop"/);
  }
  const clean=harness();await clean.c.prepareCrop(0,0);assert.deepEqual(clean.calls.filter(Array.isArray),[['open',0,0,true]]);
  const both=harness();both.state.dirty=true;both.state.feedbackDirty=true;
  await both.c.prepareCrop(0,0,true);
  assert.deepEqual(both.calls,['review','sync','feedback','draft','toggle']);assert.equal(both.state.actionPending,false);
  for(const unavailable of ['unreviewed','notes','empty']){
    const h=harness();h.state.dirty=true;h.state.feedbackDirty=true;
    if(unavailable==='unreviewed')h.state.job.result.questions[0].reviewed=false;
    if(unavailable==='notes')h.c.noteEntries=()=>[{link:{checked:false}}];
    if(unavailable==='empty')h.reply.value='  ';
    await assert.rejects(h.c.prepareCrop(0,0),/草稿已保留/);
    assert.deepEqual(h.calls,[],'unready reply must stop before any review PUT');
    assert.equal(h.state.feedbackDirty,true);assert.equal(h.state.dirty,true);
    assert.equal(h.state.job.result.questions[0].reviewed,unavailable!=='unreviewed');
  }
  for(const failure of ['conflict','timeout']){
    const h=harness();h.state.dirty=true;h.c.saveReview=async()=>{throw Error(failure);};
    await assert.rejects(h.c.prepareCrop(0,0),new RegExp(failure));
    assert.deepEqual(h.calls,['draft']);assert.equal(h.state.dirty,true);assert.equal(h.state.actionPending,false);
  }
  for(const moved of ['image','section','closed','route']){
    const h=harness();h.state.dirty=true;let resolve;
    h.c.saveReview=()=>new Promise(r=>{resolve=r;});
    const pending=h.c.prepareCrop(0,0,true);assert.equal(h.state.actionPending,true);
    await h.c.prepareCrop(0,0,true); // Duplicate entry does not save twice.
    if(moved==='image')h.c.imageOpenSerial++;
    if(moved==='section')h.view.dataset.reviewSection='feedback';
    if(moved==='closed')h.dialog.open=false;
    if(moved==='route'){h.state.generation++;h.state.route='#queue';}
    resolve();await pending;
    assert.equal(h.calls.includes('toggle'),false,moved+' cannot open crop late');
  }
  // The shortcut waits for MathLive, focuses only the visible answer, and never steals focus later.
  for(const change of ['none','route','focus','closed','text','busy']){
    const h=harness();let resolve,focused='';
    const field={hidden:false,focus:()=>{focused='math';}},details={open:false};
    const answer={closest:s=>s==='.math-source'?details:{querySelector:()=>field},focus:()=>{focused='text';}};
    const editor={open:false,querySelector:()=>answer};
    const card={open:true,isConnected:true,querySelector:()=>editor};
    const doc={activeElement:{}};
    Object.assign(h.c,{document:doc,renderQuestionEditor(){},AutoGradeMath:{mount:()=>new Promise(r=>{resolve=r;})}});
    const select=h.c.$;h.c.$=s=>s.startsWith('[data-question=')?card:select(s);
    vm.runInContext(code('editQuestionText'),h.c);
    if(change==='busy')h.state.job.status='processing';
    const pending=h.c.editQuestionText(0);assert.equal(focused,'');assert.equal(details.open,true);
    if(change==='route'){h.state.generation++;h.state.route='#queue';}
    if(change==='focus')doc.activeElement={};
    if(change==='closed')editor.open=false;
    if(change==='text')field.hidden=true;
    resolve();await pending;
    assert.equal(focused,change==='none'?'math':change==='text'?'text':'',change);
  }
  console.log('Review workbench: save-before-crop guards, draft preservation and deferred focus: OK');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
