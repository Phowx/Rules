// UmetripAds - 航旅纵横开屏与首页轮播广告过滤（无损 protobuf 字节编辑）
(function () {
  'use strict';

  var doneCalled = false;
  function finish(value) {
    if (doneCalled) return;
    doneCalled = true;
    $done(value);
  }

  var KAI_PING = utf8Bytes('开屏页');
  var SKIP_AD = utf8Bytes('跳过广告');
  var HOME_LATEST_AD = utf8Bytes('首页最新广告位');
  var RPID_SPLASH = '1000019';
  var RPID_HOME = '1000002';
  var TARGET_PATH = '/gateway/api/umetrip/native';

  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        var next = str.charCodeAt(++i);
        var cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      } else {
        out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  function equalsBytes(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function containsBytes(haystack, needle) {
    if (!needle.length) return true;
    var limit = haystack.length - needle.length;
    outer: for (var i = 0; i <= limit; i++) {
      for (var j = 0; j < needle.length; j++) {
        if (haystack[i + j] !== needle[j]) continue outer;
      }
      return true;
    }
    return false;
  }

  function readVarint(bytes, pos, end) {
    var value = 0;
    var multiplier = 1;
    var start = pos;
    for (var i = 0; i < 10; i++) {
      if (pos >= end) throw new Error('truncated varint');
      var b = bytes[pos++];
      value += (b & 0x7f) * multiplier;
      if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) {
        throw new Error('varint overflow');
      }
      if ((b & 0x80) === 0) {
        return { value: value, next: pos, start: start };
      }
      multiplier *= 128;
    }
    throw new Error('varint too long');
  }

  function encodeVarint(value) {
    var out = [];
    var v = value;
    while (v > 127) {
      out.push((v % 128) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v & 0x7f);
    return new Uint8Array(out);
  }

  function concatParts(parts) {
    var total = 0;
    for (var i = 0; i < parts.length; i++) total += parts[i].length;
    var out = new Uint8Array(total);
    var offset = 0;
    for (var j = 0; j < parts.length; j++) {
      out.set(parts[j], offset);
      offset += parts[j].length;
    }
    return out;
  }

  // Parse one protobuf message into raw-preserving field entries.
  function parseMessage(bytes) {
    var entries = [];
    var pos = 0;
    var end = bytes.length;
    while (pos < end) {
      var start = pos;
      var tag = readVarint(bytes, pos, end);
      pos = tag.next;
      var wire = tag.value % 8;
      var field = Math.floor(tag.value / 8);
      if (field <= 0) throw new Error('invalid field');
      var tagEnd = pos;
      var valueStart = pos;
      var valueEnd;
      var varintValue = null;
      if (wire === 0) {
        var val = readVarint(bytes, pos, end);
        pos = val.next;
        varintValue = val.value;
        valueEnd = pos;
      } else if (wire === 1) {
        if (pos + 8 > end) throw new Error('truncated fixed64');
        pos += 8;
        valueEnd = pos;
      } else if (wire === 2) {
        var len = readVarint(bytes, pos, end);
        pos = len.next;
        if (len.value > end - pos) throw new Error('length out of range');
        valueStart = pos;
        pos += len.value;
        valueEnd = pos;
      } else if (wire === 5) {
        if (pos + 4 > end) throw new Error('truncated fixed32');
        pos += 4;
        valueEnd = pos;
      } else {
        throw new Error('unsupported wire type');
      }
      entries.push({
        field: field,
        wire: wire,
        start: start,
        tagEnd: tagEnd,
        valueStart: valueStart,
        valueEnd: valueEnd,
        end: pos,
        varint: varintValue
      });
    }
    return entries;
  }

  function sliceBytes(bytes, start, end) {
    return bytes.subarray ? bytes.subarray(start, end) : bytes.slice(start, end);
  }

  function isSplashBlock(block) {
    var entries = parseMessage(block);
    var hasSplashPage = false;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.field === 4 && e.wire === 2) {
        var value = sliceBytes(block, e.valueStart, e.valueEnd);
        if (equalsBytes(value, KAI_PING)) hasSplashPage = true;
      }
    }
    return hasSplashPage && containsBytes(block, SKIP_AD);
  }

  function isHomeAdBlock(block) {
    var entries = parseMessage(block);
    var hasAdId = false;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.field === 3 && e.wire === 0 && e.varint === 1009) {
        hasAdId = true;
        break;
      }
    }
    return hasAdId && containsBytes(block, HOME_LATEST_AD);
  }

  // Recursively visit path fields; delete matching final field entries and
  // rebuild only affected parent messages (preserving all other raw bytes).
  function processMessage(bytes, path, depth, predicate) {
    var entries = parseMessage(bytes);
    var wanted = path[depth];
    var isLeaf = depth === path.length - 1;
    var parts = [];
    var changed = false;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.field !== wanted) {
        parts.push(sliceBytes(bytes, e.start, e.end));
        continue;
      }
      if (isLeaf) {
        if (e.wire === 2) {
          var block = sliceBytes(bytes, e.valueStart, e.valueEnd);
          if (predicate(block)) {
            changed = true;
            continue;
          }
        }
        parts.push(sliceBytes(bytes, e.start, e.end));
        continue;
      }
      if (e.wire !== 2) {
        parts.push(sliceBytes(bytes, e.start, e.end));
        continue;
      }
      var child = sliceBytes(bytes, e.valueStart, e.valueEnd);
      var result = processMessage(child, path, depth + 1, predicate);
      if (result.changed) {
        changed = true;
        parts.push(sliceBytes(bytes, e.start, e.tagEnd));
        parts.push(encodeVarint(result.bytes.length));
        parts.push(result.bytes);
      } else {
        parts.push(sliceBytes(bytes, e.start, e.end));
      }
    }
    return {
      changed: changed,
      bytes: changed ? concatParts(parts) : bytes
    };
  }

  function getHeader(headers, name) {
    if (!headers) return '';
    var lower = name.toLowerCase();
    for (var key in headers) {
      if (!Object.prototype.hasOwnProperty.call(headers, key)) continue;
      if (String(key).toLowerCase() === lower) {
        var value = headers[key];
        if (Array.isArray(value)) value = value.join(',');
        return String(value == null ? '' : value);
      }
    }
    return '';
  }

  function asUint8Array(body) {
    if (body instanceof Uint8Array) return body;
    if (typeof ArrayBuffer !== 'undefined') {
      if (body instanceof ArrayBuffer) return new Uint8Array(body);
      if (ArrayBuffer.isView && ArrayBuffer.isView(body)) {
        return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      }
    }
    return null;
  }

  try {
    var request = typeof $request !== 'undefined' && $request ? $request : {};
    var response = typeof $response !== 'undefined' && $response ? $response : {};
    var url = String(request.url || '');
    var match = /^https:\/\/([^\/?#:]+)(?::(\d+))?(\/[^?#]*)?/i.exec(url);
    if (!match) {
      finish({});
      return;
    }
    var host = match[1].toLowerCase();
    var pathName = match[3] || '/';
    if (pathName !== TARGET_PATH) {
      finish({});
      return;
    }

    var serialize = getHeader(request.headers, 'content-serialize').trim().toLowerCase();
    if (serialize !== 'pb') {
      finish({});
      return;
    }
    var rpid = getHeader(request.headers, 'rpid').trim();
    var body = asUint8Array(response.body);
    if (!body) {
      finish({});
      return;
    }

    var targetPath = null;
    var predicate = null;
    if (host === 'sns.umetrip.com' && rpid === RPID_SPLASH) {
      targetPath = [7, 1, 3];
      predicate = isSplashBlock;
    } else if (host === 'umehome.umetrip.com' && rpid === RPID_HOME) {
      targetPath = [7, 1, 2, 5];
      predicate = isHomeAdBlock;
    } else {
      finish({});
      return;
    }

    var result = processMessage(body, targetPath, 0, predicate);
    if (!result.changed) {
      finish({});
      return;
    }
    finish({ body: result.bytes });
  } catch (err) {
    // Malformed or unexpected payloads are passed through untouched.
    finish({});
  }
})();
