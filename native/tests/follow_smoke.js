'use strict';
// The Explorer follows the focused shell's directory: cd in and out, a subshell
// job that must not move the tree, per-tab directories, new tabs starting in
// the followed folder, and the Explorer menu switch that turns following off.
window.tetherUISmoke=async first=>{
  const checks=[],pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const check=(value,label)=>{if(!value)throw Error(label);checks.push(label);};
  const screen=p=>Array.from({length:p.term.buffer.active.length},(_,i)=>p.term.buffer.active.getLine(i)?.translateToString(true)||'').join('\n');
  const until=async(test,label,timeout=10000)=>{const start=Date.now();while(!test()){if(Date.now()-start>timeout)throw Error(label+' timed out');await pause(40);}checks.push(label);};
  const type=(pane,text)=>send({type:'input',id:pane.id,data:text+'\r'});
  const root=()=>$('files-root').textContent,files=()=>[...document.querySelectorAll('#explorer .file-name')].map(item=>item.textContent);
  try{
    await until(()=>screen(first).includes('EXPLORER>'),'shell ready');
    $('files').click();await until(()=>files().includes('README.md'),'Explorer lists the starting folder');
    const start=boot.cwd;check(root()==='project','Explorer starts at the launch folder');
    await pause(1200);check(boot.cwd===start&&files().includes('README.md'),'an idle shell leaves the Explorer alone');
    type(first,'cd src');
    await until(()=>root()==='src'&&files().includes('main.py')&&!files().includes('README.md'),'cd into a folder moves the file tree there');
    check(boot.cwd.endsWith('/project/src')&&$('cwd').textContent===boot.cwd&&first.cwd===boot.cwd,'footer and new-terminal folder follow too');
    type(first,'cd ..');await until(()=>root()==='project'&&files().includes('README.md'),'cd back out moves the tree back');
    let moved=false;type(first,"(cd src && sleep 2; true); printf 'SUB_%s\\n' DONE");
    while(!screen(first).includes('SUB_DONE')){moved=moved||root()!=='project';await pause(60);}
    await pause(700);check(!moved&&root()==='project','a subshell job changing directory does not move the tree');
    type(first,'cd src');await until(()=>root()==='src','back in src');
    $('new-tab').click();await until(()=>tabs.length===2&&panes.size===2,'second tab opened');
    const second=[...panes.values()].find(pane=>pane!==first);
    await until(()=>screen(second).includes('EXPLORER>'),'second shell ready');
    type(second,"printf 'AT_%s\\n' \"${PWD##*/}\"");await until(()=>screen(second).includes('AT_src'),'a new tab starts in the followed folder');
    type(second,'cd ..');await until(()=>root()==='project','the focused tab drives the tree');
    selectTab(first.tab);await until(()=>root()==='src'&&files().includes('main.py'),'switching tabs shows that tab\'s folder');
    $('files-menu').click();check(!!$('files-follow'),'Explorer menu offers Follow terminal directory');
    $('files-follow').click();type(first,'cd ..');await pause(1500);
    check(root()==='src'&&files().includes('main.py'),'with following off, cd leaves the tree in place');
    $('files-menu').click();$('files-follow').click();await until(()=>root()==='project','turning following back on catches up');
    await request('snapshot',{name:'terminal'});
    closeTab(second.tab);type(first,"printf 'FOLLOW_%s\\n' OK");await until(()=>screen(first).includes('FOLLOW_OK'),'shell still responds');
    send({type:'smoke',result:{ok:true,checks,modelRequests:0}});
  }catch(error){send({type:'smoke',result:{ok:false,checks,root:root(),cwd:boot.cwd,files:files().slice(0,8),error:error.message}});}
};
