'use strict';
// Exercise the real packaged bridge and Unix socket fixture. Speech events
// are synthetic. This test never activates the microphone or a model.
const makeVoice = createVoice, speechCommands = [];
createVoice = (get, post, focused, notify) => makeVoice(get, command => speechCommands.push(command), focused, notify);

window.tetherUISmoke = async first => {
  const checks = [], sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
  const state = () => document.body.dataset.chatState;
  const check = (ok, label) => {if (!ok) throw Error(label); checks.push(label);};
  async function until(fn, label) {
    const start = Date.now();
    while (!fn()) {
      if (Date.now() - start > 10000) throw Error(label + ' timed out, ' + state());
      await sleep(40);
    }
    checks.push(label);
  }
  const shoot = async name => { await sleep(150); await request('snapshot',{name}); };
  const say = (state,text) => window.tetherReceive({type:'voice', token:speechCommands.at(-1).token, state, text, level:0.4});
  const ask = $('ask'), mode = $('agent-mode'), review = $('chat-review'), thread = $('thread');
  const type = prompt => {ask.value = prompt; ask.dispatchEvent(new Event('input'));};
  const submit = prompt => {type(prompt); $('chat-send').click();};
  try {
    await until(() => state() === 'ready' && first?.shell?.editing(),'Tether starts at a real zsh prompt');
    check(!assistant.active() && panes.size === 1 && activePane === first && ask.hidden &&
          $('voice').closest('#chat-input') && !$('chat-send').disabled,'voice and send on the terminal command line');
    await shoot('terminal');
    $('chat').click();
    await until(()=>assistant.active(),'Chat opens in the same session');
    check(assistant.active() && panes.size === 1 && tabs.length === 1 && activePane === first && document.activeElement === ask &&
          !mode.disabled && mode.getAttribute('aria-checked') === 'false' && !$('voice').disabled,
          'Tether in the live terminal without a provider picker or active tools');
    const id = assistant.target.id;
    check(id && await request('assistantStart') === id,'reopening uses the same worker');
    check(mode.offsetWidth > 85 && $('chat-send').getBoundingClientRect().right < innerWidth &&
          mode.getBoundingClientRect().bottom < document.querySelector('footer').getBoundingClientRect().top,
          'Agent mode and Send fit in the window');
    type('Please replace now');
    ask.setSelectionRange(7,14);
    $('voice').click();
    say('listening'); say('partial','speak'); say('partial','talk to me');
    check(ask.value === 'Please talk to me now' && $('chat-send').disabled,'inline speech revises only the selection');
    voice.cancel();
    check(ask.value === 'Please replace now' && ask.selectionStart === 7 && ask.selectionEnd === 14,
          'cancelling restores the precise draft and selection');
    $('voice').click();
    say('listening'); say('partial','show'); say('done','say hello');
    check(ask.value === 'Please say hello now' && !thread.childElementCount && !$('chat-send').disabled,
          'final speech is editable and never auto-sent');
    $('chat-send').click();
    check(await request('assistantHide'), 'main window actually hides during a task');
    await until(() => state() === 'ready' && thread.querySelector('pre'),'chat streams using the isolated transport');
    check(await request('assistantShow'), 'background answer survives reopening the window');
    check(thread.textContent.includes('🦑') && !thread.textContent.includes('HIDDEN_REASONING_FIXTURE') &&
          !thread.querySelector('.chat-output img') && thread.textContent.includes('<img'),
          'answer text is inert and private reasoning is absent');
    thread.querySelector('.code-tools button').click();
    check(await request('clipboardText') === "print('Hi')",'copy code only to the test pasteboard');
    submit('Stop me');
    await until(() => state() === 'working','streaming response');
    $('chat-send').click();
    await until(() => state() === 'ready' && thread.textContent.includes('Stopped'),'stop interrupts generation');
    mode.click();
    await until(() => state() === 'agent' && mode.getAttribute('aria-checked') === 'true','turn on tools in place');
    check(!$('folder').hidden && $('cwd').textContent === first.cwd && thread.childElementCount === 2,'terminal folder visible and conversation retained');
    submit('Write code');
    await until(() => state() === 'waiting' && !review.hidden,'review required before write');
    check(review.textContent.includes('allow.py') && review.textContent.includes('print("Hello, Tether!")') &&
          review.querySelector('.primary').getBoundingClientRect().bottom <= innerHeight - 20,'readable code and visible approval');
    await shoot('explorer');
    const terminal = await openPane();
    check(!assistant.active() && activePane===terminal && $('voice').closest('.toolbar'),'switch to a terminal while waiting');
    $('chat').click();
    await until(()=>assistant.active(),'Chat opens in the same session');
    check(id === assistant.target.id && !review.hidden && state() === 'waiting','Chat button returns to pending approval');
    review.querySelector('.primary').click();
    await until(() => state() === 'agent' && thread.querySelector('strong'),'approved edit finishes');
    check(thread.querySelector('.chat-action')?.textContent === 'Wroteallow.py','verified file result in chat');
    $('chat-location').click();
    await until(() => !$('explorer').hidden && $('file-tree').textContent.includes('allow.py'),
                'show the actual saved file in Files');
    $('files').click();
    submit('Deny this edit');
    await until(() => state() === 'waiting','second edit needs a new approval');
    review.querySelector('.decisions button').click();
    await until(() => state() === 'agent' && thread.textContent.includes('Declined'),'decline interrupts the request');
    submit('Ask me');
    await until(() => state() === 'waiting' && review.querySelector('.options button'),'clarifying question');
    review.querySelector('.options button').click();
    check(review.querySelector('input').value === 'Green','answer filled');
    review.querySelector('.primary').click();
    await until(() => state() === 'agent','question resolved');
    mode.click();
    await until(() => state() === 'ready' && mode.getAttribute('aria-checked')==='false','switch tools off');
    await shoot('themes');
    type('Keep this draft');
    await request('assistantHide');
    await request('assistantShow');
    check(id === assistant.target.id && ask.value === 'Keep this draft' && thread.childElementCount === 5,
          'close and reopen retain one agent, the draft and conversation');
    assistant.toggle();
    await until(() => state() === 'paused' && $('voice').disabled,'pause prevents new tasks and dictation');
    $('chat-retry').click();
    await until(() => state() === 'ready','resume');
    // Simulate a lost engine without asking the UI to restart it. The
    // replacement must be in chat-only mode and must not replay any task.
    await request('assistantInput', {id, payload:{type:'shutdown'}});
    await until(() => state() === 'ready' && assistant.target.id !== id &&
      thread.querySelector('.chat-reset'), 'one fresh worker recovers from a disconnect');
    check(ask.value === 'Keep this draft' && thread.childElementCount === 6 &&
          mode.getAttribute('aria-checked') === 'false','draft retained, tools off, no replay');
    $('chat-new').click(); $('chat-new').click();
    await until(() => state() === 'ready' && !thread.childElementCount,'confirmed new chat clears history');
    $('home').click();
    send({type:'smoke',result:{ok:true,checks,modelRequests:0,viewport:{width:innerWidth,height:innerHeight}}});
  } catch (error) {
    send({type:'smoke',result:{ok:false,checks,error:error.message,stack:error.stack,state:state(),
          detail:$('chat-feedback').textContent+' '+thread.textContent.slice(-300)}});
  }
};
