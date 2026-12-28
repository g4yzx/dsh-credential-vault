/**
 * Envelope encryption for the credential vault.
 *
 * Layout (little-endian irrelevant, all fixed width):
 *   magic  4  'DSHV' (wrapped by a raw key) | 'DSHX' (wrapped by a passphrase)
 *   ver    1  1
 *   mode   1  0 = raw key, 1 = scrypt(passphrase)
 *   flags  1  reserved, 0
 *   salt  16  scrypt salt (zeroes in mode 0)
 *   nonce 12  AES-GCM nonce, fresh for every seal
 *   body   n  AES-256-GCM ciphertext
 *   tag   16  AES-GCM auth tag
 * The 36-byte header is the additional authenticated data, so flipping `mode`
 * or `salt` invalidates the tag instead of silently changing the derivation.
 */
import crypto from 'node:crypto';

const RAWS = Buffer.from('DSHV', 'latin1');
const PASS = Buffer.from('DSHX', 'latin1');
export const HEADER_BYTES = 36;
const TAG_BYTES = 16;
const SCRYPT = { N: 1 << 16, r: 8, p: 1, maxmem: 320 * 1024 * 1024 };

function derive(passphrase, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(passphrase, salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function resolveKey({ key, pass }) {
  if (pass !== undefined && pass !== null && pass !== '') {
    const salt = crypto.randomBytes(16);
    return { kek: await derive(pass, salt), salt, magic: PASS, mode: 1 };
  }
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('vault crypto: needs a 32-byte key or a passphrase');
  }
  return { kek: key, salt: Buffer.alloc(16), magic: RAWS, mode: 0 };
}

export async function seal(plaintext, secret) {
  const { kek, salt, magic, mode } = await resolveKey(secret);
  const header = Buffer.alloc(HEADER_BYTES);
  magic.copy(header, 0);
  header[4] = 1;
  header[5] = mode;
  header[6] = 0;
  header[7] = 0;
  salt.copy(header, 8);
  const nonce = crypto.randomBytes(12);
  nonce.copy(header, 24);
  const cipher = crypto.createCipheriv('aes-256-gcm', kek, nonce);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([header, body, cipher.getAuthTag()]);
}

export async function unseal(envelope, secret) {
  if (!Buffer.isBuffer(envelope) || envelope.length < HEADER_BYTES + TAG_BYTES) {
    throw new Error('vault crypto: envelope is too short');
  }
  const header = envelope.subarray(0, HEADER_BYTES);
  const magic = header.subarray(0, 4).toString('latin1');
  if (magic !== 'DSHV' && magic !== 'DSHX') {
    throw new Error('vault crypto: not a vault file (bad magic)');
  }
  const mode = header[5];
  const salt = header.subarray(8, 24);
  const nonce = header.subarray(24, 36);
  const body = envelope.subarray(HEADER_BYTES, envelope.length - TAG_BYTES);
  const tag = envelope.subarray(envelope.length - TAG_BYTES);
  let kek;
  if (mode === 1) {
    if (typeof secret.pass !== 'string' || secret.pass === '') {
      throw new Error('vault crypto: this file needs a passphrase');
    }
    kek = await derive(secret.pass, salt);
  } else {
    if (!Buffer.isBuffer(secret.key)) throw new Error('vault crypto: this file needs the local key');
    kek = secret.key;
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', kek, nonce);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

/**
 * 只看信封头部：这个库是被本地密钥包的（mode 0），还是主密码包的（mode 1）。
 * 文件不存在 / 太短 / magic 不对都返回 null，让调用方按「新建库」处理。
 */
export function envelopeMode(envelope) {
  if (!Buffer.isBuffer(envelope) || envelope.length < HEADER_BYTES + TAG_BYTES) return null;
  const magic = envelope.subarray(0, 4).toString('latin1');
  if (magic !== 'DSHV' && magic !== 'DSHX') return null;
  return envelope[5] === 1 ? 'passphrase' : 'dpapi';
}

/** Fresh 32-byte key material for the local vault key. */
export function newKey() {
  return crypto.randomBytes(32);
}
