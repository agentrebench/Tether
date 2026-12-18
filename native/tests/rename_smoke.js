'use strict';
// Session and pane renaming: inline fields, Enter/Escape, defaults, window
// title, saved-shell name persistence, and keystrokes staying out of the PTY.
window.tetherUISmoke=async first=>{
  const checks=[],pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const check=(value,label)=>{if(!value)throw Error(label);checks.push(label);};
  const screen=p=>Array.from({length:p.term.buffer.active.length},(_,i)=>p.term.buffer.active.getLine(i)?.translateToString(true)||'').join('\n');
  const until=async(test,label,timeout=10000)=>{const start=Date.now();while(!test()){if(Date.now()-start>timeout)throw Error(label+' timed out');await pause(35);}checks.push(label);};
  const type=(input,text)=>{input.value=text;input.dispatchEvent(new Event('input',{bubbles:true}));};
  const key=(input,name)=>input.dispatchEvent(new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));
  try{
    await until(()=>screen(first).includes('EXPLORER>'),'shell ready');
    const tab=first.tab;
    check(tab.label.textContent==='Session'&&first.title.textContent==='⌘ Terminal','default session and pane names');
    // Rename the session from its tab.
    tab.label.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
    const field=tab.button.querySelector('.rename-field');
    check(field&&document.activeElement===field&&tab.label.hidden,'double-clicking the tab opens an inline field');
    type(field,'  pilot  project\u0007 ');key(field,'Enter');
    check(!tab.button.querySelector('.rename-field')&&!tab.label.hidden,'Enter closes the field');
    check(tab.label.textContent==='pilot project'&&tab.name==='pilot project','session name is trimmed and cleaned');
    check(tab.close.getAttribute('aria-label')==='Close pilot project','tab close button describes the named session');
    check(document.activeElement===first.term.textarea,'focus returns to the terminal');
    // Escape keeps the old name.
    tab.label.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
    const again=tab.button.querySelector('.rename-field');type(again,'discarded');key(again,'Escape');
    check(tab.name==='pilot project','Escape discards the edit');
    // Rename a pane through its menu.
    first.element.querySelector('.pane-menu').click();check(!!$('pane-rename'),'pane menu offers Rename pane');
    $('pane-rename').click();
    const paneField=first.element.querySelector('.rename-field');
    check(paneField&&document.activeElement===paneField&&first.title.hidden,'Rename pane opens an inline field in the heading');
    type(paneField,'build shell');key(paneField,'Enter');
    check(first.title.textContent==='⌘ build shell'&&first.name==='build shell','pane title keeps its icon and shows the name');
    check($('terminal-status').textContent==='build shell · Shell','footer shows the pane name');
    check(first.close.getAttribute('aria-label')==='Close build shell pane','pane close button describes the named pane');
    await request('snapshot',{name:'terminal'});
    // Nothing typed into a field reached the shell.
    send({type:'input',id:first.id,data:"printf 'AFTER_%s\\n' RENAME\r"});await until(()=>screen(first).includes('AFTER_RENAME'),'shell still responds');
    check(!/pilot project|discarded|build shell/.test(screen(first).replace(/\u001b\[[^m]*m/g,'')),'rename keystrokes never reached the PTY');
    // Empty names restore the defaults.
    first.element.querySelector('.pane-menu').click();$('pane-rename').click();
    const clear=first.element.querySelector('.rename-field');type(clear,'   ');key(clear,'Enter');
    check(first.title.textContent==='⌘ Terminal'&&first.name==='','empty pane name restores the default');
    // The session's right-click menu renames too, and a new tab is independent.
    tab.button.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:200,clientY:30}));
    check(!!$('tab-rename')&&!!$('tab-close'),'tab right-click menu offers rename and close');
    $('tab-rename').click();const third=tab.button.querySelector('.rename-field');type(third,'review');key(third,'Enter');
    check(tab.name==='review','menu rename applies');
    const second=await openPane('shell','tab');await pause(200);
    check(second.tab!==tab&&second.tab.label.textContent==='Session','new session starts unnamed');
    selectTab(tab);await pause(100);
    check(tabs.length===2&&tab.label.textContent==='review'&&second.tab.label.textContent==='Session','names stay with their own sessions');
    // Saved shells remember their names across a reopen (localStorage by tmux name).
    const names=JSON.parse(localStorage.getItem('paneNames')||'{}');
    check(Object.keys(names).length===0,'ephemeral panes are not persisted');
    const saved={id:0,kind:'shell',session:'smoke_saved',title:document.createElement('span'),close:document.createElement('button'),name:''};
    setPaneName(saved,'long task');
    check(JSON.parse(localStorage.getItem('paneNames')).smoke_saved==='long task','saved shell names persist by tmux session');
    setPaneName(saved,'');check(!('smoke_saved' in JSON.parse(localStorage.getItem('paneNames'))),'clearing a saved shell name forgets it');
    closePane(second);await pause(150);
    check(tabs.length===1&&tab.name==='review','closing another session keeps this name');
    send({type:'smoke',result:{ok:true,checks,modelRequests:0}});
  }catch(error){send({type:'smoke',result:{ok:false,checks,error:error.message}});}
};
