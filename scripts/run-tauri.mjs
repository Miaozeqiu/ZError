import { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { selectMacosSigningIdentity, macosCargoRunner } from "./sign-macos-dev.mjs";

const args = process.argv.slice(2);
// 根级选项都是布尔开关；第一个非选项参数就是 Tauri 子命令。
const delimiter = args.indexOf('--');
const commandArgs = delimiter < 0 ? args : args.slice(0, delimiter);
const command = commandArgs.find(arg => !arg.startsWith('-'));
const inspecting = commandArgs.some(arg => ['-h', '--help', '-V', '--version'].includes(arg));
const isDev = command === 'dev' && !inspecting;
const isBuild = command === 'build' && !inspecting;
const needsRuntime = isDev || isBuild;

const cargoBin = path.join(os.homedir(), ".cargo", "bin");
const cargoExe = path.join(cargoBin, process.platform === "win32" ? "cargo.exe" : "cargo");
if (needsRuntime && !fs.existsSync(cargoExe)) {
  console.error(`[run-tauri] cargo not found at ${cargoExe}`);
  console.error("Install Rust from https://rustup.rs and reopen the terminal.");
  process.exit(1);
}

const extraBins = [
  cargoBin,
  path.join(os.homedir(), "Library/Python/3.9/bin"),
  path.join(os.homedir(), "Library/Python/3.10/bin"),
  path.join(os.homedir(), "Library/Python/3.11/bin"),
  path.join(os.homedir(), "Library/Python/3.12/bin"),
].filter((dir) => fs.existsSync(dir));
process.env.PATH = `${extraBins.join(path.delimiter)}${path.delimiter}${process.env.PATH || ""}`;

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// linuxdeploy 自带的 strip 不认新发行版库里的 .relr.dyn 段（binutils 2.41+），
// 会导致 AppImage 打包失败；跳过 strip 对功能无影响。
if (process.platform === "linux" && !process.env.NO_STRIP) {
  process.env.NO_STRIP = "1";
}

const cefCodecs = os.platform() === "darwin"
  && fs.existsSync(path.join(os.homedir(), ".local/share/cef/151.3.24/cef_macos_aarch64/.zerror-codecs"));

if (isDev) {
  spawn(process.execPath, [path.join(here, "agent-bridge-server.mjs")], {
    stdio: "inherit",
    env: process.env,
    cwd: root,
  });
  // Windows 使用系统 WebView2，不会启动供转码桥连接的 CEF 调试端口。
  if (process.platform === 'win32') {
    console.log('[run-tauri] Windows 使用 WebView2 原生视频解码')
  } else if (cefCodecs) {
    console.log("[run-tauri] 已检测到带 H.264 的 CEF，跳过 1430 转码");
  } else {
    spawn(process.execPath, [path.join(here, "cef-h264-shim.mjs")], {
      stdio: "inherit",
      env: process.env,
      cwd: root,
    });
  }
}

if (process.platform === "darwin" && needsRuntime) {
  // 与 scripts/cargo.sh 一致，保留堆栈行号并将调试符号打包到 dSYM。
  process.env.CARGO_PROFILE_DEV_DEBUG ||= "line-tables-only";
  process.env.CARGO_PROFILE_DEV_SPLIT_DEBUGINFO ||= "packed";
  process.env.CEF_PATH = process.env.CEF_PATH || path.join(os.homedir(), ".local/share/cef");
  if (isDev) {
    const identities = spawnSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
    const identity = selectMacosSigningIdentity(identities.stdout || '', process.env);
    if (!identity || identity === '-') {
      console.error('[run-tauri] 未找到唯一的稳定签名身份。请配置 ZERROR_MACOS_SIGNING_IDENTITY 后启动开发版。');
      process.exit(1);
    }
    process.env.ZERROR_MACOS_SIGNING_IDENTITY = identity;
    process.env.ZERROR_NODE_BINARY = process.execPath;
    const runner = macosCargoRunner(path.join(here, 'run-macos-dev.sh'));
    process.on('exit', runner.cleanup);
    for (const architecture of ['AARCH64', 'X86_64']) {
      const variable = `CARGO_TARGET_${architecture}_APPLE_DARWIN_RUNNER`;
      if (process.env[variable]) {
        console.error(`[run-tauri] ${variable} 已设置；请在现有 runner 中接入稳定签名后启动。`);
        process.exit(1);
      }
      process.env[variable] = runner.command;
    }
    console.log('[run-tauri] 开发程序使用稳定代码签名，避免重新编译后反复请求钥匙串授权');
  }
  const setup = path.join(here, "setup-cef-macos.sh");
  const setupResult = spawnSync("bash", [setup], { stdio: "inherit", env: process.env, cwd: root });
  if (setupResult.status !== 0) {
    console.warn("[run-tauri] setup-cef-macos.sh 未完成。浏览区需要 Chromium 框架；可稍后重试该脚本。");
  }
}

const child = spawn(process.execPath, [path.join(here, 'tauri-cli.mjs'), ...args], {
  stdio: "inherit",
  shell: false,
  env: process.env,
});

child.on("exit", (code, signal) => {
  if (process.platform === "darwin" && isBuild && !signal && (code ?? 1) === 0) {
    const bundle = spawnSync("bash", [path.join(here, "bundle-cef-macos.sh")], {
      stdio: "inherit",
      env: process.env,
      cwd: root,
    });
    if (bundle.status !== 0) {
      process.exit(bundle.status ?? 1);
    }
  }
  if (signal) process.exit(1);
  process.exit(code ?? 1);
});
