# HT32 MCP Server 計劃書

## 目標

讓開發者用自然語言在 VS Code 中操作 HT32 專案，例如：

- 「幫我初始化 USART0，baud rate 115200，8N1」
- 「設定 GPIOA pin 3 為 output push-pull」
- 「查一下 HT32F52352 的 Flash 大小」
- 「在 main.c 加上 SPI0 master mode 初始化」

AI（GitHub Copilot / Claude）本身會生成程式碼，MCP server 負責提供 Holtek 專有的 context，讓 AI 生出正確的 FWLib API 呼叫，而不是通用的 CMSIS 寫法。

---

## 架構概覽

```
VS Code
├── HT32 Extension (extension host)
│   ├── 現有功能（build、debug、project 管理）
│   └── MCP Server（新增）
│       ├── 註冊至 VS Code MCP registry
│       └── 透過 stdio / IPC 提供 tools
└── Copilot Chat / Claude
    └── 呼叫 MCP tools → 取得 HT32 context → 生成程式碼
```

MCP server 內嵌在 extension host process 裡，不需要另起外部 process。VS Code 1.99+ 支援 extension 直接註冊 MCP server（`vscode.lm.registerMcpServerDefinition`）。

---

## MCP Tools 規格

### 1. `ht32_get_project_context`

回傳目前開啟專案的基本資訊，讓 AI 知道在哪個 MCU 上工作。

**回傳欄位**

| 欄位 | 說明 | 範例 |
|------|------|------|
| `deviceName` | 完整 IC 型號 | `HT32F52352` |
| `armCore` | CPU 核心 | `Cortex-M0+` |
| `flashSize` | Flash 大小（bytes） | `65536` |
| `ramSize` | RAM 大小（bytes） | `8192` |
| `fwlibRoot` | FWLib 根目錄絕對路徑 | `E:\HT32_Lib\...` |
| `sourceFiles` | 目前已加入的 .c 檔清單 | `["src/main.c", ...]` |
| `projectDir` | VSCode 專案目錄 | `HT32_VSCode\Project_52352` |

**實作來源**：`project.meta.json` + PDSC memory lookup（已有 `resolveDeviceName` / `lookupMemory`）

---

### 2. `ht32_get_peripheral_api`

查詢指定 peripheral 的 FWLib API，回傳 struct 定義、init 函數簽名、常用常數。

**輸入**

| 參數 | 說明 | 範例 |
|------|------|------|
| `peripheral` | peripheral 名稱 | `USART`, `SPI`, `GPIO`, `TM`, `ADC` |
| `deviceName` | IC 型號（選填，自動從 context 取） | `HT32F52352` |

**回傳**：從 FWLib `library/HT32F5xxxx_Driver/inc/` 解析對應 header，回傳：
- `InitTypeDef` 結構體欄位與可用列舉值
- `_Init()`、`_Cmd()`、`_Config()` 等主要函數簽名
- Clock enable 函數（CKCU_PeripClockConfig）

**實作**：掃描 `fwlibRoot/library/.../inc/ht32f5xxxx_<peripheral>.h`，regex 解析 typedef struct 與 function prototype

---

### 3. `ht32_get_example_code`

從 FWLib example 目錄找指定 peripheral 的範例程式碼片段。

**輸入**

| 參數 | 說明 | 範例 |
|------|------|------|
| `peripheral` | peripheral 名稱 | `USART` |
| `feature` | 功能關鍵字（選填） | `interrupt`, `dma`, `printf` |

**回傳**：`fwlibRoot/example/<peripheral>/` 目錄下最相關的 `main.c` 片段（初始化段落，不含完整檔案）

---

### 4. `ht32_get_register_info`

查詢指定 peripheral 的暫存器定義（來自 SVD/PDSC）。

**輸入**：`peripheral`（如 `USART0`）、`register`（選填，如 `CR`）

**回傳**：base address、各 register 的 offset、bit field 名稱與說明

**實作來源**：DFP 目錄下的 `.svd` 檔（已有 dfp 路徑）

---

### 5. `ht32_read_file` / `ht32_write_file`

讀寫專案內的原始碼檔案，讓 AI 可以直接插入生成的程式碼。

**限制**：
- `write` 只允許 workspace 內的 `.c`、`.h` 檔
- 寫入前備份（或透過 VS Code `WorkspaceEdit` API，支援 undo）
- 不允許寫入 `Makefile`、`project.meta.json` 等 extension 管理的檔案

---

### 6. `ht32_list_available_peripherals`

列出目前 MCU 支援的 peripheral 清單（從 PDSC 解析）。

**用途**：讓 AI 知道這顆 IC 有沒有 DAC、有幾個 USART，避免生出不存在的 peripheral 程式碼。

---

## 整合方式

### VS Code MCP 註冊

```typescript
// extension activate 時註冊
vscode.lm.registerMcpServerDefinition({
  id:   'holtek-ht32',
  name: 'Holtek HT32 Assistant',
  command: { command: 'node', args: [mcpServerEntrypoint] },
  // 或 inline handler（extension host 內直接處理）
});
```

VS Code 1.99+ 會自動把這個 server 顯示在 Copilot Chat 的 MCP tool 列表，使用者不需要手動設定 `mcp.json`。

### 使用流程（使用者視角）

1. 開啟 Copilot Chat（或 Claude）
2. 輸入「@ht32 幫我初始化 COM1 115200 8N1」
3. AI 自動呼叫 `ht32_get_project_context` 知道是 HT32F52352
4. AI 呼叫 `ht32_get_peripheral_api` 取得 `USART_InitTypeDef` 欄位
5. AI 呼叫 `ht32_get_example_code` 取得參考片段
6. AI 生成程式碼，呼叫 `ht32_write_file` 寫入 `main.c`

---

## 實作計劃

### Phase 1 — 唯讀 tools（約 1 週）

- [ ] MCP server 骨架（TypeScript，`@modelcontextprotocol/sdk`）
- [ ] `ht32_get_project_context`：讀 project.meta.json + PDSC
- [ ] `ht32_get_peripheral_api`：解析 FWLib header
- [ ] `ht32_list_available_peripherals`：PDSC 解析
- [ ] 在 VS Code 註冊，Copilot Chat 可呼叫

### Phase 2 — 知識庫強化（約 1 週）

- [ ] `ht32_get_example_code`：FWLib example 掃描與索引
- [ ] `ht32_get_register_info`：SVD 解析
- [ ] `ht32_read_file`

### Phase 3 — 寫入與安全（約 1 週）

- [ ] `ht32_write_file`（透過 `WorkspaceEdit` 支援 undo）
- [ ] 寫入範圍白名單驗證
- [ ] 錯誤處理與 fallback 訊息

---

## 相依性

| 項目 | 版本 | 說明 |
|------|------|------|
| VS Code | ≥ 1.107.0 | MCP registry API |
| `@modelcontextprotocol/sdk` | latest | MCP TypeScript SDK |
| GitHub Copilot | ≥ 1.x | 主要 AI 介面（使用者需自行訂閱） |
| FWLib | V1.x | 解析 header / example 的資料來源 |
| DFP | 現有 | SVD 資料來源 |

---

## 已知限制與風險

| 項目 | 說明 |
|------|------|
| FWLib 未安裝 | `fwlibRoot` 不存在時，`get_peripheral_api` 無法使用；回傳明確錯誤訊息提示安裝 |
| VS Code MCP API 仍在演進 | 1.99–1.107 之間 API 有變動，需鎖定版本或加 feature detection |
| AI 生成錯誤 | MCP 只提供 context，不保證 AI 生出的程式碼正確；使用者仍需 review |
| 多專案 workspace | 目前 `get_project_context` 回傳 active 專案；多專案時需讓使用者指定 |
