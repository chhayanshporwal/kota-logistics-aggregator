import { describe, it, expect } from 'vitest';
import { encrypt, decrypt, generateEncryptionKey } from '../crypto';

describe('AES-256-GCM Encryption', () => {
  const key = generateEncryptionKey();

  it('encrypts and decrypts roundtrip', () => {
    const plaintext = 'carrier-api-secret-key-12345';
    const encrypted = encrypt(plaintext, key);
    expect(decrypt(encrypted, key)).toBe(plaintext);
  });

  it('produces different ciphertexts for the same plaintext (random IV)', () => {
    const plaintext = 'same-data';
    const a = encrypt(plaintext, key);
    const b = encrypt(plaintext, key);
    expect(a).not.toBe(b);
    expect(decrypt(a, key)).toBe(plaintext);
    expect(decrypt(b, key)).toBe(plaintext);
  });

  it('fails on corrupted ciphertext', () => {
    const encrypted = encrypt('test', key);
    const parts = encrypted.split(':');
    parts[2] = 'deadbeef' + parts[2].slice(8);
    expect(() => decrypt(parts.join(':'), key)).toThrow();
  });

  it('fails on altered auth tag', () => {
    const encrypted = encrypt('test', key);
    const parts = encrypted.split(':');
    parts[1] = 'deadbeef' + parts[1].slice(8);
    expect(() => decrypt(parts.join(':'), key)).toThrow();
  });

  it('fails with wrong key', () => {
    const encrypted = encrypt('test', key);
    const wrongKey = generateEncryptionKey();
    expect(() => decrypt(encrypted, wrongKey)).toThrow();
  });

  it('handles empty string', () => {
    const encrypted = encrypt('', key);
    expect(decrypt(encrypted, key)).toBe('');
  });

  it('handles unicode / multi-byte text', () => {
    const plaintext = '₹50,000 कोटा हब — carrier "credentials"';
    const encrypted = encrypt(plaintext, key);
    expect(decrypt(encrypted, key)).toBe(plaintext);
  });
});
