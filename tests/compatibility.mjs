import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const [tarballArgument, astroVersion] = process.argv.slice(2);
if (!tarballArgument || !astroVersion) {
  throw new Error('Usage: node tests/compatibility.mjs <package.tgz> <astro-version>');
}

const tarball = path.resolve(tarballArgument);
const root = await mkdtemp(path.join(tmpdir(), 'astro-wysiwyg-compatibility-'));
const origin = 'http://127.0.0.1:4329';
const base = '/docs';
const endpoint = '/_editor/save';
const pageFile = path.join(root, 'src/pages/index.astro');
const markdownFile = path.join(root, 'src/pages/markdown.md');
const inlineLink = `<p>See <a href = '/docs/markdown' lang='en'>this guide</a> for details.</p>`;
const mixedLink = `<p>{'Generated copy'} <a href='/docs/markdown'>this mixed link</a>.</p>`;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
let server;

try {
  await mkdir(path.dirname(pageFile), { recursive: true });
  await Promise.all([
    writeFile(path.join(root, 'package.json'), JSON.stringify({
      private: true,
      type: 'module',
      dependencies: {
        astro: astroVersion,
        'astro-wysiwyg': `file:${tarball}`,
      },
    }, null, 2)),
    writeFile(path.join(root, 'astro.config.mjs'), `
import { defineConfig } from 'astro/config';
import wysiwyg from 'astro-wysiwyg';

export default defineConfig({
  base: ${JSON.stringify(base)},
  integrations: [wysiwyg({ endpoint: ${JSON.stringify(endpoint)} })],
});
`),
    writeFile(pageFile, `<p>Compatibility smoke</p>\n<a href="/docs/markdown">Read the guide</a>\n${inlineLink}\n${mixedLink}\n<style> a { color: blue; } </style>\n`),
    writeFile(markdownFile, '# Markdown compatibility\n'),
    writeFile(path.join(root, 'src/pages/edit-control.astro'), `---
import EditControl from 'astro-wysiwyg/EditControl.astro';
---
<EditControl label="Edit compatibility fixture" binding="compatibility" />
`),
  ]);

  await run(npm, ['install', '--no-audit', '--no-fund'], root);
  const astroPackageRoot = path.join(root, 'node_modules/astro');
  const astroPackage = JSON.parse(await readFile(path.join(astroPackageRoot, 'package.json'), 'utf8'));
  const astroCli = path.join(astroPackageRoot, astroPackage.bin.astro);
  server = spawn(process.execPath, [
    astroCli, 'dev', '--ignore-lock', '--host', '127.0.0.1', '--port', '4329',
  ], {
    cwd: root,
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = collectOutput(server);
  await waitForServer(server, output);

  const pageResponse = await fetch(`${origin}${base}/`);
  assert.equal(pageResponse.status, 200);
  const pageHtml = await pageResponse.text();
  assert.match(pageHtml, /Compatibility smoke/);
  assert.match(pageHtml, /data-astro-source-file=/);
  const anchor = pageHtml.match(/<a [^>]*data-astro-wysiwyg="([A-Za-z0-9_-]+)"[^>]*data-astro-wysiwyg-raw-html[^>]*>Read the guide<\/a>/);
  assert.ok(anchor, 'Standalone Astro links should expose original source fields');
  const linkContext = `raw-html:${anchor[1]}`;
  const linkRead = await post({ frontmatter: 'read', contextMarker: linkContext });
  assert.equal(linkRead.response.status, 200, linkRead.body.error);
  assert.equal(linkRead.body.fields.find(field => field.name === 'Link destination')?.value, '/docs/markdown');
  const linkSave = await post({ frontmatter: 'update', contextMarker: linkContext, changes: {
    'Link destination': { original: '/docs/markdown', value: '/docs/markdown#audit' },
  } });
  assert.equal(linkSave.response.status, 200, linkSave.body.error);

  const editControlResponse = await fetch(`${origin}${base}/edit-control`);
  assert.equal(editControlResponse.status, 200);
  assert.match(await editControlResponse.text(), /<button[^>]+data-astro-wysiwyg-edit-control[^>]+data-astro-wysiwyg-binding="compatibility"[^>]*>Edit compatibility fixture<\/button>/);

  const markdownResponse = await fetch(`${origin}${base}/markdown`);
  assert.equal(markdownResponse.status, 200);
  assert.match(await markdownResponse.text(), /<h1 data-astro-wysiwyg=/);

  const resolved = await post({
    sourceFile: pageFile,
    sourceLocation: '1:2',
  });
  assert.equal(resolved.response.status, 200, resolved.body.error);
  assert.equal(typeof resolved.body.marker, 'string');

  const saved = await post({
    marker: resolved.body.marker,
    html: 'Compatibility updated',
    tag: 'p',
  });
  assert.equal(saved.response.status, 200, saved.body.error);
  const savedSource = `<p>Compatibility updated</p>\n<a href="/docs/markdown#audit">Read the guide</a>\n${inlineLink}\n${mixedLink}\n<style> a { color: blue; } </style>\n`;
  assert.equal(await readFile(pageFile, 'utf8'), savedSource);

  const inline = await post({ sourceFile: pageFile, sourceLocation: '3:2' });
  assert.equal(inline.response.status, 200, inline.body.error);
  const inlineSave = await post({
    marker: inline.body.marker,
    html: 'See <a href="/docs/markdown#inline" lang="en" data-astro-cid-cwzifbce="">this guide</a> for details.',
    tag: 'p',
  });
  assert.equal(inlineSave.response.status, 200, inlineSave.body.error);
  const inlineSource = savedSource.replace("'/docs/markdown'", "'/docs/markdown#inline'");
  assert.equal(await readFile(pageFile, 'utf8'), inlineSource);

  const mixedMarker = pageHtml.match(/<a [^>]*data-astro-wysiwyg="([A-Za-z0-9_-]+)"[^>]*data-astro-wysiwyg-raw-html[^>]*>this mixed link<\/a>/);
  assert.ok(mixedMarker, 'Literal anchors in mixed Astro blocks should expose source fields');
  const mixedSave = await post({ frontmatter: 'update', contextMarker: `raw-html:${mixedMarker[1]}`, changes: {
    'Link destination': { original: '/docs/markdown', value: '/docs/markdown#mixed' },
  } });
  assert.equal(mixedSave.response.status, 200, mixedSave.body.error);
  assert.equal(await readFile(pageFile, 'utf8'), inlineSource.replace("'/docs/markdown'", "'/docs/markdown#mixed'"));

  const updatedPage = await fetch(`${origin}${base}/`);
  assert.equal(updatedPage.status, 200);
  assert.match(await updatedPage.text(), /<p[^>]*>Compatibility updated<\/p>/);

  await stopServer(server);
  server = undefined;
  await run(process.execPath, [astroCli, 'build'], root);
} finally {
  if (server) await stopServer(server);
  await rm(root, { recursive: true, force: true });
}

async function post(payload) {
  const response = await fetch(`${origin}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { response, body: await response.json() };
}

async function run(command, args, cwd) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = collectOutput(child);
  const [code, signal] = await once(child, 'exit');
  assert.equal(code, 0, `${command} ${args.join(' ')} failed (${signal ?? code})\n${output.text}`);
}

function collectOutput(child) {
  const output = { text: '' };
  child.stdout?.on('data', (chunk) => { output.text += chunk; });
  child.stderr?.on('data', (chunk) => { output.text += chunk; });
  return output;
}

async function waitForServer(child, output) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Astro dev exited early.\n${output.text}`);
    try {
      const response = await fetch(`${origin}${base}/`);
      if (response.ok) return;
    } catch {
      // Wait for Astro to bind the development port.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Astro dev did not start.\n${output.text}`);
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  let forceTimer;
  await Promise.race([
    once(child, 'exit'),
    new Promise((resolve) => { forceTimer = setTimeout(resolve, 5_000); }),
  ]);
  clearTimeout(forceTimer);
  if (child.exitCode === null) {
    child.kill('SIGKILL');
    await once(child, 'exit');
  }
}
