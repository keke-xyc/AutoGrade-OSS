// Offline student-list and history races using the real UI handlers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../static/app.js'), 'utf8');
const drain = () => new Promise(resolve => setImmediate(resolve));

function section(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `missing source section: ${start}`);
  return source.slice(from, to);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve=yes; reject=no; });
  return {promise, resolve, reject};
}
function harness() {
  const state={authEpoch:0,generation:0,studentsRequest:0,historyRequest:0,analyticsRequest:0,route:'#students',students:[],history:null,analytics:null,mistakePoint:'',submitKey:'',submission:null,uploading:false};
  const nodes=new Map(), requests=[], messages=[];
  function node(selector) {
    if(!nodes.has(selector)) {
      let html='',value='';
      nodes.set(selector, {hidden:false,disabled:false,open:true,dataset:{},events:{},textContent:'',
        get innerHTML(){return html;}, set innerHTML(text){html=text;if(selector==='#student-select'||selector==='#job-student-filter')value='';},
        get value(){return value;}, set value(next){value=next;},
        addEventListener(type,handler){this.events[type]=handler;},reset(){},close(){this.open=false;},scrollIntoView(){},
        replaceChildren(){this.innerHTML='';},setAttribute(){},
        querySelector(){return node('submit-button');},querySelectorAll(){return [];}});
    }
    return nodes.get(selector);
  }
  const context=vm.createContext({state,$:node,URLSearchParams,encodeURIComponent,confirm:()=>true,
    escapeHTML:value=>String(value),toast:message=>messages.push(message),
    renderStudents:()=>{node('#students-list').innerHTML=state.students.map(s=>s.name).join(',');},
    updateUploadSummary(){},updateJobFilterSummary(){},uploadLocked:()=>Boolean(state.uploading||state.submission),
    jobCard:job=>job.id,pagination:()=>'',
    api:(url,options={})=>{const pending=deferred();requests.push({url,options,...pending});return pending.promise;},
    loadJobs:()=>{const pending=deferred();requests.push({url:'loadJobs',...pending});return pending.promise;}});
  vm.runInContext(section('function requestContext(', 'function applyJob('),context);
  vm.runInContext(section('async function loadStudents()', 'function pagination('),context);
  vm.runInContext(section('$("#student-form").addEventListener("submit"', '["#photo-input","#camera-input"].forEach'),context);
  vm.runInContext(section('async function loadHistory(', "$('#student-history').addEventListener"),context);
  const submit=()=>node('#student-form').events.submit({preventDefault(){},target:node('#student-form')});
  const remove=id=>node('#students-list').events.click({target:{closest(selector){return selector==='[data-delete-student]'?{dataset:{deleteStudent:id}}:null;}}});
  return {state,node,requests,messages,context,submit,remove};
}
const student=(id,name)=>({id,name,grade:'一年级'});

async function main() {
  const created=harness(),old=created.context.loadStudents();
  const adding=created.submit();created.requests[1].resolve({id:'new'});await drain();
  created.requests[2].resolve([student('old','旧学生'),student('new','新学生')]);await adding;
  assert.equal(created.node('#student-select').value,'new');
  assert.equal(created.node('#student-dialog').open,false);
  assert.ok(created.messages.includes('学生已创建'));
  created.requests[0].resolve([student('old','旧学生')]);await old;
  assert.equal(created.node('#student-select').value,'new');
  assert.match(created.node('#students-list').innerHTML,/新学生/);

  const superseded=harness(),add=superseded.submit();superseded.requests[0].resolve({id:'new'});await drain();
  const newer=superseded.context.loadStudents();
  superseded.requests[2].resolve([student('new','新学生'),student('other','另一个学生')]);await newer;
  superseded.node('#student-select').value='other';
  superseded.requests[1].resolve([student('new','新学生')]);await add;
  assert.equal(superseded.node('#student-select').value,'other','superseded creation must not replace the current selection');
  assert.equal(superseded.node('#student-dialog').open,false,'a successful creation must close the dialog');
  assert.ok(superseded.messages.includes('学生已创建'),'a successful creation must be acknowledged');

  const switched=harness(),creating=switched.submit();switched.requests[0].resolve({id:'new'});await drain();
  switched.state.authEpoch++;switched.requests[1].resolve([student('new','新学生')]);await creating;
  assert.equal(switched.node('#student-dialog').open,true,'an old account response must not change the new account UI');
  assert.ok(!switched.messages.includes('学生已创建'));

  const removed=harness();removed.state.students=[student('a','待删除学生')];
  const previous=removed.context.loadStudents(),deleting=removed.remove('a');
  removed.requests[1].resolve({});await drain();
  removed.requests[2].resolve([]);await drain();removed.requests[3].resolve();await deleting;
  removed.requests[0].resolve([student('a','待删除学生')]);await previous;
  assert.equal(removed.state.students.length,0,'an older list must not restore a deleted student');

  const epoch=harness(),pending=epoch.context.loadStudents();epoch.state.authEpoch++;
  epoch.requests[0].resolve([student('private','旧账号')]);await pending;
  assert.equal(epoch.state.students.length,0);assert.equal(epoch.node('#students-list').innerHTML,'');

  const refresh=harness();refresh.node('#student-select').value='a';refresh.node('#job-student-filter').value='b';
  const ordinary=refresh.context.loadStudents();refresh.requests[0].resolve([student('a','甲'),student('b','乙')]);await ordinary;
  assert.equal(refresh.node('#student-select').value,'a');assert.equal(refresh.node('#job-student-filter').value,'b');

  const history=harness();history.state.students=[student('a','待删除学生')];
  const delayed=history.context.loadHistory('a'),deletion=history.remove('a');
  history.requests[1].resolve({});await drain();
  assert.equal(history.state.history,null);assert.equal(history.node('#student-history').hidden,true);
  history.requests[0].resolve({items:[{id:'旧作业'}],total:1});await delayed;
  assert.equal(history.node('#student-history').hidden,true,'history response must be invalidated immediately after DELETE');
  history.requests[2].resolve([]);await drain();
  assert.equal(history.requests[3].url,'loadJobs');assert.equal(history.node('#student-history').hidden,true);
  history.requests[3].resolve();await deletion;

  const failure=harness();failure.state.students=[student('a','学生')];failure.state.history={studentId:'a',page:1};
  failure.node('#student-history').hidden=false;
  const failed=failure.remove('a');failure.requests[0].reject(new Error('删除失败'));await failed;
  assert.equal(failure.node('#student-history').hidden,false);assert.equal(failure.state.history.studentId,'a');
  assert.equal(failure.messages[0],'删除失败');

  // Creating a student while upload is submission-locked must NOT overwrite #student-select or submitKey.
  const locked=harness();
  locked.state.students=[student('a','原学生')];
  locked.node('#student-select').value='a';
  locked.state.submission={form:{}};
  locked.state.submitKey='frozen-submit-key';
  const addLocked=locked.submit();
  locked.requests[0].resolve({id:'b'});await drain();
  locked.requests[1].resolve([student('a','原学生'),student('b','新建学生')]);await addLocked;
  assert.equal(locked.node('#student-select').value,'a','locked upload must keep original student selected');
  assert.equal(locked.state.submitKey,'frozen-submit-key','locked upload must preserve submitKey');

  // Student analytics drawer guards: cross-student mismatch falls back to full renderHistoryView & stale mistakePoint resets.
  const ana=harness();
  const StudentAnalytics=require('../static/student-analytics.js');
  ana.context.AutoGradeStudentAnalytics=StudentAnalytics;
  vm.runInContext(section('function renderHistoryView()', 'async function loadHistory('),ana.context);
  ana.state.students=[student('stuA','学生A'),student('stuB','学生B')];
  ana.state.history={studentId:'stuA',items:[],total:0,page:1};
  ana.context.renderHistoryView();
  assert.equal(ana.node('#student-history').dataset.studentId,'stuA');
  // Switch state.history to stuB while DOM still holds stuA's header -> renderAnalyticsPanel must return false!
  ana.state.history={studentId:'stuB',items:[],total:0,page:1};
  ana.state.mistakePoint='已删除知识点';
  assert.equal(ana.context.renderAnalyticsPanel(),false,'must not paint stuB analytics into stuA drawer');
  const loadingB=ana.context.loadStudentAnalytics('stuB');
  ana.requests[0].resolve({student:{id:'stuB',name:'学生B',grade:'一年级'},summary:{confirmed_jobs:1,accuracy_pct:50,total_questions:2,incorrect:1,blank:0},weak_points:[{knowledge_point:'解方程',wrong_count:1,total_count:2,error_rate_pct:50}],mistakes:[{job_id:'j1',question_id:'q1',day:'2026-12-04',number:'1',question:'x+1=2',student_answer:'3',expected_answer:'1',status:'incorrect',knowledge_point:'解方程',explanation:''}]});
  await loadingB;
  assert.equal(ana.state.mistakePoint,'','stale mistakePoint missing from new weak_points must clear so copy works');
  assert.equal(ana.node('#student-history').dataset.studentId,'stuB','loading stuB analytics must switch full drawer to stuB');

  // clearPrivateState must reset filter pill state, upload progress/meter, and #nav-count.
  const filterBtns=[
    {dataset:{filter:'pending'},classes:new Set(),attrs:{},classList:{toggle(k,f){f?this.s.add(k):this.s.delete(k);},s:null},setAttribute(k,v){this.attrs[k]=v;}},
    {dataset:{filter:'confirmed'},classes:new Set(['active']),attrs:{'aria-pressed':'true'},classList:{toggle(k,f){f?this.s.add(k):this.s.delete(k);},s:null},setAttribute(k,v){this.attrs[k]=v;}},
  ];
  filterBtns.forEach(b=>{b.classList.s=b.classes;});
  const privNodes=new Map();
  const privNode=sel=>{
    if(!privNodes.has(sel))privNodes.set(sel,{hidden:false,value:42,textContent:'遗留错误',innerHTML:'x',width:10,height:10,dataset:{studentId:'old'},reset(){},replaceChildren(){this.innerHTML='';},removeAttribute(){},close(){}});
    return privNodes.get(sel);
  };
  const privCtx=vm.createContext({
    state:{authEpoch:0,generation:0,listRequest:0,historyRequest:0,analyticsRequest:0,uploadPapersRequest:0,files:[],originals:[],filter:'confirmed',user:{user_id:'u1'}},
    $:privNode,$$:sel=>sel==='[data-filter]'?filterBtns:[],
    document:{body:{classList:{remove(){}}}},
    AutoGradeDiagrams:{close(){}},discardPhoto(){},renderPhotos(){},renderOriginals(){},updateUploadState(){},
    clearTimeout(){},imageOpenSerial:0,imagePhoto:null,imageQuestion:null,cropSelection:null,cropStart:null,
  });
  vm.runInContext(section('function clearPrivateState()', 'async function start()'),privCtx);
  privCtx.clearPrivateState();
  assert.equal(filterBtns[0].classes.has('active'),true,'pending filter pill restored on clearPrivateState');
  assert.equal(filterBtns[0].attrs['aria-pressed'],'true');
  assert.equal(filterBtns[1].classes.has('active'),false,'confirmed filter pill cleared on clearPrivateState');
  assert.equal(filterBtns[1].attrs['aria-pressed'],'false');
  assert.equal(privNode('#upload-progress').hidden,true,'upload-progress hidden on logout');
  assert.equal(privNode('#upload-progress').textContent,'','upload-progress text cleared on logout');
  assert.equal(privNode('#upload-meter').hidden,true,'upload-meter hidden on logout');
  assert.equal(privNode('#upload-meter').value,0);
  assert.equal(privNode('#nav-count').textContent,'0','sidebar nav count reset on logout');
  assert.equal(privNode('#student-history').dataset.studentId,undefined,'student-history studentId cleared on logout');

  console.log('Student list ordering, account isolation, selection and deletion history: OK');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
