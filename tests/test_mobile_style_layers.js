// 新工作流样式独立加载且顺序稳定；防止重构时出现样式丢失。
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const html=read('static/index.html');
const base=html.indexOf('/static/workspace.css');
const mobile=html.indexOf('/static/mobile-workflow.css');
assert(base>=0&&mobile>base,'新工作流样式必须在旧工作区样式之后加载');
const baseStyle=read('static/style.css'),work=read('static/workspace.css'),css=read('static/mobile-workflow.css');
assert(!work.includes('/* Mobile-first review: one current question'),'新手机工作流不得再次堆到旧样式尾部');
for(const selector of ['.mobile-review-toolbar','.verdict-choice','.verdict-uncertain-pair','.upload-pick-actions','.card-menu','.upload-advanced']){
 assert(css.includes(selector)||work.includes(selector)||baseStyle.includes(selector),selector+' 必须保留对应规则');
}
assert(css.includes('data-mobile-stage="questions"'),'必须保留逐题聚焦样式');
assert(css.includes('data-mobile-stage="feedback"'),'必须保留家长回复阶段样式');
console.log('移动端样式分层、关键交互规则与加载顺序：通过');
