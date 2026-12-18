const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const source = fs.readFileSync(__dirname + '/../../dist/bilibili/index.js', 'utf8');
const bvid = 'BV1test12345';
const base = 'https://primary.bilivideo.com/a.m4s?deadline=1&sign=%2Fab%3D&n=one+two';
const backup = 'https://backup.bilivideo.com/a.m4s?deadline=1&sign=%2Fab%3D&n=one+two';
const video = (extra={}) => ({bvid,aid:42,cid:101,pages:[{page:1,cid:101,part:'one'},{page:2,cid:202,part:'two'}],...extra});
const audio = (url=base,extra={}) => ({dash:{audio:[{baseUrl:url,bandwidth:100}]},...extra});
const envelope = data => ({data:{code:0,data}});
const html = (v=video(),p=audio(),extra='') => ({data:`<script>window.__INITIAL_STATE__=${JSON.stringify({videoData:v})};</script><script>window.__playinfo__=${JSON.stringify({code:0,data:p})};</script>${extra}`});
const failHTTP = status => { throw {response:{status}}; };
const nav = {data:{code:-101,data:{wbi_img:{img_url:'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',sub_url:'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'}}}};
const media200 = {status: 200, headers: {'content-type': 'audio/mp4'}};
const forbidden = {status: 403, headers: {'content-type': 'text/html'}};
function lowerHeaders(headers) {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
}
function fixture(get, probe = () => media200) {
  const calls=[],logs=[],module={exports:{}};
  const axios={
    get:async(url,config)=>{calls.push({method:'GET',url,config}); if(url.endsWith('/view'))throw Error('FORBIDDEN OLD VIEW'); return get ? get(url,config) : failHTTP(412);}
  };
  axios.default=axios;
  class ProbeXHR {
    constructor() {
      this.headers = {};
      this.withCredentials = true;
    }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(key, value) { this.headers[key.toLowerCase()] = value; }
    getResponseHeader(key) { return this.reply.headers[key.toLowerCase()] || null; }
    abort() { this.abortedAt = this.readyState; }
    send() {
      calls.push({method: this.method, url: this.url, xhr: this});
      this.reply = probe(this);
      this.status = this.reply.status;
      this.readyState = 2;
      this.onreadystatechange();
      if (!this.abortedAt) this.readyState = 4;
    }
  }
  const modules = {
    axios,
    he: {decode: text => text},
    dayjs: {unix: () => ({format: () => '2026-01-01'})},
    'crypto-js': {MD5: text => crypto.createHash('md5').update(text).digest('hex')},
    cheerio: {load() { throw Error('unexpected cheerio'); }},
  };
  const context=vm.createContext({module,exports:module.exports,URL,XMLHttpRequest:ProbeXHR,setTimeout,clearTimeout,
    console:{log:(...args)=>logs.push(args.join(' '))},
    require:name=>modules[name]
  });
  vm.runInContext(source,context);
  return {plugin:module.exports,context,calls,logs};
}
const isPage = u => u.startsWith('https://www.bilibili.com/video/');
const isLegacy = u => u.endsWith('/x/player/playurl');
const getCalls = f => f.calls.filter(c=>c.method==='GET' && !c.xhr);
let passed=0,failed=0;
async function run(name,fn){try{await fn();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+'\n'+e.stack);}}
(async()=>{
  await run('embedded page audio resolves with every API blocked and no old view call',async()=>{
    const f=fixture(u=>isPage(u)?html():failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,base);
    assert.equal(getCalls(f).length,1);
  });
  await run('metadata-only page uses legacy playurl with extracted CID',async()=>{
    const f=fixture((u,c)=>isPage(u)?html(video(),null):isLegacy(u)?(assert.equal(c.params.cid,101),envelope(audio())):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid},'standard')).url,base);
    assert.equal(getCalls(f).length,2);
  });
  await run('page HTTP412 falls back through pagelist to legacy playurl',async()=>{
    const f=fixture((u,c)=>isPage(u)?failHTTP(412):u.endsWith('/pagelist')?envelope([{page:1,cid:303}]):isLegacy(u)?(assert.equal(c.params.cid,303),envelope(audio())):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,base);
    assert.equal(getCalls(f).length,3);
  });
  await run('legacy HTTP412 falls back to logged-out nav and correctly signed WBI playurl',async()=>{
    const table=[46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
    const concat='7cd084941338484aae1ad9425b84077c4932caff0ff746eab6f01bf08b70ac45';
    const mix=table.map(i=>concat[i]).join('').slice(0,32);
    const f=fixture((u,c)=>{
      if(isPage(u))return html(video(),null);
      if(isLegacy(u))return failHTTP(412);
      if(u.endsWith('/nav'))return nav;
      if(u.endsWith('/wbi/playurl')) {
        const p=c.params;
        assert.equal(p.bvid,bvid);assert.equal(p.cid,'101');assert.equal(p.fnval,'16');
        assert(Math.abs(Number(p.wts)-Date.now()/1000)<2);
        const query=Object.keys(p).filter(k=>k!=='w_rid').sort().map(k=>encodeURIComponent(k)+'='+encodeURIComponent(p[k])).join('&');
        assert.equal(p.w_rid,crypto.createHash('md5').update(query+mix).digest('hex'));
        return envelope(audio());
      }
      return failHTTP(412);
    });
    assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,base);
    assert.equal(getCalls(f).length,4);
  });
  await run('balanced JSON parser handles braces, escaped quotes and script suffix without eval',async()=>{
    const f=fixture();
    const state={videoData:video({title:'String } { [ ] \\" and quote " here'})};
    f.context.input=`<script>window.__INITIAL_STATE__=${JSON.stringify(state)};globalThis.executed=true;</script>`;
    assert.equal(vm.runInContext('biliReadJsonAssignment(input,"__INITIAL_STATE__").videoData.title',f.context),state.videoData.title);
    assert.equal(f.context.executed,undefined);
    for(const bad of ['window.__INITIAL_STATE__={','window.__INITIAL_STATE__={x:1};globalThis.executed=true','window.__INITIAL_STATE__=(globalThis.executed=true,{})']){
      f.context.input=bad;assert.equal(vm.runInContext('biliReadJsonAssignment(input,"__INITIAL_STATE__")',f.context),null);assert.equal(f.context.executed,undefined);
    }
  });
  await run('missing or malformed initial-state JSON falls back safely',async()=>{
    for(const body of ['<html>no scripts</html>','<script>window.__INITIAL_STATE__={broken</script>']){
      const f=fixture(u=>isPage(u)?{data:body}:u.endsWith('/pagelist')?envelope([{cid:101,page:1}]):isLegacy(u)?envelope(audio()):failHTTP(412));
      assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,base);
    }
  });
  await run('page verification/login/unavailable/paid stop before APIs and CDN',async()=>{
    const responses=[
      html(video(),audio(),'<script>window._riskdata_={"v_voucher":"required"};</script>'),
      {data:'<script>window.__INITIAL_STATE__={"error":{"trueCode":-403}}</script>'},
      {data:'<script>window.__INITIAL_STATE__={"error":{"trueCode":-404}}</script>'},
      html(video({is_upower_exclusive:true})),html(video({rights:{pay:1}})),html(video({rights:{ugc_pay:1}}))
    ];
    for(const response of responses){
      const f=fixture(u=>isPage(u)?response:envelope(audio()));
      await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/webpage:/);
      assert.equal(f.calls.length,1);
    }
  });
  await run('wrong webpage video identity stops and does not play unrelated stream',async()=>{
    const f=fixture(u=>isPage(u)?html(video({bvid:'BV1wrong1234'})):envelope(audio()));
    await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/identity mismatch/);
    assert.equal(f.calls.length,1);
  });
  await run('known second-part CID fetches P2 and rejects explicit P1 embedded CID',async()=>{
    const f=fixture((u,c)=>{
      if(isPage(u))return html(video(),audio(base,{cid:101}));
      if(isLegacy(u)){assert.equal(c.params.cid,202);return envelope(audio(backup,{cid:202}));}
      return failHTTP(412);
    });
    assert.equal((await f.plugin.getMediaSource({bvid,cid:202},'high')).url,backup);
    assert.equal(getCalls(f)[1].config.params.p,2);
  });
  await run('P2 must not accept ambiguous P1 embedded audio when server ignores page selector',async()=>{
    const f=fixture((u,c)=>isPage(u)?html():isLegacy(u)?(assert.equal(c.params.cid,202),envelope(audio(backup))):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid,cid:202},'high')).url,backup);
  });
  await run('existing unknown CID does not accidentally play P1 embedded audio',async()=>{
    const f=fixture((u,c)=>isPage(u)?html():isLegacy(u)?(assert.equal(c.params.cid,909),envelope(audio(backup))):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid,cid:909},'high')).url,backup);
  });
  await run('explicit denied embedded playback response stops without attempting alternate API',async()=>{
    const f=fixture(u=>isPage(u)?{data:`<script>window.__INITIAL_STATE__=${JSON.stringify({videoData:video()})};window.__playinfo__={"code":-10403,"message":"restricted"};</script>`}:envelope(audio()));
    await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/code=-10403/);
    assert.equal(f.calls.length,1);
  });
  await run('API business error retains code and stops WBI and CDN',async()=>{
    for(const code of [-10403,-403,-352]){
      const f=fixture(u=>isPage(u)?html(video(),null):{data:{code,message:'denied'}});
      await assert.rejects(f.plugin.getMediaSource({bvid},'high'),new RegExp('playurl: code='+code));
      assert.equal(f.calls.length,2);
    }
  });
  await run('all network failures report each failed stage and omit private signed URLs',async()=>{
    const f=fixture(()=>failHTTP(412));
    await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/webpage: HTTP 412.*pagelist: HTTP 412/);
    assert(f.logs.every(l=>!l.includes('sign=')));
    const g=fixture(u=>isPage(u)?html(video(),null):failHTTP(412));
    await assert.rejects(g.plugin.getMediaSource({bvid},'high'),/playurl: HTTP 412.*wbi-nav: HTTP 412/);
  });
  await run('song search uses web combined groups in server order on every page', async () => {
    const f = fixture((url, config) => {
      if (url.endsWith('/finger/spi')) return envelope({b_3: 'anon3', b_4: 'anon4'});
      if (url.endsWith('/nav')) return nav;
      if (url.endsWith('/search/type')) {
        return envelope({numResults: 0, result: []});
      }
      assert.equal(url, 'https://api.bilibili.com/x/web-interface/wbi/search/all/v2');
      const p = config.params;
      assert.equal(p.keyword, 'start');
      assert.equal(p.search_type, undefined);
      assert.match(p.w_rid, /^[a-f0-9]{32}$/);
      assert.equal(lowerHeaders(config.headers).cookie, 'buvid3=anon3;buvid4=anon4');
      return envelope({
        page: Number(p.page), pagesize: 20, numPages: 50,
        pageinfo: {video: {pages: 2, numResults: 21}},
        result: [
          {result_type: 'card', data: [{title: 'Ignore', aid: 4}]},
          {result_type: 'video', data: p.page === '1' ? [
            {type: 'video', title: '<em>First</em>', bvid},
            {type: 'ketang', title: 'Course', aid: 42},
            {type: 'video', title: 'Second', bvid: '', aid: 7},
          ] : [{type: 'video', title: 'Third', aid: 8}]},
        ],
      });
    });
    assert.equal(f.plugin.platform, 'bilibili');
    assert.deepEqual(Array.from(f.plugin.userVariables, v => v.key), ['SESSDATA']);
    const first = await f.plugin.search('start', 1, 'music');
    assert.deepEqual(Array.from(first.data, v => [v.title, v.id]), [['First', bvid], ['Second', 7]]);
    assert.equal(first.isEnd, false);
    const last = await f.plugin.search('start', 2, 'music');
    assert.equal(last.data[0].title, 'Third');
    assert.equal(last.isEnd, true);
    for (const [type, category] of [['album', 'video'], ['artist', 'bili_user']]) {
      await f.plugin.search('start', 1, type);
      assert.equal(f.calls.at(-1).config.params.search_type, category);
    }
  });
  await run('login check, invalid input, clearing and request failures do not expose credentials', async () => {
    const marker = 'mock-session-for-tests';
    let value = '';
    const f = fixture((url, config) => {
      if (url.endsWith('/finger/spi')) return failHTTP(503);
      if (url.endsWith('/nav')) return config.headers.cookie ? envelope({isLogin: true}) : nav;
      throw Object.assign(new Error(marker), {config});
    });
    f.context.env = {getUserVariables: () => ({SESSDATA: value})};
    const check = async () => (await f.plugin.search('登录检查', 1, 'music')).data[0];
    assert.equal((await check()).title, '游客模式');
    value = marker + '; extra=header';
    assert.equal((await check()).title, '填写格式有误');
    assert.equal(f.calls.length, 0);
    value = marker;
    const row = await check();
    assert.equal(row.title, '已登录');
    assert.equal(f.calls[0].config.headers.cookie, 'SESSDATA=' + marker);
    assert.equal(await f.plugin.getMediaSource(row, 'high'), null);
    await assert.rejects(f.plugin.search('song', 1, 'music'),
      e => !e.config && !e.message.includes(marker) && /无法连接/.test(e.message));
    assert.equal(f.calls.at(-1).config.headers.cookie, 'SESSDATA=' + marker);
    value = '';
    await assert.rejects(f.plugin.search('song', 1, 'music'), /无法连接/);
    assert.equal(f.calls.at(-1).config.headers.cookie, undefined);
    assert(!JSON.stringify([row, f.logs]).includes(marker));
  });
  await run('search cookies stay out of playback; a plain GET selects the exact signed backup', async () => {
    const f = fixture((url, config) => {
      if (url.endsWith('/finger/spi')) return envelope({b_3: 'anon3', b_4: 'anon4'});
      if (url.endsWith('/wbi/search/all/v2')) {
        assert.equal(config.withCredentials, false);
        assert.equal(lowerHeaders(config.headers).cookie, 'buvid3=anon3;buvid4=anon4; SESSDATA=mock-session-for-tests');
        return envelope({numResults: 1, result: [
          {result_type: 'video', data: [{bvid, title: 'Test song', duration: '01:00'}]},
        ]});
      }
      if (isPage(url)) return failHTTP(412);
      if (url.endsWith('/pagelist')) return envelope([{page: 1, cid: 101}]);
      if (isLegacy(url)) return failHTTP(412);
      if (url.endsWith('/nav')) return nav;
      if (url.endsWith('/wbi/playurl')) return envelope({dash: {audio: [{base_url: base, backup_url: [backup]}]}});
      throw Error('unexpected request: ' + url);
    }, xhr => xhr.url === base ? forbidden : media200);
    f.context.env = {getUserVariables: () => ({SESSDATA: 'mock-session-for-tests'})};
    const search = await f.plugin.search('song', 1, 'music');
    assert(!JSON.stringify(search).includes('mock-session-for-tests'));
    const playbackStart = f.calls.length;
    const result = await f.plugin.getMediaSource(search.data[0], 'high');
    assert.equal(result.url, backup);
    for (const {config} of f.calls.slice(playbackStart).filter(c => !c.xhr)) {
      assert.equal(config.withCredentials, false);
      assert.equal(lowerHeaders(config.headers).cookie, undefined);
    }
    const probes = f.calls.filter(c => c.xhr).map(c => c.xhr);
    assert.deepEqual(probes.map(xhr => xhr.url), [base, backup]);
    for (const xhr of probes) {
      assert.equal(xhr.method, 'GET');
      assert.equal(xhr.abortedAt, 2);
      assert.equal(xhr.withCredentials, false);
      assert.equal(xhr.headers.range, undefined);
      assert.equal(xhr.headers.cookie, undefined);
    }
    const headers = lowerHeaders(result.headers);
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.host, undefined);
    assert.equal(headers.range, undefined);
    assert(f.logs.every(line => !line.includes('sign=') && !line.includes('anon3') && !line.includes('mock-session-for-tests')));
  });
  await run('Range-only backup passes the matching headers to the player and keeps diagnostics local', async () => {
    const data = {dash: {audio: [{baseUrl: base, backupUrl: [backup]}]}};
    const f = fixture(() => html(video(), data), xhr => {
      if (xhr.url === backup && xhr.headers.range === 'bytes=0-') {
        return {status: 206, headers: {'content-type': 'audio/mp4', 'content-range': 'bytes 0-8191/8192'}};
      }
      return forbidden;
    });
    const result = await f.plugin.getMediaSource({bvid, title: 'Sensitive ?token=example'}, 'high');
    assert.equal(result.url, backup);
    const headers = lowerHeaders(result.headers);
    assert.equal(headers.range, 'bytes=0-');
    assert.ok(headers['user-agent']);
    assert.equal(headers.referer, 'https://www.bilibili.com/video/' + bvid + '/');
    const probes = f.calls.filter(c => c.xhr).map(c => c.xhr);
    assert.deepEqual(probes.map(xhr => [xhr.url, xhr.headers.range]), [
      [base, undefined], [backup, undefined], [base, 'bytes=0-'], [backup, 'bytes=0-'],
    ]);
    assert(probes.every(xhr => xhr.abortedAt === 2));
    assert.deepEqual(probes[3].headers, headers);
    const before = f.calls.length;
    const report = await f.plugin.search('播放诊断 2', 1, 'music');
    assert.equal(f.calls.length, before);
    const output = JSON.stringify(report.data);
    assert.match(output, /HTTP 206/);
    assert.match(output, /插件已返回音源/);
    assert.doesNotMatch(output, /token=example|sign=|deadline=1/);
  });
  await run('getAlbumInfo page blocked falls back to pagelist and keeps distinct part IDs',async()=>{
    const f=fixture(u=>isPage(u)?failHTTP(412):u.endsWith('/pagelist')?envelope(video().pages):failHTTP(412));
    const result=await f.plugin.getAlbumInfo({id:bvid,bvid});
    assert.deepEqual(Array.from(result.musicList,m=>m.id),[101,202]);
    assert.deepEqual(Array.from(result.musicList,m=>m.cid),[101,202]);
    assert.equal(getCalls(f).length,2);
  });
  await run('one representation clamps every requested quality and selection is nonmutating',async()=>{
    for(const quality of ['low','standard','high','super',undefined]){
      const f=fixture(u=>isPage(u)?html():failHTTP(412));
      assert.equal((await f.plugin.getMediaSource({bvid},quality)).url,base);
    }
  });
  await run('empty/null audio entries do not cause a TypeError',async()=>{
    for(const audios of [[],null,[null,{}, {baseUrl:'javascript:bad'}]]){
      const f=fixture(u=>isPage(u)?html(video(),{dash:{audio:audios}}):u.endsWith('/nav')?nav:envelope({dash:{audio:audios}}));
      await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/playurl: no audio stream/);
    }
  });
  console.log(`RESULT ${passed} passed; ${failed} failed`);
  if(failed)process.exitCode=1;
})();
