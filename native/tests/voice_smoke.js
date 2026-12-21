'use strict';
// The real host rejects voice in smoke mode. Exercise that path once, then
// supply deterministic recognition events to the unmodified UI and live PTYs.
const createRealVoice = createVoice;
const voiceCommands = [];
let useNativeVoice = true;
createVoice = (get, post, focused, notify) => createRealVoice(get, command => {
  voiceCommands.push(command);
  if (useNativeVoice) post(command);
}, focused, notify);

window.tetherUISmoke = async first => {
  const checks = [], pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = (value, label) => { if (!value) throw Error(label); checks.push(label); };
  const screen = p => Array.from({length:p.term.buffer.active.length}, (_,i) =>
    p.term.buffer.active.getLine(i)?.translateToString(true) || '').join('\n');
  async function until(test, label) {
    const start = Date.now();
    while (!test()) { if (Date.now() - start > 10000) throw Error(label); await pause(40); }
    checks.push(label);
  }
  const say = (token, state, text) => window.tetherReceive({type:'voice', token, state, text, level:.4});
  const key = key => document.dispatchEvent(new KeyboardEvent('keydown', {key, cancelable:true}));
  const button = $('voice');
  const inline = () => document.querySelector('.voice-preview');
  const last = () => voiceCommands.at(-1);
  const idle = () => button.dataset.state === 'idle' && !inline();
  try {
    await until(() => screen(first).includes('EXPLORER>'), 'zsh ready');
    const style = getComputedStyle(first.tab.button);
    check(style.borderRadius === '0px' && style.borderWidth === '0px' && style.backgroundColor === 'rgba(0, 0, 0, 0)', 'flat active tab');
    check(document.querySelector('.brand strong').offsetWidth && $('squid').naturalWidth && !button.disabled &&
          $('new-tab').getBoundingClientRect().right <= button.getBoundingClientRect().left &&
          document.querySelector('.split-menu').getBoundingClientRect().right <= innerWidth, 'brand, tabs, voice and actions fit');
    check($('settings').getBoundingClientRect().bottom <= document.querySelector('footer').getBoundingClientRect().top &&
          $('agent').getBoundingClientRect().right <= $('workspace').getBoundingClientRect().left, 'rail fits beside workspace');
    button.click();
    await until(() => idle() && $('notice').textContent.includes('active Tether window'), 'native denial handled');
    useNativeVoice = false;
    notice('');
    send({type:'clipboard',text:'unchanged'});
    const sent = [], sub = first.term.onData(data => sent.push(data));
    const grid = [first.term.cols, first.term.rows];
    button.click();
    check(last().action === 'start' && last().id === first.id && button.dataset.state === 'connecting', 'one-click capture');
    say(2,'listening');
    say(2,'partial','draft');
    say(2,'partial','updated draft');
    check(inline()?.textContent === 'updated draft' && !sent.length && first.term.element.contains(inline()) &&
          !document.querySelector('dialog[open]') && !document.querySelector('#voice-text'), 'revisions appear inline without typing');
    check($('voice-meter').offsetWidth && $('voice-meter').style.getPropertyValue('--level') > 0, 'visible microphone feedback');
    check(grid[0] === first.term.cols && grid[1] === first.term.rows && first.term.element.contains(document.activeElement),
          'no reflow or focus theft');
    check(!key('Escape') && last().action === 'cancel' && idle(), 'escape cancels');
    window.tetherReceive({type:'menu',action:'voice'});
    await until(() => last().token === 3, 'menu shortcut starts dictation');
    say(2,'done','stale');
    check(!sent.length && !inline(), 'late result discarded');
    say(3,'listening');
    say(3,'partial','echo');
    button.click();
    check(last().action === 'stop' && button.dataset.state === 'finishing', 'second click finishes');
    say(3,'done','echo\r\nVOICE_DRAFT\x1b\x03');
    say(3,'done','duplicate');
    check(idle() && sent.length === 1 && sent[0].replace(/\x1b\[20[01]~/g,'') === 'echo VOICE_DRAFT', 'single paste without Enter or controls');
    await until(() => screen(first).includes('VOICE_DRAFT'), 'zsh received text');
    check(await request('clipboardText') === 'unchanged', 'voice leaves the pasteboard untouched');
    button.click();
    say(4,'listening');
    say(4,'partial','discard');
    key('x');
    say(4,'done','discard');
    check(idle() && last().action === 'cancel' && sent.length === 1, 'typing cancels');
    sub.dispose();
    const agent = await openPane('agent','tab');
    await until(() => screen(agent).includes('Select your agent'), 'agent picker');
    await until(() => agent.element.querySelectorAll('.provider').length === 7, 'native provider list');
    check(button.disabled, 'no dictation into picker');
    await request('snapshot',{name:'themes'});
    send({type:'input', id:agent.id, data:'\r'});
    await until(() => agent.composerReady && !button.disabled && screen(agent).includes('Ask Tether'), 'compact agent ready');
    const phases = ['thinking','working','waiting','success','idle'];
    await Promise.all(phases.map(phase => {
      const img = new Image();
      img.src = 'squid/' + phase + '.svg';
      return img.decode();
    }));
    const signal = (n, phase) => new Promise(resolve => agent.term.write('\x1b]777;tether;1;'+n+';'+phase+'\x07',resolve));
    for (const [i, phase] of phases.entries()) {
      await signal(i+1, phase);
      check($('squid').dataset.state === (phase === 'idle' ? 'success' : phase), 'squid ' + phase);
    }
    await signal(1, 'thinking');
    check($('activity').textContent === 'Reply ready', 'old phases ignored');
    await until(() => $('squid').dataset.state === 'idle', 'returns to idle');
    await request('snapshot',{name:'terminal'});
    button.click();
    say(5,'listening');
    say(5,'partial','Explain the changes in this folder');
    await pause(200);
    const rect = inline().getBoundingClientRect(), bounds = agent.term.element.getBoundingClientRect();
    check(rect.width && rect.height && rect.left >= bounds.left && rect.right <= bounds.right &&
          rect.top >= bounds.top && rect.bottom <= bounds.bottom, 'partial stays in active agent');
    await request('snapshot',{name:'explorer'});
    say(5,'finishing');
    say(5,'done','Explain the changes in this folder.');
    await until(() => screen(agent).includes('Explain the changes'), 'agent received text after pause');
    check(agent.composerReady && idle(), 'agent did not submit');
    button.click();
    selectTab(first.tab);
    say(6,'done','wrong pane');
    check(idle() && last().action === 'cancel' && !screen(first).includes('wrong pane'), 'pane switch cancels');
    button.click();
    window.tetherReceive({type:'program',id:first.id,program:'claude'});
    say(7,'done','wrong program');
    check(idle() && last().action === 'cancel', 'detected CLI change cancels');
    button.click();
    say(8,'listening');
    check(!key('Enter') && last().action === 'stop', 'Enter finishes dictation without submitting');
    say(8,'error','Microphone unavailable');
    check(idle() && $('notice').textContent === 'Microphone unavailable', 'visible input errors');
    send({type:'smoke',result:{ok:true,checks,viewport:[innerWidth,innerHeight]}});
  } catch(error) {
    send({type:'smoke',result:{ok:false,checks,error:error.message,stack:error.stack}});
  }
};
