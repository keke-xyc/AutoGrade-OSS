const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../static/math-input.js'),'utf8');
const html=fs.readFileSync(require.resolve('../static/index.html'),'utf8');
function harness(){
  const scripts=[],notices=[],editor={open:false,dataset:{},matches:s=>s==='.question-editor',addEventListener(type,fn){this[type]=fn;},querySelector:()=>notices[0]||null,prepend:n=>notices.push(n)},card={open:true,dataset:{},matches:()=>false,querySelector:()=>editor.open?editor:null,addEventListener(type,fn){this[type]=fn;}};
  const text={id:'math-text',value:'老师在加载期间输入的作答'},preview={addEventListener(){},querySelectorAll:()=>[]};
  const wrapper={dataset:{},closest:s=>s==='details:not([open])'?(editor.open?null:editor):s==='.question-card'?card:editor,querySelector:s=>s==='textarea'?text:s==='label'?{}:preview};
  const root={isConnected:true,querySelectorAll:s=>({'.question-card, .question-editor, .question-extra-fields':[card,editor],'.math-input, .math-mixed-input':[wrapper],'.math-mixed-input':[wrapper],'.question-editor[open]':editor.open?[editor]:[],'.math-load-status':notices}[s]||[])};
  const context=vm.createContext({window:{},URL,document:{baseURI:'https://example.test/static/index.html',createElement(){return{setAttribute(){},remove(){this.removed=true;}};},head:{append:s=>scripts.push(s)}},mathVirtualKeyboard:{},AutoGradeText:{}});
  vm.runInContext(source,context);
  return{context,api:context.window.AutoGradeMath,root,editor,card,text,wrapper,scripts,notices};
}
async function main(){
  assert.doesNotMatch(html,/<script[^>]+vendor\/mathlive/,'login and read-only review must not load MathLive');
  const h=harness();h.api.mount(h.root);h.card.toggle();assert.equal(h.scripts.length,0);
  h.editor.open=true;h.editor.toggle();const mounted=h.api.mount(h.root);
  assert.equal(typeof mounted.then,'function','mount returns the in-flight editor load promise');
  assert.equal(h.scripts.length,1,'opening multiple fields shares one script load');assert.equal(h.scripts[0].src,'/static/vendor/mathlive/mathlive.min.js');
  h.text.value='加载期间继续编辑';
  class Field{}
  h.context.MathfieldElement=Field;h.context.window.MathfieldElement=Field;h.scripts[0].onload();await mounted;
  assert.equal(h.text.value,'加载期间继续编辑');assert.equal(h.root.querySelectorAll('.math-mixed-input')[0].dataset.mathBound,'true');
  assert.equal(Field.fontsDirectory,'https://example.test/static/vendor/mathlive/fonts','absolute font URL avoids asynchronous script-location probing');
  const detached=harness();detached.editor.open=true;const detachedMount=detached.api.mount(detached.root);detached.root.isConnected=false;
  detached.context.MathfieldElement=Field;detached.context.window.MathfieldElement=Field;detached.scripts[0].onload();await detachedMount;
  assert.equal(detached.wrapper.dataset.mathBound,undefined,'detached roots are not mounted after loading');
  const bad=harness();bad.editor.open=true;const failedMount=bad.api.mount(bad.root);bad.scripts[0].onerror();await failedMount;
  assert.equal(bad.scripts[0].removed,true);assert.match(bad.notices[0].textContent,/可继续用文字编辑/);
  bad.editor.toggle();assert.equal(bad.scripts.length,2,'reopening retries only the static script, never a model request');
  console.log('MathLive loading: absent at login, edit-only loading, shared requests, unchanged input and recoverable network failure: OK');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
