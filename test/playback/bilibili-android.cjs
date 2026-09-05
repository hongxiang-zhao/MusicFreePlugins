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
function fixture(get, head) {
  const calls=[],logs=[],module={exports:{}};
  const axios={
    get:async(url,config)=>{calls.push({method:'GET',url,config}); if(url.endsWith('/view'))throw Error('FORBIDDEN OLD VIEW'); return get ? get(url,config) : failHTTP(412);},
    head:async(url,config)=>{calls.push({method:'HEAD',url,config});return head?head(url,config):{status:200,headers:{'content-type':'audio/mp4'}};}
  };
  axios.default=axios;
  const context=vm.createContext({module,exports:module.exports,URL,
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
  await run('CDN fallback preserves signed URL exactly, does not leak cookie or Host',async()=>{
    const f=fixture(u=>isPage(u)?html(video(),{dash:{audio:[{base_url:base,backup_url:[backup]}]}}):failHTTP(412),u=>({status:u===base?403:200,headers:{'content-type':'audio/mp4'}}));
    vm.runInContext('cookie={b_3:"anon3",b_4:"anon4"}',f.context);
    const result=await f.plugin.getMediaSource({bvid},'high');
    assert.equal(result.url,backup);assert.deepEqual(f.calls.filter(c=>c.method==='HEAD').map(c=>c.url),[base,backup]);
    assert.equal(result.headers.cookie,undefined);assert.equal(result.headers.Host,undefined);assert.equal(result.headers.host,undefined);
    assert(f.logs.every(l=>!l.includes('sign=')&&!l.includes('anon3')));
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
