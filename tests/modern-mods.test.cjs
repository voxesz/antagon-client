const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { zipSync } = require('fflate');
const {
  resolveMods,
  installMods,
  installCompanion,
  installInventoryCompanion,
  installBot,
  installShaders,
  modernOptions,
} = require('../electron/modern-mods.cjs');

const version = (project, id = project, extra = {}) => ({
  project_id: project,
  id,
  name: project,
  version_number: id,
  version_type: 'release',
  game_versions: ['26.3'],
  loaders: ['fabric'],
  dependencies: [],
  ...extra,
});
function catalog(overrides = {}) {
  const data = {
    iris: [
      version('iris', 'iris-release', { dependencies: [{ dependency_type: 'required', version_id: 'sodium-pinned' }] }),
    ],
    sodium: [version('sodium', 'sodium-beta', { version_type: 'beta' }), version('sodium', 'sodium-pinned')],
    'fabric-api': [version('fabric-api')],
    lithium: [version('lithium')],
    'ferrite-core': [version('ferrite-core')],
    essential: [
      version('essential', 'essential-beta', { version_type: 'beta' }),
      version('essential', 'essential-stable'),
    ],
    'xaeros-minimap': [version('xaeros-minimap')],
    'xaeros-world-map': [version('xaeros-world-map')],
    litematica: [
      version('litematica', 'litematica-stable', {
        dependencies: [{ dependency_type: 'required', project_id: 'malilib' }],
      }),
    ],
    malilib: [version('malilib', 'malilib-beta', { version_type: 'beta' }), version('malilib', 'malilib-stable')],
    ...overrides,
  };
  return async (url) => {
    const parts = new URL(url).pathname.split('/');
    if (parts[2] === 'version') return version('sodium', 'sodium-pinned');
    return data[parts[3]] || [];
  };
}
test('Iris selects its required Sodium instead of the latest incompatible beta', async () => {
  const mods = await resolveMods('26.3', catalog());
  assert.equal(mods.find((mod) => mod.project_id === 'sodium').id, 'sodium-pinned');
  assert.equal(mods.find((mod) => mod.project_id === 'essential').id, 'essential-stable');
  assert.equal(mods.length, 10);
});
test('client-side map and Litematica include the stable MaLiLib dependency', async () => {
  const mods = await resolveMods('26.3', catalog());
  assert.ok(mods.some((mod) => mod.project_id === 'xaeros-minimap'));
  assert.ok(mods.some((mod) => mod.project_id === 'xaeros-world-map'));
  assert.equal(mods.find((mod) => mod.project_id === 'litematica').id, 'litematica-stable');
  assert.equal(mods.find((mod) => mod.project_id === 'malilib').id, 'malilib-stable');
  await assert.rejects(resolveMods('26.3', catalog({ 'xaeros-minimap': [] })), /xaeros-minimap/);
  await assert.rejects(resolveMods('26.3', catalog({ 'xaeros-world-map': [] })), /xaeros-world-map/);
  await assert.rejects(resolveMods('26.3', catalog({ litematica: [] })), /litematica/);
  await assert.rejects(
    resolveMods('26.3', catalog({ malilib: [version('malilib', 'wrong', { game_versions: ['26.2'] })] })),
    /malilib/,
  );
});
test('world map starts on J without replacing saved controls or duplicating options', () => {
  const original = 'fullscreen:false\nkey_key.forward:key.keyboard.w';
  const configured = modernOptions(original);
  assert.equal(configured, original + '\nkey_gui.xaero_open_map:key.keyboard.j\n');
  assert.equal(modernOptions(configured), configured);
  for (const key of ['key.keyboard.k', 'key.keyboard.unknown', 'key.keyboard.m']) {
    const custom = `fullscreen:true\r\nkey_gui.xaero_open_map:${key}\r\n`;
    assert.equal(modernOptions(custom), custom);
  }
  assert.equal(modernOptions(''), 'key_gui.xaero_open_map:key.keyboard.j\n');
});
test('a missing Iris release or failed dependency stops preparation', async () => {
  await assert.rejects(resolveMods('26.3', catalog({ iris: [] })), /iris/);
  await assert.rejects(resolveMods('26.3', catalog({ essential: [] })), /essential/);
  const get = catalog();
  await assert.rejects(
    resolveMods('26.3', async (url) => {
      if (url.includes('/v2/version/')) throw Error('Download indisponível');
      return get(url);
    }),
    /Download indisponível/,
  );
});
test('a dependency for another game version is rejected', async () => {
  const get = catalog();
  await assert.rejects(
    resolveMods('26.3', async (url) =>
      url.includes('/v2/version/') ? version('sodium', 'wrong', { game_versions: ['26.2'] }) : get(url),
    ),
    /incompatível/,
  );
});
test('an update replaces duplicate managed mods and preserves custom mods', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'antagon-mods-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'mods'));
  const jar = (id) => zipSync({ 'fabric.mod.json': Buffer.from(JSON.stringify({ id })) });
  await fs.writeFile(path.join(root, 'mods/renamed-old-sodium.jar'), jar('sodium'));
  await fs.writeFile(path.join(root, 'mods/custom.jar'), jar('custom'));
  const mod = version('sodium', 'new', {
    files: [{ filename: 'sodium-new.jar', url: 'https://cdn.modrinth.com/new.jar', hashes: { sha1: 'hash' } }],
  });
  await installMods(root, [mod], async (url, target) => fs.writeFile(target, jar('sodium')));
  assert.deepEqual((await fs.readdir(path.join(root, 'mods'))).sort(), ['custom.jar', 'sodium-new.jar']);
  assert.equal((await fs.readdir(path.join(root, 'antagon-mod-backups'))).length, 1);
  const before = await fs.readFile(path.join(root, 'mods/sodium-new.jar'));
  await assert.rejects(
    installMods(root, [mod], async () => {
      throw Error('download failed');
    }),
    /download failed/,
  );
  assert.deepEqual(await fs.readFile(path.join(root, 'mods/sodium-new.jar')), before);
});

test('bundled Fabric companion updates renamed copies without touching third-party mods', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'antagon-companion-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const game = path.join(root, 'game');
  const assets = path.join(root, 'assets');
  await fs.mkdir(path.join(game, 'mods'), { recursive: true });
  await fs.mkdir(assets);
  const jar = (id, version) => zipSync({ 'fabric.mod.json': Buffer.from(JSON.stringify({ id, version })) });
  const update = jar('antagon_modern', 'new');
  await fs.writeFile(path.join(game, 'mods/renamed-antagon.jar'), jar('antagon_modern', 'old'));
  await fs.writeFile(path.join(game, 'mods/essential.jar'), jar('essential', '1.5.1'));
  await fs.writeFile(path.join(assets, 'antagon-modern-26.3.jar'), update);
  assert.equal(await installCompanion(game, assets, '26.3'), 'antagon-modern-26.3.jar');
  assert.deepEqual((await fs.readdir(path.join(game, 'mods'))).sort(), ['antagon-modern-26.3.jar', 'essential.jar']);
  assert.deepEqual(await fs.readFile(path.join(game, 'mods/antagon-modern-26.3.jar')), Buffer.from(update));
  await assert.rejects(installCompanion(game, assets, '26.4'), /Atualize o launcher/);
  await assert.rejects(installCompanion(game, assets, '../../elsewhere'), /inválida/);
});

test('Inventory installs with the real opaque Modrinth Fabric API project ID', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'antagon-inventory-dependencies-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const game = path.join(root, 'game');
  const assets = path.join(root, 'assets');
  await fs.mkdir(assets);
  const bytes = zipSync({
    'fabric.mod.json': Buffer.from(JSON.stringify({
      id: 'antagon_inventory', version: '1.2.0', environment: 'client',
      depends: { fabricloader: '>=0.20.1', 'fabric-api': '>=0.165.0' },
    })),
  });
  await fs.writeFile(path.join(assets, 'antagon-inventory-26.3.jar'), bytes);
  const api = { project: 'P7dR8mSH', id: 'fabric-api', version: '0.165.0+26.3', file: 'fabric-api.jar' };
  const filename = await installInventoryCompanion(game, assets, '26.3', '0.20.1', [api]);
  assert.equal(filename, 'antagon-inventory-26.3.jar');
  assert.deepEqual(await fs.readFile(path.join(game, 'mods', filename)), Buffer.from(bytes));
  // Repeat from the installed state to cover the launcher's cached preparation path.
  assert.equal(await installInventoryCompanion(game, assets, '26.3', '0.20.2', [api]), filename);
  await assert.rejects(installInventoryCompanion(game, assets, '26.3', '0.20.1', []), /Fabric API não foi preparado/);
  await assert.rejects(
    installInventoryCompanion(game, assets, '26.3', '0.20.1', [{ ...api, id: 'another-mod', project: 'fabric-api' }]),
    /Fabric API não foi preparado/,
  );
  await assert.rejects(
    installInventoryCompanion(game, assets, '26.3', '0.20.1', [{ ...api, version: '0.164.0+26.3' }]),
    /requer Fabric API 0.165.0/,
  );
  await assert.rejects(installInventoryCompanion(game, assets, '26.3', '0.19.5', [api]), /requer Fabric Loader 0.20.1/);
  assert.deepEqual(await fs.readFile(path.join(game, 'mods', filename)), Buffer.from(bytes));
});

test('bot is installed only when allowed and replaces other Baritone copies', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'antagon-bot-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const game = path.join(root, 'game');
  const assets = path.join(root, 'assets');
  const mods = path.join(game, 'mods');
  await fs.mkdir(mods, { recursive: true });
  await fs.mkdir(assets);
  const jar = (id) => zipSync({ 'fabric.mod.json': Buffer.from(JSON.stringify({ id })) });
  await fs.writeFile(path.join(assets, 'baritone-26.3.jar'), jar('baritone'));
  await fs.writeFile(path.join(mods, 'baritone-manual.jar'), jar('baritone'));
  await fs.writeFile(path.join(mods, 'essential.jar'), jar('essential'));

  await installBot(game, assets, '26.3', false);
  assert.deepEqual((await fs.readdir(mods)).sort(), ['baritone-manual.jar', 'essential.jar']);

  await installBot(game, assets, '26.3', true);
  assert.deepEqual((await fs.readdir(mods)).sort(), ['baritone-26.3.jar', 'essential.jar']);
  assert.equal((await fs.readdir(path.join(game, 'antagon-mod-backups'))).length, 1);

  await installBot(game, assets, '26.4', true);
  assert.deepEqual((await fs.readdir(mods)).sort(), ['baritone-26.3.jar', 'essential.jar']);

  await installBot(game, assets, '26.3', false);
  assert.deepEqual(await fs.readdir(mods), ['essential.jar']);
});

test('offers shader packs once, skips broken entries and survives Modrinth errors', async () => {
  const game = await fs.mkdtemp(path.join(os.tmpdir(), 'antagon-shaders-'));
  const pack = (name, extra = {}) => [
    { version_type: 'release', files: [{ primary: true, filename: name, url: `https://cdn/${name}`, hashes: { sha1: 'a'.repeat(40) } }], ...extra },
  ];
  const urls = [];
  let fail = true;
  const getJSON = async (url) => {
    urls.push(url);
    if (url.includes('miniature-shader') && fail) throw Error('offline');
    if (url.includes('bsl-shaders')) return pack('../evil.zip');
    return pack(url.includes('complementary') ? 'Complementary.zip' : 'Miniature.zip');
  };
  const download = async (url, file) => fs.writeFile(file, url);
  await installShaders(game, '1.8.9', 'optifine', getJSON, download, 'win32');
  const folder = path.join(game, 'shaderpacks');
  assert.deepEqual((await fs.readdir(folder)).sort(), ['.antagon-shaders.json', 'Complementary.zip']);
  assert.match(urls[0], /loaders=%5B%22optifine%22%5D/);

  await fs.rm(path.join(folder, 'Complementary.zip'));
  fail = false;
  urls.length = 0;
  await installShaders(game, '1.8.9', 'optifine', getJSON, download, 'win32');
  assert.deepEqual((await fs.readdir(folder)).sort(), ['.antagon-shaders.json', 'Miniature.zip']);
  assert.ok(!urls.some((url) => url.includes('complementary')));

  const mac = await fs.mkdtemp(path.join(os.tmpdir(), 'antagon-shaders-mac-'));
  urls.length = 0;
  await installShaders(mac, '1.8.9', 'optifine', getJSON, download, 'darwin');
  assert.ok(urls.length === 1 && urls[0].includes('miniature-shader'));
});
