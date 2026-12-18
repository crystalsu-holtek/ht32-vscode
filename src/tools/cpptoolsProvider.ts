import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import {
  getCppToolsApi, CppToolsApi, Version,
  CustomConfigurationProvider, SourceFileConfigurationItem,
  WorkspaceBrowseConfiguration,
} from 'vscode-cpptools';
import { parseIncludesList } from './utils';

interface BgEntry {
  bgDir:        string;     // 目錄名，e.g. 'Project_52352'
  bgAbsDir:     string;     // 絕對路徑
  includePath:  string[];   // 來自 includes.list（絕對路徑）
  defines:      string[];   // 來自 defines.list（strip -D）
  compilerPath: string;     // arm-none-eabi-gcc 完整路徑
  fileSet:      Set<string>;// 正規化絕對路徑（lowercase / forward slash）
}

export class Ht32CppToolsProvider implements CustomConfigurationProvider {
  readonly name        = 'Holtek HT32 VS Code Extension';
  readonly extensionId = 'holtek.ht32-vscode';

  private _api:              CppToolsApi | undefined;
  private _ready             = false;
  private _pendingNotify     = false;
  private _disposed          = false;
  private _projects:         BgEntry[]              = [];
  private _activeBgAbsDir    = '';
  private _retryDisposable:  vscode.Disposable | undefined;

  // ── 連接 cpptools API ──────────────────────────────────────────────────────

  async connect(log: (msg: string) => void = () => {}, logErr: (msg: string) => void = () => {}): Promise<void> {
    const api = await getCppToolsApi(Version.v6);
    if (!api) {
      log('CppTools provider: cpptools not ready, will retry on extension change');
      // 等 cpptools 啟動後自動重試
      this._retryDisposable = vscode.extensions.onDidChange(async () => {
        const retryApi = await getCppToolsApi(Version.v6);
        if (!retryApi || this._disposed || this._api) return;
        this._api = retryApi;
        this._retryDisposable?.dispose();
        this._retryDisposable = undefined;
        retryApi.registerCustomConfigurationProvider(this);
        log(`CppTools provider: registered (api v${retryApi.getVersion()}) [retry]`);
        if (!this._ready && this._pendingNotify) {
          retryApi.notifyReady(this);
          this._ready = true;
          this._pendingNotify = false;
          retryApi.didChangeCustomConfiguration(this);
          retryApi.didChangeCustomBrowseConfiguration(this);
          log('CppTools provider: notifyReady (deferred, retry)');
          log('CppTools provider: didChangeCustomConfiguration (deferred, retry)');
        }
      });
      return;
    }
    this._api = api;
    api.registerCustomConfigurationProvider(this);
    log(`CppTools provider: registered (api v${api.getVersion()})`);
    // notifyLoaded() 可能在 connect() 完成之前就已執行（activation 時間差），
    // 此時因 _api 為 null 而設 _pendingNotify，在這裡補呼叫。
    if (!this._ready && this._pendingNotify) {
      api.notifyReady(this);
      this._ready = true;
      this._pendingNotify = false;
      api.didChangeCustomConfiguration(this);
      api.didChangeCustomBrowseConfiguration(this);
      log('CppTools provider: notifyReady (deferred)');
      log('CppTools provider: didChangeCustomConfiguration (deferred)');
    }
  }

  private _log: (msg: string) => void = () => {};
  setLog(fn: (msg: string) => void) { this._log = fn; }

  /** 載入（或重新載入）所有專案設定後呼叫。第一次呼叫 notifyReady，之後每次都呼叫
   *  didChangeCustomConfiguration，確保 cpptools 重查所有已開啟檔案（包含 notifyReady
   *  之前已用 fallback config 查過的）。 */
  notifyLoaded(): void {
    if (!this._api) {
      this._pendingNotify = true;
      this._log('CppTools provider: notifyLoaded – api not ready yet, pending notifyReady');
      return;
    }
    if (!this._ready) {
      this._api.notifyReady(this);
      this._ready = true;
      this._log('CppTools provider: notifyReady');
    }
    this._api.didChangeCustomConfiguration(this);
    this._api.didChangeCustomBrowseConfiguration(this);
    this._log('CppTools provider: didChangeCustomConfiguration');
  }

  /** tab 切換 / active project 切換時呼叫，強制 cpptools 重新查詢當前檔案設定。 */
  notifyConfigChange(): void {
    if (this._api && this._ready) {
      this._api.didChangeCustomConfiguration(this);
    }
  }

  // ── 資料載入 ──────────────────────────────────────────────────────────────

  loadProjects(bgParentDir: string, bgDirs: string[], compilerPath: string): void {
    const readText = (p: string) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

    this._projects = bgDirs.map(bgDir => {
      const bgAbsDir = path.join(bgParentDir, bgDir);

      const includePath = parseIncludesList(
        bgAbsDir,
        readText(path.join(bgAbsDir, 'includes.list')),
      );
      const defines = [
        ...readText(path.join(bgAbsDir, 'defines.list')).matchAll(/-D([^\s]+)/g),
      ].map(m => m[1]);

      const fileSet = new Set<string>();
      try {
        const cc: Array<{ file: string }> = JSON.parse(
          readText(path.join(bgAbsDir, 'compile_commands.json')),
        );
        for (const e of cc) {
          fileSet.add(e.file.replace(/\\/g, '/').toLowerCase());
        }
      } catch {}

      return { bgDir, bgAbsDir, includePath, defines, compilerPath, fileSet };
    });

    // active project 若已不存在，回退到第一個
    if (this._projects.length > 0 &&
        !this._projects.some(p => p.bgAbsDir === this._activeBgAbsDir)) {
      this._activeBgAbsDir = this._projects[0].bgAbsDir;
    }
  }

  setActiveBgDir(bgAbsDir: string): void {
    this._activeBgAbsDir = bgAbsDir;
  }

  getActiveBgDir(): string {
    return this._activeBgAbsDir;
  }

  /** 回傳包含此檔案的所有 bgAbsDir（查 in-memory fileSet，與 provideConfigurations 用同一份資料）。
   *  空陣列 = header 或不在任何 compile_commands；多個 = 共用 source。 */
  findBgDirsForFile(filePath: string): string[] {
    return this._projects
      .filter(p => p.fileSet.has(filePath))
      .map(p => p.bgAbsDir);
  }

  // ── CustomConfigurationProvider ───────────────────────────────────────────

  async canProvideConfiguration(_uri: vscode.Uri): Promise<boolean> {
    return this._projects.length > 0;
  }

  async provideConfigurations(
    uris: vscode.Uri[],
    _token?: vscode.CancellationToken,
  ): Promise<SourceFileConfigurationItem[]> {
    return uris.map(uri => ({
      uri,
      configuration: this._configForFile(uri.fsPath.replace(/\\/g, '/').toLowerCase()),
    }));
  }

  async canProvideBrowseConfiguration(_token?: vscode.CancellationToken): Promise<boolean> {
    return this._projects.length > 0;
  }

  async provideBrowseConfiguration(
    _token?: vscode.CancellationToken,
  ): Promise<WorkspaceBrowseConfiguration | null> {
    return this._mergeBrowseConfig();
  }

  async canProvideBrowseConfigurationsPerFolder(
    _token?: vscode.CancellationToken,
  ): Promise<boolean> {
    return false;
  }

  async provideFolderBrowseConfiguration(
    _uri: vscode.Uri,
    _token?: vscode.CancellationToken,
  ): Promise<WorkspaceBrowseConfiguration | null> {
    return null;
  }

  dispose(): void {
    this._disposed = true;
    this._retryDisposable?.dispose();
    this._api?.dispose();
  }

  // ── 內部 helpers ──────────────────────────────────────────────────────────

  private _configForFile(filePath: string) {
    const matches = this._projects.filter(p => p.fileSet.has(filePath));

    let proj: BgEntry | undefined;
    if (matches.length === 1) {
      proj = matches[0];
    } else if (matches.length > 1) {
      // 共用檔案：優先用 active project，否則用第一個符合的
      proj = matches.find(p => p.bgAbsDir === this._activeBgAbsDir) ?? matches[0];
    } else {
      // header 或不在任何 compile_commands 的檔案 → 用 active project
      proj = this._projects.find(p => p.bgAbsDir === this._activeBgAbsDir)
          ?? this._projects[0];
    }

    if (!proj) {
      return { includePath: [], defines: [], intelliSenseMode: 'gcc-arm' as const };
    }
    return {
      includePath:    proj.includePath,
      defines:        proj.defines,
      compilerPath:   proj.compilerPath || undefined,
      intelliSenseMode: 'gcc-arm' as const,
    };
  }

  private _mergeBrowseConfig(): WorkspaceBrowseConfiguration | null {
    if (this._projects.length === 0) return null;
    const pathSet = new Set<string>();
    for (const p of this._projects) {
      for (const inc of p.includePath) { pathSet.add(inc); }
    }
    const compilerPath = this._projects[0]?.compilerPath || undefined;
    return { browsePath: [...pathSet], ...(compilerPath ? { compilerPath } : {}) };
  }
}

export const ht32CppToolsProvider = new Ht32CppToolsProvider();
