'use strict';
// Test: *_keil.lib → *_gnu.a auto-substitution in uv2make (extractProjectInfo)

// vscode mock — must be installed before requiring any extension code
const vscodeMock = {
  window: {
    createOutputChannel: () => ({ appendLine: () => {}, show: () => {} }),
    showWarningMessage:     () => Promise.resolve(),
    showInformationMessage: () => Promise.resolve(),
  },
  workspace: { getConfiguration: () => ({ get: (k, d) => d, inspect: () => undefined }) },
  ProgressLocation: { Notification: 15 },
  l10n: { t: (s) => s },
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
const { uv2make } = require(path.join(EXT_ROOT, 'out/tools/uv2make.js'));

let passed = 0, failed = 0;

async function run(label, fn) {
  try {
    await fn();
    console.log(`OK:   ${label}`);
    passed++;
  } catch (e) {
    console.log(`FAIL: ${label}\n      ${e.message}`);
    failed++;
  }
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Build a minimal library uvprojx XML with one group containing the given files. */
function makeLibraryUvprojx(files) {
  const fileXml = files.map(f => `
            <File>
              <FileName>${f.name}</FileName>
              <FileType>4</FileType>
              <FilePath>${f.relPath.replace(/\\/g, '/')}</FilePath>
            </File>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<Project>
  <SchemaVersion>2.1</SchemaVersion>
  <Targets>
    <Target>
      <TargetName>TestLib</TargetName>
      <ToolsetNumber>0x4</ToolsetNumber>
      <TargetOption>
        <TargetCommonOption>
          <Device>HT32F52352</Device>
          <Vendor>Holtek</Vendor>
          <Cpu>IRAM(0x20000000,0x8000)</Cpu>
          <OutputName>TestLib</OutputName>
          <CreateExecutable>0</CreateExecutable>
          <CreateLib>1</CreateLib>
        </TargetCommonOption>
        <TargetArmAds>
          <Cads><uC99>1</uC99></Cads>
          <LDads><ScatterFile></ScatterFile></LDads>
        </TargetArmAds>
      </TargetOption>
      <Groups>
        <Group>
          <GroupName>Libs</GroupName>
          <Files>${fileXml}
          </Files>
        </Group>
      </Groups>
    </Target>
  </Targets>
</Project>`;
}

/** Create a temp dir, write files, call uv2make, clean up. */
async function withProject(files, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht32-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'libs'), { recursive: true });
    for (const f of files) {
      fs.writeFileSync(path.join(tmpDir, f.relPath), '');
    }
    const uvprojx = path.join(tmpDir, 'TestLib.uvprojx');
    fs.writeFileSync(uvprojx, makeLibraryUvprojx(files));
    const outDir  = path.join(tmpDir, 'build-gen', 'Project_test');
    const result  = await uv2make({ uvprojx, outDir, workspaceRoot: tmpDir, extPath: EXT_ROOT });
    await fn(result, outDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function readSourcesList(outDir) {
  return fs.readFileSync(path.join(outDir, 'sources.list'), 'utf8');
}

// ── Tests ─────────────────────────────────────────────────────────────────────

(async () => {
  // 1. Happy path: foo_keil.lib with matching foo_gnu.a → substituted
  await run('foo_keil.lib + foo_gnu.a present → substituted, not in prebuiltWarnings', async () => {
    await withProject(
      [
        { name: 'foo_keil.lib', relPath: 'libs/foo_keil.lib' },
        { name: 'foo_gnu.a',    relPath: 'libs/foo_gnu.a' },
      ],
      (result, outDir) => {
        const warnBases = (result.prebuiltWarnings ?? []).map(w => path.basename(w));
        assert(!warnBases.includes('foo_keil.lib'),
          `foo_keil.lib should not be in prebuiltWarnings; got: ${JSON.stringify(warnBases)}`);
        const srcList = readSourcesList(outDir);
        assert(srcList.includes('foo_gnu.a'), `sources.list should contain foo_gnu.a`);
        assert(!srcList.includes('foo_keil.lib'), `sources.list should not contain foo_keil.lib`);
      }
    );
  });

  // 2. No matching gnu.a → falls through to prebuiltWarnings
  await run('bar_keil.lib with no bar_gnu.a → skipped, appears in prebuiltWarnings', async () => {
    await withProject(
      [
        { name: 'bar_keil.lib', relPath: 'libs/bar_keil.lib' },
      ],
      (result) => {
        const warnBases = (result.prebuiltWarnings ?? []).map(w => path.basename(w));
        assert(warnBases.includes('bar_keil.lib'),
          `bar_keil.lib should appear in prebuiltWarnings (no gnu.a found); got: ${JSON.stringify(warnBases)}`);
      }
    );
  });

  // 3. Hyphen-separator: foo-keil.lib → targets foo_gnu.a (underscore convention)
  await run('foo-keil.lib (hyphen) + foo_gnu.a → substituted via underscore convention', async () => {
    await withProject(
      [
        { name: 'foo-keil.lib', relPath: 'libs/foo-keil.lib' },
        { name: 'foo_gnu.a',    relPath: 'libs/foo_gnu.a' },
      ],
      (result, outDir) => {
        const warnBases = (result.prebuiltWarnings ?? []).map(w => path.basename(w));
        assert(!warnBases.includes('foo-keil.lib'),
          `foo-keil.lib should be substituted; got in prebuiltWarnings: ${JSON.stringify(warnBases)}`);
        const srcList = readSourcesList(outDir);
        assert(srcList.includes('foo_gnu.a'), `sources.list should contain foo_gnu.a`);
      }
    );
  });

  // 4. Multiple keil.libs in same directory — only the matching one is substituted
  await run('two _keil.libs in same dir, one with matching gnu.a and one without', async () => {
    await withProject(
      [
        { name: 'match_keil.lib',   relPath: 'libs/match_keil.lib' },
        { name: 'match_gnu.a',      relPath: 'libs/match_gnu.a' },
        { name: 'nomatch_keil.lib', relPath: 'libs/nomatch_keil.lib' },
      ],
      (result, outDir) => {
        const warns = result.prebuiltWarnings ?? [];
        const warnBases = warns.map(w => path.basename(w));
        assert(!warnBases.includes('match_keil.lib'),
          `match_keil.lib should be substituted`);
        assert(warnBases.includes('nomatch_keil.lib'),
          `nomatch_keil.lib should appear in prebuiltWarnings`);
        const srcList = readSourcesList(outDir);
        assert(srcList.includes('match_gnu.a'),      `sources.list should contain match_gnu.a`);
        assert(!srcList.includes('match_keil.lib'),  `sources.list should not contain match_keil.lib`);
      }
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
