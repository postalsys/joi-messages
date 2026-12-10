// Has Codex review the translations in translations/*.po (npm run review:translations).
//
// Runs `codex exec` unattended with scripts/review-translations.prompt.md, which explains that the
// strings are Joi validation error templates, so Codex can work out the meaning of each message
// from its Joi code. Codex edits the msgstr values of the .po files and returns a structured
// report (scripts/review-translations.schema.json). It does not commit.
//
// The runner then checks that nothing but the .po files under review changed during the run,
// regenerates their .mo files, rebuilds and runs test/translations.test.ts. The edits are left in
// the working tree for a person to read and commit. Logs, the report and a copy of each catalog
// from before the run (for diffing) go to build/translation-review/<timestamp>/.
//
// Usage: node scripts/review-translations.js [--language fi ...] [--model M] [--profile P]
//                                            [--codex FILE] [--timeout-minutes N] [--dry-run]

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const gettextParser = require('gettext-parser');

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..');
const translationsDir = path.join(root, 'translations');

const say = message => process.stderr.write(`[review-translations] ${message}\n`);

class ReviewError extends Error {
    constructor(message, exitCode = 2) {
        super(message);
        this.exitCode = exitCode;
    }
}

function parseArgs(argv) {
    const options = { languages: [], codex: process.env.CODEX_BINARY || 'codex', timeout: 120 };
    const valued = { '--language': 'language', '--model': 'model', '--profile': 'profile', '--codex': 'codex', '--timeout-minutes': 'timeout' };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--dry-run') {
            options.dryRun = true;
            continue;
        }
        const key = valued[arg];
        if (!key || !argv[i + 1] || argv[i + 1].startsWith('--')) {
            throw new ReviewError(`Unknown option or missing value: ${arg}`);
        }
        const value = argv[++i];
        if (key === 'language') {
            options.languages.push(value);
        } else {
            options[key] = value;
        }
    }
    options.timeout = Number(options.timeout);
    if (!Number.isFinite(options.timeout) || options.timeout <= 0) {
        throw new ReviewError('--timeout-minutes must be a positive number');
    }
    return options;
}

// language code (de) -> .po file name, for the languages to review
function selectLanguages(requested) {
    const list = JSON.parse(fs.readFileSync(path.join(translationsDir, 'translations.json'), 'utf8'));
    const files = new Map(Object.entries(list).map(([locale, file]) => [locale.split('_')[0], file]));
    for (const language of requested) {
        if (!files.has(language)) {
            throw new ReviewError(`Unknown language ${language}, translations.json has ${[...files.keys()].join(', ')}`);
        }
    }
    return requested.length ? new Map(requested.map(language => [language, files.get(language)])) : files;
}

function run(program, args, logFile) {
    const result = spawnSync(program, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (logFile) {
        fs.writeFileSync(logFile, (result.stdout || '') + (result.stderr || ''));
    }
    return result;
}

function changedPaths() {
    const status = run('git', ['status', '--porcelain', '-z', '--untracked-files=all']);
    if (status.status !== 0) {
        throw new ReviewError(`git status failed: ${status.stderr}`);
    }
    // NUL separated, unquoted. A rename or copy entry is followed by its source path.
    const entries = status.stdout.split('\0').filter(Boolean);
    const paths = [];
    for (let i = 0; i < entries.length; i++) {
        paths.push(entries[i].slice(3));
        if (/^[RC]/.test(entries[i])) {
            paths.push(entries[++i]);
        }
    }
    return paths;
}

function resolveCodex(codex) {
    if (codex === 'codex' && spawnSync('codex', ['--version']).error?.code === 'ENOENT') {
        const installed = path.join(os.homedir(), '.local', 'bin', 'codex');
        if (fs.existsSync(installed)) {
            return installed;
        }
    }
    return codex;
}

function codexArgs(options, runDir) {
    const args = ['--no-daemon', 'exec', '--approve-for-me', '--color', 'never', '--json', '-C', root];
    args.push('--output-schema', path.join(scriptDir, 'review-translations.schema.json'));
    args.push('-o', path.join(runDir, 'codex-result.json'));
    if (options.model) {
        args.push('--model', options.model);
    }
    if (options.profile) {
        args.push('--profile', options.profile);
    }
    return [...args, '-'];
}

function buildPrompt(languages) {
    const context = {
        repository: root,
        languages_to_review: Object.fromEntries([...languages].map(([language, file]) => [language, `translations/${file}`]))
    };
    return (
        fs.readFileSync(path.join(scriptDir, 'review-translations.prompt.md'), 'utf8') +
        '\n## Job context\n\n```json\n' +
        JSON.stringify(context, null, 4) +
        '\n```\n'
    );
}

function runCodex(codex, args, prompt, runDir, timeoutMinutes) {
    const events = fs.openSync(path.join(runDir, 'events.jsonl'), 'a');
    const errors = fs.openSync(path.join(runDir, 'codex-stderr.log'), 'a');
    return new Promise((resolve, reject) => {
        const child = spawn(codex, args, { cwd: root, stdio: ['pipe', events, errors] });
        const timer = setTimeout(
            () => {
                say('Time limit reached, stopping Codex');
                child.kill('SIGTERM');
            },
            timeoutMinutes * 60 * 1000
        );
        const heartbeat = setInterval(() => say('Codex is still reviewing, progress is in events.jsonl'), 60 * 1000);
        const finish = () => {
            clearTimeout(timer);
            clearInterval(heartbeat);
            fs.closeSync(events);
            fs.closeSync(errors);
        };
        child.once('error', err => {
            finish();
            reject(err);
        });
        child.once('close', (code, signal) => {
            finish();
            resolve({ code, signal });
        });
        child.stdin.end(prompt);
    });
}

// Hashes of the files git reports as changed, so work already in the tree is told apart from the
// edits made during the run. dist/ and build/ are gitignored and never listed.
function snapshot() {
    const files = new Map();
    for (const file of changedPaths()) {
        const full = path.join(root, file);
        files.set(file, fs.existsSync(full) && fs.statSync(full).isFile() ? crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') : null);
    }
    return files;
}

// Only the .po files under review may change during the run. Returns the ones that did.
function verifyChangedFiles(languages, before, catalogsBefore) {
    const allowed = new Set([...languages.values()].map(file => `translations/${file}`));
    const after = snapshot();
    const touched = [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file));
    const outside = touched.filter(file => !allowed.has(file));
    if (outside.length) {
        throw new ReviewError(`Codex changed files outside the catalogs under review: ${outside.join(', ')}. The edits were left in place.`, 4);
    }
    return [...allowed].filter(file => fs.readFileSync(path.join(root, file), 'utf8') !== catalogsBefore.get(file));
}

function compileMo(poFiles) {
    for (const poFile of poFiles) {
        const po = gettextParser.po.parse(fs.readFileSync(path.join(root, poFile)));
        fs.writeFileSync(path.join(root, poFile.replace(/\.po$/, '.mo')), gettextParser.mo.compile(po));
    }
}

function verifyCatalogs(runDir) {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    if (run(npm, ['run', 'build'], path.join(runDir, 'build.log')).status !== 0) {
        throw new ReviewError(`The build failed after the review, see ${path.join(runDir, 'build.log')}`, 4);
    }
    const test = run(process.execPath, ['--import', 'tsx', '--test', 'test/translations.test.ts'], path.join(runDir, 'test.log'));
    if (test.status !== 0) {
        throw new ReviewError(`test/translations.test.ts failed after the review, see ${path.join(runDir, 'test.log')}`, 4);
    }
}

async function review(options) {
    const languages = selectLanguages(options.languages);
    const before = snapshot();
    if (before.size) {
        say(`The working tree already has changes (${[...before.keys()].join(', ')}), only edits made during this run are checked`);
    }
    const codex = resolveCodex(options.codex);
    const runDir = path.join(root, 'build', 'translation-review', new Date().toISOString().replace(/[:.]/g, '-'));
    const args = codexArgs(options, runDir);
    if (options.dryRun) {
        return { status: 'dry_run', languages: [...languages.keys()], command: [codex, ...args] };
    }

    fs.mkdirSync(path.join(runDir, 'before'), { recursive: true });
    const catalogsBefore = new Map();
    for (const file of languages.values()) {
        fs.copyFileSync(path.join(translationsDir, file), path.join(runDir, 'before', file));
        catalogsBefore.set(`translations/${file}`, fs.readFileSync(path.join(translationsDir, file), 'utf8'));
    }
    const prompt = buildPrompt(languages);
    fs.writeFileSync(path.join(runDir, 'prompt.md'), prompt);
    say(`Reviewing ${[...languages.keys()].join(', ')} with Codex, logs in ${runDir}`);

    const ended = await runCodex(codex, args, prompt, runDir, options.timeout);
    if (ended.code !== 0) {
        throw new ReviewError(`Codex exited with ${ended.code ?? ended.signal}, see ${runDir}. Any edits were left in place.`, 3);
    }
    const report = JSON.parse(fs.readFileSync(path.join(runDir, 'codex-result.json'), 'utf8'));

    say('Verifying the edited catalogs');
    const changed = verifyChangedFiles(languages, before, catalogsBefore);
    compileMo(changed);
    verifyCatalogs(runDir);

    const result = { ...report, changed_files: changed, run_directory: runDir };
    fs.writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(result, null, 4) + '\n');
    if (report.status !== 'complete') {
        throw new ReviewError(`Codex did not complete the review: ${report.summary} ${JSON.stringify(report.unresolved)}`, 3);
    }
    return result;
}

try {
    const result = await review(parseArgs(process.argv.slice(2)));
    process.stdout.write(JSON.stringify(result, null, 4) + '\n');
} catch (err) {
    say(err.message);
    process.exitCode = err.exitCode || 2;
}
