import { randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { encrypt } from './calendar';
import type { Service } from './service';

export const schoologyTenantHost = z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.schoology\.com$/, 'Enter a Schoology hostname such as fa.schoology.com.');

export const schoologySchoolSchema = z.object({
  schoolId: z.uuid(),
  host: schoologyTenantHost,
  credentials: z.union([z.literal('keep'), z.literal('remove'), z.object({
    key: z.string().trim().min(1).max(500),
    secret: z.string().trim().min(1).max(500),
  })]),
});

type Settings = { host: string; credential_id: string | null; credentials_encrypted: string | null };

export function schoologySchoolSettings(service: Service, schoolId: string | null): Settings | undefined {
  if (!schoolId) return undefined;
  return service.db.prepare('SELECT host, credential_id, credentials_encrypted FROM schoology_school_settings WHERE school_id=?').get(schoolId) as Settings | undefined;
}

export function schoologySchoolSummary(service: Service, schoolId: string) {
  service.school(schoolId);
  const settings = schoologySchoolSettings(service, schoolId);
  return { host: settings?.host ?? '', hasCredentials: !!settings?.credential_id };
}

export function saveSchoologySchool(service: Service, actorId: string, input: z.infer<typeof schoologySchoolSchema>) {
  service.school(input.schoolId);
  const { credentials } = input;
  const secret = process.env.NEXTAUTH_SECRET ?? '';
  if (typeof credentials === 'object' && secret.length < 32) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Schoology credential storage is unavailable.' });
  }
  const replacement = typeof credentials === 'object' ? encrypt(JSON.stringify(credentials), secret) : null;
  service.db.transaction(() => {
    const previous = schoologySchoolSettings(service, input.schoolId);
    const id = credentials === 'keep' ? previous?.credential_id ?? null : replacement ? randomUUID() : null;
    service.db.prepare(`INSERT INTO schoology_school_settings(school_id,host,credential_id,credentials_encrypted) VALUES(?,?,?,?)
      ON CONFLICT(school_id) DO UPDATE SET host=excluded.host,credential_id=excluded.credential_id,credentials_encrypted=excluded.credentials_encrypted`)
      .run(input.schoolId, input.host, id, credentials === 'keep' ? previous?.credentials_encrypted ?? null : replacement);
    if (previous?.credential_id && id !== previous.credential_id) {
      service.db.prepare('DELETE FROM schoology_oauth_states WHERE credential_id=?').run(previous.credential_id);
      service.db.prepare('DELETE FROM schoology_connections WHERE credential_id=?').run(previous.credential_id);
    }
    service.audit(actorId, 'schoology.schoolSettings', input.schoolId, { host: input.host, credentials: typeof credentials === 'object' ? 'replaced' : credentials });
  }).immediate();
  return schoologySchoolSummary(service, input.schoolId);
}
