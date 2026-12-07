"use strict";


class SyncError extends Error {}

function decodeSubscription(body) {
    const text = body.trim();
    if (/^\w+:\/\//.test(text)) return text;

    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const encoded = text.replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new SyncError("订阅响应不是节点链接列表。");

    let bytes = "";
    let bits = 0;
    let buffer = 0;
    for (const char of encoded.replace(/=+$/, "")) {
        buffer = (buffer << 6) | alphabet.indexOf(char);
        bits += 6;
        if (bits < 8) continue;
        bits -= 8;
        bytes += "%" + ((buffer >>> bits) & 255).toString(16).padStart(2, "0");
        buffer &= (1 << bits) - 1;
    }
    if (bits === 6 || buffer !== 0) throw new SyncError("订阅的 Base64 编码不完整。");
    return decodeURIComponent(bytes);
}

function decodeQuery(query = "") {
    const params = Object.create(null);
    for (const field of query.split("&")) {
        const separator = field.indexOf("=");
        if (separator < 0) continue;
        const key = decodeURIComponent(field.slice(0, separator));
        const value = decodeURIComponent(field.slice(separator + 1));
        if (Object.prototype.hasOwnProperty.call(params, key) && params[key] !== value) {
            throw new SyncError("VLESS 链接包含冲突的参数。");
        }
        params[key] = value;
    }
    return params;
}

function configValue(value) {
    if (/[\x00-\x1f\x7f"\\]/.test(value)) throw new SyncError("VLESS 链接包含无法写入配置的参数。");
    return `"${value}"`;
}

function surgeFingerprint(source) {
    const name = source.toLowerCase().replace(/^hello/, "").split("_")[0];
    if (["none", "auto", "apple-26", "chromium-155"].includes(name)) return name;
    if (["chrome", "edge", "android", "360", "qq"].includes(name)) return "chromium-155";
    if (["ios", "safari"].includes(name)) return "apple-26";
    if (["firefox", "golang", "random", "randomized"].includes(name)) return "auto";
    throw new SyncError("订阅出现了无法映射到 Surge 的 VLESS TLS 指纹。");
}

function parseNode(link) {
    const match = /^vless:\/\/([a-f0-9-]+)@(\[[a-f0-9:]+\]|[a-z0-9.-]+):(\d+)(?:\?([^#]*))?(?:#(.*))?$/i.exec(link);
    if (!match) throw new SyncError("发现格式异常的 VLESS 链接。");
    const [, uuid, host, portText, query, label] = match;
    const port = Number(portText);
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uuid) || port < 1 || port > 65535) {
        throw new SyncError("VLESS 链接的 UUID 或端口无效。");
    }

    const params = decodeQuery(query);
    const network = params.type || "tcp";
    const security = params.security || "none";
    const fields = ["vless", host, String(port), `username=${uuid}`];

    if (network === "ws" && security === "tls") {
        fields.push("ws=true", "tls=true", `ws-path=${configValue(params.path || "/")}`);
        if (params.host) fields.push(`ws-headers=${configValue(`Host:${params.host}`)}`);
    } else if ((network === "tcp" || network === "raw") && security === "reality") {
        if (!/^[a-z0-9+/_-]{43}=?$/i.test(params.pbk || "")) throw new SyncError("REALITY 公钥无效。");
        fields.push(`reality-public-key=${configValue(params.pbk)}`);
        if (params.sid) {
            if (!/^(?:[a-f0-9]{2}){1,8}$/i.test(params.sid)) throw new SyncError("REALITY Short ID 无效。");
            fields.push(`reality-short-id=${params.sid}`);
        }
        if (params.pqv) fields.push(`reality-mldsa65-verify=${configValue(params.pqv)}`);
    } else {
        throw new SyncError("订阅出现了模块暂不支持的 VLESS 传输方式。");
    }

    if (params.flow) fields.push(`flow=${configValue(params.flow)}`);
    if (params.sni) fields.push(`sni=${configValue(params.sni)}`);
    if (params.fp) fields.push(`client-fingerprint=${surgeFingerprint(params.fp)}`);
    if (params.alpn) fields.push(`alpn=${configValue(params.alpn)}`);
    if (params.pcs) fields.push(`server-cert-fingerprint-sha256=${configValue(params.pcs)}`);
    if (params.vcn) fields.push(`server-cert-verify-name=${configValue(params.vcn)}`);
    if (params.encryption && params.encryption !== "none") fields.push(`encryption=${configValue(params.encryption)}`);
    if ([params.allowInsecure, params.insecure].some((value) => /^(1|true)$/i.test(value || ""))) {
        throw new SyncError("订阅出现了要求关闭 TLS 校验的 VLESS 节点。");
    }

    const name = decodeURIComponent(label || "")
        .replace(/[\x00-\x1f\x7f=,;#"\\\[\]]/g, " ").replace(/\s+/g, " ").trim();
    return { name: name || `${host}:${port}`, value: fields.join(", ") };
}

function convertNodes(body) {
    const lines = decodeSubscription(body).split(/\r?\n/).map((line) => line.trim());
    const entries = lines.filter((line) => /^vless:\/\//i.test(line));
    if (!entries.length) throw new SyncError("订阅没有返回 VLESS 节点。");

    const names = new Set();
    return entries.map((entry) => {
        const { name, value } = parseNode(entry);
        let uniqueName = name;
        for (let suffix = 2; names.has(uniqueName); suffix++) uniqueName = `${name} (${suffix})`;
        names.add(uniqueName);
        return `${uniqueName} = ${value}`;
    });
}

const SUBSCRIPTION = /^https:\/\/7777699\.xyz\/api\/v1\/owo\?OwO=[A-Za-z0-9_-]+$/;
const PROXY_LINE = /^[ \t]*([^ \t#;\[=\r\n][^=\r\n]*?)[ \t]*=[ \t]*([a-zA-Z][\w-]*)[ \t]*,[^\r\n]*/gm;
const PROVIDER_NOTICES = new Set([
    "推荐ClashMI，Karing，小火箭客户端",
    "Surge客户端不支持reality节点",
]);

function readProxySection(body) {
    const header = /^[ \t]*\[Proxy\][ \t]*\r?\n/im.exec(body);
    const start = header ? header.index + header[0].length : 0;
    const rest = body.slice(start);
    const nextHeader = /^[ \t]*\[[^\]\r\n]+\][ \t]*\r?$/m.exec(rest);
    if (!header && nextHeader) throw new SyncError("原站未返回 Surge 代理段。");
    const end = nextHeader ? start + nextHeader.index : body.length;
    const lines = [...body.slice(start, end).matchAll(PROXY_LINE)];
    if (!lines.length) throw new SyncError("原站未返回可识别的 Surge 节点。");
    return { start, end, lines };
}

function fetchSubscriptionSource(url, parameter, userAgent, label) {
    return new Promise((resolve, reject) => {
        $httpClient.get({
            // The extra query parameter excludes this internal request from the module pattern.
            url: `${url}&${parameter}`,
            headers: { "User-Agent": userAgent },
            timeout: 16,
            "auto-redirect": false,
            "auto-cookie": false,
        }, (error, response, body) => {
            if (error || !response) return reject(new SyncError(`${label}连接失败。`));
            if (response.status !== 200 || typeof body !== "string") {
                return reject(new SyncError(`${label}响应异常（HTTP ${Number(response.status) || 0}）。`));
            }
            resolve(body);
        });
    });
}

function readClashOrder(body) {
    const header = /^proxies:[ \t]*(?:#[^\r\n]*)?\r?\n/m.exec(body);
    if (!header) throw new SyncError("clash.meta 响应缺少 proxies 区段。");
    const section = body.slice(header.index + header[0].length).split(/\r?\n(?=[A-Za-z][\w-]*[ \t]*:)/, 1)[0];
    const entries = section.split(/\r?\n/).filter((line) => /^[ \t]*-[ \t]+/.test(line));
    if (!entries.length) throw new SyncError("clash.meta 响应没有节点。");

    const order = new Map();
    for (const entry of entries) {
        const definition = /^[ \t]*-[ \t]+(\{[ \t]*)?name[ \t]*:[ \t]*(.+)$/.exec(entry);
        if (!definition) throw new SyncError("clash.meta 节点列表格式不受支持。");
        const scalar = definition[1]
            ? /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,}]+)[ \t]*(?=[,}])/.exec(definition[2])?.[1]?.trim()
            : definition[2].trim();
        if (!scalar) throw new SyncError("clash.meta 节点名格式不受支持。");
        const name = scalar.startsWith('"') ? JSON.parse(scalar)
            : scalar.startsWith("'") ? scalar.slice(1, -1).replace(/''/g, "'") : scalar;
        if (!order.has(name)) order.set(name, order.size);
    }
    return order;
}

async function fetchClashOrder(url) {
    try {
        return readClashOrder(await fetchSubscriptionSource(url, "flag=clash.meta", "clash.meta", "clash.meta 排序源"));
    } catch {
        console.log("无法读取 clash.meta 节点顺序，本次沿用原有排序。");
        return new Map();
    }
}

function sortProxies(body, order) {
    if (!order.size) return body;
    const unmatched = order.size;
    const definitions = [...body.matchAll(PROXY_LINE)]
        .map(([line, name]) => ({ line, rank: order.get(name) ?? unmatched }))
        .sort((left, right) => left.rank - right.rank);
    let index = 0;
    return body.replace(PROXY_LINE, () => definitions[index++].line);
}

function rewrittenHeaders(original) {
    const bodyHeaders = /^(?:content-length|content-encoding|content-type|transfer-encoding|trailer|etag|content-md5|digest|content-digest|repr-digest|cache-control)$/i;
    const headers = Object.fromEntries(Object.entries(original || {}).filter(([name]) => !bodyHeaders.test(name)));
    headers["Content-Type"] = "text/plain; charset=utf-8";
    headers["Cache-Control"] = "no-store";
    return headers;
}

function removeNoticeReferences(suffix, names) {
    // Strip exact member references so the original full profile also stays valid.
    const groupSection = /^[ \t]*\[Proxy Group\][ \t]*\r?\n[\s\S]*?(?=^[ \t]*\[[^\]\r\n]+\][ \t]*\r?$|(?![\s\S]))/im;
    return suffix.replace(groupSection, (section) => section.replace(
        /^([ \t]*[^#;\[=\r\n][^=\r\n]*?=[ \t]*)([^\r\n]*)/gm,
        (_, key, members) => key + members
            .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
            .filter((member) => !names.has(member.trim().replace(/^"(.*)"$/, "$1")))
            .join(","),
    ));
}

async function replaceSubscription() {
    if ($request.method !== "GET" || !SUBSCRIPTION.test($request.url) || $response.status !== 200) return {};

    console.log("已接管良心云订阅响应。");
    const body = $response.body;
    if (typeof body !== "string") throw new SyncError("无法读取原订阅响应。");
    const { start, end, lines } = readProxySection(body);
    const notices = lines.filter((line) => line[2].toLowerCase() === "ss" && PROVIDER_NOTICES.has(line[1].trim()));
    const noticeNames = new Set(notices.map((line) => line[1].trim()));
    const hasNativeVless = lines.some((line) => line[2].toLowerCase() === "vless");
    const [nodes, clashOrder] = await Promise.all([
        hasNativeVless ? [] : fetchSubscriptionSource($request.url, "target=Surge", "Mozilla/5.0", "VLESS 源").then(convertNodes),
        fetchClashOrder($request.url),
    ]);
    const names = new Set(lines.map((line) => line[1].trim()));
    if (nodes.some((node) => names.has(node.slice(0, node.indexOf(" = "))))) {
        throw new SyncError("VLESS 节点与原列表重名。");
    }

    const newline = body.includes("\r\n") ? "\r\n" : "\n";
    const originalProxies = body.slice(start, end).replace(/[^\r\n]+(?:\r?\n|$)/g, (line) => {
        const declaration = /^[ \t]*([^=\r\n]+?)\s*=\s*ss[ \t]*,/i.exec(line);
        return declaration && noticeNames.has(declaration[1].trim()) ? "" : line;
    });
    const separator = !originalProxies || originalProxies.endsWith("\n") ? "" : newline;
    const additions = nodes.length ? separator + nodes.join(newline) + newline : "";
    const suffix = noticeNames.size ? removeNoticeReferences(body.slice(end), noticeNames) : body.slice(end);
    const rewritten = body.slice(0, start) + sortProxies(originalProxies + additions, clashOrder) + suffix;
    if (rewritten === body) return {};
    console.log(`已保留 ${lines.length - notices.length} 个原节点，追加 ${nodes.length} 个 VLESS 节点。`);
    return {
        headers: rewrittenHeaders($response.headers),
        body: rewritten,
    };
}

replaceSubscription().then(
    (result) => $done(result),
    (error) => {
        const message = error instanceof SyncError ? error.message : "订阅转换失败。";
        console.log(`${message} 返回原 Surge 响应。`);
        $done({});
    },
);

