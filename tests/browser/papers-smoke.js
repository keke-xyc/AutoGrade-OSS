// Real paper UI, synthetic pages and intercepted APIs. Never calls a model.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {deflateSync}=require('node:zlib');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
const shots=path.join(root,'test-results/browser');
function chunk(type,payload){const data=Buffer.concat([Buffer.from(type),payload]);let crc=0xffffffff;for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}const result=Buffer.alloc(data.length+8);result.writeUInt32BE(payload.length,0);data.copy(result,4);result.writeUInt32BE((crc^0xffffffff)>>>0,data.length+4);return result;}
function photo(){const w=600,h=900,pixels=Buffer.alloc((w*3+1)*h,255);for(let y=0;y<h;y++){pixels[y*(w*3+1)]=0;if([120,170,350,400,640,690].some(n=>Math.abs(y-n)<3))for(let x=70;x<480;x++)pixels.fill(130,y*(w*3+1)+1+x*3,y*(w*3+1)+4+x*3);}const header=Buffer.alloc(13);header.writeUInt32BE(w,0);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);}
const picture=photo();
const server=http.createServer(async(req,res)=>{const name=new URL(req.url,'http://localhost').pathname;const file=name==='/'?path.join(root,'static/index.html'):path.resolve(root,'.'+name);if(!file.startsWith(path.join(root,'static')+path.sep)){res.writeHead(404).end();return;}try{const bytes=await fs.readFile(file);const type={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream';res.writeHead(200,{'content-type':type});res.end(bytes);}catch{res.writeHead(404).end();}});
const TAPE_DIAGRAM={schema_version:2,kind:'tape_diagram',title:'分数通分线段图',answer:'11/12',verified:true,verification_note:'图中数量关系已通过 SymPy 独立验算',drawing:{max_parts:12,bars:[{id:'b1',label:'3/4',segments:[{id:'s1',parts:9,text:'9/12',role:'known'},{id:'s2',parts:3,text:'',role:'neutral'}]},{id:'b2',label:'1/6',segments:[{id:'s3',parts:2,text:'2/12',role:'target'},{id:'s4',parts:10,text:'',role:'neutral'}]}],braces:[{id:'br1',bar_id:'b1',from_seg:0,to_seg:0,side:'top',text:'9份',role:'known'}],align_guides:[{x_parts:9,label:'对齐'}]},steps:[{label:'看第一段',text:'\\(\\frac{3}{4}=\\frac{9}{12}\\)',focus:['b1','s1','br1']},{label:'看第二段',text:'\\(\\frac{1}{6}=\\frac{2}{12}\\)',focus:['b2','s3']}]};
const MOTION_DIAGRAM={schema_version:2,kind:'motion_diagram',title:'示例路线图',answer:'11/12',verified:true,verification_note:'图中数量关系已通过 SymPy 独立验算',drawing:{points:[{id:'p1',pos:0,label:'起点'},{id:'p2',pos:0.75,label:'节点',emphasis:true},{id:'p3',pos:1,label:'终点'}],tracks:[{id:'t1',from_pos:0,to_pos:0.75,lane:'top',label:'第一段 9/12',role:'known'},{id:'t2',from_pos:0.75,to_pos:0.92,lane:'bottom',label:'第二段 2/12',role:'target'}],spans:[{id:'sp1',from_pos:0,to_pos:1,text:'整体 1',role:'known'}]},steps:[{label:'合并两段',text:'共占 11/12',focus:['t1','t2']}]};
function fixture(){return {id:'paper-one',title:'分数练习',grade:'五年级',status:'ready',revision:3,error:'',pages:[{id:'page-one',page:1,name:'合成试卷',completed:true},{id:'page-two',page:2,name:'合成试卷第2页',completed:true}],questions:[{id:'q1',page:1,number:'1',question:'3/4+1/6',expected_answer:'11/12',idea:'先统一分数单位为1/12，再把分子相加。',relations:['3/4 = 9/12','1/6 = 2/12'],steps:['通分：3/4=9/12，1/6=2/12。','相加：9/12+2/12=11/12。'],diagram:structuredClone(TAPE_DIAGRAM),knowledge_point:'异分母分数加法',state:'ready',reason:'',bbox:{x:.08,y:.08,width:.82,height:.2},bbox_source:'ocr',answer_position:null,anchor_ids:[1]},{id:'q2',page:1,number:'2',question:'求阴影面积，图形缺失',expected_answer:'',steps:[],state:'needs_input',reason:'请补充完整图形',bbox:null,bbox_source:'ocr',answer_position:null,anchor_ids:[]},{id:'q3',page:2,number:'3',question:'1/2+1/3',expected_answer:'5/6',steps:['通分计算：3/6+2/6=5/6。'],state:'ready',reason:'',bbox:{x:.08,y:.1,width:.8,height:.2},bbox_source:'ocr',answer_position:null,anchor_ids:[2]}],calls:[],warnings:[]};}
async function main(){
  await fs.mkdir(shots,{recursive:true});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true});
  try{for(const size of [{name:'phone-320',width:320,height:900},{name:'phone-390',width:390,height:844},{name:'tablet',width:820,height:1100},{name:'desktop',width:1280,height:900}]){
    const context=await browser.newContext({viewport:size,colorScheme:size.width===390?'dark':'light'});
    await context.addInitScript(()=>{localStorage.setItem('autograde.paper:another-teacher:old',JSON.stringify({question:'其他账号草稿',savedAt:Date.now()}));});
    const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
    let paper=fixture(),solves=0,diagrams=0,uploads=0,moves=0,metaEdits=0,manualEdits=0,fail=false,hold=null,released=null;
    paper.pages[1].reused=true;
    const actions=new Map();
    await page.route('**/api/**',async route=>{const request=route.request(),url=new URL(request.url()),pathname=url.pathname;const send=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
      if(pathname.startsWith('/api/paper-images/'))return route.fulfill({contentType:'image/png',body:picture});
      if(pathname==='/api/me')return send({user:{user_id:'teacher',display_name:'测试老师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true});
      if(pathname==='/api/students')return send([]);
      if(pathname==='/api/jobs')return send({items:[],total:0,page:1,page_size:30,counts:{}});
      if(pathname==='/api/papers'&&request.method()==='GET')return send([{...paper,pages:paper.pages.length}]);
      if(pathname.startsWith('/api/papers/submissions/'))return send({id:uploads?paper.id:null});
      if(pathname==='/api/papers'&&request.method()==='POST'){uploads++;assert.match(request.postDataBuffer().toString(),/submit_key/);assert.match(request.postDataBuffer().toString(),/name="title"\r\n\r\n老师自定试卷\r\n/);return send({id:paper.id},202);}
      if(pathname==='/api/papers/'+paper.id+'/status'&&request.method()==='GET')return send({id:paper.id,status:paper.status,revision:paper.revision,error:paper.error,updated:paper.updated||0,pages:paper.pages.map(p=>({id:p.id,page:p.page,identified:p.identified}))});
      if(pathname==='/api/papers/'+paper.id&&request.method()==='GET')return send(paper);
      if(pathname==='/api/papers/'+paper.id&&request.method()==='PUT'){metaEdits++;const body=request.postDataJSON();assert.equal(body.revision,paper.revision);paper.title=body.title;paper.grade=body.grade;paper.revision++;return send(paper);}
      if(pathname.startsWith('/api/papers/'+paper.id+'/questions/')&&request.method()==='PUT'&&!pathname.endsWith('/location')){manualEdits++;const body=request.postDataJSON();assert.equal(body.revision,paper.revision);const id=pathname.split('/').at(-1);const q=paper.questions.find(item=>item.id===id);Object.assign(q,{number:body.number,question:body.question,expected_answer:body.expected_answer,idea:body.idea,relations:body.relations,steps:body.steps,knowledge_point:body.knowledge_point,state:'ready',reason:''});paper.revision++;return send(paper);}
      if(pathname.includes('/actions/'))return send({status:actions.get(pathname.split('/').at(-1))||'not_found'});
      if(pathname.endsWith('/solve')){
        const body=request.postDataJSON();assert.ok(body.request_key);assert.equal(body.revision,paper.revision);solves++;actions.set(body.request_key,'pending');
        if(hold)await new Promise(resolve=>{released=resolve;});
        const q=paper.questions.find(q=>q.id===body.question_id);q.question=body.question;paper.revision++;
        if(fail){q.state='stale';paper.error='本题重解失败，更正已保留';actions.set(body.request_key,'failed');return send({detail:'离线模拟重解失败'},502);}
        q.expected_answer='5/6';q.steps=['更正后计算：1/2+1/3=5/6。'];q.state='ready';paper.error='';actions.set(body.request_key,'done');return send(paper);
      }
      if(pathname.endsWith('/diagram')){
        const body=request.postDataJSON();assert.ok(body.request_key);assert.equal(body.revision,paper.revision);diagrams++;
        const id=pathname.split('/').at(-2);const q=paper.questions.find(item=>item.id===id);
        q.diagram=body.preferred_kind==='motion_diagram'?structuredClone(MOTION_DIAGRAM):structuredClone(TAPE_DIAGRAM);
        paper.revision++;return send({paper,diagram_status:'ready',diagram_message:''});
      }
      if(pathname.endsWith('/location')){moves++;const body=request.postDataJSON();const id=pathname.split('/').at(-2);Object.assign(paper.questions.find(q=>q.id===id),{bbox:body.bbox,answer_position:body.answer_position,bbox_source:'teacher'});paper.revision++;return send(paper);}
      return send({detail:'unmocked '+pathname},404);
    });
    async function acceptConfirm(){
      await page.locator('#confirm-dialog[open]').waitFor();
      await page.locator('#confirm-dialog-ok').click();
      await page.locator('#confirm-dialog').waitFor({state:'hidden'});
    }
    await page.goto(origin+'/#papers');await page.getByRole('heading',{name:'试卷解析',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>localStorage.getItem('autograde.paper:another-teacher:old')),null,'login clears another teacher draft');
    await page.locator('#papers-view a[href="#papers/new"]').first().click();
    await page.getByText('同账号相同纯文字页自动复用；其余页面逐页识别并逐题解析（付费 API），查看与预览不收费。',{exact:true}).waitFor();
    const pickBox=await page.locator('.paper-pick').boundingBox(),metaBox=await page.locator('.paper-upload-meta').boundingBox();
    assert(pickBox.y<metaBox.y,'file pickers appear before optional title/grade metadata');
    for(const id of ['paper-files','paper-camera'])for(const fraction of [.05,.5,.95]){
      const label=page.locator(`label[for="${id}"]`);
      await label.waitFor();
      const box=await label.boundingBox(),chooserWait=page.waitForEvent('filechooser');
      await label.click({position:{x:box.width*fraction,y:box.height/2}});
      const chooser=await chooserWait;
      assert.equal(await chooser.element().getAttribute('id'),id,'visible picker must activate its own input at every horizontal position');
      assert.equal(await chooser.element().getAttribute('capture'),id==='paper-camera'?'environment':null);
      await chooser.setFiles([]);
    }
    assert.equal(await page.locator('.paper-file-list').isHidden(),true,'empty file list stays hidden before selection');
    await page.locator('#paper-title').evaluate(el=>{el.dataset.stable='1';});
    await page.locator('#paper-files').setInputFiles({name:'synthetic-paper.png',mimeType:'image/png',buffer:picture});
    assert.equal(await page.locator('.paper-file-list').isHidden(),false);
    assert.equal(await page.locator('#paper-title').evaluate(el=>el.dataset.stable),'1','selecting files updates list in place without destroying title input');
    assert.equal(await page.locator('#paper-title').inputValue(),'synthetic-paper');
    await page.locator('[data-file-remove]').click();
    assert.equal(await page.locator('#paper-title').inputValue(),'','removing all files clears the automatic title');
    await page.locator('#paper-files').setInputFiles({name:'replacement-paper.png',mimeType:'image/png',buffer:picture});
    assert.equal(await page.locator('#paper-title').inputValue(),'replacement-paper','new selection updates the visible automatic title');
    await page.locator('#paper-title').fill('老师自定试卷');
    await page.locator('[data-file-remove]').click();
    await page.locator('#paper-files').setInputFiles({name:'replacement-paper.png',mimeType:'image/png',buffer:picture});
    assert.equal(await page.locator('#paper-title').inputValue(),'老师自定试卷','manual title survives removing and selecting the same file');
    await page.locator('[data-paper-upload] button[type="submit"]').click();await acceptConfirm();await page.locator('.paper-answer math mfrac').first().waitFor();
    assert.equal(uploads,1);assert.equal(solves,0);assert.equal(await page.locator('[data-confirm]').count(),0,'paper viewer has no grading confirmation');
    await page.locator('.paper-resources > summary').click();
    await page.getByText('第2页初始解析复用已有结果，未新增调用；后续手动重解另计。',{exact:true}).waitFor();
    await page.locator('.paper-resources > summary').click();await page.evaluate(()=>scrollTo(0,0));
    assert.equal(await page.locator('.paper-recognized mfrac').count(),2);assert.ok(await page.locator('.paper-steps mfrac').count()>=3);
    // Verify embedded idea, relations, SVG tape diagram, read-only step highlight and manual redraw.
    await page.locator('.paper-idea-card').waitFor();
    assert.equal(await page.locator('.paper-diagram-card svg').count(),1,'embedded tape diagram renders immediately without extra clicks');
    assert.equal(await page.locator('.paper-diagram-card [data-diagram-focus="all"]').count(),0,'full diagram hides redundant reset button');
    await page.locator('.paper-diagram-card [data-diagram-focus]').first().click();
    assert.equal(await page.locator('.paper-diagram-card .diagram-el-active').count()>0,true,'clicking diagram step highlights matching SVG elements');
    assert.equal(await page.locator('.paper-diagram-card [data-diagram-focus="all"]').count(),1,'focused step reveals reset button');
    await page.locator('.paper-diagram-card [data-diagram-focus]').first().click();
    assert.equal(await page.locator('.paper-diagram-card .diagram-el-active').count(),0,'clicking active diagram step toggles back to full view');
    assert.equal(diagrams,0,'step highlight never calls the model');
    // Verify swipeable question chips, self-test answer masking, one-click solution copy & full-paper answer overview sheet.
    assert.equal(await page.locator('.paper-q-chip').count(),3,'renders one chip per question');
    assert.equal(await page.locator('[data-jump-chip="q1"]').getAttribute('aria-current'),'true');
    await page.locator('[data-mask-answer]').click();
    assert.equal(await page.locator('[data-reveal-answer]').isVisible(),true,'self-test mode masks answer with click-to-reveal button');
    await page.locator('[data-reveal-answer]').click();
    assert.equal(await page.locator('[data-reveal-answer]').count(),0,'clicking masked answer reveals it');
    await page.locator('[data-copy-solution]').click();
    assert.equal(await page.locator('[data-copy-solution]').isEnabled(),true,'copy button stays enabled during feedback');
    await page.locator('[data-jump-chip="q3"]').click();
    assert.equal(await page.locator('[data-jump-chip="q3"]').getAttribute('aria-current'),'true','clicking question chip switches question');
    await page.locator('[data-overview-toggle]').click();
    await page.locator('.paper-overview-sheet').waitFor();
    assert.equal(await page.locator('.paper-overview-item').count(),3,'overview sheet lists every question');
    await page.locator('[data-copy-overview]').click();
    assert.equal(await page.locator('[data-copy-overview]').isEnabled(),true);
    await page.locator('[data-overview-pick="q1"]').click();
    await page.locator('.paper-idea-card').waitFor();
    assert.equal(solves,0,'chips, self-test mask, copy and overview sheet make zero paid API calls');
    await page.locator('.paper-diagram-redraw > summary').click();
    await page.locator('[data-paper-diagram-kind]').selectOption('motion_diagram');
    await page.locator('[data-paper-diagram-generate]').click();
    await acceptConfirm();
    await page.locator('.paper-diagram-card .diagram-kind-pill').filter({hasText:'行程路线图'}).waitFor();
    assert.equal(diagrams,1,'manual diagram redraw posts once after confirmation');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,size.name+' must not scroll horizontally');
    assert.equal(await page.locator('[data-page]').isVisible(),true,size.name+' multi-page paper must keep page selector visible');
    assert.equal(await page.locator('.paper-regions').isHidden(),true,'original is unobstructed by default');
    await page.locator('.paper-photo-options > summary').click();await page.locator('[data-annotations]').click();
    assert.equal(await page.locator('.paper-photo-options').evaluate(el=>el.open),true,'toggling photo tools keeps drawer open');
    assert.equal(await page.locator('[data-annotations]').evaluate(el=>el===document.activeElement),true,'toggling annotations preserves button focus');
    await page.waitForFunction(()=>document.querySelector('[data-paper-image]')?.naturalWidth>0);
    const pin=await page.locator('[data-pin="q1"]').boundingBox(),viewport=await page.locator('.paper-viewport').boundingBox();
    assert(pin.y+pin.height<=viewport.y+viewport.height+2,'short answer remains visible in focused photo');
    await page.mouse.move(pin.x+pin.width/2,pin.y+pin.height/2);await page.mouse.down();await page.mouse.move(pin.x+pin.width/2-15,pin.y+pin.height/2-10);await page.mouse.up();
    await page.waitForFunction(()=>!document.querySelector('[data-next]').disabled);
    assert.equal(moves,1,'answer marker moves are saved');assert.equal(solves,0,'moving answer does not call a model');
    paper.questions[0].expected_answer='阴影部分的面积和是4平方厘米。';paper.revision++;
    await page.reload();await page.locator('.paper-photo-options > summary').click();await page.locator('[data-annotations]').click();
    assert.equal(await page.locator('[data-pin="q1"]').textContent(),'查看答案','long answers do not become oversized labels on the original');
    const geometry=await page.locator('.paper-layout').evaluate(el=>({columns:getComputedStyle(el).gridTemplateColumns.split(' ').length}));assert.equal(geometry.columns,size.width>760?2:1);
    await page.screenshot({path:path.join(shots,'paper-'+size.name+'-answers.png'),fullPage:true});
    paper.status='processing';paper.pages[0].completed=false;paper.questions[1].state='stale';paper.revision++;
    await page.reload();await page.locator('.paper-progress [role="status"]').filter({hasText:'正在解答第 1 页'}).waitFor();
    const meter=page.locator('.paper-progress-meter');
    assert.equal(await meter.getAttribute('value'),'1');assert.equal(await meter.getAttribute('max'),'2','progress counts only this page, not future unidentified pages');
    assert.equal(await page.locator('.paper-progress .spinner').count(),0,'progress does not reuse the broken inline spinner');
    await page.locator('.paper-progress-detail').getByText('已完成 2 题',{exact:true}).waitFor();
    await page.evaluate(()=>scrollTo(0,0));
    assert.equal(await meter.isVisible(),true);
    assert.ok((await meter.boundingBox()).height>=8,'progress bar has visible height');
    await page.screenshot({path:path.join(shots,'paper-'+size.name+'-progress.png')});
    const sourceButton=page.locator('.paper-navigation [data-view-source]');
    await sourceButton.click();await page.locator('.paper-image-dialog[open]').waitFor();
    await page.locator('.paper-image-dialog').evaluate(el=>{el.dataset.sameDialog='1';});
    await page.locator('[data-image-zoom="0.5"]').click();
    await page.locator('.paper-source-scroll').evaluate(el=>{el.scrollTop=80;el.scrollLeft=20;});
    const previewPosition=await page.locator('.paper-source-scroll').evaluate(el=>({top:el.scrollTop,left:el.scrollLeft}));
    paper.title='更新的分数练习';paper.revision++;
    await page.locator('.paper-heading h1').filter({hasText:paper.title}).waitFor();
    assert.equal(await page.locator('.paper-image-dialog').evaluate(el=>el.open&&el.dataset.sameDialog==='1'),true,'background progress updates in-place without recreating the open dialog');
    assert.equal(await page.locator('[data-image-scale]').textContent(),'150%');
    assert.deepEqual(await page.locator('.paper-source-scroll').evaluate(el=>({top:el.scrollTop,left:el.scrollLeft})),previewPosition,'background updates preserve original pan and zoom');
    await page.keyboard.press('Escape');
    await page.waitForFunction(selector=>document.querySelector(selector)===document.activeElement,'.paper-navigation [data-view-source]');
    assert.equal(await sourceButton.evaluate(el=>el===document.activeElement),true,'closing the preview restores focus');
    assert.equal(await page.locator('[data-next]').isEnabled(),true,'completed answers remain navigable while solving');
    assert.equal(await page.locator('[data-edit]').isDisabled(),true,'background solving still locks edits');
    assert.equal(await page.locator('[data-delete-paper]').isDisabled(),true);
    await page.locator('[data-next]').click();await page.getByText('本题等待解答，完成后会自动显示。',{exact:true}).waitFor();
    await page.locator('[data-jump]').selectOption('q3');assert.equal(await page.locator('[data-page]').inputValue(),'2');
    assert.equal(solves,0,'reading partial results does not trigger another paid request');
    paper.questions[1].state='failed';paper.questions[1].reason='模型返回的解题步骤格式不符合要求，请稍后重新解答。';paper.revision++;
    await page.reload();await page.locator('.paper-progress-detail').filter({hasText:'1 题解答失败，其他题继续处理。'}).waitFor();
    await page.locator('[data-jump]').selectOption('q2');
    await page.getByText(paper.questions[1].reason,{exact:true}).waitFor();
    assert.match(await page.locator('[data-jump] option:checked').textContent(),/解答失败/);
    assert.equal(await page.locator('[data-edit]').isDisabled(),true);
    await page.screenshot({path:path.join(shots,'paper-'+size.name+'-partial-failure.png')});
    await page.locator('[data-next]').click();assert.equal(await page.locator('[data-page]').inputValue(),'2');
    assert.equal(solves,0,'a failed answer does not trigger a paid retry while reading other answers');
    const previous=paper;paper={...fixture(),status:'processing',questions:[],pages:[{id:'page-one',page:1,name:'合成试卷',identified:false,completed:false}]};
    await page.reload();await page.locator('.paper-progress [role="status"]').filter({hasText:'正在识别第 1 页'}).waitFor();
    assert.equal(await page.locator('.paper-progress-meter').getAttribute('value'),null,'unknown question count must not show a fake percentage');
    assert.equal(await page.locator('.paper-progress-meter').evaluate(el=>getComputedStyle(el).animationName),'paper-progress-wait');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await page.locator('.paper-progress-meter').evaluate(el=>getComputedStyle(el).animationName),'none');
    await page.emulateMedia({reducedMotion:'no-preference'});
    assert.equal(await page.locator('.paper-navigation').count(),0,'no empty question navigation before identification');
    assert.equal(await page.locator('[data-add]').count(),0,'no disabled correction controls before identification');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    await page.evaluate(()=>scrollTo(0,0));
    await page.screenshot({path:path.join(shots,'paper-'+size.name+'-identifying.png')});
    if(size.width<=760){await page.locator('.paper-solution [data-view-source]').click();await page.locator('.paper-image-dialog[open]').waitFor();await page.locator('[data-image-close]').click();}
    paper=previous;
    paper.status='failed';paper.pages[0].identified=true;paper.revision++;
    await page.reload();await page.locator('.paper-question-tools > summary').click();
    assert.equal(await page.locator('[data-add]').isEnabled(),true,'an identified page can be corrected after a partial failure');
    await page.locator('[data-jump]').selectOption('q2');assert.equal(await page.locator('[data-edit]').textContent(),'检查题目并重新解答');
    assert.equal(await page.locator('[data-edit]').isEnabled(),true);
    paper.status='ready';paper.pages[0].completed=true;paper.questions[1].state='needs_input';paper.questions[1].reason='请补充完整图形';paper.revision++;
    await page.reload();await page.locator('.paper-answer').waitFor();
    await page.locator('[data-next]').click();await page.getByText('请补充完整图形',{exact:true}).waitFor();assert.equal(solves,0);
    await page.locator('[data-jump]').selectOption('q3');await page.locator('.paper-answer').getByText('5/6',{exact:true}).count();assert.equal(await page.locator('[data-page]').inputValue(),'2');
    await page.locator('[data-jump]').selectOption('q1');await page.locator('[data-edit]').click();
    await page.locator('.paper-editor .math-edit').first().click();await page.locator('math-field.math-inline-field').waitFor();
    await page.locator('.paper-editor .math-source summary').click();await page.locator('#paper-edit-question').fill('1/2+1/3');
    await page.reload();await page.locator('.paper-editor').waitFor();assert.equal(await page.locator('#paper-edit-question').inputValue(),'1/2+1/3','correction survives refresh');assert.equal(solves,0);
    fail=true;const failSolve=page.waitForResponse(res=>res.url().endsWith('/solve')&&res.status()===502);await page.locator('[data-solve]').click();await acceptConfirm();await failSolve;await page.getByRole('button',{name:'更正并重新解答（1次 API）',exact:true}).waitFor();
    assert.equal(await page.locator('#paper-edit-question').inputValue(),'1/2+1/3','failed solve preserves correction');assert.equal(solves,1);assert.equal(paper.questions[1].state,'needs_input');
    fail=false;hold=true;await page.locator('[data-solve]').click();await acceptConfirm();await page.getByRole('button',{name:'正在重新解答…',exact:true}).waitFor();
    assert.equal(await page.locator('[data-next]').isDisabled(),true);assert.equal(await page.locator('#paper-edit-question').isDisabled(),true);
    for(let n=0;n<50&&!released;n++)await page.waitForTimeout(20);assert.ok(released,'mock solve started');released();hold=false;
    await page.locator('.paper-editor').waitFor({state:'detached'});assert.equal(solves,2);assert.equal(paper.questions[0].expected_answer,'5/6');assert.equal(paper.questions[2].expected_answer,'5/6');
    await page.locator('[data-edit]').click();await page.locator('.paper-editor .math-source summary').click();await page.locator('#paper-edit-question').fill('1/3+1/3');paper.revision++;paper.questions[0].question='2+2';
    await page.reload();await page.locator('[data-resolve-conflict]').waitFor();assert.equal(await page.locator('[data-solve]').isDisabled(),true,'old draft requires explicit version resolution');
    await page.reload();await page.locator('[data-resolve-conflict]').waitFor();assert.equal(await page.locator('[data-solve]').isDisabled(),true,'refresh must not discard conflict protection');
    await page.locator('[data-resolve-conflict]').click();assert.equal(await page.locator('#paper-edit-question').inputValue(),'1/3+1/3');await page.locator('[data-edit-cancel]').click();await acceptConfirm();assert.equal(solves,2);
    // Verify zero-AI paper meta edit & manual question edit flow without paid calls or horizontal overflow.
    await page.locator('.paper-header-menu > summary').click();
    await page.locator('[data-edit-paper-meta]').click();
    await page.locator('#paper-meta-title').fill('更新的分数练习（手动改名）');
    await page.locator('#paper-meta-grade').selectOption('六年级');
    await page.locator('[data-paper-meta-form] button[type="submit"]').click();
    await page.locator('.paper-heading h1').filter({hasText:'更新的分数练习（手动改名）'}).waitFor();
    assert.equal(metaEdits,1,'paper meta edit saves via PUT');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,size.name+' meta editor has no horizontal scroll');
    await page.locator('.paper-question-tools > summary').click();
    await page.locator('[data-edit-manual]').click();
    await page.locator('#paper-edit-answer').fill('5/6');
    await page.locator('#paper-edit-steps').fill('手工校正：1/2+1/3=5/6');
    await page.locator('[data-save-manual]').click();
    await page.locator('.paper-editor').waitFor({state:'detached'});
    await page.locator('.paper-steps').filter({hasText:'手工校正'}).waitFor();
    assert.equal(manualEdits,1,'manual question edit saves via PUT');
    assert.equal(solves,2,'meta edit and manual question edit never invoke paid /solve');
    // Verify Paper -> Homework Grading bridge carries SymPy-verified answers into #upload with zero extra API calls.
    await page.locator('[data-overview-toggle]').click();
    await page.locator('.paper-overview-sheet [data-grade-from-paper]').click();
    await page.locator('#upload-linked-paper').waitFor({state:'visible'});
    assert.match(await page.locator('#upload-linked-paper-text').innerText(),/更新的分数练习/);
    assert.match(await page.locator('#reference').inputValue(),/【关联试卷】更新的分数练习/);
    assert.equal(solves,2,'bridging paper answers to homework grading calls no paid model');
    await page.locator('#upload-unlink-paper').click();
    assert.equal(await page.locator('#upload-linked-paper').isHidden(),true);
    assert.equal(await page.locator('#reference').inputValue(),'');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);assert.deepEqual(errors,[]);
    await page.screenshot({path:path.join(shots,'paper-'+size.name+'-corrected.png'),fullPage:true});
    await context.close();console.log(size.name+': upload, formulas, navigation, draft restore, failed solve and operation locks OK');
  }}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;server.close();});
