import net from 'node:net';
import fs from 'node:fs';
import {on} from 'node:events';
import {parseArgs} from 'node:util';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const CLI_OPTIONS = {
  local_address: {type: 'string'},
  local_port: {type: 'string'},
  server: {type: 'string'},
  remote_port: {type: 'string'},
  password: {type: 'string'},
  config_file: {type: 'string', default: './config.json'},
  method: {type: 'string'},
};

// envMap: [[envVar, configKey]] applied before CLI args
export function loadConfig(envMap = []) {
  const {values} = parseArgs({options: CLI_OPTIONS});
  const config = JSON.parse(fs.readFileSync(values.config_file));
  for (const [env, key] of envMap) {
    if (process.env[env]) config[key] = +process.env[env] || process.env[env];
  }
  Object.assign(config, values);
  for (const key of ['local_port', 'remote_port', 'timeout']) {
    if (key in config) config[key] = +config[key];
  }
  return config;
}

export function inetNtoa(family, buf) {
  if (family === 4) return buf[0] + '.' + buf[1] + '.' + buf[2] + '.' + buf[3];
  else if (family === 6) {
    let addr = [];
    for (let i = 0; i < 8; i++) {
      addr.push(buf.readUInt16BE(i * 2, i * 2 + 2).toString(16));
    }
    return addr.join(':');
  }
}

// parse [atyp][addr][port] at offset `off`; returns [host, port, end] or null
export function parseAddr(data, off) {
  const type = data[off];
  if (type === 1 || type === 4) {
    const n = type === 1 ? 4 : 16;
    if (data.length < off + 1 + n + 2) return null;
    return [
      inetNtoa(type === 1 ? 4 : 6, data.subarray(off + 1, off + 1 + n)),
      data.readUInt16BE(off + 1 + n),
      off + 1 + n + 2,
    ];
  }
  if (type === 3) {
    const n = data[off + 1];
    if (data.length < off + 2 + n + 2) return null;
    return [
      data.subarray(off + 2, off + 2 + n).toString('latin1'),
      data.readUInt16BE(off + 2 + n),
      off + 2 + n + 2,
    ];
  }
  return null;
}

export function addrHeader(host, port) {
  let head;
  if (net.isIPv4(host)) {
    head = Buffer.concat([
      Buffer.from([1]),
      Buffer.from(host.split('.').map(Number)),
    ]);
  } else {
    // hostnames and IPv6 literals alike: the remote resolves them
    const name = Buffer.from(host, 'latin1');
    if (name.length === 0 || name.length > 255) return null;
    head = Buffer.concat([Buffer.from([3, name.length]), name]);
  }
  const p = Buffer.alloc(2);
  p.writeUInt16BE(port);
  return Buffer.concat([head, p]);
}

export async function readChunk(stream) {
  for await (const _ of on(stream, 'readable', {
    close: ['end', 'close', 'error'],
  })) {
    const data = stream.read();
    if (data) return data;
    if (stream.readableEnded || stream.destroyed) return null;
  }
  return null;
}

export function listenOrExit(server, ...args) {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.log('address in use, aborting');
    process.exit(1);
  });
  server.listen(...args, () =>
    console.log('server listening at', server.address()),
  );
}

// teardown races: a write landing on a socket that is already closing,
// or a client disconnecting mid-pipeline — expected, not worth logging
function isBenign(e) {
  return (
    e.name === 'AbortError' ||
    e.code === 'EPIPE' ||
    e.code === 'ECONNRESET' ||
    e.code === 'ERR_STREAM_PREMATURE_CLOSE' ||
    e.message.startsWith('WebSocket is not open')
  );
}

export function logError(tag) {
  return (e) => {
    if (!isBenign(e)) console.error(`${tag}: ${e}`);
  };
}

export function pipeLogged(tag, ...streams) {
  pipeline(...streams).catch((e) => {
    logError(tag)(e);
    for (const s of streams) s.destroy();
  });
}

export function createTransform(withFn) {
  return new Transform({
    transform(chunk, encoding, callback) {
      try {
        const out = withFn(chunk);
        if (Array.isArray(out)) {
          for (const o of out) this.push(o);
          callback();
        } else {
          callback(null, out);
        }
      } catch (err) {
        callback(err);
      }
    },
  });
}
