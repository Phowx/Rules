// AMapHome20 - 无日志，精确路径，仅移除首页推荐卡片 SSE 事件，保留常去地点及其余帧原文
(function () {
  var PATH = "/v1/ai_rec/home_qs";

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  function isPmtContainerCard(obj) {
    if (!isObj(obj)) return false;
    var comp = obj.component;
    if (!isObj(comp) || comp.type !== "container") return false;
    var cd = comp.data;
    return isObj(cd) && cd.type === "pmt";
  }

  function isFrequentText(s) {
    if (typeof s !== "string") return false;
    return s.indexOf("frequent_location_card_") !== -1 ||
      s === "frequentLocations" ||
      s === "frequent_places" ||
      s === "FrequentPlaceCard" ||
      s.indexOf("常去地点") !== -1;
  }

  // 保留常去地点帧：extra_info.cardName 精确匹配，或对象内出现常去地点标识/特征
  function isFrequentLocation(obj) {
    var comp = obj.component;
    var extra = comp && comp.extra_info;
    if (isObj(extra) && extra.cardName === "frequentLocations") return true;
    var stack = [obj];
    var visited = 0;
    while (stack.length) {
      var cur = stack.pop();
      if (++visited > 100000) return false;
      if (typeof cur === "string") {
        if (isFrequentText(cur)) return true;
        continue;
      }
      if (!cur || typeof cur !== "object") continue;
      if (Array.isArray(cur)) {
        for (var i = 0; i < cur.length; i++) stack.push(cur[i]);
        continue;
      }
      var keys = Object.keys(cur);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        if (isFrequentText(key)) return true;
        stack.push(cur[key]);
      }
    }
    return false;
  }

  function isTarget(obj) {
    return isPmtContainerCard(obj) && !isFrequentLocation(obj);
  }

  function pathOf(url) {
    var m = /^https:\/\/ai\.amap\.com(\/[^?#]*)(\?[^#]*)?$/.exec(url || "");
    return m ? m[1] : null;
  }

  // 返回完整新响应体；任何格式/JSON 异常或无有效删除均返回 null 以整篇透传
  function filterSse(body) {
    var n = body.length;
    var pos = 0;
    var tokens = [];
    var frames = [];
    var removed = 0;
    while (pos < n) {
      var lines = [];
      var raw = "";
      var terminated = false;
      while (pos < n) {
        var nl = body.indexOf("\n", pos);
        if (nl < 0) return null;
        var lineEnd = nl;
        if (lineEnd > pos && body.charCodeAt(lineEnd - 1) === 13) lineEnd--;
        var text = body.slice(pos, lineEnd);
        var lineRaw = body.slice(pos, nl + 1);
        pos = nl + 1;
        if (text === "") {
          terminated = true;
          raw += lineRaw;
          break;
        }
        lines.push(text);
        raw += lineRaw;
      }
      if (!terminated) return null;
      if (lines.length === 0) {
        tokens.push({ blank: true, raw: raw });
        continue;
      }
      if (lines.length !== 2) return null;
      if (lines[0].slice(0, 6) !== "event:") return null;
      if (lines[1].slice(0, 5) !== "data:") return null;
      var eventName = lines[0].slice(6);
      if (eventName.charAt(0) === " ") eventName = eventName.slice(1);
      var payload = lines[1].slice(5);
      if (payload.charAt(0) === " ") payload = payload.slice(1);
      if (!payload) return null;
      var obj;
      try {
        obj = JSON.parse(payload);
      } catch (e) {
        return null;
      }
      var hit = eventName === "data" && isTarget(obj);
      var frame = { raw: raw, hit: hit, event: eventName };
      tokens.push(frame);
      frames.push(frame);
      if (hit) removed++;
    }
    if (frames.length === 0 || removed === 0) return null;
    if (frames[frames.length - 1].event !== "COMPLETE") return null;
    var out = "";
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i].blank || !tokens[i].hit) out += tokens[i].raw;
    }
    if (/^\s*$/.test(out)) return null;
    return out;
  }

  try {
    var url = $request && $request.url;
    if (pathOf(url) !== PATH) { $done({}); return; }
    var res = $response;
    if (!res || typeof res.body !== "string" || !res.body) { $done({}); return; }
    var status = typeof res.status === "number" ? res.status : res.statusCode;
    if (status !== 200) { $done({}); return; }
    var filtered = filterSse(res.body);
    if (filtered === null) { $done({}); return; }
    $done({ body: filtered });
  } catch (e) {
    $done({});
  }
})();
