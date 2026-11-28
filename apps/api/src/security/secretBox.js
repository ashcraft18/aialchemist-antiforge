import crypto from 'node:crypto';

const VERSION = 'v1';

/**
 * AES-256-GCM encryption for CRM credentials at rest.
 * Format: v1.<iv base64url>.<auth tag base64url>.<ciphertext base64url>
 * Production path: replace the env key with an AWS KMS data key (see ARCHITECTURE.md §8).
 */
export function createSecretBox(hexKey) {
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) throw new Error('Secret box key must be 32 bytes');

  return {
    seal(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
    },
    open(sealed) {
      const [version, iv, tag, ciphertext] = String(sealed).split('.');
      if (version !== VERSION || !iv || !tag || !ciphertext) throw new Error('Unrecognised secret format');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]);
      return JSON.parse(plaintext.toString('utf8'));
    },
  };
}
