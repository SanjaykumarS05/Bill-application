const path = require('path');
const { spawn } = require('child_process');

const env = { ...process.env };
for (const key of Object.keys(env)) {
  const upperKey = key.toUpperCase();
  if (upperKey === 'ELECTRON_RUN_AS_NODE' || upperKey.startsWith('ELECTRON_')) {
    delete env[key];
  }
  if (upperKey.startsWith('CHROME_') || upperKey.includes('CRASHPAD')) {
    delete env[key];
  }
  if (upperKey.startsWith('VSCODE_CRASH_REPORTER')) {
    delete env[key];
  }
}

const electronBin = path.join(__dirname, 'node_modules', 'electron', 'dist', 'electron.exe');
const child = spawn(
  electronBin,
  [
    '--disable-gpu',
    '--disable-crash-reporter',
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
