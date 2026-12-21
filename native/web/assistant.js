'use strict';

// NDJSON is split at arbitrary UTF-8 byte boundaries by the native pipe.
function assistantFrames(receive) {
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let pending = '';
  return bytes => {
    pending += decoder.decode(bytes, {stream:true});
    const lines = pending.split('\n');
    pending = lines.pop();
    if (pending.length > 512 * 1024) throw Error('Agent response exceeded its limit.');
    for (const line of lines) {
      if (line.length > 512 * 1024) throw Error('Agent response exceeded its limit.');
      const event = JSON.parse(line);
      if (event.v !== 1 || typeof event.type !== 'string') throw Error('Unknown agent protocol.');
      receive(event);
    }
  };
}

function chatElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function createAssistant({$, request, send, notice, voice, changed, openFiles, refreshFiles, refresh, homeDirectory, returnToShell}) {
  const root = $('assistant'), input = $('ask'), sendButton = $('chat-send');
  const thread = $('thread'), review = $('chat-review'), mode = $('agent-mode');
  const accessButton = $('agent-access');
  let access = 'ask', granting = '';
  const feedback = $('chat-feedback'), retry = $('chat-retry'), memoryButton = $('memory'), outputButton = $('with-output');
  const target = {kind:'assistant', id:0, composerReady:false, beginDictation};
  let state = 'starting', enabled = false, folder = '', model = '', turn;
  let parse, restarting = false, connecting = false, bootTimer, confirmTimer, confirmation;
  let connected = false, lastRecovery = -Infinity, newSession = false;
  let pane, selected, composing = false, expanded = false, sending = false, binding = '';
  let memory = true, includeOutput = true;
  const conversations = new Map();
  const visible = () => !root.hidden;
  const active = () => visible() && composing;
  const owner = () => turn?.pane || pane;
  const key = item => JSON.stringify([item?.id, item?.cwd, memory]);
  const restrictedFolder = () => folder === '/' || folder === homeDirectory() ||
    /\/(?:\.ssh|\.gnupg|\.aws|\.kube|\.tether|keychains)(?:\/|$)/i.test(folder);
  try { memory = localStorage.getItem('terminal-memory') !== 'off'; } catch (_) {}

  const status = () => ({
    starting:'Starting…', ready:'Ready', agent:'Agent mode on', loading:'Loading model…',
    thinking:'Thinking', working:'Working', waiting:'Waiting for you', stopping:'Stopping…',
    paused:'Paused', offline:'Offline', elsewhere:'Working in another window'
  })[state];
  const phase = () => ({loading:'thinking',thinking:'thinking',working:'working',waiting:'waiting'})[state] || 'idle';
  const available = () => state === 'ready' || state === 'agent';
  const command = (type, fields={}) => {
    const scoped = type === 'submit' || type === 'reset' || type === 'access';
    return request('assistantInput', {id:target.id, payload:{type, ...fields},
      ...(scoped ? {pane:pane.id, expected:folder, memory,
        terminal:type === 'submit' && includeOutput ? pane.shell?.recent() || '' : ''} : {})});
  };
  const copy = text => send({type:'clipboard', text});
  const focus = () => {
    if (!active() || document.querySelector('dialog[open]')) return;
    (review.hidden ? input : review.querySelector('.review-fields'))?.focus({preventScroll:true});
  };
  const canFollow = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight < 70;
  let atEnd = true;
  const follow = () => { atEnd = true; thread.scrollTop = thread.scrollHeight; };
  thread.addEventListener('scroll', () => { if (thread.clientHeight) atEnd = canFollow(); });
  const cancelVoice = () => voice.targetChanged(target);

  function resize() {
    if (!input.hidden) {
      // Measure the text independently of the height the divider stretched
      // this textarea to, otherwise it can grow but can never shrink.
      input.style.setProperty('height','0px','important');
      input.style.removeProperty('--draft-height');
      const natural = input.scrollHeight + 'px';
      input.style.setProperty('height',natural);
      input.style.setProperty('--draft-height',natural);
    }
    accessButton.disabled = !available() || sending || restrictedFolder();
    const stop = !!turn;
    sendButton.disabled = stop ? state === 'stopping' :
      !available() || sending || (composing && !input.value.trim()) || input.getAttribute('aria-busy') === 'true';
    sendButton.dataset.stop = String(stop);
    sendButton.querySelector('use').setAttribute('href', stop ? '#i-stop' : '#i-send');
    sendButton.title = stop ? 'Stop task' : composing ? 'Send to Tether · Return' :
      pane?.shell?.editing() ? 'Send the current zsh line to Tether · ⌘Return' : 'Talk to Tether · ⌘1';
    sendButton.setAttribute('aria-label', stop ? 'Stop task' : 'Send to Tether');
  }

  // Revisions always replace the original selection. Cancel restores the
  // exact draft and caret, even when the recognizer changes earlier words.
  function beginDictation() {
    focus();
    const original = input.value, start = input.selectionStart, end = input.selectionEnd;
    input.setAttribute('aria-busy', 'true');
    function preview(text) {
      input.value = original;
      input.setSelectionRange(start, end);
      if (text) {
        const before = start && !/\s$/.test(original.slice(0,start)) ? ' ' : '';
        const after = end < original.length && !/^[\s.,?!]/.test(original.slice(end)) ? ' ' : '';
        const value = before + text + after;
        if (original.length + value.length - (end - start) <= input.maxLength)
          input.setRangeText(value, start, end, 'end');
        else notice('Shorten your draft to make room for dictation.');
      }
      resize();
    }
    resize();
    return {preview, finish(text) {
      input.removeAttribute('aria-busy');
      preview(text);
    }};
  }

  function feedbackText(text='', action='') {
    feedback.hidden = !text;
    feedback.querySelector('span').textContent = text;
    $('chat-setup').hidden = true;
    retry.hidden = !action;
    retry.textContent = action;
  }
  function setState(next, publish=true) {
    state = next;
    const ready = available();
    document.body.dataset.chatState = state;
    $('chat').dataset.waiting = String(state === 'waiting');
    $('chat').title = 'Talk to Tether · ' + status() + ' · ⌘1';
    target.composerReady = !!target.id && (ready || !!turn) && review.hidden;
    if (!target.composerReady) cancelVoice();
    mode.disabled = !ready;
    $('chat-new').disabled = !ready;
    memoryButton.disabled = !ready || sending;
    if (turn) {
      turn.avatar.src = 'squid/' + phase() + '.svg';
      turn.note.textContent = status();
    }
    resize();
    changed();
    if (publish) send({type:'assistantState',state,enabled,model});
  }

  function shared(event) {
    if (!event.id || turn) return;
    resetAccess();
    if (target.id !== event.id) {
      target.id = event.id;
      parse = assistantFrames(receive);
      connected = true;
    }
    enabled = !!event.enabled;
    model = event.model;
    renderMode();
    setState(event.state, false);
    if (state === 'paused') feedbackText('Tether is paused.', 'Resume');
    else if (state === 'offline') feedbackText('Tether is offline.', 'Retry');
    else feedbackText();
  }

  function resetAccess() {
    if (accessButton.getAttribute('aria-expanded') === 'true') dismissMenu();
    access = 'ask';
    granting = '';
  }
  function chooseAccess() {
    if (accessButton.getAttribute('aria-expanded') === 'true') { dismissMenu(true); return; }
    const origin = binding;
    const choice = (value, label, description) => ({
      id:'access-' + value, label, description, radio:true, checked:access === value,
      action() {
        if (!visible() || binding !== origin || accessButton.disabled || !enabled) return;
        if (access === value) { active() ? focus() : returnToShell(); return; }
        granting = value === 'full' ? origin : '';
        void control('access',{access:value});
      }
    });
    showMenu({anchor:accessButton, label:'Agent permissions', items:[
      choice('ask','Ask','Read files and inspect the project. Ask before edits.'),
      choice('full','Full access','Also edit files and run local checks in this folder.')
    ], footnote:'Both modes ask before destructive or sensitive actions. Full access ends when you change folders or panes.'});
  }
  function renderMode() {
    if (!enabled) resetAccess();
    mode.setAttribute('aria-checked', String(enabled));
    const restricted = restrictedFolder();
    const guidance = 'Use Browse or cd into a project to enable tools and memory.';
    mode.title = restricted ? guidance : 'Allow Tether to use tools in this directory.';
    accessButton.hidden = !enabled;
    const label = access === 'full' ? 'Full access' : 'Ask';
    accessButton.dataset.access = access;
    accessButton.querySelector('span').textContent = label;
    accessButton.setAttribute('aria-label', 'Agent permissions · ' + label);
    accessButton.title = restricted ? guidance : label + ' · Change permissions for this folder';
    $('ask').placeholder = enabled && restricted ? guidance : '';
    const pinned = !!turn && pane?.cwd !== folder;
    const location = $('chat-location');
    location.querySelector('bdi').textContent = folder;
    location.dataset.pinned = String(pinned);
    location.title = (pinned ? 'Task pinned to ' : 'Task folder · ') + folder;
    location.setAttribute('aria-label', location.title);
    $('chat-model').textContent = model;
    memoryButton.textContent = restricted ? 'No project' : memory ? 'Memory on' : 'Memory off';
    memoryButton.setAttribute('aria-pressed', String(memory && !restricted));
    memoryButton.title = restricted ? guidance : memory ? 'Using project notes and work history. Click to switch to a private chat.' :
      'Project notes and work history are off. Click to restore them.';
    const recent = pane?.shell?.recent();
    outputButton.hidden = !recent || !!turn;
    outputButton.setAttribute('aria-pressed', String(includeOutput));
    outputButton.title = includeOutput ? 'Include the last completed command in this folder. Click to exclude.' :
      'Last output excluded. Click to include.';
    $('line-hint').textContent = turn ? status() : pane?.shell?.editing() ?
      '⌘↵  Send line to Tether' : '⌘1  Talk to Tether';
  }

  function display(write, reveal) {
    composing = write;
    expanded = reveal;
    input.hidden = !write;
    $('line-hint').hidden = write;
    root.classList.toggle('composing', write);
    if (!expanded) maximize(false);
    $('chat-bar').hidden = thread.hidden = !expanded || !thread.childElementCount;
    $('home').setAttribute('aria-pressed', String(active()));
    $('chat').setAttribute('aria-pressed', String(visible() && (write || reveal)));
    renderMode();
    resize();
    changed();
  }

  function maximize(value) {
    root.classList.toggle('expanded',value);
    const button = $('chat-size');
    button.title = value ? 'Restore terminal' : 'Expand conversation';
    button.setAttribute('aria-label',button.title);
    button.querySelector('use').setAttribute('href',value ? '#i-restore' : '#i-expand');
  }

  function attach(next) {
    selected = next;
    const shell = next?.kind === 'shell' && !next.closed ? next : null;
    const show = !!shell && (!turn || turn.pane === shell);
    root.hidden = memoryButton.hidden = $('chat-model').hidden = !show;
    if (!show) {
      if (!turn) resetAccess();
      cancelVoice();
      document.querySelector('.actions').prepend($('voice'));
      $('home').setAttribute('aria-pressed','false');
      $('chat').setAttribute('aria-pressed','false');
      changed();
      return;
    }
    if (!turn && binding !== key(shell)) {
      resetAccess();
      cancelVoice();
      if (binding && pane && !pane.closed) {
        conversations.set(binding, {nodes:[...thread.childNodes], draft:input.value, expanded, composing});
        while (conversations.size > 8) conversations.delete(conversations.keys().next().value);
      }
      const wasWriting = pane === shell && composing;
      binding = key(shell);
      pane = shell;
      folder = shell.cwd;
      const saved = conversations.get(binding);
      conversations.delete(binding);
      input.value = saved?.draft || '';
      thread.replaceChildren(...(saved?.nodes || []));
      expanded = !!saved?.expanded;
      composing = !!saved?.composing || wasWriting;
      maximize(false);
    }
    if ($('voice').parentElement !== $('ask-voice')) $('ask-voice').append($('voice'));
    display(composing,expanded);
  }
  function shellFocus() {
    if (visible() && composing && review.hidden) {
      cancelVoice();
      display(false,expanded);
    }
  }
  function updateShell(item) {
    if (item === pane && visible()) { renderMode(); resize(); }
  }

  function failed(message) {
    clearTimeout(bootTimer);
    if (turn) finish({message:'Interrupted. No task was replayed.'});
    review.hidden = true;
    enabled = false;
    renderMode();
    setState('offline');
    feedbackText(message, 'Retry');
  }
  async function start() {
    if (connecting || target.id) return;
    connecting = true;
    parse = assistantFrames(receive);
    feedbackText();
    setState('starting');
    try {
      target.id = await request('assistantStart');
      bootTimer = setTimeout(() => failed('Tether took too long to start.'), 15000);
    } catch (error) { failed(error.message); }
    finally { connecting = false; }
  }

  async function control(action, fields={}) {
    if (!target.id || turn || state === 'starting') return;
    cancelVoice();
    const previous = state;
    setState('starting');
    try {
      await command(action, fields);
    } catch (error) {
      if (action === 'access') { resetAccess(); renderMode(); }
      setState(previous); notice(error.message);
    }
    if (action === 'access' && visible() && !composing) returnToShell();
    else focus();
  }
  function toggle() {
    if (state === 'offline') {
      if (!target.id) { newSession = !!thread.childElementCount; void start(); return; }
      restarting = true;
      void control('shutdown');
    } else if (state === 'paused') void control('resume');
    else if (available()) void control('pause');
  }
  function exit() {
    resetAccess();
    target.id = 0;
    clearTimeout(bootTimer);
    const recover = connected && state !== 'offline' && state !== 'paused' &&
      performance.now() - lastRecovery > 60000;
    connected = false;
    if (turn) finish({message:'The task was interrupted. Check its files before retrying.'});
    if (restarting || recover) {
      if (recover) lastRecovery = performance.now();
      restarting = false;
      newSession = !!thread.childElementCount;
      void start();
    } else if (state !== 'offline') failed('Tether disconnected. Retry to start a fresh chat.');
  }
  function output(bytes) {
    try { parse(bytes); }
    catch (_) { failed('Couldn’t read the agent’s reply.'); }
  }

  function exchange(prompt, id, fromShell) {
    const wrapper = chatElement('article','exchange');
    const question = chatElement('div','chat-user',prompt);
    const byline = chatElement('div','chat-byline');
    const avatar = chatElement('img'), note = chatElement('span'), body = chatElement('div','chat-output');
    avatar.alt = '';
    byline.append(avatar, 'Tether', note);
    wrapper.append(question, byline, body);
    thread.append(wrapper);
    while (thread.childElementCount > 60) thread.firstElementChild.remove();
    display(!fromShell,true);
    return {id, pane, body, avatar, note, fromShell, length:0};
  }
  async function submit() {
    if (!pane || !visible() || turn || sending || !available() || input.getAttribute('aria-busy') === 'true') return;
    const origin = pane, originalBinding = binding, fromShell = !composing;
    sending = mode.disabled = memoryButton.disabled = true;
    resize();
    let prompt = '';
    try {
      const line = fromShell ? await origin.shell.takeLine() : input.value;
      if (line === null) return;
      prompt = line.trim();
      const [path, id] = await Promise.all([refresh(origin), request('assistantTurn',{id:target.id})]);
      if (pane !== origin || selected !== origin || origin.closed || path !== folder ||
          binding !== originalBinding || !available()) {
        if (fromShell && prompt && !origin.closed) {
          if (binding === originalBinding) {
            input.value = [input.value,prompt].filter(Boolean).join('\n');
          } else {
            const saved = conversations.get(originalBinding) || {};
            saved.draft = [saved.draft,prompt].filter(Boolean).join('\n');
            conversations.set(originalBinding,saved);
          }
        }
        notice('The terminal changed. Check the active folder before sending.');
        return;
      }
      if (!prompt) { show(); return; }
      if (fromShell && input.value) {
        input.value += '\n' + prompt;
        show();
        notice('Line added to your existing draft. Review it before sending.');
        return;
      }
      feedbackText();
      turn = exchange(prompt,id,fromShell);
      input.value = '';
      setState('thinking');
      if (fromShell) returnToShell();
      else focus();
      follow();
      await command('submit', {id:turn.id, enabled, access, prompt});
    } catch (error) {
      if (!input.value && binding === originalBinding) input.value = prompt;
      if (turn) { finish({message:error.message}); setState(enabled ? 'agent' : 'ready'); }
      notice(error.message);
      if (pane === origin) show();
    } finally {
      sending = false;
      mode.disabled = memoryButton.disabled = !available();
      resize();
    }
  }
  function stop() {
    if (!turn || state === 'stopping') return;
    const previous = state;
    setState('stopping');
    command('cancel', {id:turn.id}).catch(error => { if (turn) setState(previous); notice(error.message); });
  }
  function finish(event) {
    if (!turn) return;
    const stick = canFollow();
    const stopped = ['cancelled','approval_denied'].includes(event.stop_reason);
    const error = !!event.message || event.stop_reason === 'error';
    const text = stopped ? turn.body.textContent : event.message || event.output || turn.body.textContent;
    const answer = turn.body;
    void renderAnswer(answer, text, copy).then(() => {
      if (thread.contains(answer) && atEnd) follow();
    });
    turn.body.dataset.error = String(error);
    turn.note.textContent = stopped ? (event.stop_reason === 'approval_denied' ? 'Declined' : 'Stopped') :
      error ? 'Couldn’t finish' : '';
    turn.avatar.src = 'squid/' + (error || stopped ? 'idle' : 'success') + '.svg';
    if (turn.filesChanged) refreshFiles(folder);
    const restoreShell = turn.fromShell && turn.reviewed && visible() && !input.value;
    turn = null;
    review.hidden = true;
    review.replaceChildren();
    if (stick) follow();
    if (selected !== pane || pane?.closed || key(pane) !== binding) attach(selected);
    else if (restoreShell) { display(false,true); returnToShell(); }
  }

  // Pair the authorized action with the actual tool result. No tool output
  // or executable links are added to the transcript.
  function completedAction(event) {
    const action = turn.approved;
    if (!action || event.tool !== action.tool) return;
    turn.approved = null;
    turn.filesChanged = true;
    const command = event.tool === 'bash';
    let status = event.tool === 'file_write' ? 'Wrote' : 'Edited';
    if (command) status = event.background ? 'Started' : 'Ran';
    if (!event.ok) status = 'Failed';
    if (command && Number.isInteger(event.exit_code)) status = 'Exit ' + event.exit_code;
    const row = chatElement('div','chat-action');
    row.dataset.error = String(!event.ok);
    row.append(chatElement('span','',status),chatElement('code','',action.label));
    turn.body.before(row);
    if (atEnd) follow();
  }

  function reviewRequest(event) {
    if (!turn || state === 'stopping') return;
    turn.reviewed = true;
    const approval = event.type === 'approval_required';
    const actions = chatElement('div','decisions');
    const fields = chatElement('div','review-fields');
    fields.tabIndex = 0;
    const answerFields = [];
    let action;
    review.replaceChildren();
    if (approval) {
      const tool = {file_edit:'Edit a file',file_write:'Write a file',file_read:'Read a file',grep:'Search file contents',
                    lsp:'Inspect source code',bash:'Run a command',
                    web_fetch:'Fetch a web page'}[event.tool] || event.tool;
      review.append(chatElement('strong','',tool + '?'));
      const args = event.arguments;
      const names = {file_path:'File', path:'Path', command:'Command', content:'Contents',
        old_string:'Replace', new_string:'With', run_in_background:'Run in background', url:'Address'};
      for (const [key, value] of Object.entries(args)) {
        const label = names[key] || key.replaceAll('_',' ');
        const line = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        // Escape invisible controls in potentially executable text. Keep line
        // breaks and indentation intact for reviewing code and shell commands.
        const visible = line.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,
          c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
        if ((event.tool === 'bash' && key === 'command') ||
            (['file_edit','file_write'].includes(event.tool) && key === 'file_path')) {
          action = {tool:event.tool, label:visible.length > 1000 ? visible.slice(0,1000) + '…' : visible};
        }
        fields.append(chatElement('div','field-name',label),chatElement('pre','',visible || '""'));
      }
      const full = chatElement('details');
      full.append(chatElement('summary','','Full request'),chatElement('div','field-name','Working directory'),
        chatElement('div','review-path',folder),chatElement('pre','',JSON.stringify(args, null, 2)));
      fields.append(full);
    } else {
      for (const q of event.questions) {
        const label = chatElement('label','',q.question);
        const choices = chatElement('div','options');
        const field = chatElement('input');
        field.maxLength = 1024;
        field.placeholder = 'Your answer';
        for (const option of q.options.slice(0,6)) {
          const button = chatElement('button','',option);
          button.onclick = () => {field.value = option; field.focus();};
          choices.append(button);
        }
        label.append(field);
        fields.append(label, choices);
        answerFields.push({question:q.question, field});
      }
    }
    const respond = async allow => {
      if (!turn || review.hidden || state !== 'waiting') return;
      turn.approved = allow && action;
      const payload = {request_id:event.request_id};
      if (approval) payload.decision = allow ? 'allow_once' : 'deny';
      else payload.answers = allow ? answerFields.map(({question,field}) => ({question,answer:field.value.trim()})) : [];
      review.hidden = true;
      setState('thinking');
      try {
        await command(approval ? 'approval_response' : 'questions_response', payload);
        focus();
      } catch (error) {
        if (turn) {turn.approved = null; review.hidden = false; setState('waiting');}
        notice(error.message);
      }
    };
    const no = chatElement('button','',approval ? 'Decline' : 'Skip');
    const yes = chatElement('button','primary',approval ? 'Allow once' : 'Reply');
    no.onclick = () => respond(false);
    yes.onclick = () => respond(true);
    if (!approval) {
      const cancel = chatElement('button','','Stop task');
      cancel.onclick = stop;
      actions.append(cancel);
    }
    actions.append(no, yes);
    review.append(fields, actions);
    review.hidden = false;
    display(true,true);
    review.scrollTop = 0;
    setState('waiting');
    follow();
    if (active()) fields.focus({preventScroll:true});
  }

  function receive(event) {
    if (event.id && String(turn?.id) !== String(event.id)) return;
    switch (event.type) {
      case 'ready':
        clearTimeout(bootTimer);
        connected = true;
        model = event.model;
        enabled = event.enabled === true;
        access = enabled && granting && granting === binding && event.pane === pane?.id &&
          event.folder === folder && event.access === 'full' ? 'full' : 'ask';
        granting = '';
        renderMode();
        if (newSession) {
          thread.append(chatElement('div','chat-reset','Tether restarted. A new chat starts here. Earlier tasks won’t repeat.'));
          newSession = false;
          follow();
        }
        feedbackText();
        setState(enabled ? 'agent' : 'ready');
        break;
      case 'paused':
        enabled = false;
        renderMode();
        setState('paused');
        feedbackText('Tether is paused.', 'Resume');
        break;
      case 'unavailable':
        failed(event.message);
        $('chat-setup').hidden = event.setup !== 'qwen4';
        break;
      case 'session_reset':
        thread.replaceChildren();
        input.value = '';
        display(true,false);
        focus();
        break;
      case 'loading': if (turn && state !== 'stopping') setState('loading'); break;
      case 'automatic_action':
        if (turn && state !== 'stopping') turn.approved = {tool:event.tool,label:event.label};
        break;
      case 'turn_delta': {
        if (!turn || state === 'stopping' || !review.hidden) return;
        const next = ['model_started','thinking'].includes(event.kind) ? 'thinking' : 'working';
        if (state !== next) setState(next);
        if (event.kind === 'text') {
          if (turn.length < 65536) {
            const stick = canFollow();
            turn.body.append(event.text.slice(0, 65536 - turn.length));
            turn.length += event.text.length;
            if (stick) follow();
          }
          turn.note.textContent = '';
        } else if (event.kind === 'tool_running') {
          turn.note.textContent = 'Using ' + event.tool.replaceAll('_', ' ');
        } else if (event.kind === 'tool_done') completedAction(event);
        break;
      }
      case 'approval_required':
      case 'questions_required': reviewRequest(event); break;
      case 'turn_completed':
      case 'turn_failed': finish(event); break;
      case 'bridge_idle':
        if (turn) finish({message:'Task ended without a reply.'});
        setState(enabled ? 'agent' : 'ready');
        renderMode();
        break;
      case 'error':
        resetAccess();
        renderMode();
        if (turn) finish({message:event.message});
        else notice(event.message);
        setState(enabled ? 'agent' : 'ready');
        break;
    }
  }

  function show() {
    if (!visible()) return;
    if (!composing) voice.cancel();
    display(true,true);
    focus();
    follow();
  }
  function hide() {
    if (!visible()) return;
    cancelVoice();
    display(false,false);
    returnToShell();
  }

  function confirmClear(button, action) {
    const confirmed = confirmation === button;
    clearTimeout(confirmTimer);
    if (confirmation) { confirmation.removeAttribute('data-confirm'); confirmation = null; }
    if (!thread.childElementCount || confirmed) { void control(action); return; }
    button.dataset.confirm = 'Start fresh?';
    confirmation = button;
    confirmTimer = setTimeout(() => {
      button.removeAttribute('data-confirm');
      confirmation = null;
    }, 3500);
  }
  retry.onclick = toggle;
  $('chat-setup').onclick = () => {
    copy('/Applications/Tether.app/Contents/Resources/bin/tether setup --qwen4');
    notice('Copied. Paste the command into Terminal and press Return.');
  };
  $('chat-location').onclick = () => {
    if (folder !== pane?.cwd) notice('This task is pinned to ' + folder);
    else openFiles();
  };
  $('chat-prompt').onclick = () => active() ? hide() : show();
  $('chat-size').onclick = () => maximize(!root.classList.contains('expanded'));
  $('chat-collapse').onclick = hide;
  mode.onclick = () => { if (!enabled) show(); void control('mode', {enabled:!enabled}); };
  accessButton.onclick = chooseAccess;
  $('chat-new').onclick = () => confirmClear($('chat-new'), 'reset');
  memoryButton.onclick = () => {
    if (turn || !available()) return;
    if (restrictedFolder()) { $('folder').click(); return; }
    memory = !memory;
    try { localStorage.setItem('terminal-memory', memory ? 'on' : 'off'); } catch (_) {}
    attach(selected);
    show();
    notice(memory ? 'Project memory restored.' : 'Separate chat. Project memory is off.');
  };
  outputButton.onclick = () => { includeOutput = !includeOutput; renderMode(); };
  input.addEventListener('input',resize);
  input.addEventListener('keydown',event => {
    if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); hide(); return; }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!event.repeat && !turn) void submit();
    }
  });
  sendButton.onclick = () => turn ? stop() : submit();
  new ResizeObserver(() => {if (active()) resize();}).observe(root);
  new ResizeObserver(() => {if (atEnd && thread.clientHeight) follow();}).observe(thread);
  renderMode();
  return {target, active, visible, show, hide, focus, start, output, exit, toggle, stop, phase, status,
    attach, shared, shellFocus, updateShell, submit, owner, working:()=>!!turn,
    elsewhere:()=>state==='elsewhere', usingTools:() => enabled,
    forget(item) {
      if (turn?.pane === item) stop();
      for (const k of conversations.keys()) if (JSON.parse(k)[0] === item.id) conversations.delete(k);
    }};

}
