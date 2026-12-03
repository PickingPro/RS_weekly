// レイドページ(週課とは独立したデータ)
// 親はアカウント。キャラごとに、ボスごとの回数(0〜3)を記録する。ボスは1か所で管理する。
(function () {
  "use strict";

  var RS = window.RS;
  var $ = RS.$, el = RS.el, uid = RS.uid;

  var MAX = 3;
  var NOTIFY_LEAD_MIN = 4;                 // 枠の何分前に通知するか
  var NOTIFY_KEY = "raidNotify";           // 通知のオン・オフ(IndexedDBの別キー)
  var NOTIFY_CHECK_MS = 10000;             // 確認の間隔

  // 必須ボス(削除不可・名称固定)。idはkeyと同じにする
  var REQ = [
    { key: "skeleton", name: "骸骨王" },
    { key: "dragote", name: "ドラゴート" },
    { key: "somel", name: "ソメル・ノチェス" },
    { key: "cerberus", name: "ケルベロス" }
  ];

  // 申込の枠: 00:10 と 01:00〜23:00(1時間刻み)
  var SLOTS = ["00:10"];
  for (var h = 1; h <= 23; h++) SLOTS.push(RS.pad(h) + ":00");

  RS.raid = null;              // { accounts, bosses, chars, slots }
  RS.raidBulkAccountId = "";   // キャラ追加先のアカウント
  RS.bossDrag = null;          // ボスのドラッグ中の情報 { id }
  RS.raidNotifyOn = false;     // 通知のオン・オフ(保存する)

  var notified = {};           // 通知済みの「日付|枠」(画面を開いている間だけ保持)
  var notifyTimer = null;

  /* ================= 共通 ================= */
  function today() {
    var d = new Date();
    return d.getFullYear() + "-" + RS.pad(d.getMonth() + 1) + "-" + RS.pad(d.getDate());
  }
  function fmt(rec) {
    var p = rec.date.split("-");
    return (+p[1]) + "/" + (+p[2]) + " " + rec.slot;
  }
  function skey(accountId, name) { return accountId + "|" + name; }

  function rfindAccount(id) {
    if (!id) return null;
    var list = RS.raid.accounts;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function charsOf(accountId) {
    return RS.raid.chars.filter(function (c) { return c.accountId === accountId; });
  }
  function cnt(c, b) { return c.counts[b.id] || 0; }

  // キャラごとのクリア数(全ボスの回数の合計)
  function charTotal(c) {
    var t = 0;
    RS.raid.bosses.forEach(function (b) { t += cnt(c, b); });
    return t;
  }
  function totalText(c) {
    return "クリア " + charTotal(c) + " / " + RS.raid.bosses.length * MAX;
  }

  /* ================= データ ================= */
  RS.normalizeRaid = function (d) {
    // 旧形式(セクション別)のデータは引き継がず、初期状態から始める
    if (!d || typeof d !== "object" || !Array.isArray(d.bosses)) d = {};

    var accounts = (Array.isArray(d.accounts) ? d.accounts : [])
      .filter(function (a) { return a && a.id != null; })
      .map(function (a) { return { id: String(a.id), name: a.name == null ? "" : String(a.name) }; });
    var accIds = {};
    accounts.forEach(function (a) { accIds[a.id] = true; });

    // ボス
    var bosses = [];
    var usedKey = {};
    var usedId = {};
    (Array.isArray(d.bosses) ? d.bosses : []).forEach(function (b) {
      if (!b) return;
      var req = null;
      REQ.forEach(function (r) { if (r.key === b.key) req = r; });
      if (req) {
        if (usedKey[req.key]) return;
        usedKey[req.key] = true;
        usedId[req.key] = true;
        bosses.push({ id: req.key, key: req.key, name: req.name });
        return;
      }
      var nm = b.name == null ? "" : String(b.name);
      if (!nm) return;
      var id = b.id != null ? String(b.id) : uid();
      if (usedId[id]) id = uid();
      usedId[id] = true;
      bosses.push({ id: id, name: nm });
    });
    REQ.forEach(function (r, i) {
      if (!usedKey[r.key]) bosses.splice(Math.min(i, bosses.length), 0, { id: r.key, key: r.key, name: r.name });
    });
    var bossIds = {};
    bosses.forEach(function (b) { bossIds[b.id] = true; });

    // キャラ(同じアカウントの同名は1件)
    var chars = [];
    var seen = {};
    (Array.isArray(d.chars) ? d.chars : []).forEach(function (c) {
      if (!c || !accIds[c.accountId] || c.name == null) return;
      var name = String(c.name);
      var k = skey(c.accountId, name);
      if (!name || seen[k]) return;
      seen[k] = true;
      var counts = {};
      if (c.counts && typeof c.counts === "object") {
        Object.keys(c.counts).forEach(function (bid) {
          if (!bossIds[bid]) return;
          var n = parseInt(c.counts[bid], 10);
          if (isFinite(n) && n > 0) counts[bid] = Math.min(MAX, n);
        });
      }
      chars.push({ id: c.id != null ? String(c.id) : uid(), name: name, accountId: c.accountId, counts: counts });
    });

    // 申込の記録(存在するキャラのみ)
    var slots = {};
    if (d.slots && typeof d.slots === "object") {
      Object.keys(d.slots).forEach(function (k) {
        var r = d.slots[k];
        if (!seen[k] || !r || typeof r !== "object") return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) || SLOTS.indexOf(r.slot) < 0) return;
        slots[k] = { date: String(r.date), slot: r.slot };
      });
    }

    return { accounts: accounts, bosses: bosses, chars: chars, slots: slots };
  };

  RS.defaultRaid = function () {
    return RS.normalizeRaid({ bosses: [], accounts: [], chars: [], slots: {} });
  };

  /* ================= キャラごとのクリア数の表示更新 ================= */
  function refreshCharTotal(card, c) {
    var t = card.querySelector(".rcard-total");
    if (t) t.textContent = totalText(c);
    var bosses = RS.raid.bosses;
    card.classList.toggle("full", bosses.length > 0 && charTotal(c) === bosses.length * MAX);
  }

  // 全カードのクリア数を更新(ボスの増減後など)
  function refreshAllTotals() {
    var cards = document.querySelectorAll("#raidAccounts .rcard");
    for (var i = 0; i < cards.length; i++) {
      var c = null;
      for (var j = 0; j < RS.raid.chars.length; j++) {
        if (RS.raid.chars[j].id === cards[i].dataset.cid) { c = RS.raid.chars[j]; break; }
      }
      if (c) refreshCharTotal(cards[i], c);
    }
  }

  /* ================= 追加メニュー: アカウント・キャラ ================= */
  function splitNames(text) {
    var seen = {};
    var out = [];
    String(text).split(/[\s,，、]+/).forEach(function (n) {
      if (n && !seen[n]) { seen[n] = true; out.push(n); }
    });
    return out;
  }

  function growRaidBulk() {
    var t = $("raidBulkName");
    if (!t.offsetParent) return;
    t.style.height = "auto";
    t.style.height = t.scrollHeight + 2 + "px";
  }
  RS.growRaidBulk = growRaidBulk;

  function addAccount() {
    var input = $("raidAccountName");
    var name = input.value.trim();
    if (!name) { input.focus(); return; }
    if (RS.raid.accounts.some(function (a) { return a.name === name; })) {
      alert("同名のアカウントが既に存在します。");
      return;
    }
    var a = { id: uid(), name: name };
    RS.raid.accounts.push(a);
    RS.raidBulkAccountId = a.id;
    input.value = "";
    RS.saveRaid();
    renderAccountSelect();
    input.focus();
  }

  // キャラはアカウントに直接追加する(同じアカウントの同名キャラは追加しない)
  function bulkAdd() {
    if (!rfindAccount(RS.raidBulkAccountId)) { alert("アカウントを選択してください"); return; }
    var input = $("raidBulkName");
    var names = splitNames(input.value);
    if (!names.length) { input.focus(); return; }

    var accountId = RS.raidBulkAccountId;
    var added = 0;
    var skippedList = [];
    names.forEach(function (name) {
      var dup = RS.raid.chars.some(function (c) { return c.accountId === accountId && c.name === name; });
      if (dup) { skippedList.push(name); return; }
      RS.raid.chars.push({ id: uid(), name: name, accountId: accountId, counts: {} });
      added++;
    });

    if (!added) {
      alert("入力されたキャラは、このアカウントに既に登録されています。");
      return;
    }

    input.value = "";
    growRaidBulk();
    RS.saveRaid();
    RS.renderRaid();
    input.focus();

    if (skippedList.length) {
      alert("次のキャラは、登録済みのためスキップしました。\n" + skippedList.join("、"));
    }
  }

  function renderAccountSelect() {
    if (!rfindAccount(RS.raidBulkAccountId)) RS.raidBulkAccountId = "";
    var sel = $("raidBulkAccount");
    sel.innerHTML = "";
    var ph = document.createElement("option");
    ph.value = "";
    ph.textContent = RS.raid.accounts.length ? "アカウントを選択してください" : "アカウントを追加してください";
    sel.appendChild(ph);
    RS.raid.accounts.forEach(function (a) {
      var o = document.createElement("option");
      o.value = a.id;
      o.textContent = a.name || "(無題)";
      sel.appendChild(o);
    });
    sel.value = RS.raidBulkAccountId;
    sel.classList.toggle("is-empty", !sel.value);
  }

  // アカウント名の変更を他の欄にも反映
  function syncAccountNames(a, activeInput) {
    var label = a.name || "(無題)";
    var i, list = document.querySelectorAll("#raidAccounts .section-name");
    for (i = 0; i < list.length; i++) {
      if (list[i] !== activeInput && list[i].dataset.raccount === a.id) list[i].value = a.name;
    }
    list = $("raidBulkAccount").options;
    for (i = 0; i < list.length; i++) {
      if (list[i].value === a.id) list[i].textContent = label;
    }
    list = document.querySelectorAll(".slot-account-title");
    for (i = 0; i < list.length; i++) {
      if (list[i].dataset.racc === a.id) list[i].textContent = label;
    }
  }

  /* ================= ボス管理 ================= */
  function addBoss() {
    var input = $("raidBossName");
    var name = input.value.trim();
    if (!name) { input.focus(); return; }
    if (RS.raid.bosses.some(function (b) { return b.name === name; })) {
      alert("同名のボスが既に存在します。");
      return;
    }
    RS.raid.bosses.push({ id: uid(), name: name });
    input.value = "";
    RS.saveRaid();
    RS.renderRaid();
    input.focus();
  }

  function deleteBoss(b) {
    if (!confirm("ボス「" + b.name + "」を削除しますか?\n全キャラの、このボスの回数も削除されます。")) return;
    RS.raid.bosses = RS.raid.bosses.filter(function (x) { return x.id !== b.id; });
    RS.raid.chars.forEach(function (c) { delete c.counts[b.id]; });
    RS.saveRaid();
    RS.renderRaid();
  }

  // 全カードのラベルを、ボス名の変更に追従させる
  function syncBossLabels(b) {
    var list = document.querySelectorAll(".rboss-label");
    for (var i = 0; i < list.length; i++) {
      if (list[i].dataset.boss === b.id) {
        list[i].textContent = b.name;
        list[i].title = b.name;
      }
    }
  }

  function moveBoss(id, targetId, after) {
    var list = RS.raid.bosses;
    var from = -1, i;
    for (i = 0; i < list.length; i++) if (list[i].id === id) { from = i; break; }
    if (from < 0) return;
    var b = list.splice(from, 1)[0];
    var pos = list.length;
    if (targetId) {
      for (i = 0; i < list.length; i++) {
        if (list[i].id === targetId) { pos = i + (after ? 1 : 0); break; }
      }
    }
    list.splice(pos, 0, b);
    RS.saveRaid();
  }

  function bindBossDrag(row, handle, b) {
    handle.addEventListener("mousedown", function () { row.draggable = true; });
    handle.addEventListener("mouseup", function () { row.draggable = false; });

    row.addEventListener("dragstart", function (e) {
      RS.bossDrag = { id: b.id };
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", b.id); } catch (err) {}
      try { e.dataTransfer.setDragImage(row, 20, 14); } catch (err) {}
      setTimeout(function () { row.classList.add("dragging"); }, 0);
    });
    row.addEventListener("dragend", function () {
      row.draggable = false;
      row.classList.remove("dragging");
      RS.bossDrag = null;
      RS.clearDrop();
    });
    row.addEventListener("dragover", function (e) {
      if (!RS.bossDrag) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      RS.clearDrop();
      if (RS.bossDrag.id === b.id) return;
      var r = row.getBoundingClientRect();
      row.classList.add(e.clientY > r.top + r.height / 2 ? "drop-after" : "drop-before");
    });
    row.addEventListener("drop", function (e) {
      if (!RS.bossDrag) return;
      e.preventDefault();
      e.stopPropagation();
      if (RS.bossDrag.id !== b.id) {
        var r = row.getBoundingClientRect();
        moveBoss(RS.bossDrag.id, b.id, e.clientY > r.top + r.height / 2);
      }
      RS.bossDrag = null;
      RS.clearDrop();
      RS.renderRaid();
    });
  }

  function renderBossList() {
    var box = $("raidBossList");
    box.innerHTML = "";
    RS.raid.bosses.forEach(function (b) {
      var row = el("div", "boss-item");

      var handle = el("span", "boss-handle");
      handle.title = "ドラッグして並べ替え";
      row.appendChild(handle);

      var nm = el("input", "boss-name");
      nm.type = "text";
      nm.value = b.name;
      if (b.key) {
        nm.readOnly = true;       // 必須ボスは名称固定
        nm.tabIndex = -1;
        row.appendChild(nm);
        row.appendChild(el("span", "boss-fixed", "固定"));
      } else {
        var old = b.name;
        nm.addEventListener("focus", function () { old = b.name; });
        nm.addEventListener("input", function () {
          b.name = nm.value;
          syncBossLabels(b);
          RS.saveRaid();
        });
        nm.addEventListener("change", function () {
          var v = nm.value.trim();
          if (!v) { v = old; }
          nm.value = v;
          b.name = v;
          syncBossLabels(b);
          RS.saveRaid();
        });
        row.appendChild(nm);

        var del = el("button", "btn-del", "✕");
        del.type = "button";
        del.title = "このボスを削除";
        del.addEventListener("click", function () { deleteBoss(b); });
        row.appendChild(del);
      }
      bindBossDrag(row, handle, b);
      box.appendChild(row);
    });
  }

  /* ================= 今日の申込 ================= */
  function renderSlots() {
    var box = $("raidSlotList");
    box.innerHTML = "";
    var any = false;

    RS.raid.accounts.forEach(function (a) {
      var list = charsOf(a.id);
      if (!list.length) return;
      any = true;

      var blk = el("div", "slot-account");
      var title = el("h3", "slot-account-title", a.name || "(無題)");
      title.dataset.racc = a.id;
      blk.appendChild(title);

      list.forEach(function (c) {
        var key = skey(a.id, c.name);
        var row = el("div", "slot-row");

        var nm = el("span", "slot-name", c.name);
        nm.title = c.name;

        var sel = el("select", "slot-select");
        var none = document.createElement("option");
        none.value = "";
        none.textContent = "未選択";
        sel.appendChild(none);
        SLOTS.forEach(function (s) {
          var o = document.createElement("option");
          o.value = s;
          o.textContent = s;
          sel.appendChild(o);
        });

        var txt = el("span", "slot-text");

        function paint() {
          var rec = RS.raid.slots[key];
          sel.value = rec ? rec.slot : "";
          txt.textContent = rec ? fmt(rec) : "";
          var old = !!rec && rec.date !== today();
          row.classList.toggle("old", old);
          txt.title = old ? "昨日以前の記録です" : "";
        }
        sel.addEventListener("change", function () {
          if (!sel.value) delete RS.raid.slots[key];
          else RS.raid.slots[key] = { date: today(), slot: sel.value };   // 日付は選んだ日
          RS.saveRaid();
          paint();
        });
        paint();

        row.appendChild(nm);
        row.appendChild(sel);
        row.appendChild(txt);
        blk.appendChild(row);
      });
      box.appendChild(blk);
    });

    if (!any) {
      box.appendChild(el("p", "raid-empty-hint", "キャラクターがまだありません。「追加メニュー」から追加すると、ここに一覧表示されます。"));
    }
  }

  function doSlotsClear() {
    var snap = JSON.parse(JSON.stringify(RS.raid.slots));
    var n = Object.keys(snap).length;
    if (!n) return;
    RS.raid.slots = {};
    RS.saveRaid();
    renderSlots();
    RS.showToast(n + "件の申込を消しました", function () {
      // 消した記録だけを戻す(その間に新しく付けた記録は残す)
      Object.keys(snap).forEach(function (k) {
        var exists = RS.raid.chars.some(function (c) { return skey(c.accountId, c.name) === k; });
        if (exists && !RS.raid.slots[k]) RS.raid.slots[k] = snap[k];
      });
      RS.saveRaid();
      renderSlots();
    }, RS.UNDO_MS);
  }

  function requestSlotsClear() {
    if (!Object.keys(RS.raid.slots).length) {
      RS.showToast("申込の記録はありません", null, 2500);
      return;
    }
    RS.openConfirm({
      title: "今日の申込をクリアしますか?",
      text: "全キャラの申込の記録(日付と枠)を消します。ボスのカウントは消えません。\n実行後、5秒間だけ「元に戻す」で取り消せます。",
      okLabel: "申込をクリア",
      onOk: doSlotsClear
    });
  }

  /* ================= 申込一覧ダイアログ(時間順・アカウント名とキャラ名を併記) ================= */
  function openSlotList() {
    var t = today();
    var byTime = {};
    var total = 0;

    // アカウントの登録順 → キャラの登録順に走査する(同じ枠の中の並びはこの順になる)
    RS.raid.accounts.forEach(function (a) {
      charsOf(a.id).forEach(function (c) {
        var rec = RS.raid.slots[skey(a.id, c.name)];
        if (!rec) return;
        var old = rec.date !== t;
        var p = rec.date.split("-");
        (byTime[rec.slot] || (byTime[rec.slot] = [])).push({
          account: a.name || "(無題)",
          name: c.name,
          dateText: old ? (+p[1]) + "/" + (+p[2]) : "",   // 昨日以前の記録だけ日付を出す
          old: old
        });
        total++;
      });
    });

    // 枠の時間順(SLOTSは 00:10, 01:00 … 23:00 の昇順)
    var groups = SLOTS.filter(function (s) { return byTime[s]; }).map(function (s) {
      return { time: s, entries: byTime[s] };
    });
    RS.openSlotList(groups, total);
  }

  /* ================= 申込の通知(枠の4分前・音なし) ================= */
  function paintNotifyBtn() {
    var b = $("raidNotifyBtn");
    b.textContent = "通知: " + (RS.raidNotifyOn ? "オン" : "オフ");
    b.classList.toggle("on", RS.raidNotifyOn);
    b.title = "申込の枠の" + NOTIFY_LEAD_MIN + "分前に通知します(ページを開いている間のみ)";
  }

  function saveNotifySetting() {
    if (!RS.db) return;
    RS.idbRun("readwrite", function (s) { return s.put(RS.raidNotifyOn, NOTIFY_KEY); }).catch(function (e) { console.error(e); });
  }

  // 今日の申込を、枠ごとにまとめる { "13:00": ["アカウント / キャラ", ...] }
  function todaySlotGroups() {
    var t = today();
    var groups = {};
    RS.raid.accounts.forEach(function (a) {
      charsOf(a.id).forEach(function (c) {
        var rec = RS.raid.slots[skey(a.id, c.name)];
        if (!rec || rec.date !== t) return;
        (groups[rec.slot] || (groups[rec.slot] = [])).push((a.name || "(無題)") + " / " + c.name);
      });
    });
    return groups;
  }

  function fireNotice(slot, lines) {
    var title = slot + "のレイドまであと" + NOTIFY_LEAD_MIN + "分";
    var body = lines.join("\n");

    // OSの通知(背面・最小化中でも表示。音なし・クリックするまで残る)
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        var n = new Notification(title, { body: body, silent: true, requireInteraction: true, tag: "raid-" + today() + "-" + slot });
        n.onclick = function () {
          try { window.focus(); } catch (e) {}
          n.close();
        };
      } catch (e) { console.error(e); }
    }
    // alert(背面のタブではChromeが保留し、開いたときに表示されることがある)
    setTimeout(function () { alert(title + "\n\n" + body); }, 0);
  }

  function checkNotify() {
    if (!RS.raidNotifyOn || !RS.raid) return;
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var t = today();
    var groups = todaySlotGroups();

    Object.keys(groups).forEach(function (slot) {
      var key = t + "|" + slot;
      if (notified[key]) return;
      var p = slot.split(":");
      var slotMin = (+p[0]) * 60 + (+p[1]);
      var fireAt = slotMin - NOTIFY_LEAD_MIN;
      if (nowMin < fireAt) return;           // まだ早い
      notified[key] = true;                  // 同じ日の同じ枠は1回だけ
      if (nowMin >= slotMin) return;         // 枠の時刻を過ぎている場合は通知しない
      // 通知の時刻(枠の4分前)を過ぎてから記録した枠は通知しない
      if (nowMin > fireAt) return;
      fireNotice(slot, groups[slot]);
    });
  }

  function startNotifyTimer() {
    if (notifyTimer) return;
    notifyTimer = setInterval(checkNotify, NOTIFY_CHECK_MS);
  }

  // 通知のオン・オフ。オンにするとき、ブラウザの許可を求める
  function toggleNotify() {
    if (RS.raidNotifyOn) {
      RS.raidNotifyOn = false;
      paintNotifyBtn();
      saveNotifySetting();
      return;
    }
    RS.raidNotifyOn = true;
    paintNotifyBtn();
    saveNotifySetting();

    // 現時点で既に4分前を過ぎている枠は、通知しない(オンにした直後の誤通知を防ぐ)
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var groups = todaySlotGroups();
    Object.keys(groups).forEach(function (slot) {
      var p = slot.split(":");
      if (nowMin > (+p[0]) * 60 + (+p[1]) - NOTIFY_LEAD_MIN) notified[today() + "|" + slot] = true;
    });

    if (!("Notification" in window)) {
      alert("このブラウザはOSの通知に対応していないため、alertのみ表示します。");
    } else if (Notification.permission === "default") {
      Notification.requestPermission().then(function (p) {
        if (p !== "granted") alert("通知が許可されませんでした。alertのみ表示します。\n(ブラウザのサイトの設定で、通知を許可できます)");
      });
    } else if (Notification.permission === "denied") {
      alert("ブラウザで通知がブロックされています。alertのみ表示します。\n(アドレスバーのサイト設定から、通知を許可できます)");
    }
  }

  // 起動時に保存済みの設定を読み込む(main.js から呼ぶ)
  RS.loadNotifySetting = function () {
    return RS.idbRun("readonly", function (s) { return s.get(NOTIFY_KEY); }).then(function (v) {
      RS.raidNotifyOn = v === true;
    });
  };

  /* ================= アカウントセクション・キャラカード ================= */
  function buildBossRow(c, b, card) {
    var row = el("div", "rboss");

    var label = el("span", "rboss-label", b.name);
    label.dataset.boss = b.id;
    label.title = b.name;

    var ctl = el("div", "rboss-ctl");
    var minus = el("button", "rbtn", "−");
    minus.type = "button";
    minus.title = "1つ減らす";
    var n = el("span", "rboss-n");
    n.title = "回数(0〜" + MAX + ")";
    var plus = el("button", "rbtn", "+");
    plus.type = "button";
    plus.title = "1つ増やす";

    function upd() {
      var v = cnt(c, b);
      n.textContent = v;
      row.classList.toggle("max", v >= MAX);
      minus.disabled = v <= 0;
      plus.disabled = v >= MAX;
    }
    function step(d) {
      var cur = cnt(c, b);
      var v = Math.min(MAX, Math.max(0, cur + d));
      if (v === cur) return;
      if (v === 0) delete c.counts[b.id]; else c.counts[b.id] = v;
      upd();
      refreshCharTotal(card, c);
      RS.saveRaid();
    }
    minus.addEventListener("click", function () { step(-1); });
    plus.addEventListener("click", function () { step(1); });
    upd();

    ctl.appendChild(minus);
    ctl.appendChild(n);
    ctl.appendChild(plus);
    row.appendChild(label);
    row.appendChild(ctl);
    return row;
  }

  function buildCard(c) {
    var card = el("div", "rcard");
    card.dataset.cid = c.id;

    var top = el("div", "rcard-top");
    var nm = el("input", "char-name");
    nm.type = "text";
    nm.value = c.name;
    nm.readOnly = true;
    nm.tabIndex = -1;
    top.appendChild(nm);
    top.appendChild(el("span", "rcard-total"));   // キャラごとのクリア数
    card.appendChild(top);

    var actions = el("div", "char-actions");
    var del = el("button", "btn-char-del", "✕");
    del.type = "button";
    del.title = "このキャラクターを削除";
    del.addEventListener("click", function () {
      RS.raid.chars = RS.raid.chars.filter(function (x) { return x.id !== c.id; });
      delete RS.raid.slots[skey(c.accountId, c.name)];
      RS.saveRaid();
      RS.renderRaid();
    });
    actions.appendChild(del);
    card.appendChild(actions);

    RS.raid.bosses.forEach(function (b) { card.appendChild(buildBossRow(c, b, card)); });
    refreshCharTotal(card, c);
    return card;
  }

  function renderAccounts() {
    var root = $("raidAccounts");
    root.innerHTML = "";
    var any = false;

    RS.raid.accounts.forEach(function (a, i) {
      var list = charsOf(a.id);
      if (!list.length) return;
      any = true;

      var box = el("section", "section");
      box.dataset.racc = a.id;
      box.style.setProperty("--c", RS.COLORS[i % RS.COLORS.length]);

      // 見出しはアカウント名のみ(合計・完了表示は無し)
      var head = el("div", "section-head");
      var an = el("input", "section-name");
      an.type = "text";
      an.value = a.name;
      an.placeholder = "アカウント名";
      an.dataset.raccount = a.id;
      an.addEventListener("input", function () {
        a.name = an.value;
        syncAccountNames(a, an);
        RS.saveRaid();
      });
      head.appendChild(an);
      box.appendChild(head);

      var grid = el("div", "rcards");
      list.forEach(function (c) { grid.appendChild(buildCard(c)); });
      box.appendChild(grid);
      root.appendChild(box);
    });

    if (!any) {
      root.appendChild(el("p", "raid-empty-hint", "キャラクターがまだありません。上部の「追加メニュー」からアカウントとキャラクターを追加できます。"));
    }
  }

  RS.renderRaid = function () {
    renderBossList();
    renderAccountSelect();
    renderSlots();
    renderAccounts();
    refreshAllTotals();
    paintNotifyBtn();
    RS.fitAll();
  };

  /* ================= クリア・初期化 ================= */
  // 回数が1以上のもの → [{ cid, bid, n }]
  function counted() {
    var out = [];
    RS.raid.chars.forEach(function (c) {
      Object.keys(c.counts).forEach(function (bid) {
        if (c.counts[bid] > 0) out.push({ cid: c.id, bid: bid, n: c.counts[bid] });
      });
    });
    return out;
  }

  // 月次のクリア: 全キャラ・全ボスの回数を0に戻す(申込の記録は消さない)
  function doClear() {
    var snap = counted();
    if (!snap.length) return;
    RS.raid.chars.forEach(function (c) { c.counts = {}; });
    RS.saveRaid();
    RS.renderRaid();
    RS.showToast(snap.length + "件のカウントを0に戻しました", function () {
      snap.forEach(function (s) {
        RS.raid.chars.forEach(function (c) {
          var exists = RS.raid.bosses.some(function (b) { return b.id === s.bid; });
          if (c.id === s.cid && exists) c.counts[s.bid] = s.n;
        });
      });
      RS.saveRaid();
      RS.renderRaid();
    }, RS.UNDO_MS);
  }

  RS.requestRaidClear = function () {
    if (!counted().length) {
      RS.showToast("カウントされているものはありません", null, 2500);
      return;
    }
    RS.openConfirm({
      title: "レイドのカウントをすべて0に戻しますか?",
      text: "全キャラ・全ボスの回数を0に戻します。アカウント・キャラ・ボス、今日の申込の記録、週課のデータには影響しません。\n実行後、5秒間だけ「元に戻す」で取り消せます。",
      okLabel: "クリア",
      onOk: doClear
    });
  };

  function resetRaid() {
    RS.hideToast();
    RS.raid = RS.defaultRaid();
    RS.raidBulkAccountId = "";
    notified = {};
    $("raidBulkName").value = "";
    growRaidBulk();
    $("raidAccountName").value = "";
    $("raidBossName").value = "";
    RS.wipeRaid();
    RS.saveRaid();
    RS.renderRaid();
  }

  RS.requestRaidReset = function () {
    RS.openConfirm({
      title: "レイドのデータを初期化しますか?",
      text: "レイドのすべてのデータ(アカウント、キャラクター、回数、今日の申込の記録、追加したボス)を削除し、ボスを「骸骨王」「ドラゴート」「ソメル・ノチェス」「ケルベロス」の初期状態に戻します。週課のデータは消えません。通知のオン・オフの設定は変わりません。この操作は元に戻せません。必要であれば先にエクスポートしてください。",
      okLabel: "初期化",
      onOk: resetRaid
    });
  };

  /* ================= イベント登録 ================= */
  RS.bindRaid = function () {
    $("raidAccountAdd").addEventListener("click", addAccount);
    $("raidBulkAdd").addEventListener("click", bulkAdd);
    $("raidBossAdd").addEventListener("click", addBoss);
    $("raidSlotsClear").addEventListener("click", requestSlotsClear);
    $("raidSlotsListBtn").addEventListener("click", openSlotList);
    $("raidNotifyBtn").addEventListener("click", toggleNotify);
    startNotifyTimer();

    $("raidBulkAccount").addEventListener("change", function () {
      RS.raidBulkAccountId = $("raidBulkAccount").value;
      $("raidBulkAccount").classList.toggle("is-empty", !RS.raidBulkAccountId);
    });

    $("raidAccountName").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); addAccount(); }
    });
    $("raidBossName").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); addBoss(); }
    });
    $("raidBulkName").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        bulkAdd();
      }
    });
    $("raidBulkName").addEventListener("input", growRaidBulk);

    // ボス一覧の空き部分にドロップしたら、末尾へ移動
    var bl = $("raidBossList");
    bl.addEventListener("dragover", function (e) {
      if (!RS.bossDrag) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      RS.clearDrop();
    });
    bl.addEventListener("drop", function (e) {
      if (!RS.bossDrag) return;
      e.preventDefault();
      moveBoss(RS.bossDrag.id, null, false);
      RS.bossDrag = null;
      RS.clearDrop();
      RS.renderRaid();
    });

    $("raidExportBtn").addEventListener("click", RS.exportData);
    $("raidImportBtn").addEventListener("click", function () { $("importFile").click(); });
  };
})();