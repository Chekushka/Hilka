/**
 * Deletes Neon preview branches through the Neon API, so the Free plan's
 * 10-branch limit does not fill up with previews of finished work
 * (docs/CI_CD.md, step 6). Which branches go is decided in
 * lib/db/preview-branch-cleanup.ts; this file only talks to the API.
 *
 *   NEON_API_KEY, NEON_PROJECT_ID   required
 *   GIT_BRANCH                      delete only preview/<GIT_BRANCH> (a closed PR)
 *   MAX_AGE_HOURS                   otherwise delete previews older than this (default 24)
 *   DRY_RUN=1                       list what would be deleted, delete nothing
 */
import { branchesToDelete, type CleanupOptions, type NeonBranch } from '@/lib/db/preview-branch-cleanup';

const API = 'https://console.neon.tech/api/v2';

type ListResponse = { branches: NeonBranch[]; pagination?: { next?: string } };

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function neon(path: string, apiKey: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}`, ...init.headers }
  });
}

async function listBranches(projectId: string, apiKey: string): Promise<NeonBranch[]> {
  const all: NeonBranch[] = [];
  let cursor: string | undefined;
  do {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const response = await neon(`/projects/${encodeURIComponent(projectId)}/branches${query}`, apiKey);
    if (!response.ok) {
      throw new Error(`listing branches failed: ${response.status} ${await response.text()}`);
    }
    const body = (await response.json()) as ListResponse;
    all.push(...body.branches);
    const next = body.pagination?.next;
    cursor = next && next !== cursor && body.branches.length > 0 ? next : undefined;
  } while (cursor);
  return all;
}

function options(): CleanupOptions {
  const gitBranch = process.env.GIT_BRANCH?.trim();
  if (gitBranch) return { mode: 'git-branch', gitBranch };
  const maxAgeHours = Number(process.env.MAX_AGE_HOURS?.trim() || '24');
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
    throw new Error(`MAX_AGE_HOURS must be a positive number, got ${process.env.MAX_AGE_HOURS}`);
  }
  return { mode: 'age', now: new Date(), maxAgeHours };
}

async function main() {
  const apiKey = required('NEON_API_KEY');
  const projectId = required('NEON_PROJECT_ID');
  const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';

  const branches = await listBranches(projectId, apiKey);
  const decisions = branchesToDelete(branches, options());
  console.log(`[neon-cleanup] ${branches.length} branches, ${decisions.length} to delete${dryRun ? ' (dry run)' : ''}`);

  let failed = 0;
  for (const { branch, reason } of decisions) {
    if (dryRun) {
      console.log(`[neon-cleanup] would delete ${branch.name} (${reason})`);
      continue;
    }
    const response = await neon(
      `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branch.id)}`,
      apiKey,
      { method: 'DELETE' }
    );
    // 404: already gone (the integration or a parallel run got there first).
    if (response.ok || response.status === 404) {
      console.log(`[neon-cleanup] deleted ${branch.name} (${reason})`);
    } else {
      // 423 means an operation is still running on the branch; the next run retries.
      failed += 1;
      console.error(`[neon-cleanup] could not delete ${branch.name}: ${response.status} ${await response.text()}`);
    }
  }
  if (failed > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(`[neon-cleanup] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
