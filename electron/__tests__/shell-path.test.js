'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { fixPath, loginShellPath } = require('../shell-path');

test('the login shell PATH comes first, ignoring what the shell prints around it; Windows is left alone', () => {
  const calls = [];
  const env = { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' };
  const execFileSync = (cmd, args) => { calls.push([cmd, args[0]]); return 'Welcome!\n__CORTEX_PATH__/opt/homebrew/bin:/usr/bin__CORTEX_PATH__\n'; };
  assert.strictEqual(fixPath({ platform: 'darwin', env, execFileSync }), '/opt/homebrew/bin:/usr/bin:/bin');
  assert.deepStrictEqual(calls, [['/bin/zsh', '-ilc']]);
  assert.strictEqual(loginShellPath({ platform: 'win32', env, execFileSync: () => { throw new Error('ran'); } }), null);
});

test('a shell that fails or prints no marker changes nothing', () => {
  const env = { PATH: '/usr/bin' };
  assert.strictEqual(fixPath({ platform: 'linux', env, execFileSync: () => { throw new Error('timeout'); } }), null);
  assert.strictEqual(fixPath({ platform: 'linux', env, execFileSync: () => 'nothing' }), null);
  assert.strictEqual(env.PATH, '/usr/bin');
});
