'use strict';
// A second WebView uses the same worker. Coordinate via the isolated test
// pasteboard so no test-only action or cross-window channel ships in the app.
const waitForTest = async (test,label) => {
  const started=Date.now();
  while (!await test()) {
    if (Date.now()-started>12000) throw Error(label);
    await new Promise(resolve=>setTimeout(resolve,50));
  }
};
async function askWindow(prompt) {
  assistant.show(); $('ask').value=prompt; $('ask').dispatchEvent(new Event('input'));
  $('chat-send').click();
}
const textInWindow=()=>$('thread').textContent;
window.tetherUISmoke=async first=>{
  const checks=[];
  try{
    await waitForTest(()=>document.body.dataset.chatState==='ready'&&first.shell.editing(),'initial shell');
    await askWindow('Inspect context project in first window');
    await waitForTest(()=>textInWindow().includes('project | chat') && !assistant.working(),'first question');
    const worker=assistant.target.id;
    checks.push('answered in first window');
    send({type:'newWindow'});
    await waitForTest(()=>windowCount===2,'second window');
    await waitForTest(async()=>await request('clipboardText')==='pending','waiting for approval in second window');
    if(!$('chat-review').hidden || !assistant.elsewhere() || textInWindow().includes('Write code'))throw Error('response leaked');
    checks.push('first window receives availability only');
    let denied=false;
    try{ await request('assistantInput',{id:worker,payload:{type:'approval_response',decision:'allow_once',request_id:'not-authorized'}}); }
    catch (_) { denied=true; }
    if (!denied) throw Error('another window can answer an approval');
    checks.push('cross-window approval refused');
    send({type:'clipboard',text:'checked'});
    await waitForTest(async()=>await request('clipboardText')==='worker-'+worker,'other window completed with same worker');
    await waitForTest(()=>document.body.dataset.chatState==='ready','tools switched off');
    checks.push('same assistant id across windows, only second shell changed');
    await askWindow('Inspect context again in first window');
    await waitForTest(()=>!assistant.working() && $('thread').childElementCount===2,'first window retained context');
    if(!textInWindow().includes('project | chat')||textInWindow().includes('allow.py'))throw Error('mismatched folder');
    checks.push('first window retained project and conversation on return');
    send({type:'smoke',result:{ok:true,checks}});
  }catch(e){send({type:'smoke',result:{ok:false,checks,error:e.message,notice:$('notice').textContent,state:document.body.dataset.chatState}});}
};
document.addEventListener('DOMContentLoaded',async()=>{
  try {
    await waitForTest(()=>boot,'bootstrap');
    if(boot.home)return;
    await waitForTest(()=>activePane?.shell?.editing() && document.body.dataset.chatState==='ready','second shell active');
    send({type:'input',id:activePane.id,data:'cd src\r'});
    await waitForTest(()=>activePane.cwd.endsWith('/src'),'second directory');
    $('agent-mode').click();
    await waitForTest(()=>document.body.dataset.chatState==='agent','secondary tools');
    await askWindow('Write code');
    await waitForTest(()=>!$('chat-review').hidden,'private approval');
    if(textInWindow().includes('first window'))throw Error('first question leaked');
    send({type:'clipboard',text:'pending'});
    await waitForTest(async()=>await request('clipboardText')==='checked','owner check');
    $('chat-review').querySelector('.primary').click();
    await waitForTest(()=>document.body.dataset.chatState==='agent','secondary write');
    await askWindow('Inspect context folder in second window');
    await waitForTest(()=>textInWindow().includes('src | tools')&&textInWindow().includes('allow.py')&&!assistant.working(),'second shell result');
    $('agent-mode').click();
    await waitForTest(()=>document.body.dataset.chatState==='ready','chat only');
    send({type:'clipboard',text:'worker-'+assistant.target.id});
  }catch(e){send({type:'smoke',result:{ok:false,error:'secondary '+e.message,notice:$('notice').textContent,state:document.body.dataset.chatState}});}
});
