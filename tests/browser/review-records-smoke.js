// Exercise record updates with production UI and synthetic data only.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
const shots=path.join(root,'test-results/browser');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml'};
const job={
  id:'records-review',student_name:'记录回归',grade:'四年级',day:'2026-10-27',status:'review',revision:4,feedback_revision:4,reviewed:false,
  error:null,teacher_notes:'',feedback:'',evidence:[],calls:[],materials:[],photos:[{id:'photo',page:1,recognized:true,material_id:null}],
  result:{
    questions:Array.from({length:3},(_,i)=>({id:'q'+i,number:String(i+1),page:1,question:'2+3',student_answer:'5',expected_answer:'5',status:'correct',explanation:'计算正确',knowledge_point:'加法',reviewed:true,judgment_pending:false})),
    observations:['关联观察','无关观察'],warnings:['两题共用疑问','需要补图的疑问','全局核对提示'],image_notes:[],notes_pending:true,
    note_links:{
      'observation:关联观察':{scope:'questions',question_ids:['q0'],checked:true,superseded:false},
      'observation:无关观察':{scope:'questions',question_ids:['q2'],checked:true,superseded:false},
      'warning:两题共用疑问':{scope:'questions',question_ids:['q0','q1'],checked:true},
      'warning:需要补图的疑问':{scope:'questions',question_ids:['q0'],checked:true},
      'warning:全局核对提示':{scope:'all',question_ids:[],checked:false}
    },warning_states:{'两题共用疑问':'resolved','需要补图的疑问':'needs_photo','全局核对提示':'pending'}
  }
};
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost'),file=path.resolve(root,'.'+url.pathname);
  if(!url.pathname.startsWith('/static/')||!file.startsWith(path.join(root,'static')+path.sep)){res.writeHead(404);res.end();return;}
  try{const body=await fs.readFile(file);res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'});res.end(body);}
  catch{res.writeHead(404);res.end();}
});
async function run(){
  await fs.mkdir(shots,{recursive:true});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});
  const errors=[],writes=[];
  try{
    for(const size of [{width:1280,height:900,name:'desktop'}]){
      const page=await browser.newPage({viewport:{width:size.width,height:size.height}});
      page.on('pageerror',error=>errors.push(error.message));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.route('**/api/**',route=>{
        const req=route.request(),ep=new URL(req.url()).pathname;
        if(req.method()!=='GET')writes.push(req.method()+' '+ep);
        const body=ep==='/api/me'?{user:{user_id:'offline',display_name:'离线教师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true}:
          ep==='/api/students'?[]:ep==='/api/jobs'?{items:[],total:0,counts:{pending:1,needs_attention:1,processing:0,confirmed_today:0}}:ep==='/api/jobs/records-review'?job:null;
        return route.fulfill({status:body===null?404:200,contentType:'application/json',body:JSON.stringify(body||{detail:'No API writes in record regression'})});
      });
      await page.route('**/images/**',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1400"><rect width="1000" height="1400" fill="white"/></svg>'}));
      await page.goto('http://127.0.0.1:'+server.address().port+'/static/index.html#review/records-review');
      await page.locator('.review-actions').waitFor();
      await page.locator('#review-records > summary').click();
      const unrelated=page.locator('[data-note-key="observation:无关观察"]');
      const association=unrelated.locator('.note-association');
      await association.locator(':scope > summary').click();
      await association.locator('[data-note-question="q2"]').uncheck();
      await association.locator('[data-note-question="q1"]').check();
      await page.locator('#review-jump-select').selectOption('1');
      const noteTools=page.locator('[data-question="1"] .question-advanced');if(!(await noteTools.evaluate(el=>el.open)))await noteTools.locator(':scope > summary').click();
       const history=page.locator('[data-question="1"] .related-note-history');
      await history.locator(':scope > summary').click();
      const general=page.locator('.general-warning-list');
      await general.locator(':scope > summary').click();
      await page.locator('#review-jump-select').selectOption('0');
      const first=page.locator('[data-question="0"]');
      await first.locator('.question-editor > summary').click();
      await first.locator('.question-extra-fields > summary').click();
      await first.locator('[data-field="knowledge_point"]').fill('新的知识点');
      assert.equal(await association.evaluate(node=>node.open),true,'unrelated record association stays open');
      assert.equal(await association.locator('[data-note-question="q1"]').isChecked(),true,'unsaved association survives a question edit');
      assert.equal(await history.evaluate(node=>node.open),true,'unchanged question history stays open');
      assert.equal(await general.evaluate(node=>node.open),true,'unchanged general warnings stay open');
      const draftKey='autograde.review-draft:offline:records-review';
      await page.waitForFunction(key=>{const raw=localStorage.getItem(key);return raw&&JSON.parse(raw).result.note_links['observation:无关观察'].question_ids.join(',')==='q1';},draftKey);
      const shared=page.locator('[data-note-key="warning:两题共用疑问"] [data-warning-index]');
      const photo=page.locator('[data-note-key="warning:需要补图的疑问"] [data-warning-index]');
      const answer=first.locator('[data-field="student_answer"]');
      const textToggle=answer.locator('..').locator('.math-text-toggle');
      await textToggle.waitFor({state:'visible'});await textToggle.click();await answer.fill('6');
      assert.equal(await shared.inputValue(),'on_confirm','editing answer reopens a resolved shared warning');
      assert.equal(await shared.locator('option[value="on_confirm"]').count(),1,'new automatic choice is present');
      assert.equal(await page.locator('[data-question] [data-warning-index]').count(),0,'question cards show reminders without record-management controls');
      assert.match(await page.locator('[data-question="1"] [data-related-notes]').textContent(),/两题共用疑问/,'shared reminder is still accessible from its question');
      assert.equal(await photo.inputValue(),'needs_photo','explicit photo request survives answer edits');
      assert.equal(await page.locator('[data-note-key="observation:关联观察"] [data-note-use]').isChecked(),false,'old observation becomes archival');
      assert.equal(await unrelated.locator('[data-note-use]').isChecked(),true,'unrelated observation remains usable');
      await first.locator('[data-field="status"]').selectOption('uncertain');
      assert.equal(await shared.inputValue(),'pending','uncertain linked question prevents automatic resolution');
      assert.equal(await shared.locator('option[value="on_confirm"]').count(),0,'stale automatic choice is removed');
      assert.equal(await photo.inputValue(),'needs_photo');
      await shared.selectOption('resolved');
      assert.equal(await shared.inputValue(),'resolved','advanced reminder controls still allow resolving the note');
      assert.equal(await association.evaluate(node=>node.open),true,'affected warning updates preserve unrelated association DOM');
      await page.locator('.warning-editor > summary').click();
      await page.locator('#warnings').fill(job.result.warnings.join('\n')+'\n新增疑问');
      assert.equal(await page.locator('[data-note-key="warning:新增疑问"]').count(),1,'new text creates its record row');
      await page.locator('#warnings').fill(job.result.warnings.join('\n'));
      assert.equal(await page.locator('[data-note-key="warning:新增疑问"]').count(),0,'removed text removes its record row');
      await association.locator(':scope > summary').click();
      assert.equal(await association.locator('[data-note-question="q1"]').isChecked(),true,'intentional text rebuild retains associations');
      await page.screenshot({path:path.join(shots,'review-records-'+size.name+'.png')});
      await page.close();
    }
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[],'local record changes never invoke a paid or write API');
    console.log('Chromium record associations, shared warnings and stable panels: PASS');
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
run().catch(error=>{console.error(error);process.exitCode=1;server.close();});
