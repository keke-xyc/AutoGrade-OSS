const assert=require('node:assert/strict');
const diagram=require('../static/math-diagram.js');
const fraction={kind:'fraction_sum',title:'分数通分',conditions:['3/4+1/6'],question:'3/4+1/6',answer:'\\(\\frac{11}{12}\\)',drawing:{a:3,b:4,c:1,d:6,denominator:12,left:9,right:2},steps:[{label:'通分',text:'\\(\\frac{9}{12}+\\frac{2}{12}=\\frac{11}{12}\\)',focus:'result'}]};
const html=diagram.reportHTML(fraction);
assert.match(html,/<math/,'formulas use the existing native MathML renderer');
assert.doesNotMatch(html,/data-action="confirm|重新学习|看下一步/,'teacher view does not introduce a second approval or student workflow');
assert.equal((diagram.figureHTML(fraction).match(/<rect /g)||[]).length,36);
const hostile={...fraction,title:'<img src=x onerror=alert(1)>',conditions:['<script>alert(1)</script>']};
const escaped=diagram.reportHTML(hostile);
assert.doesNotMatch(escaped,/<img|<script/);
const triangle={...fraction,kind:'triangle_midpoint',drawing:{bd:2,dc:1}};
const original=diagram.figureHTML(triangle,'whole');
assert.equal((original.match(/class="diagram-fill"/g)||[]).length,2,'the two source shadows remain distinct');
assert.match(original,/AEF.*BDE/);
assert.doesNotMatch(original,/<line[^>]+class="diagram-auxiliary"/);
assert.match(diagram.figureHTML(triangle,'equivalent'),/<line[^>]+class="diagram-auxiliary"/,'DF is explicitly an auxiliary line');
assert.match(diagram.figureHTML(triangle,'result'),/等积替换后的/,'the replacement is never described as the original shadow');
function area(points){return Math.abs(points.reduce((sum,p,i)=>{const q=points[(i+1)%points.length];return sum+p[0]*q[1]-p[1]*q[0];},0))/2;}
for(const [bd,dc] of [[2,1],[1,8],[8,1],[3,5]]){
  const html=diagram.figureHTML({...triangle,drawing:{bd,dc}},'whole');
  const polygons=[...html.matchAll(/<polygon points="([^"]+)"/g)].map(match=>match[1].split(' ').map(pair=>pair.split(',').map(Number)));
  assert(Math.abs((area(polygons[0])+area(polygons[1]))/area(polygons[2])-bd/(2*bd+dc))<1e-10,'the drawn shadow area agrees with the independent area ratio');
  const [A,E,F]=polygons[0],[B,D]=polygons[1];
  assert(Math.abs(E[0]-(A[0]+D[0])/2)<1e-10&&Math.abs(E[1]-(A[1]+D[1])/2)<1e-10,'E is the actual midpoint');
  assert(area([B,E,F])<1e-10,'B, E and F are actually collinear');
}

// New general teaching primitives: tape_diagram, motion_diagram, number_line, logic_table
const tape={
  schema_version:2,kind:'tape_diagram',title:'和倍问题线段图',
  idea:'把女生看作1份，先去掉多出的6人。',relations:['男生 = 女生 × 2 + 6'],
  answer:'\\(15\\)人',verified:true,verification_note:'图中数量关系已通过 SymPy 独立验算',answer_conflict:false,
  drawing:{
    max_parts:2.5,
    bars:[
      {id:'b1',label:'男生',segments:[{id:'s1',parts:1,text:'1份',role:'known'},{id:'s2',parts:1,text:'1份',role:'known'},{id:'s3',parts:0.5,text:'多6人',role:'extra'}]},
      {id:'b2',label:'女生',segments:[{id:'s4',parts:1,text:'?',role:'target'}]},
    ],
    braces:[
      {id:'br1',bar_id:'b1',from_seg:0,to_seg:2,side:'top',text:'共36人',role:'known'},
      {id:'br2',bar_id:'all',side:'right',text:'总人数',role:'note'},
    ],
    align_guides:[{x_parts:1,label:'对齐1份'}],
  },
  steps:[
    {label:'标出1份',text:'女生为1份',focus:['b2','s4']},
    {label:'去多余量',text:'\\(36-6=30\\)',focus:['b1','s3','br1']},
  ],
};
const tapeReportAll=diagram.reportHTML(tape,'all');
assert.doesNotMatch(tapeReportAll,/显示完整关系图/,'full diagram view does not show redundant reset button');
const tapeReport=diagram.reportHTML(tape,['b1','s3']);
assert.match(tapeReport,/显示完整关系图/,'step-focused diagram offers reset to full view');
assert.match(tapeReport,/diagram-kind-pill[^>]*>线段图</);
assert.match(tapeReport,/SymPy 独立验算/);
assert.match(tapeReport,/data-el="s3"[^>]*diagram-el-active/);
assert.match(tapeReport,/data-el="s4"[^>]*diagram-el-dim/);
assert.match(tapeReport,/diagram-guide/);
assert.match(tapeReport,/data-el="br2"/,'right total brace rendered');

const motion={
  schema_version:2,kind:'motion_diagram',title:'相遇问题',answer:'\\(3.6\\)小时',verified:true,
  drawing:{
    points:[{id:'p1',pos:0,label:'甲地'},{id:'p2',pos:0.6,label:'相遇点',emphasis:true},{id:'p3',pos:1,label:'乙地'}],
    tracks:[{id:'t1',from_pos:0,to_pos:0.6,lane:'top',label:'客车 60千米/时',role:'known'},{id:'t2',from_pos:1,to_pos:0.6,lane:'bottom',label:'货车 40千米/时',role:'target'}],
    spans:[{id:'sp1',from_pos:0,to_pos:1,text:'全程360千米',role:'known'}],
  },
  steps:[{label:'看客车',text:'从甲地出发',focus:['t1']}],
};
const motionHtml=diagram.figureHTML(motion,['t1']);
assert.match(motionHtml,/marker-end="url\(#diag-arrow-/);
assert.match(motionHtml,/data-el="t1"[^>]*diagram-el-active/);
assert.match(motionHtml,/data-el="t2"[^>]*diagram-el-dim/);
const motionHtml2=diagram.figureHTML(motion,['t2']);
const mId1=motionHtml.match(/id="(diag-arrow-known-\d+)"/)?.[1];
const mId2=motionHtml2.match(/id="(diag-arrow-known-\d+)"/)?.[1];
assert.ok(mId1&&mId2&&mId1!==mId2,'each rendered motion diagram must generate unique SVG marker IDs');
assert.ok(motionHtml2.includes(`marker-end="url(#${mId2})"`),'second motion diagram references its own marker ID');

const nline={
  schema_version:2,kind:'number_line',title:'经过时间',answer:'45分',verified:true,
  drawing:{
    ticks:[{id:'k0',pos:0,label:'8:15',emphasis:true},{id:'k1',pos:0.33,label:'8:30'},{id:'k2',pos:1,label:'9:00',emphasis:true}],
    jumps:[{id:'j1',from_pos:0,to_pos:0.33,label:'+15分',role:'known'},{id:'j2',from_pos:0.33,to_pos:1,label:'+30分',role:'target'}],
    highlights:[{id:'h1',from_pos:0,to_pos:1,label:'共45分',role:'target'}],
  },
  steps:[{label:'第一段',text:'8:15到8:30',focus:['j1']}],
};
const nl1=diagram.figureHTML(nline,['j1']),nl2=diagram.figureHTML(nline,['j2']);
assert.match(nl1,/data-el="j1"[^>]*diagram-el-active/);
const nlId1=nl1.match(/id="(diag-nl-arrow-\d+)"/)?.[1];
const nlId2=nl2.match(/id="(diag-nl-arrow-\d+)"/)?.[1];
assert.ok(nlId1&&nlId2&&nlId1!==nlId2,'each number line must generate unique SVG marker IDs');

const ltable={
  schema_version:2,kind:'logic_table',title:'鸡兔同笼',answer:'6只',verified:true,
  drawing:{
    caption:'假设与调整',headers:['鸡','兔','总腿数'],
    rows:[{id:'r1',cells:['10','0','20'],role:'normal'},{id:'r2',cells:['4','6','32'],role:'highlight'}],
    note:'每换1只兔多2条腿',
  },
  steps:[{label:'锁定正解',text:'4鸡6兔正好32条腿',focus:['r2']}],
};
const ltableHtml=diagram.figureHTML(ltable,['r2']);
assert.match(ltableHtml,/class="diagram-table-wrap" tabindex="0" role="region"/,'responsive accessible scroll container');
assert.match(ltableHtml,/<th scope="col">/,'semantic column headers');
assert.match(ltableHtml,/diagram-row-tag[^>]*>✓ 符合</,'non-color state indicator');
assert.match(ltableHtml,/data-el="r2"[^>]*diagram-row-active/);

const hostileTable={...ltable,title:'<script>x</script>',drawing:{caption:'<img src=x onerror=1>',headers:['<b>H</b>','A'],rows:[{id:'r1',cells:['<svg onload=1>','1'],role:'normal'}],note:'<script>bad</script>'}};
assert.doesNotMatch(diagram.reportHTML(hostileTable),/<script|<img|<svg onload/i);

console.log('PASS: mathematical formula layout, escaped model text, source shadows, general SVG primitives and auxiliary-line highlights.');
