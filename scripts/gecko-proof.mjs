import { buildId, signatureId } from './build-selection.mjs';
import { geminiRules } from '../adapters/build-data.ts';

const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const chrome=new Set(geminiRules.map(signatureId));
export const geckoRule=rule=>!!rule && rule.assetBase==='https://gemini.gstatic.com/' &&
  Object.keys(rule).sort().join(',')==='assetBase,callback,callers,draft,scheduler,update' &&
  [rule.scheduler,rule.update,rule.draft].every(v=>typeof v==='string' && /^[\w.$<>]*:\d+:\d+$/.test(v)) &&
  Array.isArray(rule.callers) && rule.callers.length===1 && typeof rule.callers[0]==='string' &&
  /^\d+$/.test(rule.callers[0]) && typeof rule.callback==='string' &&
  /^\(\)=>\{(?:[\w$]+\.[\w$]+=void 0;)?[\w$]+\([\w$,]+\)\}$/.test(rule.callback) &&
  !chrome.has(signatureId({assetBase:rule.assetBase,scheduler:rule.scheduler,update:rule.update,
    draft:rule.draft,callers:rule.callers,callback:rule.callback}));

// A changed editor must never be cleared automatically or reported as a clean capture.
export function captureStatus(status,removed){
  return status==='needs-independent-review' && removed!==true ? 'cleanup-unconfirmed' : status;
}

// A capture identifies a reviewed rule. It is never executable input or an approval.
export function capturedSignature(report,expected) {
  const row=report?.signatures?.[0];
  if(report?.engine!=='firefox' || report.source!=='attended' || report.eligible!==false ||
    report.status!=='needs-independent-review' || report.accountConfirmed!==true ||
    report.route!=='https://gemini.google.com/app' || !digest(report.archive) || !digest(report.fingerprint) ||
    typeof report.browserVersion!=='string' || !/^\d+(?:\.\d+){1,4}$/.test(report.browserVersion) ||
    !['browserVersion','version','archive','fingerprint'].every(k=>report[k]===expected[k]) ||
    !Array.isArray(report.signatures) || report.signatures.length!==1 || !geckoRule(row?.rule) ||
    row.signature!==signatureId(row.rule) || row.build!==buildId(report.fingerprint,row.signature) ||
    !Number.isSafeInteger(report.commits) || report.commits<2 || report.lateCommits!==report.commits ||
    !Number.isSafeInteger(report.lateDelayMs) || report.lateDelayMs<3000 || report.removed!==true)
    return null;
  return row.signature;
}

export function geckoEvidence(binding) {
  const {review,signatures}=binding;
  const rows=review?.builds, captures=review?.captures, install=review?.install;
  if(!Array.isArray(rows) || !Array.isArray(captures) || !signatures.length ||
    rows.length!==signatures.length || captures.length!==signatures.length ||
    !digest(install?.installed) || install.version!==review.version || install.archive!==review.archive)return false;
  const ids=new Set(signatures.map(signatureId));
  if(ids.size!==signatures.length)return false;
  const expected={...review,browserVersion:install.browserVersion};
  for(const capture of captures)if(!ids.delete(capturedSignature(capture,expected)))return false;
  const measured=new Set(signatures.map(signatureId));
  return rows.every(row=>row && measured.delete(row.signature) &&
    row.build===buildId(review.fingerprint,row.signature) &&
    [row,row.normal,row.rapid].every(run=>run?.engine==='firefox' && run.source==='live' &&
      run.install==='unmodified' && run.installed===install.installed && run.archive===review.archive &&
      run.version===review.version && run.fingerprint===review.fingerprint &&
      run.browserVersion===install.browserVersion && run.signature===row.signature && run.build===row.build));
}
