const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') {
    delete env[key];
  }
  if (key.toUpperCase() === 'CHROME_CRASHPAD_PIPE_NAME') {
    delete env[key];
  }
  if (key.toUpperCase() === 'VSCODE_CRASH_REPORTER_PROCESS_TYPE') {
    delete env[key];
  }
}

const electronBin = path.join(__dirname, 'node_modules', 'electron', 'dist', 'electron.exe');
const runtimeRoot = path.join(os.tmpdir(), 'gst-billing-runtime-launch');
const runtimeUserData = path.join(runtimeRoot, 'user-data');
const runtimeCache = path.join(runtimeRoot, 'cache');
fs.mkdirSync(runtimeUserData, { recursive: true });
fs.mkdirSync(runtimeCache, { recursive: true });

const child = spawn(
  electronBin,
  [
    '--no-sandbox',
    '--disable-gpu',
    `--user-data-dir=${runtimeUserData}`,
    `--disk-cache-dir=${runtimeCache}`,
    '.'
  ],
  {
  stdio: 'inherit',
  env
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});

child.on('error', (error) => {
  console.error('Failed to launch Electron:', error.message);
  process.exit(1);
});
