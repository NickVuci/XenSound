// Static server for the browser benchmarks: /r/ -> XEN_REPOS, /audit/ -> this audit folder. Localhost only.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {join, normalize, extname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const AUDIT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TYPES = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.css': 'text/css', '.wav': 'audio/wav'};

export function startServer(repos, port = 0) {
  const roots = {'/r/': resolve(repos), '/audit/': AUDIT};
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const prefix = Object.keys(roots).find(p => path.startsWith(p));
    if (!prefix) { res.writeHead(404).end(); return; }
    const file = normalize(join(roots[prefix], path.slice(prefix.length)));
    if (!file.startsWith(roots[prefix])) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      // Cross-origin isolation enables precise timers and SharedArrayBuffer experiments.
      res.writeHead(200, {'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store',
        'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp'});
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok({server, url: `http://127.0.0.1:${server.address().port}`})));
}
