/* Only review data is stored; never persist photos, cookies or account credentials. */
(() => {
  const prefix='autograde.review-draft:',ttl=24*60*60*1000;
  const key=(userId,jobId)=>`${prefix}${userId}:${jobId}`;
  function save(userId,draft) {
    if(!userId||!draft)return false;
    const {jobId,revision,result,teacher_notes,reviewed,notes_checked,feedback,dirty,inkOnly,feedbackDirty}=draft;
    try {
      localStorage.setItem(key(userId,jobId),JSON.stringify({jobId,revision,result,teacher_notes,reviewed,notes_checked,feedback,dirty,inkOnly,feedbackDirty,savedAt:Date.now()}));
      return true;
    }catch{return false;}
  }
  function remove(userId,jobId) {
    try{localStorage.removeItem(key(userId,jobId));}catch{/* Storage can be disabled in private browsing. */}
  }
  function load(userId,jobId) {
    if(!userId)return null;
    try {
      const draft=JSON.parse(localStorage.getItem(key(userId,jobId))||'null');
      if(!draft)return null;
      if(draft.jobId===jobId&&Number.isInteger(draft.revision)&&draft.revision>=0&&Array.isArray(draft.result?.questions)&&
        draft.result.questions.every(q=>q&&typeof q==='object')&&Array.isArray(draft.result.observations)&&Array.isArray(draft.result.warnings)&&
        typeof draft.teacher_notes==='string'&&typeof draft.feedback==='string'&&(draft.dirty===true||draft.feedbackDirty===true)&&
        Number.isFinite(draft.savedAt)&&Date.now()-draft.savedAt>=0&&Date.now()-draft.savedAt<ttl)return draft;
    }catch{/* Ignore damaged or unavailable storage. */}
    remove(userId,jobId);return null;
  }
  function clear(userId) {
    if(!userId)return;
    try{Object.keys(localStorage).filter(k=>k.startsWith(`${prefix}${userId}:`)).forEach(k=>localStorage.removeItem(k));}catch{/* In-memory drafts are still cleared on logout. */}
  }
  function activate(userId) {
    const ownerPrefix=`${prefix}${userId}:`;
    try{Object.keys(localStorage).filter(k=>k.startsWith(prefix)).forEach(k=>{
      if(k.startsWith(ownerPrefix))load(userId,k.slice(ownerPrefix.length));else localStorage.removeItem(k);
    });}catch{/* Storage is optional; the server remains the source of truth. */}
  }
  const api={save,load,remove,clear,activate};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else window.AutoGradeDrafts=api;
})();
