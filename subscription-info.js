/*
 * Surge 订阅流量面板
 * 兼容原模块的 title1/url1/resetDay1 ... title5/url5/resetDay5 参数格式。
 * 对 HTTP 426 (Upgrade Required) 自动尝试多个常见客户端 User-Agent。
 */

const args = parseArgs(typeof $argument === "undefined" ? "" : $argument);

const USER_AGENTS = [
  { "User-Agent": "Quantumult%20X/1.7.0", "Accept": "*/*" },
  { "User-Agent": "Quantumult X/1.7.0", "Accept": "*/*" },
  { "User-Agent": "Surge/5", "Accept": "*/*" },
  { "User-Agent": "clash-verge-rev/2.3.1", "Accept": "application/x-yaml,text/plain,*/*" },
  { "User-Agent": "mihomo/1.19.3", "Accept": "application/x-yaml,text/plain,*/*" }
];

(async () => {
  const subscriptions = [];

  for (let i = 1; i <= 5; i++) {
    const url = clean(args[`url${i}`]);
    if (!isValidSubscriptionUrl(url)) continue;

    subscriptions.push({
      title: clean(args[`title${i}`]) || `订阅 ${i}`,
      url,
      resetDay: parseResetDay(args[`resetDay${i}`])
    });
  }

  // 额外兼容单订阅写法：url=...&title=...&resetDay=...
  if (!subscriptions.length) {
    const singleUrl = clean(args.url);
    if (isValidSubscriptionUrl(singleUrl)) {
      subscriptions.push({
        title: clean(args.title) || "订阅信息",
        url: singleUrl,
        resetDay: parseResetDay(args.resetDay)
      });
    }
  }

  if (!subscriptions.length) {
    return finish({
      title: "订阅信息",
      content: "未检测到有效订阅地址，请检查模块中的 A地址/B地址 等参数",
      icon: "exclamationmark.triangle.fill",
      color: "#FF3B30"
    });
  }

  const results = [];
  for (const sub of subscriptions) {
    results.push(await fetchSubscription(sub));
  }

  const blocks = results.map(formatResult);

  finish({
    title: "订阅流量",
    content: blocks.join("\n\n"),
    icon: "antenna.radiowaves.left.and.right.circle.fill",
    color: "#00E28F"
  });
})().catch((error) => {
  finish({
    title: "订阅信息",
    content: `脚本运行失败：${String(error)}`,
    icon: "exclamationmark.triangle.fill",
    color: "#FF3B30"
  });
});

async function fetchSubscription(sub) {
  let lastStatus = null;
  let lastError = null;

  for (const headers of USER_AGENTS) {
    try {
      const result = await httpGet(sub.url, headers);
      const status = Number(result.response && (result.response.status || result.response.statusCode));
      lastStatus = Number.isFinite(status) ? status : null;

      const responseHeaders = (result.response && result.response.headers) || {};
      const raw = getHeaderIgnoreCase(responseHeaders, "subscription-userinfo");

      if (lastStatus === 200 && raw) {
        const info = parseUserInfo(raw);
        if (info && Number.isFinite(info.total) && info.total > 0) {
          return {
            ...sub,
            ok: true,
            info,
            ua: headers["User-Agent"]
          };
        }
      }

      // 426：服务端明确要求换客户端/版本，继续尝试下一个 UA。
      // 200 但没有 subscription-userinfo：也继续尝试，部分机场只对特定 UA 返回该响应头。
      if (lastStatus === 426 || lastStatus === 200) continue;

      // 其他非 200 状态也继续把剩余 UA 试完，提高兼容性。
    } catch (error) {
      lastError = String(error);
    }
  }

  return {
    ...sub,
    ok: false,
    error: lastStatus
      ? `订阅请求失败，状态码：${lastStatus}`
      : (lastError ? `网络请求失败：${lastError}` : "无法获取订阅流量信息")
  };
}

function httpGet(url, headers) {
  return new Promise((resolve, reject) => {
    $httpClient.get({ url, headers }, (error, response, data) => {
      if (error) return reject(error);
      resolve({ response, data });
    });
  });
}

function formatResult(result) {
  if (!result.ok) {
    return `机场：${result.title}\n${result.error}`;
  }

  const info = result.info;
  const upload = finiteOrZero(info.upload);
  const download = finiteOrZero(info.download);
  const used = upload + download;
  const total = finiteOrZero(info.total);
  const remaining = Math.max(total - used, 0);
  const percent = total > 0 ? (used / total) * 100 : 0;

  const lines = [
    `机场：${result.title}`,
    `已用：${percent.toFixed(1)}%`,
    `流量：${bytesToSize(used)} / ${bytesToSize(total)}`,
    `剩余：${bytesToSize(remaining)}`
  ];

  if (Number.isFinite(info.expire) && info.expire > 0) {
    lines.push(`到期：${formatDate(info.expire)}`);
  }

  if (result.resetDay) {
    lines.push(`重置：${getRemainingDays(result.resetDay)}天`);
  }

  return lines.join("\n");
}

function parseArgs(argument) {
  const raw = String(argument || "").trim();
  if (!raw) return {};

  // 直接传一个 URL 时也能工作。
  if (/^https?:\/\//i.test(raw) && !/^https?:\/\/[^&]+&(title|url|resetDay)\d?=/i.test(raw)) {
    return { url: safeDecode(raw) };
  }

  const out = {};

  // 只在下一个已知模块参数名出现时切分，尽量避免订阅 URL 自身含 & 时被误切。
  const keyRegex = /(?:^|&)(title\d*|url\d*|resetDay\d*)=/gi;
  const matches = [];
  let match;

  while ((match = keyRegex.exec(raw)) !== null) {
    matches.push({
      key: match[1],
      valueStart: keyRegex.lastIndex,
      keyStart: match.index
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    const end = i + 1 < matches.length ? matches[i + 1].keyStart : raw.length;
    let value = raw.slice(current.valueStart, end);
    if (value.endsWith("&")) value = value.slice(0, -1);
    out[current.key] = safeDecode(value);
  }

  // 兜底：普通 key=value 解析。
  if (!Object.keys(out).length) {
    raw.split("&").forEach((part) => {
      const pos = part.indexOf("=");
      if (pos < 1) return;
      const key = part.slice(0, pos).trim();
      const value = part.slice(pos + 1);
      if (key) out[key] = safeDecode(value);
    });
  }

  return out;
}

function parseUserInfo(raw) {
  if (!raw) return null;
  const result = {};

  String(raw).split(";").forEach((item) => {
    const pos = item.indexOf("=");
    if (pos === -1) return;
    const key = item.slice(0, pos).trim().toLowerCase();
    const value = Number(item.slice(pos + 1).trim());
    if (key && Number.isFinite(value)) result[key] = value;
  });

  return Object.keys(result).length ? result : null;
}

function getHeaderIgnoreCase(headers, wanted) {
  const key = Object.keys(headers || {}).find(
    (name) => name.toLowerCase() === wanted.toLowerCase()
  );
  return key ? headers[key] : null;
}

function isValidSubscriptionUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  const placeholders = [
    "机场订阅链接",
    "订阅A地址",
    "订阅B地址",
    "订阅C地址",
    "订阅D地址",
    "订阅E地址"
  ];
  return !placeholders.some((item) => url.includes(item));
}

function parseResetDay(value) {
  const n = Number.parseInt(String(value || "").trim(), 10);
  return n >= 1 && n <= 31 ? n : null;
}

function getRemainingDays(resetDay) {
  const now = new Date();
  let next = new Date(now.getFullYear(), now.getMonth(), resetDay);

  if (next <= now) {
    next = new Date(now.getFullYear(), now.getMonth() + 1, resetDay);
  }

  return Math.max(0, Math.ceil((next - now) / 86400000));
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    return value;
  }
}

function clean(value) {
  return String(value || "").trim();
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
  return `${value.toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
}

function formatDate(timestampSeconds) {
  const timestamp = timestampSeconds > 1e12 ? timestampSeconds : timestampSeconds * 1000;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "未知";

  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function finish({ title, content, icon, color }) {
  $done({
    title,
    content,
    icon,
    "icon-color": color
  });
}
