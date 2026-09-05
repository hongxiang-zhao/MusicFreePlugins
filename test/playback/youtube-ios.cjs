"use strict";
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const pluginPath = __dirname + '/../../ios/youtube.js';
const source = fs.readFileSync(pluginPath, 'utf8');
const ID = 'jNQXAC9IVRw';
const audioUrl = (suffix = '') => 'https://rr1.googlevideo.com/videoplayback?expire=4102444800&sig=a%2Fb%2Bc' + suffix;
const track = (itag, rate, extra = {}) => Object.assign({itag, bitrate: rate, mimeType: 'audio/mp4; codecs="mp4a.40.2"', url: audioUrl('&itag=' + itag)}, extra);
const player = (formats = [], extra = {}) => Object.assign({playabilityStatus: {status: 'OK'}, videoDetails: {videoId: ID}, streamingData: {adaptiveFormats: formats}}, extra);
const json = data => ({data});
function fixture(handler) {
  const calls = [];
  const axios = async config => {
    calls.push(config);
    return handler(config, calls);
  };
  axios.default = axios;
  const context = vm.createContext({module: {exports: {}}, require: name => {assert.equal(name, 'axios'); return axios;}, URL, console, Date, Math});
  vm.runInContext(source, context, {filename: pluginPath});
  return {api: context.module.exports, calls, get: expression => vm.runInContext(expression, context)};
}
function apiFixture(pr, fallback, manifest) {
  return fixture(config => {
    if (config.url.includes('/visitor_id?')) return json({responseContext: {visitorData: 'actual-server-visitor'}});
    if (config.url.includes('/player?')) return json(typeof pr === 'function' ? pr(config) : pr);
    if (config.url.includes('/watch?')) return json('var ytInitialPlayerResponse = ' + JSON.stringify(fallback || {playabilityStatus: {status: 'ERROR', reason: 'fallback unavailable'}}) + ';');
    if (manifest && config.method === 'get') return json(manifest);
    throw new Error('Unexpected request ' + config.url);
  });
}
const cases = [];
function test(name, fn) { cases.push([name, fn]); }

test('MusicFree metadata preserves platform and avoids signed source storage', () => {
  const f = fixture(() => {throw new Error('unexpected');});
  assert.equal(f.api.platform, 'Youtube');
  assert.equal(f.api.cacheControl, 'no-store');
  assert.equal(f.api.version, '0.1.2-ios.1');
  assert.equal(f.api.srcUrl, 'https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/youtube.js');
});
test('invalid video ID fails before network', async () => {
  const f = fixture(() => {throw new Error('unexpected');});
  await assert.rejects(f.api.getMediaSource({id: 'bad'}, 'standard'), /ID 无效/);
  assert.equal(f.calls.length, 0);
});
test('valid visitor and correct videoId/cpn/context supplied to fresh player', async () => {
  const f = apiFixture(player([track(140, 128000)]));
  const result = await f.api.getMediaSource({id: ID}, 'standard');
  assert.equal(f.calls.length, 2);
  for (const call of f.calls) assert.equal(call.timeout, 15000);
  const body = JSON.parse(f.calls[1].data);
  assert.equal(body.videoId, ID);
  assert.equal(body.video_id, undefined);
  assert.equal(body.context.client.visitorData, 'actual-server-visitor');
  assert.equal(body.context.client.clientName, 'VISIONOS');
  assert.match(body.cpn, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(new URL(result.url).searchParams.get('cpn'), body.cpn);
  assert.match(new URL(f.calls[1].url).searchParams.get('t'), /^[A-Za-z0-9_-]{12}$/);
  assert.ok(result.headers['user-agent']);
  assert.ok(result.url.includes('sig=a%2Fb%2Bc'));
});
test('single audio tier supports high/super quality', async () => {
  for (const quality of ['high', 'super']) {
    const f = apiFixture(player([track(140, 128000)]));
    assert.match((await f.api.getMediaSource({id: ID}, quality)).url, /itag=140/);
  }
});
test('bitrate maps low/standard/high/super and unknown gracefully', async () => {
  for (const [quality, expected] of [['low',139],['standard',140],['high',251],['super',251],['unknown',140]]) {
    const f = apiFixture(player([track(251, 160000), track(139, 48000), track(140, 128000)]));
    assert.equal(new URL((await f.api.getMediaSource({id:ID}, quality)).url).searchParams.get('itag'), String(expected));
  }
});
test('pure audio wins over video format carrying audioQuality', async () => {
  const f = apiFixture(player([track(137, 2000000,{mimeType:'video/mp4; codecs="avc1.640028"',audioQuality:'AUDIO_QUALITY_MEDIUM'}),track(140,128000)]));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=140/);
});
test('default audio language wins higher bitrate dubbed track', async () => {
  const f=apiFixture(player([track(251,180000,{audioTrack:{id:'de.1',audioIsDefault:false}}),track(140,128000,{audioTrack:{id:'en.1',audioIsDefault:true}})]));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=140/);
});
test('normal audio preferred to DRC duplicate', async () => {
  const f=apiFixture(player([track(251,180000,{isDrc:true}),track(140,128000)]));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=140/);
});
test('equal bitrate should prefer MP4 as intended by ranking', async () => {
  const f=apiFixture(player([track(140,128000),track(251,128000,{mimeType:'audio/webm; codecs="opus"'})]));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=140/);
});
test('encrypted cipher and n challenge skipped while usable audio survives', async () => {
  const encrypted=track(250,180000,{url:undefined,signatureCipher:'url='+encodeURIComponent(audioUrl())+'&s=encrypted&sp=sig'});
  const f=apiFixture(player([encrypted,track(251,170000,{url:audioUrl('&n=challenge')}),track(140,128000)]));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=140/);
});
test('pre-deciphered signatureCipher sig supported without damaging encoding', async () => {
  const f=apiFixture(player([track(140,128000,{url:undefined,signatureCipher:'url='+encodeURIComponent(audioUrl())+'&sig='+encodeURIComponent('abc/+')+'&sp=lsig'})]));
  const url=(await f.api.getMediaSource({id:ID},'standard')).url;
  assert.ok(url.includes('sig=a%2Fb%2Bc'));
  assert.equal(new URL(url).searchParams.get('lsig'),'abc/+');
});
test('DRM/expired URL rejected in favor of clear fresh track', async () => {
  const f=apiFixture(player([track(250,180000,{drmFamilies:['WIDEVINE']}),track(251,170000,{url:'https://rr1.googlevideo.com/videoplayback?expire=1'}),track(140,128000)]));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=140/);
});
test('mixed cpn rejected instead of silently serving mismatched session', async () => {
  const f=apiFixture(player([track(251,170000,{url:audioUrl('&cpn=wrong-session')}),track(140,128000)]));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=140/);
});
test('wrong returned video falls back to correct watch response', async () => {
  const f=apiFixture(player([track(251,170000)],{videoDetails:{videoId:'aqz-KE-bpKQ'}}),player([track(140,128000)]));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=140/);
  assert.equal(f.calls.length,3);
});
test('missing returned video ID cannot be accepted', async () => {
  const f=apiFixture(player([track(251,170000)],{videoDetails:{}}));
  await assert.rejects(f.api.getMediaSource({id:ID},'high'),/ID 不匹配/);
});
test('LOGIN_REQUIRED reason persists in exported error', async () => {
  const f=apiFixture({playabilityStatus:{status:'LOGIN_REQUIRED',reason:'Sign in to confirm you are not a bot'}});
  await assert.rejects(f.api.getMediaSource({id:ID},'standard'),/LOGIN_REQUIRED.*not a bot/);
});
test('session 403 and webpage timeout both retained without URL leakage', async () => {
  const f=fixture(config=>{ if(config.url.includes('visitor_id')) throw Object.assign(new Error('https://secret.invalid/?token=abc'),{response:{status:403}}); throw Object.assign(new Error('timeout'),{code:'ECONNABORTED'});});
  await assert.rejects(f.api.getMediaSource({id:ID},'standard'),error=>/HTTP 403/.test(error.message)&&/请求超时/.test(error.message)&&!error.message.includes('secret.invalid'));
});
test('playback sources never globally reused across subsequent calls', async () => {
  const f=apiFixture(player([track(140,128000)]));
  const a=await f.api.getMediaSource({id:ID},'standard'),b=await f.api.getMediaSource({id:ID},'standard');
  assert.equal(f.calls.filter(c=>c.url.includes('visitor_id')).length,2);
  assert.notEqual(new URL(a.url).searchParams.get('cpn'),new URL(b.url).searchParams.get('cpn'));
});
test('watch JSON parser tolerates quoted braces and window property assignment', async () => {
  const f=fixture(config=>{
    if(config.url.includes('/visitor_id')) throw new Error('offline');
    return json('window["ytInitialPlayerResponse"] = '+JSON.stringify(player([track(140,128000)],{videoDetails:{videoId:ID,title:'quoted } \\" { text'}}))+';');
  });
  assert.match((await f.api.getMediaSource({id:ID},'standard')).url,/itag=140/);
});
test('HLS relative audio URI default language preserves query signature', async () => {
  const p=player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}});
  const manifest='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="dub",NAME="Dub",DEFAULT=NO,URI="dub.m3u8"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="orig",NAME="Original",DEFAULT=YES,URI="../orig.m3u8?sig=a%2Fb%2Bc"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="dub",CODECS="avc1.64001f,mp4a.40.2"\ndub-video.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="orig",CODECS="avc1.64001f,mp4a.40.2"\norig-video.m3u8\n';
  const f=apiFixture(p,null,manifest);
  assert.equal((await f.api.getMediaSource({id:ID},'standard')).url,'https://manifest.googlevideo.com/orig.m3u8?sig=a%2Fb%2Bc');
});
test('HLS audio-only variant is selected over video', async () => {
  const p=player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}});
  const manifest='#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="avc1.64001f,mp4a.40.2"\nvideo.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"\naudio.m3u8\n';
  const f=apiFixture(p,null,manifest);
  assert.match((await f.api.getMediaSource({id:ID},'standard')).url,/audio\.m3u8$/);
});
test('HLS real media playlist accepted', async () => {
  const url='https://manifest.googlevideo.com/hls/audio.m3u8';
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:url}}),null,'#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nsegment.aac\n#EXT-X-ENDLIST\n');
  assert.equal((await f.api.getMediaSource({id:ID},'standard')).url,url);
});
test('HLS known silent video-only master must not become audio source', async () => {
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}}),null,'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="avc1.64001f"\nsilent.m3u8\n');
  await assert.rejects(f.api.getMediaSource({id:ID},'standard'),/没有|无可用/);
});
test('progressive muxed mp4 fallback accepted; silent video rejected', async () => {
  const f=apiFixture(player([],{streamingData:{formats:[track(137,2000000,{mimeType:'video/mp4; codecs="avc1.640028"'}),track(18,500000,{mimeType:'video/mp4; codecs="avc1.42001E, mp4a.40.2"'})]}}));
  assert.match((await f.api.getMediaSource({id:ID},'standard')).url,/itag=18/);
});
function searchResponse(id,token,continuation=false){
  const items=[{videoRenderer:{videoId:id,title:{runs:[{text:id}]},ownerText:{simpleText:'author'},thumbnail:{thumbnails:[{url:'https://i.ytimg.com/a'}]}}}];
  if(token)items.push({continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token}}}});
  return continuation?{onResponseReceivedCommands:[{appendContinuationItemsAction:{continuationItems:items}}]}:{contents:{twoColumnSearchResultsRenderer:{primaryContents:{sectionListRenderer:{contents:[{itemSectionRenderer:{contents:items}}]}}}}};
}
test('search page 2 uses continuation action and correct terminal state', async () => {
  const f=fixture(config=>JSON.parse(config.data).continuation?json(searchResponse('abcdefghijk',null,true)):json(searchResponse(ID,'token2')));
  const p1=await f.api.search('query',1,'music'),p2=await f.api.search('query',2,'music'),p3=await f.api.search('query',3,'music');
  assert.equal(p1.isEnd,false);assert.equal(p2.data[0].id,'abcdefghijk');assert.equal(p2.isEnd,true);assert.equal(p3.data.length,0);assert.equal(f.calls.length,2);
  assert.equal(JSON.parse(f.calls[1].data).continuation,'token2');
});
test('new search query does not reuse another continuation', async () => {
  const f=fixture(()=>json(searchResponse(ID,'token')));
  await f.api.search('first',1,'music');await f.api.search('second',1,'music');
  assert.equal(JSON.parse(f.calls[1].data).query,'second');assert.equal(JSON.parse(f.calls[1].data).continuation,undefined);
});
test('search repeating the same numbered page should not advance cursor', async () => {
  const f=fixture(config=>{
    const b=JSON.parse(config.data);
    return json(!b.continuation?searchResponse(ID,'p2'):b.continuation==='p2'?searchResponse('abcdefghijk','p3',true):searchResponse('12345678901',null,true));
  });
  await f.api.search('repeat',1,'music');const a=await f.api.search('repeat',2,'music'),b=await f.api.search('repeat',2,'music');
  assert.equal(b.data[0].id,a.data[0].id);
});

test('iOS every quality rejects WebM/Opus before bitrate ranking', async () => {
  for (const quality of ['low','standard','high','super']) {
    const f=apiFixture(player([track(251,256000,{mimeType:'audio/webm; codecs="opus"'}),track(250,64000,{mimeType:'audio/webm; codecs="opus"'}),track(140,128000)]));
    assert.match((await f.api.getMediaSource({id:ID},quality)).url,/itag=140/);
  }
});
test('iOS rejects Opus in MP4 and unspecified MP4 codecs', async () => {
  const f=apiFixture(player([track(251,256000,{mimeType:'audio/mp4; codecs="opus"'}),track(250,240000,{mimeType:'audio/mp4'}),track(140,128000)]));
  assert.match((await f.api.getMediaSource({id:ID},'super')).url,/itag=140/);
});
test('iOS keeps AAC-only selection even when the default track is Opus', async () => {
  const f=apiFixture(player([track(251,256000,{mimeType:'audio/webm; codecs="opus"',audioTrack:{id:'en.1',audioIsDefault:true}}),track(140,128000,{audioTrack:{id:'en.1',audioIsDefault:false}})]));
  assert.match((await f.api.getMediaSource({id:ID},'super')).url,/itag=140/);
});
test('iOS only WebM source falls back to usable webpage AAC', async () => {
  const f=apiFixture(player([track(251,256000,{mimeType:'audio/webm; codecs="opus"'})]),player([track(140,128000)]));
  assert.match((await f.api.getMediaSource({id:ID},'super')).url,/itag=140/);
  assert.equal(f.calls.length,3);
});
test('iOS only WebM without fallback reports AAC incompatibility', async () => {
  const f=apiFixture(player([track(251,256000,{mimeType:'audio/webm; codecs="opus"'})]));
  await assert.rejects(f.api.getMediaSource({id:ID},'high'),/无可用 iOS AAC.*WebM\/Opus/);
});
test('iOS muxed MP4 AAC survives while WebM and FLV alternatives are rejected', async () => {
  const f=apiFixture(player([],{streamingData:{formats:[track(43,300000,{mimeType:'video/webm; codecs="vp8,vorbis"'}),track(5,200000,{mimeType:'video/x-flv; codecs="avc1.42001E,mp4a.40.2"'}),track(18,500000,{mimeType:'video/mp4; codecs="avc1.42001E,mp4a.40.2"'})]}}));
  assert.match((await f.api.getMediaSource({id:ID},'high')).url,/itag=18/);
});
test('iOS does not return bare DASH MPD', async () => {
  const f=apiFixture(player([],{streamingData:{dashManifestUrl:'https://manifest.googlevideo.com/api/manifest/dash/manifest.mpd'}}));
  await assert.rejects(f.api.getMediaSource({id:ID},'high'),/无可用 iOS AAC/);
});
test('iOS HLS ignores higher bitrate Opus audio variant', async () => {
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}}),null,'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=256000,CODECS="opus"\nopus.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"\naac.m3u8\n');
  assert.match((await f.api.getMediaSource({id:ID},'super')).url,/aac\.m3u8$/);
});
test('iOS HLS unlabelled default Opus group does not beat linked AAC group', async () => {
  const manifest='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="opus",DEFAULT=YES,URI="opus.m3u8"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",DEFAULT=NO,URI="aac.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2560000,CODECS="vp09.00.10.08,opus",AUDIO="opus"\nv1.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2560000,CODECS="avc1.64001f,mp4a.40.2",AUDIO="aac"\nv2.m3u8\n';
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}}),null,manifest);
  assert.match((await f.api.getMediaSource({id:ID},'super')).url,/aac\.m3u8$/);
});
test('iOS HLS without group CODECS or a linking variant is rejected', async () => {
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}}),null,'#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",DEFAULT=YES,URI="unknown.m3u8"\n');
  await assert.rejects(f.api.getMediaSource({id:ID},'standard'),/没有可确认的 iOS AAC/);
});
test('iOS HLS does not return a silent child when external audio URL is invalid', async () => {
  const manifest='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",DEFAULT=YES,URI="https://wrong.example/audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="avc1.64001f,mp4a.40.2",AUDIO="audio"\nsilent-video.m3u8\n';
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}}),null,manifest);
  await assert.rejects(f.api.getMediaSource({id:ID},'standard'),/没有可确认的 iOS AAC/);
});
test('iOS HLS AAC muxed fallback preserves URL and headers', async () => {
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}}),null,'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="avc1.64001f,mp4a.40.2"\nvideo.m3u8?sig=a%2Fb%2Bc\n');
  const result=await f.api.getMediaSource({id:ID},'standard');
  assert.equal(result.url,'https://manifest.googlevideo.com/hls/video.m3u8?sig=a%2Fb%2Bc');
  assert.ok(result.headers['user-agent']);
});
test('iOS bare HLS unknown TS segments are rejected conservatively', async () => {
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/audio.m3u8'}}),null,'#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nunknown.ts\n#EXT-X-ENDLIST\n');
  await assert.rejects(f.api.getMediaSource({id:ID},'standard'),/没有可确认的 iOS AAC/);
});
test('iOS HLS codec group conflicting Opus and AAC is rejected', async () => {
  const manifest='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="conflict",URI="ambiguous.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="avc1.64001f,mp4a.40.2",AUDIO="conflict"\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="vp09.00.10.08,opus",AUDIO="conflict"\nb.m3u8\n';
  const f=apiFixture(player([],{streamingData:{hlsManifestUrl:'https://manifest.googlevideo.com/hls/master.m3u8'}}),null,manifest);
  await assert.rejects(f.api.getMediaSource({id:ID},'super'),/没有可确认的 iOS AAC/);
});

(async()=>{
  let passed=0;
  for(const [name,fn]of cases){try{await fn();console.log('PASS '+name);passed++;}catch(error){console.error('FAIL '+name+'\n  '+error.message);}}
  console.log(passed+'/'+cases.length+' passed');process.exitCode=passed===cases.length?0:1;
})();
