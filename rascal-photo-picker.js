const rosterFile = /^(.+)-([1-5])\.(png|webp)$/i;
const idFor = (name,slot) => JSON.stringify([name,slot]);
const normalize = value => value.normalize('NFC');
const LIMIT_BYTES = 12 * 1024 * 1024;

function openDatabase(){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open('rascal-card-photos-2026',1);
  req.onupgradeneeded=()=>{
   req.result.createObjectStore('photos',{keyPath:'id'});
   req.result.createObjectStore('choices',{keyPath:'name'});
  };
  req.onerror=()=>reject(req.error);
  req.onblocked=()=>reject(Error('Database busy'));
  req.onsuccess=()=>resolve(req.result);
 });
}

function dbOperation(db,store,mode,operation){
 return new Promise((resolve,reject)=>{
  const transaction=db.transaction(store,mode);
  let value;
  try{
   const result=operation(transaction.objectStore(store));
   if(result)result.onsuccess=()=>{value=result.result};
  }catch(error){transaction.abort();reject(error);return;}
  transaction.oncomplete=()=>resolve(value);
  transaction.onerror=()=>reject(transaction.error);
  transaction.onabort=()=>reject(transaction.error??Error('Transaction aborted'));
 });
}

async function readPicture(f){
 const bytes=new Uint8Array(await f.slice(0,12).arrayBuffer());
 const png=[137,80,78,71,13,10,26,10].every((v,i)=>v===bytes[i]);
 const webp=String.fromCharCode(...bytes.slice(0,4))==='RIFF'
   &&String.fromCharCode(...bytes.slice(8,12))==='WEBP';
 const type=png?'image/png':webp?'image/webp':null;
 if(!type)return null;
 const blob=new Blob([f],{type});
 const image=await createImageBitmap(blob);
 const {width,height}=image;
 image.close();
 if(width<100||height<100||width*height>18000000)return null;
 return {blob,fullCard:Math.abs(width/height-54/86)<.014};
}

export function attachPhotoPicker({players,front,panel}){
 const playerNames=new Map(players.map(({name})=>[normalize(name),name]));
 const files=panel.querySelector('#rp-files');
 const cards=panel.querySelector('#rp-choices');
 const status=panel.querySelector('#rp-status');
 const title=panel.querySelector('#rp-title');
 const photos=new Map(),choices=new Map(),urls=new Map();
 let current=null,db=null,busy=false;
 const announce=s=>{status.textContent=s};
 const revoke=()=>{
  for(const url of urls.values())URL.revokeObjectURL(url);
  urls.clear();
 };
 const draw=()=>{
  revoke();
  cards.replaceChildren();
  front.querySelector('.rp-portrait')?.remove();
  if(!current)return;
  const chosen=choices.get(current.name)??0;
  title.textContent=current.name+' 사진 후보';
  let count=0;
  const appendChoice=(slot,record)=>{
   const btn=document.createElement('button');
   btn.type='button';
   btn.className='rp-choice';
   btn.textContent=slot?slot+'번':'없음';
   btn.setAttribute('aria-label',slot?'사진 '+slot+'번':'사진 없음');
   btn.setAttribute('aria-pressed',String(chosen===slot));
   if(record){
    const url=URL.createObjectURL(record.blob);
    urls.set(slot,url);
    const thumb=new Image();
    thumb.src=url;
    thumb.alt='';
    btn.prepend(thumb);
    if(chosen===slot){
     const hero=new Image();
     hero.src=url;
     hero.alt=current.name+' 카드 사진';
     hero.className='rp-portrait'+(record.fullCard?' rp-full-card':'');
     hero.dataset.slot=String(slot);
     front.prepend(hero);
    }
   }
   btn.addEventListener('click',async()=>{
    const name=current.name;
    const previous=choices.get(name)??0;
    choices.set(name,slot);draw();
    if(!db)return;
    try{
     await dbOperation(db,'choices','readwrite',store=>store.put({name,slot}));
    }catch{
     choices.set(name,previous);draw();
     announce('사진 선택을 저장하지 못했어요. 브라우저 저장 공간을 확인해 주세요.');
    }
   });
   cards.append(btn);
  };
  appendChoice(0,null);
  for(let i=1;i<=5;i++){
   const photo=photos.get(idFor(current.name,i));
   if(photo){appendChoice(i,photo);count++;}
  }
  if(!count){
   const empty=document.createElement('span');
   empty.className='rp-empty';
   empty.textContent='불러온 사진이 없어요.';
   cards.append(empty);
  }
 };
 const ready=(async()=>{
  try{
   db=await openDatabase();
   const [saved,selected]=await Promise.all([
    dbOperation(db,'photos','readonly',store=>store.getAll()),
    dbOperation(db,'choices','readonly',store=>store.getAll()),
   ]);
   for(const photo of saved)if(playerNames.has(photo.name)&&Number.isInteger(photo.slot)&&photo.slot>=1&&photo.slot<=5&&photo.blob instanceof Blob)photos.set(photo.id,photo);
   for(const {name,slot} of selected)if(playerNames.has(name)&&(slot===0||photos.has(idFor(name,slot))))choices.set(name,slot);
   draw();
  }catch{
   db=null;
   announce('이 브라우저에서는 사진을 새로고침 후까지 저장할 수 없어요.');
  }
 })();
 files.addEventListener('change',async()=>{
  if(busy)return;
  const selected=[...files.files];
  files.value='';
  if(!selected.length)return;
  files.disabled=busy=true;
  try{
   await ready;
   let skipped=0;
   const collection=new Map();
   for(const f of selected){
    const m=normalize(f.name).match(rosterFile), name=m&&playerNames.get(m[1]);
    if(!name||!f.size||f.size>LIMIT_BYTES){skipped++;continue;}
    const slot=Number(m[2]),id=idFor(name,slot);
    if(collection.has(id)){skipped++;continue;}
    try{
     const picture=await readPicture(f);
     if(!picture){skipped++;continue;}
     collection.set(id,{id,name,slot,...picture});
    }catch{skipped++;}
   }
   if(db&&collection.size)await dbOperation(db,'photos','readwrite',store=>{
    for(const photo of collection.values())store.put(photo);
   });
   for(const [id,photo] of collection)photos.set(id,photo);
   draw();
   announce(collection.size+'장 불러왔어요.'+(skipped?' '+skipped+'장은 이름·형식·크기 또는 중복 때문에 건너뛰었어요.':'')+
    (!db?' 새로고침하면 사진이 사라져요.':''));
  }catch{
   announce('사진을 저장하지 못했어요. 파일 크기나 브라우저 저장 공간을 확인해 주세요.');
  }finally{files.disabled=busy=false;}
 });
 return {select(player){current=player;draw();}};
}
