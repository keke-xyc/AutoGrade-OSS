// Production paper UI with synthetic papers; destructive requests and models are intercepted.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..'),shots=path.join(root,'test-results/browser');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2'};
const server=http.createServer(async(req,res)=>{
  const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
  if(!file.startsWith(path.join(root,'static')+path.sep)){res.writeHead(404).end();return;}
  try{res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'});res.end(await fs.readFile(file));}
  catch{res.writeHead(404).end();}
});
function detail(){return {id:'paper-two',title:'分数与应用题练习',grade:'五年级',status:'ready',revision:4,error:'',pages:[1,2,3,4].map(n=>({id:'page-'+n,page:n,name:'合成试卷',completed:true})),questions:[
  {id:'q1',page:1,number:'6',question:'甲、乙、丙三人各有一些糖。如果甲的糖变为原来的一半，乙给丙 \\(18\\) 颗，三人的糖数一样多；如果丙的糖数变为原来的 \\(2\\) 倍，甲给乙一些糖，三人的糖数也一样多。求原来的糖数。',expected_answer:'\\(36\\) 颗',steps:['先把变化后的数量关系写出来。','比较两种变化，求出原来的数量。'],knowledge_point:'数量关系',state:'ready',reason:'',bbox:{x:.04,y:.12,width:.92,height:.018},bbox_source:'ocr',answer_position:null,anchor_ids:[1]},
  {id:'q2',page:1,number:'7',question:'求阴影面积，图形缺失',expected_answer:'',steps:[],state:'needs_input',reason:'请补充完整图形',bbox:null,bbox_source:'ocr',answer_position:null,anchor_ids:[]},
  {id:'q3',page:2,number:'8',question:'计算 \\(\\frac{1}{2}+\\frac{1}{3}\\)',expected_answer:'\\(\\frac{5}{6}\\)',steps:['通分后相加。'],state:'ready',reason:'',bbox:{x:.1,y:.1,width:.8,height:.2},bbox_source:'ocr',answer_position:null,anchor_ids:[]}
],calls:[],warnings:[]};}
async function main(){
  await fs.mkdir(shots,{recursive:true});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});
  try{for(const size of [{name:'phone-320',width:320,height:900,theme:'light'},{name:'phone-390',width:390,height:844,theme:'dark'},{name:'tablet',width:820,height:1100,theme:'dark'},{name:'desktop',width:1280,height:900,theme:'light'}]){
    const context=await browser.newContext({viewport:{width:size.width,height:size.height}});
    await context.addInitScript(theme=>localStorage.setItem('autograde-theme',theme),size.theme);
    const page=await context.newPage(),errors=[],deletes=[];
    await page.addInitScript(() => {
      const handlers = new WeakMap();
      const add = HTMLImageElement.prototype.addEventListener;
      HTMLImageElement.prototype.addEventListener = function (type, listener, options) {
        if (type === 'load' && this.matches('[data-paper-image]')) handlers.set(this, listener);
        return add.call(this, type, listener, options);
      };
      window.replayPaperImageLoad = image => {
        const listener = handlers.get(image);
        if (!listener || !image.naturalWidth) return false;
        listener.call(image, new Event('load'));
        return true;
      };
    });
    page.on('pageerror',error=>errors.push(error.message));
    let paper=detail(),items=[{id:'paper-one',title:'期中综合练习',grade:'五年级',status:'ready',revision:3,pages:4,cover_page_id:'page-1'},
      {id:paper.id,title:paper.title,grade:paper.grade,status:'ready',revision:paper.revision,pages:4,cover_page_id:'page-1'},
      {id:'paper-busy',title:'正在解析的试卷',grade:'五年级',status:'processing',revision:1,pages:2,cover_page_id:'page-1'}];
    let agree=true,failure=0,hold=false,release,mutations=0;
    const prompts=[];
    async function respondConfirm(){
      await page.locator('#confirm-dialog[open]').waitFor();
      prompts.push(await page.locator('#confirm-dialog-message').innerText());
      await page.locator(agree?'#confirm-dialog-ok':'#confirm-dialog-cancel').click();
      await page.locator('#confirm-dialog').waitFor({state:'hidden'});
    }
    await page.route('**/api/**',async route=>{
      const req=route.request(),url=new URL(req.url()),name=url.pathname,method=req.method();
      const send=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
      if(name.startsWith('/api/paper-images/'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><rect width="600" height="900" fill="white"/><path d="M24 110H570M24 135H570M24 160H570M24 185H570" stroke="#777" stroke-width="2"/></svg>'});
      if(name==='/api/me')return send({user:{user_id:'teacher',display_name:'演示老师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true});
      if(name==='/api/students')return send([]);
      if(name==='/api/jobs')return send({items:[],total:0,counts:{}});
      if(name==='/api/papers'&&method==='GET')return send(items);
      if(name==='/api/papers/'+paper.id+'/status'&&method==='GET')return send({id:paper.id,status:paper.status,revision:paper.revision,error:paper.error||'',updated:paper.updated||0,pages:paper.pages.map(p=>({id:p.id,page:p.page,identified:true}))});
      if(name==='/api/papers/'+paper.id&&method==='GET')return send(paper);
      if(name.includes('/questions/')&&method==='DELETE'){
        assert.equal(req.postDataJSON().revision,paper.revision);
        paper.questions=paper.questions.filter(q=>q.id!==name.split('/').at(-1));paper.revision++;
        items.find(item=>item.id===paper.id).revision=paper.revision;return send(paper);
      }
      if(name.startsWith('/api/papers/')&&method==='DELETE'){
        const id=name.split('/').at(-1),body=req.postDataJSON();deletes.push({id,...body});
        if(hold)await new Promise(resolve=>{release=resolve;});
        if(failure)return send({detail:failure===409?'试卷已更新，请刷新后重试':'离线模拟删除失败，请重试'},failure);
        assert.equal(body.revision,items.find(item=>item.id===id).revision,'deletion uses the visible version');
        items=items.filter(item=>item.id!==id);return send({ok:true});
      }
      if(method!=='GET')mutations++;
      return send({detail:'Unexpected offline API '+name},404);
    });
    const origin=`http://127.0.0.1:${server.address().port}`;
    await page.goto(origin+'/static/index.html#papers');
    await page.locator('[data-paper-card]').first().waitFor();
    const first=()=>page.locator('[data-paper-card="paper-one"]'),remove=()=>first().locator('[data-delete-list-paper]');
    async function openCardMenu(card){const m=card.locator('.card-menu');if(!(await m.evaluate(el=>el.open)))await m.locator(':scope > summary').click();}
    async function openHeaderMenu(){const m=page.locator('.paper-header-menu');if(!(await m.evaluate(el=>el.open)))await m.locator(':scope > summary').click();}
    assert.equal(await first().locator('.paper-cover').count(),1);
    assert.equal(await first().getByRole('link',{name:'查看《期中综合练习》的答案与解析',exact:true}).count(),1,'open links identify their paper for screen readers');
    const targets=await first().locator('.paper-card-actions > .job-card-primary, .paper-card-actions .card-menu-trigger').evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};}));
    assert.equal(targets.length,2,'card footer has primary link and overflow menu trigger');
    assert(targets.every(r=>r.w>=44&&r.h>=44),'paper actions have touch targets');
    const refreshTarget=await page.locator('[data-refresh-papers]').boundingBox();
    if(size.width<=760)assert(refreshTarget.width>=44&&refreshTarget.height>=44,'refresh remains touch accessible');
    // Paper library search & grade filter work live without losing focus or overflowing narrow viewports.
    await page.locator('#paper-library-search').fill('期中');
    assert.equal(await page.locator('[data-paper-card]').count(),1,'search narrows paper library');
    await page.locator('[data-paper-filter-clear]').click();
    assert.equal(await page.locator('[data-paper-card]').count(),items.length,'clear restores all papers');
    assert(targets[0].x+targets[0].w<=targets[1].x+1,'open and overflow menu controls do not overlap');
    assert.equal(await page.locator('[data-delete-list-paper="paper-busy"]').isDisabled(),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    await page.screenshot({path:path.join(shots,'paper-library-'+size.name+'.png')});
    await page.evaluate(()=>localStorage.setItem('autograde.paper:teacher:paper-one',JSON.stringify({question:'未提交的更正',revision:3,savedAt:Date.now()})));
    agree=false;await openCardMenu(first());await remove().click();await respondConfirm();assert.equal(deletes.length,0);assert.equal(await first().count(),1);assert.match(prompts.at(-1),/草稿/);
    agree=true;failure=500;await openCardMenu(first());await remove().click();await respondConfirm();await page.locator('#toast').filter({hasText:'离线模拟删除失败'}).waitFor();
    assert.equal(await first().count(),1);assert.equal(await remove().isEnabled(),true);
    assert.equal(await first().locator('.card-menu-trigger').evaluate(node=>node===document.activeElement),true,'failed delete restores focus to visible menu trigger');
    assert.equal(await page.evaluate(()=>!!localStorage.getItem('autograde.paper:teacher:paper-one')),true);
    failure=409;items[0].revision=4;await openCardMenu(first());await remove().click();await respondConfirm();await page.locator('#toast').filter({hasText:'试卷已更新'}).waitFor();
    assert.equal(await first().count(),1);assert.equal(deletes.at(-1).revision,3);
    failure=0;await page.locator('[data-refresh-papers]').click();await page.waitForFunction(()=>!document.querySelector('[data-refresh-papers]').disabled);
    hold=true;await openCardMenu(first());await remove().click();await respondConfirm();for(let n=0;n<50&&!release;n++)await page.waitForTimeout(20);assert(release);
    const pendingCount=deletes.length;
    assert.equal(await page.locator('[data-delete-list-paper]:enabled').count(),0);
    await page.locator('[data-delete-list-paper="paper-one"]').evaluate(node=>node.click());
    assert.equal(deletes.length,pendingCount,'double click cannot send another deletion');
    const upload=page.locator('#papers-view a[href="#papers/new"]');
    assert.equal(await upload.getAttribute('aria-disabled'),'true');await upload.evaluate(node=>node.click());assert(page.url().endsWith('#papers'));
    release();hold=false;await first().waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>localStorage.getItem('autograde.paper:teacher:paper-one')),null);
    assert.equal(await page.locator('[data-open-paper="paper-two"]').evaluate(node=>node===document.activeElement),true);
    const paperTitle=page.locator('[data-paper-card="paper-two"] h2');
    await paperTitle.evaluate(el=>el.scrollIntoView({block:'center'}));
    const titleBox=await paperTitle.boundingBox();
    await page.mouse.click(titleBox.x+titleBox.width/2,titleBox.y+titleBox.height/2);
    await page.locator('.paper-answer math').waitFor();
    assert.equal(await page.locator('.paper-header-menu').evaluate(node=>node.open),false,'header delete starts collapsed in overflow menu');
    const headerMenuBox=await page.locator('.paper-header-menu .card-menu-trigger').boundingBox();
    assert(headerMenuBox.width>=44&&headerMenuBox.height>=44,'header menu trigger meets touch target size');
    assert.equal(await page.locator('.paper-management').count(),0);
    assert.equal(await page.locator('.paper-recognized').isVisible(),true,'original stem is visible before the answer');
    assert.equal(await page.locator('.paper-navigation [data-page]').count(),0,'page selector no longer duplicates question navigation');
    assert.equal(await page.locator('.paper-question-tools').evaluate(node=>node.open),false);
    const answer=await page.locator('.paper-answer').boundingBox();
    if(size.width<=760)assert((await page.locator('.paper-stem-column').boundingBox()).y<300,'original question starts near the top');
    await page.locator('#toast').waitFor({state:'hidden'});
    const positions=await page.locator('.paper-layout').evaluate(node=>{const a=node.querySelector('.paper-solution-column').getBoundingClientRect(),b=node.querySelector('.paper-photo-column').getBoundingClientRect();return {answerX:a.x,photoX:b.x,answerY:a.y,photoY:b.y};});
    if(size.width<=760){
      assert(positions.photoY<positions.answerY,'mobile original image precedes the answer');
      await page.screenshot({path:path.join(shots,'paper-reader-'+size.name+'.png')});
      const beforeY=await page.evaluate(()=>scrollY);
      await page.locator('[data-view-source]').click();
      await page.locator('.paper-image-dialog[open]').waitFor();
      assert.equal(await page.evaluate(()=>scrollY),beforeY,'viewing the original never jumps below the solution');
      assert.equal(await page.locator('.paper-source-scroll [data-pin]').count(),0,'original preview never contains answer overlays');
      assert.equal(await page.locator('.paper-regions').isHidden(),true);
      await page.locator('[data-image-zoom="0.5"]').click();
      assert.equal(await page.locator('[data-image-scale]').textContent(),'150%');
      const zoom=await page.locator('.paper-source-scroll').evaluate(node=>({viewport:node.clientWidth,image:node.querySelector('img').clientWidth}));
      assert(zoom.image>zoom.viewport*1.49,'zoomed original can be panned inside the preview');
      await page.screenshot({path:path.join(shots,'paper-source-'+size.name+'.png')});
      await page.locator('[data-image-fit]').click();
      assert.equal(await page.locator('[data-image-zoom="-0.5"]').isDisabled(),true);
      await page.locator('[data-image-close]').click();
      await page.waitForFunction(()=>document.querySelector('[data-view-source]')===document.activeElement);
      assert.equal(await page.locator('[data-view-source]').evaluate(node=>node===document.activeElement),true);
      assert.equal(await page.evaluate(()=>scrollY),beforeY,'closing the original returns to the same reading position');
      await page.waitForFunction(()=>document.querySelector('[data-paper-image]').naturalWidth>0);
      const viewport=await page.locator('.paper-viewport').boundingBox();assert(viewport.height>=viewport.width*.34,'thin OCR boxes retain readable original context');
    }else{assert(positions.photoX<positions.answerX,'desktop retains side-by-side original');await page.screenshot({path:path.join(shots,'paper-reader-'+size.name+'.png')});}
    await page.locator('.paper-question-tools > summary').click();await page.locator('[data-position]').click();
    assert.equal(await page.locator('[data-pin="q1"]').isHidden(),true,'answer markers do not obstruct the region being corrected');
    await page.locator('[data-crop-cancel]').click();
    assert.equal(await page.locator('.paper-recognized').isVisible(),true);
    await page.locator('[data-next]').click();await page.getByText('请补充完整图形',{exact:true}).waitFor();
    assert.equal(await page.locator('.paper-recognized').isVisible(),true,'missing conditions retain the visible recognized question');
    await page.locator('[data-edit]').click();await page.locator('.paper-editor .math-source > summary').click();await page.locator('#paper-edit-question').fill('将删除的题目更正');
    await page.locator('.paper-question-tools > summary').click();await page.locator('[data-delete-question]').click();await respondConfirm();
    await page.waitForFunction(()=>document.querySelector('[data-jump]').value==='q3');
    assert.equal(await page.locator('.paper-editor').count(),0,'deleting a question removes only its own correction editor');
    assert.equal(await page.evaluate(()=>localStorage.getItem('autograde.paper:teacher:paper-two')),null);
    assert.equal(await page.locator('[data-page]').inputValue(),'2','deleting a middle question selects the next question');
    await page.locator('[data-jump]').selectOption('q1');
    assert.equal(mutations,0,'reading, source view, paging and jumping never save or call a model');
    await page.locator('[data-edit]').click();await page.locator('.paper-editor .math-source > summary').click();await page.locator('#paper-edit-question').fill('失败或取消删除时保留的更正');
    agree=false;const beforeCancel=deletes.length;await openHeaderMenu();await page.locator('[data-delete-paper]').click();await respondConfirm();assert.equal(deletes.length,beforeCancel);assert.equal(await page.locator('#paper-edit-question').inputValue(),'失败或取消删除时保留的更正');
    agree=true;failure=500;await openHeaderMenu();await page.locator('[data-delete-paper]').click();await respondConfirm();await page.locator('#toast').filter({hasText:'离线模拟删除失败'}).waitFor();
    assert.equal(await page.locator('[data-delete-paper]').isEnabled(),true,'detail deletion failure unlocks the interface');
    assert.equal(await page.locator('.paper-header-menu .card-menu-trigger').evaluate(node=>node===document.activeElement),true,'detail delete failure restores focus to visible menu trigger');
    assert.equal(await page.locator('#paper-edit-question').inputValue(),'失败或取消删除时保留的更正');
    failure=0;hold=true;release=null;
    await openHeaderMenu();await page.locator('[data-delete-paper]').click();await respondConfirm();
    for(let n=0;n<50&&!release;n++)await page.waitForTimeout(20);assert(release);
    await page.locator('[data-paper-image]').evaluate(img=>img.decode());
    await page.evaluate(() => {
      const image = document.querySelector('[data-paper-image]');
      const toast = document.querySelector('#toast');
      const observer = new MutationObserver(() => {
        if (!toast.textContent.includes('试卷已删除')) return;
        observer.disconnect();
        window.paperLoadReplayAttempted = image.isConnected;
        window.paperLoadReplaySucceeded = window.replayPaperImageLoad(image);
      });
      observer.observe(toast, { childList: true, subtree: true, characterData: true });
    });
    hold=false;release();
    await page.locator('[data-paper-card="paper-busy"]').waitFor();
    assert.equal(await page.evaluate(()=>window.paperLoadReplayAttempted),true,'replays the queued image load before the old reader is removed');
    assert.deepEqual(errors, [], 'queued image callback must not raise a page error after deletion');
    assert.equal(await page.evaluate(()=>window.paperLoadReplaySucceeded),true,'queued image callback safely ignores a deleted paper');
    items[0].status='ready';await page.locator('[data-refresh-papers]').click();await page.waitForFunction(()=>!document.querySelector('[data-refresh-papers]').disabled);
    await openCardMenu(page.locator('[data-paper-card="paper-busy"]'));await page.locator('[data-delete-list-paper="paper-busy"]').click();await respondConfirm();await page.getByRole('heading',{name:'还没有试卷',exact:true}).waitFor();
    assert.equal(await page.locator('#papers-view a[href="#papers/new"]').count(),1,'empty list has one clear upload action');
    assert.equal(await page.locator('#papers-view a[href="#papers/new"]').evaluate(node=>node===document.activeElement),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);assert.deepEqual(errors,[]);
    await context.close();console.log(size.name+': visible delete, cancel/failure/conflict/locks, draft preservation, readable answers and source comparison OK');
  }}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
