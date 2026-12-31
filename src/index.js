const B32='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const enc=new TextEncoder(), now=()=>Math.floor(Date.now()/1000);
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
const sha=async s=>hex(await crypto.subtle.digest('SHA-256',enc.encode(s)));
export async function totp(secret,step){
  let bits='';for(const c of secret.replace(/[\s=]/g,'').toUpperCase())bits+=B32.indexOf(c).toString(2).padStart(5,'0');
  const key=await crypto.subtle.importKey('raw',new Uint8Array(bits.match(/.{8}/g).map(b=>parseInt(b,2))),{name:'HMAC',hash:'SHA-1'},false,['sign']);
  const msg=new DataView(new ArrayBuffer(8));msg.setUint32(4,step);
  const h=new Uint8Array(await crypto.subtle.sign('HMAC',key,msg.buffer)),o=h[19]&15;
  const n=((h[o]&127)<<24|h[o+1]<<16|h[o+2]<<8|h[o+3])%1e6;
  return String(n).padStart(6,'0');
}
const json=(d,status=200,h={})=>Response.json(d,{status,headers:{'cache-control':'no-store',...h}});
const cookie=(v,age)=>`__Host-s=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;
const token=r=>(r.headers.get('cookie')||'').match(/(?:^|; )__Host-s=([a-f0-9]{64})/)?.[1];
async function authed(r,env){
  const t=token(r);return !!t&&!!await env.DB.prepare('SELECT 1 FROM sessions WHERE token_hash=? AND expires>?').bind(await sha(t),now()).first();
}
async function login(r,env){
  const ip=r.headers.get('cf-connecting-ip')||'local',since=now()-900;
  await env.DB.prepare('DELETE FROM login_attempts WHERE at<?').bind(since).run();
  const c=await env.DB.prepare('SELECT COUNT(*) total, COALESCE(SUM(ip=?),0) mine FROM login_attempts').bind(ip).first();
  if(c.mine>=5||c.total>=30)return json({error:'Too many attempts. Wait 15 minutes.'},429);
  await env.DB.prepare('INSERT INTO login_attempts VALUES(?,?)').bind(ip,now()).run();
  const {phone,code}=await r.json().catch(()=>({})),step=Math.floor(now()/30);
  let match=0;
  if(env.TOTP_SECRET&&phone===env.ADMIN_PHONE)for(const s of [step-1,step,step+1])if(await totp(env.TOTP_SECRET,s)===code)match=s;
  // one statement, so a code cannot be used twice
  const used=match&&await env.DB.prepare('UPDATE totp_state SET last_step=? WHERE id=1 AND last_step<?').bind(match,match).run();
  if(!used?.meta?.changes)return json({error:'Login failed'},401);
  const t=hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('DELETE FROM sessions').run(); // one active session
  await env.DB.prepare('INSERT INTO sessions VALUES(?,?)').bind(await sha(t),now()+28800).run();
  return json({ok:true},200,{'set-cookie':cookie(t,28800)});
}
const slug=t=>t.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
async function api(r,env,url){
  const type=url.pathname==='/api/upload'?'image/':'application/json';
  if(r.method!=='GET'&&(r.headers.get('origin')!==url.origin||!r.headers.get('content-type')?.startsWith(type)))return json({error:'Forbidden'},403);
  if(url.pathname==='/api/login'&&r.method==='POST')return login(r,env);
  if(!await authed(r,env))return json({error:'Unauthorised'},401);
  if(url.pathname==='/api/logout'&&r.method==='POST'){await env.DB.prepare('DELETE FROM sessions').run();return json({ok:true},200,{'set-cookie':cookie('',0)});}
  if(url.pathname==='/api/upload'&&r.method==='POST'){
    if(Number(r.headers.get('content-length'))>5e6)return json({error:'Image must be under 5 MB'},413);
    const buf=await r.arrayBuffer(),h=hex(buf.slice(0,12));
    if(buf.byteLength>5e6)return json({error:'Image must be under 5 MB'},413);
    // trust the file's own bytes, not its name or declared type
    const ext=h.startsWith('ffd8ff')?'jpeg':h.startsWith('89504e470d0a1a0a')?'png':h.startsWith('52494646')&&h.slice(16)==='57454250'?'webp':null;
    if(!ext)return json({error:'Use a JPG, PNG or WebP image'},415);
    const key=crypto.randomUUID()+'.'+ext;
    await env.MEDIA.put(key,buf,{httpMetadata:{contentType:'image/'+ext}});
    return json({url:'/media/'+key});
  }
  if(url.pathname==='/api/home'){
    if(r.method==='PUT'){const b=await r.json().catch(()=>({}));
      await env.DB.prepare('UPDATE home SET heading=?,intro=? WHERE id=1').bind(String(b.heading||'').slice(0,100),String(b.intro||'').slice(0,500)).run();}
    return json(await env.DB.prepare('SELECT heading,intro FROM home WHERE id=1').first());
  }
  const [,id]=url.pathname.match(/^\/api\/products(?:\/(\d+))?$/)||(url.pathname==='/'?[]:[null,null]);
  if(id===null)return json({error:'Not found'},404);
  if(r.method==='GET')return json((await env.DB.prepare('SELECT * FROM products ORDER BY position,id').all()).results);
  if(r.method==='DELETE'&&id){await env.DB.prepare('DELETE FROM products WHERE id=?').bind(id).run();return json({ok:true});}
  const b=await r.json().catch(()=>null),s=(v,n)=>String(v??'').trim().slice(0,n);
  if(!b||!s(b.name,100)||!slug(s(b.name,100))||(b.image&&!/^(https:\/\/[^\s"<>]+|\/media\/[\w.-]+)$/.test(b.image)))return json({error:'Name required; image must be an https link'},400);
  const v=[slug(s(b.name,100)),s(b.name,100),s(b.price,50),s(b.description,2000),s(b.image,500),Number(b.position)|0,b.published?1:0];
  try{
    if(r.method==='POST'&&!id)await env.DB.prepare('INSERT INTO products(slug,name,price,description,image,position,published) VALUES(?,?,?,?,?,?,?)').bind(...v).run();
    else if(r.method==='PUT'&&id)await env.DB.prepare('UPDATE products SET slug=?,name=?,price=?,description=?,image=?,position=?,published=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(...v,id).run();
    else return json({error:'Method not allowed'},405);
  }catch{return json({error:'A product with this name already exists'},409);}
  return json({ok:true});
}
const esc=s=>String(s).replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
const wa=n=>'https://wa.me/919831102291?text='+encodeURIComponent(`Hello Asirbad Creation, I am interested in ordering ${n}. Please provide more details.`);
const card=p=>`<div class="card"><img src="${esc(p.image)}" alt="${esc(p.name)}"><div class="card-content"><h3>${esc(p.name)}</h3><div class="price">${esc(p.price)}</div>${p.description?`<p>${esc(p.description)}</p>`:''}<a href="${esc(wa(p.name))}" class="btn">Order</a></div></div>`;
const SITE='https://asirbadcreation.in';
async function page(env,url){
  let path=url.pathname==='/'?'/index.html':url.pathname;
  if(path==='/admin')path='/admin.html';
  const published=async()=>(await env.DB.prepare('SELECT * FROM products WHERE published=1 ORDER BY position,id').all()).results;
  if(path==='/sitemap.xml'){
    const u=['/','/products.html',...(await published()).map(p=>'/product.html?p='+p.slug)];
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${u.map(x=>`<url><loc>${SITE+x}</loc></url>`).join('')}</urlset>`,{headers:{'content-type':'application/xml'}});
  }
  if(path.startsWith('/media/')){
    const o=await env.MEDIA.get(path.slice(7));
    return o?new Response(o.body,{headers:{'content-type':o.httpMetadata.contentType,'x-content-type-options':'nosniff','cache-control':'public, max-age=31536000, immutable'}}):new Response('Not found',{status:404});
  }
  if(path==='/robots.txt')return new Response(`User-agent: *\nDisallow: /admin\nSitemap: ${SITE}/sitemap.xml\n`);
  const res=await env.ASSETS.fetch(new Request(url.origin+path));
  if(!['/index.html','/products.html','/product.html'].includes(path)||!res.ok)return res;
  let title='Printing & ID Cards in Dum Dum, Kolkata | Asirbad Creation',desc='ID cards, lanyards, visiting cards and custom printing from Asirbad Creation, Dum Dum, Kolkata. Order on WhatsApp.',canon=path==='/index.html'?'/':path,status=200,list;
  if(path==='/products.html'){title='Printing Products & Prices | Asirbad Creation, Kolkata';list=await published();}
  if(path==='/product.html'){
    const p=(await published()).find(p=>p.slug===url.searchParams.get('p'));
    if(p){title=`${p.name} | Asirbad Creation, Kolkata`;desc=`${p.name}, ${p.price}. ${p.description||'Order on WhatsApp from Asirbad Creation, Dum Dum, Kolkata.'}`.slice(0,160);canon+='?p='+p.slug;}else status=404;
  }
  const biz=JSON.stringify({'@context':'https://schema.org','@type':'LocalBusiness',name:'Asirbad Creation',url:SITE,telephone:'+919831102291',address:{'@type':'PostalAddress',addressLocality:'Dum Dum, Kolkata',addressCountry:'IN'}});
  let rw=new HTMLRewriter()
    .on('title',{element:e=>{e.setInnerContent(title)}})
    .on('link[href="upgrade.css"],script[src="upgrade.js"],meta[name="description"],link[rel="canonical"]',{element:e=>{e.remove()}})
    .on('head',{element:e=>{e.append(`<meta name="description" content="${esc(desc)}"><link rel="canonical" href="${SITE+canon}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:image" content="${SITE}/template.png"><link rel="stylesheet" href="upgrade.css"><script type="application/ld+json">${biz}</script>`,{html:true})}});
  rw=rw.on('body',{element:e=>{e.append('<script src="upgrade.js"></script>',{html:true})}});
  if(list)rw=rw.on('div.products',{element:e=>{e.setInnerContent(list.map(card).join(''),{html:true})}});
  if(path==='/index.html'){
    const h=await env.DB.prepare('SELECT heading,intro FROM home WHERE id=1').first();
    if(h.heading)rw=rw.on('.hero-content h1',{element:e=>{e.setInnerContent(h.heading)}});
    if(h.intro)rw=rw.on('.hero-content p',{element:e=>{e.setInnerContent(h.intro)}});
  }
  const out=rw.transform(res);
  return new Response(out.body,{status,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-cache'}});
}
export default{fetch(r,env){const url=new URL(r.url);return url.pathname.startsWith('/api/')?api(r,env,url):page(env,url);}};
