'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function brightness(rgb) {
  const [r,g,b] = rgb.slice(1).match(/../g).map(byte=>{
    const n=parseInt(byte,16)/255;
    return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;
  });
  return .2126*r+.7152*g+.0722*b;
}
function contrast(a,b) {
  const [low,high]=[brightness(a),brightness(b)].sort((x,y)=>x-y);
  return (high+.05)/(low+.05);
}

test('Tether Light retains mint controls, legible text and live panes through both theme changes',()=>{
  const style={setProperty(key,value){this[key.slice(2)]=value;}};
  const root={style,dataset:{}}, notices=[];
  const context=vm.createContext({document:{documentElement:root}});
  vm.runInContext(fs.readFileSync('native/web/appearance.js','utf8'),context);
  const live=[{term:{options:{}}},{term:{options:{}}}], notify=message=>notices.push(message);
  const dark=context.applyAppTheme('tether',live,notify);
  const light=context.applyAppTheme('tether-light',live,notify);
  assert.equal(root.dataset.theme,'tether-light');
  assert.equal(style.colorScheme,'light');
  assert.equal(style['action-fill'],dark.cursor);
  assert.equal(contrast(style['action-fill'],style['action-text'])>=4.5,true);
  for(const bg of ['bg','surface'])for(const fg of ['text','muted','accent','keyword','string','number','function','comment']){
    assert.ok(contrast(style[bg],style[fg])>=4.5,fg+' on '+bg);
  }
  for(const [color,value] of Object.entries(light)){
    if(['selectionBackground','background','cursorAccent'].includes(color))continue;
    assert.ok(contrast(value,light.background)>=4.5,color);
  }
  assert.equal(notices.at(-1).light,true);
  for(const pane of live)assert.equal(pane.term.options.theme,light);
  const restored=context.applyAppTheme('tether',live,notify);
  assert.equal(restored.background,dark.background);
  assert.equal(style.colorScheme,'dark');
  assert.equal(notices.at(-1).light,false);
});
