import {nonContentAttachment} from './attachmentPolicy.js';
import {transferEvidence} from './applicationEvolution.js';
import {awaitingAppointment,externallyPublishedTime} from './preliminary.js';
import {PAGE_MARKER} from './publicNoticePages.js';
import type { EmailExtraction } from '../../domain/types.js';
import type { RawEmail } from './imap.client.js';
import { explicitActivityWindow, mailTimeToLocal, validEventTime } from './eventTime.js';
import {qualificationNotice,passedStageNotice} from './automationEvidence.js';
import {localIso} from '../../utils/time.js';

/** Clear body decisions do not depend on branding or signature parts; unknown documents still block. */
export function decorativeReceiptWarning(e:EmailExtraction,body:string,warning:string):boolean {
  const matching=e.attachments?.find(a=>a.status==='skipped'&&warning===`${a.name}：${a.detail}`);
  if(matching){
    const kind=nonContentAttachment(matching.name,body);
    if(kind==='signature')return true;
    const decision=body.split(/[。！？!?\n]/).some(sentence=>
      !/\bif\b|如果|假如|若|如未|如您|倘若/i.test(sentence) &&
      /(?:decided to|will|have decided to) (?:move forward|proceed) with other candidates|(?:application|you) (?:was|were|has|have)?\s*(?:not selected|unsuccessful)|未通过|未能进入|没有进入|不再(?:继续)?(?:推进|安排).{0,12}(?:流程|环节|面试)|终止.{0,8}应聘流程/i.test(sentence));
    const clearRejection=e.eventType==='reject' && e.positionTitle && body.includes(e.positionTitle) && decision;
    if(kind==='decoration' && clearRejection)return true;
  }
  if(e.eventType!=='applied'  || !e.positionTitle || !body.includes(e.positionTitle) || !/已成功完成简历提交|已成功提交|已完成简历提交|投递成功|申请已提交/.test(body))return false;
  return Boolean(e.attachments?.some(a=>a.status==='skipped' && /\.(png|jpe?g|gif|webp)$/i.test(a.name) && /头图|二维码|logo|banner/i.test(a.name) && warning===`${a.name}：${a.detail}` && a.detail.startsWith('不支持的附件')));
}
/** An explicitly labelled materials checklist does not invalidate dates stated in the body.
 * Its skipped attachment metadata remains visible; its contents are never assumed read. */
export function materialsAttachmentWarning(e:EmailExtraction,body:string,warning:string):boolean {
  // Admission documents/maps are supplementary only when body independently states time and venue.
  if(e.eventTime && e.timeEvidence && body.replace(/\s/g,'').includes(e.timeEvidence.replace(/\s/g,'')) && /考试时间|面试时间/.test(body) && /考试地点|面试地点/.test(body) && /打印附件|打印.{0,12}入校凭证/.test(body)){
    if(e.attachments?.some(a=>a.status==='skipped' && /入校凭证|考点地图/.test(a.name) && !/时间安排|场次安排|更正/.test(a.name) && warning===`${a.name}：${a.detail}` && a.detail.startsWith('不支持的附件')))return true;
  }
  if(!awaitingAppointment(body,'2000-01-01') || !/材料[^。\n]{0,35}(?:详见|见)附件/.test(body))return false;
  return Boolean(e.attachments?.some(a=>a.status==='skipped' && /所需材料|携带材料|材料清单/.test(a.name) && !/时间|地点|考场|安排|准考证/.test(a.name) && warning===`${a.name}：${a.detail}` && a.detail.startsWith('不支持的附件')));
}

/** Confidence alone cannot authorize a dated event: require source evidence. */
export function attachEvidence(extraction: EmailExtraction, raw: RawEmail): EmailExtraction {
  const result = { ...extraction, schedule: extraction.schedule ? {...extraction.schedule} : undefined, attachments: raw.content?.attachments ?? [], reviewReasons: [...(raw.content?.warnings ?? [])] };
  const sourceText = `${raw.subject}\n${raw.content?.body ?? raw.snippet}\n${raw.content?.attachmentText ?? ''}`;
  if (passedStageNotice(raw.content?.body ?? raw.snippet) && !result.preparationTasks?.length && !result.eventTime && (!result.schedule || result.schedule.action==='create')) {
    result.eventType='other';result.intent='progress';result.schedule=undefined;result.eventTimeEnd=null;result.timeEvidence=null;
  }
  // A warning about actions the user must perform is not uncertainty about a date.
  result.reviewReasons=result.reviewReasons.filter(w=>!w.startsWith('邮件含身份验证或一次性操作信息：') && !decorativeReceiptWarning(result,raw.content?.body ?? raw.snippet,w) && !materialsAttachmentWarning(result,raw.content?.body ?? raw.snippet,w));
  result.attachments=result.attachments.map(a=>{
    const kind=nonContentAttachment(a.name,raw.content?.body??raw.snippet);
    if(a.status!=='skipped'||!kind||result.reviewReasons.includes(`${a.name}：${a.detail}`))return a;
    return {...a,detail:kind==='signature'?'邮件签名附件，非招聘正文（未验证签名）':'邮件装饰资源，不影响正文判断（未读取图片）'};
  });
  if(!transferEvidence(result,sourceText))result.reviewReasons.push('岗位调剂缺少明确原文依据，意愿询问不代表已调剂');
  const recovered = ['interview','assessment','written_test'].includes(result.eventType ?? '') && (!result.schedule || ['create','update'].includes(result.schedule.action)) ? explicitActivityWindow(sourceText) : null;
  if (recovered) {
    if ((result.eventTime && validEventTime(result.eventTime) !== recovered.start) || (result.eventTimeEnd && validEventTime(result.eventTimeEnd) !== recovered.end)) result.reviewReasons.push('模型时间与明确活动时间段冲突，请复核');
    else {
      result.eventTime=recovered.start; result.eventTimeEnd=recovered.end; result.timeEvidence=recovered.evidence;
      if (recovered.window) result.schedule={...result.schedule,action:result.schedule?.action ?? 'create',timeKind:'window'};
    }
  }
  const waiting=['interview','written_test','assessment'].includes(result.eventType??'') ? awaitingAppointment(result.timeEvidence||'',raw.receivedAt) || (!result.eventTime ? awaitingAppointment(sourceText,raw.receivedAt) || externallyPublishedTime(sourceText) : null) : null;
  if(waiting && (!result.schedule || result.schedule.action==='create')){
    result.eventTime=null;result.eventTimeEnd=null;
    result.schedule={...result.schedule,action:'create',timeKind:'start',...waiting,evidence:result.schedule?.evidence||result.timeEvidence||waiting.evidence};
  }else if(result.schedule?.preliminary && result.schedule.action==='create'){
    delete result.schedule.preliminary;delete result.schedule.dateStart;delete result.schedule.dateEnd;
  }
  if(!waiting && result.schedule)delete result.schedule.awaitingReason;
  const change = result.schedule;
  // A fixed exam with a late-login exclusion is not a freely selectable completion window.
  if(change?.timeKind==='window' && result.eventType==='written_test' && /考试开始[^。\n]{0,45}(?:未登录|缺考)/.test(sourceText))change.timeKind='start';
  if(change?.timeKind==='window' && result.eventType==='written_test' && result.eventTime && result.eventTimeEnd && result.eventTime.slice(0,10)===result.eventTimeEnd.slice(0,10) && /远程监考|统一开考|统一笔试|线下机考/.test(sourceText) && !/任选|随时|任意时间|时间段内完成/.test(sourceText))change.timeKind='start';
  // Activity format is not a round identifier. Avoid invented rounds splitting reminders.
  if (change?.round && /^(?:线上|在线)?AI(?:视频)?面试(?:[（(]正式作答[）)])?$/i.test(change.round)) delete change.round;
  const changeOnly = change && change.action !== 'create';
  if (change) {
    const normalize = (value: string) => value.replace(/\s+/gu, '');
    const quote = change.evidence?.trim();
    const hasQuote = Boolean(quote && normalize(sourceText).includes(normalize(quote)));
    if ((changeOnly || change.venue || change.address || change.room || change.eventRef || change.round) && !hasQuote) result.reviewReasons.push('日程关联或变更缺少原文依据，请人工确认');
    if (change.round && !normalize(sourceText).includes(normalize(change.round))) result.reviewReasons.push('轮次无法从邮件原文核对，请人工确认');
    for (const value of [change.eventRef, change.venue, change.address, change.room]) {
      if (value && (!hasQuote || !normalize(quote!).includes(normalize(value)) || /https?:|www\.|链接已隐藏|验证码|密码|token=/i.test(value))) result.reviewReasons.push('活动标识或地点无法从引文核对，或含敏感链接，请人工确认');
    }
    if (change.action === 'cancel' && (!quote || !/取消|作废|cancel/i.test(quote) || /未取消|不取消|not cancelled|not canceled/i.test(quote))) result.reviewReasons.push('未确认明确取消通知，不能自动撤销提醒');
    if (change.action === 'reschedule' && (!quote || !/改期|调整|变更|延期|推迟|提前|reschedul|postpon|moved|changed/i.test(quote))) result.reviewReasons.push('未确认明确改期通知，请复核');
    if (change.action === 'restore' && (!quote || !/恢复|重新安排|reinstate|resume/i.test(quote))) result.reviewReasons.push('未确认明确恢复通知，请复核');
    if (change.previousTime && !validEventTime(change.previousTime)) result.reviewReasons.push('原活动时间格式无效');
  }
  if ((sourceText.match(/地区[^\n。]{0,40}开始时间/g) ?? []).length > 1) {
    result.eventTime = null; result.eventTimeEnd = null;
    result.reviewReasons.push('包含多个地区的考试时间，请选择本人考区后确认');
  }
  if (result.recruitmentId && !sourceText.includes(result.recruitmentId)) {
    result.recruitmentId = null;
    result.reviewReasons.push('职位编号未在原文出现，需确认申请关联');
  }
  const early=[...new Map([...sourceText.matchAll(/提前(\d{1,2})分钟(?:登录|进入笔试|打开笔试链接|抵达考场|到达考场|签到)/g)].map(match=>[match[1],match])).values()];
  if(validEventTime(result.eventTime) && early.length===1 && Number(early[0][1])>0 && ['written_test','interview','assessment'].includes(result.eventType??'')){
    const at=localIso(new Date(new Date(result.eventTime!).getTime()-Number(early[0][1])*60000));
    if(!(result.preparationTasks??[]).some(t=>t.scheduledAt===at))result.preparationTasks=[...(result.preparationTasks??[]),{title:/抵达|到达|签到/.test(early[0][0])?'提前到场／签到（需本人操作）':'提前登录／设备准备（需本人操作）',scheduledAt:at,timeEvidence:early[0][0]}];
  }
  result.preparationTasks = (result.preparationTasks ?? []).filter(task => {
    const valid = validEventTime(task.scheduledAt);
    const quote = task.timeEvidence?.replace(/\s+/gu, '');
    const dates = [...(quote ?? '').matchAll(/(?<!\d)(?<!\d[:：])(?:(20\d{2})[-年/.])?(\d{1,2})[-月/.](\d{1,2})(?!\d)/g)];
    const midnight=Boolean(valid?.endsWith('T00:00:00') && /24(?:点|时|[:：]00)/.test(quote??''));
    const reference=midnight?new Date(new Date(`${valid!.slice(0,10)}T00:00:00Z`).getTime()-86400000).toISOString():valid;
    const dateMatches = reference && dates.some(m => (!m[1] || m[1] === reference.slice(0, 4)) && Number(m[2]) === Number(reference.slice(5, 7)) && Number(m[3]) === Number(reference.slice(8, 10)));
    const clockMatches = midnight || (valid && [...(quote ?? '').matchAll(/(\d{1,2})(?:[:：](\d{2})|[点时](?:(\d{1,2})分?)?)/g)].some(m => Number(m[1]) === Number(valid.slice(11, 13)) && Number(m[2]??m[3]??0) === Number(valid.slice(14, 16))));
    const lead=quote?.match(/提前(\d{1,2})分钟(?:登录|进入笔试|打开笔试链接|抵达考场|到达考场|签到)/);
    const relative=lead && validEventTime(result.eventTime) && valid===localIso(new Date(new Date(result.eventTime!).getTime()-Number(lead[1])*60000));
    if (!valid || !quote || !sourceText.replace(/\s+/gu, '').includes(quote) || (!relative && (!dateMatches || !clockMatches))) {
      result.reviewReasons.push('准备事项缺少有效时间或原文依据，未创建该提醒');
      return false;
    }
    task.scheduledAt = valid;
    return true;
  });
  result.eventTime = validEventTime(result.eventTime);
  result.eventTimeEnd = validEventTime(result.eventTimeEnd);
  if (result.eventType === 'applied' || result.eventType === 'reject') {
    result.eventTime = mailTimeToLocal(raw.receivedAt);
    result.eventTimeEnd = null; result.timeSource = 'received'; result.timeEvidence = null;
  } else {
    const evidence = result.timeEvidence?.trim();
    const body = raw.content?.body ?? raw.snippet;
    const attachments = raw.content?.attachmentText ?? '';
    const normalize = (text: string) => text.replace(/\s+/gu, '');
    const [mailBody,...pages]=body.split(PAGE_MARKER);
    const source = evidence && /\d/.test(evidence) ? (normalize(mailBody).includes(normalize(evidence)) ? 'body' : normalize(pages.join('\n')).includes(normalize(evidence)) ? 'web' : normalize(attachments).includes(normalize(evidence)) ? 'attachment' : null) : null;
    if (result.eventTime && !source) {
      result.eventTime = null; result.eventTimeEnd = null;
      result.reviewReasons.push('模型提供的时间缺少可核对原文，需人工确认');
    }
    result.timeSource = source ?? 'unknown';
    if (source && evidence && result.eventTime) {
      const dates = [...evidence.matchAll(/(20\d{2})[-年/.](\d{1,2})[-月/.](\d{1,2})/g)].map(m=>`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`);
      const midnight = result.eventTime.endsWith('T00:00:00') && [...evidence.matchAll(/(20\d{2})年(\d{1,2})月(\d{1,2})日(?:[（(][^）)\n]{1,10}[）)])?\s*24(?:点|时|:00|：00)(?!\d)/g)].some(m=>{
        const y=Number(m[1]),month=Number(m[2]),day=Number(m[3]);
        return month>=1 && month<=12 && day>=1 && day<=new Date(Date.UTC(y,month,0)).getUTCDate() && new Date(Date.UTC(y,month-1,day+1)).toISOString().slice(0,10)===result.eventTime!.slice(0,10);
      });
      if (dates.length && !dates.includes(result.eventTime.slice(0,10)) && !midnight) result.reviewReasons.push('提取日期与原文日期不一致，需复核时区或日期');
      if (change?.action === 'reschedule' && change.previousTime && validEventTime(change.previousTime) === result.eventTime) result.reviewReasons.push('改期后的时间仍等于原时间，请复核');
      if (['written_test', 'interview', 'assessment'].includes(result.eventType ?? '') && !/\d[:：点时]\d|T\d{6}|\d点/.test(evidence)) result.reviewReasons.push('原文未明确具体时刻，需人工确认活动时间');
      if (result.eventType === 'offer' && /入职|报到|截止|回复|deadline|start date/i.test(evidence)) {
        result.eventTime = null; result.eventTimeEnd = null;
        result.reviewReasons.push('原文可能是报到或回复日期，Offer 时间暂用收件时间');
      }
    }
    if (!result.eventTime && result.eventType === 'offer') {
      result.eventTime = mailTimeToLocal(raw.receivedAt); result.timeSource = 'received';
    }
    if (!result.eventTime && !change?.preliminary && !changeOnly && ['written_test', 'interview', 'assessment'].includes(result.eventType ?? '')) {
      result.reviewReasons.push('未确定活动时间，请核对原邮件或附件后填写');
    }
  }
  if (changeOnly && !result.eventTime && change?.evidence && !result.reviewReasons.length) {
    result.timeSource = (raw.content?.body ?? raw.snippet).replace(/\s+/gu, '').includes(change.evidence.replace(/\s+/gu, '')) ? 'body' : 'attachment';
  }
  if (result.eventTimeEnd && (!result.eventTime || result.eventTimeEnd <= result.eventTime)) {
    result.eventTimeEnd = null; result.reviewReasons.push('结束时间不晚于开始时间，需复核');
  }
  if(result.eventType==='other' && result.company && (result.intent==='progress' || result.preparationTasks?.length || result.positionTitle && qualificationNotice(sourceText))){
    if(result.preparationTasks?.length && result.intent!=='progress')result.intent='task';
    result.eventTime=mailTimeToLocal(raw.receivedAt);result.timeSource='received';result.timeEvidence=null;
  } else if (!result.company || !result.eventType || result.eventType === 'other') result.reviewReasons.push('公司或事件信息不完整，需人工确认');
  if(result.schedule?.preliminary && waiting && result.timeSource==='unknown')result.timeSource=(raw.content?.body??raw.snippet).replace(/\s/g,'').includes(waiting.evidence)?'body':'attachment';
  result.reviewReasons = [...new Set(result.reviewReasons)];
  return result;
}
