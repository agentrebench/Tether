'use strict';
// New tabs and agent tab labels. Run with --conversation --script tabs_smoke.js:
// ./claude is the model-free PTY fixture, detected by the host as a foreground
// process. Its topic is a simulated OSC title; no model CLI or request is used.
window.tetherUISmoke=async first=>{
  const checks=[],pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const check=(value,label)=>{if(!value)throw Error(label);checks.push(label);};
  const screen=p=>Array.from({length:p.term.buffer.active.length},(_,i)=>p.term.buffer.active.getLine(i)?.translateToString(true)||'').join('\n');
  const until=async(test,label,timeout=10000)=>{const start=Date.now();while(!test()){if(Date.now()-start>timeout)throw Error(label+' timed out');await pause(40);}checks.push(label);};
  const write=(pane,data)=>new Promise(resolve=>pane.term.write(data,resolve));
  const labels=()=>tabs.map(tab=>tab.label.textContent).join('|');
  try{
    await until(()=>screen(first).includes('EXPLORER>'),'shell ready');
    const one=first.tab,button=$('new-tab');
    check(labels()==='Session','a plain shell tab keeps the default name');
    const strip=$('tabs').getBoundingClientRect(),plus=button.getBoundingClientRect(),bar=document.querySelector('.toolbar').getBoundingClientRect();
    check(plus.width>0&&plus.left>=one.button.getBoundingClientRect().right-1&&plus.top>=bar.top&&plus.bottom<=bar.bottom&&plus.left<strip.right+30,'new tab button sits in the top bar beside the tabs');
    button.click();await until(()=>tabs.length===2&&panes.size===2&&activeTab===tabs[1],'new tab button opens and selects a second tab');
    const two=tabs[1],second=[...panes.values()].find(pane=>pane.tab===two);
    check(one.element.hidden&&!two.element.hidden&&first.tab===one,'the first session keeps running behind the new tab');
    const a=one.button.getBoundingClientRect(),b=two.button.getBoundingClientRect();
    check(Math.abs(a.top-b.top)<1&&b.left>=a.right,'tabs are laid out horizontally');
    await until(()=>screen(second).includes('EXPLORER>'),'new tab reaches a shell prompt');
    send({type:'input',id:second.id,data:'./claude\r'});
    await until(()=>labels()==='Session|Claude','tab is named after the agent running in it');
    check(two.button.classList.contains('agent')&&!one.button.classList.contains('agent'),'agent tabs are marked');
    await write(second,'\x1b]0;✳ Fix login bug\x07');
    check(labels()==='Session|Claude · Fix login bug','the agent\'s session title is shown without its status glyph');
    await write(second,'\x1b]2;Claude Code\x07');
    check(labels()==='Session|Claude','a title that only repeats the agent name is not doubled');
    selectTab(one);send({type:'input',id:first.id,data:'./claude\r'});
    await until(()=>labels()==='Claude|Claude 2','two untitled agent tabs are numbered');
    await write(first,'\x1b]0;Review PR\x07');
    check(labels()==='Claude · Review PR|Claude','a topic replaces the number');
    setTabName(one,'mine');check(labels()==='mine|Claude','a manual name wins over the agent name');
    setTabName(one,'');check(labels()==='Claude · Review PR|Claude','clearing the manual name restores the agent name');
    await request('snapshot',{name:'terminal'});
    send({type:'input',id:first.id,data:'\u0003'});
    await until(()=>labels()==='Session|Claude','leaving the agent restores the default name');
    window.tetherReceive({type:'menu',action:'tab'});
    await until(()=>tabs.length===3&&activeTab===tabs[2],'New Tab menu command opens a third tab');
    window.tetherReceive({type:'menu',action:'nextTab'});await pause(60);check(activeTab===one,'Next Tab wraps to the first tab');
    window.tetherReceive({type:'menu',action:'previousTab'});await pause(60);check(activeTab===tabs[2],'Previous Tab wraps to the last tab');
    $('new').click();await until(()=>panes.size===4&&tabs.length===3,'Terminal still opens a pane inside the current tab');
    closeTab(tabs[2]);closeTab(two);await pause(150);
    check(tabs.length===1&&activeTab===one&&labels()==='Session','closing tabs returns to the first session');
    send({type:'input',id:first.id,data:"printf 'TABS_%s\\n' OK\r"});await until(()=>screen(first).includes('TABS_OK'),'first shell still responds');
    send({type:'smoke',result:{ok:true,checks,modelRequests:0}});
  }catch(error){send({type:'smoke',result:{ok:false,checks,labels:labels(),error:error.message}});}
};
