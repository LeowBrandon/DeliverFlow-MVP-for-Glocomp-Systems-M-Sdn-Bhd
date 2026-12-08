import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(value).digest('hex');
export function migrationChecksums(sql) {
  const normalized = sql.replace(/\r\n/g, '\n');
  return {
    canonical: hash(normalized),
    // Accept earlier ledgers hashed before newline normalization, without
    // permitting changes to any SQL content other than LF versus CRLF.
    compatible: new Set([hash(normalized), hash(normalized.replace(/\n/g, '\r\n'))])
  };
}
