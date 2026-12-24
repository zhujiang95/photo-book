/* ===== 照片书 photo-book · 精选集数据层 =====
 * localStorage 即时写兜底；宿主模式（window.XJ 存在，../../js/sync.js 提供 XJSync）
 * 单一分区协议同步：photo.collection。独立运行（直接打开模块页）为纯 localStorage。
 * 数据模型：collection = { id, name≤30, dir(来源相册子目录，可空), srcs:[照片src…去重],
 *           cover(src，可空), createdAt, ts }
 * 多端合并：按 id 并集（本地优先，XJSync.unionById）。
 * 取舍：srcs 不做条目级合并——同 id 整体以一端为准（精选集是"个人挑选"性质，
 * 家庭多端同时编辑同一本的概率低，后推者覆盖可接受）；并发删除可能被旧端"复活"（无墓碑）。
 */
window.PB = window.PB || {};
window.PB.version = '2.0.0';

(function () {
  'use strict';

  var SEC = 'photo.collection';
  var KEY = 'pb_collections_v1';
  var KEY_META = 'pb_meta_collections_v1';

  function emptyMeta() { return { ver: '', ts: 0, dirty: false }; }

  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (raw != null) return JSON.parse(raw);
    } catch (e) { /* 忽略损坏数据 */ }
    return fallback;
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); }
    catch (e) { if (store.onQuota) store.onQuota(); }
  }
  function genVer() {
    var n = new Date();
    function p(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
    return 'v' + n.getFullYear() + p(n.getMonth() + 1) + p(n.getDate()) +
      p(n.getHours()) + p(n.getMinutes()) + p(n.getSeconds()) +
      Math.random().toString(36).slice(2, 6);
  }
  function newId() {
    return 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  }

  /* ---------- 规范化 ---------- */
  function normRecord(c) {
    c = c || {};
    var seen = {}, srcs = [];
    (Array.isArray(c.srcs) ? c.srcs : []).forEach(function (s) {
      s = String(s || '').trim();
      if (s && !seen[s]) { seen[s] = 1; srcs.push(s); }
    });
    return {
      id: String(c.id || ''),
      name: String(c.name || '').trim().slice(0, 30),
      dir: String(c.dir || '').trim().replace(/^\/+|\/+$/g, '').slice(0, 120),
      srcs: srcs,
      cover: String(c.cover || ''),
      createdAt: +c.createdAt || 0,
      ts: +c.ts || 0
    };
  }
  // 兼容形状：数组 / { collections:[...] }
  function normData(d) {
    if (Array.isArray(d)) return d;
    if (d && typeof d === 'object' && Array.isArray(d.collections)) return d.collections;
    return [];
  }

  /* ---------- 主体 ---------- */
  var store = {
    collections: [],
    meta: emptyMeta(),
    onChange: null,
    onQuota: null,
    genVer: genVer,
    newId: newId
  };
  window.PB.store = store;

  function persist() {
    saveJSON(KEY, store.collections);
    saveJSON(KEY_META, store.meta);
  }

  // 远端数据落地（分区协议 write）
  store.adopt = function (data, ts, ver) {
    store.collections = normData(data).map(normRecord).filter(function (c) { return c.id && c.name; });
    store.meta = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persist();
    if (store.onChange) store.onChange();
  };

  store.load = function () {
    store.collections = normData(loadJSON(KEY, [])).map(normRecord).filter(function (c) { return c.id && c.name; });
    var m = loadJSON(KEY_META, null);
    store.meta = (m && typeof m.ts === 'number') ? m : emptyMeta();
    if (store.meta.dirty === undefined) store.meta.dirty = false;
    // 存量数据补版本号：只生成本地版本号；有存量时标脏等待上传
    if (!store.meta.ver) {
      store.meta = { ver: genVer(), ts: Date.now(), dirty: store.collections.length > 0 };
      saveJSON(KEY_META, store.meta);
    }
  };

  // 数据版本刷新 + 标脏（所有写操作都经此持久化并触发防抖推送）
  function bump() {
    store.meta = { ver: genVer(), ts: Date.now(), dirty: true };
    persist();
    if (window.XJSync) window.XJSync.markDirty(SEC);
    if (store.onChange) store.onChange(); // 本地写操作即时刷新 UI
  }

  /* ---------- 冲突合并 ---------- */
  // 按 id 并集，本地优先（同 id 不被远端覆盖），远端新增精选集追加末尾
  function mergeCollections(remote) {
    var R = normData(remote).map(normRecord).filter(function (c) { return c.id && c.name; });
    if (window.XJSync) return window.XJSync.unionById(store.collections, R);
    var seen = {}, out = store.collections.slice();
    store.collections.forEach(function (c) { seen[c.id] = 1; });
    R.forEach(function (c) { if (!seen[c.id]) { out.push(c); seen[c.id] = 1; } });
    return out;
  }

  /* ---------- 精选集 CRUD ---------- */
  store.col = function (id) {
    for (var i = 0; i < store.collections.length; i++) {
      if (store.collections[i].id === id) return store.collections[i];
    }
    return null;
  };
  store.colAdd = function (f) {
    f = f || {};
    var c = normRecord({
      id: newId(),
      name: f.name, dir: f.dir,
      srcs: [], cover: '',
      createdAt: Date.now(), ts: Date.now()
    });
    if (!c.name) return null;
    store.collections.push(c);
    bump();
    return c.id;
  };
  store.colRemove = function (id) {
    store.collections = store.collections.filter(function (c) { return c.id !== id; });
    bump();
  };
  store.colUpdate = function (id, patch) {
    var c = store.col(id);
    if (!c) return;
    patch = patch || {};
    if (patch.name !== undefined) c.name = normRecord({ name: patch.name }).name;
    if (patch.dir !== undefined) c.dir = normRecord({ dir: patch.dir }).dir;
    if (patch.cover !== undefined) c.cover = String(patch.cover || '');
    c.ts = Date.now();
    bump();
  };
  // 批量加入照片（按 src 去重），返回实际新增张数
  store.colAddPhotos = function (id, srcs) {
    var c = store.col(id);
    if (!c) return 0;
    var seen = {}, add = 0, list = Array.isArray(srcs) ? srcs : [srcs];
    c.srcs.forEach(function (s) { seen[s] = 1; });
    list.forEach(function (s) {
      s = String(s || '').trim();
      if (s && !seen[s]) { seen[s] = 1; c.srcs.push(s); add++; }
    });
    if (add) { c.ts = Date.now(); bump(); }
    return add;
  };
  // 批量移出照片；封面被移除时自动落到第一张
  store.colRemovePhotos = function (id, srcs) {
    var c = store.col(id);
    if (!c) return;
    var kill = {}, list = Array.isArray(srcs) ? srcs : [srcs];
    list.forEach(function (s) { if (s) kill[s] = 1; });
    c.srcs = c.srcs.filter(function (s) { return !kill[s]; });
    if (c.cover && kill[c.cover]) c.cover = c.srcs[0] || '';
    c.ts = Date.now();
    bump();
  };
  // 设为封面（仅当 src 在集内）
  store.colSetCover = function (id, src) {
    var c = store.col(id);
    if (!c) return false;
    src = String(src || '');
    if (!src || c.srcs.indexOf(src) === -1) return false;
    c.cover = src;
    c.ts = Date.now();
    bump();
    return true;
  };

  /* ---------- 备份 ---------- */
  store.exportJSON = function () {
    return {
      app: 'mini-family',
      module: 'photo-book',
      version: window.PB.version,
      exportedAt: new Date().toISOString(),
      collections: store.collections
    };
  };
  // 导入按 id 并集合并（本地优先），不覆盖现有数据
  store.importJSON = function (obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (!normData(obj).length) return false;
    store.collections = mergeCollections(obj);
    bump();
    return true;
  };
  store.clearAll = function () {
    store.collections = [];
    bump();
  };

  /* ---------- 同步接入 ---------- */
  if (window.XJSync) {
    window.XJSync.register(SEC, {
      read: function () { return { ver: store.meta.ver, ts: store.meta.ts, data: store.collections }; },
      write: function (data, ts, ver) { store.adopt(data, ts, ver); },
      isDirty: function () { return store.meta.dirty === true; },
      setDirty: function (v) {
        store.meta.dirty = !!v;
        saveJSON(KEY_META, store.meta);
      },
      isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
      merge: function (remote) { return mergeCollections(remote); }
    });
  }

  store.load();
})();
