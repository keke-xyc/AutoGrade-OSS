// Real app functions with controlled responses: no model and no browser globals outside the harness.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../static/app.js'),'utf8');
const AutoGradeText=require('../static/math-preview.js');
const drain=()=>new Promise(resolve=>setImmediate(resolve));
function actual(name){const start=source.search(new RegExp(`^(?:async )?function ${name}\\(`,'m'));assert.ok(start>=0);return source.slice(start,source.indexOf('\n}',start)+2);}
function harness(){
  const nodes=new Map(),requests=[],rendered=[];
  const node=s=>{if(s==='dialog[open]')return null;if(!nodes.has(s))nodes.set(s,{value:0,textContent:'',innerHTML:'',hidden:false,dataset:{}});return nodes.get(s);};
  const state={csrf:'test',generation:0,authEpoch:0,route:'#review/J',job:{id:'J',status:'processing',revision:0,updated:1,progress:null,result:null,photos:[{id:'p1',page:1,name:'photo.jpg',recognized:0},{id:'p2',page:2,recognized:0}]}};
  let implementation=async()=>{throw new Error('unexpected request');};
  const context=vm.createContext({state,AutoGradeText,document:{hidden:false},busyStates:new Set(['queued','processing']),encodeURIComponent,
    $:node,escapeHTML:s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
    badge:s=>`<span class="badge">${s}</span>`,renderReview:()=>rendered.push(state.job.id),updateProcessingProgress(){},updateReviewActions(){},persistDraft(){},loadJobs:async()=>{},toast(){},
    api:async(path,options)=>{requests.push(path);return implementation(path,options);}});
  for(const name of ['requestContext','contextCurrent','applyJob','questionReadingHTML','retryLabel','completedPagesHTML','updateCompletedPages','readCompletedPage','poll'])vm.runInContext(actual(name),context);
  return{state,nodes,node,context,requests,rendered,setAPI:fn=>implementation=fn};
}
async function main(){
  const h=harness(),photos=h.state.job.photos;
  assert.match(h.context.retryLabel(h.state.job),/剩余 2 页/);
  assert.match(h.context.retryLabel({photos:photos.map(p=>({...p,recognized:1}))}),/重新汇总.*无需再次识别/);
  assert.match(h.context.completedPagesHTML(h.state.job),/data-completed-page="p1" hidden/);
  // Progress updates only touch existing state nodes; thumbnails and open previews stay attached.
  const image={src:'/images/p1?variant=thumb'},content={innerHTML:'已打开的内容'},preview={open:true,image,content};
  h.nodes.set('[data-completed-page="p1"]',preview);
  const status={id:'J',status:'processing',revision:0,updated:2,progress:{stage:'grading',page:2},photos:photos.map((p,i)=>({id:p.id,page:p.page,recognized:i===0?1:0}))};
  h.setAPI(async path=>{assert.equal(path,'/api/jobs/J/status');return status;});await h.context.poll();
  assert.equal(h.state.job.photos[0].name,'photo.jpg');assert.equal(h.state.job.photos[0].recognized,1);
  assert.equal(h.node('.processing-card progress').value,1);assert.match(h.node('#completed-page-count').textContent,/1 \/ 2/);
  assert.equal(h.nodes.get('[data-completed-page="p1"]'),preview);assert.equal(preview.image,image);assert.equal(preview.content,content);assert.equal(preview.open,true);
  assert.equal(h.rendered.length,0);assert.deepEqual(h.requests,['/api/jobs/J/status']);
  // Finishing fetches the full review once; unchanged completed work only requests small status metadata.
  const finished={...h.state.job,status:'review',revision:1,updated:3,result:{questions:[]}};
  h.setAPI(async path=>path.endsWith('/status')?{...status,status:'review',revision:1,updated:3}:finished);
  await h.context.poll();assert.equal(h.rendered.length,1);assert.equal(h.requests.at(-1),'/api/jobs/J');
  const before=h.requests.length;await h.context.poll();assert.equal(h.requests.length,before+1);assert.equal(h.rendered.length,1);
  // Editing after status arrived also protects against a late full-body response.
  let finishRead;h.setAPI(async path=>path.endsWith('/status')?{...status,status:'review',revision:2,updated:4}:new Promise(resolve=>finishRead=resolve));
  const pending=h.context.poll();await drain();h.state.dirty=true;finishRead({...finished,revision:2,updated:4});await pending;
  assert.equal(h.state.job.revision,1);
  const p=harness(),pageContent={innerHTML:'',textContent:''},details={open:true,isConnected:true,dataset:{completedPage:'p1'},querySelector:()=>pageContent};
  let read;p.setAPI(()=>new Promise(resolve=>read=resolve));
  const loading=p.context.readCompletedPage(details);await p.context.readCompletedPage(details);
  assert.equal(p.requests.length,1,'double-opening must not duplicate a preview request');
  read({page:1,result:{questions:[{number:'1',question:'<img src=x onerror=alert(1)>',student_answer:'1/2',expected_answer:'1/2',status:'correct',explanation:'已核对'}],observations:['观察'],warnings:['疑问'],image_notes:['仅留档']}});await loading;
  assert.equal(p.requests[0],'/api/jobs/J/pages/p1');assert.equal(details.dataset.loaded,'true');
  assert.match(pageContent.innerHTML,/mfrac|分数/);assert.match(pageContent.innerHTML,/识别疑问/);
  assert.doesNotMatch(pageContent.innerHTML,/<img|<input|<textarea|data-action|data-crop-question/,'cached previews are escaped and read-only');
  await p.context.readCompletedPage(details);assert.equal(p.requests.length,1);
  const stale={...details,dataset:{completedPage:'p2'},querySelector:()=>({innerHTML:'unchanged',textContent:''})};
  const oldContent={innerHTML:'unchanged',textContent:''};stale.querySelector=()=>oldContent;
  const oldRead=p.context.readCompletedPage(stale);p.state.authEpoch++;read({page:2,result:{questions:[]}});await oldRead;
  assert.equal(oldContent.innerHTML,'unchanged','an old-account preview must not be rendered after switching');
  const retry=harness(),errorContent={innerHTML:'',textContent:''},errorDetails={open:true,isConnected:true,dataset:{completedPage:'p1'},querySelector:()=>errorContent};
  retry.setAPI(async()=>{throw new Error('<img src=x>读取失败');});await retry.context.readCompletedPage(errorDetails);
  assert.match(errorContent.innerHTML,/重试读取/);assert.doesNotMatch(errorContent.innerHTML,/<img/);assert.equal(errorDetails.dataset.loading,undefined);
  retry.setAPI(async()=>({page:1,result:{questions:[]}}));await retry.context.readCompletedPage(errorDetails);assert.equal(errorDetails.dataset.loaded,'true');
  console.log('Processing UI: stable progress DOM, small polling payloads, late edits, read-only cached previews, request races and retry labels: OK');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
