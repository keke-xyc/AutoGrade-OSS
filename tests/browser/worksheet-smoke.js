// Browser replay of 15 synthetic worksheet items. No real student records or model calls.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const {chromium} = require("playwright");
const root=path.resolve(__dirname,"../..");
const fixturePath=path.join(root,"tests/fixtures/worksheet_fraction_synthetic.json");
const shots=path.join(root,"test-results/browser");
const types={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",".png":"image/png",".svg":"image/svg+xml",".woff2":"font/woff2"};
const imageSVG='<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1400"><rect width="1000" height="1400" fill="white"/><text x="65" y="120" font-size="32">SYNTHETIC WORKSHEET UI TEST</text><text x="65" y="220" font-size="24">15 generated items; no original photo</text></svg>';
const server=http.createServer(async (req,res)=>{
  const url=new URL(req.url,"http://localhost");
  if(!url.pathname.startsWith("/static/")){res.writeHead(404);res.end();return;}
  const file=path.resolve(root,"."+url.pathname);
  if(!file.startsWith(path.join(root,"static")+path.sep)){res.writeHead(403);res.end();return;}
  try{
    const data=await fs.readFile(file);
    res.writeHead(200,{"content-type":types[path.extname(file)]||"application/octet-stream"});
    res.end(data);
  }catch{res.writeHead(404);res.end();}
});
async function run(){
  await fs.mkdir(shots,{recursive:true});
  const fixture=JSON.parse(await fs.readFile(fixturePath,"utf8"));
  assert.equal(fixture.questions.length,15,"fixture should contain all 15 answer items");
  const syntheticAnswer=row=>row.student_status==="correct"?row.expected_answer
    :row.student_status==="blank"?""
    :row.student_status==="review_required"?"无法从手写内容可靠判定（测试占位）":"示例错误作答（合成）";
  const status=row=>row.student_status==="review_required"?"uncertain":row.student_status;
  const questions=fixture.questions.map((row,i)=>({
    id:"fixture-q"+i,number:row.number,page:1,question:row.expression,
    student_answer:syntheticAnswer(row),expected_answer:row.expected_answer,
    status:status(row),explanation:row.notes,knowledge_point:"分数计算与应用",
    reviewed:false,judgment_pending:false,bbox:null,bbox_source:"model",anchor_ids:[],
    source_match:"not_provided"
  }));
  const job={
    id:"worksheet-fixture",student_name:"模拟作业（回放）",grade:"六年级",day:"2026-10-26",
    status:"review",revision:3,feedback_revision:3,reviewed:false,
    error:null,teacher_notes:"",feedback:"",evidence:[],calls:[],
    photos:[{id:"fixture-photo",page:1,recognized:true,material_id:null}],
    materials:[],result:{
      questions,observations:[],warnings:["附加题的识别范围可能不完整，请核实原图"],
      note_links:{},warning_states:{},image_notes:[],notes_pending:true
    }
  };
  const errors=[],nonGET=[];
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const browser=await chromium.launch({headless:true});
  try{
    for(const size of [{width:1280,height:900,name:"desktop"}]){
      const page=await browser.newPage({viewport:{width:size.width,height:size.height},deviceScaleFactor:1});
      page.on("pageerror",e=>errors.push(size.name+": "+e.message));
      page.on("console",m=>{if(m.type()==="error")errors.push(size.name+": "+m.text())});
      await page.route("**/api/**",route=>{
        const req=route.request(),url=new URL(req.url()),ep=url.pathname;
        if(req.method()!=="GET")nonGET.push(req.method()+" "+ep);
        const payload=ep==="/api/me"?
          {user:{user_id:"offline",display_name:"匿名教师",username:"fixture_teacher",is_admin:false,must_change_password:false},csrf:"offline",api_configured:true}:
          ep==="/api/students"?[]:
          ep==="/api/jobs"?{items:[],total:0,counts:{pending:1,needs_attention:1,processing:0,confirmed_today:0}}:
          ep==="/api/jobs/worksheet-fixture"?job:null;
        return route.fulfill({status:payload===null?404:200,contentType:"application/json",body:JSON.stringify(payload||{detail:"No paid API in fixture test"})});
      });
      await page.route("**/images/**",route=>route.fulfill({status:200,contentType:"image/svg+xml",body:imageSVG}));
      await page.goto("http://127.0.0.1:"+server.address().port+"/static/index.html#review/worksheet-fixture");
      await page.locator(".review-actions").waitFor({timeout:15000});
      assert.equal(await page.locator("[data-question]").count(),15,"the full 15-question worksheet must be represented");
      for(let i=0;i<questions.length;i++){
        // The UI deliberately reorders urgent questions above routine items.
        // Locate by stable question index, not displayed DOM order.
        const title=page.locator('[data-question="'+i+'"] .question-glance');
        assert.equal(await title.getAttribute("title"),questions[i].question,"original math source for "+questions[i].number);
        assert.equal(await title.locator("math mfrac").count()>0,questions[i].status!=="correct","only visible groups typeset summaries for "+questions[i].number);
      }
      assert.equal(await page.locator("#review-jump-select option").count(),15,"all question IDs including subnumbers and bonus are selectable");
      assert.equal(await page.locator("#question-attention .question-card").count(),2,"both ambiguous #21 subquestions appear first");
      assert.equal(await page.locator(".review-corrections .question-card").count(),5,"incorrect and unanswered items are prominent");
      assert.equal(await page.locator(".other-questions .question-card").count(),8,"routine work stays available but collapsed");
      assert.equal(await page.locator(".other-questions [data-summary-pending]").count(),8,"all hidden summaries defer formula layout");
      assert.equal(await page.locator(".review-secondary-details").evaluate(el=>el.open),true,"pending recognition warning is not hidden inside closed supplemental panel");
      assert.match(await page.locator(".general-warning-list summary").innerText(),/识别疑问/);
      await page.screenshot({path:path.join(shots,"worksheet-15-"+size.name+"-initial.png")});
      const routine=page.locator(".other-questions");
      await routine.locator(":scope > summary").click();
      await routine.locator(".question-glance math").first().waitFor({state:"attached"});
      assert.equal(await routine.locator("[data-summary-pending]").count(),0,"opening routine group typesets its summaries");
      for(let i=0;i<questions.length;i++){
        assert.equal(await page.locator('[data-question="'+i+'"] .question-glance math mfrac').count()>0,true,"expanded worksheet retains fraction layout for "+questions[i].number);
      }
      await routine.locator(":scope > summary").click();
      assert.equal(await page.locator('[data-action="save-all"]').isHidden(),true,"formula layout does not create a draft");
      await page.locator("[data-primary-review]").click();
      assert.equal(await page.locator("#review-jump-select").inputValue(),"8","main action locates first ambiguous 21(1)");
      const q8=page.locator('[data-question="8"]');
      assert.equal(await q8.evaluate(e=>e.open),true);
      assert.equal(await q8.locator(".question-glance").getAttribute("title"),questions[8].question,"summary source stays exact");
      assert.equal(await q8.locator(".question-glance math mfrac").count(),2,"both fractions render in summary");
      await page.locator("[data-review-next-priority]").click();
      assert.equal(await page.locator("#review-jump-select").inputValue(),"9","next priority moves to ambiguous 21(2)");
      await page.locator("#review-jump-select").selectOption("14");
      assert.match(await page.locator('[data-question="14"] > summary').innerText(),/附加题/,"bonus is accessible by its actual Chinese identifier");
      assert.equal(await page.locator('[data-question="14"]').evaluate(e=>e.open),true,"selecting the bonus opens its collapsed group");
      await page.locator("#review-jump-select").selectOption("8");
      assert.equal(await page.locator('[data-question="8"] .question-reading-compact').isVisible(),true);
      assert.match(await page.locator('[data-question="8"] [data-reading-field="expected_answer"]').textContent(),/(?:6\/5|\\frac\{6\}\{5\})/,"fraction is visible as plain text or rendered math");
      await page.screenshot({path:path.join(shots,"worksheet-15-"+size.name+"-focus.png")});
      await q8.locator(".question-editor > summary").click();
      assert.equal(await q8.locator('[data-field="expected_answer"]').inputValue(),"6/5","lazy editor preserves exact reference source");
      const input=q8.locator('[data-field="student_answer"]');
      const toggle=input.locator("..").locator(".math-text-toggle");
      await toggle.waitFor({state:"visible",timeout:10000});
      await toggle.click();
      await input.fill("6/5");
      // The preview updates on the next animation frame.
      await q8.locator('.question-answer-glance[title="学生作答：6/5"]').waitFor({state:"attached"});
      assert.equal(await q8.locator(".question-answer-math math mfrac").count(),1,"edited fraction is formatted in collapsed preview");
      assert.equal(await q8.locator('[data-action="judge-text"]').isVisible(),true,"changing the answer requires rejudgment");
      assert.equal(await page.locator('[data-action="save-all"]').isVisible(),true,"unsaved edit is conspicuous");
      assert.equal(await page.locator("[data-primary-review]").textContent(),"处理题目","must not falsely offer generation while ambiguous items remain");
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"no horizontal page overflow with 15 questions");
      await page.screenshot({path:path.join(shots,"worksheet-15-"+size.name+"-edited.png")});
      await page.close();
    }
    assert.deepEqual(nonGET,[],"reviewing and editing do not call server or paid model until explicitly saved");
    assert.deepEqual(errors,[],"no unexpected browser errors");
    console.log("Chromium 15-question synthetic worksheet teacher replay: PASS");
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
run().catch(error=>{console.error(error);process.exitCode=1;server.close();});
