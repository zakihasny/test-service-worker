import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
async function walk(dir) {
  for (const entry of await readdir(dir,{ withFileTypes: true })) {
    const name = path.join(dir,entry.name);
    if (entry.isDirectory()) await walk(name);
    else if (entry.name.endsWith('.js')) { const result = spawnSync(process.execPath,['--check',name],{ stdio: 'inherit' }); if (result.status !== 0) process.exit(result.status || 1); }
  }
}
for (const dir of ['src','scripts','public','test']) await walk(path.join(root,dir));
const html = await readFile(path.join(root,'public','index.html'),'utf8');
for (const file of ['styles.css','app.js']) { if (!html.includes(`/${file}`)) throw new Error(`Missing asset reference: ${file}`); await readFile(path.join(root,'public',file)); }
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]);
if (ids.length !== new Set(ids).size) throw new Error('Duplicate HTML element IDs');
const app = await readFile(path.join(root,'public','app.js'),'utf8');
for (const [,id] of app.matchAll(/\$\('([a-z][a-z0-9-]*)'\)/g)) if (!ids.includes(id)) throw new Error(`Missing UI element: ${id}`);
const documents = ['README.md','skills.md','AGENTS.md',...(await readdir(path.join(root,'docs'))).filter(name=>name.endsWith('.md')).map(name=>`docs/${name}`)];
for (const document of documents) {
  const content = await readFile(path.join(root,document),'utf8');
  for (const [,target] of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    if (/^[a-z]+:|^#/i.test(target)) continue;
    const file = path.resolve(root,path.dirname(document),target.split('#')[0]);
    if (!file.startsWith(root + path.sep)) throw new Error(`Documentation link escapes project: ${document}`);
    await readFile(file);
  }
}
console.log('Syntax, static entrypoints, UI references and local documentation links OK. No frontend compilation required.');
