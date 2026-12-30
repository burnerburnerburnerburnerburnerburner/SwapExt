'use strict';

// Drives the real app: drops files on the window, converts them and checks the results.
// Run with `npm run test:app`. Set SHOTS to a folder to save screenshots there.

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swapext-app-'));
app.setPath('userData', path.join(dir, 'profile'));
require('../src/main/main.js');

const ffmpeg = (...args) => execFileSync(require('ffmpeg-static'), ['-v', 'error', '-y', ...args]);

async function run() {
  await app.whenReady();
  await sleep(1500);
  const [window] = BrowserWindow.getAllWindows();
  const js = (code) => window.webContents.executeJavaScript(code);
  const until = async (code, what, ms = 60000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await js(code)) return;
    throw new Error(`Timed out waiting for ${what}`);
  };
  const shot = async (name) => {
    if (!process.env.SHOTS) return;
    await sleep(300);
    fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), (await window.webContents.capturePage()).toPNG());
  };
  const errors = [];
  window.webContents.on('console-message', (event) => { if (event.level === 'error') errors.push(event.message); });

  window.webContents.debugger.attach();
  const drag = (type, files) => window.webContents.debugger.sendCommand('Input.dispatchDragEvent', {
    type, x: 300, y: 300, data: { items: [], files, dragOperationsMask: 1 },
  });
  await shot('1-empty');

  const files = path.join(dir, 'files');
  fs.mkdirSync(path.join(files, 'folder'), { recursive: true });
  const at = (name) => path.join(files, name);
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=640x480', '-frames:v', '1', at('holiday.png'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=640x480', '-frames:v', '1', at('folder/inside.bmp'));
  ffmpeg('-f', 'lavfi', '-i', 'sine=duration=2', at('voice memo.wav'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=25', '-preset', 'ultrafast', at('long clip.mp4'));
  fs.writeFileSync(at('report.md'), '# Quarterly report\n\nHello **world**, é.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n');
  fs.writeFileSync(at('broken.json'), '{nope');
  fs.writeFileSync(at('mystery.xyz'), '?');

  const dropped = ['holiday.png', 'folder', 'voice memo.wav', 'report.md', 'broken.json', 'mystery.xyz'].map(at);
  await drag('dragEnter', dropped);
  await drag('dragOver', dropped);
  assert.equal(await js('document.body.classList.contains("dragging")'), true, 'drop overlay');
  await shot('2-dragging');
  await drag('drop', dropped);
  await until('document.querySelectorAll(".row").length === 5', 'the dropped files to be listed');
  assert.equal(await js('document.body.classList.contains("dragging")'), false);
  assert.match(await js('document.getElementById("notice").textContent'), /mystery\.xyz/);
  await shot('3-files');

  const pick = (name, target) => js(`{ const row = [...document.querySelectorAll('.row')].find((r) => r.textContent.includes(${JSON.stringify(name)}));
    const s = row.querySelector('.target'); s.value = ${JSON.stringify(target)}; s.dispatchEvent(new Event('change')); }`);
  await js('{ const s = document.querySelector("#bulk select"); s.value = "webp"; s.dispatchEvent(new Event("change")); }');
  await pick('report.md', 'pdf');
  await js('document.getElementById("convert").click()');
  await until('document.querySelectorAll("[data-state=done], [data-state=failed]").length === 5', 'conversions');
  await shot('4-done');
  for (const name of ['holiday.webp', 'folder/inside.webp', 'voice memo.mp3', 'report.pdf']) {
    assert.ok(fs.statSync(at(name)).size > 100, name);
  }
  assert.equal(fs.readFileSync(at('report.pdf'), 'latin1').slice(0, 5), '%PDF-');
  assert.match(await js('document.querySelector("[data-state=failed] .detail").textContent'), /Invalid JSON/);

  // A PDF made by the app can be read back.
  await js('document.getElementById("clear").click()');
  await drag('dragEnter', [at('report.pdf')]);
  await drag('drop', [at('report.pdf')]);
  await until('document.querySelectorAll(".row").length === 1', 'the PDF');
  await pick('report.pdf', 'txt');
  await js('document.getElementById("convert").click()');
  await until('document.querySelector("[data-state=done]")', 'PDF to text');
  assert.match(fs.readFileSync(at('report.txt'), 'utf8'), /Quarterly report\s+Hello world, é\./);

  // Cancelling, then quitting mid-conversion, leaves nothing behind.
  await js('document.getElementById("clear").click()');
  await drag('dragEnter', [at('long clip.mp4')]);
  await drag('drop', [at('long clip.mp4')]);
  await until('document.querySelectorAll(".row").length === 1', 'the video');
  await pick('long clip.mp4', 'webm');
  await js('document.getElementById("convert").click()');
  await until('/\\d+%/.test(document.querySelector(".detail").textContent)', 'progress');
  await shot('5-progress');
  await js('document.querySelector(".remove").click()');
  await until('document.querySelector("[data-state=ready]")', 'cancelling');
  assert.ok(!fs.readdirSync(files).some((name) => /webm|^\.swapext/.test(name)), 'leftovers after cancel');
  await js('document.getElementById("convert").click()');
  await until('/\\d+%/.test(document.querySelector(".detail").textContent)', 'progress');
  assert.deepEqual(errors, []);

  process.on('exit', () => {
    const left = fs.readdirSync(files).filter((name) => /webm|^\.swapext/.test(name));
    console.log(left.length ? `FAIL: left behind on quit: ${left}` : 'PASS');
    if (left.length) process.exitCode = 1;
  });
  app.quit();
}

run().catch((error) => { console.error('FAIL', error); app.exit(1); });
