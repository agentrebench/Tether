'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const context = vm.createContext({TextDecoder});
vm.runInContext(fs.readFileSync('native/web/assistant.js', 'utf8'), context);

test('assistant decodes arbitrary UTF-8 splits and coalesced pipe frames in order', () => {
  const result = [];
  const input = context.assistantFrames(event => result.push(event.type + (event.text || '')));
  const packet = Buffer.from('{"v":1,"type":"turn_delta","text":"🦑你好"}\n', 'utf8');
  for (let index=0; index<packet.length; ++index) input(packet.subarray(index,index+1));
  input(Buffer.from('{"v":1,"type":"turn_completed"}\n{"v":1,"type":"bridge_idle"}\n'));
  assert.deepEqual(result, ['turn_delta🦑你好','turn_completed','bridge_idle']);
});

test('assistant rejects oversized partial lines, unknown versions, invalid UTF-8 and corrupt JSON', () => {
  for (const packet of [Buffer.from('{"v":2,"type":"ready"}\n'), Buffer.from('{"v":1}\n'),
                        Buffer.from([0xff, 10]), Buffer.from('bad\n'), Buffer.alloc(524289,97)]) {
    let emitted = false;
    assert.throws(() => context.assistantFrames(() => {emitted = true;})(packet));
    assert.equal(emitted, false);
  }
});
