import {getDb} from '../../db/connection.js';
import type {EmailExtraction} from '../../domain/types.js';
import {mailTimeToLocal,validEventTime} from './eventTime.js';
import {attachEvidence} from './evidence.js';
import type {RawEmail} from './imap.client.js';

/** A missing attachment can still be needed to perform the task. Never infer submission. */
export function recoverSubjectTask(raw:RawEmail,old:EmailExtraction) {
  const {subject,sender,snippet}=raw;
  if (!old.reviewReasons?.some(r=>/下载预算|大邮件仅提取正文|正文或附件读取失败/.test(r)) ||
      old.reviewReasons.some(r=>!/下载预算|大邮件仅提取正文|正文或附件读取失败|公司或事件信息不完整/.test(r)) ||
      old.schedule || old.recruitmentId || old.positionTitle || old.preparationTasks?.length || old.attachments?.length || old.eventType && old.eventType!=='other' ||
      !/<[^<>@\s]+@[^<>@\s]+>/.test(sender) || /取消|延期|改期|无需|更正|作废|已提交|免交|若|如果|海外时间/.test(subject+snippet)) return;
  const matches=[...subject.matchAll(/(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})日\s*(上午|下午|晚上|中午)?\s*(\d{1,2})[:：](\d{2})\s*(?:以)?前\s*(?:请)?(回传|提交|上传|交回|反馈|发送|回复)/g)];
  if((subject.match(/\d+月\d+日/g)??[]).length!==1 || matches.length!==1 || (subject.match(/\d+[:：]\d{2}/g)??[]).length!==1 || /\d+[:：]\d{2}|\d+点/.test(snippet))return;
  const [quote,y,m,day,period,h,min,verb]=matches[0];
  if(period && Number(h)<12 && period!=='上午')return;
  const received=mailTimeToLocal(raw.receivedAt);
  if(!received)return;
  const scheduledAt=validEventTime((y||received.slice(0,4))+'-'+m.padStart(2,'0')+'-'+day.padStart(2,'0')+'T'+h.padStart(2,'0')+':'+min+':00');
  if(!scheduledAt || scheduledAt<=received || Date.parse(scheduledAt)-Date.parse(received)>60*86400000)return;
  const history=getDb().prepare("SELECT DISTINCT a.id,c.name,a.position_title FROM email_items e JOIN applications a ON e.application_id=a.id JOIN companies c ON a.company_id=c.id WHERE e.status='confirmed' AND e.sender=? AND e.received_at<?").all(sender,raw.receivedAt) as {id:number;name:string;position_title:string}[];
  const companyStem=(name:string)=>name.replace(/(?:股份有限|有限|分)?公司$/,'');
  const owners=history.filter(row=>{
    const stem=companyStem(row.name);
    return stem.length>=4 && subject.startsWith(stem);
  });
  if(owners.length!==1)return;
  const owner=owners[0];
  const title=verb+subject.slice(subject.startsWith(owner.name)?owner.name.length:companyStem(owner.name).length, matches[0].index).replace(/[（(【\s，：]+$/,'');
  if(title===verb || !/材料|资料|文件|承诺书|证明|协议|登记表|信息表|申请表|确认书|成绩单|简历|证书|表格/.test(title))return;
  const extraction=attachEvidence({company:owner.name,positionTitle:owner.position_title,eventType:'other',intent:'task',eventTime:null,eventTimeEnd:null,timeEvidence:null,timeSource:'received',confidence:0.91,
    summary:'按邮件标题记录截止时间，'+(snippet?'附件未解析':'正文和附件未读取')+'，提交状态未知。',preparationTasks:[{title,scheduledAt,timeEvidence:quote}]},raw);
  if(extraction.reviewReasons?.length || !extraction.preparationTasks?.length)return;
  return {extraction,applicationId:owner.id};
}
