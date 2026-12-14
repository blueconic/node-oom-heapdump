// Verifies that the npm package with the prebuilt binaries (as created by `npm pack` in the build workflows)
// works, without needing a release.
//
// It does what a consumer of the package does:
//   1. `npm install` the tarball in a clean project
//   2. check that the prebuilt binary is used, instead of the addon being compiled from source
//   3. load the native addon and let a Node.js process run out of memory, which has to write a heap snapshot
//
// Usage: node tests/verify_prebuilt.js [tarball, or the directory containing it, default: the current directory]

const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function fail(message) {
  console.error('FAIL: ' + message);
  process.exit(1);
}

function step(message) {
  console.log('\n=== ' + message);
}

// run a command (through the shell, so that npm also works on Windows) and fail on a non-zero exit code
function run(command, cwd) {
  console.log('$ ' + command);
  const result = cp.spawnSync(command, {cwd, shell: true, stdio: 'inherit'});
  if (result.status !== 0) {
    fail('"' + command + '" exited with ' + (result.status === null ? 'signal ' + result.signal : result.status));
  }
}

function findTarball(target) {
  if (fs.statSync(target).isFile()) {
    return target;
  }
  const tarballs = fs.readdirSync(target).filter((name) => name.endsWith('.tgz'));
  if (tarballs.length !== 1) {
    fail('expected exactly 1 .tgz in ' + target + ', found ' + tarballs.length + ': ' + tarballs.join(', '));
  }
  return path.join(target, tarballs[0]);
}

const tarball = path.resolve(findTarball(path.resolve(process.argv[2] || '.')));
console.log('Verifying ' + path.basename(tarball) + ' on Node.js ' + process.version +
  ' (' + process.platform + '-' + process.arch + ')');

step('Install the package in a clean project');
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-oom-heapdump-verify-'));
console.log(workDir);
fs.writeFileSync(path.join(workDir, 'package.json'), '{"name": "verify", "version": "1.0.0", "private": true}');
run('npm install --no-audit --no-fund "' + tarball + '"', workDir);

step('Check that the prebuilt binary is used');
const installed = path.join(workDir, 'node_modules', 'node-oom-heapdump');
if (fs.existsSync(path.join(installed, 'build'))) {
  fail('the addon was compiled from source (' + path.join(installed, 'build') +
    ' exists) instead of using a prebuilt binary');
}
const nodeGypBuild = require(require.resolve('node-gyp-build', {paths: [installed]}));
const resolved = nodeGypBuild.path(installed);
console.log('resolved binary: ' + resolved);
if (!resolved.startsWith(path.join(installed, 'prebuilds'))) {
  fail('the native addon does not resolve to a prebuilt binary in ' + path.join(installed, 'prebuilds'));
}

step('Create a heap snapshot on out of memory');
const snapshot = path.join(workDir, 'my_heapdump.heapsnapshot');
fs.writeFileSync(path.join(workDir, 'oom_app.js'), [
  'const path = require("path");',
  'require("node-oom-heapdump")({path: path.resolve(__dirname, "my_heapdump"), heapdumpOnOOM: true, addTimestamp: false});',
  'function LeakingClass() {}',
  'const leaks = [];',
  'setInterval(() => { for (let i = 0; i < 100000; i++) leaks.push(new LeakingClass()); }, 100);',
].join('\n'));
const oom = cp.spawnSync(process.execPath, ['--max_old_space_size=40', 'oom_app.js'], {
  cwd: workDir,
  stdio: ['ignore', 'ignore', 'inherit'],
  timeout: 120000,
});
console.log('oom_app exited with ' + (oom.status === null ? 'signal ' + oom.signal : oom.status));
if (!fs.existsSync(snapshot) || fs.statSync(snapshot).size === 0) {
  fail('no heap snapshot was created at ' + snapshot);
}
console.log('heap snapshot created: ' + fs.statSync(snapshot).size + ' bytes');

console.log('\nOK');
