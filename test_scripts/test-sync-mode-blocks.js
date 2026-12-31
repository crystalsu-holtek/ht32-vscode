'use strict';
// Unit tests for syncModeBlockKeys:
//   - per-mode sync (keil old → keil new): applyModeBlockBody carries all matching keys
//   - vsc block derive (keil→vsc, ht32ide→vsc): VSC_CARRY_KEYS + VSC_FROM_* overrides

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
const EXT_ROOT = path.resolve(__dirname, '..');
const { syncModeBlockKeys, patchVscInFullPath, patchVscFindPrePost } = require(path.join(EXT_ROOT, 'out/tools/afterbuildSync.js'));

let passed = 0, failed = 0;

function run(label, fn) {
  try { fn(); console.log(`OK:   ${label}`); passed++; }
  catch (e) { console.log(`FAIL: ${label}\n      ${e.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function assertContains(text, sub, msg) {
  if (!text.includes(sub)) throw new Error(`${msg}\n  expected: "${sub}"\n  in:\n${text}`);
}
function assertNotContains(text, sub, msg) {
  if (text.includes(sub)) throw new Error(`${msg}\n  unexpected: "${sub}"`);
}
function getVal(text, key) {
  const m = new RegExp(`^[ \\t]*SET[ \\t]+${key}[ \\t]*=(.*)$`, 'im').exec(text);
  return m ? m[1].trim() : undefined;
}
function assertVal(text, key, expected, msg) {
  const got = getVal(text, key);
  if (got !== expected)
    throw new Error(`${msg}\n  key ${key}: expected "${expected}", got "${got}"`);
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

// Minimal old bat: keil block only, no vsc block.
function makeOldKeil(overrides = {}) {
  const defaults = {
    IN_PROJECT_PATH: '',
    IN_OBJ_PATH:     'AP\\Obj',
    TOOL_PATH:       '..\\Tools',
    IN_FILE_AXFELF:  '%VAR_OUTPUT_NAME%.axf',
    IN_FILE_HEX:     '%VAR_OUTPUT_NAME%.hex',
    IN_FILE_BIN:     '%VAR_OUTPUT_NAME%.axf.bin\\AP',
    OUT_FILE_CRC_HEX: '%VAR_OUTPUT_NAME%_CRC.hex',
    OUT_FILE_CRC_BIN: '%VAR_OUTPUT_NAME%.axf.bin\\AP_CRC.bin',
    LOAD_IAP_FILE:   'IAP.axf',
  };
  const vals = { ...defaults, ...overrides };
  return [
    'IF %VAR_MODE% EQU keil (',
    ...Object.entries(vals).map(([k, v]) => `SET ${k}=${v}`),
    ')',
  ].join('\n');
}

// Minimal old bat: ht32ide block only, no vsc block.
function makeOldHt32ide(overrides = {}) {
  const defaults = {
    IN_PROJECT_PATH: '_AP',
    IN_OBJ_PATH:     'HT32',
    TOOL_PATH:       '..\\..\\..\\Tools',
    IN_FILE_AXFELF:  '%VAR_OUTPUT_NAME%.elf',
    IN_FILE_HEX:     '%VAR_OUTPUT_NAME%.hex',
    IN_FILE_BIN:     'AP.bin',
    OUT_FILE_CRC_HEX: '%VAR_OUTPUT_NAME%_CRC.hex',
    OUT_FILE_CRC_BIN: 'AP_CRC.bin',
  };
  const vals = { ...defaults, ...overrides };
  return [
    'IF %VAR_MODE% EQU ht32ide (',
    ...Object.entries(vals).map(([k, v]) => `SET ${k}=${v}`),
    ')',
  ].join('\n');
}

// Bundle new bat: contains vsc block AND keil block (for per-mode sync tests).
function makeBundle(vscOverrides = {}, keilOverrides = {}) {
  const vscDefaults = {
    IN_PROJECT_PATH: '_AP',
    IN_OBJ_PATH:     'build',
    TOOL_PATH:       '..\\Tools',
    IN_FILE_AXFELF:  '%VAR_OUTPUT_NAME%.elf',
    IN_FILE_HEX:     '%VAR_OUTPUT_NAME%.hex',
    IN_FILE_BIN:     'AP.bin',
    OUT_FILE_CRC_HEX: '%VAR_OUTPUT_NAME%_CRC.hex',
    OUT_FILE_CRC_BIN: 'AP_CRC.bin',
  };
  const keilDefaults = {
    IN_PROJECT_PATH: '',
    IN_OBJ_PATH:     'AP\\Obj',
    TOOL_PATH:       '..\\Tools',
    IN_FILE_AXFELF:  '%VAR_OUTPUT_NAME%.axf',
    IN_FILE_HEX:     '%VAR_OUTPUT_NAME%.hex',
    IN_FILE_BIN:     '%VAR_OUTPUT_NAME%.axf.bin\\AP',
    OUT_FILE_CRC_HEX: '%VAR_OUTPUT_NAME%_CRC.hex',
    OUT_FILE_CRC_BIN: '%VAR_OUTPUT_NAME%.axf.bin\\AP_CRC.bin',
    LOAD_IAP_FILE:   'IAP.axf',
  };
  const vsc  = { ...vscDefaults,  ...vscOverrides  };
  const keil = { ...keilDefaults, ...keilOverrides };
  return [
    'IF %VAR_MODE% EQU keil (',
    ...Object.entries(keil).map(([k, v]) => `SET ${k}=${v}`),
    ')',
    'IF %VAR_MODE% EQU vsc (',
    ...Object.entries(vsc).map(([k, v]) => `SET ${k}=${v}`),
    ')',
  ].join('\n');
}

// Extract only the vsc block body from result.
function getVscBlock(text) {
  const m = /IF %VAR_MODE% EQU vsc[^\n]*\n([\s\S]*?)\n\)/i.exec(text);
  return m ? m[1] : '';
}

// ── vsc-derive from keil ───────────────────────────────────────────────────────

run('keil→vsc: OUT_FILE_CRC_BIN with 5 ".." (backslash style)', () => {
  const old = makeOldKeil({ OUT_FILE_CRC_BIN: '..\\..\\..\\..\\..\\Tools\\AP_CRC.bin' });
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'OUT_FILE_CRC_BIN', '..\\..\\..\\Tools\\AP_CRC.bin',
    'OUT_FILE_CRC_BIN 5 dots → 3 dots');
});

run('keil→vsc: OUT_FILE_CRC_BIN old format (axf.bin path) → extract filename', () => {
  // Default keil value: %VAR_OUTPUT_NAME%.axf.bin\AP_CRC.bin (no ".." prefix, has path)
  const old = makeOldKeil(); // default OUT_FILE_CRC_BIN = '%VAR_OUTPUT_NAME%.axf.bin\AP_CRC.bin'
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'OUT_FILE_CRC_BIN', 'AP_CRC.bin',
    'old-format axf.bin path should be reduced to filename only');
});

run('keil→vsc: OUT_FILE_CRC_BIN simple filename → carry as-is', () => {
  const old = makeOldKeil({ OUT_FILE_CRC_BIN: 'MY_OUTPUT.bin' });
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'OUT_FILE_CRC_BIN', 'MY_OUTPUT.bin',
    'simple filename should be carried unchanged');
});

run('keil→vsc: OUT_FILE_CRC_HEX custom filename → carry as-is', () => {
  const old = makeOldKeil({ OUT_FILE_CRC_HEX: 'CUSTOM_CRC.hex' });
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'OUT_FILE_CRC_HEX', 'CUSTOM_CRC.hex',
    'custom OUT_FILE_CRC_HEX should be carried');
});

run('keil→vsc: TOOL_PATH same depth (keil=vsc=1) → no change', () => {
  const old = makeOldKeil({ TOOL_PATH: '..\\Tools' });
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'TOOL_PATH', '..\\Tools',
    'keil TOOL_PATH at depth 1 should remain .\\Tools');
});

run('keil→vsc: VSC_FROM_KEIL overrides IN_OBJ_PATH → build', () => {
  const old = makeOldKeil(); // IN_OBJ_PATH = AP\Obj
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'IN_OBJ_PATH', 'build',
    'IN_OBJ_PATH should be overridden to build');
});

run('keil→vsc: VSC_FROM_KEIL overrides IN_FILE_AXFELF → .elf', () => {
  const old = makeOldKeil(); // IN_FILE_AXFELF = *.axf
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'IN_FILE_AXFELF', '%VAR_OUTPUT_NAME%.elf',
    'IN_FILE_AXFELF should be overridden to .elf');
});

run('keil→vsc: VSC_FROM_KEIL overrides IN_FILE_BIN → AP.bin', () => {
  const old = makeOldKeil();
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'IN_FILE_BIN', 'AP.bin',
    'IN_FILE_BIN should be overridden to AP.bin');
});

run('keil→vsc: IN_PROJECT_PATH kept at bundle default (_AP, not keil empty)', () => {
  const old = makeOldKeil(); // keil IN_PROJECT_PATH = ''
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertVal(getVscBlock(result), 'IN_PROJECT_PATH', '_AP',
    'IN_PROJECT_PATH should stay at bundle vsc default _AP');
});

// ── vsc-derive from ht32ide ────────────────────────────────────────────────────

run('ht32ide→vsc: OUT_FILE_CRC_BIN with ".." path → unchanged (depths equal: 3=3)', () => {
  // ht32ide: IN_FULL_PATH=. from CWD depth 3 → srcFpDepth=3
  // vsc:     IN_FULL_PATH=Project_AP\build from CWD depth 1 → vscFpDepth=1+1+1=3
  const old = makeOldHt32ide({ OUT_FILE_CRC_BIN: '..\\..\\..\\Tools\\AP_CRC.bin' });
  const result = syncModeBlockKeys(old, makeBundle(), 'ht32ide');
  assertVal(getVscBlock(result), 'OUT_FILE_CRC_BIN', '..\\..\\..\\Tools\\AP_CRC.bin',
    'ht32ide OUT_FILE_CRC_BIN with equal depths should not change');
});

run('ht32ide→vsc: TOOL_PATH depth conversion (3 dots → 1 dot)', () => {
  // ht32ide CWD depth=3, vsc CWD depth=1 → 3-3+1=1
  const old = makeOldHt32ide(); // TOOL_PATH = ..\..\..\Tools
  const result = syncModeBlockKeys(old, makeBundle(), 'ht32ide');
  assertVal(getVscBlock(result), 'TOOL_PATH', '..\\Tools',
    'ht32ide TOOL_PATH 3 dots should become 1 dot');
});

run('ht32ide→vsc: TOOL_PATH custom depth preserved proportionally', () => {
  // User has custom path going 5 levels up → 5-3+1=3 dots in vsc
  const old = makeOldHt32ide({ TOOL_PATH: '..\\..\\..\\..\\..\\SomeTools' });
  const result = syncModeBlockKeys(old, makeBundle(), 'ht32ide');
  assertVal(getVscBlock(result), 'TOOL_PATH', '..\\..\\..\\SomeTools',
    'custom ht32ide TOOL_PATH should be depth-converted proportionally');
});

run('ht32ide→vsc: VSC_FROM_HT32IDE overrides IN_OBJ_PATH → build', () => {
  const old = makeOldHt32ide(); // IN_OBJ_PATH = HT32
  const result = syncModeBlockKeys(old, makeBundle(), 'ht32ide');
  assertVal(getVscBlock(result), 'IN_OBJ_PATH', 'build',
    'IN_OBJ_PATH should be overridden to build');
});

run('ht32ide→vsc: OUT_FILE_CRC_HEX custom filename → carry as-is', () => {
  const old = makeOldHt32ide({ OUT_FILE_CRC_HEX: 'CUSTOM_CRC.hex' });
  const result = syncModeBlockKeys(old, makeBundle(), 'ht32ide');
  assertVal(getVscBlock(result), 'OUT_FILE_CRC_HEX', 'CUSTOM_CRC.hex',
    'custom OUT_FILE_CRC_HEX should be carried');
});

run('ht32ide→vsc: IN_PROJECT_PATH kept at bundle default (_AP)', () => {
  const old = makeOldHt32ide({ IN_PROJECT_PATH: '_IAP' }); // non-standard
  const result = syncModeBlockKeys(old, makeBundle(), 'ht32ide');
  assertVal(getVscBlock(result), 'IN_PROJECT_PATH', '_AP',
    'IN_PROJECT_PATH should stay at bundle vsc default');
});

// ── no origin: vsc block left at bundle defaults ───────────────────────────────

run('no projectOrigin: vsc block unchanged when old bat has no vsc block', () => {
  const old = makeOldKeil();
  const bundle = makeBundle();
  const result = syncModeBlockKeys(old, bundle); // no projectOrigin
  assertVal(getVscBlock(result), 'OUT_FILE_CRC_BIN', 'AP_CRC.bin',
    'without projectOrigin, bundle vsc defaults should be kept');
  assertVal(getVscBlock(result), 'IN_OBJ_PATH', 'build',
    'without projectOrigin, bundle vsc IN_OBJ_PATH should be kept');
});

// ── per-mode sync (keil old → keil new) ───────────────────────────────────────

run('per-mode: keil custom OUT_FILE_CRC_BIN carried to new keil block', () => {
  const old = makeOldKeil({ OUT_FILE_CRC_BIN: '..\\..\\..\\..\\..\\Tools\\AP_CRC.bin' });
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  // Check the keil block (not vsc block)
  const m = /IF %VAR_MODE% EQU keil[^\n]*\n([\s\S]*?)\n\)/i.exec(result);
  const keilBlock = m ? m[1] : '';
  assertVal(keilBlock, 'OUT_FILE_CRC_BIN', '..\\..\\..\\..\\..\\Tools\\AP_CRC.bin',
    'keil block should carry user custom OUT_FILE_CRC_BIN');
});

run('per-mode: key in old keil but not in new keil → discarded', () => {
  // IN_FULL_HEX only in old bat
  const old = 'IF %VAR_MODE% EQU keil (\nSET IN_OBJ_PATH=AP\\Obj\nSET IN_FULL_HEX=SomeOldKey\n)';
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  assertNotContains(result, 'IN_FULL_HEX', 'old-only key should not appear in result');
});

run('per-mode: key in new keil but not in old → keep bundle default', () => {
  // Old bat has only minimal keil block (no LOAD_IAP_FILE)
  const old = 'IF %VAR_MODE% EQU keil (\nSET IN_OBJ_PATH=AP\\Obj\n)';
  const result = syncModeBlockKeys(old, makeBundle(), 'uv');
  const m = /IF %VAR_MODE% EQU keil[^\n]*\n([\s\S]*?)\n\)/i.exec(result);
  const keilBlock = m ? m[1] : '';
  assertVal(keilBlock, 'LOAD_IAP_FILE', 'IAP.axf',
    'new-only key should keep bundle default value');
});

// ── patchVscInFullPath ────────────────────────────────────────────────────────

run('patchVscInFullPath: replaces quoted vsc IN_FULL_PATH', () => {
  const content = [
    'IF %VAR_MODE% EQU keil (',
    'SET IN_FULL_PATH=.\\HT32\\%ICNAME%\\%IN_OBJ_PATH%',
    ')',
    'IF %VAR_MODE% EQU ht32ide (',
    'SET IN_FULL_PATH=.',
    ')',
    'IF %VAR_MODE% EQU vsc (',
    'SET "IN_FULL_PATH=Project_%ICNAME%%IN_PROJECT_PATH%\\%IN_OBJ_PATH%"',
    ')',
  ].join('\n');
  const result = patchVscInFullPath(content, 'Project_52352_AP\\build');
  assertVal(result, '"IN_FULL_PATH', 'Project_52352_AP\\build"', 'vsc IN_FULL_PATH should be literal');
  // keil/ht32ide unquoted assignments must be unchanged
  assertContains(result, 'SET IN_FULL_PATH=.\\HT32\\%ICNAME%\\%IN_OBJ_PATH%', 'keil should be unchanged');
  assertContains(result, 'SET IN_FULL_PATH=.', 'ht32ide should be unchanged');
});

run('patchVscInFullPath: forward-slash buildRelPath converted to backslash', () => {
  const content = 'IF %VAR_MODE% EQU vsc (\nSET "IN_FULL_PATH=Project_%ICNAME%%IN_PROJECT_PATH%\\%IN_OBJ_PATH%"\n)';
  const result = patchVscInFullPath(content, 'Project_52352_AP/build');
  assertContains(result, 'SET "IN_FULL_PATH=Project_52352_AP\\build"', 'forward slash should become backslash');
});

run('patchVscInFullPath: CRLF file preserved', () => {
  const content = 'IF %VAR_MODE% EQU vsc (\r\nSET "IN_FULL_PATH=Project_%ICNAME%%IN_PROJECT_PATH%\\%IN_OBJ_PATH%"\r\n)';
  const result = patchVscInFullPath(content, 'Project_52352_AP\\build');
  assert(result.includes('\r\n'), 'CRLF should be preserved');
  assertContains(result, 'SET "IN_FULL_PATH=Project_52352_AP\\build"', 'value should be patched');
});

run('patchVscInFullPath: no match → unchanged', () => {
  const content = 'IF %VAR_MODE% EQU keil (\nSET IN_FULL_PATH=.\\HT32\\%ICNAME%\\build\n)';
  const result = patchVscInFullPath(content, 'Project_52352_AP\\build');
  assert(result === content, 'content without quoted vsc IN_FULL_PATH should be unchanged');
});

// ── patchVscFindPrePost ───────────────────────────────────────────────────────

// two-part form: srec_make_combo.bat (no FIND_EXT)
const FIND_LINE_2 = 'IF %VAR_MODE% EQU vsc     SET "FIND_PRE=Project_"       & SET "FIND_POST=%IN_PROJECT_PATH%\\%IN_OBJ_PATH%"';
// three-part form: afterbuild_ap.bat / afterbuild_iap.bat (has FIND_EXT)
const FIND_LINE_3 = 'IF %VAR_MODE% EQU vsc     SET "FIND_PRE=Project_"       & SET "FIND_POST=%IN_PROJECT_PATH%\\%IN_OBJ_PATH%"   & SET "FIND_EXT=.elf"';

run('patchVscFindPrePost: conventional Project_52352_AP naming (two-part)', () => {
  const result = patchVscFindPrePost(FIND_LINE_2, 'Project_52352_AP', 'HT32F52352');
  assertContains(result, 'SET "FIND_PRE=Project_"', 'FIND_PRE should be Project_');
  assertContains(result, 'SET "FIND_POST=_AP\\build"', 'FIND_POST should be _AP\\build');
});

run('patchVscFindPrePost: three-part form preserves FIND_EXT', () => {
  const result = patchVscFindPrePost(FIND_LINE_3, 'Project_52352_AP', 'HT32F52352');
  assertContains(result, 'SET "FIND_PRE=Project_"', 'FIND_PRE should be Project_');
  assertContains(result, 'SET "FIND_POST=_AP\\build"', 'FIND_POST should be _AP\\build');
  assertContains(result, '& SET "FIND_EXT=.elf"', 'FIND_EXT should be preserved');
});

run('patchVscFindPrePost: non-conventional dir with IC name embedded', () => {
  const result = patchVscFindPrePost(FIND_LINE_3, 'My52352Board', 'HT32F52352');
  assertContains(result, 'SET "FIND_PRE=My"', 'FIND_PRE should be My');
  assertContains(result, 'SET "FIND_POST=Board\\build"', 'FIND_POST should be Board\\build');
  assertContains(result, '& SET "FIND_EXT=.elf"', 'FIND_EXT should be preserved');
});

run('patchVscFindPrePost: IC name not in dir → unchanged', () => {
  const result = patchVscFindPrePost(FIND_LINE_3, 'MyProject', 'HT32F52352');
  assert(result === FIND_LINE_3, 'content without embedded IC name should be unchanged');
});

run('patchVscFindPrePost: $ in dir name does not corrupt replacement', () => {
  const result = patchVscFindPrePost(FIND_LINE_3, 'Project_$1_52352_AP', 'HT32F52352');
  assertContains(result, 'SET "FIND_PRE=Project_$1_"', 'dollar sign in FIND_PRE should be literal');
  assertContains(result, 'SET "FIND_POST=_AP\\build"', 'FIND_POST should be correct');
});

run('patchVscFindPrePost: CRLF preserved', () => {
  const content = FIND_LINE_3.replace(/\n/g, '\r\n') + '\r\n';
  const result = patchVscFindPrePost(content, 'Project_52352_AP', 'HT32F52352');
  assert(result.includes('\r\n'), 'CRLF should be preserved');
});

// ── Summary ───────────────────────────────────────────────────────────────────

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
