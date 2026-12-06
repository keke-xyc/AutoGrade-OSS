// Exercise refresh recovery against actual storage and app functions, without photos or a model.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../static/app.js'),'utf8');
const draftSource=fs.readFileSync(require.resolve('../static/review-drafts.js'),'utf8');
function actual(name){const start=source.search(new RegExp(`^(?:async )?function ${name}\\(`,'m'));assert.ok(start>=0);return source.slice(start,source.indexOf('\n}',start)+2);}
function storage(){return{getItem(k){return this[k]??null;},setItem(k,v){this[k]=String(v);},removeItem(k){delete this[k];}};}
function job(revision=5){return{id:'J',status:'review',revision,teacher_notes:'服务器备注',feedback:'服务器回复',reviewed:false,
  result:{questions:[{id:'q1',page:1,number:'1',question:'服务器题干',student_answer:'5',status:'correct'}],observations:[],warnings:[],note_links:{},warning_states:{}}};}
function harness(store,server=job()){
  const nodes={},state={user:{user_id:'alice'},job:structuredClone(server),route:'#review/J',dirty:false,feedbackDirty:false},messages=[];
  const node=s=>nodes[s]??= {value:'',textContent:'',checked:false,dataset:{}};
  const field={dataset:{field:'question'},value:''},card={dataset:{question:'0'},querySelectorAll:()=>[field]};
  const context=vm.createContext({state,window:{},localStorage:store,structuredClone,clearTimeout,setTimeout,
    busyStates:new Set(['processing','queued']),$:node,$$:s=>s==='[data-question]'?[card]:[],
    updateReviewActions(){},toast:message=>messages.push(message),
    renderReview(){node('#review-view').dataset.jobId=state.job.id;field.value=state.job.result.questions[0].question;
      for(const [id,value] of Object.entries({feedback:state.job.feedback,'teacher-notes':state.job.teacher_notes,observations:state.job.result.observations.join('\n'),warnings:state.job.result.warnings.join('\n')}))node('#'+id).value=value;},
    requestContext:()=>({}),applyJob:value=>{state.job=value;return true;},api:async()=>{throw new Error('unexpected request');}});
  vm.runInContext(draftSource,context);context.AutoGradeDrafts=context.window.AutoGradeDrafts;
  for(const name of ['noteEntries','collectReview','snapshotReview','persistDraft','restoreDraft','saveReview','saveFeedback'])vm.runInContext(actual(name),context);
  context.renderReview();return{context,state,node,field,messages};
}
async function main(){
  const store=storage(),first=harness(store),api=first.context.AutoGradeDrafts;
  first.field.value='未保存的题干 3/8÷9/13';first.node('#teacher-notes').value='草稿备注';first.node('#feedback').value='草稿回复';
  first.state.dirty=true;first.state.feedbackDirty=true;first.context.persistDraft();
  assert.match(first.node('#draft-storage-status').textContent,/已保存在本机/);
  const draft=api.load('alice','J');assert.equal(draft.result.questions[0].question,first.field.value);
  assert.equal(api.load('bob','J'),null);assert.equal(api.load('alice','another-job'),null);
  // The saved contract explicitly excludes photos and authentication material.
  api.save('alice',{...draft,photos:['private-photo'],csrf:'private-token',password:'private-password'});
  const raw=store.getItem('autograde.review-draft:alice:J');
  assert.doesNotMatch(raw,/private-photo|private-token|private-password/);
  const refreshed=harness(store);refreshed.context.restoreDraft(refreshed.state.job);
  assert.equal(refreshed.field.value,first.field.value);assert.equal(refreshed.node('#feedback').value,'草稿回复');
  assert.equal(refreshed.node('#teacher-notes').value,'草稿备注');assert.equal(refreshed.state.dirty,true);assert.equal(refreshed.state.feedbackDirty,true);
  assert.equal(job().result.questions[0].question,'服务器题干','recovery must not mutate the server snapshot');
  const conflict=harness(store,job(6));conflict.context.restoreDraft(conflict.state.job);
  assert.equal(conflict.field.value,'服务器题干');assert.equal(conflict.state.job.revision,6);assert.equal(conflict.state.dirty,false);
  assert.equal(conflict.state.conflictDraft.revision,5);assert.match(conflict.messages[0],/未覆盖新版/);
  conflict.context.persistDraft();assert.ok(api.load('alice','J'),'navigating away must retain a conflicting draft for comparison');
  const busy=harness(store,{...job(),status:'processing'});busy.context.restoreDraft(busy.state.job);
  assert.equal(busy.state.dirty,false);assert.equal(busy.state.conflictDraft.revision,5,'active background work cannot be overwritten by a draft');
  // Saving review advances the draft revision while keeping an unsaved reply; saving both clears it.
  refreshed.context.api=async()=>({...job(6),result:structuredClone(refreshed.context.collectReview().result),teacher_notes:'草稿备注'});
  await refreshed.context.saveReview();assert.equal(api.load('alice','J').revision,6);assert.equal(api.load('alice','J').dirty,false);
  assert.equal(api.load('alice','J').feedbackDirty,true);
  const replyOnly=harness(store,{...job(6),result:{...job().result,questions:[{...job().result.questions[0],question:'服务器最新题干'}]}});
  replyOnly.context.restoreDraft(replyOnly.state.job);assert.equal(replyOnly.field.value,'服务器最新题干');assert.equal(replyOnly.node('#feedback').value,'草稿回复');
  refreshed.context.api=async()=>({...refreshed.state.job,revision:7,feedback:'草稿回复'});
  await refreshed.context.saveFeedback();assert.equal(api.load('alice','J'),null);
  const inkDraft=harness(store);inkDraft.state.dirty=true;inkDraft.state.inkOnly=true;
  inkDraft.context.persistDraft();assert.equal(api.load('alice','J').inkOnly,true);
  const inkRestored=harness(store);inkRestored.context.restoreDraft(inkRestored.state.job);
  assert.equal(inkRestored.state.inkOnly,true,'refresh preserves an ink-only draft without requesting new feedback');
  const oldDraft={...draft};delete oldDraft.inkOnly;api.save('alice',oldDraft);
  const legacy=harness(store);legacy.context.restoreDraft(legacy.state.job);assert.equal(legacy.state.inkOnly,false);
  // Expired, future-dated, malformed and inaccessible storage all fail safely.
  for(const value of ['broken-json',JSON.stringify({...draft,savedAt:Date.now()-86400001}),JSON.stringify({...draft,savedAt:Date.now()+60000}),JSON.stringify({...draft,savedAt:Date.now(),result:{questions:[null]}})]){
    store.setItem('autograde.review-draft:alice:J',value);assert.equal(api.load('alice','J'),null);assert.equal(store.getItem('autograde.review-draft:alice:J'),null);
  }
  api.save('alice',draft);api.save('alice',{...draft,jobId:'K'});api.save('bob',draft);store.setItem('unrelated','keep');
  api.clear('alice');assert.equal(api.load('alice','J'),null);assert.ok(api.load('bob','J'));assert.equal(store.getItem('unrelated'),'keep');
  api.save('alice',draft);api.activate('bob');assert.equal(api.load('alice','J'),null);assert.ok(api.load('bob','J'),'account switching must clear previous accounts only');
  const blocked=harness({getItem(){throw new Error('blocked');},setItem(){throw new Error('quota');},removeItem(){throw new Error('blocked');}});
  blocked.state.dirty=true;blocked.context.persistDraft();assert.match(blocked.node('#draft-storage-status').textContent,/无法保存/);
  assert.equal(blocked.context.AutoGradeDrafts.load('alice','J'),null);blocked.context.AutoGradeDrafts.clear('alice');blocked.context.AutoGradeDrafts.activate('alice');
  // A collapsed association has no generated checkboxes, but saving must preserve its existing IDs.
  const association=harness(storage()),key='warning:待核对';
  association.state.job.result.questions.push({id:'q2',page:1,number:'2'});
  association.state.job.result.warnings=['待核对'];association.node('#warnings').value='待核对';
  association.state.job.result.note_links[key]={scope:'questions',question_ids:['q1'],checked:false};
  const container={dataset:{},innerHTML:''},row={dataset:{noteKey:key},querySelector:s=>s==='.note-question-links'?container:{value:'questions'},querySelectorAll:()=>[{dataset:{noteQuestion:'q2'}}]};
  const originalQuery=association.context.$$;association.context.$$=s=>s==='[data-note-key]'?[row]:originalQuery(s);
  assert.deepEqual(Array.from(association.context.collectReview().result.note_links[key].question_ids),['q1']);
  vm.runInContext(actual('renderNoteQuestions'),association.context);association.context.escapeHTML=String;
  association.context.renderNoteQuestions(row);assert.match(container.innerHTML,/data-note-question="q1" checked/);
  assert.equal((container.innerHTML.match(/data-note-question=/g)||[]).length,2);
  assert.deepEqual(Array.from(association.context.collectReview().result.note_links[key].question_ids),['q2']);
  container.innerHTML='existing selection';association.context.renderNoteQuestions(row);assert.equal(container.innerHTML,'existing selection');
  console.log('Persistent review drafts: refresh, conflict, busy protection, reply-only recovery, save cleanup, account scope, TTL and unavailable storage: OK');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
