// Bundled at packaging time with the existing locked highlight.js dependency.
import hljs from '../../desktop/node_modules/highlight.js/lib/common.js';
import c from '../../desktop/node_modules/highlight.js/lib/languages/c.js';
import rust from '../../desktop/node_modules/highlight.js/lib/languages/rust.js';
import swift from '../../desktop/node_modules/highlight.js/lib/languages/swift.js';
import objectivec from '../../desktop/node_modules/highlight.js/lib/languages/objectivec.js';
import cmake from '../../desktop/node_modules/highlight.js/lib/languages/cmake.js';
import dockerfile from '../../desktop/node_modules/highlight.js/lib/languages/dockerfile.js';
import {fromMarkdown} from '../../desktop/node_modules/mdast-util-from-markdown/index.js';
import {gfm} from '../../desktop/node_modules/micromark-extension-gfm/index.js';
import {gfmFromMarkdown} from '../../desktop/node_modules/mdast-util-gfm/index.js';
for(const [name,grammar] of Object.entries({c,rust,swift,objectivec,cmake,dockerfile}))hljs.registerLanguage(name,grammar);

// Parse the same GFM dialect used in desktop chat. The UI builds its own
// inert nodes. The parser never turns model-provided HTML into a live page.
function parseReply(text) {
  if (text.length > 65536 || (text.match(/\n/g) || []).length > 4096) return null;
  const tree = fromMarkdown(text, {extensions:[gfm()], mdastExtensions:[gfmFromMarkdown()]});
  let count = 0, highlighted = 0, budget = 36000;
  function visit(node, depth) {
    if (++count > 4096 || depth > 32) throw Error('Large reply');
    delete node.position;
    delete node.data;
    if (node.type === 'code' && node.lang && node.lang.length <= 32 &&
        highlighted < 8 && node.value.length <= budget && hljs.getLanguage(node.lang)) {
      ++highlighted;
      budget -= node.value.length;
      const html = hljs.highlight(node.value,{language:node.lang,ignoreIllegals:true}).value;
      if (html.length < 180000) node.highlighted = html;
    }
    if (node.children) for (const child of node.children) visit(child,depth+1);
  }
  visit(tree,0);
  return tree;
}
self.onmessage=({data})=>{
  if (typeof data.reply === 'string') {
    try { self.postMessage(parseReply(data.reply)); }
    catch (_) { self.postMessage(null); }
    return;
  }
  if(typeof data.code!=='string'||data.code.length>64000||!hljs.getLanguage(data.language)){self.postMessage(null);return;}
  try{self.postMessage(hljs.highlight(data.code,{language:data.language,ignoreIllegals:true}).value);}catch(_){self.postMessage(null);}
};
