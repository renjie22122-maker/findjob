import { describe, expect, it } from 'vitest';
import { attachEvidence } from './evidence.js';
import { timelineTime, validEventTime, mailTimeToLocal } from './eventTime.js';
import { isAuthenticationMail, redactMailSecrets } from './contentSafety.js';
import type { EmailExtraction } from '../../domain/types.js';

const receivedAt = '2026-10-10T08:00:00Z';
const raw = { messageId: 'test', subject: '面试', sender: 'HR', receivedAt, snippet: '面试时间：2026-10-15 14:00' };
const base: EmailExtraction = { company: '测试公司', eventType: 'interview', eventTime: '2026-10-15T14:00:00', positionTitle: '工程师', summary: null, confidence: 0.95, timeEvidence: '2026-10-15 14:00' };

describe('事件时间依据与危险信息', () => {
  it('clear rejection ignores only decorative assets and crypto signatures, not referenced or unknown images',()=>{
    const snippet='Thank you for applying for 工程师 (12345). We decided to move forward with other candidates.';
    const attachments=['banner.png','linkedin.png','smime.p7s'].map(name=>({name,status:'skipped' as const,detail:'超过附件数量（5）或大小（2 MiB）限制'}));
    const run=(body:string,names=attachments)=>attachEvidence({...base,eventType:'reject',eventTime:null},{...raw,snippet:body,content:{body,attachmentText:'',attachments:names,warnings:names.map(a=>`${a.name}：${a.detail}`)}});
    expect(run(snippet).reviewReasons).toEqual([]);
    const branding=[{...attachments[0],name:'邮件头图-定版.png'}];
    const text='感谢你应聘工程师岗位，经过慎重考虑，我们将不再继续推进后续应聘流程。若您有建议，欢迎联系我们。';
    expect(run(text,branding).reviewReasons).toEqual([]);
    expect(run(text.replace('我们将','若您未提交，我们将'),branding).reviewReasons).toHaveLength(1);
    expect(run(text+'请查看附件',branding).reviewReasons).toHaveLength(1);
    expect(run(snippet+' See attached image for details.').reviewReasons).toHaveLength(2);
    expect(run(snippet,[{...attachments[0],name:'exam-room.png'}]).reviewReasons).toHaveLength(1);
  });

  it('24点正确跨日，错误跨日仍复核',()=>{
    const snippet='请于2026年10月31日（周六）24点（北京时间）之前完成测评';
    const e={...base,eventType:'assessment' as const,eventTime:'2026-11-01T00:00:00',timeEvidence:snippet,schedule:{action:'create' as const,timeKind:'deadline' as const}};
    expect(attachEvidence(e,{...raw,snippet}).reviewReasons).toEqual([]);
    expect(attachEvidence({...e,eventTime:'2026-11-02T00:00:00'},{...raw,snippet}).reviewReasons?.join()).toContain('日期不一致');
  });
  it('明确投递回执的装饰图片不阻断，考场图片和非回执仍复核',()=>{
    const snippet='工程师职位已成功完成简历提交',a={name:'招聘头图.png',status:'skipped' as const,detail:'不支持的附件（图片、压缩包、程序等需人工查看）'};
    const content={body:snippet,attachmentText:'',attachments:[a],warnings:[`${a.name}：${a.detail}`]};
    expect(attachEvidence({...base,eventType:'applied'},{...raw,snippet,content}).reviewReasons).toEqual([]);
    expect(attachEvidence(base,{...raw,snippet,content}).reviewReasons?.length).toBeGreaterThan(0);
    const exam={...a,name:'考场安排.png'};
    expect(attachEvidence({...base,eventType:'applied'},{...raw,snippet,content:{...content,attachments:[exam],warnings:[`${exam.name}：${exam.detail}`]}}).reviewReasons?.length).toBeGreaterThan(0);
  });
  it('从正式作答窗口补全模型遗漏的时间引文，移除虚构形式轮次', () => {
    const snippet='线上AI面试，链接有效期72小时\n正式作答时间：2026-10-15 18:16 至 2026-10-18 18:16 （请在本时间段内完成AI视频面试）';
    const result=attachEvidence({...base,eventTime:null,timeEvidence:null,schedule:{action:'create',round:'线上AI面试（正式作答）',mode:'online'}},{...raw,snippet});
    expect(result).toMatchObject({eventTime:'2026-10-15T18:16:00',eventTimeEnd:'2026-10-18T18:16:00',timeSource:'body',schedule:{timeKind:'window'}});
    expect(result.schedule?.round).toBeUndefined();expect(result.reviewReasons).toEqual([]);
  });
  it('同一邀请的跨日窗口不随催办收件时间重新计算', () => {
    const snippet='面试有效期内可以随时面试\n面试时间：（北京时间,UTC+08:00）2026-10-14 22:44 至 2026-10-17 22:44';
    const result=attachEvidence({...base,eventTime:null,timeEvidence:null,schedule:{action:'create',round:'AI面试'}},{...raw,snippet,receivedAt:'2026-10-16T08:00:00Z'});
    expect(result.eventTimeEnd).toBe(validEventTime('2026-10-17T22:44:00+08:00'));expect(result.reviewReasons).toEqual([]);
  });
  it('明确窗口与模型时间冲突、多个场次不自动修正', () => {
    const snippet='面试时间：2026-10-15 18:16 至 2026-10-18 18:16';
    expect(attachEvidence(base,{...raw,snippet}).reviewReasons?.join()).toContain('冲突');
    expect(attachEvidence({...base,eventTime:null,timeEvidence:null},{...raw,snippet:snippet+'\n面试时间：2026-10-16 18:16 至 2026-10-19 18:16'}).eventTime).toBeNull();
  });
  it('访问通行证及口令脱敏，保留普通活动日期', () => {
    expect(redactMailSecrets('通行证：123456789012 访问口令:abcd1234 2026-10-17')).toBe('通行证：[已隐藏] 访问口令:[已隐藏] 2026-10-17');
  });
  it('取消必须有明确的正文或附件依据，不能听从无来源的模型指令', () => {
    const e = {...base,eventTime:null,schedule:{action:'cancel' as const,eventRef:'EV-1',evidence:'活动 EV-1 已取消'}};
    const invalid = attachEvidence(e,raw);
    expect(invalid.reviewReasons?.join()).toContain('原文');
    const valid = attachEvidence(e,{...raw,snippet:'活动 EV-1 已取消'});
    expect(valid.reviewReasons).toEqual([]); expect(valid.timeSource).toBe('body');
    expect(attachEvidence({...e,schedule:{...e.schedule,evidence:'活动 EV-1 未取消'}},{...raw,snippet:'活动 EV-1 未取消'}).reviewReasons?.join()).toContain('取消');
  });
  it('日程字段不接受凭空地点或一次性链接', () => {
    const quote='活动 EV-2 考点：东楼；考试链接已隐藏';
    const e={...base,schedule:{action:'update' as const,eventRef:'EV-2',venue:'西楼',room:'https://example.test/once?token=secret',evidence:quote}};
    expect(attachEvidence(e,{...raw,snippet:quote}).reviewReasons?.join()).toContain('敏感链接');
  });
  it('允许 HTML 布局引入的空白变化，仍要求原文内容一致', () => {
    const result = attachEvidence(base, { ...raw, snippet: '面试时间：2026-10-15\n  14:00' });
    expect(result.eventTime).toBe(base.eventTime);
    expect(result.reviewReasons).toEqual([]);
  });
  it('模型不能擅选多考区、编造职位编号或准备事项原文', () => {
    const result = attachEvidence({ ...base, recruitmentId: 'fabricated', preparationTasks: [{title:'预约',scheduledAt:'2026-10-14T09:00:00',timeEvidence:'虚构 09:00'}] }, { ...raw, snippet: `${raw.snippet}\n港澳地区开始时间为15:00。悉尼地区开始时间为18:00。` });
    expect(result.eventTime).toBeNull(); expect(result.recruitmentId).toBeNull(); expect(result.preparationTasks).toEqual([]);
    expect(result.reviewReasons?.join()).toContain('考区');
  });
  it('准备事项日期和时刻必须对应引文，不能凭真实引文伪造另一天', () => {
    const quote = '请于2026年10月14日9:00-10月16日11:00预约';
    const task = {title:'预约截止',scheduledAt:'2026-10-16T11:00:00',timeEvidence:quote};
    expect(attachEvidence({...base,preparationTasks:[task]}, {...raw,snippet:`${raw.snippet}\n${quote}`}).preparationTasks).toHaveLength(1);
    expect(attachEvidence({...base,preparationTasks:[{...task,scheduledAt:'2026-10-18T11:00:00'}]}, {...raw,snippet:`${raw.snippet}\n${quote}`}).preparationTasks).toHaveLength(0);
  });
  it('投递始终使用收件时间，面试保留正文历史或未来时间', () => {
    const applied = attachEvidence({ ...base, eventType: 'applied' }, raw);
    expect(applied.timeSource).toBe('received');
    expect(timelineTime(applied, receivedAt)).toBe(mailTimeToLocal(receivedAt));
    expect(timelineTime(attachEvidence(base, raw), receivedAt)).toBe(base.eventTime);
    expect(attachEvidence(base, raw).reviewReasons).toEqual([]);
  });
  it('附件时间有独立来源，编造的证据不能自动落入时间线', () => {
    const result = attachEvidence(base, { ...raw, snippet: '', content: { body: '', attachmentText: raw.snippet, attachments: [], warnings: [] } });
    expect(result.timeSource).toBe('attachment');
    const invalid = attachEvidence({ ...base, timeEvidence: '虚构的 2026-10-15' }, raw);
    expect(invalid.eventTime).toBeNull();
    expect(invalid.reviewReasons?.length).toBeGreaterThan(0);
  });
  it('Offer 没有明确时间则使用收件时间，缺时间面试不回退', () => {
    expect(attachEvidence({ ...base, eventType: 'offer', eventTime: null }, raw).timeSource).toBe('received');
    expect(timelineTime({ ...base, eventTime: null }, receivedAt)).toBeNull();
  });
  it('拒绝不存在日期和反向时间区间', () => {
    expect(validEventTime('2026-02-30T09:00:00')).toBeNull();
    expect(validEventTime('2026-10-12T24:00:00')).toBeNull();
    expect(attachEvidence({ ...base, eventTimeEnd: '2026-10-14T12:00:00' }, raw).eventTimeEnd).toBeNull();
  });
  it('原文日期与提取日期冲突、只有日期、Offer 入职日期都需复核', () => {
    expect(attachEvidence({ ...base, eventTime: '2026-10-20T14:00:00' }, raw).reviewReasons?.join()).toContain('不一致');
    expect(attachEvidence({ ...base, timeEvidence: '2026-10-15' }, raw).reviewReasons?.join()).toContain('具体时刻');
    const offer = attachEvidence({ ...base, eventType: 'offer', timeEvidence: '入职：2026-10-15 14:00' }, { ...raw, snippet: '入职：2026-10-15 14:00' });
    expect(offer.timeSource).toBe('received');
    expect(offer.eventTime).toBe(mailTimeToLocal(receivedAt));
  });
  it('身份验证邮件在本地跳过，URL 与验证码不发送给 LLM', () => {
    expect(isAuthenticationMail('招聘系统登录验证码')).toBe(true);
    const safe = redactMailSecrets('验证码：123456 https://exam.example/once?token=secret user@example.com');
    expect(safe).not.toMatch(/123456|secret|user@example/);
    expect(safe).toContain('链接已隐藏');
  });
});
