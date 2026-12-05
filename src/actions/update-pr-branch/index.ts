import * as core from "@actions/core";
import * as github from "@actions/github";
import * as input from "../../lib/input";
import * as env from "../../lib/env";
import * as lib from "../../lib";
import * as getTargetConfig from "../get-target-config";
import type * as types from "../../lib/types";
import * as aqua from "../../aqua";
import {
  listModuleCalls,
  listReachableModules,
} from "../list-targets/list-targets-with-changed-files/list-module-callers";
import * as updateBranchAction from "@csm-actions/update-branch-action";
import * as githubAppToken from "@suzuki-shunsuke/github-app-token";
import { run, withModulePaths } from "./run";

export const main = async () => {
  const githubToken = input.githubToken;
  const cfg = await lib.getConfig();
  const targetConfig = await getTargetConfig.getTargetConfig(
    {
      target: env.all.TFACTION_TARGET,
      workingDir: env.all.TFACTION_WORKING_DIR,
      isApply: true,
      jobType: lib.getJobType(),
    },
    cfg,
  );

  await run({
    githubToken,
    target: targetConfig.target,
    pathPrefixes:
      cfg.update_pr_branch?.related_pr_search === "path"
        ? await listPathPrefixes(
            cfg,
            targetConfig.working_directory,
            githubToken,
          )
        : undefined,
    csmActionsServerRepository: cfg.csm_actions?.server_repository ?? "",
    newAppOctokit: input.newAppOctokit,
    repoOwner: github.context.repo.owner,
    repoName: github.context.repo.repo,
    serverUrl: github.context.serverUrl,
    updateBranchFn: updateBranchAction.update,
    createGithubAppToken: githubAppToken.create,
    hasExpired: githubAppToken.hasExpired,
    revokeToken: githubAppToken.revoke,
    logger: core,
  });
};

// Relative paths from git_root_dir: the working directory, plus the local-path
// modules it calls when update_local_path_module_caller is enabled.
const listPathPrefixes = async (
  cfg: types.Config,
  workingDir: string,
  githubToken: string,
): Promise<string[]> => {
  if (!cfg.update_local_path_module_caller?.enabled) {
    return [workingDir];
  }
  return withModulePaths(
    workingDir,
    async () => {
      core.exportVariable("AQUA_GLOBAL_CONFIG", lib.aquaGlobalConfig);
      const executor = await aqua.NewExecutor({ githubToken });
      return listReachableModules(workingDir, (dir) =>
        listModuleCalls(cfg.git_root_dir, dir, githubToken, executor),
      );
    },
    core,
  );
};
