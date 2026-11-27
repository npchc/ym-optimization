import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist', 'ym-optimization');

const appData = process.env.APPDATA;
if (!appData) {
    console.error('APPDATA environment variable is not set.');
    process.exit(1);
}

const addonsBase = process.env.PULSESYNC_ADDONS_DIR || path.join(appData, 'PulseSync', 'addons');
const targetDir = path.join(addonsBase, 'ym-optimization');

if (!fs.existsSync(distDir)) {
    console.error(`Build directory not found: ${distDir}. Run "npm run build" first.`);
    process.exit(1);
}

const resetSettings = process.argv.includes('--reset-settings');
const existingSettingsPath = path.join(targetDir, 'pulsesync.settings.json');
let preservedSettings = null;
if (!resetSettings && fs.existsSync(existingSettingsPath)) {
    preservedSettings = fs.readFileSync(existingSettingsPath, 'utf8');
}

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

copyRecursive(distDir, targetDir);

if (preservedSettings !== null) {
    // Merge new default keys while preserving existing user choices
    try {
        const defaults = JSON.parse(fs.readFileSync(path.join(distDir, 'pulsesync.settings.json'), 'utf8'));
        const user = JSON.parse(preservedSettings);
        const merged = { ...defaults, ...user };
        fs.writeFileSync(existingSettingsPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
        console.log('Merged existing user pulsesync.settings.json with new defaults');
    } catch {
        fs.writeFileSync(existingSettingsPath, preservedSettings, 'utf8');
        console.log('Preserved existing user pulsesync.settings.json');
    }
}

console.log(`Installed addon -> ${targetDir}`);
