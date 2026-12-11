import child_process from 'child_process';
import {once} from 'events';
import local from './local.js';
import server from './server.js';

setTimeout(() => {
  console.error('Test timed out');
  process.exit(1);
}, 60_000);

await Promise.all([once(local, 'listening'), once(server, 'listening')]);

for (const [name, ...proxyArgs] of [
  ['SOCKS5', '--socks5', '127.0.0.1:1080'],
  ['CONNECT', '--proxytunnel', '--proxy', 'http://127.0.0.1:1080'],
]) {
  const code = await new Promise((resolve) =>
    child_process
      .spawn(
        'curl',
        ['-sf', 'https://example.com', '-o', '/dev/null', ...proxyArgs],
        {stdio: 'inherit'},
      )
      .on('exit', resolve),
  );
  if (code !== 0) {
    console.error(`Test failed (${name})`);
    process.exit(code);
  }
  console.log(`Test passed (${name})`);
}
process.exit(0);
