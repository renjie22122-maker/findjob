/** Classify non-document MIME parts without fetching links or interpreting image content. */
export function nonContentAttachment(name:string,body:string,mime=''): 'signature'|'decoration'|null {
 const file=name.toLowerCase().split(/[\\/]/).pop()??'';
 if(/^(?:application\/(?:x-)?pkcs7-signature)$/.test(mime.toLowerCase())||file==='smime.p7s')return 'signature';
 // Explicit references may mean the image contains recruitment details; retain the warning.
 if(body.length<40||/附件|附图|attached|attachment|(?:see|refer to).{0,25}(?:image|picture)/i.test(body))return null;
 if(/^(?:(?:邮件|校招|招聘|企业)?(?:头图|页眉|页脚|横幅|标志)(?:[-_ ]?(?:定版|终版|新版|最终版|v?\d+))?|banner|logo|header|footer|linkedin|instagram|facebook|youtube|twitter|x)(?:[-_ ](?:icon|logo|\d+))?\.(?:png|jpe?g|gif|webp)$/i.test(file))return 'decoration';
 return null;
}
