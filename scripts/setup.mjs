#!/usr/bin/env node
import './browser-env.mjs';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const minNode = 24;
const major = Number(process.versions.node.split('.')[0]);

function fail(message) {
  console.error(`\nSetup could not finish: ${message}`);
  console.error('Fix the item above, then run: npm run setup');
  process.exit(1);
}

if (!Number.isInteger(major) || major < minNode) {
  fail(`Node.js ${minNode} or newer is required (found ${process.versions.node}). Install a current Node.js LTS release and retry.`);
}

try {
  await access(path.join(root, 'node_modules', 'playwright'), constants.R_OK);
} catch {
  fail('Playwright is not installed. From the project directory, run npm ci and then retry.');
}

let executablePath = process.env.CHROME_EXECUTABLE_PATH;
if (executablePath) {
  executablePath = path.resolve(root, executablePath);
  try {
    await access(executablePath, constants.X_OK);
  } catch {
    fail(`CHROME_EXECUTABLE_PATH does not point to an executable browser: ${executablePath}`);
  }
  console.log(`Using the configured browser: ${executablePath}`);
} else {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const install = spawn(npm, ['exec', '--', 'playwright', 'install', 'chromium'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  const code = await new Promise((resolve, reject) => {
    install.once('error', reject);
    install.once('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  }).catch(error => {
    fail(`Could not start Playwright's Chromium installer: ${error.message}`);
  });
  if (code !== 0) fail(`Playwright could not install Chromium (exit code ${code}). Check network access and Playwright's browser-install instructions.`);
}

// Confirm that the selected browser can actually be launched on this machine.
const launchCodeSnippet = "import { chromium } from 'playwright'; const b = await chromium.launch({headless:true, executablePath:process.env.CHROME_EXECUTABLE_PATH || undefined}); await b.close();";
const check = spawn(process.execPath, ['--input-type=module', '-e', launchCodeSnippet], {
  cwd: root,
  stdio: 'inherit'
});
const launchCode = await new Promise((resolve, reject) => {
  check.once('error', reject);
  check.once('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
}).catch(error => fail(`Could not verify Chromium launch: ${error.message}`));
if (launchCode !== 0) {
  fail('The selected browser could not launch. Install the operating-system libraries required by Playwright, check CHROME_EXECUTABLE_PATH if set, then run npm run setup again. See https://playwright.dev/docs/browsers#install-system-dependencies.');
}

console.log('\nSetup complete. Build with npm run build, then start with npm start.');
