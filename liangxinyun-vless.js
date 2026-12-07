"use strict";

const PREFIX = "良心云 · ";
const LOCAL_URL = "https://liangxinyun-surge.invalid/e1c2576135d84b40a903c7a7ded0767a.list";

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
    return { name: PREFIX + (name || `${host}:${port}`), value: fields.join(", ") };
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

function fetchSubscription(url) {
    return new Promise((resolve, reject) => {
        $httpClient.get({
            url,
            headers: { "User-Agent": "Mozilla/5.0" },
            policy: "DIRECT",
            timeout: 22,
            "auto-redirect": false,
            "auto-cookie": false,
        }, (error, response, body) => {
            if (error || !response) return reject(new SyncError("无法连接良心云订阅服务器。"));
            if (response.status !== 200) return reject(new SyncError(`订阅服务器返回 HTTP ${Number(response.status) || 0}。`));
            if (typeof body !== "string") return reject(new SyncError("订阅响应格式异常。"));
            resolve(body);
        });
    });
}

function respond(status, body) {
    $done({ response: {
        status,
        headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
        },
        body,
    } });
}

async function subscriptionResponse() {
    // An Origin header indicates a browser cross-origin fetch, not an external resource update.
    if ($request.url !== LOCAL_URL || Object.keys($request.headers || {}).some((name) => name.toLowerCase() === "origin")) {
        return { status: 403, body: "请求不属于本模块的订阅更新。\n" };
    }
    if ($request.method === "HEAD") return { status: 200, body: "" };
    if ($request.method !== "GET") return { status: 405, body: "仅支持 GET。\n" };

    const url = typeof $argument === "string" ? $argument.trim() : "";
    if (!/^https:\/\/7777699\.xyz\/[^\s?#"\\]+\?[^\s#"\\]+$/i.test(url)) {
        return { status: 503, body: "请在模块参数中填入 7777699.xyz 的完整 HTTPS 订阅地址。\n" };
    }
    const nodes = convertNodes(await fetchSubscription(url));
    console.log(`已转换 ${nodes.length} 个 VLESS 节点。`);
    return { status: 200, body: `${nodes.join("\n")}\n` };
}

subscriptionResponse().then(
    ({ status, body }) => respond(status, body),
    (error) => {
        const message = error instanceof SyncError ? error.message : "订阅解析失败。";
        console.log(message);
        respond(502, `${message}\n`);
    },
);

