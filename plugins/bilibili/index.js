"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = require("axios");
const dayjs = require("dayjs");
const he = require("he");
const CryptoJs = require("crypto-js");
const { load } = require("cheerio");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36";
const headers = {
    "user-agent": UA,
    accept: "*/*",
    "accept-encoding": "gzip, deflate, br",
    "accept-language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
};
let cookie = null;
async function getCookie() {
    if (!cookie) {
        cookie = (await axios_1.default.get("https://api.bilibili.com/x/frontend/finger/spi", {
            headers: { "User-Agent": UA },
        })).data.data;
    }
    return cookie;
}
function getCookieString() {
    if (!cookie)
        return "";
    return `buvid3=${cookie.b_3};buvid4=${cookie.b_4}`;
}

/*
 * Android plugin based on maotoumao/MusicFreePlugins v0.1
 * commit da59d0316f20d7b3e42aba760ecb89012fcf2a6b (plugin 0.3.0).
 * Original source/license: https://github.com/maotoumao/MusicFreePlugins
 * MusicFree 1.0 playback uses the v2 webpage/pagelist/playurl resolver.
 * Keep the platform and primary keys used by existing playlists.
 * Playback of public items uses a separate, credentialless HTTP path.
 * Search for 播放诊断 in this plugin to see recent on-device attempts.
 * Music search uses web combined results. Optional SESSDATA is scoped to
 * login checks and search requests. Never include it in diagnostic output.
 * Original extractor reference: https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/bilibili.py
 */
const BILI_API_TIMEOUT_MS = 15000;
const BILI_RESOLVE_MS = 8800;

const biliDiagHistory = [];
let biliDiagSequence = 0;
const biliDiagStages = Object.freeze({
    page: "视频页面",
    pagelist: "分 P 列表",
    playurl: "播放接口",
    wbi: "签名播放接口",
    audio: "音轨",
    probe: "媒体普通 GET",
    rangeProbe: "媒体 Range GET",
    durl: "单段媒体",
    handoff: "插件已返回音源",
    fail: "插件解析失败",
});
const biliDiagReasons = Object.freeze({
    timeout: "超时",
    network: "网络错误",
    denied: "服务拒绝访问",
    empty: "没有媒体地址",
    inconclusive: "结果不确定",
    media: "收到媒体响应头",
    unusable: "响应不可用",
    plain: "普通 GET",
    ranged: "Range 起播",
    other: "其他错误",
});

function biliDiagStart(item, quality) {
    const raw = item && typeof item.title === "string" ? item.title.trim() : "";
    // Only display track titles and explicitly selected fields. Never retain
    // request URLs, API response bodies, headers or arbitrary error messages.
    const sensitive = /:\/\/|[?&;][^ ]{0,40}=|[A-Za-z_-][\w.-]*\s*=[^= ]|\b(?:cookie|token|sign|sessdata|bili_jct)\s*[:=]|[A-Za-z\d_-]{35}/i;
    const title = raw && !sensitive.test(raw) ? raw.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 70) : "曲目";
    const attempt = {
        id: ++biliDiagSequence,
        title: title,
        quality: ["low", "standard", "high", "super"].includes(quality) ? quality : "",
        started: Date.now(),
        events: [],
    };
    biliDiagHistory.unshift(attempt);
    if (biliDiagHistory.length > 6) biliDiagHistory.pop();
    return attempt;
}

function biliDiagStep(attempt, stage, detail) {
    if (!attempt || !Object.prototype.hasOwnProperty.call(biliDiagStages, stage)) return;
    detail = detail || {};
    const fields = [];
    if (Number.isInteger(detail.http) && detail.http >= 100 && detail.http <= 599) {
        fields.push("HTTP " + detail.http);
    }
    if (Number.isSafeInteger(detail.code)) fields.push("接口码 " + detail.code);
    if (Number.isSafeInteger(detail.count) && detail.count >= 0) fields.push(detail.count + " 个");
    if (Object.prototype.hasOwnProperty.call(biliDiagReasons, detail.reason)) {
        fields.push(biliDiagReasons[detail.reason]);
    }
    // Accept a bare DNS name. A full URL, Cookie or arbitrary message cannot enter the record.
    if (typeof detail.host === "string" && /^(?:[a-z\d-]{1,63}\.)+[a-z]{2,24}$/i.test(detail.host)) {
        fields.push(detail.host.slice(0, 128));
    }
    attempt.events.push({ label: biliDiagStages[stage], info: fields.join(" · "), at: Date.now() });
    if (attempt.events.length > 12) attempt.events.shift();
}

function biliDiagIsRow(item) {
    return !!item && typeof item.id === "string" && item.id.startsWith("bili:playback-diagnostic:");
}

function biliDiagSearch(keyword, page, type) {
    if (type !== "music" || typeof keyword !== "string" || !/^播放诊断(?:\s*\d+)?$/u.test(keyword)) return null;
    const result = { isEnd: true, data: [] };
    if (page > 1) return result;
    function row(id, title, artist) {
        return { id: "bili:playback-diagnostic:" + id, platform: "bilibili", title: title, artist: artist };
    }
    function clock(ms) {
        const t = new Date(ms);
        return [t.getHours(), t.getMinutes(), t.getSeconds()].map(n => ("0" + n).slice(-2)).join(":");
    }
    if (!biliDiagHistory.length) {
        result.data.push(row("empty", "本次尚无播放记录", "点播一首歌后，回到此页下拉刷新"));
    }
    biliDiagHistory.forEach(attempt => {
        const group = "#" + attempt.id;
        const when = clock(attempt.started);
        const events = attempt.events;
        const status = events.length ? events[events.length - 1].label : "开始解析";
        result.data.push(row(attempt.id, group + " " + attempt.title,
            [when, attempt.quality, status].filter(Boolean).join(" · ")));
        events.forEach((event, index) => {
            const seconds = ((event.at - attempt.started) / 1000).toFixed(1);
            result.data.push(row(attempt.id + ":" + index, group + " +" + seconds + "s " + event.label,
                event.info || when));
        });
    });
    return result;
}

function biliTimeout(attempt, limit) {
    if (!attempt) return BILI_API_TIMEOUT_MS;
    const remaining = attempt.started + BILI_RESOLVE_MS - Date.now();
    if (remaining <= 0) {
        const error = new Error("[BiliNetwork] playback resolution timed out");
        error.code = "ETIMEDOUT";
        throw error;
    }
    return Math.min(limit, remaining);
}

function biliMediaHeaders(item) {
    const videoId = item.bvid || (item.aid ? "av" + item.aid : "");
    return {
        "user-agent": UA,
        accept: "*/*",
        referer: "https://www.bilibili.com/" +
            (videoId ? "video/" + videoId + "/" : ""),
    };
}
function biliApiHeaders(item) {
    return Object.assign({}, biliMediaHeaders(item), {
        origin: "https://www.bilibili.com",
        accept: "application/json, text/plain, */*",
    });
}
function biliNetworkReason(error) {
    if (error && error.response) return "HTTP " + error.response.status;
    if (error && (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT")) {
        return "timeout";
    }
    return error && error.code ? String(error.code) : "network error";
}
function biliDiagHTTPFailure(attempt, stage, error) {
    const status = error && error.response && error.response.status;
    biliDiagStep(attempt, stage, status ? { http: status } :
        { reason: biliNetworkReason(error) === "timeout" ? "timeout" : "network" });
}
async function biliRequest(stage, path, params, item, attempt) {
    const label = stage === "wbi-playurl" ? "wbi" : stage;
    biliDiagStep(attempt, label);
    let response;
    try {
        response = await axios_1.default.get("https://api.bilibili.com" + path, {
            params,
            headers: biliApiHeaders(item),
            withCredentials: false,
            timeout: biliTimeout(attempt, 3200),
        });
    } catch (error) {
        biliDiagHTTPFailure(attempt, label, error);
        throw new Error("[BiliNetwork] " + stage + ": " + biliNetworkReason(error));
    }
    const body = response.data;
    if (!body || typeof body !== "object" || body.code !== 0 || !body.data) {
        const code = body && body.code !== undefined ? body.code : "missing";
        const message = body && typeof body.message === "string"
            ? body.message.slice(0, 180) : "invalid response / missing data";
        const error = new Error("[BiliNetwork] " + stage + ": code=" + code + " " + message);
        biliDiagStep(attempt, label, { code: code });
        error.biliCode = code;
        // Preserve explicit server-side business errors instead of treating
        // unavailable/restricted content as a malformed successful response.
        error.biliStop = typeof code === "number" && code !== 0;
        throw error;
    }
    console.log("[BiliNetwork] " + stage + ": code=0");
    return body;
}
function biliCandidates(stream) {
    if (!stream) return [];
    const backupA = Array.isArray(stream.backupUrl) ? stream.backupUrl : [];
    const backupB = Array.isArray(stream.backup_url) ? stream.backup_url : [];
    const values = [stream.baseUrl, stream.base_url, stream.url].concat(backupA, backupB);
    const result = [];
    values.forEach(function (value) {
        if (typeof value !== "string") return;
        const url = value.indexOf("//") === 0 ? "https:" + value : value;
        if (/^https?:\/\//i.test(url) && result.indexOf(url) < 0) result.push(url);
    });
    // Preserve Bilibili's complete signed URLs and returned order.
    return result;
}
function biliHost(url) {
    const match = url.match(/^https?:\/\/([^/?#]+)/i);
    return match ? match[1] : "unknown";
}
// RN exposes response headers at readyState 2. Abort immediately so testing an
// open-ended GET does not wait for the file or collect its body in JS memory.
function biliProbe(url, headers, timeout, attempt) {
    return new Promise(function (resolve) {
        let xhr;
        let settled = false;
        const ranged = !!headers.Range;
        function finish(ok, status) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (xhr) {
                xhr.onreadystatechange = null;
                xhr.onerror = xhr.ontimeout = null;
                try { xhr.abort(); } catch (_) {}
            }
            biliDiagStep(attempt, ranged ? "rangeProbe" : "probe",
                { host: biliHost(url), http: status, reason: ok ? "media" : status ? "unusable" : "inconclusive" });
            resolve(ok);
        }
        const timer = setTimeout(function () { finish(false); }, timeout);
        try {
            xhr = new XMLHttpRequest();
            xhr.open("GET", url, true);
            xhr.withCredentials = false;
            xhr.timeout = timeout;
            xhr.responseType = "blob";
            for (const key of Object.keys(headers)) xhr.setRequestHeader(key, headers[key]);
            xhr.onreadystatechange = function () {
                if (settled || xhr.readyState < 2 || !xhr.status) return;
                const status = xhr.status;
                const type = (xhr.getResponseHeader("content-type") || "").trim();
                const range = xhr.getResponseHeader("content-range") || "";
                const media = /^(audio\/|video\/|(?:application|binary)\/(?:octet-stream|mp4)\b)/i.test(type);
                const fromStart = status === 206 && /^bytes\s+0-\d+\/(?:\d+|\*)$/i.test(range);
                finish((status === 200 && media) || (fromStart && (media || !type)), status);
            };
            xhr.onerror = xhr.ontimeout = function () { finish(false); };
            xhr.send();
        } catch (_) { finish(false); }
    });
}
async function biliSelectCandidate(candidates, headers, attempt) {
    if (!candidates.length) throw new Error("[BiliNetwork] no media URL in response");
    const urls = candidates.slice(0, 4);
    const rangedHeaders = Object.assign({}, headers, { Range: "bytes=0-" });
    // Prefer working without a fixed Range: Media3 appends its own on seek.
    for (const mediaHeaders of [headers, rangedHeaders]) {
        const remaining = attempt.started + BILI_RESOLVE_MS - Date.now();
        if (remaining < 150) break;
        // Reserve part of the remaining budget for the open-ended Range probe.
        const timeout = Math.min(1300, mediaHeaders === headers ? Math.floor(remaining / 2) : remaining);
        const results = await Promise.all(urls.map(url => biliProbe(url, mediaHeaders, timeout, attempt)));
        const index = results.indexOf(true);
        if (index >= 0) {
            biliDiagStep(attempt, "handoff", { host: biliHost(urls[index]),
                reason: mediaHeaders === headers ? "plain" : "ranged" });
            return { url: urls[index], headers: mediaHeaders };
        }
    }
    // A slow JS request may time out even when the native player can read it.
    biliDiagStep(attempt, "handoff", { host: biliHost(urls[0]), reason: "inconclusive" });
    return { url: urls[0], headers: rangedHeaders };
}

// Webpage metadata replaces the failing view API; helpers are below.
function biliReadJsonAssignment(html, name) {
    const marker = new RegExp("\\bwindow\\s*\\.\\s*" + name + "\\s*=\\s*", "g");
    let match;
    while ((match = marker.exec(html))) {
        const start = marker.lastIndex;
        if (html[start] !== "{") continue;
        let depth = 0, inString = false, escaped = false;
        for (let i = start; i < html.length; ++i) {
            const ch = html[i];
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === "\\") escaped = true;
                else if (ch === '"') inString = false;
            } else if (ch === '"') {
                inString = true;
            } else if (ch === "{" || ch === "[") {
                depth += 1;
            } else if (ch === "}" || ch === "]") {
                depth -= 1;
                if (depth === 0) {
                    try { return JSON.parse(html.slice(start, i + 1)); }
                    catch (_) { break; }
                }
            }
        }
    }
    return null;
}
function biliStop(message) {
    const error = new Error("[BiliNetwork] " + message);
    error.biliStop = true;
    return error;
}
function biliVideoKey(item) {
    if (typeof item.bvid === "string" && /^BV[a-zA-Z0-9]{10}$/.test(item.bvid)) {
        return item.bvid;
    }
    if (item.aid && /^\d+$/.test(String(item.aid))) return "av" + item.aid;
    throw biliStop("video: missing or invalid bvid/aid");
}
function biliHasStream(data) {
    return !!(data && (
        (data.dash && Array.isArray(data.dash.audio) &&
            data.dash.audio.some(function (s) { return biliCandidates(s).length > 0; })) ||
        (Array.isArray(data.durl) && data.durl.length === 1 &&
            biliCandidates(data.durl[0]).length > 0)
    ));
}
async function biliReadVideoPage(item, pageNumber, attempt) {
    biliDiagStep(attempt, "page");
    const key = biliVideoKey(item);
    const page = pageNumber || 1;
    const url = "https://www.bilibili.com/video/" + key + "/";
    let response;
    try {
        response = await axios_1.default.get(url, {
            params: page > 1 ? { p: page } : {},
            headers: Object.assign({}, biliApiHeaders(item), {
                accept: "text/html,application/xhtml+xml",
            }),
            withCredentials: false,
            timeout: biliTimeout(attempt, 3200),
        });
    } catch (error) {
        biliDiagHTTPFailure(attempt, "page", error);
        throw new Error("[BiliNetwork] webpage: " + biliNetworkReason(error));
    }
    if (typeof response.data !== "string") {
        throw new Error("[BiliNetwork] webpage: expected HTML");
    }
    const state = biliReadJsonAssignment(response.data, "__INITIAL_STATE__");
    const risk = biliReadJsonAssignment(response.data, "_riskdata_");
    if (risk && risk.v_voucher) {
        throw biliStop("webpage: verification required; open this video in a browser");
    }
    if (state && state.error && state.error.trueCode) {
        throw biliStop("webpage: content unavailable, code=" + state.error.trueCode);
    }
    const video = state && (state.videoData || state.videoInfo);
    if (!video || !video.cid) {
        throw new Error("[BiliNetwork] webpage: missing video metadata");
    }
    // A redirect to a different video must not silently play the wrong item.
    const identityMatches = key.indexOf("BV") === 0
        ? video.bvid === key : String(video.aid) === key.slice(2);
    if (!identityMatches) throw biliStop("webpage: video identity mismatch");
    // Preserve the upstream exclusion of paid/supporter-only media.
    if (video.is_upower_exclusive || (video.rights &&
        (video.rights.pay || video.rights.arc_pay || video.rights.ugc_pay))) {
        throw biliStop("webpage: paid/supporter-only video is not supported");
    }
    const pages = Array.isArray(video.pages) ? video.pages : [];
    const entry = pages.find(function (p, index) {
        return Number(p.page || index + 1) === page;
    });
    const pageCid = entry ? entry.cid : (page === 1 ? video.cid : null);
    const embedded = biliReadJsonAssignment(response.data, "__playinfo__");
    if (embedded && typeof embedded.code === "number" && embedded.code !== 0) {
        throw biliStop("webpage-playinfo: content unavailable, code=" + embedded.code);
    }
    let playInfo = embedded && (embedded.code === undefined || embedded.code === 0)
        ? embedded.data : null;
    // CID verification prevents using an explicit P1 response for another part.
    if (playInfo && playInfo.cid && String(playInfo.cid) !== String(pageCid)) {
        playInfo = null;
    }
    // Some HTML caches serve P1 playback even for a ?p=N request. For later
    // parts require an explicit matching media CID; otherwise resolve via API.
    if (page > 1 && playInfo &&
        (!playInfo.cid || String(playInfo.cid) !== String(pageCid))) {
        playInfo = null;
    }
    console.log("[BiliNetwork] webpage: metadata OK, embedded audio=" +
        (biliHasStream(playInfo) ? "yes" : "no"));
    return { video, pageCid, playInfo, page };
}
async function biliGetPages(item, attempt) {
    const body = await biliRequest("pagelist", "/x/player/pagelist",
        Object.assign(item.bvid ? { bvid: item.bvid } : { aid: item.aid },
            { jsonp: "jsonp" }), item, attempt);
    if (!Array.isArray(body.data) || !body.data.length || !body.data[0].cid) {
        throw new Error("[BiliNetwork] pagelist: no parts");
    }
    return body.data;
}
async function getCid(bvid, aid) {
    const item = { bvid, aid };
    let reason;
    try {
        const page = await biliReadVideoPage(item, 1);
        const video = Object.assign({}, page.video);
        if (!Array.isArray(video.pages) || !video.pages.length) {
            video.pages = [{ cid: video.cid, page: 1, part: video.title,
                duration: video.duration }];
        }
        return { code: 0, data: video };
    } catch (error) {
        if (error.biliStop) throw error;
        reason = error.message;
    }
    try {
        const pages = await biliGetPages(item);
        return { code: 0, data: { bvid, aid, cid: pages[0].cid, pages } };
    } catch (error) {
        throw new Error(reason + " | " + error.message);
    }
}
let biliWbiKey = null;
let biliWbiKeyTime = 0;
async function biliSignPlayParams(params, item, attempt) {
    if (!biliWbiKey || Date.now() - biliWbiKeyTime > 10 * 60 * 1000) {
        let response;
        try {
            response = await axios_1.default.get(
                "https://api.bilibili.com/x/web-interface/nav", {
                    headers: biliApiHeaders(item), withCredentials: false,
                    timeout: biliTimeout(attempt, 2200),
                });
        } catch (error) {
            biliDiagHTTPFailure(attempt, "wbi", error);
            throw new Error("[BiliNetwork] wbi-nav: " + biliNetworkReason(error));
        }
        // Logged-out nav can return code=-101 together with usable WBI keys.
        const data = response.data && response.data.data;
        const keys = data && data.wbi_img;
        function extractKey(url) {
            const match = typeof url === "string" &&
                url.match(/\/([0-9a-f]{32})\.[a-zA-Z0-9]+(?:\?.*)?$/i);
            return match ? match[1] : null;
        }
        const imgKey = keys && extractKey(keys.img_url);
        const subKey = keys && extractKey(keys.sub_url);
        if (!imgKey || !subKey) {
            biliDiagStep(attempt, "wbi", { reason: "empty" });
            throw new Error("[BiliNetwork] wbi-nav: missing signing keys");
        }
        biliWbiKey = getMixinKey(imgKey + subKey);
        biliWbiKeyTime = Date.now();
    }
    const values = Object.assign({}, params, { wts: Math.floor(Date.now() / 1000) });
    const signed = {};
    Object.keys(values).sort().forEach(function (key) {
        signed[key] = String(values[key]).replace(/[!'()*]/g, "");
    });
    const query = Object.keys(signed).map(function (key) {
        return encodeURIComponent(key) + "=" + encodeURIComponent(signed[key]);
    }).join("&");
    signed.w_rid = CryptoJs.MD5(query + biliWbiKey).toString();
    return signed;
}
async function biliResolvePlayInfo(item, attempt) {
    let cid = item.cid;
    let pageInfo = null;
    const reasons = [];
    try {
        pageInfo = await biliReadVideoPage(item, 1, attempt);
        if (!cid) cid = pageInfo.pageCid;
        if (cid && String(cid) !== String(pageInfo.pageCid)) {
            const pages = Array.isArray(pageInfo.video.pages) ? pageInfo.video.pages : [];
            const index = pages.findIndex(function (p) {
                return String(p.cid) === String(cid);
            });
            if (index >= 0) {
                pageInfo = await biliReadVideoPage(item, Number(pages[index].page || index + 1), attempt);
            }
        }
    } catch (error) {
        if (error.biliStop) throw error;
        reasons.push(error.message);
    }
    if (pageInfo && cid && String(cid) === String(pageInfo.pageCid) &&
        biliHasStream(pageInfo.playInfo)) {
        console.log("[BiliNetwork] source: embedded webpage audio");
        return pageInfo.playInfo;
    }
    if (!cid) {
        try { cid = (await biliGetPages(item, attempt))[0].cid; }
        catch (error) {
            if (error.biliStop) throw error;
            reasons.push(error.message);
        }
    }
    if (!cid) throw new Error(reasons.join(" | ") || "[BiliNetwork] missing cid");
    const params = Object.assign(
        item.bvid ? { bvid: item.bvid } : { aid: item.aid }, { cid, fnval: 16 });
    // Keep a working legacy playurl usable when only the view API is blocked.
    try {
        const body = await biliRequest("playurl", "/x/player/playurl", params, item, attempt);
        if (biliHasStream(body.data)) return body.data;
        reasons.push("[BiliNetwork] playurl: no audio stream");
    } catch (error) {
        if (error.biliStop) throw error;
        reasons.push(error.message);
    }
    try {
        const signed = await biliSignPlayParams(params, item, attempt);
        const body = await biliRequest("wbi-playurl", "/x/player/wbi/playurl", signed, item, attempt);
        if (biliHasStream(body.data)) return body.data;
        reasons.push("[BiliNetwork] wbi-playurl: no audio stream");
    } catch (error) {
        if (error.biliStop) throw error;
        reasons.push(error.message);
    }
    throw new Error(reasons.join(" | "));
}

function durationToSec(duration) {
    if (typeof duration === "number") {
        return duration;
    }
    if (typeof duration === "string") {
        const dur = duration.split(":");
        return dur.reduce(function (prev, curr) {
            return 60 * prev + +curr;
        }, 0);
    }
    return 0;
}
const searchHeaders = {
    "user-agent": UA,
    accept: "application/json, text/plain, */*",
    "accept-encoding": "gzip, deflate, br",
    origin: "https://search.bilibili.com",
    "sec-fetch-site": "same-site",
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
    referer: "https://search.bilibili.com/",
    "accept-language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
};
const pageSize = 20;

// Read on demand so clearing the setting takes effect on the next request.
// Never append account credentials to the shared device cookie or media headers.
function searchSession() {
    const settings = typeof env !== "undefined" && typeof env.getUserVariables === "function"
        ? env.getUserVariables() : undefined;
    const input = String((settings && settings.SESSDATA) || "").trim();
    if (!input) return "";
    const value = input.replace(/^SESSDATA=/i, "");
    if (value.length > 4096 || !/^[a-zA-Z0-9%+_~.,\/-]{16,}={0,2}$/.test(value)) {
        throw new Error("请只填写 SESSDATA 的值，不要填密码或整串 Cookie");
    }
    return value.replace(/,/g, "%2C");
}

// Only the login check and search calls may receive SESSDATA. Never rethrow an Axios
// error: it can include the entire request configuration and its Cookie header.
async function requestSearchApi(session, params, combined) {
    const url = !params ? "https://api.bilibili.com/x/web-interface/nav"
        : combined ? "https://api.bilibili.com/x/web-interface/wbi/search/all/v2"
        : "https://api.bilibili.com/x/web-interface/search/type";
    const cookies = [getCookieString(), session && "SESSDATA=" + session].filter(Boolean);
    const requestHeaders = Object.assign({}, searchHeaders);
    if (cookies.length) requestHeaders.cookie = cookies.join("; ");
    try {
        const response = await axios_1.default.get(url, {
            headers: requestHeaders,
            params, withCredentials: false, maxRedirects: 0, timeout: 10000,
        });
        return response.data;
    } catch (_) {
        throw new Error("无法连接 B 站，请稍后重试");
    }
}

async function checkSearchLogin(page) {
    function status(title, artist) {
        return {
            isEnd: true,
            data: [{ id: "bili:playback-diagnostic:login", platform: "bilibili", title, artist }],
        };
    }
    if (page > 1) return { isEnd: true, data: [] };
    let session;
    try {
        session = searchSession();
    } catch (_) {
        return status("填写格式有误", "只填 SESSDATA 的值，不要填密码或整串 Cookie");
    }
    if (!session) return status("游客模式", "尚未填写 SESSDATA");
    try {
        const res = await requestSearchApi(session);
        if (res && res.code === 0 && res.data && res.data.isLogin === true) {
            return status("已登录", "单曲使用综合搜索");
        }
        if (res && (res.code === -101 || (res.code === 0 && res.data && res.data.isLogin === false))) {
            return status("未登录", "请检查 SESSDATA 是否完整或已过期");
        }
    } catch (_) {
        // No account data or network diagnostics on the results screen.
    }
    return status("暂时无法确认", "请稍后下拉刷新");
}

async function searchBase(keyword, page, searchType) {
    const session = searchSession();
    // A temporary device ID failure should not prevent the search request.
    try { await getCookie(); } catch (_) { /* continue without device cookies */ }
    const params = {
        context: "",
        page,
        order: "",
        page_size: pageSize,
        keyword,
        duration: "",
        tids_1: "",
        tids_2: "",
        __refresh__: true,
        _extra: "",
        highlight: 1,
        single_column: 0,
        platform: "pc",
        from_source: "",
        dynamic_offset: 0,
    };
    const combined = searchType === "all";
    let query = params;
    if (combined) {
        // The existing signer reads public WBI keys without the account cookie.
        // Leave search_type out entirely for the grouped web search.
        try {
            query = await biliSignPlayParams(params, {});
        } catch (_) {
            throw new Error("暂时无法准备综合搜索，请稍后重试");
        }
    } else {
        params.search_type = searchType;
    }
    const res = await requestSearchApi(session, query, combined);
    if (res && res.data && res.data.v_voucher) {
        throw new Error("B 站要求验证，暂时无法搜索");
    }
    if (!res || res.code !== 0 || !res.data) {
        throw new Error(res && res.code === -101
            ? "登录已失效，请更新或清空 SESSDATA"
            : "B 站搜索失败，请稍后重试");
    }
    if (combined) return webVideoResults(res.data, page);
    if (Array.isArray(res.data.result)) return res.data;
    if (res.data.numResults === 0) return { result: [], numResults: 0 };
    throw new Error("B 站没有返回有效的搜索结果");
}

function webVideoResults(data, page) {
    // All pages must use the same endpoint. A repeated first page should
    // never send the user into an infinite scroll of duplicates.
    if (data.page != null && Number(data.page) !== Number(page)) {
        throw new Error("B 站返回的页码不一致，请刷新后重试");
    }
    const info = (data.pageinfo && data.pageinfo.video) || {};
    const total = Number(info.numResults ?? info.total ?? data.numResults);
    const pages = Number(info.pages ?? data.numPages);
    const size = Number(data.pagesize || data.page_size) || pageSize;
    if (!Array.isArray(data.result) && total !== 0) {
        throw new Error("B 站没有返回可识别的搜索结果");
    }
    const groups = (Array.isArray(data.result) ? data.result : []).filter(group =>
        group && group.result_type === "video" && Array.isArray(group.data));
    if (!groups.length && total > 0) throw new Error("B 站没有返回视频分组");
    const result = [];
    for (const group of groups) {
        for (const item of group.data) {
            // Courses and live rooms can appear in this group alongside videos.
            if (!item || (item.type && item.type !== "video") || !item.title) continue;
            if (!item.bvid && !(Number(item.aid) > 0)) continue;
            result.push(item.bvid ? item : Object.assign({}, item, { bvid: undefined }));
        }
    }
    const isEnd = !result.length || (pages > 0 ? page >= pages
        : Number.isFinite(total) ? page * size >= total : result.length < size);
    return { result, isEnd };
}

async function getFavoriteList(id) {
    const result = [];
    const pageSize = 20;
    let page = 1;
    while (true) {
        try {
            const { data: { data: { medias, has_more }, }, } = await axios_1.default.get("https://api.bilibili.com/x/v3/fav/resource/list", {
                params: {
                    media_id: id,
                    platform: "web",
                    ps: pageSize,
                    pn: page,
                },
            });
            result.push(...medias);
            if (!has_more) {
                break;
            }
            page += 1;
        }
        catch (error) {
            console.warn(error);
            break;
        }
    }
    return result;
}
function formatMedia(result) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k;
    const title = he.decode((_b = (_a = result.title) === null || _a === void 0 ? void 0 : _a.replace(/(\<em(.*?)\>)|(\<\/em\>)/g, "")) !== null && _b !== void 0 ? _b : "");
    return {
        id: (_d = (_c = result.cid) !== null && _c !== void 0 ? _c : result.bvid) !== null && _d !== void 0 ? _d : result.aid,
        aid: result.aid,
        bvid: result.bvid,
        artist: (_e = result.author) !== null && _e !== void 0 ? _e : (_f = result.owner) === null || _f === void 0 ? void 0 : _f.name,
        title,
        alias: (_g = title.match(/《(.+?)》/)) === null || _g === void 0 ? void 0 : _g[1],
        album: (_h = result.bvid) !== null && _h !== void 0 ? _h : result.aid,
        artwork: ((_j = result.pic) === null || _j === void 0 ? void 0 : _j.startsWith("//"))
            ? "http:".concat(result.pic)
            : result.pic,
        duration: durationToSec(result.duration),
        tags: (_k = result.tag) === null || _k === void 0 ? void 0 : _k.split(","),
        date: dayjs.unix(result.pubdate || result.created).format("YYYY-MM-DD"),
    };
}
async function searchAlbum(keyword, page, type) {
    const resultData = await searchBase(keyword, page, type === "music" ? "all" : "video");
    const albums = resultData.result.map(formatMedia);
    return {
        isEnd: resultData.isEnd ?? (resultData.numResults <= page * pageSize),
        data: albums,
    };
}
async function searchArtist(keyword, page) {
    const resultData = await searchBase(keyword, page, "bili_user");
    const artists = resultData.result.map((result) => {
        var _a;
        return ({
            name: result.uname,
            id: result.mid,
            fans: result.fans,
            description: result.usign,
            avatar: ((_a = result.upic) === null || _a === void 0 ? void 0 : _a.startsWith("//"))
                ? `https://${result.upic}`
                : result.upic,
            worksNum: result.videos,
        });
    });
    return {
        isEnd: resultData.numResults <= page * pageSize,
        data: artists,
    };
}
function getMixinKey(e) {
    var t = [];
    return ([
        46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5,
        49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55,
        40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57,
        62, 11, 36, 20, 34, 44, 52,
    ].forEach(function (r) {
        e.charAt(r) && t.push(e.charAt(r));
    }),
        t.join("").slice(0, 32));
}
function hmacSha256(key, message) {
    const hmac = CryptoJs.HmacSHA256(message, key);
    return hmac.toString(CryptoJs.enc.Hex);
}
async function getBiliTicket(csrf) {
    const ts = Math.floor(Date.now() / 1000);
    const hexSign = hmacSha256('XgwSnGZ1p', `ts${ts}`);
    const url = 'https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket';
    try {
        const response = await axios_1.default.post(url, null, {
            params: {
                key_id: 'ec02',
                hexsign: hexSign,
                'context[ts]': ts,
                csrf: csrf || ''
            },
            headers: {
                'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/115.0'
            }
        });
        const data = await response.data;
        return data.data;
    }
    catch (e) {
        throw e;
    }
}
let img, sub, syncedTime;
async function getWBIKeys() {
    if (img && sub && syncedTime && syncedTime.getDate() === (new Date()).getDate()) {
        return {
            img,
            sub
        };
    }
    else {
        const data = await getBiliTicket('');
        img = data.nav.img;
        img = img.slice(img.lastIndexOf('/') + 1, img.lastIndexOf('.'));
        sub = data.nav.sub;
        sub = sub.slice(sub.lastIndexOf('/') + 1, sub.lastIndexOf('.'));
        syncedTime = new Date();
        return {
            img,
            sub
        };
    }
}
async function getRid(params) {
    const wbiKeys = await getWBIKeys();
    const npi = wbiKeys.img + wbiKeys.sub;
    const o = getMixinKey(npi);
    const l = Object.keys(params).sort();
    let c = [];
    for (let d = 0, u = /[!'\(\)*]/g; d < l.length; ++d) {
        let [h, p] = [l[d], params[l[d]]];
        p && "string" == typeof p && (p = p.replace(u, "")),
            null != p &&
                c.push("".concat(encodeURIComponent(h), "=").concat(encodeURIComponent(p)));
    }
    const f = c.join("&");
    const w_rid = CryptoJs.MD5(f + o).toString();
    return w_rid;
}
let w_webid;
let w_webid_date;
async function getWWebId(id) {
    if (w_webid && w_webid_date && (Date.now() - w_webid_date.getTime() < 1000 * 60 * 60)) {
        return w_webid;
    }
    const html = (await axios_1.default.get("https://space.bilibili.com/" + id, {
        headers: {
            "user-agent": UA,
        }
    })).data;
    const $ = load(html);
    const content = $("#__RENDER_DATA__").text();
    const jsonContent = JSON.parse(decodeURIComponent(content));
    w_webid = jsonContent.access_id;
    w_webid_date = new Date();
    return w_webid;
}
async function getArtistWorks(artistItem, page, type) {
    const queryHeaders = {
        "user-agent": UA,
        accept: "*/*",
        "accept-encoding": "gzip, deflate, br, zstd",
        origin: "https://space.bilibili.com",
        "sec-fetch-site": "same-site",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty",
        referer: `https://space.bilibili.com/${artistItem.id}/video`,
    };
    await getCookie();
    const now = Math.round(Date.now() / 1e3);
    const params = {
        mid: artistItem.id,
        ps: 30,
        tid: 0,
        pn: page,
        web_location: 1550101,
        order_avoided: true,
        order: "pubdate",
        keyword: "",
        platform: "web",
        dm_img_list: "[]",
        dm_img_str: "V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ",
        dm_cover_img_str: "QU5HTEUgKE5WSURJQSwgTlZJRElBIEdlRm9yY2UgR1RYIDE2NTAgKDB4MDAwMDFGOTEpIERpcmVjdDNEMTEgdnNfNV8wIHBzXzVfMCwgRDNEMTEpR29vZ2xlIEluYy4gKE5WSURJQS",
        dm_img_inter: '{"ds":[],"wh":[0,0,0],"of":[0,0,0]}',
        wts: now.toString(),
    };
    const w_rid = await getRid(params);
    const res = (await axios_1.default.get("https://api.bilibili.com/x/space/wbi/arc/search", {
        headers: Object.assign(Object.assign({}, queryHeaders), { cookie: getCookieString() }),
        params: Object.assign(Object.assign({}, params), { w_rid }),
    })).data;
    const resultData = res.data;
    const albums = resultData.list.vlist.map(formatMedia);
    return {
        isEnd: resultData.page.pn * resultData.page.ps >= resultData.page.count,
        data: albums,
    };
}

async function getMediaSource(musicItem, quality) {
    if (biliDiagIsRow(musicItem)) return null;
    const attempt = biliDiagStart(musicItem, quality);
    try {
        return await biliResolveMedia(musicItem, quality, attempt);
    } catch (error) {
        let reason = "other";
        if (error.biliStop) reason = "denied";
        else if (Date.now() - attempt.started >= BILI_RESOLVE_MS) reason = "timeout";
        biliDiagStep(attempt, "fail", { code: error.biliCode, reason: reason });
        throw error;
    }
}
async function biliResolveMedia(musicItem, quality, attempt) {
    const data = await biliResolvePlayInfo(musicItem, attempt);
    const audios = data.dash && Array.isArray(data.dash.audio)
        ? data.dash.audio.filter(function (audio) {
            return audio && biliCandidates(audio).length > 0;
        }).slice().sort(function (a, b) {
            return (Number(a.bandwidth) || 0) - (Number(b.bandwidth) || 0);
        }) : [];
    let candidates;
    if (audios.length) {
        const ranks = { low: 0, standard: 1, high: 2 };
        const requested = Object.prototype.hasOwnProperty.call(ranks, quality)
            ? ranks[quality] : audios.length - 1;
        const selected = audios[Math.min(requested, audios.length - 1)];
        candidates = biliCandidates(selected);
        biliDiagStep(attempt, "audio", { count: audios.length });
        console.log("[BiliNetwork] audio representations: " + audios.length);
    } else if (Array.isArray(data.durl) && data.durl.length === 1) {
        candidates = biliCandidates(data.durl[0]);
        biliDiagStep(attempt, "durl");
    } else if (Array.isArray(data.durl) && data.durl.length > 1) {
        throw new Error("[BiliNetwork] segmented durl requires player support");
    } else {
        throw new Error("[BiliNetwork] playurl: no audio stream");
    }
    return biliSelectCandidate(candidates, biliMediaHeaders(musicItem), attempt);
}

async function getTopLists() {
    await getCookie();
    const precious = {
        title: "入站必刷",
        data: [
            {
                id: "popular/precious?page_size=100&page=1",
                title: "入站必刷",
                coverImg: "https://s1.hdslb.com/bfs/static/jinkela/popular/assets/icon_history.png",
            },
        ],
    };
    const weekly = {
        title: "每周必看",
        data: [],
    };
    const weeklyRes = await axios_1.default.get("https://api.bilibili.com/x/web-interface/popular/series/list", {
        headers: Object.assign(Object.assign({}, headers), { cookie: getCookieString() }),
    });
    weekly.data = weeklyRes.data.data.list.slice(0, 8).map((e) => ({
        id: `popular/series/one?number=${e.number}`,
        title: e.subject,
        description: e.name,
        coverImg: "https://s1.hdslb.com/bfs/static/jinkela/popular/assets/icon_weekly.png",
    }));
    const boardKeys = [
        {
            id: "ranking/v2?rid=0&type=all",
            title: "全站",
        },
        {
            id: "ranking/v2?rid=3&type=all",
            title: "音乐",
        },
        {
            id: "ranking/v2?rid=1&type=all",
            title: "动画",
        },
        {
            id: "ranking/v2?rid=119&type=all",
            title: "鬼畜",
        },
        {
            id: "ranking/v2?rid=168&type=all",
            title: "国创相关",
        },
        {
            id: "ranking/v2?rid=129&type=all",
            title: "舞蹈",
        },
        {
            id: "ranking/v2?rid=4&type=all",
            title: "游戏",
        },
        {
            id: "ranking/v2?rid=36&type=all",
            title: "知识",
        },
        {
            id: "ranking/v2?rid=188&type=all",
            title: "科技",
        },
        {
            id: "ranking/v2?rid=234&type=all",
            title: "运动",
        },
        {
            id: "ranking/v2?rid=223&type=all",
            title: "汽车",
        },
        {
            id: "ranking/v2?rid=160&type=all",
            title: "生活",
        },
        {
            id: "ranking/v2?rid=211&type=all",
            title: "美食",
        },
        {
            id: "ranking/v2?rid=217&type=all",
            title: "动物圈",
        },
        {
            id: "ranking/v2?rid=155&type=all",
            title: "时尚",
        },
        {
            id: "ranking/v2?rid=5&type=all",
            title: "娱乐",
        },
        {
            id: "ranking/v2?rid=181&type=all",
            title: "影视",
        },
        {
            id: "ranking/v2?rid=0&type=origin",
            title: "原创",
        },
        {
            id: "ranking/v2?rid=0&type=rookie",
            title: "新人",
        },
    ];
    const board = {
        title: "排行榜",
        data: boardKeys.map((_) => (Object.assign(Object.assign({}, _), { coverImg: "https://s1.hdslb.com/bfs/static/jinkela/popular/assets/icon_rank.png" }))),
    };
    return [weekly, precious, board];
}
async function getTopListDetail(topListItem) {
    var _a;
    await getCookie();
    const res = await axios_1.default.get(`https://api.bilibili.com/x/web-interface/${topListItem.id}`, {
        headers: Object.assign(Object.assign({}, headers), { referer: "https://www.bilibili.com/", cookie: getCookieString() }),
    });
    return Object.assign(Object.assign({}, topListItem), { musicList: (((_a = res.data.data) === null || _a === void 0 ? void 0 : _a.list) || []).map(formatMedia) });
}
async function importMusicSheet(urlLike) {
    var _a, _b, _c, _d;
    let id;
    if (!id) {
        id = (_a = urlLike.match(/^\s*(\d+)\s*$/)) === null || _a === void 0 ? void 0 : _a[1];
    }
    if (!id) {
        id = (_b = urlLike.match(/^(?:.*)fid=(\d+).*$/)) === null || _b === void 0 ? void 0 : _b[1];
    }
    if (!id) {
        id = (_c = urlLike.match(/\/playlist\/pl(\d+)/i)) === null || _c === void 0 ? void 0 : _c[1];
    }
    if (!id) {
        id = (_d = urlLike.match(/\/list\/ml(\d+)/i)) === null || _d === void 0 ? void 0 : _d[1];
    }
    if (!id) {
        return;
    }
    const musicSheet = await getFavoriteList(id);
    return musicSheet.map((_) => {
        var _a, _b;
        return ({
            id: _.id,
            aid: _.aid,
            bvid: _.bvid,
            artwork: _.cover,
            title: _.title,
            artist: (_a = _.upper) === null || _a === void 0 ? void 0 : _a.name,
            album: (_b = _.bvid) !== null && _b !== void 0 ? _b : _.aid,
            duration: durationToSec(_.duration),
        });
    });
}
function formatComment(item) {
    var _a, _b, _c, _d, _e;
    return {
        id: item.rpid,
        nickName: (_a = item.member) === null || _a === void 0 ? void 0 : _a.uname,
        avatar: (_b = item.member) === null || _b === void 0 ? void 0 : _b.avatar,
        comment: (_c = item.content) === null || _c === void 0 ? void 0 : _c.message,
        like: item.like,
        createAt: item.ctime * 1000,
        location: ((_e = (_d = item.reply_control) === null || _d === void 0 ? void 0 : _d.location) === null || _e === void 0 ? void 0 : _e.startsWith("IP属地：")) ? item.reply_control.location.slice(5) : undefined
    };
}
async function getMusicComments(musicItem) {
    var _a, _b;
    const params = {
        type: 1,
        mode: 3,
        oid: musicItem.aid,
        plat: 1,
        web_location: 1315875,
        wts: Math.floor(Date.now() / 1000)
    };
    const w_rid = await getRid(params);
    const res = (await (axios_1.default.get("https://api.bilibili.com/x/v2/reply/wbi/main", {
        params: Object.assign(Object.assign({}, params), { w_rid })
    }))).data;
    const data = res.data.replies;
    const comments = [];
    for (let i = 0; i < data.length; ++i) {
        comments[i] = formatComment(data[i]);
        if ((_a = data[i].replies) === null || _a === void 0 ? void 0 : _a.length) {
            comments[i].replies = (_b = data[i]) === null || _b === void 0 ? void 0 : _b.replies.map(formatComment);
        }
    }
    return {
        isEnd: true,
        data: comments
    };
}
module.exports = {
    platform: "bilibili",
    appVersion: ">=0.0",
    version: "0.3.8-android.1",
    srcUrl: "https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/dist/bilibili/index.js",
    author: "猫头猫",
    userVariables: [{
        key: "SESSDATA",
        name: "SESSDATA（选填）",
        hint: "只填自己的 SESSDATA 值，勿填密码。此处可见，请勿分享。保存后搜「登录检查」，清空并保存可恢复游客搜索。",
    }],
    cacheControl: "no-store",
    primaryKey: ["id", "aid", "bvid", "cid"],
    hints: {
        importMusicSheet: [
            "bilibili 移动端：APP点击我的，空间，右上角分享，复制链接，浏览器打开切换桌面版网站，点击播放全部视频，复制链接",
            "bilibili H5/PC端：复制收藏夹URL，或者直接输入ID即可",
            "非公开收藏夹无法导入，编辑收藏夹改为公开即可",
            "导入时间和歌单大小有关，请耐心等待",
        ],
    },
    supportedSearchType: ["music", "album", "artist"],
    async search(keyword, page, type) {
        if (type === "music" && keyword === "登录检查") return checkSearchLogin(page);
        const diagnostic = biliDiagSearch(keyword, page, type);
        if (diagnostic) return diagnostic;
        if (type === "album" || type === "music") {
            return await searchAlbum(keyword, page, type);
        }
        if (type === "artist") {
            return await searchArtist(keyword, page);
        }
    },
    getMediaSource,
    async getAlbumInfo(albumItem) {
        var _a;
        const cidRes = await getCid(albumItem.bvid, albumItem.aid);
        const _ref2 = (_a = cidRes === null || cidRes === void 0 ? void 0 : cidRes.data) !== null && _a !== void 0 ? _a : {};
        const cid = _ref2.cid;
        const pages = _ref2.pages;
        let musicList;
        if (pages.length === 1) {
            musicList = [Object.assign(Object.assign({}, albumItem), { cid: cid })];
        }
        else {
            musicList = pages.map(function (_) {
                return Object.assign(Object.assign({}, albumItem), { cid: _.cid, title: _.part, duration: durationToSec(_.duration), id: _.cid });
            });
        }
        return {
            musicList,
        };
    },
    getArtistWorks,
    getTopLists,
    getTopListDetail,
    importMusicSheet,
    getMusicComments
};
