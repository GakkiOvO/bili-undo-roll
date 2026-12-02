// ==UserScript==
// @name         B站首页 · 撤销换一换
// @namespace    bili-undo-roll
// @version      2.3
// @description  点「换一换」后可在原按钮下方点「撤销」回到上一批推荐；单次有效，不克隆整块容器、不遮挡任何区域
// @match        https://www.bilibili.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  var BTN_SEL = '.feed-roll-btn, .flexible-roll-btn, .roll-btn';
  var MIN_CARDS = 6;
  var GAP = 8;
  var WINDOW_MS = 8000;   // 撤销按钮存活时间
  var SETTLE_MS = 220;    // 换一换落定判定

  var shownCards = null;  // 当前这批的克隆
  var prevCards = null;   // 上一批的克隆（只有一份，用完即弃）
  var undoEl = null;
  var hideTimer = 0, pillRetry = 0, pendTimer = 0;
  var rollPending = false, preSig = '';
  var mo = null;

  /* ---------- 定位容器与卡片 ---------- */

  function selFor(vc) {
    if (vc.querySelectorAll(':scope > .feed-card').length >= MIN_CARDS) return ':scope > .feed-card';
    if (vc.querySelectorAll(':scope > .bili-video-card').length >= MIN_CARDS) return ':scope > .bili-video-card';
    return ':scope > .feed-card';
  }

  function findContainer() {
    var i, e, cands = document.querySelectorAll('.container.is-version8, .bili-grid, [class*="grid"]');
    for (i = 0; i < cands.length; i++) {
      e = cands[i];
      if (e.querySelectorAll(':scope > .feed-card').length >= MIN_CARDS) return e;
      if (e.querySelectorAll(':scope > .bili-video-card').length >= MIN_CARDS) return e;
    }
    var a = document.querySelector('.feed-card, .bili-video-card');
    return a ? a.parentElement : null;
  }

  function cards(vc) {
    return Array.prototype.slice.call(vc.querySelectorAll(selFor(vc)));
  }

  function bvOf(c) {
    var a = c.querySelector('a[href*="/video/BV"]');
    var m = a && (a.getAttribute('href') || '').match(/BV[0-9A-Za-z]+/);
    return m ? m[0] : '';
  }

  function sigOf(list) { return list.map(bvOf).join('|'); }

  function snapshot() {
    var vc = findContainer();
    if (!vc) return null;
    var list = cards(vc);
    if (!list.length) return null;
    return list.map(function (c) { return c.cloneNode(true); });
  }

  /* ---------- 找「换一换」按钮 ---------- */

  function findRollBtn() {
    var b = document.querySelector(BTN_SEL + ':not(.bili-undo-roll)');
    if (b) return b.closest('.feed-roll-btn, .flexible-roll-btn') || b;
    var all = document.querySelectorAll('button, a, div[role="button"]');
    for (var i = 0; i < all.length; i++) {
      var t = (all[i].textContent || '').replace(/\s+/g, '');
      if (t === '换一换' || t === '换一批') {
        return all[i].closest('.feed-roll-btn, .flexible-roll-btn') || all[i];
      }
    }
    return null;
  }

  /* ---------- 撤销按钮 ---------- */

  function ensurePill() {
    var src = findRollBtn();
    if (!src || !src.parentElement) return null;
    if (undoEl && undoEl.isConnected && undoEl.parentElement === src.parentElement) return undoEl;
    if (undoEl && undoEl.parentElement) undoEl.parentElement.removeChild(undoEl);

    var host = src.parentElement;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

    var el = src.cloneNode(true);
    el.classList.add('bili-undo-roll');
    el.removeAttribute('id');
    var txt = el.querySelector('.roll-btn-text') || el.querySelector('span');
    if (txt) txt.textContent = '撤销';
    else if (el.children.length === 0) el.textContent = '撤销';
    var svg = el.querySelector('svg');
    if (svg) {
      // 换成「回退」箭头：同 16px、同 currentColor、同线宽，风格与原生一致
      svg.style.transform = 'none';
      svg.style.animation = 'none';
      svg.setAttribute('width', '16');
      svg.setAttribute('height', '16');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('fill', 'none');
      svg.innerHTML =
        '<path d="M4.6 2.8 1.8 5.2l2.8 2.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path d="M1.9 5.2h8.1c2.7 0 4.3 1.9 4.3 4.2 0 2.2-1.6 3.8-3.7 3.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
    }

    el.style.position = 'absolute';
    el.style.left = '0px';
    el.style.top = '0px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    // 层级跟原生按钮保持一致：不抢在弹出面板（动态、消息等）之上
    var srcZ = getComputedStyle(src).zIndex;
    el.style.zIndex = (srcZ && srcZ !== 'auto') ? srcZ : 'auto';
    el.style.opacity = '0';
    el.style.transition = 'opacity .25s ease';
    el.style.display = 'none';
    el.style.cursor = 'pointer';

    el.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      doUndo();
    }, true);

    host.appendChild(el);
    undoEl = el;
    return el;
  }

  // 不写死位置：每次显示后按原生按钮的实际矩形自校准，适配任意主题/缩放/滚动
  function placePill(el, src) {
    var i, sr, er, dx, dy;
    el.style.left = '0px';
    el.style.top = '0px';
    for (i = 0; i < 4; i++) {
      sr = src.getBoundingClientRect();
      er = el.getBoundingClientRect();
      dx = sr.left - er.left;
      dy = (sr.bottom + GAP) - er.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) break;
      el.style.left = (parseFloat(el.style.left) + dx) + 'px';
      el.style.top = (parseFloat(el.style.top) + dy) + 'px';
    }
  }

  function showPill(tryCount) {
    tryCount = tryCount || 0;
    var el = ensurePill();
    if (!el) {
      if (tryCount < 12) setTimeout(function () { showPill(tryCount + 1); }, 100);
      return;
    }
    clearTimeout(hideTimer);
    el.style.display = '';
    requestAnimationFrame(function () {
      if (undoEl !== el) return;
      var src = findRollBtn();
      if (src) placePill(el, src);
      el.style.opacity = '1';
    });
    hideTimer = setTimeout(function () { hidePill(false); }, WINDOW_MS);
  }

  function hidePill(force) {
    if (!undoEl) return;
    clearTimeout(hideTimer);
    var el = undoEl;
    el.style.opacity = '0';
    setTimeout(function () {
      if (el && (force || !el.matches(':hover'))) el.style.display = 'none';
    }, 250);
  }

  /* ---------- 内容替换 ---------- */

  function applyCards(batch) {
    var vc = findContainer();
    if (!vc || !batch) return;
    var now = cards(vc);
    var n = Math.min(now.length, batch.length);
    for (var i = 0; i < n; i++) {
      var dst = now[i];
      var src = batch[i].cloneNode(true);
      dst.replaceChildren();
      while (src.firstChild) dst.appendChild(src.firstChild);
      dst.classList.add('bili-undo-viewing'); // 冻结原生悬停预览，避免放出当前这批的视频
    }
  }

  function clearFrozen() {
    var els = document.querySelectorAll('.bili-undo-viewing');
    for (var i = 0; i < els.length; i++) els[i].classList.remove('bili-undo-viewing');
  }

  function doUndo() {
    if (!prevCards) { hidePill(true); return; }
    applyCards(prevCards);
    shownCards = prevCards;  // 下一次换一换时，撤销的目标就是刚还原的这批
    prevCards = null;
    hidePill(true);
  }

  /* ---------- 换一换监听 ---------- */

  function init() {
    if (shownCards) return true;
    var s = snapshot();
    if (!s) return false;
    shownCards = s;
    return true;
  }

  function armWatcher() {
    if (mo) mo.disconnect();
    var vc = findContainer();
    if (!vc) return;
    mo = new MutationObserver(function () {
      clearTimeout(mo._d);
      mo._d = setTimeout(settle, SETTLE_MS);
    });
    mo.observe(vc, { childList: true, subtree: true });
  }

  function settle() {
    if (!rollPending) return;
    var vc = findContainer();
    if (!vc) return;
    if (sigOf(cards(vc)) === preSig) return;

    shownCards = snapshot();
    rollPending = false;
    clearTimeout(pendTimer);
    if (mo) { mo.disconnect(); mo = null; }
    clearFrozen();
    showPill(0);
  }

  function onRoll() {
    if (!init()) return;
    prevCards = shownCards;
    var vc = findContainer();
    if (!vc) return;
    preSig = sigOf(cards(vc));
    rollPending = true;
    armWatcher();
    clearTimeout(pendTimer);
    pendTimer = setTimeout(function () {
      rollPending = false;
      if (mo) { mo.disconnect(); mo = null; }
    }, 6000);
  }

  /* ---------- 启动 ---------- */

  init();
  var boot = setInterval(function () { if (init()) clearInterval(boot); }, 300);

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('.bili-undo-roll')) return;
    if (!t.closest(BTN_SEL) && !(t.closest('button') && /^(换一换|换一批)$/.test((t.textContent || '').replace(/\s+/g, '')))) return;
    onRoll();
  }, true);

  // 冻结卡片上的原生悬停预览（CAPTURE 拦截，不让它冒泡到页面组件）
  document.addEventListener('mouseover', function (e) {
    var t = e.target;
    if (t && t.closest && t.closest('.bili-undo-viewing')) e.stopPropagation();
  }, true);
  document.addEventListener('mouseenter', function (e) {
    var t = e.target;
    if (t && t.closest && t.closest('.bili-undo-viewing')) e.stopPropagation();
  }, true);

  // 窗口尺寸变化时重新校准（只在按钮可见时生效）
  window.addEventListener('resize', function () {
    if (!undoEl || undoEl.style.display === 'none') return;
    var src = findRollBtn();
    if (src) placePill(undoEl, src);
  }, { passive: true });

  window.__biliUndo = {
    undo: doUndo,
    state: function () {
      return { pending: rollPending, hasPrev: !!prevCards, hasShown: !!shownCards, pill: !!undoEl && undoEl.style.display !== 'none' };
    }
  };
})();
