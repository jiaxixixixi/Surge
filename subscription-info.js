/*
 * Surge subscription info panel
 * Based on the common subscription-userinfo header format.
 *
 * Improvements for providers that return HTTP 426 (Upgrade Required):
 *   1. Try a modern Quantumult X User-Agent first.
 *   2. On 426, automatically retry with Surge and Clash.Meta User-Agents.
 *   3. If a 200 response does not expose subscription-userinfo, try the next UA.
 *
 * Supported $argument formats:
 *   https%3A%2F%2Fexample.com%2Fsub%3Ftoken%3Dxxx
 *   url=https%3A%2F%2Fexample.com%2Fsub%3Ftoken%3Dxxx&title=No.626
 */

const args = parseArgs(typeof $argument === "undefined" ? "" : $argument);
const title = args.title || "订阅信息";
const icon = args.icon || "chart.pie.fill";
const color = args.color || "#007AFF";

const USER_AGENTS = [
  "Quantumult%20X/1.7.0",
  "Surge/5",
  "clash.meta"
];

if (!args.url) {
  finishError("未提供订阅地址");
} else {
  fetchWithFallback(args.url, 0);
}

function fetchWithFallback(url, index) {
  if (index >= USER_AGENTS.length) {
    return finishError("订阅请求失败：已尝试所有兼容 User-Agent");
  }

  const ua = USER_AGENTS[index];
  const request = {
    url,
    headers: {
      "User-Agent": ua,
      "Accept": "*/*"
    }
  };

  $httpClient.get(request, (error, response) => {
    if (error) {
      console.log(`[subscription-info] ${ua} 请求错误: ${error}`);
      return finishError(`网络请求失败：${error}`);
    }

    const status = Number(response && (response.status || response.statusCode));
    const headers = (response && response.headers) || {};
    const userInfo = getHeaderIgnoreCase(headers, "subscription-userinfo");

    if (status === 200 && userInfo) {
      console.log(`[subscription-info] 请求成功，User-Agent: ${ua}`);
      return render(userInfo);
    }

    // 426 = Upgrade Required. Try a newer/different supported client UA.
    // Also retry a 200 response without subscription-userinfo, because some
    // providers expose the header only for specific subscription formats.
    if ((status === 426 || status === 200) && index + 1 < USER_AGENTS.length) {
      console.log(
        `[subscription-info] ${ua} 返回 ${status || "未知状态"}` +
        `${status === 200 ? "，但无 subscription-userinfo" : ""}，尝试下一个 UA`
      );
      return fetchWithFallback(url, index + 1);
    }

    if (status !== 200) {
      return finishError(`订阅请求失败，状态码：${status || "未知"}`);
    }

    return finishError("订阅响应中没有 subscription-userinfo 流量信息");
  });
}

function render(raw) {
  const info = parseUserInfo(raw);
  if (!info || !Number.isFinite(info.total)) {
    return finishError("无法解析 subscription-userinfo");
  }

  const upload = finiteOrZero(info.upload);
  const download = finiteOrZero(info.download);
  const used = upload + download;
  const total = info.total;
  const remaining = Math.max(total - used, 0);
  const percent = total > 0 ? ((used / total) * 100).toFixed(1) : "0.0";

  const content = [
    `已用：${bytesToSize(used)} / ${bytesToSize(total)} (${percent}%)`,
    `剩余：${bytesToSize(remaining)}`
  ];

  if (Number.isFinite(info.expire) && info.expire > 0) {
    content.push(`到期：${formatDate(info.expire)}`);
  }

  $done({
    title,
    content: content.join("\n"),
    icon,
    "icon-color": color
  });
}

function parseUserInfo(raw) {
  const result = {};
  String(raw)
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean)
    .forEach((item) => {
      const pos = item.indexOf("=");
      if (pos === -1) return;
      const key = item.slice(0, pos).trim().toLowerCase();
      const value = Number(item.slice(pos + 1).trim());
      if (Number.isFinite(value)) result[key] = value;
    });
  return result;
}

function getHeaderIgnoreCase(headers, wanted) {
  const key = Object.keys(headers).find(
    (name) => name.toLowerCase() === wanted.toLowerCase()
  );
  return key ? headers[key] : null;
}

function parseArgs(argument) {
  const raw = String(argument || "").trim();
  if (!raw) return {};

  // Direct URL or URL-encoded direct URL.
  if (/^https?:\/\//i.test(raw)) return { url: raw };
  if (/^https?%3a%2f%2f/i.test(raw)) return { url: safeDecode(raw) };

  const out = {};
  raw.split("&").forEach((part) => {
    const pos = part.indexOf("=");
    if (pos === -1) return;
    const key = part.slice(0, pos).trim();
    const value = part.slice(pos + 1);
    if (key) out[key] = safeDecode(value);
  });
  return out;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    return value;
  }
}

function finiteOrZero(value) {
  return Number.isFinite(value) ? value : 0;
}

function bytesToSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / Math.pow(1024, index);
  return `${value.toFixed(index >= 3 ? 2 : 1)} ${units[index]}`;
}

function formatDate(timestampSeconds) {
  const date = new Date(timestampSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "未知";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function finishError(message) {
  console.log(`[subscription-info] ${message}`);
  $done({
    title,
    content: message,
    icon: "exclamationmark.triangle.fill",
    "icon-color": "#FF3B30"
  });
}
