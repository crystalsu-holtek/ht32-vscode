[English](https://ht32-holtek.github.io/ht32-vscode/) | [繁體中文](https://ht32-holtek.github.io/ht32-vscode/README_TRAD) | [简体中文](https://ht32-holtek.github.io/ht32-vscode/README_SIMP)

# Holtek HT32 VS Code Extension

A VS Code extension for **Holtek HT32** series Cortex-M microcontrollers (M0+/M3/M4). Converts Keil uVision and HT32-IDE projects to a Makefile workflow, or creates new projects from scratch — with one-click build, flash, and debug via **pyOCD** (default) or the bundled OpenOCD.

---

<br>

## Quick Overview

<img src="media/overview.jpg" width="800" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

| # | Area | Description |
|---|------|-------------|
| **1** | HT32 Activity Bar icon | Click to open the HT32 panel |
| **2** | Project File Tree | Source groups: add/remove files and groups via right-click |
| **3** | Toolbar | Quick-access buttons: **Build**, **Clean**, **Download**, **Debug**, **Settings**, and more<br>The **`···` (More Actions)** button at the right end of the toolbar also contains **Create Project**, **Open Project**, **Open Recent Project...**, **Convert uVision Project**, **Convert HT32-IDE Projects**, and **Close Project** |
| **4** | Editor | Main code editor: displays any open source file |
| **5** | Configuration Wizard controls | Visible in the top-right when a file containing Configuration Wizard syntax is open<br>**Preview icon**: opens the visual wizard directly<br>**Text Editor ▼** dropdown: switches between text editor and wizard view |
| **6** | Bottom panels | **Problems**: build errors and warnings<br>**Output**: extension and debugger logs<br>**Debug Console**: debug session output<br>**Terminal**: raw build output from Make |

---

<br>

## Features

| Feature | Description |
|---------|-------------|
| **Create Project** | Wizard-driven project generator from HT32 FWLib |
| **Convert uVision** | Import Keil `.uvprojx` / `.uvmpw` projects; single-project and multi-project workspace both supported |
| **Convert HT32-IDE** | Import one or more Eclipse CDT `.project`/`.cproject` project folders |
| **Build / Clean** | One-click or toolbar buttons; compound post-build task support |
| **Download / Erase Flash** | Download firmware or erase the entire chip flash via pyOCD or bundled OpenOCD; supports CMSIS-DAP (e-Link32), J-Link, ST-Link |
| **Debug** | Cortex-Debug + pyOCD (default) or bundled OpenOCD; Flash & Debug or Attach mode |
| **Stack Usage Analysis** | Real-time stack usage panel during debug sessions; peak watermark tracking |
| **Project Settings** | WebView panel for compiler flags, linker options, debug interface, post-build commands |
| **Project File Tree** | Source groups view with add/remove files and groups; multi-project support |
| **Configuration Wizard** | Visual editor for HT32 config files (`conf.h`, `usbdconf.h`, `startup.s`) — Keil-compatible wizard syntax |
| **Code Intelligence (C/C++)** | Automatic IntelliSense via the Microsoft C/C++ extension: include paths, defines, and compiler flags auto-configured per project |
| **Device Pack Management** | Auto-download and install HT32 DFP packs for pyOCD support; update check on startup |
| **Recent Projects** | Quick access to recently opened projects |

---

<br>

## Requirements

| Item | Description |
|------|-------------|
| **OS** | Windows x64 |
| **VS Code** | 1.107.0 or later |
| **Debug probe** | Holtek e-Link32 Pro or e-Link32 Lite; J-Link and ST-Link also supported |
| **FWLib** | Required |

> **OpenOCD:** Bundled.<br>
> **pyOCD:** Installed automatically on first use — no manual setup required. Python is not required.<br>
> **GCC toolchain:** Auto-detected on startup; installed automatically via winget if not found, or set manually in settings. **GCC 8 or later is required.**<br>
> **Extension dependencies:** [Cortex-Debug](https://marketplace.visualstudio.com/items?itemName=marus25.cortex-debug) and [Holtek Configuration Wizard](https://marketplace.visualstudio.com/items?itemName=holtek.ht32-config-vscode) are installed automatically.

> 💡 **Tip:** When VS Code shows a notification in the **bottom-right corner** asking to install missing components (extensions, GCC toolchain, pyOCD), click **Install**.

<img src="media/install_tip.jpg" width="400" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## Installation

**Option A — From VSIX**

1. VS Code → Extensions → `...` → **Install from VSIX...**
2. Select `ht32-vscode-x.x.x.vsix`
> **Note:** Click **Reload Window** in the prompt at the bottom-right to apply the installation.

> **Note:** VS Code resolves extension dependencies from the Marketplace automatically.
> If a required dependency is not published on the Marketplace, the installation will fail.

<table><tr>
<td><img src="media/1.jpg" width="350" style="border:1px solid #ccc; border-radius:4px; padding:3px;"></td>
<td><img src="media/2.jpg" width="350" style="border:1px solid #ccc; border-radius:4px; padding:3px;"></td>
</tr></table>

---

<br>

**Option B — From Marketplace**

1. Search `Holtek HT32 VS Code Extension` in the Extensions view (searching `holtek` or `ht32` also works)
2. Click **Install**
> **Note:** Click **Reload Window** in the prompt at the bottom-right to apply the installation.

<img src="media/3.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

**Option C — From the HT32 panel (updating an existing installation)**

The **Update Extension** section at the bottom of the HT32 panel provides two shortcuts:

| Button | Description |
|--------|-------------|
| **Online Update** | Download and install the latest version from the Marketplace automatically |
| **Install from VSIX** | Manually select a `.vsix` file to install a specific version |

> **Note:** Click **Reload Window** in the prompt at the bottom-right to apply the installation.

---

<br>

## Interface Overview

After installation, the **HT32 icon** appears in the Activity Bar. Click it to open the HT32 panel.

**When no project is open:** shows **Create Project** and **Open Project** buttons, a **View README** link, **Convert a uVision Project** and **Convert HT32-IDE Projects** buttons, and an **Updates** section with **Update Device Packs** (**Online Update**, **Install from Pack Files**) and **Update Extension** (**Online Update**, **Install from VSIX**) shortcuts. If any projects have been opened before, a **Recent Projects** list appears below for quick access.

<img src="media/4.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

**Toolbar buttons (visible when a project is loaded):**

| Button | Action |
|--------|--------|
| Build | Compile |
| Debug | Start Cortex-Debug session via pyOCD or OpenOCD (Flash & Debug or Attach) |
| Clean | Delete the `build/` output directory |
| Download | Download firmware without starting a debug session |
| Erase Flash | Erase the entire chip flash (chip erase) |
| Settings | Open Project Settings |
| Generate Build & Debug Config | Regenerate `tasks.json` and `launch.json` |

The **`···` (More Actions)** menu also contains:

| Item | Action |
|------|--------|
| Create Project | Open the Create Project wizard |
| Open Project | Open a `.ht32vs` project file |
| Open Recent Project... | Pick from previously opened projects |
| Convert uVision Project | Import a Keil `.uvprojx` / `.uvmpw` project |
| Convert HT32-IDE Projects | Import one or more Eclipse CDT `.project` folders |
| Close Project | Close the currently loaded project |

<img src="media/more_actions.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

**Project File Tree** shows source groups for organizing project files.

<img src="media/5-1.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>

Hovering over the root node reveals:

| Button | Action |
|--------|--------|
| **Add New Project** | Run the wizard to create a new sub-project in the same folder |
| **Add Existing Project** | Select a project already converted or created in the same folder |

<br>

## **Right-click menu:**

| Target | Actions |
|--------|---------|
| Tree root (`.ht32vs`) | Rename Project File |
| Sub-project node | Move Up, Move Down, Open Folder in Explorer, Remove Project, Add Group |
| Group | Add New Files, Add Existing Files, Add Group (adds a sub-group under this group), Remove / Delete... |
| File | File Settings (exclude / execute-only / ROM region / execute from RAM), Remove / Delete... |
| Linker file (`.ld`) | Remove / Delete... |

<img src="media/12-1.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>
<img src="media/12-2.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>
---

<br>

## Project File (.ht32vs)

Every HT32 project is associated with a **`.ht32vs` project file** (stored inside `HT32_VSCode/`). This file records which sub-project folders belong to the project and is created automatically after conversion or project creation.

### Opening a project

| Method | Description |
|--------|-------------|
| **Double-click `.ht32vs`** | Double-click a `.ht32vs` file in Explorer — opens the project directly |
| **Open Project** | Browse for a `.ht32vs` file via the welcome screen **Open** button, the `···` menu, or `HT32: Open Project` command |
| **Recent Projects** | Click any entry in the Recent Projects list (shown when no project is open) |

### Managing sub-projects

A `.ht32vs` file can list multiple sub-project folders (e.g. `Project_IAP` and `Project_AP`). All sub-projects must reside in the **same `HT32_VSCode/` folder**.

| Action | How |
|--------|-----|
| **Add New Project** | Hover the root node → **Add New Project** — run the Create Project wizard to add a new sub-project. The **Project Folder** in the wizard is fixed to the currently open project folder and cannot be changed. |
| **Add Existing Project** | Hover the root node → **Add Existing Project** — select a project already converted or created in the same folder |
| **Remove&nbsp;Project** | Right-click a project node → **Remove Project** — removes it from the list (files on disk are not deleted). Not available when only one project remains. |
| **Move Up / Move Down** | Right-click a project node → **Move Up** or **Move Down** — adjusts the sub-project's compilation order in **Build All**. |

When the current project has only **one** sub-project and you add a second, a prompt appears asking for a **multi-project file name** (defaults to the project root folder name). Confirming creates:

<img src="media/5-2.jpg" width="800" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>
<img src="media/5-3.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>

| File | Contents | Description |
|------|----------|-------------|
| `ProjectA.ht32vs` | `{ "projects": ["ProjectA"] }` | Single-project file containing only ProjectA |
| `ProjectB.ht32vs` | `{ "projects": ["ProjectB"] }` | Single-project file containing only ProjectB |
| `MyProject.ht32vs` | `{ "projects": ["ProjectA", "ProjectB"] }` | Multi-project file containing both sub-projects |

#### File structure

```
MyProject/
└── HT32_VSCode/
    ├── ProjectA.ht32vs          ← single-project view
    ├── ProjectB.ht32vs          ← single-project view
    ├── MyProject.ht32vs         ← multi-project view (active)
    ├── ProjectA/
    │   ├── Makefile
    │   └── ...
    └── ProjectB/
        ├── Makefile
        └── ...
```

---

<br>

## Create a New Project

> Requires HT32 FWLib downloaded from the Holtek website.

1. HT32 panel → **Create Project**
2. Follow the wizard steps:

| Step | Content |
|------|---------|
| ① | Select the **HT32 FWLib root folder** |
| ② | Select the **MCU model** |
| ③ | Select output type: **Executable (.elf)** or **Library (.a)** |
| ④ | Enter the **project name** and output folder |

> **Library (.a):** Produces a static library archive instead of an executable. The project starts with a single empty `.c` file — add your source files and implement your library functions.

<img src="media/6.jpg" width="450" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

**Directory Structure**

```
MyProject/                 ← user-named project folder
└── HT32_VSCode/           ← VS Code workspace root
    ├── .vscode/
    │   ├── tasks.json
    │   ├── launch.json
    │   └── settings.json
    ├── <projectName>.ht32vs
    └── <projectName>/     ← named from the project name entered in the wizard
        ├── Makefile
        ├── sources.list
        ├── compile_commands.json
        ├── *.json
        ├── src/           ← user source files
        │   ├── main.c
        │   ├── ht32fxxxx_it.c
        │   ├── system_ht32fxxxx.c
        │   ├── ht32fxxxx_conf.h
        │   └── ht32_op.c
        └── GNU_ARM/       ← generated GCC support files
            ├── startup_ht32fxxxx_gcc_xx.s
            ├── linker.ld
            └── ht32_stack_analysis.c
```

> **Workspace Trust** — If VS Code opens the folder in Restricted Mode, VS Code will show a notification: *"You are in Restricted Mode"* Click **Trust** to enable build and debug.

<img src="media/22.jpg" width="400" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## Convert a Keil uVision Project

1. Click **Convert uVision Project** in the HT32 panel
2. Select the `.uvprojx` (single project) or `.uvmpw` (multi-project workspace) file

For `.uvmpw`, **all sub-projects are converted at once**, each into its own folder named after the `.uvprojx` filename.

**Auto-generated:**
- `Makefile`, linker script (`.ld`), `startup_xxx_gcc.s` (shared files under `GNU_ARM/`)
- `compile_commands.json`, `tasks.json`, `launch.json`, `settings.json`

**`.uvprojx` single-project** — output to `HT32_VSCode/GNU_ARM/` (shared files) + `HT32_VSCode/Project/` (Makefile & metadata)

**`.uvmpw` multi-project** — one folder per sub-project, named from the `.uvprojx` filename (e.g. `Project_IAP.uvprojx` + `Project_AP.uvprojx`):

<img src="media/7.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

```
<ProjectRoot>/
├── MDK_ARMv5/             ← original Keil projects
└── HT32_VSCode/           ← VS Code workspace root
    ├── .vscode/
    │   ├── tasks.json
    │   ├── launch.json
    │   └── settings.json
    ├── GNU_ARM/           ← shared: startup .s, linker script, ht32_op.c, ht32_stack_analysis.c
    ├── Project_IAP/       ← named from uvprojx filename
    │   ├── Makefile
    │   ├── compile_commands.json
    │   └── *.json
    └── Project_AP/
        ├── Makefile
        ├── compile_commands.json
        └── *.json
```

---

<br>

Conversion warnings (e.g. prebuilt `.lib` files that cannot be used with GCC) appear in the VS Code **Problems** panel.

<img src="media/18.jpg" width="600" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

> **Workspace Trust** — If VS Code opens the folder in Restricted Mode, the extension will show a notification: *"This workspace is in Restricted Mode. Please trust the workspace to enable all features."* Click **Trust Workspace** to enable build and debug.

---

<br>

## Convert HT32-IDE Projects

1. Click **Convert HT32-IDE Projects** in the HT32 panel
2. Select one or more project folders containing `.project` / `.cproject` (Eclipse CDT format) — **multiple folders can be selected at once**

Each selected folder is converted into its own folder inside `HT32_VSCode/`, sharing a common `HT32_VSCode/GNU_ARM/` for startup, linker script, and generated C files. The generated folder structure and TreeView organization are identical to a uVision conversion.

> **Workspace Trust** — If VS Code opens the folder in Restricted Mode, the extension will show a notification: *"This workspace is in Restricted Mode. Please trust the workspace to enable all features."* Click **Trust Workspace** to enable build and debug.

---

<br>

## Build

- Click **Build** in the HT32 toolbar, or press **Ctrl+Shift+B**

<img src="media/8.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

For multi-project, clicking **Build**, **Debug**, **Clean**, or **Download** in the toolbar shows a QuickPick to select which sub-project to act on. **Build** and **Clean** also include a **Build All** / **Clean All** option that runs all sub-projects in sequence. The compilation order follows the project order in the Project Tree — use **Move Up / Move Down** (right-click a project node) to adjust it.

<br>

A **Post-Build** command can be configured in Settings to run automatically after a successful build (e.g. CRC calculation). The working directory is `HT32_VSCode/` (`${workspaceFolder}`).

<img src="media/9.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## Clean

- Click **Clean** in the HT32 toolbar, or press **Ctrl+Alt+C**
- Deletes all compiled output under `HT32_VSCode/Project/build/` (or `HT32_VSCode/Project_xxx/build/` for multi-project)

---

<br>

## Download and Debug

> **Cortex-Debug** is a dependency and is installed automatically.

Both Download and Debug run through the same **Debug Server**, selectable in **Settings → Debugger → Debug Server**:

| Debug Server | Description |
|-------------|-------------|
| **PyOCD** (default) | No driver installation needed; installed automatically on first use |
| **OpenOCD** | Bundled; available as an alternative |

> When using J-Link with OpenOCD on Windows, the WinUSB driver is required. pyOCD works with the original factory driver — no driver changes needed.

For all related settings, see [Project Settings → Debugger tab](#debugger-tab).

### Download Firmware

> Requires a supported debug probe connected (CMSIS-DAP / J-Link / ST-Link).

1. Confirm the debug probe is connected and the driver is working
2. Click **Download** in the HT32 toolbar, or press **Ctrl+Alt+D**
3. Firmware is flashed automatically; progress is shown in the Terminal

<img src="media/10.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

### Erase Flash

Erases the entire chip flash without programming new firmware. Useful when the existing firmware is corrupted or you need a clean slate.

1. Confirm the debug probe is connected
2. Click **Erase Flash** in the HT32 toolbar

### Debug

1. Click **Debug** in the HT32 toolbar, or press **Ctrl+Shift+D**
2. The extension compiles, flashes, and starts debugging

### Attach Mode (connect to an already-running target)

Use this when the target board is already running and you don't need to reflash.

1. Confirm the target board is powered and running
2. Press **F5** and select **HT32 PyOCD Attach** (or **HT32 OpenOCD Attach**) from the dropdown

> Attach does not compile or flash — it connects directly to the running target without resetting it.

| Mode | Description |
|------|-------------|
| HT32 PyOCD Debug | Compile → Flash → Start debug session |
| HT32 PyOCD Attach | Connect to running target without flashing |
| HT32 OpenOCD Debug | Compile → Flash → Start debug session |
| HT32 OpenOCD Attach | Connect to running target without flashing |

<img src="media/11.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## Cortex-Debug Operation Guide

Cortex-Debug is the debug interface used by this extension. It provides breakpoint management, variable watching, memory inspection, and peripheral register viewing.

### Debug Toolbar

A floating toolbar appears at the top of the screen when a debug session is active:

| Button | Shortcut | Description |
|--------|----------|-------------|
| Continue / Pause | F5 | When paused: Continue execution to the next breakpoint. When running: Pause execution. **Same button, toggles state** |
| Step Over | F10 | Execute the next line without entering called functions |
| Step Into | F11 | Step into the next function call |
| Step Out | Shift+F11 | Step out of the current function and return to the caller |
| Restart | — | Re-flash and restart the debug session from the beginning |
| Stop | Shift+F5 | Terminate the debug session |

---

<img src="media/23.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### Breakpoints

- **Click** on the left of a line number to set a breakpoint (red dot); click again to remove it
- Cortex-M's FPB unit provides a limited number of hardware breakpoints — **maximum 4** on HT32M0 series. Keep the number of active breakpoints in Flash to 4 or fewer; exceeding this limit may prevent debugging from starting or cause breakpoints not to trigger.
- **Conditional breakpoint**: Right-click the red dot → **Edit Breakpoint** to enter a trigger condition. The expression is evaluated in the **execution context at the breakpoint location** — only variables visible there (locals, globals) can be used. Examples: `count >= 100`, `buf[0] != 0`, `gFlag == 1`
- **Assembly-level breakpoint**: Click the gutter of any instruction in the Disassembly View to set a breakpoint at that instruction address
- **Address-level breakpoint**: Enter a GDB command in the **Debug Console**, e.g. `break *0x08001234`

#### Edit Breakpoint Options

Right-click any breakpoint (red dot) → **Edit Breakpoint** to choose one of four modes:

| Mode | Description |
|------|-------------|
| **Expression** | Breaks only when the condition is true, e.g. `input == 3`, `count >= 100`. In high-frequency code (tight loops, ISRs) the MCU halts on every hit to evaluate the condition, which can slow execution or trigger a Watchdog reset |
| **Hit Count** | Breaks on the Nth hit. Supports `N`, `>= N`, `<= N`, `< N`, `> N` |
| **Log Message** | Prints a fixed string to the Debug Console (`{}` variable interpolation is not supported). The MCU still briefly halts to output the message, so timing is affected |
| **Wait for Breakpoint** | Not supported by Cortex-Debug — has no effect |

> The last mode set takes precedence — a later setting overrides the earlier one.

---

#### Data Breakpoints (Watchpoints)

Right-click any local or global variable in the **VARIABLES** panel to set a data access breakpoint:

| Option | Description |
|--------|-------------|
| **Break on Value Read** | Breaks when the variable is read |
| **Break on Value Change** | Breaks when the variable is written and its value changes |
| **Break on Value Access** | Breaks on any read or write |

<img src="media/24.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### Watch

The **WATCH** section in the Run & Debug panel lets you monitor any expression:

1. Click **＋**
2. Enter a variable name or C expression (see examples below)
3. Values update automatically each time the debugger halts

**Common expression examples:**

| Expression | Description |
|------------|-------------|
| `myVar` | A plain variable |
| `buf[3]` | 4th element of an array |
| `ptr->field` | Member via pointer |
| `*(uint32_t*)0x20000000` | Read a value at a specific memory address |
| `sizeof(myStruct)` | Byte size of a type or variable |

<img src="media/25-1.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

**Switch display format (format specifier suffix):**

When adding or editing an expression in the **WATCH** panel, append a comma and a format character after the variable name:

| Format | Syntax |
|--------|--------|
| Hexadecimal | `var,h` or `var,x` |
| Binary | `var,b` (some GDB versions support `var,t`) |
| Decimal | `var,d` |

<img src="media/25-2.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### Memory View

**MEMORY** is a tab in the bottom panel (alongside Terminal and Problems). If it is not visible, right-click anywhere on the bottom panel tab bar and check **MEMORY** in the list.

<img src="media/26-1.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

Click **＋** in the **MEMORY** panel to add a memory window. Two input boxes appear in sequence **at the top of the VS Code window**:

| Step | Prompt | Input | Example |
|------|--------|-------|---------|
| ① | Enter address to watch | Start address (hex) | `0x20000000` |
| ② | Enter a hex/dec constant or a C-expression for size | Number of bytes to display | `256`, `0x100`, `sizeof(myBuf)` |

> **Note:** The second prompt asks for the **display length** (how many bytes to show), not a second address.  
> You can enter a decimal (`256`), hex (`0x100`), or a C-expression (`sizeof(myBuf)`, `MY_BUF_SIZE`) — Cortex-Debug evaluates the expression via the debugger to determine the display range.

<img src="media/26-2.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

**Switch display format:** Use the toolbar above the Memory View to change data width:

| Button | Format | Description |
|--------|--------|-------------|
| `1` | Byte | 8-bit per cell |
| `2` | HWord | 16-bit per cell |
| `4` | Word | 32-bit per cell |
| `8` | DWord | 64-bit per cell |


<img src="media/26-3.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">


**Remove a memory window:** Click the **×** next to the Memory View title.

<img src="media/26-4.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### Peripherals

The **PERIPHERALS** panel lists all MCU peripheral registers based on the SVD file. Expand any IP node to read its register values in real time.

#### Read failure when IP clock is not yet enabled

When you expand an IP node, Cortex-Debug immediately tries to read all of its registers. If the firmware has not yet enabled the clock for that IP, the hardware denies the access and the Output panel shows:

```
Read memory error: Unable to read memory. (from data-read-memory-bytes "0x4xxxxxxx" 32)
```

**Cause:** Every HT32 IP has an independent APB/AHB clock gate. While the clock is off, the memory-mapped registers of that IP cannot be read.

**Fix:** Make sure the firmware has enabled the IP clock before expanding the node.

<img src="media/27.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### Call Stack

The **CALL STACK** panel shows the current function call chain. Click any frame to jump to that location in the editor and inspect its local variables.

<img src="media/28.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### Disassembly

The Disassembly View shows assembly instructions at the current PC position. It can be opened from two places:

- **Code editor**: Right-click anywhere in source code → **Open Disassembly View**
- **Call Stack panel**: Right-click any stack frame → **Open Disassembly View**

> **Important:** Regardless of where you open it from, the Disassembly View always jumps to the **current PC position** — not to the location you right-clicked.

Use **Step Into** (F11) to step at the assembly instruction level.

<img src="media/29.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## Stack Usage Analysis

The **HT32 Stack Usage Analysis** panel (in the Run & Debug view) updates automatically every time the debugger halts (breakpoint, step, manual pause). It is the GCC/OpenOCD equivalent of Keil's stack analysis window.

### Panel rows

| Row | Description |
|-----|-------------|
| **Target** | ELF filename (output name) |
| **Stack Top Addr (Start)** | Top of the stack region (highest address) |
| **Stack Bottom Addr (End/Limit)** | Bottom of the stack region (stack limit) |
| **Stack Size** | Total stack size |
| **Current Usage** | Stack bytes in use at the last debugger halt |
| **Peak Usage** | Highest stack usage recorded (requires watermark setup — see below) |
| **Peak Addr** | Address where peak usage was recorded |

<img src="media/21.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

### Enabling peak (watermark) tracking

By default, **Peak Usage** shows a reminder to enable watermark tracking. To display actual peak values:

1. Set `HTCFG_STACK_USAGE_ANALYSIS` to `1` in `ht32f5xxxx_conf.h` (or `ht32f1xxxx_conf.h`); for 49x series, add this define manually to the project conf.h
2. Call `StackUsageAnalysisInit(0)` once at startup (before the RTOS scheduler or main loop)

```c
#include "ht32_stack_analysis.h"

int main(void) {
    StackUsageAnalysisInit(0);   // fills unused stack with a known pattern for watermark tracking
    // ... rest of init
}
```

Without both steps the **Peak Usage** row shows a reminder instead of a value.

---

<br>

## Project Settings

Open via the **[Settings]** button in the HT32 toolbar. The panel has four tabs.

### Compiler Tab

| Setting | Options |
|---------|---------|
| Optimization | `-O0` / `-O1` / `-O2` / `-O3` / `-Os` (default) / `-Og` |
| Debug Info | `-g3` (default, full debug) / `-g` (standard) / `-g1` (line numbers only) / `-g0` (none, for release) |
| Float ABI | `soft` (M0/M3) / `softfp` / `hard` (M4F) |
| FPU | `none` / `fpv4-sp-d16` (M4F) / `fpv5-sp-d16` (M7) / `fpv5-d16` (M7) |
| LTO | Enable `-flto` |
| C Defines | Preprocessor defines written to `defines.list` — auto-populated at conversion; add extra defines here |
| ASM Defines | Assembler preprocessor defines written to `adefines.list` — auto-populated at conversion; add extra defines here |
| Include Paths | All `-I` paths written to `includes.list` — auto-populated at conversion; add extra paths here |
| Extra CFLAGS | Additional compiler flags, e.g. `-DDEBUG` |

<img src="media/15-1.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">
<img src="media/15-2.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

### Linker Tab

| Setting | Options |
|---------|---------|
| Dead Code Elimination | Enable `-ffunction-sections -fdata-sections -Wl,--gc-sections` (default: on) — removes unused functions and data at link time |
| C Runtime Library | `nano` (newlib-nano) / `nosys` (no syscalls) — can combine both |
| printf float | Enable floating-point printf (`-u _printf_float`) |
| scanf float | Enable floating-point scanf (`-u _scanf_float`) |
| Libraries (-l) | Library names to link. Enter the name without the `lib` prefix, e.g. `MyDSP` → GCC looks for `libMyDSP.a` in the search paths. To add a prebuilt `.a` file directly (bypassing search paths), right-click a group in the TreeView and choose **Add Files to Group**. |
| Search Paths (-L) | Directories where GCC looks for libraries (`-L"dir"`). Add the folder containing your `.a` files here, then reference the library by name in Libraries (-l) above. |
| Extra LDFLAGS | Additional flags passed directly to the linker. Common examples: `-Wl,--wrap=FunctionName` (intercept/replace a function), `-Wl,--defsym=__heap_size=0x400` (override a linker symbol). See the [GNU ld manual](https://sourceware.org/binutils/docs/ld/) for all available options. |
| Linker Scripts | Linker script paths relative to the build directory |

<img src="media/15-3.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

### Debugger Tab

#### Debugger

| Setting | Description |
|---------|-------------|
| **Debug Server** | **`PyOCD`** (default) / `OpenOCD` |
| Debug Interface | `CMSIS-DAP` (e-Link32) / `J-Link` / `ST-Link` |
| Adapter Serial | Specify probe serial (blank = auto) |
| Adapter Speed | Transfer rate in kHz (blank = interface default) |
| Debug Level | 1–4 = increasing verbosity (default 1) |
| DFP Path | Custom DFP path for SVD auto-detection |
| SVD File | Peripheral register SVD file (blank = auto-detect) |

<img src="media/16-1jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

#### Flash Loaders

| Setting | Description |
|---------|-------------|
| Erase Mode | `erase_sector` (default) / `erase_chip` |
| Reset After Download | Reset and run MCU after flash download (default: on); uncheck to leave MCU halted |
| Verify After Flash Write | (OpenOCD only) Read back flash contents after programming and verify they match the firmware (default: off) |
| Smart Flash | (PyOCD only) Skip unchanged pages for faster repeated download |
| RAM for Algorithm | Override the RAM address and size used by the flash programming algorithm; leave blank to use device defaults |
| Extra Loader | Add extra flash loaders (e.g. SPI Flash) |

<img src="media/16-2.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

> When using J-Link with OpenOCD on Windows, the WinUSB driver is required. After switching, SEGGER tools (Keil, J-Flash) will no longer recognize J-Link; reinstall SEGGER J-Link Software to restore. pyOCD works with the original factory driver — no driver changes needed.

#### MCU Debug Control Register

HT32 MCUs have a debug control register that controls peripheral behavior when the CPU is halted at a breakpoint. The options shown below are for the standard series; different series have different options.

| Setting | Description |
|---------|-------------|
| **Configure MCU Debug Control Register** | Master switch. When checked, the register is written on every debug connect. When unchecked, the register is not touched (equivalent to Keil DebugSupport.ini default `if(0)`). Default: **on** |
| WDT Debug Mode Enable (DBWDT) | Freeze the WDT counter while the CPU is halted. Prevents watchdog resets during breakpoint debugging. **Recommended when using software breakpoints in RAM.** Default: **on** |
| Debug Sleep Mode (DBSLP) | Keep LDO/FCLK/HCLK active in Sleep mode during debug halt |
| Debug Deep-Sleep Mode 1 (DBDSLP1) | Keep LDO/FCLK/HCLK active in Deep-Sleep 1 mode during debug halt |
| Debug Deep-Sleep Mode 2 (DBDSLP2) | Keep LDO/FCLK/HCLK active in Deep-Sleep 2 mode during debug halt |
| Debug Power-Down Mode (DBPD) | Keep LDO/FCLK/HCLK active in Power-Down mode during debug halt |

<img src="media/16-3.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

### Build Tab

| Setting | Description |
|---------|-------------|
| Output Filename | Custom output filename for the generated `.elf` / `.a` (leave empty to keep the converted name) |
| Post-Build Command | Command to run after a successful build (working dir: `${workspaceFolder}` = `HT32_VSCode/`) |

<img src="media/15-4.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

<br>

### Common Tab

Settings here are machine-wide and saved to VS Code User Settings.

| Setting | Description |
|---------|-------------|
| Build Before Debug (F5) | When unchecked, F5 flashes and starts the debugger without rebuilding (default: checked) |
| GCC Path | `arm-none-eabi-gcc` path (blank = auto-detect) |
| OpenOCD Path | OpenOCD path (blank = use bundled OpenOCD) |
| Verbose Log | Enable verbose debug logging in the HT32 output channel (for troubleshooting only) |

<img src="media/15-5.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## Configuration Wizard

**Holtek HT32 Configuration Wizard** is a dependency extension, installed automatically alongside the Holtek HT32 VS Code Extension. It provides a visual editor for HT32 firmware configuration files, compatible with Keil MDK Configuration Wizard syntax.

**Supported files:**

| File | Purpose |
|------|---------|
| `ht32fxxxx_conf.h` | Retarget (printf/scanf port, baudrate, library enable) |
| `system_ht32fxxxx_NN.c` | Clock (PLL, HSE/HSI, HCLK, WDT) |
| `ht32fxxxx_NN_usbdconf.h` | USB endpoint configuration |
| `startup_ht32fxxxx_NN.s` | Stack and heap size |

**How to open:**

- **Editor title button (recommended):** Open a supported `.h` / `.c` / `.s` file, then click the **Open in Holtek Configuration Wizard** button in the editor title bar. Click **Reopen as source file** to switch back to text editing.

<img src="media/20.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

- **Right-click menu:** Right-click the file in the VS Code Explorer panel → **Open in Holtek Configuration Wizard**
- **Command Palette:** `Ctrl+Shift+P` → **HT32: Open in Holtek Configuration Wizard**

**Control types:**

| Type | Description |
|------|-------------|
| Checkbox (`<q>`) | Toggle on/off |
| Dropdown (`<o>` with options) | Select from predefined list |
| Number (`<o>` with range) | Enter value within allowed range |
| Enable Section (`<e>`) | Master switch that enables/disables a group of settings |
| Heading (`<h>`) | Collapsible group |

---

<br>

## Code Intelligence (C/C++ Extension)

After conversion or project creation, C/C++ IntelliSense is automatically configured for all project files. In a multi-project workspace, switching to a different project in the tree updates IntelliSense to use that project's compiler flags and include paths.

<img src="media/13.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">
<img src="media/14.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">


---

<br>

## Commands (Ctrl+Shift+P → "HT32")

| Command | Description |
|---------|-------------|
| `HT32: Create Project` | Open Create Project wizard |
| `HT32: Open Project` | Browse for and open a `.ht32vs` project file |
| `HT32: Convert uVision Project` | Import Keil `.uvprojx` / `.uvmpw` |
| `HT32: Convert HT32-IDE Projects` | Import Eclipse CDT `.project` |
| `HT32: Build` | Run build task |
| `HT32: Download` | Download firmware |
| `HT32: Erase Flash` | Erase the entire chip flash (chip erase) |
| `HT32: Debug` | Start debug session |
| `HT32: Clean` | Clean build output |
| `HT32: Open Settings` | Open Project Settings |
| `HT32: Generate Build & Debug Config` | Regenerate `tasks.json` and `launch.json` |
| `HT32: Regenerate compile_commands.json` | Regenerate `compile_commands.json` for C/C++ IntelliSense; in multi-project workspaces shows a QuickPick to select one project or **All Projects** |
| `HT32: Regenerate Makefile` | Regenerate `Makefile` from `project.meta.json`; in multi-project workspaces shows a QuickPick to select one project or **All Projects** |
| `HT32: Close Project` | Close the currently loaded project |
| `HT32: Clear Recent Projects` | Clear the Recent Projects list |
| `HT32: Refresh Stack Usage` | Manually refresh the Stack Usage Analysis panel |
| `HT32: Update Extension (Online)` | Check the VS Code Marketplace for a newer version and install it automatically |
| `HT32: Install Extension from VSIX` | Open a file picker to install a local `.vsix` package |
| `HT32: Update Device Packs (Online)` | Download and install missing DFP packs from Holtek's official website |
| `HT32: Install Device Pack from File` | Open a file picker to install one or more local `.pack` files |

> **Note:** Device Packs add support for MCUs that pyocd does not recognize out of the box. This only affects **pyocd**-based debug sessions — OpenOCD uses its own built-in scripts and is not affected by pack installation.

---

<br>

## Third-Party Licenses

See `THIRD_PARTY_LICENSES.md` for license information for bundled and auto-installed components.

---

<br>

## License

Proprietary — see `LICENSE`


