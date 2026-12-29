// AMapMine20 - 无日志、无损大整数、严格域名/路径校验；仅处理“我的”页 profile
(function () {
  var PATH = "/ws/shield/dsp/profile/index/nodefaasv3";
  var REMOVE_CARD_TYPES = {
    MineNewBEntranceCardV4: 1,
    CommonActivityCard: 1,
    PopularActivitiesCardV4: 1,
    PopularActivitiesCardV5: 1,
    ContentCenterFeedCard: 1,
    MineCarOwnerCardV2: 1
  };

  // 无损 JSON 解析：数字与字符串保留原始 token，输出时原样写回，避免大整数精度丢失
  function parseLossless(text) {
    JSON.parse(text);
    var i = 0, n = text.length;
    function ws() {
      while (i < n) {
        var c = text.charCodeAt(i);
        if (c === 32 || c === 9 || c === 10 || c === 13) i++; else break;
      }
    }
    function err() { throw new Error("invalid json"); }
    function parseString() {
      if (text.charCodeAt(i) !== 34) err();
      var s = i++;
      while (i < n) {
        var c = text.charCodeAt(i);
        if (c === 92) { i += 2; continue; }
        if (c === 34) {
          i++;
          var raw = text.slice(s, i);
          return { t: "str", raw: raw, v: JSON.parse(raw) };
        }
        i++;
      }
      err();
    }
    function parseValue() {
      ws();
      if (i >= n) err();
      var c = text[i];
      if (c === "{") return parseObject();
      if (c === "[") return parseArray();
      if (c === '"') return parseString();
      var start = i;
      if (c === "-" || (c >= "0" && c <= "9")) {
        if (text[i] === "-") i++;
        while (i < n && text[i] >= "0" && text[i] <= "9") i++;
        if (text[i] === ".") { i++; while (i < n && text[i] >= "0" && text[i] <= "9") i++; }
        if (text[i] === "e" || text[i] === "E") {
          i++;
          if (text[i] === "+" || text[i] === "-") i++;
          while (i < n && text[i] >= "0" && text[i] <= "9") i++;
        }
        return { t: "num", raw: text.slice(start, i) };
      }
      if (text.slice(i, i + 4) === "true") { i += 4; return { t: "lit", raw: "true" }; }
      if (text.slice(i, i + 5) === "false") { i += 5; return { t: "lit", raw: "false" }; }
      if (text.slice(i, i + 4) === "null") { i += 4; return { t: "lit", raw: "null" }; }
      err();
    }
    function parseObject() {
      i++;
      var props = [];
      ws();
      if (text[i] === "}") { i++; return { t: "obj", props: props }; }
      while (true) {
        ws();
        var keyNode = parseString();
        ws();
        if (text[i] !== ":") err();
        i++;
        var val = parseValue();
        props.push({ key: keyNode.v, raw: keyNode.raw, v: val });
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "}") { i++; return { t: "obj", props: props }; }
        err();
      }
    }
    function parseArray() {
      i++;
      var items = [];
      ws();
      if (text[i] === "]") { i++; return { t: "arr", items: items }; }
      while (true) {
        items.push(parseValue());
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "]") { i++; return { t: "arr", items: items }; }
        err();
      }
    }
    var root = parseValue();
    ws();
    if (i !== n) err();
    return root;
  }

  function stringify(node) {
    if (node.t === "obj") {
      var parts = [];
      for (var a = 0; a < node.props.length; a++) {
        var p = node.props[a];
        parts.push(p.raw + ":" + stringify(p.v));
      }
      return "{" + parts.join(",") + "}";
    }
    if (node.t === "arr") {
      var arr = [];
      for (var b = 0; b < node.items.length; b++) arr.push(stringify(node.items[b]));
      return "[" + arr.join(",") + "]";
    }
    return node.raw;
  }

  function getProp(obj, key) {
    if (!obj || obj.t !== "obj") return null;
    for (var k = 0; k < obj.props.length; k++) {
      if (obj.props[k].key === key) return obj.props[k];
    }
    return null;
  }
  function getVal(obj, key) {
    var p = getProp(obj, key);
    return p ? p.v : null;
  }
  function isStr(node, val) {
    return !!node && node.t === "str" && (val === undefined || node.v === val);
  }

  function cleanProfile(root) {
    var data = getVal(root, "data");
    var list = getVal(data, "cardList");
    if (!list || list.t !== "arr") return false;
    var changed = false;
    var kept = [];
    for (var i = 0; i < list.items.length; i++) {
      var card = list.items[i];
      if (!card || card.t !== "obj") { kept.push(card); continue; }
      var dt = getVal(card, "dataType");
      if (isStr(dt) && REMOVE_CARD_TYPES[dt.v] === 1) { changed = true; continue; }
      kept.push(card);
    }
    if (kept.length !== list.items.length) list.items = kept;
    return changed;
  }

  function pathOf(url) {
    var m = /^https:\/\/m5\.amap\.com(\/[^?#]*)(\?[^#]*)?$/.exec(url || "");
    if (!m) return null;
    return m[1];
  }

  try {
    var url = $request && $request.url;
    if (pathOf(url) !== PATH || !$response || typeof $response.body !== "string" || !$response.body) {
      $done({});
      return;
    }
    var root;
    try {
      root = parseLossless($response.body);
    } catch (e) {
      $done({});
      return;
    }
    if (!root || root.t !== "obj") { $done({}); return; }
    if (!cleanProfile(root)) { $done({}); return; }
    $done({ body: stringify(root) });
  } catch (e) {
    $done({});
  }
})();
