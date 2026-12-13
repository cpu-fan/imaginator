const test=require('node:test'),assert=require('node:assert/strict');
const {createAppHarness}=require('./helpers/app-harness.js');
async function configured(h){await h.setFiles('data-file',[new File([Uint8Array.of(0,1,2,3,4,5,6)],'sample.bin',{type:'application/octet-stream'})]);await h.setValue('data-password','secret');await h.setValue('data-split-mode','count','change');await h.setValue('data-part-count','3');}
test('source sizes and split previews use Latin kB and MB labels',async()=>{
 const h=createAppHarness();
 await h.setFiles('data-file',[{name:'small.bin',size:2048}]);
 assert.match(h.nodes.get('data-file-info').textContent,/2 kB/);
 assert.match(h.nodes.get('data-split-summary').textContent,/2 kB/);
 await h.setFiles('data-file',[{name:'large.bin',size:2*1048576}]);
 assert.match(h.nodes.get('data-file-info').textContent,/2 MB/);
 assert.match(h.nodes.get('data-split-summary').textContent,/2 MB/);
});
test('preview supports count size decimal units and invalid parameters',async()=>{
 const h=createAppHarness();assert.equal(h.nodes.get('data-pack-single').checked,true);assert.equal(h.nodes.get('data-count-field').hidden,true);assert.equal(h.nodes.get('data-size-field').hidden,true);
 await h.setFiles('data-file',[{name:'large.bin',size:37*1048576}]);await h.setValue('data-split-mode','count','change');assert.match(h.nodes.get('data-split-summary').textContent,/4/);assert.match(h.nodes.get('data-split-summary').textContent,/9,25/);
 await h.setValue('data-split-mode','size','change');await h.setValue('data-part-size','20');assert.match(h.nodes.get('data-split-summary').textContent,/17/);assert.match(h.nodes.get('data-split-summary').textContent,/20/);
 await h.setFiles('data-file',[{name:'small.bin',size:2048}]);await h.setValue('data-part-size','0,5');await h.setValue('data-part-unit','KiB','change');assert.match(h.nodes.get('data-split-summary').textContent,/4/);
 await h.setValue('data-password','secret');await h.setValue('data-part-count','0');await h.setValue('data-split-mode','count','change');await h.submit('data');assert.equal(h.hasResult('data'),false);assert.match(h.status('data'),/част/);
});
test('creation slices data sequentially and publishes only a complete set',async()=>{
 let sessions=0,active=0,max=0;const slices=[];
 const h=createAppHarness({vaultCore:core=>({...core,async createEncryptSession(password){sessions++;const session=await core.createEncryptSession(password);return {async encryptPart(part){active++;max=Math.max(max,active);assert.equal(h.hasResult('data'),false);const result=await session.encryptPart(part);active--;return result;}};}})});
 class Source extends File {arrayBuffer(){throw new Error('Whole source read');}slice(start,end){slices.push([start,end]);return super.slice(start,end);}}
 await h.setFiles('data-file',[new Source([Uint8Array.of(0,1,2,3,4,5,6)],'sample.bin')]);await h.setValue('data-password','secret');await h.setValue('data-split-mode','count','change');await h.setValue('data-part-count','3');await h.submit('data');
 assert.deepEqual(slices,[[0,3],[3,5],[5,7]]);assert.equal(sessions,1);assert.equal(max,1);assert.deepEqual(h.entries('data').map(e=>e.name),['sample.part-001-of-003.png','sample.part-002-of-003.png','sample.part-003-of-003.png']);assert.equal(h.entries('data').every(e=>e.blob.type==='image/png'),true);h.unload();assert.equal(h.activeUrls.size,0);
});
test('single output keeps its name and 1000 parts use four digits',async()=>{
 const h=createAppHarness();await configured(h);await h.setValue('data-split-mode','single','change');await h.submit('data');assert.equal(h.entries('data')[0].name,'sample.png');
 await h.setFiles('data-file',[new File([new Uint8Array(1000)],'sample.bin')]);await h.setValue('data-split-mode','count','change');await h.setValue('data-part-count','1000');await h.submit('data');assert.equal(h.entries('data')[0].name,'sample.part-0001-of-1000.png');assert.equal(h.entries('data')[999].name,'sample.part-1000-of-1000.png');h.unload();assert.equal(h.activeUrls.size,0);
});
for(const id of ['data-password','data-split-mode','data-part-count','data-part-size','data-part-unit'])test('changing '+id+' revokes every output URL',async()=>{
 const h=createAppHarness();await configured(h);await h.submit('data');const urls=[...h.activeUrls.keys()];assert.equal(urls.length,3);await h.setValue(id,id==='data-split-mode'?'size':'2',id==='data-split-mode'||id==='data-part-unit'?'change':'input');assert.equal(h.activeUrls.size,0);assert.equal(h.hasResult('data'),false);assert.equal(urls.every(u=>h.revokedUrls.has(u)),true);
});
test('source and tab changes clear all old downloads',async()=>{
 const h=createAppHarness();await configured(h);await h.submit('data');await h.setFiles('data-file',[new File(['x'],'new.bin')]);assert.equal(h.activeUrls.size,0);await h.setValue('data-part-count','1');await h.submit('data');assert.equal(h.entries('data').length,1);await h.dispatch('tab-extract','click');assert.equal(h.activeUrls.size,0);assert.equal(h.hasResult('data'),false);
});
for(const faults of [{nullAt:2},{throwAt:2},{urlAt:2}])test('failed result creation clears everything and permits retry '+JSON.stringify(faults),async()=>{
 const h=createAppHarness({faults});await configured(h);await h.submit('data');assert.equal(h.hasResult('data'),false);assert.equal(h.activeUrls.size,0);assert.equal(h.controlsDisabled(),false);await h.submit('data');assert.equal(h.entries('data').length,3);h.unload();
});
test('busy operation disables selects and prevents a second submit',async()=>{
 let release,started;const barrier=new Promise(r=>release=r),start=new Promise(r=>started=r);let sessions=0;
 const h=createAppHarness({vaultCore:core=>({...core,async createEncryptSession(p){sessions++;started();await barrier;return core.createEncryptSession(p);}})});await configured(h);const operation=h.submit('data');await start;assert.equal(h.controlsDisabled(),true);await h.submit('data');assert.equal(sessions,1);release();await operation;assert.equal(h.controlsDisabled(),false);h.unload();
});
test('filenames render as text rather than markup',async()=>{
 const h=createAppHarness();await h.setFiles('data-file',[new File(['x'],'<img onerror=boom>.bin')]);await h.setValue('data-password','secret');await h.submit('data');assert.equal(h.hasResult('data'),true);assert.equal(h.nodes.get('data-results').querySelectorAll('img').length,0);assert.match(h.nodes.get('data-results').textContent,/<img onerror=boom>/);h.unload();
});

const {makeV2Packet}=require('./helpers/v2-packet-fixture.js');
const Codec=require('../image-codec.js'),Core=require('../vault-core.js');
const setId='000102030405060708090a0b0c0d0e0f';
function pngPacket(packet,name='renamed.png') {const file=new File([Uint8Array.of(137,80,78,71,13,10,26,10)],name,{type:'image/png'});file.image=Codec.encodeData(packet);return file;}
function pngPart(index,bytes,offset,extra={}) {return pngPacket(makeV2Packet({setId,name:'original.bin',type:'application/octet-stream',index,count:3,totalSize:5,offset,length:bytes.length,...extra},Uint8Array.from(bytes)));}
const pngSet=()=>[pngPart(0,[0,255],0),pngPart(1,[42],2),pngPart(2,[7,8],3)];
async function extract(h,files,password='interop'){await h.setFiles('extract-image',files);await h.setValue('extract-password',password);await h.submit('extract');}
test('restore reorders renamed parts and returns exact original bytes and type',async()=>{
 const h=createAppHarness(),files=pngSet(),input=[files[2],files[0],files[1]];await extract(h,input);
 const entries=h.entries('extract');assert.equal(entries.length,1);assert.equal(entries[0].name,'original.bin');assert.equal(entries[0].blob.type,'application/octet-stream');assert.deepEqual([...new Uint8Array(await entries[0].blob.arrayBuffer())],[0,255,42,7,8]);assert.deepEqual(input,[files[2],files[0],files[1]]);assert.match(h.nodes.get('extract-image-info').textContent,/3/);h.unload();
});
test('single v2 empty and path-containing names restore correctly',async()=>{
 const h=createAppHarness();await extract(h,[pngPart(0,[],0,{count:1,totalSize:0,name:'../folder\\safe.bin',type:''})]);assert.equal(h.entries('extract')[0].name,'safe.bin');assert.equal(h.entries('extract')[0].blob.size,0);assert.equal(h.entries('extract')[0].blob.type,'application/octet-stream');h.unload();
});
test('legacy standalone file still restores',async()=>{
 const h=createAppHarness(),file={name:'old.txt',type:'text/plain',bytes:Uint8Array.of(65)};await extract(h,[pngPacket(await Core.encryptFile(file,'secret'))],'secret');assert.equal(h.entries('extract')[0].name,'old.txt');assert.deepEqual([...new Uint8Array(await h.entries('extract')[0].blob.arrayBuffer())],[65]);h.unload();
});
test('missing parts list every missing one-based number',async()=>{
 const h=createAppHarness();await extract(h,[pngPart(0,[1],0,{count:4,totalSize:4}),pngPart(2,[3],2,{count:4,totalSize:4})]);assert.equal(h.entries('extract').length,0);assert.match(h.status('extract'),/2.*4/);await extract(h,pngSet());assert.equal(h.entries('extract').length,1);h.unload();
});
test('duplicate part reports its number without returning data',async()=>{
 const h=createAppHarness(),files=pngSet();await extract(h,[files[0],files[0],files[1]]);assert.equal(h.hasResult('extract'),false);assert.match(h.status('extract'),/1/);await extract(h,files);assert.equal(h.entries('extract').length,1);h.unload();
});
test('same salt and filename do not permit mixing protected set IDs',async()=>{
 const h=createAppHarness(),files=pngSet();files[1]=pngPart(1,[42],2,{setId:'f'.repeat(32)});await extract(h,files);assert.equal(h.hasResult('extract'),false);assert.match(h.status('extract'),/набор/);await extract(h,pngSet());assert.equal(h.entries('extract').length,1);h.unload();
});
test('mixed versions and multiple legacy files are rejected',async()=>{
 const h=createAppHarness(),legacy=pngPacket(await Core.encryptFile({name:'old',type:'',bytes:Uint8Array.of(7)},'interop'));
 for(const files of [[legacy,legacy],[legacy,pngSet()[0]],[pngSet()[0],legacy]]){await extract(h,files);assert.equal(h.hasResult('extract'),false);assert.match(h.status('extract'),/один|смеш|формат|набор/);}
 await extract(h,pngSet());assert.equal(h.entries('extract').length,1);h.unload();
});
test('wrong ranges password damaged packet and JPEG never return a file',async()=>{
 const h=createAppHarness();
 const corrupt=makeV2Packet({setId,name:'x',type:'',index:0,count:1,totalSize:1,offset:0,length:1},Uint8Array.of(7));corrupt[corrupt.length-1]^=1;
 for(const [files,password] of [[ [pngSet()[0],pngPart(1,[42],3),pngSet()[2]],'interop'],[pngSet(),'wrong'],[[pngPacket(corrupt)],'interop'],[[new File(['jpeg'],'fake.png')],'interop']]){await extract(h,files,password);assert.equal(h.hasResult('extract'),false);assert.equal(h.activeUrls.size,0);}
 await extract(h,pngSet());assert.equal(h.entries('extract').length,1);h.unload();
});
test('more than 1000 PNGs are rejected before decoding',async()=>{
 let decodes=0;const h=createAppHarness({imageCodec:codec=>({...codec,decode(...args){decodes++;return codec.decode(...args);}})});await extract(h,Array(1001).fill(pngSet()[0]));assert.equal(decodes,0);assert.equal(h.hasResult('extract'),false);await extract(h,pngSet());assert.equal(h.entries('extract').length,1);h.unload();
});
test('failed restored Blob is cleared and the next attempt succeeds',async()=>{
 let calls=0;class FailingBlob extends Blob {constructor(...args){calls++;if(calls===1)throw new RangeError('Blob allocation failed');super(...args);}}
 const h=createAppHarness({globals:{Blob:FailingBlob}});await extract(h,pngSet());assert.equal(h.hasResult('extract'),false);assert.equal(h.activeUrls.size,0);assert.equal(h.controlsDisabled(),false);await extract(h,pngSet());assert.equal(h.entries('extract').length,1);h.unload();
});

for (const globals of [{crypto:null},{File:null}]) {
 test('missing browser API keeps mode selection and help available: '+Object.keys(globals)[0], async () => {
  const h = createAppHarness({globals});
  const notice = h.nodes.get('capability-notice');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /Обработка файлов недоступна/);
  assert.equal(h.nodes.get('open-guide').disabled, false);
  for (const mode of ['data', 'extract', 'hide']) {
   const tab = h.nodes.get('tab-'+mode);
   assert.equal(tab.disabled, false);
   await h.dispatch(tab.id, 'click');
   assert.equal(tab.getAttribute('aria-selected'), 'true');
   const form = h.nodes.get('panel-'+mode);
   assert.equal(form.hidden, false);
   assert.ok(form.querySelectorAll('input, button, select').every(control => control.disabled));
  }
 });
}

for (const [mode,names] of [['single',['sample.png']],['count',['sample.part-001-of-003.png','sample.part-002-of-003.png','sample.part-003-of-003.png']]]) test('creation automatically downloads complete PNG output '+mode,async()=>{
 const h=createAppHarness();await configured(h);await h.setValue('data-split-mode',mode,'change');await h.submit('data');
 assert.deepEqual(h.downloads().map(e=>e.name),names);assert.equal(h.downloads().every(e=>e.blob.type==='image/png'),true);h.unload();
});
test('failed PNG set never starts automatic downloads',async()=>{
 const h=createAppHarness({faults:{urlAt:2}});await configured(h);await h.submit('data');assert.equal(h.downloads().length,0);assert.equal(h.hasResult('data'),false);h.unload();
});

test('extraction automatically downloads the restored file',async()=>{
 const h=createAppHarness();await extract(h,pngSet());
 assert.deepEqual(h.downloads().map(e=>e.name),['original.bin']);
 assert.deepEqual([...new Uint8Array(await h.downloads()[0].blob.arrayBuffer())],[0,255,42,7,8]);h.unload();
});
test('failed extraction does not start a download',async()=>{
 const h=createAppHarness();await extract(h,pngSet(),'wrong');assert.equal(h.downloads().length,0);h.unload();
});
