import type {ImapFlow, MessageStructureObject} from 'imapflow';
import {htmlText,type MailContent} from './mime.js';
import {redactMailSecrets,sensitiveContentWarnings} from './contentSafety.js';

function bodyParts(node:MessageStructureObject):MessageStructureObject[] {
  if (node.disposition?.toLowerCase()==='attachment'||node.parameters?.name||node.dispositionParameters?.filename) return [];
  if (/^multipart\//i.test(node.type)) return (node.childNodes??[]).flatMap(bodyParts);
  return /^text\/(plain|html)$/i.test(node.type)&&node.part ? [node] : [];
}

// ImapFlow decodes transfer encoding and charset for inline text parts.
export async function readLargeBody(client:ImapFlow,uid:number):Promise<MailContent> {
  const message=await client.fetchOne(String(uid),{bodyStructure:true},{uid:true});
  if (!message || !message.bodyStructure) throw new Error('缺少邮件结构');
  const parts=bodyParts(message.bodyStructure);
  const part=parts.find(p=>p.type.toLowerCase()==='text/plain')??parts[0];
  if (!part) throw new Error('缺少独立正文');
  const limit=256*1024;
  const {content}=await client.download(String(uid),part.part,{uid:true,maxBytes:limit+1});
  const chunks:Buffer[]=[];
  let size=0;
  for await (const chunk of content) {
    size+=chunk.length;
    if(size>limit)throw new Error('正文超限');
    chunks.push(Buffer.from(chunk));
  }
  const text=Buffer.concat(chunks).toString('utf8');
  const body=part.type.toLowerCase()==='text/html'?htmlText(text):text;
  if (!body.trim()) throw new Error('正文为空');
  const warnings=[...sensitiveContentWarnings(body),'大邮件仅提取正文，附件未解析'];
  if(body.length>16000)warnings.push('正文超过长度限制，已截断，需复核');
  return {body:redactMailSecrets(body).slice(0,16000),attachmentText:'',attachments:[],warnings};
}
