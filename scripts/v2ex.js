/**
 * V2EX daily attendance for Surge.
 *
 * Request mode stores the current Cookie and User-Agent. Cron mode claims the
 * daily reward and only reports success after the mission page confirms it.
 */

const $ = new Env("V2EX");

const VERSION = "2026.11.17";
const COOKIE_KEY = "v2ex_cookie";
const UA_KEY = "v2ex_ua";
const DEBUG_KEY = "v2ex_debug";
const ORIGIN_KEY = "v2ex_origin";
const DEFAULT_ORIGIN = "https://www.v2ex.com";
const UA_FALLBACK = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

(async () => {
  $.log(`[INFO] V2EX script ${VERSION}`);
  if (typeof $request !== "undefined") {
    captureCookie();
    return;
  }
  await attend();
})()
  .catch((error) => {
    $.msg("V2EX", "脚本异常", String(error && error.message ? error.message : error));
  })
  .finally(() => $.done());

function captureCookie() {
  if ($request.method === "OPTIONS") return;

  const originMatch = String($request.url || "").match(/^https:\/\/(www|edge)\.v2ex\.com(?:[/?#]|$)/i);
  if (!originMatch) return;
  const origin = `https://${originMatch[1].toLowerCase()}.v2ex.com`;
  const headers = lowerCaseKeys($request.headers || {});
  const cookie = String(headers.cookie || "").trim();
  if (!cookie) {
    $.log("[INFO] No Cookie in this request; skipped.");
    return;
  }

  const ua = String(headers["user-agent"] || "").trim();
  const oldCookie = $.getdata(COOKIE_KEY) || "";
  const oldOrigin = getOrigin();
  $.setdata(cookie, COOKIE_KEY);
  $.setdata(origin, ORIGIN_KEY);
  if (ua) $.setdata(ua, UA_KEY);

  if (oldCookie === cookie && oldOrigin === origin) {
    $.log("[INFO] Cookie unchanged; refreshed stored request data.");
    return;
  }

  $.msg("V2EX", "Cookie 获取成功", "已保存登录状态，可等待定时签到。");
}

function getOrigin() {
  const origin = $.getdata(ORIGIN_KEY);
  return origin === "https://edge.v2ex.com" ? origin : DEFAULT_ORIGIN;
}

async function attend() {
  const hasDebugArgument = typeof $argument !== "undefined" && String($argument).trim() !== "";
  const debug = hasDebugArgument
    ? readBoolValue($argument, false)
    : readBoolValue($.getdata(DEBUG_KEY), false);
  if (hasDebugArgument) $.setdata(debug ? "true" : "false", DEBUG_KEY);

  const cookie = $.getdata(COOKIE_KEY) || "";
  if (!cookie) {
    $.msg("V2EX", "缺少 Cookie", "请登录后打开个人页或每日任务页触发抓取。");
    return;
  }

  const ua = $.getdata(UA_KEY) || UA_FALLBACK;
  const origin = getOrigin();
  const missionUrl = `${origin}/mission/daily`;
  let attemptedRedeem = false;
  let lastFailure = "unconfirmed";
  let sawBlocked = false;
  let sawNetworkError = false;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    $.log(`[INFO] Attendance attempt ${attempt + 1}/3`);
    const missionResult = await request(missionUrl, makeHeaders(cookie, ua, missionUrl));
    debugResponse("mission", missionResult, debug);
    if (isBlocked(missionResult)) {
      lastFailure = "blocked";
      sawBlocked = true;
      continue;
    }
    if (missionResult.error) {
      lastFailure = "network";
      sawNetworkError = true;
      continue;
    }
    const mission = parseMissionPage(missionResult.body, missionResult.status, origin);
    if (mission.state === "invalid") {
      $.msg("V2EX", "Cookie 失效", "请重新登录并打开个人页或每日任务页抓取 Cookie。");
      return;
    }
    if (mission.state === "claimed") {
      const balance = await fetchBalanceDetail(cookie, ua, debug, origin);
      $.msg("V2EX", attemptedRedeem ? "签到成功" : "今日已签到", formatDetail(mission.days, balance));
      return;
    }
    if (mission.state !== "ready") {
      lastFailure = "unconfirmed";
      continue;
    }

    attemptedRedeem = true;
    const redeemResult = await request(mission.redeemUrl, makeHeaders(cookie, ua, missionUrl));
    debugResponse("redeem", redeemResult, debug);
    if (isBlocked(redeemResult)) {
      lastFailure = "blocked";
      sawBlocked = true;
    } else if (redeemResult.error) {
      lastFailure = "network";
      sawNetworkError = true;
    }
    const confirmResult = await request(missionUrl, makeHeaders(cookie, ua, missionUrl));
    debugResponse("confirm", confirmResult, debug);
    if (isBlocked(confirmResult)) {
      lastFailure = "blocked";
      sawBlocked = true;
      continue;
    }
    if (confirmResult.error) {
      lastFailure = "network";
      sawNetworkError = true;
      continue;
    }
    const confirmed = parseMissionPage(confirmResult.body, confirmResult.status, origin);
    if (confirmed.state === "invalid") {
      $.msg("V2EX", "Cookie 失效", "请重新登录并打开个人页或每日任务页抓取 Cookie。");
      return;
    }
    if (confirmed.state !== "claimed") {
      lastFailure = "unconfirmed";
      continue;
    }

    const balance = await fetchBalanceDetail(cookie, ua, debug, origin);
    $.msg("V2EX", "签到成功", formatDetail(confirmed.days, balance));
    return;
  }

  if (sawBlocked || lastFailure === "blocked") {
    $.msg("V2EX", "访问受限", "连续三次收到访问限制或挑战页面，请稍后重试。");
  } else if (sawNetworkError || lastFailure === "network") {
    $.msg("V2EX", "请求失败", "连续三次请求失败，请检查网络连接后重试。");
  } else {
    $.msg("V2EX", "签到未确认", "三次尝试后，每日任务页仍未确认奖励已领取。");
  }
}

function parseMissionPage(html, status, origin) {
  const source = String(html || "");
  const daysMatch = source.match(/已连续登录\s*(\d+)\s*天/);
  const days = daysMatch ? daysMatch[1] : "";
  if (Number(status) === 401 || /你要查看的页面需要先登录|需要先登录|请先登录/.test(source)) {
    return { state: "invalid", days: "" };
  }
  if (source.includes("每日登录奖励已领取")) return { state: "claimed", days };
  const redeemMatch = source.match(/(?:https:\/\/(?:www|edge)\.v2ex\.com)?(\/mission\/daily\/redeem\?once=(\d+))/i);
  if (redeemMatch) {
    return {
      state: "ready",
      days,
      once: redeemMatch[2],
      redeemUrl: `${origin}${redeemMatch[1]}`,
    };
  }
  return { state: "unknown", days };
}

function isBlocked(result) {
  const status = Number(result && result.status || 0);
  const body = String(result && result.body || "");
  return status === 403
    || status === 429
    || status === 503
    || /Just a moment|cf-chl-|challenge-platform|访问过于频繁|请求过于频繁/i.test(body);
}

async function fetchBalanceDetail(cookie, ua, debug, origin) {
  const result = await request(`${origin}/balance`, makeHeaders(cookie, ua, `${origin}/mission/daily`));
  debugResponse("balance", result, debug);
  if (result.error || (result.status && (result.status < 200 || result.status >= 400))) return {};
  return parseBalancePage(result.body, localDateKey());
}

function parseBalancePage(html, dateKey) {
  const source = String(html || "");
  const detail = {};
  const balanceMatch = source.match(/balance_area bigger[^>]*>([\s\S]*?)<\/div>/i);
  if (balanceMatch) {
    const parts = [];
    const coinPattern = /(\d+)\s*<img[^>]+alt=["']([GSB])["']/gi;
    let coin;
    while ((coin = coinPattern.exec(balanceMatch[1])) !== null) {
      if (coin[2].toUpperCase() === "G") parts.push(`${coin[1]} 金币`);
      if (coin[2].toUpperCase() === "S") parts.push(`${coin[1]} 银币`);
      if (coin[2].toUpperCase() === "B") parts.push(`${coin[1]} 铜币`);
    }
    if (parts.length) detail.balance = parts.join(", ");
  }

  const rewardPattern = new RegExp(`${dateKey}\\s*的每日登录奖励\\s*([+-]?\\d+(?:\\.\\d+)?)\\s*铜币`);
  const rewardMatch = source.match(rewardPattern);
  if (rewardMatch) detail.reward = rewardMatch[1].replace(/\.0+$/, "");
  return detail;
}

function formatDetail(days, balance) {
  const parts = [];
  if (days) parts.push(`连续 ${days} 天`);
  if (balance && balance.reward) parts.push(`奖励 ${balance.reward} 铜币`);
  if (balance && balance.balance) parts.push(`余额 ${balance.balance}`);
  return parts.join(" | ") || "站点已确认今日奖励已领取。";
}

function localDateKey(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function debugResponse(label, result, enabled) {
  if (!enabled) return;
  const body = String(result && result.body || "");
  $.log(`[DEBUG] ${label} status=${result && result.status || "unknown"} bytes=${body.length}`);
  if (body) $.log(`[DEBUG] ${label} body=${redactSensitive(body).slice(0, 800)}`);
}

function redactSensitive(value) {
  return String(value || "")
    .replace(/(\bA2=)[^;\s"'<>]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:amp;)?once=)\d+/gi, "$1[REDACTED]")
    .replace(/(\bonce\s*=\s*["']?)\d+/gi, "$1[REDACTED]");
}

function readBoolValue(value, fallback) {
  if (value == null || value === "") return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function makeHeaders(cookie, ua, referer) {
  return {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh-Hans;q=0.9,en;q=0.8",
    "Cache-Control": "no-cache",
    "Pragma": "no-cache",
    "Cookie": cookie,
    "Referer": referer,
    "User-Agent": ua,
  };
}

function request(url, headers) {
  return new Promise((resolve) => {
    $.get({ url, headers }, (error, response, body) => {
      resolve({
        error: error ? String(error) : "",
        status: response && (response.status || response.statusCode),
        headers: response && response.headers,
        body: body == null ? "" : String(body),
      });
    });
  });
}

function lowerCaseKeys(object) {
  return Object.keys(object || {}).reduce((result, key) => {
    result[key.toLowerCase()] = object[key];
    return result;
  }, {});
}

function Env(name) {
  this.name = name;
  this.log = (...args) => console.log(args.join("\n"));
  this.msg = (title = this.name, subtitle = "", body = "") => {
    if (typeof $notification !== "undefined") $notification.post(title, subtitle, body);
    console.log(["", `==== ${title} ====`, subtitle, body].filter(Boolean).join("\n"));
  };
  this.getdata = (key) => typeof $persistentStore !== "undefined" ? $persistentStore.read(key) : null;
  this.setdata = (value, key) => typeof $persistentStore !== "undefined" && $persistentStore.write(value, key);
  this.get = (options, callback) => {
    if (typeof $httpClient === "undefined") {
      callback("Unsupported runtime", null, null);
      return;
    }
    $httpClient.get(options, callback);
  };
  this.done = (value = {}) => {
    if (typeof $done !== "undefined") $done(value);
  };
}
