const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const source = fs.readFileSync(__dirname + '/../../ios/bilibili.js', 'utf8');
const bvid = 'BV1test12345';
const base = 'https://primary.bilivideo.com/a.m4s?deadline=1&sign=%2Fab%3D&n=one+two';
const backup = 'https://backup.bilivideo.com/a.m4s?deadline=1&sign=%2Fab%3D&n=one+two';
const mp4 = 'https://primary.bilivideo.com/video.mp4?deadline=1&sign=%2Fab%3D&n=one+two';
const video = (extra={}) => ({bvid,aid:42,cid:101,pages:[{page:1,cid:101,part:'one'},{page:2,cid:202,part:'two'}],...extra});
const track = (url=base, extra={}) => ({id:30280,mimeType:'audio/mp4',codecs:'mp4a.40.2',baseUrl:url,bandwidth:192000,...extra});
const audio = (url=base,extra={}) => ({dash:{audio:[track(url)]},...extra});
const progressive = (extra={}) => ({format:'mp4',durl:[{url:mp4}],...extra});
const envelope = data => ({data:{code:0,data}});
const html = (v=video(),p=audio(),extra='') => ({data:`<script>window.__INITIAL_STATE__=${JSON.stringify({videoData:v})};</script><script>window.__playinfo__=${JSON.stringify({code:0,data:p})};</script>${extra}`});
const failHTTP = status => { throw {response:{status}}; };
const nav = {data:{code:-101,data:{wbi_img:{img_url:'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',sub_url:'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'}}}};
function fixture(get, head) {
  const calls=[],logs=[],module={exports:{}};
  const axios={
    get:async(url,config)=>{calls.push({method:'GET',url,config}); if(url.endsWith('/view'))throw Error('FORBIDDEN OLD VIEW'); return get ? get(url,config) : failHTTP(412);},
    head:async(url,config)=>{calls.push({method:'HEAD',url,config});return head?head(url,config):{status:200,headers:{'content-type':'audio/mp4'}};}
  };
  axios.default=axios;
  const context=vm.createContext({module,exports:module.exports,URL,
    env:{os:'android'},process:{platform:'android'},
    console:{log:(...args)=>logs.push(args.join(' '))},
    require:name=>name==='axios'?axios:name==='crypto-js'?{MD5:value=>({toString:()=>crypto.createHash('md5').update(value).digest('hex')})}:name==='cheerio'?{load(){throw Error('unexpected cheerio')}}:{}
  });
  vm.runInContext(source,context);
  return {plugin:module.exports,context,calls,logs};
}
const isPage = u => u.startsWith('https://www.bilibili.com/video/');
const isLegacy = u => u.endsWith('/x/player/playurl');
const getCalls = f => f.calls.filter(c=>c.method==='GET');
let passed=0,failed=0;
async function run(name,fn){try{await fn();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+'\n'+e.stack);}}
(async()=>{
  await run('iOS identity and dependency-compatible load despite host reporting android',async()=>{
    const f=fixture(); assert.equal(f.plugin.platform,'bilibili');assert.equal(f.plugin.version,'0.3.4-ios.1');assert.equal(f.plugin.cacheControl,'no-store');assert.equal(f.plugin.srcUrl,'https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/bilibili.js');
  });
  await run('valid embedded MP4 needs no API and keeps signed URL intact',async()=>{
    const f=fixture(u=>isPage(u)?html(video(),progressive()):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,mp4);assert.equal(getCalls(f).length,1);
  });
  await run('embedded AAC upgrades to HTML5 MP4 with canonical API parameters',async()=>{
    const f=fixture((u,c)=>{
      if(isPage(u))return html();
      if(isLegacy(u)){assert.equal(c.params.platform,'html5');assert.equal(c.params.fnval,16);assert.equal(c.params.cid,101);assert.equal(c.params.bvid,bvid);assert.equal(c.timeout,15000);return envelope(progressive());}
      return failHTTP(412);
    });
    assert.equal((await f.plugin.getMediaSource({bvid},'super')).url,mp4);assert.equal(getCalls(f).length,2);
  });
  await run('MP4 wins over simultaneously returned AAC in API response',async()=>{
    const f=fixture(u=>isPage(u)?html(video(),null):isLegacy(u)?envelope({...audio(),...progressive()}):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid},'low')).url,mp4);
  });
  await run('API HTTP412 retains verified webpage AAC and avoids additional nav API',async()=>{
    const f=fixture(u=>isPage(u)?html():failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,base);assert.equal(getCalls(f).length,2);
  });
  await run('API risk-control codes retain verified webpage AAC',async()=>{
    for(const code of [-412,-352,-509]){
      const f=fixture(u=>isPage(u)?html():{data:{code,message:'request rejected'}});
      assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,base);assert.equal(getCalls(f).length,2);
    }
  });
  await run('explicit API content/permission rejection prevents embedded fallback',async()=>{
    for(const code of [-10403,-403,-404]){
      const f=fixture(u=>isPage(u)?html():{data:{code,message:'restricted'}});
      await assert.rejects(f.plugin.getMediaSource({bvid},'high'),new RegExp('playurl: code='+code));
      assert.equal(f.calls.length,2);
    }
  });
  await run('page HTTP412 recovers CID through pagelist then HTML5 API',async()=>{
    const f=fixture((u,c)=>isPage(u)?failHTTP(412):u.endsWith('/pagelist')?envelope([{page:1,cid:303}]):isLegacy(u)?(assert.equal(c.params.cid,303),assert.equal(c.params.platform,'html5'),envelope(progressive())):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,mp4);assert.equal(getCalls(f).length,3);
  });
  await run('legacy failure signs all HTML5 params correctly for WBI using logged-out nav keys',async()=>{
    const table=[46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
    const concat='7cd084941338484aae1ad9425b84077c4932caff0ff746eab6f01bf08b70ac45';
    const mix=table.map(i=>concat[i]).join('').slice(0,32);
    const f=fixture((u,c)=>{
      if(isPage(u))return html(video(),null);
      if(isLegacy(u))return failHTTP(412);
      if(u.endsWith('/nav'))return nav;
      if(u.endsWith('/wbi/playurl')) {
        const p=c.params;
        assert.equal(p.bvid,bvid);assert.equal(p.cid,'101');assert.equal(p.fnval,'16');assert.equal(p.platform,'html5');
        assert(Math.abs(Number(p.wts)-Date.now()/1000)<2);
        const query=Object.keys(p).filter(k=>k!=='w_rid').sort().map(k=>encodeURIComponent(k)+'='+encodeURIComponent(p[k])).join('&');
        assert.equal(p.w_rid,crypto.createHash('md5').update(query+mix).digest('hex'));
        return envelope(audio());
      }
      return failHTTP(412);
    });
    assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,base);assert.equal(getCalls(f).length,4);
  });
  await run('unsupported FLV/WebM/MPD/segmented progressive sources never reach player',async()=>{
    for(const data of [
      progressive({format:'flv'}),progressive({format:'webm'}),progressive({format:'dash'}),
      progressive({durl:[{url:mp4.replace('.mp4','.flv')}]}),
      progressive({durl:[{url:mp4.replace('.mp4','.webm')}]}),
      progressive({durl:[{url:mp4.replace('.mp4','.mpd')}]}),
      progressive({durl:[{url:mp4.replace('.mp4','.m4s')}]}),
      progressive({durl:[{url:mp4},{url:backup}]}),
    ]){
      const f=fixture(u=>isPage(u)?html(video(),null):u.endsWith('/nav')?nav:envelope(data));
      await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/no iOS AAC\/MP4 stream/);
      assert.equal(f.calls.filter(c=>c.method==='HEAD').length,0);
    }
  });
  await run('WebM/Opus and unknown audio codecs rejected before native playback',async()=>{
    for(const representation of [
      track(base,{mimeType:'audio/webm',codecs:'opus'}),
      track(base,{codecs:'opus'}),track(base,{codecs:'fLaC'}),track(base,{mimeType:'video/mp4'}),
      track(base,{id:99999,mimeType:'',codecs:''}),null,{},
    ]){
      const f=fixture(u=>isPage(u)?html(video(),null):u.endsWith('/nav')?nav:envelope({dash:{audio:[representation]}}));
      await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/no iOS AAC\/MP4 stream/);
      assert.equal(f.calls.filter(c=>c.method==='HEAD').length,0);
    }
  });
  await run('one AAC representation safely clamps all quality levels',async()=>{
    for(const quality of ['low','standard','high','super',undefined]){
      const f=fixture(u=>isPage(u)?html():failHTTP(412));
      assert.equal((await f.plugin.getMediaSource({bvid},quality)).url,base);
    }
  });
  await run('mixed audio ignores higher-bitrate unsupported codec and selects AAC by bitrate',async()=>{
    const small=base.replace('/a.m4s','/small.m4s');
    const a=[track(backup,{bandwidth:128000}),track('https://primary.bilivideo.com/opus.webm',{mimeType:'audio/webm',codecs:'opus',bandwidth:500000}),track(small,{bandwidth:64000})];
    for(const [quality,expected] of [['low',small],['standard',backup],['high',backup],['super',backup]]){
      const f=fixture(u=>isPage(u)?html(video(),null):envelope({dash:{audio:a}}));
      assert.equal((await f.plugin.getMediaSource({bvid},quality)).url,expected);
    }
    assert.equal(a[0].baseUrl,backup);
  });
  await run('webpage verification and paid/unavailable metadata stop before API and CDN',async()=>{
    const responses=[html(video(),audio(),'<script>window._riskdata_={"v_voucher":"required"};</script>'),{data:'<script>window.__INITIAL_STATE__={"error":{"trueCode":-403}}</script>'},html(video({is_upower_exclusive:true})),html(video({rights:{pay:1}})),html(video({rights:{ugc_pay:1}})),html(video({rights:{arc_pay:1}}))];
    for(const response of responses){const f=fixture(u=>isPage(u)?response:envelope(progressive()));await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/webpage:/);assert.equal(f.calls.length,1);}
  });
  await run('wrong webpage video identity stops unrelated playback',async()=>{
    const f=fixture(u=>isPage(u)?html(video({bvid:'BV1wrong1234'})):envelope(progressive()));
    await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/identity mismatch/);assert.equal(f.calls.length,1);
  });
  await run('P2 requests correct page/CID and never accepts explicit P1 embedded playback',async()=>{
    const f=fixture((u,c)=>{if(isPage(u))return html(video(),audio(base,{cid:101}));if(isLegacy(u)){assert.equal(c.params.cid,202);return envelope(audio(backup,{cid:202}));}return failHTTP(412);});
    assert.equal((await f.plugin.getMediaSource({bvid,cid:202},'high')).url,backup);assert.equal(getCalls(f)[1].config.params.p,2);
  });
  await run('P2 requires explicit matching embedded CID when API is blocked',async()=>{
    const f=fixture((u,c)=>isPage(u)?html(video(),audio(c.params.p===2?backup:base,{cid:c.params.p===2?202:101})):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid,cid:202},'high')).url,backup);
    const g=fixture(u=>isPage(u)?html():failHTTP(412));
    await assert.rejects(g.plugin.getMediaSource({bvid,cid:202},'high'),/playurl: HTTP 412/);
  });
  await run('unknown requested CID cannot silently use P1 embedded audio',async()=>{
    const f=fixture((u,c)=>isPage(u)?html():isLegacy(u)?(assert.equal(c.params.cid,909),envelope(audio(backup))):failHTTP(412));
    assert.equal((await f.plugin.getMediaSource({bvid,cid:909},'high')).url,backup);
  });
  await run('explicit wrong API CID falls back to verified same-CID webpage stream',async()=>{
    const f=fixture(u=>isPage(u)?html(video(),audio(base,{cid:101})):isLegacy(u)?envelope(progressive({cid:202})):failHTTP(412));
    const result=await f.plugin.getMediaSource({bvid,cid:101},'high');
    assert.equal(result.url,base);
    assert.equal(getCalls(f).length,2);
    assert.deepEqual(f.calls.filter(c=>c.method==='HEAD').map(c=>c.url),[base]);
  });
  await run('wrong CID from both APIs is rejected with mismatch reasons when no webpage stream exists',async()=>{
    const f=fixture((u,c)=>{
      if(isPage(u))return html(video(),null);
      if(isLegacy(u)){assert.equal(c.params.cid,101);return envelope(progressive({cid:202}));}
      if(u.endsWith('/nav'))return nav;
      if(u.endsWith('/wbi/playurl')){assert.equal(c.params.cid,'101');return envelope(audio(backup,{cid:303}));}
      return failHTTP(412);
    });
    await assert.rejects(f.plugin.getMediaSource({bvid,cid:101},'high'),/HTML5 playurl: media CID mismatch.*HTML5 wbi-playurl: media CID mismatch/);
    assert.equal(getCalls(f).length,4);
    assert.equal(f.calls.filter(c=>c.method==='HEAD').length,0);
  });
  await run('explicit webpage playback restriction remains terminal',async()=>{
    const f=fixture(u=>isPage(u)?{data:`<script>window.__INITIAL_STATE__=${JSON.stringify({videoData:video()})};window.__playinfo__={"code":-10403,"message":"restricted"};</script>`}:envelope(progressive()));
    await assert.rejects(f.plugin.getMediaSource({bvid},'high'),/code=-10403/);assert.equal(f.calls.length,1);
  });
  await run('CDN fallback preserves exact signed URL and lower-case UA without Cookie/Host/Range',async()=>{
    const f=fixture(u=>isPage(u)?html(video(),{dash:{audio:[track(base,{backup_url:[backup]})]}}):failHTTP(412),u=>({status:u===base?403:200,headers:{'content-type':'audio/mp4'}}));
    vm.runInContext('cookie={b_3:"anon3",b_4:"anon4"}',f.context);
    const result=await f.plugin.getMediaSource({bvid},'high');
    assert.equal(result.url,backup);assert.deepEqual(f.calls.filter(c=>c.method==='HEAD').map(c=>c.url),[base,backup]);
    assert.equal(result.headers.cookie,undefined);assert.equal(result.headers.Host,undefined);assert.equal(result.headers.host,undefined);assert.equal(result.headers.Range,undefined);assert.equal(result.headers.range,undefined);
    assert.equal(typeof result.headers['user-agent'],'string');assert.equal(result.headers.referer,`https://www.bilibili.com/video/${bvid}/`);
    assert(f.logs.every(l=>!l.includes('sign=')&&!l.includes('anon3')));
  });
  await run('inconclusive HEAD retains source for native GET and does not alter signed path',async()=>{
    const f=fixture(u=>isPage(u)?html(video(),progressive()):failHTTP(412),()=>({status:405,headers:{}}));
    assert.equal((await f.plugin.getMediaSource({bvid},'high')).url,mp4);
  });
  await run('album fallback keeps distinct part identities',async()=>{
    const f=fixture(u=>isPage(u)?failHTTP(412):u.endsWith('/pagelist')?envelope(video().pages):failHTTP(412));
    const r=await f.plugin.getAlbumInfo({id:bvid,bvid});assert.deepEqual(Array.from(r.musicList,m=>m.id),[101,202]);assert.deepEqual(Array.from(r.musicList,m=>m.cid),[101,202]);
  });
  console.log(`RESULT ${passed} passed; ${failed} failed`);
  if(failed)process.exitCode=1;
})();
