const assert=require('node:assert/strict');
const ink=require('../static/red-pen.js');
const box={x:.2,y:.3,width:.1,height:.08};
const questions=[
  {page:1,status:'correct',step_review:{summary:'答案正确，第二步有问题',issues:[{bbox:box,state:'pending'},{bbox:{...box,x:.6},state:'accepted'},{bbox:{...box,x:.8},state:'dismissed'}]},red_strokes:[{points:[{x:.1,y:.2},{x:.3,y:.4}]}]},
  {page:2,red_strokes:[{points:[{x:0,y:0},{x:1,y:1}]}]}
];
function context(width,height){
  const calls=[];
  return {canvas:{width,height},calls,save(){},restore(){},setLineDash(values){calls.push(['dash',values]);},beginPath(){},stroke(){},ellipse(...v){calls.push(['ellipse',...v]);},moveTo(x,y){calls.push(['move',x,y]);},lineTo(x,y){calls.push(['line',x,y]);}};
}
const small=context(400,800);ink.draw(small,questions,1);
assert.equal(small.calls.filter(c=>c[0]==='ellipse').length,1,'export includes accepted AI circles only');
small.calls.find(c=>c[0]==='ellipse').slice(1,5).forEach((v,i)=>assert.ok(Math.abs(v-[260,272,20,32][i])<1e-9));
assert.deepEqual(small.calls.filter(c=>['move','line'].includes(c[0])),[['move',40,160],['line',120,320]],'handwriting follows image coordinates and stays on its page');
const large=context(1600,3200);ink.draw(large,questions,1,true);
assert.equal(large.calls.filter(c=>c[0]==='ellipse').length,2,'live preview also shows pending candidates');
large.calls.find(c=>c[0]==='ellipse').slice(1,5).forEach((v,i)=>assert.ok(Math.abs(v-[400,1088,80,128][i])<1e-9,'zoom changes pixels, not the annotation location'));
assert.equal(ink.hasInk(questions,1),true);assert.equal(ink.hasInk(questions,3),false);
assert.equal(ink.hasInk([{page:1,step_review:{issues:[{bbox:box,state:'pending'}]}}],1),false,'unconfirmed AI marks are not exportable');
assert.equal(questions[0].status,'correct','step marks do not change the final answer verdict');
console.log('Red pen: normalized geometry, page isolation, candidate confirmation and correct-answer independence: OK');
