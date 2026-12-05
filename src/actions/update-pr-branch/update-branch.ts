import * as path from "path";
import * as github from "@actions/github";

// Type definitions for testable business logic

export type Logger = {
  info: (message: string) => void;
  notice: (message: string) => void;
  warning: (message: string) => void;
};

export type OctokitType = ReturnType<typeof github.getOctokit>;

// Interface for update-branch-action update function
// The return value is ignored. update-branch-action v0.1.1 or later returns the server workflow run.
export type UpdateBranchFn = (params: {
  octokit: OctokitType;
  owner: string;
  repo: string;
  pullRequestNumber: number;
  serverRepositoryOwner: string;
  serverRepositoryName: string;
}) => Promise<unknown>;

// Input for listRelatedPullRequests
export type ListRelatedPullRequestsInput = {
  octokit: OctokitType;
  owner: string;
  repo: string;
  target: string;
};

// Input for updateBranchByCommit
export type UpdateBranchByCommitInput = {
  octokit: OctokitType;
  owner: string;
  repo: string;
  prNumbers: number[];
  logger: Logger;
};

// Input for updateBranchBySecurefix
export type UpdateBranchBySecurefixInput = {
  octokit: OctokitType;
  serverRepoOwner: string;
  serverRepoName: string;
  owner: string;
  repo: string;
  serverUrl: string;
  prNumbers: number[];
  updateBranchFn: UpdateBranchFn;
  logger: Logger;
};

// Build the search query for finding related pull requests
export const buildSearchQuery = (
  owner: string,
  repo: string,
  target: string,
): string => {
  return `repo:${owner}/${repo} is:pr is:open label:"${target}" -label:tfaction:disable-auto-update`;
};

// Parse the GraphQL result to extract PR numbers
export const parseGraphQLResult = (result: {
  search: {
    nodes: Array<{ number: number }>;
  };
}): number[] => {
  return result.search.nodes.map((pr) => pr.number);
};

// List related pull requests using GraphQL
export const listRelatedPullRequests = async (
  input: ListRelatedPullRequestsInput,
): Promise<number[]> => {
  const { octokit, owner, repo, target } = input;
  if (!target) {
    return [];
  }
  const query = buildSearchQuery(owner, repo, target);

  const result: {
    search: {
      nodes: Array<{ number: number }>;
    };
  } = await octokit.graphql(
    `
    query($q: String!) {
      search(query: $q, type: ISSUE, first: 100) {
        nodes {
          ... on PullRequest {
            number
          }
        }
      }
    }
  `,
    { q: query },
  );

  return parseGraphQLResult(result);
};

export type PullRequestFiles = {
  number: number;
  changedFiles: number;
  files: { nodes: Array<{ path: string }> } | null;
};

// A PR is related if it changes a file under any prefix.
// PRs with more files than were fetched are treated as related, like setup's updateIf300Files.
export const matchPullRequestsByPaths = (
  prs: PullRequestFiles[],
  /** relative paths from the repository root */
  prefixes: string[],
): number[] =>
  prs
    .filter((pr) => {
      const files = pr.files?.nodes ?? [];
      return (
        pr.changedFiles > files.length ||
        files.some((f) =>
          prefixes.some(
            (p) => !path.relative(p, f.path).startsWith(".." + path.sep),
          ),
        )
      );
    })
    .map((pr) => pr.number);

// List related pull requests by the files they change instead of by the target label
export const listPullRequestsByPaths = async (input: {
  octokit: OctokitType;
  owner: string;
  repo: string;
  prefixes: string[];
}): Promise<number[]> => {
  const { octokit, owner, repo, prefixes } = input;
  const q = `repo:${owner}/${repo} is:pr is:open -label:tfaction:disable-auto-update`;
  const prs: PullRequestFiles[] = [];
  let after: string | null = null;
  do {
    const result: {
      search: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<PullRequestFiles | null>;
      };
    } = await octokit.graphql(
      `
      query($q: String!, $after: String) {
        search(query: $q, type: ISSUE, first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            ... on PullRequest {
              number
              changedFiles
              files(first: 100) { nodes { path } }
            }
          }
        }
      }
    `,
      { q, after },
    );
    for (const pr of result.search.nodes) {
      if (pr) prs.push(pr);
    }
    after = result.search.pageInfo.hasNextPage
      ? result.search.pageInfo.endCursor
      : null;
  } while (after);
  return matchPullRequestsByPaths(prs, prefixes);
};

// Update branches by creating commits via GitHub API
export const updateBranchByCommit = async (
  input: UpdateBranchByCommitInput,
): Promise<void> => {
  const { octokit, owner, repo, prNumbers, logger } = input;

  for (const prNumber of prNumbers) {
    try {
      const { data } = await octokit.rest.pulls.updateBranch({
        owner,
        repo,
        pull_number: prNumber,
      });
      logger.notice(`Updated a branch ${data.url}`);
    } catch (error) {
      logger.warning(`Failed to update branch for PR #${prNumber}: ${error}`);
    }
  }
};

// Update branches using securefix action
export const updateBranchBySecurefix = async (
  input: UpdateBranchBySecurefixInput,
): Promise<void> => {
  const {
    octokit,
    serverRepoOwner,
    serverRepoName,
    owner,
    repo,
    serverUrl,
    prNumbers,
    updateBranchFn,
    logger,
  } = input;

  for (const prNumber of prNumbers) {
    try {
      logger.info(
        `Updating a branch ${serverUrl}/${owner}/${repo}/pull/${prNumber}`,
      );
      await updateBranchFn({
        octokit,
        owner,
        repo,
        pullRequestNumber: prNumber,
        serverRepositoryOwner: serverRepoOwner,
        serverRepositoryName: serverRepoName,
      });
    } catch (error) {
      logger.warning(`Failed to update branch for PR #${prNumber}: ${error}`);
    }
  }
};
