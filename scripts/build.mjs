import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const addonDir = path.join(rootDir, 'addon');
const srcDir = path.join(rootDir, 'src');
const outDir = path.join(rootDir, 'dist', 'ym-optimization');

function copyRecursive(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            copyRecursive(srcPath, destPath);
        } else {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

fs.rmSync(outDir, { recursive: true, force: true });
copyRecursive(addonDir, outDir);
fs.copyFileSync(path.join(srcDir, 'script.js'), path.join(outDir, 'script.js'));
fs.copyFileSync(path.join(srcDir, 'script.css'), path.join(outDir, 'script.css'));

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
