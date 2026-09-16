const $ = id => document.getElementById(id);
let token = ''; let view = 'overview'; let busy = false; let refreshTimer; let requestKey = null; let requestPayload = null;
const titles = { overview:'Ringkasan operasional',sites:'Site',employees:'Pegawai',devices:'Device',licenses:'Lisensi',jobs:'Pekerjaan background' };
const kindFor = { sites:'site.create',employees:'employee.create',devices:'device.create',licenses:'license.create' };
function node(tag,text,className) { const result = document.createElement(tag); if (text != null) result.textContent = text; if (className) result.className = className; return result; }
function feedback(text,error = false) { $('feedback').textContent = text; $('feedback').className = error ? 'error' : ''; }
async function api(path,{ method = 'GET',body,key } = {}) {
  const requestToken = token;
  const response = await fetch(path,{ method, headers: { Authorization:`Bearer ${token}`, ...(body ? { 'Content-Type':'application/json' } : {}), ...(key ? { 'Idempotency-Key':key } : {}) }, body:body ? JSON.stringify(body) : undefined, signal:AbortSignal.timeout(12000), cache:'no-store' });
  const result = await response.json();
  if (requestToken !== token) throw new Error('Sesi berubah. Muat kembali data.');
  if (!response.ok) { if (response.status === 401) logout(); throw new Error(result.error || 'Permintaan belum berhasil.'); }
  return result;
}
function table(host,columns,rows) {
  host.replaceChildren();
  if (!rows.length) { host.append(node('p','Belum ada data untuk ditampilkan.','empty')); return; }
  const wrapper=node('div',null,'table-wrap'),t=node('table'),head=node('thead'),hr=node('tr'),body=node('tbody');
  columns.forEach(([label]) => { const th=node('th',label); th.scope='col'; hr.append(th); }); head.append(hr);
  rows.forEach(row => { const tr=node('tr'); columns.forEach(([,field]) => { const td=node('td'); const value=typeof field==='function' ? field(row) : row[field]; if (value instanceof Node) td.append(value); else td.textContent=value ?? '—'; tr.append(td); }); body.append(tr); });
  t.append(head,body);wrapper.append(t);host.append(wrapper);
}
async function overview() {
  const result = await api('/api/overview');
  $('metrics').replaceChildren();
  for (const [key,label] of [['sites','Site'],['employees','Pegawai'],['devices','Device'],['licenses','Lisensi'],['queued','Job menunggu'],['failed','Job gagal'],['pending_outbox','Pesan belum terkirim']]) {
    const card=node('div',null,'metric');card.append(node('span',label),node('strong',result.counts[key]));$('metrics').append(card);
  }
  table($('alerts'),[['Lisensi','sku'],['Berlaku sampai','expiry_date'],['Sisa hari','days_remaining'],['Diperiksa','as_of']],result.alerts);
  $('reports').replaceChildren();
  if (!result.reports.length) $('reports').append(node('p','Belum ada laporan. Buat laporan untuk mengambil ringkasan saat ini.','empty'));
  result.reports.forEach(report => { const card=node('article',null,'report-card');card.append(node('strong',report.as_of),node('p',`${report.summary.employees} pegawai · ${report.summary.devices} device · ${report.summary.licenses} lisensi · ${report.summary.expired_licenses} kedaluwarsa`));$('reports').append(card); });
}
const columns = { sites:[['Nama','name'],['Kota','city']],employees:[['Nama','full_name'],['Email','email'],['Jabatan','title'],['Site','site']],devices:[['Asset tag','asset_tag'],['Nama','name'],['Site','site'],['Pegawai','employee']],licenses:[['Penerbit','issuer'],['SKU','sku'],['Kedaluwarsa','expiry_date'],['Site','site']] };
async function inventory(rebuildForm = false) {
  const selectedView = view;
  const result=await api(`/api/inventory/${selectedView}`);
  if (view !== selectedView) return;
  $('list-title').textContent=titles[view];$('form-title').textContent=`Tambah ${titles[view].toLowerCase()}`;
  table($('inventory-table'),columns[view],result.items);
  if (!rebuildForm) return;
  const sites = view==='sites' ? [] : (await api('/api/inventory/sites')).items;
  const employees = view==='devices' ? (await api('/api/inventory/employees')).items : [];
  if (view !== selectedView) return;
  $('form-fields').replaceChildren();requestKey=null;requestPayload=null;
  function field(name,label,type='text',items,optional=false) {
    const id=`field-${name}`,l=node('label',label);l.htmlFor=id;
    const input=node(items ? 'select':'input');input.id=id;input.name=name;input.required=!optional;
    if (items) { const placeholder=node('option',optional?'Tidak ditentukan':'Pilih…');placeholder.value='';input.append(placeholder);items.forEach(item=>{ const option=node('option',item.label);option.value=item.id;input.append(option); }); }
    else { input.type=type;input.maxLength=name==='email'?254:name==='assetTag'?64:120; }
    $('form-fields').append(l,input);
  }
  if (view==='sites') { field('name','Nama site');field('city','Kota'); }
  if (view==='employees') { field('fullName','Nama lengkap');field('email','Email','email');field('title','Jabatan'); }
  if (view==='devices') { field('assetTag','Asset tag');field('name','Nama device'); }
  if (view==='licenses') { field('issuer','Penerbit');field('sku','SKU');field('expiryDate','Tanggal kedaluwarsa','date'); }
  if (view!=='sites') field('siteId','Site','text',sites.map(s=>({id:s.id,label:s.name})),view==='licenses');
  if (view==='devices') field('employeeId','Pegawai (harus satu site)','text',employees.map(e=>({id:e.id,label:`${e.full_name} · ${e.site}`})),true);
}
async function jobs() {
  const result=await api('/api/jobs');
  table($('jobs-table'),[['Jenis','kind'],['Status',r=>node('span',r.status,`badge ${r.status}`)],['Percobaan','attempts'],['Hasil',r=>r.error || (r.result ? 'Selesai' : 'Menunggu worker')],['Aksi',r=>{
    const actions=node('div'),detail=node('button','Detail','secondary');detail.addEventListener('click',async()=>{try{$('job-json').textContent=JSON.stringify(await api(`/api/jobs/${r.id}`),null,2);$('job-details').hidden=false;$('job-details').open=true;}catch(e){feedback(e.message,true);}});actions.append(detail);
    if(r.status==='failed'){const retry=node('button','Retry','secondary');retry.addEventListener('click',async()=>{retry.disabled=true;try{await api(`/api/jobs/${r.id}/retry`,{method:'POST'});feedback('Job dijadwalkan ulang.');await jobs();}catch(e){feedback(e.message,true);retry.disabled=false;}});actions.append(retry);}return actions;
  }]],result.items);
}
async function refresh(rebuild=false) {
  if (!token || busy) return;busy=true;
  try { if(view==='overview') await overview(); else if(view==='jobs') await jobs();else await inventory(rebuild); }
  catch(e){feedback(e.message,true);}finally{busy=false;}
}
function logout(){token='';clearInterval(refreshTimer);requestKey=null;requestPayload=null;$('login').hidden=false;$('content').hidden=true;$('logout').hidden=true;$('refresh').hidden=true;$('api-token').value='';$('job-json').textContent='';$('job-details').hidden=true;for(const id of ['metrics','alerts','reports','jobs-table','inventory-table','form-fields'])$(id).replaceChildren();}
$('login-form').addEventListener('submit',async event=>{event.preventDefault();token=$('api-token').value.trim();try{await api('/api/overview');$('api-token').value='';$('login').hidden=true;$('content').hidden=false;$('logout').hidden=false;$('refresh').hidden=false;feedback('');await refresh(true);clearInterval(refreshTimer);refreshTimer=setInterval(()=>refresh(),10000);}catch(e){logout();feedback(e.message,true);}});
$('logout').addEventListener('click',()=>{logout();feedback('Sesi lokal diakhiri.');});$('refresh').addEventListener('click',()=>refresh());
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',async()=>{if(busy)return;view=button.dataset.view;$('page-title').textContent=titles[view];document.querySelectorAll('[data-view]').forEach(b=>{if(b===button)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});$('overview-view').hidden=view!=='overview';$('jobs-view').hidden=view!=='jobs';$('inventory-view').hidden=['overview','jobs'].includes(view);feedback('');await refresh(true);}));
$('create-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=event.submitter;button.disabled=true;
  const data={kind:kindFor[view],payload:Object.fromEntries(new FormData(event.target))};const serialized=JSON.stringify(data);
  if(requestPayload!==serialized){requestPayload=serialized;requestKey=crypto.randomUUID();}
  try{const job=await api('/api/jobs',{method:'POST',body:data,key:requestKey});feedback(`Job ${job.id} diterima (${job.status}). Pantau hasilnya pada menu Pekerjaan.`);requestKey=null;requestPayload=null;event.target.reset();}
  catch(e){feedback(e.message,true);}finally{button.disabled=false;}
});
for(const [id,kind] of [['scan','license.scan'],['report','report.generate']]) $(id).addEventListener('click',async()=>{
  $(id).disabled=true;try{const asOf=new Date().toISOString().slice(0,10);const payload=kind==='license.scan'?{asOf,thresholdDays:30}:{asOf};const job=await api('/api/jobs',{method:'POST',body:{kind,payload},key:crypto.randomUUID()});feedback(`Job ${job.id} masuk antrean.`);await refresh();}catch(e){feedback(e.message,true);}finally{$(id).disabled=false;}
});
