/**
 * MusicFree-ios Youtube playback repair, 0.1.2-ios.1.
 * Based on maotoumao/MusicFreePlugins (Youtube 0.0.1, author 猫头猫).
 * Modified 2026-09-05. Released under GNU GPL v3; no warranty.
 * License: https://github.com/maotoumao/MusicFreePlugins/blob/v0.1/LICENSE
 * VISIONOS request protocol checked against TeamNewPipe/NewPipeExtractor dev:
 * YoutubeStreamHelper.java / ClientsConstants.java, 2026-09-05.
 * No external parsing server, account cookies, Node APIs or extra dependencies.
 * iOS adaptation: use AAC in MP4 or AAC HLS for AVPlayer, before quality ranking.
 * Explicit iOS build: the target fork reports android in env.os/process.platform.
 */
"use strict";

const axiosModule = require("axios");
const axios = axiosModule.default || axiosModule;
const TIMEOUT = 15000;
const WEB_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const VISION_UA = "com.google.visionos.youtube/1.04(RealityDevice17,1; U; CPU visionOS 26_6_0 like Mac OS X; US)";
const searchStates = Object.create(null);

function textOf(value) {
    if (typeof value === "string") return value;
    if (!value) return "";
    return value.simpleText || (value.runs || []).map(function (run) { return run.text || ""; }).join("");
}

function shortReason(value) {
    // Do not put signed media URLs, visitor IDs or network configuration in logs.
    return String(value || "未知错误").replace(/https?:\/\/\S+/gi, "[URL]").replace(/[\r\n]+/g, " ").slice(0, 220);
}

async function request(config, stage) {
    try {
        return await axios(Object.assign({ timeout: TIMEOUT }, config));
    } catch (error) {
        const status = error && error.response && error.response.status;
        const code = error && error.code;
        throw new Error(stage + (status ? " HTTP " + status : code === "ECONNABORTED" || code === "ETIMEDOUT" ? " 请求超时" : " 网络请求失败"));
    }
}

async function postJSON(url, body, headers, stage) {
    const response = await request({
        method: "post", url: url, headers: Object.assign({ "content-type": "application/json" }, headers),
        data: JSON.stringify(body), responseType: "json"
    }, stage);
    let data = response.data;
    if (typeof data === "string") {
        try { data = JSON.parse(data.replace(/^\)\]\}'\s*/, "")); }
        catch (_) { throw new Error(stage + " 返回了非 JSON 内容"); }
    }
    if (!data || typeof data !== "object") throw new Error(stage + " 返回为空");
    if (data.error) throw new Error(stage + "：" + shortReason(data.error.message || data.error.code));
    return data;
}

function formatMusicItem(item) {
    const thumbnails = item.thumbnail && item.thumbnail.thumbnails || [];
    return {
        id: item.videoId,
        title: textOf(item.title),
        artist: textOf(item.ownerText || item.longBylineText || item.shortBylineText),
        artwork: thumbnails.length ? thumbnails[thumbnails.length - 1].url : undefined
    };
}

function collectSearch(contents, output) {
    (contents || []).forEach(function (item) {
        if (item.videoRenderer && item.videoRenderer.videoId) output.items.push(formatMusicItem(item.videoRenderer));
        if (item.itemSectionRenderer) collectSearch(item.itemSectionRenderer.contents, output);
        if (item.richItemRenderer && item.richItemRenderer.content) collectSearch([item.richItemRenderer.content], output);
        const endpoint = item.continuationItemRenderer && item.continuationItemRenderer.continuationEndpoint;
        if (endpoint && endpoint.continuationCommand) output.token = endpoint.continuationCommand.token;
    });
}

async function search(query, page, type) {
    if (type !== "music") return { isEnd: true, data: [] };
    query = String(query || "");
    page = Number(page) || 1;
    const state = page > 1 ? searchStates[query] : { tokens: Object.create(null) };
    if (page > 1 && (!state || !state.tokens[page])) return { isEnd: true, data: [] };
    if (state.lastPage === page) return state.lastResult;
    const body = {
        context: {
            client: { clientName: "WEB", clientVersion: "2.20260708.00.00", hl: "zh-CN", gl: "US", utcOffsetMinutes: 0 },
            user: { lockedSafetyMode: false }, request: { useSsl: true, internalExperimentFlags: [] }
        }
    };
    if (page > 1) body.continuation = state.tokens[page];
    else body.query = query;
    const result = await postJSON("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", body,
        { "user-agent": WEB_UA }, "YouTube 搜索");
    const output = { items: [], token: undefined };
    const main = result.contents && (result.contents.twoColumnSearchResultsRenderer || result.contents.singleColumnSearchResultsRenderer);
    const primary = main && (main.primaryContents || main);
    if (primary && primary.sectionListRenderer) collectSearch(primary.sectionListRenderer.contents, output);
    // Page 2+ uses appendContinuationItemsAction, not the first-page contents tree.
    (result.onResponseReceivedCommands || []).concat(result.onResponseReceivedActions || [], result.onResponseReceivedEndpoints || []).forEach(function (command) {
        const action = command.appendContinuationItemsAction || command.reloadContinuationItemsCommand;
        if (action) collectSearch(action.continuationItems, output);
    });
    if (result.continuationContents && result.continuationContents.sectionListContinuation) {
        const section = result.continuationContents.sectionListContinuation;
        collectSearch(section.contents, output);
        const next = (section.continuations || []).find(function (it) { return it.nextContinuationData; });
        if (next) output.token = next.nextContinuationData.continuation;
    }
    // Bound only the pagination state; never cache signed playback URLs.
    if (!searchStates[query] && Object.keys(searchStates).length >= 8) delete searchStates[Object.keys(searchStates)[0]];
    state.tokens[page + 1] = output.token;
    const pageKeys = Object.keys(state.tokens).map(Number).sort(function (a, b) { return a - b; });
    while (pageKeys.length > 100) delete state.tokens[pageKeys.shift()];
    const seen = Object.create(null);
    const pageResult = { isEnd: !output.token, data: output.items.filter(function (item) {
        if (seen[item.id]) return false;
        seen[item.id] = true;
        return true;
    }) };
    state.lastPage = page;
    state.lastResult = pageResult;
    searchStates[query] = state;
    return pageResult;
}

function nonce(length) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let result = "";
    for (let i = 0; i < length; i++) result += alphabet[Math.floor(Math.random() * alphabet.length)];
    return result;
}

function clientContext() {
    return {
        client: {
            clientName: "VISIONOS", clientVersion: "1.04", clientScreen: "WATCH", platform: "MOBILE",
            deviceMake: "Apple", deviceModel: "RealityDevice17,1", osName: "visionOS", osVersion: "26.6.0.23O770",
            hl: "en", gl: "US", utcOffsetMinutes: 0
        },
        request: { internalExperimentFlags: [], useSsl: true }, user: { lockedSafetyMode: false }
    };
}

async function visionPlayer(videoId) {
    const context = clientContext();
    const headers = { "user-agent": VISION_UA, "X-Goog-Api-Format-Version": "2" };
    // A fresh, real visitor ID is required; do not fabricate it or reuse an IP-bound session indefinitely.
    const visitor = await postJSON("https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false",
        { context: context }, headers, "YouTube 会话");
    const visitorData = visitor.responseContext && visitor.responseContext.visitorData;
    if (typeof visitorData !== "string" || !visitorData) throw new Error("YouTube 未返回 visitorData");
    context.client.visitorData = visitorData;
    const cpn = nonce(16);
    const player = await postJSON("https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false&t=" + nonce(12) + "&id=" + videoId,
        { context: context, videoId: videoId, cpn: cpn, contentCheckOk: true, racyCheckOk: true }, headers, "YouTube 播放接口");
    return { player: player, cpn: cpn, headers: { "user-agent": VISION_UA } };
}

function parseAssignedJSON(html, marker) {
    let from = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
        const index = html.indexOf(marker, from);
        if (index < 0) break;
        from = index + marker.length;
        const tail = html.slice(from, from + 60);
        const assignment = /^(?:["']\])?\s*=\s*\{/.exec(tail);
        if (!assignment) continue;
        const start = from + assignment[0].lastIndexOf("{");
        let depth = 0, inString = false, escaped = false;
        for (let i = start; i < html.length; i++) {
            const char = html[i];
            if (inString) {
                if (escaped) escaped = false;
                else if (char === "\\") escaped = true;
                else if (char === '"') inString = false;
            } else if (char === '"') inString = true;
            else if (char === "{") depth++;
            else if (char === "}" && --depth === 0) {
                try { return JSON.parse(html.slice(start, i + 1)); } catch (_) { break; }
            }
        }
    }
    return null;
}

async function watchPlayer(videoId) {
    const headers = { "user-agent": WEB_UA, referer: "https://www.youtube.com/" };
    const response = await request({ method: "get", url: "https://www.youtube.com/watch?v=" + videoId + "&hl=en",
        headers: headers, responseType: "text" }, "YouTube 网页备用接口");
    const player = parseAssignedJSON(String(response.data || ""), "ytInitialPlayerResponse");
    if (!player) throw new Error("YouTube 网页未包含播放器数据（可能需要登录或验证）");
    return { player: player, cpn: null, headers: headers };
}

function checkedPlayer(player, videoId) {
    const status = player && player.playabilityStatus;
    if (!status || status.status !== "OK") {
        const renderer = status && status.errorScreen && status.errorScreen.playerErrorMessageRenderer;
        const reason = status && (status.reason || textOf(renderer && renderer.reason) || (status.messages || []).join("; "));
        throw new Error("YouTube " + (status && status.status || "NO_STATUS") + "：" + shortReason(reason));
    }
    if (!player.videoDetails || player.videoDetails.videoId !== videoId) throw new Error("YouTube 返回的视频 ID 不匹配");
    if (!player.streamingData) throw new Error("YouTube 返回 OK 但没有播放地址");
    return player.streamingData;
}

function mediaURL(value, base) {
    try {
        const url = base ? new URL(value, base) : new URL(value);
        const host = url.hostname.toLowerCase();
        if (url.protocol !== "https:" || url.username || url.password) return null;
        if (!(host === "googlevideo.com" || host.endsWith(".googlevideo.com") || host === "youtube.com" || host.endsWith(".youtube.com"))) return null;
        // n must be transformed by YouTube's JS player. Removing it invalidates the URL.
        if (url.searchParams.has("n") || /\/n\//.test(url.pathname)) return null;
        return url;
    } catch (_) { return null; }
}

function appendParameter(url, key, value) {
    // Do not reserialize a signed query string (percent encoding and order must stay intact).
    const fragmentIndex = url.indexOf("#");
    const base = fragmentIndex < 0 ? url : url.slice(0, fragmentIndex);
    return base + (base.indexOf("?") < 0 ? "?" : "&") + encodeURIComponent(key) + "=" + encodeURIComponent(value);
}

function formatURL(format, cpn) {
    if (format.drmFamilies && format.drmFamilies.length || format.drmTrackType) return null;
    let raw = format.url;
    if (!raw && (format.signatureCipher || format.cipher)) {
        const fields = new URL("https://www.youtube.com/?" + (format.signatureCipher || format.cipher)).searchParams;
        if (fields.get("s")) return null; // Encrypted signature needs an actual JS decipherer.
        raw = fields.get("url");
        const signature = fields.get("sig") || fields.get("signature");
        if (raw && signature) raw = appendParameter(raw, fields.get("sp") || "signature", signature);
    }
    const parsed = raw && mediaURL(raw);
    if (!parsed) return null;
    const expire = Number(parsed.searchParams.get("expire"));
    if (expire && expire * 1000 <= Date.now() + 30000) return null;
    if (cpn && !parsed.searchParams.has("cpn")) raw = appendParameter(raw, "cpn", cpn);
    if (cpn && parsed.searchParams.has("cpn") && parsed.searchParams.get("cpn") !== cpn) return null;
    return raw;
}

function defaultAudioTrack(formats) {
    const defaults = formats.filter(function (it) { return it.audioTrack && it.audioTrack.audioIsDefault; });
    if (defaults.length) return defaults;
    const unlabelled = formats.filter(function (it) { return !it.audioTrack; });
    if (unlabelled.length) return unlabelled;
    if (!formats.length) return formats;
    const firstId = formats[0].audioTrack && formats[0].audioTrack.id;
    return formats.filter(function (it) { return it.audioTrack && it.audioTrack.id === firstId; });
}

function bitrate(format) {
    return Number(format.averageBitrate || format.bitrate) || 0;
}

function codecList(value) {
    const match = /\bcodecs\s*=\s*["']([^"']+)["']/i.exec(value || "");
    return (match ? match[1] : value || "").split(",").map(function (codec) {
        return codec.trim().toLowerCase();
    }).filter(Boolean);
}

function hasAAC(codecs) {
    return codecs.some(function (codec) { return /^mp4a\.40\.[0-9]+$/.test(codec); });
}

function onlyAAC(codecs) {
    return codecs.length > 0 && codecs.every(function (codec) { return /^mp4a\.40\.[0-9]+$/.test(codec); });
}

function compatibleMuxedCodecs(codecs) {
    return hasAAC(codecs) && codecs.every(function (codec) {
        return /^mp4a\.40\.[0-9]+$/.test(codec) || /^(avc[13]|hvc1|hev1)\./.test(codec);
    });
}

function iosAudioFormat(format) {
    // AAC must be selected BEFORE bitrate or language preferences; AVPlayer cannot
    // reliably consume the upstream plugin's WebM/Opus URLs on the target iOS app.
    return /^audio\/(mp4|x-m4a)(?:\s*;|$)/i.test(format.mimeType || "") &&
        onlyAAC(codecList(format.mimeType));
}

function chooseAudio(formats, quality) {
    let choices = defaultAudioTrack(formats);
    const natural = choices.filter(function (it) { return !it.isDrc; });
    if (natural.length) choices = natural;
    choices = choices.slice().sort(function (a, b) {
        return bitrate(a) - bitrate(b);
    });
    if (!choices.length) return null;
    // Select by AUDIO bitrate. High/super use the best available track; never return undefined for a missing tier.
    if (quality === "low" || quality === "standard" || !["high", "super"].includes(quality)) {
        const target = quality === "low" ? 64000 : 128000;
        const fitting = choices.filter(function (it) { return bitrate(it) <= target * 1.08; });
        return fitting.length ? fitting[fitting.length - 1] : choices[0];
    }
    return choices[choices.length - 1];
}

function hlsAttributes(line) {
    const result = Object.create(null);
    const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let match;
    while ((match = pattern.exec(line))) result[match[1]] = match[2].replace(/^"|"$/g, "");
    return result;
}

async function hlsSource(raw, headers, quality) {
    const master = mediaURL(raw);
    if (!master) throw new Error("HLS 地址需要额外签名或无效");
    const response = await request({ method: "get", url: raw, headers: headers, responseType: "text" }, "YouTube HLS 播放列表");
    const content = String(response.data || "").trim();
    if (content.indexOf("#EXTM3U") !== 0) throw new Error("HLS 接口未返回播放列表");
    const lines = content.split(/\r?\n/).map(function (line) { return line.trim(); });
    let audio = [], variants = [];
    lines.forEach(function (line, index) {
        if (line.indexOf("#EXT-X-MEDIA:") === 0) {
            const attrs = hlsAttributes(line);
            if (attrs.TYPE === "AUDIO" && attrs.URI) audio.push(attrs);
        }
        if (line.indexOf("#EXT-X-STREAM-INF:") === 0) {
            const attrs = hlsAttributes(line);
            let next = index + 1;
            while (next < lines.length && !lines[next]) next++;
            if (lines[next] && lines[next][0] !== "#") {
                attrs.URI = lines[next];
                variants.push(attrs);
            }
        }
    });
    function usable(attrs) {
        const parsed = mediaURL(attrs.URI, raw);
        if (!parsed || !/\.m3u8$/i.test(parsed.pathname)) return false;
        attrs.resolved = parsed.href;
        return true;
    }
    // CODECS normally lives on EXT-X-STREAM-INF, not on EXT-X-MEDIA.
    // Keep the complete groups to distinguish external audio from in-band audio.
    const externalGroups = audio.map(function (it) { return it["GROUP-ID"]; });
    audio = audio.filter(function (it) {
        if (!usable(it)) return false;
        if (it.CODECS) return onlyAAC(codecList(it.CODECS));
        const references = variants.filter(function (variant) { return variant.AUDIO === it["GROUP-ID"]; });
        return references.length > 0 && references.every(function (variant) {
            const codecs = codecList(variant.CODECS);
            return hasAAC(codecs) && !codecs.some(function (codec) { return /^(opus|vorbis|ac-3|ec-3|flac|alac)(?:\.|$)/.test(codec); });
        });
    });
    if (audio.length) {
        const preferred = audio.filter(function (it) { return it.DEFAULT === "YES"; });
        const auto = audio.filter(function (it) { return it.AUTOSELECT === "YES"; });
        return { url: (preferred[0] || auto[0] || audio[0]).resolved, headers: headers };
    }
    variants = variants.filter(usable);
    // A child video playlist does not inherit an external audio group's URI.
    const inBand = variants.filter(function (it) { return externalGroups.indexOf(it.AUDIO) < 0; });
    const audioOnly = inBand.filter(function (it) { return onlyAAC(codecList(it.CODECS)); });
    if (audioOnly.length) {
        const selected = chooseAudio(audioOnly.map(function (it) { return { url: it.resolved, mimeType: "audio/mp4", bitrate: Number(it["AVERAGE-BANDWIDTH"] || it.BANDWIDTH) }; }), quality);
        return { url: selected.url, headers: headers };
    }
    // Without an audio-only rendition, accept only a variant explicitly containing audio.
    const muxed = inBand.filter(function (it) { return compatibleMuxedCodecs(codecList(it.CODECS)); })
        .sort(function (a, b) { return Number(a.BANDWIDTH || 0) - Number(b.BANDWIDTH || 0); });
    if (muxed.length) return { url: muxed[0].resolved, headers: headers };
    const segments = lines.filter(function (line) { return line && line[0] !== "#"; });
    // A bare media playlist has no CODECS declaration. Only accept an explicitly
    // AAC segment list; .ts/.m4s alone cannot tell us whether the audio is Opus.
    const explicitAAC = segments.length > 0 && segments.every(function (line) {
        const segment = mediaURL(line, raw);
        return segment && /\.aac$/i.test(segment.pathname);
    });
    if (!variants.length && !externalGroups.length && explicitAAC && /\.m3u8$/i.test(master.pathname) && lines.some(function (line) { return line.indexOf("#EXTINF:") === 0; })) {
        return { url: raw, headers: headers };
    }
    throw new Error("HLS 没有可确认的 iOS AAC 音频播放列表");
}

async function sourceFromPlayer(result, videoId, quality) {
    const data = checkedPlayer(result.player, videoId);
    const all = (data.adaptiveFormats || []).concat(data.formats || []);
    const audio = all.filter(iosAudioFormat).map(function (format) {
        const url = formatURL(format, result.cpn);
        return url ? Object.assign({}, format, { url: url }) : null;
    }).filter(Boolean);
    const selected = chooseAudio(audio, quality);
    if (selected) return { url: selected.url, headers: result.headers };
    if (data.hlsManifestUrl) {
        try { return await hlsSource(data.hlsManifestUrl, result.headers, quality); }
        catch (error) {
            result.hlsError = shortReason(error.message);
        }
    }
    // A progressive video is usable only if it explicitly contains an audio codec.
    const muxed = (data.formats || []).filter(function (it) {
        return /^video\/mp4(?:\s*;|$)/i.test(it.mimeType || "") && compatibleMuxedCodecs(codecList(it.mimeType));
    }).map(function (format) {
        const url = formatURL(format, result.cpn);
        return url ? Object.assign({}, format, { url: url }) : null;
    }).filter(Boolean).sort(function (a, b) { return bitrate(a) - bitrate(b); });
    if (muxed.length) return { url: muxed[0].url, headers: result.headers };
    throw new Error(result.hlsError || "无可用 iOS AAC 音轨：可能仅有 WebM/Opus，或地址需要 JS 签名、n 解密及额外会话验证");
}

async function getMediaSource(musicItem, quality) {
    const videoId = String(musicItem && musicItem.id || "");
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw new Error("YouTube 视频 ID 无效，请重新搜索该歌曲");
    const errors = [];
    try { return await sourceFromPlayer(await visionPlayer(videoId), videoId, quality); }
    catch (error) { errors.push("播放接口：" + shortReason(error.message)); }
    try { return await sourceFromPlayer(await watchPlayer(videoId), videoId, quality); }
    catch (error) { errors.push("网页备用：" + shortReason(error.message)); }
    throw new Error("YouTube 播放失败（" + videoId + "）。" + errors.join("；"));
}

module.exports = {
    platform: "Youtube",
    author: "猫头猫 / iOS 本地播放修复",
    version: "0.1.2-ios.1",
    srcUrl: "https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/youtube.js",
    supportedSearchType: ["music"],
    cacheControl: "no-store",
    search: search,
    getMediaSource: getMediaSource
};
