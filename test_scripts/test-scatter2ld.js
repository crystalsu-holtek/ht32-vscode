'use strict';
const { scatter2ld, WARN_RAM_EXEC_FUNC, WARN_RAM_EXEC_NO_DATA, WARN_RAM_EXEC_ADDR } = require('../out/tools/scatter2ld');

// ─────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────

function check(label, fn) {
  try {
    fn();
    console.log(`OK:   ${label}`);
    return true;
  } catch (e) {
    console.log(`FAIL: ${label}`);
    console.log(`      ${e.message}`);
    return false;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function hasWarning(warnings, key) {
  return warnings.some(w => w.key === key);
}

// ─────────────────────────────────────────────────────────────────
// Scatter fixtures
// ─────────────────────────────────────────────────────────────────

const SCT_RAM_EXEC_MIXED = `
LR_IROM1 0x00000000 0x00080000
{
  FLASH +0 0x00080000
  {
    RESET (+RO, +FIRST)
    .ANY (+RO)
  }
  RAM 0x20000100 0x0000FF00
  {
    ram_fun.o
    ht32f5xxxx_flash.o
    .ANY (+RW +ZI)
  }
}`;

const SCT_RAM_EXEC_FUNC_ARM5 = `
LR_IROM1 0x00000000 0x00080000
{
  FLASH +0 0x00080000
  {
    RESET (+RO, +FIRST)
    .ANY (+RO)
  }
  RAM 0x20000100 0x0000FF00
  {
    *.o (i.FLASH_ErasePage)
    *.o (i.FLASH_ProgramWordData)
    .ANY (+RW +ZI)
  }
}`;

const SCT_RAM_EXEC_FUNC_ARM6 = `
LR_IROM1 0x00000000 0x00080000
{
  FLASH +0 0x00080000
  {
    RESET (+RO, +FIRST)
    .ANY (+RO)
  }
  RAM 0x20000100 0x0000FF00
  {
    *.o (.text.FLASH_ErasePage)
    *.o (.text.FLASH_ProgramWordData)
    .ANY (+RW +ZI)
  }
}`;

const SCT_RAM_EXEC_DEDICATED = `
LR_IROM1 0x00000000 0x00080000
{
  FLASH +0 0x00080000
  {
    RESET (+RO, +FIRST)
    .ANY (+RO)
  }
  RAM_CODE 0x20000100 0x00001000
  {
    ram_fun.o
    ht32f5xxxx_flash.o
  }
  RAM 0x20001100 0x0000EF00
  {
    .ANY (+RW +ZI)
  }
}`;

const SCT_NORMAL = `
LR_IROM1 0x00000000 0x00040000
{
  FLASH +0 0x00040000
  {
    RESET (+RO, +FIRST)
    .ANY (+RO)
  }
  RAM 0x20000000 0x00008000
  {
    .ANY (+RW +ZI)
  }
}`;

// Minimal FWLib linker.ld template (key patterns that get patched)
const TEMPLATE_LD = `
MEMORY
{
FLASH (rx)     : ORIGIN = 0x00000000, LENGTH = 0x00080000
RAM (xrw)      : ORIGIN = 0x20000000, LENGTH = 0x00010000
}
SECTIONS
{
  .isr_vector :
  {
    KEEP(*(.isr_vector))
  } >FLASH

  .text :
  {
    . = ALIGN(4);
    *(.text)           /* .text sections (code) */
    *(.text*)          /* .text* sections (code) */
    *(.glue_7)
    *(.glue_7t)
    KEEP (*(.init))
    KEEP (*(.fini))
    . = ALIGN(4);
    _etext = .;
  } >FLASH

  .rodata :
  {
    . = ALIGN(4);
    *(.rodata)         /* .rodata sections (constants, strings, etc.) */
    *(.rodata*)        /* .rodata* sections (constants, strings, etc.) */
    . = ALIGN(4);
  } >FLASH

  _sidata = LOADADDR(.data);
  .data :
  {
    . = ALIGN(4);
    _sdata = .;
    *(.data)
    *(.data*)
    . = ALIGN(4);
    _edata = .;        /* define a global symbol at data end */
  } >RAM AT> FLASH

  .bss :
  {
    _sbss = .;
    *(.bss)
    *(.bss*)
    *(COMMON)
    . = ALIGN(4);
    _ebss = .;
  } >RAM

  /DISCARD/ :
  {
    libc.a(*) libm.a(*) libgcc.a(*)
  }
}
`;

// ─────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────

let passed = 0, failed = 0;
function run(label, fn) {
  if (check(label, fn)) passed++; else failed++;
}

// ── Case 1: full-gen — bare .o + .ANY(+RW+ZI) ───────────────────
run('full-gen: EXCLUDE_FILE added to .text for RAM exec objs', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_MIXED);
  assert(ld.includes('EXCLUDE_FILE(*ram_fun.o *ht32f5xxxx_flash.o) .text)'),
    '.text should have EXCLUDE_FILE for both objs');
  assert(ld.includes('EXCLUDE_FILE(*ram_fun.o *ht32f5xxxx_flash.o) .text*)'),
    '.text* should have EXCLUDE_FILE');
});

run('full-gen: EXCLUDE_FILE added to .rodata for RAM exec objs', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_MIXED);
  assert(ld.includes('EXCLUDE_FILE(*ram_fun.o *ht32f5xxxx_flash.o) .rodata)'),
    '.rodata should have EXCLUDE_FILE');
  assert(ld.includes('EXCLUDE_FILE(*ram_fun.o *ht32f5xxxx_flash.o) .rodata*)'),
    '.rodata* should have EXCLUDE_FILE');
});

run('full-gen: RAM exec objs inserted in .data before _edata', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_MIXED);
  const dataIdx    = ld.indexOf('_sdata = .;');
  const edataIdx   = ld.indexOf('_edata = .;');
  const ramFunIdx  = ld.indexOf('*ram_fun.o(.text .text* .rodata .rodata*)');
  const flashIdx   = ld.indexOf('*ht32f5xxxx_flash.o(.text .text* .rodata .rodata*)');
  assert(ramFunIdx  > dataIdx,  'ram_fun.o line should be after _sdata');
  assert(ramFunIdx  < edataIdx, 'ram_fun.o line should be before _edata');
  assert(flashIdx   > dataIdx,  'ht32f5xxxx_flash.o line should be after _sdata');
  assert(flashIdx   < edataIdx, 'ht32f5xxxx_flash.o line should be before _edata');
});

// ── Case 2: function-level ARM5 (i.FuncName) ────────────────────
run('function-level ARM5 (i.FuncName): WARN_RAM_EXEC_FUNC emitted', () => {
  const { warnings } = scatter2ld(SCT_RAM_EXEC_FUNC_ARM5);
  assert(hasWarning(warnings, WARN_RAM_EXEC_FUNC),
    'should emit WARN_RAM_EXEC_FUNC for i.FuncName pattern');
  const w = warnings.find(w => w.key === WARN_RAM_EXEC_FUNC);
  assert(w.args[2].startsWith('i.'), `args[2] should start with "i.", got "${w.args[2]}"`);
});

// ── Case 3: function-level ARM6 (.text.FuncName) ─────────────────
run('function-level ARM6 (.text.FuncName): WARN_RAM_EXEC_FUNC emitted', () => {
  const { warnings } = scatter2ld(SCT_RAM_EXEC_FUNC_ARM6);
  assert(hasWarning(warnings, WARN_RAM_EXEC_FUNC),
    'should emit WARN_RAM_EXEC_FUNC for .text.FuncName pattern');
  const w = warnings.find(w => w.key === WARN_RAM_EXEC_FUNC);
  assert(w.args[2].startsWith('.text.'), `args[2] should start with ".text.", got "${w.args[2]}"`);
});

// ── Case 4: dedicated RAM exec region (no +RW+ZI) ───────────────
run('dedicated RAM exec region: WARN_RAM_EXEC_NO_DATA emitted', () => {
  const { warnings } = scatter2ld(SCT_RAM_EXEC_DEDICATED);
  assert(hasWarning(warnings, WARN_RAM_EXEC_NO_DATA),
    'should emit WARN_RAM_EXEC_NO_DATA for dedicated region without +RW+ZI');
});

run('dedicated RAM exec region: no EXCLUDE_FILE generated', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_DEDICATED);
  assert(!ld.includes('EXCLUDE_FILE'),
    'should NOT generate EXCLUDE_FILE for dedicated region (not auto-converted)');
});

// ── Case 4b: mixed RAM exec with specific address → WARN_RAM_EXEC_ADDR ──
run('mixed RAM exec region: WARN_RAM_EXEC_ADDR emitted for specific address', () => {
  const { warnings } = scatter2ld(SCT_RAM_EXEC_MIXED);
  assert(hasWarning(warnings, WARN_RAM_EXEC_ADDR),
    'should emit WARN_RAM_EXEC_ADDR when bare .o in xrw+data region has specific base address');
  const w = warnings.find(w => w.key === WARN_RAM_EXEC_ADDR);
  assert(w.args[1] === '0x20000100', `args[1] should be the RAM base address, got "${w.args[1]}"`);
  assert(w.args[2].includes('ram_fun.o'), `args[2] should list the object files`);
});

// ── Case 5: normal scatter — no RAM exec ────────────────────────
run('normal scatter: no EXCLUDE_FILE in output', () => {
  const { ld } = scatter2ld(SCT_NORMAL);
  assert(!ld.includes('EXCLUDE_FILE'),
    'normal scatter should not contain EXCLUDE_FILE');
});

run('normal scatter: .text uses plain wildcard', () => {
  const { ld } = scatter2ld(SCT_NORMAL);
  assert(ld.includes('*(.text)'), '.text should use plain *(.text)');
  assert(ld.includes('*(.text*)'), '.text* should use plain *(.text*)');
});

// ── Case 6: template mode — bare .o + .ANY(+RW+ZI) ──────────────
run('template mode: EXCLUDE_FILE patched into .text', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_MIXED, { templateLd: TEMPLATE_LD });
  assert(ld.includes('EXCLUDE_FILE(*ram_fun.o *ht32f5xxxx_flash.o) .text)'),
    'template .text should be patched with EXCLUDE_FILE');
  assert(ld.includes('EXCLUDE_FILE(*ram_fun.o *ht32f5xxxx_flash.o) .text*)'),
    'template .text* should be patched with EXCLUDE_FILE');
});

run('template mode: EXCLUDE_FILE patched into .rodata', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_MIXED, { templateLd: TEMPLATE_LD });
  assert(ld.includes('EXCLUDE_FILE(*ram_fun.o *ht32f5xxxx_flash.o) .rodata)'),
    'template .rodata should be patched with EXCLUDE_FILE');
  assert(ld.includes('EXCLUDE_FILE(*ram_fun.o *ht32f5xxxx_flash.o) .rodata*)'),
    'template .rodata* should be patched with EXCLUDE_FILE');
});

run('template mode: RAM exec objs inserted in .data before ALIGN+_edata', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_MIXED, { templateLd: TEMPLATE_LD });
  const alignIdx  = ld.lastIndexOf('. = ALIGN(4);', ld.indexOf('_edata = .;'));
  const edataIdx  = ld.indexOf('_edata = .;');
  const ramFunIdx = ld.indexOf('*ram_fun.o(.text .text* .rodata .rodata*)');
  const flashIdx  = ld.indexOf('*ht32f5xxxx_flash.o(.text .text* .rodata .rodata*)');
  assert(ramFunIdx  !== -1,       'ram_fun.o line should be present');
  assert(ramFunIdx  < edataIdx,   'ram_fun.o line should be before _edata');
  assert(flashIdx   < edataIdx,   'ht32f5xxxx_flash.o line should be before _edata');
  // ALIGN must come AFTER the RAM exec objects so _edata stays 4-byte aligned.
  assert(alignIdx   > flashIdx,   '. = ALIGN(4) should be after last RAM exec obj (not before)');
});

run('template mode: original .text comment preserved', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_MIXED, { templateLd: TEMPLATE_LD });
  assert(ld.includes('.text sections (code)'),
    'original comment in .text should be preserved after EXCLUDE_FILE patch');
});

// ── Case 7: template mode — no *(.text) in template → patch-failed warning ──
const TEMPLATE_NO_TEXT = `
MEMORY
{
FLASH (rx) : ORIGIN = 0x00000000, LENGTH = 0x00080000
RAM (xrw)  : ORIGIN = 0x20000000, LENGTH = 0x00010000
}
SECTIONS
{
  .data :
  {
    . = ALIGN(4);
    _sdata = .;
    *(.data)
    . = ALIGN(4);
    _edata = .;
  } >RAM AT> FLASH
  /DISCARD/ : { libc.a(*) }
}
`;

run('template mode: missing *(.text) emits patch-failed warning', () => {
  const { warnings } = scatter2ld(SCT_RAM_EXEC_MIXED, { templateLd: TEMPLATE_NO_TEXT });
  assert(
    warnings.some(w => w.key.includes('.text/.rodata') && w.key.includes('EXCLUDE_FILE')),
    'should emit patch-failed warning when template has no *(.text)'
  );
});

run('template mode: missing *(.text) still inserts obj lines in .data', () => {
  const { ld } = scatter2ld(SCT_RAM_EXEC_MIXED, { templateLd: TEMPLATE_NO_TEXT });
  assert(ld.includes('*ram_fun.o(.text .text* .rodata .rodata*)'),
    'ram exec objs should still be inserted in .data even when .text patch fails');
});

// ── Case 8: binary embed region (binarySects) ───────────────────
const SCT_BINARY_EMBED = `
LR_IROM1 0x00000000 0x00080000
{
  FLASH +0 0x00040000
  {
    RESET (+RO, +FIRST)
    .ANY (+RO)
  }
  IAP_REGION 0x00040000 0x00010000
  {
    iap.o (IAP, +FIRST)
  }
  RAM 0x20000000 0x00008000
  {
    .ANY (+RW +ZI)
  }
}`;

run('binary embed: _CODE_SIZE_START / _CODE_SIZE_END symbols emitted', () => {
  const { ld } = scatter2ld(SCT_BINARY_EMBED);
  assert(ld.includes('IAP_REGION_CODE_SIZE_START = .;'),
    'should emit _CODE_SIZE_START symbol');
  assert(ld.includes('IAP_REGION_CODE_SIZE_END = .;'),
    'should emit _CODE_SIZE_END symbol');
});

run('binary embed: ALIGN(4) wraps KEEP lines', () => {
  const { ld } = scatter2ld(SCT_BINARY_EMBED);
  const startIdx = ld.indexOf('IAP_REGION_CODE_SIZE_START = .;');
  const endIdx   = ld.indexOf('IAP_REGION_CODE_SIZE_END = .;');
  const keepIdx  = ld.indexOf('KEEP(*(.iap))');  // section name is lowercased
  assert(startIdx !== -1, 'CODE_SIZE_START must be present');
  assert(keepIdx  > startIdx, 'KEEP must come after CODE_SIZE_START');
  assert(endIdx   > keepIdx,  'CODE_SIZE_END must come after KEEP');
});

run('binary embed: KEEP entries generated for section', () => {
  const { ld } = scatter2ld(SCT_BINARY_EMBED);
  assert(ld.includes('KEEP(*(.iap))'),  'should include KEEP(*(.iap))');   // lowercased by extractObjSectionNames
  assert(ld.includes('KEEP(*(.iap*))'), 'should include KEEP(*(.iap*))');
});

run('binary embed: region placed in MEMORY block', () => {
  const { ld } = scatter2ld(SCT_BINARY_EMBED);
  assert(ld.includes('ORIGIN = 0x00040000'), 'IAP_REGION origin should be in MEMORY');
});

// ─────────────────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
