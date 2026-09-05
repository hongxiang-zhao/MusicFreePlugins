const fs = require('fs/promises');
const path = require('path');

const root = path.resolve(__dirname, '..');
const rawBase = 'https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/';
const targets = [
    { folder: 'bilibili', name: 'bilibili' },
    { folder: 'youtube', name: 'Youtube' },
];

// Read literal metadata only: generating subscriptions must not execute plugins.
async function readMetadata(relativePath, expectedName) {
    const source = await fs.readFile(path.join(root, relativePath), 'utf8');
    const exported = source.match(/module\.exports\s*=\s*\{([\s\S]*)$/);
    if (!exported) throw new Error(relativePath + ': module.exports object missing');
    function literal(key) {
        const pattern = new RegExp('^\\s*' + key + ':\\s*([\'\"])([^\'\"\\r\\n]+)\\1\\s*,?\\s*$', 'gm');
        const matches = Array.from(exported[1].matchAll(pattern));
        if (matches.length !== 1) {
            throw new Error(relativePath + ': expected one literal ' + key);
        }
        return matches[0][2];
    }
    const name = literal('platform');
    const version = literal('version');
    const url = literal('srcUrl');
    if (name !== expectedName) throw new Error(relativePath + ': unexpected platform ' + name);
    if (url !== rawBase + relativePath) {
        throw new Error(relativePath + ': srcUrl must point to this file in the user fork');
    }
    return { name, url, version };
}

async function run() {
    const android = JSON.parse(await fs.readFile(path.join(root, 'plugins.json'), 'utf8'));
    if (!android || !Array.isArray(android.plugins)) {
        throw new Error('plugins.json: plugins array missing');
    }

    // Keep the existing Android subscription list and all unrelated entries intact.
    // In particular, do not publish other dist directories merely because they exist.
    for (const target of targets) {
        const matches = android.plugins.filter(item => item && item.name === target.name);
        if (matches.length !== 1) {
            throw new Error('plugins.json: expected one ' + target.name + ' entry');
        }
        const metadata = await readMetadata('dist/' + target.folder + '/index.js', target.name);
        android.plugins = android.plugins.map(item => item.name === target.name
            ? Object.assign({}, item, metadata) : item);
    }

    const ios = {
        desc: 'MusicFree iOS 插件订阅：仅适用于 iOS，请勿与安卓订阅混用。',
        plugins: [],
    };
    for (const target of targets) {
        ios.plugins.push(await readMetadata('ios/' + target.folder + '.js', target.name));
    }

    // Validate every source before changing any manifest.
    const androidJson = JSON.stringify(android, null, 2) + '\n';
    const iosJson = JSON.stringify(ios, null, 2) + '\n';
    await fs.mkdir(path.join(root, 'dist/_plugins'), { recursive: true });
    await fs.mkdir(path.join(root, 'ios'), { recursive: true });
    await fs.writeFile(path.join(root, 'plugins.json'), androidJson);
    await fs.writeFile(path.join(root, 'dist/_plugins/plugins.json'), androidJson);
    await fs.writeFile(path.join(root, 'ios/plugins.json'), iosJson);
    console.log('Generated Android (' + android.plugins.length + ') and iOS (' + ios.plugins.length + ') subscriptions.');
}

run().catch(error => {
    console.error('Subscription generation failed:', error.message);
    process.exitCode = 1;
});
