// エクスポート / インポート(週課とレイドの両方を1つのファイルで扱う)
(function () {
  "use strict";

  var RS = window.RS;
  var $ = RS.$, pad = RS.pad;

  function exportData() {
    var now = new Date();
    var payload = {
      app: "RS_weekly",
      version: 5,
      exportedAt: now.toISOString(),
      data: RS.state,   // 週課
      raid: RS.raid     // レイド(ボス・アカウント・キャラ・回数・申込)
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "RS_weekly_backup_" + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) +
      "-" + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  RS.exportData = exportData;

  function importFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var next;
      var nextRaid = null;
      var legacyRaid = false;
      try {
        var obj = JSON.parse(String(reader.result));
        var d = obj && obj.data ? obj.data : obj;
        if (!d || !Array.isArray(d.sections) || !Array.isArray(d.accounts)) throw new Error("format");
        next = RS.normalize(d);
        if (obj && obj.data && obj.raid) {
          // 新形式(ボスを持つ構造)のレイドのみ読み込む。旧形式(セクション別)は変換しない
          if (Array.isArray(obj.raid.bosses)) nextRaid = RS.normalizeRaid(obj.raid);
          else legacyRaid = true;
        }
      } catch (e) {
        alert("読み込めないファイルです。このツールでエクスポートしたJSONファイルを選択してください。");
        return;
      }
      RS.openConfirm({
        title: "データをインポートしますか?",
        text: "現在の週課のデータはすべて、読み込んだファイルの内容で上書きされます。" +
          (nextRaid
            ? "レイドのデータも、ファイルの内容で上書きされます。"
            : (legacyRaid
              ? "このファイルのレイドのデータは旧形式のため読み込まず、現在のレイドのデータは変更されません。"
              : "このファイルにはレイドのデータが含まれないため、レイドのデータは変更されません。")) +
          "この操作は元に戻せません。必要であれば先にエクスポートしてください。",
        okLabel: "インポート",
        onOk: function () {
          RS.hideToast();
          RS.state = next;
          RS.selected = {};
          RS.bulkAccountId = "";
          RS.suppAccountId = "";
          RS.save();
          RS.render();
          if (nextRaid) {
            RS.raid = nextRaid;
            RS.raidBulkAccountId = "";
            RS.saveRaid();
            RS.renderRaid();
          }
        }
      });
    };
    reader.onerror = function () { alert("ファイルを読み込めませんでした。"); };
    reader.readAsText(file);
  }

  RS.bindBackup = function () {
    $("exportBtn").addEventListener("click", exportData);
    $("importBtn").addEventListener("click", function () { $("importFile").click(); });
    $("importFile").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) importFile(f);
      e.target.value = "";   // 同じファイルを再選択できるようにする
    });
  };
})();