/* ===== 照片书 photo-book · 页面交互 =====
 * 相册视图（NAS /api/photos 按年月分组、3 列网格、勾选）→ 书视图（每月封面页 + 2×2 内容页，
 * 左右翻页/滑动）→ 导出此页（canvas 900×1200 → JPEG，Android 桥或浏览器下载）。
 * 服务器地址取自宿主 XJ.getServer()（主页设置）；留空 = 本机模式，仅提示不请求。
 * 本模块无业务数据落盘：仅本地设置 pb_settings_v1 = { dir: '' }。
 */
window.PB = { version: '1.0.0' };

(function () {
  'use strict';

  var VERSION = window.PB.version;
  var KEY_SETTINGS = 'pb_settings_v1'; // 本地设置：{ dir: '' } 相册子目录
  var GRID_TH = 320;        // 相册网格缩略图最长边
  var BOOK_TH = 800;        // 书视图页面图片最长边
  var EXPORT_TH = 1200;     // 导出画布取图最长边（NAS 无 PIL 时服务端自动回退原图）
  var MAX_PER_MONTH = 240;  // 单月最多收录照片数（60 页 × 4 张），防一次性渲染/导出卡死
  var CANVAS_W = 900;       // 导出画布宽（3:4，与书页同比例）
  var CANVAS_H = 1200;      // 导出画布高
  var PAGE_PAD = 10;        // 书页内容页边距（DOM 与画布保持一致）
  var PAGE_GAP = 8;         // 书页 2×2 间距（DOM 与画布保持一致）

  var state = {
    server: '',   // 数据中心地址（空 = 本机模式）
    dir: '',      // 相册子目录（相对照片根目录）
    photos: [],   // 服务器返回的照片列表
    groups: [],   // 按月分组结果（渲染后缓存，供全选用）
    sel: {},      // src -> photo 选中集合
    pages: [],    // 书页序列
    pageIndex: 0, // 当前页下标
    exporting: false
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
  function loadSettings() {
    state.dir = '';
    try {
      var s = JSON.parse(localStorage.getItem(KEY_SETTINGS));
      if (s && typeof s.dir === 'string') state.dir = trimSlash(s.dir);
    } catch (e) { /* 忽略 */ }
  }
  function trimSlash(s) { return String(s || '').trim().replace(/^\/+|\/+$/g, ''); }

  /* ---------- 数据中心地址（宿主 XJ） ---------- */
  // 返回 true = 已配置服务器；false = 本机模式（提示条 + 空态，不发请求）
  function applyServer() {
    state.server = window.XJ ? window.XJ.getServer() : '';
    var local = !state.server;
    $('localHint').hidden = !local;
    if (local) {
      $('galleryWrap').innerHTML =
        '<div class="state-card"><div class="state-art">📷</div>本机模式：尚未设置 NAS 数据中心地址' +
        '<br>请前往「小家庭」主页，点右上角 ⚙ 填写服务器地址后再来翻照片</div>';
      $('setServer').textContent = '（未设置）请先到「小家庭」主页 ⚙ 填写 NAS 地址';
      return false;
    }
    $('setServer').textContent = state.server;
    return true;
  }

  function photoUrl(p, th) {
    // 照片字节流地址；th 为可选缩略图最长边
    var url = state.server + '/api/photo?src=' + encodeURIComponent(p.src);
    return th ? url + '&th=' + th : url;
  }

  /* ---------- 相册读取 ---------- */
  function loadAlbum() {
    if (!applyServer()) { updateBar(); return; }
    $('galleryWrap').innerHTML = '<div class="state-card"><div class="state-art">⏳</div>正在读取照片…</div>';
    var url = state.server + '/api/photos?dir=' + encodeURIComponent(state.dir);
    fetch(url).then(function (r) {
      if (!r.ok) throw new Error('服务端返回 ' + r.status);
      return r.json();
    }).then(function (d) {
      if (!d || d.ok !== true) throw new Error((d && d.err) || '接口返回异常');
      state.photos = Array.isArray(d.photos) ? d.photos : [];
      renderGallery();
      updateBar();
    })['catch'](function (e) {
      state.photos = [];
      $('galleryWrap').innerHTML =
        '<div class="state-card error"><div class="state-art">📵</div>照片读取失败<br>' +
        esc(String(e && e.message || e)) +
        '<br><button type="button" class="btn" id="btnRetry">↻ 重试</button></div>';
      $('btnRetry').addEventListener('click', loadAlbum);
    });
  }

  /* ---------- 按年月分组 ---------- */
  function groupByMonth(list) {
    // 以照片 ts（毫秒）的年月分组，组按时间降序；组内保持服务端 name 排序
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

  /* ---------- 相册视图渲染 ---------- */
  function renderGallery() {
    state.groups = groupByMonth(state.photos);
    var wrap = $('galleryWrap');
    if (!state.photos.length) {
      wrap.innerHTML = '<div class="state-card"><div class="state-art">🗂️</div>这个目录里还没有照片' +
        '<br>可点右上角 ⚙ 更换相册子目录，或点 ↻ 刷新</div>';
      return;
    }
    var html = '';
    state.groups.forEach(function (g) {
      html += '<section class="month-sec">' +
        '<div class="month-head"><span class="mh-title">' + esc(g.label) + '</span>' +
        '<span class="mh-cnt">' + g.photos.length + ' 张</span><span class="pb-space"></span>' +
        '<button type="button" class="mh-all" data-all="' + g.key + '">全选</button></div>' +
        '<div class="photo-grid">';
      g.photos.forEach(function (p) {
        html += '<div class="ph-cell' + (state.sel[p.src] ? ' on' : '') + '" data-src="' + esc(p.src) + '">' +
          '<img loading="lazy" alt="' + esc(p.name) + '" src="' + esc(photoUrl(p, GRID_TH)) + '">' +
          '<div class="ph-mask"></div><div class="ph-tick">✓</div></div>';
      });
      html += '</div></section>';
    });
    wrap.innerHTML = html;
  }

  /* ---------- 选中 ---------- */
  function findPhoto(src) {
    for (var i = 0; i < state.photos.length; i++) {
      if (state.photos[i].src === src) return state.photos[i];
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
    // 就地更新格子选中态与按钮文案，不整树重绘（避免缩略图闪烁）
    var cells = $('galleryWrap').querySelectorAll('.ph-cell');
    for (var i = 0; i < cells.length; i++) {
      var src = cells[i].getAttribute('data-src');
      cells[i].classList.toggle('on', !!state.sel[src]);
    }
    btn.textContent = allOn ? '全选' : '取消全选';
    updateBar();
  }
  function syncCells(src) {
    var cells = $('galleryWrap').querySelectorAll('.ph-cell');
    for (var i = 0; i < cells.length; i++) {
      if (cells[i].getAttribute('data-src') === src) cells[i].classList.toggle('on', !!state.sel[src]);
    }
  }
  function clearSelection() {
    state.sel = {};
    renderGallery(); // 重绘以复位「全选」按钮文案
    updateBar();
  }
  function updateBar() {
    var n = Object.keys(state.sel).length;
    $('pickCount').textContent = '已选 ' + n + ' 张';
    $('btnMakeBook').disabled = n === 0;
    $('btnClearPick').disabled = n === 0;
  }

  /* ---------- 书视图：页序列 ---------- */
  function buildPages() {
    // 选中照片按月分组 → 每月 1 张封面页 + 每 4 张一页内容页；单月超出 MAX_PER_MONTH 截断并提示
    var selList = Object.keys(state.sel).map(function (k) { return state.sel[k]; });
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
  function openBook() {
    if (!Object.keys(state.sel).length) return;
    buildPages();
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
      // 封面页：月份大字 + 共 N 张 + 底部年份
      el.innerHTML = '<div class="bp-cover"><div class="bpc-art">📖</div>' +
        '<div class="bpc-month">' + esc(p.label) + '</div>' +
        '<div class="bpc-count">共 ' + p.total + ' 张</div>' +
        '<div class="bpc-line"></div>' +
        '<div class="bpc-year">' + p.year + '</div></div>' + num;
    } else {
      // 内容页：2×2 cover 裁剪，间距 8px；不足 4 张的尾页留空格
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

  /* ---------- 导出此页：canvas 900×1200 → JPEG ---------- */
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
    // cover 裁剪：按目标框比例计算源图中间矩形（与 DOM object-fit:cover 同效果）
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
    // 封面页：纯排版（月份大字 + 共 N 张 + 青瓷短线 + 底部年份）+ 页码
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
    // 内容页：2×2 cover 裁剪绘制；失败/超时画灰块 + 文件名；Promise.all 等全部图 onload/onerror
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
    // 照片书_YYYYMMDD_第x页.jpg
    var d = new Date();
    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    return '照片书_' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '_第' + (state.pageIndex + 1) + '页.jpg';
  }
  function saveJpeg(dataUrl) {
    var name = exportName();
    if (window.AndroidBridge && window.AndroidBridge.saveBackupBase64) {
      // APK WebView：交 Android 桥写入应用备份目录（去 data: 前缀只传 base64）
      var result = window.AndroidBridge.saveBackupBase64(dataUrl.split(',')[1], name);
      toast('已保存：' + result);
      return;
    }
    // 浏览器：临时 <a download> 触发下载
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
    loadAlbum();
  }

  /* ---------- 初始化 ---------- */
  function init() {
    $('setVer').textContent = VERSION;
    loadSettings();

    $('btnSettings').addEventListener('click', openSettings);
    $('settingsClose').addEventListener('click', closeSettings);
    $('setSave').addEventListener('click', saveSettingsAndRefresh);
    $('settingsMask').addEventListener('click', function (e) { if (e.target === this) closeSettings(); });
    $('btnRefresh').addEventListener('click', function () {
      if (!applyServer()) return;
      loadAlbum();
    });

    // 相册区点击代理：格子 → 勾选/取消；「全选」→ 整组切换
    $('galleryWrap').addEventListener('click', function (ev) {
      var allBtn = ev.target.closest ? ev.target.closest('.mh-all') : null;
      if (allBtn) { toggleGroup(parseInt(allBtn.getAttribute('data-all'), 10), allBtn); return; }
      var cell = ev.target.closest ? ev.target.closest('.ph-cell') : null;
      if (cell) togglePhoto(cell.getAttribute('data-src'));
    });

    $('btnClearPick').addEventListener('click', clearSelection);
    $('btnMakeBook').addEventListener('click', openBook);
    $('bookClose').addEventListener('click', closeBook);
    $('bookPrev').addEventListener('click', bookPrev);
    $('bookNext').addEventListener('click', bookNext);
    $('bookExport').addEventListener('click', exportPage);
    $('bookStage').addEventListener('pointerdown', onStageDown);
    $('bookStage').addEventListener('pointerup', onStageUp);

    updateBar();
    loadAlbum();
  }

  init();
})();
