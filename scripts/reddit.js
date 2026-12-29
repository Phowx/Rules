(function () {
  'use strict';

  var doneCalled = false;
  function finish(value) {
    if (doneCalled) return;
    doneCalled = true;
    $done(value);
  }

  function isWs(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\ufeff';
  }

  // Lightweight JSON AST parser. Numbers are never converted to JS Number,
  // so large integers are preserved by raw-text slicing.
  function parseJsonAst(s) {
    var i = 0;
    var len = s.length;

    function skipWs() {
      while (i < len && isWs(s.charAt(i))) i++;
    }

    function parseString() {
      var start = i;
      if (s.charAt(i) !== '"') throw new Error('string');
      i++;
      while (i < len) {
        var c = s.charAt(i);
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '"') {
          i++;
          var raw = s.slice(start, i);
          return { kind: 'string', start: start, end: i, value: JSON.parse(raw) };
        }
        i++;
      }
      throw new Error('string');
    }

    function parseObject() {
      var start = i;
      i++;
      var members = [];
      var map = Object.create(null);
      skipWs();
      if (s.charAt(i) === '}') {
        i++;
        return { kind: 'object', start: start, end: i, members: members, map: map };
      }
      while (true) {
        skipWs();
        var keyStart = i;
        var keyNode = parseString();
        var key = keyNode.value;
        skipWs();
        if (s.charAt(i) !== ':') throw new Error('colon');
        i++;
        var val = parseValue();
        members.push({ key: key, keyStart: keyStart, keyEnd: keyNode.end, value: val });
        map[key] = val;
        skipWs();
        var c = s.charAt(i);
        if (c === ',') {
          i++;
          continue;
        }
        if (c === '}') {
          i++;
          break;
        }
        throw new Error('object');
      }
      return { kind: 'object', start: start, end: i, members: members, map: map };
    }

    function parseArray() {
      var start = i;
      i++;
      var elements = [];
      skipWs();
      if (s.charAt(i) === ']') {
        i++;
        return { kind: 'array', start: start, end: i, elements: elements };
      }
      while (true) {
        elements.push(parseValue());
        skipWs();
        var c = s.charAt(i);
        if (c === ',') {
          i++;
          continue;
        }
        if (c === ']') {
          i++;
          break;
        }
        throw new Error('array');
      }
      return { kind: 'array', start: start, end: i, elements: elements };
    }

    function parseValue() {
      skipWs();
      var start = i;
      var ch = s.charAt(i);
      if (ch === '{') return parseObject();
      if (ch === '[') return parseArray();
      if (ch === '"') return parseString();
      if (ch === 't' && s.slice(i, i + 4) === 'true') {
        i += 4;
        return { kind: 'boolean', start: start, end: i, value: true };
      }
      if (ch === 'f' && s.slice(i, i + 5) === 'false') {
        i += 5;
        return { kind: 'boolean', start: start, end: i, value: false };
      }
      if (ch === 'n' && s.slice(i, i + 4) === 'null') {
        i += 4;
        return { kind: 'null', start: start, end: i, value: null };
      }
      if (ch === '-' || (ch >= '0' && ch <= '9')) {
        i++;
        while (i < len) {
          var c = s.charAt(i);
          if ((c >= '0' && c <= '9') || c === '.' || c === 'e' || c === 'E' || c === '+' || c === '-') i++;
          else break;
        }
        return { kind: 'number', start: start, end: i };
      }
      throw new Error('value');
    }

    skipWs();
    var root = parseValue();
    skipWs();
    if (i !== len) throw new Error('trailing');
    return root;
  }

  function isObject(node) {
    return !!node && node.kind === 'object';
  }

  function isArray(node) {
    return !!node && node.kind === 'array';
  }

  function member(node, key) {
    if (!isObject(node)) return null;
    var value = node.map[key];
    return value === undefined ? null : value;
  }

  function isString(node, value) {
    return !!node && node.kind === 'string' && node.value === value;
  }

  function isAdPostNode(node) {
    return isObject(node) && isString(member(node, '__typename'), 'AdPost');
  }

  function hasNonEmptyAdPayload(node) {
    var payload = member(node, 'adPayload');
    return isObject(payload) && payload.members.length > 0;
  }

  function hasAdCellMarker(node) {
    var cells = member(node, 'cells');
    if (!isArray(cells)) return false;
    for (var i = 0; i < cells.elements.length; i++) {
      var cell = cells.elements[i];
      if (!isObject(cell)) continue;
      if (isString(member(cell, '__typename'), 'AdMetadataCell')) return true;
      var flag = member(cell, 'isAdPost');
      if (flag && flag.kind === 'boolean' && flag.value === true) return true;
    }
    return false;
  }

  function isStrictAdPostTrue(node) {
    var flag = member(node, 'isAdPost');
    return !!flag && flag.kind === 'boolean' && flag.value === true;
  }

  function shouldDropFeedEdge(edge) {
    if (!isObject(edge)) return false;
    var node = member(edge, 'node');
    if (!isObject(node)) return false;
    if (isAdPostNode(node)) return true;
    if (hasNonEmptyAdPayload(node)) return true;
    if (hasAdCellMarker(node)) return true;
    if (isStrictAdPostTrue(node)) return true;
    return false;
  }

  function shouldDropAdPostElement(el) {
    if (isAdPostNode(el)) return true;
    if (isObject(el) && isAdPostNode(member(el, 'node'))) return true;
    return false;
  }

  function addUniqueArray(list, node) {
    if (!isArray(node)) return;
    for (var i = 0; i < list.length; i++) {
      if (list[i] === node) return;
    }
    list.push(node);
  }

  function addRemoval(targets, arrNode, predicate) {
    if (!isArray(arrNode)) return;
    var removed = [];
    for (var i = 0; i < arrNode.elements.length; i++) {
      if (predicate(arrNode.elements[i])) removed.push(i);
    }
    if (!removed.length) return;

    for (var j = 0; j < targets.length; j++) {
      if (targets[j].node === arrNode) {
        var existing = targets[j].removed;
        for (var k = 0; k < removed.length; k++) {
          if (existing.indexOf(removed[k]) === -1) existing.push(removed[k]);
        }
        existing.sort(function (a, b) { return a - b; });
        return;
      }
    }
    targets.push({ node: arrNode, removed: removed });
  }

  function processPostInfoById(pid, targets) {
    if (!isObject(pid)) return;
    var pdp = member(pid, 'pdpCommentsAds');
    if (isArray(pdp)) {
      addRemoval(targets, pdp, shouldDropAdPostElement);
    } else if (isObject(pdp)) {
      var adPosts = member(pdp, 'adPosts');
      if (isArray(adPosts)) addRemoval(targets, adPosts, shouldDropAdPostElement);
      var pageAds = member(pdp, 'commentsPageAds');
      if (isArray(pageAds)) addRemoval(targets, pageAds, shouldDropAdPostElement);
    }
    var directPageAds = member(pid, 'commentsPageAds');
    if (isArray(directPageAds)) addRemoval(targets, directPageAds, shouldDropAdPostElement);
  }

  function collectTargets(root) {
    var targets = [];
    var edgesArrays = [];

    function addEdges(connection) {
      if (!isObject(connection)) return;
      addUniqueArray(edgesArrays, member(connection, 'edges'));
    }

    var data = member(root, 'data');
    if (isObject(data)) {
      var home = member(data, 'homeV3');
      if (isObject(home)) {
        addEdges(member(home, 'elements'));
        addEdges(member(home, 'fastFirstPost'));
      }
      processPostInfoById(member(data, 'postInfoById'), targets);
    }

    var incremental = member(root, 'incremental');
    if (isArray(incremental)) {
      for (var i = 0; i < incremental.elements.length; i++) {
        var item = incremental.elements[i];
        if (!isObject(item)) continue;
        var idata = member(item, 'data');
        if (!isObject(idata)) continue;
        addEdges(member(idata, 'elements'));
        addEdges(member(idata, 'fastFirstPost'));
        processPostInfoById(member(idata, 'postInfoById'), targets);
      }
    }

    function walk(node) {
      if (!node) return;
      if (node.kind === 'object') {
        if (isString(member(node, '__typename'), 'FeedElementConnection')) {
          addEdges(node);
        }
        for (var m = 0; m < node.members.length; m++) walk(node.members[m].value);
      } else if (node.kind === 'array') {
        for (var e = 0; e < node.elements.length; e++) walk(node.elements[e]);
      }
    }
    walk(root);

    for (var a = 0; a < edgesArrays.length; a++) {
      addRemoval(targets, edgesArrays[a], shouldDropFeedEdge);
    }
    return targets;
  }

  // Compute deletion ranges for array elements while keeping all other raw text.
  function arrayEditRanges(s, arrNode, removed) {
    var els = arrNode.elements;
    var n = els.length;
    if (!n || !removed.length) return [];
    if (removed.length >= n) {
      return [{ start: arrNode.start + 1, end: arrNode.end - 1 }];
    }

    var removedSet = Object.create(null);
    for (var r = 0; r < removed.length; r++) removedSet[removed[r]] = true;

    var ranges = [];
    var i = 0;
    while (i < n) {
      if (!removedSet[i]) {
        i++;
        continue;
      }
      var a = i;
      while (i < n && removedSet[i]) i++;
      var b = i - 1;

      if (a === 0) {
        var nextKept = els[b + 1];
        ranges.push({ start: els[0].start, end: nextKept.start });
      } else if (b === n - 1) {
        var prevKept = els[a - 1];
        var comma = s.indexOf(',', prevKept.end);
        if (comma === -1 || comma > els[a].start) comma = els[a].start;
        ranges.push({ start: comma, end: els[b].end });
      } else {
        var nextKept2 = els[b + 1];
        ranges.push({ start: els[a].start, end: nextKept2.start });
      }
    }
    return ranges;
  }

  function processJsonSegment(text, start, end, outEdits) {
    var a = start;
    var b = end;
    while (a < b && isWs(text.charAt(a))) a++;
    while (b > a && isWs(text.charAt(b - 1))) b--;
    if (a >= b) return true;

    var jsonText = text.slice(a, b);
    var first = jsonText.charAt(0);
    if (first !== '{' && first !== '[') {
      try {
        JSON.parse(jsonText);
      } catch (e) {
        return false;
      }
      return true;
    }

    try {
      JSON.parse(jsonText);
    } catch (e2) {
      return false;
    }

    var ast;
    try {
      ast = parseJsonAst(jsonText);
    } catch (e3) {
      return false;
    }
    if (ast.kind !== 'object') return true;

    var targets = collectTargets(ast);
    for (var t = 0; t < targets.length; t++) {
      var ranges = arrayEditRanges(jsonText, targets[t].node, targets[t].removed);
      for (var r = 0; r < ranges.length; r++) {
        outEdits.push({ start: a + ranges[r].start, end: a + ranges[r].end });
      }
    }
    return true;
  }

  function headerValue(headerBlock, wanted) {
    var lines = headerBlock.split(/\r?\n/);
    var lowerWanted = wanted.toLowerCase();
    var value = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var idx = line.indexOf(':');
      if (idx <= 0) continue;
      var name = line.slice(0, idx).trim().toLowerCase();
      if (name === lowerWanted) value = line.slice(idx + 1).trim();
    }
    return value;
  }

  function parseBoundary(contentType) {
    if (typeof contentType !== 'string') return null;
    var m = contentType.match(/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
    if (!m) return null;
    var b = (m[1] || m[2] || '').trim();
    return b || null;
  }

  function detectFirstBoundary(body) {
    var nl = body.indexOf('\n');
    if (nl === -1) return null;
    var line = body.slice(0, nl);
    if (line.charAt(line.length - 1) === '\r') line = line.slice(0, -1);
    if (line.slice(0, 2) !== '--') return null;
    var b = line.slice(2);
    return b || null;
  }

  function matchDelimiterLine(line, boundary) {
    if (line.length < 2 || line.charAt(0) !== '-' || line.charAt(1) !== '-') return null;
    var rest = line.slice(2).replace(/[ \t]+$/, '');
    var lower = boundary.toLowerCase();
    if (rest.toLowerCase() === lower) return 'part';
    if (rest.slice(-2) === '--' && rest.slice(0, -2).toLowerCase() === lower) return 'close';
    return null;
  }

  function firstLineHeaderLike(text, start, end) {
    var nl = text.indexOf('\n', start);
    var lineEnd = (nl === -1 || nl > end) ? end : nl;
    if (lineEnd > start && text.charAt(lineEnd - 1) === '\r') lineEnd--;
    var line = text.slice(start, lineEnd);
    return /^[^\s:]+:/.test(line);
  }

  function findPartBody(text, start, end) {
    if (!firstLineHeaderLike(text, start, end)) {
      return { bodyStart: start, headerBlock: '' };
    }
    var pos = start;
    while (pos < end) {
      var nl = text.indexOf('\n', pos);
      var lineEnd = (nl === -1 || nl >= end) ? end : nl;
      var contentEnd = lineEnd;
      if (contentEnd > pos && text.charAt(contentEnd - 1) === '\r') contentEnd--;
      var line = text.slice(pos, contentEnd);
      if (line === '') {
        return {
          bodyStart: (nl === -1 || nl >= end) ? end : nl + 1,
          headerBlock: text.slice(start, pos),
        };
      }
      if (nl === -1 || nl >= end) break;
      pos = nl + 1;
    }
    return null;
  }

  function processMultipart(text, boundary, outEdits) {
    var delims = [];
    var pos = 0;
    var len = text.length;
    while (pos <= len) {
      var nl = text.indexOf('\n', pos);
      var lineEnd = nl === -1 ? len : nl;
      var contentEnd = lineEnd;
      if (contentEnd > pos && text.charAt(contentEnd - 1) === '\r') contentEnd--;
      var line = text.slice(pos, contentEnd);
      var kind = matchDelimiterLine(line, boundary);
      if (kind) {
        delims.push({
          lineStart: pos,
          afterLine: nl === -1 ? len : nl + 1,
          kind: kind,
        });
      }
      if (nl === -1) break;
      pos = nl + 1;
    }

    if (delims.length < 2) return true;
    var hasClose = false;
    for (var c = 0; c < delims.length; c++) {
      if (delims[c].kind === 'close') hasClose = true;
    }
    if (!hasClose) return true;

    var idx = 0;
    while (idx < delims.length) {
      if (delims[idx].kind !== 'part') {
        idx++;
        continue;
      }
      var nextIdx = idx + 1;
      if (nextIdx >= delims.length) break;
      var next = delims[nextIdx];
      var partStart = delims[idx].afterLine;
      var partEnd = next.lineStart;
      if (partEnd >= partStart) {
        var info = findPartBody(text, partStart, partEnd);
        if (!info) return false;
        var partCt = info.headerBlock ? headerValue(info.headerBlock, 'content-type') : null;
        if (!partCt || /json/i.test(partCt)) {
          if (!processJsonSegment(text, info.bodyStart, partEnd, outEdits)) return false;
        }
      }
      if (next.kind === 'close') break;
      idx = nextIdx;
    }
    return true;
  }

  function mergeRanges(ranges) {
    if (!ranges.length) return [];
    var sorted = ranges.slice().sort(function (a, b) {
      return a.start - b.start || b.end - a.end;
    });
    var merged = [sorted[0]];
    for (var i = 1; i < sorted.length; i++) {
      var r = sorted[i];
      var last = merged[merged.length - 1];
      if (r.start > last.end) {
        merged.push(r);
      } else if (r.end > last.end) {
        last.end = r.end;
      }
    }
    return merged;
  }

  function applyRanges(text, ranges) {
    var merged = mergeRanges(ranges);
    var out = text;
    for (var i = merged.length - 1; i >= 0; i--) {
      out = out.slice(0, merged[i].start) + out.slice(merged[i].end);
    }
    return out;
  }

  try {
    var response = typeof $response !== 'undefined' && $response ? $response : null;
    if (!response) {
      finish({});
      return;
    }
    var body = response.body;
    if (typeof body !== 'string' || body.length === 0) {
      finish({});
      return;
    }

    var contentType = '';
    var headers = response.headers;
    if (headers && typeof headers === 'object') {
      for (var key in headers) {
        if (Object.prototype.hasOwnProperty.call(headers, key) && key.toLowerCase() === 'content-type') {
          var hv = headers[key];
          if (typeof hv === 'string') contentType = hv;
          else if (hv && typeof hv.length === 'number' && typeof hv[0] === 'string') contentType = hv[0];
          break;
        }
      }
    }

    var isJsonHeader = /json/i.test(contentType);
    var isMultipartHeader = /multipart\//i.test(contentType);
    var boundary = parseBoundary(contentType);
    var multipart = false;

    if (isMultipartHeader) {
      multipart = true;
      if (!boundary) boundary = detectFirstBoundary(body);
    } else if (!isJsonHeader) {
      var firstBoundary = detectFirstBoundary(body);
      if (firstBoundary) {
        multipart = true;
        if (!boundary) boundary = firstBoundary;
      }
    }

    var edits = [];
    if (multipart) {
      if (!boundary) {
        finish({});
        return;
      }
      if (!processMultipart(body, boundary, edits)) {
        finish({});
        return;
      }
    } else {
      if (!processJsonSegment(body, 0, body.length, edits)) {
        finish({});
        return;
      }
    }

    if (!edits.length) {
      finish({});
      return;
    }
    var newBody = applyRanges(body, edits);
    if (newBody === body) {
      finish({});
      return;
    }
    finish({ body: newBody });
  } catch (err) {
    finish({});
  }
})();
