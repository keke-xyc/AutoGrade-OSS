"use strict";
/* Stateless rendering helpers for the teacher's read-only image comparison panel. */
(function(root,factory){
  const api=factory();
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
  else root.AutoGradeInlineImage=api;
})(typeof window!=="undefined"?window:this,function(){
  const escapeHTML=value=>String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  function validBox(box){
    if(!box||typeof box!=="object")return null;
    const {x,y,width,height}=box;
    if(![x,y,width,height].every(v=>typeof v==="number"&&Number.isFinite(v)))return null;
    if(x<0||y<0||width<=0||height<=0||x+width>1.001||y+height>1.001)return null;
    return {x,y,width,height};
  }
  function photoForQuestion(photos,q){
    if(!Array.isArray(photos)||!photos.length)return -1;
    return photos.findIndex(p=>p.page===q?.page);
  }
  function pageLabel(photo,q){
    return "第"+(photo?.page??"?")+"页"+(q?" · "+q.number:"");
  }
  function panelHTML(){
    return '<section id="inline-photo-panel" class="inline-photo-panel" aria-label="作业原图对照">'
      +'<div class="inline-photo-head"><div><strong>原图对照</strong><p id="inline-photo-title" class="fine" aria-live="polite">选择一道题以定位原图</p></div>'
      +'<button type="button" class="text-button" data-toggle-inline-photo aria-label="收起原图对照">收起</button></div>'
      +'<div class="inline-photo-tools"><button type="button" class="button secondary" data-inline-zoom="-1" aria-label="缩小原图">−</button>'
      +'<span id="inline-photo-scale" class="fine" aria-live="polite">100%</span>'
      +'<button type="button" class="button secondary" data-inline-zoom="1" aria-label="放大原图">＋</button>'
      +'<button type="button" class="button secondary" data-inline-enlarge>查看大图 / 框选</button></div>'
      +'<div id="inline-photo-scroll" class="inline-photo-scroll" tabindex="0" role="region" aria-label="可滚动的原图">'
      +'<div id="inline-photo-stage" class="inline-photo-stage"><img id="inline-photo-image" alt="当前题目所在作业页" decoding="async"><div id="inline-photo-regions"></div></div>'
      +'<p id="inline-photo-error" class="fine" role="status" hidden>图片暂无法显示，请打开大图检查。</p></div>'
      +'<p id="inline-photo-hint" class="fine">高亮框用于辅助定位，仍须对照原图核实。</p></section>';
  }
  function regionsHTML(questions,page,selected,labels){
    return questions.map((q,i)=>{
      const b=q.page===page?validBox(q.bbox):null;
      if(!b)return "";
      const style="left:"+(b.x*100)+"%;top:"+(b.y*100)+"%;width:"+(b.width*100)+"%;height:"+(b.height*100)+"%";
      return '<button type="button" class="inline-photo-region'+(i===selected?' selected':'')
        +'" data-inline-region="'+i+'" style="'+style+'" aria-label="定位第'+escapeHTML(q.number)
        +'题 '+escapeHTML(labels[q.status]||q.status)+'"><span>'+escapeHTML(q.number)+'</span></button>';
    }).join("");
  }
  return {escapeHTML,validBox,photoForQuestion,pageLabel,panelHTML,regionsHTML};
});
