# Post-Build 處理架構

轉換完成後，`project.settings.json` 的 `postBuildCmd` 欄位存放 shell 指令；
tasks.json 再依此欄位決定是否產生 Compile / Post-Build / Build compound 結構。

---

## 來源一：uVision (`uv2make.ts`)

### 讀取

`extractUvAfterMakeCmd()` 從 `.uvprojx` XML 的 `AfterMake/UserProg1Name`、`UserProg2Name` 讀取，  
`RunUserProg` = `1` 才處理；`fromelf` 指令直接略過（GCC Makefile 已由 objcopy 產 `.bin`）。

最多兩條指令，都有效時以 `&&` 串接。

### Keil 變數替換

| Keil 變數 | 展開為 |
|-----------|--------|
| `!L` / `#L` | 輸出 `.axf` 完整路徑 |
| `@L` | 輸出 `.axf`（不含副檔名） |
| `$J` | projDir 絕對路徑 |
| `$D` | device name（由 PDSC 解析） |

### 轉換規則（`translateKeilPostBuildCmd()`）

**1. `fromelf --bin` — 略過**

Keil 用此指令產生 `.bin`，GCC Makefile 已由 `arm-none-eabi-objcopy` 處理，直接回傳 `''`。

**2. `cmd /C copy /Y "!L.bin" <dst>` — 路徑翻譯**

- `!L.bin` / `#L.bin` → `Project_xxx/build/TARGET.bin`（相對 `HT32_VSCode/`）
- `<dst>`：原 Keil 路徑（相對 `MDK_ARMv5/`）→ 轉換為相對 `HT32_VSCode/`
- 含空格路徑自動加引號
- 目的目錄不存在 → 轉換時發出 `ConversionWarning`（Problems 面板）
- 其他 `cmd /C` 語法（非 copy / src 非 `[!#]L.bin`）→ 略過

**3. `.bat` / `.exe` 腳本 — 路徑翻譯 + vsc 模式**

原始格式：`<bat> <mode> @L <icName>`

翻譯後：`<wsRoot-relative-bat> vsc <targetName> <icName>`

- 第一個 token 轉成相對 `HT32_VSCode/` 路徑
- `vsc` 取代原 `keil` 模式參數
- `<icName>`（原第 4 個 token）中 `$D` → 實際 device name
- Holtek 官方 `afterbuild.bat` 已內建 `vsc` 模式

**4. 裸 system command — 略過**

第一個 token 無 `/` 或 `\`（無目錄成分），直接回傳 `''`。

---

## 來源二：HT32-IDE (`ht32ide2make.ts`)

### 讀取

`parseCProjectFile()` 從 `.cproject` 的 `postbuildStep` 屬性取得原始字串。

### 轉換（`buildHt32IdePostBuildCmd()`）

替換 Eclipse CDT 變數：

| CDT 變數 | 展開為 |
|----------|--------|
| `${BuildArtifactFileName}` | sentinel `\x00ELF\x00`（延遲替換，見下） |
| `${BuildArtifactFileBaseName}` | sentinel `\x00BASE\x00`（延遲替換，見下） |
| `${BuildArtifactFileExtension}` | `elf` |
| `${IC_NAME}` | icName（來自 `<ic name=…>`） |
| `${ProjName}` | projectName |

`${BuildArtifactFileName}` / `${BuildArtifactFileBaseName}` 包含 build 輸出目錄的相對路徑，
但該路徑直到 `convertHt32IdeProject` 算出 `bgDir` 後才知道，所以先替換成 sentinel byte，
最後才補入實際路徑（三步驟第 3 步）。

若替換後仍有殘留 `${...}` 變數（非以上已知變數），`buildHt32IdePostBuildCmd` 會透過 `logWarn` 在 Output 面板提示，原樣保留。

第一個 token 的處理分兩種情況：

| 情況 | 範例 | 處理 |
|------|------|------|
| 有路徑分隔符（相對路徑） | `..\..\afterbuild.bat` | `path.resolve(buildDir, rawPath)` → 絕對路徑 |
| 無路徑分隔符（bare 命令） | `arm-none-eabi-objcopy.exe` | 原樣保留（不做 resolve） |

**bare 命令不能做 `path.resolve`**：`buildDir = projectDir/HT32/`，resolve 後會得到 `…/HT32/arm-none-eabi-objcopy.exe`，接著 `resolveHt32IdePostBuildPath` 再轉成相對路徑 `..\HT32-IDE\Project_xx\HT32\arm-none-eabi-objcopy.exe`，導致 PowerShell 找不到該路徑。

- `ht32ide` mode 替換為 `vsc`

### 路徑相對化（三步驟）

HT32-IDE post-build 轉換分三步進行：

1. **`buildHt32IdePostBuildCmd()`** — CDT 變數替換：
   - 有路徑的 bat/exe token → `path.resolve(buildDir, rawPath)` 轉為絕對路徑
   - bare 命令原樣保留
   - `${BuildArtifactFileName}` / `${BuildArtifactFileBaseName}` → sentinel bytes（尚未解析）
2. **`resolveHt32IdePostBuildPath()`** — bat 路徑轉 wsRoot-relative（含 relocate）：
   - 有路徑者計算相對 `ht32VsDir` 的路徑；bare 命令直接回傳原字串
3. **sentinel 替換**（在 `convertHt32IdeProject` 中）— bgDir 已知後：
   - `\x00ELF\x00` → `<buildRelPath>/<outputName>.elf`
   - `\x00BASE\x00` → `<buildRelPath>/<outputName>`
   - `buildRelPath` 相對 `ht32VsDir`（= `${workspaceFolder}`）

---

## 特殊情況：`--symdefs`（`uv2make.ts`）

偵測到 Keil `--symdefs` 旗標時，自動在 `outDirAbs`（`Project_xxx/`）產生 `gen_syms_ld.bat`：

```bat
@echo off
set "ELF=%~dp0build\TARGET.elf"
set "OUT=%~dp0build\<symsBase>.ld"
powershell -NoProfile -Command "... arm-none-eabi-nm ... → symbol linker script ..."
```

- bat 使用 `%~dp0` 定位 ELF，無需 cwd 假設
- `symdefsPostBuildCmd = cmd /c "gen_syms_ld.bat"（outDirAbs-relative）`
- `finalPostBuildCmd = uvPostBuildCmd && symdefsPostBuildCmd`（兩者都有效時）
- 轉換時同時發出 ConversionWarning 提示依存專案需引入此 `.ld` 作為 linker script

---

## Bat 搬移（`relocateBatToWsRoot()`）

Convert 時，若 bat 路徑位於**來源專案目錄**（uV：`MDK_ARMv5/`；HT32-IDE：`HT32-IDE/`）之下，  
自動 copy 到 `HT32_VSCode/` 並將 `postBuildCmd` 路徑更新為 `HT32_VSCode/` 相對路徑。

- 判斷條件：`path.relative(srcRoot, batDir)` 不以 `..` 開頭
  - uV：`srcRoot = projDir`（MDK_ARMv5/）
  - HT32-IDE：`srcRoot = path.dirname(projectDir)`（HT32-IDE/）
- `Tools/` 等**同層兄弟目錄**不會被誤判（`relFromSrc` 以 `..` 開頭）
- `HT32_VSCode/` 外部的共用 bat（例如絕對路徑指向他處）不動

時序：copy → 回傳新 dest → 算 wsRoot-relative → 存入 `postBuildCmd`。

---

## 已知限制（待處理）

### Sibling bat 未隨 primary bat 搬移

`relocateBatToWsRoot()` 目前只搬移 `postBuildCmd` 直接指向的 primary bat。  
若 primary bat 所在目錄（或其子目錄）還有其他 bat（例如 `DFUmaker_combo.bat`、`srec_make_combo.bat`），  
這些 bat **不會**一起被 copy 到 `HT32_VSCode/`，會留在原來的 HT32-IDE / MDK_ARMv5 目錄下。

受影響的情況：
- `HT32-IDE\GNU_ARM\` 下有多個 bat
- `HT32-IDE\Tools\` 等子目錄下有多個 bat

後續 `syncAfterBuildBats` 的 sibling 掃描因為在 `HT32_VSCode/` 找不到這些 bat，  
會從 bundle 複製新版本而非使用已存在的舊版本，行為上等同於全新安裝 bundle bat，但原有的客製化內容會遺失。

**修法方向**：`relocateBatToWsRoot` copy primary bat 時，同時掃描來源目錄，  
將其中屬於 bundle 的 bat 一併 copy 到 `HT32_VSCode/`。需要傳入 `extensionPath` 以取得 bundle 清單。

---

## AfterBuild Sync（`syncAfterBuildBats()`）

**Convert uV / HT32-IDE 完成後**（`runAfterBuildSync()`），對 `postBuildCmd` 指向的 bat 進行版本比對。

`runAfterBuildSync` 從 `project.settings.json` 讀取 `convertOrigin`（由 `uv2make` 寫入 `'uv'`，`ht32ide2make` 寫入 `'ht32ide'`），連同 `targetName` / `deviceName` 一起傳給 `syncAfterBuildBats`，供 vsc block derive 判斷來源工具鏈：

| 情況 | 動作 |
|------|------|
| bat 不存在 | 從 `afterbuild/` bundle 複製 |
| bat 存在且 `$Rev::` ≤ `MAX_REPLACEABLE_REV` | backup → 以 bundle 取代，migrate 使用者自訂區段（見下） |
| bat 存在且 `$Rev::` > `MAX_REPLACEABLE_REV` | 跳過（使用者已升版） |
| bat 名稱不在 bundle 清單 | 跳過 |

**使用者自訂區段遷移**（bat 被 bundle 取代時）：

- `USER_SYNC_KEYS`（`syncBatUserKeys()`）：`APSEQ`、`BIN_OFFSET` 等固定 key 的全域 `SET` 值從舊 bat 帶入新 bat
- **per-mode IF block 同步**（`syncModeBlockKeys()`）：針對每個模式區塊（`keil`、`keilgnu`、`ht32ide`、`iar`、`em4`、`vsc`）以 `applyModeBlockBody()` 動態掃描舊 bat 該區塊所有 `SET KEY=VALUE`；新 bat 有同名 key 則替換，無則丟棄；新 bat 有而舊 bat 無則保留 bundle 預設值
- **vsc block derive**（舊 bat 無 `vsc` 區塊時）：以 bundle 的 vsc 預設值為基礎，僅針對 `VSC_CARRY_KEYS` 中明列的 key 從來源 block 帶值，其餘保留 bundle 預設。來源 block 與 vsc block 的路徑深度不同，各 key 依規則轉換（見下表）；`VSC_FROM_KEIL` / `VSC_FROM_HT32IDE` 再套用格式差異覆寫
- `REM ADD_YOUR_CODE_HERE` 區塊（`migrateAddYourCodeBlock()`）：bundle 新版該區塊為空、舊 bat 有自訂 code 時，原樣複製至新 bat，並在開頭插入 `REM [Migrated from previous version - please verify paths]` 提示；不做路徑自動修正

**Sibling bat 掃描**：primary bat 目錄下若有其他屬於 bundle 的 bat（`DFUmaker_combo.bat`、`srec_make_combo.bat`），  
依相同規則一併處理（這些 bat 通常由 afterbuild 間接呼叫，不直接出現在 `postBuildCmd`）。

**TPMaker 目錄同步**：`srec_make_combo.bat` 執行時需要 `Tools/TPMaker/setting_template.ini`（用來產生 `setting.ini`）。  
`srec_make_combo.bat` 出現在處理結果中（無論 copied/updated/skipped）且 bat 同層的 `TPMaker/` 目錄不存在時，`syncTPMakerDir()` 會將 bundle 內的 `afterbuild/TPMaker/` 複製到該目錄。  
規則：**只複製目標不存在的檔案**，已存在者不覆蓋（保留使用者自訂的 `setting_template.ini`）。

---

## Legacy `srec_make.bat` 遷移

有兩種情況，依 `postBuildCmd` 的呼叫方式判斷。

---

### Case 1 — `postBuildCmd` 直接呼叫 `srec_make.bat`

**偵測條件**：`postBuildCmd` 第一個 token 為 `srec_make.bat`

**動作**（convert 時，`translateKeilPostBuildCmd()`）：
1. `srec_make.bat` copy 到 `HT32_VSCode/`，原檔**不修改**（Keil 繼續可用）
2. `patchSrecMakeBat()` 套用路徑規則後寫成 `srec_make_vscode.bat`（VSCode 專用）
3. `postBuildCmd` 直接指向 `srec_make_vscode.bat`，不傳 args（bat 以 `%~dp0` 定位工具，IC_NAME 由 patch 寫入 bat 本體）

**`runAfterBuildSync` 時**（`createSrecMakeVscodeBat()`）：
- `postBuildCmd` 為 `srec_make.bat`（舊版）：重新建立 `srec_make_vscode.bat`；`srec_make.bat` 不動
- `postBuildCmd` 已為 `srec_make_vscode.bat`：不觸發（無動作）

#### `patchSrecMakeBat()` 規則

**Group 1 — 工具路徑（全版本）**

Case 1 的 `srec_make.bat` 由 `patchSrecMakeBat()` 原地 patch，工具放在 bat 同層（`%~dp0`）。  
（Case 2 的 `srec_make_combo.bat` 是 bundled bat，使用 `%TOOL_PATH%\SRecord\`，不走此流程。）

- `SET SREC_INFO=srec_info.exe` → `SET SREC_INFO=%~dp0srec_info.exe`
- `SET SREC_CAT=srec_cat.exe`  → `SET SREC_CAT=%~dp0srec_cat.exe`
- `SET SREC_CMP=srec_cmp.exe`  → `SET SREC_CMP=%~dp0srec_cmp.exe`
- `SET EN_CMD=HTEncrypt32.exe` → `SET EN_CMD=%~dp0HTEncrypt32.exe`
- `SET HEX_ENCODE=hex_encode.exe` → `SET HEX_ENCODE=%~dp0hex_encode.exe`（`hex_encode.exe` 在 Tools\ 根目錄）
- 直接呼叫 `hex_encode ...` → `%HEX_ENCODE% ...`（任何 flag 形式；v11 等舊版 bat 直接呼叫命令名而非透過變數）
- `Table.ini`：hex_encode.exe 從 CWD 讀取，**不**移除 xcopy 區塊（見 Group 2）

**Group 2 — xcopy / DEL 清理（全版本）**

**`%TABLE%`（Table.ini）全程保留**：hex_encode.exe 從 CWD 讀取 Table.ini，需要原始 xcopy 把它複製過來，xcopy / DEL 區塊一律不動。

- 移除 xcopy `IF EXIST/GOTO/LABEL` 區塊（`%TABLE%` 除外）：工具路徑已改為 `%~dp0`，xcopy 不再需要
- 移除**裸 xcopy 行**（無 `IF EXIST` wrapper，例如 v11 `ENCODE_ERROR1` retry block 中的 `xcopy /S "..\Tools\%VAR%" "."`，`%TABLE%` 除外）：Group 1 patch 後 `%VAR%` 展開為絕對路徑，xcopy 路徑變成 `..\Tools\e:\...\Tools\xxx.exe` 無效字串並印出錯誤
- 移除末尾 `DEL /Q .\srec_*.exe` / `DEL /Q .\hex_encode.exe` 行（`Table.ini` 保留）
- 移除末尾 `DEL /Q %SREC_INFO%` / `%SREC_CAT%` / `%SREC_CMP%` 行（變數形式，rev 3253）
  - 若不移除：Group 1 把這些變數改為 `%~dp0srec_*.exe` 後，DEL 會誤刪 bundled exe
- 移除末尾 `DEL /Q %EN_CMD%` 行（同上，Group 1 patch 後會誤刪 `%~dp0HTEncrypt32.exe`）
- 移除 version.txt copy block（`IF EXIST ... GOTO SKIP_COPYVer` / `COPY /Y .\version.txt ...` / `:SKIP_COPYVer`）
  - Keil 特有行為，不在 extension 裡特別處理 source 來源

**Group 3 — fromelf（全版本）**
- 任何含 `fromelf` 的行 → 加 `REM ` 前綴（VSCode 以 objcopy 產 bin，不需 fromelf）
- 涵蓋 `%2\..\bin\fromelf ...`（標準 Keil 格式）和 `fromelf ...`（bare 格式）

**Group 4 — Format A CRC 段（v01–v12，FPATH 格式）**

`SET FPATH[2]=.\HT32\[IC-var\]<subdir>\...` → `SET FPATH[2]=<subdir>\build\`

- IC 變數（`%1\`、`%VARNAME%\`）可選，自動跳過；無 IC 變數（rev 3253）也 match
- 子目錄名（`AP`、`IAP` 等）自動擷取，後接 `\build\`

覆蓋的所有變體：

| 原始 FPATH 格式 | 轉換結果 |
|----------------|---------|
| `.\HT32\%1\AP\Obj\` | `AP\build\` |
| `.\HT32\%1\AP\%2\`（v11，`%2`=Obj dir） | `AP\build\` |
| `.\HT32\%ICNAME%\AP\Obj\IAP_AP.axf.bin\` | `AP\build\` |
| `.\HT32\AP\`（rev 3253，無 IC 目錄） | `AP\build\` |
| `.\HT32\AP\AP.axf.bin\`（rev 3253 FPATH2） | `AP\build\` |

- `SET IN_FILE=<任意>.hex` → `SET IN_FILE=<TARGET>.hex`
- `SET IN_FILE_AP=AP` 或 `SET IN_FILE_AP=<任意>.axf.bin` → `SET IN_FILE_AP=<TARGET>.bin`

**FPATHCRC / FPATHIAP（v11）**：同層 `.\HT32\[IC-var\]<subdir>\` 前綴一律轉為 `<subdir>\build\`，尾端保留原始檔名／後綴：

| 原始 | 轉換結果 |
|------|---------|
| `SET FPATHCRC=.\HT32\%1\AP\%2\IAP_AP_CRC.hex` | `AP\build\IAP_AP_CRC.hex` |
| `SET FPATHIAP=.\HT32\%1\IAP\%2\IAP.axf INCREMENTAL` | `IAP\build\IAP.elf INCREMENTAL`（`.axf`→`.elf`，`INCREMENTAL` 後綴保留） |

**Group 5 — Format A 加密段（v05–v12）**

- `SET ICNAME=%1` → `SET ICNAME=<deviceName>`（如 `HT32F52352`）
  - 無 args 時 `%1` 為空，中間加密檔名會有雙底線（`AP__Plaintext.bin`）；寫入 deviceName 後 `~-5%` trim = `52352`，與 Keil 傳參一致
  - `deviceName` 來自 `s.deviceName`（project.settings.json），未設定時略過此規則
- `SET IN_FILE_PATH=.\HT32\[IC-var\]<subdir>\...` → `SET IN_FILE_PATH=<subdir>\build`（與 Group 4 同邏輯，無尾斜線）
- `SET IN_FILE_BIN=AP` 或 `SET IN_FILE_BIN=<任意>.axf.bin`（v15/v16）→ `SET IN_FILE_BIN=<TARGET>.bin`
- **全域替換**：`SET IN_FILE_PATH=` 改完後，剩餘所有 `.\HT32\...\*.axf.bin` 出現處（ECHO、COPY、IF EXIST 等）一律替換為 `%IN_FILE_PATH%`
  - 涵蓋 rev 3253 的 ECHO 顯示行、version.txt copy block 等所有殘留硬寫路徑
  - `SET IN_FILE_PATH=` 行本身已在上一步改掉，不受此規則影響

> Group 5 完成後，加密段的 `IF EXIST <subdir>\build\<TARGET>.bin` 自然成立 → GOTO SKIP → `~-5%` trim 後 ICNAME 保持 deviceName 後 5 碼，不需額外 GOTO 規則。

**Group 6 — Format B 設定變數（v13–v16，IN_FULL_PATH 格式）**
- `SET IN_OBJ_PATH=…<subdir>\Obj` → `SET IN_OBJ_PATH=<subdir>\build`（任意前綴路徑自動剝除；`Obj` 裸值→`build`）；`<subdir>` 透過 `wsRoot` scan 對應到 `Project_*` 目錄名
- `SET IN_FILE_HEX=<任意>.hex` → `SET IN_FILE_HEX=<TARGET>.hex`
- `SET IN_FILE_BIN=<任意>.axf.bin\AP` 或 `<任意>.axf.bin` → `SET IN_FILE_BIN=<TARGET>.bin`
- `SET OUT_FILE_CRC_BIN=<任意>.axf.bin\<filename>` → `SET OUT_FILE_CRC_BIN=<filename>`（剝除子目錄前綴，保留原檔名；v15–v16 原本就無前綴，不 match）

**Group 7 — Format B IN_FULL_PATH 重構（v13–v16）**
- `SET IN_FULL_PATH=.\HT32\%ICNAME%\%IN_OBJ_PATH%` → `SET IN_FULL_PATH=%IN_OBJ_PATH%`
- `IF EXIST .\HT32\%ICNAME%\%IN_OBJ_PATH%\%IN_FILE_HEX% GOTO SKIP_NAME_PRCESS1`（第一行）→ `IF EXIST %IN_OBJ_PATH%\%IN_FILE_HEX% GOTO SKIP_NAME_PRCESS1`

> 第二、三行 `IF EXIST .\HT32\...` 成為 dead code（第一行已 GOTO），不動。  
> `IN_FULL_PATH=%IN_OBJ_PATH%` 為相對路徑；ht32-postbuild task 的 `cwd=${workspaceFolder}`，`AP\build` 相對此正確。

**Group 8 — Format B 加密段（v13–v14 only）**
- `SET IN_FULL_PATH_BIN=%IN_FULL_PATH%\<任意>.axf.bin` → `SET IN_FULL_PATH_BIN=%IN_FULL_PATH%`

> v15–v16 加密段原本就是 `SET IN_FULL_PATH_BIN=%IN_FULL_PATH%`，不需改。  
> 所有版本的加密段均**無條件執行**（無 `AP_ENCRYPT` 旗標）；`AP_ENCRYPT` flag 只存在於 `srec_make_combo.bat`。

**Group 9 — HTEncrypt32 CWD 修正（全加密版本）**

`HTEncrypt32.exe` 是 GUI-subsystem 應用程式，啟動時從 CWD 讀取 `Command_Key.bin`；且不接受絕對路徑（磁碟代號前綴 → `Console mode error!`）。Keil 以 xcopy 把 exe 複製到 CWD 再執行可繞過此限制；VSCode 環境 CWD 為 `HT32_VSCode/`，`Command_Key.bin` 不在此。

修正方式：

```bat
pushd "%~dp0"
FOR %%W IN ("%CURR_PATH%") DO HTEncrypt32.exe /s "..\%%~nxW\<inPath>" Encrypt_Key.bin "..\%%~nxW\<outPath>" > "..\%%~nxW\digest.txt"
popd
```

- `pushd "%~dp0"` 切到 `Tools\`，讓 `Command_Key.bin` 在 CWD
- `FOR %%W IN ("%CURR_PATH%") DO %%~nxW` 動態取得 workspace 目錄名（如 `HT32_VSCode`），建構純相對路徑 `..\HT32_VSCode\...`
- `%CURR_PATH%` 由 bat 加密段開頭的 `SET CURR_PATH=%CD%` 在 pushd 前設定
- `popd` 還原 CWD，後續 `FOR /F .\digest.txt` 和 `DEL` 繼續正常運作

---

### Case 2 — `postBuildCmd` 間接呼叫（via `afterbuild_ap.bat`）

**偵測條件**：`postBuildCmd` 指向 `afterbuild*.bat`，且同層存在 `srec_make.bat`

**Sibling `srec_make_combo.bat` 狀態**：
- 不存在 → 直接略過，不處理
- 存在且 `$Rev::` ≤ `MAX_REPLACEABLE_REV`（527）→ backup → 以 bundle 取代 → 從 `srec_make.bat` migrate USER_SYNC_KEYS
- 存在且 `$Rev::` > 527 → 跳過（使用者已升版）

**工具目錄整理（`setupSRecordDir()`）**：

`srec_make_combo.bat` 寫入 or 更新時呼叫，依 combo bat 的路徑假設整理 Tools\ 目錄：

| 原位置 | 移至 | combo bat 路徑 |
|--------|------|---------------|
| `Tools\srec_*.exe` | `Tools\SRecord\` | `%TOOL_PATH%\SRecord\srec_*.exe` |
| `Tools\hex_encode.exe` | `Tools\HexEncode\` | `%TOOL_PATH%\HexEncode\hex_encode.exe` |

`Table.ini` 留在 `Tools\` 根目錄（hex_encode.exe 從自己所在目錄讀取；combo bat 以 `COPY /Y "%TOOL_PATH%\Table.ini" "."` 在執行前複製至 CWD）。

**設定值遷移規則**：

遷移分三個層次：

1. **`syncBatUserKeys()`**：對 `USER_SYNC_KEYS` 中的 key，若舊 bat 存在該 key 則帶原值；不存在則保留 combo 預設值。
2. **`syncModeBlockKeys()`**（`syncBatUserKeys` 內部呼叫）：per-mode IF block 同步（見上方 AfterBuild Sync 說明）；`projectOrigin` 來自 `project.settings.json` 的 `convertOrigin` 欄位，經 `syncAfterBuildBats` 傳入。
3. **`legacyOverrides`**：針對語意不相容或需特殊偵測的 key，獨立處理。

- `APSEQ`：`syncBatUserKeys` 讀原值；v01 無此 key → `legacyOverrides` 強制 `=3`（IAP 結構第三段為 AP）
- `APSAVE_ENDADDR`：v01–v12 無此 key → `legacyOverrides` 強制 `=1`；v13+ 有原值 → `syncBatUserKeys` 帶原值
- `HEX_ENCODE`：舊 bat 有 `SET HEX_ENCODE=`（且值非 `0`）→ `legacyOverrides` 強制 `=1`；否則保留 combo 預設 `=0`（舊版值是 exe 檔名，非 0/1 旗標，不可直接帶）
- `AP_ENCRYPT`：舊 bat 無此 key 但含 `HTEncrypt32.exe` → `legacyOverrides` 設 `=1`；有此 key → `syncBatUserKeys` 帶原值（v05–v12 inline 呼叫無旗標；v13+ 已有旗標）
- `BIN_OFFSET`、`CMP_RESULT`、`SHOW_CRC_CHECK_MSG`、`AP_TPMAKER`、`AP_SINGLE_BIN`、`CRC32`：`syncBatUserKeys` 讀原值；不存在則保留 combo 預設
- `CRC32`：舊版只有 CRC16，無此 key，combo 預設 `=0`（CRC16）行為一致，不需特別處理

**vsc block derive — 詳細規則**：

舊 bat 無 `vsc` block 時，以下三步依序處理：

**Step 1 — `VSC_CARRY_KEYS`（使用者自訂值帶入）**

從來源 block 帶出指定 key 的值，依路徑語意做深度換算後寫入 vsc block。
其餘 key 一律保留 bundle vsc 預設值（不複製來源 block）。

| key | fpRelative | 說明 |
|-----|-----------|------|
| `TOOL_PATH` | 否（CWD 相對） | 使用者可能有非標準工具路徑；CWD 深度換算 |
| `OUT_FILE_CRC_BIN` | **是**（IN_FULL_PATH 相對） | 使用者可能指定自訂輸出路徑；IN_FULL_PATH 深度換算 |
| `OUT_FILE_CRC_HEX` | **是**（IN_FULL_PATH 相對） | 使用者可能改 HEX 輸出檔名；IN_FULL_PATH 深度換算 |

路徑深度換算（`..` 開頭的值）：

| 轉換方向 | 參考點深度（from wsParent） | `..` 數量變化範例 |
|---------|--------------------------|-----------------|
| keil CWD | 1（`MDK_ARMv5`） | — |
| ht32ide CWD | 3（`HT32-IDE\Project\HT32`） | — |
| vsc CWD | 1（`HT32_VSCode`） | — |
| keil `IN_FULL_PATH`（`fpRelative`） | 1+2+objDepth（`.\HT32\<IC>\AP\Obj` = **5**） | 5 dots → 3 dots |
| ht32ide `IN_FULL_PATH`（`fpRelative`） | 3+0（`IN_FULL_PATH=.` = **3**） | 3 dots → 3 dots（不變） |
| vsc `IN_FULL_PATH`（`fpRelative`） | 1+1+objDepth（`Project_<IC>\build` = **3**） | — |

非 `..` 開頭但含路徑分隔符的舊格式（如 `AP.axf.bin\AP_CRC.bin`）→ 只保留檔名。

**Step 2 — `VSC_FROM_KEIL` / `VSC_FROM_HT32IDE`（格式差異固定覆寫）**

`VSC_FROM_KEIL`（來源 `keil` block 時）：

| key | 覆寫值 | 說明 |
|-----|--------|------|
| `IN_OBJ_PATH` | `build` | Keil 為 `AP\Obj`，VSCode 輸出在 `build\` |
| `IN_FILE_AXFELF` | `%VAR_OUTPUT_NAME%.elf` | Keil 為 `.axf`，GCC 輸出 `.elf` |
| `IN_FILE_BIN` | `AP.bin` | 預設 bin 名稱 |

`VSC_FROM_HT32IDE`（來源 `ht32ide` block 時）：

| key | 覆寫值 | 說明 |
|-----|--------|------|
| `IN_OBJ_PATH` | `build` | HT32-IDE 輸出目錄為 `HT32`，VSCode 為 `build` |

其他 key（`IN_PROJECT_PATH`、`MID_NAME`、`IN_FILE_HEX`、`LOAD_IAP_FILE` 等）一律保留 bundle vsc 預設，不從來源 block 帶過來。

**通知**：有發生遷移時，改用 `showWarningMessage` 提示使用者對照 `.bak` 確認自訂內容是否正確遷移。

---

## 儲存

`postBuildCmd` 寫入 `project.settings.json`（兩條路徑共用）。

```jsonc
// project.settings.json
{
  "postBuildCmd": "..\\Tools\\afterbuild_ap.bat vsc IAP_AP HT32F52352"
}
```

使用者亦可透過 **Settings WebView → Build → Post-Build Command** 手動編輯。

---

## tasks.json 產生（`ht32-project-assistant-for-vs-code.ts`）

### 有 `postBuildCmd` 時：Compile / Post-Build / Build compound

```
Build X
  dependsOn: ["Compile X", "Post-Build X"]
  dependsOrder: sequence
  group: { kind: 'build', isDefault: true }

Compile X          ← make only，type: process，有 GCC problemMatcher
  args: [-j, -C, <bgCwd>]

Post-Build X       ← bat / cmd，type: shell，cwd: ${workspaceFolder}
  command: <wrapPostBuildCmd(postBuildCmd)>
  problemMatcher: []
  presentation: { reveal: always, panel: dedicated, clear: false }
```

### 無 `postBuildCmd` 時：單一 Build task

```
Build X            ← make，type: process，有 GCC problemMatcher
  args: [-j, -C, <bgCwd>]
  group: { kind: 'build', isDefault: true }
```

### `wrapPostBuildCmd()` 邏輯

```
已有 "cmd" 開頭   → 原樣輸出（不重複加）
第一個 token 為 .bat → 加上 "cmd /c"（PowerShell 需要）
其他（exe / 系統命令） → 原樣輸出
```

Post-Build task 的 `cwd` 固定為 `${workspaceFolder}`（= `HT32_VSCode/`），與 bat 內 `%~dp0` 導向一致。

---

## 多專案（Build All）

多個 `build-gen` 子目錄時，每個 `Build X` 已內含 Post-Build；
`Build All` 直接 dependsOn 各 `Build X`，不需重複處理 post-build。

---

## 相關函式

| 函式 | 位置 | 說明 |
|------|------|------|
| `extractUvAfterMakeCmd()` | `uv2make.ts` | 從 `.uvprojx` XML 讀取 AfterMake，過濾 fromelf，呼叫下方函式 |
| `translateKeilPostBuildCmd()` | `uv2make.ts` | 單條 Keil 指令翻譯 |
| `relocateBatToWsRoot()` | `uv2make.ts` | bat 在來源專案目錄下時 copy 到 HT32_VSCode/ |
| `buildHt32IdePostBuildCmd()` | `ht32ide2make.ts` | HT32-IDE CDT 變數替換 + bat 路徑轉絕對 |
| `resolveHt32IdePostBuildPath()` | `ht32ide2make.ts` | 絕對 bat 路徑 → wsRoot-relative（含 relocate） |
| `wrapPostBuildCmd()` | `ht32-project-assistant-for-vs-code.ts` | .bat 自動加 `cmd /c` |
| `runAfterBuildSync()` | `ht32-project-assistant-for-vs-code.ts` | convert 完成後呼叫，讀取所有 bgDir 的 postBuildCmd 並執行 sync；傳 `targetName` / `deviceName` / `convertOrigin` |
| `syncAfterBuildBats(cmd, wsRoot, extPath, targetName?, deviceName?, projectOrigin?, bgDir?, writtenBats?)` | `afterbuildSync.ts` | 版本比對、更新、sibling 掃描；Case 1 時呼叫 `createSrecMakeVscodeBat`；`bgDir` 傳入時 patch vsc 路徑；`writtenBats` Set 防止多 bgDir 間的 sibling 重複寫入（first-wins） |
| `syncBatUserKeys(oldContent, newContent, projectOrigin?)` | `afterbuildSync.ts` | 全域 USER_SYNC_KEYS 替換 + 呼叫 `syncModeBlockKeys` |
| `syncModeBlockKeys(oldContent, newContent, projectOrigin?)` | `afterbuildSync.ts` | 逐一掃描每個模式區塊的 SET key 動態替換；舊 bat 無 vsc block 時依 `projectOrigin` derive |
| `applyModeBlockBody(srcBody, destBody)` | `afterbuildSync.ts` | 純函式：掃描 srcBody 所有 SET key，在 destBody 中有對應 key 則替換值 |
| `extractFirstModeBlockBody(content, mode)` | `afterbuildSync.ts` | 擷取第一個 `IF %VAR_MODE% EQU <mode>` 區塊的 body（`(` 與 `)` 之間）|
| `patchVscInFullPath(content, buildRelPath)` | `afterbuildSync.ts` | vsc Prepare 區塊的 `SET "IN_FULL_PATH=..."` 替換為 literal 路徑（quoted 形式獨有，keil/ht32ide 的 unquoted 不受影響）|
| `patchVscFindPrePost(content, bgDirName, deviceName)` | `afterbuildSync.ts` | vsc `FIND_PRE` / `FIND_POST` 替換為 literal 值；支援兩段式（`srec_make_combo.bat`）與三段式（`afterbuild_ap.bat`、`afterbuild_iap.bat`，含 `& SET "FIND_EXT=..."`）；IC name 不在目錄名中時不做修改 |
| `createSrecMakeVscodeBat(srcBatAbs, targetName, deviceName?, wsRoot?)` | `afterbuildSync.ts` | 讀 `srec_make.bat` → patch → 寫成 `srec_make_vscode.bat`；原檔不動 |
| `patchSrecMakeBat(content, targetName, deviceName?, wsRoot?)` | `afterbuildSync.ts` | 純函式，對 bat 內容套用 9 Groups 規則；`wsRoot` 傳入時即時 scan `Project_*` 目錄供 mapDir 對應 |
| `migrateAddYourCodeBlock(oldContent, newContent)` | `afterbuildSync.ts` | 舊 bat ADD_YOUR_CODE_HERE 區塊 → 新 bat（新 bat 該區塊為空時才搬） |

---

## 不支援的語法（uVision 路徑）

以下 Keil post-build 語法目前**不翻譯**（回傳 `''`）：

- `fromelf --i32 / --vhx / --elf` 等非 bin 格式
- `cmd /C copy` 以外的 `cmd /C` 指令（`del`、`mkdir`、`echo` …）
- `!L`/`#L` 的 `.axf` 本體（非 `.bin`）

若有需要，請手動編輯 `project.settings.json` 的 `postBuildCmd` 欄位。
