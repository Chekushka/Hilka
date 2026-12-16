/**
 * Which Neon branches the cleanup workflow deletes (docs/CI_CD.md, step 6).
 * Pure: decides from the branch list it is given and the current time.
 *
 * Neon's Free plan allows 10 branches per project, and the Vercel integration
 * creates one per preview (`preview/<git-branch>`). It deletes them only when
 * the git branch is gone and another preview is deployed, so with `claude/*`
 * branches that outlive their PRs the limit fills up and new previews get no
 * database. .github/workflows/neon-preview-cleanup.yml runs this hourly, and
 * for one branch when its PR closes.
 *
 * Only `preview/` branches are ever candidates. The default branch
 * (production), protected branches, a branch with children (Neon refuses to
 * delete it) and any hand-made branch such as the agents' dev branch are left
 * alone whatever their age.
 */

export const PREVIEW_PREFIX = 'preview/';

/** The fields of a Neon API branch this decision reads. */
export type NeonBranch = {
  id: string;
  name: string;
  created_at: string;
  parent_id?: string | null;
  default?: boolean;
  protected?: boolean;
};

export type CleanupOptions =
  | { mode: 'age'; now: Date; maxAgeHours: number }
  | { mode: 'git-branch'; gitBranch: string };

export type CleanupDecision = { branch: NeonBranch; reason: string };

export function previewBranchName(gitBranch: string): string {
  return `${PREVIEW_PREFIX}${gitBranch}`;
}

export function branchesToDelete(branches: readonly NeonBranch[], options: CleanupOptions): CleanupDecision[] {
  const parents = new Set(branches.map((b) => b.parent_id).filter((id): id is string => Boolean(id)));
  const deletable = branches.filter(
    (b) => b.name.startsWith(PREVIEW_PREFIX) && !b.default && !b.protected && !parents.has(b.id)
  );

  if (options.mode === 'git-branch') {
    const name = previewBranchName(options.gitBranch);
    return deletable.filter((b) => b.name === name).map((branch) => ({ branch, reason: 'its pull request closed' }));
  }

  const cutoff = options.now.getTime() - options.maxAgeHours * 3_600_000;
  return deletable.flatMap((branch) => {
    const created = Date.parse(branch.created_at);
    // An unparseable date is not evidence of age: keep the branch.
    if (Number.isNaN(created) || created > cutoff) return [];
    const hours = Math.floor((options.now.getTime() - created) / 3_600_000);
    return [{ branch, reason: `created ${hours} h ago` }];
  });
}
