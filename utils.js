import net from 'node:net';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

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
  for (;;) {
    const data = stream.read();
    if (data) return data;
    if (stream.readableEnded || stream.destroyed) return null;
    await new Promise((resolve) => {
      const done = () => {
        stream.off('readable', done);
        stream.off('end', done);
        stream.off('close', done);
        stream.off('error', done);
        resolve();
      };
      stream.once('readable', done);
      stream.once('end', done);
      stream.once('close', done);
      stream.once('error', done);
    });
  }
}

export function pipeLogged(tag, ...streams) {
  pipeline(...streams).catch((e) => {
    if (e.name !== 'AbortError') console.error(`${tag}: ${e}`);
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
