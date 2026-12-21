'use strict';
// The harness provides an isolated tmux socket. Never use a real saved session.
window.tetherUISmoke=async first=>{
  const checks=[],pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const until=async(fn,label)=>{
    const start=Date.now();
    while(!fn()) {if(Date.now()-start>8000)throw Error(label);await pause(60);}
    checks.push(label);
  };
  const name='assistant-test';
  let pane;
  try {
    const base=first.cwd;
    pane=await openPane('shell','tab',undefined,name);
    const text=()=>Array.from({length:pane.term.rows},(_,i)=>pane.term.buffer.active.getLine(i)?.translateToString(true)).join('\n');
    await until(()=>text().includes('EXPLORER>'),'tmux attached');
    send({type:'input',id:pane.id,data:'cd src\r'});
    await until(()=>pane.cwd===base+'/src','saved shell drives the directory');
    $('chat').click();
    await until(()=>assistant.active(),'in-session chat');
    $('ask').value='Inspect context directory in tmux';$('ask').dispatchEvent(new Event('input'));
    $('chat-send').click();
    await until(()=>$('thread').textContent.includes('src | chat | main.py'),'tmux request used the active shell cwd');
    await request('endSession',{session:name});
    send({type:'smoke',result:{ok:true,checks}});
  }catch(error){
    try{ await request('endSession',{session:name}); }catch(_){}
    send({type:'smoke',result:{ok:false,checks,error:error.message,notice:$('notice').textContent,cwd:pane?.cwd}});
  }
};
