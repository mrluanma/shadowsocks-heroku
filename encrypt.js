import crypto from 'crypto';
import {createTransform} from './utils.js';

const SALT_LEN = 16;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;
const LEN_CIPHER_LEN = 2 + TAG_LEN;
const MAX_PAYLOAD = 0xffff;

const SUPPORTED_METHODS = new Set(['aes-256-gcm', 'chacha20-poly1305']);

function incrementNonce(nonce) {
  for (let i = 0; i < nonce.length; i++) {
    nonce[i] = (nonce[i] + 1) & 0xff;
    if (nonce[i] !== 0) break;
  }
}

export function deriveMasterKey(password) {
  return crypto.scryptSync(
    Buffer.from(String(password), 'utf8'),
    'shadowsocks-heroku',
    KEY_LEN,
  );
}

export class Encryptor {
  static client(masterKey, method) {
    return new Encryptor(masterKey, method, true);
  }

  static server(masterKey, method) {
    return new Encryptor(masterKey, method, false);
  }

  constructor(masterKey, method, isClient) {
    method = (method || '').toLowerCase();
    if (!SUPPORTED_METHODS.has(method)) {
      throw new Error(`unsupported method: ${method}`);
    }
    this.method = method;
    this.masterKey = masterKey;
    this.isClient = isClient;
    this.enc_nonce = Buffer.alloc(NONCE_LEN);
    this.dec_nonce = Buffer.alloc(NONCE_LEN);
    this.dec_buf = Buffer.alloc(0);
    if (isClient) {
      this.salt = crypto.randomBytes(SALT_LEN);
      this.deriveKeys(this.salt);
    }
  }

  deriveKeys(salt) {
    const keys = Buffer.from(
      crypto.hkdfSync('sha256', this.masterKey, salt, '', 2 * KEY_LEN),
    );
    const a = keys.subarray(0, KEY_LEN);
    const b = keys.subarray(KEY_LEN);
    if (this.isClient) {
      this.enc_key = a;
      this.dec_key = b;
    } else {
      this.dec_key = a;
      this.enc_key = b;
    }
  }

  seal(nonce, data) {
    const cipher = crypto.createCipheriv(this.method, this.enc_key, nonce);
    return Buffer.concat([
      cipher.update(data),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
  }

  open(nonce, data) {
    const decipher = crypto.createDecipheriv(this.method, this.dec_key, nonce);
    decipher.setAuthTag(data.subarray(data.length - TAG_LEN));
    return Buffer.concat([
      decipher.update(data.subarray(0, data.length - TAG_LEN)),
      decipher.final(),
    ]);
  }

  encryptStream() {
    return createTransform(this.encrypt.bind(this));
  }

  decryptStream() {
    return createTransform(this.decrypt.bind(this));
  }

  encrypt(buf) {
    const out = [];
    if (this.salt) {
      out.push(this.salt);
      this.salt = null;
    }
    while (buf.length > 0) {
      const chunk = buf.subarray(0, MAX_PAYLOAD);
      buf = buf.subarray(chunk.length);
      const len = Buffer.alloc(2);
      len.writeUInt16BE(chunk.length);
      out.push(this.seal(this.enc_nonce, len));
      incrementNonce(this.enc_nonce);
      out.push(this.seal(this.enc_nonce, chunk));
      incrementNonce(this.enc_nonce);
    }
    return out;
  }

  decrypt(buf) {
    this.dec_buf = this.dec_buf.length
      ? Buffer.concat([this.dec_buf, buf])
      : buf;
    if (!this.dec_key) {
      if (this.dec_buf.length < SALT_LEN) return Buffer.alloc(0);
      this.deriveKeys(this.dec_buf.subarray(0, SALT_LEN));
      this.dec_buf = this.dec_buf.subarray(SALT_LEN);
    }
    const out = [];
    while (this.dec_buf.length >= LEN_CIPHER_LEN) {
      const peek = Buffer.from(this.dec_nonce);
      const lenPlain = this.open(
        peek,
        this.dec_buf.subarray(0, LEN_CIPHER_LEN),
      );
      const len = lenPlain.readUInt16BE();
      const recordLen = LEN_CIPHER_LEN + len + TAG_LEN;
      if (this.dec_buf.length < recordLen) break;
      incrementNonce(this.dec_nonce);
      out.push(
        this.open(
          this.dec_nonce,
          this.dec_buf.subarray(LEN_CIPHER_LEN, recordLen),
        ),
      );
      incrementNonce(this.dec_nonce);
      this.dec_buf = this.dec_buf.subarray(recordLen);
    }
    return out;
  }
}
