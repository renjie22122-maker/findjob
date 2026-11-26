/** Classify non-document MIME parts without fetching links or interpreting image content. */
export function nonContentAttachment(name:string,body:string,mime=''): 'signature'|'decoration'|null {
 const file=name.toLowerCase().split(/[\\/]/).pop()??'';
 if(/^(?:application\/(?:x-)?pkcs7-signature)$/.test(mime.toLowerCase())||file==='smime.p7s')return 'signature';
 // Explicit references may mean the image contains recruitment details; retain the warning.
 if(body.length<40||/附件|附图|attached|attachment|(?:see|refer to).{0,25}(?:image|picture)/i.test(body))return null;
 if(/^(?:banner|logo|header|footer|linkedin|instagram|facebook|youtube|twitter|x)(?:[-_ ](?:icon|logo|\d+))?\.(?:png|jpe?g|gif|webp)$/i.test(file))return 'decoration';
 return null;
}
