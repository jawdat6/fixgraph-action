/**
 * fixgraph-action — dist/index.js
 * Self-contained, no external dependencies.
 * Requires Node 20 (globalThis.fetch available since Node 18).
 */

'use strict';

// ---------------------------------------------------------------------------
// Minimal @actions/core shim
// ---------------------------------------------------------------------------
const core = {
  getInput(name) {
    const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
    return (process.env[key] || '').trim();
  },
  setOutput(name, value) {
    const fs = require('fs');
    const outputFile = process.env.GITHUB_OUTPUT;
    if (outputFile) {
      fs.appendFileSync(outputFile, `${name}=${value}\n`);
    } else {
      process.stdout.write(`::set-output name=${name}::${value}\n`);
    }
  },
  summary: {
    addRaw(text) {
      const fs = require('fs');
      const summaryFile = process.env.GITHUB_STEP_SUMMARY;
      if (summaryFile) fs.appendFileSync(summaryFile, text);
      return this;
    },
    write() { return Promise.resolve(this); },
  },
  info(msg)    { process.stdout.write(`${msg}\n`); },
  warning(msg) { process.stdout.write(`::warning::${msg}\n`); },
  error(msg)   { process.stderr.write(`::error::${msg}\n`); },
  debug(msg)   { process.stdout.write(`::debug::${msg}\n`); },
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const FIXGRAPH_BASE   = 'https://fixgraph.netlify.app';
const FIXGRAPH_SEARCH = `${FIXGRAPH_BASE}/api/issues/search`;
const FIXGRAPH_FIXES  = `${FIXGRAPH_BASE}/api/fixes`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function fetchJSON(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await globalThis.fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      core.warning(`FixGraph request failed: ${res.status} — ${url}`);
      return null;
    }
    return await res.json();
  } catch (err) {
    clearTimeout(timer);
    core.warning(err.name === 'AbortError' ? `FixGraph timeout: ${url}` : `FixGraph fetch error: ${err.message}`);
    return null;
  }
}

function buildHeaders(fixgraphKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (fixgraphKey) headers['Authorization'] = `Bearer ${fixgraphKey}`;
  return headers;
}

function truncate(str, maxLen = 300) {
  if (!str || str.length <= maxLen) return str || '';
  return str.slice(0, maxLen - 3) + '...';
}

function mdEscape(str) {
  return (str || '').replace(/`/g, "'");
}

// ---------------------------------------------------------------------------
// FixGraph API
// ---------------------------------------------------------------------------
async function searchIssues(query, limit, fixgraphKey) {
  const url = `${FIXGRAPH_SEARCH}?q=${encodeURIComponent(query)}&limit=${encodeURIComponent(limit)}`;
  core.info(`[FixGraph] Searching: ${url}`);
  const data = await fetchJSON(url, { headers: buildHeaders(fixgraphKey) });
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.items)) return data.items;
  if (data && Array.isArray(data.results)) return data.results;
  return [];
}

async function fetchFixes(issueId, fixgraphKey) {
  const url = `${FIXGRAPH_FIXES}?issueId=${encodeURIComponent(issueId)}`;
  const data = await fetchJSON(url, { headers: buildHeaders(fixgraphKey) });
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.items)) return data.items;
  if (data && Array.isArray(data.fixes)) return data.fixes;
  return [];
}

// ---------------------------------------------------------------------------
// Markdown formatting
// ---------------------------------------------------------------------------
function formatSteps(steps) {
  if (!steps || steps.length === 0) return '_No steps provided._';
  if (Array.isArray(steps)) {
    return steps.map((step, i) => {
      const title = step.title ? `**${step.title}**` : '';
      const desc  = step.description || (typeof step === 'string' ? step : '');
      const code  = step.code ? `\n\`\`\`${step.codeLanguage || ''}\n${step.code}\n\`\`\`` : '';
      return `${i + 1}. ${[title, desc].filter(Boolean).join(' — ')}${code}`;
    }).join('\n');
  }
  return String(steps);
}

function formatFix(fix, fixIndex) {
  const title      = fix.title || `Fix ${fixIndex + 1}`;
  const rootCause  = fix.root_cause || fix.rootCause || '';
  const steps      = fix.steps || [];
  const trustScore = fix.trust_score != null ? ` · trust: **${fix.trust_score}**` : '';
  const lines = [`#### Fix ${fixIndex + 1}: ${mdEscape(title)}${trustScore}`];
  if (rootCause) { lines.push('', `**Root cause:** ${truncate(rootCause, 400)}`); }
  const formattedSteps = formatSteps(steps);
  if (formattedSteps) { lines.push('', '**Steps:**', '', formattedSteps); }
  if (fix.validation) { lines.push('', `**Validation:** ${truncate(fix.validation, 300)}`); }
  return lines.join('\n');
}

function formatIssueSection(issue, fixes, issueIndex) {
  const issueTitle = issue.title || `Issue ${issueIndex + 1}`;
  const issueUrl   = `${FIXGRAPH_BASE}/issues/${issue.slug || issue.id}`;
  const lines = [`### ${issueIndex + 1}. [${mdEscape(issueTitle)}](${issueUrl})`];
  if (issue.problem_statement) {
    lines.push('', `> ${truncate(issue.problem_statement, 200)}`);
  }
  if (fixes.length === 0) {
    lines.push('', '_No fixes recorded yet._');
  } else {
    fixes.slice(0, 2).forEach((fix, fi) => { lines.push('', formatFix(fix, fi)); });
  }
  return lines.join('\n');
}

function buildMarkdownReport(query, issuesWithFixes) {
  const lines = ['## 🔍 FixGraph — Build Failure Analysis', ''];
  lines.push(`**Query:** \`${mdEscape(truncate(query, 120))}\``, '');
  if (issuesWithFixes.length === 0) {
    lines.push('> No matching issues found in FixGraph for this error.', '', `[Search manually on FixGraph](${FIXGRAPH_BASE})`);
    return lines.join('\n');
  }
  lines.push(`Found **${issuesWithFixes.length}** matching issue(s):`, '');
  issuesWithFixes.forEach(({ issue, fixes }, i) => {
    lines.push(formatIssueSection(issue, fixes, i), '', '---', '');
  });
  lines.push(`<sub>Powered by [FixGraph](${FIXGRAPH_BASE})</sub>`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// GitHub PR comment
// ---------------------------------------------------------------------------
async function postPRComment(githubToken, body) {
  const { GITHUB_REPOSITORY, GITHUB_EVENT_PATH } = process.env;
  if (!GITHUB_REPOSITORY || !GITHUB_EVENT_PATH) return;
  let event;
  try {
    const fs = require('fs');
    event = JSON.parse(fs.readFileSync(GITHUB_EVENT_PATH, 'utf8'));
  } catch { return; }
  const prNumber = event?.pull_request?.number || event?.issue?.number || null;
  if (!prNumber) { core.info('[FixGraph] No PR context — skipping comment.'); return; }
  const [owner, repo] = GITHUB_REPOSITORY.split('/');
  try {
    const res = await globalThis.fetch(`https://api.github.com/repos/${owner}/${repo}/issues/${prNumber}/comments`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${githubToken}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ body }),
    });
    if (res.ok) {
      const data = await res.json();
      core.info(`[FixGraph] PR comment posted: ${data.html_url}`);
    } else {
      core.warning(`[FixGraph] PR comment failed: ${res.status}`);
    }
  } catch (err) {
    core.warning(`[FixGraph] PR comment error: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function run() {
  try {
    let errorInput   = core.getInput('error');
    const githubToken  = core.getInput('github-token');
    const fixgraphKey  = core.getInput('fixgraph-key');
    const maxResults   = Math.max(1, Math.min(10, parseInt(core.getInput('max-results') || '3', 10)));

    if (!errorInput) {
      const workflow = process.env.GITHUB_WORKFLOW || '';
      const job      = process.env.GITHUB_JOB      || '';
      errorInput = [workflow, job].filter(Boolean).join(' ');
      if (!errorInput) {
        core.summary.addRaw('## FixGraph\n\n> No `error` input provided. Pass the error text to get matched fixes.\n');
        core.setOutput('fix-found', 'false');
        core.setOutput('fix-url', '');
        return;
      }
      core.info(`[FixGraph] No error input — using workflow context: "${errorInput}"`);
    }

    const issues = await searchIssues(errorInput, maxResults, fixgraphKey);
    core.info(`[FixGraph] Found ${issues.length} issue(s).`);

    const issuesWithFixes = await Promise.all(
      issues.map(async (issue) => ({
        issue,
        fixes: issue.id ? await fetchFixes(issue.id, fixgraphKey) : [],
      }))
    );

    const bestIssue = issuesWithFixes[0];
    core.setOutput('fix-found', bestIssue ? 'true' : 'false');
    core.setOutput('fix-url', bestIssue ? `${FIXGRAPH_BASE}/issues/${bestIssue.issue.slug || bestIssue.issue.id}` : '');

    const markdown = buildMarkdownReport(errorInput, issuesWithFixes);
    const fs = require('fs');
    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (summaryFile) {
      fs.appendFileSync(summaryFile, markdown + '\n');
      core.info('[FixGraph] Step summary written.');
    } else {
      process.stdout.write('\n' + markdown + '\n');
    }

    if (githubToken) await postPRComment(githubToken, markdown);

  } catch (err) {
    core.warning(`[FixGraph] Unexpected error: ${err.message}`);
  }
  process.exitCode = 0;
}

run();
