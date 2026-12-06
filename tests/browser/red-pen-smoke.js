// Production UI, synthetic jobs and images; every API request is intercepted.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..'),shots=path.join(root,'test-results/browser');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml'};
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost'),file=path.resolve(root,'.'+url.pathname);
  if(!url.pathname.startsWith('/static/')||!file.startsWith(path.join(root,'static')+path.sep)){res.writeHead(404);res.end();return;}
  try{const body=await fs.readFile(file);res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'});res.end(body);}
  catch{res.writeHead(404);res.end();}
});
function fixture(){
  return {id:'red-pen',student_name:'批注回归',grade:'四年级',day:'2026-10-27',status:'review',revision:1,feedback_revision:1,reviewed:false,teacher_notes:'',feedback:'',evidence:[],calls:[],materials:[],error:null,
    photos:[{id:'paper1',page:1,recognized:true},{id:'paper2',page:2,recognized:true}],
    result:{questions:Array.from({length:3},(_,i)=>({id:'q'+i,page:i===0?1:2,number:String(i+1),question:'2+3',student_answer:i===2?'6':'5',expected_answer:'5',status:['uncertain','correct','incorrect'][i],explanation:'合成数据，仅验证交互',knowledge_point:'加法',reviewed:i===1,judgment_pending:false,bbox:{x:.1,y:i===2?.55:.2,width:.7,height:.2},red_strokes:[],
      step_review:i===1?{summary:'答案正确，但中间一步有问题',issues:[{text:'第二步的等式不成立',anchor_ids:[1],bbox:{x:.2,y:.26,width:.25,height:.06},state:'pending'}]}:null})),observations:[],warnings:[],image_notes:[],note_links:{},warning_states:{},notes_pending:false}};
}
async function selectQuestion(page,index,mobile){await page.locator(mobile?'#mobile-review-select':'#review-jump-select').selectOption(String(index));}
async function chooseVerdict(page,index,status){
  const direct=page.locator(`[data-question="${index}"] .verdict-uncertain-pair [data-verdict="${status}"]`);
  if(await direct.isVisible()){await direct.click();return;}
  const el=page.locator(`[data-question="${index}"] .verdict-choice`);
  if(!(await el.evaluate(x=>x.open)))await el.locator(':scope > summary').click();
  await el.locator(`[data-verdict="${status}"]`).click();
}
async function stroke(page){
  const canvas=await page.locator('#red-pen-canvas').boundingBox(),scroll=await page.locator('#image-scroll').boundingBox();
  const top=Math.max(canvas.y,scroll.y),bottom=Math.min(canvas.y+canvas.height,scroll.y+scroll.height);
  assert.ok(bottom-top>50,'the image retains usable drawing space');
  const y=top+(bottom-top)*.45;
  await page.mouse.move(canvas.x+canvas.width*.18,y);await page.mouse.down();
  await page.mouse.move(canvas.x+canvas.width*.46,y+12,{steps:10});await page.mouse.up();
}
async function run(){
  await fs.mkdir(shots,{recursive:true});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true}),errors=[];
  try{
    for(const size of [{width:390,height:844,name:'mobile'},{width:1280,height:900,name:'desktop'}]){
      console.log('Testing red pen on '+size.name);
      const page=await browser.newPage({viewport:{width:size.width,height:size.height},hasTouch:size.name==='mobile'});
      let job=fixture(),releaseSave,markSaveStarted,releaseStep,markStepStarted,holdSave=false,holdStep=false;
      const writes=[],downloads=[];
      page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
      page.on('download',d=>downloads.push(d));page.on('dialog',d=>d.accept());
      await page.route('**/api/**',async route=>{
        const request=route.request(),url=new URL(request.url()),method=request.method();let body;
        if(method!=='GET')writes.push({method,path:url.pathname,body:request.postDataJSON()});
        if(method==='PUT'&&url.pathname.endsWith('/review')){
          const value=request.postDataJSON();
          if(holdSave){holdSave=false;await new Promise(resolve=>{releaseSave=resolve;markSaveStarted();});}
          job.result=value.result;job.revision++;job.updated=Date.now();
          for(const q of job.result.questions)if(value.confirm_questions?.includes(q.id)){q.reviewed=true;q.judgment_pending=false;}
          job.reviewed=job.result.questions.every(q=>q.reviewed);body=job;
        }else if(method==='POST'&&url.pathname.endsWith('/review-steps')){
          if(holdStep){holdStep=false;await new Promise(resolve=>{releaseStep=resolve;markStepStarted();});}
          job.revision++;job.result.questions[request.postDataJSON().question_index].step_review=fixture().result.questions[1].step_review;body=job;
        }else if(method==='GET'){
          body=url.pathname==='/api/me'?{user:{user_id:'offline',display_name:'离线教师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true}:
            url.pathname==='/api/students'?[]:url.pathname==='/api/jobs'?{items:[],total:0,counts:{pending:1,needs_attention:1,processing:0,confirmed_today:0}}:job;
        }
        return route.fulfill({status:body?200:404,contentType:'application/json',body:JSON.stringify(body||{detail:'Unexpected API request'})});
      });
      await page.route('**/images/**',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1400"><rect width="1000" height="1400" fill="white"/></svg>'}));
      await page.goto('http://127.0.0.1:'+server.address().port+'/static/index.html#review/red-pen');
      await page.locator('.review-actions').waitFor({state:'attached'});
      assert.equal(await page.locator('[data-question] [data-warning-index]').count(),0,'record-management selectors stay out of the question flow');
      assert.equal(await page.locator('.question-editor [data-field]').count(),0);
      await chooseVerdict(page,0,'correct');
      await page.waitForFunction(()=>document.querySelector('#review-jump-select').value==='2'&&!document.querySelector('[data-review-next-priority]').disabled);
      assert.equal(job.result.questions[0].status,'correct');assert.equal(job.result.questions[0].reviewed,true);
      assert.deepEqual(writes.map(r=>r.method),['PUT'],'direct teacher judgment has no model call');
      const editor=page.locator('[data-question="2"] .question-editor');
      await editor.locator(':scope > summary').click();
      await page.waitForFunction(()=>document.querySelectorAll('[data-question="2"] math-field').length===2);
      assert.equal(await editor.locator('[data-field="expected_answer"]').isVisible(),false,'reference and explanation stay in the advanced section');
      assert.equal(await editor.locator('[data-field]').count(),6,'each editable field has one source');
      await selectQuestion(page,1,size.name==='mobile');
      assert.equal(await page.locator('[data-question="1"] .question-advanced').evaluate(el=>el.open),false,'批注入口不依赖高级工具');
      await page.locator('[data-redpen-question="1"]').click();
      await page.locator('#full-image').evaluate(image=>image.complete?Promise.resolve():new Promise(resolve=>image.addEventListener('load',resolve,{once:true})));
      assert.equal(await page.locator('#red-pen-export').isDisabled(),true,'pending AI circles cannot be exported');
      await page.locator('#image-step-review [data-ink-state="accepted"]').click();
      assert.equal(await page.locator('#red-pen-export').isEnabled(),true);
      await page.locator('#red-pen-toggle').click();await stroke(page);
      const draftKey='autograde.review-draft:offline:red-pen';
      await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key)||'null')?.result.questions[1].red_strokes.length===1,draftKey);
      await page.locator('#zoom-in').click();
      const pixel=await page.evaluate(key=>{
        const point=JSON.parse(localStorage.getItem(key)).result.questions[1].red_strokes[0].points[2],canvas=document.querySelector('#red-pen-canvas');
        const cx=Math.max(1,Math.min(canvas.width-2,Math.round(point.x*canvas.width)));
        const cy=Math.max(1,Math.min(canvas.height-2,Math.round(point.y*canvas.height)));
        const data=canvas.getContext('2d').getImageData(cx-1,cy-1,3,3).data;
        let best=[0,255,255,0];
        for(let i=0;i<data.length;i+=4)if(data[i]>150&&data[i+1]<120&&data[i+3]>best[3])best=[data[i],data[i+1],data[i+2],data[i+3]];
        return best;
      },draftKey);
      assert.ok(pixel[0]>150&&pixel[1]<120&&pixel[3]>150,'zoom redraws the stored handwriting');
      if(size.name==='mobile'){
        const cdp=await page.context().newCDPSession(page),canvas=await page.locator('#red-pen-canvas').boundingBox(),scroll=await page.locator('#image-scroll').boundingBox();
        const x=canvas.x+canvas.width*.2,y=Math.max(canvas.y,scroll.y)+35;
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+50,y:y+15,id:1}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
        await cdp.detach();
      }
      await page.locator('#red-pen-save').click();
      await page.waitForFunction(()=>!document.querySelector('#image-question-select').disabled);
      assert.equal(await page.locator('#question-regions [data-region-question="2"]').isEnabled(),true,'saving releases the photo region controls');
      assert.equal(job.result.questions[1].status,'correct','step marks never turn a correct final answer into incorrect');
      assert.equal(job.result.questions[1].red_strokes.length,1,'canceled touch strokes are discarded');
      await page.locator('#image-question-select').selectOption('2');await page.locator('#image-question-select').selectOption('1');
      assert.equal(await page.locator('#red-pen-export').isEnabled(),true,'switching questions keeps page ink');
      await page.reload();await page.locator('.review-actions').waitFor({state:'attached'});await selectQuestion(page,1,size.name==='mobile');await page.locator('[data-redpen-question="1"]').click();
      await page.locator('#full-image').evaluate(image=>image.complete?Promise.resolve():new Promise(resolve=>image.addEventListener('load',resolve,{once:true})));
      assert.equal(await page.locator('#red-pen-export').isEnabled(),true,'saved handwriting and acceptance survive reload');
      await page.locator('#red-pen-export').click();
      await page.waitForFunction(()=>document.querySelector('#preview-dialog').open&&document.querySelector('#preview-image').naturalWidth===1000);
      const downloaded=page.waitForEvent('download');await page.locator('#red-export-download').click();
      const download=await downloaded,file=path.join(shots,'red-pen-'+size.name+'.jpg');await download.saveAs(file);
      const raw=await fs.readFile(file);assert.equal(raw[0],0xff);assert.equal(raw[1],0xd8);
      const dimensions=await page.evaluate(async data=>{
        const image=new Image();image.src='data:image/jpeg;base64,'+data;await image.decode();return [image.naturalWidth,image.naturalHeight];
      },raw.toString('base64'));
      assert.deepEqual(dimensions,[1000,1400],'export uses the upright image dimensions, not screen size');
      await page.screenshot({path:path.join(shots,'red-pen-'+size.name+'.png')});
      await page.locator('#preview-dialog [data-close="preview-dialog"]').click();await page.locator('[data-redpen-question="1"]').click();
      await page.locator('#red-pen-toggle').click();await stroke(page);
      const saveStarted=new Promise(resolve=>markSaveStarted=resolve);
      holdSave=true;await page.locator('#red-pen-export').click();await saveStarted;
      assert.equal(typeof releaseSave,'function');
      await page.locator('#image-dialog [data-close="image-dialog"]').click();
      if(size.name==='mobile'){
        assert.equal(await page.locator('#mobile-review-select').isDisabled(),true,
          '保存批注期间不可切换题目，以免发生数据错位');
      }
      releaseSave();
      // 图片对话框已关闭，内部题号控件不可作为操作解锁的依据。
      await page.waitForFunction(mobile=>{
        const selector=document.querySelector(mobile?'#mobile-review-select':'#review-jump-select');
        return !!selector&&!selector.disabled;
      },size.name==='mobile');
      if(size.name==='mobile'){
        await selectQuestion(page,0,true);
        await page.locator('[data-redpen-question="0"]').click();
      }else{
        const library=page.locator('.review-photo-library');if(!(await library.evaluate(el=>el.open)))await library.locator(':scope > summary').click();
        await page.locator('[data-image-page="0"]').click();
        await page.locator('[data-redpen-question="0"]').click();
      }
      assert.equal(await page.locator('#full-image').getAttribute('src'),'/images/paper1');
      assert.equal(downloads.length,1,'closing or changing photos while saving cancels the stale export');
      assert.equal(writes.filter(r=>r.method==='POST').length,0,'drawing, adopting, saving and exporting do not call the model');
      await page.locator('#image-dialog [data-close="image-dialog"]').click();
      if(size.name==='mobile'){await selectQuestion(page,1,true);await page.locator('[data-redpen-question="1"]').click();}
      else {
        // 桌面照片缩略图切换内嵌预览；红笔入口直接打开批注工作区。
        await page.locator('[data-image-page="1"]').click();
        await page.locator('[data-redpen-question="1"]').click();
      }
      assert.equal(await page.locator('#image-dialog').evaluate(el=>el.open),true);
      const stepStarted=new Promise(resolve=>markStepStarted=resolve);holdStep=true;
      await page.locator('#image-step-review [data-action="review-steps"]').click();
      assert.match(await page.locator('#confirm-dialog-message').innerText(),/调用1次 API/);
      assert.equal(writes.filter(r=>r.method==='POST').length,0,'重查步骤确认前不会调用模型');
      await page.locator('#confirm-dialog-ok').click();
      await stepStarted;
      await page.locator('#question-regions [data-region-question="2"]').click();releaseStep();
      await page.waitForFunction(()=>!document.querySelector('#image-question-select').disabled);
      assert.equal(await page.locator('#image-question-select').inputValue(),'2','a late step check does not switch back after the teacher views another question');
      assert.equal(await page.locator('#question-regions [data-region-question="1"]').isEnabled(),true,'step checks release the photo region controls');
      assert.equal(job.result.questions[1].status,'correct','an explicit step check retains the teacher verdict');
      await page.locator('#image-question-select').selectOption('1');
      assert.equal(await page.locator('#image-step-review [data-ink-state="accepted"]').count(),1,'the checked question has fresh candidates');
      assert.equal(writes.filter(r=>r.method==='POST').length,1,'the explicit AI button issues exactly one request');
      await page.close();
    }
    assert.deepEqual(errors,[]);console.log('Chromium mobile quick verdicts, red ink, save/reload, full-size export and stale-image guard: PASS');
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
run().catch(error=>{console.error(error);process.exitCode=1;server.close();});
