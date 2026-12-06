// Real production UI, synthetic questions and intercepted API. No paid model calls.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..'),shots=path.join(root,'test-results/browser');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2'};
const server=http.createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const file=path.resolve(root,'.'+pathname);
  if(!pathname.startsWith('/static/')||!file.startsWith(path.join(root,'static')+path.sep)){res.writeHead(404);res.end();return;}
  try {
    res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream','content-security-policy':"default-src 'self'; img-src 'self' blob: data:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'"});
    res.end(await fs.readFile(file));
  } catch {res.writeHead(404);res.end();}
});
const fraction={kind:'fraction_sum',title:'分数通分',question:'计算 \\(\\frac{3}{4}+\\frac{1}{6}\\)',conditions:['两个分数表示同样大小的整体。'],answer:'\\(\\frac{11}{12}\\)',drawing:{a:3,b:4,c:1,d:6,denominator:12,left:9,right:2},steps:[{label:'统一份数',text:'\\(\\frac{3}{4}=\\frac{9}{12},\\frac{1}{6}=\\frac{2}{12}\\)',focus:'divide'},{label:'相加',text:'\\(\\frac{9}{12}+\\frac{2}{12}=\\frac{11}{12}\\)',focus:'result'}]};
const cases=[
  {...fraction,kind:'triangle_midpoint',title:'两块阴影的等积转换',question:'三角形 \\(ABC\\) 面积为 \\(10\\)，\\(E\\) 为 \\(AD\\) 中点，\\(BD:DC=2:1\\)，求两块阴影面积和。',conditions:['\\(D\\) 在 \\(BC\\) 上，\\(E\\) 为 \\(AD\\) 中点。','\\(B,E,F\\) 共线，\\(F\\) 在 \\(AC\\) 上。','原阴影为 \\(\\triangle AEF\\) 和 \\(\\triangle BDE\\)。'],answer:'\\(4\\)',drawing:{bd:2,dc:1,shaded_regions:['AEF','BDE']},steps:[{label:'保留原阴影',text:'所求为 \\(S_{\\triangle AEF}+S_{\\triangle BDE}\\)。',focus:'whole'},{label:'等积替换',text:'添加辅助线 \\(DF\\)。\\(AE=ED\\)，故 \\(S_{\\triangle AEF}=S_{\\triangle DEF}\\)。两块原阴影面积之和等于 \\(S_{\\triangle BDF}\\)。',focus:'equivalent'},{label:'比较面积',text:'\\(S_{\\triangle ABF}:S_{\\triangle BDF}:S_{\\triangle CDF}=2:2:1\\)。',focus:'divide'},{label:'计算结果',text:'\\(10\\div5\\times2=4\\)。',focus:'result'}]},
  {schema_version:2,kind:'tape_diagram',title:'和倍问题线段图',question:'男生36人，比女生的2倍多6人，求女生人数。',idea:'把女生看作1份，先去掉多出的6人，剩下的30人正好是2份。',relations:['男生 = 女生 × 2 + 6'],conditions:['男生共36人','男生比女生2倍多6人'],answer:'\\(15\\)人',verified:true,verification_note:'图中数量关系已通过 SymPy 独立验算',drawing:{max_parts:2.5,bars:[{id:'b1',label:'男生',segments:[{id:'s1',parts:1,text:'1份',role:'known'},{id:'s2',parts:1,text:'1份',role:'known'},{id:'s3',parts:0.5,text:'多6人',role:'extra'}]},{id:'b2',label:'女生',segments:[{id:'s4',parts:1,text:'?',role:'target'}]}],braces:[{id:'br1',bar_id:'b1',from_seg:0,to_seg:2,side:'top',text:'共36人',role:'known'},{id:'br2',bar_id:'all',side:'right',text:'总人数',role:'note'}],align_guides:[{x_parts:1,label:'对齐1份'}]},steps:[{label:'找1份量',text:'把女生人数看作 \\(1\\) 份。',focus:['b2','s4']},{label:'减多余量',text:'\\(36-6=30\\)（人），对应 \\(2\\) 份。',focus:['b1','s3','br1']}]},
  {schema_version:2,kind:'motion_diagram',title:'相向相遇路线图',question:'甲乙相距360千米，客车60千米/时，货车40千米/时，几小时相遇？',idea:'速度和乘以相遇时间等于总路程。',relations:['(60+40) × t = 360'],conditions:['全程360千米'],answer:'\\(3.6\\)小时',verified:true,verification_note:'图中数量关系已通过 SymPy 独立验算',drawing:{points:[{id:'p1',pos:0,label:'甲地'},{id:'p2',pos:0.6,label:'相遇点',emphasis:true},{id:'p3',pos:1,label:'乙地'}],tracks:[{id:'t1',from_pos:0,to_pos:0.6,lane:'top',label:'客车 60千米/时',role:'known'},{id:'t2',from_pos:1,to_pos:0.6,lane:'bottom',label:'货车 40千米/时',role:'target'}],spans:[{id:'sp1',from_pos:0,to_pos:1,text:'全程 360 千米',role:'known'}]},steps:[{label:'看客车',text:'从甲地出发向右行。',focus:['t1']},{label:'求相遇时间',text:'\\(360\\div(60+40)=3.6\\)（小时）。',focus:['p2','sp1']}]},
  fraction,
  {...fraction,kind:'part_whole',title:'整体与部分',question:'84本书，故事书占5/7，故事书有多少本？',answer:'\\(60\\)本',drawing:{total:84,parts:7,selected:5,whole_label:'全部图书',part_label:'故事书',unit:'本',unit_value:'12'},steps:[{label:'找整体',text:'共 \\(84\\) 本。',focus:'whole'},{label:'平均分',text:'\\(84\\div7=12\\) 本。',focus:'divide'},{label:'取出部分',text:'\\(12\\times5=60\\) 本。',focus:'result'}]},
  {...fraction,kind:'classification',title:'波斯猫最少叫声',question:'15天内，早晨见面共3声、猫1声，晚上共5声、猫3声，总共61声；猫最少叫多少声？',answer:'\\(27\\)声',drawing:{first_label:'早晨',second_label:'晚上',target_label:'猫叫声',unit:'声',best:{first:12,second:5,target:27},options:[{first:12,second:5,target:27},{first:7,second:8,target:31},{first:2,second:11,target:35}]},steps:[{label:'枚举可行情况',text:'\\(0\\le x,y\\le15\\)，同日允许早晚都相遇，\\(3x+5y=61\\)。',focus:'divide'},{label:'比较最小值',text:'三组猫叫声分别为 \\(27,31,35\\)，最小为 \\(27\\)。',focus:'result'}]}
];

async function run(){
  await fs.mkdir(shots,{recursive:true});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});
  const errors=[];
  try {
    for(const diagram of cases)for(const width of (diagram.kind==='triangle_midpoint'||diagram.kind==='tape_diagram')?[320,390,768,1280]:[390]){
      let value={source_key:'a'.repeat(64),next_request_key:'b'.repeat(64),status:'empty',diagram:null,error:''},posts=0,saves=0;
      const job={id:'diagram-offline',student_name:'合成样例',grade:'五年级',day:'2026-10-29',status:'review',revision:4,updated:1,feedback_revision:null,reviewed:false,teacher_notes:'',feedback:'',error:'',evidence:[],calls:[],materials:[],photos:[{id:'photo',page:1,recognized:true,material_id:null}],result:{questions:[{id:'q1',number:'23',page:1,question:diagram.question,student_answer:diagram.answer,expected_answer:diagram.answer,status:'uncertain',explanation:'离线演示',knowledge_point:'',reviewed:false,judgment_pending:false}],observations:[],warnings:[],image_notes:[],note_links:{},warning_states:{},notes_pending:false}};
      const page=await browser.newPage({viewport:{width,height:900},acceptDownloads:true,colorScheme:width===768?'dark':'light'});
      page.on('pageerror',error=>errors.push(error.message));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.route('**/api/**',async route=>{
        const pathname=new URL(route.request().url()).pathname,method=route.request().method();
        let body;
        if(pathname.endsWith('/questions/q1/diagram')){
          if(method==='POST'){
            posts++;
            assert.equal(JSON.parse(route.request().postData()).source_key,'a'.repeat(64));
            assert.equal(JSON.parse(route.request().postData()).request_key,(posts===1?'b':'c').repeat(64));
            await new Promise(resolve=>setTimeout(resolve,120));
            value={...value,status:posts===1?'ready':'failed',diagram,error:posts===1?'':'离线模拟重新生成失败，原图解保留，没有自动重试。',next_request_key:(posts===1?'c':'d').repeat(64)};
          }
          body=value;
        }else if(pathname==='/api/me')body={user:{user_id:'offline',display_name:'演示老师',username:'teacher',is_admin:false,must_change_password:false},csrf:'offline',api_configured:true};
        else if(pathname==='/api/students')body=[];
        else if(pathname==='/api/jobs')body={items:[],total:0,counts:{pending:1,needs_attention:1,processing:0,confirmed_today:0}};
        else if(pathname==='/api/jobs/diagram-offline'||pathname==='/api/jobs/diagram-offline/status')body=job;
        else if(method!=='GET'){saves++;body={detail:'Unexpected mutation'};}
        return route.fulfill({status:body?200:404,contentType:'application/json',body:JSON.stringify(body||{detail:'Unexpected offline API request'})});
      });
      await page.route('**/images/**',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><rect width="600" height="900" fill="white"/><text x="40" y="80">Synthetic worksheet</text></svg>'}));
      await page.goto(`http://127.0.0.1:${server.address().port}/static/index.html#review/diagram-offline`);
      await page.locator('[data-question="0"] .question-advanced > summary').click();
      const box=page.locator('[data-diagram-question="q1"]');
      await box.locator('summary').first().click();
      // Switching diagram kind must remain read-only and must not mark the review dirty or disable generation.
      await box.locator('[data-diagram-kind]').selectOption('tape_diagram');
      assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'switching diagram tool must not dirty grading draft');
      assert.equal(await box.getByRole('button',{name:'生成图解（1次付费 API）'}).isEnabled(),true,'switching diagram tool must keep generate button enabled');
      await box.locator('[data-diagram-kind]').selectOption('auto');
      await box.getByRole('button',{name:'生成图解（1次付费 API）'}).click();
      await box.locator('.diagram-answer math').waitFor();
      assert.equal(posts,1);
      assert.equal(saves,0);
      assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'generation must not dirty the grading draft');
      await box.locator('[data-diagram-focus]').first().click();
      assert.equal(await box.locator('[aria-pressed="true"]').count(),1);
      assert.equal(await box.locator('[aria-pressed="true"]').evaluate(node=>node===document.activeElement),true,'step selection preserves keyboard focus');
      assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,'highlighting must remain read-only');
      if(diagram.kind==='triangle_midpoint'){
        assert.equal(await box.locator('polygon.diagram-fill').count(),2,'both original shadows are present');
        await box.getByRole('button',{name:'等积替换',exact:true}).click();
        assert.equal(await box.locator('line.diagram-auxiliary').count(),1);
        await box.getByRole('button',{name:'显示完整关系图'}).click();
      }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`no horizontal overflow at ${width}`);
      if(width===390||width===1280){
        await box.evaluate(node=>window.scrollTo(0,node.getBoundingClientRect().top+scrollY-(innerWidth<900?190:20)));
        await page.screenshot({path:path.join(shots,`diagram-${diagram.kind}-${width}.png`)});
      }
      if(width===390){
        await box.getByRole('button',{name:'保存讲解图片'}).click();
        await page.locator('#preview-dialog[open]').waitFor();
        assert.equal(await page.locator('#red-export-actions').isVisible(),true,'diagram export opens preview dialog with save/share actions');
        const downloadPromise=page.waitForEvent('download');
        await page.locator('#red-export-download').click();
        const download=await downloadPromise;
        assert.equal(await download.failure(),null);
        const output=path.join(shots,`diagram-export-${diagram.kind}.png`);
        await download.saveAs(output);
        await page.locator('[data-close="preview-dialog"]').click();
        const data=await fs.readFile(output);
        assert.equal(data.readUInt32BE(16),1680);
        assert(data.readUInt32BE(20)>700,'full explanation, not just the figure, is exported');
        const painted=await page.evaluate(async base64=>{
          const image=new Image();image.src='data:image/png;base64,'+base64;await image.decode();
          const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
          const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
          let dark=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]<150&&pixels[i+1]<150&&pixels[i+2]<150)dark++;
          return dark;
        },data.toString('base64'));
        assert(painted>1000,'export contains rendered text and formulas');
        if(diagram.kind==='triangle_midpoint'){
          await box.getByRole('button',{name:'重新生成（1次付费 API）'}).click();
          await box.getByRole('alert').filter({hasText:'原图解保留'}).waitFor();
          assert.equal(posts,2);
          assert.equal(await box.locator('.diagram-answer math').count(),1,'a failed regeneration preserves the old result');
          assert.equal(await box.getByRole('button',{name:'保存讲解图片'}).isEnabled(),true);
        }
      }
      const expectedPosts=posts;
      await page.reload();
      await page.locator('[data-question="0"] .question-advanced > summary').click();
      await page.locator('[data-diagram-question="q1"] > summary').click();
      await page.locator('.diagram-answer math').waitFor();
      assert.equal(posts,expectedPosts,'returning to a saved result never calls the model');
      assert.equal(saves,0);
      if(diagram.kind==='triangle_midpoint'&&width===390){
        await page.locator('[data-question="0"] [data-edit-question]').click();
        await page.locator('[data-question="0"] [data-field="student_answer"]').fill('尚未保存的更正');
        assert.equal(await page.locator('[data-diagram-command="generate"]').isDisabled(),true,'unsaved changes must not start a paid request');
        assert.equal(await page.locator('[data-diagram-command="export"]').isDisabled(),true,'unsaved changes must not export a misleading result');
        assert.equal(await page.locator('[data-diagram-kind]').isDisabled(),true,'unsaved changes must keep diagram kind selector locked');
      }
      await page.close();
      console.log(`PASS: ${diagram.kind} ${width}px, generation/highlights/cache/read-only state${width===390?'/PNG export':''}`);
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
