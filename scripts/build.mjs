import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const addonDir = path.join(rootDir, 'addon');
const srcDir = path.join(rootDir, 'src');
const outDir = path.join(rootDir, 'dist', 'ym-optimization');

const CORE_INJECT_MARKER = '/* @INJECT_CORE */';

function bundleScript() {
    const coreSrc = fs.readFileSync(path.join(srcDir, 'core.js'), 'utf8');
    const runtimeSrc = fs.readFileSync(path.join(srcDir, 'script.js'), 'utf8');

    if (!runtimeSrc.includes(CORE_INJECT_MARKER)) {
        throw new Error(`src/script.js is missing ${CORE_INJECT_MARKER} marker`);
    }

    const strippedCore = coreSrc
        .replace(/^export\s+(?=(?:const|let|var|function|class)\b)/gm, '')
        .trimEnd();

    const indentedCore = strippedCore
        .split(/\r?\n/)
        .map(line => (line.length > 0 ? `    ${line}` : ''))
        .join('\n');

    return runtimeSrc.replace(CORE_INJECT_MARKER, indentedCore);
}

const distRoot = path.join(rootDir, 'dist');
if (fs.existsSync(distRoot)) {
    for (const entry of fs.readdirSync(distRoot)) {
        if (entry === 'ym-optimization' || entry === 'ym-turbo-boost' || entry.endsWith('.pext')) {
            fs.rmSync(path.join(distRoot, entry), { recursive: true, force: true });
        }
    }
}
fs.cpSync(addonDir, outDir, { recursive: true });

const outScriptPath = path.join(outDir, 'script.js');
fs.writeFileSync(outScriptPath, bundleScript(), 'utf8');
fs.copyFileSync(path.join(srcDir, 'script.css'), path.join(outDir, 'script.css'));

// Verify syntax of assembled addon bundle
execFileSync(process.execPath, ['--check', outScriptPath], { stdio: 'pipe' });

const licensePath = path.join(rootDir, 'LICENSE');
if (fs.existsSync(licensePath)) {
    fs.copyFileSync(licensePath, path.join(outDir, 'LICENSE'));
}

// Validate JSON manifests & required Store fields
const metadata = JSON.parse(fs.readFileSync(path.join(outDir, 'metadata.json'), 'utf8'));
JSON.parse(fs.readFileSync(path.join(outDir, 'handleEvents.json'), 'utf8'));
JSON.parse(fs.readFileSync(path.join(outDir, 'pulsesync.settings.json'), 'utf8'));

for (const field of ['id', 'name', 'version', 'author', 'type', 'script', 'css']) {
    if (!metadata[field]) {
        throw new Error(`metadata.json is missing required field: ${field}`);
    }
}

console.log(`Built addon ${metadata.name} v${metadata.version} -> ${outDir}`);
