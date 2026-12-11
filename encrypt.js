import crypto from 'crypto';
import {memoize} from './utils.js';

const EVP_BytesToKey = memoize(function (password, key_len, iv_len) {
  const m = [];
  let i = 0;
  let count = 0;
  while (count < key_len + iv_len) {
    const md5 = crypto.createHash('md5');
    let data = password;
    if (i > 0) {
      data = Buffer.concat([m[i - 1], password]);
    }
    md5.update(data);
    const d = md5.digest();
    m.push(d);
    count += d.length;
    i += 1;
  }
  const ms = Buffer.concat(m);
  const key = ms.subarray(0, key_len);
  const iv = ms.subarray(key_len, key_len + iv_len);
  return [key, iv];
});

const method_supported = {
  'aes-128-cfb': [16, 16],
  'aes-192-cfb': [24, 16],
  'aes-256-cfb': [32, 16],
  'camellia-128-cfb': [16, 16],
  'camellia-192-cfb': [24, 16],
  'camellia-256-cfb': [32, 16],
};

export class Encryptor {
  constructor(key, method) {
    if (!this.get_cipher_len(method)) {
      throw new Error(`unsupported method: ${method}`);
    }
    this.key = key;
    this.method = method;
    this.iv_sent = false;
    this.cipher = this.get_cipher(
      this.key,
      this.method,
      1,
      crypto.randomBytes(this.get_cipher_len(this.method)[1]),
    );
  }

  get_cipher_len(method) {
    method = (method || '').toLowerCase();
    return method_supported[method];
  }

  get_cipher(password, method, op, iv) {
    method = method.toLowerCase();
    password = Buffer.from(password, 'binary');
    const m = this.get_cipher_len(method);
    if (m) {
      const [key] = EVP_BytesToKey(password, m[0], m[1]);
      if (op === 1) {
        this.cipher_iv = iv.subarray(0, m[1]);
      }
      iv = iv.subarray(0, m[1]);
      if (op === 1) {
        return crypto.createCipheriv(method, key, iv);
      } else {
        return crypto.createDecipheriv(method, key, iv);
      }
    }
  }

  encrypt(buf) {
    const result = this.cipher.update(buf);
    if (this.iv_sent) {
      return result;
    } else {
      this.iv_sent = true;
      return Buffer.concat([this.cipher_iv, result]);
    }
  }

  decrypt(buf) {
    if (!this.decipher) {
      const decipher_iv_len = this.get_cipher_len(this.method)[1];
      this.iv_buf = this.iv_buf ? Buffer.concat([this.iv_buf, buf]) : buf;
      if (this.iv_buf.length < decipher_iv_len) return Buffer.alloc(0);
      const decipher_iv = this.iv_buf.subarray(0, decipher_iv_len);
      this.decipher = this.get_cipher(this.key, this.method, 0, decipher_iv);
      buf = this.iv_buf.subarray(decipher_iv_len);
      this.iv_buf = null;
    }
    return this.decipher.update(buf);
  }
}
