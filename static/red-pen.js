// Red ink uses coordinates on the upright display image, independent of zoom.
(function(){
  'use strict';
  function hasInk(questions,page){
    return questions.some(q=>q.page===page&&((q.red_strokes||[]).length||(q.step_review?.issues||[]).some(issue=>issue.state==='accepted'&&issue.bbox)));
  }
  function draw(ctx,questions,page,showPending=false){
    const {width,height}=ctx.canvas;
    ctx.save();
    ctx.strokeStyle='#dc2626';ctx.lineWidth=Math.max(2,width/350);ctx.lineCap='round';ctx.lineJoin='round';
    for(const q of questions){
      if(q.page!==page)continue;
      for(const issue of q.step_review?.issues||[]){
        if(!issue.bbox||issue.state==='dismissed'||issue.state!=='accepted'&&!showPending)continue;
        const b=issue.bbox,pending=issue.state!=='accepted';
        ctx.globalAlpha=pending ? 0.65 : 1;ctx.setLineDash(pending?[ctx.lineWidth*3,ctx.lineWidth*2]:[]);
        ctx.beginPath();ctx.ellipse((b.x+b.width/2)*width,(b.y+b.height/2)*height,b.width*width/2,b.height*height/2,0,0,Math.PI*2);ctx.stroke();
      }
      ctx.globalAlpha=1;ctx.setLineDash([]);
      for(const stroke of q.red_strokes||[]){
        ctx.beginPath();
        stroke.points.forEach((point,i)=>{if(i)ctx.lineTo(point.x*width,point.y*height);else ctx.moveTo(point.x*width,point.y*height);});
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  async function exportImage(image,questions,page){
    if(!image.complete||!image.naturalWidth)throw new Error('请等原图加载完成后再导出');
    const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
    draw(ctx,questions,page);
    return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('批注图片生成失败，请重试')),'image/jpeg',.94));
  }
  const api={draw,hasInk,exportImage};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else window.AutoGradeRedPen=api;
})();
