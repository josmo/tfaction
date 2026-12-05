import type { Client } from "@suzuki-shunsuke/github-app-token";
import type { NewAppOctokit } from "../../lib/app_octokit";
import * as github from "@actions/github";
import {
  listPullRequestsByPaths,
  listRelatedPullRequests,
  updateBranchByCommit,
  updateBranchBySecurefix,
  type UpdateBranchFn,
  type Logger,
} from "./update-branch";

export type RunInput = {
  githubToken: string;
  target: string;
  /**
   * Relative paths from the repository root whose changes make a PR related.
   * If set, related PRs are found by changed files instead of the target label.
   */
  pathPrefixes?: string[];
  csmActionsServerRepository: string;
  newAppOctokit: NewAppOctokit;
  repoOwner: string;
  repoName: string;
  serverUrl: string;
  updateBranchFn: UpdateBranchFn;
  createGithubAppToken: (params: {
    octokit: Client;
    owner: string;
    repositories: string[];
    permissions: Record<string, string>;
  }) => Promise<{ token: string; expiresAt: string }>;
  hasExpired: (expiresAt: string) => boolean;
  revokeToken: (token: string) => Promise<void>;
  logger: Logger;
};

export const run = async (input: RunInput): Promise<void> => {
  const octokit = github.getOctokit(input.githubToken);
  const prNumbers = input.pathPrefixes
    ? await listPullRequestsByPaths({
        octokit,
        owner: input.repoOwner,
        repo: input.repoName,
        prefixes: input.pathPrefixes,
      })
    : await listRelatedPullRequests({
        octokit,
        owner: input.repoOwner,
        repo: input.repoName,
        target: input.target,
      });

  if (input.csmActionsServerRepository) {
    const token = await input.createGithubAppToken({
      octokit: input.newAppOctokit(),
      owner: input.repoOwner,
      repositories: [input.csmActionsServerRepository],
      permissions: {
        issues: "write",
      },
    });
    try {
      const csmOctokit = github.getOctokit(token.token);
      await updateBranchBySecurefix({
        octokit: csmOctokit,
        serverRepoOwner: input.repoOwner,
        serverRepoName: input.csmActionsServerRepository,
        owner: input.repoOwner,
        repo: input.repoName,
        serverUrl: input.serverUrl,
        prNumbers,
        updateBranchFn: input.updateBranchFn,
        logger: input.logger,
      });
    } finally {
      if (token && !input.hasExpired(token.expiresAt)) {
        input.logger.info("Revoking GitHub App token");
        await input.revokeToken(token.token);
      }
    }
  } else {
    await updateBranchByCommit({
      octokit,
      owner: input.repoOwner,
      repo: input.repoName,
      prNumbers,
      logger: input.logger,
    });
  }
};

// Finding modules is best effort: if it fails, PRs changing the working directory are still updated.
export const withModulePaths = async (
  workingDir: string,
  listModules: () => Promise<string[]>,
  logger: Logger,
): Promise<string[]> => {
  try {
    return [workingDir, ...(await listModules())];
  } catch (error) {
    logger.warning(
      `Failed to list modules called by ${workingDir}, so only PRs changing ${workingDir} are updated: ${error}`,
    );
    return [workingDir];
  }
};
