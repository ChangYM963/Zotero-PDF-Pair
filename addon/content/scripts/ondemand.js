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
  async function refreshBundledFiles(dest) {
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
      for(let i=0;i<=parts.length;i++){
        const file=Zotero.File.pathToFile(PathUtils.join(dest,...parts.slice(0,i)));
        if(file.isSymlink())throw new Error("本机服务升级路径包含符号链接，已保留原文件。");
      }
      const target=PathUtils.join(dest,...parts);
      const hash=await IOUtils.computeHexDigest(target,"sha256");
      if(hash===entry.sha256)continue;
      if(!entry.previous.includes(hash))throw new Error("本机服务文件已被修改，未覆盖："+target);
      pending.push({target,text:read("managed/server/"+entry.path)});
    }
    }finally{zip.close();}
    for(const entry of pending){
      await IOUtils.writeUTF8(entry.target,entry.text,{tmpPath:entry.target+".pdf-pair-update.tmp"});
    }
  }
  async function unpack(){
    const base=PathUtils.join(Zotero.DataDirectory.dir,"pdf2zh-local");
    const dest=PathUtils.join(base,"server-4.1.8-on1");
    if(await IOUtils.exists(PathUtils.join(dest,".ready-v1"))){await refreshBundledFiles(dest);return dest;}
    if(await IOUtils.exists(dest))throw new Error("本机服务目录不完整；请先检查 "+dest+"，不会覆盖已有文件。");
    await IOUtils.makeDirectory(base,{ignoreExisting:true,createAncestors:true});
    const stage=await IOUtils.createUniqueDirectory(base,"install");
    try {
      const zip=Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
      const file=Services.io.newURI(rootURI).QueryInterface(Ci.nsIJARURI).JARFile.QueryInterface(Ci.nsIFileURL).file;
      zip.open(file);
      try{
        const prefix="managed/server/";
        // Build-time audited manifest: regular, ASCII relative paths only.
        for(const rel of ["bo.mp3", "config/config.json.example", "config/config.toml.example", "config/venv.json.example", "favicon.svg", "index.html", "manage_packages.py", "managed_main.py", "notice.json", "requirements.txt", "server.py", "update_packages.py", "utils/auto_update.py", "utils/config.py", "utils/config_map.py", "utils/config_migration.py", "utils/cropper.py", "utils/deepseek_thinking.py", "utils/environment_lifecycle.py", "utils/error_catalog.py", "utils/execute.py", "utils/package_network.py", "utils/record.py", "utils/reference_skip.py", "utils/table_batching.py", "utils/table_code.py", "utils/table_columns.py", "utils/table_geometry.py", "utils/table_images.py", "utils/table_labels.py", "utils/table_layout.py", "utils/table_mode.py", "utils/table_process.py", "utils/table_runner.py", "utils/table_runtime.py", "utils/table_semantics.py", "utils/table_structure.py", "utils/task_manager.py", "utils/venv.py"]){
          if(!rel.split("/").every(s=>/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(s)))throw new Error("非法的服务资源路径");
          const target=PathUtils.join(stage,...rel.split("/"));
          await IOUtils.makeDirectory(PathUtils.parent(target),{ignoreExisting:true,createAncestors:true});
          zip.extract(prefix+rel,Zotero.File.pathToFile(target));
        }
      }finally{zip.close();}
      await IOUtils.writeUTF8(PathUtils.join(stage,".ready-v1"),"4.1.8-on1");
      await IOUtils.move(stage,dest,{noOverwrite:true});
    } catch (error) {
      await IOUtils.remove(stage,{recursive:true,ignoreAbsent:true});
      if(!await IOUtils.exists(PathUtils.join(dest,".ready-v1")))throw error;
    }
    return dest;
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
      const args=["run","--no-project","--directory",dir,"--python","3.12","--with-requirements",PathUtils.join(dir,"requirements.txt"),
        "python","-u",PathUtils.join(dir,"managed_main.py"),"--uv",uv,"--port",port,"--idle",String(minutes*60)];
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
