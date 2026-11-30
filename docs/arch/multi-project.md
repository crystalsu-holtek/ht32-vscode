# 多專案支援

## 多專案支援

兩種轉換路徑都支援一次轉換多個子專案，共用相同的 tasks.json / ProjectTreeProvider 邏輯。

### uVision（.uvprojx / .uvmpw）

**輸出目錄命名規則（`buildGenDirName()`）：**
- 固定使用 `.uvprojx` 的**檔案名稱**（不含副檔名）作為 bgDir 名稱
  - 例：`calibration.uvprojx` → `calibration/`
  - 例：`Project_12366.uvprojx` → `Project_12366/`
- `.uvmpw` 多專案：每個子 `.uvprojx` 各自用自己的檔名命名

### HT32-IDE

**輸出目錄命名規則：**
- 選擇 `Project_*` 子資料夾 → 保留資料夾名稱
  - 例：`Project_AP/` → `Project_AP/`
- 選擇 `HT32-IDE/` 本身（`.project`/`.cproject` 直接在其中）→ `Project/`

### Create Project

**輸出目錄命名規則：**
- bgDirName = 使用者在 wizard 輸入的 **projectName**（可自由編輯）
- wizard 預設值：`HT32_` + chipSuffix 去掉 `HT32F/HT32L` 前綴
  - 例：`HT32F52352` → 預設 `HT32_52352/`
  - 例：`HT32F49395_100LQFP` → 預設 `HT32_49395_100LQFP/`

### Multi-project IntelliSense（cpptools API）

每個 `Project_*/` 各自有一個完整的 `compile_commands.json`，包含：
- 正確的 gcc 完整路徑（替代裸名 `arm-none-eabi-gcc`）
- `--target=arm-none-eabi`（確保正確解析 ARM 型別）
- `-isystem` 旗標（newlib / gcc include 目錄，讓 `#include <stdint.h>` 不報錯）

IntelliSense 透過 **cpptools Custom Configuration Provider API**（`vscode-cpptools`）提供，不依賴 `c_cpp_properties.json` 或 `C_Cpp.default.compileCommands`。

#### Ht32CppToolsProvider

`src/tools/cpptoolsProvider.ts` 實作 `CustomConfigurationProvider`：

- **`loadProjects(bgParentDir, bgDirs, compilerPath)`**：讀取每個 bgDir 的 `includes.list`、`defines.list`、`compile_commands.json`，建立 in-memory `BgEntry[]`。每個 `BgEntry.fileSet` 存放正規化（lowercase / forward slash）的絕對路徑集合。
- **`provideConfigurations(uris)`**：cpptools 開啟任一檔案時呼叫。若檔案在恰好一個 project 的 fileSet → 回傳該 project 的設定；若在多個（共用 source）→ 優先 active project；若不在任何 fileSet（header 或 FWLib 檔案）→ 用 active project。
- **`findBgDirsForFile(filePath)`**：查詢包含該檔案的所有 bgAbsDir，tab 切換邏輯使用此方法。
- **`setActiveBgDir(bgAbsDir)`** / **`getActiveBgDir()`**：管理 active project。

#### settings.json 設定

`writeMakefileToolsSettings()` 在 `.vscode/settings.json` 寫入：
```json
"C_Cpp.intelliSenseEngine": "default",
"clangd.enabled": false
```

- 不再寫入 `C_Cpp.default.compileCommands`（已改由 Provider API 提供，避免 workspace-level 設定污染 FWLib workspace folders）。
- `clangd.enabled: false` 停用 clangd，避免與 cpptools 衝突。

#### 切換 active project

使用者在 TreeView 點選 Project 節點時，`setCppToolsActiveProject()` 呼叫 `ht32CppToolsProvider.setActiveBgDir()` 並觸發 `notifyConfigChange()`（`didChangeCustomConfiguration`），cpptools 會重新查詢當前開啟檔案的設定（無需重啟）。

Tab 切換時，`onDidChangeActiveTextEditor` 透過 `findBgDirsForFile()` 查詢檔案歸屬：若恰好符合 1 個 project，自動切換 active project 並更新 status bar；若 0 個（header）或多個（共用 source）則不切換。

### 共用行為（tasks.json / TreeView）

- 每個 `Project*/` 各自產生 `Build XX` / `Clean XX` task
- 多目錄時自動加 `Build All`（`dependsOrder: sequence`）
- `preLaunchTask` 指向主目錄（`Project/`）的 build task
- `regenerateMakefileFlags` 對所有 `Project*/` 套用
- ProjectTreeProvider 掃描所有 `Project*/` 下的 `project.meta.json`，`Project/` 排在最前
- TreeItem.id：專案用 `buildGenDir` 絕對路徑；Group 用 `buildGenDir::groupName`

