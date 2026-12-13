import {Readable} from 'node:stream';
import {expect,it,vi} from 'vitest';
import type {ImapFlow} from 'imapflow';
import {readLargeBody} from './largeBody.js';

it('只请求大邮件内联正文，不下载同类型附件或访问图片',async()=>{
  const download=vi.fn(async()=>({content:Readable.from([Buffer.from('<p>材料通知</p><img src="https://example.invalid">')])}));
  const client={fetchOne:async()=>({bodyStructure:{type:'multipart/mixed',childNodes:[
    {type:'text/plain',part:'1',disposition:'attachment'},
    {type:'text/html',part:'2'},
  ]}}),download} as unknown as ImapFlow;
  const result=await readLargeBody(client,42);
  expect(result.body.trim()).toBe('材料通知');
  expect(result.warnings).toContain('大邮件仅提取正文，附件未解析');
  expect(download).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledWith('42','2',{uid:true,maxBytes:262145});
  download.mockResolvedValueOnce({content:Readable.from([Buffer.alloc(262145)])});
  await expect(readLargeBody(client,42)).rejects.toThrow('正文超限');
});
