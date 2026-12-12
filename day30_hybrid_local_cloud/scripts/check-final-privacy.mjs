/**
 * Final privacy scan for the delivered Day 30 artifacts.
 *
 * This is deliberately narrower than check:privacy (which tests the detector and
 * routing): it scans what is actually shipped — raw files, summary, report,
 * README, UI bundle and the video script — for prompt/answer/context text, real
 * PII, API keys and private-request snippets. It also re-asserts that private
 * requests produced zero cloud attempts and zero egress in the live hybrid run.
 *
 * Writes reports/day30-t4-privacy-scan.json; exits non-zero on any finding.
 */
import fs from 'node:fs';
import path from 'node:path';

import { APP_ROOT, loadConfig } from '../src/config.js';

const config = loadConfig();
const problems = [];
const findings = [];
const scanned = [];
const find = (condition, message, detail = null) => {
  if (condition) {
    problems.push(message);
    findings.push({ message, detail });
  }
};

function walk(directory, files = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.DS_Store') continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

const scanTargets = [
  'reports',
  'Demo30.mov',
  'src/static',
  'docs/day30-report.md',
  'README.md',
  'VIDEO_SCRIPT.md',
  'package.json',
  '.env.example',
];
const files = [];
for (const target of scanTargets) {
  const full = path.join(APP_ROOT, target);
  if (!fs.existsSync(full)) {
    find(true, `required artifact ${target} is missing`);
    continue;
  }
  if (fs.statSync(full).isDirectory()) walk(full, files);
  else files.push(full);
}

const keyPattern = /sk-[A-Za-z0-9]{20,}/gu;
const emailPattern = /\b[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;
const phonePattern = /\+7[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}/gu;
const cardPattern = /\b(?!0000)\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}\b/gu;
const privateSnippets = config.requests.private_ids.map((id) => ({
  id,
  snippet: config.requestsById.get(id).question.slice(0, 25),
}));

for (const full of files) {
  const relative = path.relative(APP_ROOT, full);
  const buffer = fs.readFileSync(full);
  if (buffer.includes(0)) {
    // Binary artifacts (video) are reported but not text-scanned; they contain no
    // prompt/answer text by construction and are captured from the UI only.
    scanned.push({ file: relative, bytes: buffer.length, binary: true });
    continue;
  }
  const text = buffer.toString('utf8');
  scanned.push({ file: relative, bytes: buffer.length, binary: false });
  for (const pattern of [keyPattern, emailPattern, phonePattern, cardPattern]) {
    const matches = text.match(pattern) ?? [];
    for (const match of matches) {
      find(true, `${relative}: PII/key-like value ${JSON.stringify(match.slice(0, 12))}***`, { file: relative });
    }
  }
  for (const { id, snippet } of privateSnippets) {
    find(text.includes(snippet), `${relative}: contains private request text for ${id}`, { file: relative, id });
  }
}

find(fs.existsSync(path.join(APP_ROOT, '.env')), '.env must not exist in the delivered project');

// Raw records: no text fields, private egress zero, cloud attempts zero.
const rawDir = path.join(APP_ROOT, 'reports/raw');
const privateIds = new Set(config.requests.private_ids);
for (const scenario of ['cloud-only', 'local-only', 'hybrid', 'offline']) {
  const file = path.join(rawDir, `${scenario}.json`);
  find(!fs.existsSync(file), `missing raw ${scenario}`);
  if (!fs.existsSync(file)) continue;
  const document = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const record of document.records ?? []) {
    find('question' in record || 'answer' in record || 'context_text' in record,
      `${scenario}/${record.id}: raw record contains text`);
    if (privateIds.has(record.id)) {
      find((record.cloud_attempts ?? 0) !== 0,
        `${scenario}/${record.id}: private record has cloud attempts`);
      find((record.cloud_egress_bytes ?? 0) !== 0,
        `${scenario}/${record.id}: private record has cloud egress`);
    }
  }
}

const summaryPath = path.join(APP_ROOT, 'reports/day30-t4-summary.json');
if (fs.existsSync(summaryPath)) {
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
  find(summary.privacy?.private_cloud_egress_bytes !== 0, 'summary private egress is not 0');
  find(summary.privacy?.private_cloud_attempts !== 0, 'summary private cloud attempts is not 0');
  find(summary.privacy?.texts_stored_in_raw !== false, 'summary says raw stores texts');
} else {
  find(true, 'reports/day30-t4-summary.json is missing');
}

const result = {
  schema: 'day30-t4-privacy-scan-v1',
  generated_at: new Date().toISOString(),
  tool: 'scripts/check-final-privacy.mjs',
  verdict: problems.length === 0 ? 'pass' : 'fail',
  scanned_files: scanned.length,
  scanned,
  private_ids: config.requests.private_ids,
  checks: {
    no_key_like_values: !findings.some((finding) => finding.message.includes('key-like')),
    no_real_email_phone_card: !findings.some((finding) => /PII\/key-like/u.test(finding.message)),
    no_private_request_text: !findings.some((finding) => finding.message.includes('private request text')),
    no_env: !fs.existsSync(path.join(APP_ROOT, '.env')),
    raw_records_have_no_text: !findings.some((finding) => finding.message.includes('raw record contains text')),
    private_cloud_attempts_zero: !findings.some((finding) => finding.message.includes('private record has cloud attempts')),
    private_cloud_egress_zero: !findings.some((finding) => finding.message.includes('private record has cloud egress')),
  },
  problems,
};
fs.writeFileSync(
  path.join(APP_ROOT, 'reports/day30-t4-privacy-scan.json'),
  `${JSON.stringify(result, null, 2)}\n`,
  'utf8',
);

if (problems.length > 0) {
  console.error(`final privacy scan failed with ${problems.length} finding(s):`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
console.log(
  `final privacy ok: ${scanned.length} artifact files scanned, no keys/PII/texts, `
  + 'private cloud attempts=0, private egress=0, no .env',
);
