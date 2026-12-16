import { describe, expect, it } from 'vitest';
import { branchesToDelete, type NeonBranch } from './preview-branch-cleanup';

const NOW = new Date('2026-12-16T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const main: NeonBranch = { id: 'br-main', name: 'main', created_at: hoursAgo(5000), default: true, protected: false };
const dev: NeonBranch = { id: 'br-dev', name: 'dev', created_at: hoursAgo(2000), parent_id: 'br-main' };
const oldPreview: NeonBranch = {
  id: 'br-old',
  name: 'preview/claude/old-work',
  created_at: hoursAgo(30),
  parent_id: 'br-main'
};
const freshPreview: NeonBranch = {
  id: 'br-fresh',
  name: 'preview/claude/new-work',
  created_at: hoursAgo(2),
  parent_id: 'br-main'
};

const byAge = (branches: NeonBranch[]) =>
  branchesToDelete(branches, { mode: 'age', now: NOW, maxAgeHours: 24 }).map((d) => d.branch.id);

describe('branchesToDelete by age', () => {
  it('deletes preview branches older than the limit and keeps younger ones', () => {
    expect(byAge([main, dev, oldPreview, freshPreview])).toEqual(['br-old']);
  });

  it('never touches a branch outside preview/, however old', () => {
    expect(byAge([main, dev])).toEqual([]);
  });

  it('keeps a default or protected preview branch', () => {
    expect(byAge([{ ...oldPreview, default: true }])).toEqual([]);
    expect(byAge([{ ...oldPreview, protected: true }])).toEqual([]);
  });

  it('keeps a preview branch that has children, which Neon refuses to delete', () => {
    const child: NeonBranch = { id: 'br-child', name: 'scratch', created_at: hoursAgo(1), parent_id: 'br-old' };
    expect(byAge([oldPreview, child])).toEqual([]);
  });

  it('keeps a branch whose creation time cannot be read', () => {
    expect(byAge([{ ...oldPreview, created_at: 'yesterday' }])).toEqual([]);
  });

  it('says how old the deleted branch was', () => {
    const [decision] = branchesToDelete([oldPreview], { mode: 'age', now: NOW, maxAgeHours: 24 });
    expect(decision.reason).toBe('created 30 h ago');
  });
});

describe('branchesToDelete for a closed pull request', () => {
  it('deletes exactly that git branch’s preview, whatever its age', () => {
    const decisions = branchesToDelete([main, dev, oldPreview, freshPreview], {
      mode: 'git-branch',
      gitBranch: 'claude/new-work'
    });
    expect(decisions.map((d) => d.branch.id)).toEqual(['br-fresh']);
  });

  it('does not match a git branch that only shares a prefix', () => {
    expect(branchesToDelete([freshPreview], { mode: 'git-branch', gitBranch: 'claude/new' })).toEqual([]);
  });

  it('cannot be pointed at a non-preview branch', () => {
    expect(branchesToDelete([main, dev], { mode: 'git-branch', gitBranch: 'main' })).toEqual([]);
  });
});
