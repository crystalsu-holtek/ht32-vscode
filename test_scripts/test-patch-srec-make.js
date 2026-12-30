'use strict';
// Unit tests for patchSrecMakeBat — path mapping, Group 6 generalisation, Group 9 CWD fix.

const vscodeMock = {
  window:    { createOutputChannel: () => ({ appendLine: () => {}, show: () => {} }) },
  workspace: { getConfiguration: () => ({ get: (k, d) => d, inspect: () => undefined }) },
  l10n:      { t: (s) => s },
};
const Module = require('module');
const _origReq = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === 'vscode') return vscodeMock;
  return _origReq.apply(this, arguments);
};

const path = require('path');
const fs   = require('fs');
const os   = require('os');

const EXT_ROOT = path.resolve(__dirname, '..');
const { patchSrecMakeBat } = require(path.join(EXT_ROOT, 'out/tools/afterbuildSync.js'));

let passed = 0, failed = 0;

function run(label, fn) {
  try { fn(); console.log(`OK:   ${label}`); passed++; }
  catch (e) { console.log(`FAIL: ${label}\n      ${e.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function assertContains(text, sub, msg) {
  if (!text.includes(sub)) throw new Error(`${msg}\n  expected: ${sub}\n  in:\n${text}`);
}
function assertNotContains(text, sub, msg) {
  if (text.includes(sub)) throw new Error(`${msg}\n  unexpected: ${sub}`);
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FORMAT_A_CRC = `\
SET FPATH=.\\HT32\\%1\\AP\\Obj\\
SET FPATH2=.\\HT32\\%1\\AP\\Obj\\IAP_AP.axf.bin\\
SET FPATHCRC=.\\HT32\\%1\\AP\\Obj\\IAP_AP_CRC.hex
SET FPATHIAP=.\\HT32\\%1\\IAP\\Obj\\IAP.axf INCREMENTAL
SET IN_FILE=IAP_AP.hex
SET IN_FILE_AP=AP
SET OUT_FILE=IAP_AP_CRC.hex
SET OUT_FILE_AP=AP_CRC.bin
SET SREC_INFO=srec_info.exe
SET SREC_CAT=srec_cat.exe
IF EXIST %SREC_INFO% GOTO SKIP_COPY1
xcopy /S "..\\Tools\\%SREC_INFO%" "."
:SKIP_COPY1
`;

const FORMAT_A_FROMELF = `\
SET FPATH=.\\HT32\\%1\\AP\\Obj\\
"C:\\Keil\\ARM\\ARMCC\\bin\\fromelf.exe" --bin -o %FPATH%AP.bin %FPATH%AP.axf
SET IN_FILE=AP.hex
`;

const FORMAT_A_ICNAME = `\
SET ICNAME=%1
SET FPATH=.\\HT32\\%1\\AP\\Obj\\
SET IN_FILE=AP.hex
`;

const FORMAT_B_SETTINGS = `\
SET IN_OBJ_PATH=.\\HT32\\%ICNAME%\\AP\\Obj
SET IN_FILE_HEX=AP.hex
SET IN_FILE_BIN=AP.axf.bin\\AP
SET OUT_FILE_CRC_BIN=AP.axf.bin\\AP_CRC.bin
SET IN_FULL_PATH=.\\HT32\\%ICNAME%\\%IN_OBJ_PATH%
`;

const FORMAT_A_ENCRYPT = `\
SET CURR_PATH=%CD%
SET IN_FILE_PATH=.\\HT32\\AP\\AP.axf.bin
SET IN_FILE_BIN=AP
SET IN_CRC_FILE_BIN=AP_CRC.bin
SET P_FILE_BIN=AP_Plaintext.bin
SET E_FILE_BIN=AP_Encrypt.bin
SET EN_CMD=HTEncrypt32.exe
%EN_CMD% /s %IN_FILE_PATH%\\%P_FILE_BIN% ..\\Tools\\Encrypt_Key.bin %IN_FILE_PATH%\\%E_FILE_BIN% > digest.txt
FOR /F %%i in (.\\digest.txt) do ECHO   Digest = %%i
DEL /Q .\\digest.txt
`;

// ── Group 1: srec tool paths → %~dp0 ─────────────────────────────────────────

run('Group1: srec tool SET lines get %~dp0 prefix', () => {
  const out = patchSrecMakeBat(FORMAT_A_CRC, 'IAP_AP');
  assertContains(out, 'SET SREC_INFO=%~dp0srec_info.exe', 'SREC_INFO should use %~dp0');
  assertContains(out, 'SET SREC_CAT=%~dp0srec_cat.exe',  'SREC_CAT should use %~dp0');
});

// ── Group 3: fromelf → REM ────────────────────────────────────────────────────

run('Group3: fromelf line is commented out', () => {
  const out = patchSrecMakeBat(FORMAT_A_FROMELF, 'AP');
  assertContains(out, 'REM "C:\\Keil\\ARM\\ARMCC\\bin\\fromelf.exe"', 'fromelf line should be prefixed with REM');
  assertNotContains(out, '\n"C:\\Keil', 'fromelf should not remain as an active command');
});

// ── Group 4: FPATH mapping (no wsRoot → bare subdir) ─────────────────────────

run('Group4: FPATH → bare subdir when no wsRoot', () => {
  const out = patchSrecMakeBat(FORMAT_A_CRC, 'IAP_AP');
  assertContains(out, 'SET FPATH=AP\\build\\', 'FPATH should map to AP\\build\\');
  assertContains(out, 'SET FPATH2=AP\\build\\', 'FPATH2 should map to AP\\build\\');
});

run('Group4: FPATH → Project_* dir when wsRoot has matching dir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ht32test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'Project_52352_AP'));
    fs.writeFileSync(path.join(tmp, 'Project_52352_AP', 'project.meta.json'), '{}');
    fs.mkdirSync(path.join(tmp, 'Project_52352_IAP'));
    fs.writeFileSync(path.join(tmp, 'Project_52352_IAP', 'project.meta.json'), '{}');
    const out = patchSrecMakeBat(FORMAT_A_CRC, 'IAP_AP', undefined, tmp);
    assertContains(out, 'SET FPATH=Project_52352_AP\\build\\',  'FPATH should map to Project dir');
    assertContains(out, 'SET FPATH2=Project_52352_AP\\build\\', 'FPATH2 should map to Project dir');
    assertContains(out, 'SET FPATHIAP=Project_52352_IAP\\build\\IAP.elf INCREMENTAL', 'FPATHIAP should map IAP');
  } finally { fs.rmSync(tmp, { recursive: true }); }
});

// ── Group 4: xcopy removal ───────────────────────────────────────────────────

run('Group2: xcopy block removed', () => {
  const out = patchSrecMakeBat(FORMAT_A_CRC, 'IAP_AP');
  assertNotContains(out, 'xcopy', 'xcopy should be removed');
  assertNotContains(out, 'SKIP_COPY', 'SKIP_COPY label should be removed');
});

// ── Group 5: deviceName (ICNAME substitution) ────────────────────────────────

run('Group5: ICNAME replaced with deviceName when provided', () => {
  const out = patchSrecMakeBat(FORMAT_A_ICNAME, 'AP', 'HT32F52352');
  assertContains(out, 'SET ICNAME=HT32F52352', 'ICNAME should be replaced with deviceName');
  assertNotContains(out, 'SET ICNAME=%1', 'original %1 placeholder should be gone');
});

run('Group5: ICNAME left unchanged when deviceName omitted', () => {
  const out = patchSrecMakeBat(FORMAT_A_ICNAME, 'AP');
  assertContains(out, 'SET ICNAME=%1', 'ICNAME should stay as %1 when no deviceName');
});

// ── Group 6: generalised patterns ────────────────────────────────────────────

run('Group6: IN_OBJ_PATH with leading HT32 prefix stripped', () => {
  const out = patchSrecMakeBat(FORMAT_B_SETTINGS, 'AP');
  assertContains(out, 'SET IN_OBJ_PATH=AP\\build', 'IN_OBJ_PATH should become AP\\build');
  assertNotContains(out, 'HT32', 'HT32 prefix should be stripped');
});

run('Group6: IN_OBJ_PATH maps to Project_* when wsRoot provided', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ht32test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'Project_52352_AP'));
    fs.writeFileSync(path.join(tmp, 'Project_52352_AP', 'project.meta.json'), '{}');
    const out = patchSrecMakeBat(FORMAT_B_SETTINGS, 'AP', undefined, tmp);
    assertContains(out, 'SET IN_OBJ_PATH=Project_52352_AP\\build', 'IN_OBJ_PATH should use Project dir');
  } finally { fs.rmSync(tmp, { recursive: true }); }
});

run('Group6: IN_FILE_HEX generalised (any name.hex → TARGET.hex)', () => {
  const out = patchSrecMakeBat(FORMAT_B_SETTINGS, 'AP');
  assertContains(out, 'SET IN_FILE_HEX=AP.hex', 'IN_FILE_HEX should use targetName');
});

run('Group6: IN_FILE_BIN generalised (.axf.bin\\AP → TARGET.bin)', () => {
  const out = patchSrecMakeBat(FORMAT_B_SETTINGS, 'AP');
  assertContains(out, 'SET IN_FILE_BIN=AP.bin', 'IN_FILE_BIN should use targetName');
});

run('Group6: OUT_FILE_CRC_BIN strips axf.bin subdir prefix', () => {
  const out = patchSrecMakeBat(FORMAT_B_SETTINGS, 'AP');
  assertContains(out, 'SET OUT_FILE_CRC_BIN=AP_CRC.bin', 'OUT_FILE_CRC_BIN should strip prefix');
  assertNotContains(out, 'axf.bin\\', 'axf.bin subdir should be removed');
});

run('Group7: IN_FULL_PATH simplified to %IN_OBJ_PATH%', () => {
  const out = patchSrecMakeBat(FORMAT_B_SETTINGS, 'AP');
  assertContains(out, 'SET IN_FULL_PATH=%IN_OBJ_PATH%', 'IN_FULL_PATH should be simplified');
  assertNotContains(out, 'HT32\\%ICNAME%', 'long prefix should be stripped from IN_FULL_PATH');
});

// ── Group 5 + Group 9: encrypt section ───────────────────────────────────────

run('Group5: IN_FILE_PATH maps to Project_* dir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ht32test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'Project_54243_AP'));
    fs.writeFileSync(path.join(tmp, 'Project_54243_AP', 'project.meta.json'), '{}');
    const out = patchSrecMakeBat(FORMAT_A_ENCRYPT, 'AP', undefined, tmp);
    assertContains(out, 'SET IN_FILE_PATH=Project_54243_AP\\build', 'IN_FILE_PATH should use Project dir');
  } finally { fs.rmSync(tmp, { recursive: true }); }
});

run('Group9: HTEncrypt32 uses pushd/FOR %%W/popd pattern', () => {
  const out = patchSrecMakeBat(FORMAT_A_ENCRYPT, 'AP');
  assertContains(out, 'pushd "%~dp0"', 'should pushd to Tools dir');
  assertContains(out, 'FOR %%W IN ("%CURR_PATH%")', 'should use FOR %%W to get workspace dirname');
  assertContains(out, 'HTEncrypt32.exe /s "..\\%%~nxW\\', 'should use relative path via %%~nxW');
  assertContains(out, 'popd', 'should popd after encrypt');
  assertNotContains(out, '%EN_CMD%', '%EN_CMD% should be replaced by HTEncrypt32.exe');
});

// ── Summary ───────────────────────────────────────────────────────────────────

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
