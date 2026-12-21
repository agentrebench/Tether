'use strict';
// Display adapter only: C owns PTYs/activity/game state; Python owns preferences
// and agent behavior. Terminal bytes are never inserted as HTML or JavaScript.
const $ = id => document.getElementById(id);
const send = body => window.webkit.messageHandlers.tether.postMessage(body);
const requests = new Map(), panes = new Map(), tabs = [];
let requestID = 0, tabID = 0, activeTab, activePane, boot, settings, selectedTheme;
let previewPane, previewSettings, orb, noticeTimer, windowCount = 1, windowTitle = '';
let appearance = {font: 'Tether Mono', size: 14, theme:'tether', copyOnSelect:true, persist:false};
try { Object.assign(appearance, JSON.parse(localStorage.getItem('appearance') || '{}')); } catch (_) {}
if (!Number.isFinite(appearance.size) || appearance.size < 11 || appearance.size > 24) appearance.size = 14;
if (typeof appearance.font !== 'string' || appearance.font.length > 120) appearance.font = 'Tether Mono';
appearance.copyOnSelect=appearance.copyOnSelect!==false;appearance.persist=appearance.persist===true;
const savePreferences=()=>{try{localStorage.setItem('appearance',JSON.stringify(appearance));}catch(_){}};
// Saved shells are named tmux sessions on Tether's private server. Names are
// plain tokens the host validates; they never carry user text.
const sessionName=()=>'s'+Date.now().toString(36)+Math.random().toString(36).slice(2,7);
if(!Object.hasOwn(appThemes,appearance.theme))appearance.theme='tether';
let colors=applyAppTheme(appearance.theme,panes,send);
function request(type, data = {}) {
  if (requests.size >= 32) return Promise.reject(new Error('Please wait for the current action.'));
  const id = ++requestID;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { requests.delete(id); reject(new Error('The helper took too long.')); }, type === 'folder' ? 300000 : 20000);
    requests.set(id, {resolve, reject, timer}); send({type, request:id, ...data});
  });
}
function notice(message) { $('notice').textContent = message; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('notice').textContent = '', 6000); }
const attempt = task => Promise.resolve().then(task).catch(error => notice(error.message));
// Reflow once after a divider drag, or after native window resizing settles.
// Sending SIGWINCH at every animation frame races the agent's redraw output.
let fitTimer=0;
const layoutDragging=()=>document.body.classList.contains('resizing')||document.body.classList.contains('moving-pane');
function fitAll() {
  clearTimeout(fitTimer);fitTimer=0;if(layoutDragging())return;
  for (const pane of panes.values()) if (!pane.tab.element.hidden && pane.element.getBoundingClientRect().width && pane.element.getBoundingClientRect().height) {
    fitPane(pane);
  }
}
// DOM xterm rounds its canvas to whole pixels, then divides by the current
// column count. Refitting the same rectangle can alternate between adjacent
// grids, erasing the live prompt twice for a single drag.
function gridGeometry(pane) {
  const {width,height} = pane.term.element.parentElement.getBoundingClientRect();
  const {fontFamily,fontSize} = pane.term.options;
  return [width,height,devicePixelRatio,fontFamily,fontSize].join('|');
}
function fitPane(pane) {
  if (pane.preparingResize || pane.lastFit === gridGeometry(pane)) return;
  const size=pane.fit.proposeDimensions();
  if(!size||size.cols===pane.term.cols&&size.rows===pane.term.rows)return;
  if(pane.composerReady){
    // Ask the compact prompt to erase itself at the OLD grid size first.
    // Otherwise normal-buffer reflow shifts its origin before it can erase,
    // leaving ghost prompts above the new composer.
    pane.preparingResize=true;
    send({type:'input',id:pane.id,data:'\x1b[24;2~'});
    pane.resizeTimer=setTimeout(()=>finishPaneResize(pane),750);
  } else finishPaneResize(pane);
}
function finishPaneResize(pane) {
  clearTimeout(pane.resizeTimer);
  pane.preparingResize = false;
  if (pane.closed || layoutDragging() || !pane.element.clientWidth || !pane.element.clientHeight) return;
  try {
    pane.fit.fit();
    pane.lastFit = gridGeometry(pane);
  } catch (_) { /* A detached terminal will fit the next time it is visible. */ }
}
function scheduleFit(){clearTimeout(fitTimer);if(!layoutDragging())fitTimer=setTimeout(fitAll,120);}
document.addEventListener('layoutdragstart',()=>{clearTimeout(fitTimer);dismissMenu();});
document.addEventListener('layoutdragend',()=>requestAnimationFrame(fitAll));
const observer = new ResizeObserver(scheduleFit); observer.observe($('workspace'));
// The Explorer follows the focused pane's shell as it changes directory. The
// host measures the directory itself; the page only names which pane to follow.
function showDirectory() {
  const path = activePane?.kind === 'shell' && activePane.cwd || boot?.cwd || '';
  $('cwd').textContent = path;
  $('folder').title = 'Browse · change the terminal and Tether working directory\n' + path;
}
async function followPane(pane) {
  if (!followTerminal || !pane?.cwd || pane !== activePane || pane.cwd === boot.cwd) return;
  const path = await request('follow', {id:pane.id});
  if (!followTerminal || activePane !== pane || typeof path !== 'string' || path === boot.cwd) return;
  boot.cwd = path; showDirectory(); await explorer.setRoot(path);
}
function updateDirectory(pane, path) {
  if (!pane || pane.closed || !path || pane.cwd === path) return;
  pane.cwd = path;
  pane.shell?.forget();
  if (pane === activePane) showDirectory();
  refreshTabs();
  if (pane === activePane && boot.hasHome) assistant.attach(pane);
  attempt(() => followPane(pane));
}
async function refreshDirectory(pane) {
  const path = await request('paneContext',{id:pane.id});
  updateDirectory(pane,path);
  return path;
}
const voiceTarget = () => assistant.active() ? assistant.target : activePane;
const voice = createVoice($, send, voiceTarget, notice);
const assistant = createAssistant({$, request, send, notice, voice,
  openFiles:()=>attempt(showAgentFiles), refresh:refreshDirectory, homeDirectory:()=>boot?.homeDirectory,
  refreshFiles:path=>{ if (path === boot.cwd && !$('explorer').hidden) attempt(()=>explorer.refresh()); },
  returnToShell:()=>activePane?.term.focus(), changed:() => {
    voice.focus(voiceTarget());
    showActivity();
  }});
function toggleVoice() {
  // With tools on, speech at a shell prompt is a Tether request. Never
  // redirect dictation from an active terminal program (Codex, Claude, etc).
  if (assistant.visible() && !assistant.active() && assistant.usingTools() &&
      activePane?.shell?.editing() && $('voice').getAttribute('aria-pressed') !== 'true') assistant.show();
  voice.toggle();
}
$('voice').onclick = toggleVoice;
const activityLabels = {idle:'Ready', thinking:'Thinking', reasoning:'Reasoning', working:'Working', waiting:'Waiting for you', success:'Reply ready'};
function showActivity() {
  const phase = assistant.visible() ? assistant.phase() : activePane?.phase || 'idle';
  const icon = phase === 'reasoning' ? 'thinking' : phase;
  if ($('squid').dataset.state !== icon) {
    $('squid').dataset.state = icon;
    $('squid').src = 'squid/' + icon + '.svg';
  }
  $('activity').textContent = assistant.visible() ? assistant.status() : activityLabels[phase];
}
function agentActivity(pane, sequence, phase) {
  if (pane.closed || sequence <= (pane.sequence || 0)) return;
  pane.sequence = sequence;
  send({type:'activity',id:pane.id,sequence,phase:phase === 'success' ? 'idle' : phase});
  // The controller emits idle immediately after the last completed reply.
  if (phase === 'idle' && pane.phase === 'success') return;
  clearTimeout(pane.successTimer);
  pane.phase = phase;
  const mascot = pane.element.querySelector('.pane-squid');
  mascot.src = 'squid/' + (phase === 'reasoning' ? 'thinking' : phase) + '.svg';
  if (phase === 'success') {
    pane.successTimer = setTimeout(() => { pane.phase = 'idle'; mascot.src = 'squid/idle.svg'; showActivity(); }, 2600);
  }
  if (pane === activePane) showActivity();
}
function focusPane(pane) {
  if (pane?.tab.element.hidden) return;
  const changed = pane !== activePane;
  activePane = pane;
  showDirectory();
  if (changed && boot?.hasHome) assistant.attach(pane);
  voice.focus(voiceTarget()); showActivity();
  if (pane) pane.tab.activePane = pane;
  for (const item of panes.values()) item.element.classList.toggle('focused', item === pane);
  refreshTabs();
  const role = pane ? (pane.kind === 'agent' ? 'Tether agent' : pane.kind === 'monitor' ? 'btop' : agentNames[pane.conversation?.program] || (pane.session ? 'Shell · saved (tmux)' : 'Shell')) : '';
  $('terminal-status').textContent = pane?.name ? `${pane.name} · ${role}` : role;
  updatePreview();
  if (changed && pane) attempt(() => followPane(pane));
}
async function showHome() {
  if (!boot?.hasHome) return;
  if (assistant.elsewhere()) { send({type:'assistantShow'}); return; }
  let shell = assistant.working() ? assistant.owner() :
    activePane?.kind === 'shell' ? activePane : assistant.owner();
  if (!shell || shell.closed) shell = [...panes.values()].find(item=>item.kind==='shell');
  if (!shell) shell = await openPane('shell','tab');
  if (activePane !== shell) {
    shell.tab.activePane = shell;
    selectTab(shell.tab);
  }
  assistant.show();
}
function selectTab(tab) {
  activeTab = tab; setWindowTitle(tab.name||tab.auto||'');
  tab.button.scrollIntoView({block:'nearest',inline:'nearest'});
  tabs.forEach(item => { item.element.hidden = item !== tab; item.button.classList.toggle('active', item === tab); item.label.setAttribute('aria-selected', String(item === tab)); });
  const pane = panes.has(tab.activePane?.id) ? tab.activePane : [...panes.values()].find(item => item.tab === tab);
  focusPane(pane); updatePreview(); requestAnimationFrame(() => { fitAll(); if (pane === activePane && !assistant.active()) pane?.term.focus(); });
}
function updatePreview() {
  $('preview-bar').hidden = !activePane || activePane !== previewPane;
  $('preview-name').textContent = previewSettings ? (settings?.themes.find(t => t.id === previewSettings.theme)?.name || previewSettings.theme) : '';
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const use = document.createElementNS(svg.namespaceURI,'use');
  use.setAttribute('href','#i-' + name);
  svg.setAttribute('class','icon'); svg.setAttribute('aria-hidden','true');
  svg.append(use);
  return svg;
}
function makeTab(kind) {
  const element = document.createElement('section'); element.className = 'tab-content';
  const button = document.createElement('div'); button.className = 'tab';
  const label = document.createElement('button'); label.className = 'tab-name'; label.setAttribute('role', 'tab');
  label.title = 'Double-click to rename · right-click for session actions';
  const close = document.createElement('button'); close.append(icon('close')); close.className = 'tab-close';
  const tab = {id:++tabID, element, button, label, close, name:'', auto:''};
  label.onclick = () => selectTab(tab); close.onclick = () => closeTab(tab);
  label.ondblclick = event => {event.preventDefault(); renameTab(tab);};
  button.oncontextmenu = event => tabMenu(tab,event);
  const symbol = icon('tab');
  button.onclick = event => { if (event.target === button || symbol.contains(event.target)) selectTab(tab); };
  button.append(symbol,label,close); $('tabs').append(button); $('terminals').append(element); tabs.push(tab);
  setTabName(tab,'');
  return tab;
}
// Names are plain text: control characters are dropped, length is bounded, and
// they only ever reach textContent, the window title, and localStorage.
function cleanName(value) { return String(value ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\s+/g,' ').trim().slice(0,40); }
function setTabName(tab, name) {
  tab.name = cleanName(name);
  refreshTabs();
}
function setWindowTitle(title) { if (title !== windowTitle) { windowTitle = title; send({type:'title',title}); } }
// An unnamed session is labelled by the agent running in it, so tabs are told
// apart at a glance. Claude Code and Codex are recognised by the host from the
// pane's foreground process; the topic is whatever title that program set.
const agentNames = {claude:'Claude', codex:'Codex'};
function paneAgent(pane) {
  if (pane.kind === 'agent') return pane.provider || 'Agent';
  const agent = agentNames[pane.conversation?.program];
  if (!agent) return '';
  const topic = cleanName(String(pane.termTitle || '').slice(0,200).replace(/^[^\p{L}\p{N}]+/u,''));
  return topic && !/^(claude( code)?|codex)$/i.test(topic) ? cleanName(`${agent} · ${topic}`) : agent;
}
function tabAgent(tab) {
  const focused = panes.has(tab.activePane?.id) ? paneAgent(tab.activePane) : '';
  if (focused) return focused;
  for (const pane of panes.values()) if (pane.tab === tab) { const agent = paneAgent(pane); if (agent) return agent; }
  return '';
}
function refreshTabs() {
  const seen = new Map();
  for (const tab of tabs) {
    const agent = tabAgent(tab);
    const path = tab.activePane?.shell && tab.activePane.cwd;
    const directory = path ? (path === boot.homeDirectory ? '~' : cleanName(path.split('/').pop() || '/')) : '';
    let auto = tab.name ? '' : agent || directory;
    // Two sessions running the same agent with no topic yet are numbered.
    if (auto) { const count = (seen.get(auto) || 0) + 1; seen.set(auto, count); if (count > 1) auto = `${auto} ${count}`; }
    tab.auto = auto;
    const shown = tab.name || auto || 'Session';
    if (tab.button.classList.contains('agent') !== !!agent) {
      tab.button.classList.toggle('agent', !!agent);
      tab.button.querySelector('use').setAttribute('href', agent ? '#i-agent' : '#i-tab');
    }
    if (tab.label.textContent !== shown) { tab.label.textContent = shown; tab.close.setAttribute('aria-label', 'Close ' + (tab.name || auto || 'session')); }
    if (tab === activeTab) setWindowTitle(tab.name || auto);
  }
}
function stepTab(offset) {
  if (tabs.length < 2) return;
  selectTab(tabs[(tabs.indexOf(activeTab) + offset + tabs.length) % tabs.length]);
}
let paneNames={};try{paneNames=JSON.parse(localStorage.getItem('paneNames')||'{}')||{};}catch(_){}
if(typeof paneNames!=='object'||Array.isArray(paneNames))paneNames={};
function paneIcon(pane) { return pane.kind === 'monitor' ? '▥' : pane.previewing ? '◈' : '⌘'; }
function defaultPaneName(pane) { return pane.kind === 'agent' ? 'Agent' : pane.kind === 'monitor' ? 'Monitor' : pane.session ? 'Terminal · saved' : 'Terminal'; }
function setPaneName(pane, name) {
  pane.name = cleanName(name);
  const shown = pane.name || defaultPaneName(pane);
  pane.title.textContent = pane.kind === 'agent' ? shown : `${paneIcon(pane)} ${shown}`;
  pane.close.setAttribute('aria-label', 'Close ' + shown + ' pane');
  if (pane === activePane) focusPane(pane);
  // Saved shells come back by tmux session name, so their names come back too.
  if (pane.session) {
    if (pane.name) paneNames[pane.session] = pane.name; else delete paneNames[pane.session];
    const keep = Object.keys(paneNames).slice(-64);
    paneNames = Object.fromEntries(keep.map(key => [key, paneNames[key]]));
    try { localStorage.setItem('paneNames', JSON.stringify(paneNames)); } catch (_) {}
  }
}
// Edits a name in place: Enter saves, Escape cancels, clicking elsewhere saves.
// An empty name restores the default. Keys go to the field, never the PTY.
function editName({anchor, current, placeholder, label, commit}) {
  // The field sits beside the hidden label: a form control inside a <button> is
  // not focusable in WebKit. The anchor comes back exactly as it was.
  const existing = anchor.nextElementSibling;
  if (existing?.classList.contains('rename-field')) { existing.focus(); return existing; }
  const input = document.createElement('input'); input.className = 'rename-field'; input.value = current; input.placeholder = placeholder;
  input.maxLength = 40; input.setAttribute('aria-label', label); input.spellcheck = false; input.autocomplete = 'off';
  anchor.hidden = true; anchor.insertAdjacentElement('afterend', input);
  let done = false;
  const finish = save => {
    if (done) return; done = true;
    const value = save ? cleanName(input.value) : null;
    input.remove(); anchor.hidden = false;
    if (value !== null) commit(value);
    activePane?.term.focus();
  };
  input.onkeydown = event => {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
  };
  input.onblur = () => finish(true);
  for (const type of ['pointerdown','dblclick','contextmenu']) input.addEventListener(type, event => event.stopPropagation());
  input.focus(); input.select();
  return input;
}
function renameTab(tab) { dismissMenu(); return editName({anchor:tab.label, current:tab.name, placeholder:tab.auto||'Session', label:'Session name', commit:name => setTabName(tab,name)}); }
function renamePane(pane) { dismissMenu(); return editName({anchor:pane.title, current:pane.name, placeholder:defaultPaneName(pane), label:'Pane name', commit:name => setPaneName(pane,name)}); }
function tabMenu(tab, event) {
  event?.preventDefault(); event?.stopPropagation(); selectTab(tab);
  showMenu({label:'Session actions', x:event?.clientX, y:event?.clientY, items:[
    {id:'tab-rename', label:'Rename session…', action:()=>renameTab(tab)},
    {id:'tab-close', label:'Close session', action:()=>closeTab(tab)}
  ]});
}
function maximizePane(pane, maximize = !pane.element.classList.contains('maximized-pane')) {
  pane.tab.element.classList.toggle('maximized', maximize);
  for (const item of panes.values()) if (item.tab === pane.tab) {
    const selected = maximize && item === pane;
    item.element.classList.toggle('maximized-pane', selected);
    item.maximize.title = selected ? 'Restore pane size' : 'Maximize pane';
    item.maximize.setAttribute('aria-label', item.maximize.title);
    item.maximize.setAttribute('aria-pressed', String(selected));
  }
  focusPane(pane); scheduleFit(); requestAnimationFrame(() => pane.term.focus());
}
function detachPane(element) {
  const parent=element.parentElement;element.remove();
  if(parent?.classList.contains('split')){
    parent.divider?.destroy();
    const survivor=parent.firstElementChild,ancestor=parent.parentElement;
    if(survivor){survivor.style.flex=parent.style.flex;parent.replaceWith(survivor);ancestor?.divider?.replace(parent,survivor);}
  }
  element.style.flex='';
}
function movePane(pane, direction, target=null) {
  if(!panes.has(pane.id)||!['left','right','up','down'].includes(direction))return;
  if(target&&(target===pane||target.tab!==pane.tab||!panes.has(target.id)))return;
  if([...panes.values()].filter(item=>item.tab===pane.tab).length<2)return;
  if(pane.tab.element.classList.contains('maximized'))maximizePane(pane,false);
  detachPane(pane.element);
  const placement=target?.element||pane.tab.element.firstElementChild,parent=placement.parentElement;
  const vertical=['up','down'].includes(direction),before=['left','up'].includes(direction);
  const group=document.createElement('div');group.className='split '+(vertical?'vertical':'horizontal');
  group.style.flex=placement.style.flex;placement.style.flex='';placement.replaceWith(group);
  const first=before?pane.element:placement,second=before?placement:pane.element;
  group.append(first,second);parent.divider?.replace(placement,group);
  group.divider=createDivider({container:group,first,second,vertical,label:'Resize terminal panes',changed:scheduleFit});
  focusPane(pane);scheduleFit();requestAnimationFrame(()=>pane.term.focus());
}
function paneMenu(pane, event, anchor) {
  event?.preventDefault();event?.stopPropagation();focusPane(pane);
  if(anchor?.getAttribute('aria-expanded')==='true'){dismissMenu();return;}
  const alone=[...panes.values()].filter(item=>item.tab===pane.tab).length<2;
  showMenu({label:'Pane actions',anchor,x:event?.clientX,y:event?.clientY,items:[
    {id:'pane-copy',label:'Copy',disabled:!pane.term.hasSelection(),action:()=>{copySelection(pane);pane.term.focus();}},
    {id:'pane-paste',label:'Paste',action:()=>attempt(async()=>{const text=await request('clipboardText');if(text)pane.term.paste(text);pane.term.focus();})},
    {id:'pane-rename',label:'Rename pane…',action:()=>renamePane(pane)},
    ...['left','right','up','down'].map(direction=>({id:'pane-move-'+direction,label:'Move '+direction,disabled:alone,action:()=>movePane(pane,direction)})),
    ...(pane.kind==='shell'?[{label:'Conversation colors…',action:()=>showMenu({label:'Conversation colors',anchor:pane.element.querySelector('.pane-menu'),items:[
      ...[['auto','Automatic (Claude / Codex)'],['claude','Claude Code'],['codex','Codex'],['off','Original CLI colors']].map(([value,label])=>({id:'chat-colors-'+value,label,checked:pane.conversation.mode===value,action:()=>{pane.conversation.setMode(value);pane.term.focus();}}))
    ]})}]:[]),
    {label:pane.element.classList.contains('maximized-pane')?'Restore pane size':'Maximize pane',action:()=>maximizePane(pane)},
    {label:'Close pane',action:()=>closePane(pane)}
  ]});
}
function enablePaneDrag(pane, heading) {
  let drag=null;
  const hint=document.createElement('div');hint.className='pane-drop-hint';hint.setAttribute('aria-hidden','true');
  function move(event){
    if(!drag||event.pointerId!==drag.id)return;
    if(!drag.started&&Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<5)return;
    if(!drag.started){drag.started=true;document.body.classList.add('moving-pane');document.body.append(hint);document.dispatchEvent(new Event('layoutdragstart'));}
    event.preventDefault();
    const element=document.elementFromPoint(event.clientX,event.clientY)?.closest('.pane');
    drag.target=[...panes.values()].find(item=>item.element===element&&item!==pane&&item.tab===pane.tab);
    hint.hidden=!drag.target;if(!drag.target)return;
    const rect=element.getBoundingClientRect(),x=(event.clientX-rect.left)/rect.width,y=(event.clientY-rect.top)/rect.height;
    const distances={left:x,right:1-x,up:y,down:1-y};
    drag.direction=Object.keys(distances).reduce((a,b)=>distances[a]<distances[b]?a:b);
    const vertical=['up','down'].includes(drag.direction);
    Object.assign(hint.style,{left:(rect.left+(drag.direction==='right'?rect.width/2:0))+'px',top:(rect.top+(drag.direction==='down'?rect.height/2:0))+'px',width:(rect.width/(vertical?1:2))+'px',height:(rect.height/(vertical?2:1))+'px'});
  }
  function end(event){
    if(!drag||event?.pointerId!==undefined&&event.pointerId!==drag.id)return;
    const previous=drag;drag=null;hint.remove();document.body.classList.remove('moving-pane');
    document.removeEventListener('pointermove',move,true);document.removeEventListener('pointerup',end,true);document.removeEventListener('pointercancel',end,true);document.removeEventListener('keydown',cancel,true);window.removeEventListener('blur',end);
    try{if(heading.hasPointerCapture(previous.id))heading.releasePointerCapture(previous.id);}catch(_){}
    if(event?.type==='pointerup'&&previous.target)movePane(pane,previous.direction,previous.target);
    else if(event?.type==='pointerup'&&!previous.started)pane.term.focus();
    if(previous.started)document.dispatchEvent(new Event('layoutdragend'));
  }
  function cancel(event){if(event.key==='Escape'){event.preventDefault();event.stopPropagation();end();}}
  heading.addEventListener('pointerdown',event=>{
    if(event.button!==0||event.target.closest('button,input')||pane.tab.element.classList.contains('maximized')||drag)return;
    event.preventDefault();focusPane(pane);drag={id:event.pointerId,x:event.clientX,y:event.clientY};
    document.addEventListener('pointermove',move,true);document.addEventListener('pointerup',end,true);document.addEventListener('pointercancel',end,true);document.addEventListener('keydown',cancel,true);window.addEventListener('blur',end);
    // Keep receiving events outside the title bar. elementFromPoint still finds
    // the destination beneath the pointer even while this heading has capture.
    try{heading.setPointerCapture(event.pointerId);}catch(_){}
  });
  pane.cancelDrag=()=>end();
}
async function openPane(kind = 'shell', split = 'auto', theme, restore, background = false, chosenFolder = false) {
  if (panes.size >= 14) throw new Error('Close a pane before opening another (14 panes maximum).');
  // Theme previews are disposable; every other shell is saved when enabled.
  const session = kind === 'shell' && !theme && (restore || (appearance.persist ? sessionName() : undefined));
  const target = split !== 'tab' && activePane;
  const dockMonitor = target && split === 'auto' && kind === 'monitor';
  let placement = target?.element, initial = .5;
  if (target) {
    if (target.tab.element.classList.contains('maximized')) maximizePane(target, false);
    if (dockMonitor) {
      // btop needs a wide, reasonably tall surface. Dock below the session's
      // existing layout instead of subdividing an already narrow Agent pane.
      placement = target.tab.element.firstElementChild; split = 'down';
      // Reserve btop's 24 rows using the rendered font metrics, including the
      // pane heading and terminal padding. A fixed ratio can leave only 23 rows.
      const surface=target.element.querySelector('.terminal-container');
      const padding=getComputedStyle(surface),screen=target.term.element.querySelector('.xterm-screen');
      const rowHeight=screen?.clientHeight/target.term.rows||Math.ceil(appearance.size*1.5);
      const chrome=target.element.offsetHeight-surface.clientHeight+parseFloat(padding.paddingTop)+parseFloat(padding.paddingBottom);
      const available=Math.max(1,target.tab.element.clientHeight-6);
      const top=Math.min(190,available-Math.ceil(24*rowHeight+chrome+2));
      // When both cannot fit, keep the existing panes usable and let btop
      // show its minimum-size guidance until the user maximizes it.
      initial=Math.min(.5,(top>=Math.ceil(6*rowHeight+chrome+2)?top:190)/available);
    } else if (split === 'auto') {
      const rect = target.element.getBoundingClientRect();
      split = rect.width >= 600 ? 'right' : 'down';
    }
  }
  const inherit = !chosenFolder && followTerminal && activePane?.kind === 'shell' ? activePane.id : 0;
  const result = await request('open', {kind, inherit, ...(theme ? {theme} : {}), ...(session ? {session} : {})});
  const tab = target ? target.tab : makeTab(kind);
  const element = document.createElement('div'); element.className = 'pane';
  const heading = document.createElement('div'); heading.className = 'pane-heading';
  const title = document.createElement('span'); title.className = 'pane-title';
  heading.title=session?'Kept running by tmux between launches · drag to move · right-click to rename or move':'Drag to move · right-click to rename or move';
  const menu=document.createElement('button');menu.className='pane-menu';menu.append(icon('more'));menu.title='Move or manage pane';menu.setAttribute('aria-label',menu.title);menu.setAttribute('aria-haspopup','menu');menu.setAttribute('aria-expanded','false');
  const maximize = document.createElement('button'); maximize.append(icon('expand'),icon('restore')); maximize.className = 'pane-maximize';
  maximize.title = 'Maximize pane'; maximize.setAttribute('aria-label', maximize.title); maximize.setAttribute('aria-pressed', 'false');
  const close = document.createElement('button'); close.append(icon('close')); close.className = 'pane-close';
  close.title = 'Close pane · ⌘W';
  if (kind === 'agent') {
    const mascot = document.createElement('img');
    mascot.className = 'pane-squid'; mascot.src = 'squid/idle.svg';
    mascot.alt = ''; mascot.width = mascot.height = 26; mascot.draggable = false;
    heading.append(mascot);
  }
  heading.append(title,menu,maximize,close); element.append(heading);
  const container = document.createElement('div'); container.className = 'terminal-container'; element.append(container);
  if (target && !panes.has(target.id)) { send({type:'close',id:result.id}); throw new Error('The target pane was closed. Try splitting again.'); }
  if (target) {
    if (target.tab.element.classList.contains('maximized')) maximizePane(target,false);
    if (dockMonitor) placement = target.tab.element.firstElementChild;
    const group = document.createElement('div'); group.className = `split ${split === 'down' ? 'vertical' : 'horizontal'}`;
    const parent=placement.parentElement;
    group.style.flex=placement.style.flex; placement.style.flex='';
    placement.replaceWith(group); group.append(placement, element);
    parent.divider?.replace(placement,group);
    group.divider=createDivider({container:group,first:placement,second:element,vertical:split==='down',initial,label:'Resize terminal panes',changed:scheduleFit});
  } else tab.element.append(element);
  const term = new Terminal({theme:colors,fontFamily:`"${appearance.font}", Menlo, monospace`,fontSize:appearance.size,
    lineHeight:1.16,cursorBlink:true,cursorStyle:'bar',scrollback:5000,allowProposedApi:false,macOptionIsMeta:true,
    // Option-drag selects locally even when a program (tmux, vim) owns the mouse.
    macOptionClickForcesSelection:true});
  const fit = new FitAddon.FitAddon(); term.loadAddon(fit); term.open(container);
  const pane = {id:result.id,kind,term,fit,tab,element,title,maximize,close,closed:false,session:session||undefined,name:'',cwd:typeof result.cwd==='string'?result.cwd:''}; panes.set(pane.id,pane);
  setPaneName(pane, session && typeof paneNames[session] === 'string' ? paneNames[session] : '');
  // Highlighting copies: the selection reaches the pasteboard through the host,
  // independent of which element has keyboard focus.
  term.onSelectionChange(()=>{clearTimeout(pane.copyTimer);if(appearance.copyOnSelect&&term.hasSelection())pane.copyTimer=setTimeout(()=>copySelection(pane),150);});
  term.parser.registerOscHandler(52,data=>{
    // Programs inside the pane (tmux copy mode, vim, ssh) set the clipboard; queries are ignored.
    const match=/^[cpqs0-7]*;([A-Za-z0-9+/=]{1,1400000})$/.exec(data);
    if(match&&match[1]!=='?'){try{send({type:'clipboard',text:new TextDecoder().decode(Uint8Array.from(atob(match[1]),c=>c.charCodeAt(0)))});}catch(_){}}
    return true;
  });
  pane.conversation=createConversationColors(term,element);
  if (kind === 'shell' && boot.hasHome) {
    pane.shell = createShellLink(pane,{request,notice,refresh:refreshDirectory,changed:assistant.updateShell});
    if (session) attempt(async () => {
      for (const delay of [300, 700, 1500]) {
        await new Promise(resolve=>setTimeout(resolve,delay));
        if (pane.closed) return;
        try { await refreshDirectory(pane); return; } catch (_) { /* tmux is attaching */ }
      }
    });
    term.attachCustomKeyEventHandler(event => {
      if (event.metaKey && event.key === 'Enter' && assistant.visible() && activePane === pane) {
        if (event.type === 'keydown' && !event.repeat) void assistant.submit();
        return false;
      }
      return true;
    });
    container.addEventListener('focusin', ()=> { if (activePane === pane) assistant.shellFocus(); });
    container.addEventListener('pointerdown', ()=> { if (activePane === pane) assistant.shellFocus(); });
  }
  // The scrollbar stays visible while there is history, and fully opaque while
  // viewing it; fullscreen programs on the alternate buffer have no history.
  const trackScroll=()=>{const buffer=term.buffer.active;element.classList.toggle('has-history',buffer.length>term.rows);element.classList.toggle('scrolled-back',buffer.viewportY<buffer.baseY);};
  term.onScroll(trackScroll);term.onResize(trackScroll);term.buffer.onBufferChange(trackScroll);
  menu.onclick=event=>paneMenu(pane,event,menu);
  element.addEventListener('contextmenu',event=>paneMenu(pane,event),true);
  enablePaneDrag(pane,heading);
  maximize.onclick = () => maximizePane(pane); close.onclick = () => closePane(pane);
  heading.ondblclick = event => {if (!event.target.closest('button,input')) maximizePane(pane);};
  observer.observe(element);
  term.registerLinkProvider({provideLinks(lineNumber,callback){
    const line=term.buffer.active.getLine(lineNumber-1);
    if(!line){callback(undefined);return;}
    const columnForIndex=index=>{let offset=0;for(let x=0;x<line.length;x++){const cell=line.getCell(x);if(!cell||cell.getWidth()===0)continue;const size=(cell.getChars()||' ').length;if(offset+size>index)return x+1;offset+=size;}return line.length+1;};
    callback(sourceLinks(line.translateToString(true),boot.cwd,lineNumber,path=>attempt(()=>explorer.preview(path)),columnForIndex));
  }});
  term.onTitleChange(value => { pane.termTitle = value; refreshTabs(); });
  term.onData(data => send({type:'input',id:pane.id,data}));
  term.onResize(({cols,rows}) => send({type:'resize',id:pane.id,cols,rows}));
  const picker = kind === 'agent' ? createAgentPicker(pane, container, send, name => {
    pane.provider = cleanName(name);
    refreshTabs();
  }) : null;
  term.parser.registerOscHandler(777, data => {
    if (pane.shell?.consume(data)) return true;
    const prefix = 'tether;1;picker;';
    if (picker && data.startsWith(prefix)) {
      picker.render(data.slice(prefix.length));
      return true;
    }
    const input=/^tether;1;input;(ready|prepared|closed)$/.exec(data);
    if(input&&kind==='agent'){
      picker.close();
      pane.composerReady=input[1]==='ready';
      pane.composerPrepared=input[1]==='prepared';
      if (input[1] === 'closed') voice.targetChanged(pane);
      if (pane === activePane) voice.focus(pane);
      if(input[1]==='prepared'||input[1]==='closed'){
        // Finish after the current parser call. Background WebKit windows
        // may throttle animation frames beyond the PTY's 500 ms pause.
        if (pane.preparingResize) queueMicrotask(() => finishPaneResize(pane));
      }else scheduleFit();
      return true;
    }
    const match = /^tether;1;([1-9][0-9]{0,14});(thinking|reasoning|working|waiting|success|idle)$/.exec(data);
    if (match && kind === 'agent') agentActivity(pane,Number(match[1]),match[2]);
    return true;
  });
  element.addEventListener('pointerdown', () => focusPane(pane));
  element.addEventListener('focusin', () => focusPane(pane));
  if (background) { tab.element.hidden = true; tab.activePane = pane; return pane; }
  $('empty').hidden = true; selectTab(tab); focusPane(pane);
  requestAnimationFrame(() => { fitAll(); if (pane === activePane && !assistant.active()) term.focus(); });
  return pane;
}
function closePane(pane, notify = true) {
  if (!pane || pane.closed) return; pane.closed = true;
  clearTimeout(pane.successTimer);
  pane.shell?.close();
  assistant.forget(pane);
  if (pane === activePane) voice.focus(null);
  pane.cancelDrag?.();dismissMenu();
  clearTimeout(pane.resizeTimer);
  if (pane.element.classList.contains('maximized-pane')) maximizePane(pane,false);
  if (pane === previewPane) { previewPane = null; previewSettings = null; }
  if (notify) send({type:'close',id:pane.id});
  // Closing a saved pane ends its tmux session; quitting the app keeps it.
  if (notify && pane.session) { attempt(()=>request('endSession',{session:pane.session})); setPaneName(pane,''); }
  clearTimeout(pane.copyTimer);
  panes.delete(pane.id); observer.unobserve(pane.element); pane.conversation.dispose();pane.term.dispose();detachPane(pane.element);
  if (![...panes.values()].some(p => p.tab === pane.tab)) {
    pane.tab.element.remove(); pane.tab.button.remove(); tabs.splice(tabs.indexOf(pane.tab),1);
  }
  if (!tabs.length) { activeTab = null; focusPane(null); $('empty').hidden = false; updatePreview(); setWindowTitle(''); }
  else if (pane.tab === activeTab) selectTab(tabs.includes(pane.tab) ? pane.tab : tabs[tabs.length-1]);
  refreshTabs(); fitAll();
}
function closeTab(tab) { [...panes.values()].filter(p => p.tab === tab).forEach(p => closePane(p)); }
function renderThemes() {
  const query = $('theme-search').value.toLocaleLowerCase();
  const choices = settings.themes.filter(t => `${t.name} ${t.source}`.toLocaleLowerCase().includes(query));
  $('theme-count').textContent = `${choices.length} available`; $('theme-list').replaceChildren();
  for (const theme of choices) {
    const button = document.createElement('button'); button.className = 'theme-choice'; button.classList.toggle('selected', theme.id === selectedTheme);
    button.setAttribute('role','option'); button.setAttribute('aria-selected',String(theme.id === selectedTheme));
    const name = document.createElement('span'); name.textContent = theme.name;
    const source = document.createElement('small'); source.textContent = theme.source;
    button.append(name,source); button.onclick = () => { selectedTheme = theme.id; renderThemes(); describeTheme(); }; $('theme-list').append(button);
  }
}
function describeTheme() {
  const theme = settings.themes.find(t => t.id === selectedTheme);
  $('selected-theme').textContent = theme?.name || selectedTheme;
  $('theme-source').textContent = theme?.source.includes('Oh My Zsh')
    ? `${theme.source.startsWith('Included') ? 'Included with Tether' : 'From your local installation'} · Oh My Zsh. Preview it in a live shell. Tether Mono includes Powerline glyphs.`
    : 'Applied to new shells. Your running terminals keep their state.';
  $('theme-file').hidden = $('theme-file-label').hidden = selectedTheme !== 'custom';
}
async function showSettings() {
  voice.cancel();
  if (!$('settings-dialog').open) $('settings-dialog').showModal();
  $('settings-status').textContent = 'Loading zsh themes…';
  $('app-theme').value=appearance.theme;
  try {
    settings = settings || await request('settings'); selectedTheme = settings.theme;
    $('theme-search').value = ''; $('glyphs').value = settings.font; $('theme-file').value = settings.theme_file;
    $('shell').value = ['', 'zsh','bash'].includes(settings.shell) ? settings.shell : 'custom';
    $('shell-path').value = settings.shell; $('shell-path').hidden = $('shell').value !== 'custom';
    $('font').replaceChildren();
    for (const family of boot.fonts) { const option = document.createElement('option'); option.value = family; option.textContent = family === 'Tether Mono' ? 'Tether Mono · Nerd Font included' : family; $('font').append(option); }
    $('font').value = appearance.font; $('font-size').value = appearance.size; $('font-size-label').textContent = `${appearance.size} px`;
    $('orb-enabled').checked = boot.orbEnabled; $('copy-on-select').checked = appearance.copyOnSelect; $('persist-sessions').checked = appearance.persist;
    renderThemes(); describeTheme();
    $('settings-status').textContent = 'Preview a theme before making it your default.';
  } catch(error) { $('settings-status').textContent = error.message; }
}
function chosenSettings() {
  let shell = $('shell').value === 'custom' ? $('shell-path').value : $('shell').value;
  if (selectedTheme !== 'inherit' && ['', 'bash'].includes(shell)) shell = 'zsh';
  return {shell,
    theme:selectedTheme,font:$('glyphs').value,theme_file:$('theme-file').value};
}
function saveAppearance() {
  appearance = {...appearance,font:$('font').value || 'Tether Mono',size:Number($('font-size').value),copyOnSelect:$('copy-on-select').checked,persist:$('persist-sessions').checked};
  savePreferences();
  boot.orbEnabled = $('orb-enabled').checked; send({type:'orbPreference',enabled:boot.orbEnabled});
  for (const pane of panes.values()) { pane.term.options.fontFamily = `"${appearance.font}", Menlo, monospace`; pane.term.options.fontSize = appearance.size; }
  fitAll();
}
async function previewTheme() {
  if (!settings) return;
  if (selectedTheme === 'custom') { $('settings-status').textContent = 'Save the custom theme file path before previewing it.'; return; }
  try {
    const values = chosenSettings(); if (previewPane) closePane(previewPane);
    const pane = await openPane('shell','auto',selectedTheme); previewPane = pane; previewSettings = values;
    pane.previewing = true; setPaneName(pane, settings.themes.find(t => t.id === selectedTheme)?.name || selectedTheme);
    $('settings-dialog').close(); updatePreview(); fitAll();
  } catch(error) { $('settings-status').textContent = error.message; }
}
async function saveSettings(usePreview = false) {
  if (!settings) return;
  try {
    settings = await request('saveSettings',{settings:usePreview ? previewSettings : chosenSettings()});
    if (!usePreview) { saveAppearance(); $('settings-dialog').close(); await openPane('shell'); }
    previewPane = null; previewSettings = null; updatePreview(); notice('Saved. New terminals use your selected theme.');
  } catch(error) { if ($('settings-dialog').open) $('settings-status').textContent = error.message; else notice(error.message); }
}
const trail = [];
function drawOrb(state) {
  orb = state; $('orb-wrap').hidden = !state.active;
  if (!state.active) { trail.length = 0; return; }
  $('orb-phase').textContent = state.phase; $('orb-score').textContent = `${state.score} points${state.combo > 1 ? ' · ×'+state.combo : ''}`;
  const ctx = $('orb').getContext('2d'); ctx.setTransform(2,0,0,2,0,0); ctx.clearRect(0,0,260,180);
  if (!boot.reducedMotion) { trail.push({x:state.x,y:state.y}); if (trail.length > 12) trail.shift(); }
  trail.forEach((point,index) => {ctx.beginPath();ctx.fillStyle=`rgba(116,241,208,${index/trail.length*.12})`;ctx.arc(point.x,point.y,5+index/4,0,Math.PI*2);ctx.fill();});
  const radius = 27 + state.pulse * 14, glow = ctx.createRadialGradient(state.x,state.y,0,state.x,state.y,radius);
  glow.addColorStop(0,'#fff');glow.addColorStop(.14,'#e4fff7');glow.addColorStop(.3,'#91f5d6');glow.addColorStop(.55,'#4bcca780');glow.addColorStop(1,'#4bcca700');
  ctx.fillStyle=glow;ctx.beginPath();ctx.arc(state.x,state.y,radius,0,Math.PI*2);ctx.fill();
  if (state.pulse > .05) {ctx.strokeStyle=`rgba(164,255,225,${state.pulse*.6})`;ctx.lineWidth=1;ctx.beginPath();ctx.arc(state.x,state.y,18+(1-state.pulse)*30,0,Math.PI*2);ctx.stroke();}
}
$('orb').addEventListener('pointerdown',event => {const rect=$('orb').getBoundingClientRect();send({type:'tap',x:(event.clientX-rect.left)*260/rect.width,y:(event.clientY-rect.top)*180/rect.height});});
$('catch-orb').onclick = () => {if(orb?.active)send({type:'tap',x:orb.x,y:orb.y});};
$('hide-orb').onclick = () => {boot.orbEnabled=false;send({type:'orbPreference',enabled:false});};
for(const [id,theme]of Object.entries(appThemes)){const option=document.createElement('option');option.value=id;option.textContent=theme.name;$('app-theme').append(option);}
$('app-theme').onchange=()=>{appearance.theme=$('app-theme').value;colors=applyAppTheme(appearance.theme,panes,send);savePreferences();};
function copySelection(pane=activePane) {
  const text=pane?.term.hasSelection()?pane.term.getSelection():'';
  if(text)send({type:'clipboard',text});
  return Boolean(text);
}
const inTextField=element=>element instanceof HTMLInputElement||element instanceof HTMLSelectElement||(element instanceof HTMLTextAreaElement&&!element.classList.contains('xterm-helper-textarea'));
// Edit menu and ⌘C/⌘V reach the active pane even when focus drifted to a
// heading, divider or the empty workspace. Form fields keep normal editing.
document.addEventListener('copy',event=>{
  if(event.defaultPrevented||inTextField(event.target)||!activePane?.term.hasSelection())return;
  event.clipboardData.setData('text/plain',activePane.term.getSelection());event.preventDefault();
});
document.addEventListener('paste',event=>{
  if(event.defaultPrevented||inTextField(event.target)||!activePane)return;
  const text=event.clipboardData?.getData('text/plain');
  if(text){event.preventDefault();activePane.term.paste(text);activePane.term.focus();}
});
// Reopen saved shells from the previous launch; otherwise start one shell.
async function restoreSessions() {
  if(appearance.persist&&!boot.smoke){
    try{
      const listing=await request('sessions');
      if(listing.tmux===false)notice('Saved sessions need tmux: brew install tmux');
      const names=(listing.sessions||[]).map(item=>item.name).filter(name=>/^[A-Za-z0-9_-]{1,32}$/.test(name)).slice(0,8);
      let first=null;
      for(const name of names){const pane=await openPane('shell','tab',undefined,name,boot.home);first=first||pane;}
      if(first){selectTab(first.tab);notice(`Restored ${names.length} saved shell${names.length>1?'s':''}.`);return first;}
    }catch(error){notice(error.message);}
  }
  return openPane();
}
let layoutPrefs={};let followTerminal=true;try{layoutPrefs=JSON.parse(localStorage.getItem('layout')||'{}')||{};}catch(_){}
if(typeof layoutPrefs!=='object'||Array.isArray(layoutPrefs))layoutPrefs={};
followTerminal=layoutPrefs.follow!==false;
const persistLayout=(key,value)=>{layoutPrefs[key]=value;try{localStorage.setItem('layout',JSON.stringify(layoutPrefs));}catch(_){}};
// The collapsed strip keeps its natural height. A draft and a conversation
// have separate sizes so a long reply never leaves an oversized empty input.
function installAgentDivider() {
  const root = $('assistant'), container = $('workspace'), terminals = $('terminals');
  let kind, divider;
  function sync() {
    const next = root.hidden || root.classList.contains('expanded') ? '' :
      !$('chat-review').hidden ? 'review' : !$('thread').hidden ? 'conversation' :
      !$('ask').hidden ? 'draft' : '';
    if (kind === next) return;
    kind = next;
    divider?.destroy();
    divider = null;
    root.style.removeProperty('flex');
    terminals.style.removeProperty('flex');
    root.dataset.size = kind;
    if (!kind) return;
    const draft = kind === 'draft', review = kind === 'review';
    const key = draft ? 'agentDraft' : 'agentPanel';
    const reset = draft ? 0 : .54;
    const saved = layoutPrefs[key];
    const initial = Number.isFinite(saved) ? saved : reset;
    divider = createDivider({container, first:root, second:terminals, vertical:true, reverse:true,
      label:draft ? 'Resize Tether input' : 'Resize Tether conversation', pixels:draft, initial,
      limits(total) {
        if (draft) return [total < 494 ? 46 : 56, Math.max(56,Math.min(290,total*.6))];
        const maximum = total - Math.min(92,total*.2);
        return [Math.min(maximum,review ? 235 : 154), maximum];
      },
      reset, changed:scheduleFit, persist:value=>persistLayout(key,value)});
    divider.bar.id = 'agent-divider';
    divider.bar.setAttribute('aria-controls','assistant terminals');
  }
  const changes = new MutationObserver(sync);
  changes.observe(root,{attributes:true,attributeFilter:['class','hidden']});
  for (const child of [$('ask'),$('thread'),$('chat-review')])
    changes.observe(child,{attributes:true,attributeFilter:['hidden']});
  sync();
}
installAgentDivider();
const explorerDivider=createDivider({container:document.querySelector('.workbench'),first:$('explorer'),second:document.querySelector('.workbench-main'),label:'Resize Explorer',pixels:true,initial:Number.isFinite(layoutPrefs.sidebar)?layoutPrefs.sidebar:230,changed:scheduleFit,persist:value=>persistLayout('sidebar',value)});
let previewDivider;
function dockPreview(position, save=true) {
  if(!['top','right','bottom','left'].includes(position))position='top';
  previewDivider?.destroy();
  const container=document.querySelector('.workbench-main'), preview=$('file-viewer'), terminal=$('workspace');
  const vertical=['top','bottom'].includes(position), reverse=['right','bottom'].includes(position);
  container.style.flexDirection=vertical?'column':'row';
  preview.style.order=reverse?'2':'0';terminal.style.order=reverse?'0':'2';
  previewDivider=createDivider({container,first:preview,second:terminal,vertical,reverse,label:'Resize file preview',initial:Number.isFinite(layoutPrefs.preview)?layoutPrefs.preview:.48,changed:scheduleFit,persist:value=>persistLayout('preview',value)});
  previewDivider.bar.style.order='1';
  $('file-position').value=position;
  if(save)persistLayout('previewPosition',position);
  scheduleFit();
}
dockPreview(layoutPrefs.previewPosition,false);
$('file-position').onchange=()=>dockPreview($('file-position').value);

const explorer = createExplorer({request, chooseFolder:()=>attempt(chooseFolder),
  menuItems:()=>[{id:'files-follow',label:'Follow terminal directory',checked:followTerminal,action:()=>{followTerminal=!followTerminal;persistLayout('follow',followTerminal);attempt(()=>followPane(activePane));}}],
  focusTerminal:()=>assistant.active() ? assistant.focus() : activePane?.term.focus(), copyText:text=>send({type:'clipboard',text})});
async function showAgentFiles() {
  if (!activePane || activePane.kind !== 'shell') return;
  const pane = activePane, path = await request('follow',{id:pane.id});
  if (pane !== activePane) return;
  if (path !== boot.cwd) {
    boot.cwd = path;
    showDirectory();
    await explorer.setRoot(path);
  } else if (!$('explorer').hidden) await explorer.refresh();
  if ($('explorer').hidden) explorer.toggle();
}
async function chooseFolder() {
  voice.cancel();
  const pane = activePane;
  const chosen = await request('folder',{id:pane?.id || 0, editing:!!pane?.shell?.editing()});
  if (!chosen) return;
  const path = chosen.folder;
  boot.cwd = path;
  showDirectory();
  await explorer.setRoot(path);
  if (chosen.signalled) {
    for (let i=0; i<25 && !pane.closed; ++i) {
      if (await refreshDirectory(pane) === path) {
        if (pane === activePane) assistant.active() ? assistant.focus() : pane.term.focus();
        return;
      }
      await new Promise(resolve=>setTimeout(resolve,70));
    }
  }
  // Preserve an active program, unsupported editor or tmux attachment.
  // The new pane starts inside the selected folder from its first prompt.
  if (pane === activePane) {
    await openPane('shell','tab',undefined,undefined,false,true);
    notice('Opened this folder in a new terminal. The previous session is still running.');
  }
}
const actions = {home:showHome,toggleAssistant:assistant.toggle,stopAssistant:assistant.stop,
  voice:toggleVoice,files:()=>explorer.toggle(),
  tab:()=>openPane('shell','tab'),nextTab:()=>stepTab(1),previousTab:()=>stepTab(-1),
  new:()=>openPane(),agent:()=>openPane('agent'),monitor:()=>openPane('monitor'),split:()=>openPane('shell','right'),
  close:()=>assistant.active()?assistant.hide():closePane(activePane),settings:showSettings,copy:()=>copySelection()};
$('chat').onclick=$('home').onclick=()=>attempt(showHome);
$('new-window').onclick=()=>{document.querySelector('.split-menu').open=false;send({type:'newWindow'});};
for (const id of ['new','agent','monitor','settings','files']) $(id).onclick = () => attempt(actions[id]);
$('new-tab').onclick = () => attempt(actions.tab);
$('empty-agent').onclick = () => attempt(actions.agent);
$('empty-new').onclick = () => attempt(actions.new);
for (const direction of ['right','down']) $('split-'+direction).onclick = () => {document.querySelector('.split-menu').open=false;attempt(()=>openPane('shell',direction));};
$('folder').onclick = () => attempt(chooseFolder);
for(const id of ['dismiss-settings','cancel-settings']) $(id).onclick=()=>$('settings-dialog').close();
$('settings-dialog').addEventListener('close',()=>assistant.active()?assistant.focus():activePane?.term.focus());
$('theme-search').oninput=()=>{if(settings)renderThemes();};
$('shell').onchange=()=>$('shell-path').hidden=$('shell').value!=='custom';
$('font-size').oninput=()=>$('font-size-label').textContent=`${$('font-size').value} px`;
$('preview-theme').onclick=previewTheme;$('save-settings').onclick=()=>saveSettings();$('use-theme').onclick=()=>saveSettings(true);$('browse-themes').onclick=showSettings;
window.tetherReceive = event => {
  switch(event.type) {
    case 'voice': voice.update(event);break;
    case 'assistantShared': assistant.shared(event);break;
    case 'program': {
      const pane = panes.get(event.id);
      if (pane && pane.conversation.program !== event.program) {
        voice.targetChanged(pane);
        pane.shell?.forget();
      }
      pane?.conversation.setProgram(event.program);
      if (pane && pane === activePane) focusPane(pane); else refreshTabs(); break;
    }
    case 'reply': {const pending=requests.get(event.request);if(pending){clearTimeout(pending.timer);requests.delete(event.request);event.ok?pending.resolve(event.result):pending.reject(new Error(event.error));}break;}
    case 'bootstrap':
      boot=event;windowCount=event.windows||1;$('cwd').textContent=event.cwd;void explorer.setRoot(event.cwd);
      $('chat').hidden=!boot.hasHome;
      if (boot.home) void assistant.start();
      else if (boot.shared?.id) assistant.shared(boot.shared);
      document.fonts.ready.then(()=>!boot.home&&windowCount>1?openPane():restoreSessions())
        .then(pane=>{if(boot.smoke&&windowCount<=1)runSmoke(pane);}).catch(error=>notice(error.message));
      break;
    case 'cwd': if (typeof event.cwd === 'string') updateDirectory(panes.get(event.id),event.cwd);break;
    case 'windows': windowCount=event.count;break;
    case 'output': {
      const bytes=Uint8Array.from(atob(event.data),c=>c.charCodeAt(0)),pane=panes.get(event.id);
      const ack=()=>send({type:'ack',id:event.id,bytes:bytes.length});
      if(event.id===assistant.target.id){try{assistant.output(bytes);}finally{ack();}}
      else if(pane)pane.term.write(bytes,ack);else ack();break;
    }
    case 'exit': {if(event.id===assistant.target.id){assistant.exit();break;}const pane=panes.get(event.id);if(pane){if(event.code!==0)notice(`Terminal exited (${event.code}).`);closePane(pane,false);}break;}
    case 'orb': drawOrb(event);break;
    case 'notice': notice(event.message);break;
    case 'menu': if(actions[event.action])attempt(actions[event.action]);break;
  }
};
// Integration harness is enabled only by an explicit native-host test flag.
// It exercises this UI and actual bundled processes; simulated activity is
// clearly recorded and never sends a model request.
async function runSmoke(first) {
  if (window.tetherUISmoke) return window.tetherUISmoke(first);
  const checks=[], pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const screen=p=>Array.from({length:p.term.buffer.active.length},(_,i)=>p.term.buffer.active.getLine(i)?.translateToString(true)||'').join('\n');
  async function until(check,label,timeout=15000){const start=Date.now();while(!check()){if(Date.now()-start>timeout)throw new Error(label+' timed out');await pause(80);}checks.push(label);}
  try {
    await pause(1300);send({type:'input',id:first.id,data:"printf 'TETHER_%s\\n' SHELL_OK\r"});await until(()=>screen(first).includes('TETHER_SHELL_OK'),'real zsh input/output');
    send({type:'input',id:first.id,data:'sleep 30\r'});await pause(300);send({type:'input',id:first.id,data:'\u0003'});await pause(150);send({type:'input',id:first.id,data:"printf 'CTRL_%s\\n' C_OK\r"});await until(()=>screen(first).includes('CTRL_C_OK'),'foreground Ctrl+C');
    const second=await openPane('shell','right');await until(()=>first.term.cols<100,'split resize');
    await showSettings();if(settings.themes.length<5)throw new Error('Missing theme catalog');checks.push(`settings catalog: ${settings.themes.length} themes`);
    selectedTheme=settings.themes.find(t=>t.id==='omz:agnoster')?.id||settings.themes[1].id;renderThemes();await previewTheme();await pause(900);checks.push('live theme preview');
    await saveSettings(true);const saved=await request('settings');if(saved.theme!==selectedTheme)throw new Error('Theme persistence failed');checks.push('settings saved and reloaded');
    const monitor=await openPane('monitor');await until(()=>/\d[.,]\d+\s*[GM]iB/.test(screen(monitor)),'bundled btop live metrics');
    // Let a full sampler/renderer cycle complete before capturing its view.
    await pause(2500);
    await request('snapshot',{name:'btop'});
    closePane(monitor);selectTab(first.tab);closePane(second);
    send({type:'input',id:first.id,data:"vim -Nu NONE -n\r"});await until(()=>first.term.buffer.active.type==='alternate','vim alternate screen');send({type:'input',id:first.id,data:':q!\r'});await until(()=>first.term.buffer.active.type==='normal','vim restores shell');
    await request('snapshot',{name:'terminal'});
    const agent=await openPane('agent');await pause(1200);await until(()=>screen(agent).length>30,'bundled agent picker');
    await new Promise(resolve=>agent.term.write('\x1b]777;tether;1;900000;reasoning\x07',resolve));await until(()=>orb?.active,'simulated reasoning activates light');
    const before=orb.score;$('catch-orb').click();await until(()=>orb.score>before,'interactive light scores');
    selectTab(first.tab);await request('snapshot',{name:'light'});
    await new Promise(resolve=>agent.term.write('\x1b]777;tether;1;900001;waiting\x07',resolve));await until(()=>!orb.active,'approval/waiting hides light');
    await new Promise(resolve=>agent.term.write('\x1b]777;tether;1;900002;thinking\x07',resolve));await until(()=>orb.active,'thinking reactivates light');closePane(agent);await until(()=>!orb.active,'closing agent clears light');
    selectTab(first.tab);await showSettings();await pause(400);
    send({type:'smoke',result:{ok:true,checks,modelRequests:0,activity:'simulated OSC; Python event mapping tested separately'}});
  } catch(error) {send({type:'smoke',result:{ok:false,checks,error:error.message}});}
}
send({type:'ready'});
