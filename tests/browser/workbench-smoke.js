// Chromium workbench regression with synthetic API responses only.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml'};
const server=http.createServer(async(req,res)=>{
  const name=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
  if(!name.startsWith(path.join(root,'static')+path.sep)){res.writeHead(404);return res.end();}
  try{res.writeHead(200,{'content-type':types[path.extname(name)]||'application/octet-stream'});res.end(await fs.readFile(name));}catch{res.writeHead(404);res.end();}
});
const makeJob=(reviewed=false)=>({id:'workbench',student_name:'小明',grade:'四年级',day:'2026-10-18',status:'review',revision:1,feedback_revision:1,reviewed,error:null,teacher_notes:'',feedback:'已有回复',evidence:[],calls:[],photos:[{id:'photo1',page:1,recognized:true,material_id:null}],materials:[],result:{questions:[
  {id:'q1',number:'1',page:1,question:'1+1',student_answer:'1',expected_answer:'2',status:'incorrect',explanation:'错误',knowledge_point:'加法',reviewed,judgment_pending:false,bbox:{x:.2,y:.2,width:.4,height:.2}},
  {id:'q2',number:'2',page:1,question:'2+2',student_answer:'',expected_answer:'4',status:'blank',explanation:'未作答',knowledge_point:'加法',reviewed,judgment_pending:false,bbox:{x:.1,y:.5,width:.5,height:.2}},
  {id:'q3',number:'3',page:1,question:'3+3',student_answer:'?',expected_answer:'6',status:'uncertain',explanation:'不清楚',knowledge_point:'加法',reviewed,judgment_pending:false}
],observations:[],warnings:[],note_links:{},warning_states:{},image_notes:[],notes_pending:false}});

async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});
  try{
    async function setup(reviewed=false,width=1280,status='review'){
      const page=await browser.newPage({viewport:{width,height:844}}),requests=[],errors=[],job=makeJob(reviewed);
      job.status=status;
      page.on('pageerror',error=>errors.push(error.message));
      let release;
      await page.route('**/api/**',async route=>{
        const req=route.request(),endpoint=new URL(req.url()).pathname;
        if(req.method()==='DELETE'){
          requests.push({endpoint,method:'DELETE'});
          return route.fulfill({status:200,contentType:'application/json',body:'{"ok":true}'});
        }
        if(req.method()==='PUT'){
          const body=req.postDataJSON();requests.push({endpoint,body});
          if(endpoint.endsWith('/review')){
            if(release)await release.promise;
            job.result=body.result;job.teacher_notes=body.teacher_notes;
            for(const q of job.result.questions)if(body.confirm_questions?.includes(q.id))q.reviewed=true;
            job.revision++;
          }else if(endpoint.endsWith('/feedback')){job.feedback=body.feedback;job.feedback_revision=job.revision;}
        }
        const body=endpoint==='/api/me'?{user:{user_id:'offline',display_name:'老师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true}:endpoint==='/api/students'?[]:endpoint==='/api/jobs'?{items:[],total:0,counts:{pending:1,needs_attention:1,processing:0,confirmed_today:0}}:endpoint.startsWith('/api/jobs/workbench')?job:null;
        await route.fulfill({status:body===null?404:200,contentType:'application/json',body:JSON.stringify(body??{})});
      });
      await page.route('**/images/**',route=>route.fulfill({status:200,contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1400"><rect width="1000" height="1400" fill="white"/></svg>'}));
      await page.goto(`http://127.0.0.1:${server.address().port}/static/index.html#review/workbench`);
      await page.locator('.review-actions').waitFor({state:'attached'});
      return {page,job,requests,errors,hold(){let resolve;const promise=new Promise(r=>resolve=r);release={promise,resolve};return resolve;}};
    }
    {
      const {page,errors}=await setup(false,390);
      const view=page.locator('#review-view');
      await page.waitForFunction(()=>document.querySelector('#review-view')?.dataset.mobileStage==='questions');
      assert.equal(await page.locator('body.in-mobile-review').count(),1,'review hides global mobile navigation');
      assert.equal(await page.locator('.bottom-nav').isVisible(),false,'mobile global nav is hidden');
      assert.equal(await page.locator('[data-mobile-active]').count(),1,'only one question is active');
      for(const width of [320,390]){
        await page.setViewportSize({width,height:844});
        const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
        assert(overflow<=2,`mobile focus must not horizontally overflow at ${width}px: ${overflow}`);
      }
      await fs.mkdir(path.join(root,'test-results/browser'),{recursive:true});
      await page.screenshot({path:path.join(root,'test-results/browser/mobile-focused-question.png'),fullPage:true});
      assert.equal(await page.locator('[data-question="2"]').isVisible(),true,'uncertain question receives initial focus');
      assert.equal(await page.locator('[data-question="2"] .question-photo-shortcut').isVisible(),true,
        '没有定位框的疑问题可以直接查看原始照片');
      assert.equal(await page.locator('[data-question="2"] .question-advanced [data-image-question]').count(),0,
        '原图入口不应在高级工具里重复出现');
      assert.equal(await page.locator('.review-task-heading h2').isVisible(),false,'手机端不重复显示核对题目标题');
      assert.equal(await page.locator('[data-question="2"] [data-edit-question]').count(),1,'每题只有一个文字编辑入口');
      assert.equal(await page.locator('[data-question="2"] [data-redpen-question]').isVisible(),true,'红笔入口无需展开高级工具');
      // 第1、2题虽然不属于最急需的无法判定，但都应能从题卡直接核对原图。
      await page.locator('#mobile-review-select').selectOption('1');
      assert.equal(await page.locator('[data-question="1"] > .question-body > .question-photo-shortcut').count(),0,
        '有定位框时主区域不添加重复的原图快捷按钮');
      assert.equal(await page.locator('[data-question="1"] .question-crop').count(),1,
        '未作答题保留局部原图；高级工具仍可按需查看整页');
      await page.locator('#mobile-review-select').selectOption('2');
      await page.locator('[data-question="2"] .question-photo-shortcut').click();
      assert.equal(await page.locator('#image-dialog').evaluate(dialog=>dialog.open),true);
      await page.locator('#image-dialog [data-close="image-dialog"]').click();
      assert.equal(await page.locator('[data-question="0"]').isVisible(),false,'other question is hidden');
      await page.locator('[data-mobile-step="1"]').click();
      assert.equal(await page.locator('[data-question="0"]').isVisible(),true,'next moves to adjacent question');
      const positioned=await page.locator('[data-question="0"]').evaluate(card=>{
        const toolbar=document.querySelector('.mobile-review-toolbar').getBoundingClientRect();
        return {top:card.getBoundingClientRect().top,toolbarBottom:toolbar.bottom};
      });
      assert(positioned.top>=positioned.toolbarBottom-2,
        '跳题后题卡不应被吸顶工具栏遮挡：'+JSON.stringify(positioned));
      await page.locator('#mobile-review-select').selectOption('1');
      assert.equal(await page.locator('[data-question="1"]').isVisible(),true,'mobile question picker navigates');
      assert.equal(await page.locator('.mobile-review-save').isHidden(),true,
        '仅切换题目不得产生未保存草稿');
      assert.equal(await page.locator('[data-action="save-all"]').last().isHidden(),true,
        '旧桌面保存动作也不得被导航激活');
      await page.locator('[data-mobile-stage="feedback"]').first().click();
      assert.equal(await view.getAttribute('data-mobile-stage'),'questions','unresolved AI uncertainty blocks feedback');
      const notice=await page.locator('#toast').evaluate(el=>{
        const box=el.getBoundingClientRect();
        return {visible:!el.hidden,top:box.top,bottom:box.bottom,height:window.innerHeight};
      });
      assert.equal(notice.visible,true,'拒绝提前进入回复时需要明确提示');
      assert(notice.top>=0&&notice.bottom<=notice.height,
        '手机核题阶段的提示必须完整出现在屏幕内：'+JSON.stringify(notice));
      await page.locator('#mobile-review-select').selectOption('2');
      await page.locator('[data-question="2"] .verdict-uncertain-pair [data-verdict="correct"]').click();
      await page.waitForFunction(()=>document.querySelector('[data-question="2"] .verdict-primary')&&!document.querySelector('[data-question="2"] .verdict-primary').hidden&&!document.querySelector('[data-question="2"] .verdict-primary').disabled);
      for(const index of [0,1]){
        await page.locator('#mobile-review-select').selectOption(String(index));
        await page.locator(`[data-question="${index}"] .verdict-primary`).click();
        await page.waitForFunction(i=>document.querySelector(`[data-question="${i}"] .verdict-primary`)?.textContent?.includes('再次确认'),index);
      }
      await page.locator('.mobile-review-continue').click();
      assert.equal(await view.getAttribute('data-mobile-stage'),'feedback','review advances to reply stage');
      assert.equal(await page.locator('#feedback').isVisible(),true);
      await page.screenshot({path:path.join(root,'test-results/browser/mobile-feedback-stage.png'),fullPage:true});
      assert.equal(await page.locator('[data-question="0"]').isVisible(),false);
      assert.deepEqual(errors,[],'mobile review produced no exceptions');
      await page.close();
    }
    {
      const {page,job,requests,errors}=await setup(false,390);
      assert.equal(await page.locator('#mobile-review-select').inputValue(),'2');
      assert.equal(await page.locator('#review-view').getAttribute('data-review-nav-index'),'2','首次聚焦与公共题目索引一致');
      assert.equal(await page.locator('#review-jump-select').inputValue(),'2','桌面和手机选题控件保持一致');
      await page.locator('[data-question="2"] .question-advanced > summary').click();
      await page.locator('[data-question="2"] [data-delete-question]').click();
      await page.locator('#confirm-dialog-ok').click();
      await page.waitForFunction(()=>document.querySelector('#mobile-review-select').value==='1');
      assert.equal(await page.locator('#mobile-review-select').inputValue(),'1','首次进入直接删除最后一题后选择相邻题');
      assert.equal(await page.locator('[data-mobile-active]').getAttribute('data-question'),'1');
      assert.equal(await page.locator('[data-mobile-active] > summary strong').innerText(),'2');
      assert.equal(job.result.questions.length,3,'删题仍只保存在草稿');
      assert.equal(requests.length,0,'选题和删题不自动发起保存');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    for(const width of [320,390,768,1280]){
      const {page,job,requests,errors}=await setup(false,width);
      const management=page.locator('.review-question-utilities');
      await management.locator(':scope > summary').click();
      assert.equal(await management.locator('[data-action="delete"]').isVisible(),true,'查看或编辑时顶部作业管理可删除整份作业');
      await management.locator(':scope > summary').click();
      await page.locator(width<=900?'#mobile-review-select':'#review-jump-select').selectOption('2');
      const card=page.locator('[data-question="2"]'),remove=card.locator('[data-delete-question]');
      assert.equal(await card.locator('.question-advanced').evaluate(el=>el.open),false);
      assert.equal(await remove.isVisible(),false,'删除本题收纳在更多工具中避免误触');
      const controls=await card.locator('.question-correction-tools').evaluate(el=>[el.querySelector('[data-edit-question]'),el.querySelector('[data-redpen-question]')].map(button=>{
        const box=button.getBoundingClientRect(),css=getComputedStyle(button);
        return {top:box.top,width:box.width,height:box.height,border:parseFloat(css.borderTopWidth),radius:parseFloat(css.borderTopLeftRadius)};
      }));
      assert(controls.every(control=>control.width>=44&&control.height>=44&&control.border>=1&&control.radius>=8),'更正文字与看图红笔均满足触控尺寸与圆角描边');
      assert(Math.max(...controls.map(c=>c.top))-Math.min(...controls.map(c=>c.top))<=1,'两个主工具按钮顶部对齐');
      assert(Math.max(...controls.map(c=>c.height))-Math.min(...controls.map(c=>c.height))<=1,'两个主工具按钮等高');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'窄屏操作栏不溢出');
      await card.locator('.question-advanced > summary').click();
      assert.equal(await remove.isVisible(),true,'展开更多工具后可删除本题');
      const box=await remove.boundingBox();
      assert(box.width>=44&&box.height>=44,'删除触控区域至少 44×44');
      await remove.click();
      assert.match(await page.locator('#confirm-dialog-message').innerText(),/第1页.*3.*作业照片会保留/,'确认框明确页码、题号和照片保留');
      await page.locator('#confirm-dialog-cancel').click();
      assert.equal(await page.locator('[data-question]').count(),3,'取消删除保留全部题目');
      assert.equal(requests.length,0);
      await card.locator('[data-edit-question]').click();
      await card.locator('[data-field="student_answer"]').fill('待核对的作答');
      assert.equal(await remove.isVisible(),true,'编辑表单展开后更多工具内仍可删除本题');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'展开编辑后操作栏仍不溢出');
      await remove.click();
      await page.locator('#confirm-dialog[open]').waitFor();
      await page.locator('#confirm-dialog-cancel').click();
      assert.equal(await card.locator('[data-field="student_answer"]').inputValue(),'待核对的作答','取消删除不丢编辑内容');
      await remove.click();
      await page.locator('#confirm-dialog-ok').click();
      await page.locator('[data-question="2"]').waitFor({state:'detached'});
      assert.equal(await page.locator('[data-question]').count(),2);
      assert.equal(await page.locator('[data-question="1"] > summary').evaluate(el=>document.activeElement===el),true,'删除后焦点停在相邻题目');
      assert.equal(job.result.questions.length,3,'确认删除仅修改草稿');
      assert.match(await page.locator('#toast').innerText(),/保存后生效/);
      const saved=page.waitForResponse(response=>response.url().endsWith('/review')&&response.request().method()==='PUT');
      await page.locator(width<=900?'.mobile-review-save':'.review-actions [data-action="save-all"]').click();
      await saved;
      await page.waitForFunction(()=>!document.querySelector('#review-jump-select').disabled);
      assert.deepEqual(job.result.questions.map(q=>q.id),['q1','q2'],'保存只删除指定题目');
      assert.equal(job.photos.length,1,'删除题目保留作业照片');
      assert.deepEqual(requests.map(r=>r.endpoint),['/api/jobs/workbench/review'],'删题不调用模型或删除整份作业');
      if(width===390){
        await page.locator('#mobile-review-select').selectOption('1');
        await page.locator('[data-question="1"] .question-advanced > summary').click();
        await page.locator('[data-question="1"] [data-delete-question]').click();
        await page.locator('#confirm-dialog-ok').click();
        await page.locator('[data-question="1"]').waitFor({state:'detached'});
        await page.locator('[data-question="0"] .question-advanced > summary').click();
        await page.locator('[data-question="0"] [data-delete-question]').click();
        assert.equal(await page.locator('[data-question]').count(),1,'最后一道题不能删除');
        assert.match(await page.locator('#toast').innerText(),/至少保留一道题/);
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
    for(const width of [390,1280]){
      const {page,requests,errors}=await setup(false,width);
      await page.locator(width<=900?'#mobile-review-select':'#review-jump-select').selectOption('2');
      const card=page.locator('[data-question="2"]'),management=page.locator('.review-question-utilities');
      const remove=management.locator('[data-action="delete"]');
      await management.locator(':scope > summary').click();
      await remove.click();
      assert.match(await page.locator('#confirm-dialog-message').innerText(),/小明.*整份作业.*所有题目、照片和家长回复.*不能撤销/,'整份删除确认明确学生和删除范围');
      await page.locator('#confirm-dialog-cancel').click();
      assert.equal(requests.length,0,'取消整份删除不写服务器');
      await management.locator(':scope > summary').click();
      await card.locator('[data-edit-question]').click();
      await card.locator('[data-field="student_answer"]').fill('取消整份删除后仍保留的作答');
      await page.waitForFunction(()=>JSON.parse(localStorage.getItem('autograde.review-draft:offline:workbench')||'null')?.result.questions[2].student_answer==='取消整份删除后仍保留的作答');
      await management.locator(':scope > summary').click();
      await remove.click();
      await page.locator('#confirm-dialog[open]').waitFor();
      await page.locator('#confirm-dialog-cancel').click();
      assert.equal(await card.locator('[data-field="student_answer"]').inputValue(),'取消整份删除后仍保留的作答');
      assert.equal(requests.length,0);
      await remove.click();
      await page.locator('#confirm-dialog-ok').click();
      await page.waitForFunction(()=>location.hash==='#queue');
      assert.deepEqual(requests,[{endpoint:'/api/jobs/workbench',method:'DELETE'}],'确认后只删除当前整份作业，不额外保存或调用模型');
      assert.equal(await page.evaluate(()=>localStorage.getItem('autograde.review-draft:offline:workbench')),null,'成功删除整份作业后清理本机草稿');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    {
      const {page,errors}=await setup(true,1280);
      await page.locator('.other-questions > summary').click();
      await page.locator('[data-question="2"] > summary').click();
      assert.equal(await page.locator('#review-jump-select').inputValue(),'2');
      assert.equal(await page.locator('#mobile-review-select').inputValue(),'2');
      await page.setViewportSize({width:390,height:844});
      assert.equal(await page.locator('[data-mobile-active]').getAttribute('data-question'),'2','跨屏切换继续查看同一道题');
      assert.equal(await page.locator('[data-question="2"]').isVisible(),true);
      assert.equal(await page.locator('.mobile-review-save').isHidden(),true,'跨屏导航不产生草稿');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    {
      const {page,requests,errors}=await setup(true,390);
      await page.locator('#mobile-review-select').selectOption('2');
      assert.equal(await page.locator('.mobile-review-continue').isVisible(),true);
      const card=page.locator('[data-question="2"]');
      await card.locator('[data-edit-question]').click();
      await card.locator('[data-field="student_answer"]').fill('仍看不清');
      assert.match(await page.locator('[data-mobile-progress]').innerText(),/1题需处理/);
      assert.doesNotMatch(await page.locator('[data-mobile-progress]').innerText(),/重点题已核对/);
      assert.equal(await page.locator('.mobile-review-continue').isVisible(),false,'编辑立即收起完成入口');
      assert.equal(requests.length,0,'修改作答只更新草稿与展示状态');
      await card.locator('.verdict-choice > summary').click();
      await card.locator('.verdict-choice [data-verdict="uncertain"]').click();
      await page.waitForFunction(()=>{const button=document.querySelector('[data-question="2"] .verdict-primary');return !button.hidden&&!button.disabled&&button.textContent.includes('再次确认');});
      assert.equal(await card.evaluate(el=>el.open),true,'手机末题保持展开');
      assert.equal(await card.locator(':scope > summary').evaluate(el=>document.activeElement===el),true,'确认末题后焦点回到题卡摘要');
      assert.match(await page.locator('[data-mobile-progress]').innerText(),/重点题已核对/);
      assert.equal(await page.locator('.mobile-review-continue').isVisible(),true);
      assert.deepEqual(requests.map(r=>r.endpoint),['/api/jobs/workbench/review']);
      assert.deepEqual(errors,[]);
      await page.close();
    }
    for(const width of [390,1280]){
      const {page,requests,job,errors}=await setup(true,width);
      await page.locator(width===390?'#mobile-review-select':'#review-jump-select').selectOption('0');
      const card=page.locator('[data-question="0"]'),editor=card.locator('.question-editor');
      const edit=card.locator('[data-edit-question]'),primary=card.locator('.verdict-primary');
      const menu=card.locator('.verdict-choice'),status=editor.locator('[data-field="status"]');
      assert.equal(await card.locator('[data-redpen-question]').isVisible(),true,'红笔可从题卡直接进入');
      assert.equal(await card.locator('.question-advanced').evaluate(el=>el.open),false);
      await edit.click();
      await editor.locator('.question-extra-fields>summary').click();
      for(const value of ['correct','incorrect']){
        await status.selectOption(value);
        assert.equal(await primary.getAttribute('data-verdict'),value,'主按钮采用当前草稿判定');
        await menu.locator(':scope > summary').click();
        assert.equal(await menu.locator(`[data-verdict="${value}"]`).isHidden(),true,'菜单不重复当前判定');
        const other=value==='correct'?'incorrect':'correct';
        assert.equal(await menu.locator(`[data-verdict="${other}"]`).isVisible(),true,'编辑后仍可快速改回另一判定');
        await menu.locator(':scope > summary').click();
      }
      await edit.click();
      assert.equal(await editor.evaluate(el=>el.open),false,'唯一编辑入口也能收起表单');
      await edit.click();
      assert.equal(await status.inputValue(),'incorrect','收起重开保留未保存的更正');
      assert.equal(await editor.locator('[data-field]').count(),6,'重开不重复挂载字段');
      assert.equal(requests.length,0,'展开与更正仅保留草稿，不自动调用 API');
      await menu.locator(':scope > summary').click();
      await menu.locator('[data-verdict="correct"]').click();
      await page.waitForFunction(()=>!document.querySelector('[data-question="0"] .verdict-primary').disabled);
      assert.equal(job.result.questions[0].status,'correct');
      assert.deepEqual(requests.map(r=>r.endpoint),['/api/jobs/workbench/review']);
      assert.equal(requests[0].body.result.questions[0].status,'correct','保存采用老师最后选择的判定');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    {
      const {page,errors}=await setup(true,390,'review');
      await page.locator('.mobile-review-switch [data-mobile-stage="feedback"]').click();
      await page.locator('#feedback').fill('只修改家长回复的本地草稿');
      assert.equal(await page.locator('[data-action="save-all"]').last().isVisible(),true,
        '回复阶段仍可看到原来的保存入口');
      await page.locator('.mobile-review-switch [data-mobile-stage="questions"]').click();
      assert.equal(await page.locator('.mobile-review-save').isHidden(),true,
        '只修改回复不应在题目阶段出现误导性的保存按钮');
      await page.locator('.mobile-review-switch [data-mobile-stage="feedback"]').click();
      assert.equal(await page.locator('#feedback').inputValue(),'只修改家长回复的本地草稿',
        '切换阶段不会丢失回复文本');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    {
      const {page,job,errors}=await setup(false,390,'confirmed');
      job.feedback_revision=0; // 模拟归档记录发生版本变化，且仍有题目待核对。
      await page.reload();
      await page.waitForFunction(()=>document.querySelector('#review-view')?.dataset.mobileStage==='feedback');
      assert.equal(await page.locator('[data-primary-review]').getAttribute('data-action'),'focus-question');
      await page.locator('[data-primary-review]').click();
      assert.equal(await page.locator('#review-view').getAttribute('data-mobile-stage'),'questions',
        '底部处理题目动作必须离开家长回复阶段');
      assert.equal(await page.locator('[data-question="2"]').isVisible(),true,
        '待核对题卡必须在移动端可见');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    {
      const {page,errors}=await setup(true,390,'confirmed');
      const view=page.locator('#review-view');
      await page.waitForFunction(()=>document.querySelector('#review-view')?.dataset.mobileStage==='feedback');
      assert.equal(await page.locator('#feedback').isVisible(),true,'已归档作业首次进入显示家长回复');
      await page.locator('.mobile-review-switch [data-mobile-stage="questions"]').click();
      assert.equal(await view.getAttribute('data-mobile-stage'),'questions',
        '已归档作业可以回看原题，而不是被强行跳回家长回复');
      assert.equal(await page.locator('[data-mobile-active]').count(),1);
      await page.locator('.mobile-review-switch [data-mobile-stage="feedback"]').click();
      assert.equal(await view.getAttribute('data-mobile-stage'),'feedback');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    {
      const {page,job,errors}=await setup(false,390);
      job.result.questions[0].bbox=null;
      await page.reload();
      await page.waitForFunction(()=>document.querySelector('#review-view')?.dataset.mobileStage==='questions');
      await page.locator('#mobile-review-select').selectOption('0');
      assert.equal(await page.locator('[data-question="0"] .question-photo-shortcut').isVisible(),true,
        '没有定位框的错误题应直接提供原图核对');
      await page.locator('[data-question="0"] .question-photo-shortcut').click();
      assert.equal(await page.locator('#image-dialog').evaluate(el=>el.open),true);
      await page.locator('#image-dialog [data-close="image-dialog"]').click();
      assert.deepEqual(errors,[]);
      await page.close();
    }
    {
      const {page,job,errors}=await setup(false,390);
      const key='warning:页面识别提醒';
      job.result.warnings=['页面识别提醒'];
      job.result.note_links={[key]:{scope:'questions',question_ids:['q3'],checked:true,superseded:false}};
      job.result.warning_states={'页面识别提醒':'resolved'};
      await page.reload();
      await page.locator('#mobile-review-select').selectOption('2');
      await page.locator('[data-question="2"] .question-advanced>summary').click();
      await page.locator('[data-question="2"] .related-note-history>summary').click();
      await page.locator('[data-question="2"] [data-edit-note]').click();
      assert.equal(await page.locator('#review-view').getAttribute('data-mobile-stage'),'notes',
        '编辑识别记录时切换到移动端记录视图');
      assert.equal(await page.locator('.mobile-review-switch').isVisible(),true,
        '识别记录视图保留返回题目的操作');
      await page.locator('.mobile-review-switch [data-mobile-stage="questions"]').click();
      assert.equal(await page.locator('#review-view').getAttribute('data-mobile-stage'),'questions');
      assert.equal(await page.locator('[data-question="2"]').isVisible(),true);
      assert.equal(await page.locator('.mobile-review-save').isHidden(),true,
        '阅读记录和切换回题目不应产生未保存草稿');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    {
      const {page,job,errors}=await setup(false,390);
      await page.locator('#mobile-review-select').selectOption('1');
      await page.locator('[data-question="1"] .question-advanced > summary').click();
      await page.locator('[data-question="1"] [data-delete-question]').click();
      await page.locator('#confirm-dialog-ok').click();
      await page.locator('[data-question="2"]').waitFor({state:'detached'});
      assert.equal(job.result.questions.length,3,'删除仍需保存，不应立即修改服务器上的作业');
      assert.equal(await page.locator('[data-question]').count(),2);
      assert.equal(await page.locator('[data-mobile-active]').count(),1);
      assert.equal(await page.locator('[data-question="1"]').isVisible(),true,
        '删除中间题目后，手机视图选择移位后的有效题目');
      await page.locator('.review-question-utilities>summary').click();
      await page.locator('.review-question-utilities [data-add-question]').click();
      await page.locator('#question-number').fill('4');
      await page.locator('#question-form [type="submit"]').click();
      const added=page.locator('[data-question="2"]');
      assert.equal(await added.isVisible(),true,'新增题目在手机端立即可见');
      assert.equal(await added.locator('.question-editor').evaluate(el=>el.open),true);
      assert.equal(await page.locator('#mobile-review-select').inputValue(),'2');
      assert.deepEqual(errors,[],'新增、删除题目不会产生脚本异常');
      await page.close();
    }
    {
      const {page,job,requests,errors,hold}=await setup();
      for(const [index,box] of [[0,job.result.questions[0].bbox],[1,job.result.questions[1].bbox]]){
        const card=page.locator(`[data-question="${index}"]`),crop=card.locator('.question-crop'),img=crop.locator('img');
        assert.equal(await img.getAttribute('data-src'),'/images/photo1','closed correction crop is lazy');
        assert.equal(await img.getAttribute('src'),null);
        assert(Math.abs(Number(await crop.getAttribute('data-crop-width'))-box.width*1.1)<1e-9);
        assert(Math.abs(Number(await crop.getAttribute('data-crop-height'))-box.height*1.1)<1e-9);
        assert.deepEqual(job.result.questions[index].bbox,box,'display padding does not mutate original box');
      }
      await page.locator('#review-jump-select').selectOption('0');
      const card=page.locator('[data-question="0"]');
      await page.waitForFunction(()=>document.querySelector('[data-question="0"] .question-crop img').getAttribute('src')==='/images/photo1');
      assert.equal(await card.locator('.question-advanced [data-image-question]').count(),0,'高级工具不再重复原图入口');
      assert.equal(await card.locator('.question-advanced [data-crop-question]').count(),1);
      assert.equal(await card.locator('.question-advanced [data-delete-question]').count(),1,'删除本题统一收纳在更多工具中');
      assert.equal(await card.locator('.question-correction-tools [data-delete-question]').count(),0);
      await card.locator('[data-edit-question]').click();
      const editor=card.locator('.question-editor');
      assert.equal(await editor.evaluate(n=>n.open),true);
      await page.waitForFunction(()=>{const source=document.querySelector('[data-question="0"] [data-field="student_answer"]');const field=source?.closest('.math-input')?.querySelector('math-field');return !!source&&document.activeElement===(field&&!field.hidden?field:source);});
      const hash=new URL(page.url()).hash;
      await page.locator('#feedback').fill('未保存的回复');
      await page.locator('#review-jump-select').selectOption('2');
      assert.equal(new URL(page.url()).hash,hash);
      assert.equal(await page.locator('#feedback').inputValue(),'未保存的回复');
      await page.locator('#review-jump-select').selectOption('0');
      assert.equal(new URL(page.url()).hash,hash);
      assert.equal(await page.locator('#feedback').inputValue(),'未保存的回复');
      assert.equal(await page.locator('[data-action="generate"]').isVisible(),true);
      await page.locator('.review-secondary-details > summary').click();
      await page.locator('#teacher-notes').fill('待保存备注');
      await page.locator('[data-question="2"] .question-advanced>summary').click();await page.locator('[data-question="2"] [data-crop-question]').click();
      await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('回复草稿已保留'),null,{timeout:5000});
      assert.equal(requests.length,0,'incomplete review with dirty reply blocks all PUT requests');
      assert.match(await page.locator('#toast').innerText(),/回复草稿已保留/);
      assert.equal(await page.locator('#feedback').inputValue(),'未保存的回复');
      const release=hold();
      await card.locator('.verdict-primary').click({noWaitAfter:true});
      await page.waitForFunction(()=>document.querySelector('[data-confirm-question="0"]').disabled);
      assert.equal(await card.locator('[data-crop-question]').isDisabled(),true,'save keeps workbench locked');
      assert.equal(await card.locator('[data-delete-question]').isDisabled(),true,'保存中不能删除本题');
      assert.equal(await page.locator('.review-question-utilities [data-action="delete"]').isDisabled(),true,'保存中不能删除整份作业');
      assert.equal(await card.locator('[data-edit-question]').getAttribute('aria-disabled'),'true','保存中编辑入口明确不可用');
      await card.locator('[data-edit-question]').press('Enter');
      assert.equal(await editor.evaluate(el=>el.open),true,'保存中点击不改变编辑器状态');
      assert.equal(requests.length,1);
      release();
      await page.waitForFunction(()=>!document.querySelector('[data-confirm-question="0"]').disabled);
      assert.equal(await card.evaluate(n=>n.open),false,'confirmed card collapses');
      assert.equal(await card.locator('.question-editor').evaluate(n=>n.open),true,'save preserves existing DOM');
      assert.equal(await page.locator('#review-jump-select').inputValue(),'2','next priority is selected');
      assert.equal(await page.locator('#feedback').inputValue(),'未保存的回复');
      assert.equal(await page.locator('.review-corrections [data-question="0"]').count(),1,'confirmed card stays in its original group');
      assert.deepEqual(requests[0].body.confirm_questions,['q1']);
      assert.equal(requests[0].body.teacher_notes,'待保存备注');
      assert.deepEqual(requests[0].body.result.questions[0].bbox,{x:.2,y:.2,width:.4,height:.2},'display padding is not persisted');
      await page.locator('[data-question="2"] .verdict-uncertain-pair [data-verdict="correct"]').click();
      await page.waitForFunction(()=>!document.querySelector('[data-question="2"]').open);
      assert.equal(await page.locator('#question-attention [data-question="2"]').count(),1,'urgent question stays in its group after becoming correct');
      assert.match(await page.locator('[data-question="2"] > summary .badge').innerText(),/正确/);
      assert.match(await page.locator('.review-corrections [data-group-progress]').innerText(),/1 错误 · 1 未作答 · 1 题待核对/);
      await page.locator('[data-question="1"] .verdict-primary').click();
      await page.waitForFunction(()=>!document.querySelector('[data-question="1"]').open);
      assert.match(await page.locator('.review-corrections [data-group-progress]').innerText(),/1 错误 · 1 未作答 · 0 题待核对/);
      assert.equal(await page.evaluate(()=>document.activeElement===document.querySelector('[data-question="1"] > summary')),true,'when no priority remains, focus stays on the collapsed summary');
      assert.deepEqual(errors,[],'no uncaught browser errors');
      await page.close();
    }
    {
      const {page,requests,errors}=await setup(true);
      await page.locator('.review-secondary-details > summary').click();
      await page.locator('#teacher-notes').fill('弹窗前修改');
      await page.locator('#feedback').fill('弹窗前回复');
      await page.locator('#review-jump-select').selectOption('0');
      await page.locator('[data-question="0"] [data-redpen-question]').click();
      assert.equal(await page.locator('#image-dialog').evaluate(n=>n.open),true);
      await page.locator('#crop-toggle').click();
      await page.waitForFunction(()=>!document.querySelector('#crop-canvas').hidden);
      assert.deepEqual(requests.map(r=>r.endpoint),['/api/jobs/workbench/review','/api/jobs/workbench/feedback']);
      assert.equal(requests[0].body.teacher_notes,'弹窗前修改');
      assert.equal(requests[1].body.feedback,'弹窗前回复');
      assert.deepEqual(errors,[],'no uncaught browser errors');
      await page.close();
    }
    {
      const {page,requests,errors}=await setup(true);
      await page.locator('.review-secondary-details > summary').click();
      await page.locator('#teacher-notes').fill('修改备注');
      await page.locator('#feedback').fill('修改回复');
      await page.locator('#review-jump-select').selectOption('0');
      await page.locator('[data-question="0"] .question-advanced>summary').click();await page.locator('[data-question="0"] [data-crop-question]').click();
      await page.waitForFunction(()=>document.querySelector('#image-dialog').open);
      await page.waitForFunction(()=>!document.querySelector('#crop-canvas').hidden);
      assert.deepEqual(requests.map(r=>r.endpoint),['/api/jobs/workbench/review','/api/jobs/workbench/feedback']);
      assert.equal(requests[0].body.teacher_notes,'修改备注');
      assert.deepEqual(requests[0].body.confirm_questions,[],'crop does not auto-confirm');
      assert.equal(requests[1].body.feedback,'修改回复');
      assert.equal(await page.locator('#crop-canvas').isHidden(),false,'crop begins after both saves');
      assert.deepEqual(errors,[],'no uncaught browser errors');
      await page.close();
    }
    {
      const {page,errors}=await setup(true,1280);
      await page.locator('#review-jump-select').selectOption('0');
      await page.waitForFunction(()=>{const img=document.querySelector('#inline-photo-image');return img.complete&&img.naturalWidth;});
      await page.locator('[data-inline-zoom="1"]').click();
      const scroll=page.locator('#inline-photo-scroll');
      await scroll.evaluate(el=>new Promise(resolve=>requestAnimationFrame(()=>{
        el.scrollTo(80,350);requestAnimationFrame(resolve);
      })));
      const before=await scroll.evaluate(el=>({left:el.scrollLeft,top:el.scrollTop}));
      assert(before.left>0&&before.top>0,'teacher has panned the zoomed image');
      const card=page.locator('[data-question="0"]');
      await card.locator('.verdict-choice>summary').click();await card.locator('.verdict-choice [data-verdict="correct"]').click();
      await page.waitForFunction(()=>!document.querySelector('[data-question="0"]').open&&!document.querySelector('[data-question="0"] .verdict-choice [data-verdict="correct"]').disabled);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.deepEqual(await scroll.evaluate(el=>({left:el.scrollLeft,top:el.scrollTop})),before,'saving the last question preserves image position');
      assert.equal(await page.locator('#inline-photo-scale').innerText(),'150%','saving preserves image zoom');
      assert.match(await page.locator('[data-inline-region="0"]').getAttribute('aria-label'),/正确/,'saved verdict updates the actual desktop region label');
      assert.match(await page.locator('.review-corrections [data-group-progress]').innerText(),/0 错误 · 1 未作答 · 1 正确 · 0 题待核对/);
      assert.equal(await card.locator(':scope > summary').evaluate(el=>document.activeElement===el),true,'last question keeps summary focus on desktop');
      await card.locator(':scope > summary').click();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.notDeepEqual(await scroll.evaluate(el=>({left:el.scrollLeft,top:el.scrollTop})),before,'explicit question navigation still recenters the image');
      const routine=page.locator('[data-question="2"]');
      await page.locator('#review-jump-select').selectOption('2');
      await routine.locator('[data-edit-question]').click();
      await routine.locator('[data-field="student_answer"]').fill('仍看不清');
      assert.match(await page.locator('.other-questions [data-group-progress]').innerText(),/0 已保留无法判定 · 1 题待处理/,'editing a retained question removes its retained count');
      assert.deepEqual(errors,[],'no uncaught browser errors');
      await page.close();
    }
    console.log('Chromium workbench smoke: PASS');
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
run().catch(error=>{console.error(error);process.exitCode=1;server.close();});
