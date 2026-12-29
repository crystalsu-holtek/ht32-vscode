[English](https://ht32-holtek.github.io/ht32-vscode/) | [繁體中文](https://ht32-holtek.github.io/ht32-vscode/README_TRAD) | [简体中文](https://ht32-holtek.github.io/ht32-vscode/README_SIMP)

# Holtek HT32 VS Code Extension

Holtek HT32 系列 Cortex-M 微控制器（M0+/M3/M4）专用 VS Code 扩展。支持导入 Keil uVision 与 HT32-IDE 项目，或从头创建新项目，并通过 **pyOCD**（默认）或内置 OpenOCD 实现一键编译、烧录与调试。

---

<br>

## 功能简介

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/overview.jpg" width="800" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

| # | 区域 | 说明 |
|---|------|------|
| **1** | HT32 活动栏图标 | 点击打开 HT32 面板 |
| **2** | 项目文件树 | 源代码组：右键可添加/移除文件与组 |
| **3** | 工具栏 | 快速操作按钮：**编译**、**清理**、**烧录**、**调试**、**打开设置** 等<br>工具栏最右侧的 **`···`（更多操作）** 按钮内含 **新建项目**、**打开项目**、**打开最近的项目...**、**转换 uVision 项目**、**转换 HT32-IDE 项目** 与 **关闭项目** |
| **4** | 编辑器 | 主代码编辑区：显示任何打开中的源文件 |
| **5** | Configuration Wizard 控件 | 打开含有 Configuration Wizard 语法的文件时出现于右上角<br>**预览图标**：可直接打开可视化向导<br>**Text Editor ▼** 下拉菜单：可切换文字编辑器与向导视图 |
| **6** | 底部面板 | **Problems**：编译错误与警告<br>**Output**：扩展与调试器 log<br>**Debug Console**：调试输出<br>**Terminal**：Make 编译的原始输出 |

---

<br>

## 功能特色

| 功能 | 说明 |
|------|------|
| **创建新项目** | 向导式项目生成器，支持 HT32 FWLib（标准系列与 49x 系列） |
| **导入 uVision** | 导入 Keil `.uvprojx` / `.uvmpw` 项目；支持单项目与多项目工作区 |
| **导入 HT32-IDE** | 导入一个或多个 Eclipse CDT `.project`/`.cproject` 项目文件夹 |
| **编译 / 清理** | 一键或工具栏按钮；支持复合式构建后任务 |
| **烧录 / 清除 Flash** | 通过 pyOCD 或内置 OpenOCD 烧录固件或清除整颗 Flash；支持 CMSIS-DAP（e-Link32）、J-Link、ST-Link |
| **调试** | Cortex-Debug + pyOCD（默认）或内置 OpenOCD；支持 Flash & Debug 或 Attach 模式 |
| **堆栈使用分析** | 调试期间实时显示堆栈用量；支持峰值水印追踪 |
| **项目设置** | 提供编译器标志、链接器选项、调试接口、构建后命令的 WebView 设置面板 |
| **项目文件树** | 源代码组视图，支持添加/移除文件与组；支持多项目 |
| **设置向导** | HT32 配置文件可视化编辑器（`conf.h`、`usbdconf.h`、`startup.s`），兼容 Keil 向导语法 |
| **Code Intelligence (C/C++)** | 通过 Microsoft C/C++ extension 自动配置 IntelliSense：每个项目独立的 include 路径、定义与编译器标志 |
| **设备套件管理** | 自动下载并安装 HT32 DFP 套件以支持 pyOCD；启动时自动检查更新 |
| **最近的项目** | 快速访问最近打开的项目 |

---

<br>

## 安装需求

| 项目 | 说明 |
|------|------|
| 操作系统 | Windows x64 |
| VS Code | 1.107.0 以上 |
| 调试器 | Holtek e-Link32 Pro / Lite；支持 J-Link、ST-Link |
| FWLib | 需要 |

> **OpenOCD**：已内置<br>
> **pyOCD**：首次使用时自动安装<br>
> **GCC 工具链**：扩展启动时自动检测；找不到时通过 winget 自动安装（**需 GCC 8 以上**）<br>
> **依赖扩展**：安装时自动一并安装 **Cortex-Debug**（调试接口）与 **Holtek HT32 Configuration Wizard**（[设置向导](https://marketplace.visualstudio.com/items?itemName=holtek.ht32-config-vscode)）。

> 💡 **提示：** 当 VS Code 在**右下角**弹出通知询问是否安装缺少的组件（扩展、GCC 工具链、pyOCD），请点选 **Install**。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/install_tip.jpg" width="800" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## 安装扩展

**方法一：从 .vsix 安装**

1. VS Code → 扩展 → `...` → **Install from VSIX...**
2. 选取 `ht32-vscode-x.x.x.vsix`
> **注意：** 安装完成后请点选右下角提示的 **Reload Window** 重新加载窗口。

> **注意：** VS Code 会自动从 Marketplace 寻找并安装扩展的依赖包。
> 若依赖包尚未发布至 Marketplace，安装将会失败。

<table><tr>
<td><img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/1.jpg" width="350" style="border:1px solid #ccc; border-radius:4px; padding:3px;"></td>
<td><img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/2.jpg" width="350" style="border:1px solid #ccc; border-radius:4px; padding:3px;"></td>
</tr></table>

---

<br>

**方法二：从 Marketplace 安装**

1. 扩展搜索栏输入 `Holtek HT32 VS Code Extension`（或直接搜索 `holtek` / `ht32` 即可找到）
2. 点击 **Install**
> **注意：** 安装完成后请点选右下角提示的 **Reload Window** 重新加载窗口。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/3.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

**方法三：从 HT32 面板更新（已安装旧版时）**

HT32 面板下方的**更新扩展**区块提供两个入口：

| 按钮 | 说明 |
|------|------|
| **在线更新** | 自动从 Marketplace 下载最新版本并安装 |
| **从 VSIX 安装** | 手动选取 `.vsix` 文件安装指定版本 |

> **注意：** 安装完成后请点选右下角提示的 **Reload Window** 重新加载窗口。

---

<br>

## 界面介绍

安装后，左侧**活动栏**出现 **HT32 图标**，点击展开 HT32 面板。

**项目未打开时**，主画面依次显示创建与打开项目的按钮、查看说明文档的链接、转换 uVision 与 HT32-IDE 项目的按钮，以及更新设备套件（在线更新、从 Pack 文件安装）与更新扩展（在线更新、从 VSIX 安装）的快速入口。若曾打开过项目，下方会列出最近打开列表，点击即可直接打开。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/4-s.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

**工具栏按钮（项目加载后显示）：**

| 按钮 | 功能 |
|------|------|
| 编译 | 编译 |
| 调试 | 通过 pyOCD 或 OpenOCD 启动 Cortex-Debug 调试（Flash & Debug 或 Attach 模式） |
| 清理 | 删除 `build/` 输出目录 |
| 烧录 | 烧录固件（不启动调试） |
| 清除 Flash | 清除整颗芯片的 Flash |
| 打开设置 | 打开项目设置 |
| 生成编译与调试配置 | 重新生成 `tasks.json` 与 `launch.json` |

**`···`（更多操作）** 菜单另外包含：

| 项目 | 功能 |
|------|------|
| 新建项目 | 打开创建项目向导 |
| 打开项目 | 打开 `.ht32vs` 项目文件 |
| 打开最近的项目... | 从曾打开过的项目中选取 |
| 转换 uVision 项目 | 导入 Keil `.uvprojx` / `.uvmpw` 项目 |
| 转换 HT32-IDE 项目 | 导入一个或多个 Eclipse CDT `.project` 文件夹 |
| 关闭项目 | 关闭当前加载的项目 |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/more_actions-s.jpg" width="400" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

**项目文件树**显示源代码组结构，方便管理项目文件。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/5-1.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>

将鼠标移至根节点即可显示两个按钮：**添加新子项目** 与 **添加现有子项目**：

| 按钮 | 功能 |
|------|------|
| **添加新子项目** | 执行向导，在同一文件夹创建新子项目 |
| **添加现有子项目** | 从同一文件夹选取已转换或创建的项目 |

<br>

## 右键菜单

| 对象 | 操作 |
|------|------|
| 树状根节点（`.ht32vs`） | 重命名项目文件 |
| 子项目节点 | 上移、下移、在资源管理器中打开文件夹、移除项目（从列表移除）、添加组 |
| 组 | 新建文件、加入现有文件、添加组（在此组下添加子组）、移除 / 删除... |
| 文件 | 文件设置...（排除编译 / 仅执行 / ROM 区域 / 从 RAM 执行）、移除 / 删除... |
| Linker 文件（`.ld`） | 移除 / 删除... |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/12-1-s.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>
<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/12-2-s.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>
---

<br>

## 项目文件（.ht32vs）

每个 HT32 项目都会对应一个 **`.ht32vs` 项目文件**（保存在 `HT32_VSCode/` 内）。此文件记录此项目包含哪些子项目目录，在转换或创建项目后自动生成。

### 打开项目

| 方式 | 说明 |
|------|------|
| **双击 `.ht32vs`** | 在文件管理器双击 `.ht32vs` 文件，直接打开项目 |
| **打开项目** | 通过欢迎画面的 **打开项目** 按钮、`···` 菜单或 `HT32: 打开项目` 命令浏览并打开 `.ht32vs` 项目文件 |
| **最近的项目** | 点击最近打开列表中的任一项目（项目未打开时显示） |

### 管理子项目

一个 `.ht32vs` 可包含多个子项目目录（例如 `Project_IAP` 与 `Project_AP`），可随时添加或移除。所有子项目必须位于**同一个 `HT32_VSCode/` 文件夹**下。

| 操作 | 方式 |
|------|------|
| **添加子项目（新建）** | 将鼠标移至根节点 → **添加新子项目** — 执行创建项目向导，添加子项目。向导中的**项目文件夹**固定为当前已打开的项目文件夹，无法更改。 |
| **添加子项目（现有）** | 将鼠标移至根节点 → **添加现有子项目** — 从同一文件夹中选取已转换或创建的项目 |
| **移除子项目** | 在项目节点右键 → **移除项目**，从列表中移除（磁盘上的文件不会删除）。仅剩一个子项目时无法执行。 |
| **上移 / 下移** | 在项目节点右键 → **上移** 或 **下移**，调整子项目在 **全部编译** 时的编译顺序。 |

当前只有**一个**子项目，添加第二个时将提示输入**多项目文件名**（默认为项目根目录名称）。确认后生成：

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/5-2-s.jpg" width="800" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>
<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/5-3-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;"><br>

| 文件 | 内容 | 说明 |
|------|------|------|
| `ProjectA.ht32vs` | `{ "projects": ["ProjectA"] }` | 仅包含 ProjectA 的单一项目文件 |
| `ProjectB.ht32vs` | `{ "projects": ["ProjectB"] }` | 仅包含 ProjectB 的单一项目文件 |
| `MyProject.ht32vs` | `{ "projects": ["ProjectA", "ProjectB"] }` | 包含两个子项目的多项目文件 |

#### 目录结构

```
MyProject/
└── HT32_VSCode/
    ├── ProjectA.ht32vs          ← 单一项目视图
    ├── ProjectB.ht32vs          ← 单一项目视图
    ├── MyProject.ht32vs         ← 多项目视图（使用中）
    ├── ProjectA/
    │   ├── Makefile
    │   └── ...
    └── ProjectB/
        ├── Makefile
        └── ...
```

---

<br>

## 创建新项目

> 使用前请先从 Holtek 官网下载并准备好 HT32 FWLib。

1. HT32 面板 → **新建项目**
2. 按向导步骤选择：

| 步骤 | 内容 |
|------|------|
| ① | 选择 **HT32 FWLib 根目录** |
| ② | 选择 **MCU 型号** |
| ③ | 选择输出类型：**可执行文件 (.elf)** 或 **库文件 (.a)** |
| ④ | 输入**项目名称**和保存位置 |

> **库文件 (.a)：** 生成静态库而非可执行文件。创建后只有一个空的 `.c` 文件作为起点——加入你的源代码并实现库内容即可。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/6-s.jpg" width="450" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

<br>

**目录结构**

```
MyProject/                 ← 用户命名的项目文件夹
└── HT32_VSCode/           ← VS Code workspace root
    ├── .vscode/
    │   ├── tasks.json
    │   ├── launch.json
    │   └── settings.json
    ├── <projectName>.ht32vs
    └── <projectName>/     ← 名称来自向导中输入的项目名称
        ├── Makefile
        ├── sources.list
        ├── compile_commands.json
        ├── *.json
        ├── src/           ← 用户源代码
        │   ├── main.c
        │   ├── ht32fxxxx_it.c
        │   ├── system_ht32fxxxx.c
        │   ├── ht32fxxxx_conf.h
        │   └── ht32_op.c
        └── GNU_ARM/       ← 自动生成的 GCC 支持文件
            ├── startup_ht32fxxxx_gcc_xx.s
            ├── linker.ld
            └── ht32_stack_analysis.c
```

> **注意：工作区信任** — 若 VS Code 以受限模式打开文件夹，将显示通知：*「You are in Restricted Mode」*，请点选 **Trust** 以启用编译与调试功能。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/22.jpg" width="400" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## 导入 Keil uVision 项目

1. HT32 面板 → **转换 uVision 项目**
2. 选取 `.uvprojx`（单一项目）或 `.uvmpw`（多项目）

`.uvmpw` 可**一次转换所有子项目**，每个子项目各生成一个独立的目录，目录名称即为 `.uvprojx` 的文件名。

**自动生成：**

- `Makefile`、链接脚本（`.ld`）、`startup_xxx_gcc.s`（共用文件位于 `GNU_ARM/`）
- `compile_commands.json`、`tasks.json`、`launch.json`、`settings.json`

**`.uvprojx` 单一项目** — 共用文件输出至 `HT32_VSCode/GNU_ARM/`；Makefile 与元数据输出至 `HT32_VSCode/Project/`

**`.uvmpw` 多项目** — 每个子项目各一个目录，目录名称取自 `.uvprojx` 文件名（例如 `Project_IAP.uvprojx` + `Project_AP.uvprojx`）：

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/7.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

```
<ProjectRoot>/
├── MDK_ARMv5/             ← 原始 Keil 项目
└── HT32_VSCode/           ← VS Code workspace root
    ├── .vscode/
    │   ├── tasks.json
    │   ├── launch.json
    │   └── settings.json
    ├── GNU_ARM/           ← 共用：startup .s、链接脚本、ht32_op.c、ht32_stack_analysis.c
    ├── Project_IAP/       ← 取自 uvprojx 文件名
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

**转换警告**（如 Keil 预编译 `.lib` 无法用于 GCC 工具链）会显示在 VS Code **问题（Problems）**面板中。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/18-s.jpg" width="600" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

> **工作区信任** — 若 VS Code 以受限模式打开文件夹，扩展将显示通知：*「This workspace is in Restricted Mode. Please trust the workspace to enable all features.」*，请点选 **Trust Workspace** 以启用编译与调试功能。

---

<br>

## 导入 HT32-IDE 项目

1. HT32 面板 → **转换 HT32-IDE 项目**
2. 选取一个或多个包含 `.project` / `.cproject` 的**项目文件夹**

每个选取的文件夹各自转换为 `HT32_VSCode/` 内的独立目录，共用 `HT32_VSCode/GNU_ARM/` 存放 startup、链接脚本与自动生成的 C 文件。生成的目录结构及**项目树**组织方式，与导入 uVision 项目相同。

> **工作区信任** — 若 VS Code 以受限模式打开文件夹，扩展将显示通知：*「This workspace is in Restricted Mode. Please trust the workspace to enable all features.」*，请点选 **Trust Workspace** 以启用编译与调试功能。

---

<br>

## 构建

- 点击工具栏的 **编译**
- 或按 `Ctrl+Shift+B`（直接执行默认构建任务 **Build (make)**）

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/8.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

多项目时，工具栏的 **编译**、**调试**、**清理**、**烧录** 按钮会弹出**快速选取列表**让用户选择要操作哪个子项目。**编译** 与 **清理** 另有 **全部编译** / **全部清理** 选项，可依次处理所有子项目。编译顺序与**项目树**的排列顺序相同，可在项目节点上右键 **上移 / 下移** 调整。

<br>

也可在「项目设置」中设置**构建后**命令，编译成功后自动执行（例如 CRC 计算）。构建后命令的工作目录为 `HT32_VSCode/`（`${workspaceFolder}`）。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/9-s.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## 清除

- 点击工具栏的 **清理**，或按 **Ctrl+Alt+C**
- 删除 `HT32_VSCode/Project/build/`（或 `HT32_VSCode/Project_xxx/build/`）目录下所有编译输出

---

<br>

## 烧录与调试

> **Cortex-Debug** 为依赖包，安装本扩展时会自动一并安装。

烧录与调试皆通过同一**除错服务器**执行，可在**设置 → 调试器 → 除错服务器** 切换：

| 除错服务器 | 说明 |
|-----------|------|
| **PyOCD**（默认） | 免安装驱动；首次使用时自动安装 |
| **OpenOCD** | 已内置；可作为备选方案 |

> 若使用 J-Link 搭配 OpenOCD，Windows 需将驱动更换为 WinUSB；搭配 pyOCD 则保留原厂驱动即可。

所有相关设置详见「[项目设置 → 调试器 选项卡](#调试器-选项卡)」。

### 烧录固件

> 需要连接支持的调试器（CMSIS-DAP / J-Link / ST-Link）

1. 确认调试器已连接并驱动正常
2. 点击工具栏的 **烧录**，或按 **Ctrl+Alt+D**
3. 固件自动烧录，终端显示进度

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/10-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

### 清除 Flash

清除整颗芯片的 Flash，不烧录新固件。适用于现有固件损坏或需要完全清除的情况。

1. 确认调试器已连接
2. 点击工具栏的 **清除 Flash**

### 调试

1. 点击工具栏的 **调试**
2. 自动编译、烧录，并开始调试

### 附接到运行中的目标

适用于目标板已经在运行（不需要重新烧录）的情况，例如观察特定状态下的程序行为。

1. 确认目标板已上电并运行
2. 按 **F5** 或打开**运行和调试**（Ctrl+Shift+D）
3. 从下拉菜单选择 **HT32 PyOCD Attach**（或 **HT32 OpenOCD Attach**）

> 附加模式不会编译也不会烧录，直接附接到运行中的目标，不会重置目标。

| 模式 | 说明 |
|------|------|
| HT32 PyOCD Debug | 编译→烧录→启动调试 |
| HT32 PyOCD Attach | 不烧录，直接附接到运行中的目标 |
| HT32 OpenOCD Debug | 编译→烧录→启动调试 |
| HT32 OpenOCD Attach | 不烧录，直接附接到运行中的目标 |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/11.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## Cortex-Debug 操作说明

Cortex-Debug 是本扩充功能的调试接口，负责提供中断点管理、变量观察、内存窗口与外设寄存器查看等功能。

### 调试工具栏

调试启动后，画面上方出现浮动工具栏：

| 按钮 | 快捷键 | 说明 |
|------|--------|------|
| 继续／暂停 | F5 | 程序暂停时切换为「继续」（继续执行至下一中断点）；运行中时切换为「暂停」（手动暂停），**同一按钮切换** |
| 不进入 | F10 | 执行下一行，不进入调用的函数内部 |
| 进入 | F11 | 进入下一个函数内部 |
| 跳出 | Shift+F11 | 跳出当前函数，返回调用端 |
| 重新开始 | — | 重新烧录并从头开始调试 |
| 停止 | Shift+F5 | 停止调试会话 |

---

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/23-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### 中断点

- 在程序代码行号左侧**点一下**，出现红点即为设定中断点；再点一下取消
- Cortex-M 的 FPB 单元硬件中断点数量有限，HT32M0 系列**最多 4 个**。Flash 中的活动中断点请保持在 4 个以内，超过上限可能导致调试无法启动，或中断点无法触发。
- **条件中断点**：在红点上按右键 → **Edit Breakpoint**，可输入触发条件；条件式在**该中断点位置的执行上下文**中求值，只能使用在该处可见的变量（局部变量、全局变量）。例如：`count >= 100`、`buf[0] != 0`、`gFlag == 1`
- **汇编层级中断点**：在反汇编窗口的指令左侧边栏点击，可在该指令地址设定中断点
- **地址层级中断点**：在 **Debug Console** 输入 GDB 指令，例如 `break *0x08001234`

#### Edit Breakpoint 选项

在任意中断点红点上**按右键 → Edit Breakpoint**，可选择以下四种模式：

| 模式 | 说明 |
|------|------|
| **运算式（Expression）** | 条件成立时才停下，例如 `input == 3`、`count >= 100`。在高频代码（紧密循环、ISR）中每次都会暂停读值，可能拖慢执行或触发 Watchdog |
| **叫用次数（Hit Count）** | 第 N 次执行到此行才停，支持 `N`、`>= N`、`<= N`、`< N`、`> N` |
| **记录消息（Log Message）** | 在 Debug Console 打印一行固定文字（不支持 `{}` 变量展开）。底层仍会短暂暂停 MCU，仍影响时序 |
| **等待中断点（Wait for Breakpoint）** | Cortex-Debug 不支持，设定后无效 |

> 各模式以**最后设定的为主**，后设的会覆盖前设的。

---

#### 数据中断点（Watchpoint）

在左侧 **VARIABLES** 面板的局部变量或全局变量上**按右键**，可设定数据访问中断点：

| 选项 | 说明 |
|------|------|
| **Break on Value Read** | 该变量被读取时中断 |
| **Break on Value Change** | 该变量的值被写入且改变时中断 |
| **Break on Value Access** | 读取或写入时皆中断 |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/24-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### 变量观察

左侧**运行和调试**面板的 **[监视]** 区块可监视任意表达式：

1. 点击「**＋**」
2. 输入变量名称或 C 表达式（见下方范例）
3. 每次调试器暂停时自动更新数值

**常用表达式范例：**

| 表达式 | 说明 |
|--------|------|
| `myVar` | 普通变量 |
| `buf[3]` | 数组第 4 个元素 |
| `ptr->field` | 结构指针的成员 |
| `*(uint32_t*)0x20000000` | 直接读取指定内存地址的值 |
| `sizeof(myStruct)` | 类型或变量的 byte 大小 |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/25-1-s.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

**切换显示格式：**

在 **[监视]** 窗口新增或编辑表达式时，可在变量名称后方加上逗号与格式字符：

| 格式 | 输入方式 |
|------|---------|
| 十六进制 | `var,h` 或 `var,x` |
| 二进制 | `var,b`（部分 GDB 环境支持 `var,t`） |
| 十进制 | `var,d` |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/25-2-s.jpg" width="300" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### 内存窗口

**MEMORY** 是底部面板的分页（与终端、问题同一排）。若未显示，在底部面板分页栏**按右键**，从列表中勾选 **MEMORY** 即可。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/26-1-s.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

在 **MEMORY** 面板点击「**＋**」新增内存窗口，会依序在 **VS Code 窗口顶端**弹出两个输入框：

| 步骤 | 输入框提示 | 输入内容 | 范例 |
|------|------------|---------|------|
| ① | 起始地址（Enter address to watch） | 要监视的内存起始地址（hex） | `0x20000000` |
| ② | 显示长度（Enter a hex/dec constant or a C-expression for size） | 要显示的 byte 数量 | `256`、`0x100`、`sizeof(myBuf)` |

> **注意：** 第二个弹出窗口询问的是**显示长度**（要显示几个 byte），并非第二个地址。  
> 长度可输入十进制（`256`）、十六进制（`0x100`），或 C 表达式（`sizeof(myBuf)`、`MY_BUF_SIZE`）——Cortex-Debug 会透过调试器求值后决定显示范围。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/26-2-s.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

**切换显示格式：** Memory View 上方工具栏可切换数据宽度

| 按钮 | 格式 | 说明 |
|------|------|------|
| `1` | Byte | 每格 8-bit |
| `2` | HWord | 每格 16-bit |
| `4` | Word | 每格 32-bit |
| `8` | DWord | 每格 64-bit |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/26-3.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

**删除内存窗口：** 点击 Memory View 标题旁的 **×** 即可移除。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/26-4.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### 外设寄存器

左侧面板的 **PERIPHERALS** 依据 SVD 文件列出所有 MCU 外设寄存器，展开任一 IP 节点即可即时读取其寄存器值。

#### IP Clock 尚未开启时的读取失败

展开某个 IP 时，Cortex-Debug 会立即尝试读取该 IP 的所有寄存器。若固件尚未对该 IP 开启时钟，硬件会拒绝访问，Output 面板将出现：

```
Read memory error: Unable to read memory. (from data-read-memory-bytes "0x4xxxxxxx" 32)
```

**原因：** HT32 的每个 IP 都有独立的 APB/AHB 时钟门控，未开启时对应的内存映射寄存器无法读取。

**解决：** 确认固件已对该 IP 开启时钟后再展开节点；或在时钟初始化处设中断点，停下后再展开。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/27-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### 调用堆栈

左侧面板的 **CALL STACK** 显示当前的函数调用链，点击任一层可在编辑器跳至对应位置并查看该层的局部变量。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/28-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

### 反汇编

反汇编窗口显示当前执行位置（PC）的汇编语言指令，可从以下两处开启：

- **程序代码编辑区**：在任意源代码处按右键 → **Open Disassembly View**
- **调用堆栈面板**：在任意堆栈帧（stack frame）上按右键 → **Open Disassembly View**

> **重要：** 无论从哪里开启，反汇编窗口**一律跳至当前 PC 停下的位置**，不会跳至右键点击处的来源位置。

配合**进入**（F11）可单步追踪至汇编指令层级。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/29-s.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## Stack Usage Analysis（堆栈使用分析）

**HT32 Stack Usage Analysis** 显示于**运行和调试**（Run & Debug）侧边栏，每次调试器暂停（中断点、单步、手动暂停）时自动更新，功能等同于 Keil 的堆栈分析窗口。

### 面板栏位说明

| 栏位 | 说明 |
|------|------|
| **目标** | ELF 文件名（输出名称） |
| **堆栈顶端地址（起始）** | 堆栈顶端（最高地址） |
| **堆栈底端地址（末端/上限）** | 堆栈底端（堆栈限制地址） |
| **堆栈大小** | 堆栈总大小 |
| **当前使用量** | 最近一次调试器暂停时的堆栈使用量 |
| **峰值使用量** | 最高堆栈使用量（需启用 watermark 跟踪，见下方说明） |
| **峰值地址** | 最高使用量发生的内存地址 |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/21-s.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">


### 启用峰值（watermark）跟踪

默认 **峰值使用量** 栏位显示提示信息。若需显示实际峰值：

1. 在 `ht32f5xxxx_conf.h`（或 `ht32f1xxxx_conf.h`）中将 `HTCFG_STACK_USAGE_ANALYSIS` 设为 `1`；49x 系列请在 conf.h 中手动添加此定义
2. 在启动时调用一次 `StackUsageAnalysisInit(0)`（RTOS scheduler 或主循环之前）

```c
#include "ht32_stack_analysis.h"

int main(void) {
    StackUsageAnalysisInit(0);   // 将未使用的堆栈空间填入特定 pattern，供峰值跟踪使用
    // ... 其余初始化
}
```

两个条件缺一不可；若未满足，**峰值使用量** 栏位会显示提示信息而非数值。

---

<br>

## 项目设置

点击工具栏的 **[打开设置]** 打开设置面板，面板分为四个选项卡：

### 编译器 选项卡

| 设置项目 | 说明 |
|----------|------|
| 优化级别 | `-O0` / `-O1` / `-O2` / `-O3` / `-Os`（默认）/ `-Og` |
| Debug 信息 | `-g3`（默认，完整 debug）/ `-g`（标准）/ `-g1`（仅行号）/ `-g0`（无，release 用）|
| 浮点 ABI | `soft`（M0/M3）/ `softfp` / `hard`（M4F） |
| FPU | `none` / `fpv4-sp-d16`（M4F）/ `fpv5-sp-d16`（M7）/ `fpv5-d16`（M7） |
| 链接时优化 | 启用 `-flto` |
| C 定义 | 预处理器定义，写入 `defines.list`；转换时自动填入，可在此添加额外定义 |
| ASM 定义 | 汇编器预处理器定义，写入 `adefines.list`；转换时自动填入，可在此添加额外定义 |
| Include 路径 | 所有 `-I` 搜索路径，写入 `includes.list`；转换时自动填入，可在此添加额外路径 |
| 额外 CFLAGS | 附加编译标志，例如 `-DDEBUG` |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/15-1-s.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">
<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/15-2-s.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

### 链接器 选项卡

| 设置项目 | 说明 |
|----------|------|
| 移除无用代码 | 启用 `-ffunction-sections -fdata-sections -Wl,--gc-sections`（默认开启）— 移除未使用的函数与数据 |
| C 运行时库 | `nano`（newlib-nano）/ `nosys`（不使用 syscalls）— 可同时勾选 |
| nano printf 支持浮点数 | 启用浮点 printf（`-u _printf_float`） |
| nano scanf 支持浮点数 | 启用浮点 scanf（`-u _scanf_float`） |
| 库 (-l) | 要链接的库名称。输入名称时不需加 `lib` 前缀，例如输入 `MyDSP`，GCC 会在搜索路径中寻找 `libMyDSP.a`。若要直接加入预建 `.a` 文件（不通过搜索路径），请在工程视图的组上右键，选择**加入文件至组**。 |
| 搜索路径 (-L) | GCC 搜索库的目录（`-L"dir"`）。将含有 `.a` 文件的文件夹加入此处，再于上方 库 (-l) 填入对应的库名。 |
| 额外 LDFLAGS | 直接传给链接器的附加标志。常见用途：`-Wl,--wrap=FunctionName`（拦截并替换特定函数）、`-Wl,--defsym=__heap_size=0x400`（覆盖链接器符号值）。完整选项请参考 [GNU ld manual](https://sourceware.org/binutils/docs/ld/)。 |
| Linker Script | 链接脚本路径（相对于 build 目录） |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/15-3-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

### 调试器 选项卡

#### 调试器

| 设置项目 | 说明 |
|----------|------|
| **调试服务器** | **`PyOCD`**（默认）/ `OpenOCD` |
| 调试接口 | `CMSIS-DAP`（e-Link32）/ `J-Link` / `ST-Link` |
| 探针序列号 | 指定探针序列号（空白 = 自动） |
| 探针速度 | 传输速率 kHz（空白 = 接口默认） |
| 调试级别 | 1~4 逐渐详细（默认 1）|
| DFP 路径 | 自定义 DFP 路径 |
| SVD 文件 | 外设寄存器 SVD 文件（空白 = 自动检测） |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/16-1-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

#### Flash Loaders

| 设置项目 | 说明 |
|----------|------|
| 擦除模式 | `erase_sector`（默认）/ `erase_chip` |
| 下载后重置 | Flash 下载完成后重置并运行（默认：启用）；取消勾选则烧录完成后保持 halt |
| Flash 写入后验证 | （仅 OpenOCD）烧录完成后读回 Flash 内容并验证与固件相符（默认：关闭） |
| Smart Flash | （仅 PyOCD）跳过未更改页面，加速重复烧录 |
| 算法 RAM | 覆盖 Flash 烧录算法使用的 RAM 起址与大小；留空则使用设备默认值 |
| Extra Loader | 附加外部 Flash Loader（额外 Loader，例如 SPI Flash） |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/16-2-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

> 若使用 J-Link 搭配 OpenOCD，Windows 需将驱动更换为 WinUSB。切换后 SEGGER 工具（Keil、J-Flash 等）将无法识别 J-Link，还原方式为重新安装 SEGGER J-Link Software。搭配 pyOCD 则无需更换驱动。

#### MCU 调试控制寄存器

HT32 MCU 内建调试控制寄存器，用于控制 CPU 在断点暂停时各外设的行为。以下为标准系列选项，不同系列有不同的选项。

| 设置项目 | 说明 |
|----------|------|
| **配置 MCU 调试控制寄存器** | 总开关。勾选后每次调试连接时写入寄存器；取消勾选则不修改寄存器（等同 Keil DebugSupport.ini 默认的 `if(0)`）。默认：**开启** |
| WDT 调试模式启用 (DBWDT) | CPU 暂停时冻结 WDT 计数器，防止断点调试期间发生看门狗复位。**使用 RAM 软件断点时建议启用。** 默认：**开启** |
| 调试睡眠模式 (DBSLP) | 调试暂停期间在 Sleep 模式下维持 LDO/FCLK/HCLK |
| 调试深度睡眠模式 1 (DBDSLP1) | 调试暂停期间在 Deep-Sleep 1 模式下维持 LDO/FCLK/HCLK |
| 调试深度睡眠模式 2 (DBDSLP2) | 调试暂停期间在 Deep-Sleep 2 模式下维持 LDO/FCLK/HCLK |
| 调试省电模式 (DBPD) | 调试暂停期间在 Power-Down 模式下维持 LDO/FCLK/HCLK |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/16-3-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

### 构建 选项卡

| 设置项目 | 说明 |
|----------|------|
| 输出文件名 | 自定义输出文件名（留空则沿用转换时的名称） |
| 构建后命令 | 构建后执行的命令（工作目录：`${workspaceFolder}` = `HT32_VSCode/`） |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/15-4-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

<br>

### 通用 选项卡

设置保存于 VS Code 机器设置（User Settings），所有项目共用。

| 设置项目 | 说明 |
|----------|------|
| 调试前先构建 (F5) | 取消勾选后，F5 直接烧录并启动调试，不重新编译（默认：勾选） |
| GCC 路径 (arm-none-eabi-gcc) | `arm-none-eabi-gcc` 路径（空白 = 自动检测） |
| OpenOCD 路径 | OpenOCD 路径（空白 = 使用内置 OpenOCD） |

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/15-5-s.jpg" width="500" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

---

<br>

## 设置向导

**Holtek HT32 Configuration Wizard** 为依赖扩展，安装 Holtek HT32 VS Code Extension 时会自动一并安装，提供 HT32 固件配置文件的可视化图形编辑界面，兼容 Keil MDK Configuration Wizard 语法。

### 支持的配置文件

| 文件 | 用途 |
|------|------|
| `ht32fxxxx_conf.h` | Retarget（printf/scanf 输出端口、波特率、库启用） |
| `system_ht32fxxxx_NN.c` | 时钟设置（PLL、HSE/HSI、HCLK、WDT） |
| `ht32fxxxx_NN_usbdconf.h` | USB 端点设置 |
| `startup_ht32fxxxx_NN.s` | Stack / Heap 大小 |

### 打开方式

**方法一 — 编辑器标题按钮（推荐）：**  
打开支持的文件（`.h`、`.c`、`.s`）后，点击编辑器右上角的 **Open in Holtek Configuration Wizard** 按钮即可切换为 Wizard 视图；点击 **Reopen as source file** 切换回文字编辑。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/20.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">

**方法二 — 右键菜单：**  
在左侧**文件管理器**面板中对 `.h`、`.c`、`.s` 文件右键 → **Open in Holtek Configuration Wizard**

**方法三 — 命令面板：**  
`Ctrl+Shift+P` → **HT32: Open in Holtek Configuration Wizard**

### 控件类型

| 类型 | 说明 |
|------|------|
| Checkbox（`<q>`） | 切换开关 |
| Dropdown（`<o>` 含选项） | 从预定义列表选择 |
| Number（`<o>` 含范围） | 在允许范围内输入数值 |
| Enable Section（`<e>`） | 主开关，控制整组设置的启用／停用 |
| Heading（`<h>`） | 可折叠组 |

---

<br>

## Code Intelligence（C/C++ Extension）

导入或创建项目后，C/C++ 代码智能识别（IntelliSense）会自动配置完成。多项目时，在项目树切换至不同项目，IntelliSense 会自动更新为该项目的编译器标志与 include 路径。

<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/13.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">
<img src="https://raw.githubusercontent.com/ht32-holtek/ht32-vscode/main/media/14.jpg" width="700" style="border:1px solid #ccc; border-radius:4px; padding:3px;">


---

<br>

## 命令（Ctrl+Shift+P → "HT32"）

| 命令 | 说明 |
|------|------|
| `HT32: 新建项目` | 打开创建项目向导 |
| `HT32: 打开项目` | 浏览并打开 `.ht32vs` 项目文件 |
| `HT32: 转换 uVision 项目` | 导入 Keil `.uvprojx` / `.uvmpw` |
| `HT32: 转换 HT32-IDE 项目` | 导入 Eclipse CDT `.project` |
| `HT32: 编译` | 执行构建任务 |
| `HT32: 烧录` | 烧录固件 |
| `HT32: 清除 Flash` | 清除整颗芯片的 Flash |
| `HT32: 调试` | 启动调试会话 |
| `HT32: 清理` | 清除编译输出 |
| `HT32: 打开设置` | 打开项目设置 |
| `HT32: 生成编译与调试配置` | 重新生成 `tasks.json` 与 `launch.json` |
| `HT32: 重新生成 compile_commands.json` | 重新生成供 C/C++ IntelliSense 使用的 `compile_commands.json`；多项目工作区会显示 QuickPick，可选择单一项目或 **All Projects** |
| `HT32: 重新生成 Makefile` | 从 `project.meta.json` 重新生成 `Makefile`；多项目工作区会显示 QuickPick，可选择单一项目或 **All Projects** |
| `HT32: 关闭项目` | 关闭当前加载的项目 |
| `HT32: 清除最近项目` | 清除最近打开列表 |
| `HT32: 刷新堆栈使用分析` | 手动刷新 Stack Usage Analysis 面板 |
| `HT32: 更新扩展（在线）` | 从 VS Code Marketplace 检查新版本并自动安装 |
| `HT32: 从 VSIX 安装扩展` | 打开文件选择器，安装本机 `.vsix` 包 |
| `HT32: 更新设备套件（在线）` | 从 Holtek 官网下载并安装缺少的 DFP packs |
| `HT32: 从 Pack 文件安装设备套件` | 打开文件选择器，安装一个或多个本机 `.pack` 文件 |

> **注意：** Device Pack 的用途是让 pyocd 识别原本不支持的 MCU 型号，只对使用 **pyocd** 的 debug 设置有效。若使用 OpenOCD，它有自己的内置脚本，安装 Pack 不会有任何影响。

---

<br>

## 第三方授权

内置与自动安装组件的授权信息请参阅 `THIRD_PARTY_LICENSES.md`。

---

<br>

## 授权

Proprietary — 请参阅 `LICENSE`

