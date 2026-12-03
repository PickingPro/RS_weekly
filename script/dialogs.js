// 確認ダイアログ・複製ダイアログ・申込一覧ダイアログ・ヘルプダイアログ・トースト(元に戻す)
(function () {
  "use strict";

  var RS = window.RS;
  var $ = RS.$, el = RS.el;

  var modal = $("modal");
  var dupModal = $("dupModal");
  var slotModal = $("slotModal");
  var helpModal = $("helpModal");
  var modalAction = null;
  var dupAction = null;
  var toastTimer = null;
  var toastUndoFn = null;

  // いずれかのダイアログが開いている間は、背後の画面のスクロールを止める
  function syncScrollLock() {
    var open = modal.classList.contains("open") ||
      dupModal.classList.contains("open") ||
      slotModal.classList.contains("open") ||
      helpModal.classList.contains("open");
    document.documentElement.classList.toggle("modal-open", open);
  }

  /* ---------- 確認ダイアログ ---------- */
  RS.openConfirm = function (o) {
    $("modalTitle").textContent = o.title;
    $("modalText").textContent = o.text;
    $("modalOk").textContent = o.okLabel;
    modalAction = o.onOk;
    modal.classList.add("open");
    syncScrollLock();
    $("modalCancel").focus();   // 誤操作防止のためキャンセルに初期フォーカス
  };

  RS.closeModal = function () {
    modal.classList.remove("open");
    modalAction = null;
    syncScrollLock();
  };

  /* ---------- 週課の複製ダイアログ ---------- */
  // onOk(選択された週課IDの配列) を呼ぶ
  RS.openDup = function (onOk) {
    var list = $("dupList");
    list.innerHTML = "";
    RS.state.sections.forEach(function (s) {
      var label = el("label", "dup-item");
      label.style.setProperty("--c", RS.COLORS[s.color % RS.COLORS.length]);

      var cb = el("input");
      cb.type = "checkbox";
      cb.value = s.id;

      label.appendChild(cb);
      label.appendChild(el("span", "dup-name", s.name || "(無題)"));
      label.appendChild(el("span", "dup-count", s.chars.length + "人"));
      list.appendChild(label);
    });
    dupAction = onOk;
    dupModal.classList.add("open");
    syncScrollLock();
    $("dupCancel").focus();
  };

  RS.closeDup = function () {
    dupModal.classList.remove("open");
    dupAction = null;
    syncScrollLock();
  };

  /* ---------- 申込一覧ダイアログ(レイド) ---------- */
  // groups: [{ time, entries: [{ account, name, dateText, old }] }]、total: 全件数
  RS.openSlotList = function (groups, total) {
    var body = $("slotListBody");
    body.innerHTML = "";

    $("slotSummary").textContent = total ? "全" + total + "件(時間順)" : "";

    if (!total) {
      body.appendChild(el("p", "raid-empty-hint", "申込の記録はありません。"));
    } else {
      groups.forEach(function (g) {
        var box = el("div", "slot-group");
        box.appendChild(el("h3", "slot-group-time", g.time));
        g.entries.forEach(function (en) {
          var row = el("div", "slot-entry" + (en.old ? " old" : ""));
          var who = el("span", "slot-entry-who");
          who.appendChild(el("span", "slot-entry-acc", en.account + " / "));
          who.appendChild(document.createTextNode(en.name));
          row.appendChild(who);
          if (en.dateText) row.appendChild(el("span", "slot-entry-date", en.dateText));
          box.appendChild(row);
        });
        body.appendChild(box);
      });
    }

    slotModal.classList.add("open");
    syncScrollLock();
    $("slotClose").focus();
  };

  RS.closeSlotList = function () {
    slotModal.classList.remove("open");
    syncScrollLock();
  };

  /* ---------- ヘルプ ---------- */
  RS.openHelp = function () {
    helpModal.classList.add("open");
    syncScrollLock();
    $("helpClose").focus();
  };

  RS.closeHelp = function () {
    helpModal.classList.remove("open");
    syncScrollLock();
  };

  /* ---------- トースト ---------- */
  RS.hideToast = function () {
    clearTimeout(toastTimer);
    toastTimer = null;
    toastUndoFn = null;
    $("toast").classList.remove("show", "run");
  };

  RS.showToast = function (msg, undoFn, ms) {
    RS.hideToast();
    var t = $("toast");
    $("toastMsg").textContent = msg;
    toastUndoFn = undoFn || null;
    $("toastUndo").style.display = undoFn ? "" : "none";
    t.classList.add("show");
    if (undoFn) {
      t.querySelector(".toast-bar").style.animationDuration = ms + "ms";
      void t.offsetWidth;   // アニメーションを最初から再生するため
      t.classList.add("run");
    }
    toastTimer = setTimeout(RS.hideToast, ms);
  };

  /* ---------- イベント登録 ---------- */
  RS.bindDialogs = function () {
    $("modalCancel").addEventListener("click", RS.closeModal);
    $("modalOk").addEventListener("click", function () {
      var f = modalAction;
      RS.closeModal();
      if (f) f();
    });
    modal.addEventListener("click", function (e) {
      if (e.target === modal) RS.closeModal();
    });

    // 複製ダイアログ
    $("dupCancel").addEventListener("click", RS.closeDup);
    $("dupOk").addEventListener("click", function () {
      var ids = [];
      var boxes = $("dupList").querySelectorAll("input[type=checkbox]");
      for (var i = 0; i < boxes.length; i++) {
        if (boxes[i].checked) ids.push(boxes[i].value);
      }
      if (!ids.length) { alert("複製する週課を選択してください。"); return; }
      var f = dupAction;
      RS.closeDup();
      if (f) f(ids);
    });
    dupModal.addEventListener("click", function (e) {
      if (e.target === dupModal) RS.closeDup();
    });

    // 申込一覧ダイアログ
    $("slotClose").addEventListener("click", RS.closeSlotList);
    slotModal.addEventListener("click", function (e) {
      if (e.target === slotModal) RS.closeSlotList();
    });

    $("helpBtn").addEventListener("click", RS.openHelp);
    $("helpClose").addEventListener("click", RS.closeHelp);
    helpModal.addEventListener("click", function (e) {
      if (e.target === helpModal) RS.closeHelp();
    });

    $("toastUndo").addEventListener("click", function () {
      var f = toastUndoFn;
      RS.hideToast();
      if (f) f();
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        if (helpModal.classList.contains("open")) RS.closeHelp();
        if (slotModal.classList.contains("open")) RS.closeSlotList();
        if (dupModal.classList.contains("open")) RS.closeDup();
        if (modal.classList.contains("open")) RS.closeModal();
      }
    });
  };
})();