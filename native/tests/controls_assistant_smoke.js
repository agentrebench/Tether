'use strict';
// Hidden native test window. The harness uses a throwaway directory and
// pasteboard, a real zsh PTY, and a deterministic offline model.
window.tetherUISmoke = async first => {
  const checks = [], pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
  const check = (ok,label) => { if (!ok) throw Error(label); checks.push(label); };
  const state = () => document.body.dataset.chatState;
  const until = async (test,label) => {
    const start=Date.now();
    while (!test()) {
      if (Date.now()-start>8000) throw Error(label + ' timed out in ' + state());
      await pause(30);
    }
    checks.push(label);
  };
  const snapshot = async name => { await pause(160); await request('snapshot',{name}); };
  const panel=$('assistant'), input=$('ask'), thread=$('thread'), access=$('agent-access');
  const mode=$('agent-mode'), review=$('chat-review'), height=()=>panel.getBoundingClientRect().height;
  const type = prompt => {input.value=prompt; input.dispatchEvent(new Event('input'));};
  const submit = prompt => {assistant.show();type(prompt);$('chat-send').click();};
  const key = (target,key) => target.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  const receipt = async (prompt,text) => {
    const previous=thread.lastElementChild;
    submit(prompt);
    await until(()=>thread.lastElementChild!==previous && state()==='agent' &&
      thread.lastElementChild.querySelector('.chat-action')?.textContent===text,prompt+' gives verified receipt '+text);
  };
  const choose = async value => {
    access.click();
    $(`access-${value}`).click();
    await until(()=>state()==='agent' && access.dataset.access===value,'worker confirms '+value+' access');
  };
  const drag = async (delta,label) => {
    await pause(90);
    const divider=$('agent-divider'), rect=divider.getBoundingClientRect();
    const x=rect.left+rect.width/2,y=rect.top+rect.height/2,before=height();
    check(document.elementFromPoint(x,y)===divider && divider.getAttribute('aria-orientation')==='horizontal',label+' has a horizontal handle');
    await request('testDrag',{x,y,endX:x,endY:y+delta});
    await pause(120);
    check(Math.sign(height()-before)===-Math.sign(delta) && Math.abs(height()-before)>12 &&
      !document.body.classList.contains('resizing'),label+' drag '+before+' → '+height());
    check($('terminals').offsetHeight>50 && first.shell.editing() && panes.has(first.id),label+' preserves live shell');
  };
  try {
    await until(()=>first.shell.editing() && state()==='ready','live terminal ready');
    check(access.hidden && !$('agent-divider'),'collapsed terminal remains compact');
    mode.click();
    await until(()=>state()==='agent' && !access.hidden && $('agent-divider'),'enable agent and resize before first message');
    check(access.dataset.access==='ask' && !access.disabled && !input.hidden,'defaults to Ask');
    const original=height();
    type('Describe this project\nand explain\nthe tests');
    await pause(120);
    check(height()>original+10,'multiline drafts grow without dragging');
    type('');
    await pause(120);
    await drag(-65,'draft up');
    const draft=height();
    await drag(28,'draft down');
    key($('agent-divider'),'ArrowUp');
    check(Math.abs(draft-height())<13,'arrow key resizes input');
    $('agent-divider').dispatchEvent(new MouseEvent('dblclick'));
    await pause(80);
    check(Math.abs(height()-original)<2,'double-click resets draft height');
    access.click();
    check(document.querySelectorAll('[role=menuitemradio]').length===2 && document.activeElement===$('access-ask'),
          'menu focuses the selected permission');
    key(document.activeElement,'ArrowDown');
    check(document.activeElement===$('access-full'),'arrow navigation');
    await snapshot('terminal');
    key(document.activeElement,'Escape');
    check(access.getAttribute('aria-expanded')==='false' && access.dataset.access==='ask','Escape dismisses without changing access');
    submit('Format reply');
    await until(()=>state()==='agent' && thread.querySelector('.chat-output.formatted table'),'structured reply');
    const answer=thread.querySelector('.chat-output');
    check(answer.querySelector('h3')?.textContent==='Session report' && answer.querySelector('ol li ul em')?.textContent==='current' &&
      answer.querySelectorAll('.task-item').length===2 && answer.querySelector('strong')?.textContent==='build','heading, emphasis, nested lists and tasks');
    check(answer.querySelectorAll('th[scope=col]').length===3 && answer.querySelectorAll('tbody tr').length===2 &&
      answer.querySelector('tbody tr td:last-child').style.textAlign==='right','table structure and alignment');
    check(!answer.querySelector('a,img,script') && answer.textContent.includes('<img') && !window.INJECTED,'raw HTML and links are inert');
    check(answer.querySelector('pre .hljs-keyword')?.textContent==='def' && answer.querySelector('.code-tools span').textContent==='Python','highlighted Python code');
    answer.querySelector('.code-tools button').click();
    check(await request('clipboardText')==='def greet(name):\n    print("Hi", name)','exact code without fences');
    await drag(-50,'reply up');
    const savedHeight=height();
    thread.scrollTop=0;
    await snapshot('themes');
    assistant.hide();await pause(80);assistant.show();await pause(100);
    check(Math.abs(height()-savedHeight)<2,'conversation height survives collapse');
    await drag(35,'reply down');
    $('chat-size').click();await pause(80);
    check(!$('agent-divider') && height()>savedHeight,'maximize has no stray divider');
    $('chat-size').click();await pause(100);
    check($('agent-divider') && height()<savedHeight,'restore remembers split');
    $('app-theme').value='tether-light';$('app-theme').dispatchEvent(new Event('change'));
    check(first.term.options.theme.background===appThemes['tether-light'].p[0] &&
      document.documentElement.style.colorScheme==='light' &&
      JSON.parse(localStorage.getItem('appearance')).theme==='tether-light','Tether Light recolors the live terminal and persists');
    key($('agent-divider'),'End');
    await pause(100);
    thread.scrollTop=answer.querySelector('.table-scroll').offsetTop-thread.offsetTop-8;
    await snapshot('light');
    $('agent-divider').dispatchEvent(new MouseEvent('dblclick'));
    await receipt('Inspect files','Exit 0ls -la src');
    submit('Write code');
    await until(()=>state()==='waiting' && !review.hidden,'Ask pauses before writing');
    check(access.disabled && mode.disabled && review.textContent.includes('allow.py'),'pending review locks mode and shows exact path');
    await drag(-35,'approval');
    check(review.querySelector('.primary').getBoundingClientRect().bottom<innerHeight-15,'approval stays reachable');
    review.querySelector('.decisions button').click();
    await until(()=>state()==='agent' && thread.lastElementChild.textContent.includes('Declined'),'decline stops edit');
    await choose('full');
    check(input.offsetWidth>60 && $('chat-send').getBoundingClientRect().right<innerWidth,'full access leaves room for voice and text');
    $('files').click();
    await until(()=>$('file-tree').textContent.includes('README.md'),'file list active');
    await explorer.preview('src/main.py');
    dockPreview('right');
    await pause(180);
    const fits=node=>node.getBoundingClientRect().right<=panel.getBoundingClientRect().right+1;
    check(input.offsetWidth>=56 && [access,$('voice'),$('chat-send'),$('chat-collapse')].every(fits),
      'narrow split has visible controls and a usable input ('+input.offsetWidth+' of '+panel.offsetWidth+')');
    const wide=chatElement('div','chat-output');
    answer.after(wide);
    await renderAnswer(wide,'| A | B | C | D | E | F | G | H | I | J | K | L |\n'+'| --- '.repeat(12)+'|\n'+'| value '.repeat(12)+'|',()=>{});
    const region=wide.querySelector('.table-scroll');
    check(region && region.scrollWidth>region.clientWidth && thread.scrollWidth<=thread.clientWidth+1,
      'wide tables scroll without widening the conversation');
    wide.remove();
    $('files').click();await pause(120);
    check(first===activePane && access.dataset.access==='full','docking keeps the original scope');
    await receipt('Write code','Wroteallow.py');
    await receipt('Edit code','Editedallow.py');
    await receipt('Create folder','Exit 0mkdir -p reports');
    access.click();
    await snapshot('explorer');
    key(document.activeElement,'Escape');
    submit('Delete code');
    await until(()=>state()==='waiting' && review.textContent.includes('rm allow.py'),'Full access still reviews deletion');
    await snapshot('btop');
    review.querySelector('.decisions button').click();
    await until(()=>state()==='agent','decline deletion');
    await choose('ask');
    submit('Redirect');
    await until(()=>state()==='waiting' && review.textContent.includes('pwd > local.txt'),'redirect requires review');
    review.querySelector('.primary').click();
    await until(()=>state()==='agent' && thread.lastElementChild.querySelector('.chat-action')?.textContent==='Exit 0pwd > local.txt','one reviewed shell command runs');
    await choose('full');
    send({type:'input',id:first.id,data:'cd src\r'});
    await until(()=>first.cwd.endsWith('/src') && access.dataset.access==='ask','cd resets permissions');
    assistant.hide();
    await choose('full');
    check(first.element.contains(document.activeElement) && input.hidden,'changing permissions from the shell preserves terminal input');
    mode.click();await until(()=>state()==='ready' && access.hidden,'turn off hides permission button');
    mode.click();await until(()=>state()==='agent' && access.dataset.access==='ask','new agent session returns to Ask');
    send({type:'smoke',result:{ok:true,checks,viewport:{width:innerWidth,height:innerHeight}}});
  } catch(error) {
    send({type:'smoke',result:{ok:false,checks,error:error.message,stack:error.stack,
      state:state(),height:height(),receipt:thread.lastElementChild?.querySelector('.chat-action')?.textContent}});
  }
};
