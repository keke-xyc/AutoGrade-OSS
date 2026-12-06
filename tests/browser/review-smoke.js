// Real Chromium smoke test of the production HTML/CSS/JS with synthetic homework.
// Network calls are intercepted; no teacher records, database, or paid model API is accessed.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..', '..');
const shots = path.join(root, 'test-results', 'browser');
const contentTypes = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png'};

const job = {
  id:'offline-review', student_name:'小明', grade:'四年级', day:'2026-10-18',
  status:'review', revision:4, feedback_revision:4, reviewed:false,
  error:null, teacher_notes:'', feedback:'', evidence:[], calls:[],
  photos:[{id:'photo1',page:1,recognized:true,material_id:null},{id:'photo2',page:2,recognized:true,material_id:null}],
  materials:[], result:{
    questions:[
      {id:'q1',number:'1',page:1,question:'2+3',student_answer:'5',expected_answer:'5',status:'correct',explanation:'计算正确',knowledge_point:'加法',reviewed:false,judgment_pending:false},
      {id:'q2',number:'2',page:1,question:'9÷3',student_answer:'2',expected_answer:'3',status:'incorrect',explanation:'商计算错误',knowledge_point:'除法',reviewed:false,judgment_pending:false},
      {id:'q3',number:'3',page:1,question:'4+7',student_answer:'',expected_answer:'11',status:'blank',explanation:'未见作答',knowledge_point:'加法',reviewed:false,judgment_pending:false},
      {id:'q4',number:'4',page:2,question:'3/5+1/5',student_answer:'字迹不清',expected_answer:'4/5',status:'uncertain',explanation:'看不清',knowledge_point:'分数',reviewed:false,judgment_pending:false,bbox:{x:0.15,y:0.65,width:0.55,height:0.19}}
    ],
    observations:[],warnings:[],note_links:{},warning_states:{},image_notes:[],notes_pending:false
  }
};

const server = http.createServer(async(req,res)=>{
  const url = new URL(req.url, 'http://localhost');
  if(!url.pathname.startsWith('/static/')){res.writeHead(404);res.end();return;}
  const file = path.resolve(root, '.'+url.pathname);
  if(!file.startsWith(path.join(root,'static')+path.sep)){res.writeHead(403);res.end();return;}
  try {
    const data = await fs.readFile(file);
    res.writeHead(200,{'content-type':contentTypes[path.extname(file)]||'application/octet-stream'});
    res.end(data);
  } catch {res.writeHead(404);res.end();}
});

const listen = () => new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const close = () => new Promise(resolve=>server.close(resolve));
async function run() {
  await fs.mkdir(shots,{recursive:true}); await listen();
  const browser = await chromium.launch({headless:true});
  const errors=[];
  try {
    for(const size of [{width:1280,height:900,name:'desktop'}]) {
      const page = await browser.newPage({viewport:{width:size.width,height:size.height},deviceScaleFactor:1});
      page.on('pageerror',error=>errors.push(size.name+': '+error.message));
      page.on('console',message=>{if(message.type()==='error')errors.push(size.name+': '+message.text());});
      await page.route('**/api/**',route=>{
        const endpoint=new URL(route.request().url()).pathname;
        const body=endpoint==='/api/me'?{user:{user_id:'offline',display_name:'演示老师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true}:
          endpoint==='/api/students'?[]:
          endpoint==='/api/jobs'?{items:[{id:'next-job',student_name:'小红',grade:'四年级',day:'2026-10-18',status:'review',pages:1}],total:1,counts:{pending:1,needs_attention:1,processing:0,confirmed_today:0}}:
          endpoint==='/api/jobs/offline-review'?job:null;
        return route.fulfill({status:body===null?404:200,contentType:'application/json',body:JSON.stringify(body??{detail:'Browser fixture does not issue paid API requests'})});
      });
      await page.route('**/images/**',route=>route.fulfill({status:200,contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1400"><rect width="1000" height="1400" fill="#ffffff"/><text x="60" y="200" font-size="50">Test worksheet</text><text x="100" y="950" font-size="50">Question four</text></svg>'}));
      await page.goto(`http://127.0.0.1:${server.address().port}/static/index.html#review/offline-review`);
      try { await page.locator('.review-actions').waitFor({timeout:9000}); }
      catch(error) {
        console.error('Review startup diagnostics:', JSON.stringify({
          errors, url:page.url(), body: (await page.locator('body').innerText()).slice(0,800),
          html: (await page.locator('#review-view').innerHTML()).slice(0,900),
          scripts: await page.evaluate(()=>[...document.scripts].map(x=>x.src)),
          loaded: await page.evaluate(()=>({image:typeof AutoGradeInlineImage,navigation:typeof AutoGradeNavigation}))
        }));
        throw error;
      }
      assert.equal(await page.locator('#question-attention .question-card').count(),1,'ambiguous question is first');
      const urgentCard=page.locator('#question-attention .question-card').first();
      assert.equal(await page.locator('.question-editor [data-field]').count(),0,'read-only review does not create editing controls');
      const compact=urgentCard.locator('.question-reading-compact');
      assert.equal(await compact.isVisible(),true,'urgent card opens with answers before controls');
      assert.equal(await compact.locator('[data-reading-field="student_answer"]').isVisible(),true,'pupil answer visible immediately');
      assert.equal(await compact.locator('[data-reading-field="expected_answer"]').isVisible(),true,'reference answer visible immediately');
      assert.equal(await urgentCard.locator('.question-reason').evaluate(node=>node.open),false,'long reasoning initially collapsed');
      assert.match(await urgentCard.locator('.question-reason > summary').innerText(),/看不清/,'collapsed reason summary previews explanation inline');
      const readingBox=await compact.boundingBox();
      const toolsBox=await urgentCard.locator('.question-correction-tools').boundingBox();
      assert(readingBox.y<toolsBox.y,'readable answer must precede correction controls');
      await urgentCard.locator('.question-reason > summary').click();
      assert.equal(await urgentCard.locator('[data-reading-field="explanation"]').isVisible(),true,'reasoning can be revealed');
      await urgentCard.locator('[data-copy-question]').click();
      assert.equal(await urgentCard.locator('[data-copy-question]').isEnabled(),true,'copy explanation keeps button enabled');
      await urgentCard.locator('.question-reason > summary').click();
      assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'reading or copying reasoning must not dirty the grade');
      assert.doesNotMatch(await urgentCard.locator('.question-advanced').innerText(),/OCR 关联区域|尚无位置/,'raw internal OCR/bbox jargon removed');
      assert.equal(await page.locator('.review-corrections .question-card').count(),2,'incorrect and blank questions are prominent');
      assert.equal(await page.locator('.other-questions').evaluate(node=>node.open),false,'routine questions stay collapsed');
      assert.equal(await page.locator('.other-questions [data-summary-pending]').count(),1,'hidden question summary defers formula layout');
      assert.equal(await page.locator('.other-questions > .question-card > summary math').count(),0,'closed group has no summary MathML');
      assert.equal((await page.locator('[data-primary-review]').textContent()).trim(),'处理题目');
      assert.equal(await page.locator('#question-heading-counts').count(),0,'no duplicate status counts above questions');
      assert.equal(await page.locator('#question-summary').count(),0,'no redundant sidebar scorecard');
      const secondary=page.locator('.review-secondary-details');
      assert.equal(await secondary.evaluate(node=>node.open),false,'optional notes start collapsed');
      await secondary.locator(':scope > summary').click();
      assert.equal(await page.locator('#teacher-notes').isVisible(),true,'teacher notes remain reachable');
      await secondary.locator(':scope > summary').click();
      const utilities=page.locator('.review-question-utilities');
      await utilities.locator(':scope > summary').click();
      assert.equal(await utilities.locator('[data-add-question]').isVisible(),true,'manual missing question stays accessible');
      await utilities.locator(':scope > summary').click();
      assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'view controls do not create unsaved draft');
      // A verified note can be linked to a question while the notes sidebar is closed.
      // Clicking "修改记录" must open *both* nested details and focus its editor.
      for(const kind of ['warning','observation']){
        const verifiedText='第4题记录已核对',key=kind+':'+verifiedText;
        job.result[kind+'s']=[verifiedText];
        job.result.note_links={[key]:{scope:'questions',question_ids:['q4'],checked:true,superseded:false}};
        job.result.warning_states=kind==='warning'?{[verifiedText]:'resolved'}:{};
        await page.reload();
        await page.locator('.review-actions').waitFor();
        const closedPanel=page.locator('.review-secondary-details');
        const innerRecords=page.locator('#review-records');
        assert.equal(await closedPanel.evaluate(node=>node.open),false,'reviewed record, no teacher note: outer sidebar starts closed');
        assert.equal(await innerRecords.evaluate(node=>node.open),false,'nested record editor starts closed');
        await page.locator('#review-jump-select').selectOption('3');
        const noteTools=page.locator('[data-question="3"] .question-advanced');
        if(!(await noteTools.evaluate(el=>el.open)))await noteTools.locator(':scope > summary').click();
        const history=page.locator('[data-question="3"] .related-note-history');
        await history.locator(':scope > summary').click();
        await history.locator('[data-edit-note]').click();
        assert.equal(await closedPanel.evaluate(node=>node.open),true,'record link reveals outer sidebar');
        assert.equal(await innerRecords.evaluate(node=>node.open),true,'record link reveals inner records');
        const control=kind==='warning'?'[data-warning-index]':'[data-note-use]';
        const linkedRow=page.locator('[data-note-key="'+key+'"]');
        await linkedRow.locator(control).waitFor({state:'visible'});
        await page.waitForFunction(({key,control})=>document.activeElement===document.querySelector('[data-note-key="'+key+'"] '+control),{key,control});
        if(kind==='observation')assert.equal(await linkedRow.locator(control).isChecked(),true,'focusing the observation preserves its value');
        assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'opening record for reading does not dirty draft');
        await page.screenshot({path:path.join(shots,'review-note-edit-'+kind+'-'+size.name+'.png')});
        job.result[kind+'s']=[];job.result.note_links={};job.result.warning_states={};
        await page.reload();
        await page.locator('.review-actions').waitFor();
      }
      const photoLibrary=page.locator('.review-photo-library');
      assert.equal(await photoLibrary.count(),1,'review has one explicit photo library');
      assert.equal(await photoLibrary.evaluate(node=>node.open),size.name==='mobile','mobile shows thumbnails while desktop defers them');
      assert.equal(await photoLibrary.locator('[data-image-page]').count(),job.photos.length,'all original photos remain reachable');
      if(size.name==='desktop'){
        await photoLibrary.locator(':scope > summary').click();
        assert.equal(await photoLibrary.locator('[data-image-page="1"]').isVisible(),true,'second page is accessible in gallery');
        await photoLibrary.locator(':scope > summary').click();
        assert.equal(await photoLibrary.evaluate(node=>node.open),false);
      }
      const jump=page.locator('#review-jump-select');
      assert.equal(await jump.locator('option').count(),4,'every question is in the jump menu');
      const inlinePanel=page.locator('#inline-photo-panel');
      if(size.name==='desktop'){
        assert.equal(await inlinePanel.isVisible(),true,'desktop opens persistent photo comparison by default');
        await page.locator('#inline-photo-image').evaluate(img=>new Promise((resolve,reject)=>img.complete&&img.naturalWidth?resolve():img.addEventListener('load',resolve,{once:true})));
        assert.equal(await page.locator('#inline-photo-image').evaluate(img=>img.naturalWidth),1000);
        const pane=await inlinePanel.boundingBox();
        const cards=await page.locator('#question-attention').boundingBox();
        assert(pane.x<cards.x,'split-view image must be to the left of grading cards');
        assert(pane.y<500,'photo comparison should start near the upper half of desktop viewport; actual y='+pane.y);
        const toolbar=await page.locator('.review-jump').boundingBox();
        assert(toolbar.height<=74,'desktop navigation uses one compact row; height='+toolbar.height);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'compact controls must not overflow');
        await page.screenshot({path:path.join(shots,'review-desktop-split-initial.png')});
        await page.locator('[data-inline-zoom="1"]').click();
        assert.equal((await page.locator('#inline-photo-scale').textContent()).trim(),'150%','zoom works without a paid API');
        await page.locator('[data-inline-zoom="-1"]').click();
        assert.equal((await page.locator('#inline-photo-scale').textContent()).trim(),'100%');
      } else assert.equal(await inlinePanel.isVisible(),false,'mobile preserves original full-screen photo workflow');
      await page.locator('[data-primary-review]').click();
      assert.equal(await jump.inputValue(),'3','primary action updates the current question');
      if(size.name==='desktop'){
        assert.equal(await page.locator('#inline-photo-image').getAttribute('src'),'/images/photo2','primary action switches to the question page');
        assert.equal(await page.locator('#inline-photo-regions .selected').getAttribute('data-inline-region'),'3');
        await page.screenshot({path:path.join(shots,'review-desktop-multipage.png')});
      }
      await jump.selectOption('0');
      assert.equal(await page.locator('[data-question="0"][data-summary-pending]').count(),0,'jump typesets the group before scrolling');
      assert.equal(await page.locator('[data-question="0"] .question-glance math').count(),1,'jumped question has a formatted summary');
      await page.locator('[data-review-next-priority]').click();
      assert.equal(await jump.inputValue(),'3','next priority locates the uncertain question');
      if(size.name==='desktop'){
        assert.match(await page.locator('#inline-photo-title').innerText(),/第2页.*4/,'question jump updates persistent image');
        assert.equal(await page.locator('#inline-photo-regions .selected').getAttribute('data-inline-region'),'3','highlight follows grading focus');
        await page.locator('[data-inline-enlarge]').click();
        assert.equal(await page.locator('#image-dialog').evaluate(dialog=>dialog.open),true,'existing full-image tools remain available');
        await page.locator('[data-close="image-dialog"]').click();
      }
      if(size.name==='mobile'){
        const cropPreview=page.locator('[data-question="3"] .question-crop');
        await cropPreview.locator('img').evaluate(img=>new Promise(resolve=>{
          if(img.complete&&img.naturalWidth)resolve();
          else img.addEventListener('load',resolve,{once:true});
        }));
        const cropGeometry=await cropPreview.evaluate(node=>{
          const photo=node.querySelector('img'),box=node.getBoundingClientRect(),image=photo.getBoundingClientRect();
          return {
            height:box.height,expectedY:0.65-0.19*0.05,actualY:(box.top-image.top)/image.height,
            expectedFraction:Number(node.dataset.cropHeight),actualFraction:box.height/image.height,
            actualWidthFraction:box.width/image.width,expectedWidthFraction:Number(node.dataset.cropWidth)
          };
        });
        assert(cropGeometry.height>110,'mobile crop should use computed aspect ratio, not 110px cap: '+JSON.stringify(cropGeometry));
        assert(Math.abs(cropGeometry.actualY-cropGeometry.expectedY)<0.02,'crop extends 5% of the box above its top: '+JSON.stringify(cropGeometry));
        assert(Math.abs(cropGeometry.actualFraction-cropGeometry.expectedFraction)<0.02,'crop height matches bbox: '+JSON.stringify(cropGeometry));
        assert(Math.abs(cropGeometry.actualWidthFraction-cropGeometry.expectedWidthFraction)<0.02,'crop width matches bbox: '+JSON.stringify(cropGeometry));
        await cropPreview.screenshot({path:path.join(shots,'review-mobile-bottom-crop.png')});
        await cropPreview.click();
        assert.equal(await page.locator('#image-dialog').evaluate(dialog=>dialog.open),true,'mobile crop preview opens the full-image dialog');
        assert.equal(await page.locator('#full-image').getAttribute('src'),'/images/photo2','crop preview opens matching page');
        await page.locator('[data-close="image-dialog"]').click();
      }else{
        assert.equal(await page.locator('[data-question="3"] .question-crop').isVisible(),false,'desktop hides redundant crop while original photo remains visible');
        await page.locator('[data-inline-enlarge]').click();
        assert.equal(await page.locator('#image-dialog').evaluate(dialog=>dialog.open),true,'desktop full image remains accessible');
        assert.equal(await page.locator('#full-image').getAttribute('src'),'/images/photo2');
        await page.locator('[data-close="image-dialog"]').click();
      }
      if(size.name==='desktop'){
        await page.locator('[data-inline-region="3"]').click();
        assert.equal(await jump.inputValue(),'3','点击原图题框定位到对应题目');
        assert.equal(await page.locator('#image-dialog').evaluate(dialog=>dialog.open),false,'desktop region navigation stays in the split panel');
      }
      await page.locator('[data-review-step="1"]').click();
      assert.equal(await jump.inputValue(),'0','next wraps to first question');
      assert.equal(await page.locator('.other-questions').evaluate(node=>node.open),true,'quick jump expands a collapsed group');
      await jump.selectOption('1');
      assert.equal(await page.locator('[data-question="1"]').evaluate(node=>node.open),true,'jump expands the correction card');
      assert.equal(await page.locator('[data-question="1"] .question-glance').getAttribute('title'),'9÷3','collapsed cards retain source text in tooltip');
      assert.equal(await page.locator('[data-question="1"] .question-reading-compact').isVisible(),true,'opened correction card renders compact answers');
      await jump.selectOption('3');
      assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'navigation is not an unsaved edit');
      if(size.name==='desktop'){
        await photoLibrary.locator(':scope > summary').click();
        assert.equal(await photoLibrary.evaluate(node=>node.open),true,'desktop can reveal all photo thumbnails');
        await photoLibrary.locator(':scope > summary').click();
        assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'opening photos must not mark changes');
      }
      if(size.name==='desktop'){
        assert.equal(await page.locator('.inline-photo-toggle').isHidden(),true,'no duplicate hide toggle while split photo panel is open');
        await page.locator('#inline-photo-panel [data-toggle-inline-photo]').click();
        assert.equal(await inlinePanel.isVisible(),false,'teacher can hide split photo');
        await page.locator('.inline-photo-toggle').click();
        assert.equal(await inlinePanel.isVisible(),true,'teacher can restore split photo');
        assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'split toggle leaves grading draft clean');
      } else {
        await page.locator('[data-redpen-question="3"]').click();
        assert.equal(await page.locator('#image-dialog').evaluate(dialog=>dialog.open),true,'mobile opens the existing image dialog');
        await page.locator('[data-close="image-dialog"]').click();
      }
      assert.equal(await page.locator('#review-action-title').textContent(),'1题需人工处理','navigation preserves clean review state');
      const first = page.locator('[data-question="3"]');
      assert.equal(await first.evaluate(node=>node.open),true,'uncertain question is initially expanded');
      const more = first.locator('.question-advanced');
      // 前面已使用过原图工具；这里明确收起后验证低频操作可再次展开。
      if(await more.evaluate(node=>node.open))await more.locator(':scope > summary').click();
      assert.equal(await more.evaluate(node=>node.open),false,'高级工具可重新收起');
      assert.equal(await first.locator('[data-delete-question]').isVisible(),false,'删除本题收纳在更多工具内，避免误触');
      await more.locator(':scope > summary').click();
      assert.equal(await first.locator('[data-delete-question]').isVisible(),true,'展开更多工具可访问删除本题');
      if(size.name==='mobile') {
        const area=await page.locator('.review-action-buttons').boundingBox();
        const primary=await page.locator('[data-primary-review]').boundingBox();
        assert(primary.width>=area.width*0.78,`mobile primary button should use most of the footer width; ${JSON.stringify({area,primary})}`);
      }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no horizontal overflow');
      await page.screenshot({path:path.join(shots,`review-${size.name}.png`),fullPage:true});
      const routine=page.locator('.other-questions');
      if(!(await routine.evaluate(node=>node.open)))await routine.locator(':scope > summary').click();
      const editable=page.locator('[data-question="0"]');
      if(!(await editable.evaluate(node=>node.open)))await editable.locator(':scope > summary').click();
      assert.equal(await editable.locator('[data-action="judge-text"]').isVisible(),false,'no needless rejudging control before edits');
      const editor=editable.locator('.question-editor');
      await editor.locator(':scope > summary').click();
      assert.equal(await editor.evaluate(node=>node.open),true,'explicit edit action precedes lazy math editor');
      const answer=editable.locator('[data-field="student_answer"]');
      assert.equal(await answer.getAttribute('aria-label'),'孩子的实际作答',
        '数学输入即使嵌套在公式预览中也应具有明确的无障碍名称');
      assert.equal(await editable.locator('[data-field="question"]').getAttribute('aria-label'),
        '识别到的原题（可修改）');
      const modeToggle=answer.locator('..').locator('.math-text-toggle');
      await modeToggle.waitFor({state:'visible',timeout:8000});
      await modeToggle.click(); // Exercise the teacher-visible '文字输入' route, not a hidden MathLive source.
      await answer.fill('7');
      await editor.locator(':scope > summary').click();
      await editor.locator(':scope > summary').click();
      assert.equal(await answer.inputValue(),'7','closing and reopening preserves unsaved answer');
      assert.equal(await editable.locator('[data-field]').count(),6,'reopening does not duplicate editor fields');
      assert.equal((await editable.locator('.question-answer-glance').textContent()).trim(),'学生作答：7','collapsed preview tracks unsaved teacher correction');
      assert.equal((await editable.locator('[data-reading-field="student_answer"]').textContent()).trim(),'7','visible comparison tracks unsaved correction');
      const rejudge = editable.locator('[data-action="judge-text"]');
      try {await rejudge.waitFor({state:'visible',timeout:5000});}
      catch(error) {
        console.error('Rejudge diagnostics:',await editable.evaluate(card=>({
          cardOpen:card.open,
          input:card.querySelector('[data-field="student_answer"]')?.outerHTML,
          button:card.querySelector('[data-action="judge-text"]')?.outerHTML,
          hint:card.querySelector('[data-judgment-hint]')?.outerHTML,
          status:card.querySelector('[data-question-review]')?.textContent,
          groupOpen:card.closest('.other-questions')?.open
        })));
        throw error;
      }
      await routine.locator(':scope > summary').click();
      await page.locator('[data-primary-review]').click();
      assert.equal(await routine.evaluate(node=>node.open),true,'primary action opens collapsed group');
      assert.equal(await editable.evaluate(node=>node.open),true,'edited question becomes active');
      assert.equal(await page.locator('#question-attention [data-pending-count]').textContent().then(s=>s.trim()),'2 题需要人工判断');
      await page.screenshot({path:path.join(shots,`review-edited-${size.name}.png`),fullPage:true});
      if(size.name==='mobile'){
        await page.evaluate(()=>document.documentElement.dataset.theme='dark');
        await page.screenshot({path:path.join(shots,'review-mobile-dark.png'),fullPage:true});
        await page.setViewportSize({width:1280,height:900});
        await page.waitForFunction(()=>document.querySelector('#inline-photo-image').naturalWidth>0);
        assert.equal(await page.locator('#inline-photo-image').getAttribute('src'),'/images/photo1','entering desktop loads the current page');
        assert.equal(await answer.inputValue(),'7','responsive changes preserve unsaved answers');
        assert.equal(await page.locator('[data-action="save-all"]').isVisible(),true,'responsive changes preserve dirty state');
        await page.screenshot({path:path.join(shots,'review-resized-desktop.png')});
        await page.setViewportSize({width:size.width,height:size.height});
      }
      await page.reload();
      await page.locator('.review-actions').waitFor();
      await page.locator('#review-jump-select').selectOption('0');
      assert.equal(await editable.locator('[data-field]').count(),0,'restored draft keeps closed editor unmounted');
      await editor.locator(':scope > summary').click();
      assert.equal(await answer.inputValue(),'7','lazy editor reads restored unsaved draft after reload');
      assert.equal(await page.locator('[data-action="save-all"]').isVisible(),true,'restored edit remains visibly unsaved');
      const savedResult=job.result;
      savedResult.questions[3].page=9;
      // Remove any draft immediately before app scripts run, including data
      // persisted by the preceding page's visibilitychange during navigation.
      await page.addInitScript(()=>localStorage.removeItem('autograde.review-draft:offline:offline-review'));
      await page.reload();
      await page.locator('.review-actions').waitFor();
      await page.locator('[data-primary-review]').click();
      if(size.name==='desktop'){
        assert.equal(await page.locator('#inline-photo-image').getAttribute('src'),null,'missing pages clear the previously shown photo');
        assert.equal(await page.locator('#inline-photo-image').isHidden(),true);
        assert.equal(await page.locator('#inline-photo-regions button').count(),0,'missing pages clear previous highlights');
        assert.match(await page.locator('#inline-photo-error').innerText(),/未找到.*作业照片/);
        assert.equal(await page.locator('[data-inline-enlarge]').isDisabled(),true);
        await page.screenshot({path:path.join(shots,'review-missing-photo-desktop.png')});
        await page.locator('#review-jump-select').selectOption('0');
        await page.waitForFunction(()=>document.querySelector('#inline-photo-image').naturalWidth>0);
        assert.equal(await page.locator('#inline-photo-error').isHidden(),true,'a valid page recovers from the missing-photo state');
        await page.locator('#review-jump-select').selectOption('3');
      }
      await page.locator('[data-redpen-question="3"]').click();
      const missingPageState=await page.evaluate(()=>({reportedPage:document.querySelector('[data-question="3"] .fine')?.textContent,dialogOpen:document.querySelector('#image-dialog')?.open,photoSrc:document.querySelector('#inline-photo-image')?.getAttribute('src')}));
      assert.equal(await page.locator('#image-dialog').evaluate(dialog=>dialog.open),false,'a missing page never opens another worksheet; '+JSON.stringify(missingPageState));
      assert.match(await page.locator('#toast').innerText(),/未找到对应作业照片/);
      savedResult.questions[3].page=2;
      // A real teacher must not have to hunt for unresolved recognition warnings
      // after the supplemental record panel was collapsed by default.
      savedResult.warnings=['附加题识别范围不完整，需老师核实'];
      savedResult.note_links={};
      savedResult.notes_pending=true;
      await page.reload();
      await page.locator('.review-actions').waitFor();
      assert.equal(await page.locator('.review-secondary-details').evaluate(node=>node.open),true,'pending observations and warnings automatically disclose the record panel');
      assert.equal(await page.locator('.general-warning-list').count(),1,'unassigned recognition warning remains accessible');
      savedResult.warnings=[];
      savedResult.note_links={};
      savedResult.notes_pending=false;
      await page.locator('.review-question-utilities > summary').click();
      if(size.name==='mobile'){
        await page.locator('[data-open-all-photos]').click();
        await page.locator('#image-dialog[open]').waitFor();
        await page.locator('#image-page-select').waitFor();
        assert.equal(await page.locator('#image-page-select option').count(),2,'mobile review menu opens multi-page photo switcher');
        const pageSelectPx=await page.locator('#image-page-select').evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
        const qSelectPx=await page.locator('#image-question-select').evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
        assert(pageSelectPx>=16&&qSelectPx>=16,`mobile image dialog selects must be >=16px to prevent iOS zoom: page=${pageSelectPx}, q=${qSelectPx}`);
        await page.locator('#image-page-select').selectOption('1');
        assert.equal(await page.locator('#full-image').getAttribute('src'),'/images/photo2','switching page inside image dialog loads page 2');
        await page.locator('[data-close="image-dialog"]').click();
        await page.locator('.review-question-utilities > summary').click();
      }
      await page.locator('[data-add-question]').click();
      await page.locator('#question-number').fill('5');
      await page.locator('#question-form [type="submit"]').click();
      const added=page.locator('[data-question="4"]');
      assert.equal(await added.locator('.question-editor').evaluate(node=>node.open),true,'manual question opens its editor');
      assert.equal(await added.locator('[data-field]').count(),6,'manual question immediately creates fields before focus');
      assert.equal(await added.locator('[data-field="question"]').inputValue(),'');
      await page.waitForFunction(()=>document.activeElement&&document.activeElement.tagName!=='BODY');
      assert.notEqual(await page.evaluate(()=>document.activeElement?.tagName),'BODY','adding a missing question keeps focus inside the editor instead of dropping to BODY');
      job.status='processing';
      await page.reload();
      await page.locator('.review-actions').waitFor();
      await page.locator('[data-question="3"] .question-editor > summary').click();
      const lockedSource=page.locator('[data-question="3"] [data-field="student_answer"]');
      assert.equal(await lockedSource.evaluate(node=>node.disabled),true,'newly created editor fields inherit processing lock');
      const lockedMath=page.locator('[data-question="3"] .question-editor math-field').first();
      await lockedMath.waitFor({state:'attached'});
      assert.equal(await lockedMath.evaluate(node=>node.readOnly),true,'late MathLive initialization preserves processing lock');
      assert.equal(await page.locator('[data-action="save-all"]').isDisabled(),true,'opening editor cannot release action lock');
      job.result=null;job.status='processing';
      await page.reload();
      await page.locator('.processing-card').waitFor();
      await page.locator('[data-image-page="0"]').click();
      assert.equal(await page.locator('#image-dialog').evaluate(dialog=>dialog.open),true,'processing jobs still allow photo previews');
      assert.equal(await page.locator('#full-image').getAttribute('src'),'/images/photo1');
      await page.locator('[data-close="image-dialog"]').click();
      job.result=savedResult;job.status='review';
      await page.reload();
      await page.locator('.review-actions').waitFor();
      await page.locator('#review-jump-select').selectOption('3');
      await page.locator('[data-question="3"] .question-advanced > summary').click();
      await page.locator('[data-question="3"] [data-delete-question]').click();
      await page.locator('#confirm-dialog-ok').click();
      await page.locator('[data-question="3"]').waitFor({state:'detached'});
      assert.equal(await page.locator('#review-jump-select').inputValue(),'2','deleting the selected last question selects its neighbor');
      assert.equal(await page.locator('#review-view').getAttribute('data-review-nav-index'),'2');
      if(size.name==='desktop'){
        assert.equal(await page.locator('#inline-photo-image').getAttribute('src'),'/images/photo1','image follows the selected neighbor');
        assert.equal(await page.locator('#inline-photo-error').isHidden(),true,'a valid neighbor does not show a missing-photo error');
      }
      // Verify deep-link #review/{id}?q={qid} preserves focus on target question, and confirmed bar offers next pending job.
      await page.evaluate(()=>{location.hash='#queue';});
      await page.locator('#confirm-dialog[open]').waitFor();
      await page.locator('#confirm-dialog-ok').click();
      await page.locator('#jobs-list .job-card').first().waitFor();
      await page.evaluate(()=>{localStorage.clear();location.hash='#review/offline-review?q=q3';});
      await page.locator('[data-question="2"][open]').waitFor();
      assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'SUMMARY','deep-link ?q= keeps focus on jumped question summary instead of heading');
      job.status='confirmed';job.reviewed=true;job.feedback='已核对完成。';job.feedback_revision=job.revision;
      job.result.questions.forEach(q=>{q.reviewed=true;});
      await page.evaluate(()=>{location.hash='#queue';});
      await page.locator('#jobs-list .job-card').first().waitFor();
      await page.evaluate(()=>{location.hash='#review/offline-review';});
      await page.locator('[data-next-pending-review]').waitFor({state:'visible'});
      assert.equal(await page.locator('[data-next-pending-review]').getAttribute('href'),'#review/next-job');
      assert.match(await page.locator('[data-next-pending-review]').innerText(),/下一份待复核（小红）/);
      if(size.name==='mobile'){
        // Confirmed job opens in mobile 'feedback' stage; verify >=16px iOS anti-zoom on #feedback textarea,
        // and adding a missing question must switch to 'questions' and show/focus the new card.
        assert.equal(await page.locator('#review-view').getAttribute('data-mobile-stage'),'feedback');
        const fbFontSize=await page.locator('#feedback').evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
        assert.ok(fbFontSize>=16,`mobile #feedback textarea font-size must be >=16px to prevent iOS auto-zoom, got ${fbFontSize}`);
        await page.locator('.review-question-utilities > summary').click();
        await page.locator('[data-add-question]').click();
        await page.locator('#question-number').fill('6');
        await page.locator('#question-form [type="submit"]').click();
        assert.equal(await page.locator('#review-view').getAttribute('data-mobile-stage'),'questions','adding missing question from feedback stage switches mobile view to questions');
        assert.equal(await page.locator('[data-question="3"]').isVisible(),true,'newly added question card is immediately visible on mobile');
        job.result.questions.pop();
      }
      job.status='review';job.reviewed=false;job.feedback='';job.result.questions.forEach(q=>{q.reviewed=false;});
      await page.close();
    }
    assert.deepEqual(errors,[],'no uncaught browser errors');
    console.log('Chromium review smoke: PASS');
  } finally {await browser.close();await close();}
}
run().catch(err=>{console.error(err);process.exitCode=1;server.close();});
