"use strict";
(() => {
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const escapeHTML = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const busyStates = new Set(["queued", "processing", "feedback_queued", "feedbacking", "cropping", "locating", "judging"]);
const labels = {queued:"等待批改",processing:"正在批改",review:"待复核",confirmed:"已确认",failed:"处理失败",feedback_queued:"等待生成回复",feedbacking:"正在生成回复",cropping:"局部识别中",locating:"重新定位中",judging:"题目核对中",correct:"正确",incorrect:"错误",blank:"未作答",uncertain:"无法判定"};
const state = {user:null,csrf:"",students:[],jobs:[],filter:"pending",files:[],originals:[],submitKey:"",uploading:false,actionPending:false,job:null,dirty:false,inkOnly:false,feedbackDirty:false,apiConfigured:false,route:"",generation:0,authEpoch:0,pollInFlight:false,listRequest:0,studentsRequest:0,page:1,total:0,counts:{},authDraft:null,conflictDraft:null,submission:null,uploadXHR:null,history:null,historyRequest:0,analytics:null,analyticsRequest:0,studentTab:"analytics",mistakePoint:"",linkedPaper:null,uploadPapersRequest:0};
const today = () => new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const badge = (status) => `<span class="badge ${escapeHTML(status)}">${escapeHTML(labels[status] || status)}</span>`;

function toast(message, { error = false } = {}) {
  const modal = $('dialog[open]');
  const slot = modal?.querySelector?.('[data-dialog-status]');
  if (slot) {
    slot.textContent = message;
    if (slot.id === 'image-status' && slot.dataset) slot.dataset.statusTone = error ? 'error' : 'info';
    slot.hidden = slot.id === 'image-status' ? !message : false;
    return;
  }
  const el = $("#toast");
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  const bar = $('#review-view:not([hidden]) .review-actions');
  // 手机核题时操作栏被隐藏，不能用其零尺寸矩形定位提示。
  const rect = bar?.getClientRects?.()[0];
  el.style.bottom = rect ? `${Math.max(20, innerHeight - rect.top + 12)}px` : '';
  if (typeof el.showPopover === 'function') {
    try { if (el.matches?.(':popover-open')) el.hidePopover(); } catch {}
    try { el.showPopover(); } catch {}
  }
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    if (typeof el.hidePopover === 'function') { try { el.hidePopover(); } catch {} }
    el.hidden = true;
  }, 4800);
}
let activeConfirmResolve = null;
function askConfirm(message, {title = '请确认', okLabel = '确认'} = {}) {
  const dialog = $('#confirm-dialog');
  if (!dialog || typeof dialog.showModal !== 'function') return Promise.resolve(Boolean(globalThis.confirm?.(message)));
  activeConfirmResolve?.(false);
  $('#confirm-dialog-title').textContent = title;
  $('#confirm-dialog-message').textContent = message;
  $('#confirm-dialog-ok').textContent = okLabel;
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    const finish = confirmed => {
      dialog.removeEventListener('close', onClose);
      activeConfirmResolve = null;
      resolve(confirmed);
    };
    const onClose = () => {
      // A queued close event may belong to a previous opening.
      if (!dialog.open) finish(dialog.returnValue === 'confirm');
    };
    activeConfirmResolve = finish;
    dialog.addEventListener('close', onClose);
    if (!dialog.open) dialog.showModal();
    $('#confirm-dialog-cancel')?.focus();
  });
}
const pendingPreviewTargets = new Set();
let previewFrame = 0;
function scheduleTextPreview(target) {
  if (!target) return;
  if (typeof requestAnimationFrame !== 'function') { updateTextPreview(target); return; }
  pendingPreviewTargets.add(target);
  if (previewFrame) return;
  previewFrame = requestAnimationFrame(() => {
    previewFrame = 0;
    const targets = [...pendingPreviewTargets];
    pendingPreviewTargets.clear();
    for (const item of targets) if (item.isConnected !== false) updateTextPreview(item);
  });
}
function clearDialogStatus(dialog) {
  const slot = dialog?.querySelector?.('[data-dialog-status]');
  if (!slot) return;
  slot.textContent = '';
  if (slot.id === 'image-status') slot.hidden = true;
}

function requestContext(jobId = state.job?.id) {
  return {generation:state.generation,authEpoch:state.authEpoch,jobId};
}
function contextCurrent(ctx, checkJob = true) {
  return ctx.generation===state.generation && ctx.authEpoch===state.authEpoch &&
    (!checkJob || (ctx.jobId===state.job?.id && state.route===`#review/${ctx.jobId}`));
}
function applyJob(job, ctx) {
  if(!contextCurrent(ctx,false)||state.route!==`#review/${job.id}`||ctx.jobId!==job.id)return false;
  if(state.job?.id===job.id && (job.revision<state.job.revision ||
    (job.revision===state.job.revision && job.updated<state.job.updated)))return false;
  state.job=job;return true;
}
function snapshotReview() {
  if(!state.job?.result || $('#review-view').dataset.jobId!==state.job.id)return null;
  return {jobId:state.job.id,...collectReview(),feedback:$('#feedback').value,dirty:state.dirty,inkOnly:state.inkOnly,feedbackDirty:state.feedbackDirty};
}
function expireSession(ctx = requestContext()) {
  if(ctx.authEpoch!==state.authEpoch)return;
  const hadSession=!!state.csrf;
  if(state.csrf && (state.dirty||state.feedbackDirty)){persistDraft();state.authDraft=snapshotReview()||state.authDraft;}
  state.csrf='';state.authEpoch++;state.generation++;state.actionPending=false;
  if(typeof AutoGradePapers!=='undefined')AutoGradePapers.close();
  if(typeof AutoGradeApiSettings!=='undefined')AutoGradeApiSettings.close();
  if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.reset();
  if(typeof AutoGradeDiagrams!=='undefined')AutoGradeDiagrams.close();
  document.body?.classList?.remove('in-mobile-review','paper-reading');
  $$('dialog[open]').forEach(dialog=>dialog.close());
  showLogin();$('#login-error').textContent=hadSession?'登录已过期，请重新登录。当前页面的修改与已选照片已保留。':'';
}
function apiErrorMessage(detail) {
  if(typeof detail==='string')return detail;
  if(!Array.isArray(detail)||!detail.length)return '提交未成功，请稍后重试。';
  if(detail.some(e=>e?.type==='extra_forbidden'&&Array.isArray(e.loc)&&['superseded','image_notes'].includes(e.loc.at(-1))))
    return '服务不支持新版复核字段，请重启本机服务后刷新页面。当前修改尚未保存，请先记下修改内容。';
  const e=detail[0],loc=Array.isArray(e?.loc)?e.loc:[];
  const fields={question:'原题',student_answer:'孩子的实际作答',expected_answer:'参考答案',explanation:'依据与订正提示',knowledge_point:'知识点',teacher_notes:'老师补充',number:'题号',page:'页码',revision:'作业版本',status:'判定',observations:'照片观察',warnings:'识别疑问',bbox:'图片区域'};
  const field=fields[loc.at(-1)]||'提交内容',index=loc.indexOf('questions');
  const prefix=index>=0&&Number.isInteger(loc[index+1])?`第${loc[index+1]+1}个题目：`:'';
  if(e?.type==='string_too_long'&&Number.isInteger(e.ctx?.max_length))return `${prefix}${field}不能超过${e.ctx.max_length}个字符，请缩短后重试。`;
  if(e?.type==='missing')return `${prefix}${field}缺失，请补全后重试。`;
  if(e?.type==='extra_forbidden')return '提交包含服务不支持的字段，请确认服务已重启、页面已刷新。';
  return `${prefix}${field}未通过校验，请检查后重试。`;
}
let noticedAppVersion = '';
function checkAppVersionHeader(serverVersion) {
  const localVersion = typeof document !== 'undefined' ? document.querySelector?.('meta[name="app-version"]')?.content : '';
  if (!localVersion || !serverVersion || serverVersion === localVersion || noticedAppVersion === serverVersion) return;
  if (state.dirty || state.feedbackDirty || state.uploading) return;
  noticedAppVersion = serverVersion;
  toast('工作台已更新，刷新页面即可使用最新版本。');
}
async function api(path, options = {}) {
  const {context=requestContext(),timeout=(options.method&&options.method!=='GET'?30000:15000),responseType='json',priority,...settings}=options;
  const headers = {...options.headers, "X-CSRF-Token": state.csrf};
  if(state.user && path!=="/api/login" && path!=="/api/me")headers["X-User-ID"]=state.user.user_id;
  if (options.body && !(options.body instanceof FormData)) headers["Content-Type"] = "application/json";
  const canTimeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function';
  const controller = canTimeoutSignal ? null : new AbortController();
  const timeoutSignal = canTimeoutSignal ? AbortSignal.timeout(timeout) : controller.signal;
  const signal = settings.signal && canTimeoutSignal && typeof AbortSignal.any === 'function'
    ? AbortSignal.any([settings.signal, timeoutSignal])
    : timeoutSignal;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : 0;
  try {
    const response = await fetch(path, {...settings,signal,headers,credentials:"same-origin",...(priority?{priority}:{})});
    if(typeof checkAppVersionHeader==='function')checkAppVersionHeader(response.headers?.get?.('X-App-Version') || '');
    const value = response.ok&&responseType==='blob'?await response.blob():await response.json().catch(() => ({detail:"服务暂时无法响应"}));
    if (!response.ok) {
      if(response.status===401 && path!=="/api/login")expireSession(context);
      const error=new Error(apiErrorMessage(value.detail));error.status=response.status;throw error;
    }
    if(context.authEpoch!==state.authEpoch)throw new Error('账号已变化，请重新操作。');
    return value;
  } catch(error) {
    if(error.name==='AbortError'||error.name==='TimeoutError')throw new Error('等待超时，修改已保留；服务可能已受理，请先刷新核对结果。');
    throw error;
  } finally {if(timer)clearTimeout(timer);}
}
function restoreDraft(job) {
  const draft=state.authDraft?.jobId===job.id?state.authDraft:(typeof AutoGradeDrafts!=='undefined'?AutoGradeDrafts.load(state.user?.user_id,job.id):null);
  if(!draft)return;
  state.authDraft=null;
  if(draft.revision===job.revision && !busyStates.has(job.status)) {
    state.job={...job,...(draft.dirty?{result:draft.result,teacher_notes:draft.teacher_notes,reviewed:draft.reviewed}:{}),...(draft.feedbackDirty?{feedback:draft.feedback}:{})};
    state.dirty=draft.dirty;state.inkOnly=draft.inkOnly===true;state.feedbackDirty=draft.feedbackDirty;
    renderReview();if(draft.notes_checked&&$('#notes-checked'))$('#notes-checked').checked=true;
    updateReviewActions();toast('未保存的修改已恢复，请核对后保存。');
  } else {
    state.conflictDraft=draft;renderReview();toast('作业版本已变化。旧草稿已保留供对照，未覆盖新版。');
  }
}

function showLogin() { $("#login-screen").hidden = false; $("#workspace").hidden = true; }
function clearPrivateState() {
  if(typeof AutoGradePapers!=='undefined')AutoGradePapers.reset();
  if(typeof AutoGradeApiSettings!=='undefined')AutoGradeApiSettings.reset();
  if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.reset();
  AutoGradeDiagrams.close();
  clearTimeout(state.draftTimer);
  if(typeof AutoGradeDrafts!=='undefined')AutoGradeDrafts.clear(state.user?.user_id);
  state.authEpoch++;state.generation++;state.listRequest++;state.historyRequest++;state.analyticsRequest++;state.uploadPapersRequest++;
  state.uploadXHR?.abort();
  document.body?.classList?.remove('in-mobile-review');
  [...state.files,...state.originals].forEach(discardPhoto);
  Object.assign(state,{students:[],jobs:[],files:[],originals:[],submitKey:'',uploading:false,actionPending:false,job:null,dirty:false,inkOnly:false,feedbackDirty:false,authDraft:null,conflictDraft:null,submission:null,uploadXHR:null,history:null,analytics:null,studentTab:'analytics',mistakePoint:'',linkedPaper:null,lastLinkedPaper:null,page:1,total:0,counts:{},filter:'pending',route:''});
  if($('#upload-linked-paper'))$('#upload-linked-paper').hidden=true;
  if($('#upload-repeat-paper'))$('#upload-repeat-paper').hidden=true;
  if($('#upload-paper-select'))$('#upload-paper-select').innerHTML='<option value="">不关联试卷</option>';
  if($('#upload-paper-select-wrap'))$('#upload-paper-select-wrap').hidden=true;
  ['#jobs-list','#students-list','#student-history','#review-view','#users-list','#account-usage'].forEach(selector=>{$(selector)?.replaceChildren();});
  if($('#student-history')){$('#student-history').hidden=true;delete $('#student-history').dataset.studentId;}
  $$('[data-filter]').forEach(btn=>{const active=btn.dataset.filter==='pending';btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',String(active));});
  if($('#upload-progress')){$('#upload-progress').textContent='';$('#upload-progress').hidden=true;}
  if($('#upload-meter')){$('#upload-meter').hidden=true;$('#upload-meter').value=0;}
  if($('#nav-count'))$('#nav-count').textContent='0';
  $('#upload-form').reset();$('#job-student-filter').value='';$('#job-day-from').value='';$('#job-day-to').value='';
  $('#password-form').reset();$('#create-user-form').reset();$('#reset-password-form').reset();
  $('#student-form').reset();$('#question-form').reset();
  $('#student-select').innerHTML='<option value="">请选择学生</option>';$('#job-student-filter').innerHTML='<option value="">全部学生</option>';
  imageOpenSerial++;imagePhoto=null;imageQuestion=null;cropSelection=null;cropStart=null;
  $('#full-image').removeAttribute('src');$('#preview-image').removeAttribute('src');$('#download-original').removeAttribute('href');
  $('#image-question-text').textContent='';$('#image-question-select')?.replaceChildren();$('#question-regions')?.replaceChildren();
  $('#crop-canvas').width=0;$('#crop-canvas').height=0;
  $('#red-pen-canvas').width=0;$('#red-pen-canvas').height=0;
  $('#image-step-review')?.replaceChildren();$('#red-export-download').removeAttribute('href');
  $('#account-name').textContent='我的工作台';$('#account-identity').textContent='';$('#toast').hidden=true;
  $('#password-error').textContent='';$('#create-user-error').textContent='';
  $$('dialog[open]').forEach(dialog=>dialog.close());
  renderPhotos();renderOriginals();updateUploadState();
}
async function start() {
  const me = await api("/api/me");
  if(state.user && state.user.user_id!==me.user.user_id){clearPrivateState();location.hash='#queue';}
  state.user=me.user;state.csrf = me.csrf; state.apiConfigured = me.api_configured;
  AutoGradeDrafts.activate(me.user.user_id);
  if(typeof AutoGradePapers!=='undefined')AutoGradePapers.activate(me.user.user_id);
  if(typeof AutoGradeApiSettings!=='undefined'){AutoGradeApiSettings.activate(me.user.user_id);AutoGradeApiSettings.setSummary({configured:me.api_configured,providerLabel:me.provider_label,model:me.model});}
  if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.activate(me.user.user_id);
  $('#account-name').textContent=me.user.display_name;$('#account-role').textContent=me.user.is_admin?'管理员':'老师';
  $('#account-identity').textContent=`${me.user.display_name} · ${me.user.username}`;
  $('#admin-panel').hidden=!me.user.is_admin||!!me.user.must_change_password;
  if($('#admin-api-entry'))$('#admin-api-entry').hidden=!me.user.is_admin||!!me.user.must_change_password;
  if($('#password-panel')){$('#password-panel').open=!!me.user.must_change_password;$('#password-panel').classList.toggle('password-panel-forced',!!me.user.must_change_password);}
  if($('#nav-api-config'))$('#nav-api-config').hidden=!me.user.is_admin||!!me.user.must_change_password;
  $('#password-required').hidden=!me.user.must_change_password;
  $("#login-screen").hidden = true; $("#workspace").hidden = false; $("#api-banner").hidden = me.api_configured;
  if(!me.api_configured)$("#api-banner").innerHTML=me.user.is_admin?'尚未配置模型 API 密钥。请前往 <a href="#api-config">模型配置</a> 填写 Gemini / OpenAI 兼容或 DeepSeek 接口后使用；学生档案可以先建立。':'尚未配置模型 API。请联系管理员在「模型配置」中设置接口与密钥；学生档案可以先使用。';
  if(me.offline_demo){$("#api-banner").hidden=false;$("#api-banner").textContent="离线界面演示：批改和评语均为模拟响应，未调用真实模型接口。真实图片仅用于检查显示与上传。";}
  $("#today").textContent = new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"long",day:"numeric",weekday:"short"}).format(new Date());
  $("#assignment-day").value ||= today();
  if(me.user.must_change_password){location.hash='#account';await route(true);return;}
  await loadStudents(); await loadJobs();
  await route(true);
  updateUploadState();
}

async function loadStudents() {
  const epoch=state.authEpoch,serial=++state.studentsRequest;
  const students=await api("/api/students");if(epoch!==state.authEpoch||serial!==state.studentsRequest)return;
  state.students=students;
  const selected = $("#student-select").value;
  $("#student-select").innerHTML = '<option value="">请选择学生</option>' + state.students.map(s => `<option value="${escapeHTML(s.id)}">${escapeHTML(s.name)} · ${escapeHTML(s.grade)}</option>`).join("");
  if (state.students.some(s=>s.id===selected)) $("#student-select").value = selected;
  const filter=$('#job-student-filter'),filterValue=filter.value;
  filter.innerHTML='<option value="">全部学生</option>'+state.students.map(s=>`<option value="${escapeHTML(s.id)}">${escapeHTML(s.name)}</option>`).join('');filter.value=filterValue;
  renderStudents();
  return true;
}
function pagination(page,total,attribute) {
  const pages=Math.max(1,Math.ceil(total/30));
  return `<button type="button" class="button secondary" ${attribute}="${page-1}" ${page<=1?'disabled':''}>上一页</button><span>第${page}/${pages}页 · ${total}份</span><button type="button" class="button secondary" ${attribute}="${page+1}" ${page>=pages?'disabled':''}>下一页</button>`;
}
async function loadJobs(options = {}) {
  const ctx=requestContext(),serial=++state.listRequest;
  const params=new URLSearchParams({filter:state.filter,page:state.page,page_size:30,student_id:$('#job-student-filter').value,day_from:$('#job-day-from').value,day_to:$('#job-day-to').value});
  const value=await api(`/api/jobs?${params}`,{context:ctx,...(options.priority?{priority:options.priority}:{})});
  if(!contextCurrent(ctx,false)||serial!==state.listRequest)return;
  if(!value.items.length && state.page>1 && state.page>Math.ceil(value.total/30)){state.page=Math.max(1,Math.ceil(value.total/30));return loadJobs();}
  state.jobs=value.items;state.total=value.total;state.counts=value.counts;renderJobs();
}
function jobFilterState() {
  return AutoGradeWorkspace.filters({
    student:$('#job-student-filter').value,
    start:$('#job-day-from').value,
    end:$('#job-day-to').value
  });
}
function updateJobFilterSummary() {
  const selected=jobFilterState();
  const status=$('#job-filter-status');
  if(status){status.hidden=!selected.applied;status.textContent=selected.applied?`${selected.count} 项`:'';}
  const clearBtn=$('#job-filter-clear');
  if(clearBtn)clearBtn.hidden=!selected.applied;
}
function jobCard(job) {
  return AutoGradeWorkspace.jobCard(job,labels,state.actionPending);
}
function renderJobs() {
  $('#jobs-list').setAttribute('aria-busy',String(state.actionPending));
  updateJobFilterSummary();
  $("#stat-review").textContent = state.counts.needs_attention||0;
  $("#stat-processing").textContent = state.counts.processing||0;
  $("#stat-confirmed").textContent = state.counts.confirmed_today||0;
  $("#nav-count").textContent = state.counts.pending||0;
  const jobs = state.jobs;
  $("#list-count").textContent = state.total;
  $('#job-pagination').innerHTML=pagination(state.page,state.total,'data-job-page');
  $('#job-pagination').hidden=state.total<=30;
  $("#jobs-list").innerHTML = jobs.length ? jobs.map(jobCard).join("") : AutoGradeWorkspace.emptyList({filter:state.filter,hasConstraints:jobFilterState().applied});
}
function renderStudents() {
  $("#students-list").innerHTML = state.students.length ? state.students.map(s=>`<article class="job-card"><div class="job-card-head"><span class="avatar" aria-hidden="true">${escapeHTML(s.name.slice(0,1))}</span><div><strong>${escapeHTML(s.name)}</strong><small>${escapeHTML(s.grade)}</small></div></div><div class="job-card-footer"><button type="button" class="button secondary job-card-primary" data-student-history="${escapeHTML(s.id)}">学情与作业 <span aria-hidden="true">→</span></button><details class="card-menu"><summary class="card-menu-trigger" aria-label="${escapeHTML(s.name)}档案的更多操作"><span aria-hidden="true">···</span></summary><div class="card-menu-panel"><button type="button" class="text-button" data-edit-student="${escapeHTML(s.id)}">编辑姓名与年级</button><button type="button" class="text-button error-text" data-delete-student="${escapeHTML(s.id)}">删除学生档案</button></div></details></div></article>`).join("") : '<div class="empty-state"><div class="empty-symbol" aria-hidden="true">◉</div><h3>先认识一个孩子</h3><p class="muted">新建学生后，就可以关联作业和确认过的历史记录。</p></div>';
}

async function route(force = false) {
  const previousRoute=state.route;
  const requestedHash = location.hash;
  const rawNext = state.user?.must_change_password ? '#account' : (requestedHash || "#queue");
  const [rawPath, rawQuery = ''] = rawNext.split('?');
  const next = rawPath === '#api-config' && !state.user?.is_admin ? '#queue' : rawPath;
  const targetQuestionId = next.startsWith('#review/') ? (new URLSearchParams(rawQuery).get('q') || '') : '';
  if (!force && next === state.route) {
    if (targetQuestionId && state.job?.result?.questions) {
      const idx = state.job.result.questions.findIndex(q => q.id === targetQuestionId);
      if (idx >= 0) {
        if (typeof setMobileReviewStage === 'function') setMobileReviewStage('questions', false);
        if (typeof jumpToReviewQuestion === 'function') jumpToReviewQuestion(idx);
      }
    }
    return;
  }
  if (!force && typeof AutoGradePapers !== 'undefined' && previousRoute.startsWith('#papers')) {
    const ctx = requestContext();
    const ok = await AutoGradePapers.canLeave();
    if (location.hash !== requestedHash || !contextCurrent(ctx, false)) return;
    if (!ok) { location.hash = previousRoute; return; }
  }
  if (!force && typeof AutoGradeApiSettings !== 'undefined' && previousRoute.startsWith('#api-config')) {
    const ctx = requestContext();
    const ok = await AutoGradeApiSettings.canLeave();
    if (location.hash !== requestedHash || !contextCurrent(ctx, false)) return;
    if (!ok) { location.hash = previousRoute; return; }
  }
  if(state.actionPending){location.hash=state.route;toast("正在保存或处理，请稍候再离开");return;}
  if (!force && (state.dirty || state.feedbackDirty)) {
    const ctx = requestContext();
    const message = '本页修改尚未保存到服务器，仍然离开吗？';
    const confirmed = await (typeof askConfirm === 'function' ? askConfirm(message, {title:'离开当前页面',okLabel:'仍然离开'}) : confirm(message));
    if (location.hash !== requestedHash || !contextCurrent(ctx, false)) return;
    if (!confirmed) { location.hash = previousRoute; return; }
  }
  if (state.uploading && !next.startsWith("#upload")) {location.hash = "#upload"; toast("照片正在上传，请等待上传成功"); return;}
  if(!state.csrf){showLogin();return;}
  if (rawNext === '#api-config' && next === '#queue') location.hash = '#queue';
  persistDraft();
  if(typeof AutoGradePapers!=='undefined')AutoGradePapers.close();
  if(typeof AutoGradeApiSettings!=='undefined')AutoGradeApiSettings.close();
  AutoGradeDiagrams.close();
  state.generation++;state.route = next; state.dirty = false;state.inkOnly=false; state.feedbackDirty = false;state.job=null;
  if (next.startsWith('#review/') && next!==previousRoute) { mobileReviewStage='questions'; mobileReviewStageInitializedJob=null; }
  document.body?.classList?.toggle('in-mobile-review',next.startsWith('#review/'));
  $$('dialog[open]').forEach(dialog=>dialog.close());
  const [page, id] = next.slice(1).split("/");
  const target = ["queue","upload","students","review","account","papers","api-config"].includes(page) ? page : "queue";
  $$(".view").forEach(el=>el.hidden = el.id !== `${target}-view`);
  $$("[data-nav]").forEach(el=>{const active=el.dataset.nav===(target==="review"?"queue":target);el.classList.toggle("active",active);el.setAttribute('aria-current',active?'page':'false');});
  if (typeof document !== 'undefined') {
    const titles = {queue:'待办 · 作业小笺',upload:'导入作业 · 作业小笺',papers:'试卷解析 · 作业小笺',students:'学生档案 · 作业小笺',review:'批改复核 · 作业小笺',account:'账号与管理 · 作业小笺','api-config':'模型配置 · 作业小笺'};
    document.title = titles[target] || '作业小笺';
  }
  window.scrollTo(0,0);
  const focusHeading = () => {
    if (!previousRoute) return;
    const heading = $(`#${target}-view h1`);
    if (state.route === next && heading && typeof heading.focus === 'function') {
      heading.tabIndex = -1;
      heading.focus({preventScroll: true});
    }
  };
  if (target === "review" && id) {
    $("#review-view").innerHTML = '<div class="review-working"><div class="spinner" aria-hidden="true"></div><p>正在打开作业…</p></div>';
    const ctx=requestContext(id);
    try {
      const job = await api(`/api/jobs/${id}`,{context:ctx});
      if(applyJob(job,ctx)){
        renderReview();restoreDraft(job);
        let jumpedToQuestion = false;
        if (targetQuestionId && state.job?.result?.questions) {
          const idx = state.job.result.questions.findIndex(q => q.id === targetQuestionId);
          if (idx >= 0) {
            if (typeof setMobileReviewStage === 'function') setMobileReviewStage('questions', false);
            if (typeof jumpToReviewQuestion === 'function') {
              jumpToReviewQuestion(idx);
              jumpedToQuestion = true;
            }
          }
        }
        if (typeof document !== 'undefined') document.title = `${job.student_name || '批改复核'} · 作业小笺`;
        if (!jumpedToQuestion) focusHeading();
      }
    } catch(error) {
      if(contextCurrent(ctx,false)&&state.route===next){
        $('#review-view').innerHTML=`<div class="notice">${escapeHTML(error.message)}</div><a class="button secondary" href="#queue">返回待办</a>`;
        const draft=state.authDraft?.jobId===id?state.authDraft:(typeof AutoGradeDrafts!=='undefined'?AutoGradeDrafts.load(state.user?.user_id,id):null);
        if(draft){state.conflictDraft=draft;state.authDraft=null;renderConflictDraft();}
      }
    }
  } else if (target === "queue") {state.job = null; focusHeading(); await loadJobs();}
  else if (target === "papers") {state.job = null; await AutoGradePapers.open(id); focusHeading();}
  else if (target === "students") {
    state.job = null;
    state.history = null; state.analytics = null; state.historyRequest++; state.analyticsRequest++; state.mistakePoint = '';
    const historyEl = $("#student-history");
    if (historyEl) { historyEl.hidden = true; delete historyEl.dataset.studentId; historyEl.replaceChildren(); }
    focusHeading(); await loadStudents();
    if (typeof AutoGradeClassAnalytics !== 'undefined') AutoGradeClassAnalytics.refreshIfOpen();
  }
  else if (target === "account" && !state.user?.must_change_password) { focusHeading(); await loadAccounts(); }
  else if (target === "api-config" && typeof AutoGradeApiSettings !== 'undefined') { focusHeading(); await AutoGradeApiSettings.open(); }
  else if (target === "upload") { if (typeof renderLinkedPaperBanner === 'function') renderLinkedPaperBanner(); focusHeading(); if (typeof loadUploadPapers === 'function' && ($('.upload-advanced')?.open || state.linkedPaper)) loadUploadPapers(); }
  else focusHeading();
  if (typeof schedulePoll === 'function') schedulePoll();
}

function fileKind(file) {
  const type = file.type.toLowerCase();
  if (/^image\/hei[cf](?:-sequence)?$/.test(type) || /\.hei[cf]$/i.test(file.name)) return 'heif';
  if (['image/jpeg','image/png','image/webp','image/mpo'].includes(type) || /\.(jpe?g|png|webp|mpo)$/i.test(file.name)) return 'image';
  if (type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  return '';
}
function previewHTML(item, index, original = false) {
  if (item.url) return `<img src="${escapeHTML(item.url)}" alt="${original?'原题':'第'}${index+1}${original?'':'页'}预览">`;
  const retry = item.previewError ? `${original?'':`<span class="preview-error">${escapeHTML(item.previewError)}</span>`}<button type="button" class="text-button" data-preview="${index}" title="${escapeHTML(item.previewError)}">${original?'失败·重试':'重试预览'}</button>` : '<span>生成预览中…</span>';
  return `<div class="${original?'original-icon':'photo-placeholder'}">${retry}</div>`;
}
function previewWait(promise,signal,disposeLate=()=>{}) {
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(Object.assign(new Error('预览已中断'),{name:'AbortError'}));
    if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(value=>{if(signal?.aborted)disposeLate(value);else resolve(value);},reject).finally(()=>signal?.removeEventListener('abort',abort));
  });
}
async function localThumbnail(file,signal) {
  let image,url;
  try {
    if(typeof createImageBitmap==='function')image=await previewWait(createImageBitmap(file),signal,bitmap=>bitmap.close());
    else {
      url=URL.createObjectURL(file);image=new Image();
      await previewWait(new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('图片无法预览，请另存为 JPG 后重试'));image.src=url;}),signal);
    }
    const width=image.width||image.naturalWidth,height=image.height||image.naturalHeight;
    if(!width||!height||width*height>25000000)throw new Error('图片尺寸无效或超过2500万像素');
    const scale=Math.min(1,600/Math.max(width,height)),canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
    const blob=await previewWait(new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.82)),signal);
    if(!blob)throw new Error('无法生成图片预览，请重试');
    return blob;
  } finally {image?.close?.();if(url){image.src='';URL.revokeObjectURL(url);}}
}
let previewQueue = Promise.resolve();
function queuePreview(item) {
  if (item.previewPending) return;
  item.previewPending = true; item.previewError = '';
  // Decode just one file at a time and display real small images, not full-size Blob URLs.
  previewQueue = previewQueue.then(async () => {
    const selected = () => state.files.includes(item) || state.originals.includes(item);
    if (!selected()) {item.previewPending=false;return;}
    item.controller = new AbortController();
    const ctx=requestContext(),timer=setTimeout(()=>item.controller?.abort(),120000);
    try {
      if(fileKind(item.file)==='image') {
        const blob=await localThumbnail(item.file,item.controller.signal);
        if(selected()&&!item.controller.signal.aborted)item.url=URL.createObjectURL(blob);
      } else {
        if(!state.csrf)throw new Error('请登录后重试预览');
        const form = new FormData(); form.append('file', item.file);
        const response = await fetch(item.pdf?'/api/materials/preview':'/api/photos/preview', {method:'POST',body:form,headers:{'X-CSRF-Token':state.csrf,...(state.user?{'X-User-ID':state.user.user_id}:{})},credentials:'same-origin',signal:item.controller.signal});
        if (!response.ok) {
          if(response.status===401)expireSession(ctx);
          const value = await response.json().catch(()=>({}));
          throw new Error(typeof value.detail==='string'?value.detail:'预览失败，请重试');
        }
        if(item.pdf) {
          const value=await response.json();
          if(selected()&&ctx.authEpoch===state.authEpoch){item.pageCount=value.page_count;item.pages=value.pages;item.url=value.pages[0].preview;}
        } else {
          const blob=await response.blob();
          if(selected()&&ctx.authEpoch===state.authEpoch)item.url=URL.createObjectURL(blob);
        }
      }
    } catch (error) {
      if(selected()){item.previewError=error.name==='AbortError'?'预览等待超时，请重试':error.message;toast(`${item.file.name}：${item.previewError}`);}
    } finally {
      clearTimeout(timer);
      item.previewPending = false; item.controller = null;
      if (selected()) {renderPhotos(false);renderOriginals(false);if(item.pdf)renderMapping();}
    }
  });
}
function discardPhoto(item) {
  item.controller?.abort();
  if(item.url?.startsWith('blob:'))URL.revokeObjectURL(item.url);
  item.pages=null;
}
function renderPhotos(updateMapping = true) {
  // Preview completion can re-render tiles; do not collapse an actively used page menu.
  const openActions=new Set([...$("#photo-list").querySelectorAll(".photo-actions[open]")].map(menu=>Number(menu.closest(".photo-tile").dataset.photoIndex)));
  $("#photo-list").innerHTML = state.files.map((item,i)=>`<div class="photo-tile" data-photo-index="${i}">${item.url?`<button type="button" class="photo-preview" data-view-photo="${i}" aria-label="查看第${i+1}页完整预览">${previewHTML(item,i)}</button>`:previewHTML(item,i)}<p>${i+1}. ${escapeHTML(item.file.name)}</p><details class="photo-actions" ${openActions.has(i)?'open':''}><summary aria-label="调整第${i+1}页的页序或删除">调整页序</summary><div class="photo-controls"><button type="button" data-move-photo="${i}" data-direction="-1" ${i===0?'disabled':''} aria-label="第${i+1}页前移">←</button><button type="button" data-remove-photo="${i}" aria-label="删除第${i+1}页">删除</button><button type="button" data-move-photo="${i}" data-direction="1" ${i===state.files.length-1?'disabled':''} aria-label="第${i+1}页后移">→</button></div></details></div>`).join("");
  updateUploadSummary();
  const countEl=$("#photo-count");
  countEl.hidden=!state.files.length;
  countEl.textContent = state.files.length ? `已选择 ${state.files.length} 张 · ${(state.files.reduce((sum,x)=>sum+x.file.size,0)/1048576).toFixed(1)}MB · 点击可预览或调序` : "";
  if (updateMapping) renderMapping();
}
function renderOriginals(updateMapping = true) {
  $('#original-list').innerHTML=state.originals.map((item,i)=>`<div class="original-item">${previewHTML(item,i,true)}<span>${i+1}. ${escapeHTML(item.file.name)}${item.pdf&&item.pageCount?` · ${item.pageCount}页`:''}${item.previewError?`<small class="preview-error">${escapeHTML(item.previewError)}</small>`:''}</span>${item.url?`<button type="button" class="text-button" data-preview-original="${i}">查看</button>`:''}<button type="button" class="text-button" data-remove-original="${i}" aria-label="移除原题${i+1}">移除</button></div>`).join('');
  if (updateMapping) renderMapping();
}
function renderMapping() {
  $('#material-mapping').hidden=!state.originals.length||!state.files.length;
  $('#material-mapping').innerHTML='<h3>核对原题对应关系</h3><p class="fine">请选择实际对应的原题版本。PDF 使用文件内部页码，从1开始。</p>'+state.files.map((item,i)=>{
    const source=state.originals[item.source],pdf=source?.pdf;
    return `<div class="mapping-row"><label for="source-file-${i}">作业第${i+1}张 · ${escapeHTML(item.file.name)}</label><select id="source-file-${i}" data-source-file="${i}" ${uploadLocked()?'disabled':''}><option value="">本页不提供原题</option>${state.originals.map((s,j)=>`<option value="${j}" ${item.source===j?'selected':''}>${escapeHTML(s.file.name)}</option>`).join('')}</select>${pdf?`<label for="source-page-${i}">PDF 内部页码</label><select id="source-page-${i}" data-source-page="${i}" ${!source.pageCount||uploadLocked()?'disabled':''}>${source.pageCount?Array.from({length:source.pageCount},(_,p)=>`<option value="${p+1}" ${item.sourcePage===p+1?'selected':''}>内部第${p+1}页</option>`).join(''):'<option>等待预览完成</option>'}</select>${source.pages?`<button type="button" class="mapping-preview" data-mapping-preview="${i}"><img src="${escapeHTML(source.pages[(item.sourcePage||1)-1]?.preview||source.pages[0].preview)}" alt="PDF内部第${item.sourcePage||1}页"><span>查看这一页</span></button>`:''}`:''}</div>`;
  }).join('');
}
function addOriginals(files) {
  if(uploadLocked())return;
  for(const file of files) {
    if(state.originals.length>=10){toast('原题最多选择10个文件，展开后最多10页');break;}
    if(file.size>20*1048576){toast(`${file.name}超过20MB`);continue;}
    const kind=fileKind(file),pdf=kind==='pdf';
    if(!kind){toast('原题支持 JPG、PNG、WebP、HEIC / HEIF 和 PDF，Word 请先转成 PDF');continue;}
    if([...state.files,...state.originals].reduce((s,x)=>s+x.file.size,0)+file.size>100*1048576){toast('作业与原题合计最多100MB');break;}
    const item={file,pdf,url:null};
    state.originals.push(item);
    queuePreview(item);
  }
  state.submitKey='';renderOriginals();
}
function addPhotos(files) {
  if (uploadLocked()) return;
  for (const file of files) {
    if (state.files.length>=10) {toast("每份作业最多10张照片"); break;}
    if (file.size>20*1048576) {toast(`${file.name}超过20MB`);continue;}
    const kind=fileKind(file);
    if (!['image','heif'].includes(kind)) {toast("作业支持 JPG、PNG、WebP、HEIC / HEIF 图片"); continue;}
    if ([...state.files,...state.originals].reduce((s,x)=>s+x.file.size,0)+file.size>100*1048576) {toast("作业与原题合计最多100MB"); break;}
    const item={file,url:null,source:null,sourcePage:1};
    state.files.push(item);
    queuePreview(item);
  }
  state.submitKey=""; renderPhotos();
}
function uploadLocked() {return state.uploading||!!state.submission;}
function updateUploadSummary() {
  const student=state.students?.find(s=>s.id===$('#student-select').value);
  const text=AutoGradeWorkspace.uploadSummary({
    count:state.files.length,studentName:student?.name,day:$('#assignment-day').value,
    uploading:state.uploading,submission:!!state.submission
  });
  const title=$('#upload-submit-title'),detail=$('#upload-submit-detail');
  if(title)title.textContent=text.title;
  if(detail)detail.textContent=text.detail;
}
function createSubmitKey() {
  // getRandomValues also works over LAN HTTP; randomUUID requires a secure context.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
}
function updateUploadState() {
  const locked=uploadLocked();
  $$('#upload-form input, #upload-form select, #upload-form textarea, #upload-form button').forEach(el=>{
    if(el.dataset?.viewPhoto!==undefined||el.dataset?.previewOriginal!==undefined||el.dataset?.mappingPreview!==undefined){el.disabled=false;return;}
    if(el.dataset?.movePhoto!==undefined){
      const target=Number(el.dataset.movePhoto)+Number(el.dataset.direction);
      el.disabled=locked||target<0||target>=state.files.length;
      return;
    }
    if(el.dataset?.sourcePage!==undefined){
      const item=state.files[Number(el.dataset.sourcePage)];
      const source=item&&Number.isInteger(item.source)?state.originals[item.source]:null;
      el.disabled=locked||!source?.pageCount;
      return;
    }
    el.disabled=locked;
  });
  if($('#upload-unlink-paper'))$('#upload-unlink-paper').disabled=locked;
  if($('#upload-repeat-apply'))$('#upload-repeat-apply').disabled=locked;
  if($('#upload-repeat-dismiss'))$('#upload-repeat-dismiss').disabled=locked;
  if(typeof renderLinkedPaperBanner==='function')renderLinkedPaperBanner();
  $('#upload-form').classList?.toggle('upload-locked',locked);
  $('#submit-upload').disabled=state.uploading||!!state.submission?.checking;
  $('#submit-upload').textContent=state.submission?'同一提交重试 →':'提交批改 →';
  updateUploadSummary();
  $('#upload-cancel').hidden=!state.uploading;$('#upload-cancel').disabled=false;
  $('#upload-check').hidden=!state.submission||state.uploading;$('#upload-check').disabled=!!state.submission?.checking;
  $('#upload-release').hidden=!state.submission||state.uploading;$('#upload-release').disabled=!!state.submission?.checking;
  $('#upload-lock-notice').hidden=!state.submission;
  $('#upload-lock-notice').textContent=state.submission?'本次提交内容已固定。中断后服务器仍可能受理，请核对结果或使用同一提交重试，避免重复批改。':'';
}
function showUploadProgress(message,percent) {
  $('#upload-progress').hidden=false;$('#upload-progress').textContent=message;
  const meter=$('#upload-meter');meter.hidden=percent===undefined;
  if(percent==null)meter.removeAttribute('value');else meter.value=Math.max(0,Math.min(100,percent));
}
function uploadWithProgress(form) {
  return new Promise((resolve,reject)=> {
    const xhr = new XMLHttpRequest(); xhr.open("POST","/api/jobs"); xhr.setRequestHeader("X-CSRF-Token",state.csrf); if(state.user)xhr.setRequestHeader("X-User-ID",state.user.user_id);
    const ctx=requestContext(),active=()=>state.uploadXHR===xhr;state.uploadXHR=xhr;
    let finished=false,waitTimer,idleTimer;
    const finish=(error,value)=>{if(finished)return;finished=true;clearTimeout(waitTimer);clearTimeout(idleTimer);if(active())state.uploadXHR=null;error?reject(error):resolve(value);};
    const idle=()=>{clearTimeout(idleTimer);idleTimer=setTimeout(()=>{if(active())showUploadProgress('两分钟没有新的上传进度，可中断等待；原文件和提交键会保留。');},120000);};
    xhr.timeout=1200000;idle();
    xhr.upload.onprogress = event => {if(!active())return;idle();const percent=event.lengthComputable&&event.total>0?Math.round(event.loaded/event.total*100):null;showUploadProgress(`上传照片${percent===null?'':` ${percent}%`} · 请暂时保持页面打开`,percent);};
    xhr.upload.onload=()=>{clearTimeout(idleTimer);if(active())showUploadProgress('照片已传输，正在准备图片；受理后将在后台批改。',null);waitTimer=setTimeout(()=>{if(active())xhr.abort();},300000);};
    xhr.onload = () => {
      let value;try{value=JSON.parse(xhr.responseText);}catch{finish(new Error('响应无法确认，请先核对是否已受理'));return;}
      if(xhr.status>=200&&xhr.status<300&&typeof value.id==='string'){finish(null,value);return;}
      if(xhr.status===401)expireSession(ctx);
      const error=new Error(typeof value.detail==='string'?value.detail:'提交结果无法确认，请核对受理状态');error.status=xhr.status;finish(error);
    };
    xhr.onerror=()=>finish(new Error('网络中断，提交结果未确认。照片与原提交键已保留。'));
    xhr.onabort=()=>finish(new Error('已中断等待，服务器仍可能受理。请核对结果或使用同一提交重试。'));
    xhr.ontimeout=()=>finish(new Error('上传等待超时，提交结果未确认。请先核对受理状态。'));
    xhr.send(form);
  });
}
async function completeUpload(job,submission,ctx) {
  if(!contextCurrent(ctx,false)||state.submission!==submission)return;
  const previousPaper=state.linkedPaper;
  [...state.files,...state.originals].forEach(discardPhoto);state.files=[];state.originals=[];
  state.submission=null;state.submitKey='';state.uploading=false;
  renderPhotos();renderOriginals();$('#reference').value='';clearLinkedPaper(false);
  state.lastLinkedPaper=previousPaper||null;
  updateUploadState();
  $('#upload-progress').hidden=true;$('#upload-meter').hidden=true;toast('上传已受理，批改在后台继续');location.hash=`#review/${job.id}`;
}
function renderLinkedPaperBanner() {
  const banner=$('#upload-linked-paper');
  if(!banner)return;
  const linked=state.linkedPaper;
  banner.hidden=!linked;
  if(linked){
    const readyCount=(linked.questions||[]).filter(q=>q.state==='ready').length;
    $('#upload-linked-paper-text').textContent=`已关联试卷《${linked.title}》${readyCount?`（已带入 ${readyCount} 题参考答案与思路）`:''}`;
  }
  const select=$('#upload-paper-select');
  if(select)select.value=linked?.id||'';
  const repeatBanner=$('#upload-repeat-paper');
  if(repeatBanner){
    const showRepeat=Boolean(!linked&&state.lastLinkedPaper&&!uploadLocked());
    repeatBanner.hidden=!showRepeat;
    if(showRepeat&&$('#upload-repeat-paper-text')){
      $('#upload-repeat-paper-text').textContent=`上次使用试卷《${state.lastLinkedPaper.title}》`;
    }
  }
}
function clearLinkedPaper(clearReference=true) {
  if(clearReference&&state.linkedPaper){
    const ref=$('#reference');
    if(ref&&ref.value.startsWith('【关联试卷】'))ref.value='';
  }
  state.linkedPaper=null;
  state.submitKey='';
  renderLinkedPaperBanner();
}
function applyLinkedPaper(paperDoc,navigate=false) {
  if(!paperDoc)return;
  if(uploadLocked()){
    toast('当前导入页有待确认的提交，请先处理后再关联试卷');
    if(navigate)location.hash='#upload';
    return;
  }
  const text=typeof AutoGradeStudyBridge!=='undefined'?AutoGradeStudyBridge.formatPaperReferenceText(paperDoc):'';
  if(!text){toast('该试卷暂无可用的已解析答案');return;}
  state.linkedPaper={id:paperDoc.id,title:paperDoc.title||'空白试卷',grade:paperDoc.grade||'',questions:paperDoc.questions||[]};
  state.lastLinkedPaper=null;
  const ref=$('#reference');
  if(ref)ref.value=text;
  state.submitKey='';
  renderLinkedPaperBanner();
  const details=$('.upload-advanced');
  if(details)details.open=true;
  if(navigate){
    location.hash='#upload';
    toast(`已带入《${state.linkedPaper.title}》的参考答案，选学生并拍作业即可批改`);
  }else{
    toast(`已导入《${state.linkedPaper.title}》的参考答案`);
  }
}
async function loadUploadPapers() {
  const wrap=$('#upload-paper-select-wrap'),select=$('#upload-paper-select');
  if(!wrap||!select||!state.csrf)return;
  const ctx=requestContext(),serial=++state.uploadPapersRequest;
  try {
    const list=await api('/api/papers',{context:ctx});
    if(!contextCurrent(ctx,false)||serial!==state.uploadPapersRequest||!Array.isArray(list))return;
    const ready=list.filter(item=>item&&item.status==='ready');
    wrap.hidden=!ready.length&&!state.linkedPaper;
    const options=['<option value="">不关联试卷</option>'];
    for(const item of ready){
      options.push(`<option value="${escapeHTML(item.id)}">${escapeHTML(item.title)}${item.grade?` · ${escapeHTML(item.grade)}`:''}（${item.pages||1}页）</option>`);
    }
    if(state.linkedPaper&&!ready.some(item=>item.id===state.linkedPaper.id)){
      options.push(`<option value="${escapeHTML(state.linkedPaper.id)}">${escapeHTML(state.linkedPaper.title)}</option>`);
    }
    select.innerHTML=options.join('');
    select.value=state.linkedPaper?.id||'';
  } catch {
    wrap.hidden=!state.linkedPaper;
  }
}
async function checkSubmission() {
  const submission=state.submission;if(!submission||submission.checking||state.uploading)return;
  const ctx=requestContext();submission.checking=true;updateUploadState();
  try {
    const job=await api(`/api/submissions/${encodeURIComponent(submission.key)}`,{context:ctx});
    if(!contextCurrent(ctx,false)||state.submission!==submission)return;
    if(job.id)await completeUpload(job,submission,ctx);
    else {showUploadProgress('目前尚未登记，旧请求仍可能处理中。请稍后核对，或点击“同一提交重试”；不会另建一份作业。');}
  }catch(error){toast(error.message);}finally{submission.checking=false;updateUploadState();}
}
async function releaseSubmission() {
  const submission=state.submission;if(!submission||state.uploading||submission.checking)return;
  const ctx=requestContext();submission.checking=true;updateUploadState();
  try {
    const job=await api(`/api/submissions/${encodeURIComponent(submission.key)}`,{context:ctx});
    if(!contextCurrent(ctx,false)||state.submission!==submission)return;
    if(job.id){await completeUpload(job,submission,ctx);return;}
    if(!(await (typeof askConfirm==='function'?askConfirm('旧请求仍可能在服务器受理并产生费用。放弃重试后再次提交会使用新提交键，可能重复批改和收费。确认放弃这次重试并重新编辑？',{title:'放弃重试并编辑',okLabel:'放弃重试'}):confirm('旧请求仍可能在服务器受理并产生费用。放弃重试后再次提交会使用新提交键，可能重复批改和收费。确认放弃这次重试并重新编辑？'))))return;
    state.submission=null;state.submitKey='';showUploadProgress('照片已保留，可重新编辑。旧请求仍可能受理，请留意待办中的作业。');
  }catch(error){toast(error.message);}finally{submission.checking=false;updateUploadState();}
}

function reviewTextField(field,label,value,rows=2) {
  let input=`<label>${escapeHTML(label)}</label><textarea data-field="${field}" aria-label="${escapeHTML(label)}" rows="${rows}">${escapeHTML(value)}</textarea>`;
  if(['question','student_answer','expected_answer'].includes(field))input=`<div class="math-input">${input}<div class="math-symbols" role="group" aria-label="数学符号">${['÷','×','+','−','=','>','<','(',')','/'].map(symbol=>`<button type="button" data-math-symbol="${escapeHTML(symbol)}" aria-label="插入 ${escapeHTML(symbol)}">${escapeHTML(symbol)}</button>`).join('')}</div></div>`;
  if(typeof AutoGradeMath!=='undefined'&&AutoGradeMath.toLatex(value)!==null&&input.includes('class="math-input"'))return input;
  const formatted=AutoGradeText.needsPreview(value)||AutoGradeText.formulaParts(value).length>0;
  const preview=`<div class="math-preview" data-preview-field="${field}" role="region" aria-label="${escapeHTML(label)}预览" ${formatted?'':'hidden'}>${formatted?AutoGradeText.mixedHTML(value,true):''}</div>`;
  return formatted?`<div class="math-mixed-input"><label>${escapeHTML(label)}</label>${preview}<details class="math-source"><summary>编辑文字 <span class="fine">· 点击公式可直接修改</span></summary>${input.replace(`<label>${escapeHTML(label)}</label>`,'')}</details></div>`:preview+input;
}
function insertMathSymbol(button) {
  const input=button.closest('.math-input')?.querySelector('textarea');
  if(!input||button.matches(':disabled')||input.matches(':disabled'))return;
  input.setRangeText(button.dataset.mathSymbol,input.selectionStart,input.selectionEnd,'end');
  input.focus({preventScroll:true});
  input.dispatchEvent(new Event('input',{bubbles:true}));
}
function updateTextPreview(input) {
  const card=input.closest('[data-question]');
  if(input.dataset.field==='student_answer'){
    const glance=card?.querySelector('.question-answer-glance');
    if(glance){
      const answer=(input.value||'未识别').replace(/\s+/g,' ');
      const visible=glance.querySelector('.question-answer-math');
      if(visible)visible.innerHTML=AutoGradeText.mixedHTML(input.value||'未识别');
      glance.title='学生作答：'+answer;
    }
  }
  if(input.dataset.field==='question'){
    const glance=card?.querySelector('.question-glance');
    if(glance){
      glance.innerHTML=AutoGradeText.mixedHTML(input.value||'原题待补充');
      glance.title=input.value||'';
    }
  }
  const reading=card?.querySelector(`[data-reading-field="${input.dataset.field}"]`);
  if(reading)reading.innerHTML=input.dataset.field==='status'?badge(input.value):AutoGradeText.mixedHTML(input.value||'未填写');
  if(input.dataset.field==='explanation'){
    const summaryPreview=card?.querySelector('.reason-summary-preview');
    if(summaryPreview)summaryPreview.innerHTML=AutoGradeText.mixedHTML((input.value||'').replace(/\s+/g,' ').trim()||'未填写');
  }
  const preview=input.closest('[data-question]')?.querySelector(`[data-preview-field="${input.dataset.field}"]`);
  if(!preview)return;
  if(preview.querySelector?.('math-field'))return;
  preview.hidden=!AutoGradeText.needsPreview(input.value)&&AutoGradeText.formulaParts(input.value).length===0;
  preview.innerHTML=preview.hidden?'':AutoGradeText.mixedHTML(input.value,Boolean(preview.closest?.('.math-mixed-input')));
}
function questionReadingHTML(q,compact=false) {
  const field=(name,label)=>`<div><dt>${label}</dt><dd data-reading-field="${name}">${AutoGradeText.mixedHTML(q[name]||'未填写')}</dd></div>`;
  const reasonPreview=(q.explanation||'').replace(/\s+/g,' ').trim();
  const reasonLead=q.status==='correct'?'判题依据':q.status==='uncertain'?'待核原因':'错因 / 依据';
  const reasonSummary=reasonPreview
    ? `<span class="reason-summary-label">${reasonLead}</span><span class="reason-summary-preview">${AutoGradeText.mixedHTML(reasonPreview)}</span>${q.knowledge_point?`<span class="reason-summary-kp">${escapeHTML(q.knowledge_point)}</span>`:''}`
    : `<span class="reason-summary-label">查看完整判题依据${q.knowledge_point?'与知识点':''}</span>`;
  if(compact)return `<dl class="question-reading question-reading-compact">${field('question','原题')}<div class="answer-grid">${field('student_answer','学生作答')}${field('expected_answer','参考答案')}</div></dl><details class="question-reason"><summary>${reasonSummary}</summary><dl class="question-reading">${field('explanation','判题依据与订正提示')}${q.knowledge_point?field('knowledge_point','知识点'):''}</dl><div class="question-reason-actions"><span class="copy-wrap"><button type="button" class="text-button" data-copy-question>复制本题讲解</button><span class="copy-tip" role="status"></span></span></div></details>`;
  return `<dl class="question-reading">${field('question','原题')}<div class="answer-grid">${field('student_answer','孩子作答')}${field('expected_answer','参考答案')}</div><div><dt>判定</dt><dd data-reading-field="status">${badge(q.status)}</dd></div>${field('explanation','依据与订正提示')}${q.knowledge_point?field('knowledge_point','知识点'):''}</dl>`;
}
function stepReviewHTML(q,i,inImage=false) {
  const report=q.step_review,issues=report?.issues||[];
  const pending=issues.filter(issue=>issue.state==='pending').length;
  const inspect=`<button type="button" class="text-button" data-action="review-steps" data-question-index="${i}">${report?'重查步骤':'AI 检查步骤'}（1次 API）</button>`;
  if(!inImage)return `<div class="step-review-brief"><div class="step-review-heading"><strong>步骤核对${pending?` · ${pending}处待确认`:''}</strong>${inspect}</div>${report?.summary?`<p class="fine">${escapeHTML(report.summary)}</p>`:''}</div>`;
  if(!issues.length)return `<div class="step-review-heading step-review-empty"><span class="fine">${escapeHTML(report?.summary||'暂无 AI 步骤批注')}</span>${inspect}</div>`;
  return `<div class="step-review-heading"><strong>${pending?`${pending}处 AI 批注待确认`:'步骤批注'}</strong>${inspect}</div>${report?.summary?`<p class="fine">${escapeHTML(report.summary)}</p>`:''}${issues.map((issue,n)=>`<div class="step-issue ${issue.state}"><p>${escapeHTML(issue.text)}</p>${!issue.bbox&&issue.state!=='dismissed'?'<p class="fine">位置未确认，可用红笔补画。</p>':''}<div class="step-issue-actions">${issue.state==='pending'?`<button type="button" class="text-button" data-action="step-state" data-question-index="${i}" data-issue-index="${n}" data-ink-state="accepted">采用</button><button type="button" class="text-button" data-action="step-state" data-question-index="${i}" data-issue-index="${n}" data-ink-state="dismissed">忽略</button>`:`<span class="fine">${issue.state==='accepted'?'已采用':'已忽略'}</span><button type="button" class="text-button" data-action="step-state" data-question-index="${i}" data-issue-index="${n}" data-ink-state="pending">${issue.state==='accepted'?'撤销':'恢复'}</button>`}</div></div>`).join('')}`;
}
function questionHTML(q,i,deferSummary=false) {
  const materialId=state.job.photos.find(p=>p.page===q.page)?.material_id;
  const originalTool=materialId?`<button type="button" class="text-button" data-original-id="${escapeHTML(materialId)}">对照空白原题</button><span class="fine">${({matched:'原题匹配',unmatched:'原题不匹配',uncertain:'原题待核对',not_provided:'原题未确认'})[q.source_match]||'原题未确认'}</span>`:'';
  const photo=state.job.photos.find(p=>p.page===q.page),box=AutoGradeInlineImage.validBox(q.bbox);
  let crop='';
  if(photo&&box&&(needsQuestionReview(q)||['incorrect','blank'].includes(q.status))){
    const x=Math.max(0,box.x-box.width*.05),y=Math.max(0,box.y-box.height*.05);
    const width=Math.min(1,box.x+box.width*1.05)-x,height=Math.min(1,box.y+box.height*1.05)-y;
    crop=`<button type="button" class="question-crop" data-image-question="${i}" data-crop-width="${width}" data-crop-height="${height}" aria-label="放大本题原图（位置需核对）"><img data-src="/images/${encodeURIComponent(photo.id)}" loading="lazy" decoding="async" alt="本题关联区域，点击查看整页" style="width:${100/width}%;left:${-100*x/width}%;top:${-100*y/height}%"></button>`;
  }
  const quickPhoto=!!photo&&!crop&&(!q.reviewed||needsQuestionReview(q))&&(['incorrect','blank','uncertain'].includes(q.status)||q.judgment_pending);
  const photoButton=`<button type="button" class="button secondary question-photo-shortcut" data-image-question="${i}">查看本页照片核对</button>`;
  const questionText=q.question||'原题待补充',answerText=q.student_answer||'未识别';
  const verdicts=[['correct','判对'],['incorrect','判错'],['blank','未作答'],['uncertain','保留无法判定']];
  const uncertainPending=q.status==='uncertain'&&!q.reviewed;
  const decisionLabel=(q.reviewed?'再次确认':'确认')+(labels[q.status]||'判定')+(q.reviewed?'':' · 下一题');
  return `<details class="question-card" data-question="${i}"${deferSummary?' data-summary-pending':''} ${needsQuestionReview(q)?'open':''}><summary><span class="question-summary-main"><strong>${escapeHTML(q.number)}</strong><span class="question-glance" title="${escapeHTML(q.question)}">${deferSummary?escapeHTML(questionText):AutoGradeText.mixedHTML(questionText)}</span><span class="question-answer-glance" title="学生作答：${escapeHTML(q.student_answer||'未识别')}"><span class="question-answer-label">学生作答：</span><span class="question-answer-math">${deferSummary?escapeHTML(answerText):AutoGradeText.mixedHTML(answerText)}</span></span></span><span class="fine">第${q.page}页</span>${badge(q.status)}<span class="question-review-status" data-question-review></span></summary>
  <div class="question-body">${crop}${quickPhoto?photoButton:'' }<div data-question-reading>${needsQuestionReview(q)?questionReadingHTML(q,true):''}</div>
  <div class="quick-verdict" role="group" aria-label="核对并确认这道题">
     <div class="verdict-uncertain-pair" ${uncertainPending?'':'hidden'}>
       <button type="button" class="button primary verdict-correct" data-action="confirm-question" data-confirm-question="${i}" data-verdict="correct">判对</button>
       <button type="button" class="button secondary verdict-incorrect" data-action="confirm-question" data-confirm-question="${i}" data-verdict="incorrect">判错</button>
     </div>
     <button type="button" class="button primary verdict-primary" data-action="confirm-question" data-confirm-question="${i}" data-verdict="${q.status}" ${uncertainPending?'hidden':''}>${decisionLabel}</button>
     <details class="verdict-choice"><summary class="button secondary">${uncertainPending?'其他':'改判'}</summary><div class="verdict-options" role="group" aria-label="更改题目判定">${verdicts.map(([value,label])=>`<button type="button" class="button secondary verdict-${value}" data-action="confirm-question" data-confirm-question="${i}" data-verdict="${value}" ${(uncertainPending?['correct','incorrect'].includes(value):value===q.status)?'hidden':''}>${label}</button>`).join('')}</div></details>
   </div>
  <div class="question-correction-tools"><details class="question-editor"><summary class="button secondary" data-edit-question="${i}">更正文字</summary></details><button type="button" class="button secondary" data-redpen-question="${i}">看图 / 红笔</button></div>
  <button type="button" class="button secondary question-rejudge-btn" data-action="judge-text" data-question-index="${i}" ${q.judgment_pending?'':'hidden'}>重新判题（1次 API）</button><p class="fine judgment-hint" data-judgment-hint ${q.judgment_pending?'':'hidden'}>文字已改，可重新判题或直接选择上方判定。</p>
  <details class="question-advanced"><summary>更多工具</summary>
     <details class="math-diagram" data-diagram-question="${escapeHTML(q.id)}"><summary>AI 图解</summary><div data-diagram-content></div></details>
     <div data-step-review="${i}">${stepReviewHTML(q,i)}</div><div data-related-notes></div>
     <div class="question-tools question-image-tools"><button class="text-button" type="button" data-crop-question="${i}">框选重识别（1次 API）</button>${originalTool}<button class="text-button error-text question-delete-btn" type="button" data-delete-question="${i}">删除本题</button></div>
   </details></div></details>`;
}
function mountQuestionCrop(card) {
  const crop=card.querySelector('.question-crop'),image=crop?.querySelector('img[data-src]');
  if(!image)return;
  const size=()=>crop.style.aspectRatio=(image.naturalWidth*Number(crop.dataset.cropWidth))/(image.naturalHeight*Number(crop.dataset.cropHeight));
  image.addEventListener('load',size,{once:true});
  image.addEventListener('error',()=>{crop.hidden=true;},{once:true});
  image.src=image.dataset.src;delete image.dataset.src;
  if(image.complete&&image.naturalWidth)size();
}
function renderQuestionEditor(card) {
  const editor=card.querySelector('.question-editor');
  if(editor.querySelector('[data-field]'))return;
  const q=state.job.result.questions[Number(card.dataset.question)];
  const options=["correct","incorrect","blank","uncertain"].map(s=>`<option value="${s}" ${q.status===s?'selected':''}>${labels[s]}</option>`).join("");
  editor.insertAdjacentHTML('beforeend',`${reviewTextField("question","识别到的原题（可修改）",q.question)}${reviewTextField("student_answer","孩子的实际作答",q.student_answer)}<details class="question-extra-fields"><summary>更多：参考答案与判题依据</summary>${reviewTextField("expected_answer","参考答案",q.expected_answer)}<label>判题结果（可手动更正）</label><select data-field="status">${options}</select>${reviewTextField("explanation","依据与订正提示",q.explanation)}<label>知识点</label><input data-field="knowledge_point" value="${escapeHTML(q.knowledge_point)}" maxlength="100"></details>`);
  editor.querySelectorAll('[data-field]').forEach(input=>{
    input.id=`q-${card.dataset.question}-${input.dataset.field}`;
    if(input.previousElementSibling?.tagName==='LABEL')input.previousElementSibling.htmlFor=input.id;
  });
  updateReviewActions();
}
async function editQuestionText(index) {
  if(state.actionPending)return;
  const ctx=requestContext(),card=$(`[data-question="${index}"]`),editor=card.querySelector('.question-editor');
  if(editor.open){editor.open=false;return;}
  card.open=true;editor.open=true;renderQuestionEditor(card);
  const source=editor.querySelector('[data-field="student_answer"]'),details=source.closest('.math-source');
  if(details)details.open=true;
  const active=document.activeElement;
  await AutoGradeMath.mount(card);
  if(!contextCurrent(ctx)||!card.isConnected||!card.open||!editor.open||state.actionPending||busyStates.has(state.job.status)||document.activeElement!==active)return;
  const field=source.closest('.math-input')?.querySelector('math-field');
  (field&&!field.hidden?field:source).focus();
}

const tokens = n => Number(n).toLocaleString('zh-CN');
function costText(calls) {
  if(!calls.length)return '暂无调用';
  const priced=calls.filter(c=>c.pricing), currencies=new Set(priced.map(c=>c.pricing.currency));
  if(!priced.length)return '费用未估算';
  if(currencies.size!==1)return '币种不同，见调用明细';
  const low=priced.reduce((s,c)=>s+c.pricing.min,0),high=priced.reduce((s,c)=>s+c.pricing.max,0);
  const unit=[...currencies][0]==='CNY'?'¥':`${[...currencies][0]} `;
  const amount=value=>value>0&&value<.01?`低于${unit}0.01`:`${unit}${value.toFixed(2)}`;
  const from=amount(low),to=amount(high);
  return `估算 ${from}${from!==to?'–'+to:''}${priced.length<calls.length?'（部分调用）':''}`;
}
function usageText(calls) {
  const known=calls.filter(c=>!c.usage || (Number.isInteger(c.usage.prompt_tokens)&&Number.isInteger(c.usage.completion_tokens)));
  if(calls.length&&!known.length)return `${calls.length}次 · 接口未返回 Token 用量`;
  const input=known.reduce((s,c)=>s+c.input_tokens,0),output=known.reduce((s,c)=>s+c.output_tokens,0);
  return `${calls.length}次 · 输入 ${tokens(input)} / 输出 ${tokens(output)} Token${known.length<calls.length?'（部分请求用量缺失）':''}`;
}
function usageHTML(job) {
  const shared=job.calls.filter(c=>!c.photo_id);
  const unknown=job.calls.some(c=>c.usage&&(!Number.isInteger(c.usage.prompt_tokens)||!Number.isInteger(c.usage.completion_tokens)));
  return `<details class="metrics usage-panel"><summary>API 用量与费用 <span class="fine">${tokens(job.calls.reduce((s,c)=>s+c.input_tokens+c.output_tokens,0))} 已记录 Token${unknown?' · 部分用量未知':''} · ${escapeHTML(costText(job.calls))}</span></summary><p>${escapeHTML(costText(job.calls))}</p><div class="usage-pages">${job.photos.map(p=>{const calls=job.calls.filter(c=>c.photo_id===p.id);return `<div><strong>第${p.page}页</strong><p>${usageText(calls)}</p><p>${escapeHTML(costText(calls))}</p></div>`;}).join('')}${shared.length?`<div><strong>整份作业 / 家长回复</strong><p>${usageText(shared)}</p><p>${escapeHTML(costText(shared))}</p></div>`:''}</div><details><summary>每次调用明细</summary>${job.calls.map(c=>{const u=c.usage;return `<p>${c.page?'第'+c.page+'页':'整份作业'} · ${escapeHTML(({grading:'整页识别',crop:'局部重识别',location:'重新定位',text_judgment:'按文字判题',step_review:'步骤检查',math_diagram:'AI 图解',feedback:'家长回复'})[c.kind]||c.kind)} · ${escapeHTML(c.model)} · ${c.seconds}秒${c.reference_count?` · 含${c.reference_count}张原题对照`:""}<br>${usageText([c])}${u&&Number.isInteger(u.prompt_cache_hit_tokens)?` · 缓存命中 ${tokens(u.prompt_cache_hit_tokens)} / 未命中 ${tokens(c.input_tokens-u.prompt_cache_hit_tokens)}`:''}${u?.completion_tokens_details?.reasoning_tokens!==undefined?` · 思考 ${tokens(u.completion_tokens_details.reasoning_tokens)}（已含在输出中）`:''}<br>${escapeHTML(costText([c]))}${c.pricing?`<br>${escapeHTML(c.pricing.note)}`:''}${!u?' · 旧记录未保存缓存明细':''}</p>`;}).join('')||'<p>暂无模型调用记录。</p>'}</details><p class="fine">图片识别用量包含作业图、指定原题页、提示及输出；按文字判题只发送文字，用量归入该题所在页。重识别累加。家长回复单列。旧的多图请求无法精确拆到每页。超时或中断可能产生未记录费用；实际扣款以模型服务商账单为准。</p></details>`;
}
function updateReviewActions() {
  const job=state.job;if(!job)return;
  const busy=busyStates.has(job.status),locked=busy||state.actionPending;
  $$('#review-view [data-action], #image-step-review [data-action], #review-view [data-math-symbol], #review-view input, #review-view textarea, #review-view select').forEach(el=>el.disabled=locked);
  $$('#review-view [data-edit-question]').forEach(el=>el.setAttribute('aria-disabled',String(state.actionPending)));
  $$('#review-view [data-crop-question]').forEach(el=>el.disabled=locked);
  $$('#review-view math-field').forEach(el=>el.readOnly=locked);
  $$('#review-view .math-text-toggle').forEach(el=>el.disabled=locked);
  $$('#review-view [data-math-start]').forEach(el=>el.disabled=locked);
  AutoGradeDiagrams.sync();
  const bar=$('.review-actions');if(!bar)return;
  const dirty=state.dirty||state.feedbackDirty,stale=job.feedback_revision!==job.revision;
  const staleNotice=$('.feedback-stale');if(staleNotice)staleNotice.hidden=!stale||!job.feedback;
  const scoped=job.result?.questions.every(q=>q.id);
  const manual=scoped?job.result.questions.filter(needsQuestionReview).length:0;
  const notesReady=!job.result?.notes_pending||(!scoped&&$('#notes-checked')?.checked);
  const reviewed=(scoped?job.result.questions.every(q=>q.reviewed):$('#reviewed')?.checked)&&notesReady,feedback=$('#feedback')?.value.trim();
  const archived=job.status==='confirmed'&&!dirty&&!stale;
  const canConfirm=reviewed&&feedback&&(state.feedbackDirty||(!state.dirty&&!stale));
  const inkSave=state.inkOnly&&state.dirty&&!state.feedbackDirty&&reviewed&&feedback&&!stale;
  const generateNext=scoped&&!inkSave&&!archived&&(!reviewed||!feedback||(stale||state.dirty)&&!state.feedbackDirty);
  let title,detail,phase='review';
  if(locked){title=state.actionPending?'正在保存或处理…':'正在处理作业';detail='请稍候，完成后可继续操作';phase='pending';}
  else if(manual){title=`${manual}题需人工处理`;detail='对照原图直接判定；识别有误时更正题干或作答';}
  else if(dirty){title='有未保存的修改';detail=inkSave?'保存批注即可，现有家长回复保留':state.feedbackDirty?'保存修改会同时保存复核内容与回复':'生成回复时会一并保存修改';phase='unsaved';}
  else if(archived){title='已确认归档';detail='复制回复后，回微信粘贴发送';phase='archived';}
  else if(!reviewed&&scoped){title='可以生成回复';detail='其余题目采用当前判定，无需逐题确认';}
  else if(!notesReady){title='还有记录待核对';detail='核对疑问后，可直接确认并生成回复';}
  else if(!reviewed){title='请完成逐题复核';detail='核对原图与判定，勾选已完成复核';}
  else if(!feedback){title='复核已完成';detail='生成或填写家长回复，再确认归档';}
  else if(stale){title='家长回复需重新核对';detail='核对并保存回复后，可确认归档';phase='unsaved';}
  else{title='可以确认归档';detail='检查家长回复后，归档并复制发送';phase='ready';}
  if(generateNext&&!locked&&!manual)detail='生成回复调用1次 API，同时保存修改并采用其余判定';
  bar.dataset.phase=phase;
  $('#review-action-title').textContent=title;$('#save-indicator').textContent=detail;
  bar.querySelector('.review-status-mark').textContent=archived?'✓':locked?'…':'·';
  const save=bar.querySelector('[data-action="save-all"]'),confirm=bar.querySelector('[data-primary-review]')||bar.querySelector('[data-action="confirm"]'),copy=bar.querySelector('[data-action="copy"]');
  save.disabled=locked||!dirty;
  save.hidden=!!inkSave||!dirty;copy.hidden=!archived;confirm.hidden=archived;
  confirm.dataset.action=inkSave?'save-ink':manual?'focus-question':generateNext?'generate':'confirm';
  confirm.disabled=locked||archived||(!manual&&!inkSave&&!generateNext&&!canConfirm);confirm.textContent=archived?'已归档':inkSave?'保存批注':manual?'处理题目':generateNext?'生成回复':'确认归档';
  confirm.title=inkSave?'保存红笔批注，保留现有家长回复':manual?'定位下一道需要人工处理的题目':generateNext?'保存修改并采用其余判定，生成回复（1次 API）':'核对回复后确认归档';
  copy.disabled=locked||!archived||!feedback||stale;
  confirm.classList.toggle('primary',!archived);confirm.classList.toggle('secondary',archived);
  copy.classList.toggle('primary',archived);copy.classList.toggle('secondary',!archived);
  const nextPendingLink=$('#review-view [data-next-pending-review]');
  if(nextPendingLink){
    const nextJob=archived&&!locked?(state.jobs||[]).find(item=>item.id!==job.id&&item.status==='review'):null;
    if(nextJob){
      nextPendingLink.hidden=false;
      nextPendingLink.href=`#review/${encodeURIComponent(nextJob.id)}`;
      nextPendingLink.textContent=`下一份待复核（${nextJob.student_name}）→`;
    }else{
      nextPendingLink.hidden=true;
      nextPendingLink.removeAttribute('href');
      nextPendingLink.textContent='';
    }
  }
  const generate=$('#review-view [data-action="generate"]');
  if(generate){generate.disabled=locked||!!manual||(!scoped&&!reviewed);generate.textContent=job.feedback?'重新生成回复（1次 API）':'生成家长回复（1次 API）';}
  const saveReply=$('#review-view [data-action="save-feedback"]');
  if(saveReply)saveReply.disabled=locked||!reviewed;
  if($('#reviewed'))$('#reviewed').disabled=locked||!notesReady;
  $$('[data-confirm-question]').forEach(button=>button.disabled=locked||!button.dataset.verdict&&!!job.result.questions[Number(button.dataset.confirmQuestion)].reviewed);
  const remaining=$('#review-view [data-action="confirm-remaining"]');if(remaining)remaining.hidden=scoped&&job.result.questions.filter(q=>!q.reviewed).length<2;
  const notesButton=$('#review-view [data-action="confirm-notes"]');if(notesButton)notesButton.disabled=locked||notesReady;
  $$('#review-view [data-delete-question], #review-view [data-add-question]').forEach(el=>el.disabled=locked);
  $$('#review-view [data-mobile-stage], #review-view [data-mobile-step]').forEach(el=>el.disabled=locked);
  const mobileSave=$('#review-view .mobile-review-save');
  if(mobileSave){mobileSave.hidden=!state.dirty||mobileReviewStage==='feedback';mobileSave.disabled=locked;}
  if($('#image-dialog')?.open)updateInkTools();
}
function needsQuestionReview(q) {
  return !q.reviewed&&(q.status==='uncertain'||!!q.judgment_pending);
}
let inlinePhotoOpen=true, inlinePhotoZoom=1;
let mobileReviewStage='questions', mobileReviewStageInitializedJob=null;
function isMobileReview() { return window.matchMedia('(max-width:900px)').matches; }
function mobileReviewToolbarHTML() {
  return `<div class="mobile-review-toolbar" aria-label="手机端复核导航">
    <div class="mobile-review-phase"><strong data-mobile-phase-title>核对题目</strong><span data-mobile-progress class="fine"></span></div>
    <div class="mobile-review-switch"><button type="button" class="text-button" data-mobile-stage="questions">题目</button><button type="button" class="text-button" data-mobile-stage="feedback">家长回复</button></div>
    <div class="mobile-review-navigation"><button type="button" class="button secondary" data-mobile-step="-1" aria-label="上一题">‹</button><label class="visually-hidden" for="mobile-review-select">选择题目</label><select id="mobile-review-select" aria-label="选择题目"></select><button type="button" class="button secondary" data-mobile-step="1" aria-label="下一题">›</button></div>
    <button type="button" class="button secondary mobile-review-save" data-mobile-save hidden>保存当前修改</button>
    <button type="button" class="button primary mobile-review-continue" data-mobile-stage="feedback" hidden>核对完成，查看家长回复</button>
    </div>`;
}
function setMobileReviewStage(stage) {
  if (!['questions','feedback','notes'].includes(stage)) return;
  const job=state.job;
  if (stage==='feedback' && job?.result?.questions.some(needsQuestionReview)) {
    const index=job.result.questions.findIndex(needsQuestionReview);
    mobileReviewStage='questions';syncMobileReviewFlow();
    jumpToReviewQuestion(index);
    toast('请先核对无法判定的题目');return;
  }
  mobileReviewStage=stage;
  syncMobileReviewFlow();
  if (isMobileReview()) window.scrollTo({top:0,behavior:'instant'});
}
function syncMobileReviewFlow() {
  const view=$('#review-view'),job=state.job;
  if (!view||!job?.result||typeof view.querySelector!=='function'||!view.querySelector('.mobile-review-toolbar')) return;
  const questions=job.result.questions;
  const priority=AutoGradeNavigation.priorities(questions);
  let index=Number(view.dataset.reviewNavIndex);
  if (!Number.isInteger(index)||index>=questions.length||index<0)
    index=isMobileReview()?(priority.candidates[0]??0):0;
  view.dataset.reviewNavIndex=String(index);
  view.dataset.mobileStage=mobileReviewStage;
  view.querySelectorAll('[data-question]').forEach(card=>{
    const active=Number(card.dataset.question)===index;
    if(active){card.dataset.mobileActive='';if(isMobileReview()&&mobileReviewStage==='questions')card.open=true;}
    else delete card.dataset.mobileActive;
  });
  view.querySelectorAll('#question-attention,.review-question-group,.other-questions').forEach(group=>{
    const active=!!group.querySelector('[data-mobile-active]');
    if(active){
      group.dataset.mobileGroupActive='';
      if(group.tagName==='DETAILS'&&isMobileReview()) {
        group.open=true;renderQuestionSummaries(group);
      }
    } else delete group.dataset.mobileGroupActive;
  });
  const toolbar=view.querySelector('.mobile-review-toolbar');
  toolbar.querySelector('[data-mobile-phase-title]').textContent=mobileReviewStage==='questions'?'核对题目':mobileReviewStage==='notes'?'识别记录':'家长回复';
  const progress=[
    priority.urgent.length&&`${priority.urgent.length}题需处理`,
    priority.errors.length&&`${priority.errors.length}题建议核对`
  ].filter(Boolean).join(' · ')||'重点题已核对';
  toolbar.querySelector('[data-mobile-progress]').textContent=mobileReviewStage==='questions'?`第 ${index+1} / ${questions.length} 题 · ${progress}`:'';
  const selector=toolbar.querySelector('#mobile-review-select');
  if(selector.options.length!==questions.length){
    selector.innerHTML=questions.map((q,i)=>`<option value="${i}">${escapeHTML('第'+q.page+'页 · '+q.number+' · '+(labels[q.status]||q.status))}</option>`).join('');
  } else questions.forEach((q,i)=>selector.options[i].textContent='第'+q.page+'页 · '+q.number+' · '+(labels[q.status]||q.status));
  selector.value=String(index);
  const desktopSelector=view.querySelector('#review-jump-select');
  if(desktopSelector)desktopSelector.value=String(index);
  toolbar.querySelector('.mobile-review-navigation').hidden=mobileReviewStage!=='questions';
  const ready=toolbar.querySelector('.mobile-review-continue');
  ready.hidden=mobileReviewStage!=='questions'||priority.candidates.length>0;
  const mobileSave=toolbar.querySelector('.mobile-review-save');
  mobileSave.hidden=!state.dirty||mobileReviewStage==='feedback';
  toolbar.querySelectorAll('[data-mobile-stage]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.mobileStage===mobileReviewStage)));
  const nav=toolbar.querySelector('.mobile-review-switch');
  nav.hidden=mobileReviewStage==='notes';
  if(mobileReviewStage==='notes'){
    toolbar.querySelector('[data-mobile-phase-title]').textContent='识别记录 · 可选';
    nav.hidden=false;
  }
}
const inlineZoomLevels=[1,1.5,2];
function inlinePhotoSupported(){return window.matchMedia('(min-width:1160px)').matches;}
function applyInlineZoom(){
  const stage=$('#inline-photo-stage'),zoomText=$('#inline-photo-scale');
  if(!stage)return;
  stage.style.width=(inlinePhotoZoom*100)+'%';
  if(zoomText)zoomText.textContent=Math.round(inlinePhotoZoom*100)+'%';
  $$('#inline-photo-panel [data-inline-zoom]').forEach(button=>{
    const direction=Number(button.dataset.inlineZoom);
    button.disabled=(direction<0&&inlinePhotoZoom<=1)||(direction>0&&inlinePhotoZoom>=2);
  });
}
function centerInlineRegion(){
  if(!inlinePhotoOpen||!inlinePhotoSupported())return;
  const image=$('#inline-photo-image'),scroll=$('#inline-photo-scroll');
  const index=Number($('#review-view')?.dataset.reviewNavIndex??0);
  const question=state.job?.result?.questions[index];
  const box=AutoGradeInlineImage.validBox(question?.bbox);
  if(!image||!scroll||!box||!image.complete||!image.naturalWidth)return;
  const scrollX=Math.max(0,(box.x+box.width/2)*image.clientWidth-scroll.clientWidth/2);
  const scrollY=Math.max(0,(box.y+box.height/2)*image.clientHeight-scroll.clientHeight/2);
  scroll.scrollTo({left:scrollX,top:scrollY,behavior:'instant'});
}
function syncInlinePhoto(index,recenter=true){
  if(!inlinePhotoOpen||!inlinePhotoSupported()||!state.job?.result)return;
  const image=$('#inline-photo-image'),panel=$('#inline-photo-panel');
  const questions=state.job.result.questions;
  const question=questions[index];
  if(!image||!panel)return;
  const photoIndex=AutoGradeInlineImage.photoForQuestion(state.job.photos,question);
  const photo=state.job.photos[photoIndex];
  const error=$('#inline-photo-error');
  $('#inline-photo-title').textContent=AutoGradeInlineImage.pageLabel(photo||{page:question?.page},question);
  $('#inline-photo-panel [data-inline-enlarge]').disabled=!photo;
  if(!photo){
    image.hidden=true;image.removeAttribute('src');delete image.dataset.photoId;
    $('#inline-photo-regions').replaceChildren();
    error.textContent='未找到这道题对应的作业照片，请核对题目页码。';error.hidden=false;
    $('#inline-photo-hint').textContent='请核对题目页码，或从上方照片列表打开原图。';
    $$('#inline-photo-panel [data-inline-zoom]').forEach(button=>button.disabled=true);
    return;
  }
  error.textContent='图片暂无法显示，请打开大图检查。';
  const newPhoto=image.dataset.photoId!==photo.id;
  if(newPhoto){
    image.dataset.photoId=photo.id;
    inlinePhotoZoom=1;
    $('#inline-photo-error').hidden=true;
    image.hidden=false;
    image.src='/images/'+encodeURIComponent(photo.id);
  }
  $('#inline-photo-regions').innerHTML=AutoGradeInlineImage.regionsHTML(questions,photo.page,index,labels);
  const box=AutoGradeInlineImage.validBox(question.bbox);
  $('#inline-photo-hint').textContent=box
    ?'高亮框来自题目定位，仅供核对；点击其他题框即可跳转。'
    :'这道题没有可靠的定位框。可打开大图手动标记，未保存的答案不会受影响。';
  applyInlineZoom();
  if(!newPhoto&&recenter)requestAnimationFrame(centerInlineRegion);
}
function setInlinePhotoOpen(open){
  inlinePhotoOpen=!!open;
  const layout=$('#review-view .review-layout');
  if(!layout)return;
  layout.dataset.inlineOpen=String(inlinePhotoOpen);
  $$('#review-view [data-toggle-inline-photo]').forEach(button=>{
    button.setAttribute('aria-pressed',String(inlinePhotoOpen));
    if(button.classList.contains('inline-photo-toggle')){
      button.hidden=inlinePhotoOpen;
      button.textContent='显示原图对照';
    }
  });
  if(inlinePhotoOpen)syncInlinePhoto(Number($('#review-view').dataset.reviewNavIndex??0));
}

function renderQuestionSummaries(group) {
  group.querySelectorAll('[data-summary-pending]').forEach(card=>{
    const q=state.job.result.questions[Number(card.dataset.question)];
    card.querySelector('.question-glance').innerHTML=AutoGradeText.mixedHTML(q.question||'原题待补充');
    card.querySelector('.question-answer-math').innerHTML=AutoGradeText.mixedHTML(q.student_answer||'未识别');
    delete card.dataset.summaryPending;
  });
}
function jumpToReviewQuestion(index) {
  const questions=state.job?.result?.questions||[];
  if(!Number.isInteger(index)||index<0||index>=questions.length||state.route!==`#review/${state.job.id}`)return false;
  const card=$(`[data-question="${index}"]`);
  if(!card)return false;
  const group=card.closest('.review-question-group, .other-questions');
  if(group){
    group.open=true;
    renderQuestionSummaries(group);
  }
  card.open=true;
  $('#review-view').dataset.reviewNavIndex=String(index);
  if(isMobileReview()&&mobileReviewStage!=='questions')mobileReviewStage='questions';
  syncMobileReviewFlow();
  // 按当前吸顶工具栏实际高度预留空间，避免跳题后题号被遮住。
  const mobileToolbar=isMobileReview()?$('#review-view .mobile-review-toolbar'):null;
  if(card.style)card.style.scrollMarginTop=mobileToolbar?`${Math.ceil(mobileToolbar.getBoundingClientRect().height)+14}px`:'';
  card.scrollIntoView({block:'start'});
  card.querySelector('summary')?.focus({preventScroll:true});
  syncInlinePhoto(index);
  return true;
}
function updateReviewJump() {
  const nav=$('.review-jump');
  if(!nav||!state.job?.result)return;
  const questions=state.job.result.questions;
  const indices=AutoGradeNavigation.priorities(questions);
  const count=nav.querySelector('[data-review-jump-count]');
  if(count)count.textContent=`${indices.urgent.length} 道待处理 · ${indices.errors.length} 道错误或未作答待核对`;
  const next=nav.querySelector('[data-review-next-priority]');
  if(next){
    next.textContent=indices.urgent.length?'下一道待处理':indices.errors.length?'下一道错误或空白':'重点题已核对';
    next.disabled=state.actionPending||busyStates.has(state.job.status)||!indices.candidates.length;
  }
  const select=nav.querySelector('#review-jump-select');
  if(select){
    [...select.options].forEach((option,i)=>{
      if(questions[i])option.textContent=AutoGradeNavigation.optionLabel(questions[i],labels);
    });
  }
}
function groupProgressText(entries,routine=false) {
  const counts=AutoGradeReview.countStatus(entries);
  const retained=entries.filter(({q})=>q.status==='uncertain'&&q.reviewed).length;
  const corrections=`${counts.incorrect||0} 错误 · ${counts.blank||0} 未作答`;
  if(routine){
    const pending=entries.filter(({q})=>needsQuestionReview(q)).length;
    return `${counts.correct||0} 正确${counts.incorrect||counts.blank?` · ${corrections}`:''} · ${retained} 已保留无法判定${pending?` · ${pending} 题待处理`:''}`;
  }
  return `${corrections}${counts.correct?` · ${counts.correct} 正确`:''}${retained?` · ${retained} 已保留无法判定`:''} · ${entries.filter(({q})=>!q.reviewed).length} 题待核对`;
}
function questionListHTML(questions) {
  const {urgent, errors, routine} = AutoGradeReview.groupQuestions(questions);
  return `<div id="question-attention"><div class="review-group-title"><strong>优先核对</strong><span class="fine" data-pending-count>${urgent.length} 题需要人工判断</span></div><p class="fine">先处理无法判定、修改后待判题的题目；已核对题目保留原位，可随时改判。</p>${urgent.map(({q,i})=>questionHTML(q,i)).join('')}<div class="panel review-ready" data-review-ready ${urgent.length?'hidden':''}><strong>没有必须人工处理的题目</strong><p class="fine">可以继续检查 AI 标记的错误或未作答题。</p></div></div>${errors.length?`<details class="review-question-group review-corrections" open><summary>建议核对：错误与未作答 · 本轮 ${errors.length} 题 <span class="fine" data-group-progress>${groupProgressText(errors)}</span></summary><p class="fine">AI 判断仍可能有误，请对照原图检查，尤其注意计算过程和漏识别。</p>${errors.map(({q,i})=>questionHTML(q,i)).join('')}</details>`:''}${routine.length?`<details class="other-questions"><summary>查看其他 ${routine.length} 题 <span class="fine" data-group-progress>${groupProgressText(routine,true)}</span></summary>${routine.map(({q,i})=>questionHTML(q,i,true)).join('')}</details>`:''}`;
}
function noteEntries(result) {
  return ['observation','warning'].flatMap(kind=>(result[kind+'s']||[]).map(text=>({key:kind+':'+text,kind,text,link:result.note_links?.[kind+':'+text]||{scope:'unassigned',question_ids:[],checked:false}})));
}
function warningChoice(n,result) {
  if(Object.hasOwn(result.warning_states||{},n.text))return result.warning_states[n.text];
  return n.link.scope==='questions'&&n.link.question_ids.length&&n.link.question_ids.every(id=>result.questions.some(q=>q.id===id&&q.status!=='uncertain'))?'on_confirm':'pending';
}
function warningOptionsHTML(choice) {
  const options=[...(choice==='on_confirm'?[['on_confirm','题目核对后自动移除提醒']]:[]),['pending','保留这条提醒'],['resolved','已核实，无需提醒'],['needs_photo','请家长补图']];
  return options.map(([v,label])=>`<option value="${v}" ${choice===v?'selected':''}>${label}</option>`).join('');
}
function warningSelectHTML(n,result,id) {
  return `<label for="${id}">给家长的提醒</label><select id="${id}" data-warning-index="${id}" data-warning-text="${escapeHTML(n.text)}">${warningOptionsHTML(warningChoice(n,result))}</select>`;
}
function noteStatus(n,result) {
  return n.kind==='observation'?n.link.superseded?'旧观察，仅留档':n.link.checked?'用于回复':'待核对':({resolved:'已解决，不用于回复',needs_photo:'需要补图',on_confirm:'确认题目时解决',pending:n.link.checked?'保留疑问':'待核实'})[warningChoice(n,result)];
}
function noteEditorHTML(result) {
  return noteEntries(result).map((n,i)=>`<div class="review-note ${n.link.checked?'':'note-pending'}" id="review-note-${i}" data-note-key="${escapeHTML(n.key)}"><div class="note-heading"><strong>${n.kind==='observation'?'照片观察':'识别疑问'}</strong><span class="fine" data-note-status>${noteStatus(n,result)}</span></div><p>${AutoGradeText.textHTML(n.text)}</p>${n.kind==='warning'?warningSelectHTML(n,result,`note-warning-${i}`):`<label><input type="checkbox" data-note-use ${n.link.superseded?'':'checked'}> 用于家长回复（确认这条观察仍符合原图）</label>`}<details class="note-association" data-note-association><summary>调整关联范围（选填）</summary><label for="note-scope-${i}">这条记录关联到</label><select id="note-scope-${i}" data-note-scope>${[['unassigned','尚未关联，按整份记录核对'],['questions','指定题目（可多选）'],['all','整份作业']].map(([v,label])=>`<option value="${v}" ${n.link.scope===v?'selected':''}>${label}</option>`).join('')}</select><div class="note-question-links" ${n.link.scope==='questions'?'':'hidden'}></div></details></div>`).join('')||'<p class="fine">暂无额外记录。</p>';
}
function renderNoteQuestions(row) {
  const container=row.querySelector('.note-question-links');if(container.dataset.loaded)return;
  const link=state.job.result.note_links[row.dataset.noteKey];
  container.innerHTML=state.job.result.questions.map(q=>`<label><input type="checkbox" data-note-question="${escapeHTML(q.id)}" ${link.question_ids.includes(q.id)?'checked':''}>第${q.page}页 · ${escapeHTML(q.number)}</label>`).join('');
  container.dataset.loaded='true';
}
function relatedNotesHTML(q,result,entries) {
  const notes=entries.filter(n=>n.link.scope==='questions'&&n.link.question_ids.includes(q.id));
  const active=notes.filter(n=>!n.link.checked&&n.kind==='warning');
  const history=notes.filter(n=>!active.includes(n));
  return (active.length?`<details class="question-doubts"><summary>AI 识别提醒（${active.length}条）</summary><p class="fine">核对上方题目后，直接选择判对、判错或保留看不清。给家长的提醒可在补充记录中调整。</p>${active.map(n=>`<p>${AutoGradeText.textHTML(n.text)}</p>`).join('')}</details>`:'')+(history.length?`<details class="related-note-history"><summary>查看照片观察与已处理记录（${history.length}条）</summary>${history.map(n=>`<p><strong>${n.kind==='observation'?'照片观察':'识别提醒'} · ${noteStatus(n,result)}</strong><br>${AutoGradeText.textHTML(n.text)}<br><button type="button" class="text-button" data-edit-note="${escapeHTML(n.key)}">修改记录</button></p>`).join('')}</details>`:'');
}

function generalWarningsHTML(result,entries) {
  const notes=entries.filter(n=>n.kind==='warning'&&!n.link.checked&&n.link.scope!=='questions');
  return notes.length?`<details class="general-warning-list"><summary>其他识别疑问（${notes.length}条，可查看）</summary><p class="fine">可能漏题等疑问仍会保留，不要求逐条确认。</p>${notes.map((n,i)=>`<div class="related-note note-pending"><p>${AutoGradeText.textHTML(n.text)}</p>${warningSelectHTML(n,result,`general-warning-${i}`)}</div>`).join('')}</details>`:'';
}
function updateScopedReview() {
  const result=state.job.result;
  const entries=noteEntries(result),notesByKey=new Map(entries.map(n=>[n.key,n]));
  result.notes_pending=entries.some(n=>!n.link.checked);
  $$('[data-question]').forEach(card=>{
    const q=result.questions[Number(card.dataset.question)];
    card.querySelector('summary .badge').outerHTML=badge(q.status);
    const uncertainPending=q.status==='uncertain'&&!q.reviewed;
    const primary=card.querySelector('.verdict-primary');
    if(primary){
      primary.dataset.verdict=q.status;
      const decisionLabel=(q.reviewed?'再次确认':'确认')+(labels[q.status]||'判定')+(q.reviewed?'':' · 下一题');
      if(primary.textContent!==decisionLabel)primary.textContent=decisionLabel;
      primary.hidden=uncertainPending;
      primary.setAttribute('aria-pressed',String(q.reviewed&&q.status===primary.dataset.verdict));
    }
    const pair=card.querySelector('.verdict-uncertain-pair');
    if(pair)pair.hidden=!uncertainPending;
    const choiceSummary=card.querySelector('.verdict-choice > summary');
    if(choiceSummary)choiceSummary.textContent=uncertainPending?'其他':'改判';
    const status=card.querySelector('[data-question-review]');if(status)status.textContent=q.reviewed?(q.status==='uncertain'?'已保留无法判定':'已采用'):q.judgment_pending?'作答已改 · 请重新判题':q.status==='uncertain'?'需人工处理':'判定可用';
    const notes=card.querySelector('[data-related-notes]');
    if(notes){
      const html=relatedNotesHTML(q,result,entries);
      // Compare generated content, preserving native details state when it has not changed.
      if(notes.renderedHTML!==html){notes.innerHTML=html;notes.renderedHTML=html;}
    }
    card.querySelectorAll('.verdict-options [data-verdict]').forEach(button=>{
      button.setAttribute('aria-pressed',String(q.reviewed&&q.status===button.dataset.verdict));
      button.hidden=uncertainPending?['correct','incorrect'].includes(button.dataset.verdict):button.dataset.verdict===q.status;
    });
    card.querySelectorAll('.verdict-uncertain-pair [data-verdict]').forEach(button=>{
      button.setAttribute('aria-pressed',String(q.reviewed&&q.status===button.dataset.verdict));
    });
    const hint=card.querySelector('[data-judgment-hint]');if(hint)hint.hidden=!q.judgment_pending;
    const rejudge=card.querySelector('[data-action="judge-text"]');if(rejudge)rejudge.hidden=!q.judgment_pending;
  });
  $$('[data-note-key]').forEach(row=>{
    const n=notesByKey.get(row.dataset.noteKey);
    row.classList.toggle('note-pending',!n.link.checked);
    row.querySelector('[data-note-status]').textContent=noteStatus(n,result);
    if(n.kind==='observation')row.querySelector('[data-note-use]').checked=!n.link.superseded;
    else{
      const select=row.querySelector('[data-warning-index]'),choice=warningChoice(n,result);
      if(select.value!==choice||(select.options[0].value==='on_confirm')!==(choice==='on_confirm'))select.innerHTML=warningOptionsHTML(choice);
    }
  });
  $$('.review-corrections, .other-questions').forEach(group=>{
    const cards=[...group.querySelectorAll('[data-question]')];
    const groupEntries=cards.map(card=>({q:result.questions[Number(card.dataset.question)]}));
    group.querySelector('[data-group-progress]').textContent=groupProgressText(groupEntries,group.classList.contains('other-questions'));
  });
  const retained=entries.filter(n=>n.kind==='warning'&&['pending','needs_photo'].includes(warningChoice(n,result))).length;
  const pending=result.questions.filter(needsQuestionReview).length;
  const pendingCount=$('#question-attention [data-pending-count]');if(pendingCount)pendingCount.textContent=`${pending} 题需要人工判断`;
  const readyNote=$('#question-attention [data-review-ready]');if(readyNote)readyNote.hidden=!!pending;
  if($('#review-progress'))$('#review-progress').textContent=pending?`${pending}题需人工处理 · 其余题目无需逐题确认`:`异常题已处理，无需逐题确认${retained?` · ${retained}条疑问按所选方式保留`:''}`;
  const warnings=$('#general-warnings');
  if(warnings){
    const html=generalWarningsHTML(result,entries);
    if(warnings.renderedHTML!==html){warnings.innerHTML=html;warnings.renderedHTML=html;}
  }
  if($('#reviewed'))$('#reviewed').checked=result.questions.every(q=>q.reviewed)&&!result.notes_pending;
  syncMobileReviewFlow();
  updateReviewJump();
}
function markQuestionChanged(index,field,value) {
  const result=state.job.result,q=result.questions[index];
  const wasReviewed=q.reviewed,wasPending=q.judgment_pending;
  q.reviewed=false;
  if(value!==undefined)q[field]=value;
  if(['question','student_answer','expected_answer'].includes(field))q.step_review=null;
  if(['question','student_answer'].includes(field))q.judgment_pending=true;
  if(field==='status')q.judgment_pending=false;
  let notesChanged=false;
  if(['question','student_answer','status','source_match'].includes(field)){
    for(const n of noteEntries(result))if(n.link.scope!=='questions'||n.link.question_ids.includes(q.id)){
      if(n.kind==='observation'){
        if(!n.link.superseded||!n.link.checked){n.link.superseded=true;n.link.checked=true;notesChanged=true;}
      }else if(n.link.scope==='questions'){
        if(n.link.checked){n.link.checked=false;notesChanged=true;}
        if(Object.hasOwn(result.warning_states||{},n.text)&&result.warning_states[n.text]!=='needs_photo'){delete result.warning_states[n.text];notesChanged=true;}
      }
    }
  }
  if(notesChanged||wasReviewed!==q.reviewed||wasPending!==q.judgment_pending||['status','source_match'].includes(field))updateScopedReview();
  refreshInk(index);
}
function completedPagesHTML(job) {
  return `<section id="completed-pages" class="panel" ${job.photos.some(p=>p.recognized)?'':'hidden'}><h2 id="completed-page-count"></h2><p class="fine">可先查看已完成页；整份完成后再统一复核和修改。</p><div id="completed-page-list">${job.photos.map(p=>`<details class="completed-page" data-completed-page="${p.id}" ${p.recognized?'':'hidden'}><summary>第${p.page}页 · 查看已完成结果</summary><div data-page-content></div></details>`).join('')}</div></section>`;
}
function updateCompletedPages() {
  const job=state.job;if(!job||job.result)return;
  const completed=job.photos.filter(p=>p.recognized).length,section=$('#completed-pages');
  if(section)section.hidden=!completed;
  const count=$('#completed-page-count');if(count)count.textContent=`已完成 ${completed} / ${job.photos.length} 页（只读预览）`;
  for(const photo of job.photos){
    const preview=$(`[data-completed-page="${photo.id}"]`);if(preview)preview.hidden=!photo.recognized;
    const label=$(`[data-photo-state="${photo.id}"]`);if(label)label.textContent=`第${photo.page}页${photo.recognized?' · 已完成':''}`;
  }
  const meter=$('.processing-card progress');if(meter)meter.value=completed;
}
async function readCompletedPage(details) {
  if(!details.open||details.dataset.loaded||details.dataset.loading)return;
  const ctx=requestContext(),content=details.querySelector('[data-page-content]');
  details.dataset.loading='true';content.textContent='正在读取本页结果…';
  try {
    const page=await api(`/api/jobs/${ctx.jobId}/pages/${encodeURIComponent(details.dataset.completedPage)}`,{context:ctx});
    if(!contextCurrent(ctx)||!details.isConnected)return;
    content.innerHTML=page.result.questions.map(q=>`<details class="page-preview-question"><summary>${escapeHTML(q.number)} ${badge(q.status)}</summary>${questionReadingHTML(q)}</details>`).join('')+
      ['observations','warnings','image_notes'].map(kind=>(page.result[kind]||[]).length?`<details><summary>${({observations:'照片观察',warnings:'识别疑问',image_notes:'照片质量与定位说明'})[kind]}</summary>${page.result[kind].map(text=>`<p>${AutoGradeText.textHTML(text)}</p>`).join('')}</details>`:'').join('');
    details.dataset.loaded='true';
  }catch(error){if(contextCurrent(ctx)&&details.isConnected)content.innerHTML=`<p class="error-text">${escapeHTML(error.message)}</p><button type="button" class="button secondary" data-reload-page>重试读取</button>`;}
  finally{delete details.dataset.loading;}
}
function retryLabel(job) {
  const remaining=job.photos.filter(p=>!p.recognized).length;
  return remaining?`继续处理剩余 ${remaining} 页`:'重新汇总（无需再次识别）';
}
function processingHTML(job) {
  if(!['queued','processing'].includes(job.status))return '';
  const completed=job.photos.filter(p=>p.recognized).length;
  return `<section class="processing-card" aria-label="图片批改进度"><div class="spinner" aria-hidden="true"></div><div><h3 id="processing-title" role="status" aria-live="polite"></h3>${job.photos.length>1?`<progress max="${job.photos.length}" value="${completed}" aria-label="已完成批改的照片"></progress>`:''}<p id="processing-time" class="fine" aria-live="off"></p><p id="processing-detail" class="muted"></p><p id="processing-connection" class="notice" role="status" hidden></p></div></section>`;
}
function updateProcessingProgress() {
  const job=state.job,title=$('#processing-title');
  if(!title||!job||!['queued','processing'].includes(job.status)||state.route!==`#review/${job.id}`||document.hidden)return;
  const now=Date.now()/1000,progress=job.progress||{},page=progress.page;
  const pages=progress.pages||[],parallel=pages.length>1;
  const elapsed=Math.max(0,Math.floor(now-(progress.started_at||(job.status==='queued'?job.updated:job.created)||now)));
  const stageElapsed=Math.max(0,now-(progress.stage_started_at||now));
  const check=state.progressCheck;
  const disconnected=check?.jobId===job.id&&check.failed;
  const stages={preparing:'正在准备批改',locating:'正在定位题目区域',waiting_model:'等待模型处理名额',grading:'正在识别与批改',organizing:'正在整理批改结果',saving:'正在汇总与保存结果'};
  const current=job.status==='queued'?'照片已保存，等待开始批改':parallel?`正在并行批改 · 第 ${pages.map(p=>p.page).join('、')} / ${job.photos.length} 张`:`${stages[progress.stage]||'正在处理作业'}${page?` · 第 ${page} / ${job.photos.length} 张`:''}`;
  const slowPages=pages.filter(p=>p.stage==='grading'&&now-p.stage_started_at>=60);
  const values={
    '#processing-title':`${disconnected?'上次状态：':''}${current}`,
    '#processing-time':`${job.photos.length>1?`已完成 ${job.photos.filter(p=>p.recognized).length} / ${job.photos.length} 张 · `:''}已等待 ${elapsed<60?`${elapsed} 秒`:`${Math.floor(elapsed/60)} 分 ${elapsed%60} 秒`}`,
    '#processing-detail':!disconnected&&(slowPages.length||(!pages.length&&progress.stage==='grading'&&stageElapsed>=60))?`${slowPages.length?`第 ${slowPages.map(p=>p.page).join('、')} 张`:'本张'}处理时间较长，模型尚未返回结果。照片已保存，可以离开页面，稍后查看。`:'照片已保存，可以离开页面，稍后查看。',
    '#processing-connection':disconnected?'暂时无法获取最新状态，显示的是上次记录；连接恢复后会继续更新。':''
  };
  for(const [selector,text] of Object.entries(values)){const node=$(selector);if(node.textContent!==text)node.textContent=text;}
  $('#processing-connection').hidden=!disconnected;
}
function renderReview() {
  const job=state.job; if(!job) return;
  const view=$('#review-view');const sameJob=view.dataset.jobId===job.id;
  if(!sameJob||mobileReviewStageInitializedJob!==job.id){
    delete view.dataset.reviewNavIndex;
    mobileReviewStage=['confirmed','feedbacking','feedback_queued'].includes(job.status)?'feedback':'questions';
    mobileReviewStageInitializedJob=job.id;
  }
  const priorPhotoLibrary=sameJob?view.querySelector('.review-photo-library'):null;
  const photoLibraryOpen=priorPhotoLibrary?priorPhotoLibrary.open:window.matchMedia('(max-width:1159px)').matches;
  if(!sameJob)inlinePhotoZoom=1;
  view.dataset.jobId=job.id;
  const busy=busyStates.has(job.status);
  const questions=job.result?.questions||[];
  const reviewMenu=job.result?`<details class="review-question-utilities card-menu"><summary class="card-menu-trigger" aria-label="作业更多操作"><span aria-hidden="true">···</span></summary><div class="review-question-utilities-menu card-menu-panel">${job.photos.length?`<button type="button" class="text-button" data-open-all-photos>查看全部原图（${job.photos.length}页）</button>`:''}<button type="button" class="text-button" data-add-question>＋ 补录漏题</button><button type="button" class="text-button error-text" data-action="delete">删除整份作业</button></div></details>`:'';
  const header=`<div class="review-heading-bar"><a class="back-link" href="#queue" aria-label="返回作业待办"><span aria-hidden="true">←</span><span class="back-link-text"> 返回作业待办</span></a><div class="review-heading"><h1>${escapeHTML(job.student_name)}的数学作业</h1><div class="review-meta"><span>${escapeHTML(job.grade)}</span><span>${escapeHTML(job.day)}</span><span>${job.photos.length}张照片</span>${badge(job.status)}</div></div>${reviewMenu}</div>${job.error?`<div class="notice">${escapeHTML(job.error)}</div>`:""}`;
  const photos=`<div class="photo-strip">${job.photos.map((p,i)=>`<button type="button" data-image-page="${i}"><img src="/images/${encodeURIComponent(p.id)}?variant=thumb" loading="lazy" decoding="async" alt="第${p.page}页缩略图"><span data-photo-state="${escapeHTML(p.id)}">第${p.page}页${p.recognized?' · 已完成':''}</span></button>`).join("")}</div>`;
  const photoLibrary=`<details class="review-photo-library" ${photoLibraryOpen?'open':''}><summary>查看全部照片 <span class="fine">(${job.photos.length}张)</span></summary>${photos}</details>`;
  const resources=((job.materials||[]).length?`<details class="original-review"><summary>查看空白原题资料（${job.materials.length}页）</summary><div class="photo-strip">${job.materials.map(m=>`<button type="button" data-original-id="${escapeHTML(m.id)}"><img src="/images/${encodeURIComponent(m.id)}?variant=thumb" loading="lazy" decoding="async" alt="原题第${m.page}页">${escapeHTML(m.name)} · 第${m.source_page}页</button>`).join("")}</div></details>`:"")+usageHTML(job);
  if(!job.result) {
    view.removeAttribute('data-mobile-stage');
    $("#review-view").innerHTML=header+processingHTML(job)+photos+completedPagesHTML(job)+resources+(!busy?`<div class="review-working"><div class="empty-symbol" aria-hidden="true">▧</div><h3>批改尚未完成</h3><p class="muted">已完成页已保存，可先查看。重试会保留这些结果。</p><button class="button primary" data-action="retry">${retryLabel(job)}</button></div>`:'')+`<button class="text-button error-text" data-action="delete" ${busy?'disabled':''}>删除整份作业</button>`;updateProcessingProgress();updateCompletedPages();return;
  }
  const actions=`<section class="review-actions" aria-label="复核与回复操作"><div class="review-status" role="status" aria-live="polite"><span class="review-status-mark" aria-hidden="true">·</span><div><strong id="review-action-title"></strong><p id="save-indicator"></p></div></div><div class="review-action-buttons" role="group" aria-label="保存与归档"><button type="button" class="button secondary" data-action="save-all">保存修改</button><button type="button" class="button primary" data-primary-review data-action="confirm">确认归档</button><button type="button" class="button secondary" data-action="copy">复制回复</button><a class="button secondary review-next-pending" data-next-pending-review hidden></a></div></section>`;
  const hasPendingNote=noteEntries(job.result).some(n=>!n.link.checked);
  $("#review-view").innerHTML=header+mobileReviewToolbarHTML()+processingHTML(job)+photoLibrary+`<div class="section-heading review-task-heading"><h2>核对题目 <span class="count-pill">${questions.length}题</span></h2><div class="review-heading-tools"><button type="button" class="text-button inline-photo-toggle" data-toggle-inline-photo aria-pressed="${inlinePhotoOpen}" ${inlinePhotoOpen?'hidden':''}>显示原图对照</button></div></div>${AutoGradeNavigation.navigationHTML(questions,labels,Number(view.dataset.reviewNavIndex??0))}${busy?'<div class="notice">任务正在后台处理中，完成后可继续编辑。</div>':''}<div class="review-layout" data-inline-open="${inlinePhotoOpen}">${AutoGradeInlineImage.panelHTML()}<div class="review-question-column"><fieldset class="review-fields" ${busy?'disabled':''}>${questionListHTML(questions)}</fieldset></div><aside class="review-sidebar"><div class="panel review-secondary-panel"><details class="review-secondary-details" ${job.teacher_notes||hasPendingNote?'open':''}><summary><strong>补充备注与识别记录</strong><span class="fine">${noteEntries(job.result).length}条</span></summary><div id="general-warnings"></div><details id="review-records" class="review-records" ><summary>照片观察与识别疑问 <span class="count-pill">${noteEntries(job.result).length}条</span></summary><div id="note-review-list">${noteEditorHTML(job.result)}</div>${(job.result.image_notes||[]).length?`<details class="image-notes"><summary>照片质量与定位说明（仅留档，${job.result.image_notes.length}条）</summary>${job.result.image_notes.map(text=>`<p class="fine">${escapeHTML(text)}</p>`).join("")}</details>`:""}<button type="button" class="button secondary" data-action="confirm-notes">确认这些记录已核对</button><details class="warning-editor"><summary>修改观察或疑问原文</summary><label for="observations">照片可见的表现（每行一条）</label><textarea id="observations" rows="4" ${busy?'disabled':''}>${escapeHTML(job.result.observations.join("\n"))}</textarea><label for="warnings">识别疑问（每行一条）</label><textarea id="warnings" rows="3" ${busy?'disabled':''}>${escapeHTML(job.result.warnings.join("\n"))}</textarea></details></details><p id="draft-storage-status" class="fine" role="status">未保存草稿在本机保留 24 小时，退出时清除。</p><label for="teacher-notes">老师补充（选填）</label><textarea id="teacher-notes" rows="3" maxlength="4000" ${busy?'disabled':''}>${escapeHTML(job.teacher_notes)}</textarea><input id="reviewed" type="checkbox" hidden ${job.reviewed?'checked':''}></details></div><div class="panel review-feedback-panel"><div class="review-feedback-heading"><h2>给家长的回复</h2></div><p class="fine">${busy?"正在处理中，请稍后查看。":"异常题处理完即可生成（1次 API），核对后确认归档并复制回微信。"}</p><p class="feedback-stale" ${job.feedback_revision!==job.revision&&job.feedback?'':'hidden'}>批改或历史依据已变化，旧回复需要重新核对。</p><textarea id="feedback" rows="8" maxlength="2000" placeholder="生成后，你可以按自己的表达习惯修改。" ${busy?'disabled':''}>${escapeHTML(job.feedback)}</textarea><div class="feedback-options"><button class="button secondary" data-action="generate" ${busy?'disabled':''}>${job.feedback?'重新生成回复':'生成家长回复'}</button></div>${job.evidence.map(e=>`<details class="evidence"><summary>${escapeHTML(e.day)} · 历史依据</summary><p>${escapeHTML(e.claim)}</p><p>${AutoGradeText.textHTML(e.result.questions.map(q=>`${q.number} ${q.knowledge_point}：${labels[q.status]}；${q.explanation}`).join("\n"))}</p></details>`).join("")}</div></aside></div><details class="review-resources"><summary>原题资料与 API 用量</summary>${resources}</details>${actions}`;
  $("#feedback").setAttribute("aria-label","给家长的回复");
  $$('.question-card[open]').forEach(mountQuestionCrop);
  AutoGradeMath.mount($('#review-view'));
  AutoGradeDiagrams.mount();
  updateScopedReview();
  $('#inline-photo-image')?.addEventListener('load',()=>{$('#inline-photo-error').hidden=true;centerInlineRegion();});
  $('#inline-photo-image')?.addEventListener('error',()=>{$('#inline-photo-error').hidden=false;});
  setInlinePhotoOpen(inlinePhotoOpen);
  renderConflictDraft();
  updateReviewActions();
  updateProcessingProgress();
}
function renderConflictDraft() {
  $('#draft-conflict')?.remove();const draft=state.conflictDraft;
  if(!draft||state.route!==`#review/${draft.jobId}`)return;
  const panel=document.createElement('section');panel.id='draft-conflict';panel.className='panel';
  panel.innerHTML='<h2>保留的旧草稿</h2><p class="fine">作业已变化或被删除，旧草稿未覆盖服务器内容。请对照核对，也可复制下面文字。</p><label for="draft-conflict-text">旧草稿内容</label><textarea id="draft-conflict-text" rows="8" readonly></textarea><button type="button" class="button secondary" data-discard-draft>丢弃旧草稿</button>';
  $('#review-view').append(panel);panel.querySelector('textarea').value=JSON.stringify({题目:draft.result.questions,老师备注:draft.teacher_notes,家长回复:draft.feedback},null,2);
}
function collectReview() {
  if($('#review-view').dataset.jobId!==state.job?.id||state.route!==`#review/${state.job?.id}`)throw new Error('页面与作业不一致，请重新打开后核对');
  const result=structuredClone(state.job.result);
  $$('[data-question]').forEach(card=> {
    const q=result.questions[Number(card.dataset.question)];
    card.querySelectorAll('[data-field]').forEach(input=>q[input.dataset.field]=input.value);
  });
  result.observations=$("#observations").value.split("\n").map(s=>s.trim()).filter(Boolean);
  result.warnings=$("#warnings").value.split("\n").map(s=>s.trim()).filter(Boolean);
  const states={};$$('[data-warning-index]').forEach(select=>states[select.dataset.warningText]=select.value);
  if(result.questions.every(q=>q.id)){
    const links={};noteEntries(result).forEach(n=>links[n.key]=structuredClone(n.link));
    $$('[data-note-key]').forEach(row=>{
      const key=row.dataset.noteKey;if(!links[key])return;
      links[key].scope=row.querySelector('[data-note-scope]').value;
      links[key].question_ids=links[key].scope==='questions'?(row.querySelector('.note-question-links').dataset.loaded?[...row.querySelectorAll('[data-note-question]:checked')].map(input=>input.dataset.noteQuestion):links[key].question_ids):[];
      const use=row.querySelector('[data-note-use]');if(use)links[key].superseded=!use.checked;
    });result.note_links=links;
  }
  result.warning_states=Object.fromEntries(result.warnings.map(text=>[text,states[text]||result.warning_states?.[text]]).filter(([,value])=>value&&value!=='on_confirm'));
  return {revision:state.job.revision,result,teacher_notes:$("#teacher-notes").value,reviewed:$("#reviewed").checked,notes_checked:!!$("#notes-checked")?.checked,...(result.questions.every(q=>q.id)?{confirm_questions:[],confirm_notes:[]}: {})};
}
function persistDraft() {
  if(typeof AutoGradeDrafts==='undefined')return;
  clearTimeout(state.draftTimer);
  if(!state.user?.user_id||!state.job?.result)return;
  if(!state.dirty&&!state.feedbackDirty){
    if(state.conflictDraft?.jobId!==state.job.id)AutoGradeDrafts.remove(state.user.user_id,state.job.id);
    return;
  }
  const draft=snapshotReview();if(!draft)return;
  const saved=AutoGradeDrafts.save(state.user.user_id,draft),notice=$('#draft-storage-status');
  if(notice)notice.textContent=saved?'草稿已保存在本机，24小时内可恢复；退出登录时清除。':'浏览器无法保存本机草稿，请及时保存到服务器。';
}
function confirmationPlan(result,ids,allNotes=false) {
  const ready=id=>ids.includes(id)||result.questions.some(q=>q.id===id&&q.reviewed);
  const notes=noteEntries(result).filter(n=>!n.link.checked&&(allNotes||n.link.scope==='questions'&&n.link.question_ids.some(id=>ids.includes(id))&&n.link.question_ids.every(ready)));
  const resolve=notes.filter(n=>n.kind==='warning'&&warningChoice(n,result)==='on_confirm'&&n.link.question_ids.every(ready));
  const questions=[...new Set([...ids,...resolve.filter(n=>!n.link.question_ids.some(id=>ids.includes(id))).map(n=>n.link.question_ids[0])])];
  return {questions,notes:notes.map(n=>n.key),resolve:resolve.map(n=>n.key)};
}
async function saveReview(rerender=true,confirmQuestions=[],confirmNotes=[],resolveNotes=[]) {
  const ctx=requestContext();
  const feedbackText=$("#feedback")?.value;
  const body=collectReview();
  if(body.confirm_questions){body.confirm_questions=confirmQuestions;body.confirm_notes=confirmNotes;body.resolve_notes=resolveNotes;}
  const prevStatus=state.job?.status;
  const job=await api(`/api/jobs/${ctx.jobId}/review`,{method:"PUT",body:JSON.stringify(body),context:ctx});
  if(!applyJob(job,ctx))throw new Error('页面已变化，请重新打开原作业核对保存结果');
  if((prevStatus==='confirmed'||job.status==='confirmed')&&typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.markStale();
  state.dirty=false;state.inkOnly=false;
  if(rerender) {renderReview(); if(state.feedbackDirty) $("#feedback").value=feedbackText; updateReviewActions();}
  persistDraft();
  return state.job;
}
function syncSavedReview() {
  const statusBadge=$('.review-meta .badge');
  if(statusBadge&&state.job?.status)statusBadge.outerHTML=badge(state.job.status);
  $$('[data-question]').forEach(card=>{
    const q=state.job.result.questions[Number(card.dataset.question)];
    const glance=card.querySelector('.question-glance'),answer=card.querySelector('.question-answer-glance');
    glance.title=q.question;answer.title=`学生作答：${q.student_answer||'未识别'}`;
    if(!Object.hasOwn(card.dataset,'summaryPending')){
      glance.innerHTML=AutoGradeText.mixedHTML(q.question||'原题待补充');
      card.querySelector('.question-answer-math').innerHTML=AutoGradeText.mixedHTML(q.student_answer||'未识别');
    }
    const reading=card.querySelector('[data-question-reading]');
    reading.querySelectorAll('[data-reading-field]').forEach(field=>field.innerHTML=AutoGradeText.mixedHTML(q[field.dataset.readingField]||'未填写'));
    const summaryLabel=card.querySelector('.reason-summary-label'),summaryPreview=card.querySelector('.reason-summary-preview');
    if(summaryLabel&&summaryPreview)summaryLabel.textContent=q.status==='correct'?'判题依据':q.status==='uncertain'?'待核原因':'错因 / 依据';
    if(summaryPreview)summaryPreview.innerHTML=AutoGradeText.mixedHTML((q.explanation||'').replace(/\s+/g,' ').trim()||'未填写');
  });
  updateScopedReview();updateReviewActions();syncInlinePhoto(Number($('#review-view')?.dataset.reviewNavIndex??0),false);
}
async function saveFeedback(rerender=true) {
  const ctx=requestContext();
  const text=$("#feedback").value.trim();
  if(!text) throw new Error("请先填写或生成家长回复");
  const job=await api(`/api/jobs/${ctx.jobId}/feedback`,{method:"PUT",body:JSON.stringify({revision:state.job.revision,feedback:text}),context:ctx});
  if(!applyJob(job,ctx))throw new Error('页面已变化，请重新打开原作业核对保存结果');
  state.feedbackDirty=false; if(rerender)renderReview();persistDraft();
}
function selectReply(box) {
  box.disabled=false;box.focus();box.select();box.setSelectionRange(0,box.value.length);
}
async function copyReply(text,ctx) {
  if(navigator.clipboard?.writeText){
    try {await navigator.clipboard.writeText(text);return true;}catch{/* Try legacy copying when browser permissions reject the modern API. */}
  }
  if(!contextCurrent(ctx))return false;
  const box=$('#feedback'),disabled=box.disabled,readOnly=box.readOnly;
  try {
    // HTTP LAN pages may lack Clipboard API. Keep this fallback inside the button click.
    box.readOnly=true;selectReply(box);
    return document.execCommand?.('copy')===true;
  }catch{return false;}
  finally{box.disabled=disabled;box.readOnly=readOnly;}
}
function confirmJobDeletion(job) {
  const message = `删除「${job.student_name}」${job.day} 的整份作业？所有题目、照片和家长回复都会删除，引用它的历史依据也会失效。此操作不能撤销。`;
  return typeof askConfirm === 'function' ? askConfirm(message, {title:'删除整份作业',okLabel:'删除'}) : Promise.resolve(confirm(message));
}
async function action(name,button) {
  const id=state.job.id;
  if(state.actionPending)return;
  if($('#review-view').dataset.jobId!==id||state.route!==`#review/${id}`)throw new Error('请重新打开作业后再操作');
  const ctx=requestContext(id);
  if(name==='focus-question'){
    if(busyStates.has(state.job.status))return;
    // 从回复阶段触发“处理题目”必须先切回核题阶段，否则题卡仍被隐藏。
    if(isMobileReview()&&mobileReviewStage!=='questions')setMobileReviewStage('questions');
    jumpToReviewQuestion(state.job.result.questions.findIndex(needsQuestionReview));
    return;
  }
  state.actionPending=true;updateReviewActions();button.disabled=true;
  try {
    if(name==="save-all"||name==='save-ink') {
      const reply=$('#feedback').value;
      await saveReview(false);
      if(state.feedbackDirty&&state.job.reviewed)await saveFeedback(false);
      renderReview();
      if(state.feedbackDirty){$('#feedback').value=reply;updateReviewActions();}
      toast(state.feedbackDirty?'复核已保存；回复草稿已保留，完成复核后再保存。':'复核与回复修改已保存');
    }
    if(['confirm-question','confirm-remaining','confirm-notes'].includes(name)) {
      if(button.dataset.verdict){
        button.closest?.('.verdict-choice')?.removeAttribute('open');
        state.inkOnly=false;
        const index=Number(button.dataset.confirmQuestion),q=state.job.result.questions[index];
        const input=$(`[data-question="${index}"] [data-field="status"]`);
        if(input)input.value=button.dataset.verdict;
        if(q.status!==button.dataset.verdict||q.judgment_pending)markQuestionChanged(index,'status',button.dataset.verdict);
        state.dirty=true;
      }
      const result=collectReview().result,index=Number(button.dataset.confirmQuestion);
      const ids=name==='confirm-question'?[result.questions[index].id]:name==='confirm-remaining'?result.questions.filter(q=>!q.reviewed).map(q=>q.id):[];
      const plan=confirmationPlan(result,ids,name!=='confirm-question');
      const view=$('#review-view'),nav=view.dataset.reviewNavIndex,section=view.dataset.reviewSection;
      await saveReview(name!=='confirm-question',plan.questions,plan.notes,plan.resolve);
      if(name==='confirm-question')syncSavedReview();
      toast(name==='confirm-question'?'本题已确认，保留原位，可随时改判':'复核确认已保存');
      if(button.dataset.verdict&&view.dataset.reviewNavIndex===nav&&view.dataset.reviewSection===section&&!$('#image-dialog').open){
        const next=AutoGradeNavigation.nextPriority(state.job.result.questions,index);
        const card=$(`[data-question="${index}"]`);if(card)card.open=next===null&&isMobileReview();
        if(next!==null)jumpToReviewQuestion(next);
        else card?.querySelector('summary')?.focus({preventScroll:true});
      }
    }
    if(name==="save-review") {await saveReview();toast("复核结果已保存");}
    if(name==="save-feedback") {if(state.dirty)await saveReview();await saveFeedback();toast("家长回复已保存，请继续确认归档");}
    if(name==='step-state'){
      const index=Number(button.dataset.questionIndex),q=state.job.result.questions[index];
      q.step_review.issues[Number(button.dataset.issueIndex)].state=button.dataset.inkState;
      markInkChanged();refreshInk(index);persistDraft();
    }
    if(name==="judge-text"||name==='review-steps') {
      const steps=name==='review-steps';
      const imageSerial=steps?imageOpenSerial:0;
      const index=Number(button.dataset.questionIndex),question=collectReview().result.questions[index];
      if(!question?.question.trim())throw new Error('请先填写完整题干，再按文字判题');
      if(/\\placeholder\b/.test(question.question+question.student_answer))throw new Error('请先填完整分数或带分数的空格，再重新判题');
      if(steps&&question.step_review&&!(await (typeof askConfirm==='function'?askConfirm('重新检查会替换现有 AI 步骤批注，手绘笔迹保留，并调用1次 API。继续吗？',{title:'重新检查步骤',okLabel:'继续检查'}):confirm('重新检查会替换现有 AI 步骤批注，手绘笔迹保留，并调用1次 API。继续吗？'))))return;
      const editedReply=$('#feedback').value,keepReply=state.feedbackDirty;
      if(state.dirty){await saveReview(false);if(contextCurrent(ctx))syncSavedReview();}
      if(!contextCurrent(ctx))return;
      try {
        const job=await api(`/api/jobs/${id}/${steps?'review-steps':'judge-text'}`,{method:'POST',body:JSON.stringify({revision:state.job.revision,question_index:index}),timeout:240000,context:ctx});
        if(!applyJob(job,ctx))return;
        renderReview();if(keepReply)$('#feedback').value=editedReply;
        if(steps){
          if(imageSerial===imageOpenSerial)await openImage(job.photos.findIndex(photo=>photo.page===job.result.questions[index].page),index);
          else if($('#image-dialog').open)renderRegions();
          toast('步骤检查完成，请对照原图确认批注；最终答案判定保持不变');
        }else{
          const remaining=job.result.questions.filter(needsQuestionReview).length;
          toast(remaining?`判题已更新，还剩${remaining}题需人工处理`:'判题已更新，可以直接生成回复');
        }
      }catch(error){
        if(contextCurrent(ctx)) {
          try {const job=await api(`/api/jobs/${id}`,{context:ctx});if(applyJob(job,ctx)){renderReview();if(keepReply)$('#feedback').value=editedReply;}}catch{/* Never repeat a billable request automatically. */}
        }
        throw error;
      }
    }
    if(name==="generate") {
      if(state.feedbackDirty && !(await (typeof askConfirm==='function'?askConfirm("重新生成会替换当前编辑的回复，继续吗？",{title:'重新生成回复',okLabel:'继续生成'}):confirm("重新生成会替换当前编辑的回复，继续吗？"))))return;
      if(state.job.result.questions.every(q=>q.id)){
        const result=collectReview().result;
        if(result.questions.some(needsQuestionReview))throw new Error('请先补全并重新判题；仍无法判定的题目可选择“保留无法判定并继续”。');
        const acceptance=AutoGradeReview.pendingAcceptance(result.questions);
        if(acceptance.incorrect+acceptance.blank>0&&!(await (typeof askConfirm==='function'?askConfirm(`即将采用 ${acceptance.total} 道未逐题确认的 AI 判定，其中 ${acceptance.incorrect} 道标记错误、${acceptance.blank} 道标记未作答。请确认已对照原图核查；继续后会生成家长回复（1次 API）。`,{title:'确认 AI 判定并生成回复',okLabel:'继续生成'}):confirm(`即将采用 ${acceptance.total} 道未逐题确认的 AI 判定，其中 ${acceptance.incorrect} 道标记错误、${acceptance.blank} 道标记未作答。请确认已对照原图核查；继续后会生成家长回复（1次 API）。`))))return;
        const ids=result.questions.filter(q=>!q.reviewed).map(q=>q.id),plan=confirmationPlan(result,ids,true);
        await saveReview(true,plan.questions,plan.notes,plan.resolve);
      }else{
        if(state.job.result.notes_pending&&!$('#notes-checked')?.checked)throw new Error('请先确认相关观察与疑问');
        if(!$('#reviewed').checked)throw new Error('请先确认待复核题目');
        await saveReview();
      }
      if(!contextCurrent(ctx))return;
      await api(`/api/jobs/${id}/feedback`,{method:"POST",body:JSON.stringify({revision:state.job.revision}),context:ctx});
      const job=await api(`/api/jobs/${id}`,{context:ctx});if(!applyJob(job,ctx))return;
      state.feedbackDirty=false;renderReview();toast("正在生成家长回复，你可以稍后回来查看");
    }
    if(name==="confirm") {
      if(state.dirty)await saveReview();
      if(state.feedbackDirty)await saveFeedback();
      if(state.job.feedback_revision!==state.job.revision)throw new Error("回复已过期，请重新生成，或核对修改后保存回复");
      const job=await api(`/api/jobs/${id}/confirm`,{method:"POST",body:JSON.stringify({revision:state.job.revision}),context:ctx});if(!applyJob(job,ctx))return;if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.markStale();renderReview();await loadJobs();if(contextCurrent(ctx))updateReviewActions();toast("已确认归档。复制回复后，请回微信发送");
    }
    if(name==="copy") {
      if(state.dirty||state.feedbackDirty)throw new Error("请先保存修改并确认归档，再复制回复");
      if(state.job.status!=="confirmed")throw new Error("请先确认并归档");
      if(state.job.feedback_revision!==state.job.revision)throw new Error('回复已过期，请重新核对并归档后复制');
      const copied=await copyReply(state.job.feedback,ctx);if(!contextCurrent(ctx))return;
      if(copied)toast("回复已复制，请回微信粘贴发送");
      else{selectReply($('#feedback'));toast('自动复制受限，已选中回复，请手动复制。');}
    }
    if(name==="retry") {await api(`/api/jobs/${id}/retry`,{method:"POST",body:JSON.stringify({revision:state.job.revision}),context:ctx});const job=await api(`/api/jobs/${id}`,{context:ctx});if(applyJob(job,ctx))renderReview();}
    if(name==="delete" && (await confirmJobDeletion(state.job))) {await api(`/api/jobs/${id}`,{method:"DELETE",headers:{"X-AutoGrade-Confirm-Delete":"yes"},context:ctx});if(contextCurrent(ctx)){if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.markStale();state.conflictDraft=null;state.dirty=false;state.feedbackDirty=false;persistDraft();location.hash="#queue";toast("已删除整份作业");}}
  } finally {if(contextCurrent(ctx,false)){state.actionPending=false;updateReviewActions();updateReviewJump();if($('#image-dialog').open)renderRegions();persistDraft();}}
}
function editQuestionList(change) {
  if(state.actionPending||busyStates.has(state.job?.status))return;
  const draft=snapshotReview();if(!draft)return;
  const before=structuredClone(draft.result.questions);
  const view=$('#review-view'),index=Number(view.dataset.reviewNavIndex??0),selectedId=before[index]?.id;
  change(draft.result.questions);
  for(const q of draft.result.questions)if(!q.id){q.id=createSubmitKey();q.reviewed=false;q.judgment_pending=true;}
  const selected=draft.result.questions.findIndex(q=>q.id===selectedId);
  const destination=selected<0?Math.min(index,draft.result.questions.length-1):selected;
  view.dataset.reviewNavIndex=String(destination);
  const remaining=new Set(draft.result.questions.map(q=>q.id)),removed=before.filter(q=>!remaining.has(q.id));
  for(const n of noteEntries(draft.result))if(n.link.scope==='questions'&&removed.some(q=>n.link.question_ids.includes(q.id))){n.link.scope='unassigned';n.link.question_ids=[];n.link.checked=false;}
  state.job={...state.job,result:draft.result,teacher_notes:draft.teacher_notes,reviewed:false,feedback:draft.feedback};
  state.dirty=true;state.inkOnly=false;$('#image-dialog').close();renderReview();state.feedbackDirty=draft.feedbackDirty;updateReviewActions();persistDraft();
}
function showPreview(url,title) {
  $('#red-export-actions').hidden=true;$('#preview-image').alt=title;
  $('#preview-title').textContent=title;$('#preview-image').src=url;$('#preview-dialog').showModal();
}

let zoom=1,cropEnabled=false,cropStart=null,cropSelection=null,imagePhoto=null,imageQuestion=null,imageIsOriginal=false,imageOpenSerial=0;
let redPenEnabled=false,redStrokeDraft=null,inkExport=null;
function markInkChanged(){state.inkOnly=!state.dirty||!!state.inkOnly;state.dirty=true;}
function updateInkTools(){
  const q=state.job.result?.questions[imageQuestion],locked=state.actionPending||busyStates.has(state.job.status);
  const available=!imageIsOriginal&&!!q;
  $('#image-question-select').disabled=state.actionPending;
  $('#page-locate').disabled=locked||state.dirty||state.feedbackDirty;
  $('#crop-toggle').disabled=locked;
  $('#crop-toggle').textContent=state.dirty||state.feedbackDirty?'保存并框选':'框选';
  $('#red-pen-toggle').hidden=!available;
  $('#red-pen-toggle').disabled=locked;
  $('#red-pen-toggle').textContent=redPenEnabled?'完成画笔':'红笔';
  $('#red-pen-toggle').setAttribute('aria-pressed',String(redPenEnabled));
  $('#red-pen-undo').hidden=!available||!redPenEnabled;
  $('#red-pen-undo').disabled=locked||!(q?.red_strokes||[]).length;
  $('#red-pen-actions').hidden=!available;$('#image-step-review').hidden=!available;
  $('#red-pen-save').hidden=!available||!state.dirty;
  $('#red-pen-save').disabled=locked||!state.dirty;
  $('#red-pen-export').disabled=locked||!available||!AutoGradeRedPen.hasInk(state.job.result.questions,imagePhoto.page);
  const statusEl=$('#red-pen-status');
  statusEl.hidden=!available||(!state.dirty&&!redPenEnabled);
  statusEl.textContent=redPenEnabled?'拖动红笔圈画；导出仅含已采用圈注与手绘。':state.dirty?'有未保存批注，可直接保存或导出。':'';
  $('#image-dialog').classList.toggle('ink-mode',redPenEnabled);
  $('#red-pen-canvas').classList.toggle('drawing',redPenEnabled);
  $('#red-pen-canvas').hidden=imageIsOriginal||cropEnabled||!q;
  $$('#image-step-review [data-action]').forEach(button=>button.disabled=locked);
}
function drawRedPen(){
  const canvas=$('#red-pen-canvas'),ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);
  if(!state.job||imageIsOriginal||!imagePhoto)return;
  AutoGradeRedPen.draw(ctx,state.job.result?.questions||[],imagePhoto.page,true);
  if(redStrokeDraft)AutoGradeRedPen.draw(ctx,[{page:imagePhoto.page,red_strokes:[redStrokeDraft]}],imagePhoto.page);
}
function refreshInk(index){
  const q=state.job.result.questions[index],brief=$(`[data-step-review="${index}"]`);
  if(brief)brief.innerHTML=stepReviewHTML(q,index);
  if($('#image-dialog')?.open&&!imageIsOriginal&&imageQuestion===index){
    $('#image-step-review').innerHTML=stepReviewHTML(q,index,true);drawRedPen();updateInkTools();
  }
}
function reportInkError(error){
  toast(error.message,{error:true});
  if($('#image-dialog').open){const statusEl=$('#red-pen-status');statusEl.hidden=false;statusEl.textContent=error.message;}
}
async function openImage(photoIndex,questionIndex=null,crop=false,original=false) {
  if(crop&&(state.dirty||state.feedbackDirty))throw new Error('请先保存修改，再调整位置或重识别；仍可只读查看原图');
  const serial=++imageOpenSerial,ctx=requestContext();
  imageIsOriginal=original;imagePhoto=(original?state.job.materials:state.job.photos)[photoIndex];imageQuestion=questionIndex;
  zoom=1;cropSelection=null;cropEnabled=false;redPenEnabled=false;redStrokeDraft=null;$("#crop-toggle").classList.remove("active");$("#crop-canvas").hidden=true;$("#crop-submit").hidden=true;$("#location-submit").hidden=true;
  if(typeof clearDialogStatus==='function')clearDialogStatus($('#image-dialog'));
  $('#image-text-details').open=false;$('.image-more').open=false;
  $("#image-title").textContent=`第${imagePhoto.page}页${questionIndex!==null?` · ${state.job.result.questions[questionIndex].number}`:""}`;
  $("#image-stage").classList.remove('selecting');$("#image-stage").style.width="100%";$("#full-image").src=`/images/${encodeURIComponent(imagePhoto.id)}`;
  $("#download-original").href=`/images/${encodeURIComponent(imagePhoto.id)}?variant=original`;
  const pageWrap=$('#image-page-wrap'),pageSelect=$('#image-page-select');
  const multiPages=!original&&(state.job.photos?.length||0)>1;
  if(pageWrap)pageWrap.hidden=!multiPages;
  if(pageSelect&&multiPages){
    pageSelect.innerHTML=state.job.photos.map((p,idx)=>`<option value="${idx}">第${p.page}页</option>`).join('');
    pageSelect.value=String(photoIndex);
  }
  const questions=state.job.result?.questions||[];
  const pageQuestions=questions.map((q,i)=>({q,i})).filter(({q})=>!original&&q.page===imagePhoto.page);
  $("#image-reading").hidden=!pageQuestions.length;
  $("#image-question-select").innerHTML=pageQuestions.map(({q,i})=>`<option value="${i}">${escapeHTML(q.number)} · ${labels[q.status]}</option>`).join('');
  if(imageQuestion===null&&pageQuestions.length)imageQuestion=pageQuestions[0].i;
  if(imageQuestion!==null)$("#image-question-select").value=imageQuestion;
  renderRegions();
  $("#image-scroll").scrollTo(0,0);
  if(!$("#image-dialog").open)$("#image-dialog").showModal();
  sizeCanvas();
  if(imageQuestion!==null)refreshInk(imageQuestion);
  if($("#full-image").complete&&$("#full-image").naturalWidth)focusRegion();
  if(crop) {if($("#full-image").complete)toggleCrop();else $("#full-image").addEventListener("load",()=>{if(serial===imageOpenSerial&&contextCurrent(ctx)&&$('#image-dialog').open)toggleCrop();},{once:true});}
}
function renderRegions() {
  const regions=$("#question-regions");regions.replaceChildren();
  $("#page-locate").hidden=imageIsOriginal;
  const unsaved=state.dirty||state.feedbackDirty;
  updateInkTools();
  if(imageIsOriginal){$('#image-title').textContent=`空白原题 · ${imagePhoto.name} · 第${imagePhoto.source_page}页`;$('#image-question-text').textContent='';$('#crop-toggle').hidden=true;$('#crop-help').textContent='这是空白原题，可下载原文件核对版本。';return;}
  const questions=unsaved?snapshotReview()?.result.questions||state.job.result?.questions:state.job.result?.questions;
  const question=questions?.[imageQuestion];
  $("#image-title").textContent=`第${imagePhoto.page}页${question?' · '+question.number:''}`;
  $("#image-question-text").innerHTML=question?`<strong>原题：</strong>${AutoGradeText.textHTML(question.question)}<br><strong>实际作答：</strong>${AutoGradeText.textHTML(question.student_answer)}<br>${labels[question.status]} · ${AutoGradeText.textHTML(question.explanation)}`:'';
  $("#crop-toggle").hidden=imageQuestion===null||busyStates.has(state.job.status);
  $("#crop-help").textContent=unsaved?'点击“保存后框选”可先保存修改；未完成复核的回复草稿需先处理。':question?.bbox?(question.bbox_source==='teacher'?'当前框为老师保存的区域。':'当前框为自动定位，可拖动框选微调。'):'此题尚无位置框，可手动框选并免费保存。';
  (state.job.result?.questions||[]).forEach((q,i)=>{
    if(q.page!==imagePhoto.page||!q.bbox)return;
    const box=document.createElement('button');box.type='button';box.className=`region-box ${q.status}${i===imageQuestion?' selected':''}`;box.dataset.regionQuestion=i;
    box.disabled=state.actionPending;
    box.setAttribute('aria-label',`定位 ${q.number} ${labels[q.status]}`);
    const b=q.bbox;box.style.left=`${b.x*100}%`;box.style.top=`${b.y*100}%`;box.style.width=`${b.width*100}%`;box.style.height=`${b.height*100}%`;
    const label=document.createElement('span');label.textContent=q.number;box.append(label);regions.append(box);
  });
  if(imageQuestion!==null)refreshInk(imageQuestion);
}
function focusRegion() {
  if(imageIsOriginal||!state.job||!$('#image-dialog').open)return;
  const box=state.job.result?.questions[imageQuestion]?.bbox;
  if(!box)return;
  const image=$("#full-image"),scroll=$("#image-scroll");
  scroll.scrollTo({left:Math.max(0,(box.x+box.width/2)*image.clientWidth-scroll.clientWidth/2),top:Math.max(0,(box.y+box.height/2)*image.clientHeight-scroll.clientHeight/2)});
}
function selectImageQuestion(index) {
  if(index!==imageQuestion)imageOpenSerial++;
  imageQuestion=index;cropEnabled=false;cropStart=null;cropSelection=null;redPenEnabled=false;redStrokeDraft=null;
  $("#crop-canvas").hidden=true;$("#crop-toggle").classList.remove('active');$("#crop-submit").hidden=true;$("#location-submit").hidden=true;
  $("#image-stage").classList.remove('selecting');$("#image-question-select").value=index;
  renderRegions();focusRegion();
}
function sizeCanvas() {
  const canvas=$("#crop-canvas"),image=$("#full-image");
  canvas.width=image.clientWidth;canvas.height=image.clientHeight;
  drawSelection();
  const ink=$('#red-pen-canvas');ink.width=image.clientWidth;ink.height=image.clientHeight;drawRedPen();
}
function drawSelection() {
  const canvas=$("#crop-canvas"),ctx=canvas.getContext("2d");ctx.clearRect(0,0,canvas.width,canvas.height);
  if(!cropSelection)return;
  const {x,y,width,height}=cropSelection;
  ctx.fillStyle="#306b5225";ctx.strokeStyle="#306b52";ctx.lineWidth=2;
  ctx.fillRect(x*canvas.width,y*canvas.height,width*canvas.width,height*canvas.height);
  ctx.strokeRect(x*canvas.width,y*canvas.height,width*canvas.width,height*canvas.height);
}
function toggleCrop() {
  if(state.actionPending||busyStates.has(state.job?.status)||state.dirty||state.feedbackDirty){toast('请先保存修改或等待当前操作完成');return;}
  $('#image-text-details').open=false;$('.image-more').open=false;
  cropEnabled=!cropEnabled;$("#crop-canvas").hidden=!cropEnabled;$("#crop-toggle").classList.toggle("active",cropEnabled);
  redPenEnabled=false;redStrokeDraft=null;updateInkTools();
  $("#image-stage").classList.toggle('selecting',cropEnabled);
  if(cropEnabled)$("#crop-help").textContent="拖动框选完整题干与作答。可仅保存位置（免费），或重识别（一次 API 调用）。";else renderRegions();
  $("#crop-submit").hidden=!cropEnabled||!cropSelection;$("#location-submit").hidden=!cropEnabled||!cropSelection;sizeCanvas();
}
async function prepareCrop(photoIndex,questionIndex,inDialog=false) {
  if(state.actionPending||busyStates.has(state.job.status))return;
  const ctx=requestContext(),serial=imageOpenSerial,view=$('#review-view'),section=view.dataset.reviewSection;
  if(state.feedbackDirty){
    const result=collectReview().result;
    const reviewed=result.questions.every(q=>q.id)?result.questions.every(q=>q.reviewed)&&!noteEntries(result).some(n=>!n.link.checked):$('#reviewed').checked&&(!result.notes_pending||$('#notes-checked')?.checked);
    if(!reviewed)throw new Error('回复草稿已保留，请先完成复核并保存回复，再继续框选；不会自动确认其他题目');
    if(!$('#feedback').value.trim())throw new Error('回复草稿已保留，请先填写或处理回复，再继续框选');
  }
  state.actionPending=true;updateReviewActions();
  try{
    if(state.dirty){await saveReview(false);syncSavedReview();}
    if(state.feedbackDirty)await saveFeedback(false);
  }finally{
    if(contextCurrent(ctx,false)){state.actionPending=false;updateReviewActions();updateReviewJump();persistDraft();if($('#image-dialog').open)renderRegions();}
  }
  if(!contextCurrent(ctx)||serial!==imageOpenSerial||view.dataset.reviewSection!==section)return;
  if(inDialog){
    if($('#image-dialog').open)toggleCrop();
  }else await openImage(photoIndex,questionIndex,true);
}
function pointerPosition(event,canvas=$('#crop-canvas')) {const r=canvas.getBoundingClientRect();if(!r.width||!r.height)return null;return{x:Math.min(1,Math.max(0,(event.clientX-r.left)/r.width)),y:Math.min(1,Math.max(0,(event.clientY-r.top)/r.height))};}

function accountUsageHTML(usage) {
  const estimates=Object.entries(usage.costs).map(([currency,cost])=>`${escapeHTML(currency)} ${cost.min.toFixed(4)}–${cost.max.toFixed(4)}`).join('；')||'暂无费用估算';
  return `<p>${usage.calls}次已记录调用 · 输入 ${tokens(usage.input_tokens)} / 输出 ${tokens(usage.output_tokens)} Token</p><p class="fine">累计估算：${estimates}${usage.unpriced_calls?`（${usage.unpriced_calls}次未估价）`:''}</p>`;
}
async function loadAccounts() {
  const ctx=requestContext();
  $('#account-usage').textContent='正在读取用量…';
  try {
    const usage=await api('/api/account/usage',{context:ctx});
    if(!contextCurrent(ctx,false)||state.route!=='#account')return;
    $('#account-usage').innerHTML=accountUsageHTML(usage);
    if(!state.user.is_admin)return;
    const [users,totals]=await Promise.all([api('/api/admin/users',{context:ctx}),api('/api/admin/usage',{context:ctx})]);
    if(!contextCurrent(ctx,false)||state.route!=='#account')return;
    $('#users-list').innerHTML=users.map(user=>{
      const total=totals.find(item=>item.user_id===user.id);
      return `<article class="job-card"><div class="job-card-head"><span class="avatar" aria-hidden="true">${escapeHTML(user.display_name.slice(0,1))}</span><div><strong>${escapeHTML(user.display_name)}</strong><small>${escapeHTML(user.username)} · ${user.is_admin?'管理员':user.enabled?'已启用':'已停用'}${user.must_change_password?' · 待改初始密码':''}</small></div></div>${total?accountUsageHTML(total):''}${!user.is_admin?`<div class="job-card-footer"><button type="button" class="text-button" data-reset-user="${escapeHTML(user.id)}" data-username="${escapeHTML(user.username)}">重置密码</button><button type="button" class="text-button ${user.enabled?'error-text':''}" data-status-user="${escapeHTML(user.id)}" data-enabled="${user.enabled?'0':'1'}">${user.enabled?'停用账号':'启用账号'}</button></div>`:''}</article>`;
    }).join('');
  } catch (error) {
    if(!contextCurrent(ctx,false)||state.route!=='#account')return;
    $('#account-usage').innerHTML=`<p class="error-text">${escapeHTML(error.message || '读取用量失败，请刷新重试。')}</p>`;
    toast(error.message);
  }
}
$('#password-form').addEventListener('submit',async event=>{
  event.preventDefault();$('#password-error').textContent='';
  if($('#new-password').value!==$('#confirm-password').value){$('#password-error').textContent='两次新密码不一致';return;}
  const button=event.target.querySelector('button[type="submit"]');button.disabled=true;
  try {
    await api('/api/account/password',{method:'PUT',body:JSON.stringify({old_password:$('#old-password').value,new_password:$('#new-password').value})});
    clearPrivateState();state.csrf='';state.user=null;if(location.hash!=='#queue')location.hash='#queue';showLogin();toast('密码已修改，请使用新密码重新登录。');
  }catch(error){$('#password-error').textContent=error.message;}finally{button.disabled=false;}
});
$('#logout-all').addEventListener('click',async()=>{
  if(!(await (typeof askConfirm==='function'?askConfirm('退出所有设备？未保存的修改和所选照片将清除，已受理的任务会继续处理。',{title:'退出所有设备',okLabel:'退出所有设备'}):confirm('退出所有设备？未保存的修改和所选照片将清除，已受理的任务会继续处理。'))))return;
  try{await api('/api/logout-all',{method:'POST'});clearPrivateState();state.csrf='';state.user=null;if(location.hash!=='#queue')location.hash='#queue';showLogin();toast('已退出所有设备。');}catch(error){toast(error.message);}
});
$('#create-user-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=event.target.querySelector('button[type="submit"]');button.disabled=true;$('#create-user-error').textContent='';
  try{
    await api('/api/admin/users',{method:'POST',body:JSON.stringify({username:$('#teacher-username').value.trim(),display_name:$('#teacher-name').value.trim(),password:$('#teacher-password').value})});
    event.target.reset();toast('老师账号已创建，首次登录需修改临时密码。');await loadAccounts();
  }catch(error){$('#create-user-error').textContent=error.message;}finally{button.disabled=false;}
});
$('#users-list').addEventListener('click',async event=>{
  const reset=event.target.closest('[data-reset-user]');
  if(reset){$('#reset-password-form').dataset.userId=reset.dataset.resetUser;$('#reset-password-form').reset();$('#reset-password-error').textContent='';$('#reset-password-name').textContent=`账号：${reset.dataset.username}`;$('#reset-password-dialog').showModal();return;}
  const button=event.target.closest('[data-status-user]');if(!button)return;
  const enabled=button.dataset.enabled==='1';
  if(!(await (typeof askConfirm==='function'?askConfirm(enabled?'启用该账号？排队中的任务将在其改完密码后继续。':'停用该账号？所有登录将失效，排队任务暂停；已经发出的模型请求可能继续计费。',{title:enabled?'启用账号':'停用账号',okLabel:enabled?'启用':'停用'}):confirm(enabled?'启用该账号？排队中的任务将在其改完密码后继续。':'停用该账号？所有登录将失效，排队任务暂停；已经发出的模型请求可能继续计费。'))))return;
  button.disabled=true;
  try{await api(`/api/admin/users/${button.dataset.statusUser}/status`,{method:'PUT',body:JSON.stringify({enabled})});await loadAccounts();}catch(error){toast(error.message);button.disabled=false;}
});
$('#reset-password-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=event.target.querySelector('button[type="submit"]');button.disabled=true;$('#reset-password-error').textContent='';
  try{await api(`/api/admin/users/${event.target.dataset.userId}/password`,{method:'PUT',body:JSON.stringify({password:$('#reset-password').value})});event.target.reset();$('#reset-password-dialog').close();toast('密码已重置，老师重新登录后需修改临时密码。');await loadAccounts();}catch(error){$('#reset-password-error').textContent=error.message;$('#reset-password-error').hidden=false;}finally{button.disabled=false;}
});
$("#login-form").addEventListener("submit",async event=>{
  event.preventDefault();const button=event.target.querySelector('button[type="submit"]');button.disabled=true;$("#login-error").textContent="";
  state.authEpoch++;state.generation++;
  try {await api("/api/login",{method:"POST",body:JSON.stringify({username:$('#username').value.trim(),password:$("#password").value})});$("#password").value="";await start();}catch(error){$("#login-error").textContent=error.message;}finally{button.disabled=false;}
});
async function logout() {
  if(state.actionPending||state.uploading||state.submission?.checking){toast('请先结束当前操作');return;}
  try {
    if(typeof AutoGradePapers!=='undefined'&&state.route.startsWith('#papers')&&!(await AutoGradePapers.canLeave()))return;
    if(typeof AutoGradeApiSettings!=='undefined'&&state.route.startsWith('#api-config')&&!(await AutoGradeApiSettings.canLeave()))return;
    if(state.submission&&!(await (typeof askConfirm==='function'?askConfirm('本次上传的结果尚未确认，退出不会取消服务器批改。退出会清除本机草稿和照片选择，已受理的作业可重新登录后在待办查看。确认退出？',{title:'确认退出',okLabel:'退出登录'}):confirm('本次上传的结果尚未确认，退出不会取消服务器批改。退出会清除本机草稿和照片选择，已受理的作业可重新登录后在待办查看。确认退出？'))))return;
    if((state.dirty||state.feedbackDirty)&&!(await (typeof askConfirm==='function'?askConfirm('有未保存的修改，仍然退出吗？',{title:'确认退出',okLabel:'退出登录'}):confirm('有未保存的修改，仍然退出吗？'))))return;
    await api('/api/logout',{method:'POST'});clearPrivateState();state.csrf='';state.user=null;if(location.hash!=='#queue')location.hash='#queue';showLogin();
  }catch(error){toast(error.message);}
}
$('#logout').addEventListener('click',logout);$('#account-logout')?.addEventListener('click',logout);
$("#refresh").addEventListener("click",()=>loadJobs().catch(e=>toast(e.message)));
async function deleteJobFromList(jobId, {fromHistory=false}={}) {
  if(state.actionPending)return;
  const list=fromHistory?(state.history?.items||[]):state.jobs;
  const index=list.findIndex(job=>job.id===jobId),job=list[index];
  if(!job||busyStates.has(job.status))return;
  const ctx=requestContext();let deleted=false;
  if(!(await confirmJobDeletion(job))||!contextCurrent(ctx,false)||state.actionPending)return;
  state.actionPending=true;
  if(fromHistory&&state.history)renderHistoryView();else renderJobs();
  toast('正在删除作业…');
  try{
    await api(`/api/jobs/${encodeURIComponent(job.id)}`,{method:'DELETE',headers:{'X-AutoGrade-Confirm-Delete':'yes'},context:ctx});
    if(!contextCurrent(ctx,false))return;
    deleted=true;
    if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.markStale();
    AutoGradeDrafts.remove(state.user.user_id,job.id);
    if(state.conflictDraft?.jobId===job.id)state.conflictDraft=null;
    state.jobs=state.jobs.filter(item=>item.id!==job.id);state.total=Math.max(0,state.total-1);
    if(state.history?.items){state.history.items=state.history.items.filter(item=>item.id!==job.id);state.history.total=Math.max(0,(state.history.total||1)-1);}
    if(fromHistory&&state.history){renderHistoryView();await loadHistory(state.history.studentId,state.history.page);await loadJobs();}
    else{renderJobs();await loadJobs();}
    if(contextCurrent(ctx,false))toast('已删除整份作业');
  }catch(error){if(contextCurrent(ctx,false))toast(deleted?'作业已删除，清单刷新失败，请刷新：'+error.message:error.message);}
  finally{
    if(contextCurrent(ctx,false)){
      state.actionPending=false;
      if(fromHistory&&state.history){
        renderHistoryView();
        loadStudentAnalytics(state.history.studentId).catch(()=>{});
        const links=$$('#student-history .job-card-footer a');
        (links[Math.min(index,links.length-1)]||$('#close-history'))?.focus();
      }else{
        renderJobs();
        const links=$$('#jobs-list .job-card-footer a');
        (links[Math.min(index,links.length-1)]||$('#refresh')).focus();
      }
    }
  }
}
$('#jobs-list').addEventListener('click',async event=>{
  const remove=event.target.closest('[data-delete-job]');
  if(remove){await deleteJobFromList(remove.dataset.deleteJob);return;}
  if(!event.target.closest('[data-clear-job-filters]'))return;
  $('#job-student-filter').value='';
  $('#job-day-from').value='';$('#job-day-to').value='';
  state.filter='all';state.page=1;
  $$('[data-filter]').forEach(button=>{const active=button.dataset.filter==='all';button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  updateJobFilterSummary();
  loadJobs().catch(e=>toast(e.message));
});
$('#job-filter-clear')?.addEventListener('click',()=>{
  $('#job-student-filter').value='';$('#job-day-from').value='';$('#job-day-to').value='';
  state.page=1;updateJobFilterSummary();loadJobs().catch(e=>toast(e.message));
});
function setJobFilter(nextFilter) {
  state.filter=nextFilter;state.page=1;
  $$('[data-filter]').forEach(el=>{const active=el.dataset.filter===nextFilter;el.classList.toggle('active',active);el.setAttribute('aria-pressed',String(active));});
  loadJobs().catch(e=>toast(e.message));
}
$$('[data-filter]').forEach(button=>button.addEventListener('click',()=>setJobFilter(button.dataset.filter)));
$$('[data-stat-filter]').forEach(button=>button.addEventListener('click',()=>setJobFilter(button.dataset.statFilter)));
$('#upload-unlink-paper')?.addEventListener('click',()=>{if(!uploadLocked())clearLinkedPaper(true);});
$('#upload-repeat-apply')?.addEventListener('click',()=>{if(!uploadLocked()&&state.lastLinkedPaper)applyLinkedPaper(state.lastLinkedPaper,false);});
$('#upload-repeat-dismiss')?.addEventListener('click',()=>{if(!uploadLocked()){state.lastLinkedPaper=null;renderLinkedPaperBanner();}});
$('.upload-advanced')?.addEventListener('toggle',event=>{if(event.target.open)loadUploadPapers();});
$('#upload-paper-select')?.addEventListener('change',async event=>{
  if(uploadLocked())return;
  const id=event.target.value;
  if(!id){clearLinkedPaper(true);return;}
  const ctx=requestContext();
  try {
    const doc=await api(`/api/papers/${encodeURIComponent(id)}`,{context:ctx});
    if(!contextCurrent(ctx,false)||$('#upload-paper-select')?.value!==id)return;
    applyLinkedPaper(doc,false);
  } catch(error) {
    if(contextCurrent(ctx,false)){toast(error.message);event.target.value=state.linkedPaper?.id||'';}
  }
});
['#job-student-filter','#job-day-from','#job-day-to'].forEach(selector=>$(selector).addEventListener('change',()=>{state.page=1;updateJobFilterSummary();loadJobs().catch(e=>toast(e.message));}));
$('#job-pagination').addEventListener('click',event=>{const button=event.target.closest('[data-job-page]');if(button&&!button.disabled){state.page=Number(button.dataset.jobPage);loadJobs().catch(e=>toast(e.message));}});
$('#upload-cancel').addEventListener('click',()=>state.uploadXHR?.abort());
$('#upload-check').addEventListener('click',checkSubmission);
$('#upload-release').addEventListener('click',releaseSubmission);
function openStudentDialog(student = null) {
  const form=$("#student-form"),title=$("#student-dialog-title"),submitBtn=form.querySelector('button[type=submit]');
  form.reset();
  if(student){
    form.dataset.editId=student.id;
    if(title)title.textContent='编辑学生档案';
    if(submitBtn)submitBtn.textContent='保存修改';
    $("#student-name").value=student.name||'';
    if($("#student-grade")&&student.grade)$("#student-grade").value=student.grade;
  } else {
    delete form.dataset.editId;
    if(title)title.textContent='新建学生';
    if(submitBtn)submitBtn.textContent='保存学生';
  }
  $("#student-error").textContent="";$("#student-error").hidden=false;$("#student-dialog").showModal();
}
for(const id of ["#add-student","#add-student-page"])$(id).addEventListener("click",()=>openStudentDialog(null));
$("#student-form").addEventListener("submit",async event=>{
  event.preventDefault();const ctx=requestContext(),button=event.target.querySelector('button[type=submit]');button.disabled=true;$("#student-error").textContent="";
  const editId=event.target.dataset?.editId||"";
  try {
    if(editId){
      const updated=await api(`/api/students/${encodeURIComponent(editId)}`,{method:"PUT",body:JSON.stringify({name:$("#student-name").value,grade:$("#student-grade").value}),context:ctx});
      await loadStudents();
      if(!contextCurrent(ctx,false))return;
      if(state.history?.studentId===editId){
        state.history.items=(state.history.items||[]).map(item=>({...item,student_name:updated.name,grade:updated.grade}));
      }
      if(state.analytics?.studentId===editId&&state.analytics.data?.student){
        state.analytics.data={...state.analytics.data,student:{...state.analytics.data.student,name:updated.name,grade:updated.grade}};
      }
      state.jobs=(state.jobs||[]).map(item=>item.student_id===editId?{...item,student_name:updated.name,grade:updated.grade}:item);
      if(typeof updateUploadSummary==='function')updateUploadSummary();
      if(state.history?.studentId===editId&&typeof renderHistoryView==='function')renderHistoryView();
      if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.markStale();
      delete event.target.dataset.editId;
      $("#student-dialog").close();toast("学生档案已更新");
    } else {
      const value=await api("/api/students",{method:"POST",body:JSON.stringify({name:$("#student-name").value,grade:$("#student-grade").value}),context:ctx});
      const applied=await loadStudents();
      if(!contextCurrent(ctx,false))return;
      if(applied&&!(typeof uploadLocked==='function'&&uploadLocked())){$("#student-select").value=value.id;state.submitKey="";}
      updateUploadSummary();$("#student-dialog").close();toast("学生已创建");
    }
  }catch(e){$("#student-error").textContent=e.message;$("#student-error").hidden=false;}finally{button.disabled=false;}
});
["#photo-input","#camera-input"].forEach(selector=>$(selector).addEventListener("change",event=>{addPhotos([...event.target.files]);event.target.value="";}));
$("#upload-form").addEventListener("keydown",event=>{
  const picker=event.target.closest('.upload-pick-actions label[for]');
  if(!picker||!['Enter',' '].includes(event.key))return;
  event.preventDefault();
  if(!uploadLocked())picker.click();
});
  ["#student-select","#assignment-day"].forEach(selector=>$(selector).addEventListener("change",updateUploadSummary));
$('#original-input').addEventListener('change',event=>{addOriginals([...event.target.files]);event.target.value='';});
$('#original-list').addEventListener('click',event=>{
  const preview=event.target.closest('[data-preview-original]');if(preview){const item=state.originals[Number(preview.dataset.previewOriginal)];showPreview(item.url,(item.pdf?'PDF内部第1页 · ':'')+item.file.name);return;}
  if(uploadLocked())return;
  const retry=event.target.closest('[data-preview]');
  if(retry){queuePreview(state.originals[Number(retry.dataset.preview)]);renderOriginals(false);return;}
  const remove=event.target.closest('[data-remove-original]');if(!remove)return;
  const i=Number(remove.dataset.removeOriginal),item=state.originals[i];discardPhoto(item);state.originals.splice(i,1);
  state.files.forEach(file=>{if(file.source===i){file.source=null;file.sourcePage=1;}else if(Number.isInteger(file.source)&&file.source>i)file.source--;});
  state.submitKey='';renderOriginals();
});
$('#material-mapping').addEventListener('change',event=>{
  if(uploadLocked())return;
  const file=event.target.dataset.sourceFile,page=event.target.dataset.sourcePage;
  if(file!==undefined){state.files[Number(file)].source=event.target.value===''?null:Number(event.target.value);state.files[Number(file)].sourcePage=1;renderMapping();}
  if(page!==undefined){state.files[Number(page)].sourcePage=Number(event.target.value);renderMapping();}
  state.submitKey='';
});
$('#material-mapping').addEventListener('click',event=>{const button=event.target.closest('[data-mapping-preview]');if(button){const item=state.files[Number(button.dataset.mappingPreview)],source=state.originals[item.source];showPreview(source.pages[item.sourcePage-1].preview,`PDF内部第${item.sourcePage}页 · ${source.file.name}`);}});
$("#dropzone").addEventListener("dragover",event=>event.preventDefault());
$("#dropzone").addEventListener("drop",event=>{event.preventDefault();addPhotos([...event.dataTransfer.files]);});
$("#photo-list").addEventListener("click",event=>{
  const view=event.target.closest('[data-view-photo]');if(view){const item=state.files[Number(view.dataset.viewPhoto)];showPreview(item.url,`作业第${Number(view.dataset.viewPhoto)+1}页 · ${item.file.name}`);return;}
  if(uploadLocked())return;
  const retry=event.target.closest('[data-preview]');
  if(retry){queuePreview(state.files[Number(retry.dataset.preview)]);renderPhotos(false);return;}
  const remove=event.target.closest('[data-remove-photo]'),move=event.target.closest('[data-move-photo]');
  if(!remove&&!move)return; // Preserve the native details toggle; only rebuild after a real edit.
  if(remove){const i=Number(remove.dataset.removePhoto);discardPhoto(state.files[i]);state.files.splice(i,1);}
  if(move){const i=Number(move.dataset.movePhoto),j=i+Number(move.dataset.direction);if(j<0||j>=state.files.length)return;[state.files[i],state.files[j]]=[state.files[j],state.files[i]];}
  $('#photo-list').querySelectorAll('.photo-actions[open]').forEach(menu=>menu.open=false);
   state.submitKey="";renderPhotos();
});
$("#upload-form").addEventListener("input",()=>{if(!uploadLocked())state.submitKey="";});
async function submitUpload(event) {
  event.preventDefault();if(state.uploading||state.submission?.checking)return;
  if(!state.files.length){toast("请先选择作业照片");return;}
  if(!state.apiConfigured){toast(state.user?.is_admin?"请先在「模型配置」中填写并保存 API 密钥":"尚未配置模型 API，请联系管理员在模型配置中设置");return;}
  const student=state.students.find(s=>s.id===$("#student-select").value);
  if(!student){toast("请选择学生");return;}
  const mapped=state.files.filter(x=>Number.isInteger(x.source));
  if(!state.submission) {
    if(state.originals.length&&!mapped.length){toast('请选择至少一张作业对应的原题，或移除未使用的原题文件');return;}
    if(state.originals.some(x=>x.pdf&&!x.pageCount)){toast('请先完成 PDF 预览，或移除预览失败的原题');return;}
    if(state.originals.reduce((sum,x)=>sum+(x.pdf?x.pageCount:1),0)>10){toast('原题展开后超过10页，请减少文件');return;}
    if(!(await (typeof askConfirm==='function'?askConfirm(`确认提交${student.name}的作业？\n${$('#assignment-day').value} · ${state.files.length}张作业 · ${mapped.length}张有原题对照`,{title:'确认提交批改',okLabel:'提交批改'}):confirm(`确认提交${student.name}的作业？\n${$('#assignment-day').value} · ${state.files.length}张作业 · ${mapped.length}张有原题对照`))))return;
    state.submitKey ||= createSubmitKey();
    const form=new FormData();form.append('student_id',student.id);form.append('day',$('#assignment-day').value);form.append('reference',$('#reference').value);form.append('submit_key',state.submitKey);
    state.files.forEach(x=>form.append('files',x.file));state.originals.forEach(x=>form.append('original_files',x.file));
    form.append('material_map',JSON.stringify(state.files.map(x=>Number.isInteger(x.source)?{file_index:x.source,page:state.originals[x.source].pdf?x.sourcePage:1}:null)));
    state.submission={key:state.submitKey,form,uncertain:false,checking:false};
  } else if(!(await (typeof askConfirm==='function'?askConfirm('使用完全相同的照片、学生、日期和提交键重试？已受理时会返回原任务，不会另建一份。',{title:'重试同一提交',okLabel:'继续重试'}):confirm('使用完全相同的照片、学生、日期和提交键重试？已受理时会返回原任务，不会另建一份。'))))return;
  const submission=state.submission,ctx=requestContext();
  state.uploading=true;updateUploadState();showUploadProgress('开始上传，请保持页面打开…',0);
  try{const job=await uploadWithProgress(submission.form);await completeUpload(job,submission,ctx);}
  catch(error){
    if(state.submission!==submission)return;
    const rejected=error.status>=400&&error.status<500&&error.status!==401;
    if(rejected&&!submission.uncertain)state.submission=null;
    else submission.uncertain=true;
    toast(error.message);showUploadProgress(error.message);
  } finally {if(state.submission===submission||!state.submission){state.uploading=false;updateUploadState();}}
}
$("#upload-form").addEventListener("submit",event=>submitUpload(event).catch(error=>toast(`提交未完成：${error.message}`)));
$("#review-view").addEventListener("input",event=>{
  // Reading/navigation/diagram-display UI must not mark the student's grading draft as edited.
  if(['review-jump-select','mobile-review-select'].includes(event.target.id)||event.target.matches?.('[data-diagram-kind]'))return;
  if(event.target.id==="feedback")state.feedbackDirty=true;else if(event.target.matches("input,textarea,select")){state.dirty=true;state.inkOnly=false;}
  if(event.target.dataset.field){
    (typeof scheduleTextPreview==='function'?scheduleTextPreview:updateTextPreview)(event.target);
    const card=event.target.closest('[data-question]');
    markQuestionChanged(Number(card.dataset.question),event.target.dataset.field,event.target.value);
  }else if(event.target.dataset.warningText){
    const text=event.target.dataset.warningText,value=event.target.value;
    $$('[data-warning-index]').filter(select=>select.dataset.warningText===text).forEach(select=>select.value=value);
    if(value==='on_confirm')delete state.job.result.warning_states[text];else state.job.result.warning_states[text]=value;
    state.job.result.note_links['warning:'+text].checked=false;
    updateScopedReview();
  }else if(event.target.closest('[data-note-key]')){
    const result=collectReview().result,row=event.target.closest('[data-note-key]');
    result.note_links[row.dataset.noteKey].checked=false;
    state.job.result.note_links=result.note_links;state.job.result.warning_states=result.warning_states;
    row.querySelector('.note-question-links').hidden=result.note_links[row.dataset.noteKey].scope!=='questions';
    if(result.note_links[row.dataset.noteKey].scope==='questions')renderNoteQuestions(row);
    updateScopedReview();
  }
  if(['warnings','observations'].includes(event.target.id)){
    const result=collectReview().result;state.job.result.note_links=result.note_links;state.job.result.warning_states=result.warning_states;
    state.job.result.observations=result.observations;state.job.result.warnings=result.warnings;
    $('#note-review-list').innerHTML=noteEditorHTML(result);updateScopedReview();
  }
  updateReviewActions();
  clearTimeout(state.draftTimer);state.draftTimer=setTimeout(persistDraft,300);
});
$("#review-view").addEventListener("change",event=>{
  if(event.target.id==='review-jump-select'||event.target.id==='mobile-review-select'){jumpToReviewQuestion(Number(event.target.value));return;}
  updateReviewActions();
});
$("#review-view").addEventListener("pointerdown",event=>{
  if(event.target.closest('[data-math-symbol]'))event.preventDefault();
});
$("#review-view").addEventListener('toggle',event=>{
  if(event.target.matches('.question-editor')&&event.target.open)renderQuestionEditor(event.target.closest('[data-question]'));
  if(event.target.matches('.other-questions')&&event.target.open)renderQuestionSummaries(event.target);
  if(event.target.matches('.question-card')&&event.target.open){
    mountQuestionCrop(event.target);
    const reading=event.target.querySelector('[data-question-reading]');
    if(reading&&!reading.innerHTML)reading.innerHTML=questionReadingHTML(state.job.result.questions[Number(event.target.dataset.question)],true);
  }
  if(event.target.matches('[data-completed-page]'))readCompletedPage(event.target);
  if(event.target.matches('[data-note-association]')&&event.target.open)renderNoteQuestions(event.target.closest('[data-note-key]'));
},true);
$("#review-view").addEventListener("click",async event=>{
  try{
    const mobileStage=event.target.closest('button[data-mobile-stage]');
    if(mobileStage){
      if(state.actionPending||busyStates.has(state.job?.status))return;
      setMobileReviewStage(mobileStage.dataset.mobileStage);return;
    }
    const mobileStep=event.target.closest('[data-mobile-step]');
    if(mobileStep){
      if(state.actionPending||busyStates.has(state.job.status))return;
      const count=state.job.result.questions.length;
      jumpToReviewQuestion((Number($('#review-view').dataset.reviewNavIndex??0)+Number(mobileStep.dataset.mobileStep)+count)%count);
      return;
    }
    const copyQ=event.target.closest('[data-copy-question]');
    if(copyQ){
      const index=Number(copyQ.closest('[data-question]')?.dataset.question);
      const q=state.job?.result?.questions?.[index];
      if(!q||typeof AutoGradeStudyBridge==='undefined')return;
      const text=AutoGradeStudyBridge.formatReviewExplanationCopy(q,state.job?.student_name||'');
      const ok=await AutoGradeStudyBridge.copyText(text);
      AutoGradeStudyBridge.reportCopy(copyQ,ok,'已复制','复制失败');
      toast(ok?'本题讲解已复制，可直接粘贴给家长':'自动复制受限，请手动选择文字复制');
      return;
    }
    const edit=event.target.closest('[data-edit-question]');if(edit){event.preventDefault();await editQuestionText(Number(edit.dataset.editQuestion));return;}
    const reload=event.target.closest('[data-reload-page]');if(reload){await readCompletedPage(reload.closest('[data-completed-page]'));return;}
    const discard=event.target.closest('[data-discard-draft]');if(discard){const jobId=state.conflictDraft?.jobId;state.conflictDraft=null;if(jobId)AutoGradeDrafts.remove(state.user.user_id,jobId);$('#draft-conflict').remove();return;}
    const symbol=event.target.closest('[data-math-symbol]');if(symbol){insertMathSymbol(symbol);return;}
    const inlineToggle=event.target.closest('[data-toggle-inline-photo]');if(inlineToggle){setInlinePhotoOpen(!inlinePhotoOpen);return;}
    const inlineZoom=event.target.closest('[data-inline-zoom]');if(inlineZoom){const idx=inlineZoomLevels.indexOf(inlinePhotoZoom);inlinePhotoZoom=inlineZoomLevels[Math.min(2,Math.max(0,idx+Number(inlineZoom.dataset.inlineZoom)))];applyInlineZoom();requestAnimationFrame(centerInlineRegion);return;}
    const inlineRegion=event.target.closest('[data-inline-region]');if(inlineRegion){jumpToReviewQuestion(Number(inlineRegion.dataset.inlineRegion));return;}
    const inlineEnlarge=event.target.closest('[data-inline-enlarge]');if(inlineEnlarge){const index=Number($('#review-view').dataset.reviewNavIndex??0),q=state.job.result.questions[index];const photo=AutoGradeInlineImage.photoForQuestion(state.job.photos,q);if(photo<0)throw new Error('未找到对应作业照片');await openImage(photo,index);return;}
    const ink=event.target.closest('[data-redpen-question]');
    if(ink){const index=Number(ink.dataset.redpenQuestion),q=state.job.result.questions[index],photo=state.job.photos.findIndex(photo=>photo.page===q.page);if(photo<0)throw new Error('未找到对应作业照片');await openImage(photo,index);return;}
    const summary=event.target.closest('.question-card > summary');if(summary){const card=summary.closest('[data-question]');if(card){const index=Number(card.dataset.question);$('#review-view').dataset.reviewNavIndex=String(index);syncMobileReviewFlow();syncInlinePhoto(index);}return;}
    const note=event.target.closest('[data-edit-note]');
    if(note){
      if(isMobileReview())setMobileReviewStage('notes');
      const row=$$('[data-note-key]').find(item=>item.dataset.noteKey===note.dataset.editNote);
      if(!row)return;
      const panel=$('.review-secondary-details'),records=$('#review-records');
      panel.open=true;
      records.open=true;
      // Native details elements must lay out before the target can scroll into view.
      requestAnimationFrame(()=>{
        if(!row.isConnected||!panel.open||!records.open)return;
        row.scrollIntoView({block:'center'});
        row.querySelector('[data-warning-index], [data-note-use]').focus({preventScroll:true});
      });
      return;
    }
    const step=event.target.closest('[data-review-step]');
    if(step){if(state.actionPending||busyStates.has(state.job.status))return;const count=state.job.result.questions.length;const current=Number($('#review-jump-select')?.value||0);jumpToReviewQuestion((current+Number(step.dataset.reviewStep)+count)%count);return;}
    const nextPriority=event.target.closest('[data-review-next-priority]');
    if(nextPriority){if(state.actionPending||busyStates.has(state.job.status))return;const current=Number($('#review-jump-select')?.value||0);const next=AutoGradeNavigation.nextPriority(state.job.result.questions,current);if(next!==null)jumpToReviewQuestion(next);return;}
    const openAllPhotos=event.target.closest('[data-open-all-photos]');
    if(openAllPhotos){if(state.job.photos.length){openAllPhotos.closest('details')?.removeAttribute('open');await openImage(0,null,false,false);}return;}
    const add=event.target.closest('[data-add-question]');if(add){if(state.actionPending||busyStates.has(state.job.status))return;$('#question-page').innerHTML=state.job.photos.map(p=>`<option value="${p.page}">第${p.page}页</option>`).join('');$('#question-number').value='';$('#question-error').textContent='';$('#question-dialog').showModal();return;}
    const remove=event.target.closest('[data-delete-question]');
    if(remove){
      if(state.actionPending||busyStates.has(state.job.status))return;
      if(state.job.result.questions.length===1){toast('至少保留一道题；无法识别的内容可标为无法判定');return;}
      const index=Number(remove.dataset.deleteQuestion),q=state.job.result.questions[index];
      const removeMessage=`删除第${q.page}页的「${q.number}」？只删除本题批改记录，作业照片会保留；保存后才生效。`;
      if(await (typeof askConfirm==='function'?askConfirm(removeMessage,{title:'删除题目记录',okLabel:'删除'}):confirm(removeMessage))){
        editQuestionList(questions=>questions.splice(index,1));
        jumpToReviewQuestion(Number($('#review-view').dataset.reviewNavIndex));
        toast('已移除本题，保存后生效；作业照片保留。');
      }
      return;
    }
    const mobileSave=event.target.closest('[data-mobile-save]');
    if(mobileSave){await action('save-all',mobileSave);return;}
    const button=event.target.closest('[data-action]');if(button){await action(button.dataset.action,button);return;}
    const original=event.target.closest('[data-original-id]');if(original){const index=state.job.materials.findIndex(m=>m.id===original.dataset.originalId);if(index>=0)await openImage(index,null,false,true);return;}
    const photo=event.target.closest('[data-image-page]');if(photo){const p=state.job.photos[Number(photo.dataset.imagePage)];if(inlinePhotoSupported()&&p&&state.job.result){const index=state.job.result.questions.findIndex(q=>q.page===p.page);if(index>=0){setInlinePhotoOpen(true);jumpToReviewQuestion(index);return;}}await openImage(Number(photo.dataset.imagePage));return;}
    const q=event.target.closest('[data-image-question],[data-crop-question]');if(q){const i=Number(q.dataset.imageQuestion??q.dataset.cropQuestion);const photoIndex=AutoGradeInlineImage.photoForQuestion(state.job.photos,state.job.result.questions[i]);if(photoIndex<0)throw new Error('未找到对应作业照片');if(q.dataset.cropQuestion!==undefined){await prepareCrop(photoIndex,i);return;}if(!q.classList.contains('question-crop')&&inlinePhotoSupported()){setInlinePhotoOpen(true);jumpToReviewQuestion(i);return;}await openImage(photoIndex,i);}
  }catch(e){toast(e.message);}
});
$('#question-form').addEventListener('submit',async event=>{
  event.preventDefault();if(state.actionPending||busyStates.has(state.job?.status))return;
  $('#question-error').textContent='';
  const page=Number($('#question-page').value),number=$('#question-number').value.trim();
  if(!number||!state.job.photos.some(p=>p.page===page))return;
  if(state.job.result.questions.filter(q=>q.page===page).length>=200){$('#question-error').textContent='每页最多200题，请拆分作业页';$('#question-error').hidden=false;return;}
  const ctx=requestContext();
  editQuestionList(questions=>questions.push({page,number,question:'',student_answer:'',expected_answer:'',status:'uncertain',explanation:'',knowledge_point:'',bbox:null,bbox_source:'teacher',anchor_ids:[],source_match:'not_provided'}));
  $('#question-dialog').close();
  const addedIndex=state.job.result.questions.length-1;
  jumpToReviewQuestion(addedIndex);
  const card=$(`[data-question="${addedIndex}"]`);
  card.querySelector('.question-editor').open=true;renderQuestionEditor(card);
  card.scrollIntoView({block:'center'});
  await AutoGradeMath.mount(card);
  if(!contextCurrent(ctx)||!card.isConnected)return;
  card.querySelector('math-field:not([hidden]), textarea:not([hidden])')?.focus();
});
function setStudentTab(nextTab, focusTab = false) {
  state.studentTab = nextTab === 'jobs' ? 'jobs' : 'analytics';
  renderHistoryView();
  if (focusTab) {
    const tabBtn = $(`#student-history [data-student-tab="${state.studentTab}"]`);
    tabBtn?.focus({preventScroll:true});
    tabBtn?.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
}
function renderHistoryView() {
  const history=state.history;
  if(!history)return;
  const student=state.students.find(s=>s.id===history.studentId);
  if(!student)return;
  const items=history.items||[],total=history.total||0,page=history.page||1;
  const container=$('#student-history');
  container.hidden=false;
  container.dataset.studentId=student.id;
  container.setAttribute('aria-busy',String(state.actionPending));
  if(typeof AutoGradeStudentAnalytics!=='undefined'){
    const ana=state.analytics?.studentId===student.id?state.analytics:null;
    container.innerHTML=AutoGradeStudentAnalytics.drawerHTML({
      student,
      tab:state.studentTab,
      analytics:ana?.data||null,
      analyticsLoading:Boolean(ana?.loading),
      analyticsError:ana?.error||'',
      selectedPoint:state.mistakePoint,
      historyItems:items,
      historyTotal:total,
      historyPage:page,
      jobCardHTML:jobCard,
      paginationHTML:pagination,
      mathHTML:text=>typeof AutoGradeText!=='undefined'?AutoGradeText.mixedHTML(text||''):escapeHTML(text),
    });
    container.querySelectorAll('[data-student-panel]').forEach(panel=>{
      panel.addEventListener('beforematch',()=>{
        const targetTab=panel.dataset.studentPanel;
        if(targetTab&&targetTab!==state.studentTab)setStudentTab(targetTab,false);
      });
    });
    return;
  }
  container.innerHTML=`<div class="student-history-heading"><h2 tabindex="-1">${escapeHTML(student.name)}的作业记录</h2><button type="button" class="text-button" id="close-history">收起</button></div><div class="job-grid">${items.length?items.map(jobCard).join(''):'<div class="empty-state"><p class="muted">尚未关联作业。</p></div>'}</div><nav class="job-pagination" aria-label="学生作业分页" ${total<=30?'hidden':''}>${pagination(page,total,'data-history-page')}</nav>`;
}
function renderAnalyticsPanel(restorePointFocus = false) {
  const history=state.history;
  if(!history||typeof AutoGradeStudentAnalytics==='undefined')return false;
  const container=$('#student-history');
  if(!container||container.hidden||container.dataset.studentId!==history.studentId)return false;
  const panel=$('#student-panel-analytics');
  if(!panel)return false;
  const ana=state.analytics?.studentId===history.studentId?state.analytics:null;
  panel.innerHTML=AutoGradeStudentAnalytics.analyticsPanelBodyHTML({
    analytics:ana?.data||null,
    loading:Boolean(ana?.loading),
    error:ana?.error||'',
    selectedPoint:state.mistakePoint,
    mathHTML:text=>typeof AutoGradeText!=='undefined'?AutoGradeText.mixedHTML(text||''):escapeHTML(text),
  });
  const tabBtn=$('#student-tab-analytics');
  if(tabBtn){
    const mistakeCount=ana?.data?.mistakes?.length;
    const badgeHTML=Number.isInteger(mistakeCount)?` <span class="tab-count">${mistakeCount}</span>`:'';
    tabBtn.innerHTML=`学情与错题本${badgeHTML}`;
  }
  if(restorePointFocus){
    const match=[...panel.querySelectorAll('[data-mistake-point]')].find(btn=>(btn.dataset.mistakePoint||'')===(state.mistakePoint||''));
    match?.focus({preventScroll:true});
  }
  return true;
}
async function loadStudentAnalytics(studentId) {
  const ctx=requestContext(),serial=++state.analyticsRequest;
  state.analytics={studentId,data:state.analytics?.studentId===studentId?state.analytics.data:null,loading:true,error:''};
  if(state.history?.studentId===studentId&&!renderAnalyticsPanel())renderHistoryView();
  try {
    const data=await api(`/api/students/${encodeURIComponent(studentId)}/analytics`,{context:ctx});
    if(!contextCurrent(ctx,false)||state.route!=='#students'||serial!==state.analyticsRequest)return;
    state.analytics={studentId,data,loading:false,error:''};
    if(state.mistakePoint&&!(data.weak_points||[]).some(w=>w.knowledge_point===state.mistakePoint))state.mistakePoint='';
    if(state.history?.studentId===studentId&&!renderAnalyticsPanel())renderHistoryView();
  } catch(error) {
    if(!contextCurrent(ctx,false)||state.route!=='#students'||serial!==state.analyticsRequest)return;
    state.analytics={studentId,data:null,loading:false,error:error.message||'学情加载失败'};
    if(state.history?.studentId===studentId&&!renderAnalyticsPanel())renderHistoryView();
  }
}
async function loadHistory(studentId,page=1,focusTitle=false) {
  const student=state.students.find(s=>s.id===studentId);if(!student)return;
  const ctx=requestContext(),serial=++state.historyRequest;state.history={studentId,page,items:state.history?.studentId===studentId?state.history.items:[],total:state.history?.studentId===studentId?state.history.total:0};
  const value=await api(`/api/jobs?filter=all&student_id=${encodeURIComponent(studentId)}&page=${page}&page_size=30`,{context:ctx});
  if(!contextCurrent(ctx,false)||state.route!=='#students'||serial!==state.historyRequest)return;
  if(!value.items.length&&page>1&&page>Math.ceil(value.total/30))return loadHistory(studentId,Math.max(1,Math.ceil(value.total/30)),focusTitle);
  state.history={studentId,page,items:value.items,total:value.total};
  if(typeof renderHistoryView==='function')renderHistoryView();
  if(focusTitle)$('#student-history h2')?.focus({preventScroll:true});
}
$('#students-list').addEventListener('click',async event=>{
  try {
    const edit=event.target.closest('[data-edit-student]');
    if(edit){
      const student=state.students.find(s=>s.id===edit.dataset.editStudent);
      edit.closest('details')?.removeAttribute('open');
      if(student&&typeof openStudentDialog==='function')openStudentDialog(student);
      return;
    }
    const history=event.target.closest('[data-student-history]');
    if(history){
      const studentId=history.dataset.studentHistory;
      if(state.history?.studentId!==studentId){state.studentTab='analytics';state.mistakePoint='';}
      const jobsPromise=loadHistory(studentId,1,true);
      if(typeof loadStudentAnalytics==='function')loadStudentAnalytics(studentId);
      await jobsPromise;
      if(state.route==='#students'){const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;$('#student-history').scrollIntoView({behavior:reduced?'auto':'smooth'});}
      return;
    }
    const remove=event.target.closest('[data-delete-student]');
    if(remove&&(typeof askConfirm==='function'?await askConfirm('删除学生档案及其全部作业、照片和历史记录？此操作不能撤销。',{title:'删除学生档案',okLabel:'删除档案'}):confirm('删除学生档案及其全部作业、照片和历史记录？此操作不能撤销。'))){
      const ctx=requestContext();await api(`/api/students/${remove.dataset.deleteStudent}`,{method:'DELETE',context:ctx});
      if(!contextCurrent(ctx,false))return;
      state.historyRequest++;state.analyticsRequest++;state.history=null;state.analytics=null;state.mistakePoint='';
      if($('#student-history')){$('#student-history').hidden=true;delete $('#student-history').dataset.studentId;$('#student-history').replaceChildren();}
      await loadStudents();await loadJobs();updateJobFilterSummary();updateUploadSummary();if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.markStale();toast('档案已删除');
    }
  }catch(error){toast(error.message);}
});
$('#student-history').addEventListener('click',async event=>{
  const tabBtn=event.target.closest('[data-student-tab]');
  if(tabBtn){setStudentTab(tabBtn.dataset.studentTab,true);return;}
  const editBtn=event.target.closest('[data-edit-student]');
  if(editBtn){const student=state.students.find(s=>s.id===editBtn.dataset.editStudent);if(student)openStudentDialog(student);return;}
  const pointBtn=event.target.closest('[data-mistake-point]');
  if(pointBtn){state.mistakePoint=pointBtn.dataset.mistakePoint||'';if(!renderAnalyticsPanel(true))renderHistoryView();return;}
  const retryBtn=event.target.closest('[data-retry-analytics]');
  if(retryBtn&&state.history?.studentId){loadStudentAnalytics(state.history.studentId);return;}
  const copyMistakes=event.target.closest('[data-copy-mistakes]');
  if(copyMistakes&&typeof AutoGradeStudentAnalytics!=='undefined'&&typeof AutoGradeStudyBridge!=='undefined'){
    const student=state.students.find(s=>s.id===state.history?.studentId);
    const anaData=state.analytics?.studentId===student?.id?state.analytics.data:null;
    const mistakes=anaData?.mistakes||[];
    const weakPoints=anaData?.weak_points||[];
    const activePoint=weakPoints.some(w=>w.knowledge_point===state.mistakePoint)?state.mistakePoint:'';
    if(activePoint!==state.mistakePoint)state.mistakePoint=activePoint;
    const text=AutoGradeStudentAnalytics.formatMistakeBookCopy(student,mistakes,activePoint);
    const ok=await AutoGradeStudyBridge.copyText(text);
    AutoGradeStudyBridge.reportCopy(copyMistakes,ok,'已复制','复制失败');
    toast(ok?'错题清单已复制，可直接粘贴到微信发给家长':'自动复制受限，请手动复制');
    return;
  }
  const remove=event.target.closest('[data-delete-job]');
  if(remove){await deleteJobFromList(remove.dataset.deleteJob,{fromHistory:true});return;}
  if(event.target.id==='close-history'){
    const studentId=state.history?.studentId;
    state.history=null;state.analytics=null;state.mistakePoint='';state.historyRequest++;state.analyticsRequest++;
    if($('#student-history')){$('#student-history').hidden=true;delete $('#student-history').dataset.studentId;$('#student-history').replaceChildren();}
    if(studentId)$(`[data-student-history="${studentId}"]`)?.focus({preventScroll:true});
    return;
  }
  const button=event.target.closest('[data-history-page]');if(button&&!button.disabled&&state.history)loadHistory(state.history.studentId,Number(button.dataset.historyPage)).catch(e=>toast(e.message));
});
$('#student-history').addEventListener('keydown',event=>{
  const tab=event.target.closest('[role="tab"]');
  if(!tab)return;
  const tabs=[...$('#student-history').querySelectorAll('[role="tab"]')];
  const idx=tabs.indexOf(tab);
  if(idx<0)return;
  let nextIdx=-1;
  if(event.key==='ArrowRight')nextIdx=(idx+1)%tabs.length;
  else if(event.key==='ArrowLeft')nextIdx=(idx-1+tabs.length)%tabs.length;
  else if(event.key==='Home')nextIdx=0;
  else if(event.key==='End')nextIdx=tabs.length-1;
  if(nextIdx>=0){
    event.preventDefault();
    setStudentTab(tabs[nextIdx].dataset.studentTab,true);
  }
});
$$('[data-close]').forEach(button=>button.addEventListener("click",()=>$("#"+button.dataset.close).close()));
$("#zoom-in").addEventListener("click",()=>{zoom=Math.min(4,zoom+.5);$("#image-stage").style.width=`${zoom*100}%`;sizeCanvas();if(!cropEnabled)focusRegion();});
$("#zoom-out").addEventListener("click",()=>{zoom=Math.max(1,zoom-.5);$("#image-stage").style.width=`${zoom*100}%`;sizeCanvas();if(!cropEnabled)focusRegion();});
async function imageOperation(kind) {
  if(state.actionPending||busyStates.has(state.job?.status)||state.dirty||state.feedbackDirty||imageIsOriginal)return;
  if(kind!=='locate'&&(!cropSelection||imageQuestion===null))return;
  const ctx=requestContext(),photoId=imagePhoto.id,index=imageQuestion;
  const bbox=cropSelection?{...cropSelection,width:Math.min(cropSelection.width,1-cropSelection.x),height:Math.min(cropSelection.height,1-cropSelection.y)}:null;
  const body=kind==='locate'?{revision:state.job.revision,photo_id:photoId}:{revision:state.job.revision,photo_id:photoId,question_index:index,...(kind==='location'?{bbox}:bbox)};
  state.actionPending=true;updateReviewActions();renderRegions();
  $('#crop-submit').disabled=true;$('#location-submit').disabled=true;
  try {
    const job=await api(`/api/jobs/${ctx.jobId}/${kind}`,{method:kind==='location'?'PUT':'POST',body:JSON.stringify(body),timeout:kind==='location'?30000:240000,context:ctx});
    if(!applyJob(job,ctx))return;
    renderReview();
    if(kind==='crop'){$('#image-dialog').close();toast(job.result.questions.some(needsQuestionReview)?'重识别已更新，请处理剩余无法判定的题目':'重识别已有判定，可以直接生成回复');}
    else {selectImageQuestion(index);toast(kind==='location'?'位置已保存，没有调用 API':'本页位置已更新，请核对，老师标记已保留');}
  } catch(error) {
    if(contextCurrent(ctx)) {
      try {const job=await api(`/api/jobs/${ctx.jobId}`,{context:ctx});if(applyJob(job,ctx))renderReview();}catch{/* Keep the previous answers; never retry a paid operation automatically. */}
      toast(error.message,{error:true});
    }
  } finally {
    if(contextCurrent(ctx,false)){state.actionPending=false;updateReviewActions();updateReviewJump();if($('#image-dialog').open){renderRegions();$('#crop-submit').disabled=busyStates.has(state.job.status);$('#location-submit').disabled=busyStates.has(state.job.status);}}
  }
}
$('#page-locate').addEventListener('click',()=>imageOperation('locate'));
$('#image-step-review').addEventListener('click',event=>{
  const button=event.target.closest('[data-action]');
  if(button&&!button.disabled)action(button.dataset.action,button).catch(reportInkError);
});
$('#red-pen-toggle').addEventListener('click',()=>{
  if(state.actionPending||busyStates.has(state.job.status)||imageQuestion===null||imageIsOriginal)return;
  redPenEnabled=!redPenEnabled;redStrokeDraft=null;
  cropEnabled=false;cropStart=null;cropSelection=null;
  $('#crop-canvas').hidden=true;$('#crop-toggle').classList.remove('active');$('#crop-submit').hidden=true;$('#location-submit').hidden=true;
  $('#image-stage').classList.remove('selecting');$('#image-text-details').open=false;
  updateInkTools();drawRedPen();
});
$('#red-pen-undo').addEventListener('click',()=>{
  if(state.actionPending||busyStates.has(state.job.status))return;
  state.job.result.questions[imageQuestion].red_strokes.pop();
  markInkChanged();updateReviewActions();drawRedPen();persistDraft();
});
$('#red-pen-canvas').addEventListener('pointerdown',event=>{
  if(!redPenEnabled||redStrokeDraft||state.actionPending||busyStates.has(state.job.status)||!event.isPrimary||event.button!==0)return;
  const q=state.job.result.questions[imageQuestion];
  if((q.red_strokes||[]).length>=50){toast('每题最多保留50笔，可撤销旧笔画后继续');return;}
  const start=pointerPosition(event,event.currentTarget);if(!start)return;
  redStrokeDraft={pointerId:event.pointerId,points:[start]};
  event.currentTarget.setPointerCapture(event.pointerId);event.preventDefault();
});
$('#red-pen-canvas').addEventListener('pointermove',event=>{
  if(!redStrokeDraft||redStrokeDraft.pointerId!==event.pointerId)return;
  const point=pointerPosition(event,event.currentTarget),last=redStrokeDraft.points.at(-1);
  if(!point)return;
  if(Math.hypot((point.x-last.x)*event.currentTarget.clientWidth,(point.y-last.y)*event.currentTarget.clientHeight)<1.5)return;
  // shortcut: resample very long strokes; use segmented strokes for long handwriting.
  if(redStrokeDraft.points.length===500)redStrokeDraft.points=redStrokeDraft.points.filter((_,i)=>i%2===0||i===499);
  redStrokeDraft.points.push(point);drawRedPen();
});
$('#red-pen-canvas').addEventListener('pointerup',event=>{
  if(!redStrokeDraft||redStrokeDraft.pointerId!==event.pointerId)return;
  const point=pointerPosition(event,event.currentTarget);
  if(point){if(redStrokeDraft.points.length<500)redStrokeDraft.points.push(point);else redStrokeDraft.points[499]=point;}
  const q=state.job.result.questions[imageQuestion];
  (q.red_strokes??=[]).push({points:redStrokeDraft.points.map(p=>({x:Number(p.x.toFixed(5)),y:Number(p.y.toFixed(5))}))});
  redStrokeDraft=null;markInkChanged();updateReviewActions();drawRedPen();persistDraft();
});
$('#red-pen-canvas').addEventListener('pointercancel',()=>{redStrokeDraft=null;drawRedPen();});
$('#image-dialog').addEventListener('close',()=>{imageOpenSerial++;redPenEnabled=false;redStrokeDraft=null;});
$('#red-pen-save').addEventListener('click',event=>action('save-all',event.currentTarget).catch(reportInkError));
function showExportPreview(blob, filename, title, notice = '确认图片后下载；手机也可长按图片保存或点“保存或分享”。') {
  if(inkExport){URL.revokeObjectURL(inkExport.url);inkExport=null;}
  const mime=blob.type||(filename.endsWith('.png')?'image/png':'image/jpeg');
  const file=new File([blob],filename,{type:mime}),url=URL.createObjectURL(blob);
  inkExport={url,file,title};
  showPreview(url,title);
  $('#red-export-actions').hidden=false;
  $('#red-export-download').href=url;$('#red-export-download').download=file.name;
  $('#red-export-share').hidden=!navigator.canShare?.({files:[file]});$('#red-export-share').disabled=false;
  $('#red-export-notice').textContent=notice;
}
$('#red-pen-export').addEventListener('click',async()=>{
  if(state.actionPending||busyStates.has(state.job.status)||imageIsOriginal)return;
  const ctx=requestContext(),page=imagePhoto.page,photoId=imagePhoto.id,serial=imageOpenSerial;
  let failure;
  state.actionPending=true;updateReviewActions();
  try{
    if(state.dirty){await saveReview(false);if(contextCurrent(ctx))syncSavedReview();}
    if(!contextCurrent(ctx)||!$('#image-dialog').open||imageOpenSerial!==serial||imagePhoto.id!==photoId)return;
    const blob=await AutoGradeRedPen.exportImage($('#full-image'),state.job.result.questions,page);
    if(!contextCurrent(ctx)||!$('#image-dialog').open||imageOpenSerial!==serial||imagePhoto.id!==photoId)return;
    $('#image-dialog').close();
    showExportPreview(blob,`第${page}页-红笔批注.jpg`,`第${page}页 · 红笔批注图`,'确认圈注位置后下载；手机也可长按图片保存。');
  }catch(error){failure=error;}
  finally{if(contextCurrent(ctx,false)){state.actionPending=false;updateReviewActions();updateReviewJump();persistDraft();if(failure)reportInkError(failure);}}
});
$('#red-export-share').addEventListener('click',async event=>{
  const exported=inkExport,button=event.currentTarget;
  if(!exported)return;
  button.disabled=true;
  try{await navigator.share({files:[exported.file],title:exported.title||'作业批注与图解'});}
  catch(error){if(error.name!=='AbortError'&&inkExport===exported)$('#red-export-notice').textContent='系统分享暂不可用，请点“下载图片”或长按图片保存。';}
  finally{if(inkExport===exported)button.disabled=false;}
});
$('#preview-dialog').addEventListener('close',()=>{if(inkExport){URL.revokeObjectURL(inkExport.url);inkExport=null;}$('#red-export-actions').hidden=true;});
$("#crop-toggle").addEventListener("click",()=>prepareCrop(state.job.photos.findIndex(p=>p.id===imagePhoto.id),imageQuestion,true).catch(reportInkError));
$("#full-image").addEventListener("load",()=>{if(!state.job||!$('#image-dialog').open)return;sizeCanvas();if(!cropEnabled)focusRegion();});
$("#image-page-select")?.addEventListener('change',event=>{
  const idx=Number(event.target.value);
  if(state.actionPending||!state.job?.photos?.[idx]){event.target.value=String(Math.max(0,state.job?.photos?.findIndex(p=>p.id===imagePhoto?.id)??0));return;}
  openImage(idx,null,false,false).catch(reportInkError);
});
$("#image-question-select").addEventListener('change',event=>selectImageQuestion(Number(event.target.value)));
$("#question-regions").addEventListener('click',event=>{const box=event.target.closest('[data-region-question]');if(box)selectImageQuestion(Number(box.dataset.regionQuestion));});
$("#crop-canvas").addEventListener("pointerdown",event=>{if(!cropEnabled||state.actionPending)return;const pos=pointerPosition(event);if(!pos)return;cropStart=pos;event.target.setPointerCapture(event.pointerId);event.preventDefault();});
$("#crop-canvas").addEventListener("pointermove",event=>{if(!cropStart)return;const end=pointerPosition(event);if(!end)return;cropSelection={x:Math.min(cropStart.x,end.x),y:Math.min(cropStart.y,end.y),width:Math.abs(cropStart.x-end.x),height:Math.abs(cropStart.y-end.y)};drawSelection();});
$("#crop-canvas").addEventListener("pointerup",()=>{cropStart=null;const hidden=!cropSelection||cropSelection.width<.01||cropSelection.height<.01;$("#crop-submit").hidden=hidden;$("#location-submit").hidden=hidden;});
$("#crop-canvas").addEventListener("pointercancel",()=>{cropStart=null;});
$('#location-submit').addEventListener('click',()=>imageOperation('location'));
$('#crop-submit').addEventListener('click',()=>imageOperation('crop'));
window.addEventListener('resize',()=>{if($('#image-dialog').open)sizeCanvas();});
const onExportDiagramBlob=(blob,filename)=>showExportPreview(blob,filename,filename.replace(/\.png$/i,''),'确认图解清晰后下载；手机也可长按图片保存或发给家长。');
AutoGradePapers.init({api,notify:toast,confirm:askConfirm,getUser:()=>state.user,configured:()=>state.apiConfigured,onGradePaper:doc=>applyLinkedPaper(doc,true),onExportBlob:onExportDiagramBlob});
AutoGradeApiSettings.init({api,notify:toast,confirmFn:askConfirm,getUser:()=>state.user,onConfiguredChange:cfg=>{state.apiConfigured=Boolean(cfg.has_api_key);$("#api-banner").hidden=state.apiConfigured;if(!state.apiConfigured)$("#api-banner").innerHTML=state.user?.is_admin?'尚未配置模型 API 密钥。请前往 <a href="#api-config">模型配置</a> 填写 Gemini / OpenAI 兼容或 DeepSeek 接口后使用；学生档案可以先建立。':'尚未配置模型 API。请联系管理员在「模型配置」中设置接口与密钥；学生档案可以先使用。';}});
AutoGradeDiagrams.init({api,notify:toast,onExportBlob:onExportDiagramBlob,getContext:()=>({job:state.job,generation:state.generation,dirty:state.dirty||state.feedbackDirty,locked:state.actionPending||busyStates.has(state.job?.status),configured:state.apiConfigured})});
if(typeof AutoGradeClassAnalytics!=='undefined')AutoGradeClassAnalytics.init({api,notify:toast,getUser:()=>state.user,mathHTML:value=>AutoGradeText.mixedHTML(value||''),copyBridge:window.AutoGradeStudyBridge});
window.addEventListener("hashchange",()=>route().catch(e=>toast(e.message)));
window.addEventListener("beforeunload",event=>{persistDraft();if(state.dirty||state.feedbackDirty||state.uploading||state.submission||state.actionPending){event.preventDefault();event.returnValue="";}});
window.addEventListener('pagehide',persistDraft);
async function poll() {
  if(!state.csrf||document.hidden||state.pollInFlight)return;
  state.pollInFlight=true;const ctx=requestContext();
  try{
    const keepReply=state.feedbackDirty&&busyStates.has(state.job?.status);
    if(state.route.startsWith("#review/")&&state.job&&!state.actionPending&&!state.dirty&&(!state.feedbackDirty||keepReply)&&!$('dialog[open]')){
      const status=await api(`/api/jobs/${ctx.jobId}/status`,{context:ctx,priority:'low'});
      if(contextCurrent(ctx)&&!state.actionPending&&!state.dirty&&(!state.feedbackDirty||keepReply)&&!$('dialog[open]')){
        state.progressCheck={jobId:status.id,checkedAt:Date.now(),failed:false};
        if(!state.job.result&&['queued','processing'].includes(state.job.status)&&status.status===state.job.status&&status.revision===state.job.revision){
          const photos=state.job.photos.map(photo=>({...photo,...status.photos.find(p=>p.id===photo.id)}));
          if(applyJob({...state.job,...status,photos},ctx))updateCompletedPages();
        }else if(status.status!==state.job.status||status.revision!==state.job.revision||status.updated!==state.job.updated){
          const job=await api(`/api/jobs/${ctx.jobId}`,{context:ctx});
          if(contextCurrent(ctx)&&!state.actionPending&&!state.dirty&&(!state.feedbackDirty||keepReply)&&!$('dialog[open]')&&applyJob(job,ctx)){
            // 读取即将替换的编辑框中的最新文字；请求开始时的旧快照会覆盖等待期间的输入。
            const currentReply=keepReply&&state.feedbackDirty?$('#feedback')?.value:null;
            renderReview();if(keepReply&&state.feedbackDirty){$('#feedback').value=currentReply;updateReviewActions();persistDraft();}
          }
        }
        updateProcessingProgress();
      }
    }
    if(contextCurrent(ctx,false)&&state.route==="#queue"&&!$('dialog[open]')&&!$('#jobs-list')?.querySelector?.('.card-menu[open]'))await loadJobs({priority:'low'});
  }catch(e){if(contextCurrent(ctx,false)&&state.csrf){
    if(contextCurrent(ctx)&&['queued','processing'].includes(state.job?.status)){
      state.progressCheck={jobId:ctx.jobId,checkedAt:state.progressCheck?.checkedAt||Date.now(),failed:true};updateProcessingProgress();
    }else toast(e.message);
  }}
  finally{state.pollInFlight=false;}
}
let pollTimer=0;
function pollIntervalMs() {
  if(state.route.startsWith('#review/')&&state.job&&busyStates.has(state.job.status))return 5000;
  if(state.route==='#queue'&&state.jobs?.some(job=>busyStates.has(job.status)))return 5000;
  return 30000;
}
function schedulePoll() {
  clearTimeout(pollTimer);
  if(!state.csrf||(typeof document!=='undefined'&&document.hidden))return;
  pollTimer=setTimeout(()=>{poll().finally(schedulePoll);},pollIntervalMs());
}
$('#skip-to-main')?.addEventListener('click',()=>{
  const target=$('.view:not([hidden]) h1')||$('#main-content')||$('main');
  if(target){target.tabIndex=-1;target.focus();}
});
document.addEventListener('click',event=>{
  const openDialogs=$$('dialog[open]');
  const scope=openDialogs.at(-1)||document;
  scope.querySelectorAll('.card-menu[open], .verdict-choice[open], .image-more[open], .photo-actions[open]').forEach(menu=>{
    if(!menu.contains(event.target))menu.open=false;
  });
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const openDialogs=$$('dialog[open]');
  const scope=openDialogs.at(-1)||document;
  const openMenus=[...scope.querySelectorAll('.card-menu[open], .verdict-choice[open], .image-more[open], .photo-actions[open]')];
  if(!openMenus.length)return;
  event.preventDefault();
  openMenus.forEach(menu=>{menu.open=false;});
  openMenus.at(-1)?.querySelector('summary')?.focus();
});
if(typeof HTMLDialogElement!=='undefined'&&!('closedBy' in HTMLDialogElement.prototype)){
  $('#preview-dialog')?.addEventListener('click',event=>{
    const dialog=event.currentTarget;
    if(event.target!==dialog||!dialog.open)return;
    const rect=dialog.getBoundingClientRect();
    const inside=event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom;
    if(!inside&&(event.clientX||event.clientY))dialog.close();
  });
}
document.addEventListener("visibilitychange",()=>{
  if(document.hidden){persistDraft();clearTimeout(pollTimer);}
  else poll().finally(schedulePoll);
});
window.matchMedia('(min-width:1160px)').addEventListener('change',event=>{
  if(event.matches)syncInlinePhoto(Number($('#review-view')?.dataset.reviewNavIndex??0));
});
setInterval(()=>{if(!document.hidden)updateProcessingProgress();},1000);
start().then(schedulePoll).catch(()=>{if(!state.csrf)showLogin();});
})();
