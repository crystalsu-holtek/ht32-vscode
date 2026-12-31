import * as fs   from 'fs';
import * as path from 'path';

// ─────────────────────────────────────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────────────────────────────────────


// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function readBatRevision(content: string): number {
  const m = /\$Rev::\s*(\d+)/.exec(content);
  return m ? parseInt(m[1], 10) : 0;
}

const ADD_CODE_MARKER = 'REM ADD_YOUR_CODE_HERE';

/** Keys that may carry user-configured values across a bat update. */
const USER_SYNC_KEYS = [
  'APSEQ', 'APSAVE_ENDADDR', 'BIN_OFFSET', 'CMP_RESULT',
  'SHOW_CRC_CHECK_MSG', 'HEX_ENCODE', 'AP_ENCRYPT',
  'AP_TPMAKER', 'AP_SINGLE_BIN', 'CRC32',
  'VID_AP', 'PID_AP', 'BIN_FILE',
];

const BAT_MODES = ['keil', 'keilgnu', 'ht32ide', 'iar', 'em4', 'vsc'];

/**
 * Fixed-value overrides for format-different keys when deriving the vsc IF block.
 * These cover keys whose VALUE FORMAT differs between the toolchain and vsc
 * (e.g. .axf → .elf, old keil obj path → build/).
 */
const VSC_FROM_KEIL: Record<string, string> = {
  IN_OBJ_PATH:    'build',
  IN_FILE_AXFELF: '%VAR_OUTPUT_NAME%.elf',
  IN_FILE_BIN:    'AP.bin',
};
const VSC_FROM_HT32IDE: Record<string, string> = {
  IN_OBJ_PATH: 'build',
};

/**
 * Keys explicitly carried from the source-mode block into the derived vsc block.
 * All other keys keep their bundle vsc defaults (no implicit applyModeBlockBody copy).
 *
 * fpRelative: the value is used as "%IN_FULL_PATH%\<VALUE>" inside the bat, so its
 * ".." prefix must be re-anchored to the vsc IN_FULL_PATH effective depth, not CWD depth.
 * Old-format paths (containing "\" but not starting "..") are reduced to the filename only.
 * Simple filenames (no path separator) are carried as-is.
 *
 * Add entries here whenever a new user-customisable per-mode key is introduced.
 */
const VSC_CARRY_KEYS: Record<string, { fpRelative?: boolean }> = {
  TOOL_PATH:        {},                // CWD-relative; depth converts automatically (ht32ide 3→1)
  OUT_FILE_CRC_BIN: { fpRelative: true },
  OUT_FILE_CRC_HEX: { fpRelative: true },
};

/**
 * Adjust the leading ".." count in a relative path when the working directory moves
 * from srcDepth to dstDepth levels below a common anchor.
 * Paths that do not start with ".." are returned unchanged.
 */
function convertDepthPath(val: string, srcDepth: number, dstDepth: number): string {
  if (!val.startsWith('..')) return val;
  const sep = val.includes('/') ? '/' : '\\';
  const parts = val.split(/[/\\]/);
  let n = 0;
  while (n < parts.length && parts[n] === '..') n++;
  const rest = parts.slice(n);
  const newN = n - srcDepth + dstDepth;
  if (newN < 0) return val;
  return [...Array(newN).fill('..'), ...rest].join(sep);
}

/** Count non-empty path components, e.g. "AP\\Obj" → 2, "build" → 1. */
function countPathComponents(p: string): number {
  return p ? p.split(/[/\\]/).filter(Boolean).length : 0;
}

/** Extract the body of the first "IF %VAR_MODE% EQU <mode> (\n...\n)" block. */
function extractFirstModeBlockBody(content: string, mode: string): string | undefined {
  const re = new RegExp(`IF %VAR_MODE% EQU ${mode}[ \\t(][^\\n]*\\n([\\s\\S]*?)\\n\\)`, 'i');
  const m = re.exec(content);
  return m ? m[1] : undefined;
}

/** Copy all SET keys from srcBody into destBody (keys absent in dest are discarded). */
function applyModeBlockBody(srcBody: string, destBody: string): string {
  let result = destBody;
  const scanRe = /^[ \t]*SET[ \t]+(\w+)[ \t]*=/gim;
  let sm: RegExpExecArray | null;
  while ((sm = scanRe.exec(srcBody)) !== null) {
    const key = sm[1];
    if (!new RegExp(`^[ \\t]*SET[ \\t]+${key}[ \\t]*=`, 'im').test(result)) continue;
    const srcMatch = new RegExp(`^([ \\t]*SET[ \\t]+${key}[ \\t]*=)(.*)$`, 'im').exec(srcBody);
    if (!srcMatch) continue;
    result = result.replace(
      new RegExp(`^([ \\t]*SET[ \\t]+${key}[ \\t]*=)(.*)$`, 'im'),
      (_m: string, prefix: string) => `${prefix}${srcMatch[2]}`,
    );
  }
  return result;
}

/**
 * Copy SET values inside per-mode IF blocks from oldContent into newContent.
 * For each mode: scan every SET key in the old block; if the key also exists in
 * the new block, replace its value; if not, discard it.
 * Only syncs the first occurrence of each mode block (the Settings section).
 *
 * When projectOrigin is provided and old bat has no vsc block, the vsc block is
 * derived from the keil block (uv origin) or ht32ide block (ht32ide origin).
 * Only keys listed in VSC_CARRY_KEYS are carried; all others keep bundle vsc defaults.
 * VSC_FROM_KEIL / VSC_FROM_HT32IDE overrides are applied for format-different keys.
 */
export function syncModeBlockKeys(oldContent: string, newContent: string, projectOrigin?: 'uv' | 'ht32ide'): string {
  const hasCRLF = newContent.includes('\r\n');
  const oldNorm = oldContent.replace(/\r\n/g, '\n');
  let result = newContent.replace(/\r\n/g, '\n');

  for (const mode of BAT_MODES) {
    const oldBody = extractFirstModeBlockBody(oldNorm, mode);

    if (!oldBody) {
      // vsc block missing from old bat — derive from origin if known
      if (mode === 'vsc' && projectOrigin) {
        const srcMode     = projectOrigin === 'uv' ? 'keil' : 'ht32ide';
        // CWD depth from wsParent: keil/vsc are siblings (depth 1); ht32ide runs from
        // HT32-IDE/Project_xxx/HT32/ (depth 3).
        const srcCwdDepth = projectOrigin === 'uv' ? 1 : 3;
        const vscCwdDepth = 1;
        const overrides   = projectOrigin === 'uv' ? VSC_FROM_KEIL : VSC_FROM_HT32IDE;
        const srcBody     = extractFirstModeBlockBody(oldNorm, srcMode);

        result = result.replace(
          new RegExp(`(IF %VAR_MODE% EQU vsc[ \\t(][^\\n]*\\n)([\\s\\S]*?)(\\n\\))`, 'i'),
          (_match, header, body, footer) => {
            let newBody = body; // start with bundle vsc defaults

            if (srcBody) {
              // Carry only the keys listed in VSC_CARRY_KEYS.
              // All other keys keep their bundle vsc defaults.
              for (const [key, { fpRelative }] of Object.entries(VSC_CARRY_KEYS)) {
                const srcValM = new RegExp(`^[ \\t]*SET[ \\t]+${key}[ \\t]*=(.*)$`, 'im').exec(srcBody);
                if (!srcValM) continue;
                if (!new RegExp(`^[ \\t]*SET[ \\t]+${key}[ \\t]*=`, 'im').test(newBody)) continue;

                const rawVal = srcValM[1].trim();
                let dstVal: string;

                if (rawVal.startsWith('..')) {
                  if (fpRelative) {
                    // Value is used as %IN_FULL_PATH%\<VALUE>; adjust ".." count relative
                    // to the effective depth of IN_FULL_PATH from wsParent.
                    //   keil:    IN_FULL_PATH = .\HT32\<IC>\<IN_OBJ_PATH>
                    //            effective = cwdDepth(1) + 2 (HT32+IC) + objDepth
                    //   ht32ide: IN_FULL_PATH = .
                    //            effective = cwdDepth(3) + 0
                    //   vsc:     IN_FULL_PATH = Project_<IC>_AP\<IN_OBJ_PATH>
                    //            effective = cwdDepth(1) + 1 (Project_) + objDepth
                    const srcObjPath = /^[ \t]*SET[ \t]+IN_OBJ_PATH[ \t]*=(.+)$/im.exec(srcBody)?.[1]?.trim() ?? '';
                    const vscObjPath = /^[ \t]*SET[ \t]+IN_OBJ_PATH[ \t]*=(.+)$/im.exec(body)?.[1]?.trim() ?? 'build';
                    const srcFpDepth = srcMode === 'keil'
                      ? srcCwdDepth + 2 + countPathComponents(srcObjPath)
                      : srcCwdDepth; // ht32ide: IN_FULL_PATH=. → no extra depth
                    const vscFpDepth = vscCwdDepth + 1 + countPathComponents(vscObjPath);
                    dstVal = convertDepthPath(rawVal, srcFpDepth, vscFpDepth);
                  } else {
                    dstVal = convertDepthPath(rawVal, srcCwdDepth, vscCwdDepth);
                  }
                } else if (rawVal.includes('\\') || rawVal.includes('/')) {
                  // Old-format path (e.g. %VAR%.axf.bin\AP_CRC.bin): keep only filename.
                  const parts = rawVal.split(/[/\\]/);
                  dstVal = parts[parts.length - 1];
                } else {
                  dstVal = rawVal; // simple filename: carry as-is
                }

                newBody = newBody.replace(
                  new RegExp(`^([ \\t]*SET[ \\t]+${key}[ \\t]*=).*$`, 'im'),
                  (_m: string, prefix: string) => `${prefix}${dstVal}`,
                );
              }
            }

            // Apply fixed-value overrides for format-different keys.
            for (const [key, val] of Object.entries(overrides)) {
              newBody = newBody.replace(
                new RegExp(`^([ \\t]*SET[ \\t]+${key}[ \\t]*=).*$`, 'im'),
                (_m: string, prefix: string) => `${prefix}${val}`,
              );
            }

            return header + newBody + footer;
          },
        );
      }
      continue;
    }

    // Replace only the FIRST IF block for this mode in the new content
    result = result.replace(
      new RegExp(`(IF %VAR_MODE% EQU ${mode}[ \\t(][^\\n]*\\n)([\\s\\S]*?)(\\n\\))`, 'i'),
      (_match, header, body, footer) => header + applyModeBlockBody(oldBody, body) + footer,
    );
  }

  return hasCRLF ? result.replace(/\n/g, '\r\n') : result;
}

/**
 * Copy user-configured SET KEY=VALUE lines from oldContent into newContent.
 * Only keys present in both files are touched; missing keys are skipped.
 * Also syncs SET values inside per-mode IF blocks.
 */
function syncBatUserKeys(oldContent: string, newContent: string, projectOrigin?: 'uv' | 'ht32ide'): string {
  let result = newContent;
  for (const key of USER_SYNC_KEYS) {
    const oldMatch = new RegExp(`^([ \\t]*SET[ \\t]+${key}[ \\t]*=)(.*)$`, 'im').exec(oldContent);
    if (!oldMatch) continue;
    result = result.replace(
      new RegExp(`^([ \\t]*SET[ \\t]+${key}[ \\t]*=)(.*)$`, 'im'),
      (_match, prefix) => `${prefix}${oldMatch[2]}`
    );
  }
  result = syncModeBlockKeys(oldContent, result, projectOrigin);
  return result;
}

/**
 * If the old bat has custom code after REM ADD_YOUR_CODE_HERE and the new
 * bat's section is empty, carry the old block into the new bat unchanged.
 * A REM notice is prepended to alert the user to verify paths.
 */
function migrateAddYourCodeBlock(oldContent: string, newContent: string): string {
  const oldIdx = oldContent.indexOf(ADD_CODE_MARKER);
  const newIdx = newContent.indexOf(ADD_CODE_MARKER);
  if (oldIdx === -1 || newIdx === -1) return newContent;

  const afterOld = oldContent.slice(oldIdx + ADD_CODE_MARKER.length);
  const afterNew = newContent.slice(newIdx + ADD_CODE_MARKER.length);

  if (!afterOld.trim()) return newContent;  // nothing to migrate
  if (afterNew.trim())  return newContent;  // new bat already has content

  const eol    = newContent.includes('\r\n') ? '\r\n' : '\n';
  const prefix = newContent.slice(0, newIdx + ADD_CODE_MARKER.length);
  return (
    prefix + eol +
    'REM [Migrated from previous version - please verify paths]' + eol +
    afterOld.trim() + eol
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Legacy srec_make.bat patcher
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Patch a legacy srec_make.bat (v01–v16) so it works under a VS Code workspace.
 *
 * The bat was written for Keil/HT32-IDE projects with a .\HT32\<IC>\ directory
 * structure.  VS Code builds output to <subproj>/build/ instead.  This function
 * rewrites all relevant path and filename variables in-place and returns the
 * new content, leaving every other line untouched (including user-configured
 * settings such as APSEQ, CMP_RESULT, etc.).
 *
 * See docs/arch/postbuild.md § "Legacy srec_make.bat migration / Case 1" for
 * the full rule set.
 *
 * @param content     Raw content of srec_make.bat read from disk.
 * @param targetName  Build output base-name, e.g. "0902_21125231_F52352_AP".
 */
export function patchSrecMakeBat(content: string, targetName: string, deviceName?: string, wsRoot?: string): string {
  // Normalise to LF so all line-anchored regexes use simple \n boundaries;
  // restore CRLF at the end if the original file used it.
  const hasCRLF = content.includes('\r\n');
  let s = hasCRLF ? content.replace(/\r\n/g, '\n') : content;

  // Scan Project_* dirs from wsRoot each call so the mapping is always fresh.
  // Map a bat subdir name (e.g. 'AP') to the VSCode project dir (e.g. 'Project_52352_AP').
  let vscDirs: string[] | undefined;
  if (wsRoot) {
    try {
      vscDirs = fs.readdirSync(wsRoot, { withFileTypes: true })
        .filter(e => e.isDirectory() && /^Project_/i.test(e.name)
          && fs.existsSync(path.join(wsRoot, e.name, 'project.meta.json')))
        .map(e => e.name);
    } catch { /* skip */ }
  }
  const mapDir = (dir: string): string =>
    vscDirs?.find(d => d === dir || d.endsWith('_' + dir)) ?? dir;

  // ── Group 2: xcopy / DEL cleanup ─────────────────────────────────────────
  // Remove the entire IF EXIST / xcopy / :SKIP_COPYn block (1 or 2 xcopy lines).
  // %TABLE% (Table.ini) is excluded: hex_encode reads it from CWD, so the original
  // IF EXIST / xcopy / :SKIP_COPY block must be preserved to copy it there.
  // Run before Group 1 so the variable name %SREC_INFO% etc. are still intact.
  s = s.replace(
    /[ \t]*IF EXIST (?!%TABLE%)\S+[^\n]* GOTO SKIP_COPY\d+\n(?:[ \t]*xcopy\b[^\n]*\n)+:SKIP_COPY\d+\n?/gi,
    '',
  );
  // Remove bare xcopy lines (no IF EXIST wrapper, e.g. ENCODE_ERROR1 retry block).
  // Tools are referenced by %~dp0 path after Group 1 — xcopy from ..\Tools\ is no longer needed.
  // %TABLE% is excluded: its bare xcopy in ENCODE_ERROR1 must stay to copy Table.ini to CWD.
  s = s.replace(/^[ \t]*xcopy\b[^\n]+"\.\.\\Tools\\(?!%TABLE%)[^\n]*\n/gim, '');
  // Remove DEL lines for exe tool copies (srec, hex_encode); keep DEL for Table.ini.
  s = s.replace(/^[ \t]*DEL[ \t]+\/Q[ \t]+\.\\(?:srec_\w+\.exe|hex_encode\.exe)[^\n]*\n/gim, '');
  // Rev 3253 uses variable form:  DEL /Q %SREC_INFO%  (Group 1 patches value → would delete bundled exe)
  s = s.replace(/^[ \t]*DEL[ \t]+\/Q[ \t]+%SREC_(?:INFO|CAT|CMP)%[^\n]*\n/gim, '');
  // DEL /Q %EN_CMD%  (would delete the bundled HTEncrypt32.exe after Group 1 patches it)
  s = s.replace(/^[ \t]*DEL[ \t]+\/Q[ \t]+%EN_CMD%[^\n]*\n/gim, '');
  // Rev 3253: version.txt copy block — Keil-specific, remove entirely.
  s = s.replace(
    /[ \t]*IF EXIST "[^"]*version\.txt"[ \t]+GOTO SKIP_COPYVer\n[ \t]*COPY[^\n]*version\.txt"\n:SKIP_COPYVer\n?/gi,
    '',
  );

  // ── Group 1: srec tool paths → %~dp0 (same dir as bat) ──────────────────
  s = s.replace(/^([ \t]*SET[ \t]+SREC_INFO[ \t]*=)srec_info\.exe[ \t]*$/im,  '$1%~dp0srec_info.exe');
  s = s.replace(/^([ \t]*SET[ \t]+SREC_CAT[ \t]*=)srec_cat\.exe[ \t]*$/im,   '$1%~dp0srec_cat.exe');
  s = s.replace(/^([ \t]*SET[ \t]+SREC_CMP[ \t]*=)srec_cmp\.exe[ \t]*$/im,   '$1%~dp0srec_cmp.exe');
  s = s.replace(/^([ \t]*SET[ \t]+EN_CMD[ \t]*=)HTEncrypt32\.exe[ \t]*$/im,   '$1%~dp0HTEncrypt32.exe');
  // hex_encode.exe and Table.ini live alongside the bat in Tools\ — use %~dp0.
  s = s.replace(/^([ \t]*SET[ \t]+HEX_ENCODE[ \t]*=)hex_encode\.exe[ \t]*$/im,
    '$1%~dp0hex_encode.exe');
  // Replace direct hex_encode command calls with the variable (any flag form).
  // Table.ini is copied to CWD by the preserved xcopy block above — no extra COPY needed.
  s = s.replace(/^([ \t]*)hex_encode\b/gim, '$1%HEX_ENCODE%');

  // ── Group 3: fromelf → REM ────────────────────────────────────────────────
  // VSCode uses objcopy to produce .bin; fromelf is Keil-only.
  // Negative lookahead prevents double-REM if the bat is re-patched.
  s = s.replace(/^([ \t]*)(?!REM\b)([^\n]*\bfromelf\b[^\n]*)/gim, '$1REM $2');

  // ── Group 4: Format-A CRC section (v01–v12, FPATH variables) ─────────────
  // FPATH / FPATH2: any .\HT32\ prefix → <subproject>\build\
  // Handles all variants:
  //   .\HT32\%1\AP\Obj\          (v05–v12, IC via positional param %1)
  //   .\HT32\%1\AP\%2\           (v11,     Obj dir via positional param %2)
  //   .\HT32\%1\AP\Obj\IAP_AP.axf.bin\  (FPATH2 standard)
  //   .\HT32\AP\                 (older variant — no IC in path)
  //   .\HT32\AP\AP.axf.bin\      (older variant FPATH2)
  // Pattern: skip optional IC-variable dir (%N\ or %VARNAME%\), capture subproject, drop rest.
  // NOTE: Group 5 IN_FILE_PATH uses the same core pattern — keep them in sync.
  s = s.replace(
    /^([ \t]*SET[ \t]+FPATH2?[ \t]*=)\.\\HT32\\(?:%\w+%\\|%\d\\)?([^\\]+)\\[^\n]*/gim,
    (_m, p, dir) => `${p}${mapDir(dir)}\\build\\`,
  );
  // FPATHCRC: .\HT32\...\xxx.hex → <subproject>\build\xxx.hex  (v11: AP\build\IAP_AP_CRC.hex)
  s = s.replace(
    /^([ \t]*SET[ \t]+FPATHCRC[ \t]*=)\.\\HT32\\(?:%\w+%\\|%\d\\)?([^\\]+)\\(?:[^\\\n]+\\)*([^\\\n]+\.hex)[ \t]*$/gim,
    (_m, p, dir, filename) => `${p}${mapDir(dir)}\\build\\${filename}`,
  );
  // FPATHIAP: .\HT32\...\xxx.axf [INCREMENTAL] → <subproject>\build\xxx.elf [INCREMENTAL]
  // (Keil JLink ini — harmless in VSCode, but patch so path is at least consistent)
  s = s.replace(
    /^([ \t]*SET[ \t]+FPATHIAP[ \t]*=)\.\\HT32\\(?:%\w+%\\|%\d\\)?([^\\]+)\\(?:[^\\\n]+\\)*([^\\\n]+)\.axf([ \t]+[^\n]*?)?[ \t]*$/gim,
    (_m, p, dir, filename, suffix) => `${p}${mapDir(dir)}\\build\\${filename}.elf${suffix ?? ''}`,
  );
  // IN_FILE: any *.hex name → TARGET.hex  (IAP_AP.hex, AP.hex, HT32.hex, …)
  s = s.replace(/^([ \t]*SET[ \t]+IN_FILE[ \t]*=)\S+\.hex[ \t]*$/im,  `$1${targetName}.hex`);
  s = s.replace(/^([ \t]*SET[ \t]+IN_FILE_AP[ \t]*=)(?:AP|\S+\.axf\.bin)[ \t]*$/im, `$1${targetName}.bin`);

  // ── Group 5: Format-A encrypt section (v05–v12) ───────────────────────────
  // ICNAME: replace positional-param placeholder with device name so intermediate
  // encrypted files get a clean name (e.g. AP_52352_Plaintext.bin).
  // Use /g because some bats set ICNAME=%1 twice (5-char then 4-char fallback detection).
  if (deviceName) {
    s = s.replace(/^([ \t]*SET[ \t]+ICNAME[ \t]*=)%1[ \t]*$/gim, `$1${deviceName}`);
  }
  // IN_FILE_PATH: same .\HT32\ generalisation (no trailing \); may appear twice
  //   .\HT32\%ICNAME%\AP\Obj\IAP_AP.axf.bin  (standard)
  //   .\HT32\AP\AP.axf.bin                   (older variant)
  // NOTE: Group 4 FPATH uses the same core pattern — keep them in sync.
  s = s.replace(
    /^([ \t]*SET[ \t]+IN_FILE_PATH[ \t]*=)\.\\HT32\\(?:%\w+%\\|%\d\\)?([^\\]+)\\[^\n]*/gim,
    (_m, p, dir) => `${p}${mapDir(dir)}\\build`,
  );
  // IN_FILE_BIN: bare AP or *.axf.bin (must run before ICNAME detection overwrites it)
  s = s.replace(/^([ \t]*SET[ \t]+IN_FILE_BIN[ \t]*=)(?:AP|\S+\.axf\.bin)[ \t]*$/im, `$1${targetName}.bin`);
  // Global: replace all remaining .\HT32\...\*.axf.bin occurrences with %IN_FILE_PATH%.
  // SET IN_FILE_PATH was already patched above; this catches ECHO, COPY, IF EXIST, etc.
  s = s.replace(/\.\\HT32\\(?:[^"\\\n]+\\)*[^"\\\n]+\.axf\.bin/gi, '%IN_FILE_PATH%');
  // After Group 5: IF EXIST <path>\TARGET.bin naturally succeeds →
  // GOTO SKIP_NAME_PRCESS → ICNAME stays at 5-char trim; no extra GOTO needed.

  // ── Group 6: Format-B settings (v13–v16) ─────────────────────────────────
  // IN_OBJ_PATH: strip path prefix and trailing \Obj, keep the last subdir name.
  // (?:.*\\)? skips any leading prefix (e.g. .\HT32\%ICNAME%\); ([^\\]+) captures
  // the subdir (AP, IAP, AP-IAP …); the outer group is optional to handle bare "Obj".
  s = s.replace(
    /^([ \t]*SET[ \t]+IN_OBJ_PATH[ \t]*=)(?:(?:.*\\)?([^\\]+)\\)?Obj([ \t]*)$/im,
    (_m, p, subdir, trail) => `${p}${subdir ? mapDir(subdir) + '\\' : ''}build${trail}`,
  );
  // IN_FILE_HEX
  s = s.replace(
    /^([ \t]*SET[ \t]+IN_FILE_HEX[ \t]*=)\S+\.hex[ \t]*$/im,
    `$1${targetName}.hex`,
  );
  // IN_FILE_BIN  (\S+.axf.bin\AP  or  \S+.axf.bin)
  s = s.replace(
    /^([ \t]*SET[ \t]+IN_FILE_BIN[ \t]*=)\S+\.axf\.bin(?:\\AP)?[ \t]*$/im,
    `$1${targetName}.bin`,
  );
  // OUT_FILE_CRC_BIN: strip \S+.axf.bin\ subdir prefix, keep the filename
  s = s.replace(
    /^([ \t]*SET[ \t]+OUT_FILE_CRC_BIN[ \t]*=)\S+\.axf\.bin\\(.+)/im,
    '$1$2',
  );

  // ── Group 7: Format-B IN_FULL_PATH reconstruction (v13–v16) ──────────────
  // Replace the .\HT32\... path with the already-patched %IN_OBJ_PATH%.
  s = s.replace(
    /^([ \t]*SET[ \t]+IN_FULL_PATH[ \t]*=)\.\\HT32\\[^\n]*/im,
    '$1%IN_OBJ_PATH%',
  );
  // Fix only the first ICNAME-detection IF EXIST so it resolves under VSCode.
  // The 2nd and 3rd IF EXIST lines become dead code once the 1st GOTOs.
  s = s.replace(
    /^([ \t]*IF EXIST )\.\\HT32\\%ICNAME%\\%IN_OBJ_PATH%\\%IN_FILE_HEX%([ \t]+GOTO[ \t]+SKIP_NAME_PRCESS1[ \t]*)$/im,
    '$1%IN_OBJ_PATH%\\%IN_FILE_HEX%$2',
  );

  // ── Group 8: Format-B encrypt section (v13–v14 only) ─────────────────────
  // Strip \<name>.axf.bin subdir appended to IN_FULL_PATH_BIN.
  // v15–v16 already use  SET IN_FULL_PATH_BIN=%IN_FULL_PATH%  without the suffix.
  s = s.replace(
    /^([ \t]*SET[ \t]+IN_FULL_PATH_BIN[ \t]*=)(%IN_FULL_PATH%)\\\S+\.axf\.bin[ \t]*$/im,
    '$1$2',
  );

  // ── Group 9: HTEncrypt32 CWD fix ─────────────────────────────────────────
  // HTEncrypt32.exe is a GUI-subsystem app that requires CWD = its own
  // directory at launch (looks for Command_Key.bin in CWD). In Keil the bat
  // ran from the project dir after xcopy, so the exe and key were in CWD. In
  // VSCode the bat's CWD is the workspace root (HT32_VSCode\) → "Console
  // mode error!" because Command_Key.bin is not there.
  // Fix: pushd to %~dp0 (Tools\). HTEncrypt32 also rejects absolute paths
  // (drive-letter prefix → "Console mode error!"), so we cannot use
  // %CURR_PATH%\ directly. Instead, FOR %%W extracts only the last path
  // component of %CURR_PATH% (e.g. "HT32_VSCode") to build a relative path
  // "..\HT32_VSCode\..." that is valid from Tools\. popd restores CWD so the
  // subsequent FOR /F .\digest.txt and DEL work normally.
  s = s.replace(
    /^([ \t]*)%EN_CMD%[ \t]+\/s[ \t]+(\S+)[ \t]+\.\.\\Tools\\Encrypt_Key\.bin[ \t]+(\S+)[ \t]*>[ \t]*digest\.txt[ \t]*$/gim,
    (_m, indent, inPath, outPath) =>
      `${indent}pushd "%~dp0"\n` +
      `${indent}FOR %%W IN ("%CURR_PATH%") DO HTEncrypt32.exe /s "..\\%%~nxW\\${inPath}" Encrypt_Key.bin "..\\%%~nxW\\${outPath}" > "..\\%%~nxW\\digest.txt"\n` +
      `${indent}popd`,
  );

  return hasCRLF ? s.replace(/\n/g, '\r\n') : s;
}

/**
 * Extract the first bat-path token from a postBuildCmd string.
 * Strips "cmd[.exe] /c" prefix if present; handles quoted paths.
 * Returns undefined if the first token does not end with .bat.
 */
function parseBatPath(cmd: string): string | undefined {
  let rest = cmd.trim();
  rest = rest.replace(/^cmd(?:\.exe)?\s+\/[Cc]\s+/i, '').trim();
  const m = /^("(?:[^"\\]|\\.)*"|[^\s"]+)/.exec(rest);
  if (!m) return undefined;
  const tok = m[1].replace(/^"|"$/g, '');
  return tok.toLowerCase().endsWith('.bat') ? tok : undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// SRecord directory setup
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create batDir/SRecord/ and batDir/HexEncode/ and move tools into them.
 * srec_make_combo.bat expects:
 *   srec_*.exe     → %TOOL_PATH%\SRecord\
 *   hex_encode.exe → %TOOL_PATH%\HexEncode\
 *   Table.ini stays in %TOOL_PATH%\ root (hex_encode reads from CWD; combo bat copies it there)
 */
function setupSRecordDir(batDir: string): void {
  const srecDir    = path.join(batDir, 'SRecord');
  const hexEncDir  = path.join(batDir, 'HexEncode');
  try { fs.mkdirSync(srecDir, { recursive: true }); } catch { return; }
  let files: string[];
  try { files = fs.readdirSync(batDir); } catch { return; }
  for (const f of files) {
    let destDir: string | undefined;
    if (/^srec_.*\.exe$/i.test(f)) {
      destDir = srecDir;
    } else if (/^hex_encode\.exe$/i.test(f)) {
      try { fs.mkdirSync(hexEncDir, { recursive: true }); } catch { /* non-fatal */ }
      destDir = hexEncDir;
    }
    if (!destDir) continue;
    try {
      fs.copyFileSync(path.join(batDir, f), path.join(destDir, f));
      try { fs.unlinkSync(path.join(batDir, f)); } catch { /* locked — harmless duplicate */ }
    } catch { /* skip */ }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Core sync (single file)
// ─────────────────────────────────────────────────────────────────────────────

export interface AfterBuildSyncResult {
  action:  'copied' | 'updated' | 'skipped' | 'unknown';
  batPath: string;
  message: string;
}

/**
 * Sync one bat file against its bundled counterpart.
 * - Not found on disk → copy from afterbuild/.
 * - Found, existingRev < bundledRev → backup (.bak) + replace.
 * - Found, existingRev >= bundledRev (and bundledRev > 0) → skip (already up-to-date or newer).
 * - batName not in bundled set → returns undefined (not our file).
 */
function syncOneBat(
  batAbs:         string,
  afterbuildDir:  string,
  projectOrigin?: 'uv' | 'ht32ide',
  buildRelPath?:  string,
  bgDirName?:     string,
  deviceName?:    string,
): AfterBuildSyncResult | undefined {
  const batName = path.basename(batAbs).toLowerCase();

  // Find matching bundled file (dynamic — whatever is in afterbuild/)
  let bundledName: string | undefined;
  try {
    bundledName = fs.readdirSync(afterbuildDir).find(f => f.toLowerCase() === batName);
  } catch { return undefined; }
  if (!bundledName) return undefined;

  const bundledPath    = path.join(afterbuildDir, bundledName);
  const bundledContent = fs.readFileSync(bundledPath, 'utf8');

  // Case a: file doesn't exist → copy from bundled.
  // For srec_make_combo.bat: migrate settings from legacy srec_make.bat if present,
  // create SRecord/ subdir for srec exe tools, and rename the old bat to .bak.
  if (!fs.existsSync(batAbs)) {
    fs.mkdirSync(path.dirname(batAbs), { recursive: true });
    let content = bundledContent;
    if (batName === 'srec_make_combo.bat') {
      const batDir      = path.dirname(batAbs);
      const legacyPath  = path.join(batDir, 'srec_make.bat');
      const legacyBakPath = legacyPath + '.bak';
      const legacySrc   = fs.existsSync(legacyPath) ? legacyPath
                        : fs.existsSync(legacyBakPath) ? legacyBakPath
                        : undefined;
      if (legacySrc) {
        try {
          const legacyContent = fs.readFileSync(legacySrc, 'utf8');
          // syncBatUserKeys migrates keys that exist in legacyContent (e.g. APSEQ).
          content = syncBatUserKeys(legacyContent, bundledContent, projectOrigin);
          // Legacy srec_make.bat stores end address at 0x34 (not length) → APSAVE_ENDADDR=1.
          // It also runs HTEncrypt32.exe inline → AP_ENCRYPT=1.
          // These keys are absent from the old bat, so apply them explicitly.
          const legacyOverrides: Record<string, string> = {
            APSAVE_ENDADDR: '1',
            ...((/HTEncrypt32\.exe/i.test(legacyContent)) ? { AP_ENCRYPT: '1' } : {}),
          };
          for (const [key, val] of Object.entries(legacyOverrides)) {
            content = content.replace(
              new RegExp(`^([ \\t]*SET[ \\t]+${key}[ \\t]*=).*$`, 'im'),
              (_m, prefix) => `${prefix}${val}`,
            );
          }
          if (legacySrc === legacyPath)
            fs.renameSync(legacyPath, legacyBakPath);
        } catch { /* leave bundled defaults */ }
      }
      setupSRecordDir(batDir);
    }
    if (buildRelPath) content = patchVscInFullPath(content, buildRelPath);
    if (bgDirName && deviceName) content = patchVscFindPrePost(content, bgDirName, deviceName);
    fs.writeFileSync(batAbs, content);
    return {
      action:  'copied',
      batPath: batAbs,
      message: `afterbuildSync: copied ${bundledName} → ${batAbs}`,
    };
  }

  // Case b: file exists → version check
  const existingContent = fs.readFileSync(batAbs, 'utf8');
  const existingRev = readBatRevision(existingContent);
  const bundledRev  = readBatRevision(bundledContent);

  // For srec_make_combo.bat: clean up orphan srec_make.bat left by relocateBatToWsRoot
  // on re-conversion (case-a migration only runs when combo doesn't exist yet).
  if (batName === 'srec_make_combo.bat') {
    const legacyPath = path.join(path.dirname(batAbs), 'srec_make.bat');
    if (fs.existsSync(legacyPath)) {
      const bakPath = legacyPath + '.bak';
      try {
        if (fs.existsSync(bakPath))
          fs.unlinkSync(legacyPath);    // .bak already exists — drop the new orphan copy
        else
          fs.renameSync(legacyPath, bakPath);
      } catch { /* skip */ }
    }
    setupSRecordDir(path.dirname(batAbs));
  }

  if (bundledRev > 0 && existingRev >= bundledRev) {
    if (buildRelPath || (bgDirName && deviceName)) {
      let patched = existingContent;
      if (buildRelPath) patched = patchVscInFullPath(patched, buildRelPath);
      if (bgDirName && deviceName) patched = patchVscFindPrePost(patched, bgDirName, deviceName);
      if (patched !== existingContent) {
        const backupPath = batAbs + '.bak';
        if (!fs.existsSync(backupPath)) fs.writeFileSync(backupPath, existingContent);
        fs.writeFileSync(batAbs, patched);
        return { action: 'updated', batPath: batAbs, message: `afterbuildSync: ${batName} vsc paths updated → ${batAbs}` };
      }
    }
    return { action: 'skipped', batPath: batAbs, message: '' };
  }

  // Backup — keep the very first version; do not overwrite once it exists.
  const backupPath = batAbs + '.bak';
  if (!fs.existsSync(backupPath)) fs.writeFileSync(backupPath, existingContent);

  let synced = syncBatUserKeys(existingContent, bundledContent, projectOrigin);
  synced = migrateAddYourCodeBlock(existingContent, synced);
  if (buildRelPath) synced = patchVscInFullPath(synced, buildRelPath);
  if (bgDirName && deviceName) synced = patchVscFindPrePost(synced, bgDirName, deviceName);
  fs.writeFileSync(batAbs, synced);
  return {
    action:  'updated',
    batPath: batAbs,
    message: `afterbuildSync: ${batName} rev ${existingRev} → ${bundledRev}, backup: ${path.basename(backupPath)}`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// TPMaker directory sync
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Copy files from bundled afterbuild/TPMaker/ into batDir/TPMaker/.
 * Existing files are never overwritten (user may have customised setting_template.ini).
 */
function syncTPMakerDir(batDir: string, afterbuildDir: string): void {
  const srcDir  = path.join(afterbuildDir, 'TPMaker');
  const destDir = path.join(batDir, 'TPMaker');

  let files: string[];
  try {
    files = fs.readdirSync(srcDir);
  } catch { return; }

  try {
    fs.mkdirSync(destDir, { recursive: true });
  } catch { return; }

  for (const file of files) {
    const dest = path.join(destDir, file);
    if (!fs.existsSync(dest)) {
      try {
        fs.copyFileSync(path.join(srcDir, file), dest);
      } catch { /* skip this file */ }
    }
  }
}

/**
 * Patch the vsc IN_FULL_PATH in the "Prepare related settings" section to a
 * literal path supplied by the extension.
 *
 * Only the quoted form `SET "IN_FULL_PATH=..."` is replaced — that form is
 * unique to the vsc block; the unquoted keil/ht32ide assignments are untouched.
 *
 * @param buildRelPath  Path from wsRoot to the build dir, e.g. "Project_52352_AP\build"
 */
export function patchVscInFullPath(content: string, buildRelPath: string): string {
  const hasCRLF = content.includes('\r\n');
  const winPath = buildRelPath.replace(/\//g, '\\');
  let result = content.replace(/\r\n/g, '\n');
  result = result.replace(
    /^([ \t]*SET[ \t]+"IN_FULL_PATH=)[^"]*"([ \t]*)$/m,
    (_m, p1, p2) => `${p1}${winPath}"${p2}`,
  );
  if (hasCRLF) result = result.replace(/\n/g, '\r\n');
  return result;
}

function computeIcNameSequence(deviceName: string): string[] {
  const names: string[] = [deviceName];
  let name = deviceName;
  if (/^HT/i.test(name)) { name = name.slice(4); names.push(name); }
  for (let i = 0; i < 8 && name.length > 0; i++) {
    if (name[0] > '9') { name = name.slice(1); names.push(name); }
    else break;
  }
  return [...new Set(names)].filter(Boolean);
}

function splitBgDirByIcName(bgDirName: string, deviceName: string): { pre: string; post: string } | undefined {
  for (const ic of computeIcNameSequence(deviceName)) {
    const idx = bgDirName.indexOf(ic);
    if (idx !== -1) return { pre: bgDirName.slice(0, idx), post: bgDirName.slice(idx + ic.length) };
  }
  return undefined;
}

/**
 * Patch the vsc FIND_PRE / FIND_POST line in srec_make_combo.bat so that the
 * IC-name discovery loop can locate the hex file even when the project directory
 * does not use the conventional `Project_<IC>_AP` naming.
 *
 * The bat's IC-name loop trims the input IC name until it finds a matching path.
 * We reverse the process: given the actual bgDirName (e.g. "My52352Board"), we
 * find which trimmed IC name appears in it and split out the prefix / suffix.
 *
 * Returns the content unchanged if the IC name does not appear in bgDirName
 * (e.g. directory name has no IC number embedded).
 */
export function patchVscFindPrePost(content: string, bgDirName: string, deviceName: string): string {
  const split = splitBgDirByIcName(bgDirName, deviceName);
  if (!split) return content;
  const findPre  = split.pre.replace(/\//g, '\\');
  const findPost = split.post.replace(/\//g, '\\') + '\\build';
  const hasCRLF = content.includes('\r\n');
  let result = content.replace(/\r\n/g, '\n');
  result = result.replace(
    /^([ \t]*IF %VAR_MODE% EQU vsc[ \t]+SET "FIND_PRE=)[^"]*"([ \t]*&[ \t]*SET "FIND_POST=)[^"]*"([ \t]*(?:&.*)?)$/m,
    (_m, p1, p2, p3) => `${p1}${findPre}"${p2}${findPost}"${p3}`,
  );
  if (hasCRLF) result = result.replace(/\n/g, '\r\n');
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Case 1 — direct call to srec_make.bat (no afterbuild_ap.bat intermediate).
 *
 * Creates srec_make_vscode.bat (patched for VSCode paths) alongside srec_make.bat.
 * srec_make.bat is left untouched so Keil continues to work.
 *
 * Returns undefined when srec_make.bat is missing.
 */
function createSrecMakeVscodeBat(
  srcBatAbs:   string,
  targetName:  string,
  deviceName?: string,
  wsRoot?:     string,
): AfterBuildSyncResult | undefined {
  if (!fs.existsSync(srcBatAbs)) return undefined;
  const srcContent = fs.readFileSync(srcBatAbs, 'utf8');
  const patched = patchSrecMakeBat(srcContent, targetName, deviceName, wsRoot);
  const vscodeBatAbs = path.join(path.dirname(srcBatAbs), 'srec_make_vscode.bat');

  let action: 'copied' | 'updated' | 'skipped';
  if (!fs.existsSync(vscodeBatAbs)) {
    action = 'copied';
  } else {
    const prev = fs.readFileSync(vscodeBatAbs, 'utf8');
    action = prev === patched ? 'skipped' : 'updated';
  }

  if (action !== 'skipped') {
    fs.writeFileSync(vscodeBatAbs, patched);
  }

  return {
    action,
    batPath: vscodeBatAbs,
    message: action !== 'skipped'
      ? `afterbuildSync: ${action} srec_make_vscode.bat from srec_make.bat → ${vscodeBatAbs}`
      : '',
  };
}

/**
 * Sync the .bat file referenced in postBuildCmd, then scan its directory for
 * any sibling .bat files that also exist in the bundled afterbuild/ set and
 * apply the same rules to them.
 *
 * This handles the case where DFUmaker_combo.bat / srec_make_combo.bat live
 * in the same folder as afterbuild_ap.bat and are only called indirectly by it.
 *
 * Case 1 (direct srec_make.bat call): patches the bat in-place via patchSrecMakeBat().
 * targetName is required for Case 1; if omitted the patch is skipped.
 *
 * @param postBuildCmd  Raw command from project.settings.json (no cmd /c wrapper)
 * @param wsRoot        HT32_VSCode/ directory (postBuildCmd paths are relative to this)
 * @param extensionPath VS Code extension install directory
 * @param targetName     Build output base-name (e.g. "0902_21125231_F52352_AP")
 * @param projectOrigin  Conversion origin — used to derive the vsc IF block when migrating
 *                       from a pre-vsc bat that has no vsc block.
 * @param bgDir          Absolute path to the project's build-gen directory (e.g. HT32_VSCode/Project_52352_AP).
 *                       When provided, the vsc IN_FULL_PATH in srec_make_combo.bat is patched to the
 *                       literal build path relative to wsRoot, instead of the dynamic assembled formula.
 */
export function syncAfterBuildBats(
  postBuildCmd:   string,
  wsRoot:         string,
  extensionPath:  string,
  targetName?:    string,
  deviceName?:    string,
  projectOrigin?: 'uv' | 'ht32ide',
  bgDir?:         string,
  writtenBats?:   Set<string>,
): AfterBuildSyncResult[] {
  const batToken = parseBatPath(postBuildCmd);
  if (!batToken) return [];

  const batAbs        = path.isAbsolute(batToken) ? batToken : path.resolve(wsRoot, batToken);
  const afterbuildDir = path.join(extensionPath, 'afterbuild');
  const buildRelPath  = bgDir
    ? path.join(path.relative(wsRoot, bgDir), 'build').replace(/\//g, '\\')
    : undefined;
  const bgDirName = bgDir ? path.basename(bgDir) : undefined;

  const results: AfterBuildSyncResult[] = [];
  const handled = new Set<string>();

  // Sync the primary bat referenced in postBuildCmd
  if (writtenBats?.has(batAbs.toLowerCase())) return results;
  const primary = syncOneBat(batAbs, afterbuildDir, projectOrigin, buildRelPath, bgDirName, deviceName);
  if (primary) {
    results.push(primary);
    handled.add(batAbs.toLowerCase());
    writtenBats?.add(batAbs.toLowerCase());
  } else {
    // Case 1: direct call to srec_make.bat — create srec_make_vscode.bat for VSCode.
    // srec_make.bat is left untouched so Keil continues to work.
    if (path.basename(batAbs).toLowerCase() === 'srec_make.bat') {
      if (targetName) {
        const r = createSrecMakeVscodeBat(batAbs, targetName, deviceName, wsRoot);
        if (r) results.push(r);
      }
      // srec_make.bat without targetName: recognised bat, skip creation silently.
    } else if (path.basename(batAbs).toLowerCase() === 'srec_make_vscode.bat') {
      // Generated by the extension from srec_make.bat during conversion — not a bundled bat, skip silently.
    } else {
      // Unrecognised bat — no handling rules; caller will show a problem.
      results.push({ action: 'unknown', batPath: batAbs, message: '' });
    }
    return results;  // primary bat is not a bundled file — no sibling scan
  }

  // Scan the directory of the primary bat for sibling bundled bats
  const batDir = path.dirname(batAbs);
  let siblings: string[];
  try {
    siblings = fs.readdirSync(batDir).filter(f => f.toLowerCase().endsWith('.bat'));
  } catch { return results; }

  // Also get list of bundled names for fast lookup
  let bundledNames: Set<string>;
  try {
    bundledNames = new Set(fs.readdirSync(afterbuildDir).map(f => f.toLowerCase()));
  } catch { return results; }

  for (const sibling of siblings) {
    const sibAbs = path.join(batDir, sibling);
    if (handled.has(sibAbs.toLowerCase())) continue;
    if (!bundledNames.has(sibling.toLowerCase())) continue;
    // Don't process IAP-type bats on behalf of an AP primary bat (and vice versa).
    // afterbuild_iap.bat must be patched with IAP bgDir params; letting AP patch it
    // first (and lock it via writtenBats) would leave FIND_POST=_AP\build, breaking IAP builds.
    // Use primary bat filename (reliable, bundle-defined) rather than bgDirName (user-defined).
    // Guard applies only to afterbuild_* bats (which have AP/IAP variants); neutral bats
    // (srec_make_combo.bat, DFUmaker_combo.bat) pass through and rely on writtenBats first-wins.
    const sibIsIap = /iap/i.test(path.basename(sibling, '.bat'));
    const bgIsIap  = /iap/i.test(path.basename(batAbs, '.bat'));
    if (/^afterbuild/i.test(path.basename(sibling, '.bat')) && sibIsIap !== bgIsIap) continue;
    if (writtenBats?.has(sibAbs.toLowerCase())) continue;
    handled.add(sibAbs.toLowerCase());
    const r = syncOneBat(sibAbs, afterbuildDir, projectOrigin, buildRelPath, bgDirName, deviceName);
    if (r) {
      results.push(r);
      writtenBats?.add(sibAbs.toLowerCase());
    }
  }

  // srec_make_combo.bat needs TPMaker/setting_template.ini at runtime.
  // Sync whenever srec bat is present (even if skipped) and TPMaker dir is missing.
  const srecPresent = results.some(r => r.batPath.toLowerCase().endsWith('srec_make_combo.bat'));
  if (srecPresent && !fs.existsSync(path.join(batDir, 'TPMaker'))) {
    syncTPMakerDir(batDir, afterbuildDir);
  }

  return results;
}
