import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { INSTANCE_WATCH_BETA } from '@/domain/betas';
import { staffAccess } from '@/domain/staff';
import { Admin, type AdminBoot } from './admin';
import { InstanceAdmin } from './admin-instances';

const owner = (betas: AdminBoot['betas'], instanceWatch = true): AdminBoot => ({ accountId: 'owner', isAdmin: true, staff: staffAccess('owner'), betas, adminReady: true, instanceWatch });
const joined = { key: INSTANCE_WATCH_BETA, name: 'Instance watch', description: '', joinedAt: '2026-12-09T00:00:00.000Z', public: false, code: 'CODE' };

describe('/admin → Copies', () => {
  it('uses the instance-watch beta key', () => {
    expect(INSTANCE_WATCH_BETA).toBe('instance-watch');
  });

  it('hides the tab from an owner outside the beta', () => {
    const html = renderToStaticMarkup(createElement(Admin, { initial: owner([]) }));
    expect(html).toContain('>Audit log<');
    expect(html).not.toContain('>Copies<');
  });

  it('hides the tab on any server but the real site, even for the owner in the beta', () => {
    expect(renderToStaticMarkup(createElement(Admin, { initial: owner([joined], false) }))).not.toContain('>Copies<');
    expect(renderToStaticMarkup(createElement(Admin, { initial: { ...owner([joined]), instanceWatch: undefined } }))).not.toContain('>Copies<');
  });

  it('shows the tab to an owner in the beta on the real site, and never to other staff', () => {
    expect(renderToStaticMarkup(createElement(Admin, { initial: owner([joined]) }))).toContain('>Copies<');
    const admin: AdminBoot = { accountId: 'staff', isAdmin: false, staff: staffAccess('administrator'), betas: [joined], adminReady: true };
    expect(renderToStaticMarkup(createElement(Admin, { initial: admin }))).not.toContain('>Copies<');
  });

  it('lists copies with safe external links, a short commit, and an Ours badge', () => {
    const html = renderToStaticMarkup(createElement(InstanceAdmin, { onAccessLost: async () => false, initial: [
      { key: 'https://copy.example.com', address: 'https://copy.example.com', repo: 'https://github.com/someone/quasar', commit: 'abcdef1234567890abcdef1234567890abcdef12', version: '0.1.0', firstSeen: '2026-12-01T00:00:00.000Z', lastSeen: '2026-12-02T00:00:00.000Z', pings: 3, ip: '203.0.113.5', ours: false },
      { key: 'unknown:https://github.com/other/quasar', address: null, repo: 'https://github.com/other/quasar', commit: null, version: null, firstSeen: '2026-12-01T00:00:00.000Z', lastSeen: '2026-12-01T00:00:00.000Z', pings: 1, ip: '198.51.100.9', ours: false },
      { key: 'https://getquasarapp.com', address: 'https://getquasarapp.com', repo: null, commit: null, version: '0.1.0', firstSeen: '2026-11-01T00:00:00.000Z', lastSeen: '2026-12-02T00:00:00.000Z', pings: 40, ip: null, ours: true },
    ] }));
    expect(html).toContain('href="https://copy.example.com" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('href="https://github.com/someone/quasar" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('>abcdef1<');
    expect(html).toContain('>Ours<');
    expect(html).toContain('2 copies besides ours');
    expect(html).toContain('Address unknown');
    expect(html).toContain('IP 198.51.100.9');
    expect(html).toContain('href="https://github.com/other/quasar"');
    expect(html).not.toContain('href="unknown:');
    // The table scrolls inside its own box instead of widening the page on phones.
    expect(html).toContain('overflow-x-auto');
  });

  it('has an empty state', () => {
    expect(renderToStaticMarkup(createElement(InstanceAdmin, { onAccessLost: async () => false, initial: [] }))).toContain('No servers have checked in yet.');
  });
});
