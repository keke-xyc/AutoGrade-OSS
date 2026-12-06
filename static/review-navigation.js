"use strict";
(function(root, factory) {
  const api=factory();
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
  else root.AutoGradeNavigation=api;
})(typeof window!=="undefined"?window:this,function() {
  const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  function priorities(questions) {
    const urgent=[],errors=[];
    questions.forEach((q,i)=>{
      if(!q.reviewed&&(q.status==="uncertain"||q.judgment_pending))urgent.push(i);
      else if(!q.reviewed&&(q.status==="incorrect"||q.status==="blank"))errors.push(i);
    });
    return {urgent,errors,candidates:urgent.length?urgent:errors};
  }
  function nextPriority(questions,current=-1) {
    const {candidates}=priorities(questions);
    return candidates.find(i=>i>current)??candidates[0]??null;
  }
  function optionLabel(q,labels) {
    return "第"+q.page+"页 · "+q.number+" · "+(labels[q.status]||q.status)+(q.judgment_pending?" · 待重新判题":"");
  }
  function navigationHTML(questions,labels,current=0) {
    if(questions.length<2)return "";
    const {urgent,errors,candidates}=priorities(questions);
    const selected=Number.isInteger(current)&&current>=0&&current<questions.length?current:0;
    const options=questions.map((q,i)=>'<option value="'+i+'" '+(i===selected?'selected':'')+'>'+esc(optionLabel(q,labels))+'</option>').join("");
    const next=urgent.length?"下一道待处理":errors.length?"下一道错误或空白":"重点题已核对";
    return '<nav class="review-jump" aria-label="题目快速导航">'
      +'<div class="review-jump-head"><strong>快速定位题目</strong><span class="fine" data-review-jump-count>'
      +urgent.length+' 道待处理 · '+errors.length+' 道错误或未作答待核对</span></div>'
      +'<div class="review-jump-controls"><label class="visually-hidden" for="review-jump-select">选择题目</label>'
      +'<select id="review-jump-select" aria-label="选择要查看的题目">'+options+'</select>'
      +'<button type="button" class="button secondary" data-review-step="-1">上一题</button>'
      +'<button type="button" class="button secondary" data-review-step="1">下一题</button>'
      +'<button type="button" class="button secondary review-next-priority" data-review-next-priority '
      +(candidates.length?'':'disabled')+'>'+next+'</button></div></nav>';
  }
  return {priorities,nextPriority,optionLabel,navigationHTML};
});
