// Runs only inside the PDF2zh add-on sandbox. No timer, HTTP server or child
// is created by loading this file or by opening an existing translated PDF.
var PDF2zhOnDemand = (() => {
  const launching = new Map(), children = new Map();
  let preparing;
  const noop = async () => {};
  const win = () => Zotero.getMainWindow();
  const pref = name => Zotero.Prefs.get("pdf2zh."+name);
  function localBase(raw) {
    let u;
    try { u=new (win().URL)(raw); } catch { return null; }
    if (!Zotero.isWin || u.protocol!=="http:" || !["localhost","127.0.0.1"].includes(u.hostname)
        || u.pathname!=="/" || u.search || u.hash || u.username || u.password) return null;
    return "http://127.0.0.1:"+(u.port||"80");
  }
  async function request(url, options={},timeout=2200) {
    const w=win(), a=new w.AbortController(), timer=w.setTimeout(()=>a.abort(),timeout);
    try {
      const r=await w.fetch(url,{...options,signal:a.signal,cache:"no-store",credentials:"omit",redirect:"error"});
      if(r.status===204)return {status:204};
      if(r.status!==200)return {status:r.status};
      let data;try{data=await r.json();}catch{data=null;}
      return {status:r.status,data,managed:r.headers.get("X-PDF2zh-OnDemand")==="1"};
    } finally {w.clearTimeout(timer);}
  }
  async function probe(base) {
    let r;
    try {
      r=await request(base+"/health");
    } catch {
      // Firefox on Windows can time out a connection to a recently closed
      // loopback port. A child may bind only if the port really is free.
      return null;
    }
    if(r.status===503)return null;
    if(r.status!==200 || r.data?.status!=="ok" || !String(r.data.message||"").includes("PDF2zh Server"))
      throw new Error("此地址已有其他程序响应，未提交 PDF，也没有停止该程序："+base);
    return r;
  }
  async function findUV(){
    const path=String(pref("onDemandUV")||"").trim().replace(/^"|"$/g,"");
    const env=Services.env;
    const candidates=path?[path]:[...env.get("PATH").split(";").map(dir=>{
      try{return PathUtils.join(dir.replace(/^"|"$/g,""),"uv.exe")}catch{return ""}
    }),env.get("USERPROFILE")+"\\.local\\bin\\uv.exe",env.get("CONDA_PREFIX")+"\\Scripts\\uv.exe"];
    for(const v of candidates){
      if(!/^[A-Za-z]:[\\/].*[\\/]uv\.exe$/i.test(v))continue;
      try{if((await IOUtils.stat(v)).type==="regular")return v;}catch{}
    }
    throw new Error("找不到 uv.exe。请将 uv 加入 PATH，或在 Zotero 配置编辑器的 extensions.zotero.pdf2zh.onDemandUV 中填写 uv.exe 完整路径，然后重启 Zotero。");
  }
  function localPathGuard() {
    // nsIFile.isSymlink() always returns false on Windows. Query the real
    // attributes instead; junctions and symlinks both carry REPARSE_POINT.
    // Load no native library until a managed installation is actually prepared.
    let library, attributes, ctypes;
    if(Zotero.isWin){
      try{
        ({ctypes}=ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs"));
        library=ctypes.open("kernel32.dll");
        attributes=library.declare("GetFileAttributesW",ctypes.winapi_abi,ctypes.uint32_t,ctypes.char16_t.ptr);
      }catch(e){
        if(library)library.close();
        throw new Error("无法检查 Windows 服务路径，已停止写入并保留原文件。");
      }
    }
    return {
      check(path){
        for(let current=path;current;){
          if(Zotero.isWin){
            const flags=attributes(current), error=ctypes.winLastError;
            if(flags===0xffffffff){
              // Missing new resources are expected. Access failures are not.
              if(error!==2 && error!==3)throw new Error("无法检查 Windows 服务路径（错误 "+error+"），已保留原文件。");
            }else if(flags & 0x400){
              throw new Error("本机服务路径包含符号链接或目录联接，已保留原文件。");
            }
          }else{
            const file=Zotero.File.pathToFile(current);
            if(file.isSymlink())throw new Error("本机服务路径包含符号链接，已保留原文件。");
          }
          const parent=PathUtils.parent(current);
          if(!parent || parent===current)break;
          current=parent;
        }
      },
      close(){if(library)library.close();}
    };
  }
  async function refreshBundledFiles(dest,guard) {
    // Upgrade only bytes known to have shipped with this add-on. Keep existing
    // Python environments, settings, PDFs and custom edits in place.
    const zip=Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
    const file=Services.io.newURI(rootURI).QueryInterface(Ci.nsIJARURI).JARFile.QueryInterface(Ci.nsIFileURL).file;
    zip.open(file);
    const read=path=>{
      const converter=Cc["@mozilla.org/intl/converter-input-stream;1"].createInstance(Ci.nsIConverterInputStream);
      converter.init(zip.getInputStream(path),"UTF-8",0,0);
      try{const out={};let text="";while(converter.readString(8192,out))text+=out.value;return text;}
      finally{converter.close();}
    };
    const pending=[];
    try{
    const entries=JSON.parse(read("managed/release-files.json"));
    for(const entry of entries){
      const parts=entry.path.split("/");
      if(!parts.every(s=>/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(s)))throw new Error("非法的服务升级路径");
      const target=PathUtils.join(dest,...parts);
      guard.check(target);
      guard.check(target+".pdf-pair-update.tmp");
      if(await IOUtils.exists(target)){
        const hash=await IOUtils.computeHexDigest(target,"sha256");
        if(hash===entry.sha256)continue;
        if(!entry.previous.includes(hash))throw new Error("本机服务文件已被修改，未覆盖："+target);
      }else if(entry.create!==true){
        throw new Error("本机服务文件缺失，未覆盖："+target);
      }
      pending.push({target,text:read("managed/server/"+entry.path)});
    }
    }finally{zip.close();}
    for(const entry of pending){
      guard.check(entry.target);
      guard.check(entry.target+".pdf-pair-update.tmp");
      await IOUtils.makeDirectory(PathUtils.parent(entry.target),{ignoreExisting:true,createAncestors:true});
      await IOUtils.writeUTF8(entry.target,entry.text,{tmpPath:entry.target+".pdf-pair-update.tmp"});
    }
  }
  async function unpack(){
    const base=PathUtils.join(Zotero.DataDirectory.dir,"pdf2zh-local");
    const dest=PathUtils.join(base,"server-4.1.8-on1");
    const guard=localPathGuard();
    try{
    guard.check(PathUtils.join(dest,".ready-v1"));
    if(await IOUtils.exists(PathUtils.join(dest,".ready-v1"))){await refreshBundledFiles(dest,guard);return dest;}
    if(await IOUtils.exists(dest))throw new Error("本机服务目录不完整；请先检查 "+dest+"，不会覆盖已有文件。");
    await IOUtils.makeDirectory(base,{ignoreExisting:true,createAncestors:true});
    const stage=await IOUtils.createUniqueDirectory(base,"install");
    try {
      guard.check(stage);
      const zip=Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
      const file=Services.io.newURI(rootURI).QueryInterface(Ci.nsIJARURI).JARFile.QueryInterface(Ci.nsIFileURL).file;
      zip.open(file);
      try{
        const prefix="managed/server/";
        // Build-time audited manifest: regular, ASCII relative paths only.
        const converter=Cc["@mozilla.org/intl/converter-input-stream;1"].createInstance(Ci.nsIConverterInputStream);
        converter.init(zip.getInputStream("managed/server-files.json"),"UTF-8",0,0);
        let manifestText="";
        try{const out={};while(converter.readString(8192,out))manifestText+=out.value;}finally{converter.close();}
        for(const rel of JSON.parse(manifestText)){
          if(!rel.split("/").every(s=>/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(s)))throw new Error("非法的服务资源路径");
          const target=PathUtils.join(stage,...rel.split("/"));
          guard.check(target);
          await IOUtils.makeDirectory(PathUtils.parent(target),{ignoreExisting:true,createAncestors:true});
          zip.extract(prefix+rel,Zotero.File.pathToFile(target));
        }
      }finally{zip.close();}
      guard.check(PathUtils.join(stage,".ready-v1"));
      await IOUtils.writeUTF8(PathUtils.join(stage,".ready-v1"),"4.1.8-on1");
      guard.check(dest);
      await IOUtils.move(stage,dest,{noOverwrite:true});
    } catch (error) {
      guard.check(stage);
      await IOUtils.remove(stage,{recursive:true,ignoreAbsent:true});
      if(!await IOUtils.exists(PathUtils.join(dest,".ready-v1")))throw error;
    }
    return dest;
    }finally{guard.close();}
  }
  async function warm(base) {
    const available=await probe(base);if(available)return available;
    const uv=await findUV();
    if(!preparing)preparing=unpack().catch(e=>{preparing=null;throw e;});
    const dir=await preparing,port=new (win().URL)(base).port||"80";
    // Never hide or kill a process found at this port. We only start a child
    // bound to loopback. Only that child can decide to shut itself down.
    let child=children.get(base);
    if(!child || !child.isRunning){
      const minutes=Math.max(1,Math.min(60,Number(pref("onDemandIdleMinutes"))||5));
      // This first interpreter executes only the bundled standard-library
      // bootstrap. Every third-party install then requires the shipped hashes.
      const args=["run","--no-project","--no-config","--directory",dir,"--python","3.12.13",
        "python","-I","-u",PathUtils.join(dir,"managed_bootstrap.py"),"--uv",uv,"--port",port,"--idle",String(minutes*60)];
      child=Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
      child.init(Zotero.File.pathToFile(uv));child.startHidden=true;child.noShell=true;
      child.runwAsync(args,args.length,{observe() {if(children.get(base)===child)children.delete(base);}},false);
      children.set(base,child);
    }
    const p=new Zotero.ProgressWindow();p.changeHeadline("启动本机 PDF2zh 服务");p.show();
    new p.ItemProgress(null,"首次使用会准备 Python 依赖；就绪后自动继续。");
    try{
      const until=Date.now()+10*60*1000;
      while(Date.now()<until){
        const r=await probe(base);if(r)return r;
        if(!child.isRunning)throw new Error("本机服务启动失败（退出码 "+child.exitValue+"）。请检查 uv、依赖下载网络和端口。服务目录："+dir);
        await Zotero.Promise.delay(400);
      }
      throw new Error("等待本机服务就绪超时，请检查环境后重试；未提交翻译。");
    }finally{p.close();}
  }
  async function ensure(base){
    if(!launching.has(base))launching.set(base,warm(base).finally(()=>launching.delete(base)));
    return launching.get(base);
  }
  async function acquire(raw){
    const base=localBase(raw);
    if(!base || pref("onDemandEnabled")===false)return noop;
    const uuid=Services.uuid.generateUUID().toString().replace(/[{}]/g,"");
    const lease=action=>request(base+"/_pdf2zh_local/lease",{method:"POST",headers:{"Content-Type":"application/json","X-PDF2zh-Local":"1"},body:JSON.stringify({id:uuid,action})});
    // Retry the warmup/lease handshake only, never the translation request.
    for(let attempt=0;attempt<2;attempt++){
      const r=await ensure(base);if(!r.managed)return noop;
      try{if((await lease("acquire")).status!==204)throw new Error("本机服务正在退出。");}
      catch(e){if(attempt)throw e;await Zotero.Promise.delay(700);continue;}
      const w=win(),t=w.setInterval(()=>{void lease("renew").catch(()=>{});},20000);
      return async()=>{w.clearInterval(t);try{await lease("release")}catch{/* Expires when client disappears. */}};
    }
    throw new Error("无法启动本机服务。");
  }
  return {prepare:unpack,async batch(raw,fn){
    let release;
    try{release=await acquire(raw);}catch(e){const error=new Error(String(e.message||e));error.name="PDF2zhStartError";throw error;}
    try{return await fn();}finally{await release();}
  }};
})();
