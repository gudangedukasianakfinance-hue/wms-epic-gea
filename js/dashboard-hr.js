(function (global) {
  'use strict';
  var WMS = global.WMS = global.WMS || {};
  var api = WMS.api;
  var state = { data: null, universe: [], filterName: '', filterStatus: '', search: '', loading: false, outletPage: 1, outletPageSize: 10, modalPage: 1, modalPageSize: 10 };
  function el(id) { return document.getElementById(id); }
  function text(value) { return String(value == null ? '' : value).trim(); }
  function escapeHtml(value) { return text(value).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); }); }
  function formatDate(value) { var s=text(value), m=s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (!m) return s || '-'; try { return new Intl.DateTimeFormat('id-ID',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(Date.UTC(+m[1],+m[2]-1,+m[3]))); } catch (e) { return s.slice(0,10); } }
  function readSession() { try { var value=JSON.parse(global.sessionStorage.getItem('wms.session.v1')||'null');return value&&value.token&&value.user?value:null; } catch (e) { return null; } }
  function roleOfSession(session) { return text(session && session.user && session.user.role).toUpperCase(); }
  function isMonitoringViewerRole(role) { var r = String(role||'').toUpperCase(); if (r==='SPV') r='SUPERVISOR'; return r === 'SUPERVISOR' || r === 'HOD'; }
  function operationalPageForSession(session) { var code = text(session && (session.warehouse || session.user && session.user.aksesGudang)).toUpperCase(); return code === 'GEA' ? 'pt-gea.html' : 'cv-epic.html'; }
  function ensureMonitoringAccess() {
    var session = readSession();
    var role = roleOfSession(session);
    if (!session || !session.token || !session.user || !isMonitoringViewerRole(role)) {
      try { global.location.replace(operationalPageForSession(session)); } catch (e) {}
      return false;
    }
    return true;
  }
  function updatedBy() { var session=readSession(),user=session&&session.user;return text(user&&(user.namaLengkap||user.username))||'HR Public'; }
  function request(action, params) { var payload=Object.assign({},params||{});if(action==='HR_WATCHLIST_SAVE'||action==='HR_WATCHLIST_TOGGLE'){var session=readSession();if(session)payload.token=session.token;payload.updated_by=updatedBy();payload.dibuatOleh=updatedBy();}return api.request(action,payload,{skipAuth:true}); }
  function setText(id, value) { var node=el(id); if(node) node.textContent=value; }
  function toast(message, type) { var root=el('hr-toast-root'); if(!root)return; var node=document.createElement('div'); node.className='hr-toast hr-toast--'+(type||'info'); node.textContent=message; root.appendChild(node); global.setTimeout(function(){if(node.parentNode)node.parentNode.removeChild(node);},3500); }
  var PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
  function paginate(items, page, pageSize) {
    var list = Array.isArray(items) ? items : [];
    var size = PAGE_SIZE_OPTIONS.indexOf(Number(pageSize)) !== -1 ? Number(pageSize) : 10;
    var totalPages = Math.max(1, Math.ceil(list.length / size));
    var current = Math.min(Math.max(1, Number(page) || 1), totalPages);
    var startIndex = (current - 1) * size;
    var endIndex = Math.min(startIndex + size, list.length);
    return {
      items: list.slice(startIndex, endIndex),
      total: list.length,
      page: current,
      pageSize: size,
      totalPages: totalPages,
      start: list.length ? startIndex + 1 : 0,
      end: endIndex
    };
  }
  function renderPagination(container, meta) {
    if (!container) return;
    if (!meta || !meta.total) { container.innerHTML = ''; container.hidden = true; return; }
    container.hidden = false;
    var buttons = '';
    for (var p = Math.max(1, meta.page - 2); p <= Math.min(meta.totalPages, meta.page + 2); p++) {
      buttons += '<button type="button" class="btn btn--ghost btn--sm ' + (p === meta.page ? 'is-active' : '') + '" data-page="' + p + '"' + (p === meta.page ? ' aria-current="page"' : '') + '>' + p + '</button>';
    }
    var sizes = PAGE_SIZE_OPTIONS.map(function (size) {
      return '<option value="' + size + '"' + (size === meta.pageSize ? ' selected' : '') + '>' + size + ' / hal.</option>';
    }).join('');
    container.innerHTML = '<div class="pagination">' +
      '<div class="pagination__meta" aria-live="polite">' + meta.start + '&ndash;' + meta.end + ' dari ' + meta.total + '</div>' +
      '<div class="pagination__controls">' +
        '<button type="button" class="btn btn--ghost btn--sm" data-page="1" aria-label="Halaman pertama"' + (meta.page <= 1 ? ' disabled' : '') + '>&laquo;</button>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-page="' + (meta.page - 1) + '" aria-label="Halaman sebelumnya"' + (meta.page <= 1 ? ' disabled' : '') + '>&lsaquo;</button>' +
        buttons +
        '<button type="button" class="btn btn--ghost btn--sm" data-page="' + (meta.page + 1) + '" aria-label="Halaman berikutnya"' + (meta.page >= meta.totalPages ? ' disabled' : '') + '>&rsaquo;</button>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-page="' + meta.totalPages + '" aria-label="Halaman terakhir"' + (meta.page >= meta.totalPages ? ' disabled' : '') + '>&raquo;</button>' +
        '<select class="select select--sm pagination__size" data-page-size aria-label="Jumlah baris per halaman">' + sizes + '</select>' +
      '</div></div>';
  }
  function bindPager(container, onChange) {
    if (!container || container.__hrPagerBound) return;
    container.__hrPagerBound = true;
    container.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-page]') : null;
      if (!button || button.disabled) return;
      var page = parseInt(button.getAttribute('data-page'), 10);
      if (page > 0) onChange('page', page);
    });
    container.addEventListener('change', function (event) {
      var select = event.target.closest ? event.target.closest('[data-page-size]') : null;
      if (!select) return;
      var size = parseInt(select.value, 10);
      if (size > 0) onChange('size', size);
    });
  }
  function visibleBranches() { var all=state.data&&Array.isArray(state.data.branches)?state.data.branches:[]; return all.filter(function(b){return (!state.filterName||text(b.Nama_Outlet_Resmi).toLowerCase().indexOf(state.filterName.toLowerCase())>=0)&&(!state.filterStatus||b.statusCode===state.filterStatus);}); }
  function render() {
    var all=state.data&&Array.isArray(state.data.branches)?state.data.branches:[], done=all.filter(function(b){return b.statusCode==='SUDAH_DIKIRIM';}).length, rows=visibleBranches();
    setText('hr-kpi-branches',String(all.length)); setText('hr-kpi-completed',String(done)); setText('hr-kpi-waiting',String(all.length-done)); setText('hr-branch-count',rows.length+' outlet');
    var table=el('hr-branch-grid'); if(!table)return;
    var body=table.querySelector?table.querySelector('tbody'):table.getElementsByTagName('tbody')[0]; if(!body)return;
    if(!rows.length){body.innerHTML='<tr><td colspan="6" class="hr-empty">Belum ada outlet yang cocok. Gunakan tombol Kelola Cabang Baru untuk mengatur pantauan.</td></tr>';renderPagination(el('hr-outlets-pagination'),{total:0});return;}
    var meta=paginate(rows,state.outletPage,state.outletPageSize);
    state.outletPage=meta.page;state.outletPageSize=meta.pageSize;
    var offset=(meta.page-1)*meta.pageSize;
    body.innerHTML=meta.items.map(function(b,localIndex){var index=offset+localIndex,complete=b.statusCode==='SUDAH_DIKIRIM',pct=complete?100:0,label=complete?'100% - SUDAH DIKIRIM':'0% - MENUNGGU KIRIM',target=b.target_opening||b.Target_Opening,dispatch=complete?(b.tanggal_kirim||b.Tanggal_Dispatch):'',targetEditor='<button type="button" class="hr-go-action" data-go-edit="'+index+'">'+(target?'✏️ Edit':'+ Set Tanggal')+'</button>';return '<tr><td class="hr-branch-number">'+(index+1)+'</td><td><strong class="hr-branch-name">'+escapeHtml(b.Nama_Outlet_Resmi)+'</strong></td><td><div class="hr-go-cell"><span>'+escapeHtml(formatDate(target))+'</span>'+targetEditor+'</div></td><td>'+escapeHtml(formatDate(dispatch))+'</td><td><div class="hr-table-progress" role="progressbar" aria-label="Progress pengiriman '+escapeHtml(b.Nama_Outlet_Resmi)+'" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+pct+'"><span style="width:'+pct+'%"></span></div><strong class="hr-table-progress__value">'+pct+'%</strong></td><td><span class="hr-status-badge '+(complete?'is-complete':'is-waiting')+'">'+label+'</span></td></tr>';}).join('');
    renderPagination(el('hr-outlets-pagination'),meta);
    if(body.querySelectorAll)body.querySelectorAll('[data-go-edit]').forEach(function(button){button.addEventListener('click',function(){var branch=rows[Number(button.getAttribute('data-go-edit'))];if(branch)openTargetEditor(button,branch);});});
    var modal=el('hr-manage-modal'); if(modal&&!modal.hidden)renderManageList();
  }
  function openTargetEditor(button, branch) {
    var cell=button.parentNode;
    if(!cell||cell.querySelector('.hr-go-editor'))return;
    var current=branch.target_opening||branch.Target_Opening||'',input=document.createElement('input');
    input.type='date';input.className='input hr-go-date';input.value=/^\d{4}-\d{2}-\d{2}/.test(current)?current.slice(0,10):'';input.setAttribute('aria-label','Target Tanggal GO (Grand Opening)');
    var editor=document.createElement('div');editor.className='hr-go-editor';
    var save=document.createElement('button');save.type='button';save.className='btn btn--primary btn--sm';save.textContent='Simpan';
    var cancel=document.createElement('button');cancel.type='button';cancel.className='btn btn--ghost btn--sm';cancel.textContent='Batal';
    var clear=document.createElement('button');clear.type='button';clear.className='hr-go-clear';clear.textContent='Hapus Tanggal';
    editor.appendChild(input);editor.appendChild(save);editor.appendChild(cancel);editor.appendChild(clear);cell.appendChild(editor);button.hidden=true;
    var close=function(){editor.remove();button.hidden=false;};
    cancel.addEventListener('click',close);clear.addEventListener('click',function(){input.value='';saveTargetDate(branch,'',save,close);});
    save.addEventListener('click',function(){saveTargetDate(branch,input.value,save,close);});
  }
  function saveTargetDate(branch, targetDate, button, closeEditor) {
    var name=text(branch.Nama_Outlet_Resmi);if(!name)return;
    var oldLabel=button.textContent;button.disabled=true;button.textContent='Menyimpan...';
    request('HR_WATCHLIST_SAVE',{namaOutlet:name,targetOpening:targetDate||'',statusMonitoring:'AKTIF',forceCreate:true})
      .then(function(){var branches=state.data&&Array.isArray(state.data.branches)?state.data.branches:[];branches.forEach(function(item){if(normalizeName(item.Nama_Outlet_Resmi)===normalizeName(name)){item.target_opening=targetDate||'';item.Target_Opening=targetDate||'';}});state.universe.forEach(function(item){if(normalizeName(item.Nama_Outlet||item.Nama_Outlet_Resmi)===normalizeName(name))item.Target_Opening=targetDate||'';});render();toast('Target GO berhasil diperbarui.','success');})
      .catch(function(error){toast(error&&error.message||'Target GO gagal disimpan.','danger');})
      .finally(function(){button.disabled=false;button.textContent=oldLabel;if(closeEditor)closeEditor();});
  }
  function load() { if(state.loading)return Promise.resolve(state.data); state.loading=true;setText('hr-load-state','Memuat data...');return request('HR_CABANG_DASHBOARD').then(function(data){state.data=data||{};state.universe=Array.isArray(data&&data.outletUniverse)?data.outletUniverse:[];render();setText('hr-load-state','Diperbarui '+text(data&&data.generatedAt));return data;}).catch(function(err){var table=el('hr-branch-grid'),body=table&&(table.querySelector?table.querySelector('tbody'):table.getElementsByTagName('tbody')[0]);if(body)body.innerHTML='<tr><td colspan="6" class="hr-empty hr-empty--error">'+escapeHtml(err&&err.message||'Data gagal dimuat.')+'</td></tr>';toast(err&&err.message||'Data gagal dimuat.','danger');throw err;}).finally(function(){state.loading=false;}); }
  function normalizeName(value) { return text(value).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim().replace(/^(anemone|outlet|cabang)\s+/,''); }
  function renderManageList() { var list=el('hr-outlet-list');if(!list)return;var entries=state.universe.filter(function(item){return text(item.Nama_Outlet||item.Nama_Outlet_Resmi).toLowerCase().indexOf(state.search.toLowerCase())>=0;});setText('hr-outlet-count',entries.length+' outlet');if(!entries.length){list.innerHTML='<div class="hr-empty">Tidak ada outlet yang cocok.</div>';renderPagination(el('hr-modal-pagination'),{total:0});return;}var meta=paginate(entries,state.modalPage,state.modalPageSize);state.modalPage=meta.page;state.modalPageSize=meta.pageSize;list.innerHTML=meta.items.map(function(item){var name=text(item.Nama_Outlet||item.Nama_Outlet_Resmi),key=text(item.Nama_Normalized)||normalizeName(name),active=text(item.Status_Monitoring).toUpperCase()==='AKTIF';return '<label class="hr-outlet-item"><input type="checkbox" data-outlet-key="'+escapeHtml(key)+'" '+(active?'checked':'')+'><span class="hr-outlet-item__main"><strong>'+escapeHtml(name)+'</strong><span class="hr-outlet-item__meta">'+(item.Target_Opening?'Target '+escapeHtml(formatDate(item.Target_Opening)):'')+'</span></span><span class="hr-outlet-item__status">'+(active?'Dipantau':'Tidak dipantau')+'</span></label>';}).join('');renderPagination(el('hr-modal-pagination'),meta); }
  function showCandidates(candidates) { var root=el('hr-match-result');if(!root)return;var rows=(Array.isArray(candidates)?candidates:[]).slice(0,5);root.hidden=false;root.className='hr-match hr-match--warning';root.innerHTML='<p class="hr-match__title">Nama outlet serupa ditemukan. Pilih nama resmi agar tidak membuat duplikat.</p>'+rows.map(function(item){return '<button type="button" class="btn btn--secondary btn--sm" data-use-outlet="'+escapeHtml(item.Nama_Outlet)+'">'+escapeHtml(item.Nama_Outlet)+'</button>';}).join(''); }
  function checkNewName() { var input=el('hr-new-name'),result=el('hr-match-result'),submit=el('hr-new-submit');if(!input||!result||!submit)return;var value=text(input.value);if(!value){result.hidden=true;result.textContent='';return;}var key=normalizeName(value),match=state.universe.find(function(item){return (text(item.Nama_Normalized)||normalizeName(item.Nama_Outlet||item.Nama_Outlet_Resmi))===key;});if(match){result.hidden=false;result.className='hr-match hr-match--warning';result.innerHTML='<p class="hr-match__title">Nama ini sudah tercatat: <strong>'+escapeHtml(match.Nama_Outlet||match.Nama_Outlet_Resmi)+'</strong>. Gunakan pilihan pada daftar outlet.</p>';submit.disabled=true;}else{result.hidden=false;result.className='hr-match';result.textContent='Nama akan diperiksa terhadap kandidat mirip saat disimpan.';submit.disabled=false;} }
  function saveNewOutlet(name,target,allowMatch) { var submit=el('hr-new-submit');if(submit)submit.disabled=true;request('HR_WATCHLIST_SAVE',{namaOutlet:name,targetOpening:target||'',statusMonitoring:'AKTIF',forceCreate:!!allowMatch}).then(function(){var input=el('hr-new-name'),date=el('hr-new-target');if(input)input.value='';if(date)date.value='';toast('Cabang baru berhasil didaftarkan.','success');return load();}).then(function(){checkNewName();renderManageList();}).catch(function(error){if(error&&error.data&&error.data.code==='DUPLICATE_MATCH')showCandidates(error.data.candidates);else toast(error&&error.message||'Gagal mendaftarkan outlet.','danger');}).finally(function(){if(submit)submit.disabled=false;}); }
  function handleToggle(box) { var key=box.getAttribute('data-outlet-key'),entry=state.universe.find(function(item){return (text(item.Nama_Normalized)||normalizeName(item.Nama_Outlet||item.Nama_Outlet_Resmi))===key;});if(!entry)return;var name=text(entry.Nama_Outlet||entry.Nama_Outlet_Resmi),active=box.checked;box.disabled=true;var op=active?request('HR_WATCHLIST_SAVE',{namaOutlet:name,targetOpening:entry.Target_Opening||'',statusMonitoring:'AKTIF',forceCreate:true}):request('HR_WATCHLIST_TOGGLE',{idWatchlist:entry.ID_Watchlist||'',namaOutlet:name,statusMonitoring:'NONAKTIF'});op.then(load).then(renderManageList).catch(function(err){box.checked=!active;if(err&&err.data&&err.data.code==='DUPLICATE_MATCH')showCandidates(err.data.candidates);else toast(err&&err.message||'Gagal mengubah watchlist.','danger');}).finally(function(){box.disabled=false;}); }
  function debounce(fn, wait) {
    var timer = null;
    var delay = wait === undefined ? 250 : (Number(wait) || 0);
    return function () {
      var context = this;
      var args = arguments;
      if (timer) global.clearTimeout(timer);
      if (!delay) return fn.apply(context, args);
      timer = global.setTimeout(function () { timer = null; fn.apply(context, args); }, delay);
    };
  }
  function bind() {
    var name=el('hr-filter-branch'),status=el('hr-filter-status');
    if(name)name.addEventListener('input',debounce(function(){state.filterName=name.value;state.outletPage=1;render();},250));
    if(status)status.addEventListener('change',function(){state.filterStatus=status.value;state.outletPage=1;render();});
    bindPager(el('hr-outlets-pagination'),function(kind,value){if(kind==='size'){state.outletPageSize=value;state.outletPage=1;}else state.outletPage=value;render();});
    bindPager(el('hr-modal-pagination'),function(kind,value){if(kind==='size'){state.modalPageSize=value;state.modalPage=1;}else state.modalPage=value;renderManageList();});
    document.querySelectorAll('[data-hr-reload]').forEach(function(button){button.addEventListener('click',function(){load().catch(function(){});});});
    var modal=el('hr-manage-modal'),open=el('hr-manage-open');
    if(open)open.addEventListener('click',function(){modal.hidden=false;document.body.classList.add('hr-modal-open');state.modalPage=1;renderManageList();});
    document.querySelectorAll('[data-hr-manage-close]').forEach(function(node){node.addEventListener('click',function(){modal.hidden=true;document.body.classList.remove('hr-modal-open');});});
    var search=el('hr-outlet-search');if(search)search.addEventListener('input',debounce(function(){state.search=search.value;state.modalPage=1;renderManageList();},250));
    var list=el('hr-outlet-list');if(list)list.addEventListener('change',function(event){var box=event.target.closest('[data-outlet-key]');if(box)handleToggle(box);});
    var newName=el('hr-new-name'),form=el('hr-new-form'),matches=el('hr-match-result');
    if(newName)newName.addEventListener('input',checkNewName);
    if(form)form.addEventListener('submit',function(event){event.preventDefault();var value=text(el('hr-new-name').value);if(value)saveNewOutlet(value,el('hr-new-target').value,false);});
    if(matches)matches.addEventListener('click',function(event){var button=event.target.closest('[data-use-outlet]');if(button){var input=el('hr-new-name');if(input)input.value=button.getAttribute('data-use-outlet');saveNewOutlet(button.getAttribute('data-use-outlet'),el('hr-new-target').value,true);}});
    document.addEventListener('keydown',function(event){if(event.key==='Escape'&&modal&&!modal.hidden){modal.hidden=true;document.body.classList.remove('hr-modal-open');}});
    var back=el('hr-back');
    if(back){var from=new URLSearchParams(global.location.search||'').get('from'),session=readSession(),hasSession=!!(session&&session.token);
      if(from==='EPIC'||from==='GEA'){back.href=from==='GEA'?'pt-gea.html':'cv-epic.html';back.hidden=false;}
      else if(hasSession){back.href='index.html';back.hidden=false;}
      else back.hidden=true;
    }
  }
  function init(){if(!ensureMonitoringAccess())return;bind();load().catch(function(){});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
  WMS.hrDashboard={load:load};
})(window);
