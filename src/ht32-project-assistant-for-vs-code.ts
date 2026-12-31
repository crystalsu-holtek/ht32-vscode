// src/ht32-project-assistant-for-vs-code.ts
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { exec as cpExec, spawn, ExecException, ExecOptions } from 'child_process';
import { XMLParser } from 'fast-xml-parser';
import { uv2make, regenerateMakefileFlags, parseUvmpw, generateCompileRuleSection, extractDeviceInfoFromUvprojx, getAllPdscPaths, findSvdFile, clearSvdCache, generateStackAnalysis, buildCCDb, writeCCDbFromLists, buildMakefileText, fwlRootFromSourcePath, patchLinkerScriptRom, patchLinkerScriptRam, miscCNeedsRedefine, patchMiscCWeak, ensureStackAnalysisStrong, ensureStackAnalysisWeak, Meta, readProjectMeta, refreshDerivedFiles, LOG_WRITE, ConversionWarning } from './tools/uv2make';
import { ensureToolchain, locateArmGcc, locateMake } from './tools/toolchain';
import { openSettingsPanel, AutoLoaderEntry, readProjectSettings, writeProjectSettings, scanAdapters, notifySettingsLinkerScriptsChanged, bgDirToProjectRoot, selectIfaceCfgForProbe, runOpenocdProbe, findPyocdExeQuick, scanPyocdProbes, getLastBrowseUri, saveLastBrowseDir } from './tools/settingsWebview';
import { openCreateProjectPanel, generateProjectFiles } from './tools/createProject';
import { generateMakefile, buildProjectMeta, generateLinkerScript, patchStartupFiles, writeHt32IdeLists, resolveHt32IdePostBuildPath, convertHt32IdeProject, computeHt32IdeVsDir, Ht32IdeConvertProjectResult } from './tools/ht32ide2make';
import { StackAnalysisProvider, StackAnalysisTrackerFactory } from './tools/stackAnalysisProvider';
import { semverCmp, writeProjectLists, resolveInclude, parseIncludesList, pathEq, pathStartsWith } from './tools/utils';
import { syncAfterBuildBats } from './tools/afterbuildSync';
import { getDbgCtrlMap, lookupDbgCtrl, buildDbgCtrlCmds, buildGdbRmwCmds, DbgCtrlWriteCmd } from './tools/dbgCtrlConfig';
import { writeCodeWorkspace } from './tools/codeWorkspace';
import { ht32CppToolsProvider } from './tools/cpptoolsProvider';
import * as https from 'https';
import AdmZip = require('adm-zip');

let extensionPath: string;    // set in activate(), used by generateTasksAndLaunchAndMakefile()
let extensionVersion = '';    // set in activate(), injected into project.meta.json
let _recentTree: RecentTreeProvider | undefined;  // set in activate()

// Debug session tracking — only sessions started via ht32.startDebug are tracked
let ourDebugStartPending = false;
const ourDebugSessionIds = new Set<string>();

// pyOCD disconnect detection (per-session flag prevents duplicate dialogs)
let activePyocdSession: vscode.DebugSession | undefined;
let disconnectNotifyPending = false;
let activePyocdSignalMtime = 0;  // last mtime of signal file; non-zero = watching
const PYOCD_SIGNAL_FILE = path.join(os.tmpdir(), 'ht32_pyocd_disconnect.log');

function getSignalFile(session: vscode.DebugSession): string {
  return (session.configuration.env as Record<string, string> | undefined)?.HT32_PYOCD_LOG
    ?? PYOCD_SIGNAL_FILE;
}

function escScript(s: string): string {
  return s.replace(/<\/script>/gi, '<\\/script>');
}

let statusItem: vscode.StatusBarItem;
let activeProjectItem: vscode.StatusBarItem;
let buildRunning = false;
let _taskCache: { tasks: vscode.Task[]; mtime: number; path: string } | undefined;
let prebuiltDiagCollection: vscode.DiagnosticCollection;
let convertDiagCollection:  vscode.DiagnosticCollection;
/** ====== constants ====== */
const PROJECT_VIEW_ID = 'ht32ProjectView';      // ← package.json 中 views[].id
const CONTAINER_VIEW_ID = 'ht32Assistant';      // ← package.json 中 viewsContainers.activitybar[].id
/** ====== logging ====== */
const CHANNEL = vscode.window.createOutputChannel('HT32 VSCode');
function logInfo(msg: string) { CHANNEL.appendLine(`[INFO] ${msg}`); }
function logWarn(msg: string) { CHANNEL.appendLine(`[WARN] ${msg}`); }
function logError(msg: string) { CHANNEL.appendLine(`[ERROR] ${msg}`); }
function logDebug(msg: string) { if (vscode.workspace.getConfiguration('ht32').get<boolean>('verboseLog', false)) { CHANNEL.appendLine(`[DEBUG] ${msg}`); } }

/** ====== Shared Pseudoterminal helpers ====== */

// Try to load node-pty from VS Code's own bundled copy (already compiled for the right Electron
// version — no packaging needed).  Returns undefined if not found; caller falls back to spawn().
// Typed as `any` to avoid a devDependency on node-pty just for its type declarations.
let _vscodePty: any;  // undefined = not yet tried, null = tried and not found
function loadVscodePty(): any {
  if (_vscodePty !== undefined) return _vscodePty ?? undefined;
  const roots = [
    path.join(vscode.env.appRoot, 'node_modules', 'node-pty'),
    path.join(vscode.env.appRoot, 'node_modules.asar', 'node-pty'),  // JS in asar, .node redirected to .asar.unpacked by Electron
  ];
  for (const r of roots) {
    try {
      _vscodePty = require(r);
      return _vscodePty;
    } catch {
    }
  }
  _vscodePty = null;
  return undefined;
}

/** Accumulates streamed bytes and calls onLine for each complete line.
 *  Splits on \r\n, \n, and bare \r so progress bars (pyOCD) display correctly.
 *  `end` is '\r' for bare-CR lines (overwrite in place) and '\r\n' otherwise. */
class LineSplitter {
  private buf = '';
  constructor(private readonly onLine: (raw: string, end: string) => void) {}
  push(data: string): void {
    this.buf += data;
    let pos: number;
    while ((pos = this.buf.search(/\r\n|\r|\n/)) >= 0) {
      // If buf ends with a lone \r, wait for the next chunk — it might be the \r of a \r\n
      // pair split across two PTY data events.  Consuming it now would misclassify it as
      // bare-CR and the subsequent \n would fire a spurious blank line.
      if (this.buf[pos] === '\r' && pos === this.buf.length - 1) break;
      const isCRLF = this.buf[pos] === '\r' && this.buf[pos + 1] === '\n';
      const isBareCR = this.buf[pos] === '\r' && !isCRLF;
      const end = isBareCR ? '\r' : '\r\n';
      this.onLine(this.buf.slice(0, pos), end);
      this.buf = this.buf.slice(pos + (isCRLF ? 2 : 1));
    }
  }
  flush(): void { if (this.buf) { this.onLine(this.buf, '\r\n'); this.buf = ''; } }
}

/** Resolve ${workspaceFolder} in task definition strings. */
function resolveWsVar(value: string, scope: vscode.TaskScope | vscode.WorkspaceFolder | undefined): string {
  const folder = scope instanceof Object && 'uri' in scope
    ? (scope as vscode.WorkspaceFolder).uri.fsPath
    : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  return value.replace(/\$\{workspaceFolder\}/g, folder);
}

/** ====== ht32-build CustomExecution ====== */
interface Ht32BuildTaskDef extends vscode.TaskDefinition {
  make?: string;
  cwd: string;
  args?: string[];
  extraPath?: string[];
}

// Shared GCC diagnostic pattern: file:line:col: error|warning|note: ...
const GCC_DIAG_RE = /^(.+?):(\d+):(\d+):\s+(?:error|warning|note):\s/;
// Linker error lines (ld/collect2) that lack a line:col prefix
const LD_ERROR_RE  = /\bundefined reference to\b|\bmultiple definition of\b|\bcannot find -l\S|\boverflowed by \d/;
const LD_NOTICE_RE = /^collect2(?:\.exe)?:\s+error:/i;

class BuildPseudoterminal implements vscode.Pseudoterminal {
  private writeEmitter = new vscode.EventEmitter<string>();
  private closeEmitter = new vscode.EventEmitter<number>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;
  private proc?: ReturnType<typeof spawn>;
  private _cancelled = false;

  constructor(
    private readonly make: string,
    private readonly makeArgs: string[],
    private readonly cwd: string,
    private readonly extraPath: string[],
  ) {}

  open(_dims: vscode.TerminalDimensions | undefined): void {
    // OSC 7: tell VS Code terminal the working directory so Ctrl+Click resolves relative paths correctly
    this.writeEmitter.fire(`\x1b]7;${vscode.Uri.file(this.cwd).toString()}\x07`);
    let errors = 0, warnings = 0, done = false;
    // Convert relative file paths in GCC diagnostic lines to absolute so the problem
    // matcher (fileLocation: 'absolute') can navigate to files outside the workspace.
    const toAbsLine = (line: string): string => {
      const m = GCC_DIAG_RE.exec(line);
      if (!m || path.isAbsolute(m[1]) || !/\.(c|cpp|s|h)$/i.test(m[1])) return line;
      return path.resolve(this.cwd, m[1]) + line.slice(m[1].length);
    };
    const splitter = new LineSplitter((raw, _end) => {
      let colored: string;
      if (/:\d+:\d+:\s+(?:fatal\s+)?error:/.test(raw)) { errors++;   colored = `\x1b[31m${toAbsLine(raw)}\x1b[0m`; }
      else if (/:\d+:\d+:\s+warning:/.test(raw))        { warnings++; colored = `\x1b[33m${toAbsLine(raw)}\x1b[0m`; }
      else if (LD_ERROR_RE.test(raw))                    { errors++;   colored = `\x1b[31m${raw}\x1b[0m`; }
      else if (LD_NOTICE_RE.test(raw))                   {             colored = `\x1b[31m${raw}\x1b[0m`; }
      else                                               {             colored = toAbsLine(raw); }
      this.writeEmitter.fire(colored + '\r\n');
    });
    const sep  = process.platform === 'win32' ? ';' : ':';
    const PATH = this.extraPath.length
      ? this.extraPath.join(sep) + sep + (process.env['PATH'] ?? '')
      : process.env['PATH'] ?? '';
    this.proc = spawn(this.make, this.makeArgs, { cwd: this.cwd, env: { ...process.env, PATH }, windowsHide: true });
    this.proc.stdout?.on('data', (d: Buffer) => splitter.push(d.toString()));
    this.proc.stderr?.on('data', (d: Buffer) => splitter.push(d.toString()));
    this.proc.on('error', (err) => {
      if (done) return;
      done = true;
      this.writeEmitter.fire(`\x1b[31mFailed to start make: ${err.message}\x1b[0m\r\n`);
      this.closeEmitter.fire(1);
    });
    this.proc.on('close', (code) => {
      if (done) return;
      done = true;
      splitter.flush();
      const cancelled = this._cancelled;
      const failed    = cancelled || (code !== 0 && code !== null);
      const color = failed || errors > 0 ? '\x1b[31m' : warnings > 0 ? '\x1b[33m' : '\x1b[32m';
      const label = cancelled ? vscode.l10n.t('Build cancelled') : failed ? vscode.l10n.t('Build failed') : vscode.l10n.t('Build complete');
      this.writeEmitter.fire(`${color}${label}: ${errors} error(s), ${warnings} warning(s)\x1b[0m\r\n`);
      this.closeEmitter.fire(code ?? (cancelled ? 1 : 0));
    });
  }

  close(): void { this._cancelled = true; this.proc?.kill(); }
}

/** ====== ht32-download CustomExecution ====== */
interface Ht32DownloadTaskDef extends vscode.TaskDefinition {
  exe:         string;
  args:        string[];
  cwd:         string;
  passthrough?: boolean;  // true = pyocd (preserve existing ANSI output, only add summary)
}

const OCD_ERROR_RE     = /Error:|couldn't open|failed to open|FAILED/i;
const OCD_WARNING_RE   = /Warning:/i;
const RESOLVE_EXT_RE   = /\$\{config:ht32\.internal\.extensionRoot\}/g;
const RESOLVE_WS_RE    = /\$\{workspaceFolder\}/g;

class DownloadPseudoterminal implements vscode.Pseudoterminal {
  private writeEmitter = new vscode.EventEmitter<string>();
  private closeEmitter = new vscode.EventEmitter<number>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;
  private proc?:    ReturnType<typeof spawn>;
  private ptyProc?: any;
  private _cancelled = false;

  constructor(
    private readonly exe:         string,
    private readonly args:        string[],
    private readonly cwd:         string,
    private readonly passthrough: boolean = false,
  ) {}

  open(dims: vscode.TerminalDimensions | undefined): void {
    // CustomExecution does not expand VS Code variables — resolve tokens at spawn time.
    const extFwd  = extensionPath.replace(/\\/g, '/');
    const wsRoot  = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    const resolve = (s: string) =>
      s.replace(RESOLVE_EXT_RE, extFwd).replace(RESOLVE_WS_RE, wsRoot);
    const resolvedExe  = resolve(this.exe);
    const resolvedArgs = this.args.map(resolve);
    const resolvedCwd  = resolve(this.cwd);
    const cols = dims?.columns ?? 120;
    const rows = dims?.rows    ?? 30;
    this.writeEmitter.fire(`\x1b]7;${vscode.Uri.file(resolvedCwd).toString()}\x07`);
    let done = false;
    const colorLine = (raw: string): string => {
      if (OCD_ERROR_RE.test(raw))   return `\x1b[31m${raw}\x1b[0m`;
      if (OCD_WARNING_RE.test(raw)) return `\x1b[33m${raw}\x1b[0m`;
      return raw;
    };
    const splitter = new LineSplitter((raw, end) =>
      this.writeEmitter.fire((this.passthrough ? raw : colorLine(raw)) + end)
    );
    const env = { ...process.env, PYTHONUNBUFFERED: '1', FORCE_COLOR: '1', COLUMNS: String(cols) };
    const onClose = (code: number | null) => {
      if (done) return;
      done = true;
      splitter.flush();
      const cancelled = this._cancelled;
      const failed    = cancelled || (code !== 0 && code !== null);
      const color = failed ? '\x1b[31m' : '\x1b[32m';
      const isErase = this.args[0] === 'erase';
      const label = cancelled
          ? (isErase ? vscode.l10n.t('Erase cancelled')  : vscode.l10n.t('Download cancelled'))
          : failed
          ? (isErase ? vscode.l10n.t('Erase failed')     : vscode.l10n.t('Download failed'))
          : (isErase ? vscode.l10n.t('Erase complete')   : vscode.l10n.t('Download complete'));
      this.writeEmitter.fire(`${color}${label}\x1b[0m\r\n`);
      this.closeEmitter.fire(code ?? (cancelled ? 1 : 0));
    };

    // PTY path: pyOCD sees a real TTY → progress bars animate correctly.
    const ptyLib = loadVscodePty();
    if (ptyLib) {
      try {
        this.ptyProc = ptyLib.spawn(resolvedExe, resolvedArgs, {
          name: 'xterm-256color', cols, rows, cwd: resolvedCwd, env,
        });
        this.ptyProc.onData((data: string) => splitter.push(data));
        this.ptyProc.onExit(({ exitCode }: { exitCode: number }) => onClose(exitCode));
        return;
      } catch (err: any) {
        logWarn(`DownloadPseudoterminal: PTY spawn failed (${err?.message ?? err}) — falling back to pipe`);
      }
    }

    // Fallback: spawn with pipe (progress bars may not animate without a real TTY).
    this.proc = spawn(resolvedExe, resolvedArgs, { cwd: resolvedCwd, env, windowsHide: true });
    this.proc.stdout?.on('data', (d: Buffer) => splitter.push(d.toString()));
    this.proc.stderr?.on('data', (d: Buffer) => splitter.push(d.toString()));
    this.proc.on('error', (err) => {
      if (done) return;
      done = true;
      this.writeEmitter.fire(`\x1b[31mFailed to start: ${err.message}\x1b[0m\r\n`);
      this.closeEmitter.fire(1);
    });
    this.proc.on('close', (code) => onClose(code));
  }

  setDimensions(dims: vscode.TerminalDimensions): void {
    this.ptyProc?.resize(dims.columns, dims.rows);
  }

  close(): void {
    this._cancelled = true;
    this.ptyProc?.kill();
    this.proc?.kill();
  }
}

/** ====== ht32-postbuild CustomExecution ====== */
interface Ht32PostBuildTaskDef extends vscode.TaskDefinition {
  command:    string;
  cwd:        string;
  extraPath?: string[];
}

class PostBuildPseudoterminal implements vscode.Pseudoterminal {
  private writeEmitter = new vscode.EventEmitter<string>();
  private closeEmitter = new vscode.EventEmitter<number>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;
  private proc?: ReturnType<typeof spawn>;
  private _cancelled = false;

  constructor(
    private readonly command:    string,
    private readonly cwd:        string,
    private readonly extraPath:  string[] = [],
  ) {}

  open(_dims: vscode.TerminalDimensions | undefined): void {
    const wsRoot     = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    const resolvedCwd = this.cwd.replace(RESOLVE_WS_RE, wsRoot);
    this.writeEmitter.fire(`\x1b]7;${vscode.Uri.file(resolvedCwd).toString()}\x07`);
    const command = this.command;
    this.writeEmitter.fire(`\x1b[2m${command}\x1b[0m\r\n`);
    let done = false;
    const splitter = new LineSplitter((raw, end) => this.writeEmitter.fire(raw + end));
    const isWin = process.platform === 'win32';
    const sep   = isWin ? ';' : ':';
    const PATH  = this.extraPath.length
      ? this.extraPath.join(sep) + sep + (process.env['PATH'] ?? '')
      : process.env['PATH'] ?? '';
    let decoder: InstanceType<typeof TextDecoder> = new TextDecoder('utf-8');
    if (isWin) {
      // reg query 輸出純 ASCII，避免 chcp 的中文輸出干擾數字解析
      let enc = 'utf-8';
      try {
        const regOut = require('child_process').execSync(
          'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage" /v OEMCP',
          { encoding: 'ascii' },
        ) as string;
        const cp = regOut.match(/OEMCP\s+REG_SZ\s+(\d+)/)?.[1];
        const encMap: Record<string, string> = {
          '950': 'big5', '936': 'gbk', '932': 'shift_jis', '949': 'euc-kr',
        };
        if (cp && encMap[cp]) { enc = encMap[cp]; }
      } catch {}
      try {
        decoder = new TextDecoder(enc, { fatal: false });
      } catch {
        decoder = new TextDecoder('utf-8');
      }
    } else {
      decoder = new TextDecoder('utf-8');
    }
    const spawnEnv: NodeJS.ProcessEnv = { ...process.env, PATH };
    delete spawnEnv['NoDefaultCurrentDirectoryInExePath'];
    logDebug(`NoDefaultCurrentDirectoryInExePath: VS Code=${process.env['NoDefaultCurrentDirectoryInExePath'] ?? '(not set)'}, child=${spawnEnv['NoDefaultCurrentDirectoryInExePath'] ?? '(not set)'}`);
    this.proc = spawn(
      isWin ? 'cmd' : 'sh', [isWin ? '/c' : '-c', command],
      { cwd: resolvedCwd, env: spawnEnv, windowsHide: true },
    );
    this.proc.stdout?.on('data', (d: Buffer) => splitter.push(decoder.decode(d, { stream: true })));
    this.proc.stderr?.on('data', (d: Buffer) => splitter.push(decoder.decode(d, { stream: true })));
    this.proc.on('error', (err) => {
      if (done) return;
      done = true;
      this.writeEmitter.fire(`\x1b[31mFailed to start: ${err.message}\x1b[0m\r\n`);
      this.closeEmitter.fire(1);
    });
    this.proc.on('close', (code) => {
      if (done) return;
      done = true;
      splitter.flush();
      const cancelled = this._cancelled;
      const failed    = cancelled || (code !== 0 && code !== null);
      const color = failed ? '\x1b[31m' : '\x1b[32m';
      const label = cancelled ? vscode.l10n.t('Post-build cancelled') : failed ? vscode.l10n.t('Post-build failed') : vscode.l10n.t('Post-build complete');
      this.writeEmitter.fire(`${color}${label}\x1b[0m\r\n`);
      this.closeEmitter.fire(code ?? (cancelled ? 1 : 0));
    });
  }

  close(): void { this._cancelled = true; this.proc?.kill(); }
}

/** ====== activate / deactivate ====== */
export async function activate(ctx: vscode.ExtensionContext) {
  extensionPath    = ctx.extensionPath;
  extensionVersion = (ctx.extension.packageJSON as any).version as string || '';
  CHANNEL.show(true);
  logInfo(vscode.l10n.t('Extension activating...'));
  ht32CppToolsProvider.setLog(msg => logDebug(msg));
  ht32CppToolsProvider.connect(msg => logDebug(msg), msg => logWarn(msg)); // 非同步，不 await；provider 準備好之前不會 notifyReady

  // 只在 extensionPath 改變時（升版後首次啟動）才寫入，避免每次啟動都寫 settings.json
  // 存 forward slash：${config:ht32.internal.extensionRoot} 展開後直接給 OpenOCD TCL 用，反斜線會被 TCL 當 escape 吃掉
  const globalCfg = vscode.workspace.getConfiguration();
  const extPathFwdSlash = ctx.extensionPath.replace(/\\/g, '/');
  if (globalCfg.get<string>('ht32.internal.extensionRoot') !== extPathFwdSlash) {
    await globalCfg.update('ht32.internal.extensionRoot', extPathFwdSlash, vscode.ConfigurationTarget.Global);
  }
  setContextHasProject(false);

  if (!vscode.workspace.isTrusted) {
    setTimeout(() => vscode.commands.executeCommand('workbench.trust.manage'), 500);
  }

  checkAndHandleClangd(ctx);


  if (ctx.globalState.get('ht32.focusOnActivate')) {
    ctx.globalState.update('ht32.focusOnActivate', false);
    setTimeout(() => vscode.commands.executeCommand('ht32RecentView.focus'), 300);
    setTimeout(() => vscode.commands.executeCommand('ht32RecentView.focus'), 1000);
  }

  // open project / convert 後 reload：在背景工作開始之前立刻切回 HT32 panel，
  // 避免使用者一直看著 Explorer 等慢操作（initProjectsFromMeta / generateTasksAndLaunchAndMakefile）結束。
  if (ctx.globalState.get('ht32.focusHt32OnActivate')) {
    ctx.globalState.update('ht32.focusHt32OnActivate', false);
    setTimeout(() => vscode.commands.executeCommand(`workbench.view.extension.${CONTAINER_VIEW_ID}`), 200);
    setTimeout(() => vscode.commands.executeCommand(`${PROJECT_VIEW_ID}.focus`), 350);
  }

  // StatusBar
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusItem.text = '$(gear) Build';
  statusItem.command = 'ht32.build';
  statusItem.tooltip = 'Build with Make';
  statusItem.hide();
  statusItem.show(); // 顯示，但在沒有專案時我們會 hide
  activeProjectItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  activeProjectItem.tooltip = vscode.l10n.t('Active IntelliSense project');
  activeProjectItem.hide();
  prebuiltDiagCollection = vscode.languages.createDiagnosticCollection('ht32-prebuilt');
  convertDiagCollection  = vscode.languages.createDiagnosticCollection('ht32-convert');
  ctx.subscriptions.push(CHANNEL, statusItem, activeProjectItem, prebuiltDiagCollection, convertDiagCollection);

  ctx.subscriptions.push(
    vscode.window.registerTerminalLinkProvider({
      async provideTerminalLinks(tctx: vscode.TerminalLinkContext) {
        if (!/ht32/i.test(tctx.terminal.name)) { return []; }
        const m = GCC_DIAG_RE.exec(tctx.line);
        if (!m || !path.isAbsolute(m[1])) { return []; }
        try { await fs.promises.access(m[1]); } catch { return []; }
        const fileBase = path.basename(m[1]);
        return [{
          startIndex: 0,
          length: m[1].length + 1 + m[2].length + 1 + m[3].length,
          tooltip: `${fileBase}:${m[2]}:${m[3]}`,
          data: { file: m[1], line: +m[2], col: +m[3] },
        } as vscode.TerminalLink & { data: { file: string; line: number; col: number } }];
      },
      handleTerminalLink(link: vscode.TerminalLink & { data: { file: string; line: number; col: number } }) {
        vscode.window.showTextDocument(vscode.Uri.file(link.data.file), {
          selection: new vscode.Range(
            link.data.line - 1, link.data.col - 1,
            link.data.line - 1, link.data.col - 1,
          ),
          preserveFocus: false,
        });
      },
    }),
  );

  ctx.subscriptions.push(
    vscode.commands.registerCommand('ht32.stopBuild', () => {
      for (const e of vscode.tasks.taskExecutions) {
        if (e.task.definition.type === 'ht32-build') { e.terminate(); }
      }
      if (vscode.debug.activeDebugSession?.type === 'cortex-debug') {
        vscode.debug.stopDebugging();
      }
    }),
    vscode.tasks.onDidStartTask(e => {
      if (e.execution.task.definition.type === 'ht32-build') {
        setBuildRunning(true);
      }
    }),
    vscode.tasks.onDidEndTask(() => {
      if (!buildRunning) return;
      const stillRunning = vscode.tasks.taskExecutions.some(
        e => e.task.definition.type === 'ht32-build'
      );
      if (!stillRunning) { setBuildRunning(false); }
    }),
    vscode.tasks.onDidEndTaskProcess(e => {
      const def = e.execution.task.definition as Ht32BuildTaskDef;
      if (def.type !== 'ht32-build') return;
      if (e.exitCode === 0) return;
      const resolvedDefCwd = resolveWsVar(def.cwd, e.execution.task.scope);
      const buildDir = path.join(resolvedDefCwd, 'build');
      if (!fs.existsSync(buildDir)) return;
      try {
        for (const f of fs.readdirSync(buildDir)) {
          if (f.endsWith('.elf')) {
            try {
              fs.unlinkSync(path.join(buildDir, f));
              logWarn(`Build failed (exit ${e.exitCode}) — deleted stale ${f}`);
            } catch { /* non-critical */ }
          }
        }
      } catch { /* build dir not readable */ }
    }),
  );

  ctx.subscriptions.push(
    vscode.tasks.registerTaskProvider('ht32-build', {
      provideTasks: () => [],
      resolveTask(task: vscode.Task): vscode.Task | undefined {
        const def = task.definition as Ht32BuildTaskDef;
        if (!def.cwd) {
          vscode.window.showErrorMessage(vscode.l10n.t('ht32-build task is missing required field "cwd". Please regenerate tasks.json.'));
          return undefined;
        }
        const resolvedCwd = resolveWsVar(def.cwd, task.scope);
        const resolved = new vscode.Task(
          def,
          task.scope ?? vscode.TaskScope.Workspace,
          task.name,
          'ht32',
          new vscode.CustomExecution(async () =>
            new BuildPseudoterminal(def.make ?? 'make', def.args ?? [], resolvedCwd, def.extraPath ?? [])
          ),
          task.problemMatchers,
        );
        resolved.presentationOptions = task.presentationOptions;
        resolved.group = task.group;
        return resolved;
      },
    })
  );

  ctx.subscriptions.push(
    vscode.tasks.registerTaskProvider('ht32-download', {
      provideTasks: () => [],
      resolveTask(task: vscode.Task): vscode.Task | undefined {
        const def = task.definition as Ht32DownloadTaskDef;
        if (!def.exe || !def.cwd) {
          vscode.window.showErrorMessage(vscode.l10n.t('ht32-download task is missing required fields. Please regenerate tasks.json.'));
          return undefined;
        }
        const resolved = new vscode.Task(
          def,
          task.scope ?? vscode.TaskScope.Workspace,
          task.name,
          'ht32',
          new vscode.CustomExecution(async () =>
            new DownloadPseudoterminal(def.exe, def.args ?? [], resolveWsVar(def.cwd, task.scope), def.passthrough ?? false)
          ),
          task.problemMatchers,
        );
        resolved.presentationOptions = task.presentationOptions;
        return resolved;
      },
    })
  );

  ctx.subscriptions.push(
    vscode.tasks.registerTaskProvider('ht32-postbuild', {
      provideTasks: () => [],
      resolveTask(task: vscode.Task): vscode.Task | undefined {
        const def = task.definition as Ht32PostBuildTaskDef;
        if (!def.command || !def.cwd) {
          vscode.window.showErrorMessage(vscode.l10n.t('ht32-postbuild task is missing required fields. Please regenerate tasks.json.'));
          return undefined;
        }
        const resolved = new vscode.Task(
          def,
          task.scope ?? vscode.TaskScope.Workspace,
          task.name,
          'ht32',
          new vscode.CustomExecution(async () =>
            new PostBuildPseudoterminal(def.command, def.cwd, def.extraPath ?? [])
          ),
          task.problemMatchers,
        );
        resolved.presentationOptions = task.presentationOptions;
        return resolved;
      },
    })
  );

  // Restore prebuilt warnings that survived a window reload (written before ensureWorkspaceAt)
  for (const f of vscode.workspace.workspaceFolders ?? []) {
    const pendingFile = path.join(bgParent(f.uri.fsPath), '.ht32-prebuilt-warnings.json');
    if (fs.existsSync(pendingFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
        // backward-compat: old format was string[]
        const warnings: { file: string; projName: string }[] = Array.isArray(raw) && typeof raw[0] === 'string'
          ? (raw as string[]).map((f: string) => ({ file: f, projName: '' }))
          : raw;
        applyPrebuiltDiagnostics(warnings);
        fs.unlinkSync(pendingFile);
        setTimeout(() => vscode.commands.executeCommand('workbench.panel.markers.view.focus'), 1000);
      } catch { /* non-critical */ }
      break;  // only one pending file expected
    }
  }

  // Restore convert warnings (source-not-found etc.) that survived a window reload
  for (const f of vscode.workspace.workspaceFolders ?? []) {
    const pendingFile = path.join(bgParent(f.uri.fsPath), '.ht32-convert-warnings.json');
    if (fs.existsSync(pendingFile)) {
      try {
        const warnings: { message: string; file: string; line?: number; col?: number; len?: number }[] = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
        applyConvertDiagnostics(warnings);
        fs.unlinkSync(pendingFile);
        setTimeout(() => vscode.commands.executeCommand('workbench.panel.markers.view.focus'), 1000);
      } catch { /* non-critical */ }
      break;
    }
  }

  // Tree
  const tree = new ProjectTreeProvider();
  const treeView = vscode.window.createTreeView(PROJECT_VIEW_ID, { treeDataProvider: tree });
  treeView.title = `PROJECTS`;

  ctx.subscriptions.push(treeView);
  ctx.subscriptions.push(treeView.onDidChangeSelection(e => {
    const item = e.selection[0];
    if (!item) { return; }
    const cv = (item as any).contextValue as string | undefined;
    // Extract bgDir from item id regardless of tree level:
    //   project* → id = buildGenDir
    //   group    → id = `${buildGenDir}::${groupName}`
    //   file     → id = `${buildGenDir}::${groupName}::${relPath}`
    let bgDir: string | undefined;
    if (cv?.startsWith('project')) {
      bgDir = item.id;
    } else if (cv === 'group' || cv === 'groupMixed' || cv === 'file' || cv === 'sourceFile' || cv === 'linkerFile') {
      const sep = (item.id ?? '').indexOf('::');
      if (sep >= 0) bgDir = item.id!.slice(0, sep);
    }
    if (!bgDir) { return; }
    const bgName = path.basename(bgDir);
    const bgParentDir = path.dirname(bgDir);
    setCppToolsActiveProject(bgParentDir, bgName);
    tree.setActiveIntelliSense(bgDir);
  }));


  _recentTree = new RecentTreeProvider(ctx);
  ctx.subscriptions.push(vscode.window.createTreeView('ht32RecentView', { treeDataProvider: _recentTree }));
  const initRecents = pruneRecentProjects(ctx);

  const stackProvider = new StackAnalysisProvider(ctx);
  ctx.subscriptions.push(vscode.window.createTreeView('ht32StackView', { treeDataProvider: stackProvider }));
  ctx.subscriptions.push(vscode.debug.registerDebugAdapterTrackerFactory('cortex-debug', new StackAnalysisTrackerFactory(stackProvider)));
  await vscode.commands.executeCommand('setContext', 'ht32.hasRecent', initRecents.length > 0);

  // Commands
  ctx.subscriptions.push(
    vscode.commands.registerCommand('ht32.openRecentProject', async (filePath: string) => {
      if (!fs.existsSync(filePath)) {
        vscode.window.showErrorMessage(vscode.l10n.t('Project not found: {0}', filePath));
        const all = ctx.globalState.get<string[]>(RECENT_KEY, []);
        await ctx.globalState.update(RECENT_KEY, all.filter(p => !pathEq(p, filePath)));
        _recentTree?.refresh();
        return;
      }
      await addRecentProject(ctx, filePath);
      await openHt32vsFile(ctx, tree, filePath);
    }),
    vscode.commands.registerCommand('ht32.createProject', () => createProjectCommand(ctx, tree, treeView)),
    vscode.commands.registerCommand('ht32.addNewProject', () => addNewProjectCommand(ctx, tree, treeView)),
    vscode.commands.registerCommand('ht32.openProject',       () => openProjectCommand(ctx, tree)),
    vscode.commands.registerCommand('ht32.openProjectFolder', () => openProjectFolderCommand(ctx, tree)),
    vscode.commands.registerCommand('ht32.clearRecentProjects', async () => {
      await ctx.globalState.update(RECENT_KEY, []);
      await vscode.commands.executeCommand('setContext', 'ht32.hasRecent', false);
      _recentTree?.refresh();
    }),
    vscode.commands.registerCommand('ht32.openRecentProjectMenu', async () => {
      const recents = pruneRecentProjects(ctx);
      if (recents.length === 0) {
        vscode.window.showInformationMessage(vscode.l10n.t('No recent projects.'));
        return;
      }
      const items = recents.map(p => ({
        label:       path.basename(p, '.ht32vs'),
        description: path.dirname(p),
        filePath:    p,
      }));
      const sel = await vscode.window.showQuickPick(items, {
        placeHolder: vscode.l10n.t('Select a recent project to open'),
        matchOnDescription: true,
      });
      if (!sel) return;
      await addRecentProject(ctx, sel.filePath);
      await openHt32vsFile(ctx, tree, sel.filePath);
    }),
    vscode.commands.registerCommand('ht32.renameProjectFile', async () => {
      const root = currentWsRoot();
      if (!root) return;
      const parent = bgParent(root);
      const current = readActiveProjectFile(bgParent(root)) || '';
      if (!current) { vscode.window.showErrorMessage(vscode.l10n.t('No active project file to rename.')); return; }
      const currentName = path.basename(current, '.ht32vs');
      const newName = await showInputDialog({
        title: vscode.l10n.t('Rename Project File'),
        prompt: vscode.l10n.t('Enter a new name for the project file'),
        value: currentName,
        validateInput: v => !v.trim() ? vscode.l10n.t('Name cannot be empty.')
          : /[<>:"/\\|?*]/.test(v.trim()) ? vscode.l10n.t('Invalid characters in file name.') : undefined,
      });
      if (!newName || newName.trim() === currentName) return;
      const oldPath = path.join(parent, current);
      const newFile = newName.trim() + '.ht32vs';
      const newPath = path.join(parent, newFile);
      try {
        if (fs.existsSync(oldPath)) {
          fs.renameSync(oldPath, newPath);
        } else {
          // Source doesn't exist yet — create from current project dirs.
          const bgDirs = fs.readdirSync(parent).filter(d => isBgDir(parent, d)).sort();
          fs.writeFileSync(newPath, JSON.stringify({ projects: bgDirs }, null, 2), 'utf8');
        }
        // Write directly to settings.json — bypasses VS Code config API cache lag.
        const wsKey = path.basename(vscode.workspace.workspaceFile?.fsPath ?? '');
        if (wsKey) { writeActiveProjectFileSetting(parent, wsKey, newFile); }
        // Update recent projects list so the renamed entry doesn't disappear.
        const recents = ctx.globalState.get<string[]>(RECENT_KEY, []);
        const updatedRecents = recents.map(p => pathEq(p, oldPath) ? newPath : p);
        await ctx.globalState.update(RECENT_KEY, updatedRecents);
        _recentTree?.refresh();
        tree.refresh();
      } catch (e: any) {
        vscode.window.showErrorMessage(vscode.l10n.t('Rename failed: {0}', e.message));
      }
    }),
    vscode.commands.registerCommand('ht32.addProject', async () => {
      const root = currentWsRoot();
      if (!root) return;
      const parent = bgParent(root);
      const activeFile = readActiveProjectFile(bgParent(root)) || '';
      if (!activeFile) { vscode.window.showErrorMessage(vscode.l10n.t('No active project file.')); return; }
      // Read currently listed projects from .ht32vs
      const ht32vsPath = path.isAbsolute(activeFile) ? activeFile : path.join(parent, activeFile);
      const _parsed = parseHt32vsFile(ht32vsPath, e =>
        vscode.window.showErrorMessage(vscode.l10n.t('Project file "{0}" contains invalid JSON: {1}', path.basename(ht32vsPath), e.message))
      );
      if (!_parsed) return;
      const existing: string[] = _parsed.projects ?? [];
      // Find bgDirs in the same parent that are not yet listed
      const available = fs.existsSync(parent)
        ? fs.readdirSync(parent).filter(d =>
            isBgDir(parent, d) &&
            !existing.includes(d)).sort()
        : [];
      const picks = await pickMultiPanel({
        title: vscode.l10n.t('Add Sub-Project'),
        items: available,
        emptyMessage: vscode.l10n.t('No additional projects found in this folder — run Convert or Create Project first.'),
      });
      if (!picks || picks.length === 0) return;
      const toAdd = picks;

      if (existing.length === 1) {
        // First time going multi-project: prompt for workspace file name
        const defaultName = path.basename(path.dirname(parent));
        const wsName = await showInputDialog({
          title: vscode.l10n.t('Multi-Project File Name'),
          prompt: vscode.l10n.t('Enter a name for the multi-project file'),
          value: defaultName,
          placeHolder: defaultName,
        });
        if (wsName === undefined) return;
        // Keep the single-project .ht32vs intact; create a new multi-project .ht32vs
        const newProjFile = writeOrUpdateProjectFile(parent, [...existing, ...toAdd], wsName.trim() || defaultName);
        await addRecentProject(ctx, newProjFile);
      } else {
        writeOrUpdateProjectFile(parent, toAdd, path.basename(activeFile, '.ht32vs'));
      }
      await refreshTasksConfig(tree, root, 'adding project');
    }),
    vscode.commands.registerCommand('ht32.deleteProject', async (item: vscode.TreeItem) => {
      const root = currentWsRoot();
      if (!root) return;
      const parent = bgParent(root);
      const activeFile = readActiveProjectFile(parent) || '';
      if (!activeFile) return;
      const dirName = item.id ? path.basename(item.id as string) : (item.label as string);
      const ht32vsPath = path.isAbsolute(activeFile) ? activeFile : path.join(parent, activeFile);
      const parsed = parseHt32vsFile(ht32vsPath, e =>
        vscode.window.showErrorMessage(vscode.l10n.t('Project file "{0}" contains invalid JSON: {1}', path.basename(ht32vsPath), e.message))
      );
      if (!parsed) return;
      const projects: string[] = parsed.projects ?? [];
      if (projects.length <= 1) {
        await vscode.window.showWarningMessage(
          vscode.l10n.t('Cannot remove the only remaining sub-project.'),
          { modal: true }
        );
        return;
      }
      const updated = projects.filter(p => p !== dirName);
      if (updated.length === projects.length) { return; }
      fs.writeFileSync(ht32vsPath, JSON.stringify({ projects: updated }, null, 2), 'utf8');
      await refreshTasksConfig(tree, root, 'removing project');
    }),
    vscode.commands.registerCommand('ht32.closeProject',  () => {
      const root = currentWsRoot();
      if (root) { clearActiveProjectFileSetting(computeWsOpenRoot(root)); }
      tree.setRoot(undefined);
      tree.refresh();
      setContextHasProject(false);
      ctx.globalState.update('ht32.focusOnActivate', true);
      vscode.commands.executeCommand('workbench.action.closeFolder');
    }),
    vscode.commands.registerCommand('ht32.openReadme', () => {
      const lang = vscode.env.language;
      const fileName = lang.startsWith('zh-tw') ? 'README_TRAD.md'
                     : lang.startsWith('zh')    ? 'README_SIMP.md'
                     : 'README.md';
      const readmePath = vscode.Uri.joinPath(ctx.extensionUri, fileName);
      vscode.commands.executeCommand('markdown.showPreview', readmePath);
    }),
    vscode.commands.registerCommand('ht32.updateFromMarketplace', async () => {
      const current = ctx.extension.packageJSON.version as string;
      CHANNEL.show(true);
      logInfo(vscode.l10n.t('[Update] Checking for updates… (current: v{0})', current));
      const sb = vscode.window.setStatusBarMessage('$(sync~spin) Checking for updates…');
      try {
        const latest = await fetchMarketplaceVersion('holtek.ht32-vscode');
        logInfo(vscode.l10n.t('[Update] Marketplace version: v{0}', latest));
        if (semverCmp(latest, current) <= 0) {
          vscode.window.showInformationMessage(vscode.l10n.t('Holtek HT32 VS Code Extension is already up to date (v{0}).', current));
        } else {
          logInfo(vscode.l10n.t('[Update] Installing v{0}…', latest));
          await vscode.commands.executeCommand('workbench.extensions.installExtension', 'holtek.ht32-vscode');
          logInfo(vscode.l10n.t('[Update] Done.'));
          const reloadNowLabel = vscode.l10n.t('Reload Now');
          vscode.window.showInformationMessage(vscode.l10n.t('Holtek HT32 VS Code Extension updated to v{0}.', latest), reloadNowLabel).then(sel => {
            if (sel === reloadNowLabel) vscode.commands.executeCommand('workbench.action.reloadWindow');
          });
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        logError(`[Update] ${msg}`);
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to check for updates: {0}', msg));
      } finally {
        sb.dispose();
      }
    }),
    vscode.commands.registerCommand('ht32.installFromVsix', async () => {
      const files = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'VSIX Package': ['vsix'] },
        title: 'Select VSIX to Install'
      });
      if (!files?.[0]) return;
      CHANNEL.show(true);
      logInfo(vscode.l10n.t('[VSIX] Installing: {0}', files[0].fsPath));
      try {
        await vscode.commands.executeCommand('workbench.extensions.installExtension', files[0]);
        logInfo(vscode.l10n.t('[VSIX] Done.'));
        const reloadNowLabel = vscode.l10n.t('Reload Now');
        vscode.window.showInformationMessage(vscode.l10n.t('Extension installed.'), reloadNowLabel).then(sel => {
          if (sel === reloadNowLabel) vscode.commands.executeCommand('workbench.action.reloadWindow');
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        logError(`[VSIX] ${msg}`);
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to install VSIX: {0}', msg));
      }
    }),
    vscode.commands.registerCommand('ht32.updateDevicePacks', async () => {
      CHANNEL.show(true);
      await updateDevicePacks(ctx.extensionPath, true);
    }),
    vscode.commands.registerCommand('ht32.installPackFile', async () => {
      const files = await vscode.window.showOpenDialog({
        canSelectMany: true,
        filters: { 'CMSIS Pack': ['pack'] },
        title: 'Select Pack File(s) to Install'
      });
      if (!files?.length) return;
      CHANNEL.show(true);
      const dfpDir = path.join(ctx.extensionPath, 'dfp');
      fs.mkdirSync(dfpDir, { recursive: true });
      let succeeded = 0, failed = 0, skipped = 0;
      for (const file of files) {
        const name = path.basename(file.fsPath);
        if (!/^Holtek\..+\.pack$/i.test(name)) {
          logWarn(vscode.l10n.t('[DFP] Skipped non-Holtek pack: {0}', name));
          skipped++;
          continue;
        }
        try {
          fs.copyFileSync(file.fsPath, path.join(dfpDir, name));
          logInfo(vscode.l10n.t('[DFP] Installed pack: {0}', name));
          succeeded++;
        } catch (e: any) {
          logError(vscode.l10n.t('[DFP] Failed to install {0}: {1}', name, e?.message ?? e));
          failed++;
        }
      }
      if (succeeded > 0) {
        await extractDfpPacksIfNeeded(ctx.extensionPath);
        const skipNote = skipped > 0 ? ` ${skipped} skipped (invalid name).` : '';
        const failNote = failed > 0 ? ` ${failed} failed — see Output.` : '';
        vscode.window.showInformationMessage(vscode.l10n.t('HT32: {0} pack(s) installed successfully.{1}', succeeded, failNote + skipNote));
      } else if (failed > 0) {
        vscode.window.showWarningMessage(vscode.l10n.t('HT32: All {0} pack installation(s) failed. Check Output.', failed));
      } else if (skipped > 0) {
        vscode.window.showWarningMessage(vscode.l10n.t('HT32: No packs installed — {0} file(s) skipped (filename must match Holtek.*.pack).', skipped));
      }
    }),
    vscode.commands.registerCommand('ht32.convertUvision', () => convertUvision(ctx, tree, treeView)),
    vscode.commands.registerCommand('ht32.convertHt32Ide', () => convertHt32Ide(ctx, tree, treeView)),
    vscode.commands.registerCommand('ht32.generateTasksLaunch', () => generateTasksLaunchCommand(ctx)),
    vscode.commands.registerCommand('ht32.regenerateCompileCommands', () => regenerateCompileCommandsCommand()),
    vscode.commands.registerCommand('ht32.regenerateMakefile', async () => {
      const root = currentWsRoot();
      if (!root) { vscode.window.showErrorMessage(vscode.l10n.t('No workspace folder open.')); return; }
      const result = await pickBgDirs(root, { allowAll: true, placeHolder: 'Select project to regenerate Makefile' });
      if (!result) return;
      const { parent, targets, allBgDirs } = result;
      const valid: string[] = [], missing: string[] = [];
      for (const d of targets) {
        (readProjectMeta(path.join(parent, d)) ? valid : missing).push(d);
      }
      if (missing.length) vscode.window.showWarningMessage(vscode.l10n.t('Skipped (no project.meta.json): {0}', missing.join(', ')));
      if (!valid.length) return;
      await initProjectsFromMeta(valid.map(d => path.join(parent, d)), root, { force: true });
      vscode.window.showInformationMessage(vscode.l10n.t('Makefile regenerated: {0}', formatTargetLabel(valid, allBgDirs)));
    }),
    vscode.commands.registerCommand('ht32.build', () => smartRunTask('build')),
    vscode.commands.registerCommand('ht32.runClean', () => smartRunTask('clean')),
    vscode.commands.registerCommand('ht32.openSettings', async () => {
      const wsFolder = currentWsRoot();
      const root = wsFolder ? computeWsOpenRoot(wsFolder) : undefined;
      const spimFlmMap  = buildFlmAddrMap(extensionPath);
      const availableFlms = Object.keys(spimFlmMap).sort();
      // Collect all bgDirs for per-project settings panel
      const bgParentDir = root ? bgParent(root) : undefined;
      const activeBg = vscode.workspace.getConfiguration('ht32').get<string>('activeBuildGen') || '';
      const ht32vsOrder = bgParentDir ? readProjectOrder(bgParentDir) : undefined;
      const allowedBgs = ht32vsOrder ? new Set(ht32vsOrder) : undefined;
      const ht32vsOrderMap = ht32vsOrder ? new Map(ht32vsOrder.map((p, i) => [p, i])) : undefined;
      const bgDirNames: string[] = bgParentDir && fs.existsSync(bgParentDir)
        ? fs.readdirSync(bgParentDir).filter(d =>
            isBgDir(bgParentDir, d) &&
            (!activeBg || d === activeBg) &&
            (!allowedBgs || allowedBgs.has(d)))
            .sort((a, b) => ht32vsOrderMap
              ? (ht32vsOrderMap.get(a) ?? 9999) - (ht32vsOrderMap.get(b) ?? 9999) || a.localeCompare(b)
              : (a === BG_BASE || a === BG_BASE_OLD) ? -1 : (b === BG_BASE || b === BG_BASE_OLD) ? 1 : a.localeCompare(b))
        : [];
      const bgDirsArg = bgDirNames.map(name => ({ name, dir: path.join(bgParentDir!, name) }));
      // Per-bgDir auto loaders for the WebView
      const autoLoadersByBg: Record<string, AutoLoaderEntry[]> = {};
      for (const bg of bgDirsArg) {
        autoLoadersByBg[bg.name] = computeAutoLoadersForBg(bg.dir, extensionPath);
      }
      const flmAddrMap = spimFlmMap;
      const projectNamesByBg: Record<string, string> = {};
      for (const bg of bgDirsArg) {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(bg.dir, 'project.meta.json'), 'utf8'));
          if (meta.projectName) projectNamesByBg[bg.name] = meta.projectName;
        } catch { /* no meta, fall back to bgDir name */ }
      }
      const settingsOcdRoot = path.join(extensionPath, 'openocd').replace(/\\/g, '/');
      const settingsOcdExe  = (vscode.workspace.getConfiguration('ht32').get<string>('openocdPath', '').trim())
                              || `${settingsOcdRoot}/bin/openocd.exe`;
      const detectedGcc = await locateArmGcc();
      // Compute auto RAM-for-algorithm values per project for webview placeholder display
      const settingsIniMap = readSettingsIni(extensionPath);
      const ramAlgoAutoByBg: Record<string, { start: string; size: string }> = {};
      for (const bg of bgDirsArg) {
        const { deviceName: devName } = readProjectSettings(bg.dir);
        const { start, size } = resolveRamWorkArea(devName, extensionPath, settingsIniMap);
        ramAlgoAutoByBg[bg.name] = {
          start: '0x' + start.toString(16).toUpperCase(),
          size:  size !== undefined ? '0x' + size.toString(16).toUpperCase() : '',
        };
      }
      openSettingsPanel(bgDirsArg, availableFlms, autoLoadersByBg, projectNamesByBg, flmAddrMap, settingsOcdExe, settingsOcdRoot, extensionPath, async (updateConfig) => {
        if (!root) return;
        if (updateConfig) {
          await generateTasksAndLaunchAndMakefile(root);            // tasks/launch + full regen
        } else {
          await regenAllMakefileFlags(root, bgDirsArg);  // 只 regen 此 .ht32vs 的 projects
        }
        tree.refresh();  // linkerScripts / sources 改變後同步更新 TreeView
      }, detectedGcc ?? undefined, ctx, ramAlgoAutoByBg);
    }),
    vscode.commands.registerCommand('ht32.download', () => smartRunTask('download')),
    vscode.commands.registerCommand('ht32.eraseFlash', () => smartRunTask('erase')),
    vscode.commands.registerCommand('ht32.refreshStackAnalysis', () => stackProvider.refresh()),
    vscode.commands.registerCommand('ht32.refreshProjectTree', () => autoAttachProjectFromWorkspace(ctx, tree)),

    vscode.commands.registerCommand('ht32.startDebug', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) return vscode.window.showErrorMessage(vscode.l10n.t('No workspace folder.'));
      const launchPath = path.join(folder.uri.fsPath, '.vscode', 'launch.json');
      let allConfigs: any[] = [];
      try {
        const launch = JSON.parse(fs.readFileSync(launchPath, 'utf8'));
        allConfigs = (launch.configurations as any[] ?? []).filter((c: any) => c.name);
      } catch {}
      // Filter by active .ht32vs project list: scan bgParentDir for subdirs with
      // project.meta.json, intersect with .ht32vs projects list, build allowed suffixes.
      const _debugParent = bgParent(computeWsOpenRoot(folder.uri.fsPath));
      const _projectOrder = readProjectOrder(_debugParent);
      const _allowedBgs   = _projectOrder ? new Set(_projectOrder) : undefined;
      if (_allowedBgs) {
        const allowedLower = new Set([..._allowedBgs].map(s => s.toLowerCase()));
        // Collect valid bg dirs: must have project.meta.json AND be in .ht32vs projects list
        const validBgDirs = fs.existsSync(_debugParent)
          ? fs.readdirSync(_debugParent).filter(d =>
              allowedLower.has(d.toLowerCase()) && isBgDir(_debugParent, d)
            )
          : [];
        allConfigs = allConfigs.filter((c: any) => {
          const m = (c.name as string ?? '').match(/\(([^)]+)\)$/);
          const suffix = m ? m[1] : '';
          return validBgDirs.some(d => bgDirSuffix(d) === suffix);
        });
        // Sort allConfigs to match .ht32vs projects[] order
        if (_projectOrder) {
          const suffixOrder = new Map(_projectOrder.map((p, i) => [bgDirSuffix(p), i]));
          allConfigs.sort((a: any, b: any) => {
            const ma = (a.name as string ?? '').match(/\(([^)]+)\)$/);
            const mb = (b.name as string ?? '').match(/\(([^)]+)\)$/);
            const ia = suffixOrder.get(ma ? ma[1] : '') ?? 9999;
            const ib = suffixOrder.get(mb ? mb[1] : '') ?? 9999;
            return ia - ib;
          });
        }
      }
      if (allConfigs.length === 0) {
        return vscode.window.showErrorMessage(vscode.l10n.t('No debug configurations found. Run "Generate Build & Debug Config" first.'));
      }
      let selectedConfig = allConfigs[0];
      if (allConfigs.length > 1) {
        const picked = await vscode.window.showQuickPick(allConfigs.map((c: any) => c.name), { placeHolder: 'Select debug configuration' });
        if (!picked) return;
        selectedConfig = allConfigs.find((c: any) => c.name === picked) ?? allConfigs[0];
      }

      // Verify adapter serial, prompt if multiple adapters connected, patch in-memory config.
      const bgDirName = bgDirFromConfigName(selectedConfig.name, _debugParent);
      const bgDir = path.join(bgParent(folder.uri.fsPath), bgDirName);
      const adapterResult = await ensureAdapterReady(bgDir, folder.uri.fsPath);
      if (adapterResult === false) return;  // user cancelled adapter selection
      selectedConfig = patchConfigSerial(selectedConfig, adapterResult.serial);

      ourDebugStartPending = true;
      const ok = await vscode.debug.startDebugging(folder, selectedConfig);
      if (!ok) {
        ourDebugStartPending = false;
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to start debug. Check launch.json.'));
      }
    })
  );

  registerTreeEditCommands(ctx, tree, treeView);

  // Intercept VS Code's built-in restart button for all cortex-debug sessions.
  // cortex-debug's internal restart (monitor reset) is unreliable on HT32 MCUs running at
  // high frequency — SWD communication fails mid-flight. Full stop + F5 is more reliable.
  ctx.subscriptions.push(
    vscode.commands.registerCommand('workbench.action.debug.restart', async () => {
      const session = vscode.debug.activeDebugSession;
      if (!session || session.type !== 'cortex-debug') return;
      const savedConfig = session.configuration;  // save before stop; preserves request:attach vs launch
      const folder = vscode.workspace.workspaceFolders?.[0];
      await vscode.debug.stopDebugging(session);
      await new Promise<void>(resolve => {
        const d = vscode.debug.onDidTerminateDebugSession(s => {
          if (s.id === session.id) { d.dispose(); resolve(); }
        });
        setTimeout(resolve, 2000);  // fallback timeout
      });
      await new Promise(r => setTimeout(r, 300));  // probe release delay
      ourDebugStartPending = true;
      const ok = await vscode.debug.startDebugging(folder, savedConfig);
      if (!ok) { ourDebugStartPending = false; }
    })
  );

  // download 開始前 focus gdb-server terminal。
  // onWillStartSession 在 cortex-debug adapter 啟動瞬間觸發，早於 OpenOCD spawn/reuse 及 download。
  // 第二次+：terminal 已存在，立即 show()。
  // 第一次：terminal 尚未建立，每 100ms 輪詢直到出現（最多等 3 秒）。
  ctx.subscriptions.push(
    vscode.debug.registerDebugAdapterTrackerFactory('cortex-debug', {
      createDebugAdapterTracker(_session) {
        let firstStop = true;
        return {
          onWillStartSession() {
            const tryFocus = (remaining: number) => {
              const term = vscode.window.terminals.find(t => t.name.startsWith('gdb-server'));
              if (term) { term.show(false); }
              else if (remaining > 0) { setTimeout(() => tryFocus(remaining - 1), 100); }
            };
            tryFocus(30);
          },
          onDidSendMessage(message: any) {
            if (firstStop && message.type === 'event' && message.event === 'stopped') {
              firstStop = false;
              const term = vscode.window.terminals.find(t => t.name.startsWith('gdb-server'));
              if (term) { term.sendText('Debug Ready'); }
            }
          }
        };
      }
    })
  );

  ctx.subscriptions.push(
    vscode.debug.onDidStartDebugSession(session => {
      if (ourDebugStartPending) { ourDebugStartPending = false; }
      // Track ALL cortex-debug sessions so stop always returns to HT32 sidebar
      if (session.configuration.type === 'cortex-debug') {
        ourDebugSessionIds.add(session.id);
        vscode.commands.executeCommand('workbench.view.debug');
      }
      // Track active pyOCD session; watch signal file written by pyocd_user.py on disconnect
      if (session.configuration.type === 'cortex-debug' &&
          session.configuration.servertype === 'pyocd') {
        activePyocdSession = session;
        disconnectNotifyPending = false;
        // Clear signal file then poll every 300 ms; pyocd_user.py writes to it on "No ACK" / transfer fault
        // fs.watch is unreliable for cross-process temp file changes on Windows; fs.watchFile uses polling
        const sigFile = getSignalFile(session);
        try { fs.writeFileSync(sigFile, '', 'utf8'); } catch {}
        activePyocdSignalMtime = 0;
        fs.unwatchFile(sigFile);
        fs.watchFile(sigFile, { persistent: false, interval: 300 }, (curr) => {
          if (curr.mtimeMs <= activePyocdSignalMtime) { return; }
          activePyocdSignalMtime = curr.mtimeMs;
          if (disconnectNotifyPending || activePyocdSession?.id !== session.id) { return; }
          try { if (!fs.readFileSync(sigFile, 'utf8').trim()) { return; } } catch { return; }
          disconnectNotifyPending = true;
          // 300 ms grace: let intentional stop clear activePyocdSession first
          setTimeout(() => {
            if (activePyocdSession?.id !== session.id) { return; }
            handlePyocdDisconnect(session).catch(() => {});
          }, 300);
        });
      }
    })
  );

  ctx.subscriptions.push(
    vscode.debug.onDidTerminateDebugSession(session => {
      if (ourDebugSessionIds.has(session.id)) {
        ourDebugSessionIds.delete(session.id);
        const focusHt32 = () => {
          vscode.commands.executeCommand(`workbench.view.extension.${CONTAINER_VIEW_ID}`);
          vscode.commands.executeCommand(`${PROJECT_VIEW_ID}.focus`);
        };
        // Fire twice: VS Code auto-switches focus after session ends, so we override after it settles
        setTimeout(focusHt32, 300);
        setTimeout(focusHt32, 700);
      }
      // Always stop polling for any terminating pyocd session, then clear module-level state
      // only if it was the active one (prevents leaked watchers when two boards are debugged).
      if (session.configuration.type === 'cortex-debug' &&
          session.configuration.servertype === 'pyocd') {
        fs.unwatchFile(getSignalFile(session));
        if (activePyocdSession?.id === session.id) {
          activePyocdSession = undefined;
          disconnectNotifyPending = false;
          activePyocdSignalMtime = 0;
        }
      }
    })
  );

  // Double-click .ht32vs → open project directly instead of showing raw JSON.
  // customEditors handles the "VS Code already open" case (reliable).
  ctx.subscriptions.push(
    vscode.window.registerCustomEditorProvider('ht32.ht32vsEditor', {
      async resolveCustomTextEditor(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel) {
        openHt32vsFile(ctx, tree, document.uri.fsPath).then(() => {
          try { webviewPanel.dispose(); } catch {}
        }).catch(() => {});
      }
    } as vscode.CustomTextEditorProvider, { supportsMultipleEditorsPerDocument: false })
  );
  // onDidOpenTextDocument handles .ht32vs opened as text after extension is active.
  ctx.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri.scheme !== 'file' || !doc.fileName.toLowerCase().endsWith('.ht32vs')) { return; }
      const folder = path.dirname(doc.uri.fsPath);
      const baseName = path.basename(doc.uri.fsPath, '.ht32vs');
      const expectedWsFile = path.join(folder, `${baseName}.code-workspace`);
      const currentRoot = currentWsRoot();
      const inRightWs = !!currentRoot && pathEq(currentRoot, folder)
        && !!vscode.workspace.workspaceFile
        && pathEq(vscode.workspace.workspaceFile.fsPath, expectedWsFile);
      if (!inRightWs) {
        openHt32vsFile(ctx, tree, doc.uri.fsPath).catch(() => {});
      }
    })
  );
  // Cold-start: extension activates via onStartupFinished after file is already open as text.
  // textDocuments contains all already-open docs so we can still catch it.
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.uri.scheme !== 'file' || !doc.fileName.toLowerCase().endsWith('.ht32vs')) { continue; }
    const folder = path.dirname(doc.uri.fsPath);
    const baseName = path.basename(doc.uri.fsPath, '.ht32vs');
    const expectedWsFile = path.join(folder, `${baseName}.code-workspace`);
    const currentRoot = currentWsRoot();
    const inRightWs = !!currentRoot && pathEq(currentRoot, folder)
      && !!vscode.workspace.workspaceFile
      && pathEq(vscode.workspace.workspaceFile.fsPath, expectedWsFile);
    if (!inRightWs) {
      openHt32vsFile(ctx, tree, doc.uri.fsPath).catch(() => {});
      break;
    }
  }

  // 啟動時自動 attach 既有專案、並聚焦到我們的 View
  await autoAttachProjectFromWorkspace(ctx, tree).catch(e => logError(`autoAttach: ${e?.message ?? e}`));

  // 監聽 workspace 變動（例如剛 convert 後 openFolder 造成 reload）
  ctx.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      await autoAttachProjectFromWorkspace(ctx, tree).catch(e => logError(`autoAttach: ${e?.message ?? e}`));
    })
  );

  // 切換 editor tab 時自動切換 active project：
  // 查 provider 的 in-memory fileSet（與 provideConfigurations 用同一份資料）。
  // 恰好一個 project 包含此檔才切換；header / 共用檔（多 match 或零 match）不動。
  ctx.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (!editor) return;
      if (!currentWsRoot()) return;
      const filePath = editor.document.uri.fsPath.replace(/\\/g, '/').toLowerCase();
      const matches = ht32CppToolsProvider.findBgDirsForFile(filePath);
      if (matches.length !== 1) return;
      const bgAbsDir = matches[0];
      if (tree.getActiveIntelliSenseBgDir() === bgAbsDir) return;
      setCppToolsActiveProject(path.dirname(bgAbsDir), path.basename(bgAbsDir));
      tree.setActiveIntelliSense(bgAbsDir);
    })
  );

  // activeProjectFile 改變時重整 TreeView（rename 後 label 更新）
  ctx.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('ht32.internal.activeProjectFile')) {
        tree.refresh();
      }
    })
  );

  // === 啟動時檢查 toolchain ===
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length > 0) {
    const root = folders[0].uri.fsPath;

    // 確認這是不是 HT32 專案（用 isBgDir 掃描，不寫死 BG_BASE 目錄名）
    const bgParentDir = bgParent(root);
    const hasHint = (() => {
      try {
        if (fs.existsSync(bgParentDir) &&
            fs.readdirSync(bgParentDir).some(d => isBgDir(bgParentDir, d))) return true;
      } catch {}
      try {
        if (fs.existsSync(root) &&
            fs.readdirSync(root).some(f => f.endsWith('.uvprojx') || f.endsWith('.cproject'))) return true;
      } catch {}
      return false;
    })();

    if (hasHint) {
      setTimeout(async () => {
        // tasks.json 不存在時 generateTasksAndLaunchAndMakefile 會檢查，這裡只補「已有 tasks.json 但工具鏈未裝」的漏洞
        if (!fs.existsSync(path.join(root, '.vscode', 'tasks.json'))) return;
        const bgNames   = fs.existsSync(bgParentDir)
          ? fs.readdirSync(bgParentDir).filter(d => isBgDir(bgParentDir, d))
          : [];
        const bgDirsAll = bgNames.map(d => path.join(bgParentDir, d));
        // 傳 [] 跳過 pyocd 偵測：pyocd 已在 generateTasksAndLaunchAndMakefile 內檢查過，此處只補 gcc/make 的缺口
        await resolveToolchain(root, [], async () => {
          if (bgDirsAll.length > 0) { await initProjectsFromMeta(bgDirsAll, root); }
          await generateTasksAndLaunchAndMakefile(root);
        });
      }, 300);
    }
  }

  // Check companion extension
  checkWizardExtension(ctx);

  // Register .ht32vs file association in Windows Registry (HKCU, no admin needed).
  // Check registry directly so reinstall always re-registers if needed.
  if (process.platform === 'win32') {
    const regCheck = [
      `$ext = (Get-ItemProperty 'HKCU:\\Software\\Classes\\.ht32vs' -EA SilentlyContinue).'(Default)'`,
      `$cmd = (Get-ItemProperty 'HKCU:\\Software\\Classes\\HT32WorkspaceFile\\shell\\open\\command' -EA SilentlyContinue).'(Default)'`,
      `if ($ext -eq 'HT32WorkspaceFile' -and $cmd -like '*code.exe* -n *') { 'ok' }`,
    ].join('; ');
    require('child_process').exec(
      `powershell -NoProfile -NonInteractive -Command "${regCheck}"`,
      (_err: any, stdout: string) => {
        if (!stdout.trim().toLowerCase().includes('ok')) {
          registerHt32vsFileAssoc();
        }
      }
    );
  }

  extractDfpPacksIfNeeded(ctx.extensionPath).catch(e => logError(`[DFP] extractDfpPacksIfNeeded: ${e?.message ?? e}`));
  checkDfpPackUpdatesInBackground(ctx.extensionPath, ctx).catch(e => logError(`[DFP] checkDfpPackUpdatesInBackground: ${e?.message ?? e}`));
  logInfo(vscode.l10n.t('Extension activated.'));
}
export function deactivate() { ht32CppToolsProvider.dispose(); }

async function handlePyocdDisconnect(session: vscode.DebugSession): Promise<void> {
  const btnReconnect: vscode.MessageItem = { title: vscode.l10n.t('Reconnect') };
  const btnStop: vscode.MessageItem     = { title: vscode.l10n.t('Stop Debugging'), isCloseAffordance: true };
  const choice = await vscode.window.showWarningMessage(
    vscode.l10n.t('MCU communication lost. Possible causes: power removed or SWD connection issue.'),
    { modal: true },
    btnReconnect,
    btnStop
  );
  if (choice === btnReconnect) {
    await vscode.debug.stopDebugging(session);
    // Wait for session to fully terminate
    await new Promise<void>(resolve => {
      const d = vscode.debug.onDidTerminateDebugSession(s => {
        if (s.id === session.id) { d.dispose(); resolve(); }
      });
      setTimeout(() => { d.dispose(); resolve(); }, 3000);
    });
    await new Promise(r => setTimeout(r, 500));  // probe release delay
    const wsFolder = session.workspaceFolder;
    if (!wsFolder) { return; }
    const launchJsonPath = path.join(wsFolder.uri.fsPath, '.vscode', 'launch.json');
    try {
      const raw = fs.readFileSync(launchJsonPath, 'utf8');
      // Strip line and block comments before parsing
      const stripped = raw.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      const parsed = JSON.parse(stripped);
      const configs: any[] = parsed.configurations ?? [];
      // Match by type+servertype+request+suffix — guards against non-HT32 attach configs and
      // cross-server-type matches (pyocd session must not reconnect via openocd attach config).
      const currentName   = session.configuration.name as string ?? '';
      const currentSuffix = currentName.match(/\(([^)]+)\)$/)?.[1] ?? null;
      const attachConfig  = configs.find((c: any) => {
        if (c.request !== 'attach')                                          { return false; }
        if (c.type !== 'cortex-debug')                                       { return false; }
        if (c.servertype !== session.configuration.servertype)               { return false; }
        const cSuffix = (c.name as string ?? '').match(/\(([^)]+)\)$/)?.[1] ?? null;
        return currentSuffix === cSuffix;
      }) ?? null;
      if (attachConfig) {
        await vscode.debug.startDebugging(wsFolder, attachConfig);
      } else {
        vscode.window.showErrorMessage(vscode.l10n.t('Attach configuration not found: "{0}"', currentName));
      }
    } catch (e: any) {
      vscode.window.showErrorMessage(vscode.l10n.t('Reconnect failed: {0}', e?.message ?? String(e)));
    }
  } else {
    await vscode.debug.stopDebugging(session);
  }
}

/** 將 .ht32vs 關聯到 VS Code（HKCU，不需 admin）。回傳 true 表示成功。 */
function registerHt32vsFileAssoc(): Promise<boolean> {
  const codeExe = process.execPath; // e.g. C:\Users\...\Code.exe (single backslashes)
  const openCmdPs = `"${codeExe.replace(/'/g, "''")}" -n "%1"`;
  const script = [
    `$null = New-Item -Force -Path 'HKCU:\\Software\\Classes\\.ht32vs'`,
    `Set-ItemProperty -Path 'HKCU:\\Software\\Classes\\.ht32vs' -Name '(Default)' -Value 'HT32WorkspaceFile'`,
    `$null = New-Item -Force -Path 'HKCU:\\Software\\Classes\\HT32WorkspaceFile'`,
    `Set-ItemProperty -Path 'HKCU:\\Software\\Classes\\HT32WorkspaceFile' -Name '(Default)' -Value 'HT32 Workspace'`,
    `$null = New-Item -Force -Path 'HKCU:\\Software\\Classes\\HT32WorkspaceFile\\shell\\open\\command'`,
    `Set-ItemProperty -Path 'HKCU:\\Software\\Classes\\HT32WorkspaceFile\\shell\\open\\command' -Name '(Default)' -Value '${openCmdPs}'`,
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise(resolve => {
    require('child_process').exec(
      `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`,
      (err: any) => resolve(!err)
    );
  });
}

function checkWizardExtension(ctx: vscode.ExtensionContext) {
  const WIZARD_ID = 'holtek.ht32-config-vscode';
  const SUPPRESS_KEY = 'wizardInstallPromptDismissed';
  if (ctx.globalState.get<boolean>(SUPPRESS_KEY)) return;

  const showPrompt = () => {
    if (vscode.extensions.getExtension(WIZARD_ID)) return;
    const installLabel = vscode.l10n.t('Install');
    const dontShowLabel = vscode.l10n.t('Don\'t show again');
    vscode.window.showInformationMessage(
      vscode.l10n.t('Holtek Configuration Wizard is not installed. It provides a visual editor for HT32 config files (conf.h, system_ht32.c, startup.s…).'),
      installLabel,
      dontShowLabel
    ).then(sel => {
      if (sel === installLabel) {
        vscode.commands.executeCommand('workbench.extensions.installExtension', WIZARD_ID)
          .then(undefined, () => {
            vscode.window.showWarningMessage(
              vscode.l10n.t('Could not install Holtek Configuration Wizard from Marketplace. Please install the .vsix manually.')
            );
          });
      } else if (sel === dontShowLabel) {
        ctx.globalState.update(SUPPRESS_KEY, true);
      }
    });
  };

  const run = () => {
    // Use onDidChange to wait for all extensions to finish loading after trust is granted.
    // This avoids a false-negative where getExtension() returns undefined during the brief
    // window between activation and extension host fully populating the extensions list.
    const sub = vscode.extensions.onDidChange(() => {
      if (vscode.extensions.getExtension(WIZARD_ID)) { sub.dispose(); }
    });
    ctx.subscriptions.push(sub);
    // Fallback timeout: if no extension change fires within 3 s, check and prompt if needed.
    setTimeout(() => { sub.dispose(); showPrompt(); }, 3000);
  };

  // In Restricted Mode other extensions are disabled, so getExtension() returns undefined
  // even if the wizard is installed. Wait until the workspace is trusted before running.
  if (vscode.workspace.isTrusted) {
    run();
  } else {
    const trustSub = vscode.workspace.onDidGrantWorkspaceTrust(() => {
      trustSub.dispose();
      run();
    });
    ctx.subscriptions.push(trustSub);
  }
}

/** Populate the Problems panel with prebuilt-binary warnings. */
function applyPrebuiltDiagnostics(warnings: { file: string; projName: string }[]) {
  prebuiltDiagCollection.clear();
  if (!warnings.length) { return; }
  const diagMap = new Map<string, vscode.Diagnostic[]>();
  for (const { file: absPath, projName } of warnings) {
    const uri = vscode.Uri.file(absPath);
    const msg = projName
      ? vscode.l10n.t("Prebuilt binary skipped — Keil-compiled, not usable by GNU toolchain. Add equivalent .a to project: {0}", projName)
      : vscode.l10n.t("Prebuilt binary skipped — Keil-compiled, not usable by GNU toolchain.");
    const diag = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 0),
      msg,
      vscode.DiagnosticSeverity.Warning
    );
    diag.source = 'HT32 Convert';
    const key = uri.toString();
    if (!diagMap.has(key)) { diagMap.set(key, []); }
    diagMap.get(key)!.push(diag);
  }
  for (const [uriStr, diags] of diagMap) {
    prebuiltDiagCollection.set(vscode.Uri.parse(uriStr), diags);
  }
}

/** Populate the Problems panel with general conversion warnings (device not found, missing paths, etc.) */
function applyConvertDiagnostics(entries: { message: string; file: string; line?: number; col?: number; len?: number }[]) {
  convertDiagCollection.clear();
  if (!entries.length) { return; }
  const diagMap = new Map<string, vscode.Diagnostic[]>();
  for (const e of entries) {
    const ln  = e.line ?? 0;
    const col = e.col  ?? 0;
    const endCol = (e.len !== undefined) ? col + e.len : Number.MAX_SAFE_INTEGER;
    const diag = new vscode.Diagnostic(
      new vscode.Range(ln, col, ln, endCol),
      e.message,
      vscode.DiagnosticSeverity.Warning
    );
    diag.source = 'HT32 Convert';
    const key = vscode.Uri.file(e.file).toString();
    if (!diagMap.has(key)) { diagMap.set(key, []); }
    diagMap.get(key)!.push(diag);
  }
  for (const [uriStr, diags] of diagMap) {
    convertDiagCollection.set(vscode.Uri.parse(uriStr), diags);
  }
}

/** ====== helpers ====== */
/** Show a centered WebviewPanel input dialog. Returns the entered string, or undefined if cancelled. */
function showInputDialog(opts: {
  title: string;
  prompt: string;
  value: string;
  placeHolder?: string;
  validateInput?: (v: string) => string | undefined;
}): Promise<string | undefined> {
  return new Promise(resolve => {
    const panel = vscode.window.createWebviewPanel(
      'ht32InputDialog', opts.title, vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: false },
    );
    let resolved = false;
    const done = (v: string | undefined) => { if (!resolved) { resolved = true; resolve(v); } };

    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<style>
  body { display:flex; align-items:center; justify-content:center; height:100vh; margin:0;
         background:var(--vscode-editor-background); color:var(--vscode-foreground);
         font-family:var(--vscode-font-family); font-size:var(--vscode-font-size); }
  .card { background:var(--vscode-editorWidget-background);
          border:1px solid var(--vscode-editorWidget-border,#454545);
          border-radius:6px; padding:24px 28px; width:380px; box-shadow:0 4px 20px #0006; }
  h2 { margin:0 0 8px; font-size:1.1em; font-weight:600; }
  p  { margin:0 0 14px; color:var(--vscode-descriptionForeground); font-size:.9em; }
  input { width:100%; box-sizing:border-box; padding:5px 8px;
          background:var(--vscode-input-background); color:var(--vscode-input-foreground);
          border:1px solid var(--vscode-input-border,#3c3c3c); border-radius:3px;
          font-size:1em; outline:none; }
  input:focus { border-color:var(--vscode-focusBorder,#007fd4); }
  .err { color:var(--vscode-inputValidation-errorForeground,#f48771); font-size:.85em; margin-top:6px; min-height:1em; }
  .row { display:flex; justify-content:flex-end; gap:8px; margin-top:16px; }
  button { padding:5px 16px; border:none; border-radius:3px; cursor:pointer; font-size:.9em; }
  #ok  { background:var(--vscode-button-background); color:var(--vscode-button-foreground); }
  #ok:hover  { background:var(--vscode-button-hoverBackground); }
  #cancel { background:var(--vscode-button-secondaryBackground,#3a3d41);
             color:var(--vscode-button-secondaryForeground,#ccc); }
  #cancel:hover { background:var(--vscode-button-secondaryHoverBackground,#45494e); }
</style></head><body>
<div class="card">
  <h2>${esc(opts.title)}</h2>
  <p>${esc(opts.prompt)}</p>
  <input id="inp" type="text" value="${esc(opts.value)}" placeholder="${esc(opts.placeHolder ?? opts.value)}" autofocus />
  <p id="err" class="err"></p>
  <div class="row"><button id="cancel">${esc(vscode.l10n.t('Cancel'))}</button><button id="ok">${esc(vscode.l10n.t('OK'))}</button></div>
</div>
<script>
  const vscode = acquireVsCodeApi();
  const inp = document.getElementById('inp');
  inp.select();
  const err = document.getElementById('err');
  const submit = () => { err.textContent = ''; vscode.postMessage({ type: 'ok', value: inp.value.trim() || inp.placeholder }); };
  document.getElementById('ok').addEventListener('click', submit);
  document.getElementById('cancel').addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') vscode.postMessage({ type: 'cancel' }); });
  window.addEventListener('message', e => { if (e.data.type === 'validationError') { err.textContent = e.data.message; inp.focus(); } });
  inp.focus();
</script></body></html>`;

    vscode.commands.executeCommand('workbench.action.maximizeEditorGroup');

    panel.webview.onDidReceiveMessage(msg => {
      if (msg.type === 'ok') {
        const error = opts.validateInput?.(msg.value);
        if (error) {
          panel.webview.postMessage({ type: 'validationError', message: error });
          return;
        }
        done(msg.value);
      } else {
        done(undefined);
      }
      panel.dispose();
    });
    panel.onDidDispose(() => {
      vscode.commands.executeCommand('workbench.action.evenEditorWidths');
      done(undefined);
    });
  });
}

/** Webview panel for picking multiple items from a list. Returns selected labels, or undefined if cancelled. */
function pickMultiPanel(opts: {
  title: string;
  items: string[];
  emptyMessage?: string;
}): Promise<string[] | undefined> {
  if (opts.items.length === 0) {
    vscode.window.showInformationMessage(opts.emptyMessage ?? vscode.l10n.t('No items available.'), { modal: true });
    return Promise.resolve(undefined);
  }
  return new Promise(resolve => {
    const panel = vscode.window.createWebviewPanel(
      'ht32MultiPick', opts.title, vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: false },
    );
    let resolved = false;
    const done = (v: string[] | undefined) => { if (!resolved) { resolved = true; resolve(v); } };

    const nonce = crypto.randomUUID().replace(/-/g, '');
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const addSelectedLabel = escScript(JSON.stringify(vscode.l10n.t('Add Selected')));
    const cancelLabel = esc(vscode.l10n.t('Cancel'));
    const itemsJson = escScript(JSON.stringify(opts.items));

    panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
<style>
  body { display:flex; align-items:center; justify-content:center; height:100vh; margin:0;
         background:rgba(0,0,0,0.4); font-family:var(--vscode-font-family); font-size:var(--vscode-font-size); color:var(--vscode-foreground); }
  .card { background:var(--vscode-editorWidget-background); border:1px solid var(--vscode-editorWidget-border,#454545);
          border-radius:6px; padding:24px 28px; min-width:320px; max-width:480px; box-shadow:0 8px 32px rgba(0,0,0,0.5); }
  h2 { margin:0 0 16px; font-size:1.1em; font-weight:600; }
  .list { display:flex; flex-direction:column; gap:4px; margin-bottom:20px; }
  .item { padding:8px 12px; border-radius:3px; cursor:pointer; border:1px solid var(--vscode-panel-border);
          background:var(--vscode-editor-background); display:flex; align-items:center; gap:10px; user-select:none; }
  .item:hover { border-color:var(--vscode-focusBorder); }
  .item.selected { background:var(--vscode-button-background); color:var(--vscode-button-foreground); border-color:var(--vscode-button-background); }
  .check { font-size:1em; width:16px; text-align:center; }
  .label { flex:1; }
  .footer { display:flex; justify-content:flex-end; gap:8px; }
  button { padding:5px 16px; border:none; border-radius:3px; cursor:pointer; font-size:.9em; }
  #ok  { background:var(--vscode-button-background); color:var(--vscode-button-foreground); }
  #ok:hover  { background:var(--vscode-button-hoverBackground); }
  #cancel { background:var(--vscode-button-secondaryBackground,#3a3d41); color:var(--vscode-button-secondaryForeground,#ccc); }
  #cancel:hover { background:var(--vscode-button-secondaryHoverBackground,#45494e); }
</style></head><body>
<div class="card">
  <h2>${esc(opts.title)}</h2>
  <div class="list" id="list"></div>
  <div class="footer">
    <button id="cancel">${cancelLabel}</button>
    <button id="ok" disabled>${esc(vscode.l10n.t('Add Selected'))} (0)</button>
  </div>
</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const items = ${itemsJson};
  const selected = new Set();
  const okBtn = document.getElementById('ok');
  const list  = document.getElementById('list');

  function updateOk() {
    okBtn.textContent = ${addSelectedLabel} + ' (' + selected.size + ')';
    okBtn.disabled = selected.size === 0;
  }

  items.forEach((label, i) => {
    const row = document.createElement('div');
    row.className = 'item';
    row.innerHTML = '<span class="check"></span><span class="label">' + label.replace(/&/g,'&amp;').replace(/</g,'&lt;') + '</span>';
    row.addEventListener('click', () => {
      if (selected.has(i)) { selected.delete(i); row.classList.remove('selected'); row.querySelector('.check').textContent = ''; }
      else { selected.add(i); row.classList.add('selected'); row.querySelector('.check').textContent = '✓'; }
      updateOk();
    });
    list.appendChild(row);
  });

  okBtn.addEventListener('click', () => {
    if (selected.size === 0) return;
    const indices = [...selected].filter(i => i >= 0 && i < items.length);
    vscode.postMessage({ type: 'ok', indices });
  });
  document.getElementById('cancel').addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));
</script></body></html>`;

    vscode.commands.executeCommand('workbench.action.maximizeEditorGroup');

    panel.webview.onDidReceiveMessage(msg => {
      if (msg.type === 'ok') {
        done((msg.indices as number[]).sort((a, b) => a - b).map(i => opts.items[i]));
      } else {
        done(undefined);
      }
      panel.dispose();
    });
    panel.onDidDispose(() => {
      vscode.commands.executeCommand('workbench.action.evenEditorWidths');
      done(undefined);
    });
  });
}

/** Webview panel for per-file build settings (exclude, execute-only, execute-from-RAM, ROM region). */
function showFileSettingsPanel(
  fileName: string,
  current: { exclude?: true; xo?: true; ram?: true; rom?: { origin: string; length: string } },
  romRegions: Array<{ name: string; origin: string; length: string }>,
): Promise<{ exclude?: true; xo?: true; ram?: true; rom?: { origin: string; length: string } } | undefined> {
  return new Promise(resolve => {
    const panel = vscode.window.createWebviewPanel(
      'ht32FileSettings',
      vscode.l10n.t('File Settings: {0}', fileName),
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: false },
    );
    let resolved = false;
    const done = (v: typeof current | undefined) => { if (!resolved) { resolved = true; resolve(v); } };

    const nonce = crypto.randomUUID().replace(/-/g, '');
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    const regionOptions = [
      { value: '0', label: vscode.l10n.t('Default (FLASH)'), desc: vscode.l10n.t('Place in primary flash region') },
      ...romRegions.map((r, idx) => ({
        value: String(idx + 1),  // use stable index as value; look up origin/length on host side
        label: r.name,
        desc: `ORIGIN = ${r.origin}, LENGTH = ${r.length}`,
      })),
    ];
    const currentRomIdx = current.rom
      ? romRegions.findIndex(r => r.origin === current.rom!.origin && r.length === current.rom!.length) + 1
      : 0;

    const regionOptionsHtml = regionOptions.map(o =>
      `<option value="${esc(o.value)}"${o.value === String(currentRomIdx) ? ' selected' : ''}>${esc(o.label)} — ${esc(o.desc)}</option>`
    ).join('');

    const i18n = {
      title:        vscode.l10n.t('File Settings: {0}', fileName),
      exclude:      vscode.l10n.t('Exclude from build'),
      excludeDesc:  vscode.l10n.t('File will not be compiled or assembled.'),
      xo:           vscode.l10n.t('Execute-only (-mpure-code)'),
      xoDesc:       vscode.l10n.t('Marks the file\'s code section as execute-only (no data reads). Cortex-M23/M33 only.'),
      ram:          vscode.l10n.t('Execute from RAM'),
      ramDesc:      vscode.l10n.t('Code is stored in Flash and copied to RAM at startup. Useful for time-critical routines or Flash self-programming.'),
      romRegion:    vscode.l10n.t('ROM Region'),
      romDesc:      vscode.l10n.t('Place this file\'s code in a specific memory region (e.g. OPT_B).'),
      apply:        vscode.l10n.t('Apply'),
      cancel:       vscode.l10n.t('Cancel'),
    };

    panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
<style>
  body { display:flex; align-items:center; justify-content:center; height:100vh; margin:0;
         background:rgba(0,0,0,0.4); font-family:var(--vscode-font-family); font-size:var(--vscode-font-size); color:var(--vscode-foreground); }
  .card { background:var(--vscode-editorWidget-background); border:1px solid var(--vscode-editorWidget-border,#454545);
          border-radius:6px; padding:24px 28px; width:420px; max-width:90vw; box-shadow:0 8px 32px rgba(0,0,0,0.5); }
  h2 { margin:0 0 20px; font-size:1.05em; font-weight:600; word-break:break-all; }
  .field { margin-bottom:16px; }
  .toggle-row { display:flex; align-items:flex-start; gap:10px; padding:8px 10px; border-radius:3px;
                border:1px solid var(--vscode-panel-border); cursor:pointer; user-select:none; }
  .toggle-row:hover { border-color:var(--vscode-focusBorder); }
  .toggle-row input[type="checkbox"] { margin-top:2px; width:15px; height:15px; cursor:pointer;
                                       accent-color:var(--vscode-button-background); flex-shrink:0; }
  .toggle-text { display:flex; flex-direction:column; gap:2px; }
  .toggle-label { font-weight:600; font-size:0.92em; }
  .toggle-desc  { font-size:0.82em; color:var(--vscode-descriptionForeground); }
  .toggle-row.disabled { opacity:0.4; pointer-events:none; }
  .field.disabled select { opacity:0.4; pointer-events:none; }
  .field-label { font-size:0.82em; font-weight:600; margin-bottom:5px; color:var(--vscode-foreground); }
  .field-desc  { font-size:0.80em; color:var(--vscode-descriptionForeground); margin-bottom:5px; }
  select { width:100%; padding:5px 8px; background:var(--vscode-dropdown-background,var(--vscode-input-background));
           color:var(--vscode-dropdown-foreground,var(--vscode-foreground));
           border:1px solid var(--vscode-dropdown-border,var(--vscode-input-border,#3c3c3c));
           border-radius:3px; font-size:0.92em; cursor:pointer; }
  select:focus { outline:1px solid var(--vscode-focusBorder); }
  .footer { display:flex; justify-content:flex-end; gap:8px; margin-top:24px; }
  button { padding:5px 18px; border:none; border-radius:3px; cursor:pointer; font-size:.9em; }
  #apply  { background:var(--vscode-button-background); color:var(--vscode-button-foreground); }
  #apply:hover  { background:var(--vscode-button-hoverBackground); }
  #cancel { background:var(--vscode-button-secondaryBackground,#3a3d41); color:var(--vscode-button-secondaryForeground,#ccc); }
  #cancel:hover { background:var(--vscode-button-secondaryHoverBackground,#45494e); }
</style></head><body>
<div class="card">
  <h2>${esc(i18n.title)}</h2>
  <div class="field">
    <label class="toggle-row">
      <input type="checkbox" id="exclude"${current.exclude ? ' checked' : ''}>
      <span class="toggle-text">
        <span class="toggle-label">${esc(i18n.exclude)}</span>
        <span class="toggle-desc">${esc(i18n.excludeDesc)}</span>
      </span>
    </label>
  </div>
  <div class="field">
    <label class="toggle-row">
      <input type="checkbox" id="xo"${current.xo ? ' checked' : ''}>
      <span class="toggle-text">
        <span class="toggle-label">${esc(i18n.xo)}</span>
        <span class="toggle-desc">${esc(i18n.xoDesc)}</span>
      </span>
    </label>
  </div>
  <div class="field">
    <label class="toggle-row${current.rom ? ' disabled' : ''}" id="ram-row">
      <input type="checkbox" id="ram"${current.ram ? ' checked' : ''}${current.rom ? ' disabled' : ''}>
      <span class="toggle-text">
        <span class="toggle-label">${esc(i18n.ram)}</span>
        <span class="toggle-desc">${esc(i18n.ramDesc)}</span>
      </span>
    </label>
  </div>
  <div class="field${current.ram ? ' disabled' : ''}" id="rom-field">
    <div class="field-label">${esc(i18n.romRegion)}</div>
    <div class="field-desc">${esc(i18n.romDesc)}</div>
    <select id="rom"${current.ram ? ' disabled' : ''}>${regionOptionsHtml}</select>
  </div>
  <div class="footer">
    <button id="cancel">${esc(i18n.cancel)}</button>
    <button id="apply">${esc(i18n.apply)}</button>
  </div>
</div>
<script nonce="${nonce}">
  const vsc = acquireVsCodeApi();
  const ramCb   = document.getElementById('ram');
  const romSel  = document.getElementById('rom');
  const ramRow  = document.getElementById('ram-row');
  const romFld  = document.getElementById('rom-field');
  ramCb.addEventListener('change', () => {
    if (ramCb.checked) {
      romSel.value = '0';
      romFld.classList.add('disabled');
      romSel.disabled = true;
    } else {
      romFld.classList.remove('disabled');
      romSel.disabled = false;
    }
  });
  romSel.addEventListener('change', () => {
    if (romSel.value !== '0') {
      ramCb.checked = false;
      ramRow.classList.add('disabled');
      ramCb.disabled = true;
    } else {
      ramRow.classList.remove('disabled');
      ramCb.disabled = false;
    }
  });
  document.getElementById('apply').addEventListener('click', () => {
    const romIdx = parseInt(romSel.value, 10);
    vsc.postMessage({ type: 'apply',
      exclude: document.getElementById('exclude').checked,
      xo:      document.getElementById('xo').checked,
      ram:     ramCb.checked,
      romIdx:  isNaN(romIdx) ? 0 : romIdx });
  });
  document.getElementById('cancel').addEventListener('click', () => vsc.postMessage({ type: 'cancel' }));
</script></body></html>`;

    vscode.commands.executeCommand('workbench.action.maximizeEditorGroup');

    panel.webview.onDidReceiveMessage(msg => {
      if (msg.type === 'apply') {
        const result: typeof current = {};
        if (msg.exclude) result.exclude = true;
        if (msg.xo)      result.xo = true;
        const idx = typeof msg.romIdx === 'number' ? msg.romIdx : 0;
        if (idx > 0 && idx <= romRegions.length) {
          result.rom = { origin: romRegions[idx - 1].origin, length: romRegions[idx - 1].length };
        } else if (msg.ram) {
          result.ram = true;
        }
        done(result);
      } else {
        done(undefined);
      }
      panel.dispose();
    });
    panel.onDidDispose(() => {
      vscode.commands.executeCommand('workbench.action.evenEditorWidths');
      done(undefined);
    });
  });
}

async function withProgress<T>(title: string, task: () => Promise<T> | T): Promise<T | undefined> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, async () => {
    try {
      const r = await task();
      return r;
    } catch (err: any) {
      const msg = err?.message || String(err);
      logError(`${title} failed: ${msg}`);
      vscode.window.showErrorMessage(msg);
      return undefined;
    }
  });
}



async function pickFile(globLabel: string, exts: string | string[], defaultUri?: vscode.Uri): Promise<string | undefined> {
  const filters: Record<string, string[]> = {};
  filters[globLabel] = Array.isArray(exts) ? exts : [exts];
  const pick = await vscode.window.showOpenDialog({ canSelectMany: false, filters, defaultUri });
  return pick?.[0]?.fsPath;
}
function ensureDir(fileOrDir: string) {
  const dir = fileOrDir.endsWith(path.sep) ? fileOrDir : path.dirname(fileOrDir);
  fs.mkdirSync(dir, { recursive: true });
}
function writeJsonPretty(file: string, obj: unknown) {
  ensureDir(file);
  const rel = file.replace(/\\/g, '/').split('/').slice(-2).join('/');
  if (LOG_WRITE) logInfo(`Write → ${rel}`);
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}
function setContextHasProject(val: boolean) {
  vscode.commands.executeCommand('setContext', 'ht32.hasProject', val);
}

async function runTask(label: string): Promise<vscode.TaskExecution | undefined> {
  const tasks = await fetchTasksCached();
  const t = tasks.find(t => t.name === label || (t as any).detail === label || (t as any).definition?.label === label);
  if (!t) {
    vscode.window.showErrorMessage(vscode.l10n.t('Task "{0}" not found. Generate tasks.json first.', label));
    return undefined;
  }
  // Skip if already running: re-executing a task with panel:"dedicated" triggers VS Code's
  // "task is already running" QuickPick, which appears as a confusing single-item picker.
  if (vscode.tasks.taskExecutions.some(e =>
    e.task.name === label || (e.task as any).definition?.label === label
  )) return undefined;
  return vscode.tasks.executeTask(t);
}

function setBuildRunning(running: boolean) {
  buildRunning = running;
  vscode.commands.executeCommand('setContext', 'ht32.isBuilding', running);
}

async function fetchTasksCached(): Promise<vscode.Task[]> {
  const wsFolder = vscode.workspace.workspaceFolders?.[0];
  const tasksJson = wsFolder ? path.join(wsFolder.uri.fsPath, '.vscode', 'tasks.json') : '';
  const mtime = tasksJson && fs.existsSync(tasksJson) ? fs.statSync(tasksJson).mtimeMs : 0;
  if (_taskCache && _taskCache.path === tasksJson && _taskCache.mtime === mtime) return _taskCache.tasks;
  const tasks = await vscode.tasks.fetchTasks();
  _taskCache = { tasks, mtime, path: tasksJson };
  return tasks;
}

async function startBuildTask(label: string) {
  const tasks = await fetchTasksCached();
  const t = tasks.find(t => t.name === label || (t as any).definition?.label === label);
  if (!t) {
    vscode.window.showErrorMessage(vscode.l10n.t('Task "{0}" not found. Generate tasks.json first.', label));
    return;
  }
  if (vscode.tasks.taskExecutions.some(e =>
    e.task.name === label || (e.task as any).definition?.label === label
  )) return;
  await vscode.tasks.executeTask(t);
}

const HT32_VSCODE_DIRNAME = 'HT32_VSCode';

const BG_BASE     = 'Project';
const BG_BASE_OLD = 'build-gen';   // kept for sort priority in existing old-layout dirs

/** bg dir → config name suffix（與 generateTasksAndLaunchAndMakefile 內的 bgSuffix 邏輯相同） */
function bgDirSuffix(dir: string): string {
  const m = dir.match(/^(?:Project_|build-gen-)(\w+)$/i);
  if (m) return m[1].toUpperCase();
  const dirLc = dir.toLowerCase();
  if (dirLc === BG_BASE.toLowerCase() || dirLc === BG_BASE_OLD.toLowerCase()) return '';
  return dir.toUpperCase();
}

/** config name "(SUFFIX)" → bg dir name; falls back to BG_BASE if no suffix or not found */
function bgDirFromConfigName(configName: string, bgParentDir: string): string {
  const m = configName.match(/\(([^)]+)\)$/);
  const suffix = m ? m[1] : '';
  if (!fs.existsSync(bgParentDir)) return BG_BASE;
  const found = fs.readdirSync(bgParentDir).find(d =>
    isBgDir(bgParentDir, d) && bgDirSuffix(d) === suffix
  );
  return found ?? BG_BASE;
}

/** A directory is a bgDir if it contains project.meta.json. */
function isBgDir(parentDir: string, d: string): boolean {
  try {
    return fs.statSync(path.join(parentDir, d)).isDirectory() &&
           fs.existsSync(path.join(parentDir, d, 'project.meta.json'));
  } catch { return false; }
}

function currentWsRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/** Parent directory for all project dirs (Project, Project_xxx, …).
 *  Layout: workspaceFolder IS HT32_VSCode/ → Project dirs sit directly inside it. */
function bgParent(root: string): string {
  if (path.basename(root).toLowerCase() === HT32_VSCODE_DIRNAME.toLowerCase()) return root;
  return path.join(root, HT32_VSCODE_DIRNAME);
}

/** VS Code workspace root to open after conversion.
 *  New layout: HT32_VSCode/ (inside project root).
 *  Old layout: project root itself. */
function computeWsOpenRoot(root: string): string {
  const bp = bgParent(root);
  return path.basename(bp).toLowerCase() === HT32_VSCODE_DIRNAME.toLowerCase() ? bp : root;
}

/**
 * Ensures the debug adapter for bgDir is ready to use.
 *
 * - Stored serial still connected  → returns { serial, changed: false }
 * - Stored serial stale            → clears settings, falls through to multi-adapter check
 * - 0 or 1 adapter, no stored SN  → returns { serial: '', changed: false } (auto-detect)
 * - 2+ adapters, no stored SN     → shows QuickPick; if user picks one with real serial,
 *                                    stores it and regenerates tasks/launch
 * - User cancels QuickPick        → returns false
 */
/** Webview panel for picking one adapter from multiple connected adapters.
 *  Each row has an [Info] button that probes the adapter via OpenOCD (causes LED to flash)
 *  and shows FW/Target inline — independent of whether the project uses pyocd or openocd.
 *  Returns the selected adapter, or undefined if cancelled. */
async function pickAdapterPanel(
  adapters: Array<{ serial: string; label: string }>,
  debugInterface: string,
  ocdExe: string,
  ocdRoot: string,
  adapterSpeed: string,
): Promise<{ serial: string; label: string } | undefined> {
  return new Promise(resolve => {
    const panel = vscode.window.createWebviewPanel(
      'ht32AdapterPick',
      vscode.l10n.t('Select Debug Adapter'),
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: false },
    );

    const nonce = crypto.randomUUID().replace(/-/g, '');
    const i18n = {
      title:       vscode.l10n.t('Select Debug Adapter'),
      subtitle:    vscode.l10n.t('Multiple debug adapters detected. Click Info to identify before selecting.'),
      info:        vscode.l10n.t('Info'),
      querying:    vscode.l10n.t('Reading adapter info…'),
      cancel:      vscode.l10n.t('Cancel'),
      noSerial:    vscode.l10n.t('(no unique serial)'),
    };
    const rows = adapters.map(a => ({
      serial:       a.serial,
      label:        a.label || i18n.noSerial,
      displayLabel: a.serial
        ? `${a.label || vscode.l10n.t('Adapter')} (${a.serial.slice(-8)})`
        : (a.label || vscode.l10n.t('Adapter')),
    }));

    panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size);
         color: var(--vscode-foreground); background: rgba(0,0,0,0.4);
         margin: 0; display: flex; align-items: center; justify-content: center; height: 100vh; }
  .container { border: 1px solid var(--vscode-editorWidget-border, #454545); border-radius: 6px;
               padding: 24px 28px; width: 480px; max-width: 90vw;
               background: var(--vscode-editorWidget-background);
               box-shadow: 0 8px 32px rgba(0,0,0,0.5); }
  h3   { margin: 0 0 6px 0; font-size: 1.1em; }
  .sub { color: var(--vscode-descriptionForeground); margin-bottom: 18px; font-size: 0.95em; }
  #mainGrid { display: grid; grid-template-columns: 1fr auto;
              gap: 5px 8px; align-items: center; margin: 14px 0; }
  .adapter-name { border: 1px solid var(--vscode-panel-border); border-radius: 3px;
                  padding: 6px 10px; font-weight: 500; }
  .probe-area { grid-column: 1 / -1; font-family: var(--vscode-editor-font-family);
                font-size: 0.95em; background: var(--vscode-textCodeBlock-background);
                border: 1px solid var(--vscode-panel-border); border-radius: 3px;
                padding: 8px 12px; white-space: pre; display: none; }
  .probe-loading { color: var(--vscode-descriptionForeground); font-style: italic; }
  .footer-selects { display: flex; gap: 8px; flex-wrap: wrap; padding: 4px 0; }
  button { padding: 5px 14px; cursor: pointer; border-radius: 2px; font-size: var(--vscode-font-size);
           border: 1px solid var(--vscode-button-border, transparent); }
  .btn-info   { background: var(--vscode-button-secondaryBackground);
                color: var(--vscode-button-secondaryForeground); }
  .btn-info:hover   { background: var(--vscode-button-secondaryHoverBackground); }
  .btn-select { background: var(--vscode-button-background);
                color: var(--vscode-button-foreground); }
  .btn-select:hover { background: var(--vscode-button-hoverBackground); }
  .btn-cancel { background: var(--vscode-button-secondaryBackground);
                color: var(--vscode-button-secondaryForeground); }
  .btn-cancel:hover { background: var(--vscode-button-secondaryHoverBackground); }
</style>
</head>
<body>
<div class="container">
<h3 id="title"></h3>
<div class="sub" id="sub"></div>
<div id="mainGrid"></div>
</div>
<script nonce="${nonce}">
  const vsc = acquireVsCodeApi();
  const i18n = ${escScript(JSON.stringify(i18n))};
  const rows = ${escScript(JSON.stringify(rows))};

  document.getElementById('title').textContent = i18n.title;
  document.getElementById('sub').textContent   = i18n.subtitle;

  const grid = document.getElementById('mainGrid');

  // Probe result area (spans both grid columns, hidden until queried)
  const probeEl = document.createElement('div');
  probeEl.className = 'probe-area';

  // Adapter rows: name (col 1) + Info button (col 2)
  rows.forEach((r, i) => {
    const nameEl = document.createElement('span');
    nameEl.className = 'adapter-name';
    nameEl.textContent = r.displayLabel;
    grid.appendChild(nameEl);

    const infoBtn = document.createElement('button');
    infoBtn.className = 'btn-info';
    infoBtn.textContent = i18n.info;
    infoBtn.disabled = !r.serial;
    infoBtn.onclick = () => {
      probeEl.style.display = 'block';
      probeEl.className = 'probe-area probe-loading';
      probeEl.textContent = i18n.querying;
      vsc.postMessage({ command: 'queryInfo', idx: i });
    };
    grid.appendChild(infoBtn);
  });

  grid.appendChild(probeEl);

  // Footer row: select buttons (col 1) + Cancel (col 2) — same grid, so col 2 aligns with Info
  const selectsEl = document.createElement('div');
  selectsEl.className = 'footer-selects';
  rows.forEach((r, i) => {
    const btn = document.createElement('button');
    btn.className = 'btn-select';
    btn.textContent = r.displayLabel;
    btn.onclick = () => vsc.postMessage({ command: 'select', idx: i });
    selectsEl.appendChild(btn);
  });
  grid.appendChild(selectsEl);

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn-cancel';
  cancelBtn.textContent = i18n.cancel;
  cancelBtn.onclick = () => vsc.postMessage({ command: 'cancel' });
  grid.appendChild(cancelBtn);

  window.addEventListener('message', e => {
    const msg = e.data;
    if (msg.command === 'infoResult') {
      probeEl.style.display = 'block';
      probeEl.className = 'probe-area';
      probeEl.textContent = msg.text;
    }
  });
</script>
</body>
</html>`;

    vscode.commands.executeCommand('workbench.action.maximizeEditorGroup');

    let settled = false;
    const done = (val: { serial: string; label: string } | undefined) => {
      if (!settled) { settled = true; resolve(val); }
    };

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (msg.command === 'select') {
        done(adapters[msg.idx]);  // resolve before dispose — onDidDispose fires after
        panel.dispose();
      } else if (msg.command === 'cancel') {
        done(undefined);
        panel.dispose();
      } else if (msg.command === 'queryInfo') {
        const sel = adapters[msg.idx as number];
        if (!sel) { panel.webview.postMessage({ command: 'infoResult', text: '?' }); return; }
        const ifaceCfg = selectIfaceCfgForProbe(debugInterface, ocdRoot);
        const text = await runOpenocdProbe(ocdExe, ifaceCfg, sel.serial, adapterSpeed);
        panel.webview.postMessage({ command: 'infoResult', text });
      }
    });
    panel.onDidDispose(() => {
      vscode.commands.executeCommand('workbench.action.evenEditorWidths');
      done(undefined);
    });
  });
}

async function ensureAdapterReady(
  bgDir: string,
  wsRoot: string,
): Promise<{ serial: string; changed: boolean } | false> {
  const projSettings = readProjectSettings(bgDir);
  const debugInterface = projSettings.debugInterface ?? 'CMSIS-DAP';
  const stored = projSettings.adapterSerial?.trim() ?? '';

  const adapters = await scanAdapters(debugInterface);
  if (stored) {
    if (adapters.some(a => a.serial === stored)) return { serial: stored, changed: false };
    // Stale serial: clear and regenerate tasks to remove old --probe from tasks.json
    writeProjectSettings(bgDir, { ...projSettings, adapterSerial: '' });
    generateTasksAndLaunchAndMakefile(wsRoot).catch(() => {});
  }
  if (adapters.length <= 1) return { serial: '', changed: false };

  const ocdRoot = path.join(extensionPath, 'openocd').replace(/\\/g, '/');
  const ocdExe  = (vscode.workspace.getConfiguration('ht32').get<string>('openocdPath', '').trim())
                  || `${ocdRoot}/bin/openocd.exe`;

  const sel = await pickAdapterPanel(
    adapters, debugInterface, ocdExe, ocdRoot, projSettings.adapterSpeed ?? '',
  );
  if (!sel) return false;

  if (sel.serial) {
    const fresh = readProjectSettings(bgDir);
    writeProjectSettings(bgDir, { ...fresh, adapterSerial: sel.serial });
    // Regenerate tasks/launch in background — caller uses in-memory config for this run
    generateTasksAndLaunchAndMakefile(wsRoot).catch(() => {});
  }
  return { serial: sel.serial, changed: !!sel.serial };
}

/** Patch adapter serial in a cortex-debug launch config (in-memory, not launch.json). */
function patchConfigSerial(config: any, serial: string): any {
  if ((config.servertype ?? '') === 'pyocd') {
    const raw: string[] = config.serverArgs ?? [];
    const args: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === '--probe') { i++; continue; }  // drop existing --probe <value>
      args.push(raw[i]);
    }
    if (serial) args.push('--probe', serial);
    return { ...config, serverArgs: args };
  }
  // openocd (and anything else using openOCDPreConfigLaunchCommands)
  const cmds: string[] = (config.openOCDPreConfigLaunchCommands ?? [])
    .filter((c: string) => !c.startsWith('adapter serial '));
  if (serial) cmds.push(`adapter serial ${serial}`);
  return { ...config, openOCDPreConfigLaunchCommands: cmds };
}

/** Build / Clean 按鈕的智慧路由：
 *  - 只有一個 build-gen → 直接執行
 *  - 多個 build-gen    → QuickPick 讓使用者選擇
 */
async function smartRunTask(kind: 'build' | 'clean' | 'download' | 'erase') {
  const root = currentWsRoot();
  if (!root) { vscode.window.showErrorMessage(vscode.l10n.t('No workspace folder open.')); return; }

  let bgDirs: string[] = [];
  try {
    const parent  = bgParent(root);
    const activeBg = vscode.workspace.getConfiguration('ht32').get<string>('activeBuildGen') || '';
    const projectOrder = readProjectOrder(parent);
    const allowedBgs = projectOrder ? new Set(projectOrder) : undefined;
    bgDirs = fs.readdirSync(parent)
      .filter(d =>
        isBgDir(parent, d) &&
        fs.existsSync(path.join(parent, d, 'Makefile')) &&
        (!activeBg || d === activeBg) &&
        (!allowedBgs || allowedBgs.has(d)));
    if (projectOrder) {
      const orderMap = new Map(projectOrder.map((p, i) => [p, i]));
      bgDirs.sort((a, b) => (orderMap.get(a) ?? 9999) - (orderMap.get(b) ?? 9999) || a.localeCompare(b));
    } else {
      bgDirs.sort((a, b) => (a === BG_BASE || a === BG_BASE_OLD) ? -1 : (b === BG_BASE || b === BG_BASE_OLD) ? 1 : a.localeCompare(b));
    }
  } catch (e: any) {
    logError(`Failed to read project list: ${e?.message ?? e}`);
  }

  if (bgDirs.length === 0) {
    vscode.window.showErrorMessage(vscode.l10n.t('No Project directory found. Convert a project first.'));
    return;
  }

  const suf           = bgDirSuffix;
  const buildLabel    = (d: string) => { const s = suf(d); return s ? `Build ${s}` : 'Build (make)'; };
  const cleanLabel    = (d: string) => { const s = suf(d); return s ? `Clean ${s}` : 'Clean'; };
  const downloadLabel = (d: string) => { const s = suf(d); return s ? `Download ${s}` : 'Download'; };
  const eraseLabel    = (d: string) => { const s = suf(d); return s ? `Erase ${s}` : 'Erase Flash'; };
  const taskLabel     = (d: string) =>
    kind === 'build' ? buildLabel(d) : kind === 'clean' ? cleanLabel(d) :
    kind === 'erase' ? eraseLabel(d) : downloadLabel(d);

  if (kind === 'build') {
    const parent = bgParent(root);
    for (const d of bgDirs) {
      const bgPath = path.join(parent, d);
      const marker = path.join(bgPath, '.needs-rebuild');
      if (fs.existsSync(marker)) {
        const buildDir = path.join(bgPath, 'build');
        if (fs.existsSync(buildDir)) {
          try {
            fs.rmSync(buildDir, { recursive: true, force: true });
          } catch (e) {
            logWarn(`Could not delete build dir: ${e}`);
          }
        }
        try { fs.unlinkSync(marker); } catch {}
      }
    }
  }

  if (bgDirs.length === 1) {
    if (kind === 'download' || kind === 'erase') {
      const tLabel = taskLabel(bgDirs[0]);
      if (vscode.tasks.taskExecutions.some(e =>
        e.task.name === tLabel || (e.task as any).definition?.label === tLabel
      )) return;
      const r = await ensureAdapterReady(path.join(bgParent(root), bgDirs[0]), root);
      if (r === false) return;
      await runTask(tLabel);
      return;
    }
    if (kind === 'build') { await startBuildTask(taskLabel(bgDirs[0])); }
    else                  { await runTask(taskLabel(bgDirs[0])); }
    return;
  }

  // 多個 Project → QuickPick
  // taskLabel is the actual task name used for lookup; label is the localized display string.
  interface SmartItem extends vscode.QuickPickItem { readonly taskLabel: string; }
  const items: SmartItem[] = bgDirs.map(d => ({
    label:       taskLabel(d),
    taskLabel:   taskLabel(d),
    description: (d === BG_BASE || d === BG_BASE_OLD) ? '(active project)' : ''
  }));
  if (kind === 'build') {
    items.push({ label: vscode.l10n.t('Build All'), taskLabel: 'Build All', description: vscode.l10n.t('Build all projects in sequence') });
  }
  if (kind === 'clean') {
    items.push({ label: vscode.l10n.t('Clean All'), taskLabel: 'Clean All', description: vscode.l10n.t('Clean all projects in sequence') });
  }

  const placeHolder =
    kind === 'build'  ? 'Select project to build'  :
    kind === 'clean'  ? 'Select project to clean'  :
    kind === 'erase'  ? 'Select project to erase'  :
    'Select project to download';
  const sel = await vscode.window.showQuickPick(items, { placeHolder }) as SmartItem | undefined;
  if (!sel) return;
  if (kind === 'download' || kind === 'erase') {
    const selectedBg = bgDirs.find(d => taskLabel(d) === sel.taskLabel);
    if (selectedBg) {
      const r = await ensureAdapterReady(path.join(bgParent(root), selectedBg), root);
      if (r === false) return;
    }
  }
  if (kind === 'build') { await startBuildTask(sel.taskLabel); }
  else                  { await runTask(sel.taskLabel); }
}

/** TreeView 選到 project node 時、或 tab 切換時、active project 切換時呼叫。
 *  通知 cpptools provider 切換 active project，強制重新查詢當前檔案設定。 */
function setCppToolsActiveProject(root: string, bgName: string) {
  const bgAbsDir = path.join(bgParent(root), bgName);
  ht32CppToolsProvider.setActiveBgDir(bgAbsDir);
  ht32CppToolsProvider.notifyConfigChange();
  activeProjectItem.text = `$(folder) ${bgName}`;
  activeProjectItem.show();
}



interface ToolchainPaths {
  makePathFull: string | undefined;
  makeExe:      string;
  gccPath:      string | undefined;
  pyocdPath:    string | undefined;
}

/**
 * 解析 make / gcc / pyocd 路徑。
 * gcc 或 make 缺失時顯示單一 warning；使用者點選「Install via winget」後呼叫 onInstalled。
 * pyocd 只在 bgFullDirs 中有 serverType=pyocd 的專案時才檢查（自動安裝，不另外提示）。
 * 傳入空陣列 [] 可跳過 pyocd 檢查。
 */
let _toolchainInstallPromise: Promise<void> | undefined;

async function resolveToolchain(
  root: string,
  bgFullDirs: string[],
  onInstalled: () => Promise<void>,
  skipUI = false
): Promise<ToolchainPaths> {
  const cfg             = vscode.workspace.getConfiguration('ht32');
  const makePathSetting = cfg.get<string>('makePath', '').trim();
  const makePathFull    = makePathSetting || await locateMake(extensionPath);
  const gccPath         = await locateArmGcc();

  if (!skipUI && (!makePathFull || !gccPath)) {
    _toolchainInstallPromise ??= (async () => {
      const missing = [!gccPath && 'arm-none-eabi-gcc', !makePathFull && 'GNU make'].filter(Boolean).join(', ');
      const sel = await vscode.window.showWarningMessage(
        vscode.l10n.t('HT32: {0} not found. Build will not work until the toolchain is installed.', missing),
        vscode.l10n.t('Install via winget')
      );
      if (sel) await ensureToolchain(root, extensionPath, async () => { await onInstalled(); });
    })().finally(() => { _toolchainInstallPromise = undefined; });
  }

  const makeExe = makePathFull ? path.basename(makePathFull).replace(/\.exe$/i, '') : 'make';

  const needsPyocd  = bgFullDirs.some(d => readProjectSettings(d).serverType === 'pyocd');
  // skipUI=true: skip only when not yet cached (would show UI); use cache silently if already set
  const pyocdPath   = needsPyocd
    ? (_pyocdPathCache !== undefined || !skipUI) ? await findOrInstallPyocd(extensionPath) : undefined
    : undefined;

  return { makePathFull, makeExe, gccPath, pyocdPath };
}

/** FWLib bat 產生的模板專案：有 project.meta.json 但無 Makefile，
 *  從 meta + settings 自動產生 Makefile / sources.list / includes.list / defines.list / adefines.list / compile_commands.json。
 *  .vscode/ 由呼叫端在此之後呼叫 generateTasksAndLaunchAndMakefile() 產出。 */
async function initProjectsFromMeta(bgDirs: string[], wsRoot: string, opts?: { force?: boolean }): Promise<void> {
  const gccFound = await locateArmGcc();
  const gcc = gccFound ?? 'arm-none-eabi-gcc';
  for (const bgDir of bgDirs) {
    try {
      // skip if Makefile is newer than both input files (settings/meta unchanged since last open)
      // also require all derived list files to exist — missing lists (e.g. after git clean)
      // must trigger regeneration even when mtime check would otherwise pass
      if (!opts?.force) {
        const makefilePath  = path.join(bgDir, 'Makefile');
        const settingsPath  = path.join(bgDir, 'project.settings.json');
        const metaPath      = path.join(bgDir, 'project.meta.json');
        if (fs.existsSync(makefilePath) && fs.existsSync(settingsPath) && fs.existsSync(metaPath)) {
          const makeMtime     = fs.statSync(makefilePath).mtimeMs;
          const settingsMtime = fs.statSync(settingsPath).mtimeMs;
          const metaMtime     = fs.statSync(metaPath).mtimeMs;
          const allListsExist = ['sources.list', 'includes.list', 'defines.list', 'adefines.list', 'compile_commands.json']
            .every(f => fs.existsSync(path.join(bgDir, f)));
          if (allListsExist && makeMtime > settingsMtime && makeMtime > metaMtime) {
            const makefileContent = fs.readFileSync(makefilePath, 'utf8');
            const ccMatch = makefileContent.match(/^CC\s*:=\s*(.+)$/m);
            const currentCc = (ccMatch?.[1] ?? '').trim().replace(/\\/g, '/');
            if (currentCc === gcc.replace(/\\/g, '/')) { continue; }
          }
        }
      }

      const meta = readProjectMeta(bgDir);
      if (!meta) continue;
      const s = readProjectSettings(bgDir);

      // 1. 產生 Makefile（srcs 先空，refreshDerivedFiles 補 SRCS + compile rules）
      const isLibraryProject = meta.isLibrary ?? false;
      const linkerScripts = isLibraryProject ? [] : (meta.linkerScripts ?? ['../GNU_ARM/linker.ld']);
      const makeText = buildMakefileText({
        target:            s.targetName ?? path.basename(bgDir),
        cc:                gcc,
        mcu:               s.mcu ?? 'cortex-m3',
        srcs:              [],
        linkerScripts,
        isLibrary:         isLibraryProject,
        fpu:               s.fpu,
        floatAbi:          s.floatAbi,
        optimizationLevel: s.optimizationLevel,
        debugInfo:         s.debugInfo,
        useNano:           s.useNano,
        useNosys:          s.useNosys,
        useLto:            s.useLto,
        printfFloat:       s.printfFloat,
        scanfFloat:        s.scanfFloat,
        gcSections:        s.gcSections,
        extraCFlags:       s.extraCFlags,
        extraLDFlags:      s.extraLDFlags,
        extraLibs:         s.extraLibs,
        extraLibNames:     s.extraLibNames,
        extraLibPaths:     s.extraLibPaths,
      });
      fs.writeFileSync(path.join(bgDir, 'Makefile'), makeText);

      // 2. 從 meta 更新 SRCS + sources.list + includes/defines/adefines.list + compile_commands.json
      //    （refreshDerivedFiles 內部已呼叫 regenerateMakefileFlags 寫三個 list 檔）
      await refreshDerivedFiles(bgDir, meta, { skipElfInvalidation: true, ..._vsOpts() });

      // 3. 以 locateArmGcc() 的完整路徑（含 auto-detect）重寫 compile_commands.json，
      //    確保 -isystem 指向正確的 gcc header 目錄（refreshDerivedFiles 內部只讀 VS Code config）
      await writeCCDbFromLists(bgDir, {
        gccFullPath: gcc ?? undefined,
        armCore:     s.mcu ?? 'cortex-m3',
        fpu:         s.fpu,
        floatAbi:    s.floatAbi,
        optimization: s.optimizationLevel,
        debugInfo:   s.debugInfo,
        gcSections:  s.gcSections,
      });
    } catch (e: any) { logError(`initProjectsFromMeta(${bgDir}): ${e?.message ?? e}`); }
    await new Promise<void>(r => setImmediate(r));
  }
}

/** 啟動/工作區變動時自動 attach 已轉換的專案，並聚焦到我們的 View */
async function autoAttachProjectFromWorkspace(ctx: vscode.ExtensionContext, tree: ProjectTreeProvider) {
  const folders = vscode.workspace.workspaceFolders || [];
  for (const f of folders) {
    const root = f.uri.fsPath;
    // 掃描 Project/ 和 Project_*（多專案支援）
    const parent = bgParent(root);
    const hasBuildGen = fs.existsSync(parent) && (() => {
      try {
        return fs.readdirSync(parent).some(d =>
          (isBgDir(parent, d) ||
           (fs.statSync(path.join(parent, d)).isDirectory() &&
            fs.existsSync(path.join(parent, d, 'compile_commands.json')))));
      } catch { return false; }
    })();
    if (hasBuildGen) {
      if (/[^\x00-\x7F]/.test(path.dirname(root))) {
        await vscode.window.showWarningMessage(
          vscode.l10n.t('Project path contains non-ASCII characters (e.g. Chinese). GDB and pyOCD may fail to debug or download firmware. Consider moving the project to an ASCII-only path.\n\n{0}', path.dirname(root)),
          { modal: true }, vscode.l10n.t('OK'),
        );
      }
      // 儘早設 loading state：讓 tree view 在背景工作完成前顯示 spinner
      setContextHasProject(true);
      tree.setLoading(true);
      // 每次開啟專案都重新產生 Makefile / sources.list / includes.list / defines.list / adefines.list
      // 確保與 project.meta.json + project.settings.json 保持一致
      try {
        const allBgNames = (readProjectOrder(parent) ?? fs.readdirSync(parent)).filter(d => {
          try {
            const p = path.join(parent, d);
            return fs.statSync(p).isDirectory() &&
              (fs.existsSync(path.join(p, 'project.meta.json')) ||
               fs.existsSync(path.join(p, 'project.settings.json')) ||
               fs.existsSync(path.join(p, 'compile_commands.json')));
          } catch { return false; }
        });

        const invalidErrors: string[] = [];
        const bgNames = allBgNames.filter(d => {
          const err = validateProjectFiles(path.join(parent, d));
          if (err) { invalidErrors.push(`${d}: ${err}`); logError(`[Open] ${d}: ${err}`); }
          return !err;
        });
        if (invalidErrors.length > 0 && bgNames.length > 0) {
          CHANNEL.show(true);
          vscode.window.showWarningMessage(vscode.l10n.t('Skipped {0} invalid project(s). Check "HT32 VSCode" output for details.', invalidErrors.length));
        }
        if (bgNames.length === 0) {
          const _af = readActiveProjectFile(parent);
          if (_af) {
            const _abs = path.isAbsolute(_af) ? _af : path.join(parent, _af);
            await removeRecentProject(ctx, _abs);
          }
          tree.setRoot(undefined);
          tree.refresh();
          tree.setLoading(false);
          setContextHasProject(false);
          await vscode.window.showErrorMessage(
            vscode.l10n.t('Failed to open project: {0}', invalidErrors.join(' | ')),
            { modal: true }, vscode.l10n.t('OK')
          );
          await ctx.globalState.update('ht32.focusHt32OnActivate', true);
          await vscode.commands.executeCommand('workbench.action.closeFolder');
          return false;
        }

        setActiveBuildGenSetting(computeWsOpenRoot(root), null);

        const bgDirsAll = bgNames.map(d => path.join(parent, d));
        await initProjectsFromMeta(bgDirsAll, root);
        const gccP = await locateArmGcc();
        writeMakefileToolsSettings(root, bgNames, gccP ?? undefined);
        await generateTasksAndLaunchAndMakefile(root, { regenMakefile: false });

        const _activeFile = readActiveProjectFile(parent);
        if (_activeFile) {
          const _ht32wsAbs = path.isAbsolute(_activeFile) ? _activeFile : path.join(parent, _activeFile);
          if (fs.existsSync(_ht32wsAbs)) { await addRecentProject(ctx, _ht32wsAbs); }
        }
      } catch (e: any) {
        logError(`initProjectsFromMeta failed: ${e?.message ?? e}`);
        tree.setLoading(false);
        return false;
      }
      tree.setRoot(root);
      await vscode.commands.executeCommand('setContext', 'ht32.hasProject', true);
      statusItem.show();
      tree.refresh();

      /*setTimeout(async () => {
        await ensureToolchain(root);
      }, 300); // 延遲 0.8 秒讓 View 載入完再跳窗
      */

      // 聚焦 HT32 panel。openFolder reload 路徑的早期 focus 由 ht32.focusHt32OnActivate flag 處理，
      // 這裡的 focus 是給 onDidChangeWorkspaceFolders（外部觸發）路徑補上，同時也作為 reload 路徑的確認。
      setTimeout(async () => {
        try { await vscode.commands.executeCommand(`workbench.view.extension.${CONTAINER_VIEW_ID}`); } catch {}
        try { await vscode.commands.executeCommand(`${PROJECT_VIEW_ID}.focus`); } catch {}
      }, 400);

      return true;
    }

  }
  statusItem.hide();
  return false;
}

/** 快速從 uvprojx XML 取 device name（轉換前用，不做完整解析） */
function quickParseDeviceName(uvprojxPath: string): string | undefined {
  try {
    const text = fs.readFileSync(uvprojxPath, 'utf8');
    return /<Device>([\w]+)<\/Device>/i.exec(text)?.[1];
  } catch { return undefined; }
}

/** 從 uvprojx 路徑推算 Project 目錄名稱（固定用 uvprojx 檔名，不含副檔名）
 *  例：calibration.uvprojx → 'calibration'，Project_12366.uvprojx → 'Project_12366'
 */
function buildGenDirName(uvprojxPath: string, _isMulti: boolean = false): string {
  return path.basename(uvprojxPath, '.uvprojx');
}

/** ====== Create Project ====== */
function createProjectCommand(ctx: vscode.ExtensionContext, tree: ProjectTreeProvider, treeView: vscode.TreeView<vscode.TreeItem>) {
  const defaultFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  openCreateProjectPanel(ctx, defaultFolder, async (result) => {
    const nonAsciiRe = /[^\x00-\x7F]/;
    if (nonAsciiRe.test(result.projectFolder)) {
      vscode.window.showErrorMessage(
        vscode.l10n.t('Project path contains non-ASCII characters (e.g. Chinese). GDB does not support such paths. Please choose a path with ASCII characters only.\n\n{0}', result.projectFolder),
        { modal: true }
      );
      return;
    }
    if (nonAsciiRe.test(result.fwlibPath)) {
      vscode.window.showErrorMessage(
        vscode.l10n.t('FWLib path contains non-ASCII characters (e.g. Chinese). GDB does not support such paths. Please choose a path with ASCII characters only.\n\n{0}', result.fwlibPath),
        { modal: true }
      );
      return;
    }
    const cpBgDir = path.join(computeWsOpenRoot(result.projectFolder), result.projectName);
    if (fs.existsSync(cpBgDir)) {
      const continueLabel = vscode.l10n.t('Continue');
      const answer = await vscode.window.showWarningMessage(
        vscode.l10n.t('"{0}" already exists. The folder will be deleted and recreated. Continue?', cpBgDir),
        { modal: true },
        continueLabel
      );
      if (answer !== continueLabel) return;
      fs.rmSync(cpBgDir, { recursive: true, force: true });
    }
    await withProgress(`Create Project: ${result.projectName}`, async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const cpCfg = vscode.workspace.getConfiguration('ht32-project-assistant');
      result.useNano  = cpCfg.inspect<boolean>('useNano')?.workspaceValue  ?? true;
      result.useNosys = cpCfg.inspect<boolean>('useNosys')?.workspaceValue ?? true;
      const generated   = await generateProjectFiles(result, extensionPath);
      const wsOpenRoot  = computeWsOpenRoot(result.projectFolder);
      // elfPath 格式為 "Project_49395/build/xxx.elf"，取第一段即 bgDirName
      const generatedBgDirName = generated.elfPath.split('/')[0] || BG_BASE;
      const cpBgDir = path.join(bgParent(wsOpenRoot), generatedBgDirName);
      const cpMeta  = readProjectMeta(cpBgDir);
      if (cpMeta) { persistMeta(cpBgDir, cpMeta, { skipElfInvalidation: true }); }

      await generateTasksAndLaunchAndMakefile(wsOpenRoot, {
        bgDirHint:      generatedBgDirName,
        elfPathHint:    generated.elfPath,
        deviceNameHint: generated.deviceName,
        mcuHint:        generated.mcu,
        ramOriginHint:  generated.ramOrigin,
        ramLengthHint:  generated.ramLength,
      });

      const cpProjFile = writeOrUpdateProjectFile(wsOpenRoot, [generatedBgDirName], generatedBgDirName);
      await addRecentProject(ctx, cpProjFile);

      const _curRoot = currentWsRoot();
      const wsFilePathCp = cpProjFile.replace(/\.ht32vs$/, '.code-workspace');
      const inRightWsCp = !!_curRoot && pathEq(_curRoot, wsOpenRoot)
        && !!vscode.workspace.workspaceFile
        && pathEq(vscode.workspace.workspaceFile.fsPath, wsFilePathCp);
      if (!inRightWsCp) {
        ctx.globalState.update('ht32.focusHt32OnActivate', true);
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(wsFilePathCp));
      } else {
        // writeOrUpdateProjectFile already wrote activeProjectFile to settings.json — just refresh.
        tree.setRoot(wsOpenRoot);
        setContextHasProject(true);
        tree.refresh();
        statusItem.show();
        statusItem.text = `$(circuit-board) HT32: ${result.projectName}`;
      }
    });
  });
}

/** ====== Add New Project (Create + merge into current workspace) ====== */
function addNewProjectCommand(ctx: vscode.ExtensionContext, tree: ProjectTreeProvider, treeView: vscode.TreeView<vscode.TreeItem>) {
  const wsRoot = currentWsRoot();
  if (!wsRoot) { vscode.window.showErrorMessage(vscode.l10n.t('No workspace folder open.')); return; }
  const lockedFolder = path.dirname(wsRoot);
  openCreateProjectPanel(ctx, lockedFolder, async (result) => {
    // ── 若現有單一專案 .ht32vs，詢問升級為 Multi-Project ──
    const wsOpenRootPre = computeWsOpenRoot(lockedFolder);
    let multiProjSetup: { name: string; existingDir: string } | undefined;
    {
      const af = readActiveProjectFile(wsOpenRootPre);
      if (af) {
        const afPath = path.isAbsolute(af) ? af : path.join(wsOpenRootPre, af);
        const existing: string[] = parseHt32vsFile(afPath)?.projects ?? [];
        if (existing.length === 1) {
          const defaultName = path.basename(lockedFolder);
          const name = await showInputDialog({
            title: vscode.l10n.t('Multi-Project File Name'),
            prompt: vscode.l10n.t('Enter a name for the multi-project file'),
            value: defaultName,
            placeHolder: defaultName,
          });
          if (name === undefined) return;
          multiProjSetup = { name: name.trim() || defaultName, existingDir: existing[0] };
        }
      }
    }

    const addBgDir = path.join(wsOpenRootPre, result.projectName);
    if (fs.existsSync(addBgDir)) {
      const continueLabel = vscode.l10n.t('Continue');
      const answer = await vscode.window.showWarningMessage(
        vscode.l10n.t('"{0}" already exists. The folder will be deleted and recreated. Continue?', addBgDir),
        { modal: true },
        continueLabel
      );
      if (answer !== continueLabel) return;
      fs.rmSync(addBgDir, { recursive: true, force: true });
    }

    await withProgress(`Add New Project: ${result.projectName}`, async () => {
      result.projectFolder = lockedFolder;
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const cpCfg = vscode.workspace.getConfiguration('ht32-project-assistant');
      result.useNano  = cpCfg.inspect<boolean>('useNano')?.workspaceValue  ?? true;
      result.useNosys = cpCfg.inspect<boolean>('useNosys')?.workspaceValue ?? true;
      const generated          = await generateProjectFiles(result, extensionPath);
      const wsOpenRoot         = computeWsOpenRoot(result.projectFolder);
      const generatedBgDirName = generated.elfPath.split('/')[0] || BG_BASE;
      const cpBgDir2 = path.join(bgParent(wsOpenRoot), generatedBgDirName);
      const cpMeta2  = readProjectMeta(cpBgDir2);
      if (cpMeta2) { persistMeta(cpBgDir2, cpMeta2, { skipElfInvalidation: true }); }

      await generateTasksAndLaunchAndMakefile(wsOpenRoot, {
        bgDirHint:      generatedBgDirName,
        elfPathHint:    generated.elfPath,
        deviceNameHint: generated.deviceName,
        mcuHint:        generated.mcu,
        ramOriginHint:  generated.ramOrigin,
        ramLengthHint:  generated.ramLength,
      });

      let cpProjFile: string;
      if (multiProjSetup) {
        writeOrUpdateProjectFile(wsOpenRoot, [generatedBgDirName], generatedBgDirName);
        cpProjFile = writeOrUpdateProjectFile(wsOpenRoot, [multiProjSetup.existingDir, generatedBgDirName], multiProjSetup.name);
      } else {
        const activeFile = readActiveProjectFile(wsOpenRoot);
        const ht32wsName = activeFile ? path.basename(activeFile, '.ht32vs') : generatedBgDirName;
        cpProjFile = writeOrUpdateProjectFile(wsOpenRoot, [generatedBgDirName], ht32wsName);
      }
      await addRecentProject(ctx, cpProjFile);

      tree.setRoot(wsOpenRoot);
      setContextHasProject(true);
      tree.refresh();
      statusItem.show();
      statusItem.text = `$(circuit-board) HT32: ${result.projectName}`;
    });
  }, lockedFolder);
}

/** ====== Open Project ====== */
async function openProjectCommand(ctx: vscode.ExtensionContext, tree: ProjectTreeProvider) {
  const picks = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { 'HT32 Project': ['ht32vs'] },
    openLabel: 'Open HT32 Project',
    defaultUri: getLastBrowseUri(ctx),
  });
  if (!picks || !picks[0]) return;
  const ht32vsPath = picks[0].fsPath;
  saveLastBrowseDir(ctx, ht32vsPath);
  await addRecentProject(ctx, ht32vsPath);
  await openHt32vsFile(ctx, tree, ht32vsPath);
}

/** Open a .ht32vs project file: set it as active and open the .code-workspace if needed. */
async function openHt32vsFile(ctx: vscode.ExtensionContext, tree: ProjectTreeProvider, ht32vsPath: string) {
  await addRecentProject(ctx, ht32vsPath);
  const bgParentDir  = path.dirname(ht32vsPath);
  const fileName     = path.basename(ht32vsPath);
  const baseName     = path.basename(ht32vsPath, '.ht32vs');
  const wsFilePath   = path.join(bgParentDir, `${baseName}.code-workspace`);
  const currentRoot  = currentWsRoot();

  // "In the right workspace" = folder[0] is HT32_VSCode/ AND workspaceFile is the matching .code-workspace.
  const inRightWs = currentRoot && pathEq(currentRoot, bgParentDir)
    && !!vscode.workspace.workspaceFile
    && pathEq(vscode.workspace.workspaceFile.fsPath, wsFilePath);

  // Write activeProjectFile keyed by target workspace file — survives reload, no cross-window conflict.
  writeActiveProjectFileSetting(bgParentDir, `${baseName}.code-workspace`, fileName);

  if (inRightWs) {
    // Already in the correct workspace — just refresh the tree.
    tree.refresh();
    vscode.commands.executeCommand('ht32ProjectView.focus');
  } else {
    // Generate (or regenerate) the .code-workspace, then switch to it.
    const bgDirNames = parseHt32vsFile(ht32vsPath)?.projects ?? [];
    let wsWritten = false;
    try { writeCodeWorkspace(ht32vsPath, bgDirNames); wsWritten = true; } catch {}
    ctx.globalState.update('ht32.focusHt32OnActivate', true);
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(wsWritten ? wsFilePath : bgParentDir));
  }
}

/** ====== Open Project Folder (legacy) ====== */
async function openProjectFolderCommand(ctx: vscode.ExtensionContext, tree: ProjectTreeProvider) {
  const uris = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Open HT32 Project',
  });
  if (!uris || uris.length === 0) { return; }

  const selected  = uris[0].fsPath;
  const baseName  = path.basename(selected);

  let wsRoot: string;
  let activeBg: string | null = null;  // null = show all

  if (fs.existsSync(path.join(selected, 'project.meta.json'))) {
    // 使用者選了 Project_xxx/ → 單一 variant（parent 必須是 HT32_VSCode/）
    const parentDir = path.dirname(selected);
    if (path.basename(parentDir).toLowerCase() !== HT32_VSCODE_DIRNAME.toLowerCase()) {
      vscode.window.showErrorMessage(vscode.l10n.t('Not an HT32 project — "{0}" must be inside a {1} folder.', baseName, HT32_VSCODE_DIRNAME));
      return;
    }
    wsRoot = parentDir;
    activeBg = baseName;
  } else if (baseName.toLowerCase() === HT32_VSCODE_DIRNAME.toLowerCase() && hasBuildGenMeta(selected)) {
    // 使用者選了 HT32_VSCode/ → 它就是 workspace root
    wsRoot = selected;
  } else if (hasBuildGenMeta(path.join(selected, HT32_VSCODE_DIRNAME))) {
    // 使用者選了 project root（HT32_VSCode 在裡面）→ 開啟 HT32_VSCode 為 workspace
    wsRoot = path.join(selected, HT32_VSCODE_DIRNAME);
  } else {
    vscode.window.showErrorMessage(
      vscode.l10n.t('Not an HT32 project — cannot find Project*/project.meta.json in "{0}"', baseName)
    );
    return;
  }

  // 寫入或清除 ht32.activeBuildGen（在開啟 workspace 之前就寫進 settings.json）
  setActiveBuildGenSetting(wsRoot, activeBg);
  // Open Folder 模式：清除 activeProjectFile，讓 TreeView 顯示 .vscode 而非舊 .ht32vs 名稱
  clearActiveProjectFileSetting(wsRoot);

  const current = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (current && path.resolve(current) === path.resolve(wsRoot)) {
    // 已在同一個 workspace — settings.json 已被 clearActiveProjectFileSetting 清掉，直接 re-attach
    await autoAttachProjectFromWorkspace(ctx, tree);
  } else {
    ctx.globalState.update('ht32.focusHt32OnActivate', true);
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(wsRoot));
  }
}

/**
 * For multi-project HT32-IDE conversions: scan each project's C sources for
 * `asm(".incbin \"../name.bin\"")` inline assembly directives (HT32 IAP pattern).
 * When a referenced binary matches a sibling project's target name, append a Makefile
 * rule to the CONSUMER project so `make` automatically satisfies the dependency —
 * consistent with how uVision handles it (keil2gnu remaps the path in the generated .s).
 *
 * Example: Src_AP/iap.c has  asm(".incbin \"../IAP.bin\"");
 *   → producer = Project_IAP, output = Project_IAP/build/IAP.bin
 *   → appends to Project_AP/Makefile:
 *       ../IAP.bin: ../Project_IAP/build/IAP.bin
 *           @cmd /c copy /Y "$<" "$@"
 *       all: ../IAP.bin
 */
function autoDetectIncbinDeps(
  projects: Array<{ bgDir: string; projectName: string }>
): { message: string; file: string }[] {
  const warnings: { message: string; file: string }[] = [];

  // Match .incbin "../something.bin" inside C asm strings (quotes may be backslash-escaped)
  const INCBIN_RE = /\.incbin\s+\\?"((?:\.\.\/)+[^"\\]+\.bin)\\?"/gi;

  for (const { bgDir } of projects) {
    const sourcesListPath = path.join(bgDir, 'sources.list');
    if (!fs.existsSync(sourcesListPath)) continue;

    for (const line of fs.readFileSync(sourcesListPath, 'utf8').split('\n')) {
      const srcRel = line.trim();
      if (!srcRel || !/\.c$/i.test(srcRel)) continue;
      const srcAbs = path.resolve(bgDir, srcRel);
      if (!fs.existsSync(srcAbs)) continue;

      let content: string;
      try { content = fs.readFileSync(srcAbs, 'utf8'); } catch { continue; }

      INCBIN_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = INCBIN_RE.exec(content)) !== null) {
        const incbinRel = m[1];  // e.g. "../IAP.bin"
        const binName   = path.basename(incbinRel);  // "IAP.bin"
        const msg = vscode.l10n.t("{0} embeds `{1}` via .incbin — build {1} first, then place it at `{2}` relative to the Makefile directory before building this project.", path.basename(srcAbs), binName, incbinRel);
        warnings.push({ message: msg, file: srcAbs });
      }
    }
  }

  return warnings;
}

/** 檢查 parentDir 下是否有任何 Project(_xxx)?/project.meta.json（或舊版 build-gen） */
function hasBuildGenMeta(vscodeDir: string): boolean {
  if (!fs.existsSync(vscodeDir)) { return false; }
  try {
    return fs.readdirSync(vscodeDir).some(d => isBgDir(vscodeDir, d));
  } catch { return false; }
}

/** 寫入或清除 .vscode/settings.json 的 ht32.activeBuildGen */
function setActiveBuildGenSetting(wsRoot: string, bgDirName: string | null): void {
  const settingsPath = path.join(wsRoot, '.vscode', 'settings.json');
  let data: any = {};
  if (fs.existsSync(settingsPath)) {
    try { data = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch {}
  }
  if (bgDirName) {
    data['ht32.activeBuildGen'] = bgDirName;
  } else {
    delete data['ht32.activeBuildGen'];
  }
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2));
}

/** 直接從 settings.json 讀取 ht32.activeProjectFile，繞過 VS Code config API cache。
 *  格式為 { [wsBaseName]: htvsFileName }，以當前 workspaceFile 名稱為 key，不同視窗互不干擾。 */
function readActiveProjectFile(bgParentDir: string): string | undefined {
  try {
    const settingsPath = path.join(computeWsOpenRoot(bgParentDir), '.vscode', 'settings.json');
    const data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const val = data['ht32.internal.activeProjectFile'];
    if (!val) return undefined;
    // 相容舊格式（string）：直接回傳
    if (typeof val === 'string') return val || undefined;
    const wsKey = path.basename(vscode.workspace.workspaceFile?.fsPath ?? '');
    if (!wsKey) return undefined;
    return (val as Record<string, string>)[wsKey] || undefined;
  } catch { return undefined; }
}

/** 將 ht32.activeProjectFile map 的指定 key 寫入 settings.json。 */
function writeActiveProjectFileSetting(bgParentDir: string, wsBaseName: string, htvsFileName: string): void {
  const settingsPath = path.join(bgParentDir, '.vscode', 'settings.json');
  let settings: any = {};
  if (fs.existsSync(settingsPath)) { try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch {} }
  const existing = settings['ht32.internal.activeProjectFile'];
  const map: Record<string, string> = (existing && typeof existing === 'object') ? { ...existing } : {};
  map[wsBaseName] = htvsFileName;
  settings['ht32.internal.activeProjectFile'] = map;
  try {
    fs.mkdirSync(path.join(bgParentDir, '.vscode'), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
  } catch {}
}

/** 讀取並解析 .ht32vs 檔案，相容 trailing comma；失敗時回傳 undefined 並呼叫 onError。 */
function parseHt32vsFile(filePath: string, onError?: (e: Error) => void): { projects: string[] } | undefined {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1'));
  } catch (e) {
    onError?.(e instanceof Error ? e : new Error(String(e)));
    return undefined;
  }
}

/** 從 active .ht32vs 讀取 projects[] 順序陣列；無 .ht32vs 時回傳 undefined。 */
function readProjectOrder(bgParentDir: string): string[] | undefined {
  const activeFile = readActiveProjectFile(bgParentDir);
  if (!activeFile) return undefined;
  const ht32vsPath = path.isAbsolute(activeFile) ? activeFile : path.join(bgParentDir, activeFile);
  const ws = parseHt32vsFile(ht32vsPath, () =>
    vscode.window.showWarningMessage(
      vscode.l10n.t('HT32: "{0}" has invalid JSON format and cannot be parsed. All projects will be shown. Please check the JSON format.', path.basename(ht32vsPath))
    )
  );
  if (ws && Array.isArray(ws.projects) && ws.projects.length > 0) {
    return ws.projects.filter((p: unknown): p is string => typeof p === 'string');
  }
  return undefined;
}

/** 清除 .vscode/settings.json 的 ht32.activeProjectFile（只移除當前視窗的 key）。 */
function clearActiveProjectFileSetting(wsRoot: string): void {
  const settingsPath = path.join(wsRoot, '.vscode', 'settings.json');
  if (!fs.existsSync(settingsPath)) { return; }
  let data: any = {};
  try { data = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch { return; }
  const val = data['ht32.internal.activeProjectFile'];
  if (val && typeof val === 'object') {
    const wsKey = path.basename(vscode.workspace.workspaceFile?.fsPath ?? '');
    if (wsKey) delete val[wsKey];
    if (Object.keys(val).length === 0) delete data['ht32.internal.activeProjectFile'];
    else data['ht32.internal.activeProjectFile'] = val;
  } else {
    delete data['ht32.internal.activeProjectFile'];
  }
  try { fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2)); } catch {}
}

/** ====== Convert: uVision (built-in uv2make) ====== */
async function convertUvision(ctx: vscode.ExtensionContext, tree: ProjectTreeProvider, treeView: vscode.TreeView<vscode.TreeItem>) {
  // ── 步驟 1：選檔案、解析 workspace（UI 操作在 progress 之外）──
  const picked = await pickFile('uVision Project / Workspace', ['uvprojx', 'uvmpw'], getLastBrowseUri(ctx));
  if (!picked) return;
  saveLastBrowseDir(ctx, picked);

  if (/[^\x00-\x7F]/.test(picked)) {
    vscode.window.showErrorMessage(
      vscode.l10n.t('Project path contains non-ASCII characters (e.g. Chinese). GDB does not support such paths. Please choose a path with ASCII characters only.\n\n{0}', picked),
      { modal: true }
    );
    return;
  }

  // toConvert：要轉換的 uvprojx 清單（含 isActive 資訊）
  let toConvert: Array<{ uvprojx: string; isActive: boolean }>;

  if (picked.toLowerCase().endsWith('.uvmpw')) {
    const projects = parseUvmpw(picked);
    if (projects.length === 0) {
      vscode.window.showErrorMessage(vscode.l10n.t('.uvmpw contains no <project> entries.'));
      return;
    }

    toConvert = projects.map(p => ({
      uvprojx:  path.resolve(path.dirname(picked), p.relativePath),
      isActive: p.isActive
    }));
  } else {
    toConvert = [{ uvprojx: picked, isActive: true }];
  }

  // 計算 workspace root（以第一個專案的目錄推算）
  const firstUvDir = path.dirname(toConvert[0].uvprojx);
  const MDK_SUBDIR_RE = /^(mdk|keil|arm|mdk_arm|gnu_arm)/i;
  const root = MDK_SUBDIR_RE.test(path.basename(firstUvDir)) ? path.dirname(firstUvDir) : firstUvDir;
  // wsOpenRoot: ht32_vscode/ for new layout, project root for old layout (backward compat)
  const wsOpenRoot = computeWsOpenRoot(root);

  // ── 步驟 1.6：若 HT32_VSCode 已存在，詢問是否覆蓋 ──
  const ht32vsDirUv = bgParent(wsOpenRoot);
  let deletedExistingDirUv = false;
  if (fs.existsSync(ht32vsDirUv)) {
    const liveRoot   = currentWsRoot();
    const isOpenHere = !!liveRoot && pathStartsWith(liveRoot, ht32vsDirUv);
    if (isOpenHere) {
      await vscode.window.showErrorMessage(
        vscode.l10n.t('"{0}" is currently open in VS Code. Close this workspace first, then run Convert again.', ht32vsDirUv),
        { modal: true }
      );
      return;
    }
    const continueLabel = vscode.l10n.t('Continue');
    const answer = await vscode.window.showWarningMessage(
      vscode.l10n.t('"{0}" already exists and will be deleted. Continue?', ht32vsDirUv),
      { modal: true },
      continueLabel
    );
    if (answer !== continueLabel) return;
    fs.rmSync(ht32vsDirUv, { recursive: true, force: true });
    deletedExistingDirUv = true;
  }

  // ── 步驟 2：執行轉換（帶 progress notification）──
  const uvDefaultWsName = path.basename(picked,
    picked.toLowerCase().endsWith('.uvmpw') ? '.uvmpw' : '.uvprojx');
  const allPrebuiltWarnings: { file: string; projName: string }[] = [];
  const allConvertWarnings: { message: string; file: string; line?: number; col?: number; len?: number }[] = [];
  await withProgress('Convert uVision (.uvprojx / .uvmpw)', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const cfg = vscode.workspace.getConfiguration('ht32');
    // Use inspect() so that package.json defaults are NOT treated as user-set values.
    // cfg.get('floatAbi') returns 'soft' (the default) even when the user never touched it,
    // which would suppress auto-detection from uvprojx. workspaceValue is only set when
    // the user has explicitly written the setting to settings.json.
    const cfgOpts = {
      cc:                await locateArmGcc() || 'arm-none-eabi-gcc',
      floatAbi:          (cfg.inspect<string>('floatAbi')?.workspaceValue || undefined) as 'soft' | 'softfp' | 'hard' | undefined,
      fpu:               cfg.inspect<string>('fpu')?.workspaceValue || undefined,
      optimizationLevel: cfg.inspect<string>('optimizationLevel')?.workspaceValue || undefined,
      useNano:           cfg.inspect<boolean>('useNano')?.workspaceValue  ?? undefined,
      useNosys:          cfg.inspect<boolean>('useNosys')?.workspaceValue ?? undefined,
      extraCFlags:       cfg.inspect<string>('extraCFlags')?.workspaceValue || undefined,
      extraLDFlags:      cfg.inspect<string>('extraLDFlags')?.workspaceValue || undefined,
    };

    // 逐一轉換，記錄 active 專案的結果（供 launch.json 使用）
    // isMulti：uvmpw 多專案 OR 同目錄還有其他 .uvprojx（example 資料夾情境）
    const uvprojxDir = path.dirname(toConvert[0].uvprojx);
    const hasSiblingUvprojx = toConvert.length === 1 && (() => {
      try { return fs.readdirSync(uvprojxDir).filter(f => f.toLowerCase().endsWith('.uvprojx')).length > 1; }
      catch { return false; }
    })();
    const isMulti = toConvert.length > 1 || hasSiblingUvprojx;
    let activeResult: Awaited<ReturnType<typeof uv2make>> | undefined;
    let activeBgDir: string | undefined;

    // Pre-compute dirNames.
    // .uvmpw (toConvert.length > 1): filenames in a workspace are already filesystem-unique,
    //   so derive dirName from the uvprojx filename directly (no MCU lookup needed).
    // sibling uvprojx (hasSiblingUvprojx): files target different MCUs in the same folder,
    //   so use device name to distinguish them.
    const projDirNames = toConvert.map(proj =>
      buildGenDirName(proj.uvprojx, isMulti)
    );

    for (let pi = 0; pi < toConvert.length; pi++) {
      const proj    = toConvert[pi];
      const dirName = projDirNames[pi];
      const outDir = path.join(bgParent(root), dirName);
      const result = await uv2make({ uvprojx: proj.uvprojx, outDir, workspaceRoot: wsOpenRoot, extPath: extensionPath, ...cfgOpts });
      if (result.prebuiltWarnings?.length) {
        const projName = path.basename(proj.uvprojx, '.uvprojx');
        allPrebuiltWarnings.push(...result.prebuiltWarnings.map(f => ({ file: f, projName })));
      }
      if (result.conversionWarnings?.length) {
        for (const w of result.conversionWarnings) {
          allConvertWarnings.push({ message: w.message, file: w.file ?? proj.uvprojx, line: w.line, col: w.col, len: w.len });
        }
      }
      // 將 uv2make 解析出的值寫入 project.settings.json，與 HT32-IDE 路徑保持一致。
      // 必須同時寫入 fpu/floatAbi，否則 project.settings.json 建立後
      // readProjectSettings 就不再讀 workspace settings，導致 FPU 被重置為 'none'。
      if (result.includes) {
        const uvIsFirstConvert = !fs.existsSync(path.join(outDir, 'project.settings.json'));
        writeProjectSettings(outDir, {
          ...readProjectSettings(outDir),
          ...(uvIsFirstConvert ? { openocdDebugLevel: 1 } : {}),
          ...(result.fpu      && result.fpu !== 'none' ? { fpu:      result.fpu      } : {}),
          ...(result.floatAbi                           ? { floatAbi: result.floatAbi } : {}),
          includePaths: ['../GNU_ARM', ...(result.includes ?? [])],
          ...(result.defines?.length ? { cDefs: result.defines } : {}),
          // Pure assembly: disable newlib specs so webview reflects actual Makefile behaviour
          ...(result.hasCsrcs === false ? { useNano: false, useNosys: false } : {}),
        });
      }
      if (proj.isActive || !activeResult) {
        activeResult = result;
        activeBgDir  = dirName;
      }
    } // end for

    // Write .ht32vs before generateTasksAndLaunchAndMakefile so that Build All order matches TreeView order.
    const uvProjFile = writeOrUpdateProjectFile(bgParent(wsOpenRoot), projDirNames, uvDefaultWsName);
    await addRecentProject(ctx, uvProjFile);

    await generateTasksAndLaunchAndMakefile(wsOpenRoot, {
      bgDirHint:      activeBgDir,
      elfPathHint:    activeResult?.elfPath,
      deviceNameHint: activeResult?.deviceName,
      mcuHint:        activeResult?.mcu,
      ramOriginHint:  activeResult?.ramOrigin,
      ramLengthHint:  activeResult?.ramLength,
      spimFlmHint:    activeResult?.spimFlm,
    });
    allConvertWarnings.push(...runAfterBuildSync(wsOpenRoot).map(w => ({ message: w.message, file: w.file ?? '', line: w.line, col: w.col, len: w.len })));

    // Sync auto-detected floatAbi/fpu into settings.json so Settings WebView reflects
    // the actual Makefile values. Done after generateTasksAndLaunchAndMakefile (which creates
    // settings.json). Use direct file write — cfg.update() requires workspace to be open
    // but ensureWorkspaceAt hasn't been called yet.
    if (activeResult) {
      const settingsPath = path.join(wsOpenRoot, '.vscode', 'settings.json');
      try {
        const data: any = fs.existsSync(settingsPath)
          ? JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
          : {};
        let changed = false;
        // 有記錄用 project 值；兩者都沒記錄且是 M4 → 預設 hard + fpv4-sp-d16
        const isM4Uv = (activeResult.mcu || '').includes('cortex-m4');
        const hasAnyFpuInfo = activeResult.fpu !== undefined || activeResult.floatAbi !== undefined;
        const uvFpuWrite      = activeResult.fpu      ?? ((!hasAnyFpuInfo && isM4Uv) ? 'fpv4-sp-d16' : undefined);
        const uvFloatAbiWrite = activeResult.floatAbi ?? ((!hasAnyFpuInfo && isM4Uv) ? 'hard'         : undefined);
        if (uvFloatAbiWrite && data['ht32.floatAbi'] === undefined) {
          data['ht32.floatAbi'] = uvFloatAbiWrite;
          changed = true;
        }
        if (uvFpuWrite && data['ht32.fpu'] === undefined) {
          data['ht32.fpu'] = uvFpuWrite;
          changed = true;
        }
        if (changed) { fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2)); }
      } catch { /* non-critical */ }
    }

    // 更新當前 UI
    tree.setRoot(wsOpenRoot);
    setContextHasProject(true);
    tree.refresh();
    statusItem.show();
    statusItem.text = `$(circuit-board) HT32: converted ${toConvert.length} project(s)`;

    applyPrebuiltDiagnostics(allPrebuiltWarnings);
    applyConvertDiagnostics(allConvertWarnings);
    const _curRoot2 = currentWsRoot();
    const wsFilePathUv = uvProjFile.replace(/\.ht32vs$/, '.code-workspace');
    const needsReload2 = deletedExistingDirUv || !_curRoot2 || !pathEq(_curRoot2, wsOpenRoot)
      || !vscode.workspace.workspaceFile
      || !pathEq(vscode.workspace.workspaceFile.fsPath, wsFilePathUv);
    const hasAnyDiag2 = allPrebuiltWarnings.length > 0 || allConvertWarnings.length > 0;
    if (needsReload2) {
      if (allPrebuiltWarnings.length) {
        const pendingFile = path.join(bgParent(wsOpenRoot), '.ht32-prebuilt-warnings.json');
        try { fs.writeFileSync(pendingFile, JSON.stringify(allPrebuiltWarnings)); } catch {}
      }
      if (allConvertWarnings.length) {
        const pendingFile = path.join(bgParent(wsOpenRoot), '.ht32-convert-warnings.json');
        try { fs.writeFileSync(pendingFile, JSON.stringify(allConvertWarnings)); } catch {}
      }
    } else if (hasAnyDiag2) {
      setTimeout(() => vscode.commands.executeCommand('workbench.panel.markers.view.focus'), 300);
    }
    if (needsReload2) {
      ctx.globalState.update('ht32.focusHt32OnActivate', true);
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(wsFilePathUv));
    }
  });
}

/** ====== Convert: HT32-IDE / Eclipse ====== */
async function convertHt32Ide(ctx: vscode.ExtensionContext, tree: ProjectTreeProvider, treeView: vscode.TreeView<vscode.TreeItem>) {
  // Multi-select: user can pick individual Project_* folders (Ctrl+click)
  // or a parent HT32-IDE/ folder (all Project_* children are auto-included).
  const picks = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles:   false,
    canSelectMany:    true,
    openLabel: 'Select HT32-IDE Project Folder(s)',
    title: 'Convert HT32-IDE Projects',
    defaultUri: getLastBrowseUri(ctx),
  });
  if (!picks || !picks.length) return;
  saveLastBrowseDir(ctx, picks[0].fsPath);

  const isHt32IdeProject = (dir: string) =>
    fs.existsSync(path.join(dir, '.project')) && fs.existsSync(path.join(dir, '.cproject'));

  // singleParentExpansion: user selected ONE parent folder (not a Project_* itself) →
  // auto-expanded into sub-projects → each gets its own .ht32vs.
  // Any other case (multi-select, or direct Project_* selection) → merged .ht32vs.
  const singleParentExpansion = picks.length === 1 && !isHt32IdeProject(picks[0].fsPath);

  const projectDirs: string[] = [];
  for (const uri of picks) {
    const dir = uri.fsPath;
    if (isHt32IdeProject(dir)) {
      if (!projectDirs.includes(dir)) { projectDirs.push(dir); }
    } else {
      // Parent folder → collect all subdirs that contain .project + .cproject
      try {
        fs.readdirSync(dir)
          .map(d => path.join(dir, d))
          .filter(d => { try { return fs.statSync(d).isDirectory() && isHt32IdeProject(d); } catch { return false; } })
          .forEach(d => { if (!projectDirs.includes(d)) { projectDirs.push(d); } });
      } catch {}
    }
  }
  projectDirs.sort((a, b) => path.basename(b).localeCompare(path.basename(a)));

  if (!projectDirs.length) {
    vscode.window.showErrorMessage(
      vscode.l10n.t('No HT32-IDE projects found. Select a folder containing .project/.cproject files, or a parent folder with such subfolders.')
    );
    return;
  }

  const nonAsciiDir = projectDirs.find(d => /[^\x00-\x7F]/.test(d));
  if (nonAsciiDir) {
    vscode.window.showErrorMessage(
      vscode.l10n.t('Project path contains non-ASCII characters (e.g. Chinese). GDB does not support such paths. Please choose a path with ASCII characters only.\n\n{0}', nonAsciiDir),
      { modal: true }
    );
    return;
  }

  // isMulti: more than one project, OR a single project that has siblings —
  // in either case each project gets its own build-gen-{suffix}/ directory.
  const isMulti = projectDirs.length > 1 || (() => {
    const ht32ideDir = path.dirname(projectDirs[0]);
    try {
      return fs.readdirSync(ht32ideDir).some(d =>
        d !== path.basename(projectDirs[0]) &&
        isHt32IdeProject(path.join(ht32ideDir, d))
      );
    } catch { return false; }
  })();

  // 若 HT32_VSCode 已存在，在關閉編輯器之前詢問使用者（讓使用者可以無損取消）。
  // 多個 projectDir 可能共用同一個 HT32_VSCode（AP + IAP），dedup 後只問一次。
  let deletedExistingDirIde = false;
  try {
    const existingVsDirs = [...new Set(projectDirs.map(computeHt32IdeVsDir))].filter(d => fs.existsSync(d));
    if (existingVsDirs.length > 0) {
      const liveRoot = currentWsRoot();
      const openDir  = existingVsDirs.find(d => !!liveRoot && pathStartsWith(liveRoot, d));
      if (openDir) {
        await vscode.window.showErrorMessage(
          vscode.l10n.t('"{0}" is currently open in VS Code. Close this workspace first, then run Convert again.', openDir),
          { modal: true }
        );
        return;
      }
      const continueLabel = vscode.l10n.t('Continue');
      const answer = await vscode.window.showWarningMessage(
        existingVsDirs.length === 1
          ? vscode.l10n.t('"{0}" already exists and will be deleted. Continue?', existingVsDirs[0])
          : vscode.l10n.t('The following {0} folders will be deleted and recreated:\n{1}\nContinue?', existingVsDirs.length, existingVsDirs.join('\n')),
        { modal: true },
        continueLabel
      );
      if (answer !== continueLabel) return;
      for (const d of existingVsDirs) fs.rmSync(d, { recursive: true, force: true });
      deletedExistingDirIde = true;
    }
  } catch { /* 推算失敗就跳過確認，讓後續 convert 正常報錯 */ }

  await withProgress('Convert HT32-IDE (.project/.cproject)', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    const cfg = vscode.workspace.getConfiguration('ht32');
    // locateArmGcc() 已內建讀取 ht32.gccPath 使用者設定並驗證（toolchain.ts），勿在外部重複讀取
    const gccPath = await locateArmGcc() || 'arm-none-eabi-gcc';

    let activeWsRoot: string | undefined;
    let activeDirName: string | undefined;
    let activeResult:  Ht32IdeConvertProjectResult | undefined;
    const ideConvertWarnings: { message: string; file: string; line?: number; col?: number; len?: number }[] = [];
    const convResults: { bgDir: string; projectName: string }[] = [];

    for (const projectDir of projectDirs) {
      const r = await convertHt32IdeProject(projectDir, { extPath: extensionPath, gccPath });
      if (r.cancelled) return;
      ideConvertWarnings.push(...r.warnings);
      convResults.push({ bgDir: r.bgDir, projectName: r.projectName });
      persistMeta(r.bgDir, r.meta);
      if (!activeWsRoot) {
        activeWsRoot  = r.wsRoot;
        activeDirName = r.dirName;
        activeResult  = r;
      }
    } // end for

    ideConvertWarnings.push(...autoDetectIncbinDeps(convResults));

    const ideWsOpenRoot = computeWsOpenRoot(activeWsRoot!);

    // Write .ht32vs before generateTasksAndLaunchAndMakefile so that Build All order matches TreeView order.
    // For multiple projects: write one .ht32vs per sub-project (each listing only itself),
    // then write (and activate) one merged .ht32vs listing all converted projects.
    if (convResults.length > 1) {
      for (const r of convResults) {
        const subName = path.basename(r.bgDir);
        // Not added to recent — the merged .ht32vs below is the single recent entry.
        writeOrUpdateProjectFile(bgParent(ideWsOpenRoot), [subName], subName);
      }
    }
    let ideProjFile: string;
    {
      const ideConvDirNames = convResults.map(r => path.basename(r.bgDir));
      const wsBaseName = (convResults.length === 1)
        ? path.basename(convResults[0].bgDir)
        : ((activeWsRoot ? path.basename(activeWsRoot) : '') || path.basename(path.dirname(projectDirs[0])) || 'HT32');
      ideProjFile = writeOrUpdateProjectFile(bgParent(ideWsOpenRoot), ideConvDirNames, wsBaseName);
      await addRecentProject(ctx, ideProjFile);
    }

    await generateTasksAndLaunchAndMakefile(ideWsOpenRoot, {
      bgDirHint:      activeDirName,
      deviceNameHint: activeResult?.deviceName,
      mcuHint:        activeResult?.armCore,
      ramOriginHint:  activeResult?.ramOrigin,
      ramLengthHint:  activeResult?.ramLength,
    });
    ideConvertWarnings.push(...runAfterBuildSync(ideWsOpenRoot).map(w => ({ message: w.message, file: w.file ?? '', line: w.line, col: w.col, len: w.len })));

    // Sync floatAbi/fpu into settings.json（同 uVision conversion 邏輯）
    if (activeResult) {
      const settingsPath = path.join(ideWsOpenRoot, '.vscode', 'settings.json');
      try {
        const data: any = fs.existsSync(settingsPath)
          ? JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
          : {};
        let changed = false;
        const isM4Active  = activeResult.armCore === 'cortex-m4';
        const fpuToWrite      = activeResult.fpuName || (isM4Active ? 'fpv4-sp-d16' : undefined);
        const floatAbiToWrite = activeResult.fpuName
          ? (activeResult.hardFloat ? 'hard' : 'softfp')
          : (isM4Active ? 'hard' : undefined);
        if (floatAbiToWrite && data['ht32.floatAbi'] === undefined) {
          data['ht32.floatAbi'] = floatAbiToWrite;
          changed = true;
        }
        if (fpuToWrite && data['ht32.fpu'] === undefined) {
          data['ht32.fpu'] = fpuToWrite;
          changed = true;
        }
        if (changed) { fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2)); }
      } catch { /* non-critical */ }
    }

    tree.setRoot(ideWsOpenRoot);
    setContextHasProject(true);
    tree.refresh();
    statusItem.show();
    statusItem.text = '$(circuit-board) HT32: HT32-IDE converted';

    applyConvertDiagnostics(ideConvertWarnings);
    const _curRoot3 = currentWsRoot();
    const wsFilePathIde = ideProjFile.replace(/\.ht32vs$/, '.code-workspace');
    const needsReload3 = deletedExistingDirIde || !_curRoot3 || !pathEq(_curRoot3, ideWsOpenRoot)
      || !vscode.workspace.workspaceFile
      || !pathEq(vscode.workspace.workspaceFile.fsPath, wsFilePathIde);
    if (ideConvertWarnings.length) {
      if (needsReload3) {
        const pendingFile = path.join(bgParent(ideWsOpenRoot), '.ht32-convert-warnings.json');
        try { fs.writeFileSync(pendingFile, JSON.stringify(ideConvertWarnings)); } catch {}
      } else {
        setTimeout(() => vscode.commands.executeCommand('workbench.panel.markers.view.focus'), 300);
      }
    }
    if (needsReload3) {
      ctx.globalState.update('ht32.focusHt32OnActivate', true);
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(wsFilePathIde));
    }
  });
}

async function checkAndHandleClangd(ctx: vscode.ExtensionContext) {
  const clangdExt = vscode.extensions.getExtension('llvm-vs-code-extensions.vscode-clangd');
  if (!clangdExt) { return; }
  if (ctx.globalState.get('ht32.clangdWarningDismissed')) { return; }

  const BTN_OPEN = vscode.l10n.t('在擴充套件頁面中停用');
  const action = await vscode.window.showWarningMessage(
    vscode.l10n.t('偵測到 clangd 擴充套件已啟用，可能會與目前的 C/C++ (cpptools) 設定衝突。建議在此工作區停用 clangd。'),
    { modal: true },
    BTN_OPEN
  );

  await ctx.globalState.update('ht32.clangdWarningDismissed', true);
  if (action === BTN_OPEN) {
    await vscode.commands.executeCommand('extension.open', 'llvm-vs-code-extensions.vscode-clangd');
  }
}

/** ====== tasks.json & launch.json ====== */
function writeMakefileToolsSettings(root: string, bgDirs: string[], gccPath?: string) {
  const vscodeDir = path.join(root, '.vscode');
  const settingsPath = path.join(vscodeDir, 'settings.json');
  fs.mkdirSync(vscodeDir, { recursive: true });

  let data: any = {};
  if (fs.existsSync(settingsPath)) {
    try { data = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch {}
  }

  data['makefile.configureOnOpen'] = false;
  data['cmake.configureOnOpen'] = false;
  data['cortex-debug.variableUseNaturalFormat'] = false;

  // cpptools: workspace 層級明確啟用，覆蓋 user 層級可能的 disabled 設定
  data['C_Cpp.intelliSenseEngine'] = 'default';
  delete data['clangd.arguments'];
  data['clangd.enabled'] = false;

  // CustomConfigurationProvider 負責提供 IntelliSense；settings.json 告知 cpptools 使用我們的 provider。
  // 清掉舊版可能留下的 compileCommands 靜態值，避免與 provider 衝突。
  delete data['C_Cpp.default.compileCommands'];
  data['C_Cpp.default.configurationProvider'] = 'holtek.ht32-vscode';

  // Auto-detect file encoding (Big5, Shift-JIS, …) — set as default, don't override if user changed it
  if (data['files.autoGuessEncoding'] === undefined) {
    data['files.autoGuessEncoding'] = true;
  }
  if (data['workbench.tree.indent'] === undefined) {
    data['workbench.tree.indent'] = 16;
  }

  if (LOG_WRITE) logInfo(`Write → ${path.join(path.basename(path.dirname(settingsPath)), path.basename(settingsPath)).replace(/\\/g, '/')}`);
  fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2));

  // Sync workspace-scoped settings to .code-workspace so extensions that read settings
  // without a resource URI (cortex-debug, clangd, etc.) see the correct values.
  const wsFile = vscode.workspace.workspaceFile?.fsPath;
  if (wsFile && wsFile.toLowerCase().endsWith('.code-workspace') && fs.existsSync(wsFile)) {
    try {
      const wsData = JSON.parse(fs.readFileSync(wsFile, 'utf8'));
      wsData.settings ??= {};
      let changed = false;
      const setIfAbsent = (k: string, v: unknown) => {
        if (!(k in wsData.settings)) { wsData.settings[k] = v; changed = true; }
      };
      setIfAbsent('makefile.configureOnOpen',              false);
      setIfAbsent('cmake.configureOnOpen',                 false);
      setIfAbsent('cortex-debug.variableUseNaturalFormat', false);
      setIfAbsent('C_Cpp.intelliSenseEngine',              'default');
      setIfAbsent('clangd.enabled',                        false);
      if (changed) {
        fs.writeFileSync(wsFile, JSON.stringify(wsData, null, 2) + '\n', 'utf8');
        if (LOG_WRITE) logInfo(`Write → ${path.basename(wsFile)} (workspace settings synced)`);
      }
    } catch { /* non-critical */ }
  }

}


async function generateTasksLaunchCommand(ctx: vscode.ExtensionContext) {
  // 優先使用已開啟的 workspace root，否則才跳 folder picker
  const wsFolder = currentWsRoot()
    ?? (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectMany: false }))?.[0]?.fsPath;
  if (!wsFolder) return;

  // Normalize to HT32_VSCode/ (new layout) or project root (old layout).
  // Matches the same logic as Convert uVision / HT32-IDE paths.
  const root = computeWsOpenRoot(wsFolder);

  await withProgress('Generate Build & Debug Config', async () => {
    await generateTasksAndLaunchAndMakefile(root);
    vscode.window.showInformationMessage(vscode.l10n.t('tasks.json & launch.json updated under .vscode/'));
  });

  // Switch workspace to HT32_VSCode/ if needed (same as Convert flow)
  if (path.resolve(root) !== path.resolve(wsFolder)) {
    ctx.globalState.update('ht32.focusHt32OnActivate', true);
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root));
  }
}

/**
 * bgDirs 掃描 + QuickPick 共用 helper。
 * 單一專案直接回傳，多專案顯示 QuickPick；allowAll=true 時在最上方加「All Projects」選項。
 * 回傳 targets（使用者選取的 dir 名稱陣列）和 allBgDirs（全部，供 writeMakefileToolsSettings 用）。
 */
async function pickBgDirs(
  root: string,
  opts: { requireMakefile?: boolean; allowAll?: boolean; placeHolder?: string } = {}
): Promise<{ parent: string; targets: string[]; allBgDirs: string[] } | undefined> {
  const parent = bgParent(root);
  const projectOrder = readProjectOrder(parent);
  const allowedBgs = projectOrder ? new Set(projectOrder) : undefined;
  let allBgDirs: string[] = [];
  try {
    allBgDirs = fs.readdirSync(parent)
      .filter(d => isBgDir(parent, d)
                && (!opts.requireMakefile || fs.existsSync(path.join(parent, d, 'Makefile')))
                && (!allowedBgs || allowedBgs.has(d)));
    const orderMap = projectOrder ? new Map(projectOrder.map((p, i) => [p, i])) : undefined;
    allBgDirs.sort((a, b) => ((orderMap?.get(a) ?? 9999) - (orderMap?.get(b) ?? 9999)) || a.localeCompare(b));
  } catch {}
  if (allBgDirs.length === 0) { vscode.window.showErrorMessage(vscode.l10n.t('No Project directory found.')); return undefined; }

  if (allBgDirs.length === 1) return { parent, targets: allBgDirs, allBgDirs };

  const ALL = '$(checklist) All Projects';
  const items = opts.allowAll ? [ALL, ...allBgDirs] : allBgDirs;
  const picked = await vscode.window.showQuickPick(items, { placeHolder: opts.placeHolder ?? 'Select project' });
  if (!picked) return undefined;
  const targets = picked === ALL ? allBgDirs : [picked];
  return { parent, targets, allBgDirs };
}

/** Format "all projects" / "N projects" / single-project label for regeneration messages. */
function formatTargetLabel(targets: string[], allBgDirs: string[]): string {
  if (targets.length === 1) return targets[0];
  if (targets.length === allBgDirs.length) return 'all projects';
  return `${targets.length} projects`;
}

/** Regenerate compile_commands.json from sources.list / includes.list / defines.list */
async function regenerateCompileCommandsCommand() {
  const root = currentWsRoot();
  if (!root) { vscode.window.showErrorMessage(vscode.l10n.t('No workspace folder open.')); return; }
  const result = await pickBgDirs(root, { requireMakefile: true, allowAll: true, placeHolder: 'Select project to regenerate compile_commands.json' });
  if (!result) return;
  const { parent, targets, allBgDirs } = result;

  await withProgress('Regenerate compile_commands.json', async () => {
    const gccPath = await locateArmGcc();
    const failed: string[] = [];
    for (const chosen of targets) {
      const bgDir = path.join(parent, chosen);
      const ps = readProjectSettings(bgDir);
      if (!ps.mcu) { failed.push(chosen); continue; }
      await writeCCDbFromLists(bgDir, {
        armCore:     ps.mcu,
        fpu:         ps.fpu || undefined,
        floatAbi:    ps.floatAbi as any || undefined,
        optimization: ps.optimizationLevel || undefined,
        gccFullPath: gccPath ?? undefined,
        gcSections:  ps.gcSections,
      });
    }
    const ok = targets.filter(t => !failed.includes(t));
    if (ok.length) {
      writeMakefileToolsSettings(root, allBgDirs, gccPath ?? undefined);
    }
    if (failed.length) {
      if (ok.length === 0 && targets.length === 1) {
        vscode.window.showErrorMessage(vscode.l10n.t('MCU not set in {0} — configure the project first.', failed[0]));
      } else {
        vscode.window.showWarningMessage(vscode.l10n.t('MCU not set, skipped: {0}', failed.join(', ')));
      }
    }
    if (ok.length) {
      vscode.window.showInformationMessage(vscode.l10n.t('compile_commands.json regenerated for {0}.', formatTargetLabel(ok, allBgDirs)));
    }
  });
}

/** Map debug interface setting → interface cfg absolute path */
// selectInterfaceCfg → moved to settingsWebview.ts as selectIfaceCfgForProbe (shared)

/**
 * Map MCU device name → HLM target cfg file (under openocd/scripts/target/).
 *
 * Scans scripts/target/ for device-specific HLM cfg files whose name suffix (after "HLM")
 * starts with a digit — these are device-family cfgs (HLM490x1.cfg, HLM491x3.cfg, HLM493x5.cfg…).
 * Matches by stripping the package suffix then testing with x→. wildcard
 * (e.g. HLM493x5.cfg suffix "493x5" → regex 493.5 → matches HT32F49395).
 * Falls back to HLMm3x.cfg for M3/M4/M7, HLMm0x.cfg for M0.
 */
function selectTargetCfg(extPath: string, mcu?: string, deviceName?: string): string {
  const stripped = (deviceName || '').replace(/_[^_]+$/, '');  // strip package suffix
  const targetDir = path.join(extPath, 'openocd', 'scripts', 'target');

  // Device-specific cfg: HLM[digit]*.cfg, match suffix with x→. wildcard against device name
  try {
    for (const f of fs.readdirSync(targetDir).sort()) {
      const m = /^HLM([0-9]\w*)\.cfg$/i.exec(f);
      if (!m) continue;
      const pat = new RegExp(m[1].replace(/x/gi, '.'), 'i');
      if (pat.test(stripped)) return `target/${f}`;
    }
  } catch {}

  // Core fallback
  const core = (mcu || '').toLowerCase();
  if (core.includes('m4') || core.includes('m7')) return 'target/HLMm4x.cfg';
  if (core.includes('m3'))                         return 'target/HLMm3x.cfg';
  return 'target/HLMm0x.cfg';
}

/**
 * Read IRAM1 size for a device from the bundled HT32_DFP PDSC.
 * Tries exact Dname match first, then strips package suffix (e.g. HT32F52341_48LQFP → HT32F52341).
 * Returns size in bytes, or undefined if not found.
 */
function readPdscIram1(deviceName: string, extPath: string): { start: number; size: number } | undefined {
  const parser = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: '',
    isArray: (name) => ['family', 'subFamily', 'device', 'memory'].includes(name),
  });
  const stripped = deviceName.replace(/_[^_]+$/, '');
  // Match exact name, stripped base, or package-suffixed variant (e.g. HT32F49041_20TSSOP when looking for HT32F49041)
  const matches  = (name: string) => name === deviceName || name === stripped || name.replace(/_[^_]+$/, '') === stripped;

  for (const pdscPath of getAllPdscPaths(extPath)) {
    try {
      if (!_pdscRawCache.has(pdscPath)) { _pdscRawCache.set(pdscPath, fs.readFileSync(pdscPath, 'utf8')); }
      const doc      = parser.parse(_pdscRawCache.get(pdscPath)!);
      const families: any[] = doc?.package?.devices?.family ?? [];
      for (const fam of families) {
        for (const src of [fam, ...(fam.subFamily ?? [])]) {
          for (const dev of (src.device ?? [])) {
            if (!matches(dev.Dname ?? '')) continue;
            const iram1 = (dev.memory ?? []).find((m: any) => (m.id ?? m.name) === 'IRAM1');
            if (!iram1) continue;
            const start = parseInt(iram1.start);
            const size  = parseInt(iram1.size);
            if (!isNaN(start) && !isNaN(size) && size > 0) return { start, size };
          }
        }
      }
    } catch { /* PDSC missing or malformed — try next */ }
  }
  return undefined;
}

/**
 * Parse conf/Settings.ini (mirrors HT32-IDE plugin JAR structure).
 * Returns a map of deviceName (with or without package suffix) → workAreaSize bytes.
 * Key lookup: first tries full name (e.g. HT32F49395_100LQFP), then prefix (e.g. HT32F49395).
 */
function readSettingsIni(extPath: string): Record<string, number> {
  const iniPath = path.join(extPath, 'conf', 'Settings.ini');
  const result: Record<string, number> = {};
  try {
    const lines = fs.readFileSync(iniPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('[')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      const num = val.startsWith('0x') || val.startsWith('0X') ? parseInt(val, 16) : parseInt(val, 10);
      if (!isNaN(num)) result[key] = num;
    }
  } catch { /* file missing or unreadable — caller will fallback */ }
  return result;
}

/**
 * Resolve the RAM work area used by flash programming algorithms.
 * Priority: Settings.ini → PDSC IRAM1.
 * Returns start/size as numbers; size is undefined when no data is available (caller applies fallback).
 * Pass a pre-computed settingsMap to avoid re-reading Settings.ini in tight loops.
 */
function resolveRamWorkArea(
  deviceName: string | undefined,
  extPath: string,
  settingsMap?: Record<string, number>,
): { start: number; size: number | undefined } {
  const map = settingsMap ?? readSettingsIni(extPath);
  const prefix = (deviceName ?? '').replace(/_[^_]+$/, '');
  const iniSize = (deviceName ? map[deviceName] : undefined) ?? (prefix ? map[prefix] : undefined);
  const pdscIram1 = deviceName ? readPdscIram1(deviceName, extPath) : undefined;
  return {
    start: pdscIram1?.start ?? 0x20000000,
    size:  iniSize ?? pdscIram1?.size,
  };
}

/**
 * Get flash and option bytes address ranges for a device from PDSC.
 * Scans all DFP versions (union, newest first) via getAllPdscPaths().
 * Internal flash: first non-EXT, non-OPT algorithm entry.
 * Option bytes:   algorithm entry whose name contains "OPT".
 * Returns null if device not found in any PDSC.
 */
// Cache: pdscPath → raw XML string；同一 PDSC 檔案只讀一次，解析仍各自按需進行
const _pdscRawCache = new Map<string, string>();
// Cache: deviceName → parsed result；同一 device 只 parse 一次
// INVARIANT: extPath === extensionPath，在 activate() 中設定後 session 內不變，故 key 不含 extPath
const _mcuCfgResultCache = new Map<string, { flashStart: number; flashEnd: number; optStart: number; optEnd: number } | null>();
// Cache: `${deviceName}:${flashSizeBytes}` → FLM basename（同上 extPath invariant）
const _internalFlmCache = new Map<string, string | undefined>();

function parseMcuCfg(deviceName: string, extPath: string): {
  flashStart: number; flashEnd: number;
  optStart:   number; optEnd:   number;
} | null {
  if (_mcuCfgResultCache.has(deviceName)) return _mcuCfgResultCache.get(deviceName) ?? null;
  const stripped = deviceName.replace(/_[^_]+$/, '');
  const parser = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: '',
    isArray: (name) => ['family', 'subFamily', 'device', 'algorithm'].includes(name),
  });
  for (const pdscPath of getAllPdscPaths(extPath)) {
    try {
      if (!_pdscRawCache.has(pdscPath)) { _pdscRawCache.set(pdscPath, fs.readFileSync(pdscPath, 'utf8')); }
      const doc      = parser.parse(_pdscRawCache.get(pdscPath)!);
      const families: any[] = doc?.package?.devices?.family ?? [];
      for (const fam of families) {
        for (const subfam of [fam, ...(fam.subFamily ?? [])]) {
          for (const dev of (subfam.device ?? [])) {
            const dname: string = dev.Dname ?? '';
            // Match exact name, stripped base name, or dname's own base (for package-suffixed entries like HT32F49041_20TSSOP)
            if (dname !== deviceName && dname !== stripped && dname.replace(/_[^_]+$/, '') !== stripped) continue;
            const algos: any[] = [
              ...(dev.algorithm    ?? []),
              ...(subfam.algorithm ?? []),
              ...(fam.algorithm    ?? []),
            ];
            let flashStart: number | undefined, flashEnd: number | undefined;
            let optStart:   number | undefined, optEnd:   number | undefined;
            for (const algo of algos) {
              const algName: string = algo.name ?? '';
              if (/EXT_TYPE\d+_REAMP\d+/i.test(algName)) continue;  // skip SPIM
              const start = parseInt(algo.start);
              const size  = parseInt(algo.size);
              if (isNaN(start) || isNaN(size) || size <= 0) continue;
              if (/OPT/i.test(algName)) {
                if (optStart === undefined) { optStart = start; optEnd = start + size - 1; }
              } else if (flashStart === undefined) {
                flashStart = start; flashEnd = start + size - 1;
              }
            }
            if (flashStart !== undefined && flashEnd !== undefined) {
              const result = {
                flashStart, flashEnd,
                optStart: optStart ?? 0x1FF00000,
                optEnd:   optEnd   ?? 0x1FF00FFF,
              };
              _mcuCfgResultCache.set(deviceName, result);
              return result;
            }
          }
        }
      }
    } catch { /* malformed PDSC — try next */ }
  }
  _mcuCfgResultCache.set(deviceName, null);
  return null;
}

/**
 * Find the internal flash FLM for a given device + flash size from PDSC.
 * Scans all DFP versions (union, newest first) via getAllPdscPaths().
 * Returns FLM basename (e.g. "HT32F493x5_512.FLM"), or undefined if not found.
 */
function selectInternalFlm(deviceName: string, flashSizeBytes: number, extPath: string): string | undefined {
  const cacheKey = `${deviceName}:${flashSizeBytes}`;
  if (_internalFlmCache.has(cacheKey)) return _internalFlmCache.get(cacheKey);
  const stripped = deviceName.replace(/_[^_]+$/, '');
  const parser = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: '',
    isArray: (name) => ['family', 'subFamily', 'device', 'algorithm'].includes(name),
  });
  for (const pdscPath of getAllPdscPaths(extPath)) {
    try {
      if (!_pdscRawCache.has(pdscPath)) { _pdscRawCache.set(pdscPath, fs.readFileSync(pdscPath, 'utf8')); }
      const doc      = parser.parse(_pdscRawCache.get(pdscPath)!);
      const families: any[] = doc?.package?.devices?.family ?? [];
      for (const fam of families) {
        for (const subfam of [fam, ...(fam.subFamily ?? [])]) {
          for (const dev of (subfam.device ?? [])) {
            const dname: string = dev.Dname ?? '';
            if (dname !== deviceName && dname !== stripped && dname.replace(/_[^_]+$/, '') !== stripped) continue;
            // Algorithms can be on device or inherited from subFamily/family
            const algos: any[] = [
              ...(dev.algorithm    ?? []),
              ...(subfam.algorithm ?? []),
              ...(fam.algorithm    ?? []),
            ];
            for (const algo of algos) {
              const algName: string = algo.name ?? '';
              if (/EXT_TYPE\d+_REAMP\d+/i.test(algName)) continue;  // skip SPIM
              if (/OPT/i.test(algName)) continue;                    // skip option bytes
              const algSize = parseInt(algo.size);
              if (!isNaN(algSize) && Math.abs(algSize - flashSizeBytes) < 1024) {
                const flm = path.basename(algName);
                _internalFlmCache.set(cacheKey, flm);
                return flm;
              }
            }
          }
        }
      }
    } catch { /* malformed PDSC — try next */ }
  }
  _internalFlmCache.set(cacheKey, undefined);
  return undefined;
}

/**
 * Map a FLM basename to the corresponding HLM basename in openocd/FlashLoader/.
 * Internal flash:  HT32F493x5_512.FLM → HT32F493x5_512.HLM  (extension swap)
 * SPIM EXT flash:  HT32F493x5_EXT_TYPE2_REAMP0_GENERAL.FLM → findSpimHlmForFlm()
 * Returns undefined if the HLM file doesn't exist (OpenOCD caller should skip / warn).
 */
function flmToHlm(flmBasename: string, loaderDir: string): string | undefined {
  // SPIM EXT: use regex mapping
  if (/EXT_TYPE\d+_REAMP\d+/i.test(flmBasename)) {
    const hlm = findSpimHlmForFlm(loaderDir, flmBasename);
    if (hlm && fs.existsSync(path.join(loaderDir, hlm))) return hlm;
    return undefined;
  }
  // Internal flash / option bytes: direct extension swap
  const hlm = flmBasename.replace(/\.FLM$/i, '.HLM');
  if (fs.existsSync(path.join(loaderDir, hlm))) return hlm;
  return undefined;
}

/* ─────────────────────────────────────────────
 * SPIM flash loader selection (conf/SpimLoaders.ini)
 * ───────────────────────────────────────────── */

interface SpimLoaderOption {
  label:   string;
  flm:     string;   // FLM basename e.g. "HT32F493x5_EXT_TYPE2_REAMP0_GENERAL.FLM"
  flmKey?: string;   // optional substring matched against Keil FLM filename from uvoptx
  start?:  string;   // flash start address (hex)
  end?:    string;   // flash end address (hex)
}

interface SpimIni {
  generic: Record<string, { flm: string; start?: string; end?: string }>;  // core → {flm,start,end}
  devices: Array<{ pattern: RegExp; options: SpimLoaderOption[] }>;
}

/**
 * Find the HLM file in FlashLoader/ that corresponds to a PDSC FLM algorithm name.
 * FLM naming convention: HT32F493x5_EXT_TYPE2_REAMP0_GENERAL.FLM
 * HLM naming convention: HT32F493x5_EXT_FLASH_BANK3_TYPE2_EXT_SPIF_GRMP0_SIZE_16MB.HLM
 * Mapping rule: REAMP{N} in FLM name ↔ GRMP{N} in HLM name (same digit).
 */
function findSpimHlmForFlm(loaderDir: string, flmName: string): string | undefined {
  const m = /^(.+?)_EXT_TYPE(\d+)_REAMP(\d+)/i.exec(path.basename(flmName));
  if (!m) return undefined;
  const [, device, typeNum, reampNum] = m;
  const pat = new RegExp(`^${device}_EXT_FLASH_BANK\\d+_TYPE${typeNum}_EXT_SPIF_GRMP${reampNum}_SIZE_`, 'i');
  try {
    return fs.readdirSync(loaderDir).find(f => f.toUpperCase().endsWith('.HLM') && pat.test(f));
  } catch { return undefined; }
}

/**
 * Build SpimIni by scanning bundled device-specific PDSC files in dfp/Holtek/.
 * FLM-first: FLM names come directly from PDSC <algorithm> entries; no HLM required for listing.
 * All DFP versions are scanned newest-first (union) so MCUs only in older versions are included.
 *
 * For each device-specific DFP (e.g. HT32F493x5_DFP/):
 *   - Parse PDSC XML for <algorithm> entries with "EXT_TYPE*_REAMP*" in the name (SPIM EXT)
 *   - FLM basename comes directly from PDSC algo.name (e.g. "HT32F493x5_EXT_TYPE2_REAMP0_GENERAL.FLM")
 *   - start/size come from PDSC (authoritative)
 *   - seenFlmKeys deduplicates across versions and family/subFamily overlap
 *
 * Generic fallback (core-based, no device match):
 *   - Derived from device-specific FLM naming by stripping device prefix to get core variant
 *   - Only included when a bank3Base is available from device-specific scanning
 */
function readSpimLoaders(extPath: string): SpimIni {
  const result: SpimIni = { generic: {}, devices: [] };
  const dfpRoot = path.join(extPath, 'dfp', 'Holtek');
  const hex = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(8, '0');
  const parser = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: '',
    isArray: (name) => ['family', 'subFamily', 'algorithm', 'device'].includes(name),
  });

  let bank3Base: number | undefined;  // SPIM Bank3 start, derived from first PDSC EXT algo found

  try {
    for (const dfpName of fs.readdirSync(dfpRoot).sort()) {
      if (dfpName === 'HT32_DFP') continue;  // generic SVD-only pack, no SPIM algorithms

      const dfpPath = path.join(dfpRoot, dfpName);
      // Scan ALL versions newest-first; seenFlmKeys is shared across versions so
      // older-version-unique algorithms are still included (union approach).
      const versions = fs.readdirSync(dfpPath).sort((a, b) => semverCmp(b, a));  // newest first
      if (!versions.length) continue;

      // Device pattern: HT32F493x5_DFP → HT32F493x5 → regex ^HT32F493.5$ (x→. wildcard)
      const familyKey = dfpName.replace(/_DFP$/, '');
      const pattern   = new RegExp('^' + familyKey.replace(/x/gi, '.') + '$', 'i');
      const options: SpimLoaderOption[] = [];
      const seenFlmKeys = new Set<string>();

      for (const ver of versions) {
        const versionPath = path.join(dfpPath, ver);
        const pdscFile = fs.readdirSync(versionPath).find(f => f.endsWith('.pdsc'));
        if (!pdscFile) continue;

        const doc = parser.parse(fs.readFileSync(path.join(versionPath, pdscFile), 'utf8'));
        const families: any[] = doc?.package?.devices?.family ?? [];

        for (const fam of families) {
          const subFamilies: any[] = fam.subFamily ?? [];
          // EXT algorithms may appear at family or subFamily level — check both
          for (const src of [fam, ...subFamilies]) {
            const algos: any[] = src.algorithm ?? [];
            for (const algo of algos) {
              const algName: string = algo.name ?? '';
              if (!/EXT_TYPE\d+_REAMP\d+/i.test(algName)) continue;  // only SPIM EXT

              const start = parseInt(algo.start);
              const size  = parseInt(algo.size);
              if (isNaN(start) || isNaN(size)) continue;

              if (bank3Base === undefined) bank3Base = start;

              const flmKeyM = /EXT_TYPE(\d+)_REAMP(\d+)/i.exec(algName);
              if (!flmKeyM) continue;
              const flmKey = `TYPE${flmKeyM[1]}_REAMP${flmKeyM[2]}`;
              if (seenFlmKeys.has(flmKey)) continue;  // deduplicate (family + subFamily overlap)
              seenFlmKeys.add(flmKey);

              const flm = path.basename(algName);  // e.g. "HT32F493x5_EXT_TYPE2_REAMP0_GENERAL.FLM"
              // Label from FLM filename: EXT_TYPE2_REAMP0 → TYPE2 REAMP0
              const label = `TYPE${flmKeyM[1]} REAMP${flmKeyM[2]}`;
              options.push({ label, flm, flmKey, start: hex(start), end: hex(start + size - 1) });
            }
          }
        }
      }  // end version loop

      if (options.length > 0) {
        options.sort((a, b) => a.label.localeCompare(b.label));
        result.devices.push({ pattern, options });
      }
    }
  } catch {}

  // Generic fallback: no device-specific match — use first available device FLM for the core
  // (bank3Base from device scanning; size unknown without HLM binary — use 16MB default)
  if (bank3Base !== undefined) {
    try {
      for (const dev of result.devices) {
        for (const opt of dev.options) {
          const core = /M3/i.test(opt.flm) ? 'M3' : 'M4';
          if (!result.generic[core]) {
            result.generic[core] = { flm: opt.flm, start: hex(bank3Base), end: hex(bank3Base + 0xFFFFFF) };
          }
        }
      }
    } catch {}
  }

  return result;
}

/**
 * Build a map of HLM filename → {start, end} from SpimLoaders.ini.
 * Used by the Settings WebView to auto-fill address fields when an HLM is selected.
 */
/**
 * Parse the fixed-layout struct at the end of an HLM binary.
 * Layout (from file end, little-endian uint32):
 *   -4:  magic   0x484c4d21 ("!MLH")
 *   -8:  version
 *   -12: toErase
 *   -16: toProg
 *   -20: valEmpty
 *   -24: reserved
 *   -28: szPage
 *   -32: szDev   ← total flash size in bytes
 *   -36: devAdr  ← flash start address
 *   -40: devType (1=On-chip, 5=External SPI)
 * Returns null if magic doesn't match or file is too small.
 * Generic HLMs use devAdr=0x01000000 as a placeholder (< 0x08000000) — caller should skip.
 */
function parseHlmBinary(hlmPath: string): { devAdr: number; szDev: number; devType: number } | null {
  try {
    const d = fs.readFileSync(hlmPath);
    if (d.length < 40) return null;
    const magic = d.readUInt32LE(d.length - 4);
    if (magic !== 0x484c4d21) return null;   // "!MLH"
    const devType = d.readUInt32LE(d.length - 40);
    const devAdr  = d.readUInt32LE(d.length - 36);
    const szDev   = d.readUInt32LE(d.length - 32);
    return { devAdr, szDev, devType };
  } catch { return null; }
}

/**
 * Build HLM filename → {start, end} map by scanning FlashLoader/ and parsing each HLM binary.
 *
 * FLM-based: addresses come entirely from PDSC <algorithm> start/size.
 * Keys are FLM basenames (e.g. "HT32F493x5_EXT_TYPE2_REAMP0_GENERAL.FLM").
 * Only SPIM EXT loaders are listed here (internal flash uses computeAutoLoadersForBg).
 */
function buildFlmAddrMap(extPath: string): Record<string, { start: string; end: string }> {
  const map: Record<string, { start: string; end: string }> = {};
  const ini = readSpimLoaders(extPath);
  for (const dev of ini.devices) {
    for (const opt of dev.options) {
      if (opt.flm && opt.start && opt.end && !map[opt.flm]) {
        map[opt.flm] = { start: opt.start, end: opt.end };
      }
    }
  }
  return map;
}

/**
 * Determine core category (M4 / M3 / M0) from cortex-debug mcu string.
 * e.g. "cortex-m4" → "M4", "cortex-m3" → "M3", anything else → "M0"
 */
function coreCategory(mcuHint: string | undefined): 'M4' | 'M3' | 'M0' {
  const s = (mcuHint || '').toLowerCase();
  if (s.includes('m4')) return 'M4';
  if (s.includes('m3')) return 'M3';
  return 'M0';
}

/**
 * Select SPIM HLM.
 * Priority:
 *   1. Device section + FLM keyword match (uvoptx hint)  → auto-select
 *   2. Device section, single entry                       → auto-select
 *   3. Device section, multiple entries                   → QuickPick
 *   4. No device section                                  → [generic] auto-select
 * Returns undefined if cancelled or no loader defined.
 */
async function selectSpimFlm(
  deviceName:    string | undefined,
  mcuHint:       string | undefined,
  extPath:       string,
  spimFlmHint?:  string,      // FLM filename from uvoptx, e.g. "HT32F493x5_EXT_TYPE2_REAMP1_GENERAL.FLM"
  matchedAddrs?: Set<number>  // SPIM ORIGIN addresses found in the linker script — used to pre-filter options
): Promise<{ flm: string; start: string; end: string } | undefined> {
  const DEFAULT_START = '0x08400000';
  const DEFAULT_END   = '0x093FFFFF';

  const ini  = readSpimLoaders(extPath);
  const core = coreCategory(mcuHint);

  const toResult = (o: SpimLoaderOption | { flm: string; start?: string; end?: string }) => ({
    flm:   o.flm,
    start: o.start ?? DEFAULT_START,
    end:   o.end   ?? DEFAULT_END,
  });

  // Strip package suffix for device matching (e.g. HT32F49395_100LQFP → HT32F49395)
  const stripped = (deviceName || '').replace(/_[^_]+$/, '');

  // Find matching device section
  const deviceEntry = ini.devices.find(d => d.pattern.test(stripped));
  if (deviceEntry) {
    // Filter options to those whose start address matches what's in the linker script
    const filtered = matchedAddrs && matchedAddrs.size > 0
      ? deviceEntry.options.filter(o => o.start && matchedAddrs.has(parseInt(o.start)))
      : [];
    const options = filtered.length > 0 ? filtered : deviceEntry.options;

    // 1. FLM keyword auto-match (from uvoptx hint)
    if (spimFlmHint) {
      const flmUpper = spimFlmHint.toUpperCase();
      const matched = options.find(o => o.flmKey && flmUpper.includes(o.flmKey.toUpperCase()));
      if (matched) return toResult(matched);
    }

    // 2. Single entry
    if (options.length === 1) return toResult(options[0]);

    // 3. QuickPick
    const pick = await vscode.window.showQuickPick(
      options.map(o => ({ label: o.label, description: o.flm.replace(/\.[^.]+$/, '') })),
      { title: `Select SPIM Flash Loader for ${stripped}`, ignoreFocusOut: true }
    );
    if (!pick) return undefined;
    const chosen = options.find(o => o.flm.replace(/\.[^.]+$/, '') === pick.description);
    return chosen ? toResult(chosen) : undefined;
  }

  // 4. Fallback: generic section
  const gen = ini.generic[core];
  return gen ? toResult(gen) : undefined;
}

/**
 * Find MEMORY regions in a linker script whose ORIGIN falls outside the primary
 * (internal) flash range and are read-only (flash-like, not RAM).
 * These regions require an additional flash loader.
 * primaryStart/primaryEnd come from parseMcuCfg(); optStart/optEnd are excluded
 * because option bytes are handled automatically.
 */
function ldUncoveredFlashAddrs(
  ldPath:       string,
  primaryStart: number,
  primaryEnd:   number,
  optStart:     number,
  optEnd:       number,
): Set<number> {
  const uncovered = new Set<number>();
  try {
    const content  = fs.readFileSync(ldPath, 'utf8');
    const memBlock = content.match(/MEMORY\s*\{([^}]*)\}/s)?.[1] ?? '';
    // Capture both attribute string and ORIGIN: RegionName (attrs) : ORIGIN = 0xADDR
    const re = /\w+\s*\(([^)]*)\)\s*:\s*ORIGIN\s*=\s*(0x[\da-fA-F]+)/gi;
    let m;
    while ((m = re.exec(memBlock)) !== null) {
      const attrs = m[1].toLowerCase();
      const addr  = parseInt(m[2]);
      // Flash-like: readable ('r') but NOT writable ('w') — excludes RAM regions
      if (!attrs.includes('r') || attrs.includes('w')) { continue; }
      // Exclude primary internal flash
      if (addr >= primaryStart && addr <= primaryEnd) { continue; }
      // Exclude option bytes (handled automatically)
      if (addr >= optStart && addr <= optEnd) { continue; }
      uncovered.add(addr);
    }
  } catch {}
  return uncovered;
}

/**
 * Compute the auto-configured loader entries (internal flash + option bytes) for a given
 * workspace root. Used to display read-only info in the Flash Loaders settings panel.
 * Returns [] if device info cannot be determined.
 */
/** Compute auto loaders for a single bgDir (absolute path). */
function computeAutoLoadersForBg(bgDir: string, extPath: string): AutoLoaderEntry[] {
  const hex = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(8, '0');
  const entries: AutoLoaderEntry[] = [];
  try {
    const s = readProjectSettings(bgDir);
    const deviceName = s.deviceName;
    if (!deviceName) return [];
    const mcuInfo = parseMcuCfg(deviceName, extPath);
    if (!mcuInfo) return [];

    const flm = selectInternalFlm(deviceName, mcuInfo.flashEnd - mcuInfo.flashStart + 1, extPath);
    if (!flm) {
      logWarn(`No internal flash FLM found in DFP for device: ${deviceName}`);
      return [];
    }
    entries.push({ flm, start: hex(mcuInfo.flashStart), end: hex(mcuInfo.flashEnd), label: 'Internal Flash' });
    if (mcuInfo.flashStart < 0x08000000) {
      entries.push({ flm: 'HT32F_OPT.FLM', start: hex(mcuInfo.optStart), end: hex(mcuInfo.optEnd), label: 'Option Bytes' });
    }
  } catch { /* ignore */ }
  return entries;
}

function computeAutoLoaders(root: string | undefined, extPath: string): AutoLoaderEntry[] {
  if (!root) return [];
  const bgParentDir = bgParent(root);
  if (!fs.existsSync(bgParentDir)) return [];

  const activeBg = vscode.workspace.getConfiguration('ht32').get<string>('activeBuildGen') || '';
  let bgDirs: string[];
  try {
    bgDirs = fs.readdirSync(bgParentDir).filter(d =>
      isBgDir(bgParentDir, d) &&
      (!activeBg || d === activeBg));
  } catch { return []; }

  const seen = new Set<string>();
  const entries: AutoLoaderEntry[] = [];
  for (const bg of bgDirs) {
    const suffix = bgDirSuffix(bg);
    const tag    = suffix ? ` (${suffix})` : '';
    for (const e of computeAutoLoadersForBg(path.join(bgParentDir, bg), extPath)) {
      const key = `${e.flm}|${e.start}|${e.end}`;
      if (!seen.has(key)) {
        seen.add(key);
        entries.push({ ...e, label: e.label + tag });
      }
    }
  }
  return entries;
}

/**
 * Build the OpenOCD pre-config commands (hlm_SRAM / hlm_loader / WORKAREASIZE).
 * Work area size priority: conf/Settings.ini → PDSC IRAM1 → ramLength fallback.
 * Reads MCU cfg for accurate flash addresses.
 */
function buildHlmPreConfigCmds(
  deviceName:    string | undefined,
  ramOrigin:     string,
  ramLength:     string,
  extPath:       string,
  spimFlm?:      { flm: string; start: string; end: string },  // SPIM auto-detected (used when extraLoaders is empty)
  extraLoaders:  Array<{flm: string; start: string; end: string}> = [],
  adapterSerial: string = '',
  adapterSpeed:  string = '',
  eraseMode:     string = 'erase_sector',
  outputExtRoot?: string,  // prefix for paths embedded in output strings; defaults to extPath
  ramAlgoStartOverride?: string,  // user override for RAM start address
  ramAlgoSizeOverride?: string,   // user override for RAM size
  verifyFlash: boolean = false,
): string[] {
  // Use absolute paths for hlm_loader so ht32_probe() can find ../MCU/<device>.cfg
  // relative to the OpenOCD executable regardless of the process CWD.
  const loaderDir    = path.join(extPath, 'openocd', 'FlashLoader');
  const outputRoot   = (outputExtRoot ?? extPath).replace(/\\/g, '/');
  const loaderDirFwd = `${outputRoot}/openocd/FlashLoader`;
  const hlmPath      = (f: string) => `${loaderDirFwd}/${f}`;
  const resolveHlm   = (flm: string): string | undefined => flmToHlm(flm, loaderDir);

  const cmds: string[] = [];

  // Adapter serial / speed — must be set before interface cfg is loaded
  if (adapterSerial.trim()) cmds.push(`adapter serial ${adapterSerial.trim()}`);
  if (adapterSpeed.trim())  cmds.push(`adapter speed ${adapterSpeed.trim()}`);

  // Work area size: user override → Settings.ini → PDSC IRAM1 → physicalRamLength fallback.
  // Use physicalRamOrigin/physicalRamLength (pre-DataAddressRange) for hlm_SRAM:
  // flash algorithms run before the MCU executes any code, so the full physical
  // RAM is available regardless of IAP software reservations at the start of RAM.
  const { start: waStartNum, size: waSizeNum } = resolveRamWorkArea(deviceName, extPath);
  // fullRamSz → WORKAREASIZE (always full physical RAM, never user-overridden).
  // hlm_SRAM size may be smaller (e.g. audio workshop: .hdc data occupies start of RAM,
  // algorithm placed after it). OpenOCD needs the full range; HLM places algo within it.
  const fullRamSz    = waSizeNum !== undefined ? '0x' + waSizeNum.toString(16) : ramLength;
  const hlmAlgoSz    = ramAlgoSizeOverride?.trim() ? ramAlgoSizeOverride.trim() : fullRamSz;
  const hlmRamOrigin = ramAlgoStartOverride?.trim()
    ? ramAlgoStartOverride.trim()
    : '0x' + waStartNum.toString(16);
  cmds.push(`hlm_SRAM ${hlmRamOrigin} ${hlmAlgoSz}`);

  // Internal flash: FLM → HLM via flmToHlm(); error if HLM not found
  const mcuInfo = deviceName ? parseMcuCfg(deviceName, extPath) : null;
  if (mcuInfo) {
    const hex = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(8, '0');
    const intFlm = selectInternalFlm(deviceName!, mcuInfo.flashEnd - mcuInfo.flashStart + 1, extPath);
    if (intFlm) {
      const intHlm = resolveHlm(intFlm);
      if (intHlm) {
        cmds.push(`hlm_loader ${hlmPath(intHlm)} ${hex(mcuInfo.flashStart)} ${hex(mcuInfo.flashEnd)}`);
      } else {
        logWarn(`OpenOCD: HLM not found for internal flash FLM "${intFlm}" (device: ${deviceName})`);
      }
    } else {
      logWarn(`OpenOCD: no internal flash FLM found in DFP for device: ${deviceName}`);
    }
    if (mcuInfo.flashStart < 0x08000000) {
      const optHlm = resolveHlm('HT32F_OPT.FLM');
      if (optHlm) {
        cmds.push(`hlm_loader ${hlmPath(optHlm)} ${hex(mcuInfo.optStart)} ${hex(mcuInfo.optEnd)}`);
      } else {
        logWarn(`OpenOCD: HT32F_OPT.HLM not found in FlashLoader/`);
      }
    }
  } else {
    logWarn(`OpenOCD: MCU cfg not found for device: ${deviceName ?? '(unknown)'}; skipping internal flash loader`);
  }

  // Extra loaders from Flash Loaders settings (external flash, etc.)
  for (const l of extraLoaders) {
    const hlm = resolveHlm(l.flm);
    if (hlm) {
      cmds.push(`hlm_loader ${hlmPath(hlm)} ${l.start} ${l.end}`);
    } else {
      logWarn(`OpenOCD: HLM not found for extra loader FLM "${l.flm}"`);
    }
  }
  // Fallback: SPIM auto-detected loader (only used when extraLoaders is empty)
  if (spimFlm && extraLoaders.length === 0) {
    const hlm = resolveHlm(spimFlm.flm);
    if (hlm) {
      cmds.push(`hlm_loader ${hlmPath(hlm)} ${spimFlm.start} ${spimFlm.end}`);
    } else {
      logWarn(`OpenOCD: HLM not found for auto-detected SPIM FLM "${spimFlm.flm}"`);
    }
  }

  cmds.push(`ht_flags ${eraseMode}${verifyFlash ? ' verify' : ''}`);
  cmds.push(`set WORKAREASIZE ${fullRamSz}`);
  return cmds;
}

/**
 * Build a flat OpenOCD args array suitable for a shell task.
 * All preConfigCmds are emitted BEFORE the -f cfg files:
 * - set WORKAREASIZE is read by HLMm0x.cfg/HLMm3x.cfg at source-time
 * - hlm_SRAM/hlm_loader/ht_flags must also precede the cfg (per HT32-IDE doc)
 * (Cortex-Debug handles this automatically for launch.json via
 *  openOCDPreConfigLaunchCommands; here we must do it explicitly.)
 *
 * @param cfgFiles       [-f] config files in order: [interfaceCfg, targetCfg]
 * @param preConfigCmds  commands from buildHlmPreConfigCmds()
 * @param postCmds       commands to append after cfg files
 * @param skipCmdFilter  optional predicate to skip certain preConfigCmds
 */
function buildOpenOcdArgs(
  cfgFiles:       string[],
  preConfigCmds:  string[],
  postCmds:       string[],
  skipCmdFilter?: (cmd: string) => boolean,
  debugLevel:     number = 0,
): Array<string | { value: string; quoting: 'strong' }> {
  const q = (v: string) => ({ value: v, quoting: 'strong' as const });
  const args: Array<string | { value: string; quoting: 'strong' }> = [];
  // level 2 = OpenOCD INFO default (no flag needed); level 1 = Warning (-d1); level 0 treated as 1
  if (debugLevel <= 1)      { args.push('-d1'); }
  else if (debugLevel === 3){ args.push('-d3'); }
  else if (debugLevel >= 4) { args.push('-d4'); }
  // level 2: no flag — OpenOCD default is already INFO

  // All preConfigCmds before -f cfg files
  for (const cmd of preConfigCmds) {
    if (skipCmdFilter?.(cmd)) continue;
    args.push('-c', q(cmd));
  }

  for (const f of cfgFiles) args.push('-f', q(f));

  for (const cmd of postCmds) args.push('-c', q(cmd));

  return args;
}

/**
 * Find ALL matching .pack files for a given device name, sorted newest-first.
 *
 * Returns multiple packs so the caller can pass all via --pack to pyOCD.
 * pyOCD searches each pack in order; a device only present in an older pack version
 * is still found even when a newer version doesn't list it (union strategy).
 *
 * Matching rules:
 *   Holtek.HT32F493x5_DFP.*.pack — specific series ('x' is a digit wildcard), takes priority
 *   Holtek.HT32_DFP.*.pack        — generic fallback for standard series
 */
function findPacksForDevice(deviceName: string | undefined, extPath: string): string[] {
  const dfpDir = path.join(extPath, 'dfp');
  if (!fs.existsSync(dfpDir)) return [];
  const packs = fs.readdirSync(dfpDir).filter(f => /^Holtek\..+\.pack$/i.test(f));
  const packVer = (f: string) => f.match(/\.([\d.]+)\.pack$/i)?.[1] ?? '';
  const toAbs   = (f: string) => path.join(dfpDir, f).replace(/\\/g, '/');

  if (deviceName) {
    // Collect all specific DFP packs that match the device, group by prefix
    const byPrefix = new Map<string, { pack: string; prefixLen: number }[]>();
    for (const pack of packs) {
      const m = pack.match(/^Holtek\.(HT32\w+?)_DFP\.\d/i);
      if (!m) continue;
      const dfpPrefix = m[1];
      const pattern = new RegExp('^' + dfpPrefix.replace(/x/gi, '\\d'), 'i');
      if (!pattern.test(deviceName)) continue;
      const arr = byPrefix.get(dfpPrefix) ?? [];
      arr.push({ pack, prefixLen: dfpPrefix.length });
      byPrefix.set(dfpPrefix, arr);
    }
    if (byPrefix.size > 0) {
      // Find the most specific (longest) prefix group, sort its packs newest-first
      const groups = [...byPrefix.values()].sort((a, b) => b[0].prefixLen - a[0].prefixLen);
      const best = groups[0].sort((a, b) => semverCmp(packVer(b.pack), packVer(a.pack)));
      return best.map(c => toAbs(c.pack));
    }
  }

  // Generic HT32_DFP fallback — return ALL generic versions newest-first
  const generic = packs
    .filter(f => /^Holtek\.HT32_DFP\./i.test(f))
    .sort((a, b) => semverCmp(packVer(b), packVer(a)));  // newest first
  if (generic.length > 0) return generic.map(toAbs);

  return packs.length > 0 ? [toAbs(packs[0])] : [];
}

/**
 * Generate pyocd.yaml and pyocd_user.py in outDir.
 * pyocd_user.py hooks: will_connect (RAM work area + EXT flash region + FlashEraser patch),
 * did_connect (disconnect detection + MCUDBGCR write + SW BP re-arm patch for RAM execute).
 * File must be pure ASCII (pyOCD reads it with system encoding on Windows).
 */
function generatePyocdFiles(
  outDir: string,
  packPaths: string[],      // all matching packs newest-first; pyocd_user.py uses packPaths[0]
  extLoaders: Array<{ flm: string; start: string; end: string }>,
  workAreaSize: number,     // from Settings.ini; limits RAM used by flash algorithm
  internalFlashEnd: number, // from parseMcuCfg; used for RAM work area reference
  smartFlash: boolean,      // pyocd smart_flash: skip unchanged pages
  eraseMode: string,        // 'erase_chip' → chip / 'erase_sector' → sector
  ramAlgoStart?: string,    // user override for RAM start address (empty = use 0x20000000)
  ramAlgoSizeOverride?: string, // user override for RAM size (empty = use workAreaSize)
): string {
  // Derive a stable 8-char hex tag from outDir so each project gets its own signal file
  // without changing on every regeneration.
  const outDirHash = require('crypto').createHash('md5').update(outDir).digest('hex').slice(0, 8) as string;
  const signalFile = path.join(os.tmpdir(), `ht32_pyocd_${outDirHash}.log`);
  // Always generate pyocd_user.py: needed for RAM work area setup and EXT flash region
  // registration via _add_ext_region (when ext loaders are configured).
  const userScriptAbs = path.join(outDir, 'pyocd_user.py').replace(/\\/g, '/');
  const eraseYaml = eraseMode === 'erase_chip' ? 'chip' : 'sector';
  // Preserve user-added keys (e.g. frequency, target_override); only update the managed entries.
  const managedYamlLines = [
    'connect_mode: under-reset',
    `smart_flash: ${smartFlash}`,
    `erase: ${eraseYaml}`,
    `user_script: "${userScriptAbs}"`,
  ];
  const managedKeys = managedYamlLines.map(l => l.split(':')[0].toLowerCase());
  const yamlPath = path.join(outDir, 'pyocd.yaml');
  let userLines: string[] = [];
  if (fs.existsSync(yamlPath)) {
    userLines = fs.readFileSync(yamlPath, 'utf8')
      .split('\n')
      .filter(l => !managedKeys.some(k => l.trimStart().toLowerCase().startsWith(k + ':')));
    while (userLines.length && !userLines[userLines.length - 1].trim()) userLines.pop();
  }
  const yamlLines = [
    ...managedYamlLines,
    ...userLines,
    '',
  ];
  fs.writeFileSync(yamlPath, yamlLines.join('\n'), 'utf8');

  const packPath = packPaths[0] ?? '';
  const internalFlashEndHex = `0x${internalFlashEnd.toString(16).toUpperCase()}`;

  // Build per-loader entries (one entry per distinct EXT flash region)
  const entries: string[] = [];
  for (const loader of extLoaders) {
    const flmInPack = `Flash/${loader.flm}`;
    const startNum = parseInt(loader.start);
    const endNum   = parseInt(loader.end);
    if (isNaN(startNum) || isNaN(endNum)) continue;
    const size = endNum - startNum + 1;
    const startHex = `0x${startNum.toString(16).toUpperCase()}`;
    const sizeHex  = `0x${size.toString(16).toUpperCase()}`;
    const flmName  = loader.flm;
    entries.push(
      `        print("[pyocd_user] EXT flash @ ${startHex} size=${sizeHex}  FLM: ${flmName}")`,
      `        _add_ext_region(target, r"${packPath.replace(/\\/g, '/')}", ` +
      `r"${flmInPack}", ${startHex}, ${sizeHex})`
    );
  }


  const toHexStr = (s: string) => {
    if (s.startsWith('0x') || s.startsWith('0X')) return s.toUpperCase();
    const n = parseInt(s, 16);
    return isNaN(n) ? s : '0x' + n.toString(16).toUpperCase();
  };
  const workAreaHex = ramAlgoSizeOverride?.trim()
    ? toHexStr(ramAlgoSizeOverride.trim())
    : `0x${workAreaSize.toString(16).toUpperCase()}`;
  const ramStartHex = ramAlgoStart?.trim()
    ? toHexStr(ramAlgoStart.trim())
    : '0x20000000';
  const sizeSource = ramAlgoSizeOverride?.trim() ? 'user override' : 'from Settings.ini';
  const startSource = ramAlgoStart?.trim() ? 'user override' : 'default';
  const extLoaderBlock = entries.length ? entries.join('\n') + '\n' : '';
  const tmplPath = path.join(__dirname, '..', 'templates', 'pyocd_user.py.tmpl');
  let pyTmpl: string;
  try {
    pyTmpl = fs.readFileSync(tmplPath, 'utf8');
  } catch {
    throw new Error('HT32 擴充功能安裝不完整 — 缺少 templates/pyocd_user.py.tmpl，請重新安裝擴充功能。');
  }
  const sigFileSlash = signalFile.replace(/\\/g, '/');
  const pyContent = pyTmpl
    .replace('{{WORK_AREA_SIZE}}',      () => workAreaHex)
    .replace('{{WORK_AREA_SIZE_SRC}}',  () => sizeSource)
    .replace('{{WORK_AREA_START}}',     () => ramStartHex)
    .replace('{{WORK_AREA_START_SRC}}', () => startSource)
    .replace('{{SIGNAL_FILE}}',         () => sigFileSlash)
    .replace('{{EXT_LOADER_ENTRIES}}',  () => extLoaderBlock);
  fs.writeFileSync(path.join(outDir, 'pyocd_user.py'), pyContent, 'utf8');
  return signalFile;
}

/**
 * Detect pyocd in PATH or installed via bundled uv; ask user before installing if missing.
 * Returns the absolute path to pyocd.exe when installed via uv (must be set as serverpath).
 * Returns undefined when pyocd is already in PATH (cortex-debug finds it automatically).
 */
let _pyocdInstallPromise: Promise<string | undefined> | undefined;
let _pyocdPathCache: string | null | undefined = undefined;  // undefined = not checked, null = not found

async function findOrInstallPyocd(extPath: string): Promise<string | undefined> {
  if (_pyocdPathCache !== undefined) return _pyocdPathCache ?? undefined;
  if (_pyocdInstallPromise) return _pyocdInstallPromise;
  return (_pyocdInstallPromise = _doFindOrInstallPyocd(extPath).then(r => {
    // null  = permanent no-path state (in PATH, no uv): cache so we skip subprocess next call
    // string = found uv-managed path: cache
    // undefined = user declined / install failed: don't cache, re-ask / retry next call
    if (r !== undefined) _pyocdPathCache = r;
    return r ?? undefined;
  }).finally(() => { _pyocdInstallPromise = undefined; }));
}

async function _doFindOrInstallPyocd(extPath: string): Promise<string | null | undefined> {
  function runCmd(cmd: string, timeoutMs: number): Promise<{ ok: boolean; out: string }> {
    return new Promise(resolve => {
      cpExec(cmd, { windowsHide: true, timeout: timeoutMs }, (err, stdout) => {
        resolve({ ok: !err, out: stdout ? stdout.trim() : '' });
      });
    });
  }

  // 1. Already in PATH?
  const inPath = await runCmd('pyocd --version', 5000);
  if (inPath.ok) {
    return null;  // cache: permanent no-path state (cortex-debug finds it via PATH)
  }

  // 2. Bundled uv (Windows only)
  const uvExe = path.join(extPath, 'bin', 'win32-x64', 'uv.exe');
  if (!fs.existsSync(uvExe)) {
    logWarn('[pyOCD] not in PATH and bundled uv not found — skipping auto-install');
    return null;  // cache: permanent no-path state for this session
  }

  // 3. Check if already installed via uv
  const uvBinResult = await runCmd(`"${uvExe}" tool dir --bin`, 10000);
  const uvBinDir = uvBinResult.out;
  if (uvBinDir) {
    const pyocdExe = path.join(uvBinDir, 'pyocd.exe');
    if (fs.existsSync(pyocdExe)) {
      return pyocdExe;
    }
  }

  // 4. Ask user before installing
  const installPyocdLabel = vscode.l10n.t('Install');
  const sel = await vscode.window.showWarningMessage(
    vscode.l10n.t('pyOCD not found. Install via uv to enable pyOCD debugging?'),
    installPyocdLabel, vscode.l10n.t('Not Now')
  );
  if (sel !== installPyocdLabel) {
    logInfo('[pyOCD] user declined installation');
    return undefined;
  }

  logInfo('[pyOCD] not found — installing via uv...');
  const success = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Installing pyOCD...', cancellable: false },
    async (progress) => {
      progress.report({ message: 'This may take a moment.' });
      const result = await runCmd(`"${uvExe}" tool install pyocd`, 180000);
      if (!result.ok) { logError(`[pyOCD] install failed: ${result.out}`); }
      return result.ok;
    }
  );

  if (!success) {
    vscode.window.showWarningMessage(vscode.l10n.t('pyOCD installation failed. Install manually: pip install pyocd'));
    return undefined;
  }

  // 5. Re-query bin dir after install (uv may update it)
  const uvBinResult2 = await runCmd(`"${uvExe}" tool dir --bin`, 10000);
  const uvBinDir2 = uvBinResult2.out || uvBinDir;
  if (uvBinDir2) {
    const pyocdExe = path.join(uvBinDir2, 'pyocd.exe');
    if (fs.existsSync(pyocdExe)) {
      logInfo(`[pyOCD] installed: ${pyocdExe}`);
      vscode.window.showInformationMessage(vscode.l10n.t('pyOCD installed successfully.'));
      return pyocdExe;
    }
  }

  logWarn('[pyOCD] installed but executable not found in uv bin dir');
  return undefined;
}

/**
 * Build cortex-debug launch + attach configs for servertype: 'pyocd'.
 * Flash programming is done by preLaunchTask (pyocd flash); loadFiles:[] disables GDB load.
 */
function buildPyocdServerConfigs(params: {
  configName:       string;
  attachName:       string;
  bgExecutable:     string;
  bgTargetId:       string;
  bgSvdEntry:       object;
  packPaths:        string[];             // all matching packs newest-first; each becomes --pack
  pyocdYamlRef:     string | undefined;  // e.g. "${workspaceFolder}/pyocd.yaml"
  adapterSerial:    string;
  adapterSpeed:     string;
  debugLevel:       number;
  gdbPath:          string | undefined;
  serverpath:       string | undefined;  // absolute path to pyocd.exe; undefined = use PATH
  debugBuildTask:   string;
  cwd:              string;
  signalFile:       string;              // per-project signal file path; read by extension on session start
  dbgCtrlCmds?:     DbgCtrlWriteCmd[];
}): [object, object] {
  const { configName, attachName, bgExecutable, bgTargetId, bgSvdEntry,
          packPaths, pyocdYamlRef, adapterSerial, adapterSpeed,
          debugLevel, gdbPath, serverpath, debugBuildTask, cwd, signalFile, dbgCtrlCmds } = params;
  const serverArgs: string[] = ['-t', bgTargetId];
  for (const p of packPaths) { serverArgs.push('--pack', p); }
  if (pyocdYamlRef) { serverArgs.push('--config', pyocdYamlRef); }
  if (adapterSerial.trim()) { serverArgs.push('--probe', adapterSerial.trim()); }
  if (adapterSpeed.trim()) {
    const hz = String(Number(adapterSpeed) * 1000);
    serverArgs.push('--frequency', hz);
  }
  if (debugLevel >= 3)      { serverArgs.push('-v', '-v'); }   // DEBUG / DEBUG_IO
  else if (debugLevel >= 2) { serverArgs.push('-v'); }          // INFO
  // level <= 1: no flag — pyocd default is already WARNING (level 0 removed)
  serverArgs.push('--elf', bgExecutable);

  const PYOCD_READY_REGEX = '[Gg][Dd][Bb].*[Ss]erver.*[Pp]ort[: ]*[0-9]';

  const base: Record<string, unknown> = {
    type:                          'cortex-debug',
    servertype:                    'pyocd',
    overrideGDBServerStartedRegex: PYOCD_READY_REGEX,
    showDevDebugOutput:            'raw',
    internalConsoleOptions:        'neverOpen',
    cwd:                           cwd,
    executable:                    bgExecutable,
    env:                           { HT32_PYOCD_LOG: signalFile },
    ...bgSvdEntry,
    ...(serverpath ? { serverpath } : {}),
    ...(gdbPath ? { gdbPath } : {}),
    ...(serverArgs.length > 0 ? { serverArgs } : {}),
    liveWatch:                     { enabled: true, samplesPerSecond: 4 },
  };

  const preConnectCmds = ['set mem inaccessible-by-default off', 'set remotetimeout 300'];
  const gdbRmwCmds = buildGdbRmwCmds(dbgCtrlCmds ?? []);

  const debugConfig = {
    name:    configName,
    request: 'launch',
    ...base,
    runToEntryPoint:      'main',
    loadFiles:            [],
    preLaunchCommands:    preConnectCmds,
    postLaunchCommands:   ['set step-mode on', 'monitor reset halt', ...gdbRmwCmds, 'monitor arm semihosting enable'],
    overrideResetCommands: ['monitor reset halt'],
    preLaunchTask: debugBuildTask,
  };

  // Attach must not reset the target — override pyocd.yaml's connect_mode: under-reset
  const attachServerArgs = [...serverArgs.filter(a => a !== '--erase' && a !== 'chip' && a !== 'skip'), '-O', 'connect_mode=attach'];
  const attachBase = { ...base, ...(attachServerArgs.length > 0 ? { serverArgs: attachServerArgs } : { serverArgs: undefined }) };
  if (!attachServerArgs.length) delete (attachBase as Record<string,unknown>).serverArgs;

  const attachConfig = {
    name:    attachName,
    request: 'attach',
    ...attachBase,
    preAttachCommands:  preConnectCmds,
    postAttachCommands: ['set step-mode on', 'monitor halt', ...gdbRmwCmds, 'monitor arm semihosting enable'],
    overrideResetCommands: ['monitor reset halt', 'tbreak *main'],
  };

  return [debugConfig, attachConfig];
}

/**
 * Build cortex-debug launch + attach configs for servertype: 'openocd'.
 * preLaunchTask = "Build & Download" compound: Build → Download (Kill OpenOCD → program exit).
 * cortex-debug then starts a fresh OpenOCD; firmware is already in flash so no GDB load needed.
 * bgPreConfigCmds comes from buildHlmPreConfigCmds():
 *   - adapter serial/speed → openOCDLaunchCommands (after config files)
 *   - hlm_SRAM / hlm_loader / ht_flags / WORKAREASIZE → openOCDPreConfigLaunchCommands (before config files)
 */
function buildOpenocdServerConfigs(params: {
  configName:      string;
  attachName:      string;
  bgExecutable:    string;
  bgDeviceFinal:   string;
  bgSvdEntry:      object;
  bgConfigFiles:   string[];
  bgPreConfigCmds: string[];
  bgServerArgs:    object;
  openocdExe:      string;
  gdbPath:         string | undefined;
  debugBuildTask:  string;
  rtos?:           string;
  cwd:             string;
  dbgCtrlCmds?:    DbgCtrlWriteCmd[];
}): [object, object] {
  const { configName, attachName, bgExecutable, bgDeviceFinal, bgSvdEntry,
          bgConfigFiles, bgPreConfigCmds, bgServerArgs, openocdExe, gdbPath,
          debugBuildTask, rtos, cwd, dbgCtrlCmds } = params;

  const adapterCmds = bgPreConfigCmds.filter(c => c.startsWith('adapter '));
  const hlmCmds     = bgPreConfigCmds.filter(c => !c.startsWith('adapter '));
  const gdbRmwCmds = buildGdbRmwCmds(dbgCtrlCmds ?? []);

  const resetCmds = ['reset_config srst_only srst_push_pull srst_nogate'];

  const OCD_READY_SENTINEL = 'HT32_VSCode:OCD_READY';

  const base = {
    type:                          'cortex-debug',
    servertype:                    'openocd',
    overrideGDBServerStartedRegex: OCD_READY_SENTINEL,
    showDevDebugOutput:            'raw',
    internalConsoleOptions:        'neverOpen',
    cwd:                           cwd,
    executable:                    bgExecutable,
    device:                        bgDeviceFinal,
    ...bgSvdEntry,
    serverpath:                    openocdExe,
    configFiles:                   bgConfigFiles,
    ...bgServerArgs,
    ...(rtos ? { rtos } : {}),
    liveWatch:                     { enabled: true, samplesPerSecond: 4 },
    ...(gdbPath ? { gdbPath } : {}),
  };

  const debugConfig = {
    name:    configName,
    request: 'launch',
    ...base,
    runToEntryPoint:                'main',
    openOCDPreConfigLaunchCommands: hlmCmds,
    openOCDLaunchCommands: [
      ...adapterCmds,
      ...resetCmds,
      `set_expected_name ${bgDeviceFinal} SkipReadID`,
      `echo ${OCD_READY_SENTINEL}`,
    ],
    loadFiles:          [],
    preLaunchCommands:  ['set mem inaccessible-by-default off', 'set remotetimeout 300'],
    postLaunchCommands: ['set step-mode on', 'monitor reset halt', ...gdbRmwCmds, 'monitor arm semihosting enable'],
    preLaunchTask: debugBuildTask,
  };

  const attachConfig = {
    name:    attachName,
    request: 'attach',
    ...base,
    openOCDPreConfigLaunchCommands: hlmCmds,
    openOCDLaunchCommands: [
      ...adapterCmds,
      ...resetCmds,
      `set_expected_name ${bgDeviceFinal} SkipReadID`,
      `echo ${OCD_READY_SENTINEL}`,
    ],
    preAttachCommands:  ['set mem inaccessible-by-default off', 'set remotetimeout 300'],
    postAttachCommands: ['set step-mode on', 'monitor halt', ...gdbRmwCmds, 'monitor arm semihosting enable'],
    overrideResetCommands: ['monitor reset halt', 'tbreak *main'],
  };

  return [debugConfig, attachConfig];
}

function makeGccProblemMatcher() {
  return {
    owner: 'gcc',
    fileLocation: 'absolute',
    pattern: {
      regexp: '^(.*):(\\d+):(\\d+):\\s+(warning|error|note):\\s+(.*)$',
      file: 1, line: 2, column: 3, severity: 4, message: 5
    }
  };
}

function runAfterBuildSync(wsRoot: string): ConversionWarning[] {
  const bgParentDir = bgParent(wsRoot);
  const bgDirs = fs.existsSync(bgParentDir)
    ? fs.readdirSync(bgParentDir).filter(d => isBgDir(bgParentDir, d))
    : [];
  const batWarnings: ConversionWarning[] = [];
  try {
    const seen        = new Set<string>();
    const writtenBats = new Set<string>();
    const updatedNames: string[] = [];
    for (const bg of bgDirs) {
      const s = readProjectSettings(path.join(bgParentDir, bg));
      const cmd = s.postBuildCmd?.trim();
      if (!cmd) continue;
      for (const r of syncAfterBuildBats(cmd, wsRoot, extensionPath, s.targetName, s.deviceName, s.convertOrigin, path.join(bgParentDir, bg), writtenBats)) {
        if (seen.has(r.batPath.toLowerCase())) continue;
        seen.add(r.batPath.toLowerCase());
        if (r.message) logInfo(r.message);
        if (r.action === 'updated') {
          updatedNames.push(path.basename(r.batPath));
          batWarnings.push({
            message: vscode.l10n.t("'{0}' has been migrated for the VS Code project — please verify that the migrated behavior is correct.", path.basename(r.batPath)),
            file: r.batPath,
          });
        } else if (r.action === 'unknown') {
          batWarnings.push({
            message: vscode.l10n.t("'{0}' is not handled by the extension — please verify that it works correctly in the VS Code environment.", path.basename(r.batPath)),
            file: r.batPath,
          });
        }
      }
    }
    if (updatedNames.length) {
      vscode.window.showInformationMessage(
        vscode.l10n.t('afterbuild bat(s) updated: {0} (originals backed up as .bak)', updatedNames.join(', '))
      );
    }
  } catch (e: any) { logError(`afterbuildSync failed: ${e?.message ?? e}`); }
  return batWarnings;
}

async function generateTasksAndLaunchAndMakefile(
  root: string,
  opts?: { bgDirHint?: string; elfPathHint?: string; deviceNameHint?: string; mcuHint?: string; ramOriginHint?: string; ramLengthHint?: string; spimFlmHint?: string; regenMakefile?: boolean; skipUI?: boolean },
  isRetry = false
) {
  const cfg = vscode.workspace.getConfiguration('ht32');

  const vscodeDir = path.join(root, '.vscode');
  ensureDir(path.join(vscodeDir, 'keep'));

  // ${config:ht32.internal.extensionRoot} → VS Code 執行 task/launch 時動態展開為實際 extensionPath
  // 寫進 tasks.json / launch.json 的所有 extension 衍生路徑都用這個變數，升版後不需重新產生
  const EXT_ROOT = '${config:ht32.internal.extensionRoot}';

  // ht32-download task def 保留 ${config:...} token，解析在 DownloadPseudoterminal.open() 執行時進行，
  // 升版後 extensionPath 改變時仍能正確指向新版路徑，不需重新產生 tasks.json
  const flattenArgs = (args: Array<string | { value: string }>): string[] =>
    args.map(a => typeof a === 'string' ? a : a.value);

  // ----- tasks.json -----
  // 掃描所有 Project*/ 目錄（HT32_VSCode/ 直接下，或舊版 .vscode/ 下），各自產生 Build / Clean task
  const bgParentDir = bgParent(root);
  // bgRel: relative path from workspaceFolder to bgParentDir ('' for new layout, '.vscode' for old)
  const bgRel = path.relative(root, bgParentDir).replace(/\\/g, '/');
  /** Full cwd path for a Project dir in tasks.json */
  const bgCwdOf = (bg: string) => bgRel === ''
    ? `\${workspaceFolder}/${bg}`
    : `\${workspaceFolder}/${bgRel}/${bg}`;
  /** ELF path relative to workspaceFolder */
  const bgElfOf = (bg: string, name: string, ext: string) => bgRel === ''
    ? `${bg}/build/${name}${ext}`
    : `${bgRel}/${bg}/build/${name}${ext}`;
  // Read .ht32vs order for Build All sequence
  let ht32vsOrder: string[] | undefined;
  try {
    const _f = readActiveProjectFile(bgParentDir);
    if (_f) {
      const _p = path.isAbsolute(_f) ? _f : path.join(bgParentDir, _f);
      const _ws = parseHt32vsFile(_p);
      if (_ws && Array.isArray(_ws.projects)) ht32vsOrder = _ws.projects.filter((p: unknown): p is string => typeof p === 'string');
    }
  } catch {}
  let bgDirs: string[];
  if (ht32vsOrder && ht32vsOrder.length > 0) {
    // .ht32vs 有幾個就處理幾個，順序跟著 .ht32vs，不掃描整個目錄
    bgDirs = ht32vsOrder.filter(d =>
      isBgDir(bgParentDir, d) &&
      fs.existsSync(path.join(bgParentDir, d, 'Makefile')));
    // .ht32vs 存在但 Makefile filter 後為空（例如剛 delete 後）→ 降級為只要 isBgDir，
    // 確保 tasks.json 仍列出正確的 projects 而不是 fallback 到 [BG_BASE]
    if (bgDirs.length === 0) {
      bgDirs = ht32vsOrder.filter(d => isBgDir(bgParentDir, d));
    }
  } else {
    bgDirs = fs.existsSync(bgParentDir)
      ? fs.readdirSync(bgParentDir)
          .filter(d =>
            isBgDir(bgParentDir, d) &&
            fs.existsSync(path.join(bgParentDir, d, 'Makefile')))
      : [];
    bgDirs.sort((a, b) => (a === BG_BASE || a === BG_BASE_OLD) ? -1 : (b === BG_BASE || b === BG_BASE_OLD) ? 1 : a.localeCompare(b));
  }
  // 只有完全沒有 .ht32vs 且目錄掃描也空的情況下才 fallback（全新 workspace）
  if (bgDirs.length === 0) bgDirs = [BG_BASE];

  // ★ 統一工具鏈解析：make + gcc + pyocd；缺工具時顯示單一 warning
  const bgFullDirs = bgDirs.map(d => path.join(bgParentDir, d));
  const onToolchainInstalled = isRetry ? async () => {} : async () => {
    const bp      = bgParent(root);
    const bgNames = fs.existsSync(bp) ? fs.readdirSync(bp).filter(d => isBgDir(bp, d)) : [];
    if (bgNames.length) await initProjectsFromMeta(bgNames.map(d => path.join(bp, d)), root);
    // 工具鏈剛安裝完，必須完整 regen（不沿用 open-project 路徑的 regenMakefile: false）
    const { regenMakefile: _dropped, ...optsForRetry } = opts ?? {};
    await generateTasksAndLaunchAndMakefile(root, optsForRetry, true);
  };
  const { makePathFull, makeExe, gccPath, pyocdPath: pyocdServerPath } = await resolveToolchain(
    root, bgFullDirs, onToolchainInstalled, opts?.skipUI
  );

  // settings.json：需要 bgDirs 才能確定路徑，放在掃描完之後
  await writeMakefileToolsSettings(root, bgDirs, gccPath || undefined);

  // Migration: remove stale files from previous IntelliSense approaches
  try {
    const clangdPath = path.join(root, '.clangd');
    if (fs.existsSync(clangdPath)) { fs.unlinkSync(clangdPath); }
  } catch { /* non-critical */ }

  // Write a minimal c_cpp_properties.json that delegates to our CustomConfigurationProvider.
  // This prevents VS Code's C/C++ extension from auto-generating a Windows/MSVC default,
  // which would cause __attribute__ errors on GCC-specific code.
  // Must write to ALL workspace roots: root (HT32_VSCode/) and its parent (project/), because
  // source files under project/ are covered by project/.vscode/c_cpp_properties.json in cpptools.
  const cppPropsContent = JSON.stringify({
    configurations: [{ name: 'HT32', configurationProvider: 'holtek.ht32-vscode' }],
    version: 4,
  }, null, 4);
  for (const dir of [root, path.dirname(root)]) {
    try {
      const vscodeDirPath = path.join(dir, '.vscode');
      if (!fs.existsSync(vscodeDirPath)) { fs.mkdirSync(vscodeDirPath, { recursive: true }); }
      const cppPropsPath = path.join(vscodeDirPath, 'c_cpp_properties.json');
      const existing = fs.existsSync(cppPropsPath) ? fs.readFileSync(cppPropsPath, 'utf8') : '';
      if (existing !== cppPropsContent) { fs.writeFileSync(cppPropsPath, cppPropsContent, 'utf8'); }
    } catch { /* non-critical */ }
  }

  // 載入所有 project 設定到 provider，cpptools 會透過 API 取得每個檔案的正確設定
  const gccExe = gccPath
    ? path.join(path.dirname(gccPath), process.platform === 'win32' ? 'arm-none-eabi-gcc.exe' : 'arm-none-eabi-gcc')
    : 'arm-none-eabi-gcc';
  ht32CppToolsProvider.loadProjects(bgParentDir, bgDirs, fs.existsSync(gccExe) ? gccExe : (gccPath ?? 'arm-none-eabi-gcc'));
  // loadProjects 可能將 _activeBgAbsDir 重設為 _projects[0]（舊 active project 已不存在時），
  // 需同步更新 status bar 和 treeview，確保 UI 與 provider 一致。
  const activeBgDir = ht32CppToolsProvider.getActiveBgDir();
  if (activeBgDir) {
    activeProjectItem.text = `$(folder) ${path.basename(activeBgDir)}`;
    activeProjectItem.show();
    // tree.setActiveIntelliSense は activate() の setRoot → _initActiveBgFromWorkspace で同步される
  }
  ht32CppToolsProvider.notifyLoaded();

  // 把 make dir + gcc dir 都加進 PATH，確保 task 能找到工具
  const extPathFwd = extensionPath.replace(/\\/g, '/');
  const pathDirs: string[] = [];
  if (makePathFull && path.isAbsolute(makePathFull)) {
    const makePathFwd = makePathFull.replace(/\\/g, '/');
    // bundled make 在 extensionPath 下 → 用 EXT_ROOT 取代版本號路徑
    if (makePathFwd.startsWith(extPathFwd + '/')) {
      const relDir = makePathFwd.slice(extPathFwd.length + 1).split('/').slice(0, -1).join('/');
      pathDirs.push(`${EXT_ROOT}/${relDir}`);
    } else {
      pathDirs.push(path.dirname(makePathFwd));
    }
  }
  let gdbPath = 'arm-none-eabi-gdb';
  if (gccPath && path.isAbsolute(gccPath)) {
    const gccDir = path.dirname(gccPath);
    pathDirs.push(gccDir.replace(/\\/g, '/'));

    const gdbCand = process.platform === 'win32'
      ? path.join(gccDir, 'arm-none-eabi-gdb.exe')
      : path.join(gccDir, 'arm-none-eabi-gdb');
    if (fs.existsSync(gdbCand)) {
      gdbPath = gdbCand.replace(/\\/g, '/');
    } else {
      logWarn(`arm-none-eabi-gdb not found next to gcc in ${gccDir}`);
    }
  }

  const envPath = pathDirs.length > 0
    ? pathDirs.join(process.platform === 'win32' ? ';' : ':')
      + (process.platform === 'win32' ? ';${env:PATH}' : ':${env:PATH}')
    : undefined;
  const envForTasks = envPath ? { PATH: envPath } : undefined;

  // Actual resolved paths for ht32-build CustomExecution (no VS Code variable tokens)
  const extraPathDirs: string[] = [];
  if (makePathFull && path.isAbsolute(makePathFull)) {
    extraPathDirs.push(path.dirname(makePathFull).replace(/\\/g, '/'));
  }
  if (gccPath && path.isAbsolute(gccPath)) {
    extraPathDirs.push(path.dirname(gccPath).replace(/\\/g, '/'));
  }

  /** Project → ''，Project_iap → 'IAP'，build-gen → ''，build-gen-iap → 'IAP'，HT32F52352 → 'HT32F52352' */
  const bgSuffix      = bgDirSuffix;
  /** task label for Build（手動執行，terminal 留著讓 user 看結果） */
  const buildLabel      = (dir: string) => { const s = bgSuffix(dir); return s ? `Build ${s}` : 'Build (make)'; };
  /** task label for Clean */
  const cleanLabel      = (dir: string) => { const s = bgSuffix(dir); return s ? `Clean ${s}` : 'Clean'; };
  /** task label for Download */
  const downloadLabel   = (dir: string) => { const s = bgSuffix(dir); return s ? `Download ${s}` : 'Download'; };
  /** task label for Erase Flash */
  const eraseLabel      = (dir: string) => { const s = bgSuffix(dir); return s ? `Erase ${s}` : 'Erase Flash'; };
  /** task label for F5 preLaunchTask: Kill → Compile → Download → OpenOCD */
  const debugPreLaunchLabel = (dir: string) => { const s = bgSuffix(dir); return s ? `Build & Download ${s}` : 'Build & Download'; };
  /** task label for OpenOCD background server（Debug 和 Attach 共用） */
  const openocdKeepLabel = (dir: string) => { const s = bgSuffix(dir); return s ? `OpenOCD ${s}` : 'OpenOCD'; };
  /** task label for Attach preLaunchTask（不 build，不 reset） */
  const attachPreLaunchLabel = (dir: string) => { const s = bgSuffix(dir); return s ? `Attach ${s}` : 'Attach'; };

  const compileLabel   = (dir: string) => { const s = bgSuffix(dir); return s ? `Compile ${s}` : 'Compile'; };
  const postBuildLabel = (dir: string) => { const s = bgSuffix(dir); return s ? `Post-Build ${s}` : 'Post-Build'; };

  const buildBeforeDebug = cfg.get<boolean>('buildBeforeDebug', true);
  const taskList: any[] = [];
  for (const bg of bgDirs) {
    const bgSettings   = readProjectSettings(path.join(bgParentDir, bg));
    const postBuildCmd = bgSettings.postBuildCmd.trim();

    if (postBuildCmd) {
      // "Compile X" = make only（內部用，無 group）
      taskList.push({
        label:          compileLabel(bg),
        type:           'ht32-build',
        make:           makePathFull ?? 'make',
        cwd:            bgCwdOf(bg),
        args:           ['-j', '--output-sync=line', '--no-print-directory'],
        extraPath:      extraPathDirs,
        problemMatcher: [makeGccProblemMatcher()],
        presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false },
      });
      // "Post-Build X" = CustomExecution（彩色狀態訊息）
      taskList.push({
        label:          postBuildLabel(bg),
        type:           'ht32-postbuild',
        command:        postBuildCmd,
        cwd:            '${workspaceFolder}',
        extraPath:      extraPathDirs,
        problemMatcher: [],
        presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false }
      });
      // "Build X" = compound：先 Compile 再 Post-Build
      taskList.push({
        label:        buildLabel(bg),
        dependsOn:    [compileLabel(bg), postBuildLabel(bg)],
        dependsOrder: 'sequence',
        group:        { kind: 'build', isDefault: (bg === BG_BASE || bg === BG_BASE_OLD) }
      });
    } else {
      // 沒有 postBuildCmd："Build X" = make
      taskList.push({
        label:          buildLabel(bg),
        type:           'ht32-build',
        make:           makePathFull ?? 'make',
        cwd:            bgCwdOf(bg),
        args:           ['-j', '--output-sync=line', '--no-print-directory'],
        extraPath:      extraPathDirs,
        problemMatcher: [makeGccProblemMatcher()],
        group:          { kind: 'build', isDefault: (bg === BG_BASE || bg === BG_BASE_OLD) },
        presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false },
      });
    }
    taskList.push({
      label:          cleanLabel(bg),
      type:           'process',
      command:        makePathFull ?? 'make',
      args:           ['-C', bgCwdOf(bg), 'clean'],
      options:        { cwd: bgCwdOf(bg), ...(envForTasks ? { env: envForTasks } : {}) },
      problemMatcher: [],
      presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false }
    });
  }
  // 多個 build-gen 時加 Build All / Clean All（依序編譯，Build X 已內含 Post-Build）
  if (bgDirs.length > 1) {
    taskList.push({
      label:        'Build All',
      dependsOn:    bgDirs.map(buildLabel),
      dependsOrder: 'sequence',
      group:        { kind: 'build' }
    });
    taskList.push({
      label:          'Clean All',
      dependsOn:      bgDirs.map(cleanLabel),
      dependsOrder:   'sequence',
      problemMatcher: []
    });
  }

  // Kill OpenOCD：清掉前一個 session 殘留的 openocd.exe（例如卡死無法自動退出）
  // 放在 preLaunchTask dependsOn 序列中，保證在 Download 啟動前完成，無 race condition。
  // 不放在 postDebugTask，因為 postDebugTask 在 restart 時會與新啟動的 OpenOCD 產生競爭。
  taskList.push({
    label:          'Kill OpenOCD',
    type:           'shell',
    command:        'taskkill /F /IM openocd.exe /T 2>nul & exit 0',
    options:        { shell: { executable: 'cmd.exe', args: ['/d', '/c'] } },
    problemMatcher: [],
    presentation:   { reveal: 'never', panel: 'shared', close: true }
  });

  // tasks.json 寫出移到 per-bg loop 之後（Download task 需要 openocdExe 等 per-bg 資料）

  // ----- launch.json -----

  // 使用 extension 內建的 OpenOCD（ht32.openocdPath 設定值可覆蓋，machine-scoped）
  const bundledOpenOcdRoot = `${EXT_ROOT}/openocd`;  // 寫進 JSON 的路徑用 ${config:...}
  const bundledOpenOcdExe  = `${bundledOpenOcdRoot}/bin/openocd.exe`;
  const openocdPathSetting = cfg.get<string>('openocdPath', '').trim();
  const openocdExe = openocdPathSetting || bundledOpenOcdExe;

  // 每個 build-gen*/ 各產生一個 debug configuration，各讀自己的 project.settings.json
  const configurations: any[] = [];

  for (const bg of bgDirs) {
    // Per-project settings（各自獨立；fallback 到 workspace settings）
    const projSettings = readProjectSettings(path.join(bgParentDir, bg));

    if (projSettings.serverType !== 'pyocd') {
      if (openocdPathSetting) {
        logInfo(vscode.l10n.t('Using OpenOCD: {0}', openocdPathSetting));
      }
    }

    // Per-project interface cfg
    const interfaceCfgPath = selectIfaceCfgForProbe(projSettings.debugInterface, bundledOpenOcdRoot);

    // Per-project flash loaders（有設定時跳過 SPIM auto-detect）
    const enabledFlashLoaders = projSettings.flashLoaders
      .filter(l => l.enabled !== false && l.flm && l.start && l.end);
    if (enabledFlashLoaders.length > 0) {
    }

    const svdFileSetting = projSettings.svdFile.trim();
    const dfpPathSetting = projSettings.dfpPath.trim();

    // opts 只套用到剛轉換的那個 bgDir（bgDirHint 指定；無 hint 時 fallback 到 bgDirs[0]）
    const isActiveBg = opts?.bgDirHint ? bg === opts.bgDirHint : bg === bgDirs[0];

    // Per-project hints: opts 僅用於剛轉換的 project，因為是最新的資料來源
    let bgElfPath    = isActiveBg ? opts?.elfPathHint    : undefined;
    let bgDevice     = isActiveBg ? opts?.deviceNameHint : undefined;
    let bgMcu        = isActiveBg ? opts?.mcuHint        : undefined;
    let bgRamOrigin  = isActiveBg ? opts?.ramOriginHint  : undefined;
    let bgRamLength  = isActiveBg ? opts?.ramLengthHint  : undefined;
    const bgSpimFlmHint = isActiveBg ? opts?.spimFlmHint : undefined;

    // 讀各自的 project.settings.json
    const bgSettings = readProjectSettings(path.join(bgParentDir, bg));
    bgRamOrigin = bgRamOrigin || bgSettings.ramOrigin;
    bgRamLength = bgRamLength || bgSettings.ramLength;
    bgDevice    = bgDevice    || bgSettings.deviceName;
    bgMcu       = bgMcu       || bgSettings.mcu;
    const effectiveTargetName = bgSettings.outputName?.trim() || bgSettings.targetName;
    const bgMeta = readProjectMeta(path.join(bgParentDir, bg));
    if (!bgElfPath && effectiveTargetName) {
      const ext = bgMeta?.isLibrary ? '.a' : '.elf';
      bgElfPath = bgElfOf(bg, effectiveTargetName, ext);
    }

    // Final fallback（只對 active project 做，因為 uvprojx 掃描只能找到第一個）
    if (isActiveBg && (!bgDevice || !bgRamOrigin || !bgRamLength)) {
      try {
        const mdkDir = path.join(root, 'MDK_ARMv5');
        const scanDir = fs.existsSync(mdkDir) ? mdkDir : root;
        const uvprojx = fs.readdirSync(scanDir).find(f => f.endsWith('.uvprojx'));
        if (uvprojx) {
          const info = extractDeviceInfoFromUvprojx(path.join(scanDir, uvprojx), extensionPath);
          bgDevice    = bgDevice    || info.deviceName;
          bgRamOrigin = bgRamOrigin || info.ramOrigin;
          bgRamLength = bgRamLength || info.ramLength;
        }
      } catch (e: any) {
        logWarn(`Failed to extract device info from uvprojx for ${bg}: ${e?.message ?? e}`);
      }
    }

    if (!bgRamOrigin || !bgRamLength) {
      logWarn(`${bg}: RAM origin/length unknown, using generic defaults (0x20000000 / 0x4000) — build config may be incorrect. Run "Convert uVision Project" to fix.`);
    }
    if (!bgDevice) {
      logWarn(`${bg}: device name unknown, defaulting to Cortex-M0 — flash programming will not work. Run "Convert uVision Project" to fix.`);
    }
    bgRamOrigin = bgRamOrigin || '0x20000000';
    bgRamLength = bgRamLength || '0x4000';
    const bgDeviceFinal = bgDevice || 'Cortex-M0';

    // MCU cfg is required for flash address resolution; report error if missing
    if (bgDevice && !parseMcuCfg(bgDevice, extensionPath)) {
      const msg = vscode.l10n.t('MCU config not found for "{0}". Flash programming will not work correctly. Check the device name, or use "HT32: Update Device Packs (Online)" / "HT32: Install Device Pack from File" to add support for this MCU.', bgDevice);
      logError(msg);
      if (isActiveBg) { vscode.window.showErrorMessage(msg); }
    }

    // SVD per project
    const bgSvdFile = svdFileSetting ||
      (bgDevice ? findSvdFile(dfpPathSetting, bgDevice, extensionPath) : undefined);
    if (!bgSvdFile && bgDevice && isActiveBg) {
      logWarn(`SVD file not found for device: ${bgDevice}. Set ht32.dfpPath or ht32.svdFile.`);
    }

    // Check whether the linker has flash regions not covered by the primary loader or any enabled extra loaders.
    // Always runs (even when enabledFlashLoaders is non-empty) so that LD changes are detected.
    let bgInternalFlashEnd = 0;
    let bgRtos: string | undefined;
    {
      // Resolve the primary linker script path from meta.linkerScripts[0] (bgDir-relative).
      let bgLdFile: string | undefined;
      try {
        const bgMetaRaw = fs.readFileSync(path.join(bgParentDir, bg, 'project.meta.json'), 'utf8');
        const bgMeta = JSON.parse(bgMetaRaw);
        bgLdFile = (bgMeta.linkerScripts as string[] | undefined)?.[0] ?? bgMeta.ldFile ?? undefined;
        const bgAllPaths = Object.values(bgMeta.groups as Record<string, string[]> ?? {}).flat()
          .concat(Object.keys(bgMeta.fileOptions ?? {}));
        bgRtos = bgAllPaths.some((p: string) => /freertos/i.test(p)) ? 'FreeRTOS' : undefined;
      } catch (e: any) {
        logWarn(`${bg}: failed to read project.meta.json for linker script path: ${e?.message ?? e}; flash coverage check may be inaccurate`);
      }
      let bgLdPath: string;
      if (bgLdFile && bgLdFile.includes('/')) {
        bgLdPath = path.resolve(path.join(bgParentDir, bg), bgLdFile);
      } else {
        const name = bgLdFile ?? 'linker.ld';
        const gnuArmPath = path.join(bgParentDir, 'GNU_ARM');
        bgLdPath = fs.existsSync(path.join(gnuArmPath, name))
          ? path.join(gnuArmPath, name)
          : path.join(bgParentDir, bg, name);
      }
      const mcuCfg = bgDevice ? parseMcuCfg(bgDevice, extensionPath) : null;
      if (mcuCfg) { bgInternalFlashEnd = mcuCfg.flashEnd; }
      const uncoveredAddrs = mcuCfg
        ? ldUncoveredFlashAddrs(bgLdPath, mcuCfg.flashStart, mcuCfg.flashEnd, mcuCfg.optStart, mcuCfg.optEnd)
        : new Set<number>(); // mcuCfg null → device unknown, conversion should have already reported an error
      // Remove addresses already covered by configured extra loaders
      for (const loader of enabledFlashLoaders) {
        const ls = parseInt(loader.start);
        const le = parseInt(loader.end);
        for (const addr of uncoveredAddrs) {
          if (addr >= ls && addr <= le) { uncoveredAddrs.delete(addr); }
        }
      }
      if (uncoveredAddrs.size > 0) {
        // Only auto-detect (show QuickPick) if flashLoaders was never explicitly set in project.settings.json.
        // If the key exists (even as []), the user has intentionally configured the loader list — respect it.
        let flashLoadersExplicit = false;
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(bgParentDir, bg, 'project.settings.json'), 'utf8'));
          flashLoadersExplicit = 'flashLoaders' in raw;
        } catch {}
        if (flashLoadersExplicit) {
          logWarn(`Extra flash region detected in ${bg} but flashLoaders is explicitly configured (possibly empty) — skipping auto-detect.`);
        } else if (opts?.skipUI) {
          vscode.window.showWarningMessage(
            vscode.l10n.t('HT32: Extra flash region detected in "{0}" — run "Generate Build & Debug Config" to configure the flash loader.', bg)
          );
        } else {
          const bgSpimFlm = await selectSpimFlm(bgDevice, bgMcu, extensionPath, bgSpimFlmHint, uncoveredAddrs);
          if (!bgSpimFlm) {
            logWarn(`Extra flash region detected in ${bg} but no loader selected; those regions will not be programmed.`);
          } else {
            writeProjectSettings(path.join(bgParentDir, bg), { ...projSettings, flashLoaders: [{ flm: bgSpimFlm.flm, start: bgSpimFlm.start, end: bgSpimFlm.end }] });
            enabledFlashLoaders.push(bgSpimFlm);
          }
        }
      }
    }

    const bgPreConfigCmds = buildHlmPreConfigCmds(
      bgDevice, bgRamOrigin, bgRamLength, extensionPath, undefined, enabledFlashLoaders,
      projSettings.adapterSerial, projSettings.adapterSpeed,
      projSettings.eraseMode,
      EXT_ROOT,
      projSettings.ramAlgoStart,
      projSettings.ramAlgoSize,
      projSettings.verifyFlash !== false,
    );
    const bgPostConfigCmds = [
      ...(bgDevice ? [`set_expected_name ${bgDevice}`] : []),
    ];

    // Config 命名規則（固定英文，寫入 launch.json 作為技術識別碼，不隨 UI 語言變化）：
    //   pyocd:   "HT32 PyOCD Debug (suffix)"  / "HT32 PyOCD Attach (suffix)"
    //   openocd: "HT32 OpenOCD Debug (suffix)" / "HT32 OpenOCD Attach (suffix)"
    //   external: same as openocd (legacy)
    const suffix = bgSuffix(bg);
    const serverLabel = projSettings.serverType === 'pyocd' ? 'PyOCD' : 'OpenOCD';
    const configName  = suffix ? `HT32 ${serverLabel} Debug (${suffix})`  : `HT32 ${serverLabel} Debug`;
    const attachName  = suffix ? `HT32 ${serverLabel} Attach (${suffix})` : `HT32 ${serverLabel} Attach`;

    // Library projects (.a) cannot be launched/debugged — skip launch config entry
    if (bgMeta?.isLibrary) { continue; }

    const bgExecutable = bgElfPath
      ? '${workspaceFolder}/' + bgElfPath
      : `\${workspaceFolder}/${bgElfOf(bg, 'HT32', '.elf')}`;
    const bgConfigFiles = projSettings.serverType !== 'pyocd' ? [
      interfaceCfgPath,
      `${bundledOpenOcdRoot}/scripts/${selectTargetCfg(extensionPath, bgMcu, bgDevice)}`,  // selectTargetCfg 用實際 extensionPath 做 runtime 查詢；bundledOpenOcdRoot 已含 EXT_ROOT
    ] : [];
    const bgOcdDFlag = projSettings.openocdDebugLevel <= 1 ? '-d1'
      : projSettings.openocdDebugLevel === 3 ? '-d3'
      : projSettings.openocdDebugLevel >= 4  ? '-d4'
      : undefined; // level 2 = OpenOCD INFO default, no flag needed
    const bgServerArgs = bgOcdDFlag ? { serverArgs: [bgOcdDFlag] } : {};
    const bgSvdEntry  = bgSvdFile ? { svdFile: bgSvdFile } : {};

    // pyOCD params — hoisted so Download task can reuse without a second findPacksForDevice call
    const bgTargetId      = bgDeviceFinal.toLowerCase();
    const packPaths       = projSettings.serverType === 'pyocd'
      ? findPacksForDevice(bgDevice, extensionPath) : [];
    // tasks.json --pack args 用 EXT_ROOT 取代版本號路徑；pyocd_user.py 仍需實際路徑
    const packPathsForTask = packPaths.map(p =>
      p.replace(/\\/g, '/').startsWith(extPathFwd + '/')
        ? p.replace(/\\/g, '/').replace(extPathFwd, EXT_ROOT)
        : p.replace(/\\/g, '/'));
    // pyocd.yaml + pyocd_user.py are always generated; yaml is always referenced via --config
    const pyocdYamlRef = projSettings.serverType === 'pyocd'
      ? (bgRel === '' ? `\${workspaceFolder}/${bg}/pyocd.yaml` : `\${workspaceFolder}/${bgRel}/${bg}/pyocd.yaml`)
      : undefined;

    const dbgCtrlCmds: DbgCtrlWriteCmd[] | undefined = projSettings.dbgCtrlEnable
      ? (() => {
          const def = lookupDbgCtrl(getDbgCtrlMap(extensionPath, vscode.env.language), bgDeviceFinal);
          if (!def) { return []; }
          const enabled = new Set(
            Object.entries(projSettings.dbgCtrlBits ?? {})
              .filter(([, v]) => v)
              .map(([k]) => k)
          );
          return buildDbgCtrlCmds(def, enabled);
        })()
      : undefined;
    const gdbRmwCmds = buildGdbRmwCmds(dbgCtrlCmds ?? []);

    if (projSettings.serverType === 'pyocd') {
      // pyOCD branch — cortex-debug manages pyocd-gdbserver lifecycle
      const { size: waSz } = resolveRamWorkArea(bgDevice, extensionPath);
      const workAreaSz  = waSz ?? 0x20000;
      const signalFile  = generatePyocdFiles(path.join(bgParentDir, bg), packPaths, enabledFlashLoaders, workAreaSz, bgInternalFlashEnd, projSettings.smartFlash, projSettings.eraseMode, projSettings.ramAlgoStart, projSettings.ramAlgoSize);
      const [debugCfg, attachCfg] = buildPyocdServerConfigs({
        configName,
        attachName,
        bgExecutable,
        bgTargetId,
        bgSvdEntry,
        packPaths,
        pyocdYamlRef,
        adapterSerial:  projSettings.adapterSerial,
        adapterSpeed:   projSettings.adapterSpeed,
        debugLevel:     projSettings.openocdDebugLevel,
        gdbPath,
        serverpath:     pyocdServerPath,
        debugBuildTask: debugPreLaunchLabel(bg),
        cwd:            bgCwdOf(bg),
        signalFile,
        dbgCtrlCmds,
      });
      configurations.push(debugCfg, attachCfg);
    } else if (projSettings.serverType === 'openocd') {
      const [debugCfg, attachCfg] = buildOpenocdServerConfigs({
        configName,
        attachName,
        bgExecutable,
        bgDeviceFinal,
        bgSvdEntry,
        bgConfigFiles,
        bgPreConfigCmds,
        bgServerArgs,
        openocdExe,
        gdbPath,
        debugBuildTask: debugPreLaunchLabel(bg),
        rtos:           bgRtos,
        cwd:            bgCwdOf(bg),
        dbgCtrlCmds,
      });
      configurations.push(debugCfg, attachCfg);
    } else if (projSettings.serverType === 'external') {
      // servertype: 'external' — extension manages OpenOCD lifecycle via tasks.
      // Flash & Debug
      // preLaunchTask = Build & Download (debug)：build → kill old OpenOCD → Download (debug)
      // Download (debug) task programs flash then keeps OpenOCD running on port 3333.
      // cortex-debug uses servertype: 'external' to attach to the already-running OpenOCD,
      // saving the ~2-3s OpenOCD restart overhead.
      configurations.push({
        name: configName,
        type: 'cortex-debug',
        request: 'launch',
        servertype: 'external',
        gdbTarget: 'localhost:3333',
        showDevDebugOutput: 'raw',
        internalConsoleOptions: 'neverOpen',
        cwd: bgCwdOf(bg),
        executable: bgExecutable,
        device: bgDeviceFinal,
        runToEntryPoint: 'main',
        ...bgSvdEntry,
        gdbPath,
        loadFiles: [],
        preLaunchCommands: [
          'set mem inaccessible-by-default off',
          'set remotetimeout 300'
        ],
        postLaunchCommands: [
          'set step-mode on',
          'monitor reset halt',
          ...gdbRmwCmds,
          'monitor arm semihosting enable',
        ],
        preLaunchTask:  debugPreLaunchLabel(bg),
      });

      // Debug (Attach) — starts OpenOCD without flashing, connects to running target without reset.
      configurations.push({
        name: attachName,
        type: 'cortex-debug',
        request: 'attach',
        servertype: 'external',
        gdbTarget: 'localhost:3333',
        showDevDebugOutput: 'raw',
        internalConsoleOptions: 'neverOpen',
        cwd: bgCwdOf(bg),
        executable: bgExecutable,
        device: bgDeviceFinal,
        ...bgSvdEntry,
        gdbPath,
        preAttachCommands: [
          'set mem inaccessible-by-default off',
          'set remotetimeout 300'
        ],
        postAttachCommands: [
          'set step-mode on',
          'monitor halt',
          ...gdbRmwCmds,
          'monitor arm semihosting enable',
        ],
        overrideResetCommands: [
          'monitor reset halt',
          'tbreak *main',
          'continue',
        ],
        overrideRestartCommands: [
          'monitor reset halt',
          'tbreak *main',
          'continue',
        ],
        preLaunchTask:  attachPreLaunchLabel(bg),
      });
    } else {
      // Fallback — treat any unrecognised serverType as openocd (should not reach here after migration)
      const [debugCfg, attachCfg] = buildOpenocdServerConfigs({
        configName,
        attachName,
        bgExecutable,
        bgDeviceFinal,
        bgSvdEntry,
        bgConfigFiles,
        bgPreConfigCmds,
        bgServerArgs,
        openocdExe,
        gdbPath,
        debugBuildTask: debugPreLaunchLabel(bg),
        rtos:           bgRtos,
        cwd:            bgCwdOf(bg),
        dbgCtrlCmds,
      });
      configurations.push(debugCfg, attachCfg);
    }

    // ----- Download task for this bg -----
    const bgTargetCfgPath = projSettings.serverType !== 'pyocd'
      ? `${bundledOpenOcdRoot}/scripts/${selectTargetCfg(extensionPath, bgMcu, bgDevice)}`  // bundledOpenOcdRoot 已含 EXT_ROOT
      : '';
    const bgElfForDl = bgElfPath || bgElfOf(bg, 'HT32', '.elf');

    if (projSettings.serverType === 'pyocd') {
      // pyOCD Download: `pyocd flash` subcommand — no OpenOCD dependency
      const pyocdExeForDl = pyocdServerPath || 'pyocd';
      const dlArgs: string[] = ['flash', '-t', bgTargetId];
      for (const p of packPathsForTask) { dlArgs.push('--pack', p); }
      if (pyocdYamlRef) { dlArgs.push('--config', pyocdYamlRef); }
      if (projSettings.adapterSerial.trim()) { dlArgs.push('--probe', projSettings.adapterSerial.trim()); }
      if (projSettings.adapterSpeed.trim()) {
        dlArgs.push('--frequency', String(Number(projSettings.adapterSpeed) * 1000));
      }
      if (projSettings.eraseMode === 'erase_chip')    { dlArgs.push('--erase=chip'); }
      if (projSettings.resetAfterDownload === false)  { dlArgs.push('--no-reset'); }
      if (projSettings.openocdDebugLevel >= 3)        { dlArgs.push('-v', '-v'); }   // DEBUG / DEBUG_IO
      else if (projSettings.openocdDebugLevel >= 2) { dlArgs.push('-v'); }          // INFO
      // level <= 1: no flag — pyocd default is already WARNING (level 0 removed)
      dlArgs.push(bgElfForDl);
      taskList.push({
        label:          downloadLabel(bg),
        type:           'ht32-download',
        exe:            pyocdExeForDl,
        args:           dlArgs,
        cwd:            '${workspaceFolder}',
        passthrough:    true,
        problemMatcher: [],
        presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false }
      });
      // F5 preLaunchTask：Build → Download (pyocd flash exits cleanly, no Kill OpenOCD needed)
      taskList.push({
        label:        debugPreLaunchLabel(bg),
        dependsOn:    buildBeforeDebug
          ? [buildLabel(bg), downloadLabel(bg)]
          : [downloadLabel(bg)],
        dependsOrder: 'sequence',
      });
      // Erase Only (pyocd)
      const eraseArgs: string[] = ['erase', '-t', bgTargetId];
      for (const p of packPathsForTask) { eraseArgs.push('--pack', p); }
      if (pyocdYamlRef) { eraseArgs.push('--config', pyocdYamlRef); }
      if (projSettings.adapterSerial.trim()) { eraseArgs.push('--probe', projSettings.adapterSerial.trim()); }
      if (projSettings.adapterSpeed.trim()) {
        eraseArgs.push('--frequency', String(Number(projSettings.adapterSpeed) * 1000));
      }
      eraseArgs.push('--chip');
      if (projSettings.openocdDebugLevel >= 3)      { eraseArgs.push('-v', '-v'); }
      else if (projSettings.openocdDebugLevel >= 2) { eraseArgs.push('-v'); }
      taskList.push({
        label:          eraseLabel(bg),
        type:           'ht32-download',
        exe:            pyocdExeForDl,
        args:           eraseArgs,
        cwd:            '${workspaceFolder}',
        passthrough:    true,
        problemMatcher: [],
        presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false }
      });
    } else {
      // OpenOCD Download：Kill OpenOCD 確保燒錄前 probe 無人佔用
      // SkipReadID 讓 auto_obe 跳過 MCU cfg DID 驗證（HT32F493x5 無 package-generic cfg 檔）
      // erase_chip：program 內部寫死 flash write_image erase（sector erase），
      //   與 ht_flags erase_chip 的 chip erase 雙重操作導致 algorithm execution error。
      //   改用 init → reset halt → ht_flash erase_chip → ht_flash write_image，分離 erase 與 write。
      // erase_sector：program 內建 sector erase，維持原行為。
      const isChipErase = projSettings.eraseMode === 'erase_chip';
      const dlPostCmds = [
        `set_expected_name ${bgDeviceFinal} SkipReadID`,
        'init',
        'reset halt',
        ...(isChipErase ? ['ht_flash erase_chip'] : []),
        `ht_flash write_image${isChipErase ? '' : ' erase'} {${bgElfForDl}}`,
        projSettings.resetAfterDownload !== false ? 'reset run' : 'reset halt',
        'exit',
      ];
      const dlArgs = buildOpenOcdArgs(
        [interfaceCfgPath, bgTargetCfgPath],
        bgPreConfigCmds,
        dlPostCmds,
        undefined,
        projSettings.openocdDebugLevel,
      );
      taskList.push({
        label:          downloadLabel(bg),
        type:           'ht32-download',
        exe:            openocdExe,
        args:           flattenArgs(dlArgs),
        cwd:            '${workspaceFolder}',
        dependsOn:      ['Kill OpenOCD'],
        dependsOrder:   'sequence',
        problemMatcher: [],
        presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false }
      });
      if (projSettings.serverType !== 'external') {
        // F5 preLaunchTask：Build → Download (Download already dependsOn Kill OpenOCD)
        taskList.push({
          label:        debugPreLaunchLabel(bg),
          dependsOn:    buildBeforeDebug
            ? [buildLabel(bg), downloadLabel(bg)]
            : [downloadLabel(bg)],
          dependsOrder: 'sequence',
        });
      }
      // Erase Only (OpenOCD)
      const erasePostCmds = [
        `set_expected_name ${bgDeviceFinal} SkipReadID`,
        'init',
        'halt',
        'ht_flash erase_chip',
        'echo {Erase Flash: Done.}',
        'shutdown',
      ];
      const eraseOcdArgs = buildOpenOcdArgs(
        [interfaceCfgPath, bgTargetCfgPath],
        bgPreConfigCmds,
        erasePostCmds,
        undefined,
        projSettings.openocdDebugLevel,
      );
      taskList.push({
        label:          eraseLabel(bg),
        type:           'ht32-download',
        exe:            openocdExe,
        args:           flattenArgs(eraseOcdArgs),
        cwd:            '${workspaceFolder}',
        dependsOn:      ['Kill OpenOCD'],
        dependsOrder:   'sequence',
        problemMatcher: [],
        presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false }
      });
    }

    if (projSettings.serverType === 'external') {
      // F5 preLaunchTask：Build → Download (Kill+program exit) → OpenOCD-keep (fresh start)
      taskList.push({
        label:        debugPreLaunchLabel(bg),
        dependsOn:    buildBeforeDebug
          ? [buildLabel(bg), downloadLabel(bg), openocdKeepLabel(bg)]
          : [downloadLabel(bg), openocdKeepLabel(bg)],
        dependsOrder: 'sequence',
      });

      // OpenOCD background server：啟動 OpenOCD 不燒錄，等 GDB 連接。
      // Debug 和 Attach 共用同一個 task name，VS Code 若已在跑則直接 reuse。
      // Override connect_assert_srst so eLink does not SRST-reset the target on connect;
      // without this, Reset Device fails in attach mode because eLink enters a different state.
      const attachPostCmds = [
        'reset_config srst_only srst_push_pull srst_nogate',
        `set_expected_name ${bgDeviceFinal} SkipReadID`,
        `echo HT32_VSCode:READY`,
        `echo {GDB connecting...}`,
      ];
      const openocdKeepArgs = buildOpenOcdArgs(
        [interfaceCfgPath, bgTargetCfgPath],
        bgPreConfigCmds,
        attachPostCmds,
        () => false,
        projSettings.openocdDebugLevel,
      );
      taskList.push({
        label:          openocdKeepLabel(bg),
        type:           'shell',
        command:        { value: openocdExe, quoting: 'strong' },
        args:           openocdKeepArgs,
        options:        { cwd: '${workspaceFolder}', ...(envForTasks ? { env: envForTasks } : {}) },
        isBackground:   true,
        problemMatcher: {
          pattern: { regexp: '__will_not_match__', file: 1, location: 2, message: 3 },
          background: {
            activeOnStart: true,
            beginsPattern: 'Open On-Chip Debugger',
            endsPattern:   'HT32_VSCode:READY',
          }
        },
        presentation:   { reveal: 'always', panel: 'dedicated', clear: true, showReuseMessage: false, focus: true }
      });

      // Attach preLaunchTask：Kill → OpenOCD（不 build，不 reset）
      taskList.push({
        label:        attachPreLaunchLabel(bg),
        dependsOn:    ['Kill OpenOCD', openocdKeepLabel(bg)],
        dependsOrder: 'sequence',
      });
    }
    // yield to event loop so output channel flushes after each project (avoids all logs appearing at once)
    await new Promise<void>(r => setImmediate(r));
  }

  // ── Defensive multi-instance merge ──────────────────────────────────────────
  // Preserve tasks/configs for bg dirs that are on disk but not in our bgDirs scan.
  // Handles the case where multiple VS Code instances convert sibling uvprojx files
  // in the same workspace folder: each instance only knows its own bgDirs, so without
  // this merge it would erase the sibling's tasks on every regenerate.
  {
    const existingTasksPath  = path.join(vscodeDir, 'tasks.json');
    const existingLaunchPath = path.join(vscodeDir, 'launch.json');
    if (fs.existsSync(existingTasksPath)) {
      try {
        const existingData: any       = JSON.parse(fs.readFileSync(existingTasksPath, 'utf8'));
        const existingTaskList: any[] = existingData?.tasks ?? [];

        // Identify foreign bg dirs via options.cwd: last path segment must be a valid
        // bgDir on disk that is absent from our current bgDirs scan.
        const foreignBgDirs = new Set<string>();
        for (const task of existingTaskList) {
          const cwd: string | undefined = task?.options?.cwd;
          if (!cwd) continue;
          const lastSeg = cwd.trimEnd().split('/').at(-1) ?? '';
          if (!bgDirs.includes(lastSeg) && isBgDir(bgParentDir, lastSeg)) {
            foreignBgDirs.add(lastSeg);
          }
        }

        if (foreignBgDirs.size > 0) {
          // Build the complete expected label set for all foreign bg dirs.
          // Using full labels (not suffix) avoids false matches when two different dirs
          // share the same bgDirSuffix (e.g. Project_iap vs build-gen-iap → both 'IAP').
          const foreignLabels = new Set<string>();
          for (const dir of foreignBgDirs) {
            foreignLabels.add(buildLabel(dir));
            foreignLabels.add(cleanLabel(dir));
            foreignLabels.add(downloadLabel(dir));
            foreignLabels.add(eraseLabel(dir));
            foreignLabels.add(debugPreLaunchLabel(dir));
            foreignLabels.add(openocdKeepLabel(dir));
            foreignLabels.add(attachPreLaunchLabel(dir));
            foreignLabels.add(compileLabel(dir));
            foreignLabels.add(postBuildLabel(dir));
          }
          const sharedLabels = new Set(['Kill OpenOCD', 'Build All', 'Clean All']);

          for (const task of existingTaskList) {
            const label = task?.label;
            if (!label || typeof label !== 'string' || sharedLabels.has(label)) continue;
            // Match by cwd first (unambiguous: last segment is the dir name).
            const cwd: string | undefined = task?.options?.cwd;
            if (cwd) {
              const lastSeg = cwd.trimEnd().split('/').at(-1) ?? '';
              if (foreignBgDirs.has(lastSeg)) taskList.push(task);
              // cwd present but not foreign → local task, skip regardless of label
              continue;
            }
            // No cwd: match by full label (Download / OpenOCD / Attach / etc.)
            if (foreignLabels.has(label)) taskList.push(task);
          }

          // Preserve launch configs for foreign bg dirs identified by name suffix "(SUFFIX)"
          const foreignSuffixes = new Set([...foreignBgDirs].map(d => bgDirSuffix(d)));
          if (fs.existsSync(existingLaunchPath)) {
            try {
              const existingLaunch: any    = JSON.parse(fs.readFileSync(existingLaunchPath, 'utf8'));
              const existingConfigs: any[] = existingLaunch?.configurations ?? [];
              for (const cfg of existingConfigs) {
                const name: string | undefined = cfg?.name;
                if (!name) continue;
                const m = name.match(/\(([^)]+)\)$/);
                if (m && foreignSuffixes.has(m[1])) configurations.push(cfg);
              }
            } catch { /* non-critical */ }
          }
        }
      } catch { /* non-critical */ }
    }
  }
  // ── end defensive merge ──────────────────────────────────────────────────────

  writeJsonPretty(path.join(vscodeDir, 'tasks.json'), { version: '2.0.0', tasks: taskList });
  writeJsonPretty(path.join(vscodeDir, 'launch.json'), { version: '0.2.0', configurations });

  // Makefile flags 重新產生（只處理本次已知有 Makefile 的 bgDirs，避免掃到同目錄下其他專案）
  // regenMakefile 預設 true；open project 路徑（initProjectsFromMeta 已做完）傳 false 跳過
  if (opts?.regenMakefile !== false) {
    await regenAllMakefileFlags(root, bgDirs.map(d => ({ name: d, dir: path.join(bgParentDir, d) })));
  }
}


/** Regenerate Makefile CFLAGS/LDFLAGS for all build-gen dirs under root.
 *  Called on webview Save and auto-save, independently of tasks/launch.json. */
async function regenAllMakefileFlags(root: string, limitToBgs?: Array<{name: string, dir: string}>): Promise<void> {
  const bgParentDir = bgParent(root);
  let bgEntries: Array<{name: string, dir: string}>;
  if (limitToBgs) {
    bgEntries = limitToBgs;
  } else {
    if (!fs.existsSync(bgParentDir)) return;
    const activeBg = vscode.workspace.getConfiguration('ht32').get<string>('activeBuildGen') || '';
    bgEntries = fs.readdirSync(bgParentDir)
      .filter(d => isBgDir(bgParentDir, d) && (!activeBg || d === activeBg))
      .sort((a, b) => (a === BG_BASE || a === BG_BASE_OLD) ? -1 : (b === BG_BASE || b === BG_BASE_OLD) ? 1 : a.localeCompare(b))
      .map(d => ({ name: d, dir: path.join(bgParentDir, d) }));
  }

  const gccPathForCCDb = await locateArmGcc();

  for (const { name: bg, dir: bgDir } of bgEntries) {
    const bgProjSettings = readProjectSettings(bgDir);
    if (!bgProjSettings.mcu) continue;
    try {
      const meta = readProjectMeta(bgDir);
      if (meta) {
        // per-file rules (--redefine-sym, -mpure-code) + CFLAGS/LDFLAGS + CCDb in one pass
        await refreshDerivedFiles(bgDir, meta, { skipElfInvalidation: true, gccPath: gccPathForCCDb ?? undefined, onWarn: (msg: string) => vscode.window.showWarningMessage(msg) });
        continue;
      }
      // fallback: no project.meta.json (very old projects), patch CFLAGS/LDFLAGS only
      const buildMeta = {
        targetName: bgProjSettings.targetName ?? bg,
        mcu:        bgProjSettings.mcu,
        fpu:        bgProjSettings.fpu !== 'none' ? bgProjSettings.fpu : undefined,
        floatAbi:   bgProjSettings.floatAbi as 'soft' | 'softfp' | 'hard' | undefined,
        ramOrigin:  bgProjSettings.ramOrigin,
        ramLength:  bgProjSettings.ramLength,
        deviceName: bgProjSettings.deviceName,
      };
      const explicitFloatAbi = bgProjSettings.floatAbi || undefined;
      const explicitFpu      = (bgProjSettings.fpu && bgProjSettings.fpu !== 'none') ? bgProjSettings.fpu : undefined;
      regenerateMakefileFlags(bgDir, buildMeta, {
        optimizationLevel: bgProjSettings.optimizationLevel || undefined,
        debugInfo:         bgProjSettings.debugInfo         || undefined,
        useNano:           bgProjSettings.useNano,
        useNosys:          bgProjSettings.useNosys,
        floatAbi:          explicitFloatAbi as 'soft' | 'softfp' | 'hard' | undefined,
        fpu:               explicitFpu,
        extraCFlags:       bgProjSettings.extraCFlags        || undefined,
        extraLDFlags:      bgProjSettings.extraLDFlags       || undefined,
        extraLibs:            (bgProjSettings.extraLibs          ?? []).filter(Boolean),
        extraLibNames:        (bgProjSettings.extraLibNames       ?? []).filter(Boolean),
        extraLibPaths:        (bgProjSettings.extraLibPaths       ?? []).filter(Boolean),
        includePaths:    (bgProjSettings.includePaths   ?? []).filter(Boolean),
        useLto:                bgProjSettings.useLto               ?? false,
        printfFloat:           bgProjSettings.printfFloat          ?? false,
        scanfFloat:            bgProjSettings.scanfFloat           ?? false,
        gcSections:            bgProjSettings.gcSections,
        cDefs:           bgProjSettings.cDefs,
        aDefs:           bgProjSettings.aDefs,
        outputName:      bgProjSettings.outputName?.trim() || undefined,
        cc:              gccPathForCCDb || undefined,
      });
      await writeCCDbFromLists(bgDir, {
        armCore:      bgProjSettings.mcu,
        fpu:          explicitFpu,
        floatAbi:     explicitFloatAbi as any || undefined,
        optimization: bgProjSettings.optimizationLevel || undefined,
        debugInfo:    bgProjSettings.debugInfo || undefined,
        gccFullPath:  gccPathForCCDb ?? undefined,
        gcSections:   bgProjSettings.gcSections,
      });
    } catch (e: any) {
      logWarn(`regenAllMakefileFlags: ${bg}: ${e?.message ?? e}`);
    }
  }

  // Re-merge all per-bgDir compile_commands.json into .vscode/compile_commands.json
  const gccPath = await locateArmGcc();
  writeMakefileToolsSettings(root, bgEntries.map(e => e.name), gccPath ?? undefined);
}



/** ====== Tree View ====== */
interface ProjectEntry {
  buildGenDir: string;   // 絕對路徑，例如 D:/xxx/OIF_ELSFP/Project_iap
  dirName: string;       // 目錄名，例如 'Project' / 'Project_iap'
  displayName: string;   // 顯示名稱（來自 meta.projectName）
  mcu?: string;          // MCU 型號（來自 project.settings.json）
  isLibrary?: boolean;   // true = 靜態函式庫輸出 (.a)
  meta?: Meta;
  files: string[];       // 後備用（沒有 meta 時）
}

/* ─────────────────────────────────────────────
 * TreeView edit helpers
 * ───────────────────────────────────────────── */

// refreshDerivedFiles and readProjectMeta are exported from ./tools/uv2make.

function _vsOpts() {
  return {
    onWarn: (msg: string) => vscode.window.showWarningMessage(msg),
    gccPath: vscode.workspace.getConfiguration('ht32').get<string>('gccPath') || undefined,
  };
}

/**
 * Persist meta changes to disk and refresh all derived build files.
 * Use this when meta content has actually changed (TreeView edits, convert, create project).
 * For read-only paths (open project, regenAllMakefileFlags), use refreshDerivedFiles directly.
 */
function persistMeta(buildGenDir: string, meta: Meta, opts?: { skipElfInvalidation?: boolean }): void {
  if (extensionVersion) { meta.metaVersion = extensionVersion; }
  fs.writeFileSync(path.join(buildGenDir, 'project.meta.json'), JSON.stringify(meta, null, 2));
  refreshDerivedFiles(buildGenDir, meta, { ...opts, ..._vsOpts() });
}

const GROUP_FOLDER_MARKER = '::__folder__::';

/** Parse group item id — handles both leaf/mixed ("::" separator) and folder (GROUP_FOLDER_MARKER). */
function parseGroupItemId(id: string): { buildGenDir: string; groupName: string; isFolder: boolean } | null {
  const folderIdx = id.indexOf(GROUP_FOLDER_MARKER);
  if (folderIdx >= 0) {
    return { buildGenDir: id.slice(0, folderIdx), groupName: id.slice(folderIdx + GROUP_FOLDER_MARKER.length), isFolder: true };
  }
  const sep = id.indexOf('::');
  if (sep < 0) return null;
  // 3-segment ids (buildGenDir::groupName::filePath) are file items — guard against corrupt groupName
  if (id.indexOf('::', sep + 2) >= 0) return null;
  return { buildGenDir: id.slice(0, sep), groupName: id.slice(sep + 2), isFolder: false };
}

/** Parse file item id: "{buildGenDir}::{groupName}::{filePath}" */
function parseFileItemId(id: string): { buildGenDir: string; groupName: string; filePath: string } | null {
  const sep1 = id.indexOf('::');
  if (sep1 < 0) return null;
  const sep2 = id.indexOf('::', sep1 + 2);
  if (sep2 < 0) return null;
  return {
    buildGenDir: id.slice(0, sep1),
    groupName:   id.slice(sep1 + 2, sep2),
    filePath:    id.slice(sep2 + 2),
  };
}

/** Remove one file from meta.groups and, if it is a .ld, from meta.linkerScripts[]. */
function removeFileFromMeta(buildGenDir: string, groupName: string, filePath: string, meta: Meta): void {
  if (!meta?.groups?.[groupName]) return;
  meta.groups[groupName] = meta.groups[groupName].filter((f: string) => f !== filePath);
  if (filePath.toLowerCase().endsWith('.ld') && meta.linkerScripts) {
    const ldRel = path.relative(buildGenDir, path.resolve(bgDirToProjectRoot(buildGenDir), filePath)).replace(/\\/g, '/');
    meta.linkerScripts = meta.linkerScripts.filter((s: string) => s !== ldRel);
    notifySettingsLinkerScriptsChanged(path.basename(buildGenDir), meta.linkerScripts);
  }
}

/** Validate project.meta.json and project.settings.json for a bgDir.
 *  Returns an error string if either file is missing or contains invalid JSON, null if OK. */
function validateProjectFiles(bgDir: string): string | null {
  for (const fname of ['project.meta.json', 'project.settings.json']) {
    const fpath = path.join(bgDir, fname);
    if (!fs.existsSync(fpath)) return `${fname} missing`;
    try { JSON.parse(fs.readFileSync(fpath, 'utf8')); }
    catch { return `${fname} contains invalid JSON`; }
  }
  return null;
}

/** Refresh tree + regenerate tasks/launch config without touching Makefile or showing UI prompts. */
async function refreshTasksConfig(tree: ProjectTreeProvider, root: string, context: string): Promise<void> {
  tree.refresh();
  try {
    await generateTasksAndLaunchAndMakefile(root, { regenMakefile: false, skipUI: true });
  } catch (e: any) {
    vscode.window.showErrorMessage(vscode.l10n.t('HT32: Failed to update build config after {0} — {1}', context, e?.message ?? e));
  }
}

function registerTreeEditCommands(
  ctx: vscode.ExtensionContext,
  tree: ProjectTreeProvider,
  treeView: vscode.TreeView<vscode.TreeItem>
): void {
  const root = () => currentWsRoot();

  // Reveal project source root in OS file manager
  ctx.subscriptions.push(vscode.commands.registerCommand('ht32.treeRevealProjectFolder', async (item: vscode.TreeItem) => {
    const buildGenDir = item.id;
    if (!buildGenDir) return;
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(buildGenDir));
  }));

  // Add Group (right-click on project node)
  ctx.subscriptions.push(vscode.commands.registerCommand('ht32.treeAddGroup', async (item: vscode.TreeItem) => {
    // Called from project node: item.id == buildGenDir
    // Called from group/groupMixed/groupFolder node: parse to get buildGenDir + parent path
    let buildGenDir: string;
    let parentPath: string;
    const parsed = parseGroupItemId(item.id || '');
    if (parsed) {
      buildGenDir = parsed.buildGenDir;
      parentPath  = parsed.groupName;
    } else {
      buildGenDir = item.id || '';
      parentPath  = '';
    }
    if (!buildGenDir) return;

    const prompt      = parentPath ? vscode.l10n.t('New sub-group name under "{0}"', parentPath) : vscode.l10n.t('New group name');
    const placeHolder = parentPath ? vscode.l10n.t('e.g. NewGroup') : vscode.l10n.t('e.g. User');
    const input = await showInputDialog({
      title: parentPath ? vscode.l10n.t('Add Sub-Group') : vscode.l10n.t('Add Group'),
      prompt,
      value: '',
      placeHolder,
    });
    if (!input?.trim()) return;
    if (input.includes('/')) {
      vscode.window.showErrorMessage(vscode.l10n.t('Group name cannot contain "/". Use the right-click menu to create nested sub-groups.'));
      return;
    }
    const groupKey = parentPath ? `${parentPath}/${input.trim()}` : input.trim();

    const meta = readProjectMeta(buildGenDir);
    if (!meta) return;
    if (!meta.groups) meta.groups = {};
    if (meta.groups[groupKey]) { vscode.window.showWarningMessage(vscode.l10n.t('Group "{0}" already exists.', groupKey)); return; }
    meta.groups[groupKey] = [];
    persistMeta(buildGenDir, meta);
    tree.refresh();
    await new Promise(r => setTimeout(r, 50));
    const newGroupItem = new vscode.TreeItem(input.trim(), vscode.TreeItemCollapsibleState.Collapsed);
    newGroupItem.id = `${buildGenDir}::${groupKey}`;
    (newGroupItem as any).contextValue = 'group';
    try { await treeView.reveal(newGroupItem, { expand: true, focus: false, select: true }); } catch {}
  }));

  // Add Files to Group (right-click on group node)
  const addFilesToGroupImpl = async (buildGenDir: string, groupName: string, uris: vscode.Uri[]) => {
    const meta = readProjectMeta(buildGenDir);
    if (!meta) return;
    if (!meta.groups) meta.groups = {};
    const existing = new Set<string>(meta.groups[groupName] ?? []);
    // Use project root (grandparent of buildGenDir) as the base for relative paths.
    // This matches the base used by buildProjectMeta() during conversion and by refreshDerivedFiles().
    // DO NOT use root() here — for new-layout projects root() points to HT32_VSCode/, which is
    // one level shallower than project root, causing paths like "../foo.a" that resolve incorrectly.
    const projectRoot = bgDirToProjectRoot(buildGenDir);
    for (const uri of uris) {
      const rel = path.relative(projectRoot, uri.fsPath).replace(/\\/g, '/');
      existing.add(rel);
    }
    meta.groups[groupName] = Array.from(existing);

    // .ld files also go into linkerScripts[] (bgDir-relative) so Makefile picks them up with -T
    const ldUris = uris.filter(u => u.fsPath.toLowerCase().endsWith('.ld'));
    if (ldUris.length) {
      const existingLd = new Set<string>(meta.linkerScripts ?? ['../GNU_ARM/linker.ld']);
      for (const u of ldUris) {
        existingLd.add(path.relative(buildGenDir, u.fsPath).replace(/\\/g, '/'));
      }
      meta.linkerScripts = Array.from(existingLd);
      notifySettingsLinkerScriptsChanged(path.basename(buildGenDir), meta.linkerScripts);
    }

    persistMeta(buildGenDir, meta);
    tree.refresh();
    await new Promise(r => setTimeout(r, 50));

    // Step 1: expand the group so its file children are loaded
    const groupReveal = new vscode.TreeItem(groupName.split('/').pop()!, vscode.TreeItemCollapsibleState.Collapsed);
    groupReveal.id = `${buildGenDir}::${groupName}`;
    const hasSubGroups = Object.keys(meta.groups).some(k => k.startsWith(groupName + '/'));
    (groupReveal as any).contextValue = hasSubGroups ? 'groupMixed' : 'group';
    try { await treeView.reveal(groupReveal, { expand: true, focus: false, select: false }); } catch {}

    // Step 2: select the last added file
    const lastUri = uris[uris.length - 1];
    const lastRel = path.relative(projectRoot, lastUri.fsPath).replace(/\\/g, '/');
    const fileReveal = new vscode.TreeItem(path.basename(lastRel), vscode.TreeItemCollapsibleState.None);
    fileReveal.id = `${buildGenDir}::${groupName}::${lastRel}`;
    (fileReveal as any).contextValue = /\.(c|cpp)$/i.test(lastRel) ? 'sourceFile' : /\.ld$/i.test(lastRel) ? 'linkerFile' : 'file';
    try { await treeView.reveal(fileReveal, { expand: false, focus: false, select: true }); } catch {}
  };

  ctx.subscriptions.push(vscode.commands.registerCommand('ht32.treeAddExistingFilesToGroup', async (item: vscode.TreeItem) => {
    if (!root()) return;
    const parsed = parseGroupItemId(item.id || '');
    if (!parsed) return;
    if (parsed.isFolder) {
      vscode.window.showErrorMessage(vscode.l10n.t('Cannot add files to a folder node. Expand "{0}" and right-click a group inside it instead.', parsed.groupName));
      return;
    }
    const { buildGenDir, groupName } = parsed;

    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFolders: false,
      openLabel: 'Add Existing Files to Group',
      filters: { 'Source & Library Files': ['c', 'C', 's', 'S', 'cpp', 'h', 'H', 'a', 'o', 'obj', 'ld'] },
      defaultUri: getLastBrowseUri(ctx),
    });
    if (!uris || uris.length === 0) return;
    saveLastBrowseDir(ctx, uris[0].fsPath);
    await addFilesToGroupImpl(buildGenDir, groupName, uris);
  }));

  ctx.subscriptions.push(vscode.commands.registerCommand('ht32.treeAddNewFilesToGroup', async (item: vscode.TreeItem) => {
    if (!root()) return;
    const parsed = parseGroupItemId(item.id || '');
    if (!parsed) return;
    if (parsed.isFolder) {
      vscode.window.showErrorMessage(vscode.l10n.t('Cannot add files to a folder node. Expand "{0}" and right-click a group inside it instead.', parsed.groupName));
      return;
    }
    const { buildGenDir, groupName } = parsed;
    const projectRoot = bgDirToProjectRoot(buildGenDir);

    let defaultName = 'new_file.c';
    for (let i = 1; fs.existsSync(path.join(projectRoot, defaultName)); i++) {
      defaultName = `new_file${i}.c`;
    }
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(projectRoot, defaultName)),
      filters: { 'Source Files': ['c', 'cpp', 's', 'h'] },
      saveLabel: 'Create + Add to Group',
      title: 'New File',
    });
    if (!saveUri) return;
    if (!fs.existsSync(saveUri.fsPath)) {
      fs.mkdirSync(path.dirname(saveUri.fsPath), { recursive: true });
      fs.writeFileSync(saveUri.fsPath, '', 'utf8');
    }
    await addFilesToGroupImpl(buildGenDir, groupName, [saveUri]);
    await vscode.window.showTextDocument(saveUri);
  }));

  // Remove Group (right-click on group / groupMixed / groupFolder node)
  // Unified Remove/Delete — Del key + right-click menu entry for both files and groups
  ctx.subscriptions.push(vscode.commands.registerCommand('ht32.treeDelete', async (item?: vscode.TreeItem) => {
    const target = item ?? treeView.selection[0];
    if (!target) return;
    const cv = (target as any).contextValue as string | undefined;

    // ── File node ──────────────────────────────────────────────────────────
    if (cv === 'file' || cv === 'sourceFile' || cv === 'linkerFile') {
      const parsed = parseFileItemId(target.id || '');
      if (!parsed) return;
      const { buildGenDir, groupName, filePath } = parsed;
      const absPath = target.resourceUri?.fsPath ?? path.resolve(bgDirToProjectRoot(buildGenDir), filePath);
      const fileName = path.basename(absPath);

      const meta = readProjectMeta(buildGenDir);
      if (!meta?.groups?.[groupName]) {
        vscode.window.showErrorMessage(vscode.l10n.t('Cannot remove file: project data may be out of sync. Try reloading the window (Ctrl+Shift+P → Developer: Reload Window).'));
        return;
      }

      const removeLabel = vscode.l10n.t('Remove from Project');
      const removeDeleteLabel = vscode.l10n.t('Remove + Delete File');
      const choice = await vscode.window.showWarningMessage(
        vscode.l10n.t('What do you want to do with "{0}"?', fileName),
        { modal: true },
        removeLabel,
        removeDeleteLabel
      );
      if (!choice) return;

      if (choice === removeDeleteLabel) {
        const deleteLabel = vscode.l10n.t('Delete');
        const confirm = await vscode.window.showWarningMessage(
          vscode.l10n.t('"{0}" will be permanently moved to the recycle bin. This cannot be undone.', fileName),
          { modal: true },
          deleteLabel
        );
        if (confirm !== deleteLabel) return;
        try {
          await vscode.workspace.fs.delete(vscode.Uri.file(absPath), { useTrash: true });
        } catch (e) {
          vscode.window.showErrorMessage(vscode.l10n.t('Failed to delete "{0}": {1}', fileName, String(e)));
          return;
        }
      }

      removeFileFromMeta(buildGenDir, groupName, filePath, meta);
      persistMeta(buildGenDir, meta);
      tree.refresh();
      return;
    }

    // ── Group node ─────────────────────────────────────────────────────────
    if (cv === 'group' || cv === 'groupMixed' || cv === 'groupFolder') {
      const parsed = parseGroupItemId(target.id || '');
      if (!parsed) return;
      const { buildGenDir, groupName } = parsed;

      const meta = readProjectMeta(buildGenDir);
      if (!meta?.groups) return;
      const prefix = groupName + '/';
      const affectedKeys = Object.keys(meta.groups).filter(k => k === groupName || k.startsWith(prefix));
      const totalFiles = affectedKeys.reduce((sum, k) => sum + (meta.groups[k]?.length ?? 0), 0);
      const subCount = affectedKeys.length - (meta.groups[groupName] !== undefined ? 1 : 0);

      const groupLabel = subCount > 0
        ? `"${groupName}" (${subCount} sub-group${subCount > 1 ? 's' : ''}, ${totalFiles} file${totalFiles !== 1 ? 's' : ''})`
        : `"${groupName}" (${totalFiles} file${totalFiles !== 1 ? 's' : ''})`;

      const removeFromProjectLabel = vscode.l10n.t('Remove from Project');
      const removeDeleteAllLabel = vscode.l10n.t('Remove + Delete All Files');
      const firstOptions: string[] = [removeFromProjectLabel];
      if (totalFiles > 0) firstOptions.push(removeDeleteAllLabel);
      const choice = await vscode.window.showWarningMessage(
        vscode.l10n.t('What do you want to do with group {0}?', groupLabel),
        { modal: true },
        ...firstOptions
      ) as string | undefined;
      if (!choice) return;

      const projectRoot = bgDirToProjectRoot(buildGenDir);

      if (choice === removeDeleteAllLabel) {
        const deleteAllLabel = vscode.l10n.t('Delete All');
        const confirm = await vscode.window.showWarningMessage(
          vscode.l10n.t('All {0} file(s) in group "{1}" will be permanently moved to the recycle bin. This cannot be undone.', totalFiles, groupName),
          { modal: true },
          deleteAllLabel
        );
        if (confirm !== deleteAllLabel) return;

        for (const key of affectedKeys) {
          for (const f of (meta.groups[key] ?? [])) {
            const absFile = path.resolve(projectRoot, f);
            try {
              await vscode.workspace.fs.delete(vscode.Uri.file(absFile), { useTrash: true });
            } catch {
              // best-effort; file may already be missing
            }
          }
        }
      }

      // Clean up linkerScripts[] for any .ld files in the removed groups.
      // Not using removeFileFromMeta() here: that notifies per file; we batch
      // one notification at the end. ldRel formula must stay in sync with removeFileFromMeta().
      let linkerChanged = false;
      for (const key of affectedKeys) {
        for (const f of (meta.groups[key] ?? [])) {
          if (f.toLowerCase().endsWith('.ld') && meta.linkerScripts) {
            const ldRel = path.relative(buildGenDir, path.resolve(projectRoot, f)).replace(/\\/g, '/');
            meta.linkerScripts = meta.linkerScripts.filter((s: string) => s !== ldRel);
            linkerChanged = true;
          }
        }
      }
      if (linkerChanged) notifySettingsLinkerScriptsChanged(path.basename(buildGenDir), meta.linkerScripts ?? []);

      for (const key of affectedKeys) { delete meta.groups[key]; }
      persistMeta(buildGenDir, meta);
      tree.refresh();
    }
  }));

  // Move Project Up / Down — reorder projects[] in .ht32vs, refresh TreeView + regenerate tasks
  const moveProject = async (item: vscode.TreeItem, delta: -1 | 1) => {
    const bgDir = item.id!;
    const bgName = path.basename(bgDir);
    const bgParentDir = path.dirname(bgDir);
    let ht32vsName = '';
    ht32vsName = readActiveProjectFile(bgParentDir) ?? '';
    if (!ht32vsName) return;
    const ht32vsPath = path.join(bgParentDir, ht32vsName);
    let projects: string[] = [];
    projects = parseHt32vsFile(ht32vsPath)?.projects ?? [];
    const idx = projects.indexOf(bgName);
    const newIdx = idx + delta;
    if (idx < 0 || newIdx < 0 || newIdx >= projects.length) return;
    [projects[idx], projects[newIdx]] = [projects[newIdx], projects[idx]];
    fs.writeFileSync(ht32vsPath, JSON.stringify({ projects }, null, 2), 'utf8');
    const wsRoot = tree.getRoot();
    if (wsRoot) await refreshTasksConfig(tree, wsRoot, 'reordering project');
    else tree.refresh();
  };
  ctx.subscriptions.push(vscode.commands.registerCommand('ht32.treeMoveProjectUp',   (item: vscode.TreeItem) => moveProject(item, -1)));
  ctx.subscriptions.push(vscode.commands.registerCommand('ht32.treeMoveProjectDown', (item: vscode.TreeItem) => moveProject(item,  1)));

  // Per-file Settings (right-click on file node)
  ctx.subscriptions.push(vscode.commands.registerCommand('ht32.treeFileSettings', async (item: vscode.TreeItem) => {
    const parsed = parseFileItemId(item.id || '');
    if (!parsed) return;
    const { buildGenDir, filePath } = parsed;

    const meta = readProjectMeta(buildGenDir);
    if (!meta) return;

    type FO = { exclude?: true; xo?: true; ram?: true; rom?: { origin: string; length: string } };
    const fo: FO = { ...(meta.fileOptions?.[filePath] ?? {}) };
    const fileName = path.basename(filePath);
    const romRegions = ldRomRegions(buildGenDir, meta);

    const result = await showFileSettingsPanel(fileName, fo, romRegions);
    if (!result) return;

    const cleaned: FO = {};
    if (result.exclude) cleaned.exclude = true;
    if (result.xo)     cleaned.xo = true;
    if (result.ram)    cleaned.ram = true;
    if (result.rom)    cleaned.rom = result.rom;

    if (!meta.fileOptions) meta.fileOptions = {};
    if (Object.keys(cleaned).length) {
      meta.fileOptions[filePath] = cleaned;
    } else {
      delete meta.fileOptions[filePath];
    }
    if (!Object.keys(meta.fileOptions).length) delete meta.fileOptions;

    if (meta.linkerScripts?.[0]) {
      const ldPath = path.resolve(buildGenDir, meta.linkerScripts[0]);
      try { patchLinkerScriptRam(ldPath, meta.fileOptions); } catch (e: any) { logWarn(`File settings RAM patch failed: ${e?.message ?? e}`); }
    }
    persistMeta(buildGenDir, meta);
    tree.refresh();
  }));
}

/** Parse ROM (non-writeable) MEMORY regions from the project's linker script */
function ldRomRegions(buildGenDir: string, meta: Meta): Array<{ name: string; origin: string; length: string }> {
  const ldRel = meta.linkerScripts?.[0];
  if (!ldRel) return [];
  const ldPath = path.join(buildGenDir, ldRel);
  if (!fs.existsSync(ldPath)) return [];
  try {
    const ld = fs.readFileSync(ldPath, 'utf8');
    const re = /^\s*(\w+)\s*\(([^)]*)\)\s*:\s*ORIGIN\s*=\s*(0x[0-9a-fA-F]+|\d+)\s*,\s*LENGTH\s*=\s*([^\n,}]+)/gm;
    const results: Array<{ name: string; origin: string; length: string }> = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(ld)) !== null) {
      const flags = m[2];
      if (!flags.includes('w')) {  // no write flag → ROM
        results.push({ name: m[1], origin: m[3].trim(), length: m[4].trim() });
      }
    }
    return results;
  } catch { return []; }
}

/** ====== Recent Projects ====== */
const RECENT_KEY = 'ht32.recentProjects';


async function removeRecentProject(ctx: vscode.ExtensionContext, folderPath: string): Promise<void> {
  const list = (ctx.globalState.get<string[]>(RECENT_KEY, [])).filter(p => !pathEq(p, folderPath));
  await ctx.globalState.update(RECENT_KEY, list);
  if (list.length === 0) { await vscode.commands.executeCommand('setContext', 'ht32.hasRecent', false); }
  _recentTree?.refresh();
}

async function addRecentProject(ctx: vscode.ExtensionContext, folderPath: string): Promise<void> {
  const list = (ctx.globalState.get<string[]>(RECENT_KEY, [])).filter(p => !pathEq(p, folderPath));
  list.unshift(folderPath);
  await ctx.globalState.update(RECENT_KEY, list);
  await vscode.commands.executeCommand('setContext', 'ht32.hasRecent', true);
  _recentTree?.refresh();
}

function pruneRecentProjects(ctx: vscode.ExtensionContext): string[] {
  const all  = ctx.globalState.get<string[]>(RECENT_KEY, []);
  const live = all.filter(p => fs.existsSync(p));
  // Deduplicate (case-insensitive on Windows) in case a stale duplicate slipped in.
  const seen: string[] = [];
  const deduped = live.filter(p => {
    if (seen.some(s => pathEq(s, p))) return false;
    seen.push(p);
    return true;
  });
  if (deduped.length !== all.length) { ctx.globalState.update(RECENT_KEY, deduped); }
  return deduped;
}

/** Create or update a .ht32vs project file and set it as active in .vscode/settings.json.
 *  Format: { "projects": ["Project_AP", "Project_IAP"] }
 *  Merges with existing list so previously added dirs are preserved.
 *  Returns the full path of the .ht32vs file. */
function writeOrUpdateProjectFile(bgParentDir: string, bgDirs: string[], projectName: string): string {
  const ht32vsPath = path.join(bgParentDir, projectName + '.ht32vs');
  let prevProjects: string[] = [];
  if (fs.existsSync(ht32vsPath)) {
    prevProjects = parseHt32vsFile(ht32vsPath)?.projects ?? [];
  }
  const merged = [...new Set([...prevProjects, ...bgDirs])];
  fs.writeFileSync(ht32vsPath, JSON.stringify({ projects: merged }, null, 2), 'utf8');
  try { writeCodeWorkspace(ht32vsPath, merged); } catch { /* non-critical */ }

  writeActiveProjectFileSetting(bgParentDir, `${projectName}.code-workspace`, `${projectName}.ht32vs`);

  return ht32vsPath;
}

/** Returns immediate child nodes of parentPath in the group key trie. */
function groupTreeChildren(
  allKeys: string[],
  parentPath: string
): Array<{ label: string; fullPath: string; isLeaf: boolean; hasChildren: boolean }> {
  const prefix = parentPath ? parentPath + '/' : '';
  const segs = new Map<string, boolean>(); // seg → isLeaf
  for (const key of allKeys) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    if (!rest) continue;
    const seg = rest.split('/')[0];
    if (rest === seg) {
      segs.set(seg, true);
    } else if (!segs.has(seg)) {
      segs.set(seg, false);
    }
  }
  return Array.from(segs.entries()).map(([seg, isLeaf]) => {
    const fullPath = prefix + seg;
    const hasChildren = allKeys.some(k => k.startsWith(fullPath + '/'));
    return { label: seg, fullPath, isLeaf, hasChildren };
  });
}

class ProjectTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _em = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._em.event;

  private root?: string;
  private projects: ProjectEntry[] = [];
  private _activeIntelliSenseBgDir = '';
  private _loading = false;
  private readonly _includesListCache = new Map<string, Promise<string[]>>();

  setRoot(r: string | undefined) {
    this.root = r;
    if (r) { this._initActiveBgFromWorkspace(r); }
    else   { this._activeIntelliSenseBgDir = ''; }
  }

  /** active bgDir 初始化：優先從 cpptools provider 讀（provider 已在 loadProjects 設定好），
   *  若 provider 尚未載入則保持空字串（第一次 tab 切換時再由 onDidChangeActiveTextEditor 設定）。 */
  private _initActiveBgFromWorkspace(_root: string): boolean {
    const bgDir = ht32CppToolsProvider.getActiveBgDir();
    if (bgDir) { this._activeIntelliSenseBgDir = bgDir; return true; }
    return false;
  }
  getRoot() { return this.root; }
  getActiveIntelliSenseBgDir() { return this._activeIntelliSenseBgDir; }

  setActiveIntelliSense(bgDir: string) {
    if (this._activeIntelliSenseBgDir === bgDir) return;
    this._activeIntelliSenseBgDir = bgDir;
    this._em.fire();
  }

  setLoading(v: boolean) {
    this._loading = v;
    this._em.fire();
  }

  refresh() {
    this._loading = false;
    this._includesListCache.clear();
    if (!this.root) { this._em.fire(); return; }
    this.projects = this.scanProjects(this.root);
    this._em.fire();
  }

  private scanProjects(root: string): ProjectEntry[] {
    const parent = bgParent(root);
    if (!fs.existsSync(parent)) return [];
    // Read directly from settings.json to avoid VS Code config API cache lag after update().
    const wsRoot = computeWsOpenRoot(root);
    let _settingsData: any = {};
    try { _settingsData = JSON.parse(fs.readFileSync(path.join(wsRoot, '.vscode', 'settings.json'), 'utf8')); } catch {}
    const activeBg: string = _settingsData['ht32.activeBuildGen'] || '';
    // If ht32.activeProjectFile is set, read the .ht32vs file and filter to listed projects only.
    let wsAllowedDirs: Set<string> | undefined;
    let wsProjectOrder: string[] | undefined;
    const _activeFile = readActiveProjectFile(wsRoot);
    if (_activeFile) {
      const _ht32vsPath = path.isAbsolute(_activeFile) ? _activeFile : path.join(parent, _activeFile);
      const _ws = parseHt32vsFile(_ht32vsPath);
      if (_ws && Array.isArray(_ws.projects) && _ws.projects.length > 0) {
        wsProjectOrder = _ws.projects.filter((p: unknown): p is string => typeof p === 'string');
        wsAllowedDirs = new Set(wsProjectOrder);
      }
    }
    let dirs: string[];
    try {
      const allBgDirs = fs.readdirSync(parent).filter(d => isBgDir(parent, d));
      dirs = allBgDirs
        .filter(d =>
          (!activeBg || d === activeBg) &&
          (!wsAllowedDirs || wsAllowedDirs.has(d)));
      // Safety net: if filters produce no results but project dirs exist on disk,
      // fall back to showing all (stale activeBuildGen or .ht32vs name mismatch).
      if (dirs.length === 0 && allBgDirs.length > 0) {
        dirs = allBgDirs;
        wsProjectOrder = undefined;
      }
      if (wsProjectOrder) {
        // Sort by .ht32vs projects[] order; dirs not in the list fall to the end alphabetically
        const orderMap = new Map(wsProjectOrder.map((p, i) => [p, i]));
        dirs.sort((a, b) => (orderMap.get(a) ?? 9999) - (orderMap.get(b) ?? 9999) || a.localeCompare(b));
      } else {
        dirs.sort((a, b) => (a === BG_BASE || a === BG_BASE_OLD) ? -1 : (b === BG_BASE || b === BG_BASE_OLD) ? 1 : a.localeCompare(b));
      }
    } catch { return []; }

    return dirs.map(dirName => {
      const buildGenDir = path.join(parent, dirName);
      let meta: Meta | undefined;
      let files: string[] = [];

      const metaFile = path.join(buildGenDir, 'project.meta.json');
      if (fs.existsSync(metaFile)) {
        try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as Meta; } catch {}
      }
      if (!meta) {
        const ccFile  = path.join(buildGenDir, 'compile_commands.json');
        const srcFile = path.join(buildGenDir, 'sources.list');
        if (fs.existsSync(ccFile)) {
          try {
            const arr = JSON.parse(fs.readFileSync(ccFile, 'utf8')) as any[];
            files = [...new Set(arr.map((x: any) => path.relative(root, x.file)))].sort();
          } catch {}
        } else if (fs.existsSync(srcFile)) {
          files = fs.readFileSync(srcFile, 'utf8').split(/\r?\n/).filter(Boolean);
        }
      }

      // 顯示名稱：直接用目錄名稱
      const displayName = dirName;

      // MCU 型號：來自 project.settings.json
      const bgS = readProjectSettings(buildGenDir);
      const mcu = bgS.deviceName || bgS.mcu;
      const isLibrary = meta?.isLibrary ?? false;

      return { buildGenDir, dirName, displayName, mcu, isLibrary, meta, files };
    });
  }


  getTreeItem(el: vscode.TreeItem) { return el; }

  getParent(el: vscode.TreeItem): vscode.ProviderResult<vscode.TreeItem> {
    if (!el.id) return undefined;
    const ctx = (el as any).contextValue as string | undefined;

    // File items — id: "bgdir::groupName::filePath"
    if (ctx === 'file' || ctx === 'sourceFile' || ctx === 'linkerFile') {
      const parsed = parseFileItemId(el.id);
      if (!parsed) return undefined;
      const proj = this.projects.find(p => p.buildGenDir === parsed.buildGenDir);
      if (!proj) return undefined;
      return this._makeGroupOrMixedItem(parsed.buildGenDir, parsed.groupName, proj);
    }

    // 專案節點的父層是 vscode 節點
    if (ctx === 'project' || ctx === 'project-first' || ctx === 'project-mid' || ctx === 'project-last') {
      return this._makeVscodeItem();
    }

    // configFile 的父層是 configGroup；configGroup 的父層是 vscode 節點
    if (ctx === 'configFile') {
      const vscodeDir = path.dirname(el.id);
      const item = new vscode.TreeItem('.vscode', vscode.TreeItemCollapsibleState.Collapsed);
      item.id = `${vscodeDir}::configGroup`;
      item.contextValue = 'configGroup';
      item.iconPath = new vscode.ThemeIcon('folder');
      return item;
    }
    if (ctx === 'configGroup') {
      return this._makeVscodeItem();
    }

    if (ctx !== 'group' && ctx !== 'groupMixed' && ctx !== 'groupFolder') return undefined;
    const parsed = parseGroupItemId(el.id);
    if (!parsed) return undefined;
    const { buildGenDir, groupName } = parsed;
    const proj = this.projects.find(p => p.buildGenDir === buildGenDir);
    if (!proj) return undefined;
    if (!groupName.includes('/')) {
      const projIdx = this.projects.indexOf(proj);
      return this._makeProjectItem(proj, projIdx, this.projects.length);
    }

    const parentPath = groupName.split('/').slice(0, -1).join('/');
    // parentPath is a direct key in meta.groups → parent is a group/groupMixed node
    if (proj.meta?.groups && parentPath in proj.meta.groups) {
      return this._makeGroupOrMixedItem(buildGenDir, parentPath, proj);
    }
    return this._makeFolderItem(buildGenDir, parentPath);
  }

  private _makeVscodeItem(state = vscode.TreeItemCollapsibleState.Collapsed): vscode.TreeItem | undefined {
    if (!this.root) return undefined;
    const vscodeDir = path.join(this.root, '.vscode');
    if (!fs.existsSync(vscodeDir)) return undefined;
    const _activeFile = readActiveProjectFile(computeWsOpenRoot(this.root)) ?? '';
    const item = new vscode.TreeItem(_activeFile ? path.basename(_activeFile, '.ht32vs') : '.vscode', state);
    item.contextValue = _activeFile ? 'vscodeRoot' : 'vscodeRootFolder';
    item.id = vscodeDir;
    item.iconPath = new vscode.ThemeIcon('folder-library');
    return item;
  }

  private _makeProjectItems(): vscode.TreeItem[] {
    return this.projects.map((proj, idx) => {
      const item = this._makeProjectItem(proj, idx, this.projects.length);
      item.iconPath = new vscode.ThemeIcon(proj.isLibrary ? 'package' : 'circuit-board');
      const isClangdActive = this.projects.length > 1 && proj.buildGenDir === this._activeIntelliSenseBgDir;
      const descParts = [proj.mcu, proj.isLibrary ? 'lib' : '', isClangdActive ? '●' : ''].filter(Boolean);
      if (descParts.length) item.description = descParts.join(' · ');
      item.tooltip = proj.buildGenDir + (isClangdActive ? '\n● active' : '');
      return item;
    });
  }

  private _makeGroupOrMixedItem(buildGenDir: string, groupName: string, proj: ProjectEntry): vscode.TreeItem {
    const hasSubKeys = Object.keys(proj.meta?.groups ?? {}).some(k => k.startsWith(groupName + '/'));
    const item = new vscode.TreeItem(groupName.split('/').pop()!, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `${buildGenDir}::${groupName}`;
    (item as any).contextValue = hasSubKeys ? 'groupMixed' : 'group';
    return item;
  }

  private _makeProjectItem(proj: ProjectEntry, idx: number, total: number): vscode.TreeItem {
    const item = new vscode.TreeItem(proj.displayName, vscode.TreeItemCollapsibleState.Expanded);
    item.id = proj.buildGenDir;
    (item as any).contextValue = total <= 1 ? 'project'
      : idx === 0             ? 'project-first'
      : idx === total - 1     ? 'project-last'
      :                         'project-mid';
    return item;
  }

  private _makeFolderItem(buildGenDir: string, folderPath: string): vscode.TreeItem {
    const item = new vscode.TreeItem(folderPath.split('/').pop()!, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `${buildGenDir}${GROUP_FOLDER_MARKER}${folderPath}`;
    (item as any).contextValue = 'groupFolder';
    return item;
  }

  async getChildren(el?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (!this.root) {
      if (this._loading && !el) {
        const item = new vscode.TreeItem(vscode.l10n.t('Loading project...'), vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon('loading~spin');
        return [item];
      }
      return [];
    }

    // 根層：只有 .vscode 節點（Expanded）；無 .vscode 時直接展示專案節點
    if (!el) {
      const vscodeItem = this._makeVscodeItem(vscode.TreeItemCollapsibleState.Expanded);
      if (vscodeItem) return [vscodeItem];
      // 沒有 .vscode 目錄（罕見）：直接顯示專案節點
      return this._makeProjectItems();
    }

    // .vscode 節點 → 專案節點（先）+ .vscode config group（後，預設 Collapsed）
    if ((el as any).contextValue === 'vscodeRoot' || (el as any).contextValue === 'vscodeRootFolder') {
      const vscodeDir = el.id!;
      const projItems = this._makeProjectItems();
      const configGroup = new vscode.TreeItem('.vscode', vscode.TreeItemCollapsibleState.Collapsed);
      configGroup.id = `${vscodeDir}::configGroup`;
      configGroup.contextValue = 'configGroup';
      configGroup.iconPath = new vscode.ThemeIcon('folder');
      return [...projItems, configGroup];
    }

    // .vscode config group → .json 檔
    if ((el as any).contextValue === 'configGroup') {
      const vscodeDir = el.id!.replace(/::configGroup$/, '');
      let jsonItems: vscode.TreeItem[] = [];
      try {
        jsonItems = fs.readdirSync(vscodeDir)
          .filter(f => f.endsWith('.json') && fs.statSync(path.join(vscodeDir, f)).isFile())
          .sort()
          .map(f => {
            const fullPath = path.join(vscodeDir, f);
            const it = new vscode.TreeItem(f, vscode.TreeItemCollapsibleState.None);
            it.id = fullPath;
            it.contextValue = 'configFile';
            it.resourceUri = vscode.Uri.file(fullPath);
            it.command = { command: 'vscode.open', title: 'Open', arguments: [it.resourceUri] };
            return it;
          });
      } catch {}
      return jsonItems;
    }

    if (this.projects.length === 0) return [];

    // 專案節點 → group 節點
    if (((el as any).contextValue as string | undefined)?.startsWith('project')) {
      const proj = this.projects.find(p => p.buildGenDir === el.id);
      if (!proj) return [];
      return this.buildGroupItems(proj);
    }

    // group / groupMixed 節點 → file 節點（id 格式：'buildGenDir::groupName'）
    // groupMixed: 同時是 leaf（有直屬檔案）又有子 group，先展示子 group 再展示直屬檔案
    if ((el as any).contextValue === 'group' || (el as any).contextValue === 'groupMixed') {
      const parsed = parseGroupItemId(el.id || '');
      if (!parsed) return [];
      const { buildGenDir, groupName } = parsed;
      const proj = this.projects.find(p => p.buildGenDir === buildGenDir);
      if (!proj) return [];

      const result: vscode.TreeItem[] = [];
      if ((el as any).contextValue === 'groupMixed') {
        const allKeys = (proj.meta?.groups
          ? Object.keys(proj.meta.groups)
          : this.inferGroupNames(proj.files)
        ).filter(g => !g.startsWith('__'));
        result.push(...this._groupNodesToItems(buildGenDir, groupTreeChildren(allKeys, groupName)));
      }

      const isHeader = /\.h$/i;
      const files = [...this.getFilesOfGroup(proj, groupName)].sort((a, b) => {
        const isHdrA = isHeader.test(a), isHdrB = isHeader.test(b);
        if (isHdrA !== isHdrB) return isHdrA ? 1 : -1;
        return path.basename(a).localeCompare(path.basename(b));
      });
      // meta.groups paths are relative to project root (grandparent of build-gen dir),
      // which is always bgDirToProjectRoot(buildGenDir) in both old and new layout.
      const fileBase = bgDirToProjectRoot(buildGenDir);
      result.push(...files.map(f => {
        const absFile = path.resolve(fileBase, f);
        const isCSrc  = /\.(c|cpp)$/i.test(f);
        const isHdr   = isHeader.test(f);
        const collState = isCSrc ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
        const it = new vscode.TreeItem(path.basename(f), collState);
        it.id           = `${buildGenDir}::${groupName}::${f}`;
        it.contextValue = f.toLowerCase().endsWith('.ld') ? 'linkerFile' : (isCSrc ? 'sourceFile' : 'file');
        it.resourceUri  = vscode.Uri.file(absFile);
        it.tooltip      = absFile;
        const descParts: string[] = [];

        const fo = proj.meta?.fileOptions?.[f];
        if (fo?.exclude) {
          it.iconPath = new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('disabledForeground'));
          descParts.push('[excluded]');
        } else if (isHdr) {
          it.iconPath = new vscode.ThemeIcon('symbol-interface');
        } else {
          it.iconPath = /\.(o|a|obj|lib)$/i.test(f)
            ? new vscode.ThemeIcon('file-binary')
            : new vscode.ThemeIcon('file-code');
          const tags: string[] = [];
          if (fo?.xo)  tags.push('xo');
          if (fo?.ram) tags.push('ram');
          if (fo?.rom) tags.push('rom');
          if (tags.length) descParts.push(`[${tags.join(',')}]`);
        }
        if (descParts.length) it.description = descParts.join(' ');

        if (!/\.(o|a|obj|lib)$/i.test(f)) {
          it.command = { command: 'vscode.open', title: 'Open', arguments: [it.resourceUri] };
        }
        return it;
      }));
      return result;
    }

    // groupFolder 節點 → 子 group/folder 節點
    if ((el as any).contextValue === 'groupFolder') {
      const parsed = parseGroupItemId(el.id || '');
      if (!parsed) return [];
      const { buildGenDir, groupName: folderPath } = parsed;
      const proj = this.projects.find(p => p.buildGenDir === buildGenDir);
      if (!proj) return [];
      const allKeys = Object.keys(proj.meta?.groups ?? {}).filter(g => !g.startsWith('__'));
      const nodes = groupTreeChildren(allKeys, folderPath);
      return this._groupNodesToItems(buildGenDir, nodes);
    }

    // sourceFile 節點 → include 子節點（#include "..." 的本地 header）
    if ((el as any).contextValue === 'sourceFile') {
      return this._getIncludeChildren(el);
    }

    return [];
  }

  private async _getIncludeChildren(el: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    const parsed = parseFileItemId(el.id || '');
    if (!parsed) return [];
    const { buildGenDir, filePath } = parsed;
    const fileBase    = bgDirToProjectRoot(buildGenDir);
    const absFilePath = path.resolve(fileBase, filePath);

    // cache 存 Promise 避免並發展開時重複讀檔
    let p = this._includesListCache.get(buildGenDir);
    if (!p) {
      p = fs.promises.readFile(path.join(buildGenDir, 'includes.list'), 'utf8')
        .then(content => parseIncludesList(buildGenDir, content))
        .catch(() => [] as string[]);
      this._includesListCache.set(buildGenDir, p);
    }
    const searchPaths = await p;

    const items: vscode.TreeItem[] = [];
    const seen = new Set<string>();
    try {
      const content = await fs.promises.readFile(absFilePath, 'utf8');
      const srcDir  = path.dirname(absFilePath);
      for (const m of content.matchAll(/#include\s+"([^"]+)"/g)) {
        const rel = m[1];
        const abs = resolveInclude(rel, srcDir, searchPaths);
        if (!abs) {
          const missingKey = rel.toLowerCase();
          if (seen.has(`?${missingKey}`)) continue;
          seen.add(`?${missingKey}`);
          const it = new vscode.TreeItem(rel, vscode.TreeItemCollapsibleState.None);
          it.id          = `${el.id}\x00MISS\x00${rel}`;
          it.contextValue = 'includeFileMissing';
          it.tooltip     = `Include not found: ${rel}`;
          it.iconPath    = new vscode.ThemeIcon('question', new vscode.ThemeColor('disabledForeground'));
          items.push(it);
          continue;
        }
        const key = abs.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const uri  = vscode.Uri.file(abs);
        const ext  = path.extname(abs).toLowerCase();
        const isHdr = /^\.(h|hpp|hh|hxx)$/.test(ext);
        const it   = new vscode.TreeItem(path.basename(abs), vscode.TreeItemCollapsibleState.None);
        it.id          = `${el.id}\x00INC\x00${abs}`;
        it.contextValue = 'includeFile';
        it.resourceUri  = uri;
        it.tooltip      = abs;
        it.iconPath     = isHdr
          ? new vscode.ThemeIcon('symbol-file', new vscode.ThemeColor('symbolIcon.namespaceForeground'))
          : new vscode.ThemeIcon('file-code');
        it.command     = { command: 'vscode.open', title: 'Open', arguments: [uri] };
        items.push(it);
      }
    } catch {}
    return items;
  }

  private buildGroupItems(proj: ProjectEntry): vscode.TreeItem[] {
    const allKeys = (proj.meta?.groups
      ? Object.keys(proj.meta.groups)
      : this.inferGroupNames(proj.files)
    ).filter(g => !g.startsWith('__'));
    const nodes = groupTreeChildren(allKeys, '');
    nodes.sort((a, b) => a.fullPath === 'Linker' ? 1 : b.fullPath === 'Linker' ? -1 : 0);
    return this._groupNodesToItems(proj.buildGenDir, nodes);
  }

  private _groupNodesToItems(
    buildGenDir: string,
    nodes: Array<{ label: string; fullPath: string; isLeaf: boolean; hasChildren: boolean }>
  ): vscode.TreeItem[] {
    return nodes.map(node => {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
      if (!node.isLeaf && node.hasChildren) {
        item.contextValue = 'groupFolder';
        item.id = `${buildGenDir}${GROUP_FOLDER_MARKER}${node.fullPath}`;
        item.iconPath = new vscode.ThemeIcon('folder');
      } else if (node.isLeaf && node.hasChildren) {
        item.contextValue = 'groupMixed';
        item.id = `${buildGenDir}::${node.fullPath}`;
        item.iconPath = new vscode.ThemeIcon('list-flat');
      } else {
        // isLeaf && !hasChildren (the only reachable case; !isLeaf && !hasChildren is impossible
        // because groupTreeChildren only sets isLeaf=false when a longer key exists under fullPath)
        item.contextValue = 'group';
        item.id = `${buildGenDir}::${node.fullPath}`;
        item.iconPath = new vscode.ThemeIcon('list-flat');
      }
      return item;
    });
  }

  private inferGroupNames(files: string[]): string[] {
    const seen = new Set<string>();
    for (const f of files) seen.add(f.includes('/') ? f.split('/')[0] : '(root)');
    return Array.from(seen);
  }

  private getFilesOfGroup(proj: ProjectEntry, groupName: string): string[] {
    if (proj.meta?.groups?.[groupName]) return proj.meta.groups[groupName];
    return proj.files.filter(f => {
      const first = f.includes('/') ? f.split('/')[0] : '(root)';
      return first === groupName;
    });
  }
}

/** ====== Recent Projects Tree View ====== */
class RecentTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _em = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._em.event;

  constructor(private readonly _ctx: vscode.ExtensionContext) {}

  refresh() { this._em.fire(); }

  getTreeItem(el: vscode.TreeItem) { return el; }

  getChildren(): Thenable<vscode.TreeItem[]> {
    const recents = pruneRecentProjects(this._ctx);
    return Promise.resolve(recents.map(p => {
      let label: string;
      let icon: vscode.ThemeIcon;
      if (p.toLowerCase().endsWith('.ht32vs')) {
        label = path.basename(p, '.ht32vs');
        icon  = new vscode.ThemeIcon('folder-library');
      } else {
        // Legacy folder entry
        const wsName = path.basename(p);
        label = wsName.toLowerCase() === 'ht32_vscode' ? path.basename(path.dirname(p)) : wsName;
        icon  = new vscode.ThemeIcon('folder');
      }
      const it = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
      it.id           = `recent::${p}`;
      it.contextValue = 'recentProject';
      it.description  = p;
      it.iconPath     = icon;
      it.tooltip      = p;
      it.command      = { command: 'ht32.openRecentProject', title: 'Open', arguments: [p] };
      return it;
    }));
  }
}

/** ====== DFP pack update ====== */

const HOLTEK_PACK_BASE = 'https://www.holtek.com.tw/pack';
let _extracting: Promise<void> | null = null;
const DFP_CHECK_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** HTTPS GET with redirect following (301-308) and 15s timeout. Returns response body as Buffer.
 *  extraHeaders are forwarded on every hop. */
function httpsGet(url: string, redirectsLeft = 5, extraHeaders: Record<string, string> = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = https.get({
      hostname: parsed.hostname,
      path: parsed.pathname + parsed.search,
      headers: { 'User-Agent': 'ht32-vscode', ...extraHeaders },
    }, res => {
      if (res.statusCode && res.statusCode >= 301 && res.statusCode <= 308 && res.headers.location) {
        if (redirectsLeft <= 0) { res.resume(); return reject(new Error('Too many redirects')); }
        resolve(httpsGet(new URL(res.headers.location, url).toString(), redirectsLeft - 1, extraHeaders));
        res.resume();
        return;
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}: ${url}`));
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(15_000, () => req.destroy(new Error('Request timed out')));
  });
}

/** Fetch the pack list from Holtek.pidx.
 *  Returns one entry per pack with the latest version and download URL. */
async function fetchHoltekPidx(): Promise<{ name: string; download_url: string; version: string }[]> {
  const buf = await httpsGet(`${HOLTEK_PACK_BASE}/Holtek.pidx`);
  const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(buf.toString('utf8'));
  const entries: any[] = doc?.index?.pindex?.pdsc ?? [];
  const list = Array.isArray(entries) ? entries : [entries];
  return list
    .filter((e: any) => e.vendor && e.name && e.version)
    .map((e: any) => {
      const fileName = `${e.vendor}.${e.name}.${e.version}.pack`;
      return { name: fileName, download_url: `${HOLTEK_PACK_BASE}/${fileName}`, version: e.version };
    });
}

/** Download a URL to a local file. */
async function downloadFileTo(url: string, destPath: string): Promise<void> {
  const buf = await httpsGet(url);
  fs.writeFileSync(destPath, buf);
}

/** Extract any .pack files in extPath/dfp/ that haven't been extracted yet. */
async function extractDfpPacksIfNeeded(extPath: string): Promise<void> {
  if (_extracting) return _extracting;
  _extracting = _doExtractDfpPacks(extPath).finally(() => { _extracting = null; });
  return _extracting;
}
async function _doExtractDfpPacks(extPath: string): Promise<void> {
  const dfpDir = path.join(extPath, 'dfp');
  let packs: string[];
  try { packs = fs.readdirSync(dfpDir).filter(f => /^Holtek\..+\.pack$/i.test(f)); }
  catch { return; }

  const pending = packs.filter(packFile => {
    const m = /^Holtek\.(.+?)\.([\d.]+)\.pack$/i.exec(packFile);
    if (!m) return false;
    const [, packName, version] = m;
    return !fs.existsSync(path.join(dfpDir, 'Holtek', packName, version, `Holtek.${packName}.pdsc`));
  });

  if (pending.length === 0) return;

  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: 'HT32: Initializing DFP data',
    cancellable: false,
  }, async (progress) => {
    for (let i = 0; i < pending.length; i++) {
      const packFile = pending[i];
      const m = /^Holtek\.(.+?)\.([\d.]+)\.pack$/i.exec(packFile)!;
      const [, packName, version] = m;
      const targetDir = path.join(dfpDir, 'Holtek', packName, version);
      progress.report({ message: `${packFile} (${i + 1}/${pending.length})` });
      logInfo(vscode.l10n.t('[DFP] Extracting {0} → Holtek/{1}/{2}/', packFile, packName, version));
      const tempDir = targetDir + '._tmp';
      try {
        if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
        fs.mkdirSync(tempDir, { recursive: true });
        new AdmZip(path.join(dfpDir, packFile)).extractAllTo(tempDir, true);
        fs.renameSync(tempDir, targetDir);
        logInfo(vscode.l10n.t('[DFP] Extracted: {0}', packFile));
      } catch (e: any) {
        logError(vscode.l10n.t('[DFP] Failed to extract {0}: {1}', packFile, e?.message ?? e));
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
      }
      progress.report({ increment: 100 / pending.length });
      await new Promise<void>(r => setImmediate(r));
    }
  });

  _pdscRawCache.clear();
  _mcuCfgResultCache.clear();
  _internalFlmCache.clear();
  clearSvdCache();
}

/** Query Holtek.pidx and return packs that have a newer version than what is locally installed.
 *  Returns null on network / parse error. */
async function findOutdatedDfpPacks(
  extPath: string,
  showError: boolean,
): Promise<{ name: string; download_url: string; version: string }[] | null> {
  const dfpDir = path.join(extPath, 'dfp');
  let pidxList: { name: string; download_url: string; version: string }[];
  try { pidxList = await fetchHoltekPidx(); }
  catch (e: any) {
    logError(`[DFP] fetchHoltekPidx failed: ${e?.message ?? e}`);
    if (showError) vscode.window.showWarningMessage(vscode.l10n.t('HT32: Could not retrieve pack list from Holtek. Check Output for details.'));
    return null;
  }
  if (pidxList.length === 0) {
    logError('[DFP] fetchHoltekPidx returned no entries — check Holtek.pidx structure or network.');
    if (showError) vscode.window.showWarningMessage(vscode.l10n.t('HT32: Could not retrieve pack list from Holtek. Check Output for details.'));
    return null;
  }

  const latestByName = new Map<string, { name: string; download_url: string; version: string }>();
  for (const f of pidxList) {
    const m = /^Holtek\.(.+?)\.([\d.]+)\.pack$/i.exec(f.name);
    if (!m) continue;
    const existing = latestByName.get(m[1]);
    if (!existing || semverCmp(f.version, existing.version) > 0) latestByName.set(m[1], f);
  }

  const localFiles = fs.existsSync(dfpDir) ? fs.readdirSync(dfpDir) : [];
  const localLatestByName = new Map<string, string>();
  for (const n of localFiles) {
    const m = /^Holtek\.(.+?)\.([\d.]+)\.pack$/i.exec(n);
    if (!m) continue;
    const [, packName, version] = m;
    const cur = localLatestByName.get(packName);
    if (!cur || semverCmp(version, cur) > 0) localLatestByName.set(packName, version);
  }

  return [...latestByName.values()].filter(f => {
    if (fs.existsSync(path.join(dfpDir, f.name))) return false;
    const localV = localLatestByName.get(f.name.match(/^Holtek\.(.+?)\.([\d.]+)\.pack$/i)![1]);
    return !localV || semverCmp(f.version, localV) > 0;
  });
}

async function downloadOutdatedPacks(
  extPath: string,
  missing: { name: string; download_url: string; version: string }[],
  showProgress: boolean,
): Promise<boolean> {
  const dfpDir = path.join(extPath, 'dfp');
  fs.mkdirSync(dfpDir, { recursive: true });
  if (missing.length === 0) { logInfo(vscode.l10n.t('[DFP] All packs up to date.')); return true; }

  const run = async (progress?: vscode.Progress<{ message?: string; increment?: number }>) => {
    let succeeded = 0, failed = 0;
    for (let i = 0; i < missing.length; i++) {
      const f = missing[i];
      progress?.report({ message: `${f.name} (${i + 1}/${missing.length})` });
      logInfo(vscode.l10n.t('[DFP] Downloading {0}…', f.name));
      try {
        await downloadFileTo(f.download_url, path.join(dfpDir, f.name));
        logInfo(vscode.l10n.t('[DFP] Downloaded {0}', f.name));
        succeeded++;
      } catch (e: any) {
        logError(vscode.l10n.t('[DFP] Failed to download {0}: {1}', f.name, e?.message ?? e));
        failed++;
      }
      progress?.report({ increment: 100 / missing.length });
    }
    if (succeeded > 0) {
      await extractDfpPacksIfNeeded(extPath);
      vscode.window.showInformationMessage(
        vscode.l10n.t('HT32: {0} pack(s) installed successfully.{1}', succeeded, failed > 0 ? ` ${failed} failed — see Output.` : '')
      );
    } else if (failed > 0) {
      vscode.window.showWarningMessage(vscode.l10n.t('HT32: All {0} pack download(s) failed. Check Output for details.', failed));
    }
    return succeeded > 0;
  };

  if (showProgress) {
    return vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: 'HT32: Downloading Device Packs',
      cancellable: false,
    }, run);
  }
  return run();
}

async function updateDevicePacks(extPath: string, showProgress: boolean): Promise<boolean> {
  const missing = await findOutdatedDfpPacks(extPath, showProgress);
  if (missing === null) return false;
  return downloadOutdatedPacks(extPath, missing, showProgress);
}

/** Background check for DFP pack updates (24h cooldown).
 *  First install (no packs present): auto-downloads with progress bar.
 *  Subsequent runs: prompts the user before downloading. */
async function checkDfpPackUpdatesInBackground(extPath: string, ctx: vscode.ExtensionContext): Promise<void> {
  const lastCheck = ctx.globalState.get<number>('ht32.dfpLastCheck', 0);
  if (Date.now() - lastCheck < DFP_CHECK_COOLDOWN_MS) return;
  // Update timestamp first to avoid hammering the server on every startup even on network error.
  await ctx.globalState.update('ht32.dfpLastCheck', Date.now());

  const extDfpDir = path.join(extPath, 'dfp');
  const hasAnyPack = fs.existsSync(extDfpDir) && fs.readdirSync(extDfpDir).some(f => /\.pack$/i.test(f));

  if (!hasAnyPack) {
    // First install: download automatically (show error if network unavailable).
    await updateDevicePacks(extPath, true);
    return;
  }

  const outdated = await findOutdatedDfpPacks(extPath, false).catch(() => null);
  if (!outdated || outdated.length === 0) return;

  const choice = await vscode.window.showInformationMessage(
    vscode.l10n.t('HT32: {0} device pack update(s) available.', outdated.length),
    vscode.l10n.t('Update Now'),
  );
  if (choice === vscode.l10n.t('Update Now')) {
    await downloadOutdatedPacks(extPath, outdated, true);
  }
}

function fetchMarketplaceVersion(extensionId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      filters: [{ criteria: [{ filterType: 7, value: extensionId }] }],
      flags: 512
    });
    const req = https.request({
      hostname: 'marketplace.visualstudio.com',
      path: '/_apis/public/gallery/extensionquery',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json;api-version=3.0-preview.1',
        'Content-Length': Buffer.byteLength(body)
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`Marketplace returned HTTP ${res.statusCode}`));
          return;
        }
        try {
          const json = JSON.parse(data);
          const version: string | undefined = json.results?.[0]?.extensions?.[0]?.versions?.[0]?.version;
          version ? resolve(version) : reject(new Error('Extension not found on Marketplace'));
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error('Request timed out')));
    req.write(body);
    req.end();
  });
}
