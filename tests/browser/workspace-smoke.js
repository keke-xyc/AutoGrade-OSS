// Chromium smoke for queue and upload pages, using only synthetic data.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');

const {deflateSync}=require('node:zlib');
// Deterministic valid PNGs, created in memory so browser screenshots have no broken-image noise.
function pngChunk(type,payload){
  const data=Buffer.concat([Buffer.from(type),payload]);
  let crc=0xffffffff;
  for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
  const chunk=Buffer.alloc(data.length+8);
  chunk.writeUInt32BE(payload.length,0);data.copy(chunk,4);chunk.writeUInt32BE((crc^0xffffffff)>>>0,data.length+4);
  return chunk;
}
function worksheetPng(offset=0){
  const width=240,height=300,rowSize=1+width*4,pixels=Buffer.alloc(rowSize*height);
  for(let y=0;y<height;y++){
    const row=y*rowSize;pixels[row]=0;
    for(let x=0;x<width;x++){
      const start=row+1+x*4;
      const bar=[32,78,126,177,225,267].some(n=>y>=n&&y<n+3&&x>25&&x<(n%2?182:155));
      const answer=[55,101,150,200,247].some(n=>y>=n&&y<n+2&&x>42+offset*5&&x<110+offset*9);
      const tone=bar?95:answer?168:250;
      pixels[start]=tone;pixels[start+1]=tone;pixels[start+2]=tone;pixels[start+3]=255;
    }
  }
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',ihdr),pngChunk('IDAT',deflateSync(pixels)),pngChunk('IEND',Buffer.alloc(0))]);
}

const root=path.resolve(__dirname,'../..');
const shots=path.join(root,'test-results/browser');
const contentTypes={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png'};
const mockJobs=[
  {id:'pending-1',student_name:'小明',grade:'四年级',day:'2026-10-18',status:'review',pages:2,error:null},
  {id:'done-2',student_name:'小红',grade:'五年级',day:'2026-10-17',status:'confirmed',pages:1,error:null},
  {id:'working-3',student_name:'小乐',grade:'三年级',day:'2026-10-18',status:'processing',pages:3,error:null}
];
const submittedJob={id:'new-job',student_name:'小明',grade:'四年级',day:'2026-10-28',status:'queued',photos:[],materials:[],calls:[]};
const mockPaper={id:'paper-ref-1',title:'四年级期中计算卷',grade:'四年级',status:'ready',revision:1,pages:2,questions:[{id:'pq1',page:1,number:'1',question:'25×4',expected_answer:'100',idea:'凑整百',state:'ready'}]};
const mockStudentAnalytics={
  student:{id:'student-1',name:'小明',grade:'四年级'},
  summary:{confirmed_jobs:3,pending_jobs:1,total_questions:10,correct:8,incorrect:1,blank:1,uncertain:0,accuracy_pct:80},
  trend:[
    {job_id:'done-2',day:'2026-10-14',total:5,correct:3,wrong:2,accuracy_pct:60},
    {job_id:'done-2',day:'2026-10-17',total:5,correct:5,wrong:0,accuracy_pct:100}
  ],
  weak_points:[
    {knowledge_point:'分数除法',wrong_count:1,total_count:3,error_rate_pct:33.3},
    {knowledge_point:'解方程',wrong_count:1,total_count:2,error_rate_pct:50}
  ],
  mistakes:[
    {job_id:'done-2',day:'2026-10-17',page:1,number:'3(1)',status:'incorrect',question:'计算 \\(\\frac{3}{4}\\div\\frac{1}{2}\\)',student_answer:'3/8',expected_answer:'3/2',explanation:'除以分数等于乘它的倒数',knowledge_point:'分数除法'},
    {job_id:'done-2',day:'2026-10-14',page:1,number:'5',status:'blank',question:'解方程 2x+4=10',student_answer:'',expected_answer:'x=3',explanation:'未作答，先两边同时减4',knowledge_point:'解方程'}
  ]
};
const mockClassOverview={
  filters:{day_from:'2026-10-01',day_to:'2026-10-30',grade:''},
  available_grades:['四年级','五年级'],
  summary:{confirmed_jobs:4,pending_jobs:1,student_count:3,total_questions:12,correct:8,incorrect:3,blank:1,uncertain:0,accuracy_pct:66.7,truncated:false},
  weak_points:[
    {knowledge_point:'分数除法',wrong_count:2,total_count:4,student_count:2,students:['小明','小红'],error_rate_pct:50},
    {knowledge_point:'解方程',wrong_count:1,total_count:3,student_count:1,students:['小乐'],error_rate_pct:33.3}
  ],
  common_mistakes:[
    {
      question:'计算 \\(\\frac{3}{4}\\div\\frac{1}{2}\\)',
      expected_answer:'3/2',
      knowledge_point:'分数除法',
      sample_explanation:'除以分数等于乘它的倒数',
      latest_day:'2026-10-17',
      wrong_count:2,
      blank_count:0,
      student_count:2,
      students:[
        {student_id:'student-1',student_name:'小明',job_id:'done-2',question_id:'q1',day:'2026-10-17',number:'3(1)',status:'incorrect',student_answer:'3/8'},
        {student_id:'student-2',student_name:'小红',job_id:'done-2',question_id:'q1',day:'2026-10-17',number:'3(1)',status:'incorrect',student_answer:'1/8'}
      ]
    },
    {
      question:'解方程 2x+4=10',
      expected_answer:'x=3',
      knowledge_point:'解方程',
      sample_explanation:'两边同时减4',
      latest_day:'2026-10-14',
      wrong_count:1,
      blank_count:1,
      student_count:1,
      students:[
        {student_id:'student-3',student_name:'小乐',job_id:'done-2',question_id:'q2',day:'2026-10-14',number:'5',status:'blank',student_answer:''}
      ]
    }
  ],
  student_alerts:[]
};
const server=http.createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  if(!pathname.startsWith('/static/')){res.writeHead(404);res.end();return;}
  const file=path.resolve(root,'.'+pathname);
  if(!file.startsWith(path.join(root,'static')+path.sep)){res.writeHead(403);res.end();return;}
  try{
    const bytes=await fs.readFile(file);
    res.writeHead(200,{'content-type':contentTypes[path.extname(file)]||'application/octet-stream'});
    res.end(bytes);
  }catch{res.writeHead(404);res.end();}
});
const listen=()=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const close=()=>new Promise(resolve=>server.close(resolve));
async function test(){
  await fs.mkdir(shots,{recursive:true});await listen();
  const browser=await chromium.launch({headless:true});
  const errors=[],apiWrites=[];
  try{
    for(const size of [{width:320,height:568,name:'compact'},{width:390,height:844,name:'mobile'},{width:1280,height:900,name:'desktop'}]){
      const page=await browser.newPage({viewport:{width:size.width,height:size.height}});
      page.on('pageerror',e=>errors.push(size.name+': '+e.message));
      const studentList=[{id:'student-1',name:'小明',grade:'四年级'},{id:'student-long',name:'用于检查窄屏布局的较长学生显示名称',grade:'四年级'},...Array.from({length:5},(_,i)=>({id:'student-'+(i+2),name:'学生'+(i+2),grade:'四年级'}))];
      await page.route('**/api/**',route=>{
        const req=route.request(),url=new URL(req.url()),p=url.pathname;
        if(req.method()!=='GET')apiWrites.push(req.method()+' '+p);
        if(p.startsWith('/api/students/')&&p.endsWith('/analytics')){
          const id=p.split('/')[3];
          const stu=studentList.find(s=>s.id===id)||{id,name:'学生',grade:'四年级'};
          return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({...mockStudentAnalytics,student:stu})});
        }
        if(p.startsWith('/api/students/')&&req.method()==='PUT'){
          const id=p.split('/')[3],body=req.postDataJSON();
          const stu=studentList.find(s=>s.id===id);
          if(stu){stu.name=body.name;stu.grade=body.grade;}
          return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(stu||{id,...body})});
        }
        const response=p==='/api/me'?{user:{user_id:'offline',display_name:'演示老师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true}:
          p==='/api/students'?studentList:
          p==='/api/analytics/overview'?{...mockClassOverview,filters:{day_from:url.searchParams.get('day_from')||'',day_to:url.searchParams.get('day_to')||'',grade:url.searchParams.get('grade')||''}}:
          p==='/api/jobs'&&req.method()==='POST'?{id:submittedJob.id}:
          p==='/api/jobs/new-job'?submittedJob:
          p==='/api/papers'?[{id:mockPaper.id,title:mockPaper.title,grade:mockPaper.grade,status:'ready',pages:2}]:
          p==='/api/papers/'+mockPaper.id?mockPaper:
          p==='/api/jobs'?(url.searchParams.get('day_from')==='2027-01-01'?{items:[],total:0,counts:{pending:2,needs_attention:1,processing:1,confirmed_today:1}}:{items:mockJobs,total:mockJobs.length,counts:{pending:2,needs_attention:1,processing:1,confirmed_today:1}}):null;
        return route.fulfill({status:response===null?404:200,contentType:'application/json',body:JSON.stringify(response??{detail:'Not in offline fixture'})});
      });
      const base=`http://127.0.0.1:${server.address().port}/static/index.html`;
      await page.goto(base+'#queue');
      await page.locator('#jobs-list .job-card').first().waitFor();
      if(size.width<=390){
        const navFits=await page.locator('.bottom-nav a').evaluateAll((links,vw)=>links.map(a=>{const r=a.getBoundingClientRect();return {left:r.left,right:r.right,h:r.height,fits:r.left>=-0.5&&r.right<=vw+0.5&&r.height>=44};}),size.width);
        assert.equal(navFits.length,5,'bottom nav shows all 5 destinations');
        assert(navFits.every(item=>item.fits),`${size.name}: every bottom-nav tab must stay inside viewport without clipping: ${JSON.stringify(navFits)}`);
      }
      assert.equal(await page.locator('#jobs-list .job-card').count(),3,'shows all synthetic jobs');
      assert.equal(await page.locator('#jobs-list .job-card-footer a').first().textContent().then(s=>s.trim()),'继续复核 →');
      // Stat cards act as real clickable filter shortcuts.
      await Promise.all([
        page.waitForResponse(res=>new URL(res.url()).pathname==='/api/jobs'&&new URL(res.url()).searchParams.get('filter')==='confirmed'),
        page.locator('[data-stat-filter="confirmed"]').click()
      ]);
      assert.equal(await page.locator('[data-filter="confirmed"]').getAttribute('aria-pressed'),'true','clicking confirmed stat switches filter');
      await Promise.all([
        page.waitForResponse(res=>new URL(res.url()).pathname==='/api/jobs'&&new URL(res.url()).searchParams.get('filter')==='pending'),
        page.locator('[data-stat-filter="pending"]').first().click()
      ]);
      assert.equal(await page.locator('[data-filter="pending"]').getAttribute('aria-pressed'),'true','clicking pending stat restores filter');
      // Clicking the card header coordinates activates the stretched card link without needing the footer button.
      const firstHead=page.locator('#jobs-list .job-card').first().locator('.job-card-head strong');
      await firstHead.evaluate(el=>el.scrollIntoView({block:'center'}));
      const cardHeadBox=await firstHead.boundingBox();
      await page.mouse.click(cardHeadBox.x+cardHeadBox.width/2,cardHeadBox.y+cardHeadBox.height/2);
      await page.waitForFunction(()=>location.hash==='#review/pending-1');
      await page.goto(base+'#queue');
      await page.locator('#jobs-list .job-card').first().waitFor();
      assert.equal(await page.locator('#job-filter-panel').evaluate(el=>el.open),false,'advanced filters start collapsed');
      await page.locator('#job-filter-panel>summary').click();
      await page.locator('#job-student-filter').selectOption('student-1');
      assert.equal(await page.locator('#job-filter-status').isVisible(),true,'applied filters remain visible while collapsed');
      assert.equal(await page.locator('#job-filter-clear').isVisible(),true,'active filter offers inline clear button even when jobs exist');
      await page.locator('#job-filter-clear').click();
      assert.equal(await page.locator('#job-filter-status').isVisible(),false,'inline clear button resets active filters');
      await page.locator('#job-student-filter').selectOption('student-1');
      await page.locator('#job-filter-panel>summary').click();
      assert.equal(await page.locator('#job-filter-panel').evaluate(el=>el.open),false);
      await page.screenshot({path:path.join(shots,`queue-${size.name}.png`),fullPage:true});
      // An empty filtered result should offer a reset, not suggest uploading a duplicate job.
      await page.locator('#job-filter-panel>summary').click();
      for(const id of ['job-day-from','job-day-to']){
        const fits=await page.locator('#'+id).evaluate(el=>{
          const rect=el.getBoundingClientRect(),parent=el.parentElement.getBoundingClientRect();
          return rect.left>=parent.left-1&&rect.right<=parent.right+1&&rect.height>=44;
        });
        assert(fits,`${size.name}: ${id} stays inside its date-range column`);
      }
      await page.locator('#job-day-from').fill('2027-01-01');
      await page.locator('#jobs-list [data-clear-job-filters]').waitFor({state:'visible'});
      assert.match(await page.locator('#jobs-list').textContent(),/没有符合筛选条件/);
      await page.locator('[data-clear-job-filters]').click();
      await page.locator('#jobs-list .job-card').first().waitFor({state:'visible'});
      assert.equal(await page.locator('#jobs-list .job-card').count(),3);
      assert.equal(await page.locator('[data-filter="all"]').getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('#job-filter-status').isVisible(),false);
      await page.locator('#job-filter-panel>summary').click();
      await page.goto(base+'#upload');
      await page.locator('#student-select option[value="student-1"]').waitFor({state:'attached'});
      await page.locator('#student-select').selectOption('student-1');
      for(const value of ['', '2026-10-28', '2030-12-31']){
        await page.locator('#assignment-day').fill(value);
        const field=await page.locator('#assignment-day').evaluate(el=>{
          const rect=el.getBoundingClientRect(),parent=el.parentElement.getBoundingClientRect();
          return {left:rect.left,right:rect.right,parentLeft:parent.left,parentRight:parent.right,height:rect.height,value:el.value,valid:el.validity.valid};
        });
        assert(field.left>=field.parentLeft-1&&field.right<=field.parentRight+1,`${size.name}: date input must stay inside its field`);
        assert(field.height>=44,`${size.name}: an empty date must keep its touch target`);
        assert.equal(field.value,value,'date editing keeps ISO values');
        assert.equal(field.valid,Boolean(value),'required-date validation remains native');
      }
      await page.locator('#assignment-day').fill('2026-10-28');
      await page.locator('#student-select').selectOption('student-long');
      const studentRow=await page.locator('.upload-details-panel .input-row').evaluate(el=>{
        const select=el.querySelector('select').getBoundingClientRect(),button=el.querySelector('button').getBoundingClientRect(),row=el.getBoundingClientRect();
        return {selectRight:select.right,buttonLeft:button.left,buttonRight:button.right,rowRight:row.right,selectHeight:select.height,buttonHeight:button.height};
      });
      assert(studentRow.selectRight<=studentRow.buttonLeft,'student selection and new-student button never overlap');
      assert(studentRow.buttonRight<=studentRow.rowRight+1,'new-student button stays inside the card');
      assert(Math.abs(studentRow.selectHeight-studentRow.buttonHeight)<=1,'student controls have matching heights');
      await page.locator('#student-select').selectOption('student-1');
      if(size.width<=390){
        assert.equal(await page.locator('.upload-pick-actions').isVisible(),true,'mobile offers explicit camera and library actions');
        assert.equal(await page.locator('#camera-input').getAttribute('capture'),'environment','camera picker requests rear camera');
        assert.equal(await page.locator('#camera-input').getAttribute('accept'),'image/*');
        const picker=page.locator('.upload-pick-actions label[for="camera-input"]');
        assert.equal(await picker.getAttribute('tabindex'),'0','拍照入口支持键盘聚焦');
        const fileChooser=page.waitForEvent('filechooser');
        await picker.focus();await page.keyboard.press('Enter');
        assert.equal((await fileChooser).isMultiple(),false,'回车键应触发手机拍照文件选择器');
      }
      assert.equal(await page.locator('#upload-submit-title').textContent(),'等待选择照片');
      const image=worksheetPng();
      await page.locator('#photo-input').setInputFiles([{name:'first.png',mimeType:'image/png',buffer:image},{name:'second.png',mimeType:'image/png',buffer:worksheetPng(1)}]);
      await page.locator('#photo-count').filter({hasText:/已选择\s*2\s*张/}).waitFor();
      assert.equal(await page.locator('.photo-tile').count(),2);
      assert.equal(await page.locator('.photo-tile').first().locator('[data-remove-photo]').isVisible(),false,'deletion hidden until needed');
      await page.locator('.photo-tile').first().locator('.photo-actions>summary').click();
      assert.equal(await page.locator('.photo-tile').first().locator('[data-remove-photo]').isVisible(),true,'deletion still available');
      await page.locator('.photo-tile').first().locator('[data-move-photo][data-direction="1"]').click();
      assert.match(await page.locator('.photo-tile').first().locator('p').textContent(),/second.png/,'photo reorder still works');
      assert.match(await page.locator('#upload-submit-detail').textContent(),/小明/);
      // Importing a ready paper inside upload advanced section pre-fills reference & shows linked banner.
      await page.locator('.upload-advanced > summary').click();
      await page.locator('#upload-paper-select option[value="paper-ref-1"]').waitFor({state:'attached'});
      await page.locator('#upload-paper-select').selectOption('paper-ref-1');
      await page.locator('#upload-linked-paper').waitFor({state:'visible'});
      assert.match(await page.locator('#reference').inputValue(),/四年级期中计算卷[\s\S]*参考答案：100/);
      await page.locator('#upload-unlink-paper').click();
      assert.equal(await page.locator('#upload-linked-paper').isHidden(),true);
      await page.locator('.upload-advanced > summary').click();
      await page.screenshot({path:path.join(shots,`upload-${size.name}.png`),fullPage:true});
      if(size.width<=390){
        const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
        assert(overflow<=2,'mobile upload should not have page-level horizontal overflow: '+overflow);
        if(size.name==='mobile'){
          await page.evaluate(()=>document.documentElement.dataset.theme='dark');
          await page.screenshot({path:path.join(shots,'upload-mobile-dark.png'),fullPage:true});
        }
      }
      if(size.name==='mobile'){
        await page.locator('#submit-upload').click();
        assert.match(await page.locator('#confirm-dialog-message').innerText(),/小明[\s\S]*2张作业/);
        assert.deepEqual(apiWrites,[],'确认前不得上传或开始计费');
        await page.locator('#confirm-dialog-cancel').click();
        assert.equal(await page.locator('.photo-tile').count(),2,'取消提交保留选中的照片');
        await page.locator('#submit-upload').click();
        const submitted=page.waitForRequest(request=>request.method()==='POST'&&request.url().endsWith('/api/jobs'));
        await page.locator('#confirm-dialog-ok').click();
        const request=await submitted;
        assert.match(request.postData(),/name="submit_key"\r?\n\r?\n[^\r\n]+/,'确认提交使用非空的幂等键');
        await page.locator('#review-view .processing-card').waitFor();
        assert.deepEqual(apiWrites,['POST /api/jobs'],'一次确认只提交一次作业');
        // Verify opt-in repeat-paper banner when uploading with a linked paper and returning to #upload
        await page.goto(base+'#upload');
        await page.locator('.upload-advanced > summary').click();
        await page.locator('#upload-paper-select').selectOption('paper-ref-1');
        await page.locator('#upload-linked-paper').waitFor({state:'visible'});
        await page.locator('#photo-input').setInputFiles([{name:'third.png',mimeType:'image/png',buffer:image}]);
        await page.locator('#student-select').selectOption('student-1');
        await page.locator('#submit-upload').click();
        await page.locator('#confirm-dialog-ok').click();
        await page.locator('#review-view .processing-card').waitFor();
        await page.goto(base+'#upload');
        await page.locator('#upload-repeat-paper').waitFor({state:'visible'});
        assert.match(await page.locator('#upload-repeat-paper-text').innerText(),/四年级期中计算卷/);
        assert.equal(await page.locator('#reference').inputValue(),'','repeat-paper banner never silently pre-fills reference before click');
        await page.locator('#upload-repeat-apply').click();
        await page.locator('#upload-linked-paper').waitFor({state:'visible'});
        assert.equal(await page.locator('#upload-repeat-paper').isHidden(),true);
        assert.match(await page.locator('#reference').inputValue(),/四年级期中计算卷/);
        await page.locator('#upload-unlink-paper').click();
        await page.goto(base+'#students');
        const lastCard=page.locator('#students-list .job-card').nth(6);
        const manage=lastCard.locator('summary'),remove=lastCard.locator('[data-delete-student]');
        await manage.click();
        await remove.click({timeout:5000});
        await page.locator('#confirm-dialog[open]').waitFor();
        assert.equal(await page.locator('#confirm-dialog-cancel').evaluate(el=>el===document.activeElement),true);
        await page.keyboard.press('Escape');
        await page.locator('#confirm-dialog').waitFor({state:'hidden'});
        assert.equal(await remove.evaluate(el=>el===document.activeElement),true,'取消后回到学生删除入口');
        // Verify student editing, analytics/wrong-question book tabs, keyboard nav, job deletion & pagination hide.
        const firstCard=page.locator('#students-list .job-card').first();
        await firstCard.locator('.card-menu > summary').click();
        await firstCard.locator('[data-edit-student="student-1"]').click();
        await page.locator('#student-dialog[open]').waitFor();
        const closeBox=await page.locator('#student-dialog .icon-button').boundingBox();
        assert.ok(closeBox&&closeBox.width>=44&&closeBox.height>=44,`dialog icon close button must be >=44x44: ${JSON.stringify(closeBox)}`);
        assert.equal(await page.locator('#student-dialog-title').textContent(),'编辑学生档案');
        await page.locator('#student-grade').selectOption('五年级');
        await page.locator('#student-form button[type="submit"]').click();
        await page.locator('#student-dialog').waitFor({state:'hidden'});
        assert.match(await firstCard.textContent(),/五年级/,'student grade updates live after editing');

        await page.locator('#students-list [data-student-history="student-1"]').click();
        await page.locator('#student-history .student-mistake-card').first().waitFor();
        assert.equal(await page.locator('#student-tab-analytics').getAttribute('aria-selected'),'true');
        assert.equal(await page.locator('#student-history .student-mistake-card').count(),2);
        assert.equal(await page.locator('#student-history .badge.incorrect').count(),1,'incorrect mistake uses incorrect badge');
        assert.equal(await page.locator('#student-history .badge.blank').count(),1,'blank mistake uses blank badge');
        await page.locator('#student-history [data-mistake-point="分数除法"]').click();
        assert.equal(await page.locator('#student-history .student-mistake-card').count(),1,'knowledge point chip filters wrong-question book');
        assert.equal(await page.locator('#student-history [data-mistake-point="分数除法"]').evaluate(el=>document.activeElement===el),true,'filtering mistakes preserves focus on selected knowledge-point chip');
        await page.screenshot({path:path.join(shots,'student-analytics-mobile-dark.png'),fullPage:true});
        const studentOverflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
        assert(studentOverflow<=2,'student analytics drawer must not cause horizontal overflow: '+studentOverflow);

        // Keyboard ArrowRight switches to 作业记录 tab
        await page.locator('#student-tab-analytics').focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('#student-tab-jobs').getAttribute('aria-selected'),'true');
        await page.locator('#student-history .job-card').first().waitFor();
        assert.equal(await page.locator('#student-history .job-pagination').isHidden(),true,'pagination stays hidden when student has <=30 jobs');
        await page.locator('#student-history .job-card .card-menu > summary').first().click();
        await page.locator('#student-history [data-delete-job="pending-1"]').click();
        await page.locator('#confirm-dialog[open]').waitFor();
        await page.locator('#confirm-dialog-cancel').click();
        await page.locator('#close-history').click();
        assert.equal(await page.locator('#student-history').isHidden(),true);

        // Verify zero-AI class common-mistake overview disclosure, kp filter, direct links & zero overflow.
        assert.equal(await page.locator('#class-analytics-panel').evaluate(el=>el.open),false,'class analytics starts collapsed to keep students view clean');
        await page.locator('#class-analytics-panel > summary').click();
        await page.locator('#class-analytics-root .class-common-card').first().waitFor();
        assert.equal(await page.locator('#class-analytics-root .class-common-card').count(),2);
        assert.equal(await page.locator('#class-analytics-root .class-student-link').first().getAttribute('href'),'#review/done-2?q=q1');
        await page.locator('#class-analytics-root [data-class-kp="分数除法"]').click();
        assert.equal(await page.locator('#class-analytics-root .class-common-card').count(),1,'class kp filter narrows cards locally');
        assert.equal(await page.locator('#class-analytics-root [data-class-kp="分数除法"]').evaluate(el=>document.activeElement===el),true,'class kp filter preserves chip focus');
        await page.locator('#class-analytics-root [data-copy-class-report]').click();
        const classOverflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
        assert(classOverflow<=2,'class analytics panel must not overflow horizontally: '+classOverflow);
        await page.locator('#class-analytics-panel > summary').click();
      } else {
        await page.goto(base+'#students');
        await page.locator('#class-analytics-panel > summary').click();
        await page.locator('#class-analytics-root .class-common-card').first().waitFor();
        const classOverflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
        assert(classOverflow<=2,`${size.name}: class analytics panel must not overflow horizontally: ${classOverflow}`);
        await page.locator('#class-analytics-panel > summary').click();
      }
      await page.close();
    }
    for(const width of [320,390,768,1280]){
      const page=await browser.newPage({viewport:{width,height:844}});
      page.on('pageerror',e=>errors.push('queue deletion '+width+': '+e.message));
      let jobs=width===390?mockJobs.slice(0,1):[...mockJobs],failDelete=true,failRefresh=width===320,release;
      const initialCount=jobs.length,remainingCount=initialCount-1;
      const writes=[];
      await page.route('**/api/**',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(request.method()==='DELETE'){
          assert.equal(request.headers()['x-autograde-confirm-delete'],'yes','确认后的删除请求携带确认标记');
          writes.push(url.pathname);
          if(failDelete)return route.fulfill({status:503,contentType:'application/json',body:'{"detail":"模拟删除失败"}'});
          await new Promise(resolve=>{release=resolve;});
          jobs=jobs.filter(job=>url.pathname!=='/api/jobs/'+job.id);
          return route.fulfill({status:200,contentType:'application/json',body:'{"ok":true}'});
        }
        if(url.pathname==='/api/jobs'&&jobs.length===2&&failRefresh){
          failRefresh=false;
          return route.fulfill({status:503,contentType:'application/json',body:'{"detail":"模拟刷新失败"}'});
        }
        const counts={pending:jobs.filter(j=>j.status!=='confirmed').length,needs_attention:jobs.filter(j=>j.status==='review').length,processing:jobs.filter(j=>j.status==='processing').length,confirmed_today:jobs.filter(j=>j.status==='confirmed').length};
        const body=url.pathname==='/api/me'?{user:{user_id:'offline',display_name:'测试老师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true}:
          url.pathname==='/api/students'?[]:url.pathname==='/api/jobs'?{items:jobs,total:jobs.length,counts}:null;
        await route.fulfill({status:body?200:404,contentType:'application/json',body:JSON.stringify(body||{})});
      });
      await page.goto(`http://127.0.0.1:${server.address().port}/static/index.html#queue`);
      const remove=page.locator('[data-delete-job="pending-1"]'),draftKey='autograde.review-draft:offline:pending-1';
      const openJobMenu=async id=>{
        const menu=page.locator('.job-card',{has:page.locator(`[data-delete-job="${id}"]`)}).locator('.card-menu');
        if(!(await menu.evaluate(el=>el.open)))await menu.locator(':scope > summary').click();
      };
      await page.locator('#jobs-list .job-card').first().waitFor({state:'visible'});
      if(initialCount>1)assert.equal(await page.locator('[data-delete-job="working-3"]').isDisabled(),true,'清单中处理任务保留进度入口，禁用删除');
      // Queue polling can replace the card between separate browser calls.
      await page.waitForFunction(()=>{
        const box=document.querySelector('#jobs-list .job-card .card-menu-trigger')?.getBoundingClientRect();
        return box?.width>=44&&box.height>=44;
      },null,{timeout:5000});
      const gaps=await page.locator('#jobs-list .job-card-footer').evaluateAll(rows=>rows.map(row=>{
        const link=row.querySelector('.job-card-primary').getBoundingClientRect();
        const trigger=row.querySelector('.card-menu-trigger').getBoundingClientRect();
        return Math.abs(trigger.top-link.top)<2?trigger.left-link.right:trigger.top-link.bottom;
      }));
      assert(gaps.every(gap=>gap>=6),'更多菜单与继续复核按钮之间保留间距，点击区域不重叠');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'清单按钮在窄屏无横向溢出');
      await page.evaluate(key=>localStorage.setItem(key,'{"fixture":true}'),draftKey);
      await openJobMenu('pending-1');
      await remove.click();
      assert.match(await page.locator('#confirm-dialog-message').innerText(),/小明.*2026-10-18.*所有题目、照片和家长回复.*不能撤销/);
      assert.deepEqual(writes,[],'确认框打开时不能提前发送删除请求');
      await page.locator('#confirm-dialog-cancel').click();
      assert.deepEqual(writes,[],'取消清单删除不发请求');
      assert.notEqual(await page.evaluate(key=>localStorage.getItem(key),draftKey),null);
      await openJobMenu('pending-1');
      await remove.click();
      if(width===390){
        await remove.evaluate(async button=>{
          const dialog=document.querySelector('#confirm-dialog');
          const closed=new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
          dialog.close('cancel');
          button.click();
          await closed;
        });
        assert.deepEqual(writes,[],'较早的关闭事件不能代替最新的确认');
      }
      await page.locator('#confirm-dialog-ok').click();
      await page.waitForFunction(()=>document.querySelector('#toast').textContent==='模拟删除失败');
      assert.equal(await remove.isEnabled(),true,'删除失败后恢复按钮');
      assert.equal(await page.locator('#jobs-list .job-card').count(),initialCount,'删除失败保留清单记录');
      assert.notEqual(await page.evaluate(key=>localStorage.getItem(key),draftKey),null,'删除失败不丢草稿');
      failDelete=false;
      const deleting=page.waitForRequest(request=>request.method()==='DELETE');
      await openJobMenu('pending-1');
      await remove.click();
      await page.locator('#confirm-dialog-ok').click();
      await deleting;
      assert.equal(await page.locator('#jobs-list').getAttribute('aria-busy'),'true');
      const locked=page.locator(initialCount>1?'[data-delete-job="done-2"]':'[data-delete-job="pending-1"]');
      assert.equal(await locked.isDisabled(),true,'请求期间删除入口保持锁定');
      const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/jobs');
      await page.locator('#refresh').click();await refreshed;
      assert.equal(await locked.isDisabled(),true,'刷新列表也不解除删除锁');
      release();
      await page.waitForFunction(count=>document.querySelector('#list-count').textContent===String(count)&&document.querySelector('#jobs-list').getAttribute('aria-busy')==='false',remainingCount);
      assert.equal(await remove.count(),0,'删除后直接更新清单，无需进入复核页');
      const focused=remainingCount?page.locator('#jobs-list .job-card-footer a').first():page.locator('#refresh');
      assert.equal(await focused.evaluate(el=>document.activeElement===el),true,'删除后焦点落在相邻作业，空清单回到刷新入口');
      if(width===320){
        assert.match(await page.locator('#toast').innerText(),/作业已删除，清单刷新失败/);
        const recovered=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/jobs');
        await page.locator('#refresh').click();await recovered;
        await page.waitForFunction(()=>document.querySelector('#stat-review').textContent==='0');
        assert.equal(await page.locator('#refresh').evaluate(el=>document.activeElement===el),true,'手动刷新后焦点留在刷新按钮');
      }
      assert.equal(await page.locator('#stat-review').innerText(),'0','删除后刷新统计');
      assert.equal(await page.evaluate(key=>localStorage.getItem(key),draftKey),null,'成功删除后清理对应草稿');
      assert.deepEqual(writes,['/api/jobs/pending-1','/api/jobs/pending-1'],'失败和重试都只作用于选中的整份作业');
      assert.equal(new URL(page.url()).hash,'#queue');
      if(width===390)await page.screenshot({path:path.join(shots,'queue-delete-mobile.png'),fullPage:true});
      await page.close();
    }

    // Verify cards at index >= 7 (content-visibility: auto) still show clickable card-menu panels without paint clipping.
    {
      const page=await browser.newPage({viewport:{width:390,height:844}});
      page.on('pageerror',e=>errors.push('card-menu-clip: '+e.message));
      const manyJobs=Array.from({length:10},(_,i)=>({
        id:'bulk-'+(i+1),student_name:'学生'+(i+1),grade:'五年级',day:'2026-10-18',status:'review',pages:1,error:null
      }));
      await page.route('**/api/**',route=>{
        const url=new URL(route.request().url()),p=url.pathname;
        const body=p==='/api/me'?{user:{user_id:'offline',display_name:'演示老师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true}:
          p==='/api/students'?[{id:'student-1',name:'小明',grade:'五年级'}]:
          p==='/api/jobs'?{items:manyJobs,total:manyJobs.length,counts:{pending:10,needs_attention:10,processing:0,confirmed_today:0}}:{};
        return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
      });
      await page.goto(`http://127.0.0.1:${server.address().port}/static/index.html#queue`);
      await page.locator('#jobs-list .job-card').nth(7).waitFor();
      const eighthCard=page.locator('#jobs-list .job-card').nth(7);
      await eighthCard.scrollIntoViewIfNeeded();
      await eighthCard.locator('.card-menu-trigger').click();
      const eighthDelete=eighthCard.locator('[data-delete-job="bulk-8"]');
      assert.equal(await eighthDelete.isVisible(),true,'第8张作业卡打开···菜单后删除按钮必须可见不被 content-visibility 裁切');
      const box=await eighthDelete.boundingBox();
      assert.ok(box&&box.width>=44&&box.height>=44,`第8张作业卡删除按钮触控尺寸异常: ${JSON.stringify(box)}`);
      await eighthDelete.click();
      await page.locator('#confirm-dialog[open]').waitFor();
      await page.locator('#confirm-dialog-cancel').click();
      await page.close();
    }
    assert.deepEqual(errors,[],'no uncaught browser exception');
    assert.deepEqual(apiWrites,['POST /api/jobs','POST /api/jobs','PUT /api/students/student-1'],'浏览、取消操作和测试确认框不产生额外写请求');
    console.log('Workspace queue/upload Chromium smoke: PASS');
  }finally{await browser.close();await close();}
}
test().catch(e=>{console.error(e);process.exitCode=1;server.close();});
