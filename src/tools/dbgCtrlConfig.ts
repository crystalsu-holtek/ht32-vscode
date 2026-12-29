import * as fs from 'fs';
import * as path from 'path';

export interface DbgCtrlBit {
  bitNum: number;
  label:  string;
  hint:   string;
}

export interface DbgCtrlReg {
  addr: number;
  name: string;
  key:  string;                  // original INI key, e.g. 'reg0', 'reg1'
  bits: [string, DbgCtrlBit][]; // ordered pairs: [key, bit]
}

export interface DbgCtrlDef {
  regs: DbgCtrlReg[];
}

type DbgCtrlMap = Map<string, DbgCtrlDef>;

// ---------------------------------------------------------------------------
// Base INI parser  —  format: reg<N>.<key> = <bitnum>, <label>[, <hint>]
// ---------------------------------------------------------------------------
function parseDbgCtrlIni(content: string): DbgCtrlMap {
  const result: DbgCtrlMap = new Map();
  let currentSection = '';

  type RegBuf = { addr?: number; name?: string; bits: [string, DbgCtrlBit][] };
  const sections: Record<string, Record<string, RegBuf>> = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/;.*$/, '').trim();
    if (!line) { continue; }

    const sectionMatch = line.match(/^\[(.+)]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      sections[currentSection] = {};
      continue;
    }
    if (!currentSection) { continue; }

    const kvMatch = line.match(/^(reg\d+)\.(\S+)\s*=\s*(.+)$/);
    if (!kvMatch) { continue; }

    const [, regKey, field, rawVal] = kvMatch;
    if (!sections[currentSection][regKey]) {
      sections[currentSection][regKey] = { bits: [] };
    }
    const reg = sections[currentSection][regKey];

    if (field === 'addr') {
      reg.addr = parseInt(rawVal.trim(), 16);
    } else if (field === 'name') {
      reg.name = rawVal.trim();
    } else {
      // format: <bitnum>, <label>[, <hint>]
      const parts = rawVal.split(',');
      if (parts.length < 2) { continue; }
      const bitNum = parseInt(parts[0].trim(), 10);
      const label  = parts[1].trim();
      const hint   = parts.length >= 3 ? parts.slice(2).join(',').trim() : '';
      if (!isNaN(bitNum) && label) {
        reg.bits.push([field, { bitNum, label, hint }]);
      }
    }
  }

  for (const [section, regMap] of Object.entries(sections)) {
    const def: DbgCtrlDef = { regs: [] };
    for (const regKey of Object.keys(regMap).sort()) {
      const r = regMap[regKey];
      if (r.addr === undefined) { continue; }
      def.regs.push({ addr: r.addr, name: r.name ?? regKey, key: regKey, bits: r.bits });
    }
    if (def.regs.length > 0) {
      result.set(section, def);
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Overlay INI parser  —  format: reg<N>.<key> = <label>[, <hint>]
// Overrides label/hint in an existing map; addr and bitnum are unchanged.
// If the overlay file does not exist, the map is left unchanged (English fallback).
// ---------------------------------------------------------------------------
function applyOverlay(map: DbgCtrlMap, overlayContent: string): void {
  let currentSection = '';

  for (const rawLine of overlayContent.split(/\r?\n/)) {
    const line = rawLine.replace(/;.*$/, '').trim();
    if (!line) { continue; }

    const sectionMatch = line.match(/^\[(.+)]$/);
    if (sectionMatch) { currentSection = sectionMatch[1].trim(); continue; }
    if (!currentSection) { continue; }

    const kvMatch = line.match(/^(reg\d+)\.(\S+)\s*=\s*(.+)$/);
    if (!kvMatch) { continue; }

    const [, regKey, bitKey, rawVal] = kvMatch;
    if (bitKey === 'addr' || bitKey === 'name') { continue; }

    const def = map.get(currentSection);
    if (!def) { continue; }

    const reg = def.regs.find(r => r.key === regKey);
    if (!reg) { continue; }

    // find the bit entry and update label/hint
    const entry = reg.bits.find(([k]) => k === bitKey);
    if (!entry) { continue; }

    const parts = rawVal.split(',');
    entry[1].label = parts[0].trim();
    entry[1].hint  = parts.length >= 2 ? parts.slice(1).join(',').trim() : entry[1].hint;
  }
}

// ---------------------------------------------------------------------------
// Locale normalization: zh-TW/zh-Hant/zh-Hant-TW → zh-tw; zh-CN/zh-Hans/zh-SG → zh-cn
// ---------------------------------------------------------------------------
function normalizeLang(lang: string): string {
  const l = lang.toLowerCase();
  if (l === 'zh-tw' || l.startsWith('zh-hant')) { return 'zh-tw'; }
  if (l === 'zh-cn' || l.startsWith('zh-hans') || l === 'zh-sg') { return 'zh-cn'; }
  return l;
}

// Cache keyed by normalized lang so the right overlay is loaded on first access.
// ---------------------------------------------------------------------------
const _cache = new Map<string, DbgCtrlMap>();

export function getDbgCtrlMap(extensionRoot: string, lang: string = 'en'): DbgCtrlMap {
  const normalizedLang = normalizeLang(lang);
  const cacheKey = `${extensionRoot}|${normalizedLang}`;
  if (_cache.has(cacheKey)) { return _cache.get(cacheKey)!; }

  let map: DbgCtrlMap = new Map();
  const basePath = path.join(extensionRoot, 'conf', 'dbg-ctrl.ini');
  try {
    map = parseDbgCtrlIni(fs.readFileSync(basePath, 'utf8'));
  } catch { /* base missing — empty map, all labels blank */ }
  const overlayPath = path.join(extensionRoot, 'conf', `dbg-ctrl.${normalizedLang}.ini`);
  try {
    applyOverlay(map, fs.readFileSync(overlayPath, 'utf8'));
  } catch { /* overlay not found — keep English labels */ }

  _cache.set(cacheKey, map);
  return map;
}

// ---------------------------------------------------------------------------
// Lookup and command building
// ---------------------------------------------------------------------------
export function lookupDbgCtrl(map: DbgCtrlMap, deviceName: string): DbgCtrlDef | undefined {
  let best: string | undefined;
  for (const key of map.keys()) {
    if (key === 'default') { continue; }
    if (deviceName.startsWith(key) && (best === undefined || key.length > best.length)) {
      best = key;
    }
  }
  return map.get(best ?? 'default');
}

export interface DbgCtrlWriteCmd {
  addr:      number;
  clearMask: number; // OR of all known bits for this register (used for &= ~clearMask)
  mask:      number; // OR of enabled bits (used for |= mask)
}

export function buildDbgCtrlCmds(
  def: DbgCtrlDef,
  enabledKeys: Set<string>
): DbgCtrlWriteCmd[] {
  const cmds: DbgCtrlWriteCmd[] = [];
  for (const reg of def.regs) {
    let clearMask = 0;
    let mask = 0;
    for (const [key, bit] of reg.bits) {
      if (bit.bitNum >= 0 && bit.bitNum <= 31) {
        clearMask |= (1 << bit.bitNum);
        if (enabledKeys.has(key)) { mask |= (1 << bit.bitNum); }
      }
    }
    cmds.push({ addr: reg.addr, clearMask: clearMask >>> 0, mask: mask >>> 0 });
  }
  return cmds;
}

export function buildGdbRmwCmds(cmds: DbgCtrlWriteCmd[]): string[] {
  return cmds.flatMap(c => [
    `set *(unsigned int *)0x${c.addr.toString(16).toUpperCase()} &= ~0x${c.clearMask.toString(16).toUpperCase().padStart(8, '0')}`,
    `set *(unsigned int *)0x${c.addr.toString(16).toUpperCase()} |= 0x${c.mask.toString(16).toUpperCase().padStart(8, '0')}`,
  ]);
}
