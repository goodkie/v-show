
'use strict';
const ids=['kind','subject','preheader','brand','senderDisplayName','heading','body','image','alt','cta','link','reply','company','address','unsubscribe'];
const el=id=>document.getElementById(id);
const val=id=>el(id)?el(id).value.trim():'';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const url=s=>{try{const u=new URL(s);return u.protocol==='https:'?u.href:''}catch{return ''}};
let previewFileUrl='';
let previewDataUrl='';
let previewFileMeta=null;
let remoteProbeTimer=null;
let remoteProbeState={url:'',status:'IDLE',detail:''};
let importedHtmlLayout='';
const paragraphs=s=>s.split(/\n\s*\n/).filter(x=>x.trim()).map(x=>'<p style="margin:0 0 18px;line-height:1.65">'+esc(x.trim()).replace(/\n/g,'<br>')+'</p>').join('');
function values(){return Object.fromEntries(ids.map(i=>[i,val(i)]))}
function htmlFor(v,preview=false){
 if(importedHtmlLayout){
  const storeApi=typeof window!=='undefined'?window.XpiderStudioStorage:null;
  const safeFrag=storeApi&&typeof storeApi.sanitizeImportedHtmlFragment==='function'
   ? storeApi.sanitizeImportedHtmlFragment(importedHtmlLayout).sanitizedHtml
   : importedHtmlLayout;
  const previewText=esc(v.preheader);
  const manualUnsub=url(v.unsubscribe);
  const autoUnsubBase=(typeof autoUnsubBaseUrl==='string'&&autoUnsubBaseUrl)?autoUnsubBaseUrl:'https://vivpr.pro';
  const effectiveUnsub=manualUnsub||(autoUnsubBase.replace(/\/+$/,'')+'/unsubscribe/preview-sample-only');
  const opt=(v.kind==='marketing'&&!/unsubscribe/i.test(safeFrag))
   ?('<hr style="border:0;border-top:1px solid #e2e8f0;margin:24px 0"><div style="font-size:12px;color:#64748b"><p><a href="'+esc(effectiveUnsub)+'" style="color:#475569">구독 취소</a></p></div>')
   :'';
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f3f5f8;color:#17212f"><div style="display:none;font-size:1px;color:#f3f5f8;max-height:0;overflow:hidden">'+previewText+'</div>'+safeFrag+opt+'</body></html>';
 }
 const httpsPic=url(v.image);
 const localPic=preview ? (previewDataUrl || previewFileUrl) : '';
 const pic=preview ? (previewDataUrl || previewFileUrl || (el('loadRemoteImages').checked ? url(v.image) : '')) : url(v.image);
 const previewText=esc(v.preheader);
 const h='<h1 style="font-size:25px;margin:0 0 20px;line-height:1.3">'+esc(v.heading)+'</h1>';
 const blobAttr=(preview && localPic && previewFileUrl) ? ' data-local-blob="'+esc(previewFileUrl)+'"' : '';
 let img='';
 if(pic){
  const imgTag='<img src="'+esc(pic)+'"'+blobAttr+' alt="'+esc(v.alt)+'" width="560" style="display:block;max-width:100%;width:100%;height:auto;border-radius:8px;border:0;margin:0 0 24px">';
  const ctaLinkUrl=url(v.link);
  img=ctaLinkUrl
   ? '<a href="'+esc(ctaLinkUrl)+'" target="_blank" rel="noopener noreferrer" style="display:block;text-decoration:none;border:0;">'+imgTag+'</a>'
   : imgTag;
 }else if(preview && v.image){
  const msg=httpsPic
   ? '🔒 외부 HTTPS 이미지 미리보기 차단됨 (개인정보 보호 기본값 · 위 "외부 HTTPS 이미지 미리보기 로딩 허용" 체크 시 표시)'
   : '⚠️ 유효한 공개 https:// 이미지 URL이 필요합니다 (http:// 또는 로컬 경로 불가)';
  img='<div style="border:1px dashed #94a3b8;background:#f8fafc;color:#475569;padding:16px;border-radius:8px;margin:0 0 24px;font-size:12px;line-height:1.5;">'+esc(msg)+(v.alt?'<br><b>대체 텍스트(alt):</b> '+esc(v.alt):'')+'</div>';
 }
 const button=url(v.link)&&v.cta?'<p style="margin:26px 0"><a href="'+esc(url(v.link))+'" style="display:inline-block;background:#2056a0;color:#ffffff;padding:12px 20px;border-radius:5px;text-decoration:none">'+esc(v.cta)+'</a></p>':'';
 const manualUnsub=url(v.unsubscribe);
 const autoUnsubBase=(typeof autoUnsubBaseUrl==='string'&&autoUnsubBaseUrl)?autoUnsubBaseUrl:'https://vivpr.pro';
 const effectiveUnsub=manualUnsub||(autoUnsubBase.replace(/\/+$/,'')+'/unsubscribe/preview-sample-only');
 const opt=v.kind==='marketing'
  ?(manualUnsub
    ?'<p><a href="'+esc(manualUnsub)+'" style="color:#475569">구독 취소</a></p>'
    :'<p><a href="'+esc(effectiveUnsub)+'" style="color:#475569">구독 취소</a> <span style="color:#94a3b8">(미리보기용 예시 링크 — 실제 발송 시 수신자별 고유 HTTPS 토큰 자동 삽입)</span></p>')
  :'';
 return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="font-family:Arial,sans-serif;margin:0;background:#f3f5f8;color:#17212f"><div style="display:none;font-size:1px;color:#f3f5f8;max-height:0;overflow:hidden">'+previewText+'</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f8"><tr><td align="center" style="padding:28px 12px"><table role="presentation" cellpadding="0" cellspacing="0" width="600" style="width:100%;max-width:600px;background:#fff"><tr><td style="padding:34px 28px"><div style="font-size:17px;font-weight:bold;margin-bottom:28px">'+esc(v.brand)+'</div>'+h+img+paragraphs(v.body)+button+'<hr style="border:0;border-top:1px solid #e2e8f0;margin:32px 0"><div style="font-size:12px;line-height:1.6;color:#64748b">'+esc(v.company)+(v.address?'<p>'+esc(v.address)+'</p>':'')+opt+'</div></td></tr></table></td></tr></table></body></html>';
}
function textFor(v){
 const manualUnsub=url(v.unsubscribe);
 const autoUnsubBase=(typeof autoUnsubBaseUrl==='string'&&autoUnsubBaseUrl)?autoUnsubBaseUrl:'https://vivpr.pro';
 const unsubLine=v.kind==='marketing'
  ?('구독 취소: '+(manualUnsub||(autoUnsubBase.replace(/\/+$/,'')+'/unsubscribe/preview-sample-only (발송 시 수신자별 고유 링크 자동 삽입)')))
  :'';
 return [v.brand,v.heading,v.body,v.cta&&url(v.link)?v.cta+': '+url(v.link):'',v.company,v.address,unsubLine].filter(Boolean).join('\n\n');
}
function audit(v){
 const out=[];
 const add=(good,msg,severity,suggestion)=>out.push({
  good,
  severity: severity || (good ? 'PASS' : 'WARN'),
  msg,
  suggestion: suggestion || ''
 });
 add(!!v.subject&&v.subject.length<=100,'제목은 명확하게 작성하고 지나치게 길지 않게 유지 (1~100자)',!!v.subject&&v.subject.length<=100?'PASS':'FAIL','제목을 80자 이내의 구체적인 안내 문구로 요약하세요.');
 add(!/^(?:\s*(?:re|fwd|fw|회신|전달)\s*:)/i.test(v.subject),'실제 회신/전달이 아니라면 Re:/Fwd: 말머리를 사용하지 않음',!/^(?:\s*(?:re|fwd|fw|회신|전달)\s*:)/i.test(v.subject)?'PASS':'FAIL','제안: 말머리(Re:/Fwd:)를 제거하고 실제 안내 주제를 바로 표기하세요.');
 add(!/([!?])\1{1,}/.test(v.subject+' '+v.body)&&!/[A-Z]{12,}/.test(v.subject),'과도한 느낌표/물음표 반복(!!/??) 및 대문자 남발 방지',!/([!?])\1{1,}/.test(v.subject+' '+v.body)&&!/[A-Z]{12,}/.test(v.subject)?'PASS':'WARN','제안: 연속된 느낌표/물음표를 마침표(.) 또는 단일 부호로 정리하세요.');
 const phr=/100%\s*(보장|확정|guarantee)|무조건\s*무료|확정\s*수익|당첨\s*보장|guaranteed\s*profit|free\s*money/i;
 add(!phr.test(v.subject+' '+v.body),'검증하기 어려운 확정·과장 표현 점검 (단어 자체가 금지되는 것은 아님)',!phr.test(v.subject+' '+v.body)?'PASS':'FAIL','제안: "100% 보장/무조건 무료/확정 수익" 대신 객관적 사실과 조건을 명시하세요.');
 const typoRe=/안\s+녕하세요|되요|할께요|뵙겠읍니다|[ \t]{3,}/;
 add(!typoRe.test(v.subject+' '+v.heading+' '+v.body),'한국어/영문 기본 맞춤법·띄어쓰기 점검 (되요→돼요, 할께요→할게요, 연속 공백)',!typoRe.test(v.subject+' '+v.heading+' '+v.body)?'PASS':'WARN','제안: "📝 규칙 기반 문구 교정 제안 보기"를 눌러 맞춤법/공백 제안을 확인하세요.');
 add(v.body.replace(/\s+/g,'').length>=80,'이미지에만 의존하지 않고 충분한 실제 HTML 텍스트 포함 (80자 이상)',v.body.replace(/\s+/g,'').length>=80?'PASS':'WARN','제안: 본문에 최소 2~3문단(80자 이상)의 안내 텍스트를 작성하세요.');
 add(!v.image||!!v.alt,'이미지 대체 텍스트(alt) 제공',!v.image||!!v.alt?'PASS':'WARN','제안: 이미지를 표시할 수 없는 수신 환경을 위해 대체 텍스트를 입력하세요.');
 add(!v.image||!!url(v.image),'발송용 이미지는 접근 가능한 HTTPS URL 사용',!v.image||!!url(v.image)?'PASS':'FAIL','제안: https:// 로 시작하는 공개 이미지 URL을 입력하세요.');
 add(!(v.link)&&!(v.cta)||!!url(v.link),'버튼 목적지는 정상 HTTPS URL',!(v.link)&&!(v.cta)||!!url(v.link)?'PASS':'FAIL','제안: 버튼 링크를 유효한 https:// 주소로 입력하세요.');
 add(!!v.company,'실제 발신자명(회사/사업자명) 명시',!!v.company?'PASS':'FAIL','제안: 발신자 회사/단체명을 정확히 입력하세요.');
 add(!!v.reply&&/@/.test(v.reply),'답장받을 수 있는 회신 이메일 주소 입력 (실제 운영 여부 확인 필요)',!!v.reply&&/@/.test(v.reply)?'PASS':'WARN','제안: 실제 수신 가능한 운영 이메일(예: support@vivpr.pro)을 입력하세요.');
 if(v.kind==='marketing'){
  add(true,'본문 구독 취소(수신 거부) 링크 자동 삽입 활성화','PASS','안내: 미리보기에는 안전한 예시 링크가 표시되며, 실제 발송 시 수신자별 고유 HTTPS 링크와 List-Unsubscribe-Post 헤더가 자동 생성됩니다.');
  add(!!v.address,'마케팅 발신자의 실제 우편주소 표기',!!v.address?'PASS':'FAIL','제안: 하단 푸터에 표기될 사업장 우편주소를 입력하세요.');
  add(autoUnsubConfigured,'발송 단계에서 RFC 8058 원클릭 구독 취소 헤더 및 공개 HTTPS 엔드포인트 준비',autoUnsubConfigured?'PASS':'WARN',autoUnsubConfigured?'확인됨: 공개 HTTPS 구독 취소 기본 URL이 설정되었습니다.':'안내: 시뮬레이터 테스트는 로컬 검증되며, 상용 발송 전 [공개 구독 취소 HTTPS 기본 URL] 설정이 필요합니다.');
  add(false,'수신 동의·suppression 명단·Resend AUP 검증 필요','WARN','안내: 수신자 관리 카드에서 동의 확인 및 수신거부 명단 대조가 필요합니다.');
 }
 add(false,'SPF · DKIM · DMARC · 발신 도메인/계정 평판은 콘텐츠 검사 밖에서 검증','WARN','안내: 하단 [운영 DNS · 발송 권한 확인 · 수신거부 · 웹훅 점검]에서 별도 확인하세요.');
 return out;
}
let autoUnsubConfigured = false;
let autoUnsubBaseUrl = '';
let currentAiCopyStatus = 'NOT_CONFIGURED';
let currentAiStatusLabel = 'AI 자동 교정: 연결 필요';
let currentProviderDomainStatus = 'BLOCKED_EXTERNAL_DNS';
function updateContentQaStatusLine(checks){
 const badgeEl=el('contentQaBadges');
 if(!badgeEl)return;
 const hasFail=Array.isArray(checks)&&checks.some(c=>c.severity==='FAIL');
 const ruleStatus=hasFail?'FAIL':'PASS';
 badgeEl.textContent=`RULE_BASED_CONTENT_CHECK: ${ruleStatus} · AI_COPY_EDIT: ${currentAiCopyStatus} · PROVIDER_DOMAIN_AUTH: ${currentProviderDomainStatus} · PRODUCTION_SEND: ${currentProviderDomainStatus === 'VERIFIED' ? 'UNLOCKED_OPT_IN_ONLY' : 'GATE_ACTIVE'}`;
 const aiBadge=el('aiCopyStatusBadge');
 if(aiBadge)aiBadge.textContent=currentAiStatusLabel||(currentAiCopyStatus==='READY'?'AI 자동 교정: Gemini 준비됨':(currentAiCopyStatus==='ERROR'?'AI 자동 교정: 연결 오류':'AI 자동 교정: 연결 필요'));
}
function updateImageDiagnostics(v){
 const locEl=el('localImageStatus');
 const thumb=el('localImageThumb');
 const remEl=el('remoteImageStatus');
 const box=el('imageStatusBox');
 if(locEl){
  if(previewFileMeta && (previewFileUrl || previewDataUrl)){
   locEl.textContent=`🖼️ 로컬 미리보기 전용 (Local preview only): ${previewFileMeta.name} (${Math.round(previewFileMeta.size/1024)}KB${previewFileMeta.dims ? ', ' + previewFileMeta.dims : ''}) — 실제 발송 HTML에는 미포함`;
  }else if(previewFileMeta && previewFileMeta.error){
   locEl.textContent=`❌ 로컬 이미지 오류: ${previewFileMeta.error}`;
  }else{
   locEl.textContent='🖼️ 로컬 미리보기 전용 (Local preview only): 선택된 파일 없음';
  }
 }
 if(thumb){
  if(previewFileUrl || previewDataUrl){
   thumb.src=previewFileUrl || previewDataUrl;
   thumb.style.display='block';
  }else{
   thumb.removeAttribute('src');
   thumb.style.display='none';
  }
 }
 const httpsPic=url(v.image);
 const allowRemote=Boolean(el('loadRemoteImages') && el('loadRemoteImages').checked);
 if(remEl){
  if(!v.image){
   remEl.textContent='📤 실제 발송 HTML 이미지 (Production email image): 공개 HTTPS 이미지 URL 미입력';
  }else if(!httpsPic){
   remEl.textContent='❌ 실제 발송 HTML 이미지 오류: https:// 로 시작하는 공개 URL만 허용됩니다 (http://, file:, 로컬 경로 차단)';
  }else if(!allowRemote){
   remEl.textContent=`🔒 실제 발송 HTML 이미지 준비됨 (${httpsPic}) — 개인정보 보호를 위해 미리보기 자동 로딩은 차단됨`;
  }else if(remoteProbeState.url===httpsPic && remoteProbeState.status==='OK'){
   remEl.textContent=`✅ 실제 발송 HTML 이미지 로딩 성공 (${httpsPic}${remoteProbeState.detail ? ' · ' + remoteProbeState.detail : ''})`;
  }else if(remoteProbeState.url===httpsPic && remoteProbeState.status==='ERROR'){
   remEl.textContent=`❌ 외부 HTTPS 이미지 로딩 실패 (${httpsPic}): ${remoteProbeState.detail || '네트워크/404/CORS/타임아웃'} — [다시 확인]을 누르거나 URL을 확인하세요.`;
  }else if(remoteProbeState.url===httpsPic && remoteProbeState.status==='LOADING'){
   remEl.textContent=`⏳ 외부 HTTPS 이미지 확인 중: ${httpsPic}...`;
  }else{
   remEl.textContent=`📤 실제 발송 HTML 이미지 (${httpsPic}) — 로딩 대기 중`;
  }
 }
 if(box){
  if((previewFileMeta && previewFileMeta.error) || (v.image && !httpsPic) || (allowRemote && httpsPic && remoteProbeState.url===httpsPic && remoteProbeState.status==='ERROR')){
   box.className='status-box status-error';
  }else if((previewFileUrl || previewDataUrl) || (httpsPic && (!allowRemote || remoteProbeState.status==='OK'))){
   box.className='status-box status-success';
  }else{
   box.className='status-box status-idle';
  }
 }
}
function probeRemotePreviewImage(){
 const httpsPic=url(val('image'));
 const allowRemote=Boolean(el('loadRemoteImages') && el('loadRemoteImages').checked);
 if(!allowRemote || !httpsPic){
  remoteProbeState={url:httpsPic,status:'IDLE',detail:''};
  return render();
 }
 if(remoteProbeTimer){clearTimeout(remoteProbeTimer);remoteProbeTimer=null;}
 remoteProbeState={url:httpsPic,status:'LOADING',detail:''};
 updateImageDiagnostics(values());
 const probe=new Image();
 let settled=false;
 remoteProbeTimer=setTimeout(()=>{
  if(settled)return;
  settled=true;
  remoteProbeState={url:httpsPic,status:'ERROR',detail:'응답 시간 초과 (Timeout 6s)'};
  updateImageDiagnostics(values());
 },6000);
 probe.onload=()=>{
  if(settled)return;
  settled=true;
  clearTimeout(remoteProbeTimer);
  remoteProbeState={url:httpsPic,status:'OK',detail:`${probe.naturalWidth}x${probe.naturalHeight}`};
  updateImageDiagnostics(values());
 };
 probe.onerror=()=>{
  if(settled)return;
  settled=true;
  clearTimeout(remoteProbeTimer);
  remoteProbeState={url:httpsPic,status:'ERROR',detail:'이미지 로드 실패 (404/네트워크/형식 오류 또는 CSP 차단)'};
  updateImageDiagnostics(values());
 };
 probe.src=httpsPic;
}
function formatStudioFromPreview(v){
 const rawInputs=[v.senderDisplayName||'',v.company||'',v.brand||''];
 if(rawInputs.some(x=>/[\r\n\x00]/.test(String(x)))){
  return {ok:false,from:'(차단: 제어 문자 CR/LF 포함)',displayName:''};
 }
 const clean=s=>{
  let t=String(s||'').replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F\u202a-\u202e\u2066-\u2069]/g,' ').replace(/<[^>]*>/g,' ').replace(/[<>]/g,' ').replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/ig,' ').replace(/\s+/g,' ').trim();
  while(t.length>=2&&t.startsWith('"')&&t.endsWith('"')){t=t.slice(1,-1).replace(/\\"/g,'"').replace(/\\\\/g,'\\').trim();}
  const chars=Array.from(t);
  return chars.length>78?chars.slice(0,78).join('').trim():t;
 };
 let name=clean(v.senderDisplayName);
 if(!name){
  for(const cand of [v.company,v.brand]){
   const c=clean(cand);
   if(c&&c.toLowerCase()!=='vivpr.pro'){name=c;break;}
  }
 }
 if(!name)name='vivpr.pro';
 const formatted=(name!=='vivpr.pro'&&/["\\,;:.()[\]@?]/.test(name))?`"${name.replace(/\\/g,'\\\\').replace(/"/g,'\\"')}"`:name;
 return {ok:true,from:`${formatted} <noreply@vivpr.pro>`,displayName:name};
}
function render(){
 try{
  const v=values();
  const fromPrev=el('fromHeaderPreview');
  if(fromPrev){
   const fp=formatStudioFromPreview(v);
   fromPrev.innerHTML=fp.ok
    ? `실제 발송 From 헤더 미리보기: <code>${esc(fp.from)}</code>${v.reply?` · Reply-To: <code>${esc(v.reply)}</code>`:''} (인증 발신 주소 <code>noreply@vivpr.pro</code> 유지)`
    : `<span style="color:#b91c1c;">⚠️ ${esc(fp.from)}</span>`;
  }
  if(el('preview'))el('preview').srcdoc=htmlFor(v,true);
  if(typeof syncLivePreviewEditorsFromSource==='function')syncLivePreviewEditorsFromSource(v);
  updateImageDiagnostics(v);
  const checks=audit(v);const list=el('checkList');
  if(list){
   list.replaceChildren();
   for(const item of checks){
    const li=document.createElement('li');
    li.className=item.good?'good':'warn';
    li.textContent=(item.good?'✓ [PASS] ':(`! [${item.severity||'WARN'}] `))+item.msg+(!item.good&&item.suggestion?` (${item.suggestion})`:'');
    list.append(li);
   }
  }
  const warnings=checks.filter(x=>!x.good).length;
  if(el('summary'))el('summary').textContent='검토 항목 '+checks.length+'개 중 주의 '+warnings+'개 · 기술적 인증, 발송 권한 및 실제 전달률은 여기서 검사하지 않습니다.';
  updateContentQaStatusLine(checks);
 }catch(_){}
}
function clearLocalPreviewImage(){
 if(previewFileUrl){try{URL.revokeObjectURL(previewFileUrl);}catch(_){}}
 previewFileUrl='';
 previewDataUrl='';
 previewFileMeta=null;
 if(el('imageFile'))el('imageFile').value='';
}
function download(name,type,content){const blob=new Blob([content],{type});const uri=URL.createObjectURL(blob);const a=document.createElement('a');a.href=uri;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(uri),500)}
if(el('imageFile'))el('imageFile').addEventListener('change',()=>{
 const input=el('imageFile');
 const f=input&&input.files?input.files[0]:null;
 if(previewFileUrl){try{URL.revokeObjectURL(previewFileUrl);}catch(_){}}
 previewFileUrl='';previewDataUrl='';previewFileMeta=null;
 if(!f)return render();
 const mimeOk=/^image\/(png|jpeg|webp|gif)$/i.test(f.type||'');
 const extOk=!f.type && /\.(png|jpe?g|webp|gif)$/i.test(f.name||'');
 if((!mimeOk && !extOk)||f.size>3*1024*1024){
  const errTxt='PNG/JPEG/WebP/GIF 3MB 이하 파일만 미리보기 가능합니다.';
  previewFileMeta={name:f.name,size:f.size,error:errTxt};
  alert(errTxt);
  if(input)input.value='';
  return render();
 }
 previewFileMeta={name:f.name,size:f.size,dims:''};
 previewFileUrl=URL.createObjectURL(f);
 try{
  const reader=new FileReader();
  reader.onload=()=>{
   if(typeof reader.result==='string'&&reader.result.startsWith('data:image/')){
    previewDataUrl=reader.result;
    const probe=new Image();
    probe.onload=()=>{
     if(previewFileMeta)previewFileMeta.dims=`${probe.naturalWidth}x${probe.naturalHeight}`;
     render();
    };
    probe.onerror=()=>render();
    probe.src=previewDataUrl;
    render();
   }
  };
  reader.onerror=()=>render();
  reader.readAsDataURL(f);
 }catch(_){}
 render();
});
if(el('btnClearLocalImage'))el('btnClearLocalImage').addEventListener('click',()=>{clearLocalPreviewImage();render();});
if(el('btnRetryRemoteImage'))el('btnRetryRemoteImage').addEventListener('click',probeRemotePreviewImage);
window.addEventListener('beforeunload',()=>{if(previewFileUrl){try{URL.revokeObjectURL(previewFileUrl);}catch(_){}}});
for(const id of ids){if(el(id))el(id).addEventListener('input',render);}
if(el('loadRemoteImages'))el('loadRemoteImages').addEventListener('change',render);
if(el('loadRemoteImages'))el('loadRemoteImages').addEventListener('change',probeRemotePreviewImage);

async function refreshImageHostStatus() {
  const badge = el('imageUploadHostBadge');
  if (!badge) return;
  const { sidecarPort, sidecarToken } = getSidecarConfig();
  const r = await callBg({ action: 'GET_IMAGE_HOST_STATUS', sidecarPort, sidecarToken });
  if (r && r.ok && r.data && typeof r.data.configured === 'boolean') {
    badge.textContent = r.data.configured ? `☁️ ${r.data.destinationLabel}` : '⚙️ CONFIG_REQUIRED (호스팅 설정 필요)';
  } else {
    const detail = (r && r.data && r.data.reason) || r?.error || (r?.httpStatus ? `HTTP_${r.httpStatus}` : '');
    badge.textContent = detail ? `⚠️ Sidecar 미연결 (호스팅 상태 미확인 · ${detail})` : '⚠️ Sidecar 미연결 (호스팅 상태 미확인)';
  }
}

if (el('imgHostProvider')) {
  el('imgHostProvider').onchange = () => {
    const isGh = el('imgHostProvider').value === 'GITHUB_PUBLIC_REPO';
    if (el('imgHostGithubFields')) el('imgHostGithubFields').style.display = isGh ? 'flex' : 'none';
    if (el('imgHostCustomFields')) el('imgHostCustomFields').style.display = isGh ? 'none' : 'flex';
  };
}

if (el('btnSaveImageHostConfig')) {
  el('btnSaveImageHostConfig').onclick = async () => {
    const st = el('imageUploadStatus');
    const consent = el('imgHostConfigConsent');
    if (!consent || !consent.checked) {
      if (st) st.textContent = '⚠️ [USER_CONSENT_REQUIRED] 로컬 Sidecar NTFS 보안 파일 저장 동의 체크박스를 먼저 선택하세요.';
      return;
    }
    const provider = el('imgHostProvider') ? el('imgHostProvider').value : 'GITHUB_PUBLIC_REPO';
    const token = el('imgHostToken') ? String(el('imgHostToken').value || '').trim() : '';
    const payload = {
      provider,
      token,
      userConsentConfirmed: true,
      owner: el('imgHostOwner') ? el('imgHostOwner').value.trim() : '',
      repo: el('imgHostRepo') ? el('imgHostRepo').value.trim() : '',
      branch: el('imgHostBranch') ? el('imgHostBranch').value.trim() : 'main',
      pathPrefix: el('imgHostPathPrefix') ? el('imgHostPathPrefix').value.trim() : 'images',
      uploadEndpoint: el('imgHostUploadEndpoint') ? el('imgHostUploadEndpoint').value.trim() : '',
      publicBaseUrl: el('imgHostPublicBase') ? el('imgHostPublicBase').value.trim() : ''
    };
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    const r = await callBg({ action: 'SAVE_IMAGE_HOST_CONFIG', sidecarPort, sidecarToken, payload });
    if (el('imgHostToken')) el('imgHostToken').value = '';
    if (r && r.ok && r.data && r.data.ok) {
      if (st) st.textContent = `✅ ${r.data.message}`;
      refreshImageHostStatus();
    } else {
      const err = (r && r.data) || {};
      if (st) st.textContent = `❌ [${err.reason || r?.error || 'SAVE_HOST_CONFIG_FAILED'}] ${err.message || '호스팅 설정 저장 실패'}`;
    }
  };
}

if (el('btnCopyUploadedImageUrl')) {
  el('btnCopyUploadedImageUrl').onclick = async () => {
    const u = url(val('image'));
    const st = el('imageUploadStatus');
    if (!u) { if (st) st.textContent = '⚠️ 복사할 공개 HTTPS 이미지 URL이 없습니다.'; return; }
    try {
      await navigator.clipboard.writeText(u);
      if (st) st.textContent = `📋 복사됨: ${u}`;
    } catch (_) {
      if (st) st.textContent = `ℹ️ URL: ${u}`;
    }
  };
}

let remoteImagesLoadedOnce = false;
let remoteImagesCache = [];
let remoteImageOpInFlight = false;

function clearInsertedImageFromTemplate(statusMessage) {
  if (el('image')) el('image').value = '';
  clearLocalPreviewImage();
  remoteProbeState = { url: '', status: 'IDLE', detail: '' };
  render();
  if (typeof saveTemplateDraft === 'function') saveTemplateDraft();
  if (remoteImagesCache.length > 0) renderRemoteImagesList(remoteImagesCache);
  const st = el('imageUploadStatus');
  if (st && statusMessage) st.textContent = statusMessage;
}

if (el('btnClearInsertedImage')) {
  el('btnClearInsertedImage').onclick = () => {
    const hadAny = Boolean(val('image') || previewFileUrl || previewDataUrl || (el('imageFile') && el('imageFile').value));
    clearInsertedImageFromTemplate(
      hadAny
        ? '✅ [IMAGE_CLEARED] 템플릿에 삽입된 이미지 URL과 로컬 미리보기를 제거했습니다 (원격 호스팅 파일은 유지됩니다).'
        : 'ℹ️ 현재 템플릿에 삽입된 이미지가 없습니다.'
    );
  };
}

function renderRemoteImagesList(items) {
  const listEl = el('remoteImagesList');
  if (!listEl) return;
  while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
  const arr = Array.isArray(items) ? items : [];
  if (arr.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'muted';
    emptyDiv.textContent = '표시할 원격 업로드 이미지가 없습니다.';
    listEl.appendChild(emptyDiv);
    return;
  }
  const currentUrl = url(val('image'));
  for (const item of arr) {
    const row = document.createElement('div');
    const isCur = Boolean(currentUrl && item.publicUrl && currentUrl === item.publicUrl);
    row.className = isCur ? 'remote-img-row is-current' : 'remote-img-row';

    const meta = document.createElement('div');
    meta.className = 'remote-img-meta';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'remote-img-name';
    nameSpan.textContent = item.name || item.path || '(unnamed)';
    meta.appendChild(nameSpan);

    if (isCur) {
      const curBadge = document.createElement('span');
      curBadge.className = 'remote-img-current-badge';
      curBadge.textContent = '현재 삽입됨';
      meta.appendChild(curBadge);
    }

    const subSpan = document.createElement('span');
    subSpan.className = 'remote-img-sub';
    const kb = Math.max(1, Math.round((Number(item.sizeBytes) || 0) / 1024));
    const datePart = item.dateFolder ? `${item.dateFolder} · ` : '';
    subSpan.textContent = `${datePart}${kb}KB`;
    meta.appendChild(subSpan);
    row.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'remote-img-actions';

    const btnUse = document.createElement('button');
    btnUse.type = 'button';
    btnUse.textContent = '📥 삽입';
    btnUse.onclick = () => {
      if (!item.publicUrl) return;
      if (el('image')) el('image').value = item.publicUrl;
      if (el('loadRemoteImages')) el('loadRemoteImages').checked = true;
      clearLocalPreviewImage();
      render();
      probeRemotePreviewImage();
      if (typeof saveTemplateDraft === 'function') saveTemplateDraft();
      renderRemoteImagesList(remoteImagesCache);
      const st = el('imageUploadStatus');
      if (st) st.textContent = `✅ 원격 업로드 이미지를 템플릿에 삽입했습니다 → ${item.publicUrl}`;
    };
    actions.appendChild(btnUse);

    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.textContent = '📋 복사';
    btnCopy.onclick = async () => {
      const st = el('imageUploadStatus');
      if (!item.publicUrl) return;
      try {
        await navigator.clipboard.writeText(item.publicUrl);
        if (st) st.textContent = `📋 복사됨: ${item.publicUrl}`;
      } catch (_) {
        if (st) st.textContent = `ℹ️ URL: ${item.publicUrl}`;
      }
    };
    actions.appendChild(btnCopy);

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn-danger-reset';
    btnDel.textContent = '🗑️ 원격 삭제';
    btnDel.onclick = async () => {
      await executeRemoteImageDelete({
        publicUrl: item.publicUrl,
        relPath: item.path,
        sha: item.sha,
        label: item.path || item.name || item.publicUrl
      });
    };
    actions.appendChild(btnDel);

    row.appendChild(actions);
    listEl.appendChild(row);
  }
}

async function loadRemoteImagesList() {
  const countEl = el('remoteImagesCount');
  const btn = el('btnRefreshRemoteImages');
  if (btn) btn.disabled = true;
  if (countEl) countEl.textContent = '⏳ 원격 호스팅에서 업로드 이미지 목록을 불러오는 중...';
  try {
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    const resp = await callBg({ action: 'LIST_UPLOADED_EMAIL_IMAGES', sidecarPort, sidecarToken });
    const data = (resp && resp.data) || {};
    if (resp && resp.ok && data.ok) {
      remoteImagesLoadedOnce = true;
      remoteImagesCache = Array.isArray(data.items) ? data.items : [];
      if (countEl) {
        countEl.textContent = data.listSupported === false
          ? (data.message || '커스텀 호스트는 목록 조회를 지원하지 않습니다.')
          : `총 ${remoteImagesCache.length}건 (${data.destinationLabel || data.provider || 'Remote'})`;
      }
      renderRemoteImagesList(remoteImagesCache);
    } else {
      const reason = data.reason || resp?.error || (resp?.httpStatus ? `HTTP_${resp.httpStatus}` : 'LIST_FAILED');
      if (countEl) countEl.textContent = `❌ [${reason}] ${data.message || '원격 이미지 목록 조회 실패'}`;
      renderRemoteImagesList([]);
    }
  } catch (err) {
    if (countEl) countEl.textContent = `❌ [LIST_EXCEPTION] ${err.message}`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function executeRemoteImageDelete({ publicUrl = '', relPath = '', sha = '', label = '' } = {}) {
  const st = el('imageUploadStatus');
  if (remoteImageOpInFlight) return;
  const targetLabel = label || relPath || publicUrl;
  if (!targetLabel) {
    if (st) st.textContent = '⚠️ 삭제할 원격 이미지 대상이 지정되지 않았습니다.';
    return;
  }
  const confirmed = window.confirm(
    `[원격 호스팅 이미지 영구 삭제]\n\n` +
    `대상: ${targetLabel}\n\n` +
    `⚠️ 주의:\n` +
    `1) GitHub / HTTPS 호스팅에서 이미지 파일이 영구 삭제됩니다.\n` +
    `2) 이 이미지를 포함해 이미 발송된 이메일에서도 이미지가 깨져 보일 수 있습니다.\n\n` +
    `현재 템플릿에서만 이미지를 빼고 원격 파일은 유지하려면 [취소]를 누르고 [🗑️ 삽입된 이미지 제거] 버튼을 사용하세요.\n\n` +
    `정말로 원격 호스팅에서 이 이미지를 영구 삭제하시겠습니까?`
  );
  if (!confirmed) {
    if (st) st.textContent = 'ℹ️ 원격 이미지 삭제가 취소되었습니다 (원격 파일 및 템플릿 변경 없음).';
    return;
  }

  remoteImageOpInFlight = true;
  const delCurBtn = el('btnDeleteCurrentRemoteImage');
  if (delCurBtn) delCurBtn.disabled = true;
  try {
    if (st) st.textContent = `⏳ 원격 호스팅에서 이미지 삭제 중 (${targetLabel})...`;
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    const resp = await callBg({
      action: 'DELETE_UPLOADED_EMAIL_IMAGE',
      sidecarPort,
      sidecarToken,
      payload: {
        publicUrl,
        relPath,
        sha,
        confirmRemoteDelete: true
      }
    });
    const data = (resp && resp.data) || {};
    if (resp && resp.ok && data.ok) {
      const deletedUrl = String(data.publicUrl || publicUrl || '').trim();
      const curInputUrl = url(val('image'));
      if (curInputUrl && deletedUrl && (curInputUrl === deletedUrl || curInputUrl === String(publicUrl || '').trim())) {
        clearInsertedImageFromTemplate('');
      }
      remoteImagesCache = remoteImagesCache.filter(it => it.path !== data.relPath && it.publicUrl !== deletedUrl);
      if (remoteImagesLoadedOnce) {
        renderRemoteImagesList(remoteImagesCache);
        const countEl = el('remoteImagesCount');
        if (countEl) countEl.textContent = `총 ${remoteImagesCache.length}건 (삭제 반영 완료)`;
      }
      if (st) st.textContent = `✅ [REMOTE_DELETED] ${data.message || '원격 이미지를 삭제했습니다.'}`;
    } else {
      const reason = data.reason || resp?.error || (resp?.httpStatus ? `HTTP_${resp.httpStatus}` : 'REMOTE_DELETE_FAILED');
      if (st) st.textContent = `❌ [${reason}] ${data.message || '원격 이미지 삭제 실패 (기존 파일/초안 유지)'}`;
    }
  } catch (err) {
    if (st) st.textContent = `❌ [REMOTE_DELETE_EXCEPTION] ${err.message}`;
  } finally {
    remoteImageOpInFlight = false;
    if (delCurBtn) delCurBtn.disabled = false;
  }
}

if (el('btnDeleteCurrentRemoteImage')) {
  el('btnDeleteCurrentRemoteImage').onclick = async () => {
    const curUrl = url(val('image'));
    const st = el('imageUploadStatus');
    if (!curUrl) {
      if (st) st.textContent = '⚠️ 현재 템플릿에 삭제할 공개 HTTPS 이미지 URL이 입력되어 있지 않습니다. 아래 [🗂️ 원격 업로드 이미지 목록 관리 및 삭제]에서 업로드된 이미지를 선택해 삭제할 수 있습니다.';
      return;
    }
    await executeRemoteImageDelete({ publicUrl: curUrl, label: curUrl });
  };
}

if (el('btnRefreshRemoteImages')) {
  el('btnRefreshRemoteImages').onclick = () => { loadRemoteImagesList(); };
}

if (el('remoteImagesManagerPanel')) {
  el('remoteImagesManagerPanel').addEventListener('toggle', () => {
    if (el('remoteImagesManagerPanel').open && !remoteImagesLoadedOnce) {
      loadRemoteImagesList();
    }
  });
}

if (el('btnUploadAndInsertImage')) {
  let uploadInFlight = false;
  el('btnUploadAndInsertImage').onclick = async () => {
    if (uploadInFlight) return;
    const btn = el('btnUploadAndInsertImage');
    const st = el('imageUploadStatus');
    const consent = el('publicImageUploadConsent');
    if (!consent || !consent.checked) {
      if (st) st.textContent = '⚠️ [PUBLIC_UPLOAD_CONSENT_REQUIRED] 선택한 이미지를 공개 HTTPS URL로 업로드하려면 위 필수 동의 체크박스를 먼저 선택하세요.';
      return;
    }
    const f = el('imageFile') && el('imageFile').files ? el('imageFile').files[0] : null;
    if (!f && !previewDataUrl) {
      if (st) st.textContent = '⚠️ [NO_IMAGE_SELECTED] 먼저 [이미지 파일 선택]에서 PNG/JPG/WebP/GIF 파일을 선택하세요.';
      return;
    }
    uploadInFlight = true;
    if (btn) btn.disabled = true;
    try {
      let b64 = previewDataUrl;
      if (!b64 && f) {
        b64 = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result || ''));
          r.onerror = () => reject(new Error('LOCAL_FILE_READ_FAILED'));
          r.readAsDataURL(f);
        });
      }
      if (st) st.textContent = '⏳ Sidecar를 통해 이미지 시그니처 검증, 공개 업로드 및 익명 GET 확인 중...';
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const resp = await callBg({
        action: 'UPLOAD_EMAIL_IMAGE',
        sidecarPort,
        sidecarToken,
        payload: {
          filename: f ? f.name : 'image.png',
          mimeType: f ? f.type : '',
          base64Data: b64,
          publicUploadConsentConfirmed: true
        }
      });
      const data = (resp && resp.data) || {};
      if (resp && resp.ok && data.ok && data.publicUrl) {
        el('image').value = data.publicUrl;
        if (el('loadRemoteImages')) el('loadRemoteImages').checked = true;
        clearLocalPreviewImage();
        render();
        probeRemotePreviewImage();
        if (typeof saveTemplateDraft === 'function') saveTemplateDraft();
        if (st) st.textContent = `✅ [REMOTE_READY] 업로드 및 익명 공개 GET 검증 완료 (${data.mimeType}, ${data.width}x${data.height}) → ${data.publicUrl}`;
        refreshImageHostStatus();
        if (el('remoteImagesManagerPanel') && el('remoteImagesManagerPanel').open) {
          loadRemoteImagesList();
        }
      } else {
        const reason = data.reason || resp?.error || (resp?.httpStatus ? `HTTP_${resp.httpStatus}` : 'UPLOAD_FAILED');
        if (st) st.textContent = `❌ [${reason}] ${data.message || '이미지 업로드 실패 (기존 이미지 URL 및 초안은 변경되지 않았습니다)'}`;
      }
    } catch (err) {
      if (st) st.textContent = `❌ [UPLOAD_EXCEPTION] ${err.message} (기존 URL/초안 유지됨)`;
    } finally {
      uploadInFlight = false;
      if (btn) btn.disabled = false;
    }
  };
}
async function refreshUnsubscribeStatus() {
  const badge = el('unsubscribeAutoBadge');
  if (!badge) return;
  const { sidecarPort, sidecarToken } = getSidecarConfig();
  const r = await callBg({ action: 'GET_UNSUBSCRIBE_STATUS', sidecarPort, sidecarToken });
  if (r && r.ok && r.data && r.data.ok) {
    autoUnsubConfigured = Boolean(r.data.configured);
    autoUnsubBaseUrl = r.data.publicBaseUrl || '';
    if (el('unsubscribePublicBaseUrl') && autoUnsubBaseUrl && !el('unsubscribePublicBaseUrl').value) {
      el('unsubscribePublicBaseUrl').value = autoUnsubBaseUrl;
    }
    badge.textContent = autoUnsubConfigured
      ? `✅ 구독 취소 자동 관리: 준비됨 (${autoUnsubBaseUrl}/unsubscribe/{토큰})`
      : '⚙️ 구독 취소 자동 관리: 설정 필요 (미리보기·시뮬레이터 자동 삽입 / 상용 발송 차단)';
  } else {
    autoUnsubConfigured = false;
    autoUnsubBaseUrl = '';
    badge.textContent = '⚠️ 구독 취소 자동 관리: 차단됨 (Sidecar 미연결)';
  }
  render();
}

if (el('btnSaveUnsubscribeConfig')) {
  el('btnSaveUnsubscribeConfig').onclick = async () => {
    const st = el('unsubscribeConfigStatus');
    const publicBaseUrl = el('unsubscribePublicBaseUrl') ? el('unsubscribePublicBaseUrl').value.trim() : '';
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    if (st) st.textContent = '⏳ 구독 취소 공개 HTTPS 기본 URL 저장 중...';
    const r = await callBg({ action: 'SAVE_UNSUBSCRIBE_CONFIG', sidecarPort, sidecarToken, payload: { publicBaseUrl } });
    if (r && r.ok && r.data && r.data.ok) {
      if (st) st.textContent = `✅ ${r.data.message || '저장 완료'}`;
      await refreshUnsubscribeStatus();
    } else {
      const err = (r && r.data) || {};
      if (st) st.textContent = `❌ [${err.reason || r?.error || 'SAVE_FAILED'}] ${err.message || '저장 실패'}`;
    }
  };
}

if (el('sidecarPort')) {
  el('sidecarPort').addEventListener('change', () => { try { refreshImageHostStatus(); refreshUnsubscribeStatus(); } catch (_) {} });
}
setTimeout(() => { try { refreshImageHostStatus(); refreshUnsubscribeStatus(); } catch (_) {} }, 50);
if(el('exportHtml'))el('exportHtml').onclick=()=>{const v=values();if(previewFileUrl&&!url(v.image))alert('로컬 이미지는 이메일에 포함되지 않습니다. 공개 HTTPS 이미지 URL을 먼저 입력하세요.');download('xpider-vivpr-template.html','text/html;charset=utf-8',htmlFor(v))};
if(el('exportText'))el('exportText').onclick=()=>{const v=values();const prov=el('emailProviderSelect')?el('emailProviderSelect').value:'RESEND';download('xpider-vivpr-template.txt','text/plain;charset=utf-8',getEffectiveTextForProvider(v,prov));};
if(el('exportJson'))el('exportJson').onclick=()=>download('xpider-vivpr-template.json','application/json',JSON.stringify({version:1,template:values(),note:'No secrets, recipient list or API keys'},null,2));
if(el('desktop'))el('desktop').onclick=()=>{if(el('preview'))el('preview').style.width='100%';if(el('htmlPreviewEditPane'))el('htmlPreviewEditPane').style.width='100%';if(el('gmailTextPreviewPane'))el('gmailTextPreviewPane').style.width='100%';};
if(el('mobile'))el('mobile').onclick=()=>{if(el('preview'))el('preview').style.width='min(360px,100%)';if(el('htmlPreviewEditPane'))el('htmlPreviewEditPane').style.width='min(360px,100%)';if(el('gmailTextPreviewPane'))el('gmailTextPreviewPane').style.width='min(360px,100%)';};

// ===== RC21: Gmail Auto-Text Live Preview & Direct Preview Editing (Text + HTML Visual/Source) =====
const previewEditorState = {
  activeMode: 'HTML', // 'HTML' | 'HTML_EDIT' | 'GMAIL_TEXT'
  htmlEditSubMode: 'VISUAL', // 'VISUAL' | 'SOURCE'
  gmailTextCustomEdited: false,
  customTextSubject: '',
  customTextBody: '',
  lastAutoTextSubject: '',
  lastAutoTextBody: '',
  lastAutoCalmedTriggered: false,
  lastAutoCalmedSummary: '',
  leftChangedWhileTextEdited: false,
  htmlPreviewCustomEdited: false,
  suppressEditorResync: false
};

function decodeHtmlEntitiesClient(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&rsquo;/gi, '’')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rdquo;/gi, '”')
    .replace(/&ldquo;/gi, '“')
    .replace(/&amp;/gi, '&');
}

function stripHtmlToPlainClient(html) {
  let s = String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<div\b[^>]*style\s*=\s*["'][^"']*display\s*:\s*none[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '');
  s = s.replace(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
    const label = decodeHtmlEntitiesClient(String(inner || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const cleanHref = String(href || '').trim();
    if (!label || label.toLowerCase() === cleanHref.toLowerCase()) return cleanHref;
    return `${label} (${cleanHref})`;
  });
  s = s.replace(/<img\b[^>]*>/gi, '');
  s = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6])>/gi, '\n\n')
    .replace(/<\/(div|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntitiesClient(s)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function countEmojiPictographsClient(str) {
  try {
    const m = String(str || '').match(/\p{Extended_Pictographic}/gu);
    return m ? m.length : 0;
  } catch (_) {
    return 0;
  }
}

function stripEmojiPictographsClient(str) {
  try {
    return String(str || '').replace(/\p{Extended_Pictographic}(?:\uFE0E|\uFE0F)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0E|\uFE0F)?)*/gu, '');
  } catch (_) {
    return String(str || '');
  }
}

function countAllCapsLinesClient(str) {
  const lines = String(str || '').replace(/\r\n/g, '\n').split('\n');
  let count = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /https?:\/\//i.test(line)) continue;
    const asciiLetters = line.replace(/[^A-Za-z]/g, '');
    const upperLetters = line.replace(/[^A-Z]/g, '');
    if (asciiLetters.length >= 10 && (upperLetters.length / asciiLetters.length) >= 0.8) count++;
  }
  return count;
}

function cleanSubjectHygieneClient(subject) {
  let s = String(subject || '').replace(/[\r\n\0]+/g, ' ').trim();
  if (!s) return s;
  s = s.replace(/!{2,}/g, '!').replace(/\?{2,}/g, '?').replace(/\${2,}/g, '$').replace(/\s{2,}/g, ' ').trim();
  const asciiLetters = s.replace(/[^A-Za-z]/g, '');
  const upperLetters = s.replace(/[^A-Z]/g, '');
  if (asciiLetters.length >= 12 && (upperLetters.length / asciiLetters.length) >= 0.85) {
    s = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  }
  return s;
}

function softenSpamPhrasesClient(str, isSubject = false) {
  let s = decodeHtmlEntitiesClient(String(str || ''));
  if (isSubject) s = s.replace(/^(?:\s*(?:re|fwd|fw|회신|전달)\s*:\s*)+/i, '');
  s = s.replace(/\r\n/g, '\n').split('\n').map(line => {
    if (!line.trim() || /https?:\/\//i.test(line)) return line;
    const asciiLetters = line.replace(/[^A-Za-z]/g, '');
    const upperLetters = line.replace(/[^A-Z]/g, '');
    if (asciiLetters.length >= 10 && (upperLetters.length / asciiLetters.length) >= 0.8) {
      return line.toLowerCase().replace(/[a-z]/, ch => ch.toUpperCase());
    }
    return line;
  }).join('\n');
  if (countEmojiPictographsClient(s) >= 5) {
    let kept = 0;
    try {
      s = s.replace(/\p{Extended_Pictographic}(?:\uFE0E|\uFE0F)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0E|\uFE0F)?)*/gu, m => {
        kept++;
        return kept <= 1 ? m : '';
      });
    } catch (_) {}
  }
  if ((s.match(/!/g) || []).length >= 6) {
    let exSeen = 0;
    s = s.replace(/!/g, () => {
      exSeen++;
      return exSeen <= 2 ? '!' : '.';
    });
  }
  return s
    .replace(/!{2,}/g, '.')
    .replace(/\?{2,}/g, '?')
    .replace(/\${2,}/g, '$')
    .replace(/100%\s*(보장|확정)/gi, '안내')
    .replace(/무조건\s*무료/gi, '무료 안내')
    .replace(/무료\s*증정/gi, '혜택 안내')
    .replace(/긴급\s*클릭/gi, '내용 확인')
    .replace(/지금\s*당장/gi, '편하신 시간에')
    .replace(/초특가|한정\s*특가/gi, '프로모션 안내')
    .replace(/당첨\s*(안내|보장)/gi, '이벤트 안내')
    .replace(/최저가\s*보장/gi, '가격 안내')
    .replace(/(수익|확정)\s*(보장|수익)/gi, '서비스 안내')
    .replace(/선착순\s*마감/gi, '일정 안내')
    .replace(/\bfree\s+money\b/gi, 'special offer')
    .replace(/\bguaranteed\s+(income|profit)\b/gi, 'service update')
    .replace(/\bact\s+now\b/gi, 'learn more')
    .replace(/\bclick\s+here\s+now\b/gi, 'view details')
    .replace(/\b100%\s+free\b/gi, 'complimentary')
    .replace(/\bclaim\s+your\s+prize\b/gi, 'view event details')
    .replace(/\burgent\s+response\b/gi, 'follow-up')
    .replace(/\bgrand\s+reopening\s+holiday\s+special\b/gi, 'New location holiday update')
    .replace(/\bgrand\s+reopening\b/gi, 'New location opening')
    .replace(/\bholiday\s+special\b/gi, 'Holiday update')
    .replace(/\blimited[- ]time\s+offer\b/gi, 'seasonal note')
    .replace(/\bflash\s+sale\b/gi, 'seasonal update')
    .replace(/\bnow\s+booking\b/gi, 'Booking open')
    .replace(/\bbook\s+now\b/gi, 'Book online')
    .replace(/\breserve\s+([^\n.!?]{1,40})\s+today\b/gi, 'Reserve $1')
    .replace(/\b(\d{1,2})%\s*off\b/gi, '$1% savings')
    .replace(/안\s+녕하세요/g, '안녕하세요')
    .replace(/되요/g, '돼요')
    .replace(/할께요/g, '할게요')
    .replace(/뵙겠읍니다/g, '뵙겠습니다')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

function buildCleanNaturalHtmlFromPlainText(plainText) {
  const lines = decodeHtmlEntitiesClient(String(plainText || '')).replace(/\r\n/g, '\n').split('\n');
  const paras = [];
  let buf = [];
  for (const line of lines) {
    if (!line.trim()) {
      if (buf.length) { paras.push(buf.join('<br>')); buf = []; }
    } else {
      const linked = esc(line.trim()).replace(
        /(https?:\/\/[^\s<>"')\]}]+?)([.,;:!?)\]}]*)(?=\s|$|<|&gt;|&quot;)/gi,
        (_, rawUrl, trailing) => `<a href="${rawUrl}" style="color:#1a73e8;text-decoration:underline;">${rawUrl}</a>${trailing}`
      );
      buf.push(linked);
    }
  }
  if (buf.length) paras.push(buf.join('<br>'));
  const inner = paras.map(p => `<p style="margin:0 0 12px 0;">${p}</p>`).join('\n');
  return `<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#222222;">\n${inner}\n</div>`;
}

function computeGmailAutoTextDraft(v) {
  const autoCalmEnabled = !el('spamOptAutoCalmPromo') || Boolean(el('spamOptAutoCalmPromo').checked);
  const rawSubject = String(v.subject || '').trim();
  const rawBaseText = importedHtmlLayout
    ? stripHtmlToPlainClient(importedHtmlLayout)
    : textFor(v);
  const cleanedSourceText = String(rawBaseText || '')
    .replace(/^구독\s*취소\s*:.*preview-sample-only[^\n]*$/gim, '')
    .replace(/https?:\/\/[^\s"'<>]+\/unsubscribe\/preview-sample-only[^\n]*/gi, '')
    .replace(/^\[[^\]]*https?:\/\/[^\]]+\]\s*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const combo = `${rawSubject}\n${cleanedSourceText}`;
  const emojis = countEmojiPictographsClient(combo);
  const capsLines = countAllCapsLinesClient(cleanedSourceText);
  const hasPct = /\b\d{1,2}%\s*off\b/i.test(combo);
  const matches = combo.match(/\b(grand\s+reopening|holiday\s+special|now\s+booking|book\s+now|limited[- ]time\s+offer|reserve\b[^.\n]{0,40}\btoday|don['’]t\s+miss\s+out|special\s+offer|flash\s+sale)\b/gi) || [];
  const excls = (combo.match(/!/g) || []).length;
  const densityHit = matches.length >= 2 || (hasPct && matches.length >= 1) || excls >= 6;
  const shouldCalm = autoCalmEnabled && (emojis >= 5 || capsLines >= 3 || densityHit);

  if (shouldCalm) {
    const softenedSubj = stripEmojiPictographsClient(softenSpamPhrasesClient(rawSubject, true)).replace(/\s{2,}/g, ' ').trim();
    const outSubject = cleanSubjectHygieneClient(softenedSubj || rawSubject);
    let calmedText = softenSpamPhrasesClient(cleanedSourceText, false);
    if (countEmojiPictographsClient(calmedText) > 0) {
      calmedText = stripEmojiPictographsClient(calmedText)
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/^[ \t]+/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    return {
      subject: outSubject,
      text: calmedText,
      autoCalmedTriggered: true,
      summary: `강한 프로모션 패턴 감지(이모지 ${emojis}개 · 대문자 줄 ${capsLines}줄 · 느낌표 ${excls}개) → 차분한 텍스트 기반 이메일로 자동 변환됨`
    };
  }
  return {
    subject: cleanSubjectHygieneClient(rawSubject),
    text: cleanedSourceText,
    autoCalmedTriggered: false,
    summary: autoCalmEnabled
      ? 'Gmail 텍스트 기반 캠페인 구조로 정리됨 (강한 프로모션 패턴 미감지 — 원문 톤 유지)'
      : '자동 프로모션 완화 옵션 해제됨 — 기본 텍스트 기반 캠페인 표시'
  };
}

function sanitizeVisualCssStyle(styleStr) {
  const s = String(styleStr || '');
  if (!s || /expression\s*\(|javascript\s*:|vbscript\s*:|url\s*\(\s*['"]?\s*(?:javascript|data\s*:\s*text\/html)/i.test(s)) return '';
  return s.replace(/position\s*:\s*fixed/gi, 'position:relative').slice(0, 600);
}

function sanitizeHtmlForVisualEditor(rawHtml, allowRemoteImages) {
  const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
  let base = String(rawHtml || '');
  if (storeApi && typeof storeApi.sanitizeImportedHtmlFragment === 'function') {
    base = storeApi.sanitizeImportedHtmlFragment(base).sanitizedHtml;
  }
  const bodyMatch = base.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const inner = bodyMatch ? bodyMatch[1] : base;
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${inner}</div>`, 'text/html');
  const root = doc.body.firstElementChild || doc.body;
  const ALLOWED_TAGS = new Set(['DIV', 'P', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'A', 'IMG', 'UL', 'OL', 'LI', 'HR', 'BLOCKQUOTE', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TD', 'TH']);

  const cleanNode = (node) => {
    if (!node) return null;
    if (node.nodeType === 3) return document.createTextNode(node.nodeValue || '');
    if (node.nodeType !== 1) return null;
    const tag = node.tagName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED' || tag === 'FORM' || tag === 'SVG' || tag === 'MATH' || tag === 'META' || tag === 'LINK') {
      return null;
    }
    const rawStyle = node.getAttribute('style') || '';
    if (tag === 'DIV' && /display\s*:\s*none/i.test(rawStyle) && /font-size\s*:\s*1px/i.test(rawStyle)) {
      return null;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      const frag = document.createDocumentFragment();
      for (const ch of Array.from(node.childNodes)) {
        const cleaned = cleanNode(ch);
        if (cleaned) frag.appendChild(cleaned);
      }
      return frag;
    }
    if (tag === 'IMG') {
      const src = (node.getAttribute('src') || node.getAttribute('data-xpider-blocked-src') || '').trim();
      const alt = (node.getAttribute('alt') || '').trim();
      const isLocal = /^data:image\/(png|jpeg|jpg|webp|gif);/i.test(src) || /^blob:/i.test(src);
      const isHttps = /^https:\/\//i.test(src);
      if (!isLocal && !isHttps) return null;
      if (isHttps && !allowRemoteImages) {
        const chip = document.createElement('span');
        chip.className = 'blocked-img-chip';
        chip.setAttribute('contenteditable', 'false');
        chip.setAttribute('data-xpider-blocked-img', '1');
        chip.setAttribute('data-xpider-blocked-src', src);
        chip.setAttribute('data-xpider-blocked-alt', alt);
        if (node.getAttribute('width')) chip.setAttribute('data-xpider-blocked-width', node.getAttribute('width'));
        if (rawStyle) chip.setAttribute('data-xpider-blocked-style', sanitizeVisualCssStyle(rawStyle));
        chip.textContent = `🖼️ [외부 이미지 보존됨${alt ? `: ${alt}` : ''}] (편집 저장 시 원래 HTTPS URL 유지)`;
        return chip;
      }
      const imgEl = document.createElement('img');
      imgEl.setAttribute('src', src);
      if (alt) imgEl.setAttribute('alt', alt);
      if (node.getAttribute('width')) imgEl.setAttribute('width', String(node.getAttribute('width')).replace(/[^0-9%px]/g, ''));
      const safeSt = sanitizeVisualCssStyle(rawStyle) || 'display:block;max-width:100%;height:auto;border-radius:8px;margin:0 0 18px;';
      imgEl.setAttribute('style', safeSt);
      return imgEl;
    }

    const outEl = document.createElement(tag.toLowerCase());
    const safeStyle = sanitizeVisualCssStyle(rawStyle);
    if (safeStyle) outEl.setAttribute('style', safeStyle);
    if (tag === 'A') {
      const href = (node.getAttribute('href') || '').trim();
      if (/^https:\/\//i.test(href) || /^mailto:/i.test(href)) {
        outEl.setAttribute('href', href);
        outEl.setAttribute('target', '_blank');
        outEl.setAttribute('rel', 'noopener noreferrer');
      } else {
        outEl.setAttribute('href', '#');
      }
    } else if (tag === 'TABLE' || tag === 'TD' || tag === 'TH') {
      for (const attr of ['role', 'width', 'align', 'cellpadding', 'cellspacing']) {
        const av = node.getAttribute(attr);
        if (av && /^[A-Za-z0-9%._-]+$/.test(av)) outEl.setAttribute(attr, av);
      }
    }
    for (const ch of Array.from(node.childNodes)) {
      const cleaned = cleanNode(ch);
      if (cleaned) outEl.appendChild(cleaned);
    }
    return outEl;
  };

  const frag = document.createDocumentFragment();
  for (const ch of Array.from(root.childNodes)) {
    const cleaned = cleanNode(ch);
    if (cleaned) frag.appendChild(cleaned);
  }
  return frag;
}

function serializeVisualEditorHtml(container) {
  if (!container) return '';
  const clone = container.cloneNode(true);
  const blockedChips = clone.querySelectorAll('[data-xpider-blocked-img="1"]');
  for (const chip of Array.from(blockedChips)) {
    const origSrc = chip.getAttribute('data-xpider-blocked-src') || '';
    if (/^https:\/\//i.test(origSrc)) {
      const img = document.createElement('img');
      img.setAttribute('src', origSrc);
      const alt = chip.getAttribute('data-xpider-blocked-alt') || '';
      if (alt) img.setAttribute('alt', alt);
      const w = chip.getAttribute('data-xpider-blocked-width') || '560';
      if (w) img.setAttribute('width', w);
      img.setAttribute('style', chip.getAttribute('data-xpider-blocked-style') || 'display:block;max-width:100%;width:100%;height:auto;border-radius:8px;border:0;margin:0 0 24px');
      chip.replaceWith(img);
    } else {
      chip.remove();
    }
  }
  const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
  const rawOut = clone.innerHTML.trim();
  return storeApi && typeof storeApi.sanitizeImportedHtmlFragment === 'function'
    ? storeApi.sanitizeImportedHtmlFragment(rawOut).sanitizedHtml
    : rawOut;
}

function updatePreviewEditActiveStrip() {
  const strip = el('previewEditActiveStrip');
  if (!strip) return;
  const parts = [];
  if (previewEditorState.gmailTextCustomEdited) {
    parts.push('📝 Gmail 텍스트 직접 편집 적용 중');
  }
  if (previewEditorState.htmlPreviewCustomEdited && importedHtmlLayout) {
    parts.push('✏️ HTML 미리보기 직접 편집 적용 중');
  }
  if (parts.length === 0) {
    strip.className = 'preview-edit-strip';
    strip.textContent = '';
    return;
  }
  strip.className = 'preview-edit-strip visible';
  strip.textContent = `✅ ${parts.join(' · ')} — 발송 시 미리보기에서 수정한 내용이 반영됩니다.`;
}

function updateGmailTextPreviewMeta() {
  const subjEl = el('gmailTextPreviewSubject');
  const bodyEl = el('gmailTextPreviewBody');
  const badge = el('gmailTextPreviewBadge');
  const meta = el('gmailTextLengthMeta');
  const note = el('gmailTextConversionNote');
  const footerBox = el('gmailTextComplianceFooterPreview');
  const subj = subjEl ? subjEl.value : '';
  const body = bodyEl ? bodyEl.value : '';
  const encodedApprox = encodeURIComponent(subj).length + encodeURIComponent(body).length;
  const fitFlag = encodedApprox <= 1550 ? '웹 작성창 URL 한도 여유 ✅' : '본문 길이 큼 (URL 자동 요약 시 [📋 본문 복사]로 Ctrl+V 가능)';
  if (meta) meta.textContent = `제목 ${subj.length}자 · 본문 ${body.length}자 · ${fitFlag}`;
  if (badge) {
    badge.className = previewEditorState.gmailTextCustomEdited ? 'preview-badge-edited' : 'preview-badge-auto';
    badge.textContent = previewEditorState.gmailTextCustomEdited
      ? '✏️ 사용자 직접 편집 적용 중'
      : (previewEditorState.lastAutoCalmedTriggered ? '✨ Gmail 프로모션 → 텍스트형 자동 변환됨' : '📝 Gmail 텍스트 기반 캠페인');
  }
  if (note) {
    if (previewEditorState.gmailTextCustomEdited) {
      note.textContent = previewEditorState.leftChangedWhileTextEdited
        ? '✏️ 직접 편집한 Gmail 제목·본문이 잠금 보호되고 있습니다 (좌측 에디터가 변경되었지만 직접 수정본을 덮어쓰지 않았습니다 · 다시 자동 변환하려면 [🔄 자동 변환 원본으로 복원] 클릭).'
        : '✏️ 직접 편집 적용 중: Gmail 웹 작성창 열기 및 Gmail API 발송 시 아래 수정된 제목과 본문이 그대로 발송됩니다.';
    } else {
      note.textContent = `✨ ${previewEditorState.lastAutoCalmedSummary || 'Gmail 발송용 텍스트 기반 캠페인이 실시간 표시됩니다.'} — 아래 입력창에서 바로 문구를 수정할 수 있습니다.`;
    }
  }
  if (footerBox) {
    const v = values();
    const gAddr = (el('gmailPhysicalAddress') && el('gmailPhysicalAddress').value.trim()) || v.address || '';
    const useSigned = !el('webComposeIncludeSignedUnsub') || Boolean(el('webComposeIncludeSignedUnsub').checked);
    const unsubHost = (el('gmailCustomUnsubBaseInput') && el('gmailCustomUnsubBaseInput').value.trim()) || autoUnsubBaseUrl || 'https://unsubscribe.vivpr.pro';
    const lines = ['📌 발송 시 자동 부착되는 법적 푸터 (수정 불가):'];
    lines.push(gAddr ? `• 발신자 물리적 주소: ${gAddr}` : '• 발신자 물리적 주소: (미입력 — 좌측 사업자 주소 또는 Gmail 물리적 주소 입력 권장)');
    lines.push(useSigned ? `• 수신거부: ${unsubHost.replace(/\/+$/, '')}/unsubscribe/{수신자별_서명토큰}` : '• 수신거부: 회신("수신거부" / "unsubscribe") 안내 문구 자동 부착');
    footerBox.textContent = lines.join('\n');
  }
  updatePreviewEditActiveStrip();
}

function refreshGmailTextPreviewFromSource(v, sidecarOpt = null) {
  const autoDraft = computeGmailAutoTextDraft(v || values());
  let nextSubj = autoDraft.subject;
  let nextText = autoDraft.text;
  let calmed = autoDraft.autoCalmedTriggered;
  let summary = autoDraft.summary;

  if (sidecarOpt && sidecarOpt.provider === 'GMAIL' && sidecarOpt.optimized) {
    const autoCalmFx = (sidecarOpt.autoFixesApplied || []).find(f => f.code === 'AUTO_CALMED_PROMO_TO_TEXT_STRUCTURE');
    if (autoCalmFx) {
      if (sidecarOpt.optimized.subject) nextSubj = String(sidecarOpt.optimized.subject).trim();
      if (sidecarOpt.optimized.text) {
        nextText = String(sidecarOpt.optimized.text)
          .replace(/^구독\s*취소\s*:.*preview-sample-only[^\n]*$/gim, '')
          .replace(/https?:\/\/[^\s"'<>]+\/unsubscribe\/preview-sample-only[^\n]*/gi, '')
          .trim();
      }
      calmed = true;
      summary = autoCalmFx.detail || summary;
    }
  }

  const autoChanged = nextSubj !== previewEditorState.lastAutoTextSubject || nextText !== previewEditorState.lastAutoTextBody;
  previewEditorState.lastAutoTextSubject = nextSubj;
  previewEditorState.lastAutoTextBody = nextText;
  previewEditorState.lastAutoCalmedTriggered = calmed;
  previewEditorState.lastAutoCalmedSummary = summary;

  if (!previewEditorState.gmailTextCustomEdited) {
    if (el('gmailTextPreviewSubject') && el('gmailTextPreviewSubject').value !== nextSubj) {
      el('gmailTextPreviewSubject').value = nextSubj;
    }
    if (el('gmailTextPreviewBody') && el('gmailTextPreviewBody').value !== nextText) {
      el('gmailTextPreviewBody').value = nextText;
    }
    previewEditorState.leftChangedWhileTextEdited = false;
  } else if (autoChanged) {
    previewEditorState.leftChangedWhileTextEdited = true;
  }
  updateGmailTextPreviewMeta();
}

function syncHtmlEditorFromSource(v) {
  const visEl = el('htmlPreviewVisualEditor');
  const srcEl = el('htmlPreviewSourceEditor');
  const allowRemote = Boolean(el('loadRemoteImages') && el('loadRemoteImages').checked);
  const fullHtml = htmlFor(v || values(), true);
  if (visEl) {
    visEl.replaceChildren(sanitizeHtmlForVisualEditor(fullHtml, allowRemote));
  }
  if (srcEl) {
    const bodyMatch = htmlFor(v || values(), false).match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const bodyInner = bodyMatch ? bodyMatch[1].replace(/<div\b[^>]*style\s*=\s*["'][^"']*display\s*:\s*none[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '').trim() : htmlFor(v || values(), false);
    srcEl.value = importedHtmlLayout || bodyInner;
  }
  const badge = el('htmlPreviewEditBadge');
  if (badge) {
    badge.className = previewEditorState.htmlPreviewCustomEdited && importedHtmlLayout ? 'preview-badge-edited' : 'preview-badge-auto';
    badge.textContent = previewEditorState.htmlPreviewCustomEdited && importedHtmlLayout
      ? '✏️ HTML 직접 편집 적용 중'
      : '🎨 HTML 직접 편집 (클릭해 수정)';
  }
  updatePreviewEditActiveStrip();
}

function syncLivePreviewEditorsFromSource(v) {
  if (previewEditorState.suppressEditorResync) return;
  refreshGmailTextPreviewFromSource(v);
  if (previewEditorState.activeMode === 'HTML_EDIT') {
    syncHtmlEditorFromSource(v);
  } else {
    updatePreviewEditActiveStrip();
  }
}

function setHtmlEditSubMode(subMode) {
  const next = subMode === 'SOURCE' ? 'SOURCE' : 'VISUAL';
  previewEditorState.htmlEditSubMode = next;
  const isSrc = next === 'SOURCE';
  if (el('htmlPreviewVisualEditor')) el('htmlPreviewVisualEditor').style.display = isSrc ? 'none' : 'block';
  if (el('htmlVisualToolbar')) el('htmlVisualToolbar').style.display = isSrc ? 'none' : 'flex';
  if (el('htmlPreviewSourceEditor')) el('htmlPreviewSourceEditor').style.display = isSrc ? 'block' : 'none';
  if (el('btnHtmlEditVisual')) el('btnHtmlEditVisual').className = isSrc ? 'preview-tab-btn' : 'preview-tab-btn active';
  if (el('btnHtmlEditSource')) el('btnHtmlEditSource').className = isSrc ? 'preview-tab-btn active' : 'preview-tab-btn';
  syncHtmlEditorFromSource(values());
}

function setPreviewMode(mode) {
  const norm = (mode === 'HTML_EDIT' || mode === 'GMAIL_TEXT') ? mode : 'HTML';
  previewEditorState.activeMode = norm;
  const map = {
    HTML: el('btnPreviewModeHtml'),
    HTML_EDIT: el('btnPreviewModeHtmlEdit'),
    GMAIL_TEXT: el('btnPreviewModeGmailText')
  };
  for (const [k, btn] of Object.entries(map)) {
    if (btn) btn.className = k === norm ? 'preview-tab-btn active' : 'preview-tab-btn';
  }
  if (el('preview')) el('preview').style.display = norm === 'HTML' ? 'block' : 'none';
  if (el('htmlPreviewEditPane')) el('htmlPreviewEditPane').style.display = norm === 'HTML_EDIT' ? 'block' : 'none';
  if (el('gmailTextPreviewPane')) el('gmailTextPreviewPane').style.display = norm === 'GMAIL_TEXT' ? 'block' : 'none';

  const v = values();
  if (norm === 'HTML_EDIT') {
    syncHtmlEditorFromSource(v);
  } else if (norm === 'GMAIL_TEXT') {
    refreshGmailTextPreviewFromSource(v);
  }
  updatePreviewEditActiveStrip();
}

function getEffectiveSubjectForProvider(v, provider = 'RESEND') {
  const isGmail = String(provider || '').toUpperCase() === 'GMAIL';
  if (isGmail && previewEditorState.gmailTextCustomEdited && previewEditorState.customTextSubject.trim()) {
    return previewEditorState.customTextSubject.trim();
  }
  return String((v || values()).subject || '').trim();
}

function getEffectiveTextForProvider(v, provider = 'RESEND') {
  const isGmail = String(provider || '').toUpperCase() === 'GMAIL';
  if (isGmail && previewEditorState.gmailTextCustomEdited) {
    return previewEditorState.customTextBody;
  }
  if (isGmail && previewEditorState.lastAutoTextBody && (!el('spamOptAutoCalmPromo') || el('spamOptAutoCalmPromo').checked)) {
    return previewEditorState.lastAutoTextBody;
  }
  return textFor(v || values());
}

function getEffectiveHtmlForProvider(v, provider = 'RESEND') {
  const isGmail = String(provider || '').toUpperCase() === 'GMAIL';
  if (isGmail && previewEditorState.gmailTextCustomEdited && previewEditorState.customTextBody.trim()) {
    return buildCleanNaturalHtmlFromPlainText(previewEditorState.customTextBody);
  }
  return htmlFor(v || values());
}

function applyHtmlPreviewDirectEdit(sanitizedHtmlFrag, sourceTag) {
  importedHtmlLayout = sanitizedHtmlFrag;
  previewEditorState.htmlPreviewCustomEdited = true;
  studioDirty = true;
  updateHtmlLayoutBanner();
  const v = values();
  previewEditorState.suppressEditorResync = true;
  try {
    if (el('preview')) el('preview').srcdoc = htmlFor(v, true);
    refreshGmailTextPreviewFromSource(v);
    if (sourceTag === 'VISUAL' && el('htmlPreviewSourceEditor')) {
      el('htmlPreviewSourceEditor').value = importedHtmlLayout;
    } else if (sourceTag === 'SOURCE' && el('htmlPreviewVisualEditor')) {
      const allowRemote = Boolean(el('loadRemoteImages') && el('loadRemoteImages').checked);
      el('htmlPreviewVisualEditor').replaceChildren(sanitizeHtmlForVisualEditor(htmlFor(v, true), allowRemote));
    }
    const badge = el('htmlPreviewEditBadge');
    if (badge) {
      badge.className = 'preview-badge-edited';
      badge.textContent = '✏️ HTML 직접 편집 적용 중';
    }
    const meta = el('htmlPreviewEditMeta');
    if (meta) meta.textContent = `✅ HTML 직접 수정 반영됨 (${importedHtmlLayout.length}자 · 발송 및 미리보기에 즉시 적용)`;
    updatePreviewEditActiveStrip();
  } finally {
    previewEditorState.suppressEditorResync = false;
  }
}

if (el('btnPreviewModeHtml')) el('btnPreviewModeHtml').onclick = () => setPreviewMode('HTML');
if (el('btnPreviewModeHtmlEdit')) el('btnPreviewModeHtmlEdit').onclick = () => setPreviewMode('HTML_EDIT');
if (el('btnPreviewModeGmailText')) el('btnPreviewModeGmailText').onclick = () => setPreviewMode('GMAIL_TEXT');
if (el('btnSwitchToHtmlFromText')) el('btnSwitchToHtmlFromText').onclick = () => setPreviewMode('HTML');
if (el('btnHtmlEditVisual')) el('btnHtmlEditVisual').onclick = () => setHtmlEditSubMode('VISUAL');
if (el('btnHtmlEditSource')) el('btnHtmlEditSource').onclick = () => setHtmlEditSubMode('SOURCE');
if (el('btnSyncHtmlEditToPreview')) el('btnSyncHtmlEditToPreview').onclick = () => setPreviewMode('HTML');

if (el('htmlVisualToolbar')) {
  el('htmlVisualToolbar').addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-html-cmd]') : null;
    if (!btn) return;
    const cmd = btn.getAttribute('data-html-cmd');
    const visEl = el('htmlPreviewVisualEditor');
    if (!cmd || !visEl) return;
    visEl.focus();
    try {
      if (typeof document.execCommand === 'function') document.execCommand(cmd, false, null);
    } catch (_) {}
    applyHtmlPreviewDirectEdit(serializeVisualEditorHtml(visEl), 'VISUAL');
  });
}

if (el('btnHtmlInsertLink')) {
  el('btnHtmlInsertLink').onclick = () => {
    const visEl = el('htmlPreviewVisualEditor');
    if (!visEl) return;
    const hrefRaw = typeof window.prompt === 'function' ? window.prompt('삽입할 HTTPS 링크 주소를 입력하세요 (https://...)', 'https://') : '';
    const safeHref = url(String(hrefRaw || '').trim());
    if (!safeHref) {
      if (el('htmlPreviewEditMeta')) el('htmlPreviewEditMeta').textContent = '⚠️ https:// 로 시작하는 유효한 링크만 삽입할 수 있습니다.';
      return;
    }
    visEl.focus();
    try {
      if (typeof document.execCommand === 'function') document.execCommand('createLink', false, safeHref);
    } catch (_) {}
    applyHtmlPreviewDirectEdit(serializeVisualEditorHtml(visEl), 'VISUAL');
  };
}

let htmlVisualEditTimer = null;
if (el('htmlPreviewVisualEditor')) {
  el('htmlPreviewVisualEditor').addEventListener('input', () => {
    if (htmlVisualEditTimer) clearTimeout(htmlVisualEditTimer);
    htmlVisualEditTimer = setTimeout(() => {
      const visEl = el('htmlPreviewVisualEditor');
      if (!visEl) return;
      applyHtmlPreviewDirectEdit(serializeVisualEditorHtml(visEl), 'VISUAL');
    }, 120);
  });
}

let htmlSourceEditTimer = null;
if (el('htmlPreviewSourceEditor')) {
  el('htmlPreviewSourceEditor').addEventListener('input', () => {
    if (htmlSourceEditTimer) clearTimeout(htmlSourceEditTimer);
    htmlSourceEditTimer = setTimeout(() => {
      const srcEl = el('htmlPreviewSourceEditor');
      if (!srcEl) return;
      const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
      const cleaned = storeApi && typeof storeApi.sanitizeImportedHtmlFragment === 'function'
        ? storeApi.sanitizeImportedHtmlFragment(srcEl.value).sanitizedHtml
        : srcEl.value;
      applyHtmlPreviewDirectEdit(cleaned, 'SOURCE');
    }, 180);
  });
}

if (el('btnResetHtmlPreviewEdit')) {
  el('btnResetHtmlPreviewEdit').onclick = () => {
    importedHtmlLayout = '';
    previewEditorState.htmlPreviewCustomEdited = false;
    updateHtmlLayoutBanner();
    render();
    if (el('htmlPreviewEditMeta')) el('htmlPreviewEditMeta').textContent = '🔄 좌측 기본 에디터 HTML 구조로 복원되었습니다.';
  };
}

if (el('btnSyncHtmlEditTextToLeft')) {
  el('btnSyncHtmlEditTextToLeft').onclick = () => {
    const plain = stripHtmlToPlainClient(importedHtmlLayout || htmlFor(values(), false))
      .replace(/^구독\s*취소\s*:.*$/gim, '')
      .trim();
    if (plain && el('body')) {
      el('body').value = plain;
      studioDirty = true;
      render();
      if (el('htmlPreviewEditMeta')) el('htmlPreviewEditMeta').textContent = '⬅️ HTML 미리보기에서 추출한 텍스트를 좌측 본문 입력창에 반영했습니다.';
    }
  };
}

if (el('gmailTextPreviewSubject')) {
  el('gmailTextPreviewSubject').addEventListener('input', () => {
    previewEditorState.gmailTextCustomEdited = true;
    previewEditorState.customTextSubject = el('gmailTextPreviewSubject').value;
    if (!previewEditorState.customTextBody && el('gmailTextPreviewBody')) {
      previewEditorState.customTextBody = el('gmailTextPreviewBody').value;
    }
    previewEditorState.leftChangedWhileTextEdited = false;
    studioDirty = true;
    updateGmailTextPreviewMeta();
  });
}

if (el('gmailTextPreviewBody')) {
  el('gmailTextPreviewBody').addEventListener('input', () => {
    previewEditorState.gmailTextCustomEdited = true;
    previewEditorState.customTextBody = el('gmailTextPreviewBody').value;
    if (!previewEditorState.customTextSubject && el('gmailTextPreviewSubject')) {
      previewEditorState.customTextSubject = el('gmailTextPreviewSubject').value;
    }
    previewEditorState.leftChangedWhileTextEdited = false;
    studioDirty = true;
    updateGmailTextPreviewMeta();
  });
}

if (el('btnResetGmailTextPreview')) {
  el('btnResetGmailTextPreview').onclick = () => {
    previewEditorState.gmailTextCustomEdited = false;
    previewEditorState.customTextSubject = '';
    previewEditorState.customTextBody = '';
    previewEditorState.leftChangedWhileTextEdited = false;
    refreshGmailTextPreviewFromSource(values());
  };
}

if (el('btnSyncGmailTextToLeftEditor')) {
  el('btnSyncGmailTextToLeftEditor').onclick = () => {
    const s = el('gmailTextPreviewSubject') ? el('gmailTextPreviewSubject').value.trim() : '';
    const b = el('gmailTextPreviewBody') ? el('gmailTextPreviewBody').value.trim() : '';
    if (s && el('subject')) el('subject').value = s;
    if (b && el('body')) el('body').value = b;
    studioDirty = true;
    render();
    if (el('gmailTextConversionNote')) {
      el('gmailTextConversionNote').textContent = '⬅️ 현재 Gmail 텍스트 미리보기의 제목과 본문을 좌측 기본 에디터에 반영했습니다.';
    }
  };
}

if (el('btnCopyGmailTextPreview')) {
  el('btnCopyGmailTextPreview').onclick = async () => {
    const b = el('gmailTextPreviewBody') ? el('gmailTextPreviewBody').value : '';
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(b);
      if (el('btnCopyGmailTextPreview')) {
        el('btnCopyGmailTextPreview').textContent = '✅ 복사됨';
        setTimeout(() => { if (el('btnCopyGmailTextPreview')) el('btnCopyGmailTextPreview').textContent = '📋 텍스트 본문 복사'; }, 1500);
      }
    } catch (_) {}
  };
}

render();

// === Real-Time Detailed Debug Logger (Copy / Save for Debugging, Auto-Redacted) ===
const STUDIO_DEBUG_STORAGE_KEY = 'xpider_email_studio_debug_logs_v1';
const STUDIO_DEBUG_MAX = 400;
let studioDebugEntries = [];
let studioDebugSeq = 0;

function redactDebugVal(val, depth = 0) {
  if (depth > 4) return '[TRUNCATED]';
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    return val
      .replace(/re_[A-Za-z0-9_-]{8,}/g, 're_[REDACTED]')
      .replace(/AIza[A-Za-z0-9_-]{8,}/g, 'AIza[REDACTED]')
      .replace(/gh[po]_[A-Za-z0-9_]{8,}/g, 'gh_[REDACTED]')
      .replace(/Bearer\s+[A-Za-z0-9._-]{10,}/gi, 'Bearer [REDACTED]')
      .slice(0, 500);
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.slice(0, 25).map(v => redactDebugVal(v, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val).slice(0, 28)) {
      if (/^(sidecarToken|token|apiKey|password|secret|authorization)$/i.test(k)) {
        out[k] = v ? '[REDACTED]' : '';
      } else {
        out[k] = redactDebugVal(v, depth + 1);
      }
    }
    return out;
  }
  return String(val);
}

function saveDebugLogsSession() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(STUDIO_DEBUG_STORAGE_KEY, JSON.stringify(studioDebugEntries.slice(-250)));
    }
  } catch (_) {}
}

function loadDebugLogsSession() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(STUDIO_DEBUG_STORAGE_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          studioDebugEntries = arr.slice(-STUDIO_DEBUG_MAX);
          studioDebugSeq = studioDebugEntries.reduce((m, e) => Math.max(m, Number(e.seq || 0)), 0);
        }
      }
    }
  } catch (_) {}
}

function formatDebugEntryLine(e) {
  const detailStr = e.detail !== undefined && e.detail !== null
    ? ' ' + (typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail))
    : '';
  return `[#${e.seq}] ${e.ts} [${e.level}][${e.category}] ${e.event}${detailStr}`;
}

function renderStudioDebugLogs() {
  const outEl = el('studioDebugLogOutput');
  const badgeEl = el('debugLogCountBadge');
  const filterVal = el('debugLogFilter') ? el('debugLogFilter').value : 'ALL';
  const filtered = studioDebugEntries.filter(e => {
    if (filterVal === 'ALL') return true;
    if (filterVal === 'ERROR') return e.level === 'ERROR' || e.level === 'WARN';
    return e.category === filterVal;
  });
  if (badgeEl) badgeEl.textContent = `${filtered.length} / ${studioDebugEntries.length}건`;
  if (outEl) {
    outEl.textContent = filtered.length
      ? filtered.map(formatDebugEntryLine).join('\n')
      : '(선택된 필터에 해당하는 로그 없음)';
    outEl.scrollTop = outEl.scrollHeight;
  }
}

function studioDebugLog(level, category, event, detail = null) {
  studioDebugSeq++;
  const entry = {
    seq: studioDebugSeq,
    ts: new Date().toISOString(),
    level: String(level || 'INFO').toUpperCase(),
    category: String(category || 'UI').toUpperCase(),
    event: String(event || 'EVENT'),
    ...(detail !== null && detail !== undefined ? { detail: redactDebugVal(detail) } : {})
  };
  studioDebugEntries.push(entry);
  if (studioDebugEntries.length > STUDIO_DEBUG_MAX) {
    studioDebugEntries.splice(0, studioDebugEntries.length - STUDIO_DEBUG_MAX);
  }
  saveDebugLogsSession();
  renderStudioDebugLogs();
  return entry;
}

loadDebugLogsSession();
if (typeof window !== 'undefined') {
  window.addEventListener('error', (ev) => {
    studioDebugLog('ERROR', 'UI', 'WINDOW_ERROR', { message: ev?.message || 'unknown', file: ev?.filename || '', line: ev?.lineno || 0 });
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev?.reason;
    studioDebugLog('ERROR', 'UI', 'UNHANDLED_REJECTION', { message: r?.message || String(r || 'unknown') });
  });
}

function callBg(msg, opts = {}) {
  const action = String(msg?.action || 'UNKNOWN');
  const defaultTimeoutMs = action === 'INSTALL_APP_UPDATE'
    ? 130000
    : (action === 'RECONCILE_CAMPAIGN_RESEND'
    ? 95000
    : (action === 'UPLOAD_EMAIL_IMAGE'
      ? 75000
      : (action === 'SYNC_EMAIL_PRODUCTION_RECIPIENTS'
        ? 50000
        : (action === 'PREPARE_GMAIL_QUEUE' || action === 'LIST_UPLOADED_EMAIL_IMAGES' || action === 'DELETE_UPLOADED_EMAIL_IMAGE'
          ? 50000
          : ((action === 'SEND_REAL_TEST_EMAIL' || action === 'RUN_EMAIL_PRODUCTION_QUEUE' || action === 'RESUME_EMAIL_PRODUCTION_QUEUE' || action === 'SEND_GMAIL_SELF_TEST' || action === 'RUN_GMAIL_PRODUCTION_QUEUE')
            ? 45000
            : ((action === 'VERIFY_RECIPIENT_DOMAINS_DNS' || action === 'START_SECOND_WAVE') ? 30000 : 20000))))));
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : defaultTimeoutMs;
  const startedAt = Date.now();
  const isNoisyPoll = action === 'GET_CAMPAIGN_PROGRESS' || action === 'GET_EMAIL_SIDECAR_LOGS' || action === 'GET_APP_UPDATE_INSTALL_STATUS';
  if (!isNoisyPoll) {
    studioDebugLog('INFO', 'BG', `REQ ${action}`, { port: msg?.sidecarPort || 18990, timeoutMs });
  }
  return new Promise(res => {
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const enriched = (out && typeof out === 'object') ? { ...out, clientElapsedMs: elapsedMs } : { ok: false, error: 'INVALID_BG_RESPONSE', clientElapsedMs: elapsedMs };
      const failed = !enriched.ok;
      if (failed || !isNoisyPoll) {
        studioDebugLog(failed ? 'ERROR' : 'INFO', 'BG', `RES ${action}`, {
          ok: Boolean(enriched.ok),
          httpStatus: enriched.httpStatus || null,
          elapsedMs,
          timedOut: Boolean(enriched.timedOut),
          error: enriched.error || null,
          reason: enriched.data?.reason || enriched.reason || null,
          proxyBypass: enriched.debugTrace?.proxyBypass || null,
          tokenSource: enriched.debugTrace?.tokenSource || null,
          nativePairingError: enriched.debugTrace?.nativePairingError || null,
          nonJsonPreview: enriched.debugTrace?.nonJsonPreview || null
        });
      }
      res(enriched);
    };
    const timer = setTimeout(() => {
      finish({
        ok: false,
        timedOut: true,
        error: `BG_MESSAGE_TIMEOUT (${action}, ${timeoutMs}ms)`,
        message: `Background Service Worker 응답이 ${Math.round(timeoutMs / 1000)}초를 초과했습니다. 확장 프로그램 새로고침 후 다시 시도하고 디버그 로그를 복사해 주세요.`
      });
    }, timeoutMs);
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        chrome.runtime.sendMessage(msg, r => {
          if (chrome.runtime.lastError) {
            finish({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            finish(r || { ok: false, error: 'NO_RESPONSE' });
          }
        });
      } else {
        finish({ ok: false, error: 'CHROME_RUNTIME_NOT_AVAILABLE' });
      }
    } catch (err) {
      finish({ ok: false, error: err.message });
    }
  });
}

async function buildFullDebugBundleText() {
  const { sidecarPort, sidecarToken } = getSidecarConfig();
  let sidecarSnap = null;
  try {
    const r = await callBg({ action: 'GET_EMAIL_SIDECAR_LOGS', sidecarPort, sidecarToken, limit: 120 }, { timeoutMs: 6000 });
    sidecarSnap = r && r.ok ? r.data : { fetchError: r?.error || r?.data?.reason || `HTTP_${r?.httpStatus || 'ERR'}`, debugTrace: r?.debugTrace || null };
  } catch (e) {
    sidecarSnap = { fetchError: e?.message || 'EXCEPTION' };
  }
  const v = values();
  const fp = formatStudioFromPreview(v);
  const headerLines = [
    '=== XPIDER EMAIL STUDIO DIAGNOSTIC DEBUG BUNDLE ===',
    `GeneratedAt: ${new Date().toISOString()}`,
    `UserAgent: ${typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'}`,
    `SidecarPort: ${sidecarPort} | ExplicitTokenEntered: ${Boolean(sidecarToken)}`,
    `FromPreview: ${fp.from} | SubjectLen: ${(v.subject || '').length} | ReplyToSet: ${Boolean(v.reply)}`,
    `RealTestStatusUI: ${el('realTestStatus')?.textContent?.replace(/\s+/g, ' ').slice(0, 260) || '-'}`,
    `DnsProgressUI: ${el('dnsProgress')?.textContent?.replace(/\s+/g, ' ').slice(0, 260) || '-'}`,
    `ProdPreflightUI: ${el('prodPreflightStatus')?.textContent?.replace(/\s+/g, ' ').slice(0, 260) || '-'}`,
    `VaultBadgeUI: ${el('recipientVaultBadge')?.textContent || '-'}`,
    `MonitorSyncUI: ${el('monitorSyncBadge')?.textContent || '-'}`,
    '',
    '--- CLIENT STUDIO & BACKGROUND LOGS (LATEST 250) ---',
    ...studioDebugEntries.slice(-250).map(formatDebugEntryLine),
    '',
    '--- SIDECAR SERVER SNAPSHOT & LOGS (REDACTED) ---',
    sidecarSnap && Array.isArray(sidecarSnap.logs)
      ? [
          `PID=${sidecarSnap.pid} Port=${sidecarSnap.port} Build=${sidecarSnap.buildId} Uptime=${sidecarSnap.uptimeSeconds}s KeyStatus=${sidecarSnap.keyStatus}`,
          `QueueSummary=${JSON.stringify(sidecarSnap.queueSummary?.counts || {})}`,
          ...sidecarSnap.logs.map(l => `[S#${l.seq}] ${l.ts} [${l.level}][${l.category}] ${l.event}${l.detail ? ' ' + JSON.stringify(l.detail) : ''}`)
        ].join('\n')
      : JSON.stringify(sidecarSnap, null, 2),
    '=== END DEBUG BUNDLE ==='
  ];
  return redactDebugVal(headerLines.join('\n')).slice(0, 120000);
}

if (el('debugLogFilter')) {
  el('debugLogFilter').onchange = renderStudioDebugLogs;
}
if (el('btnClearDebugLog')) {
  el('btnClearDebugLog').onclick = () => {
    studioDebugEntries = [];
    studioDebugSeq = 0;
    saveDebugLogsSession();
    renderStudioDebugLogs();
    if (el('debugLogActionStatus')) el('debugLogActionStatus').textContent = '🧹 클라이언트 디버그 로그를 초기화했습니다.';
  };
}
if (el('btnPullSidecarLogs')) {
  el('btnPullSidecarLogs').onclick = async () => {
    const st = el('debugLogActionStatus');
    if (st) st.textContent = '⏳ Sidecar 서버 로그 불러오는 중...';
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    const r = await callBg({ action: 'GET_EMAIL_SIDECAR_LOGS', sidecarPort, sidecarToken, limit: 80 }, { timeoutMs: 8000 });
    if (!r || !r.ok || !r.data) {
      studioDebugLog('ERROR', 'SIDECAR', 'PULL_LOGS_FAILED', { httpStatus: r?.httpStatus || null, error: r?.error || r?.data?.reason || 'UNKNOWN' });
      if (st) st.textContent = `❌ Sidecar 로그 조회 실패: ${r?.data?.reason || r?.error || ('HTTP ' + (r?.httpStatus || '-'))}`;
      return;
    }
    const logs = Array.isArray(r.data.logs) ? r.data.logs : [];
    studioDebugLog('INFO', 'SIDECAR', 'SNAPSHOT_SYNCED', { pid: r.data.pid, uptimeSeconds: r.data.uptimeSeconds, keyStatus: r.data.keyStatus, serverLogCount: logs.length });
    for (const sl of logs.slice(-30)) {
      studioDebugLog(sl.level || 'INFO', 'SIDECAR', `[S#${sl.seq}] ${sl.category}:${sl.event}`, sl.detail || null);
    }
    if (st) st.textContent = `✅ Sidecar(PID ${r.data.pid}) 서버 로그 ${logs.length}건 동기화 완료.`;
  };
}
if (el('btnCopyDebugLog')) {
  el('btnCopyDebugLog').onclick = async () => {
    const st = el('debugLogActionStatus');
    if (st) st.textContent = '⏳ 전체 디버그 리포트(클라이언트 + Sidecar) 생성 및 복사 중...';
    try {
      const text = await buildFullDebugBundleText();
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      if (st) st.textContent = `✅ 전체 디버그 리포트(${text.length}자)를 클립보드에 복사했습니다. 채팅창에 바로 붙여넣어 주세요!`;
    } catch (err) {
      if (st) st.textContent = `❌ 복사 실패: ${err.message} (대신 [💾 로그 파일 저장]을 이용해 주세요)`;
    }
  };
}
if (el('btnDownloadDebugLog')) {
  el('btnDownloadDebugLog').onclick = async () => {
    const st = el('debugLogActionStatus');
    if (st) st.textContent = '⏳ 디버그 로그 파일 생성 중...';
    try {
      const text = await buildFullDebugBundleText();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      download(`xpider-email-studio-debug-${stamp}.log`, 'text/plain;charset=utf-8', text);
      if (st) st.textContent = `✅ 디버그 로그 파일 저장 완료 (xpider-email-studio-debug-${stamp}.log, ${text.length}자).`;
    } catch (err) {
      if (st) st.textContent = `❌ 저장 실패: ${err.message}`;
    }
  };
}
studioDebugLog('INFO', 'UI', 'STUDIO_BOOT', { hasChromeRuntime: Boolean(typeof chrome !== 'undefined' && chrome.runtime) });

// [Method 1 Auto-Start] Ensure local Email Sidecar (18990) is running when Email Studio opens
(async () => {
  try {
    const { sidecarPort } = getSidecarConfig();
    const wake = await callBg({ action: 'ENSURE_EMAIL_SIDECAR_RUNNING', sidecarPort, trigger: 'studio_open' }, { timeoutMs: 18000 });
    studioDebugLog(wake && wake.ok ? 'INFO' : 'WARN', 'SIDECAR', 'AUTO_ENSURE_ON_STUDIO_OPEN', {
      ok: Boolean(wake?.ok),
      alreadyRunning: Boolean(wake?.alreadyRunning),
      autoStarted: Boolean(wake?.autoStarted),
      launchMode: wake?.launchMode || null,
      pid: wake?.pid || null,
      elapsedMs: wake?.elapsedMs || wake?.clientElapsedMs || null,
      reason: wake?.reason || wake?.error || null
    });
    if (wake && wake.ok) {
      if (wake.autoStarted && typeof checkCompanionStatus === 'function') checkCompanionStatus().catch(() => {});
      if (typeof el === 'function' && el('btnRefreshCampaignProgress')) {
        setTimeout(() => { try { el('btnRefreshCampaignProgress').click(); } catch (_) {} }, wake.autoStarted ? 150 : 600);
      }
    }
  } catch (_) {}
})();

function getSidecarConfig() {
  const rawPort = el('sidecarPort') ? Number(el('sidecarPort').value) : 18990;
  const sidecarPort = (Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535) ? rawPort : 18990;
  const sidecarToken = el('sidecarToken') ? el('sidecarToken').value.trim() : '';
  return { sidecarPort, sidecarToken };
}

async function checkCompanionStatus() {
  const box = el('testSendStatus');
  if (!box) return;
  const { sidecarPort, sidecarToken } = getSidecarConfig();
  box.className = 'status-box status-loading';
  box.textContent = `⏳ Sidecar (127.0.0.1:${sidecarPort}) 핸드셰이크 및 연결 상태 확인 중...`;
  const resp = await callBg({ action: 'GET_EMAIL_TEST_STATUS', sidecarPort, sidecarToken });
  if (resp && resp.ok && resp.data) {
    const d = resp.data;
    const hs = resp.handshake || {};
    const compBuild = hs.companionBuildId || d.companionBuildId || 'verified';
    const extBuild = hs.extensionBuildId || 'V7.0.0-OWNER-BETA-TEST-SEND-SIDECAR-20261116-LOCKED17';
    const pidLabel = hs.companionPid || d.pid || 'unknown';
    const capsLabel = Array.isArray(hs.apiCapabilities) ? hs.apiCapabilities.join(', ') : 'email-test-send';
    if (d.resendApiKeyConfigured) {
      box.className = 'status-box status-success';
      box.textContent = `✅ Email Test Sidecar 연결 및 핸드셰이크 성공 (127.0.0.1:${sidecarPort})\n• Extension Build: ${extBuild}\n• Sidecar Build: ${compBuild} (PID: ${pidLabel})\n• Capabilities: ${capsLabel}\n• Resend API Key 상태: ${d.keyStatus || 'FORMAT_VALID_KEY_PRESENT'} (로컬 형식 검증만 완료 · 공급자 인증은 테스트 발송 시 확인)\n• 시뮬레이터 수신자 대상 테스트 발송 준비 완료`;
    } else {
      box.className = 'status-box status-blocked';
      box.textContent = `⚠️ Email Test Sidecar 연결됨 — API 키 미설정 (127.0.0.1:${sidecarPort})\n• Extension Build: ${extBuild}\n• Sidecar Build: ${compBuild} (PID: ${pidLabel})\n• 사유: ${d.keyStatus || 'KEY_MISSING'} (RESEND_API_KEY_NOT_CONFIGURED)\n• 원클릭 조치: 위 "🔑 Resend API 키 설정" 입력란에 re_... 키를 입력하고 동의 체크 후 "🔑 NTFS 보안 저장 후 상태 확인"을 누르세요 (터미널/PowerShell 불필요).`;
    }
  } else if (resp && resp.reason === 'COMPANION_VERSION_MISMATCH') {
    box.className = 'status-box status-blocked';
    box.textContent = `⛔ [WRONG_COMPANION: COMPANION_VERSION_MISMATCH (포트 ${sidecarPort})]\n• 감지된 서비스: ${resp.companionBuildId || 'unknown'}\n• 필요한 기능: email-test-send\n• 조치 방법: 포트 ${sidecarPort}에는 구버전 서비스가 실행 중입니다. 포트 18990에서 START_EMAIL_TEST_SIDECAR.bat를 실행하세요.`;
  } else if (resp && (resp.reason === 'UNAUTHORIZED' || resp.reason === 'SIDECAR_TOKEN_REQUIRED' || resp.httpStatus === 401)) {
    box.className = 'status-box status-error';
    box.textContent = `❌ [인증 필요: UNAUTHORIZED (HTTP 401)]\n• ${resp.message || '로컬 페어링이 필요합니다.'}\n• 원클릭 조치: START_EMAIL_TEST_SIDECAR.bat 실행 후 위 "🔗 원클릭 자동 페어링" 버튼을 누르거나, "📁 토큰 파일로 연결"로 %LOCALAPPDATA%\\XPIDER\\Sidecar\\.email_sidecar_token 파일을 선택하세요 (콘솔 복사 불필요).`;
  } else if (resp && (resp.reason === 'FORBIDDEN_ORIGIN' || resp.httpStatus === 403)) {
    box.className = 'status-box status-error';
    box.textContent = `❌ [Origin 거부: FORBIDDEN_ORIGIN (HTTP 403)]\n• ${resp.message || '허용되지 않은 Origin 요청입니다.'}`;
  } else if (resp && (resp.reason === 'ENDPOINT_NOT_FOUND' || resp.httpStatus === 404)) {
    box.className = 'status-box status-error';
    box.textContent = `❌ [엔드포인트 없음: ENDPOINT_NOT_FOUND (HTTP 404)]\n• ${resp.message || 'Sidecar 버전이 일치하지 않습니다.'}`;
  } else {
    box.className = 'status-box status-error';
    box.textContent = `❌ [MISSING_COMPANION] Sidecar 미실행 또는 연결 실패 (127.0.0.1:${sidecarPort})\n• 상세: ${resp?.error || 'OFFLINE'}\n• 새 패키지의 START_EMAIL_TEST_SIDECAR.bat를 실행한 뒤 다시 확인하세요.`;
  }
}

let testSendCoolingDown = false;
async function triggerTestSend() {
  if (testSendCoolingDown) return;
  const box = el('testSendStatus');
  const btn = el('btnTestSend');
  const { sidecarPort, sidecarToken } = getSidecarConfig();
  const recipient = el('testRecipient') ? el('testRecipient').value.trim() : '';
  const allowed = ['delivered@resend.dev', 'bounced@resend.dev', 'complained@resend.dev'];
  if (!allowed.includes(recipient)) {
    box.className = 'status-box status-error';
    box.textContent = '❌ 허용되지 않은 수신자입니다. Resend 공식 시뮬레이터 수신자만 선택 가능합니다.';
    return;
  }

  const v = values();
  const subject = v.subject || 'XPIDER Test Send';
  const html = htmlFor(v);
  const text = textFor(v);
  const idempotencyKey = 'xpider_sim_' + Date.now() + '_' + Math.random().toString(36).slice(2, 12);

  testSendCoolingDown = true;
  btn.disabled = true;
  box.className = 'status-box status-loading';
  box.textContent = `⏳ 시뮬레이터 테스트 발송 요청 중...\n• Sidecar: http://127.0.0.1:${sidecarPort}\n• 수신자: ${recipient}\n• 발신자: onboarding@resend.dev\n• Idempotency-Key: ${idempotencyKey}`;

  const resp = await callBg({
    action: 'EMAIL_TEST_SEND',
    sidecarPort,
    sidecarToken,
    to: recipient,
    subject,
    html,
    text,
    idempotencyKey
  });

  if (resp && resp.status === 'SUCCESS') {
    const resolvedRecipient = resp.to || resp.recipient || recipient;
    const resolvedFrom = resp.from || 'onboarding@resend.dev';
    box.className = 'status-box status-success';
    const up = resp.unsubscribePreview;
    const hdrLine = up && up.headers
      ? `\n• List-Unsubscribe: ${up.headers['List-Unsubscribe'] || '-'}\n• List-Unsubscribe-Post: ${up.headers['List-Unsubscribe-Post'] || '-'}`
      : '';
    box.textContent = `✅ [발송 접수 성공] Resend 이벤트 시뮬레이터가 정상 접수하였습니다 (실제 수신함 배달 아님).\n• Provider Message ID: ${resp.providerMessageId || 'OK'}\n• 수신자: ${resolvedRecipient}\n• 발신자: ${resolvedFrom}\n• 접수시각: ${resp.timestamp || new Date().toISOString()}${hdrLine}`;
    if (up && up.url) {
      const linkWrap = document.createElement('div');
      linkWrap.style.marginTop = '6px';
      const a = document.createElement('a');
      a.href = up.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = `🔗 수신자별 구독 취소 URL 열기 (${resolvedRecipient})`;
      linkWrap.appendChild(a);
      box.appendChild(linkWrap);
    }
  } else if (resp && (resp.status === 'BLOCKED' || resp.status === 'AMBIGUOUS_NEEDS_RECONCILE')) {
    box.className = 'status-box status-blocked';
    box.textContent = `⛔ [발송 차단 (FAIL-CLOSED)]\n• 사유: ${resp.reason || (Array.isArray(resp.reasons) ? resp.reasons.join(', ') : 'POLICY_BLOCKED')}\n• 상세: ${resp.message || '인증 또는 자격 요건 미충족'}\n• 수신자: ${resp.recipient || recipient}`;
  } else if (resp && resp.status === 'PROVIDER_ERROR') {
    box.className = 'status-box status-error';
    box.textContent = `❌ [Resend 공급자 오류]\n• HTTP 상태: ${resp.httpStatus}\n• 오류: ${resp.error}\n• 상세: ${resp.message}`;
  } else {
    box.className = 'status-box status-error';
    box.textContent = `❌ [전송 실패]\n• 오류: ${resp?.message || resp?.error || '알 수 없는 전송 실패'}`;
  }

  let remainingSec = 5;
  btn.textContent = `⏳ 쿨다운 대기 (${remainingSec}s)`;
  const timer = setInterval(() => {
    remainingSec--;
    if (remainingSec <= 0) {
      clearInterval(timer);
      testSendCoolingDown = false;
      btn.disabled = false;
      btn.textContent = '▶ 시뮬레이터 테스트 발송 (Test Send)';
    } else {
      btn.textContent = `⏳ 쿨다운 대기 (${remainingSec}s)`;
    }
  }, 1000);
}

if (el('btnTestSend')) el('btnTestSend').onclick = triggerTestSend;
if (el('btnCheckCompanion')) el('btnCheckCompanion').onclick = checkCompanionStatus;

const DRAFT_FIELDS = ['kind', 'subject', 'preheader', 'brand', 'senderDisplayName', 'heading', 'body', 'image', 'alt', 'cta', 'link', 'reply', 'company', 'address', 'unsubscribe'];
let studioDirty = false;
let lastRealTestMsgId = null;

function setDraftStatus(cls, msg) {
  const ds = el('draftStatus');
  if (ds) {
    ds.className = `status-box ${cls}`;
    ds.textContent = msg;
  }
}

function collectStudioFieldValues() {
  const draft = {};
  for (const f of DRAFT_FIELDS) {
    if (el(f)) draft[f] = el(f).value;
  }
  if (importedHtmlLayout) draft.importedHtml = importedHtmlLayout;
  return draft;
}

function updateHtmlLayoutBanner() {
  const b = el('htmlLayoutBanner');
  if (b) b.style.display = importedHtmlLayout ? 'block' : 'none';
}

function applyStudioFieldValues(d) {
  for (const f of DRAFT_FIELDS) {
    if (el(f) && typeof d[f] === 'string') {
      el(f).value = d[f];
    }
  }
  if (el('senderDisplayName') && typeof d.senderDisplayName !== 'string') {
    const biz = String(d.company || d.brand || '').trim();
    el('senderDisplayName').value = (biz && biz.toLowerCase() !== 'vivpr.pro') ? biz : '';
  }
  importedHtmlLayout = typeof d.importedHtml === 'string' ? d.importedHtml : '';
  if (typeof previewEditorState === 'object') {
    previewEditorState.htmlPreviewCustomEdited = Boolean(importedHtmlLayout);
    previewEditorState.gmailTextCustomEdited = false;
    previewEditorState.customTextSubject = '';
    previewEditorState.customTextBody = '';
    previewEditorState.leftChangedWhileTextEdited = false;
  }
  updateHtmlLayoutBanner();
  studioDirty = false;
  render();
}

for (const f of DRAFT_FIELDS) {
  if (el(f)) {
    el(f).addEventListener('input', () => { studioDirty = true; });
    el(f).addEventListener('change', () => { studioDirty = true; });
  }
}

async function refreshDraftAndTemplateSelectors() {
  const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
  if (!storeApi) return;
  const dRes = await storeApi.loadDraftsStore();
  const dSel = el('draftSelect');
  if (dSel) {
    dSel.innerHTML = '';
    const items = dRes.store?.items || [];
    if (items.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(저장된 초안 없음)';
      dSel.appendChild(opt);
    } else {
      for (const item of items) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = `${item.name} (${(item.savedAt || '').slice(0, 16).replace('T', ' ')})`;
        if (item.id === dRes.store.activeId) opt.selected = true;
        dSel.appendChild(opt);
      }
    }
  }
  if (dRes.recovered) {
    setDraftStatus('status-blocked', `⚠️ 손상된 기존 초안 데이터를 복구했습니다 (${dRes.error || 'RECOVERED'}).`);
  }
  const tRes = await storeApi.loadTemplatesLibrary();
  const tSel = el('templateLibrarySelect');
  if (tSel) {
    tSel.innerHTML = '';
    const tItems = tRes.store?.items || [];
    if (tItems.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(저장된 템플릿 없음)';
      tSel.appendChild(opt);
    } else {
      for (const item of tItems) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = `${item.name} (${(item.savedAt || '').slice(0, 16).replace('T', ' ')})`;
        if (item.id === tRes.store.activeId) opt.selected = true;
        tSel.appendChild(opt);
      }
    }
  }
}

async function saveTemplateDraft() {
  try {
    const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
    if (!storeApi) throw new Error('STUDIO_STORAGE_UNAVAILABLE');
    const data = collectStudioFieldValues();
    const dSel = el('draftSelect');
    const selectedId = dSel && dSel.value ? dSel.value : `draft_${Date.now()}`;
    const customName = el('draftNameInput') ? el('draftNameInput').value.trim() : '';
    const saved = await storeApi.saveDraft({
      id: selectedId,
      name: customName || data.subject || '이름 없는 초안',
      data
    });
    studioDirty = false;
    await refreshDraftAndTemplateSelectors();
    if (el('draftSelect')) el('draftSelect').value = saved.draft.id;
    setDraftStatus('status-success', `💾 초안 저장 및 읽기 검증 완료 [${saved.backend}]: "${saved.draft.name}" (${saved.draft.savedAt})`);
  } catch (e) {
    setDraftStatus('status-error', `❌ 초안 저장 실패: ${e.message}`);
  }
}

async function loadTemplateDraft() {
  try {
    const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
    if (!storeApi) throw new Error('STUDIO_STORAGE_UNAVAILABLE');
    if (studioDirty && typeof window.confirm === 'function') {
      if (!window.confirm('저장되지 않은 편집 내용이 있습니다. 선택한 초안을 불러와 덮어쓸까요?')) return;
    }
    const res = await storeApi.loadDraftsStore();
    const items = res.store?.items || [];
    if (items.length === 0) {
      setDraftStatus('status-blocked', 'ℹ️ 저장된 초안이 없습니다.');
      return;
    }
    const dSel = el('draftSelect');
    const targetId = (dSel && dSel.value) || res.store.activeId || items[0].id;
    const found = items.find(x => x.id === targetId) || items[0];
    applyStudioFieldValues(found.data);
    if (el('draftNameInput')) el('draftNameInput').value = found.name || '';
    setDraftStatus('status-success', `📂 초안 불러오기 완료 [${res.backend}]: "${found.name}" (${found.savedAt})`);
  } catch (e) {
    setDraftStatus('status-error', `❌ 초안 불러오기 실패: ${e.message}`);
  }
}

async function loadLedger() {
  const box = el('ledgerView');
  if (!box) return;
  const { sidecarPort, sidecarToken } = getSidecarConfig();
  box.className = 'status-box status-loading';
  box.textContent = '⏳ 시뮬레이터 발송 원장 조회 중...';
  const resp = await callBg({ action: 'GET_EMAIL_TEST_LEDGER', sidecarPort, sidecarToken });
  if (!resp || !resp.ok || !resp.data) {
    box.className = 'status-box status-error';
    box.textContent = `❌ 원장 조회 실패 (HTTP ${resp?.httpStatus || '-'}): ${resp?.error || 'Sidecar 연결/토큰 확인 필요'}`;
    return;
  }
  const entries = Array.isArray(resp.data.entries) ? resp.data.entries : [];
  if (entries.length === 0) {
    box.className = 'status-box status-idle';
    box.textContent = '📒 시뮬레이터 발송 원장 비어 있음 (아직 기록된 테스트 발송 없음).';
    return;
  }
  const lines = ['📒 시뮬레이터 발송 원장 (최근 ' + entries.length + '건 · ACCEPTED ≠ 실제 수신함 도착)'];
  for (const e of entries.slice(0, 10)) {
    lines.push(`• [${e.status}] ${e.recipient || '-'} | msgId=${e.providerMessageId || '-'} | key=${e.idempotencyKey || '-'} | err=${e.errorCode || '-'} | ${e.updatedAt || ''}`);
  }
  box.className = 'status-box status-success';
  box.textContent = lines.join('\n');
}

if (el('btnSaveDraft')) el('btnSaveDraft').onclick = saveTemplateDraft;
if (el('btnLoadDraft')) el('btnLoadDraft').onclick = loadTemplateDraft;
if (el('btnNewDraft')) {
  el('btnNewDraft').onclick = () => {
    if (studioDirty && typeof window.confirm === 'function') {
      if (!window.confirm('저장되지 않은 편집 내용이 있습니다. 새 초안을 시작할까요?')) return;
    }
    if (el('draftSelect')) el('draftSelect').value = '';
    if (el('draftNameInput')) el('draftNameInput').value = '';
    studioDirty = false;
    setDraftStatus('status-idle', '🆕 새 초안 ID가 준비되었습니다. 편집 후 [초안 저장]을 누르세요.');
  };
}
if (el('btnDeleteDraft')) {
  el('btnDeleteDraft').onclick = async () => {
    const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
    const id = el('draftSelect')?.value;
    if (!storeApi || !id) return setDraftStatus('status-blocked', 'ℹ️ 삭제할 초안을 먼저 선택하세요.');
    await storeApi.deleteDraft(id);
    await refreshDraftAndTemplateSelectors();
    setDraftStatus('status-success', '🗑️ 선택한 초안을 삭제했습니다.');
  };
}
if (el('btnImportTemplate') && el('importTemplateFile')) {
  el('btnImportTemplate').onclick = () => {
    el('importTemplateFile').value = '';
    el('importTemplateFile').click();
  };
  el('importTemplateFile').onchange = async (ev) => {
    const file = ev.target?.files?.[0];
    if (!file) return;
    try {
      const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
      if (!storeApi) throw new Error('STUDIO_STORAGE_UNAVAILABLE');
      if (file.size > 262144) throw new Error('TEMPLATE_FILE_TOO_LARGE');
      const rawText = await file.text();
      const validated = storeApi.validateAndSanitizeImportedTemplate(rawText);
      if (studioDirty && typeof window.confirm === 'function') {
        if (!window.confirm('저장되지 않은 편집 내용이 있습니다. 가져온 템플릿으로 덮어쓸까요?')) return;
      }
      applyStudioFieldValues(validated.template);
      setDraftStatus('status-success', `📂 템플릿 JSON 가져오기 완료: ${file.name} (v${validated.version})`);
    } catch (err) {
      setDraftStatus('status-error', `❌ 템플릿 가져오기 거부됨 (기존 초안 유지): ${err.message}`);
    }
  };
}
if (el('btnImportHtml') && el('importHtmlFile')) {
  el('btnImportHtml').onclick = () => {
    el('importHtmlFile').value = '';
    el('importHtmlFile').click();
  };
  el('importHtmlFile').onchange = async (ev) => {
    const file = ev.target?.files?.[0];
    if (!file) return;
    try {
      const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
      if (!storeApi || typeof storeApi.importHtmlEmailFile !== 'function') throw new Error('HTML_IMPORT_UNAVAILABLE');
      if (file.size > 524288) throw new Error('HTML_FILE_TOO_LARGE (최대 512KB)');
      const rawText = await file.text();
      const parsed = storeApi.importHtmlEmailFile(rawText);
      if (studioDirty && typeof window.confirm === 'function') {
        if (!window.confirm('저장되지 않은 편집 내용이 있습니다. 가져온 HTML 파일로 덮어쓸까요?')) return;
      }
      if (parsed.subject && el('subject')) el('subject').value = parsed.subject;
      if (parsed.heading && el('heading')) el('heading').value = parsed.heading;
      if (parsed.bodyText && el('body')) el('body').value = parsed.bodyText;
      if (parsed.firstHttpsImg && el('image')) el('image').value = parsed.firstHttpsImg;
      if (parsed.firstHttpsLink && el('link')) el('link').value = parsed.firstHttpsLink;
      importedHtmlLayout = parsed.importedHtml;
      updateHtmlLayoutBanner();
      studioDirty = false;
      render();
      const warnNote = parsed.warnings && parsed.warnings.length ? ` · 주의: ${parsed.warnings.join(' / ')}` : '';
      setDraftStatus('status-success', `🌐 HTML 불러오기 완료: ${file.name} (인라인 CSS·레이아웃 유지${warnNote})`);
    } catch (err) {
      setDraftStatus('status-error', `❌ HTML 불러오기 거부됨 (기존 초안 유지): ${err.message}`);
    }
  };
}
if (el('btnClearImportedHtml')) {
  el('btnClearImportedHtml').onclick = () => {
    importedHtmlLayout = '';
    if (typeof previewEditorState === 'object') previewEditorState.htmlPreviewCustomEdited = false;
    updateHtmlLayoutBanner();
    render();
    setDraftStatus('status-idle', '📝 일반 텍스트 에디터 모드로 전환되었습니다.');
  };
}
if (el('btnSaveToTemplateLibrary')) {
  el('btnSaveToTemplateLibrary').onclick = async () => {
    try {
      const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
      if (!storeApi) throw new Error('STUDIO_STORAGE_UNAVAILABLE');
      const data = collectStudioFieldValues();
      const customName = el('draftNameInput')?.value.trim() || data.subject || '재사용 템플릿';
      const saved = await storeApi.saveTemplateToLibrary({ id: `tpl_${Date.now()}`, name: customName, data });
      await refreshDraftAndTemplateSelectors();
      setDraftStatus('status-success', `⭐ 템플릿 라이브러리에 저장됨 [${saved.backend}]: "${saved.template.name}"`);
    } catch (err) {
      setDraftStatus('status-error', `❌ 템플릿 라이브러리 저장 실패: ${err.message}`);
    }
  };
}
if (el('btnLoadFromTemplateLibrary')) {
  el('btnLoadFromTemplateLibrary').onclick = async () => {
    try {
      const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
      const id = el('templateLibrarySelect')?.value;
      if (!storeApi || !id) return setDraftStatus('status-blocked', 'ℹ️ 적용할 템플릿을 선택하세요.');
      if (studioDirty && typeof window.confirm === 'function') {
        if (!window.confirm('저장되지 않은 편집 내용이 있습니다. 선택한 템플릿을 적용할까요?')) return;
      }
      const res = await storeApi.loadTemplatesLibrary();
      const found = (res.store?.items || []).find(x => x.id === id);
      if (!found) return setDraftStatus('status-blocked', 'ℹ️ 선택한 템플릿을 찾을 수 없습니다.');
      applyStudioFieldValues(found.data);
      setDraftStatus('status-success', `📄 템플릿 적용 완료: "${found.name}"`);
    } catch (err) {
      setDraftStatus('status-error', `❌ 템플릿 적용 실패: ${err.message}`);
    }
  };
}
if (el('btnDeleteFromTemplateLibrary')) {
  el('btnDeleteFromTemplateLibrary').onclick = async () => {
    const storeApi = typeof window !== 'undefined' ? window.XpiderStudioStorage : null;
    const id = el('templateLibrarySelect')?.value;
    if (!storeApi || !id) return setDraftStatus('status-blocked', 'ℹ️ 삭제할 템플릿을 먼저 선택하세요.');
    await storeApi.deleteTemplateFromLibrary(id);
    await refreshDraftAndTemplateSelectors();
    setDraftStatus('status-success', '🗑️ 템플릿 라이브러리 항목을 삭제했습니다.');
  };
}
setTimeout(() => {
  try {
    refreshDraftAndTemplateSelectors();
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    callBg({ action: 'GET_EMAIL_PRODUCTION_PREFLIGHT', sidecarPort, sidecarToken }).then((r) => {
      if (r && r.ok && r.data) {
        const qs = r.data.queueSummary || {};
        const qReady = Number(qs.counts?.PENDING || 0);
        const qAccepted = Number(qs.counts?.ACCEPTED || 0);
        const consented = Number(qs.consentedRecordsOnDisk || 0);
        const hBadge = el('headerProdStateBadge');
        if (hBadge) {
          if (qReady > 0 && r.data.deliverabilityGate?.action !== 'BLOCK') {
            hBadge.textContent = `✅ 상용발송 잠금 해제 · 발송 가능 ${qReady}건`;
          } else if (qAccepted > 0 && qReady === 0) {
            if (!String(hBadge.textContent || '').includes('상용발송 완료')) {
              hBadge.textContent = `✅ 상용발송 완료 · 접수 ${qAccepted}건`;
            }
          } else {
            hBadge.textContent = `✅ 상용발송 잠금 해제 · 발송대상/자격 확인 필요 (발송 가능 ${qReady}건 / 권한기록 ${consented}건)`;
          }
        }
        const qBadge = el('prodQueueBadge');
        if (qBadge) {
          qBadge.textContent = (qReady > 0 && r.data.deliverabilityGate?.action !== 'BLOCK')
            ? `🟢 QUEUE READY — ${qReady} VERIFIED OPT-IN`
            : `⏸️ QUEUE NOT READY — ${qReady} QUEUED / ${consented} DOCUMENTED OPT-IN`;
        }
      }
    }).catch(() => {});
  } catch (_) {}
}, 60);

let xpiderOpenSemiAutoProposal = null;
let xpiderRefreshAntiSpamChecklist = null;
let xpiderOpenGmailSpamHelper = null;
const LAST_SELF_TEST_META_KEY = 'xpider_last_self_test_meta_v1';
let lastSentSelfTestMeta = null;

function saveLastSentSelfTestMeta(meta) {
  if (!meta || typeof meta !== 'object') return;
  lastSentSelfTestMeta = {
    provider: meta.provider === 'RESEND' ? 'RESEND' : 'GMAIL',
    recipient: String(meta.recipient || '').trim().slice(0, 254),
    subject: String(meta.subject || '').trim().slice(0, 160),
    fromDomain: String(meta.fromDomain || '').trim().slice(0, 120),
    providerMessageId: String(meta.providerMessageId || '').trim().slice(0, 128),
    sentAt: meta.sentAt || new Date().toISOString()
  };
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ [LAST_SELF_TEST_META_KEY]: lastSentSelfTestMeta });
    } else if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_SELF_TEST_META_KEY, JSON.stringify(lastSentSelfTestMeta));
    }
  } catch (_) {}
}

function loadLastSentSelfTestMeta() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get([LAST_SELF_TEST_META_KEY], (res) => {
        if (res && res[LAST_SELF_TEST_META_KEY] && typeof res[LAST_SELF_TEST_META_KEY] === 'object') {
          lastSentSelfTestMeta = res[LAST_SELF_TEST_META_KEY];
        }
      });
    } else if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LAST_SELF_TEST_META_KEY);
      if (raw) lastSentSelfTestMeta = JSON.parse(raw) || null;
    }
  } catch (_) {}
}
loadLastSentSelfTestMeta();

function getUnifiedSpamOptFlags(provider = 'GMAIL') {
  const isResend = String(provider || 'GMAIL').toUpperCase() === 'RESEND';
  const applyGmail = el('spamOptApplyGmail')
    ? Boolean(el('spamOptApplyGmail').checked)
    : (!el('gmailAutoSpamOpt') || Boolean(el('gmailAutoSpamOpt').checked));
  const applyResend = el('spamOptApplyResend')
    ? Boolean(el('spamOptApplyResend').checked)
    : true;
  // RC10: Preserve genuine brand names, authorized Reply-To & existing HTML templates by default (opt-in only!)
  const ownerApprovedBrand = el('spamOptOwnerApprovedBrand')
    ? Boolean(el('spamOptOwnerApprovedBrand').checked)
    : true;
  const alignReplyTo = el('spamOptAutoAlignReplyTo')
    ? Boolean(el('spamOptAutoAlignReplyTo').checked)
    : Boolean(el('gmailAutoAlignReplyTo') && el('gmailAutoAlignReplyTo').checked);
  const lightGmail = el('spamOptLightweightGmail')
    ? Boolean(el('spamOptLightweightGmail').checked)
    : Boolean(el('gmailLightweightHtml') && el('gmailLightweightHtml').checked);
  const lightResend = el('spamOptLightweightResend')
    ? Boolean(el('spamOptLightweightResend').checked)
    : false;
  const blockHigh = el('spamOptBlockHighRisk')
    ? Boolean(el('spamOptBlockHighRisk').checked)
    : Boolean(el('gmailBlockHighRiskSpam') && el('gmailBlockHighRiskSpam').checked);
  const embedInlineImages = el('spamOptEmbedInlineCid')
    ? Boolean(el('spamOptEmbedInlineCid').checked)
    : (!el('gmailEmbedInlineCid') || Boolean(el('gmailEmbedInlineCid').checked));
  const autoCalmPromoToTextStyle = el('spamOptAutoCalmPromo')
    ? Boolean(el('spamOptAutoCalmPromo').checked)
    : (!el('gmailAutoCalmPromo') || Boolean(el('gmailAutoCalmPromo').checked));
  const rawMimeMode = el('emailMimeContentMode') ? String(el('emailMimeContentMode').value || '').toUpperCase() : 'GMAIL_NATIVE_HTML';
  const mimeContentMode = rawMimeMode === 'PLAIN_TEXT_ONLY'
    ? 'PLAIN_TEXT_ONLY'
    : (rawMimeMode === 'GMAIL_NATIVE_HTML' ? 'GMAIL_NATIVE_HTML' : 'MULTIPART_HTML');
  return {
    autoSpamPrevention: isResend ? applyResend : applyGmail,
    ownerApprovedBrand,
    authorizedReplyTo: ownerApprovedBrand && !alignReplyTo,
    autoAlignReplyTo: alignReplyTo,
    preferLightweightHtml: isResend ? lightResend : lightGmail,
    embedInlineImages: isResend ? false : embedInlineImages,
    autoCalmPromoToTextStyle: isResend ? false : autoCalmPromoToTextStyle,
    mimeContentMode,
    blockHighRiskSpam: blockHigh
  };
}

function getEffectivePhysicalAddress(v) {
  const gAddr = el('gmailPhysicalAddress') ? String(el('gmailPhysicalAddress').value || '').trim() : '';
  const rAddr = (v && typeof v.address === 'string' ? v.address.trim() : '') || (el('address') ? String(el('address').value || '').trim() : '');
  return rAddr || gAddr;
}

if (el('btnRealTestSend')) {
  el('btnRealTestSend').onclick = async () => {
    const box = el('realTestStatus');
    const btn = el('btnRealTestSend');
    const rec = el('realTestRecipient')?.value.trim() || '';
    const consented = Boolean(el('realTestConsentCheck')?.checked);
    if (!rec || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rec)) {
      if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ 유효한 테스트 수신자 이메일 주소를 입력하세요.'; }
      return;
    }
    if (!consented) {
      if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ 실제 테스트 메일 1통 수신 동의 체크박스를 선택해야 발송됩니다.'; }
      return;
    }
    const v = values();
    const fp = formatStudioFromPreview(v);
    const subject = (v.subject || '').trim() || `${(fp.displayName || v.company || 'vivpr.pro').trim()} · Test Email`;
    if (typeof window.confirm === 'function') {
      if (!window.confirm(`실제 수신함(${rec})으로 테스트 메일 1통을 발송할까요?\n발신자(From): ${fp.from}\n제목: ${subject}`)) return;
    }
    const idempotencyKey = `xpider_realtest_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    if (btn) btn.disabled = true;
    studioDebugLog('INFO', 'SEND', 'REAL_TEST_START', { from: fp.from, subjectLen: subject.length, hasReplyTo: Boolean(v.reply), idempotencyKey });
    if (box) { box.className = 'status-box status-loading'; box.textContent = `⏳ 실제 Resend API(vivpr.pro)로 테스트 메일 1통 발송 중... (${rec} / From: ${fp.from})`; }
    try {
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const resendSpamFlags = getUnifiedSpamOptFlags('RESEND');
      const r = await callBg({
        action: 'SEND_REAL_TEST_EMAIL',
        sidecarPort,
        sidecarToken,
        payload: {
          recipient: rec,
          ownerTestConsentConfirmed: true,
          subject,
          preheader: v.preheader || '',
          link: v.link || '',
          senderDisplayName: v.senderDisplayName || '',
          senderName: v.company,
          company: v.company || '',
          brand: v.brand || '',
          replyTo: v.reply || '',
          physicalAddress: getEffectivePhysicalAddress(v),
          html: htmlFor(v),
          text: textFor(v),
          ...resendSpamFlags,
          idempotencyKey
        }
      }, { timeoutMs: 45000 });
      if (!r || !r.ok || !r.data?.ok) {
        const reason = r?.data?.reason || r?.error || 'UNKNOWN';
        const timingTxt = r?.data?.stepTimings ? ` | 단계시간: ${JSON.stringify(r.data.stepTimings)}` : '';
        const detailTxt = r?.data?.detail ? ` (${r.data.detail})` : '';
        const msgTxt = r?.data?.message ? String(r.data.message) : '';
        const elapsedTxt = r?.clientElapsedMs ? `${r.clientElapsedMs}ms` : '-';
        studioDebugLog('ERROR', 'SEND', 'REAL_TEST_FAILED', {
          httpStatus: r?.httpStatus || null,
          reason,
          detail: r?.data?.detail || null,
          message: msgTxt || null,
          stepTimings: r?.data?.stepTimings || null,
          timedOut: Boolean(r?.timedOut),
          debugTrace: r?.debugTrace || null
        });
        if (box) {
          box.className = reason === 'HIGH_SPAM_RISK_BLOCKED' ? 'status-box status-blocked' : 'status-box status-error';
          box.textContent = [
            `❌ 실제 테스트 발송 실패 (HTTP ${r?.httpStatus || '-'} · ${elapsedTxt}): ${reason}${detailTxt}`,
            ...(msgTxt ? [`• 원인: ${msgTxt}`] : []),
            ...(timingTxt ? [`•${timingTxt}`] : []),
            ...(reason === 'HIGH_SPAM_RISK_BLOCKED'
              ? ['• 조치: 좌측 [🛡️ 통합 스팸방지 자동·반자동 적용 & 체크리스트]에서 고위험 원인을 교정한 뒤 다시 발송하세요.']
              : ['• 조치: 하단 [🛠️ 실시간 상세 디버그 로그]에서 [📋 디버그 로그 복사]를 눌러 원인을 확인하거나 전달해 주세요.'])
          ].join('\n');
        }
        return;
      }
      lastRealTestMsgId = r.data.providerMessageId;
      saveLastSentSelfTestMeta({
        provider: 'RESEND',
        recipient: rec,
        subject,
        fromDomain: 'vivpr.pro',
        providerMessageId: r.data.providerMessageId,
        sentAt: new Date().toISOString()
      });
      studioDebugLog('INFO', 'SEND', 'REAL_TEST_ACCEPTED', {
        providerMessageId: r.data.providerMessageId,
        fromHeader: r.data.fromHeader || fp.from,
        stepTimings: r.data.stepTimings || null,
        elapsedMs: r.clientElapsedMs || null
      });
      if (box) {
        box.className = 'status-box status-success';
        const totalMs = r.data.stepTimings?.totalMs ?? r.clientElapsedMs;
        const opt = r.data.spamOptimization;
        const optLine = opt ? `• 자동 스팸 방지(Resend): ${opt.grade} (${opt.riskScore}/100 · 자동 보정 ${opt.autoFixesApplied?.length || 0}건 적용)` : null;
        box.textContent = [
          `✅ 실제 테스트 발송 접수됨 (상태: ${r.data.deliveryState || 'ACCEPTED'}${totalMs ? ` · ${totalMs}ms` : ''})`,
          `• 발신자(From): ${r.data.fromHeader || fp.from}${r.data.replyTo ? ` | Reply-To: ${r.data.replyTo}` : ''}`,
          ...(optLine ? [optLine] : []),
          `• Provider Message ID: ${r.data.providerMessageId}`,
          `• 수신자: ${r.data.maskedRecipient} | Idempotency-Key: ${r.data.idempotencyKey}`,
          `• 안내: ${r.data.note}`
        ].join('\n');
      }
    } catch (err) {
      studioDebugLog('ERROR', 'SEND', 'REAL_TEST_EXCEPTION', { message: err?.message || String(err) });
      if (box) {
        box.className = 'status-box status-error';
        box.textContent = `❌ 실제 테스트 발송 중 예외 발생: ${err?.message || String(err)} (하단 디버그 로그 복사 가능)`;
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  };
}
if (el('btnCheckRealTestStatus')) {
  el('btnCheckRealTestStatus').onclick = async () => {
    const box = el('realTestStatus');
    if (!lastRealTestMsgId) {
      if (box) { box.className = 'status-box status-blocked'; box.textContent = 'ℹ️ 먼저 실제 테스트 이메일을 발송하세요.'; }
      return;
    }
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    const r = await callBg({ action: 'GET_REAL_EMAIL_STATUS', sidecarPort, sidecarToken, messageId: lastRealTestMsgId });
    if (!r || !r.ok || !r.data?.ok) {
      if (box) { box.className = 'status-box status-error'; box.textContent = `❌ 상태 조회 실패: ${r?.data?.reason || r?.error || '-'}`; }
      return;
    }
    if (box) {
      box.className = 'status-box status-success';
      box.textContent = `📬 Resend 실시간 발송 상태: id=${r.data.id} | last_event=${r.data.last_event} | created_at=${r.data.created_at || '-'}`;
    }
  };
}
// Note: consentAttest / consentAttestProd change handlers are registered inside initRecipientUi()
// where recipients, runRecipientImport, and syncSidecarRecipients are in scope.
if (el('btnLoadLedger')) el('btnLoadLedger').onclick = loadLedger;
if (el('btnSaveResendKey')) {
  el('btnSaveResendKey').onclick = async () => {
    const box = el('testSendStatus');
    const keyInput = el('resendApiKeyInput');
    const consentEl = el('resendKeyConsent');
    const apiKey = keyInput ? keyInput.value.trim() : '';
    const userConsentConfirmed = Boolean(consentEl && consentEl.checked);
    if (!userConsentConfirmed) {
      if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ 로컬 NTFS 보안 저장 동의 체크박스를 먼저 선택하세요.'; }
      return;
    }
    if (!apiKey) {
      if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ Resend API Key (re_...)를 입력하세요.'; }
      return;
    }
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    if (box) { box.className = 'status-box status-loading'; box.textContent = '🔑 NTFS 사용자 전용 경로에 API 키 보안 저장 중...'; }
    const res = await callBg({ action: 'SET_EMAIL_TEST_RESEND_KEY', sidecarPort, sidecarToken, apiKey, userConsentConfirmed: true });
    if (keyInput) keyInput.value = '';
    if (consentEl) consentEl.checked = false;
    if (res && res.ok) {
      await checkCompanionStatus();
      await loadLedger();
    } else if (box) {
      box.className = 'status-box status-error';
      box.textContent = `❌ [API 키 보안 저장 실패: ${res?.reason || 'KEY_PROVISION_FAILED'}]\n• ${res?.message || 'Sidecar 연결/페어링 상태 또는 키 형식(re_...)을 확인하세요.'}`;
    }
  };
}
if (el('btnPairSidecar')) {
  el('btnPairSidecar').onclick = async () => {
    const box = el('testSendStatus');
    if (box) {
      box.className = 'status-box status-loading';
      box.textContent = '🔗 로컬 Sidecar 원클릭 자동 페어링 시도 중...';
    }
    const pairResp = await callBg({ action: 'PAIR_EMAIL_TEST_SIDECAR' });
    if (pairResp && pairResp.ok) {
      if (el('sidecarToken')) el('sidecarToken').value = '';
      await checkCompanionStatus();
      await loadLedger();
    } else if (box) {
      box.className = 'status-box status-error';
      box.textContent = `❌ [원클릭 페어링 실패: ${pairResp?.error || 'PAIRING_FAILED'}]\n• ${pairResp?.message || 'START_EMAIL_TEST_SIDECAR.bat를 실행한 뒤 다시 시도하거나, "📁 토큰 파일로 연결"을 이용하세요.'}`;
    }
  };
}
if (el('btnPickTokenFile') && el('sidecarTokenFileInput')) {
  el('btnPickTokenFile').onclick = () => el('sidecarTokenFileInput').click();
  el('sidecarTokenFileInput').onchange = async (ev) => {
    const file = ev.target && ev.target.files && ev.target.files[0];
    if (!file) return;
    try {
      const txt = (await file.text()).trim();
      if (txt.length < 16) {
        const box = el('testSendStatus');
        if (box) { box.className = 'status-box status-error'; box.textContent = '❌ 선택한 파일이 유효한 16자 이상 Sidecar 토큰 파일이 아닙니다.'; }
        return;
      }
      if (el('sidecarToken')) el('sidecarToken').value = txt;
      await checkCompanionStatus();
      await loadLedger();
    } finally {
      ev.target.value = '';
    }
  };
}
setTimeout(checkCompanionStatus, 300);

function createBuiltinRecipientManager() {
  const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
  const ROLE_LOCALS = new Set(['noreply', 'no-reply', 'donotreply', 'do-not-reply', 'mailer-daemon', 'postmaster']);
  const STATUS = Object.freeze({ PENDING: 'PENDING', SENDING: 'SENDING', ACCEPTED: 'ACCEPTED', FAILED: 'FAILED', SKIPPED_SUPPRESSED: 'SKIPPED_SUPPRESSED', SKIPPED_NO_CONSENT: 'SKIPPED_NO_CONSENT', DRY_RUN_READY: 'DRY_RUN_READY' });
  const normalizeEmail = raw => String(raw == null ? '' : raw).trim().replace(/^<|>$/g, '').toLowerCase();
  const validateEmail = email => {
    if (!email) return 'EMPTY';
    if (email.length > 254) return 'TOO_LONG';
    if (!EMAIL_RE.test(email)) return 'INVALID_FORMAT';
    if (ROLE_LOCALS.has(email.split('@')[0])) return 'ROLE_ADDRESS';
    return null;
  };
  const parseCsv = text => {
    const rows = []; let row = [], cur = '', inQ = false;
    const s = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inQ) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += c; }
      else if (c === '"') inQ = true;
      else if (c === ',' || c === ';' || c === '\t') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(v => v.trim() !== '')) rows.push(row); row = []; }
      else cur += c;
    }
    row.push(cur); if (row.some(v => v.trim() !== '')) rows.push(row);
    return rows;
  };
  const importRecipients = (text, opts) => {
    const o = opts || {}; const rows = parseCsv(text);
    const result = { total: rows.length, valid: [], invalid: [], duplicates: [], headerDetected: false };
    if (!rows.length) return result;
    let emailIdx = 0, nameIdx = -1, start = 0;
    const head = rows[0].map(v => v.trim().toLowerCase());
    const hi = head.findIndex(h => ['email', 'e-mail', 'mail', '이메일', '메일'].includes(h));
    if (hi >= 0) { result.headerDetected = true; emailIdx = hi; start = 1; nameIdx = head.findIndex(h => ['name', '이름', 'company', '회사'].includes(h)); }
    else if (!rows[0].some(v => /@/.test(v))) { start = 1; result.headerDetected = true; }
    else { const found = rows[0].findIndex(v => /@/.test(v)); if (found >= 0) emailIdx = found; }
    const seen = new Set();
    for (let i = start; i < rows.length; i++) {
      const r = rows[i]; const email = normalizeEmail(r[emailIdx]); const err = validateEmail(email);
      if (err) { result.invalid.push({ line: i + 1, raw: String(r[emailIdx] || '').slice(0, 80), reason: err }); continue; }
      if (seen.has(email)) { result.duplicates.push({ line: i + 1, email }); continue; }
      seen.add(email);
      result.valid.push({ email, name: nameIdx >= 0 ? String(r[nameIdx] || '').trim().slice(0, 80) : '', source: o.source || 'csv-import' });
    }
    return result;
  };
  const parseSuppression = text => {
    const set = new Set();
    String(text || '').split(/[\s,;]+/).forEach(t => {
      const e = normalizeEmail(t);
      if (e && !validateEmail(e)) set.add(e);
      else if (e && /^@[a-z0-9.-]+\.[a-z]{2,}$/.test(e)) set.add(e);
    });
    return set;
  };
  const isSuppressed = (email, suppression) => Boolean(suppression && (suppression.has(email) || suppression.has('@' + email.split('@')[1])));
  const buildReview = (recipients, suppression, opts) => {
    const o = opts || {}; const entries = []; let ready = 0, suppressed = 0, noConsent = 0;
    for (const r of recipients) {
      let status = STATUS.PENDING, reason = null;
      if (isSuppressed(r.email, suppression)) { status = STATUS.SKIPPED_SUPPRESSED; reason = 'OPT_OUT_OR_SUPPRESSED'; suppressed++; }
      else if (o.messageKind === 'marketing' && !o.consentAttestation) { status = STATUS.SKIPPED_NO_CONSENT; reason = 'MARKETING_REQUIRES_CONSENT_ATTESTATION'; noConsent++; }
      else ready++;
      entries.push({ email: r.email, name: r.name || '', status, reason, attempts: 0, providerMessageId: null, error: null, updatedAt: null });
    }
    return { entries, summary: { total: recipients.length, ready, suppressed, noConsent } };
  };
  const createQueue = entries => ({ entries: entries.map(e => ({ ...e })), stopped: false, startedAt: null, finishedAt: null });
  const summarizeQueue = queue => {
    const s = { total: queue.entries.length };
    for (const k of Object.keys(STATUS)) s[k] = 0;
    for (const e of queue.entries) s[e.status] = (s[e.status] || 0) + 1;
    return s;
  };
  const runQueue = async (queue, sender, opts) => {
    const o = Object.assign({ maxAttempts: 2, delayMs: 0, now: () => new Date().toISOString() }, opts || {});
    queue.stopped = false; queue.startedAt = queue.startedAt || o.now();
    for (const e of queue.entries) {
      if (queue.stopped) break;
      if (e.status === STATUS.ACCEPTED || e.status === STATUS.DRY_RUN_READY || String(e.status).startsWith('SKIPPED')) continue;
      if (e.status === STATUS.FAILED && e.attempts >= o.maxAttempts) continue;
      e.status = STATUS.SENDING; e.attempts++; e.updatedAt = o.now();
      let res; try { res = await sender(e); } catch (err) { res = { ok: false, error: err && err.message ? err.message : 'SENDER_EXCEPTION' }; }
      e.updatedAt = o.now();
      if (res && res.ok) { e.status = res.dryRun ? STATUS.DRY_RUN_READY : STATUS.ACCEPTED; e.providerMessageId = res.providerMessageId || null; e.error = null; }
      else { e.status = STATUS.FAILED; e.error = (res && res.error) || 'UNKNOWN_ERROR'; }
    }
    return summarizeQueue(queue);
  };
  const stopQueue = queue => { queue.stopped = true; };
  const resumeNormalize = queue => { for (const e of queue.entries) if (e.status === STATUS.SENDING) e.status = STATUS.PENDING; queue.stopped = false; return queue; };
  const queueToCsv = queue => {
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = ['email,name,status,reason,attempts,providerMessageId,error,updatedAt'];
    for (const e of queue.entries) lines.push([e.email, e.name, e.status, e.reason, e.attempts, e.providerMessageId, e.error, e.updatedAt].map(q).join(','));
    return lines.join('\r\n');
  };
  const baseFallback = { STATUS, normalizeEmail, validateEmail, parseCsv, importRecipients, parseSuppression, isSuppressed, buildReview, createQueue, runQueue, stopQueue, resumeNormalize, summarizeQueue, queueToCsv, isBuiltinFallback: true };
  if (typeof RecipientManager !== 'undefined' && RecipientManager) {
    return Object.assign({}, RecipientManager, baseFallback, {
      filterAndCategorizeRecipients: RecipientManager.filterAndCategorizeRecipients,
      assignAbVariant: RecipientManager.assignAbVariant,
      summarizeAbQueue: RecipientManager.summarizeAbQueue,
      recipientsToCsv: RecipientManager.recipientsToCsv,
      classifyRecipient: RecipientManager.classifyRecipient,
      isBuiltinFallback: true
    });
  }
  return baseFallback;
}

// ===== Content QA & Safe Copy Suggestion (Original vs Proposed Diff / Approve / Reject) =====
(function initContentQaUi() {
  let pendingProposal = null;
  const qaBox = () => el('copyQaStatus');
  const diffPanel = () => el('copyDiffPanel');
  const diffContent = () => el('copyDiffContent');

  function cleanLocalText(str, isSubject) {
    let s = String(str || '');
    if (isSubject) s = s.replace(/^(?:\s*(?:re|fwd|fw|회신|전달)\s*:\s*)+/i, '');
    s = s
      .replace(/!{2,}/g, '.')
      .replace(/\?{2,}/g, '?')
      .replace(/\${2,}/g, '$')
      .replace(/100%\s*(보장|확정)/gi, '안내')
      .replace(/무조건\s*무료/gi, '무료 안내')
      .replace(/무료\s*증정/gi, '혜택 안내')
      .replace(/긴급\s*클릭/gi, '내용 확인')
      .replace(/지금\s*당장/gi, '편하신 시간에')
      .replace(/초특가|한정\s*특가/gi, '프로모션 안내')
      .replace(/당첨\s*(안내|보장)/gi, '이벤트 안내')
      .replace(/최저가\s*보장/gi, '가격 안내')
      .replace(/(수익|확정)\s*(보장|수익)/gi, '서비스 안내')
      .replace(/선착순\s*마감/gi, '일정 안내')
      .replace(/\bfree\s+money\b/gi, 'special offer')
      .replace(/\bguaranteed\s+(income|profit)\b/gi, 'service update')
      .replace(/\bact\s+now\b/gi, 'learn more')
      .replace(/\bclick\s+here\s+now\b/gi, 'view details')
      .replace(/\b100%\s+free\b/gi, 'complimentary')
      .replace(/\bclaim\s+your\s+prize\b/gi, 'view event details')
      .replace(/\burgent\s+response\b/gi, 'follow-up')
      .replace(/안\s+녕하세요/g, '안녕하세요')
      .replace(/되요/g, '돼요')
      .replace(/할께요/g, '할게요')
      .replace(/뵙겠읍니다/g, '뵙겠습니다')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    if (isSubject) {
      const ascii = s.replace(/[^A-Za-z]/g, '');
      const upper = s.replace(/[^A-Z]/g, '');
      if (ascii.length >= 12 && (upper.length / ascii.length) >= 0.85) {
        s = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
      }
    }
    return s;
  }

  function computeLocalProposal(v, { includeNaturalDraftFallback = false } = {}) {
    const proposed = {
      subject: cleanLocalText(v.subject, true),
      preheader: cleanLocalText(v.preheader, false),
      heading: cleanLocalText(v.heading, false),
      body: String(v.body || '').split(/\n/).map(l => cleanLocalText(l, false)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    };
    if (includeNaturalDraftFallback) {
      const brandLabel = String(v.senderDisplayName || v.company || '').replace(/\.[a-z]{2,}$/i, '').trim();
      const subjLow = proposed.subject.toLowerCase();
      if (!proposed.subject || subjLow === 'vivpr.pro 서비스 안내' || subjLow === '[xpider gmail self-test]') {
        proposed.subject = brandLabel && brandLabel.toLowerCase() !== 'vivpr'
          ? `[${brandLabel}] 주요 일정 및 이용 안내드립니다`
          : '요청하신 주요 일정 및 서비스 이용 안내드립니다';
      }
      if (!proposed.preheader) {
        proposed.preheader = '요청하신 안내 내용과 문의 방법을 정리해 전달드립니다.';
      }
      const isDefaultSampleBody = /요청하신 서비스에 대한 안내입니다\.\s*자세한 내용은 아래 링크에서 확인하실 수 있습니다\./.test(proposed.body);
      if (proposed.body.length < 45 || isDefaultSampleBody) {
        proposed.body = [
          '안녕하세요. 요청하신 서비스 일정과 주요 안내 사항을 정리해 보내드립니다.',
          '',
          '세부 내용 확인이나 추가 상담이 필요하시면 이 메일에 편하게 회신해 주시면 담당자가 신속히 안내해 드리겠습니다.',
          '',
          '항상 관심 가져 주셔서 감사합니다.'
        ].join('\n');
      }
    }
    const diffs = [];
    for (const [field, label] of [['subject', '제목'], ['preheader', '미리보기 문구'], ['heading', '본문 제목'], ['body', '본문']]) {
      if (String(v[field] || '') !== proposed[field]) {
        diffs.push({ field, label, before: String(v[field] || ''), after: proposed[field] });
      }
    }
    return { originalDraft: { subject: v.subject, preheader: v.preheader, heading: v.heading, body: v.body }, proposedDraft: proposed, diffs };
  }

  xpiderOpenSemiAutoProposal = (mode = 'COPY') => {
    const v = values();
    const isNat = mode === 'NATURAL_DRAFT' || mode === 'COMBINED';
    const prop = computeLocalProposal(v, { includeNaturalDraftFallback: isNat });
    const label = mode === 'NATURAL_DRAFT'
      ? '반자동 자연스러운 초안 교정 제안'
      : (mode === 'COMBINED' ? '반자동 스팸 문구·초안 통합 교정 제안' : '규칙 기반 스팸 문구 교정 제안');
    showProposalDiff(label, prop);
    if (diffPanel() && diffPanel().style.display !== 'none' && typeof diffPanel().scrollIntoView === 'function') {
      diffPanel().scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (qaBox() && typeof qaBox().scrollIntoView === 'function') {
      qaBox().scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  function showProposalDiff(modeLabel, proposal) {
    pendingProposal = proposal.proposedDraft;
    const qb = qaBox();
    const dp = diffPanel();
    const dc = diffContent();
    if (!proposal.diffs || proposal.diffs.length === 0) {
      if (dp) dp.style.display = 'none';
      if (qb) {
        qb.className = 'status-box status-success';
        qb.textContent = `✅ [${modeLabel}] 교정이 필요한 스팸 위험 문구·맞춤법 오류가 발견되지 않았습니다 (원문 유지).`;
      }
      return;
    }
    const lines = [`📋 [${modeLabel} — 원문 vs 교정 제안 비교 (${proposal.diffs.length}개 항목 · 수락 전까지 원문 미변경)]`];
    for (const d of proposal.diffs) {
      lines.push(`\n[${d.label}]\n  - 원문: ${d.before}\n  + 제안: ${d.after}`);
    }
    if (dc) dc.textContent = lines.join('\n');
    if (dp) dp.style.display = 'block';
    if (qb) {
      qb.className = 'status-box status-idle';
      qb.textContent = `ℹ️ [${modeLabel}] 아래 원문 vs 제안 비교를 확인한 뒤 [✅ 제안 수락] 또는 [❌ 제안 거절]을 선택하세요.`;
    }
  }

  if (el('btnRuleCopySuggest')) {
    el('btnRuleCopySuggest').onclick = async () => {
      try {
        const v = values();
        const localProp = computeLocalProposal(v);
        showProposalDiff('규칙 기반 문구 교정 제안', localProp);
      } catch (err) {
        if (qaBox()) { qaBox().className = 'status-box status-error'; qaBox().textContent = `❌ [ERR_COPY_QA] ${err.message}`; }
      }
    };
  }

  if (el('btnAiCopySuggest')) {
    el('btnAiCopySuggest').onclick = async () => {
      const qb = qaBox();
      const dp = diffPanel();
      if (dp) dp.style.display = 'none';
      if (!el('aiCopyOptIn') || !el('aiCopyOptIn').checked) {
        if (qb) {
          qb.className = 'status-box status-blocked';
          qb.textContent = '⚠️ [AI_OPT_IN_CONSENT_REQUIRED] AI 교정 제안을 요청하려면 동의 체크박스를 먼저 선택하세요 (수신자 명단은 전송되지 않습니다).';
        }
        return;
      }
      const v = values();
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      if (qb) {
        qb.className = 'status-box status-loading';
        qb.textContent = '⏳ Sidecar를 통해 AI 교정 제안 상태 확인 및 요청 중 (수신자 명단 제외)...';
      }
      const resp = await callBg({
        action: 'REQUEST_EMAIL_COPY_SUGGESTION',
        sidecarPort,
        sidecarToken,
        payload: {
          mode: 'AI',
          optInConsent: true,
          draft: { subject: v.subject, preheader: v.preheader, heading: v.heading, body: v.body }
        }
      });
      if (resp && resp.ok && resp.data && resp.data.ok) {
        currentAiCopyStatus = resp.data.aiCopyEditStatus || 'READY';
        currentAiStatusLabel = 'AI 자동 교정: Gemini 준비됨';
        render();
        showProposalDiff('Google Gemini 문구 교정 제안', resp.data);
      } else {
        const errData = (resp && resp.data) || {};
        const reason = errData.reason || resp?.error || 'AI_PROVIDER_NOT_CONFIGURED';
        if (reason === 'AI_PROVIDER_NOT_CONFIGURED' || reason === 'KEY_MISSING') {
          currentAiCopyStatus = 'NOT_CONFIGURED';
          currentAiStatusLabel = 'AI 자동 교정: 연결 필요';
        } else {
          currentAiCopyStatus = 'ERROR';
          currentAiStatusLabel = `AI 자동 교정: 연결 오류 (${reason})`;
        }
        render();
        if (qb) {
          qb.className = currentAiCopyStatus === 'NOT_CONFIGURED' ? 'status-box status-blocked' : 'status-box status-error';
          qb.textContent = `⚠️ [${reason}] ${errData.message || 'AI 자동 교정: 연결 필요 (Gemini API 키를 등록하고 연결 테스트를 실행하세요. 원문 템플릿은 그대로 보존되었으며, 규칙 기반 문구 교정 제안을 이용할 수 있습니다.)'}`;
        }
      }
    };
  }

  if (el('btnSaveGeminiKey')) {
    el('btnSaveGeminiKey').onclick = async () => {
      const gs = el('geminiSetupStatus');
      const keyInput = el('geminiApiKeyInput');
      const consent = el('geminiKeyConsent');
      if (!consent || !consent.checked) {
        if (gs) gs.textContent = '⚠️ [USER_CONSENT_REQUIRED] 로컬 Sidecar 보안 파일 저장 동의 체크박스를 먼저 선택하세요.';
        return;
      }
      const rawKey = keyInput ? String(keyInput.value || '').trim() : '';
      if (!rawKey) {
        if (gs) gs.textContent = '⚠️ [EMPTY_KEY] Google Gemini API 키를 입력하세요.';
        return;
      }
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      if (gs) gs.textContent = '⏳ 로컬 Sidecar NTFS 보안 파일에 Gemini API 키 저장 중...';
      const resp = await callBg({
        action: 'SAVE_GEMINI_COPY_API_KEY',
        sidecarPort,
        sidecarToken,
        payload: { apiKey: rawKey, userConsentConfirmed: true }
      });
      if (keyInput) keyInput.value = '';
      if (resp && resp.ok && resp.data && resp.data.ok) {
        currentAiCopyStatus = 'NOT_CONFIGURED';
        currentAiStatusLabel = 'AI 자동 교정: 연결 테스트 필요 (Gemini 키 저장됨)';
        render();
        if (gs) gs.textContent = `✅ ${resp.data.message || '키 저장 완료. [🔌 연결 테스트]를 클릭하세요.'}`;
      } else {
        const errData = (resp && resp.data) || {};
        const reason = errData.reason || resp?.error || 'SAVE_KEY_FAILED';
        if (gs) gs.textContent = `❌ [${reason}] ${errData.message || 'Gemini API 키 저장 실패 (Sidecar 실행 여부를 확인하세요)'}`;
      }
    };
  }

  if (el('btnTestGeminiConnection')) {
    el('btnTestGeminiConnection').onclick = async () => {
      const gs = el('geminiSetupStatus');
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      if (gs) gs.textContent = '⏳ Google Gemini 연결 테스트 중 (합성 문구만 전송, 수신자 명단 미포함)...';
      const resp = await callBg({
        action: 'TEST_GEMINI_COPY_CONNECTION',
        sidecarPort,
        sidecarToken,
        payload: {}
      });
      const data = (resp && resp.data) || {};
      if (resp && resp.ok && data.ok) {
        currentAiCopyStatus = 'READY';
        currentAiStatusLabel = `AI 자동 교정: Gemini 준비됨 (${data.model || 'gemini-2.5-flash'})`;
        render();
        if (gs) gs.textContent = `✅ [READY] ${data.message || 'Google Gemini 연결 확인 완료'}`;
      } else {
        const reason = data.reason || resp?.error || 'CONNECTION_TEST_FAILED';
        currentAiCopyStatus = (reason === 'KEY_MISSING' || reason === 'KEY_ACL_INVALID') ? 'NOT_CONFIGURED' : 'ERROR';
        currentAiStatusLabel = currentAiCopyStatus === 'NOT_CONFIGURED'
          ? 'AI 자동 교정: 연결 필요'
          : `AI 자동 교정: 연결 오류 (${reason})`;
        render();
        if (gs) gs.textContent = `❌ [${reason}] ${data.message || 'Gemini 연결 테스트 실패 — 규칙 기반 교정 기능은 계속 정상 동작합니다.'}`;
      }
    };
  }

  if (el('btnApproveCopySuggestion')) {
    el('btnApproveCopySuggestion').onclick = () => {
      if (!pendingProposal) return;
      for (const f of ['subject', 'preheader', 'heading', 'body']) {
        if (el(f) && typeof pendingProposal[f] === 'string') el(f).value = pendingProposal[f];
      }
      pendingProposal = null;
      if (diffPanel()) diffPanel().style.display = 'none';
      render();
      if (typeof xpiderRefreshAntiSpamChecklist === 'function') xpiderRefreshAntiSpamChecklist();
      if (qaBox()) {
        qaBox().className = 'status-box status-success';
        qaBox().textContent = '✅ 교정 제안이 편집창에 반영되었습니다. 발송 전 미리보기와 체크리스트 상태를 확인하세요.';
      }
    };
  }

  if (el('btnRejectCopySuggestion')) {
    el('btnRejectCopySuggestion').onclick = () => {
      pendingProposal = null;
      if (diffPanel()) diffPanel().style.display = 'none';
      if (qaBox()) {
        qaBox().className = 'status-box status-idle';
        qaBox().textContent = '↩️ 교정 제안을 거절하고 작성자의 원본 문구를 그대로 유지했습니다.';
      }
    };
  }
})();

// ===== Recipient manager / review / dry-run queue (fortified P0 CSV import + Work Center observability) =====
(function initRecipientUi() {
  const box = () => el('recipientStatus');
  const setRegion = (id, cls, txt) => {
    const node = el(id);
    if (node) {
      node.className = 'status-box ' + cls;
      node.textContent = txt;
      node.dataset.lastUpdated = String(Date.now());
    }
  };
  const say = (cls, txt) => setRegion('recipientStatus', cls, txt);
  const fallbackRM = createBuiltinRecipientManager();
  function getActiveRM() {
    if (typeof window !== 'undefined' && window.__XPIDER_FORCE_DISABLE_RM === true) {
      const err = new Error('수신자 관리 모듈(recipient-manager.js)이 비활성화되었거나 로드되지 않았습니다.');
      err.code = 'ERR_RM_UNAVAILABLE';
      throw err;
    }
    if (typeof RecipientManager !== 'undefined' && RecipientManager && typeof RecipientManager.importRecipients === 'function') {
      return RecipientManager;
    }
    return fallbackRM;
  }

  const KEY = 'xpider_email_studio_recipients_v1';
  const PAGE_SIZE = 20;
  let originalRawCsv = '';
  let rawRows = [];
  let importedFiles = [];
  let importMeta = { validCount: 0, duplicateCount: 0, invalidCount: 0 };
  let allValidRecipients = [];
  let recipients = [];

  function updateRecipientVaultBadge() {
    const b = el('recipientVaultBadge');
    if (!b) return;
    const fileNote = importedFiles.length ? ` · 파일 ${importedFiles.length}개` : '';
    b.textContent = `📦 보관 리스트 누적: ${allValidRecipients.length}명${fileNote}`;
  }
  let manualOverrides = {};
  let lastFilterResult = { retained: [], excluded: [], review: [], categoryCounts: {}, reasonCounts: {} };
  let queue = null;
  let importClickSeq = 0;
  let opSeq = 0;
  let activityHistory = [];
  let workflowState = {
    import: { state: 'READY', detail: '' },
    dedupe: { state: 'READY', detail: '' },
    dns: { state: 'READY', detail: '' },
    filter: { state: 'READY', detail: '' },
    review: { state: 'READY', detail: '' },
    export: { state: 'READY', detail: '' }
  };
  let lastImportStatus = { cls: 'status-idle', txt: '🟢 [가져오기 대기] CSV를 붙여넣거나 파일을 선택한 뒤 "가져오기 · 중복 제거"를 클릭하세요.' };
  let lastDnsStatus = { cls: 'status-idle', txt: '🔍 [DNS 검사 대기] 동의 체크박스 선택 후 "🔍 유효성 검사 (DNS MX/A)"를 클릭하세요.' };
  let lastFilterStatus = { cls: 'status-idle', txt: '🎯 [필터 대기] CSV 가져오기 후 "🎯 대상 필터 적용 · 제외 사유 확인"을 클릭하세요.' };
  let filterStale = false;
  let activeTab = 'ORIGINAL';
  let searchQuery = '';
  let pageIndex = 0;
  const selectedEmails = new Set();

  function recordActivity(type, startedMs, processed, total, resultCode, sidecarSync, message) {
    opSeq++;
    const endedMs = Date.now();
    activityHistory.unshift({
      opId: `OP-${opSeq}`,
      type,
      startedAt: new Date(startedMs).toLocaleTimeString(),
      endedAt: new Date(endedMs).toLocaleTimeString(),
      durationMs: Math.max(0, endedMs - startedMs),
      processed,
      total,
      resultCode,
      sidecarSync,
      message
    });
    if (activityHistory.length > 40) activityHistory.length = 40;
    renderActivityLog();
  }

  function renderActivityLog() {
    const logEl = el('recipientActivityLog');
    if (!logEl) return;
    if (!activityHistory.length) {
      logEl.textContent = '기록된 작업 없음';
      return;
    }
    logEl.textContent = activityHistory.map(a =>
      `[${a.opId}] ${a.startedAt} (${a.durationMs}ms) ${a.type} · ${a.processed}/${a.total} · ${a.resultCode} · Sidecar:${a.sidecarSync} — ${a.message}`
    ).join('\n');
  }

  function renderPipeline() {
    const pEl = el('recipientWorkflowPipeline');
    if (!pEl) return;
    const labels = [
      ['1.가져오기', workflowState.import],
      ['2.중복제거', workflowState.dedupe],
      ['3.DNS(Opt-In)', workflowState.dns],
      ['4.SME필터', workflowState.filter],
      ['5.검토', workflowState.review],
      ['6.내보내기/드라이런', workflowState.export]
    ];
    pEl.textContent = labels.map(([name, st]) => `${name}:${st.state}${st.detail ? '(' + st.detail + ')' : ''}`).join(' · ');
  }

  function parseRawCsvPreviewRows(csvText, importRes, RM) {
    const parseFn = (RM && typeof RM.parseCsv === 'function')
      ? RM.parseCsv
      : (txt) => {
          const rows = []; let row = [], cur = '', inQ = false;
          const s = String(txt || '').replace(/^\uFEFF/, '');
          for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (inQ) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += c; }
            else if (c === '"') inQ = true;
            else if (c === ',' || c === ';' || c === '\t') { row.push(cur); cur = ''; }
            else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(v => v.trim() !== '')) rows.push(row); row = []; }
            else cur += c;
          }
          row.push(cur); if (row.some(v => v.trim() !== '')) rows.push(row);
          return rows;
        };
    const rows = parseFn(csvText);
    if (!rows.length) return [];
    const head = rows[0].map(c => String(c || '').trim().toLowerCase());
    const hi = head.findIndex(h => ['email', 'e-mail', 'mail', '이메일', '메일', '이메일주소', '이메일 주소', '대표이메일', '대표 이메일'].includes(h));
    const hasHeader = hi >= 0 || !rows[0].some(v => /@/.test(v));
    const emailIdx = hi >= 0 ? hi : Math.max(0, rows[0].findIndex(v => /@/.test(v)));
    const nameIdx = hasHeader ? head.findIndex(h => ['name', '이름', 'company', '회사', '회사명', '업체명', '상호', '상호명'].includes(h)) : 1;
    const dupMap = new Map((importRes.duplicates || []).map(d => [d.line, d]));
    const invMap = new Map((importRes.invalid || []).map(i => [i.line, i]));
    const validMap = new Map((importRes.valid || []).map(v => [v.email, v]));
    const out = [];
    for (let i = hasHeader ? 1 : 0; i < rows.length; i++) {
      const lineNo = i + 1;
      const cols = rows[i];
      const rawCell = cols.length > emailIdx ? String(cols[emailIdx] || '').trim() : '';
      const rawEmail = rawCell.toLowerCase();
      const rawName = nameIdx >= 0 && cols[nameIdx] !== undefined ? String(cols[nameIdx] || '').trim() : '';
      const inv = invMap.get(lineNo);
      const dup = dupMap.get(lineNo);
      const val = validMap.get(rawEmail);
      out.push({
        line: lineNo,
        email: rawEmail || `(빈 이메일 행 L${lineNo})`,
        name: rawName,
        domain: rawEmail.includes('@') ? rawEmail.split('@')[1].split(/[\s,;\/]+/)[0] : '',
        validityStatus: inv ? 'INVALID' : (dup ? 'DUPLICATE' : (val ? (val.validityStatus || 'VALID_FORMAT') : 'VALID_FORMAT')),
        category: inv ? 'INVALID' : (dup ? 'DUPLICATE' : (val ? val.category : 'ORIGINAL_RAW')),
        reasonCode: inv ? inv.reason : (dup ? 'DUPLICATE_EMAIL' : 'RAW_IMPORTED_ROW'),
        provenance: `CSV_ROW_${lineNo}`,
        immutableOriginal: true
      });
    }
    return out;
  }

  function getTabRows(tabName) {
    if (tabName === 'ORIGINAL') return rawRows;
    if (tabName === 'VALID') return allValidRecipients;
    if (tabName === 'RETAINED') return lastFilterResult.retained || [];
    if (tabName === 'EXCLUDED') return lastFilterResult.excluded || [];
    if (tabName === 'REVIEW') return lastFilterResult.review || [];
    return [];
  }

  function renderWorkCenter() {
    renderPipeline();
    renderActivityLog();
    if (el('cntOrig')) el('cntOrig').textContent = String(rawRows.length);
    if (el('cntValid')) el('cntValid').textContent = String(allValidRecipients.length);
    if (el('cntRetained')) el('cntRetained').textContent = String((lastFilterResult.retained || []).length);
    if (el('cntExcluded')) el('cntExcluded').textContent = String((lastFilterResult.excluded || []).length);
    if (el('cntReview')) el('cntReview').textContent = String((lastFilterResult.review || []).length);
    const recEl = el('recipientReconciledCounts');
    if (recEl) {
      recEl.textContent = `원본 ${rawRows.length} → 유효 ${allValidRecipients.length} (중복 ${importMeta.duplicateCount} · 무효 ${importMeta.invalidCount}) → 유지 ${(lastFilterResult.retained || []).length} / 제외 ${(lastFilterResult.excluded || []).length} / 검토 ${(lastFilterResult.review || []).length}${filterStale ? ' · ⚠️ 필터 재적용 필요(STALE)' : ''}`;
    }

    const tabsEl = el('recipientDataTabs');
    if (tabsEl) {
      for (const btn of tabsEl.querySelectorAll('button[data-rtab]')) {
        btn.className = (btn.dataset.rtab === activeTab) ? 'primary' : '';
      }
    }

    const tbody = el('recipientTableBody');
    if (!tbody) return;
    const sourceRows = getTabRows(activeTab);
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? sourceRows.filter(r =>
          String(r.email || '').toLowerCase().includes(q) ||
          String(r.name || '').toLowerCase().includes(q) ||
          String(r.domain || '').toLowerCase().includes(q) ||
          String(r.category || '').toLowerCase().includes(q) ||
          String(r.reasonCode || '').toLowerCase().includes(q) ||
          String(r.validityStatus || '').toLowerCase().includes(q)
        )
      : sourceRows;

    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (pageIndex >= totalPages) pageIndex = totalPages - 1;
    if (pageIndex < 0) pageIndex = 0;
    if (el('tablePageInfo')) el('tablePageInfo').textContent = `${pageIndex + 1} / ${totalPages} (${filtered.length}건)`;

    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
    const slice = filtered.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE);
    if (!slice.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.style.padding = '8px';
      td.style.color = '#666';
      td.textContent = sourceRows.length ? '검색 조건과 일치하는 수신자가 없습니다.' : '표시할 수신자 데이터가 없습니다.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const r of slice) {
      const tr = document.createElement('tr');
      tr.style.borderTop = '1px solid #eaeef2';

      const tdChk = document.createElement('td');
      tdChk.style.padding = '4px 6px';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = selectedEmails.has(r.email);
      chk.onchange = () => { if (chk.checked) selectedEmails.add(r.email); else selectedEmails.delete(r.email); };
      tdChk.appendChild(chk);

      const tdEmail = document.createElement('td');
      tdEmail.style.padding = '4px 6px';
      tdEmail.textContent = r.line ? `L${r.line}: ${r.email}` : r.email;

      const tdNameDom = document.createElement('td');
      tdNameDom.style.padding = '4px 6px';
      tdNameDom.textContent = `${r.name || '-'} · ${r.domain || (String(r.email || '').split('@')[1] || '-')}`;

      const tdVal = document.createElement('td');
      tdVal.style.padding = '4px 6px';
      tdVal.textContent = `${r.validityStatus || 'VALID_FORMAT'}${r.dnsProvenance ? ' (' + r.dnsProvenance + ')' : ''}`;

      const tdCat = document.createElement('td');
      tdCat.style.padding = '4px 6px';
      tdCat.textContent = `${r.category || '-'} / ${r.reasonCode || '-'}`;

      const tdProv = document.createElement('td');
      tdProv.style.padding = '4px 6px';
      tdProv.textContent = r.provenance || '-';

      const tdAct = document.createElement('td');
      tdAct.style.cssText = 'padding:4px 6px;white-space:nowrap;';
      if (activeTab !== 'ORIGINAL' && r.email && r.email.includes('@')) {
        for (const [ovKey, ovLabel] of [['RETAIN_SME', '유지'], ['EXCLUDE', '제외'], ['REVIEW', '검토']]) {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = ovLabel;
          b.style.fontSize = '10px';
          b.style.padding = '2px 5px';
          b.style.marginRight = '3px';
          b.onclick = () => {
            manualOverrides[r.email] = ovKey;
            const RM = getActiveRM();
            renderSmeFilterSummary(RM);
            recipients = (el('filterSmeOnly') && el('filterSmeOnly').checked)
              ? lastFilterResult.retained
              : allValidRecipients.filter(item => item.validityStatus !== 'INVALID');
            persist();
            renderWorkCenter();
          };
          tdAct.appendChild(b);
        }
      }
      if (r.email) {
        const delRowBtn = document.createElement('button');
        delRowBtn.type = 'button';
        delRowBtn.textContent = '🗑️ 삭제';
        delRowBtn.title = '이 수신자를 리스트에서 삭제';
        delRowBtn.style.cssText = 'font-size:10px;padding:2px 5px;';
        delRowBtn.onclick = () => deleteRecipientsFromWorkCenter(new Set([String(r.email).toLowerCase()]));
        tdAct.appendChild(delRowBtn);
      } else {
        tdAct.textContent = '원본 보존';
      }

      tr.append(tdChk, tdEmail, tdNameDom, tdVal, tdCat, tdProv, tdAct);
      tbody.appendChild(tr);
    }
  }

  function deleteRecipientsFromWorkCenter(emailSetToDelete, { clearAll = false } = {}) {
    try {
      const RM = getActiveRM();
      const normSet = new Set(Array.from(emailSetToDelete || []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean));
      if (!clearAll && normSet.size === 0) return;
      const beforeCount = allValidRecipients.length || rawRows.length;
      if (clearAll) {
        rawRows = [];
        allValidRecipients = [];
        recipients = [];
        selectedEmails.clear();
        for (const k of Object.keys(manualOverrides)) delete manualOverrides[k];
        originalRawCsv = '';
        importedFiles = [];
        importMeta = { validCount: 0, duplicateCount: 0, invalidCount: 0 };
        queue = null;
        if (el('recipientCsv')) el('recipientCsv').value = '';
      } else {
        rawRows = rawRows.filter(r => !normSet.has(String(r?.email || '').trim().toLowerCase()));
        allValidRecipients = allValidRecipients.filter(r => !normSet.has(String(r?.email || '').trim().toLowerCase()));
        recipients = recipients.filter(r => !normSet.has(String(r?.email || '').trim().toLowerCase()));
        for (const em of normSet) {
          selectedEmails.delete(em);
          delete manualOverrides[em];
        }
        importMeta = {
          ...(importMeta || {}),
          validCount: allValidRecipients.length
        };
        const rebuiltCsv = (typeof RM.recipientsToCsv === 'function' && allValidRecipients.length > 0)
          ? RM.recipientsToCsv(allValidRecipients)
          : allValidRecipients.map(r => `${r.email},${r.name || ''}`).join('\n');
        originalRawCsv = rebuiltCsv;
        if (el('recipientCsv')) el('recipientCsv').value = rebuiltCsv;
      }
      if (typeof RM.filterAndCategorizeRecipients === 'function') {
        renderSmeFilterSummary(RM);
        recipients = (el('filterSmeOnly') && el('filterSmeOnly').checked)
          ? (lastFilterResult?.retained || [])
          : allValidRecipients.filter(item => item.validityStatus !== 'INVALID');
      }
      if (typeof recordActivity === 'function') {
        recordActivity(clearAll ? 'RECIPIENT_LIST_CLEARED' : 'RECIPIENTS_DELETED', {
          deleted: clearAll ? beforeCount : normSet.size,
          remaining: allValidRecipients.length
        });
      }
      persist();
      renderWorkCenter();
      if (typeof updateWebComposeRecipientSummaryUI === 'function') updateWebComposeRecipientSummaryUI();
      if (typeof syncSidecarRecipients === 'function') {
        syncSidecarRecipients().catch(() => {});
      }
      say('status-success', clearAll
        ? `🧹 수신자 리스트 전체 비우기 완료 (이전 ${beforeCount}건 삭제됨).`
        : `🗑️ 수신자 ${normSet.size}건 삭제 완료 (남은 유효 수신자 ${allValidRecipients.length}명).`);
    } catch (err) {
      say('status-error', `❌ 리스트 삭제 오류: ${err?.message || String(err)}`);
    }
  }

  if (el('btnDeleteSelectedRecipients')) {
    el('btnDeleteSelectedRecipients').onclick = () => {
      if (selectedEmails.size === 0) {
        say('status-blocked', '⚠️ 먼저 리스트 좌측 체크박스로 삭제할 수신자를 선택하세요.');
        return;
      }
      if (typeof window.confirm === 'function' && !window.confirm(`선택한 수신자 ${selectedEmails.size}명을 리스트에서 삭제할까요?`)) return;
      deleteRecipientsFromWorkCenter(new Set(selectedEmails));
    };
  }
  if (el('btnClearAllRecipients')) {
    el('btnClearAllRecipients').onclick = () => {
      const cnt = Math.max(allValidRecipients.length, rawRows.length);
      if (cnt === 0) {
        say('status-blocked', '⚠️ 비울 수신자 데이터가 없습니다.');
        return;
      }
      if (typeof window.confirm === 'function' && !window.confirm(`현재 수신자 리스트 ${cnt}건을 모두 비울까요?`)) return;
      deleteRecipientsFromWorkCenter(new Set(), { clearAll: true });
    };
  }

  function getFilterOptions() {
    return {
      smeOnlyMode: Boolean(el('filterSmeOnly') && el('filterSmeOnly').checked),
      excludePersonalFree: el('filterExcludePersonal') ? el('filterExcludePersonal').checked : true,
      excludeGovPublic: el('filterExcludeGov') ? el('filterExcludeGov').checked : true,
      excludeEcommerce: el('filterExcludeEcommerce') ? el('filterExcludeEcommerce').checked : true,
      excludePortalPlatform: el('filterExcludePortal') ? el('filterExcludePortal').checked : true,
      excludeLargeEnterprise: el('filterExcludeLarge') ? el('filterExcludeLarge').checked : true,
      includeReviewInRetained: Boolean(el('filterIncludeReview') && el('filterIncludeReview').checked),
      customSmeIncludeDomains: el('customSmeDomains') ? el('customSmeDomains').value : '',
      customExcludeDomains: el('customExcludeDomains') ? el('customExcludeDomains').value : '',
      manualOverrides
    };
  }

  function getAbOptions() {
    const rawRatio = el('abSplitRatio') ? Number(el('abSplitRatio').value) : 50;
    return {
      abEnabled: Boolean(el('abEnabled') && el('abEnabled').checked),
      campaignId: (el('abCampaignId') && el('abCampaignId').value.trim()) || 'camp_sme_ab_v1',
      splitPercentA: Number.isFinite(rawRatio) ? Math.max(0, Math.min(100, rawRatio)) : 50
    };
  }

  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        originalRawCsv,
        rawRows,
        importedFiles,
        importMeta,
        allValidRecipients,
        recipients,
        manualOverrides,
        activityHistory,
        workflowState,
        lastImportStatus,
        lastDnsStatus,
        lastFilterStatus,
        filterStale,
        queue,
        optOut: el('optOutList') ? el('optOutList').value : '',
        savedAt: new Date().toISOString()
      }));
    } catch (_) {}
  }

  function renderSmeFilterSummary(RM) {
    const fBox = el('smeFilterStatus');
    if (!fBox || typeof RM.filterAndCategorizeRecipients !== 'function') return;
    const fOpts = getFilterOptions();
    lastFilterResult = RM.filterAndCategorizeRecipients(allValidRecipients, fOpts);
    const cc = lastFilterResult.categoryCounts || {};
    const sampleRetained = lastFilterResult.retained.slice(0, 4).map(r => `${r.email}[${r.reasonCode}]`).join(', ');
    const sampleExcluded = lastFilterResult.excluded.slice(0, 4).map(r => `${r.email}[${r.category}:${r.reasonCode}]`).join(', ');
    const sampleReview = lastFilterResult.review.slice(0, 4).map(r => `${r.email}[${r.reasonCode}]`).join(', ');

    fBox.textContent = [
      `🎯 [대상 필터 분석 결과 — 원본 유효 ${allValidRecipients.length}명 · ${fOpts.smeOnlyMode ? '중소기업만 선택 ON' : '선택적 카테고리 제외 모드'}]`,
      `• 중소기업 후보 유지(SMALL_PRIVATE_BUSINESS): ${lastFilterResult.retained.length}명${sampleRetained ? ' (' + sampleRetained + ')' : ''}`,
      `• 제외됨(EXCLUDED): ${lastFilterResult.excluded.length}명 — 개인/무료:${cc.PERSONAL_FREE_EMAIL || 0} · 정부/공공:${cc.GOV_PUBLIC_SECTOR || 0} · 쇼핑몰/이커머스:${cc.ECOMMERCE_MARKETPLACE || 0} · 포털/플랫폼:${cc.PORTAL_PLATFORM || 0} · 대기업:${cc.LARGE_ENTERPRISE || 0}${sampleExcluded ? '\n  예시: ' + sampleExcluded : ''}`,
      `• 확인 필요(UNKNOWN_REVIEW — 소규모 쇼핑몰·대기업 계열사·업종 미상 의심): ${lastFilterResult.review.length}명${sampleReview ? ' (' + sampleReview + ')' : ''}`,
      `※ 주의: 도메인 기반 분류는 휴리스틱/정책 추정이며 기업 규모(중소기업 여부)를 100% 확정하거나 마케팅 수신 동의를 대체하지 않습니다.`
    ].join('\n');
    renderWorkCenter();
  }

  function renderAbDashboard(RM) {
    const abBox = el('abDashboardStatus');
    if (!abBox || typeof RM.summarizeAbQueue !== 'function') return;
    const abOpts = getAbOptions();
    const targetQueue = queue || RM.createQueue(buildReview().entries);
    const abSum = RM.summarizeAbQueue(targetQueue, abOpts);
    const va = abSum.variants.A;
    const vb = abSum.variants.B;
    abBox.className = 'status-box status-success';
    abBox.textContent = [
      `⚖️ [A/B 테스트 비교 대시보드 — 캠페인 ID: ${abSum.campaignId} · 분할 비율 A:${abSum.splitPercentA}% / B:${100 - abSum.splitPercentA}% · 활성:${abOpts.abEnabled ? 'ON' : 'OFF(단일 A안)'}]`,
      `• 고유 수신자 수: ${abSum.uniqueRecipientsCount}명 | 중복 수신자 ID: ${abSum.duplicateRecipientIds}건 | 실제 발송: 0건 (DRY-RUN)`,
      `• [A안] 할당:${va.assigned}명 | 드라이런(DRY_RUN_READY):${va.DRY_RUN_READY} | 접수(ACCEPTED):${va.ACCEPTED} | 배달(DELIVERED):${va.DELIVERED} | 반송(BOUNCED):${va.BOUNCED} | 열람/클릭:미지원(추적 잠금)`,
      `• [B안] 할당:${vb.assigned}명 | 드라이런(DRY_RUN_READY):${vb.DRY_RUN_READY} | 접수(ACCEPTED):${vb.ACCEPTED} | 배달(DELIVERED):${vb.DELIVERED} | 반송(BOUNCED):${vb.BOUNCED} | 열람/클릭:미지원(추적 잠금)`,
      `※ ${abSum.metricsSupportNote}`
    ].join('\n');
  }

  function restore() {
    try {
      const RM = getActiveRM();
      const raw = localStorage.getItem(KEY);
      if (!raw) {
        say('status-idle', '🟢 [수신자 관리 준비 완료 · LOCKED17] 수신자 목록 없음. CSV를 붙여넣거나 파일을 선택한 뒤 "가져오기 · 중복 제거"를 클릭하세요.');
        setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
        setRegion('dnsProgress', lastDnsStatus.cls, lastDnsStatus.txt);
        setRegion('filterProgress', lastFilterStatus.cls, lastFilterStatus.txt);
        renderWorkCenter();
        return;
      }
      const d = JSON.parse(raw);
      originalRawCsv = typeof d.originalRawCsv === 'string' ? d.originalRawCsv : '';
      rawRows = Array.isArray(d.rawRows) ? d.rawRows : [];
      importedFiles = Array.isArray(d.importedFiles) ? d.importedFiles : [];
      importMeta = d.importMeta && typeof d.importMeta === 'object' ? d.importMeta : { validCount: 0, duplicateCount: 0, invalidCount: 0 };
      allValidRecipients = Array.isArray(d.allValidRecipients) ? d.allValidRecipients : (Array.isArray(d.recipients) ? d.recipients : []);
      recipients = Array.isArray(d.recipients) ? d.recipients : [];
      updateRecipientVaultBadge();
      manualOverrides = d.manualOverrides && typeof d.manualOverrides === 'object' ? d.manualOverrides : {};
      activityHistory = Array.isArray(d.activityHistory) ? d.activityHistory : [];
      if (d.workflowState && typeof d.workflowState === 'object') workflowState = d.workflowState;
      if (d.lastImportStatus) lastImportStatus = d.lastImportStatus;
      if (d.lastDnsStatus) lastDnsStatus = d.lastDnsStatus;
      if (d.lastFilterStatus) lastFilterStatus = d.lastFilterStatus;
      filterStale = Boolean(d.filterStale);
      queue = d.queue && Array.isArray(d.queue.entries) ? RM.resumeNormalize(d.queue) : null;
      if (originalRawCsv && el('recipientCsv') && !el('recipientCsv').value) el('recipientCsv').value = originalRawCsv;
      if (typeof d.optOut === 'string' && el('optOutList')) el('optOutList').value = d.optOut;
      if (allValidRecipients.length) renderSmeFilterSummary(RM);
      setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
      setRegion('dnsProgress', lastDnsStatus.cls, lastDnsStatus.txt);
      setRegion('filterProgress', lastFilterStatus.cls, lastFilterStatus.txt);
      renderWorkCenter();
      if (recipients.length) {
        say('status-idle', `📂 저장된 수신자 ${recipients.length}명 복원 (원본 유효 ${allValidRecipients.length}명)${queue ? ' · 큐 ' + JSON.stringify(RM.summarizeQueue(queue)) : ''}`);
      } else {
        say('status-idle', '🟢 [수신자 관리 준비 완료 · LOCKED17] 수신자 목록 없음. CSV를 붙여넣거나 파일을 선택한 뒤 "가져오기 · 중복 제거"를 클릭하세요.');
      }
    } catch (err) {
      say('status-error', `❌ [${err.code || 'ERR_RM_RESTORE_FAILED'}] ${err.message}`);
    }
  }
  function suppression() { return getActiveRM().parseSuppression(el('optOutList') ? el('optOutList').value : ''); }
  function messageKind() { return el('kind') ? el('kind').value : 'service'; }
  function buildReview() {
    const abOpts = getAbOptions();
    return getActiveRM().buildReview(recipients, suppression(), {
      messageKind: messageKind(),
      consentAttestation: Boolean(el('consentAttest') && el('consentAttest').checked),
      abEnabled: abOpts.abEnabled,
      campaignId: abOpts.campaignId,
      splitPercentA: abOpts.splitPercentA
    });
  }
  let activeSyncPromise = null;
  let activeSyncSig = null;

  function getProdCampaignId() {
    const raw = el('prodCampaignIdInput') ? String(el('prodCampaignIdInput').value || '').trim() : 'default';
    return /^[A-Za-z0-9._-]{1,64}$/.test(raw) ? raw : 'default';
  }
  if (el('btnNewProdCampaignId')) {
    el('btnNewProdCampaignId').onclick = async () => {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const nextId = `camp_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      if (el('prodCampaignIdInput')) el('prodCampaignIdInput').value = nextId;
      studioDebugLog('INFO', 'PROD', 'PROD_CAMPAIGN_ID_CREATED', { campaignId: nextId, recipientCount: recipients.length });
      if (recipients.length) {
        const res = await syncSidecarRecipients();
        if (el('prodPreflightStatus')) {
          el('prodPreflightStatus').className = res?.synced ? 'status-box status-success' : 'status-box status-blocked';
          el('prodPreflightStatus').textContent = res?.synced
            ? `🆕 새 캠페인 ID(${nextId})로 동기화 완료 — 과거 캠페인 발송 이력과 분리되어 현재 목록(${recipients.length}명) 중 수신거부 제외 대상에게 새로 발송할 수 있습니다.`
            : `⚠️ 새 캠페인 ID(${nextId}) 동기화 실패: ${res?.error || 'SYNC_FAILED'}`;
        }
        refreshCampaignProgress();
      }
    };
  }
  if (el('prodCampaignIdInput')) {
    el('prodCampaignIdInput').addEventListener('change', async () => {
      const cid = getProdCampaignId();
      if (el('prodCampaignIdInput').value.trim() !== cid) el('prodCampaignIdInput').value = cid;
      if (recipients.length) await syncSidecarRecipients();
      refreshCampaignProgress();
    });
  }

  function buildSyncPayloadAndSig() {
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    let syncCsv = '';
    let listLen = 0;
    let firstEmail = '';
    let lastEmail = '';
    try {
      const RM = getActiveRM();
      const targetList = recipients.length ? recipients : allValidRecipients;
      listLen = targetList.length;
      if (listLen > 0) {
        firstEmail = String(targetList[0]?.email || '');
        lastEmail = String(targetList[listLen - 1]?.email || '');
      }
      if (targetList.length && typeof RM.recipientsToCsv === 'function') {
        syncCsv = RM.recipientsToCsv(targetList);
      } else {
        syncCsv = el('recipientCsv') ? el('recipientCsv').value : '';
      }
    } catch (_) {
      syncCsv = el('recipientCsv') ? el('recipientCsv').value : '';
    }
    const campaignId = getProdCampaignId();
    const payload = {
      campaignId,
      csvText: syncCsv,
      optOutText: el('optOutList') ? el('optOutList').value : '',
      messageKind: messageKind(),
      consentAttested: Boolean((el('consentAttest') && el('consentAttest').checked) || (el('consentAttestProd') && el('consentAttestProd').checked)),
      lawfulBasis: el('lawfulBasisSelect')?.value || 'EXPLICIT_OPT_IN',
      jurisdiction: el('jurisdictionSelect')?.value || 'GLOBAL',
      authorizationSource: el('authSourceInput')?.value.trim() || 'owner_csv_consent_attestation'
    };
    const sig = [
      sidecarPort,
      campaignId,
      listLen,
      syncCsv.length,
      firstEmail,
      lastEmail,
      payload.optOutText.length,
      payload.messageKind,
      payload.consentAttested ? '1' : '0',
      payload.lawfulBasis,
      payload.jurisdiction,
      payload.authorizationSource
    ].join('|');
    return { sidecarPort, sidecarToken, payload, sig };
  }

  async function syncSidecarRecipients() {
    const { sidecarPort, sidecarToken, payload, sig } = buildSyncPayloadAndSig();
    // Deduplicate concurrent identical in-flight syncs (e.g. file-picker auto-sync + button-click)
    if (activeSyncPromise && activeSyncSig === sig) {
      return activeSyncPromise;
    }
    // Serialize differing in-flight sync so Sidecar processes them cleanly in order
    if (activeSyncPromise) {
      try { await activeSyncPromise; } catch (_) {}
      const latest = buildSyncPayloadAndSig();
      if (activeSyncPromise && activeSyncSig === latest.sig) return activeSyncPromise;
      return executeSyncNow(latest);
    }
    return executeSyncNow({ sidecarPort, sidecarToken, payload, sig });
  }

  function executeSyncNow({ sidecarPort, sidecarToken, payload, sig }) {
    activeSyncSig = sig;
    const p = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await callBg({
            action: 'SYNC_EMAIL_PRODUCTION_RECIPIENTS',
            sidecarPort,
            sidecarToken,
            payload
          });
          if (r && r.ok) {
            return {
              synced: true,
              httpStatus: r.httpStatus,
              syncedCount: (r.data && r.data.summary && r.data.summary.counts && r.data.summary.counts.total) || null,
              serverElapsedMs: (r.data && typeof r.data.elapsedMs === 'number') ? r.data.elapsedMs : null
            };
          }
          if (attempt === 1) {
            return { synced: false, httpStatus: r && r.httpStatus, error: (r && (r.error || (r.data && r.data.error))) || `HTTP_${(r && r.httpStatus) || 'ERR'}` };
          }
        } catch (err) {
          if (attempt === 1) return { synced: false, error: err.message };
        }
        await new Promise(r => setTimeout(r, 150));
      }
      return { synced: false, error: 'SYNC_RETRY_EXHAUSTED' };
    })().finally(() => {
      if (activeSyncPromise === p) {
        activeSyncPromise = null;
        activeSyncSig = null;
      }
    });
    activeSyncPromise = p;
    return p;
  }

  async function handleConsentAttestChanged(sourceEl) {
    try {
      const checked = Boolean(sourceEl && sourceEl.checked);
      if (el('consentAttest') && el('consentAttest').checked !== checked) el('consentAttest').checked = checked;
      if (el('consentAttestProd') && el('consentAttestProd').checked !== checked) el('consentAttestProd').checked = checked;
      studioDebugLog('INFO', 'PROD', 'CONSENT_ATTEST_CHANGED', { checked, recipientCount: recipients.length, vaultCount: allValidRecipients.length });
      if (!recipients.length && el('recipientCsv') && el('recipientCsv').value.trim()) {
        runRecipientImport('auto-on-consent-check', null);
      }
      if (recipients.length) {
        const syncRes = await syncSidecarRecipients();
        studioDebugLog(syncRes?.synced ? 'INFO' : 'WARN', 'PROD', 'CONSENT_SYNC_RESULT', {
          synced: Boolean(syncRes?.synced),
          syncedCount: syncRes?.syncedCount ?? null,
          serverElapsedMs: syncRes?.serverElapsedMs ?? null,
          error: syncRes?.error || null
        });
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const pre = await callBg({ action: 'GET_EMAIL_PRODUCTION_PREFLIGHT', sidecarPort, sidecarToken }).catch(() => null);
        if (pre && pre.ok && pre.data) {
          const qReady = Number(pre.data.queueSummary?.counts?.PENDING || 0);
          const consented = Number(pre.data.queueSummary?.consentedRecordsOnDisk || 0);
          const gateOk = pre.data.deliverabilityGate?.action !== 'BLOCK' && qReady > 0;
          if (el('prodQueueBadge')) {
            el('prodQueueBadge').textContent = gateOk
              ? `🟢 QUEUE READY — ${qReady} VERIFIED OPT-IN`
              : `⏸️ QUEUE NOT READY — ${qReady} QUEUED / ${consented} DOCUMENTED OPT-IN`;
          }
          if (el('headerProdStateBadge')) {
            el('headerProdStateBadge').textContent = gateOk
              ? `✅ 상용발송 잠금 해제 · 발송 가능 ${qReady}건`
              : `✅ 상용발송 잠금 해제 · 발송대상/자격 확인 필요 (발송 가능 ${qReady}건 / 권한기록 ${consented}건)`;
          }
        }
      }
    } catch (err) {
      studioDebugLog('ERROR', 'PROD', 'CONSENT_ATTEST_EXCEPTION', { message: err?.message || String(err) });
    }
  }
  if (el('consentAttest')) {
    el('consentAttest').addEventListener('change', () => handleConsentAttestChanged(el('consentAttest')));
  }
  if (el('consentAttestProd')) {
    el('consentAttestProd').addEventListener('change', () => handleConsentAttestChanged(el('consentAttestProd')));
  }

  function runRecipientImport(triggerSource, fileName, options = {}) {
    importClickSeq++;
    const startedMs = Date.now();
    const btn = el('btnImportRecipients');
    if (btn) btn.disabled = true;
    try {
      if (typeof window !== 'undefined' && window.__XPIDER_FORCE_IMPORT_THROW === true) {
        const e = new Error('테스트 주입 예외: 가져오기 핸들러 내부 오류');
        e.code = 'ERR_CSV_IMPORT_EXCEPTION';
        throw e;
      }
      const RM = getActiveRM();
      const csvEl = el('recipientCsv');
      const rawCsv = typeof options.rawCsvOverride === 'string'
        ? options.rawCsvOverride
        : (csvEl ? String(csvEl.value || '') : '');
      const replaceMode = options.replace === true;
      if (!rawCsv.trim()) {
        if (!replaceMode && allValidRecipients.length > 0) {
          const keepTxt = `ℹ️ [입력란 비어 있음 · 기존 보관 리스트 유지] 현재 누적 보관된 수신자 ${allValidRecipients.length}명이 그대로 유지됩니다. 새 CSV를 붙여넣거나 파일을 선택해 추가하세요 (전체 초기화는 [🗑️ 보관 리스트 비우기] 버튼 사용).`;
          lastImportStatus = { cls: 'status-idle', txt: keepTxt };
          setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
          say(lastImportStatus.cls, keepTxt);
          studioDebugLog('INFO', 'CSV', 'IMPORT_EMPTY_KEEP_EXISTING', { existingCount: allValidRecipients.length });
          updateRecipientVaultBadge();
          renderWorkCenter();
          return;
        }
        originalRawCsv = '';
        rawRows = [];
        importedFiles = [];
        importMeta = { validCount: 0, duplicateCount: 0, invalidCount: 0 };
        allValidRecipients = [];
        recipients = [];
        queue = null;
        workflowState.import = { state: 'FAILED', detail: 'EMPTY' };
        workflowState.dedupe = { state: 'SKIPPED', detail: '' };
        lastImportStatus = { cls: 'status-blocked', txt: `⚠️ [CSV_EMPTY_INPUT · #${importClickSeq}] 수신자 CSV 입력란이 비어 있습니다. 이메일 목록(예: email,name)을 붙여넣거나 CSV 파일을 선택한 뒤 "➕ 가져오기 · 보관 리스트 누적"을 다시 클릭하세요.` };
        setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
        say(lastImportStatus.cls, lastImportStatus.txt);
        recordActivity('IMPORT', startedMs, 0, 0, 'CSV_EMPTY_INPUT', 'SKIPPED', '빈 CSV 입력');
        updateRecipientVaultBadge();
        persist();
        renderWorkCenter();
        return;
      }

      const res = RM.importRecipients(rawCsv, { source: triggerSource || 'csv-import' });
      const newParsedRows = parseRawCsvPreviewRows(rawCsv, res, RM);
      const hadExisting = !replaceMode && allValidRecipients.length > 0;
      const existingByEmail = new Map(
        (hadExisting ? allValidRecipients : []).map(r => [String(r.email || '').trim().toLowerCase(), r])
      );
      let newlyAddedCount = 0;
      let existingDupCount = 0;
      const mergedList = hadExisting ? [...allValidRecipients] : [];
      for (const item of res.valid) {
        const key = String(item.email || '').trim().toLowerCase();
        if (!key) continue;
        if (existingByEmail.has(key)) {
          existingDupCount++;
          const prev = existingByEmail.get(key);
          if (prev && !prev.name && item.name) prev.name = item.name;
        } else {
          existingByEmail.set(key, item);
          mergedList.push(item);
          newlyAddedCount++;
        }
      }

      if (hadExisting) {
        const priorRowsOffset = rawRows.length;
        const taggedRows = newParsedRows.map((row, idx) => ({
          ...row,
          line: priorRowsOffset + idx + 1,
          sourceFile: fileName || triggerSource || 'manual-append'
        }));
        rawRows = rawRows.concat(taggedRows);
        if (rawCsv.trim() && originalRawCsv.trim() !== rawCsv.trim()) {
          originalRawCsv = originalRawCsv ? `${originalRawCsv.replace(/\s+$/, '')}\n${rawCsv.trim()}` : rawCsv;
        }
        importMeta = {
          sourceRowCount: (importMeta.sourceRowCount || 0) + (res.sourceRowCount || newParsedRows.length),
          discoveredEmailCount: (importMeta.discoveredEmailCount || 0) + (res.discoveredEmailCount || (res.valid.length + res.duplicates.length + res.invalid.length)),
          validCount: mergedList.length,
          duplicateCount: (importMeta.duplicateCount || 0) + res.duplicates.length + existingDupCount,
          invalidCount: (importMeta.invalidCount || 0) + res.invalid.length,
          emptyEmailCount: (importMeta.emptyEmailCount || 0) + (res.emptyEmailCount || 0),
          badEmailCount: (importMeta.badEmailCount || 0) + (res.badEmailCount || 0),
          newlyAddedCount,
          existingDupCount
        };
      } else {
        originalRawCsv = rawCsv;
        rawRows = newParsedRows.map(row => ({ ...row, sourceFile: fileName || triggerSource || 'initial' }));
        importMeta = {
          sourceRowCount: res.sourceRowCount || newParsedRows.length,
          discoveredEmailCount: res.discoveredEmailCount || (res.valid.length + res.duplicates.length + res.invalid.length),
          validCount: mergedList.length,
          duplicateCount: res.duplicates.length,
          invalidCount: res.invalid.length,
          emptyEmailCount: res.emptyEmailCount || 0,
          badEmailCount: res.badEmailCount || 0,
          newlyAddedCount,
          existingDupCount: 0
        };
      }

      if (fileName) {
        importedFiles.push({
          name: fileName,
          added: newlyAddedCount,
          existingDup: existingDupCount,
          inFileDup: res.duplicates.length,
          invalid: res.invalid.length,
          at: new Date().toISOString()
        });
        if (importedFiles.length > 50) importedFiles = importedFiles.slice(-50);
      }

      allValidRecipients = mergedList;
      updateRecipientVaultBadge();
      filterStale = false;
      renderSmeFilterSummary(RM);
      const fOpts = getFilterOptions();
      recipients = (fOpts.smeOnlyMode && lastFilterResult && Array.isArray(lastFilterResult.retained))
        ? lastFilterResult.retained
        : allValidRecipients;
      queue = null;
      const inv = res.invalid.slice(0, 5).map(i => `L${i.line}:${i.reason}`).join(', ');
      const dupPreview = res.duplicates.slice(0, 5).map(d => `L${d.line}:${d.email}`).join(', ');
      const validPreview = recipients.slice(0, 6).map(r => r.name ? `${r.email}(${r.name})` : r.email).join(', ');
      const fbTag = RM.isBuiltinFallback ? ' · [RM_FALLBACK_ACTIVE]' : '';
      const srcTag = fileName ? `파일:${fileName}` : (triggerSource === 'button-click' ? '수동 클릭' : triggerSource);

      if (allValidRecipients.length === 0) {
        workflowState.import = { state: 'SUCCESS', detail: `${rawRows.length}행` };
        workflowState.dedupe = { state: 'FAILED', detail: '유효 0명' };
        lastImportStatus = {
          cls: 'status-error',
          txt: `❌ [CSV_NO_VALID_RECIPIENTS · #${importClickSeq}${fbTag}] 유효 0명 · 중복 제거 ${res.duplicates.length} · 무효 ${res.invalid.length}${inv ? ' (' + inv + ')' : ''}\n• 올바른 이메일 주소(예: user@example.org)가 없습니다. CSV 형식을 확인한 뒤 다시 시도하세요.`
        };
        setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
        say(lastImportStatus.cls, lastImportStatus.txt);
        recordActivity('IMPORT', startedMs, 0, rawRows.length, 'CSV_NO_VALID_RECIPIENTS', 'SKIPPED', `유효 0명 / 무효 ${res.invalid.length}`);
        studioDebugLog('WARN', 'CSV', 'IMPORT_NO_VALID', { srcTag, invalid: res.invalid.length, inFileDup: res.duplicates.length });
        persist();
        renderWorkCenter();
        return;
      }

      workflowState.import = { state: 'SUCCESS', detail: `${rawRows.length}행` };
      workflowState.dedupe = { state: 'SUCCESS', detail: `누적 ${allValidRecipients.length}` };
      workflowState.filter = { state: fOpts.smeOnlyMode ? 'SUCCESS' : 'READY', detail: fOpts.smeOnlyMode ? `유지 ${lastFilterResult.retained.length}` : '' };
      activeTab = 'VALID';
      pageIndex = 0;

      const filesSummary = importedFiles.length ? ` · 누적 파일 ${importedFiles.length}개 (${importedFiles.slice(-3).map(f => f.name).join(', ')})` : '';
      const localTxt = `✅ 보관 리스트 누적 총 ${allValidRecipients.length}명 (이번 신규 +${newlyAddedCount}명 · 기존 중복 ${existingDupCount}명 · 파일내 중복 ${res.duplicates.length} · 무효 ${res.invalid.length}${inv ? ' (' + inv + ')' : ''})\n• 실행 #${importClickSeq} (${srcTag}${fbTag}${filesSummary}) · 활성 대상: ${recipients.length}명 (중소기업 후보:${lastFilterResult.retained.length} · 제외:${lastFilterResult.excluded.length} · 확인필요:${lastFilterResult.review.length})\n• 수신 대상 미리보기: ${validPreview || '없음'}${dupPreview ? '\n• 파일내 중복 제외: ' + dupPreview : ''}`;
      lastImportStatus = { cls: 'status-success', txt: localTxt + '\n• 로컬 누적 보관 완료 · Sidecar 동기화 확인 중...' };
      setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
      say('status-success', localTxt);
      recordActivity('IMPORT', startedMs, allValidRecipients.length, rawRows.length, 'LOCAL_IMPORT_ACCUMULATED', 'PENDING', `신규 +${newlyAddedCount} / 기존중복 ${existingDupCount} / 총 ${allValidRecipients.length}명`);
      studioDebugLog('INFO', 'CSV', 'IMPORT_ACCUMULATED', {
        triggerSource,
        fileName: fileName || null,
        parsedValid: res.valid.length,
        newlyAdded: newlyAddedCount,
        existingDup: existingDupCount,
        inFileDup: res.duplicates.length,
        invalid: res.invalid.length,
        totalStored: allValidRecipients.length,
        fileCount: importedFiles.length
      });
      persist();
      renderWorkCenter();

      syncSidecarRecipients().then(syncRes => {
        const syncMsg = syncRes.synced ? 'Sidecar 동기화 성공' : `Sidecar 동기화 실패 (${syncRes.error || '오프라인/미연결'} — 로컬 누적 보관 목록은 정상 보존됨)`;
        lastImportStatus = { cls: 'status-success', txt: `${localTxt}\n• 로컬 누적 보관 완료 / ${syncMsg}` };
        setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
        recordActivity('SIDECAR_SYNC', Date.now(), allValidRecipients.length, allValidRecipients.length, syncRes.synced ? 'SYNC_OK' : 'SYNC_FAILED', syncRes.synced ? 'OK' : 'OFFLINE', syncMsg);
        studioDebugLog(syncRes.synced ? 'INFO' : 'WARN', 'CSV', 'SIDECAR_SYNC_RESULT', { synced: Boolean(syncRes.synced), totalStored: allValidRecipients.length, serverElapsedMs: syncRes.serverElapsedMs ?? null, error: syncRes.error || null });
        persist();
      });
    } catch (err) {
      workflowState.import = { state: 'FAILED', detail: err.code || 'ERROR' };
      lastImportStatus = {
        cls: 'status-error',
        txt: `❌ [${err.code || 'ERR_CSV_IMPORT_EXCEPTION'} · #${importClickSeq}] 가져오기 처리 중 오류가 발생했습니다: ${err.message}\n• 다시 시도 방법: CSV 입력값을 확인하거나 페이지를 새로고침한 뒤 "➕ 가져오기 · 보관 리스트 누적"을 다시 클릭하세요.`
      };
      setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
      say(lastImportStatus.cls, lastImportStatus.txt);
      recordActivity('IMPORT', startedMs, 0, 0, err.code || 'ERR_CSV_IMPORT_EXCEPTION', 'SKIPPED', err.message);
      studioDebugLog('ERROR', 'CSV', 'IMPORT_EXCEPTION', { message: err?.message || String(err) });
      persist();
      renderWorkCenter();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  if (el('btnClearRecipientStore')) {
    el('btnClearRecipientStore').onclick = () => {
      if (allValidRecipients.length > 0 && typeof window.confirm === 'function') {
        if (!window.confirm(`누적된 보낼 이메일 보관 리스트(${allValidRecipients.length}명)를 모두 비울까요?\n(비우기 후에는 새 리스트 파일을 열어 다시 누적할 수 있습니다.)`)) return;
      }
      originalRawCsv = '';
      rawRows = [];
      importedFiles = [];
      importMeta = { validCount: 0, duplicateCount: 0, invalidCount: 0 };
      allValidRecipients = [];
      recipients = [];
      manualOverrides = {};
      lastFilterResult = { retained: [], excluded: [], review: [], categoryCounts: {}, reasonCounts: {} };
      queue = null;
      if (el('recipientCsv')) el('recipientCsv').value = '';
      workflowState.import = { state: 'READY', detail: '' };
      workflowState.dedupe = { state: 'READY', detail: '' };
      workflowState.dns = { state: 'READY', detail: '' };
      workflowState.filter = { state: 'READY', detail: '' };
      lastImportStatus = { cls: 'status-idle', txt: '🗑️ [보관 리스트 비움 완료] 누적된 이메일 보관 리스트가 초기화되었습니다. 새 CSV 파일을 열어 추가하세요.' };
      lastDnsStatus = { cls: 'status-idle', txt: '🔍 [DNS 검사 대기] 동의 체크박스 선택 후 "🔍 유효성 검사 (DNS MX/A)"를 클릭하세요.' };
      setRegion('importProgress', lastImportStatus.cls, lastImportStatus.txt);
      setRegion('dnsProgress', lastDnsStatus.cls, lastDnsStatus.txt);
      say('status-idle', lastImportStatus.txt);
      updateRecipientVaultBadge();
      studioDebugLog('INFO', 'CSV', 'RECIPIENT_STORE_CLEARED', {});
      persist();
      renderWorkCenter();
    };
  }

  if (el('btnImportRecipients')) {
    el('btnImportRecipients').dataset.rmBound = 'true';
    el('btnImportRecipients').onclick = () => runRecipientImport('button-click', null);
  }
  if (el('btnApplySmeFilter')) {
    el('btnApplySmeFilter').onclick = () => {
      const startedMs = Date.now();
      const btn = el('btnApplySmeFilter');
      if (btn) btn.disabled = true;
      try {
        const RM = getActiveRM();
        if (!allValidRecipients.length && el('recipientCsv') && el('recipientCsv').value.trim()) {
          runRecipientImport('auto-before-filter', null);
        }
        if (!allValidRecipients.length) {
          workflowState.filter = { state: 'FAILED', detail: 'CSV 없음' };
          lastFilterStatus = { cls: 'status-blocked', txt: '⚠️ [NO_RECIPIENTS_FOR_FILTER] 먼저 CSV를 입력하고 "가져오기 · 중복 제거"를 실행하세요.' };
          setRegion('filterProgress', lastFilterStatus.cls, lastFilterStatus.txt);
          say(lastFilterStatus.cls, lastFilterStatus.txt);
          recordActivity('SME_FILTER', startedMs, 0, 0, 'NO_RECIPIENTS_FOR_FILTER', 'N/A', '수신자 없음');
          renderWorkCenter();
          return;
        }
        filterStale = false;
        renderSmeFilterSummary(RM);
        recipients = lastFilterResult.retained;
        queue = null;
        workflowState.filter = { state: 'SUCCESS', detail: `유지 ${lastFilterResult.retained.length}` };
        workflowState.review = { state: lastFilterResult.review.length ? 'PARTIAL' : 'SUCCESS', detail: `검토 ${lastFilterResult.review.length}` };
        activeTab = 'RETAINED';
        pageIndex = 0;
        const msg = `🎯 [대상 필터 적용 완료] 원본 유효 ${allValidRecipients.length}명 중 중소기업 후보 ${lastFilterResult.retained.length}명 선택됨 · 제외 ${lastFilterResult.excluded.length}명 · 확인 필요(UNKNOWN_REVIEW) ${lastFilterResult.review.length}명`;
        lastFilterStatus = { cls: recipients.length ? 'status-success' : 'status-blocked', txt: msg };
        setRegion('filterProgress', lastFilterStatus.cls, lastFilterStatus.txt);
        say(lastFilterStatus.cls, msg);
        recordActivity('SME_FILTER', startedMs, lastFilterResult.retained.length, allValidRecipients.length, 'FILTER_APPLIED', 'LOCAL', `유지 ${lastFilterResult.retained.length} / 제외 ${lastFilterResult.excluded.length} / 검토 ${lastFilterResult.review.length}`);
        persist();
        renderWorkCenter();
      } catch (err) {
        workflowState.filter = { state: 'FAILED', detail: 'ERROR' };
        lastFilterStatus = { cls: 'status-error', txt: `❌ [ERR_SME_FILTER] ${err.message}` };
        setRegion('filterProgress', lastFilterStatus.cls, lastFilterStatus.txt);
        say('status-error', lastFilterStatus.txt);
      } finally {
        if (btn) btn.disabled = false;
      }
    };
  }
  if (el('btnVerifyRecipientDns')) {
    el('btnVerifyRecipientDns').onclick = async () => {
      const startedMs = Date.now();
      const btn = el('btnVerifyRecipientDns');
      if (btn) btn.disabled = true;
      try {
        if (!el('dnsVerifyOptIn') || !el('dnsVerifyOptIn').checked) {
          workflowState.dns = { state: 'SKIPPED', detail: '미동의' };
          lastDnsStatus = { cls: 'status-blocked', txt: '⚠️ [DNS_VERIFY_OPT_IN_REQUIRED] 도메인 DNS(MX/A) 유효성 검사를 실행하려면 아래 동의 체크박스를 먼저 선택하세요.' };
          setRegion('dnsProgress', lastDnsStatus.cls, lastDnsStatus.txt);
          say(lastDnsStatus.cls, lastDnsStatus.txt);
          recordActivity('DNS_VERIFY', startedMs, 0, allValidRecipients.length, 'DNS_VERIFY_OPT_IN_REQUIRED', 'SKIPPED', 'DNS 동의 체크박스 미선택');
          renderWorkCenter();
          return;
        }
        if (!allValidRecipients.length && el('recipientCsv') && el('recipientCsv').value.trim()) {
          runRecipientImport('auto-before-dns', null);
        }
        if (!allValidRecipients.length) {
          workflowState.dns = { state: 'FAILED', detail: 'CSV 없음' };
          lastDnsStatus = { cls: 'status-blocked', txt: '⚠️ [NO_RECIPIENTS_FOR_DNS] 먼저 수신자 CSV를 가져오세요.' };
          setRegion('dnsProgress', lastDnsStatus.cls, lastDnsStatus.txt);
          say(lastDnsStatus.cls, lastDnsStatus.txt);
          return;
        }
        const domains = [...new Set(allValidRecipients.map(r => r.email.split('@')[1]).filter(Boolean))];
        workflowState.dns = { state: 'RUNNING', detail: `0/${domains.length}` };
        renderPipeline();
        const loadingTxt = `⏳ 수신 도메인 ${domains.length}개에 대한 DNS(MX/A) 유효성 확인 중 (개별 사서함 탐색 없음)...`;
        setRegion('dnsProgress', 'status-loading', loadingTxt);
        say('status-loading', loadingTxt);

        const { sidecarPort, sidecarToken } = getSidecarConfig();
        studioDebugLog('INFO', 'DNS', 'VERIFY_DNS_START', { domainCount: domains.length, sampleDomains: domains.slice(0, 10), sidecarPort });
        const mergedMap = {};
        let transportFailed = false;
        let transportErrMsg = '';
        for (let i = 0; i < domains.length; i += 25) {
          const batch = domains.slice(i, i + 25);
          const batchT0 = Date.now();
          const resp = await callBg({
            action: 'VERIFY_RECIPIENT_DOMAINS_DNS',
            sidecarPort,
            sidecarToken,
            payload: { optInDnsCheck: true, domains: batch }
          }, { timeoutMs: 30000 });
          if (!resp || !resp.ok || !resp.data || !resp.data.results) {
            transportFailed = true;
            transportErrMsg = (resp && (resp.data?.reason || resp.data?.message || resp.error)) || `Sidecar(127.0.0.1:${sidecarPort}) 연결 실패 (HTTP ${resp?.httpStatus || '-'})`;
            studioDebugLog('ERROR', 'DNS', 'VERIFY_DNS_BATCH_FAILED', {
              batchIndex: Math.floor(i / 25),
              batchSize: batch.length,
              elapsedMs: Date.now() - batchT0,
              httpStatus: resp?.httpStatus || null,
              timedOut: Boolean(resp?.timedOut),
              error: transportErrMsg,
              debugTrace: resp?.debugTrace || null
            });
            break;
          }
          Object.assign(mergedMap, resp.data.results);
          studioDebugLog('INFO', 'DNS', 'VERIFY_DNS_BATCH_OK', {
            batchIndex: Math.floor(i / 25),
            checked: batch.length,
            elapsedMs: Date.now() - batchT0,
            sidecarTotalMs: resp.data.totalElapsedMs || null
          });
          setRegion('dnsProgress', 'status-loading', `⏳ DNS(MX/A) 진행 중: ${Math.min(i + batch.length, domains.length)}/${domains.length} 도메인...`);
          await new Promise(r => setTimeout(r, 0));
        }

        let readyCnt = 0, invCnt = 0, unkCnt = 0;
        for (const r of allValidRecipients) {
          const dom = r.email.split('@')[1];
          const dInfo = !transportFailed ? mergedMap[dom] : null;
          if (dInfo) {
            r.validityStatus = dInfo.validityStatus || 'UNKNOWN';
            r.dnsProvenance = dInfo.dnsProvenance || 'DNS_QUERIED';
          } else {
            r.validityStatus = 'UNKNOWN';
            r.dnsProvenance = transportFailed ? 'SIDECAR_OFFLINE_UNVERIFIED' : 'DNS_TIMEOUT_OR_UNAVAILABLE';
          }
          if (r.validityStatus === 'DNS_MAIL_READY') readyCnt++;
          else if (r.validityStatus === 'INVALID') invCnt++;
          else unkCnt++;
        }

        const RM = getActiveRM();
        renderSmeFilterSummary(RM);
        recipients = (el('filterSmeOnly') && el('filterSmeOnly').checked) ? lastFilterResult.retained : allValidRecipients.filter(r => r.validityStatus !== 'INVALID');

        if (transportFailed) {
          workflowState.dns = { state: 'FAILED', detail: 'Sidecar 오프라인' };
          const failTxt = `❌ [SIDECAR_TRANSPORT_FAILED] Sidecar 연결 실패로 실제 DNS 조회를 수행하지 못했습니다 (${transportErrMsg}).\n• DNS_MAIL_READY: 0명 · INVALID: 0명 · UNKNOWN(응답지연/미확인): ${unkCnt}명 (허위 무효 처리 안 함)\n※ 주의: 도메인 MX/A 확인은 메일 서버 설정 여부만 뜻하며, 개별 사서함(Inbox) 실존을 보장하지 않습니다.`;
          lastDnsStatus = { cls: 'status-error', txt: failTxt };
          setRegion('dnsProgress', 'status-error', failTxt);
          say('status-error', failTxt);
          recordActivity('DNS_VERIFY', startedMs, 0, domains.length, 'SIDECAR_TRANSPORT_FAILED', 'FAILED', transportErrMsg);
        } else {
          workflowState.dns = { state: unkCnt > 0 && readyCnt === 0 ? 'PARTIAL' : 'SUCCESS', detail: `확인 ${readyCnt}` };
          const okTxt = `🔍 [도메인 DNS(MX/A) 유효성 검사 완료 — 총 ${allValidRecipients.length}명]\n• DNS_MAIL_READY(메일서버 확인): ${readyCnt}명 · INVALID(NXDOMAIN/NullMX): ${invCnt}명 · UNKNOWN(응답지연/미확인): ${unkCnt}명\n※ 주의: 도메인 MX/A 확인은 메일 서버 설정 여부만 뜻하며, 개별 사서함(Inbox) 실존을 보장하지 않습니다.`;
          lastDnsStatus = { cls: readyCnt > 0 ? 'status-success' : 'status-blocked', txt: okTxt };
          setRegion('dnsProgress', lastDnsStatus.cls, okTxt);
          say(lastDnsStatus.cls, okTxt);
          recordActivity('DNS_VERIFY', startedMs, domains.length, domains.length, 'DNS_CHECK_OK', 'OK', `READY:${readyCnt} INVALID:${invCnt} UNKNOWN:${unkCnt}`);
        }
        persist();
        renderWorkCenter();
      } catch (err) {
        workflowState.dns = { state: 'FAILED', detail: 'ERROR' };
        lastDnsStatus = { cls: 'status-error', txt: `❌ [ERR_DNS_VERIFY_FAILED] ${err.message}` };
        setRegion('dnsProgress', 'status-error', lastDnsStatus.txt);
        say('status-error', lastDnsStatus.txt);
      } finally {
        if (btn) btn.disabled = false;
      }
    };
  }
  function triggerCsvDownload(filename, content) {
    const blob = new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  if (el('btnExportRetainedCsv')) {
    el('btnExportRetainedCsv').onclick = () => {
      const RM = getActiveRM();
      if (!lastFilterResult.retained.length) return say('status-blocked', '⚠️ 저장할 중소기업(유지) 목록이 없습니다.');
      workflowState.export = { state: 'SUCCESS', detail: '유지 CSV' };
      triggerCsvDownload('xpider_sme_retained.csv', RM.recipientsToCsv(lastFilterResult.retained));
      renderWorkCenter();
    };
  }
  if (el('btnExportExcludedCsv')) {
    el('btnExportExcludedCsv').onclick = () => {
      const RM = getActiveRM();
      if (!lastFilterResult.excluded.length) return say('status-blocked', '⚠️ 저장할 제외 목록이 없습니다.');
      workflowState.export = { state: 'SUCCESS', detail: '제외 CSV' };
      triggerCsvDownload('xpider_excluded_recipients.csv', RM.recipientsToCsv(lastFilterResult.excluded));
      renderWorkCenter();
    };
  }
  if (el('btnExportReviewCsv')) {
    el('btnExportReviewCsv').onclick = () => {
      const RM = getActiveRM();
      if (!lastFilterResult.review.length) return say('status-blocked', '⚠️ 저장할 확인 필요(UNKNOWN_REVIEW) 목록이 없습니다.');
      workflowState.export = { state: 'SUCCESS', detail: '검토 CSV' };
      triggerCsvDownload('xpider_unknown_review_recipients.csv', RM.recipientsToCsv(lastFilterResult.review));
      renderWorkCenter();
    };
  }
  if (el('btnExportOriginalCsv')) {
    el('btnExportOriginalCsv').onclick = () => {
      if (!originalRawCsv) return say('status-blocked', '⚠️ 보존된 원본 CSV가 없습니다.');
      workflowState.export = { state: 'SUCCESS', detail: '원본 CSV' };
      triggerCsvDownload('xpider_original_imported.csv', originalRawCsv);
      renderWorkCenter();
    };
  }
  if (el('btnExportActiveTabCsv')) {
    el('btnExportActiveTabCsv').onclick = () => {
      if (activeTab === 'ORIGINAL') {
        if (!originalRawCsv) return setRegion('filterProgress', 'status-blocked', '⚠️ 내보낼 원본 CSV가 없습니다.');
        triggerCsvDownload('xpider_tab_original.csv', originalRawCsv);
        return;
      }
      const rows = getTabRows(activeTab);
      if (!rows.length) return setRegion('filterProgress', 'status-blocked', `⚠️ [${activeTab}] 탭에 내보낼 데이터가 없습니다.`);
      const RM = getActiveRM();
      triggerCsvDownload(`xpider_tab_${activeTab.toLowerCase()}.csv`, RM.recipientsToCsv(rows));
    };
  }
  if (el('recipientDataTabs')) {
    for (const btn of el('recipientDataTabs').querySelectorAll('button[data-rtab]')) {
      btn.onclick = () => { activeTab = btn.dataset.rtab; pageIndex = 0; renderWorkCenter(); };
    }
  }
  if (el('recipientTableSearch')) {
    el('recipientTableSearch').oninput = () => { searchQuery = el('recipientTableSearch').value || ''; pageIndex = 0; renderWorkCenter(); };
  }
  if (el('btnTablePrev')) el('btnTablePrev').onclick = () => { pageIndex = Math.max(0, pageIndex - 1); renderWorkCenter(); };
  if (el('btnTableNext')) el('btnTableNext').onclick = () => { pageIndex++; renderWorkCenter(); };
  if (el('chkSelectAllRows')) {
    el('chkSelectAllRows').onchange = () => {
      const checked = el('chkSelectAllRows').checked;
      for (const r of getTabRows(activeTab)) {
        if (r.email) { if (checked) selectedEmails.add(r.email); else selectedEmails.delete(r.email); }
      }
      renderWorkCenter();
    };
  }
  for (const fid of ['recipientCsv', 'filterSmeOnly', 'filterExcludePersonal', 'filterExcludeGov', 'filterExcludeEcommerce', 'filterExcludePortal', 'filterExcludeLarge', 'filterIncludeReview', 'customSmeDomains', 'customExcludeDomains']) {
    if (el(fid)) {
      el(fid).addEventListener('change', () => {
        if (allValidRecipients.length) {
          filterStale = true;
          setRegion('filterProgress', 'status-blocked', '⚠️ [FILTER_STALE] 입력 또는 필터 옵션이 변경되었습니다. "🎯 대상 필터 적용 · 제외 사유 확인"을 다시 클릭하세요.');
          renderWorkCenter();
        }
      });
    }
  }
  if (el('btnPreviewVariantA')) {
    el('btnPreviewVariantA').onclick = () => {
      render();
      if (el('abDashboardStatus')) el('abDashboardStatus').textContent = '👁️ 현재 미리보기 창에 [A안 (기본 편집창)]이 표시되고 있습니다.';
    };
  }
  if (el('btnPreviewVariantB')) {
    el('btnPreviewVariantB').onclick = () => {
      const v = values();
      v.subject = el('abSubjectB') ? el('abSubjectB').value.trim() : v.subject;
      v.preheader = el('abPreheaderB') ? el('abPreheaderB').value.trim() : v.preheader;
      v.body = el('abBodyB') ? el('abBodyB').value.trim() : v.body;
      if (el('preview')) el('preview').srcdoc = htmlFor(v, true);
      if (el('abDashboardStatus')) el('abDashboardStatus').textContent = `👁️ 현재 미리보기 창에 [B안: ${v.subject}]이 표시되고 있습니다.`;
    };
  }
  if (el('btnRunAbDryRun')) {
    el('btnRunAbDryRun').onclick = async () => {
      try {
        if (el('abEnabled')) el('abEnabled').checked = true;
        const RM = getActiveRM();
        if (!recipients.length && el('recipientCsv') && el('recipientCsv').value.trim()) {
          runRecipientImport('auto-before-ab-dryrun', null);
        }
        if (!recipients.length) return say('status-blocked', '⚠️ [NO_RECIPIENTS_LOADED] 먼저 수신자 CSV를 가져오세요.');
        queue = RM.createQueue(buildReview().entries);
        const sum = await RM.runQueue(queue, async () => ({ ok: true, dryRun: true }), { delayMs: 0 });
        persist();
        renderAbDashboard(RM);
        say('status-success', `✅ A/B 분할 드라이런 완료 (실제 발송 0건)\n${JSON.stringify(sum)}`);
      } catch (err) {
        say('status-error', `❌ [ERR_AB_DRY_RUN] ${err.message}`);
      }
    };
  }
  if (el('recipientFile')) {
    el('recipientFile').onchange = async (ev) => {
      try {
        const files = ev.target && ev.target.files ? Array.from(ev.target.files) : [];
        if (!files.length) return;
        for (const f of files) {
          const text = await f.text();
          if (el('recipientCsv')) el('recipientCsv').value = text;
          studioDebugLog('INFO', 'CSV', 'FILE_OPENED', { fileName: f.name || 'selected.csv', bytes: f.size || text.length, existingVaultCount: allValidRecipients.length });
          runRecipientImport('file-picker', f.name || 'selected.csv', { rawCsvOverride: text });
        }
        ev.target.value = '';
      } catch (err) {
        studioDebugLog('ERROR', 'CSV', 'FILE_READ_FAILED', { message: err?.message || String(err) });
        say('status-error', `❌ [ERR_FILE_READ_FAILED] CSV 파일 읽기 실패: ${err.message}`);
      }
    };
  }
  if (el('btnBuildReview')) {
    el('btnBuildReview').onclick = () => {
      try {
        if (!recipients.length && el('recipientCsv') && el('recipientCsv').value.trim()) {
          runRecipientImport('auto-before-review', null);
        }
        if (!recipients.length) return say('status-blocked', '⚠️ [NO_RECIPIENTS_LOADED] 먼저 수신자 CSV를 입력하고 "가져오기 · 중복 제거"를 클릭하세요.');
        const rv = buildReview();
        const s = rv.summary;
        syncSidecarRecipients();
        say(s.ready ? 'status-success' : 'status-blocked',
          `📋 발송 전 검토 (${messageKind()})\n• 전체 ${s.total} · 발송 가능 ${s.ready} · 수신거부 제외 ${s.suppressed} · 동의 미확인 제외 ${s.noConsent}\n• 상용 발송: ✅ 잠금 해제됨 (적법 수신 근거 + 동의 원장 확인된 수신자에게만 발송)\n• 드라이런은 실제 이메일을 전송하지 않습니다.`);
      } catch (err) {
        say('status-error', `❌ [${err.code || 'ERR_BUILD_REVIEW_FAILED'}] ${err.message}`);
      }
    };
  }
  if (el('btnCheckProdPreflight')) {
    el('btnCheckProdPreflight').onclick = async () => {
      const pBox = el('prodPreflightStatus');
      if (!pBox) return;
      pBox.className = 'status-box status-loading';
      pBox.textContent = '⏳ vivpr.pro 실시간 DNS 및 Sidecar 운영 준비 상태 점검 중...';
      await syncSidecarRecipients();
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({ action: 'GET_EMAIL_PRODUCTION_PREFLIGHT', sidecarPort, sidecarToken });
      if (!r || !r.ok || !r.data) {
        pBox.className = 'status-box status-error';
        pBox.textContent = `❌ 운영 점검 실패 (HTTP ${r?.httpStatus || '-'}): Sidecar 연결/페어링을 먼저 확인하세요.`;
        return;
      }
      const d = r.data;
      const dns = d.dns || {};
      const rdc = d.resendDomainConfig || {};
      const qs = d.queueSummary || {};
      const todo = Array.isArray(d.minimalAuthorizationNeededForSingleLiveSend) ? d.minimalAuthorizationNeededForSingleLiveSend : [];
      currentProviderDomainStatus = d.externalDnsStatus || 'BLOCKED_EXTERNAL_DNS';
      render();
      const gateAction = d.deliverabilityGate?.action || 'BLOCK';
      const gateReasons = Array.isArray(d.deliverabilityGate?.reasons) ? d.deliverabilityGate.reasons : [];
      const consentedCount = Number(qs.consentedRecordsOnDisk || 0);
      const qReadyCount = Number(qs.counts?.PENDING || 0);
      const qBadge = el('prodQueueBadge');
      if (qBadge) {
        qBadge.textContent = (qReadyCount > 0 && consentedCount > 0 && gateAction !== 'BLOCK')
          ? `🟢 QUEUE READY — ${qReadyCount} VERIFIED OPT-IN`
          : `⏸️ QUEUE NOT READY — ${qReadyCount > 0 ? qReadyCount : 0} QUEUED / ${consentedCount} DOCUMENTED OPT-IN`;
      }
      const trackingNote = (rdc.openTracking !== null && rdc.openTracking !== undefined)
        ? ` | OpenTracking=${rdc.openTracking ? 'ON' : 'OFF'}, ClickTracking=${rdc.clickTracking ? 'ON' : 'OFF'}`
        : '';
      pBox.className = (d.externalDnsStatus === 'VERIFIED' && gateAction !== 'BLOCK') ? 'status-box status-success' : 'status-box status-blocked';
      pBox.textContent = [
        `🔍 [운영 발송 점검 — PRODUCTION UNLOCKED · 캠페인: ${qs.campaignId || getProdCampaignId()} · 큐 상태: ${(qReadyCount > 0 && gateAction !== 'BLOCK') ? 'QUEUE READY' : ((Number(qs.counts?.ACCEPTED || 0) > 0 && qReadyCount === 0) ? 'COMPLETED' : 'QUEUE NOT READY — 0 ELIGIBLE QUEUED OPT-IN RECIPIENTS')}]`,
        `• 도메인/DNS (${d.domain || 'vivpr.pro'}): ${d.externalDnsStatus || 'BLOCKED_EXTERNAL_DNS'} (Resend=${rdc.registered ? rdc.status : 'UNREGISTERED'}, SPF=${dns.spf?.pass ? 'PASS' : 'FAIL'}, DKIM=${dns.dkim?.pass ? 'PASS' : 'FAIL'}, DMARC=${dns.dmarc?.pass ? 'PASS' : 'FAIL'}${trackingNote})`,
        `• NTFS 동의 원장: ${consentedCount}건 | 활성 큐 대기: ${qReadyCount}건 | 수신거부/반송 차단 원장: ${qs.suppressedRecordsOnDisk || 0}건 (수신거부 ${qs.unsubscribedRecordsOnDisk || 0}건)`,
        `• 공개 HTTPS 수신거부 & Svix 웹훅: ${d.publicUnsubscribeHttpsStatus || 'UNKNOWN'} / ${d.webhookEndpoint || 'WORKING'}`,
        ...(gateReasons.length ? [`• 현재 큐 차단 사유: ${gateReasons.join(', ')} (수집 CSV는 동의로 간주되지 않으며, 동의 확인 체크 + 가져오기 필요)`] : ['• 모든 기술·동의 게이트 통과 — 동의된 수신자에게 발송 가능']),
        ...(todo.length ? [`• 추가 필요 조치 (${todo.length}건):`, ...todo.map(x => `  - ${x}`)] : [])
      ].join('\n');
    };
  }
  if (el('btnProdSend')) {
    el('btnProdSend').onclick = async () => {
      const pBox = el('prodPreflightStatus');
      if (!pBox) return;
      if (!recipients.length && el('recipientCsv') && el('recipientCsv').value.trim()) {
        runRecipientImport('auto-before-prod-send', null);
      }
      if (!recipients.length) {
        pBox.className = 'status-box status-blocked';
        pBox.textContent = '⚠️ [NO_RECIPIENTS_LOADED] 먼저 수신자 CSV를 입력하고 수신 동의 확인 체크 후 "가져오기 · 중복 제거"를 클릭하세요.';
        return;
      }
      const v = values();
      const subjectVal = (v.subject || '').trim();
      if (!subjectVal) {
        pBox.className = 'status-box status-blocked';
        pBox.textContent = '⚠️ [SUBJECT_REQUIRED] 이메일 제목을 입력하세요.';
        return;
      }
      pBox.className = 'status-box status-loading';
      pBox.textContent = '⏳ 동의 원장 · 원격 수신거부 · 도메인 게이트 검증 및 운영 발송 진행 중...';
      studioDebugLog('INFO', 'PROD', 'PROD_SEND_START', {
        recipientCount: recipients.length,
        vaultCount: allValidRecipients.length,
        consentChecked: Boolean((el('consentAttest') && el('consentAttest').checked) || (el('consentAttestProd') && el('consentAttestProd').checked)),
        subjectLen: subjectVal.length
      });
      const syncResult = await syncSidecarRecipients();
      if (syncResult && syncResult.synced === false && recipients.length > 0) {
        studioDebugLog('ERROR', 'PROD', 'PROD_SEND_SYNC_FAILED', { httpStatus: syncResult.httpStatus || null, error: syncResult.error || 'SYNC_FAILED' });
        pBox.className = 'status-box status-error';
        pBox.textContent = `❌ [Sidecar 수신자 동기화 실패 — 발송 차단] HTTP ${syncResult.httpStatus || '-'}: ${syncResult.error || 'SYNC_FAILED'}`;
        return;
      }
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const pre = await callBg({ action: 'GET_EMAIL_PRODUCTION_PREFLIGHT', sidecarPort, sidecarToken });
      const counts = pre?.data?.queueSummary?.counts || {};
      const eligibleCount = Number(counts.PENDING || 0);
      const consentedOnDisk = Number(pre?.data?.queueSummary?.consentedRecordsOnDisk || 0);
      const gateOkNow = Boolean(pre?.ok && pre?.data?.deliverabilityGate?.action !== 'BLOCK' && eligibleCount > 0);
      if (el('prodQueueBadge')) {
        el('prodQueueBadge').textContent = gateOkNow
          ? `🟢 QUEUE READY — ${eligibleCount} VERIFIED OPT-IN`
          : `⏸️ QUEUE NOT READY — ${eligibleCount} QUEUED / ${consentedOnDisk} DOCUMENTED OPT-IN`;
      }
      if (el('headerProdStateBadge')) {
        el('headerProdStateBadge').textContent = gateOkNow
          ? `✅ 상용발송 잠금 해제 · 발송 가능 ${eligibleCount}건`
          : `✅ 상용발송 잠금 해제 · 발송대상/자격 확인 필요 (발송 가능 ${eligibleCount}건 / 권한기록 ${consentedOnDisk}건)`;
      }
      if (!gateOkNow) {
        const curCampaignId = getProdCampaignId();
        const gateReasonsRaw = Array.isArray(pre?.data?.deliverabilityGate?.reasons)
          ? pre.data.deliverabilityGate.reasons.filter(Boolean)
          : [];
        const sentAlreadyCount = Number(counts.ACCEPTED || 0) + Number(counts.DELIVERED || 0);
        const suppressedCnt = Number(counts.SKIPPED_SUPPRESSED || 0);
        const noConsentCnt = Number(counts.SKIPPED_NO_CONSENT || 0);
        const haltedCnt = Number(counts.HALTED_RECONCILE_REQUIRED || 0);
        let effectiveReasons = [...gateReasonsRaw];
        let actionGuide = '위 "이 수신리스트에 대한 적법한 발송 권한을 확인했습니다" 체크박스를 선택했는지 확인하세요 (수집/스크래핑 목록은 제외됨).';
        if (effectiveReasons.length === 0) {
          if (eligibleCount === 0 && sentAlreadyCount > 0 && noConsentCnt === 0) {
            effectiveReasons = [`ALREADY_SENT_IN_CAMPAIGN (현재 캠페인 ID '${curCampaignId}'에서 ${sentAlreadyCount}건 기발송 완료)`];
            actionGuide = `현재 캠페인 ID('${curCampaignId}')에서 대상 전원 기발송 완료 → 위 오른쪽 [🆕 새 캠페인 ID 생성] 버튼을 클릭하거나, 모든 기록을 초기화하려면 [🧹 그랜드 리셋]을 누른 뒤 다시 [🚀 대량발송 시작]을 클릭하세요.`;
          } else if (eligibleCount === 0 && haltedCnt > 0) {
            effectiveReasons = [`HALTED_RECONCILE_REQUIRED (미확인 중단 ${haltedCnt}건 정리 필요)`];
            actionGuide = '아래 [🔍 Resend 이력 대조 (Backfill)]로 미확인 발송 건을 먼저 정리하거나 [🧹 그랜드 리셋] 후 새로 시작하세요.';
          } else if (eligibleCount === 0 && suppressedCnt > 0 && noConsentCnt === 0) {
            effectiveReasons = [`ALL_RECIPIENTS_SUPPRESSED (${suppressedCnt}건 모두 수신거부 차단 목록에 포함됨)`];
            actionGuide = '불러온 수신자가 모두 법적 수신거부(Unsubscribe) 차단 목록에 등록되어 발송할 수 없습니다.';
          } else if (recipients.length === 0) {
            effectiveReasons = ['NO_RECIPIENTS_LOADED (불러온 수신자 0명)'];
            actionGuide = '상단 수신자 목록에 CSV를 불러온 뒤 적법 발송 권한 체크박스를 선택하세요.';
          } else {
            effectiveReasons = ['RECIPIENT_AUTHORIZATION_UNKNOWN'];
          }
        }
        studioDebugLog('WARN', 'PROD', 'PROD_SEND_GATE_BLOCKED', {
          campaignId: curCampaignId,
          eligibleCount,
          consentedOnDisk,
          reasons: effectiveReasons,
          counts
        });
        pBox.className = 'status-box status-blocked';
        pBox.textContent = `🛑 [발송 차단 — 적격 발송 대기 ${eligibleCount}건 / 기존 발송권한 기록 ${consentedOnDisk}건 / 미동의·미확인 제외 ${noConsentCnt}건 / 수신거부 제외 ${suppressedCnt}건 / 기발송 ${sentAlreadyCount}건]\n• 사유: ${effectiveReasons.join(', ')}\n• 안내: ${actionGuide}`;
        return;
      }
      pBox.className = 'status-box status-loading';
      pBox.textContent = `⏳ 적격 발송 대기 ${eligibleCount}건에 대해 Resend 운영 발송 진행 중... (ACCEPTED ≠ DELIVERED)`;
      if (!livePollTimer) {
        livePollTimer = setInterval(refreshCampaignProgress, 3000);
        if (el('btnToggleLivePoll')) el('btnToggleLivePoll').textContent = '⏸️ 자동 폴링 중지';
      }
      const renderProdRunOutcome = (out, r, fallbackCounts) => {
        if (!out) return;
        if ((r && !r.ok) || out.status === 'BLOCKED' || (out.status === 'STOPPED' && out.stopReason)) {
          pBox.className = 'status-box status-blocked';
          const reasonCode = out.reason || out.stopReason || out.error || r?.error || (r?.httpStatus ? `HTTP_${r.httpStatus}` : 'EXECUTION_FAILED');
          const detailParts = [];
          if (Array.isArray(out.blockingReasons) && out.blockingReasons.length > 0) {
            detailParts.push(out.blockingReasons.join(', '));
          }
          if (out.koreanReason) detailParts.push(out.koreanReason);
          else if (out.message) detailParts.push(out.message);
          else if (out.error && out.error !== reasonCode) detailParts.push(out.error);
          else if (r?.error && r.error !== reasonCode) detailParts.push(r.error);
          const c = out.summary?.counts || fallbackCounts || {};
          const ts = out.timestamp || new Date().toISOString();
          const detailText = detailParts.length ? detailParts.join(' | ') : `HTTP ${r?.httpStatus || '-'} (${reasonCode})`;
          pBox.textContent = [
            `🛑 [운영 발송 차단 — Fail-Closed] 사유: ${reasonCode}`,
            `• 세부 사유: ${detailText}`,
            `• 시각: ${ts} | 이번 실행 발송: ${out.sentInThisRun || 0}건 | 대기(PENDING): ${c.PENDING ?? '-'}건 | 기발송(ACCEPTED): ${c.ACCEPTED ?? '-'}건 | 발송중(SENDING): ${c.SENDING ?? '-'}건`
          ].join('\n');
          return;
        }
        const c = out.summary?.counts || fallbackCounts || {};
        pBox.className = 'status-box status-success';
        pBox.textContent = [
          `✅ [운영 발송 완료 — 상태: ${out.status}]`,
          `• 이번 실행 실제 발송: ${out.sentInThisRun || 0}건 | ACCEPTED: ${c.ACCEPTED || 0}건 | FAILED: ${c.FAILED || 0}건`,
          `• 제외(미동의): ${(c.SKIPPED_NO_CONSENT || 0) + (c.BLOCKED_CONSENT_UNVERIFIED || 0)}건 | 제외(수신거부): ${c.SKIPPED_SUPPRESSED || 0}건`
        ].join('\n');
      };

      const resendSpamFlags = getUnifiedSpamOptFlags('RESEND');
      const r = await callBg({
        action: 'RUN_EMAIL_PRODUCTION_QUEUE',
        sidecarPort,
        sidecarToken,
        payload: {
          mode: 'LIVE_PRODUCTION',
          background: true,
          subject: subjectVal,
          senderDisplayName: v.senderDisplayName || '',
          senderName: v.company,
          company: v.company || '',
          brand: v.brand || '',
          replyTo: v.reply || '',
          physicalAddress: getEffectivePhysicalAddress(v),
          html: htmlFor(v),
          text: textFor(v),
          ...resendSpamFlags
        }
      });
      if (!r || !r.data) {
        studioDebugLog('ERROR', 'PROD', 'PROD_SEND_REQUEST_FAILED', { httpStatus: r?.httpStatus || null, error: r?.error || null });
        pBox.className = 'status-box status-error';
        pBox.textContent = `❌ 운영 발송 요청 실패 (HTTP ${r?.httpStatus || '-'}): Sidecar 연결을 확인하세요.`;
        return;
      }
      const out = r.data;
      if (r.ok && out.status === 'STARTED') {
        studioDebugLog('INFO', 'PROD', 'PROD_SEND_BG_STARTED', { eligibleCount, status: out.status });
        bgQueueTrackingActive = true;
        pBox.className = 'status-box status-loading';
        pBox.textContent = [
          `🚀 [백그라운드 운영 발송 진행 중 — 대기 ${eligibleCount}건]`,
          `• Sidecar에서 3회 자동 재시도·멱등성 키·550ms 페이싱으로 안전 발송 중입니다 (브라우저 타임아웃 없음).`,
          `• 아래 실시간 모니터가 자동 갱신되며, 언제든 [⏹️ 운영 큐 중지]로 중단할 수 있습니다.`
        ].join('\n');
        refreshCampaignProgress();
        return;
      }
      studioDebugLog((r.ok && out.status !== 'BLOCKED') ? 'INFO' : 'WARN', 'PROD', 'PROD_SEND_OUTCOME', {
        status: out.status || null,
        reason: out.reason || out.stopReason || null,
        sentInThisRun: out.sentInThisRun || 0
      });
      renderProdRunOutcome(out, r, counts);
    };
  }
  if (el('btnProdResume')) {
    el('btnProdResume').onclick = async () => {
      const pBox = el('prodPreflightStatus');
      const prevProg = lastCampaignProgress;
      const targetCampId = String(prevProg?.campaignId || getProdCampaignId() || 'default').trim();
      if (targetCampId && el('prodCampaignIdInput') && el('prodCampaignIdInput').value.trim() !== targetCampId) {
        el('prodCampaignIdInput').value = targetCampId;
      }
      if (prevProg && prevProg.resumableFromCheckpoint) {
        if (pBox) {
          pBox.className = 'status-box status-loading';
          pBox.textContent = `⏳ 저장된 체크포인트에서 중단된 발송 재개 중 (캠페인: ${targetCampId}, 남은 대기 ${prevProg.remainingToSubmit || 0}건 · 기발송 자동 건너뜀)...`;
        }
        if (!livePollTimer) {
          livePollTimer = setInterval(refreshCampaignProgress, 3000);
          if (el('btnToggleLivePoll')) el('btnToggleLivePoll').textContent = '⏸️ 자동 폴링 중지';
        }
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const r = await callBg({ action: 'RESUME_EMAIL_PRODUCTION_QUEUE', sidecarPort, sidecarToken, payload: {} });
        const out = r?.data || null;
        if (r?.ok && out && out.status === 'STARTED') {
          studioDebugLog('INFO', 'PROD', 'PROD_SEND_RESUMED_CHECKPOINT', { campaignId: targetCampId, remaining: prevProg.remainingToSubmit || 0 });
          bgQueueTrackingActive = true;
          if (pBox) {
            pBox.className = 'status-box status-loading';
            pBox.textContent = [
              `🚀 [중단된 발송 이어서 재개됨 — 남은 대기 ${prevProg.remainingToSubmit || 0}건]`,
              `• 기발송 접수(ACCEPTED) ${prevProg.apiAccepted || 0}건은 멱등성 키로 자동 건너뛰고 남은 미발송 건만 안전 발송합니다.`,
              `• 아래 실시간 모니터가 자동 갱신되며, 언제든 [⏹️ 운영 큐 중지]로 중단할 수 있습니다.`
            ].join('\n');
          }
          refreshCampaignProgress();
          return;
        }
        if (out && out.reason === 'NO_RESUME_CHECKPOINT' && el('btnProdSend')) {
          el('btnProdSend').click();
          return;
        }
        if (pBox) {
          pBox.className = 'status-box status-blocked';
          pBox.textContent = `🛑 [체크포인트 재개 차단] ${out?.koreanReason || out?.reason || r?.error || 'RESUME_FAILED'}`;
        }
        refreshCampaignProgress();
        return;
      }
      if (el('btnProdSend')) {
        el('btnProdSend').click();
      }
    };
  }
  if (el('btnProdStop')) {
    el('btnProdStop').onclick = async () => {
      const pBox = el('prodPreflightStatus');
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({ action: 'STOP_EMAIL_PRODUCTION_QUEUE', sidecarPort, sidecarToken, payload: {} });
      bgQueueTrackingActive = false;
      if (pBox) {
        pBox.className = r?.ok ? 'status-box status-blocked' : 'status-box status-error';
        pBox.textContent = r?.ok ? '⏹️ 운영 발송 큐가 안전하게 중지되었습니다.' : `❌ 큐 중지 요청 실패: ${r?.error || '-'}`;
      }
      refreshCampaignProgress();
    };
  }

  let livePollTimer = null;
  let progressRefreshInFlight = false;
  let userPausedLivePoll = false;
  let lastSyncDisplay = '-';
  let bgQueueTrackingActive = false;
  let lastCampaignProgress = null;
  function ensureLivePollRunning() {
    if (userPausedLivePoll || livePollTimer) return;
    livePollTimer = setInterval(refreshCampaignProgress, 3000);
    if (el('btnToggleLivePoll')) el('btnToggleLivePoll').textContent = '⏸️ 자동 폴링 중지';
  }
  function resolveTruthfulWorkerState(d) {
    if (!d) return 'IDLE';
    if (d.queueRunning) return 'SENDING';
    if (d.workerState && ['SENDING', 'FINISHED', 'STOPPED', 'INTERRUPTED', 'READY', 'IDLE'].includes(String(d.workerState))) {
      return String(d.workerState);
    }
    if (d.finishedAt) return 'FINISHED';
    if (d.stopped) return 'STOPPED';
    if (d.startedAt && !d.finishedAt && (Number(d.remainingToSubmit || 0) > 0 || Number(d.inFlight || 0) > 0)) {
      return 'INTERRUPTED';
    }
    if (Number(d.remainingToSubmit || 0) > 0) return 'READY';
    return 'IDLE';
  }
  async function refreshCampaignProgress() {
    if (progressRefreshInFlight) return;
    progressRefreshInFlight = true;
    try {
    const sumBox = el('campaignMonitorSummary');
    const syncBadge = el('monitorSyncBadge');
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    const campaignId = getProdCampaignId();
    const r = await callBg({ action: 'GET_CAMPAIGN_PROGRESS', sidecarPort, sidecarToken, campaignId });
    if (!r || !r.ok || !r.data) {
      if (syncBadge) syncBadge.textContent = `⚠️ 연결 지연 — 자동 재시도 중 (마지막: ${lastSyncDisplay})`;
      if (sumBox) sumBox.className = 'status-box status-blocked';
      return;
    }
    const d = r.data;
    lastCampaignProgress = d;
    const workerState = resolveTruthfulWorkerState(d);
    const remainingCnt = Number(d.remainingToSubmit || 0);
    const acceptedCnt = Number(d.apiAccepted || 0);
    const deliveredCnt = Number(d.delivered || 0);
    const deliveryPendingCnt = Number(d.deliveryPending || 0);
    const suppressedCnt = Number(d.suppressed || 0);
    const autoRec = d.autoReconcile || null;
    const pBox = el('prodPreflightStatus');

    if (el('btnProdResume')) {
      const showResume = !d.queueRunning && remainingCnt > 0 && (workerState === 'INTERRUPTED' || (workerState === 'STOPPED' && Boolean(d.startedAt)));
      el('btnProdResume').style.display = showResume ? '' : 'none';
      if (showResume) {
        el('btnProdResume').textContent = `▶️ 중단된 발송 이어서 재개 (잔여 ${remainingCnt}건)`;
      }
    }

    if (d.queueRunning) {
      bgQueueTrackingActive = true;
      userPausedLivePoll = false;
      ensureLivePollRunning();
      if (pBox) {
        pBox.className = 'status-box status-loading';
        const autoResumedLine = (d.lastAutoResumeStatus && d.lastAutoResumeStatus.resumed && d.lastAutoResumeStatus.trigger === 'AUTO_RESUME_ON_START')
          ? [`• 🔄 Sidecar 재시작 후 자동 이어서 발송 재개됨 (현재 PID ${d.sidecarPid || '-'})`]
          : [];
        pBox.textContent = [
          `🚀 [백그라운드 운영 발송 진행 중 — 남은 대기 ${remainingCnt}건 / API 접수 ${acceptedCnt}건 / 전달 확인 ${deliveredCnt}건]`,
          ...autoResumedLine,
          `• Sidecar(PID ${d.sidecarPid || '-'})에서 3회 자동 재시도·멱등성 키·550ms 페이싱으로 안전 발송 중입니다 (브라우저 타임아웃 없음).`,
          `• 아래 실시간 모니터가 자동 갱신되며, 언제든 [⏹️ 운영 큐 중지]로 중단할 수 있습니다.`
        ].join('\n');
      }
    } else {
      // [RC53] Even after sending finishes, keep auto-polling alive while delivery confirmations / auto-backfill are still progressing!
      if ((deliveryPendingCnt > 0 && acceptedCnt > 0) || (autoRec && autoRec.running)) {
        ensureLivePollRunning();
      }
    }
    if (!d.queueRunning && bgQueueTrackingActive && d.lastRunResult) {
      bgQueueTrackingActive = false;
      const out = d.lastRunResult;
      if (pBox) {
        if (out.ok === false || out.status === 'BLOCKED' || (out.status === 'STOPPED' && out.stopReason)) {
          pBox.className = 'status-box status-blocked';
          const reasonCode = out.reason || out.stopReason || out.error || 'EXECUTION_STOPPED';
          const detailParts = [];
          if (Array.isArray(out.blockingReasons) && out.blockingReasons.length > 0) detailParts.push(out.blockingReasons.join(', '));
          if (out.koreanReason) detailParts.push(out.koreanReason);
          else if (out.message) detailParts.push(out.message);
          const c = out.summary?.counts || {};
          const ts = out.timestamp || new Date().toISOString();
          pBox.textContent = [
            `🛑 [운영 발송 차단 — Fail-Closed] 사유: ${reasonCode}`,
            `• 세부 사유: ${detailParts.join(' | ') || reasonCode}`,
            `• 시각: ${ts} | 이번 실행 발송: ${out.sentInThisRun || 0}건 | 대기(PENDING): ${c.PENDING ?? '-'}건 | 기발송(ACCEPTED): ${c.ACCEPTED ?? '-'}건 | 발송중(SENDING): ${c.SENDING ?? '-'}건`
          ].join('\n');
        } else {
          const c = out.summary?.counts || {};
          pBox.className = 'status-box status-success';
          pBox.textContent = [
            `✅ [운영 발송 완료 — 상태: ${out.status}]`,
            `• 이번 실행 실제 발송: ${out.sentInThisRun || 0}건 | ACCEPTED: ${c.ACCEPTED || 0}건 | FAILED: ${c.FAILED || 0}건`,
            `• 제외(미동의): ${(c.SKIPPED_NO_CONSENT || 0) + (c.BLOCKED_CONSENT_UNVERIFIED || 0)}건 | 제외(수신거부): ${c.SKIPPED_SUPPRESSED || 0}건`
          ].join('\n');
        }
      }
    } else if (workerState === 'INTERRUPTED') {
      bgQueueTrackingActive = false;
      if (pBox) {
        pBox.className = 'status-box status-blocked';
        const lastAliveNote = d.lastHeartbeatAt ? ` (마지막 활동: ${String(d.lastHeartbeatAt).replace('T', ' ').slice(0, 19)}Z)` : '';
        pBox.textContent = [
          `⚠️ [발송 워커 중단 감지 (INTERRUPTED) — 현재 백그라운드 발송이 실행 중이 아닙니다]`,
          `• 캠페인 '${d.campaignId}': 기발송 접수(ACCEPTED) ${acceptedCnt}건 / 남은 미발송(PENDING) ${remainingCnt}건 / 제외 ${suppressedCnt}건${lastAliveNote}`,
          `• 원인: 이전 Sidecar 프로세스가 업데이트·재시작·종료되어 워커가 중단되었습니다 (현재 Sidecar PID: ${d.sidecarPid || '-'}).`,
          `• 안전한 이어서 발송: 위 [▶️ 중단된 발송 이어서 재개 (잔여 ${remainingCnt}건)] 또는 [🚀 대량발송 시작]을 클릭하면 이미 발송된 ${acceptedCnt}건은 멱등성 키로 자동 건너뛰고 남은 ${remainingCnt}건만 이어서 발송합니다.`
        ].join('\n');
      }
    } else if (bgQueueTrackingActive) {
      bgQueueTrackingActive = false;
      if (pBox && workerState === 'FINISHED') {
        pBox.className = 'status-box status-success';
        pBox.textContent = `✅ [운영 발송 완료] 캠페인 '${d.campaignId}' — API 접수 ${acceptedCnt}건 / 전달 확인 ${deliveredCnt}건 / 남은 대기 0건`;
      }
    }
    // Keep top queue badges synchronized with live queue completion state (prevent stale QUEUE READY badge)
    if (el('prodQueueBadge')) {
      if (d.queueRunning) {
        el('prodQueueBadge').textContent = `🚀 SENDING — 남은 대기 ${remainingCnt}건 / 접수 ${acceptedCnt}건`;
      } else if (workerState === 'INTERRUPTED') {
        el('prodQueueBadge').textContent = `⚠️ INTERRUPTED — 잔여 ${remainingCnt}건 (이어서 재개 필요)`;
      } else if (remainingCnt === 0 && acceptedCnt > 0) {
        el('prodQueueBadge').textContent = `✅ COMPLETED — ${acceptedCnt} SENT (잔여 0건)`;
      } else if (remainingCnt > 0) {
        el('prodQueueBadge').textContent = `🟢 QUEUE READY — ${remainingCnt} VERIFIED OPT-IN`;
      }
    }
    if (el('headerProdStateBadge') && !d.queueRunning && remainingCnt === 0 && acceptedCnt > 0) {
      el('headerProdStateBadge').textContent = `✅ 상용발송 완료 · 접수 ${acceptedCnt}건 / 전달 ${deliveredCnt}건`;
    } else if (el('headerProdStateBadge') && workerState === 'INTERRUPTED') {
      el('headerProdStateBadge').textContent = `⚠️ 발송 중단 감지 · 접수 ${acceptedCnt}건 / 잔여 ${remainingCnt}건 (재개 필요)`;
    }
    lastSyncDisplay = d.lastSyncAt || d.updatedAt || new Date().toISOString();
    if (syncBadge) syncBadge.textContent = `동기화: ${d.syncStatus || 'OK'} (${lastSyncDisplay.slice(11, 19)}Z)`;
    if (el('progAcceptedBar')) el('progAcceptedBar').value = Math.min(100, Math.max(0, Number(d.acceptedPct || 0)));
    if (el('progAcceptedText')) el('progAcceptedText').textContent = `${acceptedCnt} / ${d.target || 0} (${d.acceptedPct || 0}%)`;
    if (el('progDeliveredBar')) el('progDeliveredBar').value = Math.min(100, Math.max(0, Number(d.deliveredPct || 0)));
    if (el('progDeliveredText')) el('progDeliveredText').textContent = `${deliveredCnt} / ${d.target || 0} (${d.deliveredPct || 0}%)`;
    if (sumBox) {
      const errKeys = Object.entries(d.errorsSummary || {}).map(([k, v]) => `${k}: ${v}건`).join(', ');
      const supNote = d.providerSuppressed > 0 ? `, Resend차단=${d.providerSuppressed}` : '';
      const globalUnsubNote = (typeof d.remoteUnsubscribedTotal === 'number' && d.remoteUnsubscribedTotal > (d.unsubscribed || 0))
        ? ` / 전체누적 ${d.remoteUnsubscribedTotal}`
        : '';
      const stateLabelMap = {
        SENDING: `🚀 SENDING (실시간 발송 중 · PID ${d.sidecarPid || '-'})`,
        FINISHED: '✅ FINISHED (발송 완료)',
        STOPPED: '⏹️ STOPPED/PAUSED (중지됨)',
        INTERRUPTED: `⚠️ INTERRUPTED (워커 중단됨 · 미발송 ${remainingCnt}건 — 이어서 재개 필요)`,
        READY: `🟢 READY (발송 대기 ${remainingCnt}건)`,
        IDLE: 'IDLE'
      };
      const statusLabel = stateLabelMap[workerState] || workerState;
      sumBox.className = (workerState === 'INTERRUPTED')
        ? 'status-box status-error'
        : ((d.failed > 0 || d.bounced > 0 || d.complained > 0 || d.unsubscribed > 0) ? 'status-box status-blocked' : 'status-box status-success');
      sumBox.textContent = [
        `📌 캠페인: ${d.campaignId} | 배치: ${d.batchId} | 상태: ${statusLabel}`,
        `• 대상(Target): ${d.target} | 미제출(Remaining): ${remainingCnt} | 발송중(In-Flight): ${d.inFlight}`,
        `• API 접수(ACCEPTED): ${acceptedCnt} | 전달 대기(Pending): ${d.deliveryPending} | 전달 확인(DELIVERED): ${deliveredCnt}`,
        `• 오픈(Unique): ${d.openedUnique} | 클릭(Unique): ${d.clickedUnique} | 반송(Bounce): ${d.bounced} (Hard=${d.bouncedHard}, Soft=${d.bouncedSoft}) | 스팸신고: ${d.complained}`,
        `• 실패(FAILED): ${d.failed} | 제외/차단: ${suppressedCnt} (수신거부 Unsub=${d.unsubscribed}${globalUnsubNote}${supNote})`,
        ...(autoRec && (autoRec.running || (deliveryPendingCnt > 0 && (autoRec.totalChecked > 0 || autoRec.rateLimited)))
          ? [autoRec.rateLimited
            ? `• ⏳ Resend API 속도 제한 잠시 대기 후 자동 이력 대조 재개 예정 (누적 조회 ${autoRec.totalChecked || 0}건 / 갱신 ${autoRec.totalUpdated || 0}건)`
            : `• 🔄 자동 Resend 이력 대조 ${autoRec.running ? '진행 중' : '백그라운드 대기 중'} (누적 조회 ${autoRec.totalChecked || 0}건 / 신규 갱신 ${autoRec.totalUpdated || 0}건 · 잔여 대기 ${deliveryPendingCnt}건${autoRec.deferredCooldownCount > 0 ? ` · 재확인 대기 ${autoRec.deferredCooldownCount}건` : ''})`]
          : []),
        ...(workerState === 'INTERRUPTED' ? [`• 💡 조치: [▶️ 중단된 발송 이어서 재개] 또는 [🚀 대량발송 시작]을 누르면 기발송 ${acceptedCnt}건은 자동 건너뛰고 남은 ${remainingCnt}건만 이어서 발송합니다.`] : []),
        ...(errKeys ? [`• 실패 사유: ${errKeys}`] : [])
      ].join('\n');
    }
    } catch (err) {
      studioDebugLog('WARN', 'MONITOR', 'PROGRESS_REFRESH_ERROR', { error: err?.message || String(err) });
    } finally {
      progressRefreshInFlight = false;
    }
  }
  if (el('btnRefreshCampaignProgress')) el('btnRefreshCampaignProgress').onclick = refreshCampaignProgress;
  if (el('btnReconcileResendHistory')) {
    el('btnReconcileResendHistory').onclick = async () => {
      const sumBox = el('campaignMonitorSummary');
      const campaignId = getProdCampaignId();
      userPausedLivePoll = false;
      ensureLivePollRunning();
      if (sumBox) { sumBox.className = 'status-box status-loading'; sumBox.textContent = '⏳ Resend API 이력 대조 중 (최대 200건 즉시 대조 · 잔여 건은 백그라운드 자동 지속)...'; }
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const rec = await callBg({ action: 'RECONCILE_CAMPAIGN_RESEND', sidecarPort, sidecarToken, payload: { campaignId, limit: 200 } });
      await refreshCampaignProgress();
      if (sumBox && rec?.ok && rec?.data) {
        const rd = rec.data;
        const autoNote = (rd.remainingEligible || 0) > 0 ? ' (잔여 건은 백그라운드에서 계속 자동 대조됩니다)' : '';
        sumBox.textContent += `\n• 🔎 이력 대조 완료: 조회 ${rd.checked || 0}건 / 신규 갱신 ${rd.updated || 0}건 / 남은 미확정 대기 ${rd.remainingPending || 0}건${autoNote}`;
      }
    };
  }
  if (el('btnToggleLivePoll')) {
    el('btnToggleLivePoll').onclick = () => {
      if (livePollTimer) {
        clearInterval(livePollTimer);
        livePollTimer = null;
        userPausedLivePoll = true;
        el('btnToggleLivePoll').textContent = '⏱️ 자동 폴링 켜기 (3초)';
      } else {
        userPausedLivePoll = false;
        refreshCampaignProgress();
        livePollTimer = setInterval(refreshCampaignProgress, 3000);
        el('btnToggleLivePoll').textContent = '⏸️ 자동 폴링 중지';
      }
    };
  }
  if (el('btnPreviewSecondWave')) {
    el('btnPreviewSecondWave').onclick = async () => {
      const box = el('secondWaveStatus');
      const cutoffHours = Number(el('secondWaveCutoffHours')?.value ?? 24);
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const campaignId = getProdCampaignId();
      const [segR, prevR] = await Promise.all([
        callBg({ action: 'GET_CAMPAIGN_SEGMENTS', sidecarPort, sidecarToken, campaignId, cutoffHours }),
        callBg({ action: 'PREVIEW_SECOND_WAVE', sidecarPort, sidecarToken, payload: { parentCampaignId: campaignId, cutoffHours } })
      ]);
      if (!prevR?.ok || !prevR.data) {
        if (box) { box.className = 'status-box status-error'; box.textContent = `❌ 2차 발송 미리보기 실패: ${prevR?.error || '-'}`; }
        return;
      }
      const p = prevR.data;
      const s = segR?.data || {};
      if (box) {
        box.className = p.eligibleCount > 0 ? 'status-box status-success' : 'status-box status-blocked';
        box.textContent = [
          `🔍 [세그먼트 및 2차 발송 미리보기 — 기준: ${p.cutoffHours}시간 경과]`,
          `• 확인된 오픈(Opened): ${s.openedCount || 0}명 | 미오픈 적격 후보(Not Confirmed Opened): ${p.eligibleCount}명`,
          `• 전달 미확인/대기: ${s.acceptedPendingDeliveryCount || 0}명 | 제외(반송·신고·수신거부·기발송): ${p.excludedCount}명`,
          `• 대상 웨이브 ID: ${p.waveCampaignId} | 주의: ${p.caveat}`
        ].join('\n');
      }
    };
  }
  if (el('btnStartSecondWave')) {
    el('btnStartSecondWave').onclick = async () => {
      const box = el('secondWaveStatus');
      const cutoffHours = Number(el('secondWaveCutoffHours')?.value ?? 24);
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const campaignId = getProdCampaignId();
      const prevR = await callBg({ action: 'PREVIEW_SECOND_WAVE', sidecarPort, sidecarToken, payload: { parentCampaignId: campaignId, cutoffHours } });
      const p = prevR?.data;
      if (!prevR?.ok || !p || p.eligibleCount <= 0) {
        if (box) { box.className = 'status-box status-blocked'; box.textContent = `🛑 2차 발송 불가: 적격 미오픈 수신자가 0명입니다 (반송/수신거부/전달미확인 제외됨).`; }
        return;
      }
      const v = values();
      const subject = (v.subject || '').trim();
      if (!subject) {
        if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ 2차 발송 제목을 먼저 입력하세요.'; }
        return;
      }
      if (typeof window.confirm === 'function') {
        if (!window.confirm(`미오픈 적격 수신자 ${p.eligibleCount}명에게 2차 발송(${p.waveCampaignId})을 시작할까요?\n(반송·스팸신고·수신거부 대상은 이미 제외되었습니다.)`)) return;
      }
      const resendSpamFlags = getUnifiedSpamOptFlags('RESEND');
      const r = await callBg({
        action: 'START_SECOND_WAVE',
        sidecarPort,
        sidecarToken,
        payload: {
          parentCampaignId: campaignId,
          waveCampaignId: p.waveCampaignId,
          cutoffHours,
          subject,
          senderDisplayName: v.senderDisplayName || '',
          senderName: v.company,
          company: v.company || '',
          brand: v.brand || '',
          replyTo: v.reply || '',
          physicalAddress: getEffectivePhysicalAddress(v),
          html: htmlFor(v),
          text: textFor(v),
          ...resendSpamFlags,
          messageKind: messageKind(),
          ownerConfirmed: true
        }
      });
      if (box) {
        box.className = r?.ok ? 'status-box status-success' : 'status-box status-error';
        box.textContent = r?.ok
          ? `✅ 2차 발송 완료 (${r.data.waveCampaignId}): 이번 발송 ${r.data.sentInThisRun || 0}건`
          : `❌ 2차 발송 차단/실패: ${r?.data?.reason || r?.error || '-'}`;
      }
      refreshCampaignProgress();
    };
  }
  if (el('btnRefreshMasterList')) {
    el('btnRefreshMasterList').onclick = async () => {
      const box = el('masterListStatus');
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({ action: 'GET_MASTER_LIST_SUMMARY', sidecarPort, sidecarToken });
      if (!r?.ok || !r.data) {
        if (box) { box.className = 'status-box status-error'; box.textContent = `❌ 마스터 목록 조회 실패: ${r?.error || '-'}`; }
        return;
      }
      const m = r.data;
      if (box) {
        box.className = 'status-box status-success';
        box.textContent = `👥 마스터 수신자 목록: 전체 ${m.total}명 | 발송 가능 ${m.activeEligible}명 | 수신거부/반송 제외 ${m.suppressedCount}명 | 전달 확인 ${m.deliveredCount}명 | 오픈 확인 ${m.openedCount}명 (${m.updatedAt || ''})`;
      }
    };
  }
  if (el('btnExportMasterListCsv')) {
    el('btnExportMasterListCsv').onclick = async () => {
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({ action: 'EXPORT_MASTER_LIST_CSV', sidecarPort, sidecarToken });
      if (r?.ok && r.data?.csvText) {
        download('xpider_master_recipient_list.csv', 'text/csv;charset=utf-8', '\uFEFF' + r.data.csvText);
      }
    };
  }
  setTimeout(() => { try { refreshCampaignProgress(); } catch (_) {} }, 120);
  if (el('btnDryRun')) {
    el('btnDryRun').onclick = async () => {
      try {
        const RM = getActiveRM();
        if (!recipients.length && el('recipientCsv') && el('recipientCsv').value.trim()) {
          runRecipientImport('auto-before-dryrun', null);
        }
        if (!recipients.length) return say('status-blocked', '⚠️ [NO_RECIPIENTS_LOADED] 먼저 수신자 CSV를 입력하고 "가져오기 · 중복 제거"를 클릭하세요.');
        if (!queue) queue = RM.createQueue(buildReview().entries);
        say('status-loading', '⏳ 드라이런 진행 중 (발송 없음)...');
        const sum = await RM.runQueue(queue, async () => ({ ok: true, dryRun: true }), { delayMs: 0 });
        persist();
        renderAbDashboard(RM);
        say('status-success', `✅ 드라이런 완료 (실제 발송 0건)\n${JSON.stringify(sum)}`);
      } catch (err) {
        say('status-error', `❌ [${err.code || 'ERR_DRY_RUN_FAILED'}] ${err.message}`);
      }
    };
  }
  if (el('btnQueueStop')) {
    el('btnQueueStop').onclick = () => {
      try {
        const RM = getActiveRM();
        if (queue) { RM.stopQueue(queue); persist(); say('status-blocked', '⏸️ 중지됨. "이어서"로 재개하세요.'); }
        else say('status-blocked', '⚠️ 중지할 실행 중인 큐가 없습니다.');
      } catch (err) { say('status-error', `❌ ${err.message}`); }
    };
  }
  if (el('btnQueueResume')) {
    el('btnQueueResume').onclick = () => {
      try {
        const RM = getActiveRM();
        if (queue) { RM.resumeNormalize(queue); el('btnDryRun').click(); }
        else say('status-blocked', '⚠️ 재개할 큐가 없습니다.');
      } catch (err) { say('status-error', `❌ ${err.message}`); }
    };
  }
  if (el('btnQueueCsv')) {
    el('btnQueueCsv').onclick = () => {
      try {
        const RM = getActiveRM();
        if (!queue) return say('status-blocked', '⚠️ 저장할 결과가 없습니다. 먼저 드라이런을 실행하세요.');
        const blob = new Blob(['\uFEFF' + RM.queueToCsv(queue)], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'xpider_recipient_status.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      } catch (err) { say('status-error', `❌ ${err.message}`); }
    };
  }
  // ===== XPIDER V7.1 Provider Selector (Resend | Gmail API OAuth PKCE) & Safe Delivery Engine UI =====
  let gmailAccountsCache = [];
  const selectedGmailAccountIds = new Set();
  let lastSelectedProvider = 'RESEND';
  let operatorConfirmedProviderSwitch = false;

  function syncProviderPanelVisibility(fromUserChange = false) {
    const sel = el('emailProviderSelect');
    const prov = sel ? sel.value : 'RESEND';
    if (fromUserChange && prov !== lastSelectedProvider) {
      const msg = prov === 'GMAIL'
        ? '발송 공급자를 Resend에서 Gmail API로 전환하시겠습니까?\n(자동 폴백 없이 별도 큐·롤링 한도·하향 전용 스로틀로 운영됩니다.)'
        : '발송 공급자를 Gmail API에서 Resend로 전환하시겠습니까?\n(Gmail 큐는 자동 전환되지 않으며 별도 관리됩니다.)';
      const ok = typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(msg) : true;
      if (!ok) {
        if (sel) sel.value = lastSelectedProvider;
        return;
      }
      operatorConfirmedProviderSwitch = true;
      if (el('gmailProviderSwitchConfirm')) el('gmailProviderSwitchConfirm').checked = true;
      studioDebugLog('INFO', 'PROVIDER', 'EXPLICIT_SWITCH_CONFIRMED', { from: lastSelectedProvider, to: prov });
    }
    lastSelectedProvider = prov;
    if (el('resendProviderPanel')) el('resendProviderPanel').style.display = prov === 'GMAIL' ? 'none' : '';
    if (el('gmailProviderPanel')) el('gmailProviderPanel').style.display = prov === 'GMAIL' ? '' : 'none';
    if (prov === 'GMAIL') {
      refreshGmailStatus();
      if (typeof syncGmailDispatchModeUI === 'function') syncGmailDispatchModeUI();
      // RC21: Automatically switch live preview to Gmail auto-converted text-based campaign editor!
      if (typeof setPreviewMode === 'function') setPreviewMode('GMAIL_TEXT');
    } else {
      if (typeof setPreviewMode === 'function') setPreviewMode('HTML');
    }
    if (fromUserChange && typeof xpiderRefreshAntiSpamChecklist === 'function') xpiderRefreshAntiSpamChecklist();
  }
  if (el('emailProviderSelect')) {
    el('emailProviderSelect').addEventListener('change', () => syncProviderPanelVisibility(true));
  }

  function renderGmailTrueDashboard(dash) {
    const box = el('gmailTrueDashboard');
    const badge = el('gmailDashboardStateBadge');
    if (!box || !dash) return;
    const m = dash.metrics || {};
    const th = dash.throttle || {};
    const plan = dash.schedulePlan || null;
    if (badge) badge.textContent = dash.state || 'IDLE';
    const isWarn = dash.state === 'PAUSED_ENFORCEMENT' || dash.state === 'HALTED_RECONCILE_REQUIRED' || dash.state === 'SCHEDULED_WAIT';
    box.className = isWarn ? 'status-box status-blocked' : (m.gmailApiAccepted > 0 ? 'status-box status-success' : 'status-box status-idle');
    const lines = [
      `📊 상태: ${dash.state || 'IDLE'} | 모드: ${dash.sendingMode || '-'} | 스케줄: ${dash.scheduleMode || 'DISTRIBUTED_MULTI_DAY'}`,
      `• 예정(scheduled): ${m.scheduled || 0} | 시도(attempted): ${m.attempted || 0} | API접수(GMAIL_API_ACCEPTED): ${m.gmailApiAccepted || 0} | 잔여(remaining): ${m.remaining || 0}`,
      `• 전달확인(DELIVERY_UNKNOWN): 미제공(Gmail API 미지원) | 기본받은편지함(PRIMARY_UNKNOWN): 미검증(추론 금지) | 반송(bounced): ${m.bounced || 0} (교차 과거반송 ${m.historicalCrossProviderBounced || 0}) | 수신거부/차단(suppressed): ${m.suppressed || 0} (전역 ${m.globalCrossProviderSuppressed || 0}) | 미확정(unknown): ${m.unknown || 0}`,
      `• 지표 구분: GMAIL_API_ACCEPTED ≠ 전달/수신함/Primary · 소유자 관측(OWNER_OBSERVED_INBOX_PROMOTIONS / SPAM)은 타 수신자 보장이 아님`,
      `• 하향 전용 스로틀(downwardOnly=${th.downwardOnly !== false ? 'true' : 'false'}): 단계=${th.levelName || 'NORMAL'} (속도배율 ${th.rateMultiplier ?? 1}x · 권장지연 ${th.recommendedMinDelayMs ?? 1500}ms${th.lastReason ? ' · 사유: ' + th.lastReason : ''})`,
      `• 다음 허용 실행 시각(nextPermittedExecutionAt): ${dash.nextPermittedExecutionAt || (dash.state === 'PAUSED_ENFORCEMENT' ? '없음 (정책/인증 중단 — 수동 조치 필요)' : '-')}`
    ];
    if (dash.waitReason) lines.push(`• ⏳ 예약 대기 사유(SCHEDULED_WAIT): ${dash.waitReason}`);
    if (dash.enforcementStopReason) lines.push(`• 🛑 정책/인증 강제 중지(PAUSED_ENFORCEMENT): ${dash.enforcementStopReason}`);
    if (plan && Array.isArray(plan.daySchedule) && plan.daySchedule.length > 0) {
      const daySummary = plan.daySchedule.slice(0, 7).map(d => `Day${d.dayIndex}:${d.plannedTotal}건`).join(' → ');
      lines.push(`• 🗓️ 다일 분산 계획 (예상 ${plan.estimatedDays}일${plan.requiresMultiDay ? ' · 다일 분산' : ''}): ${daySummary}${plan.daySchedule.length > 7 ? ' ...' : ''}`);
    }
    lines.push(`• ⚠️ 고지: ${dash.honestDeliveryDisclaimer || 'GMAIL_API_ACCEPTED != DELIVERED / INBOX / OPENED'}`);
    box.textContent = lines.join('\n');
  }

  function renderGmailDeliverabilityHygiene(report) {
    const box = el('gmailDeliverabilityHygieneBox');
    if (!box || !report) return;
    box.className = !report.ok ? 'status-box status-error' : (report.warnings && report.warnings.length ? 'status-box status-blocked' : 'status-box status-success');
    const lines = [
      `🛡️ 발신 위생 점검 결과: ${report.status || '-'} (차단 ${report.blockers?.length || 0}건 · 주의 ${report.warnings?.length || 0}건 · 교차차단 ${report.mergedSuppressedCount || 0}건)`,
      `• RFC 8058 원클릭 수신거부: ${report.unsubscribeCheck?.rfc8058OneClick ? '✅ 활성 (' + report.unsubscribeCheck.host + ')' : '❌ 미구성'} | 물리적 주소: ${report.physicalAddressPresent ? '✅ 기재됨' : '⚠️ 미기재'} | Reply-To: ${report.replyToCheck?.configured ? (report.replyToCheck.valid ? (report.replyToCheck.aligned ? '✅ 정렬됨' : '⚠️ 도메인 불일치') : '❌ 잘못된 형식/인젝션') : '미사용'}`
    ];
    for (const dc of (report.domainChecks || [])) {
      lines.push(`• 도메인 [${dc.domain} / ${dc.domainType}]: SPF=${dc.spf?.status || '-'} | DKIM=${dc.dkim?.status || '-'} | DMARC=${dc.dmarc?.status || '-'}`);
    }
    for (const b of (report.blockers || [])) lines.push(`  ❌ [차단] ${b.code}: ${b.message}`);
    for (const w of (report.warnings || [])) lines.push(`  ⚠️ [주의] ${w.code}: ${w.message}`);
    lines.push(`• 고지: ${report.honestDisclosure || ''}`);
    box.textContent = lines.join('\n');
  }

  function renderGmailAccountsList(accounts) {
    const container = el('gmailAccountsList');
    const selTest = el('gmailSelfTestAccountSelect');
    if (!container) return;
    container.textContent = '';
    if (selTest) {
      const prevVal = selTest.value;
      selTest.textContent = '';
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = accounts.length ? '연결된 Gmail 계정 선택' : '연결된 계정 없음';
      selTest.appendChild(defOpt);
      for (const a of accounts) {
        if (!a.connected) continue;
        const opt = document.createElement('option');
        opt.value = a.id;
        opt.textContent = `${a.maskedEmail} (${a.sent24h}/${a.cap24h} · ${a.status})`;
        selTest.appendChild(opt);
      }
      if (prevVal) selTest.value = prevVal;
    }

    if (!Array.isArray(accounts) || accounts.length === 0) {
      container.className = 'status-box status-idle';
      container.textContent = '연결된 Gmail 계정이 없습니다. 위 [🔗 Gmail 계정 연결 (OAuth PKCE)]로 소유자 승인 계정을 연결하세요.';
      return;
    }
    container.className = 'status-box status-success';
    for (const a of accounts) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:6px 4px;border-bottom:1px solid #e2e8f0;font-size:12px;';

      const left = document.createElement('label');
      left.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = selectedGmailAccountIds.has(a.id);
      cb.disabled = !a.connected || a.disabled || a.providerBlocked;
      cb.onchange = () => {
        if (cb.checked) selectedGmailAccountIds.add(a.id);
        else selectedGmailAccountIds.delete(a.id);
      };
      const infoSpan = document.createElement('span');
      const statusTag = a.status === 'CONNECTED' ? '✅ CONNECTED' : `⚠️ ${a.status}`;
      infoSpan.textContent = `${a.maskedEmail} [${a.type === 'workspace_paid' ? 'Workspace' : 'Personal'}] · ${statusTag} · 1분 ${a.sent1m || 0}/${a.capPerMinute || 2} · 1시간 ${a.sent1h || 0}/${a.capPerHour || 15} · 24h ${a.sent24h}/${a.cap24h} (도메인 ${a.domainSent24h}/${a.domainCap24h})`;
      left.appendChild(cb);
      left.appendChild(infoSpan);

      const right = document.createElement('div');
      right.style.cssText = 'display:flex;align-items:center;gap:4px;flex-wrap:wrap;';
      const cap1mInput = document.createElement('input');
      cap1mInput.type = 'number';
      cap1mInput.min = '1';
      cap1mInput.max = a.type === 'workspace_paid' ? '10' : '5';
      cap1mInput.value = String(a.capPerMinute || 2);
      cap1mInput.style.cssText = 'width:46px;padding:2px 4px;font-size:11px;';
      cap1mInput.title = '분당 상한 (1분)';

      const cap1hInput = document.createElement('input');
      cap1hInput.type = 'number';
      cap1hInput.min = '1';
      cap1hInput.max = a.type === 'workspace_paid' ? '150' : '60';
      cap1hInput.value = String(a.capPerHour || 15);
      cap1hInput.style.cssText = 'width:52px;padding:2px 4px;font-size:11px;';
      cap1hInput.title = '시간당 상한 (1시간)';

      const capInput = document.createElement('input');
      capInput.type = 'number';
      capInput.min = '1';
      capInput.max = String((a.publishedCeiling24h || 500) - 1);
      capInput.value = String(a.cap24h || 50);
      capInput.style.cssText = 'width:62px;padding:2px 4px;font-size:11px;';
      capInput.title = `일일 보수적 상한 (공식 한도 ${a.publishedCeiling24h} 미만)`;

      const btnSaveCap = document.createElement('button');
      btnSaveCap.type = 'button';
      btnSaveCap.textContent = '분/시/일 저장';
      btnSaveCap.onclick = async () => {
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const r = await callBg({
          action: 'UPDATE_GMAIL_ACCOUNT',
          sidecarPort,
          sidecarToken,
          payload: {
            accountId: a.id,
            cap24h: Number(capInput.value),
            capPerHour: Number(cap1hInput.value),
            capPerMinute: Number(cap1mInput.value)
          }
        });
        if (!r?.ok && el('gmailOAuthStatus')) {
          el('gmailOAuthStatus').className = 'status-box status-error';
          el('gmailOAuthStatus').textContent = `❌ 상한 저장 실패: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`;
        }
        refreshGmailStatus();
      };

      const btnDisc = document.createElement('button');
      btnDisc.type = 'button';
      btnDisc.textContent = '연결 해제';
      btnDisc.onclick = async () => {
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        selectedGmailAccountIds.delete(a.id);
        await callBg({ action: 'DISCONNECT_GMAIL_ACCOUNT', sidecarPort, sidecarToken, payload: { accountId: a.id } });
        refreshGmailStatus();
      };

      right.appendChild(cap1mInput);
      right.appendChild(cap1hInput);
      right.appendChild(capInput);
      right.appendChild(btnSaveCap);
      right.appendChild(btnDisc);
      row.appendChild(left);
      row.appendChild(right);
      container.appendChild(row);
    }
  }

  async function refreshGmailStatus() {
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    const r = await callBg({ action: 'GET_GMAIL_STATUS', sidecarPort, sidecarToken });
    const badge = el('gmailProviderStatusBadge');
    const oauthBox = el('gmailOAuthStatus');
    const hygBox = el('gmailHygieneBanner');
    const qBox = el('gmailQueueStatus');
    if (!r || !r.ok || !r.data) {
      if (badge) badge.textContent = 'Sidecar 미연결';
      if (oauthBox) { oauthBox.className = 'status-box status-error'; oauthBox.textContent = `❌ Gmail 상태 조회 실패: ${r?.error || 'SIDECAR_OFFLINE'}`; }
      return;
    }
    const d = r.data;
    gmailAccountsCache = Array.isArray(d.accounts) ? d.accounts : [];
    const connectedCount = gmailAccountsCache.filter(a => a.connected && !a.disabled && !a.providerBlocked).length;
    if (badge) {
      badge.textContent = connectedCount > 0 ? `✅ Gmail 연결 ${connectedCount}개` : (d.oauthClient?.configured ? 'OAuth Client 등록됨 · 계정 연결 필요' : 'OAuth Client 미등록');
    }
    if (oauthBox) {
      oauthBox.className = d.oauthClient?.configured ? 'status-box status-success' : 'status-box status-blocked';
      oauthBox.textContent = d.oauthClient?.configured
        ? `🔐 Google OAuth Client 등록됨 (${d.oauthClient.clientIdPreview}) · 연결 계정 ${connectedCount}/${gmailAccountsCache.length}개 · 최소 권한: gmail.send (DPAPI 암호화 저장)`
        : '⚠️ Google Cloud OAuth 2.0 Desktop Client ID를 먼저 등록하세요 (브라우저 저장소 미저장 · 로컬 DPAPI 저장).';
    }
    if (hygBox && d.hygiene) {
      const h = d.hygiene;
      hygBox.className = h.elevatedBounceWarning ? 'status-box status-blocked' : 'status-box status-success';
      hygBox.textContent = [
        `🛡️ [교차 공급자 차단 원장] 통합 차단 해시 ${h.mergedHashSuppressedCount || 0}건 (로컬 아웃박스 ${h.outboxSuppressedCount || 0}건 · 과거 반송 ${h.historicalBounced || 0}건 · 반송률 ${h.historicalBounceRatePct || 0}%)`,
        `• ${h.hygieneGuidance || ''}`
      ].join('\n');
    }
    renderGmailAccountsList(gmailAccountsCache);
    if (d.domainConfig && typeof renderGmailDomainConfig === 'function') {
      renderGmailDomainConfig(d.domainConfig);
    }
    if (d.dashboard) {
      renderGmailTrueDashboard(d.dashboard);
      if (d.dashboard.deliverabilityHygiene) renderGmailDeliverabilityHygiene(d.dashboard.deliverabilityHygiene);
    }
    if (qBox && d.queueSummary) {
      const qs = d.queueSummary;
      const c = qs.counts || {};
      if ((c.total || 0) > 0) {
        qBox.className = qs.stopReason ? 'status-box status-blocked' : (c.GMAIL_API_ACCEPTED > 0 ? 'status-box status-success' : 'status-box status-idle');
        qBox.textContent = [
          `📌 Gmail 캠페인: ${qs.campaignId} | 모드: ${qs.sendingMode} | 스케줄: ${qs.scheduleMode || 'DISTRIBUTED_MULTI_DAY'} | 상태: ${qs.queueRunning ? 'SENDING' : (qs.enforcementPaused ? 'PAUSED_ENFORCEMENT' : (qs.scheduledWait ? 'SCHEDULED_WAIT' : (qs.stopped ? 'PAUSED/STOPPED' : (qs.finishedAt ? 'FINISHED' : 'READY'))))}`,
          `• 총 ${c.total || 0}건 | 대기(PENDING): ${c.PENDING || 0} | API접수(GMAIL_API_ACCEPTED): ${c.GMAIL_API_ACCEPTED || 0} | 기발송 제외: ${c.ALREADY_SENT_IDEMPOTENT || 0}`,
          `• 교차차단 제외: ${c.SKIPPED_SUPPRESSED_CROSS_PROVIDER || 0} | 미동의 제외: ${c.SKIPPED_NO_CONSENT || 0} | 미확정 보류(HALTED): ${c.HALTED_RECONCILE_REQUIRED || 0}`,
          ...(qs.nextPermittedExecutionAt ? [`• ⏳ 다음 허용 실행 시각: ${qs.nextPermittedExecutionAt}`] : []),
          ...(qs.stopReason ? [`• 🛑 중지/대기 사유 (타 계정 우회 금지): ${qs.stopReason}`] : []),
          `• 안내: ${qs.deliveryNote || ''}`
        ].join('\n');
      }
    }
  }

  if (el('btnRefreshGmailStatus')) el('btnRefreshGmailStatus').onclick = refreshGmailStatus;
  if (el('btnGmailHygieneCheck')) {
    el('btnGmailHygieneCheck').onclick = async () => {
      const box = el('gmailDeliverabilityHygieneBox');
      if (box) { box.className = 'status-box status-loading'; box.textContent = '⏳ 도메인 SPF/DMARC/DKIM, Reply-To 정렬, RFC 8058 수신거부 및 교차 차단 위생 점검 중...'; }
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({
        action: 'CHECK_GMAIL_HYGIENE',
        sidecarPort,
        sidecarToken,
        payload: {
          selectedAccountIds: Array.from(selectedGmailAccountIds),
          replyTo: el('gmailReplyTo') ? el('gmailReplyTo').value.trim() : '',
          physicalAddress: el('gmailPhysicalAddress') ? el('gmailPhysicalAddress').value.trim() : ''
        }
      });
      if (r?.ok && r.data?.hygiene) {
        renderGmailDeliverabilityHygiene(r.data.hygiene);
        if (r.data.dashboard) renderGmailTrueDashboard(r.data.dashboard);
      } else if (box) {
        box.className = 'status-box status-error';
        box.textContent = `❌ 발신 위생 점검 실패: ${r?.error || r?.data?.reason || 'SIDECAR_ERROR'}`;
      }
    };
  }
  function getGmailSpamOptFlags() {
    return getUnifiedSpamOptFlags('GMAIL');
  }

  // ===== Unified Anti-Spam Auto/Semi-Auto Checklist Controller (Gmail + Resend) =====
  const MANUAL_CHECKS_STORAGE_KEY = 'xpider_anti_spam_manual_checks_v1';
  let manualChecklistState = {};
  let lastUnifiedOptimization = null;

  function loadManualChecklistState() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get([MANUAL_CHECKS_STORAGE_KEY], (res) => {
          if (res && res[MANUAL_CHECKS_STORAGE_KEY] && typeof res[MANUAL_CHECKS_STORAGE_KEY] === 'object') {
            manualChecklistState = { ...res[MANUAL_CHECKS_STORAGE_KEY] };
            if (lastUnifiedOptimization) renderUnifiedAntiSpamChecklist(lastUnifiedOptimization);
          }
        });
      } else if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(MANUAL_CHECKS_STORAGE_KEY);
        if (raw) manualChecklistState = JSON.parse(raw) || {};
      }
    } catch (_) {}
  }

  function saveManualChecklistState() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [MANUAL_CHECKS_STORAGE_KEY]: manualChecklistState });
      } else if (typeof localStorage !== 'undefined') {
        localStorage.setItem(MANUAL_CHECKS_STORAGE_KEY, JSON.stringify(manualChecklistState));
      }
    } catch (_) {}
  }

  function bindTwoWayCheckboxSync(idA, idB) {
    const a = el(idA);
    const b = el(idB);
    if (!a || !b) return;
    a.addEventListener('change', () => { b.checked = a.checked; updateActiveProviderNote(); });
    b.addEventListener('change', () => { a.checked = b.checked; updateActiveProviderNote(); });
  }
  bindTwoWayCheckboxSync('spamOptApplyGmail', 'gmailAutoSpamOpt');
  bindTwoWayCheckboxSync('spamOptEmbedInlineCid', 'gmailEmbedInlineCid');
  bindTwoWayCheckboxSync('spamOptAutoCalmPromo', 'gmailAutoCalmPromo');
  for (const calmId of ['spamOptAutoCalmPromo', 'gmailAutoCalmPromo', 'webComposeIncludeSignedUnsub']) {
    if (el(calmId)) el(calmId).addEventListener('change', () => { if (typeof refreshGmailTextPreviewFromSource === 'function') refreshGmailTextPreviewFromSource(values()); });
  }
  for (const addrId of ['gmailPhysicalAddress', 'gmailCustomUnsubBaseInput']) {
    if (el(addrId)) el(addrId).addEventListener('input', () => { if (typeof updateGmailTextPreviewMeta === 'function') updateGmailTextPreviewMeta(); });
  }
  bindTwoWayCheckboxSync('spamOptAutoAlignReplyTo', 'gmailAutoAlignReplyTo');
  bindTwoWayCheckboxSync('spamOptLightweightGmail', 'gmailLightweightHtml');
  bindTwoWayCheckboxSync('spamOptBlockHighRisk', 'gmailBlockHighRiskSpam');

  function updateActiveProviderNote() {
    const noteEl = el('spamChecklistActiveProviderNote');
    if (!noteEl) return;
    const gOn = !el('spamOptApplyGmail') || el('spamOptApplyGmail').checked;
    const rOn = !el('spamOptApplyResend') || el('spamOptApplyResend').checked;
    noteEl.textContent = `적용 대상: Gmail ${gOn ? '✅ 자동적용' : '⏸️ 해제'} · Resend ${rOn ? '✅ 자동적용' : '⏸️ 해제'} (RFC 8058 원클릭 수신거부·물리적 주소 항상 유지)`;
  }
  if (el('spamOptApplyResend')) el('spamOptApplyResend').addEventListener('change', updateActiveProviderNote);
  updateActiveProviderNote();
  loadManualChecklistState();

  function resolveChecklistTargetProvider() {
    const mode = el('spamChecklistProvider') ? el('spamChecklistProvider').value : 'AUTO';
    if (mode === 'GMAIL' || mode === 'RESEND') return mode;
    const activeProv = el('emailProviderSelect') ? el('emailProviderSelect').value : 'RESEND';
    return activeProv === 'GMAIL' ? 'GMAIL' : 'RESEND';
  }

  function buildOfflineFallbackOptimization(provider, v) {
    const isGmail = provider === 'GMAIL';
    const subj = String(v.subject || '').trim();
    const bodyTxt = String(v.body || '').trim();
    const addr = getEffectivePhysicalAddress(v);
    const rt = isGmail
      ? (el('gmailReplyTo') ? el('gmailReplyTo').value.trim() : '')
      : String(v.reply || '').trim();
    const hasShortener = /https?:\/\/(?:www\.)?(?:bit\.ly|tinyurl\.com|t\.co|me2\.do|han\.gl)\//i.test(`${v.link || ''}\n${bodyTxt}`);
    const hasSpamPhrase = /(100%\s*(?:보장|확정)|무료\s*증정|긴급\s*클릭|지금\s*당장|초특가|한정\s*특가|free\s+money|act\s+now|100%\s+free)/i.test(`${subj}\n${bodyTxt}`);
    const checklist = [
      { id: 'DISPLAY_NAME_ALIGNMENT', mode: 'AUTO', status: isGmail && /\.[a-z]{2,}$/i.test(v.senderDisplayName || v.company || '') ? 'AUTO_FIXED' : 'PASS', title: '발신자 표시 이름 도메인 정합성', detail: isGmail ? '개인 Gmail 발송 시 타 도메인 표시 이름을 자동 보정합니다.' : 'Resend 발송 표시 이름 정합성을 점검합니다.' },
      { id: 'REPLY_TO_ALIGNMENT', mode: 'AUTO', status: rt ? 'AUTO_FIXED' : 'PASS', title: 'Reply-To 발신 도메인 정렬', detail: rt ? `Reply-To(${rt}) 도메인 불일치 시 발송 전 자동 정렬합니다.` : '외부 도메인 Reply-To 불일치가 없습니다.' },
      { id: 'SPAM_PHRASE_COPY_CLEANUP', mode: 'SEMI_AUTO', status: hasSpamPhrase ? 'ACTION_REQUIRED' : 'PASS', title: '스팸 유도 문구 · 거짓 Re:/Fwd: 문구 교정', detail: hasSpamPhrase ? '고위험 스팸 유도 문구가 감지되었습니다.' : '고위험 스팸 유도 문구가 감지되지 않았습니다.', semiAutoAction: 'OPEN_COPY_DIFF' },
      { id: 'BODY_AND_PREHEADER_NATURALNESS', mode: 'SEMI_AUTO', status: bodyTxt.length < 45 ? 'ACTION_REQUIRED' : 'PASS', title: '자연스러운 본문 길이(45자+) · 기본 샘플 교체 · 미리보기 문구', detail: `현재 본문 ${bodyTxt.length}자`, semiAutoAction: 'OPEN_NATURAL_DRAFT_DIFF' },
      { id: 'LINK_HYGIENE_AND_SHORTENER', mode: 'SEMI_AUTO', status: hasShortener ? 'ACTION_REQUIRED' : 'PASS', title: '링크 위생 (단축 URL 금지 · HTTPS 전용)', detail: hasShortener ? '단축 URL이 감지되었습니다.' : '단축 URL 없음.', semiAutoAction: 'CLEAN_DEFAULT_LINK_OR_FOCUS' },
      { id: 'PHYSICAL_ADDRESS_FOOTER', mode: 'SEMI_AUTO', status: addr.length >= 6 ? 'PASS' : 'ACTION_REQUIRED', title: '법적 물리적 사업장 주소 기재', detail: addr.length >= 6 ? '물리적 주소 입력됨.' : '물리적 주소가 비어 있습니다.', semiAutoAction: 'SYNC_OR_FOCUS_ADDRESS' },
      { id: 'PROVIDER_AUTH_AND_HYGIENE', mode: 'SEMI_AUTO', status: 'WARN', title: isGmail ? 'Gmail 발신 위생 · SPF/DMARC 점검' : 'Resend(vivpr.pro) DNS · 수신거부 점검', detail: '공급자 사전 점검을 실행해 최신 상태를 확인하세요.', semiAutoAction: 'RUN_PROVIDER_HYGIENE' },
      { id: 'MANUAL_NOT_SPAM_TRAIN', mode: 'MANUAL_GUIDE', status: 'MANUAL_PENDING', title: '[반자동 안내] 스팸함에 들어간 직전 테스트 메일 바로 열기 → [스팸 아님(Not spam)] 1회 클릭', detail: '공식 Gmail 스팸함 검색 결과로 바로 이동해 본인이 직접 [스팸 아님]을 1회 클릭할 수 있습니다 (자동 클릭 봇 미사용 · 최소 권한 gmail.send 유지).', semiAutoAction: 'OPEN_GMAIL_SPAM_NOT_SPAM_HELPER' },
      { id: 'MANUAL_WORKSPACE_OR_RESEND', mode: 'MANUAL_GUIDE', status: 'MANUAL_PENDING', title: '[수동] 대량/공지 발송 시 Google Workspace 맞춤 도메인 또는 인증된 Resend(vivpr.pro) 우선 사용', detail: '개인 @gmail.com은 소량·사전 승인 수신자 전용으로 운영하세요.' },
      { id: 'MANUAL_UNSUB_ROUNDTRIP', mode: 'MANUAL_GUIDE', status: 'MANUAL_PENDING', title: '[수동] 수신거부 링크 1회 클릭 → 동일 주소 재발송 차단 확인', detail: '교차 차단 원장 정상 동작을 확인합니다.' },
      { id: 'MANUAL_ROTATE_EXPOSED_CREDS', mode: 'MANUAL_GUIDE', status: 'MANUAL_PENDING', title: '[수동] 외부·스크린샷에 노출된 API 키 / OAuth 시크릿 교체 확인', detail: '노출 이력이 있는 자격증명은 콘솔에서 재발급하세요.' }
    ];
    const score = (hasShortener ? 30 : 0) + (hasSpamPhrase ? 15 : 0) + (bodyTxt.length < 45 ? 15 : 0) + (addr.length < 6 ? 10 : 0) + (isGmail ? 15 : 0);
    const grade = score >= 55 ? 'HIGH_RISK' : (score >= 25 ? 'MEDIUM_RISK' : 'LOW_RISK');
    return {
      ok: true,
      provider,
      riskScore: Math.min(100, score),
      grade,
      autoOptimizeApplied: true,
      autoFixesApplied: [],
      signals: [],
      recommendations: ['Sidecar 오프라인 상태 — 로컬 규칙 기준으로 점검했습니다.'],
      checklist,
      honestDisclaimer: '자동·반자동 스팸 방지 최적화는 정당한 위생 기능이며, 100% 기본 받은편지함 배치나 계정 정지 면제를 보장하지 않습니다.'
    };
  }

  function semiAutoButtonLabel(actionId) {
    switch (actionId) {
      case 'OPEN_COPY_DIFF': return '🛠️ 문구 교정 제안 보기';
      case 'OPEN_NATURAL_DRAFT_DIFF': return '✏️ 자연스러운 초안 제안';
      case 'CLEAN_DEFAULT_LINK_OR_FOCUS': return '🔗 기본 링크 정리/이동';
      case 'SYNC_OR_FOCUS_ADDRESS': return '📍 주소 동기화/입력 이동';
      case 'RUN_PROVIDER_HYGIENE': return '🛡️ 공급자 DNS·위생 점검';
      case 'APPLY_AUTO_FIXES': return '⚡ 자동 보정 적용';
      case 'OPEN_GMAIL_SPAM_NOT_SPAM_HELPER': return '📬 스팸함에서 바로 열기';
      default: return '🛠️ 조치 실행';
    }
  }

  let lastSpamHelperPayload = null;
  const SPAM_REVIEW_ACCOUNTS_STORAGE_KEY = 'xpider_spam_review_accounts_v1';
  const MAX_SPAM_REVIEW_ACCOUNTS = 20;
  const MAX_BATCH_SPAM_TABS = 10;
  let spamReviewAccounts = [];

  function saveSpamReviewAccounts() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [SPAM_REVIEW_ACCOUNTS_STORAGE_KEY]: spamReviewAccounts });
      } else if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SPAM_REVIEW_ACCOUNTS_STORAGE_KEY, JSON.stringify(spamReviewAccounts));
      }
    } catch (_) {}
  }

  function loadSpamReviewAccounts() {
    const applyLoaded = (arr) => {
      if (!Array.isArray(arr)) return;
      spamReviewAccounts = arr
        .filter(a => a && typeof a.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email.trim()))
        .slice(0, MAX_SPAM_REVIEW_ACCOUNTS)
        .map(a => ({
          email: a.email.trim().toLowerCase(),
          label: String(a.label || '').trim().slice(0, 40),
          selected: a.selected !== false,
          addedAt: a.addedAt || new Date().toISOString()
        }));
      renderSpamReviewAccountsList();
    };
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get([SPAM_REVIEW_ACCOUNTS_STORAGE_KEY], (res) => {
          applyLoaded(res && res[SPAM_REVIEW_ACCOUNTS_STORAGE_KEY]);
        });
      } else if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(SPAM_REVIEW_ACCOUNTS_STORAGE_KEY);
        if (raw) applyLoaded(JSON.parse(raw));
      }
    } catch (_) {}
    renderSpamReviewAccountsList();
  }

  function buildStudioGmailSpamHelper(preferredProvider = null, recipientOverride = '') {
    const prov = preferredProvider || (lastSentSelfTestMeta && lastSentSelfTestMeta.provider) || resolveChecklistTargetProvider();
    const isResend = String(prov || 'GMAIL').toUpperCase() === 'RESEND';
    const v = values();
    const inputRec = isResend
      ? (el('realTestRecipient') ? el('realTestRecipient').value.trim() : '')
      : (el('gmailSelfTestRecipient') ? el('gmailSelfTestRecipient').value.trim() : '');
    const fallbackRec = (el('gmailSelfTestRecipient') ? el('gmailSelfTestRecipient').value.trim() : '')
      || (el('realTestRecipient') ? el('realTestRecipient').value.trim() : '')
      || (spamReviewAccounts.find(a => a.selected)?.email || spamReviewAccounts[0]?.email || '');
    const metaMatches = lastSentSelfTestMeta && (!preferredProvider || lastSentSelfTestMeta.provider === prov);
    const recipient = String(recipientOverride || '').trim() || (metaMatches && lastSentSelfTestMeta.recipient) || inputRec || fallbackRec || '';
    const subjectRaw = (metaMatches && lastSentSelfTestMeta.subject) || (v.subject || '').trim() || '';
    const cleanSubject = subjectRaw.replace(/[\r\n\0"]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 80);

    const terms = ['in:spam'];
    if (isResend) terms.push('from:vivpr.pro');
    if (cleanSubject) terms.push(`subject:"${cleanSubject}"`);
    const query = terms.join(' ');
    const validRec = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) ? recipient : '';
    const basePath = validRec
      ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(validRec)}`
      : 'https://mail.google.com/mail/u/0/';
    return {
      provider: isResend ? 'RESEND' : 'GMAIL',
      recipient: validRec,
      subject: cleanSubject,
      query,
      searchUrl: `${basePath}#search/${encodeURIComponent(query)}`,
      spamFolderUrl: `${basePath}#spam`,
      sentAt: metaMatches ? lastSentSelfTestMeta.sentAt : null,
      providerMessageId: metaMatches ? lastSentSelfTestMeta.providerMessageId : null
    };
  }

  function isOfficialGmailTabUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl || ''));
      if (u.protocol !== 'https:' || u.username || u.password) return false;
      if (u.hostname === 'mail.google.com' && u.pathname.startsWith('/mail/')) return true;
      if (u.hostname === 'accounts.google.com' && u.pathname === '/AccountChooser') {
        const svc = u.searchParams.get('service');
        const cont = u.searchParams.get('continue');
        if (svc !== 'mail' || !cont) return false;
        const cu = new URL(cont);
        return cu.protocol === 'https:' && cu.hostname === 'mail.google.com' && cu.pathname.startsWith('/mail/') && !cu.username && !cu.password;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  function openExternalOfficialTab(url, opts = {}) {
    if (!isOfficialGmailTabUrl(url)) return false;
    if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
      const createOpts = { url };
      if (typeof opts.active === 'boolean') createOpts.active = opts.active;
      chrome.tabs.create(createOpts, (tab) => {
        if (typeof opts.onCreated === 'function' && tab) {
          try { opts.onCreated(tab); } catch (_) {}
        }
      });
      return true;
    } else {
      window.open(url, '_blank', 'noopener');
      return true;
    }
  }

  function openLastTestEmailInGmailSpam(preferredProvider = null, { bareSpamOnly = false, recipientOverride = '' } = {}) {
    const info = buildStudioGmailSpamHelper(preferredProvider, recipientOverride);
    lastSpamHelperPayload = info;
    const targetUrl = bareSpamOnly ? info.spamFolderUrl : info.searchUrl;
    openExternalOfficialTab(targetUrl);

    const guideBox = el('gmailSpamHelperGuide');
    const guideText = el('gmailSpamHelperText');
    if (guideBox && guideText) {
      guideBox.style.display = 'block';
      guideBox.className = 'status-box status-success';
      guideText.textContent = [
        `📬 [공식 Gmail 스팸함 열기 완료 — ${info.provider}${info.recipient ? ` · 수신함 ${info.recipient}` : ''}]`,
        `• 자동 적용된 스팸 검색어: ${info.query}`,
        `1) 열린 Gmail 스팸함${bareSpamOnly ? '' : ' 검색 결과'}에서 방금 보낸 테스트 메일을 클릭해 엽니다.`,
        `2) 상단의 [스팸 아님 보고 / Not spam] 버튼을 본인이 직접 1회 클릭합니다 (선택: 받은편지함에서 1회 회신).`,
        `3) 완료 후 아래 [✅ [스팸 아님] 클릭 완료 표시] 버튼을 누르면 체크리스트에 저장됩니다.`,
        `• 정책 안내: Google 정책 준수 및 최소 권한(gmail.send) 유지를 위해 XPIDER는 Gmail 받은편지함 DOM을 자동 조작하거나 gmail.modify 권한을 요구하지 않습니다.`
      ].join('\n');
      if (typeof guideBox.scrollIntoView === 'function') {
        guideBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
    studioDebugLog('INFO', 'DELIVERABILITY', 'OPEN_GMAIL_SPAM_HELPER', { provider: info.provider, hasRecipient: Boolean(info.recipient), bareSpamOnly: Boolean(bareSpamOnly) });
  }

  function parseAndAddSpamReviewAccounts(rawInput, labelText = '') {
    const guideText = el('gmailSpamHelperText');
    const ownConfirm = el('spamReviewOwnMailboxConfirm');
    if (ownConfirm && !ownConfirm.checked) {
      if (guideText) {
        guideText.textContent = '⚠️ [OWNER_TEST_MAILBOX_ATTESTATION_REQUIRED] 먼저 "본인 소유의 로컬 테스트 Gmail 수신함임을 확인합니다" 체크박스를 선택하세요 (운영 수신자 CSV는 등록할 수 없습니다).';
      }
      return { added: 0, skipped: 0, total: spamReviewAccounts.length, blocked: 'ATTESTATION_REQUIRED' };
    }
    const tokens = String(rawInput || '')
      .split(/[\s,;]+/)
      .map(t => t.replace(/[\r\n\0]+/g, '').trim().toLowerCase())
      .filter(Boolean);
    if (tokens.length > 10) {
      if (guideText) {
        guideText.textContent = '⚠️ [PRODUCTION_CSV_NOT_ALLOWED_IN_TEST_MAILBOXES] 한 번에 10개를 초과하는 대량 목록은 등록할 수 없습니다. 본인 소유의 소수 테스트 수신함만 등록하세요.';
      }
      return { added: 0, skipped: tokens.length, total: spamReviewAccounts.length, blocked: 'BULK_CSV_REJECTED' };
    }
    const cleanLabel = String(labelText || '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 40);
    let added = 0;
    let skipped = 0;
    const existing = new Set(spamReviewAccounts.map(a => a.email));

    for (const email of tokens) {
      if (spamReviewAccounts.length >= MAX_SPAM_REVIEW_ACCOUNTS) {
        skipped++;
        continue;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.includes('*') || existing.has(email)) {
        skipped++;
        continue;
      }
      existing.add(email);
      spamReviewAccounts.push({
        email,
        label: tokens.length === 1 ? cleanLabel : '',
        selected: true,
        addedAt: new Date().toISOString()
      });
      added++;
    }
    if (added > 0) saveSpamReviewAccounts();
    renderSpamReviewAccountsList();
    if (guideText) {
      guideText.textContent = added > 0
        ? `✅ 로컬 테스트 Gmail 수신함 ${added}개가 등록되었습니다 (총 ${spamReviewAccounts.length}개${skipped ? ` · 중복/무효/상한 제외 ${skipped}건` : ''}). 각 행의 [📂 스팸함 열기] 또는 [🔍 선택 계정 일괄 열기]를 사용하세요.`
        : `⚠️ 새로 등록할 유효한 이메일 주소가 없습니다 (형식 오류·중복 또는 최대 ${MAX_SPAM_REVIEW_ACCOUNTS}개 상한).`;
    }
    return { added, skipped, total: spamReviewAccounts.length };
  }

  function openMultiAccountSpamTabs({ bareSpamOnly = false, preferredProvider = null } = {}) {
    const targets = spamReviewAccounts.filter(a => a.selected).slice(0, MAX_BATCH_SPAM_TABS);
    const guideText = el('gmailSpamHelperText');
    if (targets.length === 0) {
      if (guideText) {
        guideText.textContent = '⚠️ 먼저 본인 소유의 테스트 Gmail 계정을 1개 이상 등록하고 체크박스를 선택하세요.';
      }
      return;
    }
    if (targets.length > 1) {
      if (typeof window === 'undefined' || typeof window.confirm !== 'function') {
        if (guideText) guideText.textContent = '⚠️ 복수 탭 일괄 열기는 브라우저 확인 팝업이 필요합니다.';
        return;
      }
      const ok = window.confirm(`선택한 ${targets.length}개의 공식 Gmail 스팸함 탭(mail.google.com)을 한 번에 열까요?\n(1회 최대 ${MAX_BATCH_SPAM_TABS}개 · 자동 클릭 없이 열린 각 탭에서 본인이 직접 [스팸 아님]을 확인합니다.)`);
      if (!ok) return;
    }
    let lastInfo = null;
    for (const acct of targets) {
      const info = buildStudioGmailSpamHelper(preferredProvider, acct.email);
      lastInfo = info;
      openExternalOfficialTab(bareSpamOnly ? info.spamFolderUrl : info.searchUrl);
    }
    if (lastInfo) lastSpamHelperPayload = lastInfo;
    if (guideText) {
      guideText.textContent = [
        `📬 [공식 Gmail 스팸함 ${targets.length}개 탭 열기 완료 (${bareSpamOnly ? '스팸함 폴더 전체' : '직전 테스트 메일 검색'})]`,
        `• 각 탭에서 테스트 메일을 열어 본인이 직접 [스팸 아님(Not spam)]을 클릭한 뒤 [✅ [스팸 아님] 클릭 완료 표시]를 눌러 주세요.`
      ].join('\n');
    }
    studioDebugLog('INFO', 'DELIVERABILITY', 'OPEN_MULTI_GMAIL_SPAM_TABS', { count: targets.length, bareSpamOnly: Boolean(bareSpamOnly) });
  }

  function renderSpamReviewAccountsList() {
    const container = el('spamReviewAccountsList');
    const badge = el('spamReviewAccountsCountBadge');
    if (badge) {
      const selCount = spamReviewAccounts.filter(a => a.selected).length;
      badge.textContent = `등록 계정: ${spamReviewAccounts.length}개 (선택 ${selCount}개)`;
    }
    if (!container) return;
    container.textContent = '';

    if (spamReviewAccounts.length === 0) {
      const emptyNote = document.createElement('div');
      emptyNote.className = 'note';
      emptyNote.textContent = '등록된 테스트 Gmail 계정이 없습니다. 위 입력란에 본인 Gmail 주소를 1개 또는 여러 개(쉼표 구분) 입력하고 [➕ Gmail 계정 등록]을 누르세요.';
      container.appendChild(emptyNote);
      return;
    }

    for (const acct of spamReviewAccounts) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;font-size:12px;';

      const left = document.createElement('label');
      left.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;flex:1;min-width:180px;';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = acct.selected !== false;
      cb.onchange = () => {
        acct.selected = cb.checked;
        saveSpamReviewAccounts();
        renderSpamReviewAccountsList();
      };
      const nameSpan = document.createElement('span');
      nameSpan.textContent = acct.label ? `[${acct.label}] ${acct.email}` : acct.email;
      left.appendChild(cb);
      left.appendChild(nameSpan);

      const right = document.createElement('div');
      right.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;';

      const searchBtn = document.createElement('button');
      searchBtn.type = 'button';
      searchBtn.style.cssText = 'padding:3px 7px;font-size:11px;';
      searchBtn.textContent = '🔍 직전 메일 검색';
      searchBtn.onclick = () => { openLastTestEmailInGmailSpam(null, { bareSpamOnly: false, recipientOverride: acct.email }); };

      const spamBtn = document.createElement('button');
      spamBtn.type = 'button';
      spamBtn.style.cssText = 'padding:3px 7px;font-size:11px;';
      spamBtn.textContent = '📂 스팸함 열기';
      spamBtn.onclick = () => { openLastTestEmailInGmailSpam(null, { bareSpamOnly: true, recipientOverride: acct.email }); };

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.style.cssText = 'padding:3px 6px;font-size:11px;';
      delBtn.title = '목록에서 제거';
      delBtn.textContent = '🗑️';
      delBtn.onclick = () => {
        spamReviewAccounts = spamReviewAccounts.filter(a => a.email !== acct.email);
        saveSpamReviewAccounts();
        renderSpamReviewAccountsList();
      };

      right.appendChild(searchBtn);
      right.appendChild(spamBtn);
      right.appendChild(delBtn);

      row.appendChild(left);
      row.appendChild(right);
      container.appendChild(row);
    }
  }

  loadSpamReviewAccounts();
  xpiderOpenGmailSpamHelper = openLastTestEmailInGmailSpam;

  async function handleSemiAutoChecklistAction(actionId, provider) {
    if (actionId === 'OPEN_GMAIL_SPAM_NOT_SPAM_HELPER') {
      openLastTestEmailInGmailSpam(provider);
      return;
    }
    if (actionId === 'OPEN_COPY_DIFF') {
      if (typeof xpiderOpenSemiAutoProposal === 'function') xpiderOpenSemiAutoProposal('COPY');
      return;
    }
    if (actionId === 'OPEN_NATURAL_DRAFT_DIFF') {
      if (typeof xpiderOpenSemiAutoProposal === 'function') xpiderOpenSemiAutoProposal('NATURAL_DRAFT');
      return;
    }
    if (actionId === 'APPLY_AUTO_FIXES') {
      await applyAutoAntiSpamFixesToEditor();
      return;
    }
    if (actionId === 'CLEAN_DEFAULT_LINK_OR_FOCUS') {
      const linkEl = el('link');
      if (provider === 'GMAIL' && linkEl && /^https?:\/\/(?:www\.)?vivpr\.pro\/?$/i.test(String(linkEl.value || '').trim())) {
        linkEl.value = '';
        render();
        await runAntiSpamChecklist();
        if (el('antiSpamChecklistSummary')) {
          el('antiSpamChecklistSummary').textContent = '✅ 개인 Gmail 발송과 충돌하던 기본 샘플 링크(https://vivpr.pro)를 비웠습니다.\n' + el('antiSpamChecklistSummary').textContent;
        }
        return;
      }
      if (linkEl) {
        linkEl.focus();
        if (typeof linkEl.scrollIntoView === 'function') linkEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }
    if (actionId === 'SYNC_OR_FOCUS_ADDRESS') {
      const rAddrEl = el('address');
      const gAddrEl = el('gmailPhysicalAddress');
      const rVal = rAddrEl ? String(rAddrEl.value || '').trim() : '';
      const gVal = gAddrEl ? String(gAddrEl.value || '').trim() : '';
      if (rVal && gAddrEl && !gVal) {
        gAddrEl.value = rVal;
        await runAntiSpamChecklist();
        return;
      }
      if (gVal && rAddrEl && !rVal) {
        rAddrEl.value = gVal;
        render();
        await runAntiSpamChecklist();
        return;
      }
      const target = provider === 'GMAIL' && gAddrEl && el('gmailProviderPanel')?.style.display !== 'none' ? gAddrEl : (rAddrEl || gAddrEl);
      if (target) {
        target.focus();
        if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }
    if (actionId === 'RUN_PROVIDER_HYGIENE') {
      if (provider === 'GMAIL' && el('btnGmailHygieneCheck')) {
        el('btnGmailHygieneCheck').click();
        if (el('gmailDeliverabilityHygieneBox') && typeof el('gmailDeliverabilityHygieneBox').scrollIntoView === 'function') {
          el('gmailDeliverabilityHygieneBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      } else if (el('btnCheckProdPreflight')) {
        el('btnCheckProdPreflight').click();
        if (el('prodPreflightStatus') && typeof el('prodPreflightStatus').scrollIntoView === 'function') {
          el('prodPreflightStatus').scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
  }

  async function applyAutoAntiSpamFixesToEditor() {
    const provider = resolveChecklistTargetProvider();
    const opt = await runAntiSpamChecklist();
    if (!opt) return;
    const appliedNotes = [];
    const subjEl = el('subject');
    if (subjEl && opt.optimized?.subject && subjEl.value.trim() !== opt.optimized.subject) {
      subjEl.value = opt.optimized.subject;
      appliedNotes.push(`제목 정리 → "${opt.optimized.subject}"`);
    }
    const bodyEl = el('body');
    if (
      bodyEl &&
      opt.optimized?.text &&
      (opt.autoFixesApplied || []).some(f => f.code === 'AUTO_CALMED_PROMO_TO_TEXT_STRUCTURE') &&
      bodyEl.value.trim() !== opt.optimized.text.trim()
    ) {
      bodyEl.value = opt.optimized.text.trim();
      appliedNotes.push('강한 프로모션 본문을 차분한 텍스트형 구조로 반영');
    }
    const dispEl = el('senderDisplayName');
    const compEl = el('company');
    const curDisp = (dispEl && dispEl.value.trim()) || (compEl && compEl.value.trim()) || '';
    if (opt.optimized?.displayName && curDisp && curDisp !== opt.optimized.displayName && (opt.autoFixesApplied || []).some(f => f.code === 'AUTO_FIX_DISPLAY_NAME_DOMAIN_MISMATCH')) {
      if (dispEl) {
        dispEl.value = opt.optimized.displayName;
        appliedNotes.push(`표시 이름 안전 보정 → "${opt.optimized.displayName}"`);
      }
    }
    const imgEl = el('image');
    if (imgEl && /^https?:\/\/(?:www\.)?vivpr\.pro\/images\/news\.jpg$/i.test(String(imgEl.value || '').trim())) {
      imgEl.value = '';
      appliedNotes.push('존재하지 않는 기본 샘플 이미지 URL 제거');
    }
    const rAddrEl = el('address');
    const gAddrEl = el('gmailPhysicalAddress');
    if (rAddrEl && gAddrEl) {
      const rv = rAddrEl.value.trim();
      const gv = gAddrEl.value.trim();
      if (rv && !gv) { gAddrEl.value = rv; appliedNotes.push('Resend 사업장 주소를 Gmail 물리적 주소로 동기화'); }
      else if (gv && !rv) { rAddrEl.value = gv; appliedNotes.push('Gmail 물리적 주소를 Resend 사업장 주소로 동기화'); }
    }
    render();
    const afterOpt = await runAntiSpamChecklist();
    const sumBox = el('antiSpamChecklistSummary');
    if (sumBox) {
      const header = appliedNotes.length
        ? `⚡ [자동 항목 편집창 반영 완료 — ${appliedNotes.length}건]: ${appliedNotes.join(' · ')}`
        : 'ℹ️ 편집창에서 즉시 변경할 자동 항목이 없습니다 (Reply-To 정렬·경량 HTML·RFC 2047·Date 헤더는 발송 시점에 자동 적용됩니다).';
      sumBox.textContent = `${header}\n${sumBox.textContent}`;
    }
    return afterOpt;
  }

  function renderUnifiedAntiSpamChecklist(opt) {
    if (!opt) return;
    lastUnifiedOptimization = opt;
    const provider = opt.provider || resolveChecklistTargetProvider();
    if (provider === 'GMAIL' && typeof refreshGmailTextPreviewFromSource === 'function') {
      refreshGmailTextPreviewFromSource(values(), opt);
    }
    const badge = el('spamChecklistScoreBadge');
    const sumBox = el('antiSpamChecklistSummary');
    const listEl = el('antiSpamChecklistList');
    const items = Array.isArray(opt.checklist) ? opt.checklist : [];

    const gradeEmoji = opt.grade === 'HIGH_RISK' ? '🔴' : (opt.grade === 'MEDIUM_RISK' ? '🟡' : '🟢');
    if (badge) {
      badge.textContent = `${gradeEmoji} ${provider} · ${opt.grade} (${opt.riskScore}/100)`;
    }

    const autoItems = items.filter(i => i.mode === 'AUTO');
    const semiItems = items.filter(i => i.mode === 'SEMI_AUTO');
    const manualItems = items.filter(i => i.mode === 'MANUAL_GUIDE');
    const autoDone = autoItems.filter(i => i.status === 'PASS' || i.status === 'AUTO_FIXED').length;
    const autoFixedCnt = autoItems.filter(i => i.status === 'AUTO_FIXED').length;
    const semiNeedCnt = semiItems.filter(i => i.status === 'ACTION_REQUIRED' || i.status === 'WARN').length;
    const manualDoneCnt = manualItems.filter(i => Boolean(manualChecklistState[i.id])).length;

    if (sumBox) {
      sumBox.className = opt.grade === 'HIGH_RISK' ? 'status-box status-error' : (opt.grade === 'MEDIUM_RISK' || semiNeedCnt > 0 ? 'status-box status-blocked' : 'status-box status-success');
      const lines = [
        `${gradeEmoji} [${provider} 기준 통합 스팸 위험도 진단] 등급: ${opt.grade} (점수 ${opt.riskScore}/100)`,
        `• 자동(AUTO): ${autoDone}/${autoItems.length} 준비됨 (발송 시 자동보정 ${autoFixedCnt}건) | 반자동(SEMI-AUTO): ${semiNeedCnt === 0 ? '모두 양호' : `조치 권장 ${semiNeedCnt}건`} | 수동 체크: ${manualDoneCnt}/${manualItems.length} 완료`
      ];
      if (Array.isArray(opt.recommendations) && opt.recommendations.length > 0) {
        lines.push(`• 핵심 권장: ${opt.recommendations[0]}`);
      }
      lines.push(`• 고지: ${opt.honestDisclaimer || ''}`);
      sumBox.textContent = lines.join('\n');
    }

    if (!listEl) return;
    listEl.textContent = '';

    for (const item of items) {
      const row = document.createElement('div');
      const isManual = item.mode === 'MANUAL_GUIDE';
      const isManualChecked = isManual && Boolean(manualChecklistState[item.id]);
      const isGood = item.status === 'PASS' || item.status === 'AUTO_FIXED' || isManualChecked;
      const borderCol = isGood ? '#86efac' : (item.status === 'ACTION_REQUIRED' ? '#fca5a5' : '#fde68a');
      const bgCol = isGood ? '#f0fdf4' : (item.status === 'ACTION_REQUIRED' ? '#fef2f2' : '#fffbeb');
      row.style.cssText = `display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:8px;padding:6px 8px;border:1px solid ${borderCol};border-radius:6px;background:${bgCol};font-size:12px;`;

      const left = document.createElement('div');
      left.style.cssText = 'flex:1;min-width:220px;';

      const modeTag = item.mode === 'AUTO' ? '[자동]' : (item.mode === 'SEMI_AUTO' ? '[반자동]' : '[수동]');
      const statusIcon = isManual
        ? (isManualChecked ? '✅ 완료' : '☐ 확인 대기')
        : (item.status === 'PASS' ? '✅ 통과' : (item.status === 'AUTO_FIXED' ? '⚡ 발송시 자동보정' : (item.status === 'ACTION_REQUIRED' ? '🛠️ 조치 필요' : '⚠️ 권장')));

      if (isManual) {
        const lbl = document.createElement('label');
        lbl.style.cssText = 'display:flex;align-items:flex-start;gap:6px;cursor:pointer;font-weight:600;';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = isManualChecked;
        cb.onchange = () => {
          manualChecklistState[item.id] = cb.checked;
          saveManualChecklistState();
          renderUnifiedAntiSpamChecklist(opt);
        };
        const titleSpan = document.createElement('span');
        titleSpan.textContent = `${modeTag} ${item.title} — ${statusIcon}`;
        lbl.appendChild(cb);
        lbl.appendChild(titleSpan);
        left.appendChild(lbl);
      } else {
        const titleDiv = document.createElement('div');
        titleDiv.style.fontWeight = '600';
        titleDiv.textContent = `${modeTag} ${item.title} — ${statusIcon}`;
        left.appendChild(titleDiv);
      }

      const detailDiv = document.createElement('div');
      detailDiv.style.cssText = 'color:#334155;margin-top:2px;font-size:11px;';
      detailDiv.textContent = item.detail || '';
      left.appendChild(detailDiv);
      row.appendChild(left);

      if (item.mode === 'SEMI_AUTO' && item.semiAutoAction && (item.status === 'ACTION_REQUIRED' || item.status === 'WARN')) {
        const actBtn = document.createElement('button');
        actBtn.type = 'button';
        actBtn.style.cssText = 'padding:4px 8px;font-size:11px;white-space:nowrap;';
        actBtn.textContent = semiAutoButtonLabel(item.semiAutoAction);
        actBtn.onclick = () => { handleSemiAutoChecklistAction(item.semiAutoAction, provider); };
        row.appendChild(actBtn);
      } else if (item.mode === 'AUTO' && item.status === 'ACTION_REQUIRED' && item.semiAutoAction) {
        const fixBtn = document.createElement('button');
        fixBtn.type = 'button';
        fixBtn.style.cssText = 'padding:4px 8px;font-size:11px;white-space:nowrap;';
        fixBtn.textContent = semiAutoButtonLabel(item.semiAutoAction);
        fixBtn.onclick = () => { handleSemiAutoChecklistAction(item.semiAutoAction, provider); };
        row.appendChild(fixBtn);
      } else if (item.mode === 'MANUAL_GUIDE' && item.semiAutoAction === 'OPEN_GMAIL_SPAM_NOT_SPAM_HELPER') {
        const btnWrap = document.createElement('div');
        btnWrap.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;';
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.style.cssText = 'padding:4px 8px;font-size:11px;white-space:nowrap;';
        openBtn.textContent = '📬 스팸함에서 바로 열기';
        openBtn.onclick = () => { openLastTestEmailInGmailSpam(provider); };
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.style.cssText = 'padding:4px 8px;font-size:11px;white-space:nowrap;';
        copyBtn.textContent = '📋 검색어 복사';
        copyBtn.onclick = async () => {
          const info = buildStudioGmailSpamHelper(provider);
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(info.query);
          } catch (_) {}
          copyBtn.textContent = '✅ 복사됨';
          setTimeout(() => { copyBtn.textContent = '📋 검색어 복사'; }, 1500);
        };
        btnWrap.appendChild(openBtn);
        btnWrap.appendChild(copyBtn);
        row.appendChild(btnWrap);
      }

      listEl.appendChild(row);
    }
  }

  async function runAntiSpamChecklist() {
    const provider = resolveChecklistTargetProvider();
    const sumBox = el('antiSpamChecklistSummary');
    if (sumBox) {
      sumBox.className = 'status-box status-loading';
      sumBox.textContent = `⏳ [${provider} 기준] 자동·반자동 스팸 위험도 및 체크리스트 전체 진단 중...`;
    }
    const v = values();
    const flags = getUnifiedSpamOptFlags(provider);
    const { sidecarPort, sidecarToken } = getSidecarConfig();
    const selSelf = el('gmailSelfTestAccountSelect') ? el('gmailSelfTestAccountSelect').value : '';
    const replyToVal = provider === 'GMAIL'
      ? (el('gmailReplyTo') ? el('gmailReplyTo').value.trim() : '')
      : String(v.reply || '').trim();
    const r = await callBg({
      action: 'OPTIMIZE_EMAIL_DELIVERABILITY',
      sidecarPort,
      sidecarToken,
      payload: {
        provider,
        accountId: provider === 'GMAIL' ? (selSelf || null) : null,
        selectedAccountIds: provider === 'GMAIL' ? Array.from(selectedGmailAccountIds) : [],
        displayName: v.senderDisplayName || v.company || v.brand || '',
        replyTo: replyToVal,
        subject: (v.subject || '').trim(),
        preheader: v.preheader || '',
        html: htmlFor(v),
        text: textFor(v),
        link: v.link || '',
        physicalAddress: getEffectivePhysicalAddress(v),
        autoOptimize: flags.autoSpamPrevention,
        autoAlignReplyTo: flags.autoAlignReplyTo,
        ownerApprovedBrand: flags.ownerApprovedBrand,
        authorizedReplyTo: flags.authorizedReplyTo,
        preferLightweightHtml: flags.preferLightweightHtml,
        embedInlineImages: flags.embedInlineImages,
        autoCalmPromoToTextStyle: flags.autoCalmPromoToTextStyle,
        mimeContentMode: flags.mimeContentMode
      }
    });
    const opt = (r?.ok && r.data?.optimization)
      ? r.data.optimization
      : buildOfflineFallbackOptimization(provider, v);
    renderUnifiedAntiSpamChecklist(opt);
    if (provider === 'GMAIL') renderGmailSpamOptimization(opt);
    return opt;
  }

  xpiderRefreshAntiSpamChecklist = runAntiSpamChecklist;

  if (el('btnRunAntiSpamChecklist')) {
    el('btnRunAntiSpamChecklist').onclick = () => { runAntiSpamChecklist(); };
  }
  if (el('btnApplyAutoAntiSpamFixes')) {
    el('btnApplyAutoAntiSpamFixes').onclick = () => { applyAutoAntiSpamFixesToEditor(); };
  }
  if (el('btnSemiAutoCopyAndDraftFix')) {
    el('btnSemiAutoCopyAndDraftFix').onclick = () => {
      if (typeof xpiderOpenSemiAutoProposal === 'function') xpiderOpenSemiAutoProposal('COMBINED');
    };
  }
  if (el('spamChecklistProvider')) {
    el('spamChecklistProvider').addEventListener('change', () => { runAntiSpamChecklist(); });
  }
  if (el('btnOpenGmailSpamHelper')) {
    el('btnOpenGmailSpamHelper').onclick = () => { openLastTestEmailInGmailSpam(); };
  }
  if (el('btnAddSpamReviewAccount')) {
    el('btnAddSpamReviewAccount').onclick = () => {
      const inp = el('spamReviewAccountInput');
      const lbl = el('spamReviewAccountLabel');
      const res = parseAndAddSpamReviewAccounts(inp ? inp.value : '', lbl ? lbl.value : '');
      if (res.added > 0) {
        if (inp) inp.value = '';
        if (lbl) lbl.value = '';
      }
    };
  }
  if (el('btnSyncTestRecipientToReviewList')) {
    el('btnSyncTestRecipientToReviewList').onclick = () => {
      const candidates = [
        el('gmailSelfTestRecipient') ? el('gmailSelfTestRecipient').value.trim() : '',
        el('realTestRecipient') ? el('realTestRecipient').value.trim() : '',
        lastSentSelfTestMeta?.recipient || ''
      ].filter(Boolean);
      parseAndAddSpamReviewAccounts(candidates.join(', '));
    };
  }
  if (el('btnOpenSelectedSpamSearch')) {
    el('btnOpenSelectedSpamSearch').onclick = () => { openMultiAccountSpamTabs({ bareSpamOnly: false }); };
  }
  if (el('btnOpenSelectedSpamFolders')) {
    el('btnOpenSelectedSpamFolders').onclick = () => { openMultiAccountSpamTabs({ bareSpamOnly: true }); };
  }
  if (el('btnOpenRealTestInSpam')) {
    el('btnOpenRealTestInSpam').onclick = () => { openLastTestEmailInGmailSpam('RESEND'); };
  }
  if (el('btnOpenGmailSelfTestInSpam')) {
    el('btnOpenGmailSelfTestInSpam').onclick = () => { openLastTestEmailInGmailSpam('GMAIL'); };
  }
  if (el('btnOpenGmailNativeCompose')) {
    el('btnOpenGmailNativeCompose').onclick = () => {
      const v = values();
      const to = el('gmailSelfTestRecipient') ? el('gmailSelfTestRecipient').value.trim() : '';
      const subj = getEffectiveSubjectForProvider(v, 'GMAIL');
      const bodyTxt = getEffectiveTextForProvider(v, 'GMAIL').replace(/https?:\/\/[^\s"'<>]+\/unsubscribe\/preview-sample-only[^\n]*/gi, '').trim().slice(0, 1500);
      const u = new URL('https://mail.google.com/mail/');
      u.searchParams.set('view', 'cm');
      u.searchParams.set('fs', '1');
      if (to && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) u.searchParams.set('to', to);
      if (subj) u.searchParams.set('su', subj.slice(0, 160));
      if (bodyTxt) u.searchParams.set('body', bodyTxt);
      const targetUrl = u.href;
      if (!isOfficialGmailTabUrl(targetUrl)) return;
      if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: targetUrl });
      } else {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      }
      const box = el('gmailSelfTestStatus');
      if (box) {
        box.className = 'status-box status-idle';
        box.textContent = '✉️ Google 공식 Gmail 웹 작성창을 열었습니다. 본인이 직접 검토·발송할 수 있습니다 (DOM 스크래핑·자동 클릭 봇 미사용).';
      }
    };
  }
  if (el('btnCopySpamQuery')) {
    el('btnCopySpamQuery').onclick = async () => {
      const info = lastSpamHelperPayload || buildStudioGmailSpamHelper();
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(info.query);
      } catch (_) {}
      const btn = el('btnCopySpamQuery');
      if (btn) {
        btn.textContent = '✅ 검색어 복사 완료';
        setTimeout(() => { btn.textContent = '📋 스팸 검색어 복사'; }, 1500);
      }
    };
  }
  if (el('btnOpenBareSpamFolder')) {
    el('btnOpenBareSpamFolder').onclick = () => {
      openLastTestEmailInGmailSpam(lastSpamHelperPayload?.provider || null, { bareSpamOnly: true });
    };
  }
  if (el('btnMarkNotSpamDone')) {
    el('btnMarkNotSpamDone').onclick = () => {
      manualChecklistState.MANUAL_NOT_SPAM_TRAIN = true;
      saveManualChecklistState();
      if (lastUnifiedOptimization) renderUnifiedAntiSpamChecklist(lastUnifiedOptimization);
      const guideText = el('gmailSpamHelperText');
      if (guideText) {
        guideText.textContent = '✅ [스팸 아님(Not spam)] 처리 완료로 체크리스트에 저장되었습니다. 이제 자동 스팸 방지 최적화로 1통 재테스트해 보세요.';
      }
    };
  }

  function renderGmailSpamOptimization(opt) {
    const box = el('gmailSpamOptStatus');
    if (!box || !opt) return;
    box.className = opt.grade === 'HIGH_RISK' ? 'status-box status-error' : (opt.grade === 'MEDIUM_RISK' ? 'status-box status-blocked' : 'status-box status-success');
    const lines = [
      `🧪 자동 스팸 위험도 진단: ${opt.grade} (위험 점수 ${opt.riskScore}/100 · 자동 보정 ${opt.autoFixesApplied?.length || 0}건 적용됨)`
    ];
    for (const fx of (opt.autoFixesApplied || [])) {
      lines.push(`  ✅ [자동 보정] ${fx.detail}`);
    }
    for (const sg of (opt.signals || [])) {
      lines.push(`  ⚠️ [${sg.severity} +${sg.points}] ${sg.message}`);
    }
    for (const rec of (opt.recommendations || [])) {
      lines.push(`  💡 [권장] ${rec}`);
    }
    lines.push(`• 고지: ${opt.honestDisclaimer || ''}`);
    box.textContent = lines.join('\n');
  }
  if (el('btnGmailSpamOptimizePreview')) {
    el('btnGmailSpamOptimizePreview').onclick = async () => {
      const box = el('gmailSpamOptStatus');
      if (box) { box.className = 'status-box status-loading'; box.textContent = '⏳ 자동 스팸 위험도 진단 및 보정 미리보기 계산 중...'; }
      const v = values();
      const flags = getGmailSpamOptFlags();
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const selSelf = el('gmailSelfTestAccountSelect') ? el('gmailSelfTestAccountSelect').value : '';
      const r = await callBg({
        action: 'OPTIMIZE_GMAIL_DELIVERABILITY',
        sidecarPort,
        sidecarToken,
        payload: {
          accountId: selSelf || null,
          selectedAccountIds: Array.from(selectedGmailAccountIds),
          displayName: v.senderDisplayName || v.company || v.brand || '',
          replyTo: el('gmailReplyTo') ? el('gmailReplyTo').value.trim() : '',
          subject: (v.subject || '').trim() || '[XPIDER Gmail Self-Test]',
          preheader: v.preheader || '',
          html: htmlFor(v),
          text: textFor(v),
          link: v.link || '',
          physicalAddress: getEffectivePhysicalAddress(v),
          autoOptimize: flags.autoSpamPrevention,
          autoAlignReplyTo: flags.autoAlignReplyTo,
          ownerApprovedBrand: flags.ownerApprovedBrand,
          authorizedReplyTo: flags.authorizedReplyTo,
          preferLightweightHtml: flags.preferLightweightHtml,
          embedInlineImages: flags.embedInlineImages,
          autoCalmPromoToTextStyle: flags.autoCalmPromoToTextStyle,
          mimeContentMode: flags.mimeContentMode
        }
      });
      if (r?.ok && r.data?.optimization) {
        renderGmailSpamOptimization(r.data.optimization);
        renderUnifiedAntiSpamChecklist(r.data.optimization);
      } else if (box) {
        box.className = 'status-box status-error';
        box.textContent = `❌ 스팸 위험도 진단 실패: ${r?.error || r?.data?.reason || 'SIDECAR_ERROR'}`;
      }
    };
  }
  if (el('btnSaveGmailOAuthClient')) {
    el('btnSaveGmailOAuthClient').onclick = async () => {
      const cidEl = el('gmailOAuthClientId');
      const secEl = el('gmailOAuthClientSecret');
      const consent = Boolean(el('gmailOAuthConsentCheck') && el('gmailOAuthConsentCheck').checked);
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({
        action: 'SAVE_GMAIL_OAUTH_CLIENT',
        sidecarPort,
        sidecarToken,
        payload: {
          clientId: cidEl ? cidEl.value.trim() : '',
          clientSecret: secEl ? secEl.value.trim() : '',
          userConsentConfirmed: consent
        }
      });
      if (cidEl) cidEl.value = '';
      if (secEl) secEl.value = '';
      if (el('gmailOAuthStatus')) {
        el('gmailOAuthStatus').className = r?.ok ? 'status-box status-success' : 'status-box status-error';
        el('gmailOAuthStatus').textContent = r?.ok
          ? `✅ Google OAuth Client가 로컬 DPAPI 보안 저장소에 저장되었습니다 (${r.data?.clientIdPreview || ''}). 이제 [🔗 Gmail 계정 연결]을 클릭하세요.`
          : `❌ OAuth Client 저장 실패: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`;
      }
      refreshGmailStatus();
    };
  }
  if (el('btnConnectGmailAccount')) {
    el('btnConnectGmailAccount').onclick = async () => {
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({ action: 'START_GMAIL_OAUTH', sidecarPort, sidecarToken, payload: {} });
      if (!r?.ok || !r.data?.authUrl) {
        if (el('gmailOAuthStatus')) {
          el('gmailOAuthStatus').className = 'status-box status-error';
          el('gmailOAuthStatus').textContent = `❌ Gmail OAuth 시작 실패: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`;
        }
        return;
      }
      if (el('gmailOAuthStatus')) {
        el('gmailOAuthStatus').className = 'status-box status-loading';
        el('gmailOAuthStatus').textContent = '🌐 Google 공식 OAuth 동의 창을 열었습니다. 승인 완료 후 [🔄 Gmail 계정 · 할당량 새로고침]을 누르세요.';
      }
      if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: r.data.authUrl });
      } else {
        window.open(r.data.authUrl, '_blank', 'noopener');
      }
    };
  }
  if (el('btnGmailSelfTestSend')) {
    el('btnGmailSelfTestSend').onclick = async () => {
      const box = el('gmailSelfTestStatus');
      const accountId = el('gmailSelfTestAccountSelect') ? el('gmailSelfTestAccountSelect').value : '';
      const to = el('gmailSelfTestRecipient') ? el('gmailSelfTestRecipient').value.trim() : '';
      const consentOk = Boolean(el('gmailSelfTestConsent') && el('gmailSelfTestConsent').checked);
      if (!accountId) { if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ 먼저 연결된 Gmail 계정을 선택하세요.'; } return; }
      if (!to || !consentOk) { if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ 승인된 본인 테스트 수신자 주소와 동의 체크박스를 확인하세요.'; } return; }
      const v = values();
      const spamFlags = getGmailSpamOptFlags();
      const gmailSubj = getEffectiveSubjectForProvider(v, 'GMAIL') || '[XPIDER Gmail Self-Test]';
      const gmailHtml = getEffectiveHtmlForProvider(v, 'GMAIL');
      const gmailText = getEffectiveTextForProvider(v, 'GMAIL');
      const customTextEdited = Boolean(previewEditorState.gmailTextCustomEdited);
      if (box) { box.className = 'status-box status-loading'; box.textContent = '⏳ Gmail API 1통 셀프 테스트 발송 중 (자동 스팸 방지 최적화 + RFC 8058 수신거부 동기화 포함)...'; }
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({
        action: 'SEND_GMAIL_SELF_TEST',
        sidecarPort,
        sidecarToken,
        payload: {
          accountId,
          to,
          replyTo: el('gmailReplyTo') ? el('gmailReplyTo').value.trim() : '',
          displayName: v.senderDisplayName || v.company || v.brand || '',
          subject: gmailSubj,
          html: gmailHtml,
          text: gmailText,
          physicalAddress: getEffectivePhysicalAddress(v),
          ...spamFlags,
          autoCalmPromoToTextStyle: customTextEdited ? false : spamFlags.autoCalmPromoToTextStyle,
          recipientConsentConfirmed: true
        }
      });
      if (r?.data?.spamOptimization) {
        renderGmailSpamOptimization(r.data.spamOptimization);
      }
      if (box) {
        if (r?.ok && r.data?.ok) {
          saveLastSentSelfTestMeta({
            provider: 'GMAIL',
            recipient: to,
            subject: (v.subject || '').trim() || '[XPIDER Gmail Self-Test]',
            fromDomain: 'gmail.com',
            providerMessageId: r.data.providerMessageId,
            sentAt: new Date().toISOString()
          });
          const opt = r.data.spamOptimization;
          const mh = r.data.mimeHygiene;
          const optLine = opt ? `\n• 자동 스팸 방지: ${opt.grade} (${opt.riskScore}/100 · 자동 보정 ${opt.autoFixesApplied?.length || 0}건 적용)` : '';
          const mhLine = mh ? `\n• 네이티브 MIME: ${r.data.mimeContentMode || 'GMAIL_NATIVE_HTML'} · ${mh.transferEncoding || 'quoted-printable'} · 인라인 이미지(CID) ${mh.inlineImagesEmbedded || 0}건 내장${(mh.replacedImageHosts && mh.replacedImageHosts.length) ? ` (외부 호스트 제거: ${mh.replacedImageHosts.join(', ')})` : ''}` : '';
          const unsubLine = r.data.unsubscribeBaseUsed
            ? `\n• 수신거부 호스트: ${r.data.unsubscribeBaseUsed}${r.data.unsubscribeDomainFallback ? ` (⚠️ 요청 호스트 ${r.data.unsubscribeDomainFallback.requestedBase} DNS 전파 대기 중 → 안전 폴백 적용)` : ''}`
            : '';
          box.className = 'status-box status-success';
          box.textContent = `✅ GMAIL_API_ACCEPTED (id=${r.data.providerMessageId}) | 발신: ${r.data.maskedFrom} → 수신: ${r.data.maskedTo}${optLine}${mhLine}${unsubLine}\n• delivery=${r.data.delivery || 'UNKNOWN'} | inbox=${r.data.inbox || 'UNKNOWN'} | primary=${r.data.primary || 'UNKNOWN'} (${r.data.note || ''})\n• 스팸함에 들어갔다면 위 [📬 스팸함에서 직전 테스트 메일 열기 (스팸 아님 안내)] 버튼으로 바로 열어 [스팸 아님]을 클릭하세요.`;
        } else {
          box.className = 'status-box status-error';
          box.textContent = `❌ Gmail 셀프 테스트 차단/실패: ${r?.data?.reason || r?.error || '-'}`;
        }
      }
      refreshGmailStatus();
    };
  }
  if (el('btnGmailPrepareQueue')) {
    el('btnGmailPrepareQueue').onclick = async () => {
      const box = el('gmailQueueStatus');
      const mode = el('gmailSendingMode') ? el('gmailSendingMode').value : 'SINGLE_ACCOUNT';
      const scheduleMode = el('gmailScheduleMode') ? el('gmailScheduleMode').value : 'DISTRIBUTED_MULTI_DAY';
      const ids = Array.from(selectedGmailAccountIds);
      if (mode === 'SINGLE_ACCOUNT' && ids.length !== 1) {
        if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ SINGLE_ACCOUNT 모드에서는 정확히 1개의 Gmail 계정을 체크하세요.'; }
        return;
      }
      if (mode === 'APPROVED_ACCOUNT_POOL' && ids.length < 2) {
        if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ APPROVED_ACCOUNT_POOL 모드에서는 2개 이상의 Gmail 계정을 체크하세요.'; }
        return;
      }
      const providerSwitchConfirmed = Boolean(operatorConfirmedProviderSwitch || (el('gmailProviderSwitchConfirm') && el('gmailProviderSwitchConfirm').checked));
      const { sidecarPort, sidecarToken, payload } = buildSyncPayloadAndSig();
      if (box) { box.className = 'status-box status-loading'; box.textContent = '⏳ 교차 공급자 차단 필터링, 고정 계정 배정 및 다일 일정 계산 중 (발송 없음)...'; }
      const r = await callBg({
        action: 'PREPARE_GMAIL_QUEUE',
        sidecarPort,
        sidecarToken,
        payload: {
          ...payload,
          sendingMode: mode,
          scheduleMode,
          selectedAccountIds: ids,
          replyTo: el('gmailReplyTo') ? el('gmailReplyTo').value.trim() : '',
          physicalAddress: el('gmailPhysicalAddress') ? el('gmailPhysicalAddress').value.trim() : '',
          providerSwitchConfirmed
        }
      });
      if (!r?.ok || !r.data?.ok) {
        if (box) { box.className = 'status-box status-error'; box.textContent = `❌ Gmail 큐 사전 배정 실패: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`; }
        return;
      }
      refreshGmailStatus();
    };
  }
  if (el('btnGmailProdSend')) {
    el('btnGmailProdSend').onclick = async () => {
      const box = el('gmailQueueStatus');
      const v = values();
      const subjectVal = getEffectiveSubjectForProvider(v, 'GMAIL');
      if (!subjectVal) { if (box) { box.className = 'status-box status-blocked'; box.textContent = '⚠️ 이메일 제목을 입력하세요.'; } return; }
      const hygieneConfirmed = Boolean(el('gmailHygieneConfirm') && el('gmailHygieneConfirm').checked);
      const providerSwitchConfirmed = Boolean(operatorConfirmedProviderSwitch || (el('gmailProviderSwitchConfirm') && el('gmailProviderSwitchConfirm').checked));
      const scheduleMode = el('gmailScheduleMode') ? el('gmailScheduleMode').value : 'DISTRIBUTED_MULTI_DAY';
      const spamFlags = getGmailSpamOptFlags();
      const customTextEdited = Boolean(previewEditorState.gmailTextCustomEdited);
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      if (box) { box.className = 'status-box status-loading'; box.textContent = '⏳ Gmail 캠페인 백그라운드 발송 시작 요청 중 (자동 스팸 방지 + 한도 예약 대기)...'; }
      const r = await callBg({
        action: 'RUN_GMAIL_PRODUCTION_QUEUE',
        sidecarPort,
        sidecarToken,
        payload: {
          background: true,
          subject: subjectVal,
          displayName: v.senderDisplayName || v.company || v.brand || '',
          html: getEffectiveHtmlForProvider(v, 'GMAIL'),
          text: getEffectiveTextForProvider(v, 'GMAIL'),
          replyTo: el('gmailReplyTo') ? el('gmailReplyTo').value.trim() : '',
          physicalAddress: getEffectivePhysicalAddress(v),
          scheduleMode,
          ...spamFlags,
          autoCalmPromoToTextStyle: customTextEdited ? false : spamFlags.autoCalmPromoToTextStyle,
          hygieneConfirmed,
          providerSwitchConfirmed
        }
      });
      if (!r?.ok) {
        if (box) { box.className = 'status-box status-blocked'; box.textContent = `🛑 Gmail 발송 차단/일시 중지: ${r?.data?.koreanReason || r?.data?.reason || r?.error || '-'}`; }
      }
      refreshGmailStatus();
    };
  }
  if (el('btnGmailProdStop')) {
    el('btnGmailProdStop').onclick = async () => {
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      await callBg({ action: 'STOP_GMAIL_PRODUCTION_QUEUE', sidecarPort, sidecarToken, payload: { reason: 'OWNER_STOPPED' } });
      refreshGmailStatus();
    };
  }

  // ===== RC13: Gmail Domain Unification & Custom Unsubscribe Host Controller =====
  let lastGmailDomainConfig = null;
  function renderGmailDomainConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    lastGmailDomainConfig = cfg;
    if (el('gmailBrandDomainInput') && !el('gmailBrandDomainInput').value.trim() && cfg.brandDomain) {
      el('gmailBrandDomainInput').value = cfg.brandDomain;
    }
    if (el('gmailCustomUnsubBaseInput') && !el('gmailCustomUnsubBaseInput').value.trim() && cfg.unsubscribeBaseUrl) {
      el('gmailCustomUnsubBaseInput').value = cfg.unsubscribeBaseUrl;
    }
    if (el('gmailUnifiedDisplayNameInput') && !el('gmailUnifiedDisplayNameInput').value.trim() && cfg.defaultDisplayName) {
      el('gmailUnifiedDisplayNameInput').value = cfg.defaultDisplayName;
    }
    if (el('gmailUnsubFallbackCheck')) {
      el('gmailUnsubFallbackCheck').checked = cfg.fallbackToDefaultIfDnsPending !== false;
    }
    const box = el('gmailDomainConfigStatus');
    if (box && cfg.configured) {
      box.className = 'status-box status-success';
      box.textContent = [
        `🌐 Gmail 도메인 통일 설정 적용됨`,
        `• 브랜드 도메인: ${cfg.brandDomain || '(미지정)'} | 수신거부 URL: ${cfg.unsubscribeBaseUrl || '(기본 호스트 사용)'}`,
        `• 권장 표시 이름: ${cfg.defaultDisplayName || '(미지정)'} | DNS 대기 시 안전 폴백: ${cfg.fallbackToDefaultIfDnsPending !== false ? '활성' : '비활성(엄격 차단)'}`
      ].join('\n');
    }
  }

  if (el('btnSaveGmailDomainConfig')) {
    el('btnSaveGmailDomainConfig').onclick = async () => {
      const box = el('gmailDomainConfigStatus');
      const brandDomain = el('gmailBrandDomainInput') ? el('gmailBrandDomainInput').value.trim() : '';
      let unsubscribeBaseUrl = el('gmailCustomUnsubBaseInput') ? el('gmailCustomUnsubBaseInput').value.trim() : '';
      if (!unsubscribeBaseUrl && brandDomain) {
        unsubscribeBaseUrl = `https://unsubscribe.${brandDomain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}`;
        if (el('gmailCustomUnsubBaseInput')) el('gmailCustomUnsubBaseInput').value = unsubscribeBaseUrl;
      }
      const defaultDisplayName = el('gmailUnifiedDisplayNameInput') ? el('gmailUnifiedDisplayNameInput').value.trim() : '';
      const fallbackToDefaultIfDnsPending = !el('gmailUnsubFallbackCheck') || Boolean(el('gmailUnsubFallbackCheck').checked);
      if (box) { box.className = 'status-box status-loading'; box.textContent = '⏳ Gmail 도메인 · 수신거부 설정 저장 중...'; }
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({
        action: 'SAVE_GMAIL_DOMAIN_CONFIG',
        sidecarPort,
        sidecarToken,
        payload: {
          brandDomain,
          unsubscribeBaseUrl,
          defaultDisplayName,
          defaultWebsiteUrl: brandDomain ? `https://${brandDomain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}` : '',
          fallbackToDefaultIfDnsPending,
          autoDeriveUnsubscribeHost: true
        }
      });
      if (!r?.ok || !r.data?.ok) {
        if (box) {
          box.className = 'status-box status-error';
          box.textContent = `❌ 도메인 설정 저장 실패: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`;
        }
        return;
      }
      renderGmailDomainConfig(r.data.config);
      if (defaultDisplayName && el('senderDisplayName')) {
        el('senderDisplayName').value = defaultDisplayName;
      }
      if (brandDomain && el('brand') && /^vivpr\.pro$/i.test(el('brand').value.trim())) {
        el('brand').value = defaultDisplayName || brandDomain;
      }
      if (brandDomain && el('link') && /^https?:\/\/(?:www\.)?vivpr\.pro\/?$/i.test(el('link').value.trim())) {
        el('link').value = `https://${brandDomain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}`;
      }
      render();
      if (typeof xpiderRefreshAntiSpamChecklist === 'function') xpiderRefreshAntiSpamChecklist();
    };
  }

  if (el('btnCheckGmailDomainAlignment')) {
    el('btnCheckGmailDomainAlignment').onclick = async () => {
      const box = el('gmailDomainConfigStatus');
      const brandDomain = el('gmailBrandDomainInput') ? el('gmailBrandDomainInput').value.trim() : '';
      const unsubscribeBaseUrl = el('gmailCustomUnsubBaseInput') ? el('gmailCustomUnsubBaseInput').value.trim() : '';
      if (box) { box.className = 'status-box status-loading'; box.textContent = '⏳ 브랜드 SPF/DMARC/DKIM 및 커스텀 수신거부 DNS/HTTPS 실시간 점검 중...'; }
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({
        action: 'CHECK_GMAIL_DOMAIN_ALIGNMENT',
        sidecarPort,
        sidecarToken,
        payload: { brandDomain, unsubscribeBaseUrl }
      });
      if (!r?.ok || !r.data?.alignment) {
        if (box) { box.className = 'status-box status-error'; box.textContent = `❌ 도메인 정렬 점검 실패: ${r?.data?.reason || r?.error || '-'}`; }
        return;
      }
      const a = r.data.alignment;
      const allReady = a.dmarc?.status !== 'MISSING' && a.unsubscribeHealth?.reachable === true;
      if (box) {
        box.className = allReady ? 'status-box status-success' : 'status-box status-blocked';
        const lines = [
          `🔍 [도메인 정렬 실시간 점검] 대상: ${a.brandDomain || '(미지정)'} | 수신거부: ${a.unsubscribeBaseUrl || '(기본)'}`,
          `• SPF: ${a.spf?.status || '-'}${a.spf?.record ? ` (${a.spf.record})` : ''}`,
          `• DMARC: ${a.dmarc?.status || '-'}${a.dmarc?.record ? ` (${a.dmarc.record})` : ' (레코드 없음 — DNS TXT 추가 필요)'}`,
          `• DKIM(google): ${a.dkimGoogle?.status || '-'}`,
          `• 수신거부 DNS(CNAME): ${a.unsubscribeDns?.status || '-'}${a.unsubscribeDns?.cname?.length ? ` → ${a.unsubscribeDns.cname.join(', ')}` : ''}`,
          `• 수신거부 HTTPS(/health): ${a.unsubscribeHealth?.status || '-'}${a.unsubscribeHealth?.reachable ? ` ✅ 즉시 사용 가능 (차단원장 ${a.unsubscribeHealth.suppressionCount ?? '-'}건)` : ' ⏳ DNS/TLS 전파 대기 중'}`
        ];
        if (Array.isArray(a.recommendedRecords) && a.recommendedRecords.length > 0) {
          lines.push('• 권장 DNS 추가 레코드:');
          for (const rec of a.recommendedRecords) {
            lines.push(`  - [${rec.type}] ${rec.host} → ${rec.value}`);
          }
        }
        box.textContent = lines.join('\n');
      }
    };
  }

  // ===== RC13: Full Campaign Save / Load / Delete / JSON Export-Import Controller =====
  const FULL_CAMPAIGNS_STORAGE_KEY = 'xpider_full_campaigns_v1';
  let savedFullCampaigns = [];

  function saveFullCampaignsLocalMirror(list) {
    try {
      const cleanList = Array.isArray(list) ? list.slice(0, 100) : [];
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [FULL_CAMPAIGNS_STORAGE_KEY]: cleanList });
      } else if (typeof localStorage !== 'undefined') {
        localStorage.setItem(FULL_CAMPAIGNS_STORAGE_KEY, JSON.stringify(cleanList));
      }
    } catch (_) {}
  }

  function loadFullCampaignsLocalMirror() {
    return new Promise((resolve) => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get([FULL_CAMPAIGNS_STORAGE_KEY], (res) => {
            resolve(Array.isArray(res && res[FULL_CAMPAIGNS_STORAGE_KEY]) ? res[FULL_CAMPAIGNS_STORAGE_KEY] : []);
          });
          return;
        }
        if (typeof localStorage !== 'undefined') {
          const raw = localStorage.getItem(FULL_CAMPAIGNS_STORAGE_KEY);
          const parsed = raw ? JSON.parse(raw) : [];
          resolve(Array.isArray(parsed) ? parsed : []);
          return;
        }
      } catch (_) {}
      resolve([]);
    });
  }

  function renderFullCampaignSelect(selectedId = '') {
    const sel = el('fullCampaignSelect');
    const badge = el('fullCampaignCountBadge');
    if (badge) badge.textContent = `저장된 캠페인: ${savedFullCampaigns.length}개`;
    if (!sel) return;
    const prev = selectedId || sel.value;
    sel.textContent = '';
    if (savedFullCampaigns.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(저장된 전체 캠페인 없음)';
      sel.appendChild(opt);
      return;
    }
    for (const c of savedFullCampaigns) {
      const opt = document.createElement('option');
      opt.value = c.id;
      const dt = c.updatedAt ? String(c.updatedAt).slice(0, 16).replace('T', ' ') : '';
      opt.textContent = `[${c.provider || 'RESEND'}] ${c.name || c.id}${dt ? ` (${dt})` : ''}`;
      sel.appendChild(opt);
    }
    if (prev && savedFullCampaigns.some(c => c.id === prev)) {
      sel.value = prev;
    }
  }

  function collectFullCampaignSnapshot(nameOverride = '', existingId = '') {
    const v = values();
    const selProv = el('emailProviderSelect') ? el('emailProviderSelect').value : 'RESEND';
    const rawName = String(nameOverride || (el('fullCampaignNameInput') ? el('fullCampaignNameInput').value.trim() : '') || v.subject || 'Untitled Campaign').trim();
    const safeId = existingId || (`camp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    return {
      schemaVersion: 'xpider-full-campaign-v1',
      id: safeId,
      name: rawName.slice(0, 100),
      provider: selProv === 'GMAIL' ? 'GMAIL' : 'RESEND',
      campaignId: el('prodCampaignIdInput') ? el('prodCampaignIdInput').value.trim() || 'default' : 'default',
      updatedAt: new Date().toISOString(),
      template: {
        ...v,
        importedHtmlLayout: importedHtmlLayout || '',
        loadRemoteImages: Boolean(el('loadRemoteImages') && el('loadRemoteImages').checked),
        previewEdits: {
          gmailTextCustomEdited: Boolean(previewEditorState.gmailTextCustomEdited),
          customTextSubject: previewEditorState.gmailTextCustomEdited ? previewEditorState.customTextSubject : '',
          customTextBody: previewEditorState.gmailTextCustomEdited ? previewEditorState.customTextBody : '',
          htmlPreviewCustomEdited: Boolean(previewEditorState.htmlPreviewCustomEdited && importedHtmlLayout)
        }
      },
      recipients: {
        recipientCsv: el('recipientCsv') ? el('recipientCsv').value : '',
        optOutList: el('optOutList') ? el('optOutList').value : '',
        lawfulBasis: el('lawfulBasisSelect') ? el('lawfulBasisSelect').value : 'EXPLICIT_OPT_IN',
        jurisdiction: el('jurisdictionSelect') ? el('jurisdictionSelect').value : 'GLOBAL',
        authSource: el('authSourceInput') ? el('authSourceInput').value : 'owner_csv_consent_attestation',
        smeFilter: {
          filterSmeOnly: Boolean(el('filterSmeOnly') && el('filterSmeOnly').checked),
          filterExcludePersonal: Boolean(el('filterExcludePersonal') && el('filterExcludePersonal').checked),
          filterExcludeGov: Boolean(el('filterExcludeGov') && el('filterExcludeGov').checked),
          filterExcludeEcommerce: Boolean(el('filterExcludeEcommerce') && el('filterExcludeEcommerce').checked),
          filterExcludePortal: Boolean(el('filterExcludePortal') && el('filterExcludePortal').checked),
          filterExcludeLarge: Boolean(el('filterExcludeLarge') && el('filterExcludeLarge').checked),
          filterIncludeReview: Boolean(el('filterIncludeReview') && el('filterIncludeReview').checked),
          customSmeDomains: el('customSmeDomains') ? el('customSmeDomains').value : '',
          customExcludeDomains: el('customExcludeDomains') ? el('customExcludeDomains').value : ''
        }
      },
      abTest: {
        enabled: Boolean(el('abEnabled') && el('abEnabled').checked),
        campaignId: el('abCampaignId') ? el('abCampaignId').value : 'camp_sme_ab_v1',
        splitRatio: el('abSplitRatio') ? Number(el('abSplitRatio').value || 50) : 50,
        subjectB: el('abSubjectB') ? el('abSubjectB').value : '',
        preheaderB: el('abPreheaderB') ? el('abPreheaderB').value : '',
        bodyB: el('abBodyB') ? el('abBodyB').value : ''
      },
      deliverability: {
        spamChecklistProvider: el('spamChecklistProvider') ? el('spamChecklistProvider').value : 'AUTO',
        spamOptApplyGmail: Boolean(!el('spamOptApplyGmail') || el('spamOptApplyGmail').checked),
        spamOptApplyResend: Boolean(!el('spamOptApplyResend') || el('spamOptApplyResend').checked),
        spamOptEmbedInlineCid: Boolean(!el('spamOptEmbedInlineCid') || el('spamOptEmbedInlineCid').checked),
        spamOptAutoCalmPromo: Boolean(!el('spamOptAutoCalmPromo') || el('spamOptAutoCalmPromo').checked),
        spamOptOwnerApprovedBrand: Boolean(!el('spamOptOwnerApprovedBrand') || el('spamOptOwnerApprovedBrand').checked),
        spamOptAutoAlignReplyTo: Boolean(el('spamOptAutoAlignReplyTo') && el('spamOptAutoAlignReplyTo').checked),
        spamOptLightweightGmail: Boolean(el('spamOptLightweightGmail') && el('spamOptLightweightGmail').checked),
        spamOptLightweightResend: Boolean(el('spamOptLightweightResend') && el('spamOptLightweightResend').checked),
        spamOptBlockHighRisk: Boolean(!el('spamOptBlockHighRisk') || el('spamOptBlockHighRisk').checked),
        emailMimeContentMode: el('emailMimeContentMode') ? el('emailMimeContentMode').value : 'GMAIL_NATIVE_HTML'
      },
      gmail: {
        dispatchMode: el('gmailDispatchMode') ? el('gmailDispatchMode').value : 'GMAIL_WEB_COMPOSE_ASSISTED',
        webComposeBatchSize: el('webComposeBatchSize') ? Number(el('webComposeBatchSize').value || 1) : 1,
        webComposeIncludeSignedUnsub: !el('webComposeIncludeSignedUnsub') || Boolean(el('webComposeIncludeSignedUnsub').checked),
        webComposePacer: {
          minSec: el('webComposePacerMinSec') ? Number(el('webComposePacerMinSec').value || 60) : 60,
          maxSec: el('webComposePacerMaxSec') ? Number(el('webComposePacerMaxSec').value || 180) : 180,
          breakEvery: el('webComposePacerBreakEvery') ? Number(el('webComposePacerBreakEvery').value || 6) : 6,
          breakMin: el('webComposePacerBreakMin') ? Number(el('webComposePacerBreakMin').value || 6) : 6,
          windowEnabled: !el('webComposePacerWindowEnabled') || Boolean(el('webComposePacerWindowEnabled').checked),
          startHour: el('webComposePacerStartHour') ? Number(el('webComposePacerStartHour').value || 9) : 9,
          endHour: el('webComposePacerEndHour') ? Number(el('webComposePacerEndHour').value || 19) : 19,
          autoOnTabClose: !el('webComposePacerAutoOnTabClose') || Boolean(el('webComposePacerAutoOnTabClose').checked)
        },
        sendingMode: el('gmailSendingMode') ? el('gmailSendingMode').value : 'SINGLE_ACCOUNT',
        scheduleMode: el('gmailScheduleMode') ? el('gmailScheduleMode').value : 'DISTRIBUTED_MULTI_DAY',
        replyTo: el('gmailReplyTo') ? el('gmailReplyTo').value : '',
        physicalAddress: el('gmailPhysicalAddress') ? el('gmailPhysicalAddress').value : '',
        selfTestRecipient: el('gmailSelfTestRecipient') ? el('gmailSelfTestRecipient').value : '',
        selectedAccountIds: Array.from(selectedGmailAccountIds),
        domainConfig: {
          brandDomain: el('gmailBrandDomainInput') ? el('gmailBrandDomainInput').value.trim() : '',
          unsubscribeBaseUrl: el('gmailCustomUnsubBaseInput') ? el('gmailCustomUnsubBaseInput').value.trim() : '',
          defaultDisplayName: el('gmailUnifiedDisplayNameInput') ? el('gmailUnifiedDisplayNameInput').value.trim() : '',
          fallbackToDefaultIfDnsPending: !el('gmailUnsubFallbackCheck') || Boolean(el('gmailUnsubFallbackCheck').checked)
        }
      },
      resend: {
        realTestRecipient: el('realTestRecipient') ? el('realTestRecipient').value : '',
        testRecipient: el('testRecipient') ? el('testRecipient').value : 'delivered@resend.dev',
        secondWaveCutoffHours: el('secondWaveCutoffHours') ? Number(el('secondWaveCutoffHours').value || 24) : 24
      }
    };
  }

  function applyFullCampaignSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return false;
    const t = snap.template || {};
    for (const id of ids) {
      if (el(id) && typeof t[id] === 'string') el(id).value = t[id];
    }
    importedHtmlLayout = typeof t.importedHtmlLayout === 'string' ? t.importedHtmlLayout : '';
    if (el('htmlLayoutBanner')) el('htmlLayoutBanner').style.display = importedHtmlLayout ? '' : 'none';
    if (el('loadRemoteImages')) el('loadRemoteImages').checked = Boolean(t.loadRemoteImages);
    const pe = t.previewEdits && typeof t.previewEdits === 'object' ? t.previewEdits : null;
    previewEditorState.htmlPreviewCustomEdited = Boolean(pe ? pe.htmlPreviewCustomEdited && importedHtmlLayout : importedHtmlLayout);
    previewEditorState.gmailTextCustomEdited = Boolean(pe && pe.gmailTextCustomEdited);
    previewEditorState.customTextSubject = (pe && pe.gmailTextCustomEdited && typeof pe.customTextSubject === 'string') ? pe.customTextSubject : '';
    previewEditorState.customTextBody = (pe && pe.gmailTextCustomEdited && typeof pe.customTextBody === 'string') ? pe.customTextBody : '';
    previewEditorState.leftChangedWhileTextEdited = false;
    if (previewEditorState.gmailTextCustomEdited) {
      if (el('gmailTextPreviewSubject')) el('gmailTextPreviewSubject').value = previewEditorState.customTextSubject;
      if (el('gmailTextPreviewBody')) el('gmailTextPreviewBody').value = previewEditorState.customTextBody;
    }

    const rec = snap.recipients || {};
    if (el('recipientCsv') && typeof rec.recipientCsv === 'string') el('recipientCsv').value = rec.recipientCsv;
    if (el('optOutList') && typeof rec.optOutList === 'string') el('optOutList').value = rec.optOutList;
    if (el('lawfulBasisSelect') && rec.lawfulBasis) el('lawfulBasisSelect').value = rec.lawfulBasis;
    if (el('jurisdictionSelect') && rec.jurisdiction) el('jurisdictionSelect').value = rec.jurisdiction;
    if (el('authSourceInput') && typeof rec.authSource === 'string') el('authSourceInput').value = rec.authSource;
    const sf = rec.smeFilter || {};
    for (const cid of ['filterSmeOnly', 'filterExcludePersonal', 'filterExcludeGov', 'filterExcludeEcommerce', 'filterExcludePortal', 'filterExcludeLarge', 'filterIncludeReview']) {
      if (el(cid) && typeof sf[cid] === 'boolean') el(cid).checked = sf[cid];
    }
    if (el('customSmeDomains') && typeof sf.customSmeDomains === 'string') el('customSmeDomains').value = sf.customSmeDomains;
    if (el('customExcludeDomains') && typeof sf.customExcludeDomains === 'string') el('customExcludeDomains').value = sf.customExcludeDomains;

    const ab = snap.abTest || {};
    if (el('abEnabled')) el('abEnabled').checked = Boolean(ab.enabled);
    if (el('abCampaignId') && typeof ab.campaignId === 'string') el('abCampaignId').value = ab.campaignId;
    if (el('abSplitRatio') && ab.splitRatio !== undefined) el('abSplitRatio').value = String(ab.splitRatio);
    if (el('abSubjectB') && typeof ab.subjectB === 'string') el('abSubjectB').value = ab.subjectB;
    if (el('abPreheaderB') && typeof ab.preheaderB === 'string') el('abPreheaderB').value = ab.preheaderB;
    if (el('abBodyB') && typeof ab.bodyB === 'string') el('abBodyB').value = ab.bodyB;

    const d = snap.deliverability || {};
    if (el('spamChecklistProvider') && d.spamChecklistProvider) el('spamChecklistProvider').value = d.spamChecklistProvider;
    const setPair = (idA, idB, valBool) => {
      if (typeof valBool !== 'boolean') return;
      if (el(idA)) el(idA).checked = valBool;
      if (el(idB)) el(idB).checked = valBool;
    };
    setPair('spamOptApplyGmail', 'gmailAutoSpamOpt', d.spamOptApplyGmail);
    if (el('spamOptApplyResend') && typeof d.spamOptApplyResend === 'boolean') el('spamOptApplyResend').checked = d.spamOptApplyResend;
    setPair('spamOptEmbedInlineCid', 'gmailEmbedInlineCid', d.spamOptEmbedInlineCid);
    setPair('spamOptAutoCalmPromo', 'gmailAutoCalmPromo', d.spamOptAutoCalmPromo);
    if (el('spamOptOwnerApprovedBrand') && typeof d.spamOptOwnerApprovedBrand === 'boolean') el('spamOptOwnerApprovedBrand').checked = d.spamOptOwnerApprovedBrand;
    setPair('spamOptAutoAlignReplyTo', 'gmailAutoAlignReplyTo', d.spamOptAutoAlignReplyTo);
    setPair('spamOptLightweightGmail', 'gmailLightweightHtml', d.spamOptLightweightGmail);
    if (el('spamOptLightweightResend') && typeof d.spamOptLightweightResend === 'boolean') el('spamOptLightweightResend').checked = d.spamOptLightweightResend;
    setPair('spamOptBlockHighRisk', 'gmailBlockHighRiskSpam', d.spamOptBlockHighRisk);
    if (el('emailMimeContentMode') && d.emailMimeContentMode) el('emailMimeContentMode').value = d.emailMimeContentMode;

    if (el('prodCampaignIdInput') && snap.campaignId) el('prodCampaignIdInput').value = snap.campaignId;
    if (el('fullCampaignNameInput') && snap.name) el('fullCampaignNameInput').value = snap.name;

    const g = snap.gmail || {};
    if (el('gmailDispatchMode') && g.dispatchMode) el('gmailDispatchMode').value = g.dispatchMode;
    if (el('webComposeBatchSize') && g.webComposeBatchSize) el('webComposeBatchSize').value = String(g.webComposeBatchSize);
    if (el('webComposeIncludeSignedUnsub') && typeof g.webComposeIncludeSignedUnsub === 'boolean') el('webComposeIncludeSignedUnsub').checked = g.webComposeIncludeSignedUnsub;
    if (g.webComposePacer && typeof g.webComposePacer === 'object') {
      const p = g.webComposePacer;
      if (el('webComposePacerMinSec') && p.minSec) el('webComposePacerMinSec').value = String(p.minSec);
      if (el('webComposePacerMaxSec') && p.maxSec) el('webComposePacerMaxSec').value = String(p.maxSec);
      if (el('webComposePacerBreakEvery') && p.breakEvery) el('webComposePacerBreakEvery').value = String(p.breakEvery);
      if (el('webComposePacerBreakMin') && p.breakMin) el('webComposePacerBreakMin').value = String(p.breakMin);
      if (el('webComposePacerWindowEnabled') && typeof p.windowEnabled === 'boolean') el('webComposePacerWindowEnabled').checked = p.windowEnabled;
      if (el('webComposePacerStartHour') && p.startHour !== undefined) el('webComposePacerStartHour').value = String(p.startHour);
      if (el('webComposePacerEndHour') && p.endHour !== undefined) el('webComposePacerEndHour').value = String(p.endHour);
      if (el('webComposePacerAutoOnTabClose') && typeof p.autoOnTabClose === 'boolean') el('webComposePacerAutoOnTabClose').checked = p.autoOnTabClose;
    }
    if (el('gmailSendingMode') && g.sendingMode) el('gmailSendingMode').value = g.sendingMode;
    if (el('gmailScheduleMode') && g.scheduleMode) el('gmailScheduleMode').value = g.scheduleMode;
    if (el('gmailReplyTo') && typeof g.replyTo === 'string') el('gmailReplyTo').value = g.replyTo;
    if (el('gmailPhysicalAddress') && typeof g.physicalAddress === 'string') el('gmailPhysicalAddress').value = g.physicalAddress;
    if (el('gmailSelfTestRecipient') && typeof g.selfTestRecipient === 'string') el('gmailSelfTestRecipient').value = g.selfTestRecipient;
    if (Array.isArray(g.selectedAccountIds)) {
      selectedGmailAccountIds.clear();
      for (const aid of g.selectedAccountIds) selectedGmailAccountIds.add(String(aid));
    }
    if (g.domainConfig && typeof g.domainConfig === 'object') {
      if (el('gmailBrandDomainInput') && typeof g.domainConfig.brandDomain === 'string') el('gmailBrandDomainInput').value = g.domainConfig.brandDomain;
      if (el('gmailCustomUnsubBaseInput') && typeof g.domainConfig.unsubscribeBaseUrl === 'string') el('gmailCustomUnsubBaseInput').value = g.domainConfig.unsubscribeBaseUrl;
      if (el('gmailUnifiedDisplayNameInput') && typeof g.domainConfig.defaultDisplayName === 'string') el('gmailUnifiedDisplayNameInput').value = g.domainConfig.defaultDisplayName;
      if (el('gmailUnsubFallbackCheck') && typeof g.domainConfig.fallbackToDefaultIfDnsPending === 'boolean') el('gmailUnsubFallbackCheck').checked = g.domainConfig.fallbackToDefaultIfDnsPending;
    }

    const rCfg = snap.resend || {};
    if (el('realTestRecipient') && typeof rCfg.realTestRecipient === 'string') el('realTestRecipient').value = rCfg.realTestRecipient;
    if (el('testRecipient') && rCfg.testRecipient) el('testRecipient').value = rCfg.testRecipient;
    if (el('secondWaveCutoffHours') && rCfg.secondWaveCutoffHours !== undefined) el('secondWaveCutoffHours').value = String(rCfg.secondWaveCutoffHours);

    // Fail-closed safety invariant: ALWAYS reset live-send consent & explicit approval checkboxes on campaign load!
    for (const approvalId of ['consentAttest', 'consentAttestProd', 'webComposeConsentCheck', 'realTestConsentCheck', 'gmailSelfTestConsent', 'gmailHygieneConfirm', 'gmailProviderSwitchConfirm']) {
      if (el(approvalId)) el(approvalId).checked = false;
    }

    if (el('emailProviderSelect') && (snap.provider === 'GMAIL' || snap.provider === 'RESEND')) {
      el('emailProviderSelect').value = snap.provider;
      syncProviderPanelVisibility(false);
    }
    updateActiveProviderNote();
    if (typeof updateWebComposeRecipientSummaryUI === 'function') updateWebComposeRecipientSummaryUI();
    render();
    return true;
  }

  async function loadSavedFullCampaigns() {
    const localList = await loadFullCampaignsLocalMirror();
    savedFullCampaigns = localList;
    renderFullCampaignSelect();
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const r = await callBg({ action: 'LIST_SAVED_CAMPAIGNS', sidecarPort, sidecarToken }, { timeoutMs: 20000 });
        if (r?.ok && Array.isArray(r.data?.campaigns)) {
          const byId = new Map();
          for (const c of r.data.campaigns) if (c && c.id) byId.set(c.id, c);
          for (const c of localList) if (c && c.id && !byId.has(c.id)) byId.set(c.id, c);
          savedFullCampaigns = Array.from(byId.values()).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
          saveFullCampaignsLocalMirror(savedFullCampaigns);
          renderFullCampaignSelect();
        }
      }
    } catch (_) {}
  }

  if (el('btnSaveFullCampaign')) {
    el('btnSaveFullCampaign').onclick = async () => {
      const statusEl = el('fullCampaignStatus');
      const nameInput = el('fullCampaignNameInput') ? el('fullCampaignNameInput').value.trim() : '';
      const existingMatch = nameInput ? savedFullCampaigns.find(c => String(c.name || '').trim().toLowerCase() === nameInput.toLowerCase()) : null;
      const snap = collectFullCampaignSnapshot(nameInput, existingMatch ? existingMatch.id : '');
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      let persistedTarget = '로컬 브라우저 저장소';
      try {
        const r = await callBg({ action: 'SAVE_FULL_CAMPAIGN', sidecarPort, sidecarToken, payload: snap });
        if (r?.ok && r.data?.ok && Array.isArray(r.data.campaigns)) {
          savedFullCampaigns = r.data.campaigns;
          persistedTarget = 'Sidecar NTFS 보안 파일 + 브라우저 백업';
        } else {
          savedFullCampaigns = [snap, ...savedFullCampaigns.filter(c => c.id !== snap.id)].slice(0, 100);
        }
      } catch (_) {
        savedFullCampaigns = [snap, ...savedFullCampaigns.filter(c => c.id !== snap.id)].slice(0, 100);
      }
      saveFullCampaignsLocalMirror(savedFullCampaigns);
      renderFullCampaignSelect(snap.id);
      if (statusEl) {
        const csvLines = snap.recipients.recipientCsv ? snap.recipients.recipientCsv.split(/\r?\n/).filter(l => l.trim()).length : 0;
        statusEl.textContent = `✅ 캠페인 "${snap.name}" 저장 완료 (${persistedTarget} · 공급자: ${snap.provider} · CSV ${csvLines}줄 · 모든 설정 포함).`;
      }
    };
  }

  if (el('btnLoadFullCampaign')) {
    el('btnLoadFullCampaign').onclick = () => {
      const statusEl = el('fullCampaignStatus');
      const selId = el('fullCampaignSelect') ? el('fullCampaignSelect').value : '';
      const found = savedFullCampaigns.find(c => c.id === selId);
      if (!found) {
        if (statusEl) statusEl.textContent = '⚠️ 먼저 불러올 저장된 캠페인을 선택하세요.';
        return;
      }
      applyFullCampaignSnapshot(found);
      if (statusEl) {
        statusEl.textContent = `📥 캠페인 "${found.name}" 불러오기 완료 (공급자: ${found.provider} · 발송 전 최종 동의 체크박스는 안전을 위해 해제됨 — 확인 후 발송하세요).`;
      }
    };
  }

  if (el('btnDeleteFullCampaign')) {
    el('btnDeleteFullCampaign').onclick = async () => {
      const statusEl = el('fullCampaignStatus');
      const selId = el('fullCampaignSelect') ? el('fullCampaignSelect').value : '';
      const found = savedFullCampaigns.find(c => c.id === selId);
      if (!found) {
        if (statusEl) statusEl.textContent = '⚠️ 삭제할 캠페인을 먼저 선택하세요.';
        return;
      }
      if (typeof window.confirm === 'function' && !window.confirm(`저장된 캠페인 "${found.name}"을(를) 삭제할까요?`)) return;
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      try {
        await callBg({ action: 'DELETE_SAVED_CAMPAIGN', sidecarPort, sidecarToken, payload: { id: selId } });
      } catch (_) {}
      savedFullCampaigns = savedFullCampaigns.filter(c => c.id !== selId);
      saveFullCampaignsLocalMirror(savedFullCampaigns);
      renderFullCampaignSelect();
      if (statusEl) statusEl.textContent = `🗑️ 캠페인 "${found.name}"이(가) 삭제되었습니다.`;
    };
  }

  if (el('btnExportFullCampaignJson')) {
    el('btnExportFullCampaignJson').onclick = () => {
      const snap = collectFullCampaignSnapshot();
      const safeFile = String(snap.name || 'xpider-campaign').replace(/[^A-Za-z0-9가-힣._-]+/g, '_').slice(0, 48) || 'xpider-campaign';
      download(`xpider-campaign-${safeFile}.json`, 'application/json;charset=utf-8', JSON.stringify(snap, null, 2));
      if (el('fullCampaignStatus')) {
        el('fullCampaignStatus').textContent = `📤 전체 캠페인 JSON 파일 저장됨 (xpider-campaign-${safeFile}.json · 시크릿/토큰 제외됨).`;
      }
    };
  }

  if (el('btnImportFullCampaignJson') && el('importFullCampaignFile')) {
    el('btnImportFullCampaignJson').onclick = () => { el('importFullCampaignFile').click(); };
    el('importFullCampaignFile').onchange = async () => {
      const f = el('importFullCampaignFile').files && el('importFullCampaignFile').files[0];
      el('importFullCampaignFile').value = '';
      if (!f) return;
      const statusEl = el('fullCampaignStatus');
      try {
        const txt = await f.text();
        const parsed = JSON.parse(txt);
        if (!parsed || typeof parsed !== 'object' || !parsed.template) {
          throw new Error('유효한 XPIDER 전체 캠페인 JSON 파일이 아닙니다.');
        }
        applyFullCampaignSnapshot(parsed);
        if (statusEl) statusEl.textContent = `📂 캠페인 파일("${f.name}") 불러오기 완료 — [💾 현재 캠페인 통째로 저장]으로 보관 목록에도 저장할 수 있습니다.`;
      } catch (err) {
        if (statusEl) statusEl.textContent = `❌ 캠페인 JSON 불러오기 실패: ${err?.message || 'PARSE_ERROR'}`;
      }
    };
  }

  // ===== RC14/RC15: Multi-Account Gmail Native Web Compose Safe Campaign Controller (Default Gmail Method) =====
  let webComposeAccountsCache = [];
  const selectedWebComposeAccountIds = new Set();
  let webComposeAccountsInitialized = false;
  let lastWebComposeStatus = null;

  function parseQuickRecipientsToCsv(rawText) {
    const items = String(rawText || '')
      .split(/[\r\n,;]+/)
      .map(s => s.trim())
      .filter(s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s));
    if (items.length === 0) return { csv: '', count: 0 };
    return {
      csv: 'email,name\n' + items.map(e => `${e},`).join('\n'),
      count: items.length
    };
  }

  function resolveWebComposeRecipientSource() {
    const base = buildSyncPayloadAndSig();
    const csvRaw = String(base.payload?.csvText || '').trim();
    const csvMatches = csvRaw.match(/[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}/g) || [];
    const quickRaw = el('webComposeQuickRecipient') ? el('webComposeQuickRecipient').value.trim() : '';
    const quick = parseQuickRecipientsToCsv(quickRaw);
    const consentOk = Boolean(
      (el('webComposeConsentCheck') && el('webComposeConsentCheck').checked)
      || (el('consentAttest') && el('consentAttest').checked)
      || (el('consentAttestProd') && el('consentAttestProd').checked)
    );
    const useQuick = csvMatches.length === 0 && quick.count > 0;
    const effectiveCsv = useQuick ? quick.csv : csvRaw;
    const effectiveCount = useQuick ? quick.count : csvMatches.length;
    return {
      sidecarPort: base.sidecarPort,
      sidecarToken: base.sidecarToken,
      payload: {
        ...base.payload,
        csvText: effectiveCsv,
        consentAttested: consentOk
      },
      csvCount: csvMatches.length,
      quickCount: quick.count,
      effectiveCount,
      sourceLabel: useQuick ? `빠른 수신자 입력 ${quick.count}명` : (csvMatches.length > 0 ? `수신자 CSV ${csvMatches.length}명` : '미입력 (0명)'),
      consentOk
    };
  }

  function updateWebComposeRecipientSummaryUI() {
    const box = el('webComposeRecipientSummary');
    if (!box) return;
    try {
      const src = resolveWebComposeRecipientSource();
      const acctCount = webComposeAccountsCache.filter(a => a.active && selectedWebComposeAccountIds.has(a.id)).length;
      if (src.effectiveCount > 0) {
        box.style.background = '#f0fdf4';
        box.style.borderColor = '#86efac';
        box.textContent = `✅ 발송 대상 준비됨: ${src.sourceLabel} · 선택 발신 계정 ${acctCount}/${webComposeAccountsCache.length}개 · 권한 체크: ${src.consentOk ? '✅ 완료' : '⚠️ 미체크 (아래 노란색 체크박스 체크 필요)'}`;
      } else {
        box.style.background = '#fff7ed';
        box.style.borderColor = '#fdba74';
        box.textContent = `⚠️ 발송할 수신자 0명: 상단 [수신자 목록 CSV]에 이메일을 입력하거나 바로 아래 [빠른 수신자 직접 입력] 칸에 테스트/발송할 이메일을 입력하세요. (선택 발신 계정 ${acctCount}/${webComposeAccountsCache.length}개)`;
      }
    } catch (_) {}
  }

  function syncWebComposeConsentPair(fromEl, toEl) {
    if (!fromEl || !toEl) return;
    fromEl.addEventListener('change', () => {
      toEl.checked = fromEl.checked;
      updateWebComposeRecipientSummaryUI();
    });
  }
  syncWebComposeConsentPair(el('webComposeConsentCheck'), el('consentAttest'));
  syncWebComposeConsentPair(el('consentAttest'), el('webComposeConsentCheck'));
  if (el('webComposeQuickRecipient')) el('webComposeQuickRecipient').addEventListener('input', updateWebComposeRecipientSummaryUI);
  if (el('recipientCsv')) el('recipientCsv').addEventListener('input', updateWebComposeRecipientSummaryUI);

  let lastChromeProxyStatus = null;

  async function refreshChromeProxyWarningForGmail() {
    const warnBox = el('webComposeProxyWarning');
    const warnTxt = el('webComposeProxyWarningText');
    try {
      const r = await callBg({ action: 'GET_CHROME_PROXY_STATUS' }, { timeoutMs: 4000 });
      lastChromeProxyStatus = r || null;
      if (!warnBox || !warnTxt) return r;
      if (r?.ok && r.proxyActive && (r.relayBroken || r.isLocalRelay)) {
        warnBox.style.display = 'block';
        warnBox.className = r.relayBroken ? 'status-box status-error' : 'status-box status-blocked';
        warnTxt.textContent = r.relayBroken
          ? `🚨 [차단 원인 감지] 현재 Chrome 브라우저가 XPIDER Privacy Relay(${r.proxyHost || '127.0.0.1:18988'})에 묶여 있으며 상위 프록시 오류(${r.relayReason || '502 Bad Gateway'}) 때문에 Gmail(mail.google.com)이 "사이트에 연결할 수 없음"으로 차단됩니다!\n• 아래 [🔓 브라우저 프록시 해제 (Gmail 직접 연결로 전환)] 버튼을 1회 클릭하시면 즉시 Gmail 작성창이 정상 열립니다.`
          : `⚠️ 현재 Chrome 브라우저가 프록시(${r.proxyHost})를 경유 중입니다. Gmail 웹 발송은 일반 직접 연결이 계정 보안 경고 예방에 더 안전합니다. 필요 시 아래 버튼으로 해제하세요.`;
      } else {
        warnBox.style.display = 'none';
      }
      return r;
    } catch (_) {
      return null;
    }
  }

  if (el('btnRecheckChromeProxyForGmail')) {
    el('btnRecheckChromeProxyForGmail').onclick = refreshChromeProxyWarningForGmail;
  }
  if (el('btnReleaseChromeProxyForGmail')) {
    el('btnReleaseChromeProxyForGmail').onclick = async () => {
      const qBox = el('webComposeQueueStatus');
      try {
        const r = await callBg({ action: 'RELEASE_CHROME_PROXY_FOR_GMAIL_WEB' }, { timeoutMs: 6000 });
        if (!r?.ok) {
          if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 브라우저 프록시 해제 불가: ${r?.message || r?.reason || r?.error || '-'}`; }
          return;
        }
        await refreshChromeProxyWarningForGmail();
        if (qBox) {
          qBox.className = 'status-box status-success';
          qBox.textContent = '🔓 브라우저 프록시를 해제하고 일반 직접 연결(DIRECT)로 전환했습니다! 이제 [✉️ 2단계: Gmail 작성창 열기] 또는 아래 [🔁 다시 열기] 버튼을 눌러주세요.';
        }
      } catch (err) {
        if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 프록시 해제 오류: ${err?.message || String(err)}`; }
      }
    };
  }

  function syncGmailDispatchModeUI() {
    const mode = el('gmailDispatchMode') ? el('gmailDispatchMode').value : 'GMAIL_WEB_COMPOSE_ASSISTED';
    const isWeb = mode !== 'GMAIL_API_OAUTH';
    if (el('gmailWebComposePanel')) el('gmailWebComposePanel').style.display = isWeb ? '' : 'none';
    if (el('gmailApiOAuthSubPanel')) el('gmailApiOAuthSubPanel').style.display = isWeb ? 'none' : '';
    if (isWeb) {
      updateWebComposeRecipientSummaryUI();
      refreshChromeProxyWarningForGmail();
      refreshGmailWebComposeStatus();
    }
  }
  if (el('gmailDispatchMode')) {
    el('gmailDispatchMode').addEventListener('change', syncGmailDispatchModeUI);
  }

  function renderWebComposeStatus(st) {
    if (!st || typeof st !== 'object') return;
    lastWebComposeStatus = st;
    webComposeAccountsCache = Array.isArray(st.accounts) ? st.accounts : [];
    const q = st.queue || {};
    const c = q.counts || {};

    // Fix multi-account initialization: on first load select ALL active accounts (not just account #1!)
    if (!webComposeAccountsInitialized && webComposeAccountsCache.length > 0) {
      for (const a of webComposeAccountsCache) {
        if (a.active) selectedWebComposeAccountIds.add(a.id);
      }
      webComposeAccountsInitialized = true;
    } else {
      // Remove any deleted account IDs from selection set
      const validIds = new Set(webComposeAccountsCache.map(a => a.id));
      for (const id of Array.from(selectedWebComposeAccountIds)) {
        if (!validIds.has(id)) selectedWebComposeAccountIds.delete(id);
      }
    }

    const poolBadge = el('webComposePoolBadge');
    if (poolBadge) {
      poolBadge.textContent = `등록 계정: ${webComposeAccountsCache.length}개 · 오늘 잔여 ${q.totalRemainingToday || 0}/${q.totalDailyCapacity || 0}통`;
    }
    if (el('gmailDispatchMode')?.value !== 'GMAIL_API_OAUTH' && el('gmailProviderStatusBadge')) {
      el('gmailProviderStatusBadge').textContent = webComposeAccountsCache.length > 0
        ? `✉️ 웹 작성창 ${webComposeAccountsCache.length}개 계정 · 잔여 ${q.totalRemainingToday || 0}통`
        : '✉️ 웹 작성창 (계정 등록 필요)';
    }

    const acctBox = el('webComposeAccountsList');
    if (acctBox) {
      acctBox.textContent = '';
      if (webComposeAccountsCache.length === 0) {
        acctBox.className = 'status-box status-idle';
        acctBox.textContent = '등록된 웹 발송 계정이 없습니다. Chrome에 로그인된 본인 구글 계정을 1개 이상 등록하세요.';
      } else {
        acctBox.className = 'status-box status-success';
        for (const a of webComposeAccountsCache) {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;padding:5px 4px;border-bottom:1px solid #e2e8f0;font-size:12px;';

          const left = document.createElement('label');
          left.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;flex:1;min-width:220px;';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = selectedWebComposeAccountIds.has(a.id);
          cb.onchange = () => {
            if (cb.checked) selectedWebComposeAccountIds.add(a.id);
            else selectedWebComposeAccountIds.delete(a.id);
            updateWebComposeRecipientSummaryUI();
          };
          const stageLabel = a.warmupStage === 'ESTABLISHED' ? '숙성' : (a.warmupStage === 'WARMING' ? '안정화' : '워밍업');
          const slotTag = Number.isInteger(a.chromeSlotIndex) ? `u/${a.chromeSlotIndex}` : '자동전환';
          const stateStr = a.cooldownUntilIso
            ? `🛑 보호쿨다운(~${a.cooldownUntilIso.slice(11, 16)}Z)`
            : (a.permittedNow ? '✅ 준비됨' : `⏳ ${a.waitReason || '대기'}`);
          const info = document.createElement('span');
          info.textContent = `${a.label ? `[${a.label}] ` : ''}${a.email} (${a.type === 'workspace_paid' ? 'Workspace' : '개인'}·${stageLabel}·${slotTag}) · 1분 ${a.sent1m}/${a.capPerMinute} · 1시간 ${a.sent1h}/${a.capPerHour} · 24h ${a.sent24h}/${a.cap24h} · 간격 ${a.minSpacingSec}초 · ${stateStr}`;
          left.appendChild(cb);
          left.appendChild(info);

          const rightCtrl = document.createElement('div');
          rightCtrl.style.cssText = 'display:flex;align-items:center;gap:4px;flex-wrap:wrap;';

          const stageSel = document.createElement('select');
          stageSel.style.cssText = 'width:auto;padding:2px 4px;font-size:11px;';
          stageSel.setAttribute('data-warmup-select', '1');
          stageSel.title = '계정 숙성·워밍업 단계 변경 (일일·시간당 안전 한도 즉시 반영)';
          const isWs = a.type === 'workspace_paid';
          const stageOpts = isWs
            ? [
                ['NEW_WARMUP', '워밍업 (일 40통)'],
                ['WARMING', '안정화 (일 100통)'],
                ['ESTABLISHED', '숙성 (일 300통)']
              ]
            : [
                ['NEW_WARMUP', '워밍업 (일 15통)'],
                ['WARMING', '안정화 (일 30통)'],
                ['ESTABLISHED', '숙성 (일 80통)']
              ];
          for (const [sv, stxt] of stageOpts) {
            const opt = document.createElement('option');
            opt.value = sv;
            opt.textContent = stxt;
            stageSel.appendChild(opt);
          }
          stageSel.value = (a.warmupStage === 'WARMING' || a.warmupStage === 'ESTABLISHED') ? a.warmupStage : 'NEW_WARMUP';
          stageSel.onchange = async () => {
            const { sidecarPort, sidecarToken } = getSidecarConfig();
            const nextStage = stageSel.value;
            await callBg({
              action: 'SAVE_GMAIL_WEB_COMPOSE_ACCOUNT',
              sidecarPort,
              sidecarToken,
              payload: {
                email: a.email,
                label: a.label,
                warmupStage: nextStage,
                chromeSlotIndex: Number.isInteger(a.chromeSlotIndex) ? a.chromeSlotIndex : null,
                active: a.active
              }
            });
            refreshGmailWebComposeStatus();
          };
          rightCtrl.appendChild(stageSel);

          const slotSel = document.createElement('select');
          slotSel.style.cssText = 'width:auto;padding:2px 4px;font-size:11px;';
          slotSel.title = 'Chrome 멀티로그인 슬롯 번호 (비우면 Google AccountChooser 자동 전환)';
          const autoOpt = document.createElement('option');
          autoOpt.value = '';
          autoOpt.textContent = '자동전환';
          slotSel.appendChild(autoOpt);
          for (let si = 0; si <= 10; si++) {
            const opt = document.createElement('option');
            opt.value = String(si);
            opt.textContent = `u/${si}`;
            slotSel.appendChild(opt);
          }
          slotSel.value = Number.isInteger(a.chromeSlotIndex) ? String(a.chromeSlotIndex) : '';
          slotSel.onchange = async () => {
            const { sidecarPort, sidecarToken } = getSidecarConfig();
            const nextSlot = slotSel.value === '' ? null : Number(slotSel.value);
            await callBg({
              action: 'SAVE_GMAIL_WEB_COMPOSE_ACCOUNT',
              sidecarPort,
              sidecarToken,
              payload: { email: a.email, label: a.label, warmupStage: a.warmupStage, chromeSlotIndex: nextSlot, active: a.active }
            });
            refreshGmailWebComposeStatus();
          };
          rightCtrl.appendChild(slotSel);

          if (a.accountCheckUrl && isOfficialGmailTabUrl(a.accountCheckUrl)) {
            const chkBtn = document.createElement('button');
            chkBtn.type = 'button';
            chkBtn.style.cssText = 'padding:2px 7px;font-size:11px;';
            chkBtn.textContent = '🔍 계정 확인';
            chkBtn.title = '이 계정이 현재 Chrome 프로필에 로그인되어 있는지 열고 /mail/u/N/ 슬롯 번호 확인';
            chkBtn.onclick = () => openExternalOfficialTab(a.accountCheckUrl, { active: true });
            rightCtrl.appendChild(chkBtn);
          }

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.style.cssText = 'padding:2px 7px;font-size:11px;';
          delBtn.textContent = '🗑️ 삭제';
          delBtn.onclick = async () => {
            const { sidecarPort, sidecarToken } = getSidecarConfig();
            selectedWebComposeAccountIds.delete(a.id);
            await callBg({ action: 'DELETE_GMAIL_WEB_COMPOSE_ACCOUNT', sidecarPort, sidecarToken, payload: { accountId: a.id } });
            refreshGmailWebComposeStatus();
          };
          rightCtrl.appendChild(delBtn);

          row.appendChild(left);
          row.appendChild(rightCtrl);
          acctBox.appendChild(row);
        }
      }
    }

    const qBox = el('webComposeQueueStatus');
    if (qBox) {
      if (q.enforcementPaused || q.paused) {
        qBox.className = 'status-box status-blocked';
        qBox.textContent = [
          `🛑 [계정 보호 일시중지 활성] 사유: ${q.pauseReason || 'PAUSED_BY_OPERATOR'}`,
          `• 경고 계정은 24시간 보호 쿨다운 + 일일 한도 50% 자동 감속이 적용되며, 타 계정으로 자동 우회하지 않습니다.`,
          `• 원인 확인 후 [▶️ 일시중지 해제]를 눌러 재개하세요.`
        ].join('\n');
      } else if ((c.total || 0) === 0) {
        qBox.className = 'status-box status-idle';
        qBox.textContent = `대기 중: 등록 계정 ${webComposeAccountsCache.length}개(일일 합산 안전 상한 ${q.totalDailyCapacity || 0}통) · 수신자(위 CSV 또는 빠른 입력)와 [필수] 적법 발송 권한 체크 후 파란색 [✉️ 2단계: Gmail 작성창 열기]를 누르세요.`;
      } else {
        qBox.className = (c.OPERATOR_CONFIRMED_SENT || 0) > 0 ? 'status-box status-success' : 'status-box status-idle';
        qBox.textContent = [
          `📊 [웹 작성창 캠페인: ${q.campaignId || 'default'}] 상태: ${c.PENDING === 0 && c.COMPOSE_OPENED === 0 ? '✅ 완료' : '🟢 안전 진행 가능'}`,
          `• 총 ${c.total || 0}명 | 대기(PENDING): ${c.PENDING || 0} | 작성창 열림(확인대기): ${c.COMPOSE_OPENED || 0} | 발송완료(운영자확인): ${c.OPERATOR_CONFIRMED_SENT || 0} | 건너뜀: ${c.SKIPPED_BY_OPERATOR || 0}`,
          `• 교차차단 제외: ${c.SKIPPED_SUPPRESSED_CROSS_PROVIDER || 0} | 기발송 제외: ${c.ALREADY_SENT_IDEMPOTENT || 0} | 예상 분산 소요일: ${q.estimatedDays || 0}일 (오늘 잔여 ${q.totalRemainingToday || 0}/${q.totalDailyCapacity || 0}통)`,
          `• 고지: ${st.honestDisclaimer || ''}`
        ].join('\n');
      }
    }

    const awaitBox = el('webComposeAwaitingList');
    if (awaitBox) {
      awaitBox.textContent = '';
      const opened = Array.isArray(q.openedAwaitingConfirm) ? q.openedAwaitingConfirm : [];
      for (const item of opened) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border:1px solid #93c5fd;border-radius:6px;background:#eff6ff;font-size:12px;';
        const lbl = document.createElement('span');
        lbl.textContent = `✉️ 작성창 열림: ${item.fromAccountMasked} → ${item.toMasked} (Gmail 탭에서 보내기 후 완료 클릭)`;
        const btns = document.createElement('div');
        btns.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;';

        if (item.composeUrl && isOfficialGmailTabUrl(item.composeUrl)) {
          const reopenBtn = document.createElement('button');
          reopenBtn.type = 'button';
          reopenBtn.style.cssText = 'padding:2px 8px;font-size:11px;';
          reopenBtn.textContent = '🔁 다시 열기';
          reopenBtn.onclick = () => {
            openExternalOfficialTab(item.composeUrl, { active: true });
          };
          btns.appendChild(reopenBtn);
        }

        const revertBtn = document.createElement('button');
        revertBtn.type = 'button';
        revertBtn.style.cssText = 'padding:2px 8px;font-size:11px;';
        revertBtn.textContent = '↩️ 대기 복구';
        revertBtn.onclick = async () => {
          const { sidecarPort, sidecarToken } = getSidecarConfig();
          await callBg({ action: 'MARK_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId: item.entryId, result: 'REVERT_TO_PENDING' } });
          refreshGmailWebComposeStatus();
        };
        btns.appendChild(revertBtn);

        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.style.cssText = 'padding:2px 8px;font-size:11px;';
        okBtn.textContent = '✅ 발송 완료';
        okBtn.onclick = async () => {
          const { sidecarPort, sidecarToken } = getSidecarConfig();
          await callBg({ action: 'MARK_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId: item.entryId, result: 'OPERATOR_CONFIRMED_SENT' } });
          refreshGmailWebComposeStatus();
        };

        const skipBtn = document.createElement('button');
        skipBtn.type = 'button';
        skipBtn.style.cssText = 'padding:2px 8px;font-size:11px;';
        skipBtn.textContent = '⏭️ 건너뛰기';
        skipBtn.onclick = async () => {
          const { sidecarPort, sidecarToken } = getSidecarConfig();
          await callBg({ action: 'MARK_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId: item.entryId, result: 'SKIPPED_BY_OPERATOR' } });
          refreshGmailWebComposeStatus();
        };

        btns.appendChild(okBtn);
        btns.appendChild(skipBtn);
        row.appendChild(lbl);
        row.appendChild(btns);
        awaitBox.appendChild(row);
      }
    }
    updateWebComposeRecipientSummaryUI();
    if (typeof renderWebComposeLiveMonitor === 'function') renderWebComposeLiveMonitor(st);
  }

  async function refreshGmailWebComposeStatus() {
    try {
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({ action: 'GET_GMAIL_WEB_COMPOSE_STATUS', sidecarPort, sidecarToken }, { timeoutMs: 20000 });
      if (r?.ok && r.data?.ok) renderWebComposeStatus(r.data);
    } catch (_) {}
  }

  if (el('btnSaveWebComposeAccount')) {
    el('btnSaveWebComposeAccount').onclick = async () => {
      const emailEl = el('webComposeAccountEmail');
      const labelEl = el('webComposeAccountLabel');
      const stageEl = el('webComposeWarmupStage');
      const slotEl = el('webComposeChromeSlot');
      const email = emailEl ? emailEl.value.trim() : '';
      const qBox = el('webComposeQueueStatus');
      if (!email) {
        if (qBox) { qBox.className = 'status-box status-blocked'; qBox.textContent = '⚠️ 등록할 본인 소유 Gmail/Workspace 이메일을 입력하세요.'; }
        return;
      }
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const rawSlot = slotEl ? slotEl.value : '';
      const r = await callBg({
        action: 'SAVE_GMAIL_WEB_COMPOSE_ACCOUNT',
        sidecarPort,
        sidecarToken,
        payload: {
          email,
          label: labelEl ? labelEl.value.trim() : '',
          warmupStage: stageEl ? stageEl.value : 'NEW_WARMUP',
          chromeSlotIndex: rawSlot === '' ? null : Number(rawSlot),
          active: true
        }
      });
      if (!r?.ok || !r.data?.ok) {
        if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 계정 등록 실패: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`; }
        return;
      }
      if (emailEl) emailEl.value = '';
      if (labelEl) labelEl.value = '';
      const added = (r.data.accounts || []).find(a => a.email === email.toLowerCase());
      if (added) {
        selectedWebComposeAccountIds.add(added.id);
        webComposeAccountsInitialized = true;
      }
      refreshGmailWebComposeStatus();
    };
  }

  async function prepareWebComposeQueueAction() {
    const qBox = el('webComposeQueueStatus');
    try {
      const src = resolveWebComposeRecipientSource();
      const v = values();
      const selectedIds = Array.from(selectedWebComposeAccountIds);
      if (webComposeAccountsCache.length === 0) {
        if (qBox) { qBox.className = 'status-box status-blocked'; qBox.textContent = '⚠️ 등록된 발신 계정이 없습니다. 먼저 위 1)에서 본인 소유 Google 계정을 1개 이상 등록하세요.'; }
        if (el('webComposeAccountEmail')) el('webComposeAccountEmail').focus();
        return { ok: false, reason: 'NO_ACTIVE_WEB_COMPOSE_ACCOUNTS' };
      }
      if (selectedIds.length === 0) {
        if (qBox) { qBox.className = 'status-box status-blocked'; qBox.textContent = '⚠️ 위 발신 계정 목록에서 사용할 계정을 1개 이상 체크하세요.'; }
        return { ok: false, reason: 'NO_SELECTED_ACCOUNTS' };
      }
      if (src.effectiveCount === 0) {
        if (qBox) {
          qBox.className = 'status-box status-blocked';
          qBox.textContent = '⚠️ 발송할 수신자 이메일이 없습니다!\n• 상단 [수신자 목록 CSV]에 수신자 목록을 붙여넣거나,\n• 바로 위 [빠른 수신자 직접 입력] 칸에 테스트/발송할 이메일(예: test@gmail.com)을 입력한 뒤 다시 눌러주세요.';
        }
        if (el('webComposeQuickRecipient')) el('webComposeQuickRecipient').focus();
        return { ok: false, reason: 'NO_VALID_RECIPIENTS' };
      }
      if (!src.consentOk) {
        if (qBox) {
          qBox.className = 'status-box status-blocked';
          qBox.textContent = '⚠️ 바로 위 노란색 박스 [[필수] 적법한 발송 권한 확인] 체크박스를 먼저 체크한 뒤 눌러주세요.';
        }
        if (el('webComposeConsentCheck')) el('webComposeConsentCheck').focus();
        return { ok: false, reason: 'CONSENT_ATTESTATION_REQUIRED' };
      }
      if (qBox) { qBox.className = 'status-box status-loading'; qBox.textContent = `⏳ ${src.sourceLabel} 기준 교차 공급자 수신거부 제외, 동의 검증 및 다계정 고정 배정 계산 중...`; }
      const r = await callBg({
        action: 'PREPARE_GMAIL_WEB_COMPOSE_QUEUE',
        sidecarPort: src.sidecarPort,
        sidecarToken: src.sidecarToken,
        payload: {
          ...src.payload,
          selectedAccountIds: selectedIds,
          physicalAddress: getEffectivePhysicalAddress(v),
          includeSignedUnsubscribeUrl: !el('webComposeIncludeSignedUnsub') || Boolean(el('webComposeIncludeSignedUnsub').checked)
        }
      });
      if (!r?.ok || !r.data?.ok) {
        if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 다계정 큐 배정 실패: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`; }
        return { ok: false, reason: r?.data?.reason || r?.error || 'PREPARE_FAILED' };
      }
      renderWebComposeStatus(r.data.status);
      const pendingCnt = r.data.status?.queue?.counts?.PENDING || 0;
      if (pendingCnt === 0 && qBox) {
        qBox.className = 'status-box status-blocked';
        qBox.textContent = `⚠️ 큐 배정 결과 발송 대기(PENDING) 대상이 0명입니다 (모두 수신거부 차단 목록 또는 동일 캠페인 기발송 제외됨).\n` + qBox.textContent;
      }
      return { ok: true, status: r.data.status, pendingCount: pendingCnt };
    } catch (err) {
      studioDebugLog('ERROR', 'WEB_COMPOSE', 'PREPARE_EXCEPTION', { message: err?.message || String(err) });
      if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 큐 배정 중 오류: ${err?.message || String(err)}`; }
      return { ok: false, reason: 'PREPARE_EXCEPTION' };
    }
  }

  if (el('btnPrepareWebComposeQueue')) {
    el('btnPrepareWebComposeQueue').onclick = prepareWebComposeQueueAction;
  }

  async function openNextWebComposeBatchAction(opts = {}) {
    const qBox = el('webComposeQueueStatus');
    try {
      const px = await refreshChromeProxyWarningForGmail();
      if (px?.ok && px.proxyActive && px.relayBroken) {
        if (qBox) {
          qBox.className = 'status-box status-error';
          qBox.textContent = `🚨 현재 Chrome 프록시(${px.proxyHost || '127.0.0.1:18988'})가 오류(${px.relayReason || '502 Bad Gateway'}) 상태라 Gmail 페이지가 열리지 않습니다.\n• 바로 위 빨간 박스의 [🔓 브라우저 프록시 해제 (Gmail 직접 연결로 전환)] 버튼을 먼저 누른 뒤 다시 시도해 주세요.`;
        }
        if (el('btnReleaseChromeProxyForGmail')) el('btnReleaseChromeProxyForGmail').focus();
        return { ok: false, reason: 'PROXY_BROKEN' };
      }
      const qCounts = lastWebComposeStatus?.queue?.counts || {};
      const openedNow = lastWebComposeStatus?.queue?.openedAwaitingConfirm || [];
      // If queue is empty (not prepared yet), seamlessly auto-prepare FIRST so clicking the big blue button works in 1 click!
      if ((qCounts.total || 0) === 0 || ((qCounts.PENDING || 0) === 0 && openedNow.length === 0)) {
        const src = resolveWebComposeRecipientSource();
        if (src.effectiveCount > 0 || (qCounts.total || 0) === 0) {
          const prep = await prepareWebComposeQueueAction();
          if (!prep.ok || prep.pendingCount === 0) return { ok: false, reason: prep.reason || 'NO_PENDING' };
        }
      }

      const v = values();
      const customTextEdited = Boolean(previewEditorState.gmailTextCustomEdited);
      const subj = getEffectiveSubjectForProvider(v, 'GMAIL');
      if (!subj) {
        if (qBox) { qBox.className = 'status-box status-blocked'; qBox.textContent = '⚠️ 먼저 좌측 에디터 또는 Gmail 텍스트 미리보기에서 이메일 제목(Subject)을 입력해 주세요.'; }
        if (el('subject')) el('subject').focus();
        return { ok: false, reason: 'SUBJECT_REQUIRED' };
      }
      const spamFlags = getGmailSpamOptFlags();
      const batchSize = opts.forceBatchSize ? Number(opts.forceBatchSize) : (el('webComposeBatchSize') ? Number(el('webComposeBatchSize').value || 1) : 1);
      const includeSignedUnsubscribeUrl = !el('webComposeIncludeSignedUnsub') || Boolean(el('webComposeIncludeSignedUnsub').checked);
      const { sidecarPort, sidecarToken } = getSidecarConfig();
      if (qBox) { qBox.className = 'status-box status-loading'; qBox.textContent = '⏳ 안전 한도·발송 간격·수신거부 대조 후 공식 Gmail 웹 작성창 준비 중...'; }
      const r = await callBg({
        action: 'NEXT_GMAIL_WEB_COMPOSE_BATCH',
        sidecarPort,
        sidecarToken,
        payload: {
          subject: subj,
          html: getEffectiveHtmlForProvider(v, 'GMAIL'),
          text: getEffectiveTextForProvider(v, 'GMAIL'),
          displayName: v.senderDisplayName || v.company || v.brand || '',
          physicalAddress: getEffectivePhysicalAddress(v),
          maxBatch: batchSize,
          autoCalmPromoToTextStyle: customTextEdited ? false : (spamFlags.autoCalmPromoToTextStyle !== false),
          customEditedPlainText: customTextEdited,
          includeSignedUnsubscribeUrl
        }
      });
      if (!r?.ok || !r.data?.ok) {
        if (r?.data?.status) renderWebComposeStatus(r.data.status);
        if (qBox) {
          qBox.className = 'status-box status-blocked';
          qBox.textContent = `⏳ 안전 대기/차단: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`;
        }
        return { ok: false, reason: r?.data?.reason || r?.error || 'WAIT_OR_BLOCKED', nextPermittedExecutionAt: r?.data?.nextPermittedExecutionAt || null };
      }
      const items = Array.isArray(r.data.issued) ? r.data.issued : [];
      let openedTabs = 0;
      items.forEach((item, idx) => {
        if (item && isOfficialGmailTabUrl(item.composeUrl)) {
          if (openExternalOfficialTab(item.composeUrl, {
            active: idx === 0,
            onCreated: (tab) => {
              if (tab && typeof tab.id === 'number') openedComposeTabMap.set(tab.id, item.entryId);
            }
          })) openedTabs++;
        }
      });
      if (r.data.status) renderWebComposeStatus(r.data.status);
      if (qBox) {
        if (items.length > 0) {
          const summary = items.map(i => `${i.fromAccountMasked} → ${i.toMasked}`).join(', ');
          qBox.className = 'status-box status-success';
          qBox.textContent = `✉️ 공식 Gmail 웹 작성창 ${openedTabs}건 열림 (${summary})\n• 열린 Gmail 탭에서 내용 확인 후 보내기(Ctrl+Enter)를 누르고, 탭을 닫거나(Ctrl+W) 여기로 돌아와 [✅ 3단계: 방금 연 메일 발송 완료 & 다음 열기]를 누르세요.\n` + qBox.textContent;
        } else {
          const awaiting = r.data.status?.queue?.openedAwaitingConfirm || [];
          qBox.className = awaiting.length > 0 ? 'status-box status-blocked' : 'status-box status-success';
          const note = awaiting.length > 0
            ? `✉️ 이미 열린 Gmail 작성창 ${awaiting.length}건이 발송 확인 대기 중입니다. 열린 Gmail 탭에서 보내기(Ctrl+Enter) 후 탭을 닫거나 [✅ 3단계: 방금 연 메일 발송 완료 & 다음 열기]를 누르세요.`
            : `ℹ️ ${r.data.message || '대기 중인 수신자가 없습니다 (모든 항목 처리 완료 또는 큐 미배정).'}`;
          qBox.textContent = note + '\n' + qBox.textContent;
        }
      }
      return { ok: true, issued: items, done: Boolean(r.data.done), status: r.data.status };
    } catch (err) {
      studioDebugLog('ERROR', 'WEB_COMPOSE', 'OPEN_BATCH_EXCEPTION', { message: err?.message || String(err) });
      if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ Gmail 작성창 열기 오류: ${err?.message || String(err)}`; }
      return { ok: false, reason: 'OPEN_BATCH_EXCEPTION' };
    }
  }

  if (el('btnOpenNextWebComposeBatch')) {
    el('btnOpenNextWebComposeBatch').onclick = openNextWebComposeBatchAction;
  }

  if (el('btnConfirmOpenedAndNextCompose')) {
    el('btnConfirmOpenedAndNextCompose').onclick = async () => {
      const qBox = el('webComposeQueueStatus');
      try {
        const opened = lastWebComposeStatus?.queue?.openedAwaitingConfirm || [];
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        if (opened.length === 0) {
          if (qBox) {
            qBox.className = 'status-box status-blocked';
            qBox.textContent = '⚠️ 먼저 [✉️ 2단계: Gmail 작성창 열기]로 작성창을 연 뒤, Gmail에서 보내기를 완료하고 이 버튼을 눌러주세요.';
          }
          return;
        }
        for (const item of opened) {
          await callBg({ action: 'MARK_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId: item.entryId, result: 'OPERATOR_CONFIRMED_SENT' } });
        }
        await refreshGmailWebComposeStatus();
        await openNextWebComposeBatchAction();
      } catch (err) {
        if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 발송 완료 기록 오류: ${err?.message || String(err)}`; }
      }
    };
  }

  if (el('btnCopyRichHtmlForGmailCompose')) {
    el('btnCopyRichHtmlForGmailCompose').onclick = async () => {
      const v = values();
      const htmlStr = getEffectiveHtmlForProvider(v, 'GMAIL');
      const plainStr = getEffectiveTextForProvider(v, 'GMAIL');
      const qBox = el('webComposeQueueStatus');
      try {
        if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem === 'function') {
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/html': new Blob([htmlStr], { type: 'text/html' }),
              'text/plain': new Blob([plainStr], { type: 'text/plain' })
            })
          ]);
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(plainStr);
        }
        if (qBox) {
          qBox.className = 'status-box status-success';
          qBox.textContent = '📋 이미지·서식이 포함된 본문을 클립보드에 복사했습니다. 열린 Gmail 작성창 본문에 붙여넣기(Ctrl+V)하시면 Google이 이미지를 네이티브로 첨부합니다.';
        }
      } catch (err) {
        if (qBox) {
          qBox.className = 'status-box status-blocked';
          qBox.textContent = `⚠️ 클립보드 복사 실패: ${err?.message || 'CLIPBOARD_ERROR'}`;
        }
      }
    };
  }

  if (el('btnReportWebComposeWarningPause')) {
    el('btnReportWebComposeWarningPause').onclick = async () => {
      stopWebComposePacer('계정 경고 감지로 자동 페이싱 즉시 중지됨');
      const qBox = el('webComposeQueueStatus');
      try {
        const opened = lastWebComposeStatus?.queue?.openedAwaitingConfirm || [];
        const firstAcct = opened[0]?.accountId || Array.from(selectedWebComposeAccountIds)[0] || webComposeAccountsCache[0]?.id || '';
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const r = await callBg({
          action: 'MARK_GMAIL_WEB_COMPOSE_ITEM',
          sidecarPort,
          sidecarToken,
          payload: {
            entryId: opened[0]?.entryId || '',
            accountId: firstAcct,
            result: 'ACCOUNT_WARNING_PAUSE',
            warningNote: 'OWNER_REPORTED_GMAIL_LIMIT_OR_WARNING'
          }
        });
        if (r?.data?.status) renderWebComposeStatus(r.data.status);
        else if (qBox) { qBox.className = 'status-box status-blocked'; qBox.textContent = `🛑 일시중지 요청 결과: ${r?.data?.message || r?.error || '완료'}`; }
      } catch (err) {
        if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 일시중지 처리 오류: ${err?.message || String(err)}`; }
      }
    };
  }

  if (el('btnResumeWebComposeQueue')) {
    el('btnResumeWebComposeQueue').onclick = async () => {
      const qBox = el('webComposeQueueStatus');
      try {
        if (typeof window.confirm === 'function' && !window.confirm('계정 보호 일시중지를 해제할까요? (경고가 발생했던 계정은 24시간 보호 쿨다운 및 50% 감속이 유지됩니다.)')) return;
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const r = await callBg({
          action: 'PAUSE_GMAIL_WEB_COMPOSE_QUEUE',
          sidecarPort,
          sidecarToken,
          payload: { paused: false, clearEnforcement: true }
        });
        if (r?.data?.status) renderWebComposeStatus(r.data.status);
      } catch (err) {
        if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 일시중지 해제 오류: ${err?.message || String(err)}`; }
      }
    };
  }

  // ===== RC17: Live Full-List Monitor & Human-Pattern Randomized Interval Pacer (Zero DOM Scraping / Human Ctrl+Enter) =====
  const openedComposeTabMap = new Map(); // numeric tabId -> entryId (uses chrome.tabs.onRemoved only; zero mail.google.com permission)
  const webComposePacer = {
    running: false,
    inFlight: false,
    timerId: null,
    nextOpenAtMs: 0,
    sentSinceBreak: 0,
    isRestBreak: false,
    lastDelaySec: 0,
    phase: 'IDLE',
    lastNote: ''
  };

  function formatCountdownSec(totalSec) {
    const s = Math.max(0, Math.ceil(Number(totalSec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}시간 ${m}분 ${r}초`;
    if (m > 0) return `${m}분 ${r}초`;
    return `${r}초`;
  }

  function formatStatusBadgeText(status) {
    switch (status) {
      case 'PENDING': return '⏳ 대기';
      case 'COMPOSE_OPENED': return '✉️ 작성창 열림';
      case 'OPERATOR_CONFIRMED_SENT': return '✅ 발송 완료';
      case 'SKIPPED_BY_OPERATOR': return '⏭️ 건너뜀';
      case 'SKIPPED_SUPPRESSED_CROSS_PROVIDER': return '🚫 수신거부 제외';
      case 'ALREADY_SENT_IDEMPOTENT': return '♻️ 기발송 제외';
      case 'SKIPPED_NO_CONSENT': return '⚠️ 미동의 제외';
      default: return status || '-';
    }
  }

  let lastMonitorAutoRefreshMs = 0;

  function renderWebComposeAccountGauges(st) {
    if (!st || typeof st !== 'object') return;
    const accounts = Array.isArray(st.accounts) ? st.accounts : [];
    const gauges = el('webComposeAccountGauges');
    if (!gauges) return;
    const nowMs = Date.now();
    let expiredWaitDetected = false;
    gauges.textContent = '';
    for (const a of accounts) {
      const pct = a.cap24h > 0 ? Math.min(100, Math.round((a.sent24h / a.cap24h) * 100)) : 0;
      const waitMs = a.nextPermittedAt ? Math.max(0, Date.parse(a.nextPermittedAt) - nowMs) : 0;
      const coolMs = a.cooldownUntilIso ? Math.max(0, Date.parse(a.cooldownUntilIso) - nowMs) : 0;
      if ((!a.permittedNow && waitMs <= 0) || (a.cooldownUntilIso && coolMs <= 0)) {
        expiredWaitDetected = true;
      }
      const waitTxt = (a.cooldownUntilIso && coolMs > 0)
        ? `🛑 보호쿨다운 (${formatCountdownSec(coolMs / 1000)} 남음)`
        : ((a.permittedNow || waitMs <= 0) ? '🟢 즉시 발송 가능' : `⏳ ${a.waitReason || '간격 대기'} (${formatCountdownSec(waitMs / 1000)} 후)`);
      const card = document.createElement('div');
      card.style.cssText = 'padding:5px 8px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;font-size:11px;';
      const top = document.createElement('div');
      top.style.cssText = 'display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;';
      const left = document.createElement('span');
      left.textContent = `${a.label ? `[${a.label}] ` : ''}${a.maskedEmail} · 1분 ${a.sent1m}/${a.capPerMinute} · 1시간 ${a.sent1h}/${a.capPerHour} · 24h ${a.sent24h}/${a.cap24h} (${pct}%)`;
      const right = document.createElement('span');
      right.textContent = waitTxt;
      top.appendChild(left);
      top.appendChild(right);
      const barWrap = document.createElement('div');
      barWrap.style.cssText = 'height:5px;background:#e2e8f0;border-radius:4px;margin-top:4px;overflow:hidden;';
      const bar = document.createElement('div');
      bar.style.cssText = `height:100%;width:${pct}%;background:${pct >= 90 ? '#ef4444' : (pct >= 65 ? '#f59e0b' : '#16a34a')};`;
      barWrap.appendChild(bar);
      card.appendChild(top);
      card.appendChild(barWrap);
      gauges.appendChild(card);
    }
    // Auto re-fetch Sidecar status once cooldown reaches 0s so 1m/1h/24h counters flip immediately to ready!
    if (expiredWaitDetected && (nowMs - lastMonitorAutoRefreshMs) >= 3000) {
      lastMonitorAutoRefreshMs = nowMs;
      refreshGmailWebComposeStatus();
    }
  }

  function renderWebComposeLiveMonitor(st) {
    if (!st || typeof st !== 'object') return;
    const q = st.queue || {};
    const c = q.counts || {};
    const entries = Array.isArray(q.entriesPreview) ? q.entriesPreview : [];

    const hdr = el('webComposeLiveMonitorHeader');
    if (hdr) {
      hdr.textContent = `전체 ${c.total || 0}건 · 완료 ${c.OPERATOR_CONFIRMED_SENT || 0} · 열림 ${c.COMPOSE_OPENED || 0} · 대기 ${c.PENDING || 0} · 오늘 잔여 ${q.totalRemainingToday || 0}/${q.totalDailyCapacity || 0}통`;
    }

    renderWebComposeAccountGauges(st);

    const tbody = el('webComposeLiveListBody');
    if (!tbody) return;
    tbody.textContent = '';
    const filter = el('webComposeListFilter') ? el('webComposeListFilter').value : 'ALL';
    const filtered = entries.filter(e => {
      if (filter === 'ALL') return true;
      if (filter === 'SKIPPED') return e.status !== 'PENDING' && e.status !== 'COMPOSE_OPENED' && e.status !== 'OPERATOR_CONFIRMED_SENT';
      return e.status === filter;
    });

    if (filtered.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.style.cssText = 'padding:8px;color:#64748b;text-align:center;';
      td.textContent = entries.length === 0 ? '큐를 배정하면 전체 수신자별 발송 상태가 실시간으로 표시됩니다.' : '선택한 필터에 해당하는 수신자가 없습니다.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const rowItem of filtered) {
      const tr = document.createElement('tr');
      tr.style.cssText = rowItem.status === 'OPERATOR_CONFIRMED_SENT'
        ? 'background:#f0fdf4;'
        : (rowItem.status === 'COMPOSE_OPENED' ? 'background:#eff6ff;' : '');

      const mkTd = (txt) => {
        const td = document.createElement('td');
        td.style.cssText = 'padding:4px 6px;border-bottom:1px solid #f1f5f9;white-space:nowrap;';
        td.textContent = txt;
        return td;
      };
      const tsRaw = rowItem.confirmedAt || rowItem.openedAt || rowItem.updatedAt || '';
      const tsShort = tsRaw ? tsRaw.slice(11, 19) : '-';

      tr.appendChild(mkTd(String(rowItem.index)));
      tr.appendChild(mkTd(rowItem.toMasked || '-'));
      tr.appendChild(mkTd(rowItem.fromAccountMasked || '-'));
      tr.appendChild(mkTd(formatStatusBadgeText(rowItem.status)));
      tr.appendChild(mkTd(tsShort));

      const actTd = document.createElement('td');
      actTd.style.cssText = 'padding:4px 6px;border-bottom:1px solid #f1f5f9;display:flex;gap:3px;flex-wrap:wrap;';
      if (rowItem.status === 'COMPOSE_OPENED') {
        if (rowItem.composeUrl && isOfficialGmailTabUrl(rowItem.composeUrl)) {
          const bRe = document.createElement('button');
          bRe.type = 'button';
          bRe.style.cssText = 'padding:1px 6px;font-size:11px;';
          bRe.textContent = '🔁';
          bRe.title = '작성창 다시 열기';
          bRe.onclick = () => openExternalOfficialTab(rowItem.composeUrl, { active: true });
          actTd.appendChild(bRe);
        }
        const bRev = document.createElement('button');
        bRev.type = 'button';
        bRev.style.cssText = 'padding:1px 6px;font-size:11px;';
        bRev.textContent = '↩️';
        bRev.title = '대기 복구';
        bRev.onclick = async () => {
          const { sidecarPort, sidecarToken } = getSidecarConfig();
          await callBg({ action: 'MARK_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId: rowItem.entryId, result: 'REVERT_TO_PENDING' } });
          refreshGmailWebComposeStatus();
        };
        const bOk = document.createElement('button');
        bOk.type = 'button';
        bOk.style.cssText = 'padding:1px 6px;font-size:11px;';
        bOk.textContent = '✅';
        bOk.title = '발송 완료 기록';
        bOk.onclick = async () => {
          const { sidecarPort, sidecarToken } = getSidecarConfig();
          await callBg({ action: 'MARK_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId: rowItem.entryId, result: 'OPERATOR_CONFIRMED_SENT' } });
          webComposePacer.sentSinceBreak++;
          if (webComposePacer.running) scheduleNextHumanPacerDelay();
          refreshGmailWebComposeStatus();
        };
        const bSkip = document.createElement('button');
        bSkip.type = 'button';
        bSkip.style.cssText = 'padding:1px 6px;font-size:11px;';
        bSkip.textContent = '⏭️';
        bSkip.title = '건너뛰기';
        bSkip.onclick = async () => {
          const { sidecarPort, sidecarToken } = getSidecarConfig();
          await callBg({ action: 'MARK_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId: rowItem.entryId, result: 'SKIPPED_BY_OPERATOR' } });
          refreshGmailWebComposeStatus();
        };
        actTd.appendChild(bRev);
        actTd.appendChild(bOk);
        actTd.appendChild(bSkip);
      } else if (rowItem.reason) {
        const dash = document.createElement('span');
        dash.style.cssText = 'color:#94a3b8;font-size:10px;margin-right:4px;';
        dash.textContent = rowItem.reason;
        actTd.appendChild(dash);
      }
      const bDel = document.createElement('button');
      bDel.type = 'button';
      bDel.style.cssText = 'padding:1px 6px;font-size:11px;';
      bDel.textContent = '🗑️';
      bDel.title = '이 항목을 발송 큐 리스트에서 삭제';
      bDel.onclick = async () => {
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        await callBg({ action: 'REMOVE_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId: rowItem.entryId } });
        refreshGmailWebComposeStatus();
      };
      actTd.appendChild(bDel);
      tr.appendChild(actTd);
      tbody.appendChild(tr);
    }
  }

  function getPacerConfig() {
    const minSec = Math.max(30, Math.min(600, Number(el('webComposePacerMinSec')?.value || 60)));
    const maxSec = Math.max(minSec + 5, Math.min(900, Number(el('webComposePacerMaxSec')?.value || 180)));
    const breakEvery = Math.max(3, Math.min(30, Number(el('webComposePacerBreakEvery')?.value || 6)));
    const breakMin = Math.max(2, Math.min(45, Number(el('webComposePacerBreakMin')?.value || 6)));
    const windowEnabled = !el('webComposePacerWindowEnabled') || Boolean(el('webComposePacerWindowEnabled').checked);
    const startHour = Math.max(0, Math.min(23, Number(el('webComposePacerStartHour')?.value ?? 9)));
    const endHour = Math.max(1, Math.min(24, Number(el('webComposePacerEndHour')?.value ?? 19)));
    const autoOnTabClose = !el('webComposePacerAutoOnTabClose') || Boolean(el('webComposePacerAutoOnTabClose').checked);
    return { minSec, maxSec, breakEvery, breakMin, windowEnabled, startHour, endHour, autoOnTabClose };
  }

  function isWithinPacerDayWindow(cfg, nowDate = new Date()) {
    if (!cfg.windowEnabled) return true;
    const h = nowDate.getHours();
    if (cfg.startHour < cfg.endHour) return h >= cfg.startHour && h < cfg.endHour;
    return h >= cfg.startHour || h < cfg.endHour;
  }

  function scheduleNextHumanPacerDelay() {
    const cfg = getPacerConfig();
    const u = (Math.random() + Math.random()) / 2; // Human-like triangular distribution
    let delaySec = Math.round(cfg.minSec + u * (cfg.maxSec - cfg.minSec));
    let isBreak = false;
    if (webComposePacer.sentSinceBreak > 0 && webComposePacer.sentSinceBreak % cfg.breakEvery === 0) {
      delaySec = Math.round((cfg.breakMin * 60) * (0.8 + u * 0.5));
      isBreak = true;
    }
    webComposePacer.isRestBreak = isBreak;
    webComposePacer.lastDelaySec = delaySec;
    webComposePacer.nextOpenAtMs = Date.now() + delaySec * 1000;
    webComposePacer.phase = isBreak ? 'NATURAL_REST_BREAK' : 'RANDOM_INTERVAL_COUNTDOWN';
    renderWebComposePacerStatus();
  }

  function renderWebComposePacerStatus() {
    const box = el('webComposePacerStatus');
    if (!box) return;
    const cfg = getPacerConfig();
    const q = lastWebComposeStatus?.queue || {};
    const c = q.counts || {};
    if (!webComposePacer.running) {
      box.className = 'status-box status-idle';
      box.textContent = webComposePacer.lastNote
        ? `⏸️ 페이싱 중지됨: ${webComposePacer.lastNote}`
        : `페이싱 대기 중: [▶️ 랜덤 인터벌 자동 페이싱 시작]을 누르면 ${cfg.minSec}~${cfg.maxSec}초 랜덤 간격 · ${cfg.breakEvery}통마다 약 ${cfg.breakMin}분 휴식 · 일일 워밍업 한도에 맞춰 1건씩 Gmail 작성창을 열어드립니다.`;
      return;
    }
    const remSec = Math.max(0, Math.ceil((webComposePacer.nextOpenAtMs - Date.now()) / 1000));
    const header = `🟢 [사람 패턴 자동 페이싱 가동 중] 완료 ${c.OPERATOR_CONFIRMED_SENT || 0}/${c.total || 0} · 대기 ${c.PENDING || 0} · 오늘 잔여 ${q.totalRemainingToday || 0}/${q.totalDailyCapacity || 0}통`;
    if (webComposePacer.phase === 'WAITING_OPERATOR_SEND') {
      box.className = 'status-box status-success';
      box.textContent = `${header}\n• ✉️ 열린 Gmail 작성창에서 내용 검토 후 [Ctrl+Enter(보내기) → Ctrl+W(탭 닫기)] 또는 아래 [✅ 발송 완료]를 누르시면 다음 랜덤 인터벌 대기가 자동 시작됩니다. (봇 자동 클릭 미사용 · 계정 안전 보호)`;
    } else if (webComposePacer.phase === 'OUTSIDE_DAYTIME_WINDOW') {
      box.className = 'status-box status-blocked';
      box.textContent = `${header}\n• 🌙 발송 허용 시간대(${cfg.startHour}시~${cfg.endHour}시) 외 자동 대기 중입니다. 허용 시간대가 되면 자동으로 재개됩니다.`;
    } else if (webComposePacer.phase === 'DAILY_CAP_WAIT') {
      box.className = 'status-box status-blocked';
      box.textContent = `${header}\n• 🛡️ 계정 워밍업 일일/시간당/간격 안전 상한 보호 대기 중 — 다음 허용 시각까지 ${formatCountdownSec(remSec)} 남음 (자동 대기 · 타 계정 우회 금지)`;
    } else if (webComposePacer.phase === 'NATURAL_REST_BREAK') {
      box.className = 'status-box status-blocked';
      box.textContent = `${header}\n• ☕ 사람 패턴 자연 휴식 브레이크 중 (${cfg.breakEvery}통 주기) — 다음 Gmail 작성창까지 ${formatCountdownSec(remSec)} 남음`;
    } else {
      box.className = 'status-box status-loading';
      box.textContent = `${header}\n• ⏱️ 랜덤 인터벌 카운트다운 중 (${cfg.minSec}~${cfg.maxSec}초 범위 중 ${webComposePacer.lastDelaySec}초 선택) — 다음 Gmail 작성창까지 ${formatCountdownSec(remSec)} 남음`;
    }
  }

  function stopWebComposePacer(reasonNote = '') {
    webComposePacer.running = false;
    webComposePacer.phase = 'IDLE';
    webComposePacer.lastNote = reasonNote || '사용자가 일시중지했습니다.';
    if (webComposePacer.timerId) {
      clearInterval(webComposePacer.timerId);
      webComposePacer.timerId = null;
    }
    renderWebComposePacerStatus();
  }

  async function webComposePacerTick() {
    if (!webComposePacer.running) return;
    if (lastWebComposeStatus) renderWebComposeLiveMonitor(lastWebComposeStatus);
    if (webComposePacer.inFlight) { renderWebComposePacerStatus(); return; }

    const q = lastWebComposeStatus?.queue || {};
    const c = q.counts || {};
    if (q.enforcementPaused || q.paused) {
      stopWebComposePacer(q.pauseReason || '계정 보호 일시중지 활성');
      return;
    }
    const cfg = getPacerConfig();
    if (!isWithinPacerDayWindow(cfg, new Date())) {
      webComposePacer.phase = 'OUTSIDE_DAYTIME_WINDOW';
      renderWebComposePacerStatus();
      return;
    }
    if ((q.openedAwaitingConfirm || []).length > 0) {
      webComposePacer.phase = 'WAITING_OPERATOR_SEND';
      renderWebComposePacerStatus();
      return;
    }
    if ((c.total || 0) > 0 && (c.PENDING || 0) === 0) {
      stopWebComposePacer('✅ 전체 대기 수신자 발송 완료!');
      return;
    }
    if (Date.now() < webComposePacer.nextOpenAtMs) {
      renderWebComposePacerStatus();
      return;
    }

    webComposePacer.inFlight = true;
    try {
      const res = await openNextWebComposeBatchAction({ forceBatchSize: 1, fromPacer: true });
      if (!webComposePacer.running) return;
      if (res?.ok && Array.isArray(res.issued) && res.issued.length > 0) {
        webComposePacer.phase = 'WAITING_OPERATOR_SEND';
      } else if (res?.done) {
        stopWebComposePacer('✅ 전체 대기 수신자 발송 완료!');
      } else if (res?.nextPermittedExecutionAt) {
        const jitterMs = (5 + Math.floor(Math.random() * 15)) * 1000;
        webComposePacer.nextOpenAtMs = Math.max(Date.now() + 10000, Date.parse(res.nextPermittedExecutionAt) + jitterMs);
        webComposePacer.phase = 'DAILY_CAP_WAIT';
      } else if (res?.reason === 'PROXY_BROKEN' || res?.reason === 'CONSENT_ATTESTATION_REQUIRED' || res?.reason === 'NO_VALID_RECIPIENTS' || res?.reason === 'SUBJECT_REQUIRED') {
        stopWebComposePacer(`사전 확인 필요 (${res.reason})`);
      } else {
        // Fallback retry wait (30s)
        webComposePacer.nextOpenAtMs = Date.now() + 30000;
        webComposePacer.phase = 'DAILY_CAP_WAIT';
      }
      renderWebComposePacerStatus();
    } finally {
      webComposePacer.inFlight = false;
    }
  }

  if (el('btnStartWebComposePacer')) {
    el('btnStartWebComposePacer').onclick = async () => {
      const qCounts = lastWebComposeStatus?.queue?.counts || {};
      if ((qCounts.total || 0) === 0) {
        const prep = await prepareWebComposeQueueAction();
        if (!prep.ok || prep.pendingCount === 0) return;
      }
      const v = values();
      if (!(v.subject || '').trim()) {
        if (el('webComposePacerStatus')) { el('webComposePacerStatus').className = 'status-box status-blocked'; el('webComposePacerStatus').textContent = '⚠️ 먼저 좌측 에디터에 이메일 제목을 입력하세요.'; }
        return;
      }
      webComposePacer.running = true;
      webComposePacer.lastNote = '';
      webComposePacer.nextOpenAtMs = Date.now();
      webComposePacer.phase = 'RANDOM_INTERVAL_COUNTDOWN';
      if (webComposePacer.timerId) clearInterval(webComposePacer.timerId);
      webComposePacer.timerId = setInterval(webComposePacerTick, 1000);
      renderWebComposePacerStatus();
      await webComposePacerTick();
    };
  }

  if (el('btnStopWebComposePacer')) {
    el('btnStopWebComposePacer').onclick = () => stopWebComposePacer('운영자가 일시중지했습니다.');
  }
  if (el('webComposeListFilter')) {
    el('webComposeListFilter').addEventListener('change', () => { if (lastWebComposeStatus) renderWebComposeLiveMonitor(lastWebComposeStatus); });
  }
  if (el('btnRefreshWebComposeMonitor')) {
    el('btnRefreshWebComposeMonitor').onclick = refreshGmailWebComposeStatus;
  }

  if (el('btnResetWebComposeHistory')) {
    el('btnResetWebComposeHistory').onclick = async () => {
      const qBox = el('webComposeQueueStatus');
      const clearQuota = Boolean(el('webComposeResetQuotaAlso') && el('webComposeResetQuotaAlso').checked);
      const msg = clearQuota
        ? '마스터 보내기 히스토리를 초기화할까요?\n• 캠페인 중복 발송 방지 기록(ALREADY_SENT) + 현재 큐 + 로컬 1분/1시간/24시간 테스트 카운터가 모두 초기화됩니다.\n• 등록된 구글 계정과 수신거부(Opt-Out) 차단 원장은 안전하게 보존됩니다.'
        : '마스터 보내기 히스토리를 초기화할까요?\n• 캠페인 중복 발송 방지 기록(ALREADY_SENT)과 현재 큐가 초기화되어 리스트를 처음부터 다시 보낼 수 있습니다.\n• 등록된 구글 계정과 수신거부(Opt-Out) 차단 원장은 안전하게 보존됩니다.';
      if (typeof window.confirm === 'function' && !window.confirm(msg)) return;
      try {
        if (webComposePacer.running) stopWebComposePacer('마스터 히스토리 리셋으로 페이싱 중지됨');
        openedComposeTabMap.clear();
        webComposePacer.sentSinceBreak = 0;
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const r = await callBg({
          action: 'RESET_GMAIL_WEB_COMPOSE_HISTORY',
          sidecarPort,
          sidecarToken,
          payload: { confirmReset: true, clearQuotaCounters: clearQuota, clearQueue: true }
        });
        if (!r?.ok || !r.data?.ok) {
          if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 마스터 히스토리 리셋 실패: ${r?.data?.message || r?.data?.reason || r?.error || '-'}`; }
          return;
        }
        if (r.data.status) renderWebComposeStatus(r.data.status);
        if (qBox) {
          qBox.className = 'status-box status-success';
          qBox.textContent = `🧹 ${r.data.message}\n이제 [📋 1단계: 다계정 안전 큐 배정] 또는 [✉️ 2단계: Gmail 작성창 열기]를 눌러 처음부터 다시 시작하세요.`;
        }
      } catch (err) {
        if (qBox) { qBox.className = 'status-box status-error'; qBox.textContent = `❌ 마스터 히스토리 리셋 오류: ${err?.message || String(err)}`; }
      }
    };
  }

  // Always-on 1-second live cooldown countdown ticker (prevents frozen "(21초 후)" even when pacer is IDLE!)
  setInterval(() => {
    try {
      const panel = el('gmailWebComposePanel');
      if (!panel || panel.style.display === 'none' || !lastWebComposeStatus) return;
      renderWebComposeAccountGauges(lastWebComposeStatus);
    } catch (_) {}
  }, 1000);

  // Zero-DOM-scraping tab close listener (numeric tabId only): when operator presses Ctrl+Enter -> Ctrl+W on Gmail tab
  if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.onRemoved && typeof chrome.tabs.onRemoved.addListener === 'function') {
    chrome.tabs.onRemoved.addListener(async (closedTabId) => {
      if (!openedComposeTabMap.has(closedTabId)) return;
      const entryId = openedComposeTabMap.get(closedTabId);
      openedComposeTabMap.delete(closedTabId);
      const cfg = getPacerConfig();
      if (cfg.autoOnTabClose && entryId) {
        try {
          const { sidecarPort, sidecarToken } = getSidecarConfig();
          await callBg({ action: 'MARK_GMAIL_WEB_COMPOSE_ITEM', sidecarPort, sidecarToken, payload: { entryId, result: 'OPERATOR_CONFIRMED_SENT' } });
          webComposePacer.sentSinceBreak++;
          await refreshGmailWebComposeStatus();
          if (webComposePacer.running) {
            scheduleNextHumanPacerDelay();
          }
        } catch (_) {}
      } else {
        await refreshGmailWebComposeStatus();
      }
    });
  }

  // ===== RC23 / RC37: Clear Studio Version Label + GitHub Official Release Auto-Updater =====
  (() => {
    try {
      const lbl = el('studioVersionLabel');
      const meta = (typeof globalThis !== 'undefined' && globalThis.XPIDER_BUILD_META) ? globalThis.XPIDER_BUILD_META : null;
      if (!lbl || !meta || typeof meta !== 'object') return;
      const pkgVer = String(meta.packageVersion || '7.1.0').replace(/^v/i, '');
      const rc = String(meta.rcLabel || '').trim();
      const sha = String(meta.commitShort || '').trim();
      lbl.textContent = `v${pkgVer}${rc ? ` · ${rc}` : ''}${sha ? ` (${sha})` : ''}`;
      if (meta.builtAtUtc) lbl.title = `Built: ${meta.builtAtUtc} | Commit: ${meta.commitFull || sha || 'dev'}`;
    } catch (_) {}
  })();

  let lastCheckedUpdateInfo = null;

  if (el('btnCloseAppUpdateBar')) {
    el('btnCloseAppUpdateBar').onclick = () => {
      if (el('appUpdateBar')) el('appUpdateBar').style.display = 'none';
    };
  }

  if (el('btnCheckAppUpdate')) {
    el('btnCheckAppUpdate').onclick = async () => {
      const bar = el('appUpdateBar');
      const card = el('appUpdateCard');
      const txt = el('appUpdateStatusText');
      const instBtn = el('btnInstallAppUpdate');
      const relLink = el('appUpdateReleaseLink');
      if (bar) bar.style.display = 'block';
      if (card) card.className = 'app-update-card';
      if (txt) txt.textContent = '⏳ GitHub 공식 릴리스(goodkie/v-show)에서 XPIDER 최신 버전을 확인하는 중...';
      if (instBtn) instBtn.style.display = 'none';
      if (relLink) relLink.style.display = 'none';

      try {
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const r = await callBg({ action: 'CHECK_APP_UPDATE', sidecarPort, sidecarToken }, { timeoutMs: 20000 });
        if (!r?.ok || !r.data?.ok) {
          if (card) card.className = 'app-update-card err';
          if (txt) txt.textContent = `❌ 업데이트 확인 실패: ${r?.data?.message || r?.data?.reason || r?.error || 'SIDECAR_OR_NETWORK_ERROR'}`;
          return;
        }
        const d = r.data;
        lastCheckedUpdateInfo = d;
        const curLabel = d.current?.commitShort ? `v${d.current.packageVersion || '7.1.0'} (${d.current.commitShort})` : '알 수 없음';
        const lat = d.latest || {};
        const sizeMb = lat.setupAsset?.size ? `${(lat.setupAsset.size / (1024 * 1024)).toFixed(1)} MB` : '';
        if (relLink && lat.htmlUrl && /^https:\/\/github\.com\/goodkie\/v-show\//i.test(lat.htmlUrl)) {
          relLink.href = lat.htmlUrl;
          relLink.style.display = 'inline';
        }
        if (d.alreadyUpToDate) {
          if (card) card.className = 'app-update-card ok';
          if (txt) {
            txt.textContent = `✅ 현재 최신 버전이 설치되어 있습니다!\n• 설치 버전: ${curLabel} · GitHub 최신 릴리스: ${lat.tagName} (${lat.publishedAt ? lat.publishedAt.slice(0, 10) : '-'})`;
          }
          if (instBtn) {
            instBtn.textContent = '🔁 최신 버전 다시 다운로드 · 재설치';
            instBtn.style.display = 'inline-block';
          }
        } else {
          if (card) card.className = 'app-update-card';
          if (txt) {
            txt.textContent = [
              `🆕 새 버전이 발견되었습니다! (${curLabel} → ${lat.tagName})`,
              `• 설치 파일: ${lat.setupAsset?.name || '-'} ${sizeMb ? `(${sizeMb})` : ''} · 배포일: ${lat.publishedAt ? lat.publishedAt.slice(0, 10) : '-'}`,
              `• 안전 보장: SHA-256 체크섬 검증 통과 시에만 설치되며, 기존 API 키·Gmail OAuth·계정 목록·수신거부 원장은 100% 보존됩니다.`
            ].join('\n');
          }
          if (instBtn) {
            instBtn.textContent = `⬇️ ${lat.tagName} 다운로드 후 설치`;
            instBtn.style.display = 'inline-block';
          }
        }
      } catch (err) {
        if (card) card.className = 'app-update-card err';
        if (txt) txt.textContent = `❌ 업데이트 확인 예외: ${err?.message || String(err)}`;
      }
    };
  }

  if (el('btnInstallAppUpdate')) {
    el('btnInstallAppUpdate').onclick = async () => {
      const card = el('appUpdateCard');
      const txt = el('appUpdateStatusText');
      const instBtn = el('btnInstallAppUpdate');
      const targetTag = lastCheckedUpdateInfo?.latest?.tagName || '';
      const assetName = lastCheckedUpdateInfo?.latest?.setupAsset?.name || 'XPIDER_V7.1.0_SETUP.exe';
      const confirmMsg = `GitHub 공식 릴리스(${targetTag || '최신'})의 ${assetName} 파일을 다운로드하고 SHA-256 검증 후 설치할까요?\n\n• 기존 개인 API 키·Gmail OAuth·계정 목록·수신거부 원장(%LOCALAPPDATA%\\XPIDER\\Sidecar)은 100% 유지됩니다.\n• 설치 완료 후 chrome://extensions에서 XPIDER 새로고침(🔄)을 한 번 눌러 주세요.`;
      if (typeof window.confirm === 'function' && !window.confirm(confirmMsg)) return;

      if (instBtn) instBtn.disabled = true;
      if (card) card.className = 'app-update-card';
      if (txt) txt.textContent = `⏳ GitHub에서 ${assetName} 백그라운드 다운로드를 시작하는 중...`;

      try {
        const { sidecarPort, sidecarToken } = getSidecarConfig();
        const r = await callBg({
          action: 'INSTALL_APP_UPDATE',
          sidecarPort,
          sidecarToken,
          payload: { confirmInstall: true, tagName: targetTag, launchSilent: true, asyncMode: true }
        }, { timeoutMs: 35000 });
        if (!r?.ok || !r.data?.ok) {
          if (card) card.className = 'app-update-card err';
          if (txt) txt.textContent = `❌ 업데이트 다운로드/설치 실패: ${r?.data?.message || r?.data?.reason || r?.error || 'INSTALL_FAILED'}`;
          return;
        }
        const renderDone = (d) => {
          if (card) card.className = 'app-update-card ok';
          if (txt) {
            txt.textContent = [
              `✅ ${d.message || '최신 버전 설치를 시작했습니다!'}`,
              `• 검증된 SHA-256: ${String(d.verifiedSha256 || '').slice(0, 24)}...`,
              `• 설치 폴더: ${d.installDir || '%LOCALAPPDATA%\\XPIDER\\App'} (확장 폴더: ${d.extensionDir || ''})`,
              `• 다음 단계: 약 5초 후 Chrome의 chrome://extensions에서 XPIDER 확장을 새로고침(🔄)하거나 위 확장 폴더를 로드하세요.`
            ].join('\n');
          }
        };
        const d = r.data;
        if (d.asyncJob === true || d.status === 'INSTALL_JOB_STARTED' || d.status === 'INSTALL_JOB_IN_PROGRESS') {
          const hostingTier = String(r.updaterTier || r.debugTrace?.updaterTier || '').trim();
          const pollStartAt = Date.now();
          let consecutivePollFail = 0;
          let lastPhase = d.job?.phase || 'STARTING';
          let lastVerifiedSha = '';
          const fmt = (st) => {
            const pct = Number(st.percent || 0);
            const dlMb = st.downloadedBytes > 0 ? (st.downloadedBytes / (1024 * 1024)).toFixed(1) : '0.0';
            const totMb = st.totalBytes > 0 ? (st.totalBytes / (1024 * 1024)).toFixed(1) : '';
            const spd = st.speedKBps > 0 ? ` · ${st.speedKBps} KB/s` : '';
            if (st.phase === 'DOWNLOADING' && totMb) {
              return `⏳ ${st.assetName || assetName} 다운로드 중... ${pct}% (${dlMb} / ${totMb} MB${spd}) — 백그라운드 스트리밍 진행 중`;
            }
            return `⏳ ${st.message || `${assetName} 다운로드 및 SHA-256 무결성 검증 중...`}`;
          };
          if (d.job && txt) txt.textContent = fmt(d.job);
          while (Date.now() - pollStartAt < 930000) {
            await new Promise((res) => setTimeout(res, 1200));
            const pr = await callBg({
              action: 'GET_APP_UPDATE_INSTALL_STATUS',
              sidecarPort,
              sidecarToken,
              preferredTier: hostingTier
            }, { timeoutMs: 12000 });
            const st = pr?.data;
            if (!pr?.ok || !st) {
              consecutivePollFail++;
              if ((lastPhase === 'LAUNCHING_INSTALLER' || lastPhase === 'VERIFYING_SHA256') && consecutivePollFail >= 2) {
                renderDone({ verifiedSha256: lastVerifiedSha, message: '최신 버전 설치기가 실행되어 로컬 서비스를 재시작하는 중입니다!' });
                return;
              }
              if (consecutivePollFail >= 8) {
                if (card) card.className = 'app-update-card err';
                if (txt) txt.textContent = `❌ 업데이트 진행 상태 조회 실패: ${pr?.error || 'COMPANION_DISCONNECTED'}`;
                return;
              }
              continue;
            }
            consecutivePollFail = 0;
            if (st.phase) lastPhase = st.phase;
            if (st.verifiedSha256) lastVerifiedSha = String(st.verifiedSha256);
            if (st.inProgress === true) {
              if (txt) txt.textContent = fmt(st);
              continue;
            }
            if (st.ok && (st.phase === 'INSTALLER_LAUNCHED' || st.status === 'INSTALLER_LAUNCHED' || st.phase === 'VERIFIED_DRY_RUN')) {
              renderDone(st);
              return;
            }
            if (card) card.className = 'app-update-card err';
            if (txt) txt.textContent = `❌ 업데이트 다운로드/설치 실패: ${st.message || st.reason || 'INSTALL_FAILED'}`;
            return;
          }
          if (card) card.className = 'app-update-card err';
          if (txt) txt.textContent = '❌ 업데이트 다운로드가 15분을 초과했습니다. 네트워크 상태를 확인 후 다시 시도해 주세요.';
          return;
        }
        renderDone(d);
      } catch (err) {
        if (card) card.className = 'app-update-card err';
        if (txt) txt.textContent = `❌ 업데이트 설치 오류: ${err?.message || String(err)}`;
      } finally {
        if (instBtn) instBtn.disabled = false;
      }
    };
  }

  // [RC41] Grand Reset — Reset ALL past campaign history, queues, waves, saved campaigns & local memories
  async function executeGrandResetAllHistory() {
    const confirmMsg = [
      '🧹 [그랜드 리셋 — 모든 캠페인·발송 기록 완전 초기화]',
      '',
      '다음 모든 과거 기록과 기억이 완전히 초기화됩니다:',
      '• 과거 Resend 발송 이력(기발송 ACCEPTED/DELIVERED), 웨이브(default_wave2 등), 마스터 목록, 동의 원장',
      '• 저장된 캠페인 목록, 테스트 시뮬레이터 기록, 감사 로그',
      '• Gmail API 발송 큐/쿼터 이력 및 Gmail 웹 작성창 큐/발송 이력',
      '• 현재 화면에 불러온 수신자 CSV 목록 및 브라우저 캐시',
      '',
      '안전하게 보존되는 항목:',
      '• Resend / Gemini API 키, 이미지 호스팅 설정, 도메인/웹훅 설정',
      '• Gmail OAuth 인증 & 등록된 발신 계정 목록, Decodo / Privacy Relay 설정',
      '• 법적 수신거부(Unsubscribe) 차단 목록',
      '• (초기화 직전 Sidecar\\_grand_reset_backups 폴더에 자동 스냅샷 백업 생성)',
      '',
      '정말 모든 캠페인 기록과 기억을 초기화할까요?'
    ].join('\n');
    if (typeof window.confirm === 'function' && !window.confirm(confirmMsg)) return;

    const btnHdr = el('btnGrandResetHeader');
    const btnProd = el('btnGrandResetProd');
    const pBox = el('prodPreflightStatus');
    if (btnHdr) btnHdr.disabled = true;
    if (btnProd) btnProd.disabled = true;
    if (pBox) {
      pBox.className = 'status-box status-loading';
      pBox.textContent = '⏳ 그랜드 리셋 실행 중 — Sidecar 자동 백업 및 모든 과거 캠페인·기록 초기화 중...';
    }

    try {
      if (livePollTimer) {
        clearInterval(livePollTimer);
        livePollTimer = null;
        if (el('btnToggleLivePoll')) el('btnToggleLivePoll').textContent = '▶️ 자동 폴링 켜기 (3초)';
      }

      const { sidecarPort, sidecarToken } = getSidecarConfig();
      const r = await callBg({
        action: 'GRAND_RESET_EMAIL_STUDIO',
        sidecarPort,
        sidecarToken,
        payload: {
          confirmGrandReset: true,
          clearSavedCampaigns: true,
          preserveUnsubscribes: true
        }
      }, { timeoutMs: 25000 });

      if (!r?.ok || !r.data?.ok) {
        const errMsg = r?.data?.message || r?.data?.reason || r?.error || 'GRAND_RESET_FAILED';
        if (pBox) {
          pBox.className = 'status-box status-error';
          pBox.textContent = `❌ 그랜드 리셋 실패: ${errMsg}`;
        }
        return;
      }

      // 1. Wipe Email Studio in-memory & browser storage campaign memories cleanly
      originalRawCsv = '';
      rawRows = [];
      importedFiles = [];
      importMeta = { validCount: 0, duplicateCount: 0, invalidCount: 0 };
      allValidRecipients = [];
      recipients = [];
      selectedEmails.clear();
      for (const k of Object.keys(manualOverrides)) delete manualOverrides[k];
      activityHistory = [];
      queue = null;
      lastImportStatus = '';
      lastDnsStatus = '';
      lastFilterStatus = '';
      filterStale = false;
      activeSyncSig = null;

      if (el('recipientCsv')) el('recipientCsv').value = '';
      if (el('prodCampaignIdInput')) el('prodCampaignIdInput').value = 'default';
      if (el('consentAttest')) el('consentAttest').checked = false;
      if (el('consentAttestProd')) el('consentAttestProd').checked = false;

      try { localStorage.removeItem(KEY); } catch (_) {}
      try { localStorage.removeItem(FULL_CAMPAIGNS_STORAGE_KEY); } catch (_) {}
      try { localStorage.removeItem(LAST_SELF_TEST_META_KEY); } catch (_) {}
      try { localStorage.removeItem(MANUAL_CHECKS_STORAGE_KEY); } catch (_) {}
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        try {
          chrome.storage.local.remove([FULL_CAMPAIGNS_STORAGE_KEY, LAST_SELF_TEST_META_KEY, MANUAL_CHECKS_STORAGE_KEY]);
        } catch (_) {}
      }

      try { persist(); } catch (_) {}
      try { renderWorkCenter(); } catch (_) {}
      if (typeof updateWebComposeRecipientSummaryUI === 'function') {
        try { updateWebComposeRecipientSummaryUI(); } catch (_) {}
      }
      if (el('prodQueueBadge')) {
        el('prodQueueBadge').textContent = '⏸️ QUEUE NOT READY — 0 QUEUED / 0 DOCUMENTED OPT-IN';
      }
      if (el('headerProdStateBadge')) {
        el('headerProdStateBadge').textContent = '✅ 상용발송 잠금 해제 · 초기화 완료 (0건)';
      }

      // 2. Refresh all live dashboard panels so UI immediately shows clean 0-state
      try { await loadSavedFullCampaigns(); } catch (_) {}
      try { await refreshCampaignProgress(); } catch (_) {}
      if (typeof refreshGmailStatus === 'function') {
        try { await refreshGmailStatus(); } catch (_) {}
      }
      if (typeof refreshGmailWebComposeStatus === 'function') {
        try { await refreshGmailWebComposeStatus(); } catch (_) {}
      }

      const d = r.data;
      if (pBox) {
        pBox.className = 'status-box status-success';
        pBox.textContent = [
          d.message || '✅ 그랜드 리셋 완료: 모든 과거 캠페인·발송 기록이 초기화되었습니다.',
          `• 초기화 항목: ${d.wipedCount || 0}개 파일 + 브라우저 수신자/캠페인 메모리 완료 (캠페인 ID → default)`,
          `• 안전 보존: API 키·Gmail OAuth/계정·도메인·수신거부 차단목록 (${d.preservedCount || 0}개 설정 파일 보존)`,
          `• 자동 백업: %LOCALAPPDATA%\\XPIDER\\Sidecar\\_grand_reset_backups\\${d.backupFolder || ''}`
        ].join('\n');
      }
      studioDebugLog('INFO', 'GRAND_RESET', 'COMPLETED', {
        wipedCount: d.wipedCount || 0,
        preservedCount: d.preservedCount || 0,
        backupFolder: d.backupFolder || null
      });
    } catch (err) {
      if (pBox) {
        pBox.className = 'status-box status-error';
        pBox.textContent = `❌ 그랜드 리셋 중 예외 발생: ${err?.message || String(err)}`;
      }
    } finally {
      if (btnHdr) btnHdr.disabled = false;
      if (btnProd) btnProd.disabled = false;
    }
  }
  if (el('btnGrandResetHeader')) el('btnGrandResetHeader').onclick = executeGrandResetAllHistory;
  if (el('btnGrandResetProd')) el('btnGrandResetProd').onclick = executeGrandResetAllHistory;

  restore();
  syncGmailDispatchModeUI();
  loadSavedFullCampaigns();
  try {
    renderUnifiedAntiSpamChecklist(buildOfflineFallbackOptimization(resolveChecklistTargetProvider(), values()));
  } catch (_) {}
})();
