/* ===== 照片书 photo-book · 页面交互（v2 年度精选集） =====
 * 「精选集 / NAS 相册」双视图：
 *  - 精选集：每年一本照片书的照片收藏夹（store.js 数据层，photo.collection 分区同步）。
 *    列表 → 详情（按月分组网格、多选移出、设为封面、生成照片书、重命名、删除）
 *    →「＋ 添加」直连 NAS 相册挑选模式。
 *  - NAS 相册：v1 浏览体验保留（按月分组、3 列网格、勾选），勾选后「＋ 加入精选集」。
 *  - 书视图（每月封面页 + 2×2 内容页，左右翻页/滑动）与导出此页（canvas 900×1200 → JPEG）
 *    复用 v1：openBook(photos) 按传入照片数组生成页序列。
 * 服务器地址取自宿主 XJ.getServer()（主页设置）；留空 = 本机模式：精选集可离线管理，
 * 照片显示占位格子；服务器端接口同 v1（/api/photos、/api/photo）。
 */
(function () {
  'use strict';

  var VERSION = window.PB.version; // 2.0.0，取自 store.js
  var S = window.PB.store;         // 精选集数据层
  var KEY_SETTINGS = 'pb_settings_v1'; // 本地设置：{ dir: '' } 相册子目录
  var GRID_TH = 320;        // 网格缩略图最长边
  var BOOK_TH = 800;        // 书视图页面图片最长边
  var EXPORT_TH = 1200;     // 导出画布取图最长边（NAS 无 PIL 时服务端自动回退原图）
  var MAX_PER_MONTH = 240;  // 单月最多收录照片数（60 页 × 4 张），防一次性渲染/导出卡死
  var CANVAS_W = 900;       // 导出画布宽（3:4，与书页同比例）
  var CANVAS_H = 1200;      // 导出画布高
  var PAGE_PAD = 10;        // 书页内容页边距（DOM 与画布保持一致）
  var PAGE_GAP = 8;         // 书页 2×2 间距（DOM 与画布保持一致）

  var state = {
    server: '',       // 数据中心地址（空 = 本机模式）
    dir: '',          // 设置里的相册子目录
    view: 'cols',     // cols 精选集列表 | detail 精选集详情 | album NAS 相册
    curCol: '',       // 详情当前集 id
    addMode: '',      // 「＋ 添加」直连目标集 id（空 = 普通相册模式）
    photos: [],       // 相册视图当前目录全量照片
    _albumDir: null,  // photos 对应的目录（避免重复拉取）
    groups: [],       // 当前视图照片按月分组结果
    sel: {},          // src -> photo 选中集合
    pages: [],        // 书页序列
    pageIndex: 0,
    exporting: false,
    colFormEdit: ''   // 精选集表单：重命名的集 id，空 = 新建
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2200);
  }

  /* ---------- 本地设置 ---------- */
  function trimSlash(s) { return String(s || '').trim().replace(/^\/+|\/+$/g, ''); }
  function loadSettings() {
    state.dir = '';
    try {
      var s = JSON.parse(localStorage.getItem(KEY_SETTINGS));
      if (s && typeof s.dir === 'string') state.dir = trimSlash(s.dir);
    } catch (e) { /* 忽略 */ }
  }

  /* ---------- 数据中心地址（宿主 XJ） ---------- */
  // 返回 true = 已配置服务器；false = 本机模式（提示条，不发请求）
  function applyServer() {
    state.server = window.XJ ? window.XJ.getServer() : '';
    var local = !state.server;
    $('localHint').hidden = !local;
    if (local) {
      $('setServer').textContent = '（未设置）请先到「小家庭」主页 ⚙ 填写 NAS 地址';
      return false;
    }
    $('setServer').textContent = state.server;
    return true;
  }

  function photoUrl(p, th) {
    // 照片字节流地址；th 为可选缩略图最长边；本机模式返回空 → 占位格子
    if (!state.server) return '';
    var url = state.server + '/api/photo?src=' + encodeURIComponent(p.src);
    return th ? url + '&th=' + th : url;
  }

  /* ---------- 照片目录读取 ---------- */
  function fetchPhotos(dir, done) {
    var url = state.server + '/api/photos?dir=' + encodeURIComponent(trimSlash(dir || ''));
    fetch(url).then(function (r) {
      if (!r.ok) throw new Error('服务端返回 ' + r.status);
      return r.json();
    }).then(function (d) {
      if (!d || d.ok !== true) throw new Error((d && d.err) || '接口返回异常');
      done(null, Array.isArray(d.photos) ? d.photos : []);
    })['catch'](function (e) {
      done(e, null);
    });
  }

  /* ---------- 视图切换 ---------- */
  function tabState() {
    var tabs = $('viewTabs').querySelectorAll('.vt-btn');
    for (var i = 0; i < tabs.length; i++) {
      var v = tabs[i].getAttribute('data-view');
      tabs[i].classList.toggle('on', v === state.view || (state.view === 'detail' && v === 'cols'));
    }
  }
  function setView(v) {
    state.view = v;
    state.sel = {};
    tabState();
    $('colsWrap').hidden = v !== 'cols';
    $('detailWrap').hidden = v !== 'detail';
    $('galleryWrap').hidden = v !== 'album';
    if (v === 'cols') renderCols();
    if (v === 'album') loadAlbum(false);
    updateBar();
  }

  /* ---------- 按年月分组 ---------- */
  function groupByMonth(list) {
    // 以照片 ts（毫秒）的年月分组，组按时间降序；组内保持原顺序
    var map = {};
    list.forEach(function (p) {
      var d = new Date(p.ts || 0);
      var y = d.getFullYear();
      var m = d.getMonth() + 1;
      var key = y * 12 + m;
      if (!map[key]) map[key] = { key: key, year: y, month: m, label: y + '年' + m + '月', photos: [] };
      map[key].photos.push(p);
    });
    return Object.keys(map).map(Number).sort(function (a, b) { return b - a; }).map(function (k) { return map[k]; });
  }

  /* ---------- 网格渲染（相册 / 精选集详情共用） ---------- */
  function cellsHtml(photos) {
    var html = '';
    photos.forEach(function (p) {
      var u = photoUrl(p, GRID_TH);
      html += '<div class="ph-cell' + (state.sel[p.src] ? ' on' : '') + '" data-src="' + esc(p.src) + '">' +
        (u ? '<img loading="lazy" alt="' + esc(p.name) + '" src="' + esc(u) + '">'
           : '<div class="ph-none">📷<span>' + esc(p.name) + '</span></div>') +
        '<div class="ph-mask"></div><div class="ph-tick">✓</div></div>';
    });
    return html;
  }
  function groupsHtml(groups) {
    var html = '';
    groups.forEach(function (g) {
      html += '<section class="month-sec">' +
        '<div class="month-head"><span class="mh-title">' + esc(g.label) + '</span>' +
        '<span class="mh-cnt">' + g.photos.length + ' 张</span><span class="pb-space"></span>' +
        '<button type="button" class="mh-all" data-all="' + g.key + '">全选</button></div>' +
        '<div class="photo-grid">' + cellsHtml(g.photos) + '</div></section>';
    });
    return html;
  }
  // 就地更新某 src 的格子选中态（不重绘防缩略图闪烁）
  function syncCells(src) {
    var cells = $('main').querySelectorAll('.ph-cell');
    for (var i = 0; i < cells.length; i++) {
      if (cells[i].getAttribute('data-src') === src) cells[i].classList.toggle('on', !!state.sel[src]);
    }
  }

  /* ---------- 精选集列表 ---------- */
  function fmtTs(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    function p(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function renderCols() {
    var wrap = $('colsWrap');
    var cols = S.collections.slice().sort(function (a, b) { return b.ts - a.ts; });
    if (!cols.length) {
      wrap.innerHTML = '<div class="state-card"><div class="state-art">📚</div>还没有精选集<br>' +
        '每年打印一本照片书：点上方「＋ 新建精选集」开一本，' +
        '再去「NAS 相册」把想印的照片加进来</div>';
      return;
    }
    var html = '<div class="col-list">';
    cols.forEach(function (c) {
      var cu = c.cover ? photoUrl({ src: c.cover }, GRID_TH) : '';
      html += '<div class="col-card" data-cid="' + esc(c.id) + '">' +
        '<div class="col-cover">' + (cu
          ? '<img loading="lazy" alt="" src="' + esc(cu) + '">'
          : '<span>🖼️</span>') + '</div>' +
        '<div class="col-info"><b class="col-name">' + esc(c.name) + '</b>' +
        '<span class="col-meta">' + c.srcs.length + ' 张 · ' + fmtTs(c.ts) + '</span>' +
        '<span class="col-dir">' + (c.dir ? '📂 ' + esc(c.dir) : '📂 跟随全局设置') + '</span></div>' +
        '<span class="col-go">›</span></div>';
    });
    wrap.innerHTML = html + '</div>';
  }

  /* ---------- 精选集详情 ---------- */
  // 集内 src → 照片对象：在线时用目录列表匹配元信息（拍摄时间等），离线/已移动用占位
  function colPhotos(c, fetched) {
    var map = {};
    (fetched || []).forEach(function (p) { map[p.src] = p; });
    return c.srcs.map(function (s) {
      return map[s] || { src: s, name: String(s).split('/').pop() || s, ts: 0 };
    });
  }
  function openCol(id) {
    var c = S.col(id);
    if (!c) return;
    state.curCol = id;
    state.sel = {};
    state.view = 'detail';
    tabState();
    $('colsWrap').hidden = true;
    $('galleryWrap').hidden = true;
    $('detailWrap').hidden = false;
    $('detailWrap').innerHTML = '<div class="state-card"><div class="state-art">⏳</div>正在读取照片…</div>';
    updateBar();
    if (!state.server) { renderColDetail(c, null); return; } // 离线：占位渲染
    fetchPhotos(c.dir || state.dir, function (err, photos) {
      if (state.curCol !== id) return; // 期间已切走
      if (err) toast('照片列表读取失败：' + String(err && err.message || err));
      renderColDetail(S.col(id), err ? null : photos);
    });
  }
  function renderColDetail(c, fetched) {
    if (!c) return;
    var wrap = $('detailWrap');
    var photos = colPhotos(c, fetched);
    state.groups = groupByMonth(photos);
    var stat = state.server
      ? photos.length + ' 张' + (c.dir ? ' · 来源 📂 ' + esc(c.dir) : '')
      : '离线模式：共 ' + c.srcs.length + ' 张（未连 NAS，显示占位）';
    var html = '<div class="col-head">' +
      '<button type="button" class="btn" id="btnColsBack">‹ 返回</button>' +
      '<b class="col-title">' + esc(c.name) + '</b><span class="pb-space"></span>' +
      '<button type="button" class="btn" id="btnColEdit" title="重命名">✎ 重命名</button>' +
      '<button type="button" class="btn" id="btnColToAlbum" title="去 NAS 相册添加">＋ 添加</button>' +
      '<button type="button" class="btn danger" id="btnColDel" title="删除精选集">🗑</button></div>' +
      '<div class="col-stat">' + stat + '</div>';
    html += photos.length
      ? groupsHtml(state.groups)
      : '<div class="state-card"><div class="state-art">🖼️</div>精选集还是空的<br>点上方「＋ 添加」去 NAS 相册挑照片</div>';
    wrap.innerHTML = html;
  }
  function deleteCol() {
    var c = S.col(state.curCol);
    if (!c) return;
    if (!window.confirm('删除精选集「' + c.name + '」？\n（NAS 里的照片不受影响）')) return;
    if (!window.confirm('再次确认：删掉后这些收藏要重新挑选，确定删除？')) return;
    var name = c.name;
    S.colRemove(c.id);
    state.curCol = '';
    toast('已删除「' + name + '」');
    setView('cols');
  }

  /* ---------- NAS 相册视图 ---------- */
  function albumDir() {
    // 直连添加模式优先用目标集的来源目录
    if (state.addMode) {
      var c = S.col(state.addMode);
      if (c && c.dir) return c.dir;
    }
    return state.dir;
  }
  function loadAlbum(force) {
    if (!applyServer()) {
      $('galleryWrap').innerHTML =
        '<div class="state-card"><div class="state-art">📷</div>本机模式：尚未设置 NAS 数据中心地址' +
        '<br>请前往「小家庭」主页，点右上角 ⚙ 填写服务器地址后再来翻照片</div>';
      updateBar();
      return;
    }
    var dir = albumDir();
    if (!force && state._albumDir === dir) { renderGallery(); updateBar(); return; }
    $('galleryWrap').innerHTML = '<div class="state-card"><div class="state-art">⏳</div>正在读取照片…</div>';
    fetchPhotos(dir, function (err, photos) {
      if (err) {
        state.photos = [];
        state._albumDir = null;
        $('galleryWrap').innerHTML =
          '<div class="state-card error"><div class="state-art">📵</div>照片读取失败<br>' +
          esc(String(err && err.message || err)) +
          '<br><button type="button" class="btn" id="btnRetry">↻ 重试</button></div>';
        var rb = $('btnRetry');
        if (rb) rb.addEventListener('click', function () { loadAlbum(true); });
        updateBar();
        return;
      }
      state.photos = photos;
      state._albumDir = dir;
      renderGallery();
      updateBar();
    });
  }
  function renderGallery() {
    state.groups = groupByMonth(state.photos);
    var wrap = $('galleryWrap');
    if (!state.photos.length) {
      wrap.innerHTML = '<div class="state-card"><div class="state-art">🗂️</div>这个目录里还没有照片' +
        '<br>可点右上角 ⚙ 更换相册子目录，或点 ↻ 刷新</div>';
      return;
    }
    wrap.innerHTML = groupsHtml(state.groups);
  }

  /* ---------- 选中 ---------- */
  function findPhoto(src) {
    var i, j, arr;
    if (state.view === 'album') {
      for (i = 0; i < state.photos.length; i++) {
        if (state.photos[i].src === src) return state.photos[i];
      }
      return null;
    }
    for (i = 0; i < state.groups.length; i++) {
      arr = state.groups[i].photos;
      for (j = 0; j < arr.length; j++) {
        if (arr[j].src === src) return arr[j];
      }
    }
    return null;
  }
  function togglePhoto(src) {
    var p = findPhoto(src);
    if (!p) return;
    if (state.sel[src]) delete state.sel[src];
    else state.sel[src] = p;
    syncCells(src);
    updateBar();
  }
  function toggleGroup(gkey, btn) {
    var g = null;
    state.groups.forEach(function (x) { if (x.key === gkey) g = x; });
    if (!g) return;
    var allOn = g.photos.every(function (p) { return !!state.sel[p.src]; });
    g.photos.forEach(function (p) {
      if (allOn) delete state.sel[p.src];
      else state.sel[p.src] = p;
    });
    var cells = $('main').querySelectorAll('.ph-cell');
    for (var i = 0; i < cells.length; i++) {
      var src = cells[i].getAttribute('data-src');
      cells[i].classList.toggle('on', !!state.sel[src]);
    }
    btn.textContent = allOn ? '全选' : '取消全选';
    updateBar();
  }

  /* ---------- 常驻工具条（按视图动态渲染，按钮走 data-act 委托） ---------- */
  function updateBar() {
    var bar = $('pickBar');
    var n = Object.keys(state.sel).length;
    if (state.view === 'album') {
      var tName = '';
      if (state.addMode) {
        var tc = S.col(state.addMode);
        tName = tc ? tc.name : '';
      }
      bar.innerHTML =
        '<span class="pb-count">已选 ' + n + ' 张</span><span class="pb-space"></span>' +
        '<button type="button" class="btn" data-act="clear"' + (n ? '' : ' disabled') + '>清空</button>' +
        '<button type="button" class="btn primary" data-act="add"' + (n ? '' : ' disabled') + '>' +
        (state.addMode ? '＋ 加入「' + esc(tName) + '」' : '＋ 加入精选集') + '</button>';
      return;
    }
    if (state.view === 'detail' && state.curCol) {
      bar.innerHTML =
        '<span class="pb-count">已选 ' + n + ' 张</span><span class="pb-space"></span>' +
        (n === 1 ? '<button type="button" class="btn" data-act="cover">⭐ 设为封面</button>' : '') +
        '<button type="button" class="btn" data-act="remove"' + (n ? '' : ' disabled') + '>移出精选集</button>' +
        '<button type="button" class="btn primary" data-act="book"' + (n ? '' : ' disabled') + '>📖 生成照片书</button>';
      return;
    }
    // 精选集列表视图：常驻新建入口
    bar.innerHTML =
      '<span class="pb-count">📚 ' + S.collections.length + ' 本精选集</span><span class="pb-space"></span>' +
      '<button type="button" class="btn primary" data-act="newcol">＋ 新建精选集</button>';
  }
  function barAction(act) {
    var srcs = Object.keys(state.sel);
    if (act === 'newcol') { openColForm(''); return; }
    if (act === 'clear') {
      state.sel = {};
      rerenderSelection();
      return;
    }
    if (act === 'add') {
      if (!srcs.length) return;
      if (state.addMode) { addPhotos(state.addMode, srcs); return; }
      openPicker();
      return;
    }
    if (act === 'remove') {
      if (!srcs.length || !state.curCol) return;
      S.colRemovePhotos(state.curCol, srcs); // onChange 会重开详情
      toast('已移出 ' + srcs.length + ' 张');
      return;
    }
    if (act === 'cover') {
      if (srcs.length === 1 && S.colSetCover(state.curCol, srcs[0])) toast('已设为封面');
      return;
    }
    if (act === 'book') {
      var photos = [];
      srcs.forEach(function (s) { photos.push(state.sel[s]); });
      openBook(photos);
      return;
    }
  }
  // 勾选变化后的复位（清空/加入后）：相册可整树重绘，详情就地清格子（避免占位重绘/重复拉取）
  function rerenderSelection() {
    if (state.view === 'album') {
      renderGallery();
    } else {
      var cells = $('main').querySelectorAll('.ph-cell');
      for (var i = 0; i < cells.length; i++) cells[i].classList.remove('on');
      var alls = $('main').querySelectorAll('.mh-all');
      for (var j = 0; j < alls.length; j++) alls[j].textContent = '全选';
    }
    updateBar();
  }
  function addPhotos(colId, srcs) {
    var n = S.colAddPhotos(colId, srcs);
    var c = S.col(colId);
    if (n > 0) {
      toast('已加入「' + (c ? c.name : '') + '」' + n + ' 张');
      state.sel = {};
    } else {
      toast(c ? '这些照片都已在「' + c.name + '」里' : '加入失败');
    }
    if (state.addMode) {
      var back = state.addMode;
      state.addMode = '';
      state._albumDir = null;
      openCol(back); // 直连模式：加完回到精选集详情
    } else {
      rerenderSelection(); // 普通相册模式：复位勾选
    }
  }

  /* ---------- 加入精选集弹层 ---------- */
  function openPicker() {
    var cols = S.collections.slice().sort(function (a, b) { return b.ts - a.ts; });
    $('colPickList').innerHTML = cols.length
      ? cols.map(function (c) {
          return '<button type="button" class="btn col-pick-item" data-cid="' + esc(c.id) + '">' +
            esc(c.name) + '（' + c.srcs.length + ' 张）</button>';
        }).join('')
      : '<div class="form-tip">还没有精选集，点下方按钮新建一本</div>';
    $('colPickMask').classList.add('show');
  }
  function closePicker() { $('colPickMask').classList.remove('show'); }

  /* ---------- 精选集表单（新建 / 重命名） ---------- */
  function openColForm(editId) {
    state.colFormEdit = editId || '';
    var c = state.colFormEdit ? S.col(state.colFormEdit) : null;
    $('colFormTitle').textContent = c ? '重命名精选集' : '新建精选集';
    $('colFormName').value = c ? c.name : '';
    $('colFormDir').value = c ? c.dir : state.dir; // 新建默认带全局目录
    $('colFormMask').classList.add('show');
  }
  function closeColForm() { $('colFormMask').classList.remove('show'); }
  function saveColForm() {
    var name = $('colFormName').value.trim();
    var dir = trimSlash($('colFormDir').value);
    if (!name) { toast('先给精选集起个名字'); return; }
    if (state.colFormEdit) {
      S.colUpdate(state.colFormEdit, { name: name, dir: dir });
      toast('已保存');
      closeColForm();
      return;
    }
    var id = S.colAdd({ name: name, dir: dir });
    toast('已创建「' + name + '」');
    closeColForm();
    // 从相册「加入精选集 → 新建」过来：把当前勾选直接加进新集（onChange 已刷新列表）
    if (id && state.view === 'album' && Object.keys(state.sel).length) {
      addPhotos(id, Object.keys(state.sel));
    }
  }

  /* ---------- 书视图：页序列（复用 v1，按传入照片数组生成） ---------- */
  function buildPages(selList) {
    // 照片按月分组 → 每月 1 张封面页 + 每 4 张一页内容页；单月超出 MAX_PER_MONTH 截断并提示
    var groups = groupByMonth(selList);
    var pages = [];
    var truncated = [];
    groups.forEach(function (g) {
      var photos = g.photos;
      if (photos.length > MAX_PER_MONTH) {
        truncated.push(g.label);
        photos = photos.slice(0, MAX_PER_MONTH);
      }
      pages.push({ type: 'cover', label: g.label, year: g.year, total: photos.length });
      for (var i = 0; i < photos.length; i += 4) {
        pages.push({ type: 'grid', label: g.label, items: photos.slice(i, i + 4) });
      }
    });
    state.pages = pages;
    if (truncated.length) {
      toast('「' + truncated.join('」「') + '」照片较多，每月最多收录 ' + MAX_PER_MONTH + ' 张');
    }
  }
  function openBook(photosArr) {
    buildPages(photosArr || []);
    if (!state.pages.length) return;
    state.pageIndex = 0;
    $('bookMask').hidden = false;
    renderBookPage();
  }
  function closeBook() {
    $('bookMask').hidden = true;
    $('bookPage').innerHTML = ''; // 释放页面图片
  }
  function bookPrev() {
    if (state.pageIndex > 0) { state.pageIndex--; renderBookPage(); }
  }
  function bookNext() {
    if (state.pageIndex < state.pages.length - 1) { state.pageIndex++; renderBookPage(); }
  }
  function renderBookPage() {
    var p = state.pages[state.pageIndex];
    var el = $('bookPage');
    var num = '<div class="bp-num">' + (state.pageIndex + 1) + ' / ' + state.pages.length + '</div>';
    if (p.type === 'cover') {
      el.innerHTML = '<div class="bp-cover"><div class="bpc-art">📖</div>' +
        '<div class="bpc-month">' + esc(p.label) + '</div>' +
        '<div class="bpc-count">共 ' + p.total + ' 张</div>' +
        '<div class="bpc-line"></div>' +
        '<div class="bpc-year">' + p.year + '</div></div>' + num;
    } else {
      var html = '<div class="bp-grid">';
      for (var i = 0; i < 4; i++) {
        var ph = p.items[i];
        html += '<div class="bp-cell">' + (ph
          ? '<img loading="lazy" alt="' + esc(ph.name) + '" src="' + esc(photoUrl(ph, BOOK_TH)) + '">'
          : '') + '</div>';
      }
      el.innerHTML = html + '</div>' + num;
    }
    $('bookIndicator').textContent = (state.pageIndex + 1) + ' / ' + state.pages.length;
    $('bookPrev').disabled = state.pageIndex === 0;
    $('bookNext').disabled = state.pageIndex === state.pages.length - 1;
  }

  /* ---------- 触摸左右滑翻页（pointerdown/up，|deltaX| > 50 触发） ---------- */
  var swipe = null;
  function onStageDown(e) { swipe = { x: e.clientX, y: e.clientY }; }
  function onStageUp(e) {
    if (!swipe) return;
    var dx = e.clientX - swipe.x;
    swipe = null;
    if (dx > 50) bookPrev();      // 右滑 → 上一页
    else if (dx < -50) bookNext(); // 左滑 → 下一页
  }

  /* ---------- 导出此页：canvas 900×1200 → JPEG（复用 v1） ---------- */
  function loadImg(url) {
    // 载入导出用图；crossOrigin 匿名避免画布被污染导致 toDataURL 抛错；20 秒超时按失败处理
    return new Promise(function (resolve) {
      var img = new Image();
      var done = false;
      var timer = setTimeout(function () { finish(false); }, 20000);
      function finish(ok) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(ok ? { ok: true, img: img } : { ok: false });
      }
      img.crossOrigin = 'anonymous';
      img.onload = function () { finish(true); };
      img.onerror = function () { finish(false); };
      img.src = url;
    });
  }
  function drawCover(ctx, img, x, y, w, h) {
    var iw = img.naturalWidth || img.width;
    var ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    var scale = Math.max(w / iw, h / ih);
    var sw = w / scale;
    var sh = h / scale;
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
  }
  function paintPageNum(ctx) {
    ctx.save();
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,.92)';
    ctx.shadowColor = 'rgba(0,0,0,.55)';
    ctx.shadowBlur = 4;
    ctx.font = '14px sans-serif';
    ctx.fillText((state.pageIndex + 1) + ' / ' + state.pages.length, CANVAS_W - PAGE_PAD, CANVAS_H - PAGE_PAD);
    ctx.restore();
  }
  function paintCover(ctx, page) {
    ctx.fillStyle = '#fffdf7';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#3a3630';
    ctx.font = '700 74px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(page.label, CANVAS_W / 2, CANVAS_H / 2 - 16);
    ctx.fillStyle = '#99917f';
    ctx.font = '24px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('共 ' + page.total + ' 张', CANVAS_W / 2, CANVAS_H / 2 + 44);
    ctx.fillStyle = '#33747f';
    ctx.fillRect(CANVAS_W / 2 - 24, CANVAS_H / 2 + 82, 48, 4);
    ctx.fillStyle = '#99917f';
    ctx.font = '22px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(String(page.year), CANVAS_W / 2, CANVAS_H - 44);
    paintPageNum(ctx);
  }
  function paintGrid(ctx, page) {
    ctx.fillStyle = '#fffdf7';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    var cellW = (CANVAS_W - PAGE_PAD * 2 - PAGE_GAP) / 2;
    var cellH = (CANVAS_H - PAGE_PAD * 2 - PAGE_GAP) / 2;
    var cells = [];
    for (var i = 0; i < 4; i++) {
      cells.push({
        ph: page.items[i] || null,
        x: PAGE_PAD + (i % 2) * (cellW + PAGE_GAP),
        y: PAGE_PAD + Math.floor(i / 2) * (cellH + PAGE_GAP)
      });
    }
    return Promise.all(cells.map(function (c) {
      if (!c.ph) return Promise.resolve(null);
      return loadImg(photoUrl(c.ph, EXPORT_TH)).then(function (r) { return { c: c, r: r }; });
    })).then(function (loaded) {
      loaded.forEach(function (it) {
        if (!it) return;
        if (it.r && it.r.ok) {
          drawCover(ctx, it.r.img, it.c.x, it.c.y, cellW, cellH);
        } else {
          ctx.fillStyle = '#d8d2c4';
          ctx.fillRect(it.c.x, it.c.y, cellW, cellH);
          ctx.fillStyle = '#6b6353';
          ctx.font = '16px "PingFang SC","Microsoft YaHei",sans-serif';
          ctx.textAlign = 'center';
          var nm = String((it.c.ph && it.c.ph.name) || '');
          ctx.fillText(nm.length > 24 ? nm.slice(0, 24) + '…' : nm, it.c.x + cellW / 2, it.c.y + cellH / 2);
        }
      });
      paintPageNum(ctx);
    });
  }
  function exportName() {
    var d = new Date();
    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    return '照片书_' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '_第' + (state.pageIndex + 1) + '页.jpg';
  }
  function saveJpeg(dataUrl) {
    var name = exportName();
    if (window.AndroidBridge && window.AndroidBridge.saveBackupBase64) {
      var result = window.AndroidBridge.saveBackupBase64(dataUrl.split(',')[1], name);
      toast('已保存：' + result);
      return;
    }
    var a = document.createElement('a');
    a.href = dataUrl;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    toast('已开始下载：' + name);
  }
  function exportPage() {
    if (state.exporting || !state.pages.length) return;
    var page = state.pages[state.pageIndex];
    if (!page) return;
    state.exporting = true;
    $('bookExport').classList.add('busy');
    toast('正在生成第 ' + (state.pageIndex + 1) + ' 页…');
    var canvas = document.createElement('canvas');
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;
    var ctx = canvas.getContext('2d');
    var paint = page.type === 'cover'
      ? Promise.resolve(paintCover(ctx, page))
      : paintGrid(ctx, page);
    paint.then(function () {
      var dataUrl = '';
      try {
        dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      } catch (e) {
        dataUrl = ''; // 画布被跨源图片污染（旧版 server.py 无 CORS 头）等
      }
      state.exporting = false;
      $('bookExport').classList.remove('busy');
      if (!dataUrl) {
        toast('导出失败：图片跨源受限，请确认 NAS 服务端为最新版本');
        return;
      }
      saveJpeg(dataUrl);
    })['catch'](function () {
      state.exporting = false;
      $('bookExport').classList.remove('busy');
      toast('导出失败，请重试');
    });
  }

  /* ---------- 设置弹层 ---------- */
  function openSettings() {
    $('setDir').value = state.dir;
    applyServer(); // 顺带刷新数据中心地址显示
    $('settingsMask').classList.add('show');
  }
  function closeSettings() {
    $('settingsMask').classList.remove('show');
  }
  function saveSettingsAndRefresh() {
    state.dir = trimSlash($('setDir').value);
    try { localStorage.setItem(KEY_SETTINGS, JSON.stringify({ dir: state.dir })); } catch (e) { /* 忽略 */ }
    closeSettings();
    toast('已保存，正在刷新相册…');
    state._albumDir = null;
    if (state.view === 'album') loadAlbum(true);
  }

  /* ---------- 数据变化（本地写 / 同步落地） ---------- */
  S.onChange = function () {
    if (state.view === 'cols') {
      renderCols();
      updateBar();
    } else if (state.view === 'detail' && state.curCol) {
      openCol(state.curCol); // 条数/名称/封面变化 → 重新渲染
    }
    // album 视图不受精选集数据影响
  };

  /* ---------- 初始化 ---------- */
  function init() {
    $('setVer').textContent = VERSION;
    loadSettings();

    // 返回小家庭按钮（独立运行时隐藏）
    $('btnHome').style.display = window.XJ ? '' : 'none';
    $('btnHome').addEventListener('click', function () { location.href = '../../index.html'; });

    $('btnSettings').addEventListener('click', openSettings);
    $('settingsClose').addEventListener('click', closeSettings);
    $('setSave').addEventListener('click', saveSettingsAndRefresh);
    $('settingsMask').addEventListener('click', function (e) { if (e.target === this) closeSettings(); });

    $('btnRefresh').addEventListener('click', function () {
      if (!applyServer()) return;
      if (state.view === 'album') loadAlbum(true);
      else if (state.view === 'detail' && state.curCol) openCol(state.curCol);
      else { renderCols(); toast('已刷新'); }
    });

    // 视图切换
    $('viewTabs').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.vt-btn') : null;
      if (!b) return;
      state.addMode = '';
      setView(b.getAttribute('data-view'));
    });

    // 精选集列表：点卡片进详情
    $('colsWrap').addEventListener('click', function (e) {
      var card = e.target.closest ? e.target.closest('.col-card') : null;
      if (card) openCol(card.getAttribute('data-cid'));
    });

    // 精选集详情：头部按钮 + 网格点击（委托）
    $('detailWrap').addEventListener('click', function (e) {
      var t = e.target;
      if (t.closest('#btnColsBack')) { state.curCol = ''; setView('cols'); return; }
      if (t.closest('#btnColEdit')) { openColForm(state.curCol); return; }
      if (t.closest('#btnColToAlbum')) {
        state.addMode = state.curCol;
        state.sel = {};
        state.view = 'album';
        tabState();
        $('detailWrap').hidden = true;
        $('colsWrap').hidden = true;
        $('galleryWrap').hidden = false;
        loadAlbum(true);
        toast('勾选照片后点下方「加入」');
        return;
      }
      if (t.closest('#btnColDel')) { deleteCol(); return; }
      var allBtn = t.closest('.mh-all');
      if (allBtn) { toggleGroup(parseInt(allBtn.getAttribute('data-all'), 10), allBtn); return; }
      var cell = t.closest('.ph-cell');
      if (cell) togglePhoto(cell.getAttribute('data-src'));
    });

    // NAS 相册网格点击
    $('galleryWrap').addEventListener('click', function (e) {
      var allBtn = e.target.closest ? e.target.closest('.mh-all') : null;
      if (allBtn) { toggleGroup(parseInt(allBtn.getAttribute('data-all'), 10), allBtn); return; }
      var cell = e.target.closest ? e.target.closest('.ph-cell') : null;
      if (cell) togglePhoto(cell.getAttribute('data-src'));
    });

    // 常驻工具条（按钮动态渲染，读 data-act）
    $('pickBar').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-act]') : null;
      if (b && !b.disabled) barAction(b.getAttribute('data-act'));
    });

    // 加入精选集弹层
    $('colPickList').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.col-pick-item') : null;
      if (!b) return;
      var srcs = Object.keys(state.sel);
      closePicker();
      if (srcs.length) addPhotos(b.getAttribute('data-cid'), srcs);
    });
    $('colPickNew').addEventListener('click', function () { closePicker(); openColForm(''); });
    $('colPickClose').addEventListener('click', closePicker);
    $('colPickMask').addEventListener('click', function (e) { if (e.target === this) closePicker(); });

    // 精选集表单
    $('colFormSave').addEventListener('click', saveColForm);
    $('colFormClose').addEventListener('click', closeColForm);
    $('colFormMask').addEventListener('click', function (e) { if (e.target === this) closeColForm(); });

    // 书视图
    $('bookClose').addEventListener('click', closeBook);
    $('bookPrev').addEventListener('click', bookPrev);
    $('bookNext').addEventListener('click', bookNext);
    $('bookExport').addEventListener('click', exportPage);
    $('bookStage').addEventListener('pointerdown', onStageDown);
    $('bookStage').addEventListener('pointerup', onStageUp);

    setView('cols');
  }

  init();
})();
