import { describe, it, expect, vi, beforeEach } from "vitest";
import type { RunInput } from "./run";

vi.mock("@actions/github", () => ({
  getOctokit: vi.fn(),
}));

vi.mock("./update-branch", () => ({
  listPullRequestsByPaths: vi.fn(),
  listRelatedPullRequests: vi.fn(),
  updateBranchByCommit: vi.fn(),
  updateBranchBySecurefix: vi.fn(),
}));

import * as github from "@actions/github";
import {
  listPullRequestsByPaths,
  listRelatedPullRequests,
  updateBranchByCommit,
  updateBranchBySecurefix,
} from "./update-branch";
import { run, withModulePaths } from "./run";

const appOctokit = { request: () => Promise.resolve({ data: {} }) };
const newAppOctokit = () => appOctokit;

const createMockLogger = () => ({
  info: vi.fn(),
  notice: vi.fn(),
  warning: vi.fn(),
});

const createBaseInput = (overrides: Partial<RunInput> = {}): RunInput => ({
  githubToken: "gh-token",
  target: "aws/dev/vpc",
  csmActionsServerRepository: "",
  newAppOctokit,
  repoOwner: "owner",
  repoName: "repo",
  serverUrl: "https://github.com",
  updateBranchFn: vi.fn(),
  createGithubAppToken: vi.fn(),
  hasExpired: vi.fn(),
  revokeToken: vi.fn(),
  logger: createMockLogger(),
  ...overrides,
});

describe("run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls updateBranchByCommit when csmActionsServerRepository is empty", async () => {
    const mockOctokit = { graphql: vi.fn() };
    vi.mocked(github.getOctokit).mockReturnValue(
      mockOctokit as unknown as ReturnType<typeof github.getOctokit>,
    );
    vi.mocked(listRelatedPullRequests).mockResolvedValue([10, 20]);

    const input = createBaseInput({
      csmActionsServerRepository: "",
    });

    await run(input);

    expect(github.getOctokit).toHaveBeenCalledWith("gh-token");
    expect(listRelatedPullRequests).toHaveBeenCalledWith({
      octokit: mockOctokit,
      owner: "owner",
      repo: "repo",
      target: "aws/dev/vpc",
    });
    expect(updateBranchByCommit).toHaveBeenCalledWith({
      octokit: mockOctokit,
      owner: "owner",
      repo: "repo",
      prNumbers: [10, 20],
      logger: input.logger,
    });
    expect(updateBranchBySecurefix).not.toHaveBeenCalled();
  });

  it("calls updateBranchBySecurefix when csmActionsServerRepository is set", async () => {
    const mockOctokit = { graphql: vi.fn() };
    const mockCsmOctokit = { rest: {} };
    vi.mocked(github.getOctokit)
      .mockReturnValueOnce(
        mockOctokit as unknown as ReturnType<typeof github.getOctokit>,
      )
      .mockReturnValueOnce(
        mockCsmOctokit as unknown as ReturnType<typeof github.getOctokit>,
      );
    vi.mocked(listRelatedPullRequests).mockResolvedValue([5]);

    const createGithubAppToken = vi.fn().mockResolvedValue({
      token: "app-token",
      expiresAt: "2099-01-01T00:00:00Z",
    });
    const hasExpired = vi.fn().mockReturnValue(false);
    const revokeToken = vi.fn().mockResolvedValue(undefined);

    const input = createBaseInput({
      csmActionsServerRepository: "server-repo",
      newAppOctokit,
      createGithubAppToken,
      hasExpired,
      revokeToken,
    });

    await run(input);

    expect(createGithubAppToken).toHaveBeenCalledWith({
      octokit: appOctokit,
      owner: "owner",
      repositories: ["server-repo"],
      permissions: { issues: "write" },
    });
    expect(updateBranchBySecurefix).toHaveBeenCalledWith({
      octokit: mockCsmOctokit,
      serverRepoOwner: "owner",
      serverRepoName: "server-repo",
      owner: "owner",
      repo: "repo",
      serverUrl: "https://github.com",
      prNumbers: [5],
      updateBranchFn: input.updateBranchFn,
      logger: input.logger,
    });
    expect(revokeToken).toHaveBeenCalledWith("app-token");
    expect(updateBranchByCommit).not.toHaveBeenCalled();
  });

  it("revokes token even when updateBranchBySecurefix throws", async () => {
    const mockOctokit = {};
    const mockCsmOctokit = {};
    vi.mocked(github.getOctokit)
      .mockReturnValueOnce(
        mockOctokit as unknown as ReturnType<typeof github.getOctokit>,
      )
      .mockReturnValueOnce(
        mockCsmOctokit as unknown as ReturnType<typeof github.getOctokit>,
      );
    vi.mocked(listRelatedPullRequests).mockResolvedValue([1]);
    vi.mocked(updateBranchBySecurefix).mockRejectedValue(
      new Error("update failed"),
    );

    const createGithubAppToken = vi.fn().mockResolvedValue({
      token: "app-token",
      expiresAt: "2099-01-01T00:00:00Z",
    });
    const hasExpired = vi.fn().mockReturnValue(false);
    const revokeToken = vi.fn().mockResolvedValue(undefined);

    const input = createBaseInput({
      csmActionsServerRepository: "server-repo",
      createGithubAppToken,
      hasExpired,
      revokeToken,
    });

    await expect(run(input)).rejects.toThrow("update failed");
    expect(revokeToken).toHaveBeenCalledWith("app-token");
  });

  it("does not revoke token when it has expired", async () => {
    const mockOctokit = {};
    const mockCsmOctokit = {};
    vi.mocked(github.getOctokit)
      .mockReturnValueOnce(
        mockOctokit as unknown as ReturnType<typeof github.getOctokit>,
      )
      .mockReturnValueOnce(
        mockCsmOctokit as unknown as ReturnType<typeof github.getOctokit>,
      );
    vi.mocked(listRelatedPullRequests).mockResolvedValue([1]);
    vi.mocked(updateBranchBySecurefix).mockResolvedValue(undefined);

    const createGithubAppToken = vi.fn().mockResolvedValue({
      token: "app-token",
      expiresAt: "2020-01-01T00:00:00Z",
    });
    const hasExpired = vi.fn().mockReturnValue(true);
    const revokeToken = vi.fn();

    const input = createBaseInput({
      csmActionsServerRepository: "server-repo",
      createGithubAppToken,
      hasExpired,
      revokeToken,
    });

    await run(input);

    expect(revokeToken).not.toHaveBeenCalled();
  });
});

describe("related PR search", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listRelatedPullRequests).mockResolvedValue([1, 2]);
    vi.mocked(listPullRequestsByPaths).mockResolvedValue([2, 3]);
  });

  const updatedPRs = () =>
    vi.mocked(updateBranchByCommit).mock.calls[0][0].prNumbers;

  it("searches by the target label by default", async () => {
    await run(createBaseInput());
    expect(updatedPRs()).toEqual([1, 2]);
    expect(listPullRequestsByPaths).not.toHaveBeenCalled();
  });

  it("searches by changed files when path prefixes are given", async () => {
    await run(createBaseInput({ pathPrefixes: ["aws/dev/vpc"] }));
    expect(updatedPRs()).toEqual([2, 3]);
    expect(listRelatedPullRequests).not.toHaveBeenCalled();
    expect(listPullRequestsByPaths).toHaveBeenCalledWith(
      expect.objectContaining({ prefixes: ["aws/dev/vpc"] }),
    );
  });
});

describe("withModulePaths", () => {
  it("returns the working directory and its modules", async () => {
    const logger = createMockLogger();
    const actual = await withModulePaths(
      "aws/dev",
      () => Promise.resolve(["modules/vpc"]),
      logger,
    );
    expect(actual).toEqual(["aws/dev", "modules/vpc"]);
    expect(logger.warning).not.toHaveBeenCalled();
  });

  it("falls back to the working directory and warns when listing modules fails", async () => {
    const logger = createMockLogger();
    const actual = await withModulePaths(
      "aws/dev",
      () => Promise.reject(new Error("inspect failed")),
      logger,
    );
    expect(actual).toEqual(["aws/dev"]);
    expect(logger.warning).toHaveBeenCalledWith(
      "Failed to list modules called by aws/dev, so only PRs changing aws/dev are updated: Error: inspect failed",
    );
  });
});
