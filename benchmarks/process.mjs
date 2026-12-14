import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Only browser descendants of this single benchmark process. No paths,
// command lines or file contents are queried. OS transfer counts include IPC.
export async function processSample() {
  if (process.platform !== 'win32') return null;
  const command = "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='firefox.exe' OR Name='headless_shell.exe'\" " +
    '-Property ProcessId,ParentProcessId,WorkingSetSize,WriteTransferCount,CreationDate | ' +
    'Select-Object ProcessId,ParentProcessId,WorkingSetSize,WriteTransferCount,CreationDate | ConvertTo-Json -Compress';
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { windowsHide: true, timeout: 15000 });
  const all = [].concat(JSON.parse(stdout || '[]'));
  const family = new Set([process.pid]);
  for (const pid of family)
    for (const row of all) if (row.ParentProcessId === pid) family.add(row.ProcessId);
  const rows = all.filter(p => family.has(p.ProcessId));
  if (!rows.length) return null;
  return { workingSet: rows.reduce((n, p) => n + Number(p.WorkingSetSize), 0),
    transfers: new Map(rows.map(p => [p.ProcessId + '/' + p.CreationDate, Number(p.WriteTransferCount)])) };
}

export function transferDelta(before, after) {
  if (!before || !after) return null;
  let bytes = 0, matched = 0;
  for (const [id, value] of after.transfers) {
    if (!before.transfers.has(id)) continue;
    bytes += Math.max(0, value - before.transfers.get(id));
    matched++;
  }
  return matched ? bytes : null;
}

// A single high watermark is not evidence of sustained growth. Discard the
// first hour of warmup. A gap in sampling leaves the result unassessed.
export function memoryTrend(samples, elapsedMs) {
  if (elapsedMs < 28800000) return null;
  const hours = Array.from({ length: 8 }, () => []);
  for (const [ms, bytes] of samples) {
    if (Number.isSafeInteger(bytes) && bytes > 0) hours[Math.floor(ms / 3600000)]?.push(bytes);
  }
  if (hours.some(values => values.length < 40)) return null;
  const medians = hours.map(values => values.sort((a,b) => a-b)[Math.floor(values.length / 2)]);
  return { medians, sustainedGrowth: medians.slice(2).every((n,i) => n > medians[i+1]) };
}

// Normalize the actual counts independently of the in-memory merge model.
export function compareRuns(baseline, current) {
  if (!baseline?.inputs || !current.inputs || baseline.tabs !== current.tabs || baseline.kib !== current.kib ||
      baseline.version !== current.version) return null;
  const delta = name => baseline[name] == null || current[name] == null ? null :
    current[name] / current.inputs - baseline[name] / baseline.inputs;
  return { commitsPerInputDelta: delta('commits'), fileGrowthPerInputDelta: delta('sampledFileGrowthBytes'),
    osTransferPerInputDelta: delta('osWriteTransferBytes'), cpuSecondsPerInputDelta: delta('cpuSeconds') };
}
