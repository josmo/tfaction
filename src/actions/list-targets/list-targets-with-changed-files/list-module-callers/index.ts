import * as fs from "fs";
import * as path from "path";
import * as tmp from "tmp";
import * as semver from "semver";
import * as aqua from "../../../../aqua";

/**
 * List module callers in the git repository.
 * @param gitRootDir - Absolute path to the git root directory
 * @param configFiles - Relative file paths from git_root_dir to config files
 * @param githubToken - GitHub token used to post a PR comment when `terraform-config-inspect` fails
 * @param executor
 * @returns Relative path to module from git_root_dir => Relative paths from git_root_dir to module callers
 */
export const list = async (
  gitRootDir: string,
  /** relative file paths from git_root_dir */
  configFiles: string[],
  githubToken: string,
  executor: aqua.Executor,
): Promise<ModuleToCallers> => {
  const rawModuleCalls: ModuleCalls = {};
  for (const tfFile of configFiles) {
    if (tfFile == "") {
      continue;
    }
    /** a relative path from git_root_dir to module caller */
    const tfDir = path.dirname(tfFile);
    const calls = await listModuleCalls(
      gitRootDir,
      tfDir,
      githubToken,
      executor,
    );
    rawModuleCalls[tfDir] = [...(rawModuleCalls[tfDir] ?? []), ...calls];
  }
  return buildModuleToCallers(rawModuleCalls);
};

/**
 * List local-path modules that a directory calls directly.
 * @param gitRootDir - Absolute path to the git root directory
 * @param tfDir - Relative path from git_root_dir to the directory
 * @param githubToken - GitHub token used to post a PR comment when `terraform-config-inspect` fails
 * @param executor
 * @returns Relative paths from git_root_dir to modules called by tfDir
 */
export const listModuleCalls = async (
  gitRootDir: string,
  tfDir: string,
  githubToken: string,
  executor: aqua.Executor,
): Promise<string[]> => {
  const calls: string[] = [];
  /** absolute path to working directory */
  const absTfDir = path.join(gitRootDir, tfDir);

  if (fs.existsSync(path.join(absTfDir, "terragrunt.hcl"))) {
    const tmpobj = tmp.fileSync();
    await executor.exec("aqua", ["i", "-l", "-a"], {
      cwd: absTfDir,
    });

    // Check terragrunt version
    const terragruntVersionOut = await executor.getExecOutput(
      "terragrunt",
      ["--version"],
      {
        cwd: absTfDir,
        silent: true,
      },
    );
    let terragruntVersion: string;
    if (terragruntVersionOut.stdout.startsWith("terragrunt version ")) {
      terragruntVersion = terragruntVersionOut.stdout.slice(
        "terragrunt version ".length,
      );
    } else {
      terragruntVersion = terragruntVersionOut.stdout;
    }
    const terragruntArgs: string[] = [];
    // https://github.com/gruntwork-io/terragrunt/releases/tag/v0.85.0
    // --terragrunt-json-out was removed.
    if (semver.gte(terragruntVersion, "0.77.17")) {
      // https://github.com/gruntwork-io/terragrunt/releases/tag/v0.77.17
      // render command was added.
      terragruntArgs.push("render", "--json", "--write", "--out");
    } else if (semver.gte(terragruntVersion, "0.73.0")) {
      // https://github.com/gruntwork-io/terragrunt/releases/tag/v0.73.0
      // --out was added.
      terragruntArgs.push("render-json", "--out");
    } else {
      terragruntArgs.push("render-json", "--terragrunt-json-out");
    }

    await executor.exec("terragrunt", terragruntArgs.concat(tmpobj.name), {
      cwd: absTfDir,
    });
    /** A relative path from working directory to module dir */
    const source = JSON.parse(fs.readFileSync(tmpobj.name, "utf8")).terraform
      ?.source;
    if (
      source &&
      (source.startsWith("." + path.sep) || source.startsWith(".." + path.sep))
    ) {
      /** A relative path from git root dir to source */
      calls.push(path.join(tfDir, source));
    }
  }

  const outInspect = await executor.getExecOutput(
    "terraform-config-inspect",
    ["--json"],
    {
      cwd: absTfDir,
      group: "terraform-config-inspect",
      comment: {
        token: githubToken,
        key: "terraform-config-inspect",
        vars: { tfaction_target: tfDir },
      },
    },
  );
  const inspection = JSON.parse(outInspect.stdout);

  /** List of relative paths from git_root_dir to modules */
  for (const module of Object.values(
    inspection["module_calls"] as Record<string, { source: string }>,
  )) {
    const source = module.source;
    if (
      source.startsWith("." + path.sep) ||
      source.startsWith(".." + path.sep)
    ) {
      calls.push(path.join(tfDir, source));
    }
  }
  return calls;
};

/**
 * Lists modules reachable from a directory, directly or through other modules.
 * @param start - Relative path from git_root_dir to the starting directory
 * @param listCalls - Returns the modules a directory calls directly
 * @returns Relative paths from git_root_dir to reachable modules, excluding start
 */
export const listReachableModules = async (
  start: string,
  listCalls: (dir: string) => Promise<string[]>,
): Promise<string[]> => {
  const seen = new Set([start]);
  const queue = [start];
  for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
    for (const module of await listCalls(dir)) {
      if (!seen.has(module)) {
        seen.add(module);
        queue.push(module);
      }
    }
  }
  seen.delete(start);
  return [...seen];
};

/**
 * Maps a directory that uses modules to the list of modules it uses.
 * key: A relative path from git_root_dir to module caller. A directory calling modules.
 * value: relative paths from git_root_dir to modules. Modules that the key calls.
 */
type ModuleCalls = Record<string, string[]>;

/**
 * Maps a module to the list of directories that use it.
 * key: relative path from git_root_dir to module. A module that is called.
 * value: relative paths from git_root_dir to module caller. Directories calling the key.
 */
export type ModuleToCallers = Record<string, string[]>;

/**
 * Recursively finds all directories that call the specified module,
 * including both direct and indirect callers.
 *
 * @param moduleCalls - A relative path from git_root_dir to module caller => relative paths from git_root_dir to modules
 * @param module - Relative path from git_root_dir to module
 * @returns An array of all directories that directly or indirectly call the module
 */
const findCallers = (moduleCalls: ModuleCalls, module: string): string[] => {
  const callers = [];
  for (const [directCaller, modules] of Object.entries(moduleCalls)) {
    if (modules.includes(module)) {
      // directCaller calls module
      // parentCallers call directCaller, meaning they call module indirectly
      const parentCallers = findCallers(moduleCalls, directCaller);
      callers.push(directCaller, ...parentCallers);
    }
  }
  return callers;
};

/**
 * Builds a reverse lookup map from modules to their callers.
 * This is useful for determining which directories are affected
 * when a module is changed.
 *
 * @param moduleCalls
 * @returns Relative path from git_root_dir to module => Relative paths from git_root_dir to module callers
 */
export const buildModuleToCallers = (
  moduleCalls: ModuleCalls,
): ModuleToCallers => {
  const moduleToCallers: ModuleToCallers = {};
  /** relative paths from git_root_dir to modules */
  const modules = [...new Set(Object.values(moduleCalls).flat())];
  for (const module of modules) {
    if (!moduleToCallers[module]) {
      moduleToCallers[module] = [];
    }
    moduleToCallers[module].push(...findCallers(moduleCalls, module));
  }
  return moduleToCallers;
};
