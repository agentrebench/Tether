'use strict';

// Speech revises earlier words. Preview those revisions at the xterm cursor,
// then paste a single line once. No simulated backspaces, Return or clipboard.
function voiceLine(text) {
  return String(text || '').slice(0,4096).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').trim();
}

function createVoice($, send, focused, notice) {
  const button = $('voice'), label = $('voice-label'), meter = $('voice-meter');
  const preview = document.createElement('span');
  preview.className = 'voice-preview';
  preview.setAttribute('aria-hidden','true');
  let capture, token = 0;
  const command = action => send({type:'voice', id:capture.pane.id, token:capture.token, action});
  const ready = pane => pane && !pane.closed && (pane.kind === 'shell' || pane.composerReady || pane.composerPrepared);

  function render(state) {
    if (button.dataset.state === state) return;
    button.dataset.state = state;
    label.textContent = {idle:'Voice', connecting:'Connecting…', listening:'Listening', finishing:'Finishing…'}[state];
    button.setAttribute('aria-pressed', String(!!capture));
    button.setAttribute('aria-label', capture ? 'Stop dictation' : 'Start dictation');
    button.title = capture ? 'Finish dictation · ⌥⌘V  /  Cancel · Esc' :
      button.disabled ? 'Select a terminal or an open agent prompt to dictate' : 'Dictate at the cursor · ⌥⌘V';
  }

  function position() {
    if (!capture || !preview.isConnected) return;
    const term = capture.pane.term, buffer = term.buffer.active;
    const screen = preview.parentElement;
    const row = buffer.cursorY + buffer.baseY - buffer.viewportY;
    preview.hidden = row < 0 || row >= term.rows;
    if (preview.hidden) return;
    const height = screen.clientHeight / term.rows;
    const column = Math.min(buffer.cursorX, Math.max(0, term.cols - 12));
    preview.style.top = row * height + 'px';
    preview.style.left = column * screen.clientWidth / term.cols + 'px';
    preview.style.lineHeight = height + 'px';
    preview.style.fontSize = term.options.fontSize + 'px';
    preview.style.fontFamily = term.options.fontFamily;
    preview.scrollLeft = preview.scrollWidth;
  }

  function clear(line = '') {
    if (!capture) return;
    capture.render?.dispose();
    capture.draft?.finish(line);
    clearTimeout(capture.timeout);
    capture = null;
    preview.remove();
    preview.textContent = '';
    meter.style.removeProperty('--level');
    button.disabled = !ready(focused());
    render('idle');
  }
  function cancel() {
    if (!capture) return;
    command('cancel');
    clear();
  }
  function stop() {
    if (!capture || capture.finishing) return;
    if (button.dataset.state === 'connecting') { cancel(); return; }
    capture.finishing = true;
    render('finishing');
    command('stop');
  }
  function focus(pane) {
    if (capture && pane !== capture.pane) cancel();
    button.disabled = !capture && !ready(pane);
    if (!capture) {
      button.title = button.disabled ? 'Select a terminal or an open agent prompt to dictate' : 'Dictate at the cursor · ⌥⌘V';
    }
  }
  function update({token, state, text, level}) {
    if (!capture || capture.token !== token) return;
    const pane = capture.pane;
    if (pane.closed || pane !== focused()) { cancel(); return; }
    switch (state) {
      case 'connecting':
        if (!capture.finishing) render(state);
        break;
      case 'listening':
        if (capture.finishing) break;
        render(state);
        meter.style.setProperty('--level', Math.min(1, Math.max(0, level || 0) * 2));
        break;
      case 'partial':
        if (capture.draft) { capture.draft.preview(voiceLine(text)); break; }
        preview.textContent = voiceLine(text);
        if (!preview.isConnected) pane.term.element.querySelector('.xterm-screen').append(preview);
        position();
        break;
      case 'finishing':
        capture.finishing = true;
        render(state);
        break;
      case 'done': {
        const line = voiceLine(text);
        clear(ready(pane) ? line : '');
        if (!line) { notice('No speech detected. Check your microphone and try again.'); return; }
        if (!ready(pane)) { notice('Dictation ended because the prompt changed.'); return; }
        if (!pane.beginDictation) {
          pane.term.paste(line);
          pane.term.focus();
        }
        break;
      }
      case 'cancelled': clear(); break;
      case 'error':
        clear();
        notice(text || 'Dictation unavailable.');
        break;
    }
  }

  function toggle() {
    if (capture) { stop(); return; }
    const pane = focused();
    if (!ready(pane) || document.querySelector('dialog[open]')) return;
    notice('');
    capture = {pane, token:++token, finishing:false};
    if (pane.beginDictation) capture.draft = pane.beginDictation();
    else {
      pane.term.focus();
      pane.term.scrollToBottom();
      capture.render = pane.term.onRender(position);
    }
    capture.timeout = setTimeout(() => { cancel(); notice('Dictation timed out. Try again.'); }, 75000);
    render('connecting');
    command('start');
  }
  button.onmousedown = event => event.preventDefault();
  button.onclick = toggle;
  document.addEventListener('keydown', event => {
    if (!capture || event.metaKey || event.altKey || ['Shift','Control','Meta','Alt'].includes(event.key)) return;
    if (event.key === 'Escape' || event.key === 'Enter') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) event.key === 'Escape' ? cancel() : stop();
    } else cancel(); // Never apply late speech over subsequent keyboard input.
  }, true);
  document.addEventListener('paste', cancel, true);
  document.addEventListener('beforeinput', () => { if (capture?.draft) cancel(); }, true);
  render('idle');
  return {update, focus, toggle, cancel, targetChanged: pane => { if (capture?.pane === pane) cancel(); }};
}
