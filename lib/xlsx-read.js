import zlib from 'node:zlib';

function readZip(buf){
  const eocd=buf.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  if(eocd<0)throw new Error('不是有效的 xlsx（缺少 ZIP 结尾）');
  const count=buf.readUInt16LE(eocd+10),cdOff=buf.readUInt32LE(eocd+16);
  const files={};let p=cdOff;
  for(let i=0;i<count;i++){
    if(buf.readUInt32LE(p)!==0x02014b50)break;
    const method=buf.readUInt16LE(p+10),csize=buf.readUInt32LE(p+20),usize=buf.readUInt32LE(p+24);
    const nlen=buf.readUInt16LE(p+28),elen=buf.readUInt16LE(p+30),clen=buf.readUInt16LE(p+32);
    const lho=buf.readUInt32LE(p+42);
    const name=buf.toString('utf8',p+46,p+46+nlen);
    const lnameLen=buf.readUInt16LE(lho+26),lextra=buf.readUInt16LE(lho+28);
    const dataStart=lho+30+lnameLen+lextra;
    const raw=buf.subarray(dataStart,dataStart+csize);
    files[name]=method===0?raw:zlib.inflateRawSync(raw);
    p+=46+nlen+elen+clen;
  }
  return files;
}
const unesc=s=>s.replace(/&#x([0-9a-fA-F]+);/g,(_,h)=>String.fromCodePoint(parseInt(h,16))).replace(/&#(\d+);/g,(_,d)=>String.fromCodePoint(Number(d))).replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
function colIndex(ref){const m=/^([A-Z]+)/.exec(ref);if(!m)return 0;let n=0;for(const ch of m[1])n=n*26+(ch.charCodeAt(0)-64);return n-1}
function parseSheet(xml,shared){
  const rows=[];
  const rowRe=/<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g;let rm;
  while((rm=rowRe.exec(xml))){
    const r=Number(rm[1])-1,cells=[];
    const cellRe=/<c([^>]*)>([\s\S]*?)<\/c>|<c([^>]*)\/>/g;let cm;
    while((cm=cellRe.exec(rm[2]))){
      const attrs=cm[1]||cm[3]||'',body=cm[2]||'';
      const ref=/r="([A-Z]+\d+)"/.exec(attrs)?.[1];
      if(!ref)continue;
      const t=/t="([^"]+)"/.exec(attrs)?.[1];
      let val='';
      if(t==='inlineStr')val=unesc(/<t[^>]*>([\s\S]*?)<\/t>/.exec(body)?.[1]||'');
      else{
        const v=/<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if(v!=null)val=t==='s'?(shared[Number(v)]??''):unesc(v);
      }
      const ci=colIndex(ref);while(cells.length<ci)cells.push('');cells[ci]=String(val).trim();
    }
    rows[r]=cells;
  }
  const width=rows.reduce((m,r)=>Math.max(m,r?r.length:0),0);
  return Array.from({length:rows.length},(_,i)=>{const r=rows[i]||[];return Array.from({length:width},(_,j)=>r[j]??'')}).filter(r=>r.some(v=>v!==''));
}
export function readXlsx(buf){
  const files=readZip(buf);
  const sheetName=Object.keys(files).filter(n=>/^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0];
  if(!sheetName)throw new Error('文件里没有工作表');
  let shared=[];
  if(files['xl/sharedStrings.xml']){
    const xml=files['xl/sharedStrings.xml'].toString('utf8');
    const siRe=/<si>([\s\S]*?)<\/si>/g;let m;
    while((m=siRe.exec(xml)))shared.push(unesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x=>x[1]).join('')));
  }
  return parseSheet(files[sheetName].toString('utf8'),shared);
}
export function readCsv(text){
  const clean=text.replace(/^\uFEFF/,'');
  const rows=[];let row=[],cell='',q=false;
  for(let i=0;i<clean.length;i++){
    const ch=clean[i];
    if(q){ if(ch==='"'){ if(clean[i+1]==='"'){cell+='"';i++} else q=false } else cell+=ch }
    else if(ch==='"')q=true;
    else if(ch===','){row.push(cell);cell=''}
    else if(ch==='\n'){row.push(cell);rows.push(row);row=[];cell=''}
    else if(ch!=='\r')cell+=ch;
  }
  if(cell||row.length){row.push(cell);rows.push(row)}
  return rows.map(r=>r.map(v=>String(v).trim())).filter(r=>r.some(v=>v!==''));
}
