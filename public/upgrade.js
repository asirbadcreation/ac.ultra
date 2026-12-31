(()=>{
const slug=t=>t.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
// add the missing 91 country code
const fixWa=root=>root.querySelectorAll('a[href*="wa.me/9831102291"]').forEach(a=>a.href=a.getAttribute('href').replace('wa.me/9831102291','wa.me/919831102291'));
fixWa(document);
// product cards open their own page
document.querySelectorAll('.products .card').forEach(c=>{
  const url='product.html?p='+slug(c.querySelector('h3').textContent);
  [c.querySelector('img'),c.querySelector('h3')].forEach(el=>{
    const a=document.createElement('a');a.href=url;a.className='open';el.replaceWith(a);a.append(el);
    if(el.tagName==='IMG'){el.alt=c.querySelector('h3').textContent;el.loading='lazy';}
  });
});
// products page search, including ?q= from the home page
const box=document.getElementById('searchInput');
if(box){
  const none=document.createElement('p');none.className='empty';none.textContent='No products match your search.';none.hidden=true;
  document.querySelector('.products').after(none);
  const update=()=>none.hidden=[...document.querySelectorAll('.products .card')].some(c=>c.style.display!=='none');
  box.addEventListener('keyup',update);
  box.value=new URLSearchParams(location.search).get('q')||'';
  box.dispatchEvent(new Event('keyup'));
}
// home search: type, then press Enter
const home=document.querySelector('.nav-search');
if(home){
  home.onclick=null;home.enterKeyHint='search';home.setAttribute('aria-label','Search products');
  home.addEventListener('keydown',e=>{if(e.key==='Enter')location.href='products.html?q='+encodeURIComponent(home.value);});
}
// magnetic buttons: follow a nearby mouse, or a finger while pressed
if(!matchMedia('(prefers-reduced-motion:reduce)').matches){
  const all='.btn,button,.tile';
  const pull=(b,e)=>{
    const r=b.getBoundingClientRect(),[ox,oy]=(b.style.translate||'0px 0px').split(' ').map(parseFloat);
    const dx=e.clientX-(r.left-(ox||0)+r.width/2),dy=e.clientY-(r.top-(oy||0)+r.height/2);
    const near=Math.abs(dx)<r.width/2+50&&Math.abs(dy)<r.height/2+50;
    const max=v=>Math.max(-14,Math.min(14,v*.3));
    b.style.translate=near?`${max(dx)}px ${max(dy)}px`:'';
  };
  const reset=()=>document.querySelectorAll(all).forEach(b=>b.style.translate='');
  addEventListener('pointermove',e=>{if(e.pointerType==='mouse')document.querySelectorAll(all).forEach(b=>pull(b,e))},{passive:true});
  addEventListener('pointerdown',e=>{const b=e.target.closest(all);if(b&&e.pointerType!=='mouse')pull(b,e)},{passive:true});
  ['pointerup','pointercancel'].forEach(t=>addEventListener(t,e=>{if(e.pointerType!=='mouse')setTimeout(reset,180)}));
}
// product.html reads its data from products.html, so there is one product list to maintain
const view=document.getElementById('product');
if(view) fetch('products.html').then(r=>r.text()).then(html=>{
  const d=new DOMParser().parseFromString(html,'text/html');fixWa(d);
  document.head.prepend(d.querySelector('style'));
  view.before(d.querySelector('.navbar'));
  const want=new URLSearchParams(location.search).get('p');
  const c=[...d.querySelectorAll('.products .card')].find(c=>slug(c.querySelector('h3').textContent)===want);
  if(!c) throw 0;
  const name=c.querySelector('h3').textContent;document.title=name+' | Asirbad Creation';
  const meta=document.createElement('meta');meta.name='description';
  meta.content=name+', '+c.querySelector('.price').textContent+'. Order on WhatsApp from Asirbad Creation, Dum Dum, Kolkata.';
  const canon=document.createElement('link');canon.rel='canonical';canon.href='https://asirbadcreation.in/product.html?p='+want;
  document.head.append(meta,canon);
  view.className='detail';
  view.innerHTML='<img><div><h1></h1><p class="price"></p><p><a class="btn">Order on WhatsApp</a></p><p><a href="products.html">Back to products</a></p></div>';
  view.querySelector('img').src=c.querySelector('img').src;view.querySelector('img').alt=name;
  view.querySelector('h1').textContent=name;
  view.querySelector('.price').textContent=c.querySelector('.price').textContent;
  const info=c.querySelector('.card-content p');if(info)view.querySelector('.price').after(info.cloneNode(true));
  view.querySelector('.btn').href=c.querySelector('.btn').getAttribute('href');
}).catch(()=>view.innerHTML='Product not found. <a href="products.html">See all products</a>');
})();
