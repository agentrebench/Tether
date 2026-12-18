'use strict';

// Material-style folder icons: well-known folder names get the colors people
// know from editors; everything else uses one neutral tone. Names are only
// matched, never rendered into the SVG.
const folderColors = {
  src:'#4fc3f7', source:'#4fc3f7', lib:'#4fc3f7', app:'#4fc3f7', include:'#4fc3f7', core:'#4fc3f7', engine:'#4fc3f7',
  test:'#ffca28', tests:'#ffca28', spec:'#ffca28', specs:'#ffca28', __tests__:'#ffca28', e2e:'#ffca28', fixtures:'#ffca28', fixture:'#ffca28',
  docs:'#42a5f5', doc:'#42a5f5', documentation:'#42a5f5', man:'#42a5f5',
  node_modules:'#8bc34a', vendor:'#8bc34a', third_party:'#8bc34a', 'site-packages':'#8bc34a', '.venv':'#8bc34a', venv:'#8bc34a', env:'#8bc34a',
  '.git':'#f4511e', '.github':'#f4511e', '.gitlab':'#f4511e', '.hg':'#f4511e', '.svn':'#f4511e',
  build:'#a1887f', dist:'#a1887f', out:'#a1887f', target:'#a1887f', bin:'#a1887f', obj:'#a1887f', release:'#a1887f', debug:'#a1887f',
  scripts:'#26a69a', script:'#26a69a', tools:'#26a69a', tool:'#26a69a', utils:'#26a69a', util:'#26a69a',
  config:'#ab47bc', '.config':'#ab47bc', configs:'#ab47bc', settings:'#ab47bc', etc:'#ab47bc',
  assets:'#ec407a', static:'#ec407a', public:'#ec407a', images:'#ec407a', img:'#ec407a', media:'#ec407a', fonts:'#ec407a', icons:'#ec407a',
  native:'#7e57c2', macos:'#7e57c2', ios:'#7e57c2', android:'#7e57c2', desktop:'#7e57c2', web:'#29b6f6', ui:'#29b6f6', views:'#29b6f6', components:'#29b6f6',
  data:'#8d6e63', db:'#8d6e63', database:'#8d6e63', cache:'#8d6e63', '.cache':'#8d6e63', tmp:'#8d6e63', temp:'#8d6e63', logs:'#8d6e63', log:'#8d6e63', session:'#8d6e63', sessions:'#8d6e63',
  '.claude':'#83e1c2', '.codex':'#83e1c2', agents:'#83e1c2', agent:'#83e1c2', prompts:'#83e1c2'
};
const folderShapes = {
  closed:[['M2 6a2 2 0 0 1 2-2h5.2l2 2H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z', '1'], ['M2 9h20v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z', '.2', '#fff']],
  open:[['M2 6a2 2 0 0 1 2-2h5.2l2 2H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z', '.55'], ['M5.6 10h16.4a1 1 0 0 1 .96 1.28l-2.2 7.5A1.6 1.6 0 0 1 19.2 20H2.4z', '1']]
};
function folderColor(name) {
  const key = name.toLowerCase();
  return Object.hasOwn(folderColors, key) ? folderColors[key] : key.startsWith('.') ? '#78909c' : '#90a4ae';
}
function folderIcon(name, open) {
  const icon = document.createElement('span'); icon.className = 'folder-icon';
  icon.dataset.state = open ? 'open' : 'closed'; icon.style.color = folderColor(name);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24');
  for (const [d, opacity, fill] of folderShapes[open ? 'open' : 'closed']) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d); path.setAttribute('opacity', opacity); path.setAttribute('fill', fill || 'currentColor'); svg.append(path);
  }
  icon.append(svg);
  return icon;
}

// Local display only. Paths and file contents are text, never markup or code.
function createExplorer({request, chooseFolder, focusTerminal, copyText = () => {}, menuItems = () => []}) {
  const get = id => document.getElementById(id);
  const tree = get('file-tree'), panel = get('file-viewer');
  const highlighter = createSourceHighlighter();
  const cache = new Map(), expanded = new Set(['']), loading = new Set();
  let root = '', selected = '', generation = 0, previewRequest = 0, previewPath = null, rows = [];
  let hidden = false, visible = !get('explorer').hidden;
  const clean = value => value.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
  const join = (parent, name) => parent ? `${parent}/${name}` : name;
  const parent = path => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const report = message => { get('files-status').textContent = message; };
  const absolute = path => path ? `${root.replace(/\/+$/, '')}/${path}` : root;

  function render(focus = false) {
    const scroll = tree.scrollTop;
    const hadFocus = tree.contains(document.activeElement);
    rows = [];
    function walk(path, depth) {
      const data = cache.get(path);
      if (!data) return;
      for (const entry of data.entries || []) {
        if (rows.length >= 2000) return;
        const row = {...entry, path:join(path, entry.name), depth};
        rows.push(row);
        if (entry.directory && expanded.has(row.path) && depth < 30) walk(row.path, depth + 1);
      }
    }
    walk('', 0);
    if (!rows.some(row => row.path === selected)) selected = rows[0]?.path || '';
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      const button = document.createElement('button');
      button.className = 'file-row'; button.style.paddingLeft = `${10 + row.depth * 16}px`;
      button.setAttribute('role', 'treeitem'); button.setAttribute('aria-level', String(row.depth + 1));
      button.setAttribute('aria-selected', String(row.path === selected));
      button.tabIndex = row.path === selected ? 0 : -1;
      if (row.directory) button.setAttribute('aria-expanded', String(expanded.has(row.path)));
      const chevron = document.createElement('span'); chevron.className = 'file-chevron'; chevron.setAttribute('aria-hidden', 'true');
      chevron.textContent = row.directory ? (expanded.has(row.path) ? '⌄' : '›') : '';
      const icon = row.directory ? folderIcon(row.name, expanded.has(row.path)) : document.createElement('span');
      if (!row.directory) { icon.className = 'file-icon'; icon.textContent = row.symlink ? '↗' : sourceType(row.name)[2]; icon.title = sourceType(row.name)[1]; }
      icon.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span'); name.className = 'file-name'; name.textContent = clean(row.name);
      button.title = clean(row.path); button.append(chevron, icon, name);
      button.onclick = () => { selected = row.path; void activate(row); };
      button.oncontextmenu = event => { event.preventDefault(); event.stopPropagation(); button.focus({preventScroll:true}); rowMenu(row, button, event); };
      button.onfocus = () => {
        selected = row.path;
        selectButton(button);
      };
      fragment.append(button);
    }
    tree.replaceChildren(fragment);
    tree.tabIndex = rows.length ? -1 : 0;
    if (!rows.length) {
      const empty = document.createElement('p'); empty.className = 'files-empty';
      empty.textContent = loading.has('') ? 'Loading folder…' : cache.get('')?.error || 'This folder is empty.';
      tree.append(empty);
    }
    tree.scrollTop = scroll;
    if (focus || hadFocus) focusSelected();
    if (rows.length >= 2000) report('Showing 2,000 rows. Collapse folders to see more.');
  }

  function selectButton(button) {
    const old=tree.querySelector('[aria-selected="true"]');
    if(old && old!==button){old.setAttribute('aria-selected','false');old.tabIndex=-1;}
    if(button){button.setAttribute('aria-selected','true');button.tabIndex=0;}
  }
  function focusSelected() {
    const index = rows.findIndex(row => row.path === selected);
    const item = index >= 0 ? tree.children[index] : tree;
    if(index>=0)selectButton(item);
    item?.focus({preventScroll:true});
    if (index >= 0) item.scrollIntoView({block:'nearest'});
  }

  async function load(path) {
    if (loading.has(path)) return;
    if (loading.size >= 4) { expanded.delete(path); report('Loading folders. Try again in a moment.'); render(); return; }
    if (!cache.has(path) && cache.size + loading.size >= 128) {
      expanded.delete(path); report('Folder limit reached. Refresh to browse more folders.'); render(); return;
    }
    const version = generation;
    loading.add(path); render();
    try {
      const data = await request('files', {root, path, hidden});
      if (version !== generation) return;
      if (data.kind !== 'directory') throw new Error('This folder is no longer available.');
      cache.set(path, data);
      report(data.truncated ? 'Showing up to 500 entries per folder.' : '');
    } catch (error) {
      if (version !== generation) return;
      cache.set(path, {entries:[], error:error.message}); report(error.message);
    } finally {
      if (version === generation) { loading.delete(path); render(); }
    }
  }

  async function activate(row, expandOnly = false) {
    if (row.directory) {
      if (expanded.has(row.path)) {
        if (!expandOnly) expanded.delete(row.path);
        else {
          const index = rows.indexOf(row);
          if (rows[index + 1]?.depth > row.depth) selected = rows[index + 1].path;
        }
        render(true);
      } else {
        if (row.depth >= 30) { report('Folder nesting limit reached. Open this folder as the root.'); return; }
        expanded.add(row.path); render(true);
        if (!cache.has(row.path)) await load(row.path);
      }
    } else if (!expandOnly) {
      render();
      await preview(row.path);
    }
  }

  async function preview(path) {
    highlighter.cancel();
    previewPath = path;
    const version = ++previewRequest, folderVersion = generation;
    panel.hidden = false;
    get('file-title').textContent = clean(path); get('file-title').title = clean(path);
    get('file-meta').textContent = 'Read only · Loading…'; get('file-content').textContent = '';
    try {
      const data = await request('files', {root, path, hidden});
      if (version !== previewRequest || folderVersion !== generation) return;
      if (data.kind === 'directory') throw new Error('This path is now a folder. Refresh the explorer.');
      get('file-meta').textContent = `Read only · ${(data.size / 1024).toFixed(1)} KB`;
      if (data.kind === 'binary') get('file-content').textContent = 'Binary or non-UTF-8 file — text preview unavailable.';
      else {
        const lines = data.content.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,
          c => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`).split('\n');
        const code=lines.slice(0,2000).join('\n'), type=sourceType(path,data.content);
        get('file-meta').textContent += ` · ${type[1]}`;
        get('file-content').dataset.language=type[0] || 'plaintext';
        if(code) get('file-content').replaceChildren(sourceLines(code,null));
        else get('file-content').textContent='Empty file.';
        const html=code ? await highlighter.highlight(code,type[0]) : null;
        if(version!==previewRequest || folderVersion!==generation)return;
        if(html!==null)get('file-content').replaceChildren(sourceLines(code,html));
        else if(type[0] && code.length>64000)get('file-meta').textContent+=' · Large file: plain text';
        if (data.truncated || lines.length > 2000) get('file-meta').textContent += ' · Preview truncated';
      }
    } catch (error) {
      if (version !== previewRequest || folderVersion !== generation) return;
      get('file-meta').textContent = 'Read only'; get('file-content').textContent = error.message;
    }
  }

  // Finder only ever receives a path the host resolved inside the selected
  // folder; the host refuses links and traversal that leave it.
  async function reveal(path) {
    try { const result = await request('reveal', {root, path}); report(''); return result; }
    catch (error) { report(error.message); return null; }
  }
  function rowMenu(row, button, event) {
    const open = expanded.has(row.path);
    showMenu({label:'File actions', x:event?.clientX, y:event?.clientY, anchor:event ? undefined : button, items:[
      {id:'file-menu-finder', label:row.directory ? 'Open in Finder' : 'Show in Finder', action:() => void reveal(row.path)},
      {id:'file-menu-open', label:row.directory ? (open ? 'Collapse folder' : 'Expand folder') : 'Open preview', action:() => { selected = row.path; void activate(row); }},
      {id:'file-menu-copy', label:'Copy path', action:() => copyText(absolute(row.path))},
      {id:'file-menu-copy-relative', label:'Copy relative path', action:() => copyText(row.path)}
    ]});
  }
  function closePreview() {
    highlighter.cancel(); ++previewRequest; previewPath = null; panel.hidden = true; get('file-content').replaceChildren(); focusTerminal();
  }
  async function refresh() {
    highlighter.cancel(); ++generation; cache.clear(); loading.clear(); expanded.clear(); expanded.add('');
    if (visible) await load('');
    if (previewPath) await preview(previewPath);
  }
  async function setRoot(path) {
    if (root !== path) { root = path; selected = ''; closePreview(); }
    get('files-root').textContent = clean(path.split('/').filter(Boolean).pop() || '/');
    get('files-root').title = path;
    await refresh();
  }
  function toggle() {
    dismissMenu();
    visible = !visible; get('explorer').hidden = !visible;
    get('files').setAttribute('aria-pressed', String(visible));
    if (visible) {
      if (!cache.has('')) void load('');
      focusSelected();
    } else closePreview();
  }
  tree.onkeydown = event => {
    const index = rows.findIndex(row => row.path === selected), row = rows[index];
    if (['ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : index + (event.key === 'ArrowUp' ? -1 : 1);
      selected = rows[Math.max(0, Math.min(rows.length - 1, next))]?.path || ''; focusSelected();
    } else if (event.key === 'ArrowLeft' && row) {
      if (expanded.has(row.path)) expanded.delete(row.path); else selected = parent(row.path);
      render(true);
    } else if (['ArrowRight','Enter',' '].includes(event.key) && row) void activate(row, event.key === 'ArrowRight');
    else if (event.key === 'Escape') focusTerminal();
    else if (event.key === 'F5') void refresh();
    else if ((event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && row) rowMenu(row, tree.children[index], null);
    else return;
    event.preventDefault(); event.stopPropagation();
  };
  panel.onkeydown = event => { if (event.key === 'Escape') { closePreview(); event.preventDefault(); } };
  get('files-refresh').onclick = () => void refresh();
  get('file-reload').onclick = () => { if (previewPath) void preview(previewPath); };
  get('files-folder').onclick = chooseFolder;
  get('files-menu').onclick = () => {
    const anchor=get('files-menu');
    if(anchor.getAttribute('aria-expanded')==='true'){dismissMenu();return;}
    showMenu({anchor,label:'Explorer actions',items:[
      {id:'files-menu-folder',label:'Open folder…',action:chooseFolder},
      {id:'files-menu-refresh',label:'Refresh files',action:()=>void refresh()},
      {id:'files-menu-finder',label:'Open in Finder',action:()=>void reveal('')},
      {id:'files-hidden',label:'Show hidden files',checked:hidden,action:()=>{hidden=!hidden;void refresh();}},
      ...menuItems(),
      {id:'files-collapse',label:'Collapse folders',action:()=>{expanded.clear();expanded.add('');render(true);}},
      {id:'files-menu-close',label:'Close Files',action:toggle}
    ]});
  };
  get('file-close').onclick = closePreview;
  return {setRoot, toggle, refresh, preview, reveal};
}
