// Runs the pre-fix and post-fix PowerShell sleep-inhibitor helper commands that
// gnhf spawns on Windows, against a live parent process, and prints what each
// one actually does on this machine.
import { spawn } from "node:child_process";

const READY = "gnhf-sleep-ready";

function oldCommand(pid) {
  return [
    "Add-Type @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class SleepBlock {",
    '  [DllImport("kernel32.dll")]',
    "  public static extern uint SetThreadExecutionState(uint flags);",
    "}",
    "'@;",
    "$ES_CONTINUOUS = 0x80000000;",
    "$ES_SYSTEM_REQUIRED = 0x00000001;",
    "[SleepBlock]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED) | Out-Null;",
    `try { Wait-Process -Id ${pid} } catch { } finally { [SleepBlock]::SetThreadExecutionState($ES_CONTINUOUS) | Out-Null }`,
  ].join("\n");
}

function newCommand(pid) {
  return [
    "$ErrorActionPreference = 'Stop';",
    "[uint32]$ES_CONTINUOUS = 2147483648;",
    "[uint32]$ES_SYSTEM_REQUIRED = 1;",
    "try {",
    "Add-Type @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class SleepBlock {",
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    "  public static extern uint SetThreadExecutionState(uint flags);",
    "}",
    "'@;",
    "if ([SleepBlock]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED) -eq 0) { throw 'SetThreadExecutionState returned 0'; }",
    "} catch {",
    "[Console]::Error.WriteLine($_.Exception.Message);",
    "exit 1;",
    "}",
    `[Console]::Out.WriteLine('${READY}');`,
    "[Console]::Out.Flush();",
    `try { Wait-Process -Id ${pid} } catch { } finally { [SleepBlock]::SetThreadExecutionState($ES_CONTINUOUS) | Out-Null }`,
  ].join("\n");
}

const PS_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];

async function runHelper(label, buildCommand) {
  const parent = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  await new Promise((r) => parent.once("spawn", r));

  const helper = spawn("powershell.exe", [...PS_ARGS, buildCommand(parent.pid)], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  helper.stdout.setEncoding("utf-8").on("data", (c) => (stdout += c));
  helper.stderr.setEncoding("utf-8").on("data", (c) => (stderr += c));

  const closed = new Promise((r) => helper.once("close", (code) => r(code)));
  const outcome = await Promise.race([
    new Promise((r) => {
      const check = () => stdout.includes(READY) && r("ready");
      helper.stdout.on("data", check);
    }),
    closed.then(() => "exited"),
    new Promise((r) => setTimeout(() => r("silent-timeout"), 30000)),
  ]);

  const stillAlive = helper.exitCode === null && helper.signalCode === null;
  console.log(`=== ${label} ===`);
  console.log(`outcome                       : ${outcome}`);
  console.log(`helper still running          : ${stillAlive}`);
  console.log(`gnhf would report awake-held  : ${stdout.includes(READY)}`);
  console.log(`helper stdout                 : ${JSON.stringify(stdout.trim())}`);
  console.log(`helper stderr                 : ${stderr.trim() || "(none)"}`);
  console.log("");

  helper.kill("SIGKILL");
  parent.kill("SIGKILL");
  await closed;
}

console.log(`platform: ${process.platform}  node: ${process.version}`);
console.log(`powershell major version: ${process.env.PSVER ?? "(see below)"}\n`);
await runHelper("BEFORE FIX  (0x80000000 untyped literal)", oldCommand);
await runHelper("AFTER FIX   ([uint32] decimal literals)", newCommand);
