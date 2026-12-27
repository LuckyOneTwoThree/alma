import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const home = await vi.hoisted(async () => {
    const nodeFs = await import('fs');
    const nodeOs = await import('os');
    const nodePath = await import('path');
    return nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'alma-skill-tcc-'));
});
vi.mock('../headless/electron-shim', () => ({ app: { getPath: () => home, getAppPath: () => home, isPackaged: false } }));

import { isTccProtectedPath, resolveSymlinks, resolveSymlinksNoFollow, skillsManager } from './skillsManager';

function writeSkill(root: string, name: string) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\nbody\n`);
}

function link(target: string, at: string) {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at);
}

describe('macOS TCC symlink guard', () => {
    const originalPlatform = process.platform;

    beforeAll(() => {
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        skillsManager.setDisabledFoldersSource(() => []);
        writeSkill(path.join(home, '.claude/skills'), 'plain');
        writeSkill(path.join(home, 'Documents'), 'tcc-skill');
        writeSkill(path.join(home, 'other'), 'safe-skill');
        link(path.join(home, 'Documents/tcc-skill'), path.join(home, '.claude/skills/tcc-link'));
        link(path.join(home, 'Documents/tcc-skill'), path.join(home, '.config/tool/skills/chain'));
        link(path.join(home, '.config/tool/skills/chain'), path.join(home, '.claude/skills/chain-link'));
        link(path.join(home, 'other/safe-skill'), path.join(home, '.claude/skills/safe-link'));
        fs.mkdirSync(path.join(home, '.claude/skills/md-link'), { recursive: true });
        link(path.join(home, 'Documents/tcc-skill/SKILL.md'), path.join(home, '.claude/skills/md-link/SKILL.md'));
        writeSkill(path.join(home, 'Documents/ws/.claude/skills'), 'proj-skill');
    });

    afterEach(() => {
        skillsManager.setDaemonMode(false);
        delete process.env.ALMA_SKILLS_ALLOW_TCC;
        skillsManager.invalidateCache();
    });

    afterAll(() => {
        Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
        fs.rmSync(home, { recursive: true, force: true });
    });

    const claudeNames = async () => {
        skillsManager.invalidateCache();
        const all = await skillsManager.loadSkills();
        return all
            .filter(s => s.source === 'claude-code')
            .map(s => s.name)
            .sort();
    };

    it('skips symlinks that resolve into Documents in daemon mode', async () => {
        skillsManager.setDaemonMode(true);
        expect(await claudeNames()).toEqual(['plain', 'safe-skill']);
    });

    it('skips a project skills root that resolves into Documents in daemon mode', async () => {
        const ws = path.join(home, 'Documents/ws');
        skillsManager.setDaemonMode(true);
        skillsManager.invalidateCache();
        const guarded = await skillsManager.loadSkills(ws);
        expect(guarded.filter(s => s.source === 'project').map(s => s.name)).toEqual([]);

        skillsManager.setDaemonMode(false);
        skillsManager.invalidateCache();
        const unguarded = await skillsManager.loadSkills(ws);
        expect(unguarded.filter(s => s.source === 'project').map(s => s.name)).toEqual(['proj-skill']);
    });

    it('keeps scanning those symlinks outside daemon mode', async () => {
        skillsManager.setDaemonMode(false);
        expect(await claudeNames()).toEqual(['plain', 'safe-skill', 'tcc-skill']);
    });

    it('lets Full Disk Access users opt back in with ALMA_SKILLS_ALLOW_TCC=1', async () => {
        skillsManager.setDaemonMode(true);
        process.env.ALMA_SKILLS_ALLOW_TCC = '1';
        expect(await claudeNames()).toEqual(['plain', 'safe-skill', 'tcc-skill']);
    });

    it('recognizes TCC-protected paths', () => {
        const h = '/Users/alice';
        for (const p of [
            '/Users/alice/Documents',
            '/Users/alice/Documents/x',
            '/Users/alice/Desktop',
            '/Users/alice/Downloads/a',
            '/Users/alice/Library/Mobile Documents/com~apple~CloudDocs',
            '/Users/alice/Library/CloudStorage/GoogleDrive',
        ]) {
            expect(isTccProtectedPath(p, h)).toBe(true);
        }
        for (const p of ['/Users/alice/Documents2', '/Users/alice/Library/Application Support']) {
            expect(isTccProtectedPath(p, h)).toBe(false);
        }
    });

    it('resolves a chained symlink into Documents without following it', async () => {
        const canonicalHome = await resolveSymlinks(home);
        const resolved = await resolveSymlinksNoFollow(path.join(home, '.claude/skills/chain-link'), home);
        expect(isTccProtectedPath(resolved, canonicalHome)).toBe(true);
    });
});
