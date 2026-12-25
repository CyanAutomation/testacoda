import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export async function verifyAssets({
  baseUrl, assets, attempts = 12, fetcher = fetch, pause = sleep
}) {
  let mismatches = [];
  for (let attempt = 0; attempt < attempts; attempt++) {
    mismatches = [];
    for (const [path, expected] of assets) {
      try {
        const response = await fetcher(new URL(path, baseUrl), {
          cache: 'no-store', signal: AbortSignal.timeout(10000)
        });
        if (!response.ok || !Buffer.from(await response.arrayBuffer()).equals(expected)) {
          mismatches.push(path);
        }
      } catch {
        mismatches.push(path);
      }
    }
    if (!mismatches.length) return;
    if (attempt + 1 < attempts) await pause(5000);
  }
  throw new Error(`Live assets did not match: ${mismatches.join(', ')}`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const files = [
    ['/', '../portfolio/public/index.html'],
    ['/app.js', '../portfolio/public/app.js'],
    ['/style.css', '../portfolio/public/style.css']
  ];
  const assets = new Map(await Promise.all(files.map(async ([path, file]) => [
    path, await readFile(new URL(file, import.meta.url))
  ])));
  await verifyAssets({ baseUrl: 'https://collection.scheimann.workers.dev', assets });
  console.log('Live collection assets match the deployed revision.');
}
